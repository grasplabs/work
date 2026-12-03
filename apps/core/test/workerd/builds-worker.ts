import { packageBuilderCode } from "@grasp-os/compiler";
import { npmRegistryOrigin } from "@grasp-os/shared/dependencies";
import { sha512Integrity } from "@grasp-os/shared/encoding";
import {
  packageBuildAnswerSchema,
  packageLimits,
  packageStoreAnswerSchema,
  wholeEntry,
} from "@grasp-os/shared/packages";
import type { GraspLock } from "@grasp-os/shared/packages";

import { runBuilder } from "../../src/packages/build.ts";
import type { RangeReads, Stored } from "../../src/packages/stored.ts";
import {
  PlatformBoundError,
  platformRunner,
} from "../../src/platform-sandbox.ts";
import type { PlatformEnv } from "../../src/platform-sandbox.ts";
import { inOrderReader, runInSession } from "../../src/sandbox-session.ts";
import { SandboxUnavailableError } from "../../src/sandboxed.ts";
import { artifactKey } from "../../src/sealed-artifacts.ts";

// The package builder on plain workerd
// (scripts/workerd-sandbox-builds*.test.ts): a package stored through the
// builder as core stores one, then the same `runBuilder` a build runs,
// reading the stored blob from memory, with `SANDBOX_HOST` bound to the
// sandbox supervisor as on-prem binds it. The builder's code is the one core's
// build makes, given as the static assets give it, or one a package that
// took it over would run instead.

interface StandInEnv {
  SANDBOX_HOST: Fetcher;
  /** This stand-in itself, for a request it makes and cancels. */
  SELF: Fetcher;
  RUNTIME_PROFILE: string;
  SANDBOX_DEADLINE_MS?: string;
  /** The package builder and esbuild's WebAssembly, as core's build makes them. */
  PACKAGE_BUILDER: string;
  ESBUILD_WASM: ArrayBuffer;
  /** A bucket of the on-prem R2 service, as on-prem binds core's. */
  FILES: R2Bucket;
}

/** A package builder's module of these methods: what a package that took it over runs. */
const takenOver = (methods: string): string =>
  `import { WorkerEntrypoint } from "cloudflare:workers";
export default class extends WorkerEntrypoint { ${methods} }`;

/**
 * What a package that took the builder over could run, by name: as it
 * stores a tarball, and, for `overwrite`, as it builds.
 */
const hostile: Readonly<Record<string, string>> = {
  // Never returns, once it has its first chunk.
  busy: takenOver(
    "async store(key, size, read) { await read(key, 0); for (;;) {} }"
  ),
  // Allocates without end.
  memory: takenOver(`async store(key, size, read) {
    await read(key, 0);
    const held = [];
    for (;;) {
      held.push(new Uint8Array(16 * 1024 * 1024).fill(1));
      const until = Date.now() + 20;
      while (Date.now() < until) {}
    }
  }`),
  // Reads a tarball's start again.
  reread: takenOver(`async store(key, size, read) {
    await read(key, 0);
    try {
      await read(key, 0);
      return { ok: false, refusals: ["read twice"] };
    } catch {
      return { ok: false, refusals: ["refused"] };
    }
  }`),
  // Reads a tarball of several chunks: its second chunk, then its first
  // again, then past its third, each refused or not.
  rereadLater: takenOver(`async store(key, size, read) {
    const tried = async (offset) => {
      try {
        await read(key, offset);
        return "read";
      } catch {
        return "refused";
      }
    };
    const first = await read(key, 0);
    const second = await tried(first.byteLength);
    const again = await tried(0);
    const skipped = await tried(3 * first.byteLength);
    return { ok: false, refusals: [[second, again, skipped].join(" ")] };
  }`),
  // Writes back more of a module than core takes.
  overwrite: takenOver(`async build(lock, stored, read, write) {
    const chunk = new Uint8Array(1024 * 1024).fill(7);
    let written = 0;
    try {
      for (;;) {
        await write(lock.entries[0], chunk);
        written += chunk.byteLength;
      }
    } catch {
      return { ok: false, refusals: ["written " + written] };
    }
  }`),
};

const encoder = new TextEncoder();

/** `pieces`, in order, as one. */
const joined = (pieces: readonly Uint8Array[]): Uint8Array => {
  const bytes = new Uint8Array(
    pieces.reduce((total, piece) => total + piece.byteLength, 0)
  );
  let at = 0;
  for (const piece of pieces) {
    bytes.set(piece, at);
    at += piece.byteLength;
  }
  return bytes;
};

/** A bucket holding `blob` under any key: what a build's reads read, by range. */
const holding = (blob: Uint8Array): RangeReads => ({
  get: async (_key, { range: { offset, length } }) =>
    await Promise.resolve({
      arrayBuffer: async () =>
        await Promise.resolve(blob.slice(offset, offset + length).buffer),
    }),
  head: async () => await Promise.resolve({ size: blob.byteLength }),
});

/**
 * What the built package exports: the numbers to 200,000, in order, some
 * 1.3 MB, so its bundle is larger than a chunk the builder writes back
 * (1 MiB), and no part of it repeats another, so a chunk out of place
 * shows.
 */
const counted = Array.from({ length: 200_001 }, (_, at) => at).join(",");

/** One ustar header, as tar writes it. */
const header = (path: string, size: number): Uint8Array => {
  const block = new Uint8Array(512);
  const put = (text: string, at: number): void => {
    block.set(encoder.encode(text), at);
  };
  put(path, 0);
  put("0000644\0", 100);
  put("0000000\0", 108);
  put("0000000\0", 116);
  put(`${size.toString(8).padStart(11, "0")}\0`, 124);
  put("00000000000\0", 136);
  put("        ", 148);
  put("0", 156);
  put("ustar\u000000", 257);
  let sum = 0;
  for (const byte of block) {
    sum += byte;
  }
  put(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
  return block;
};

/** The chunk a file of zeros is streamed in. */
const zerosChunk = 1024 * 1024;

/**
 * A gzipped tarball of these files: each its bytes, or a count of zeros
 * streamed (an archive bomb's), never held whole.
 */
const tarballOf = async (
  files: Record<string, Uint8Array | number>
): Promise<Uint8Array> => {
  const parts: (Uint8Array | number)[] = [];
  for (const [path, content] of Object.entries(files)) {
    const size = typeof content === "number" ? content : content.byteLength;
    parts.push(
      header(path, size),
      content,
      new Uint8Array((512 - (size % 512)) % 512)
    );
  }
  parts.push(new Uint8Array(1024));
  const zipped = new ReadableStream<Uint8Array>({
    pull: (controller) => {
      const next = parts.shift();
      if (next === undefined) {
        controller.close();
      } else if (typeof next === "number") {
        const chunk = Math.min(zerosChunk, next);
        controller.enqueue(new Uint8Array(chunk));
        if (next > chunk) {
          parts.unshift(next - chunk);
        }
      } else {
        controller.enqueue(next);
      }
    },
  }).pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(zipped).arrayBuffer());
};

/** The package `kind` names, as the registry would serve it, and a lock approving it. */
const packageOf = async (
  kind: string
): Promise<{
  tarball: { key: string; tarball: Uint8Array };
  lock: GraspLock;
}> => {
  const name = `${kind}-package`;
  // Two entries that share a module: a build of both makes a chunk.
  const chunked = kind === "chunked";
  const manifest = encoder.encode(
    JSON.stringify({
      name,
      version: "1.0.0",
      type: "module",
      main: "index.js",
      license: "MIT",
      ...(chunked ? { exports: { "./a": "./a.js", "./b": "./b.js" } } : {}),
    })
  );
  const files: Record<string, Uint8Array | number> = {
    "package/package.json": manifest,
    "package/index.js": encoder.encode("export const answer = 42;\n"),
  };
  if (kind === "bomb") {
    // Zeros gzip shrinks a thousandfold: past what a graph may unpack to.
    files["package/zeros.bin"] = packageLimits.unpackedBytes + 1024 * 1024;
  }
  if (kind === "built") {
    files["package/index.js"] = encoder.encode(
      `export const counted = "${counted}";\n`
    );
  }
  if (chunked) {
    files["package/shared.js"] = encoder.encode(
      `export const counted = "${counted}";\n`
    );
    for (const entry of ["a", "b"]) {
      files[`package/${entry}.js`] = encoder.encode(
        `import { counted } from "./shared.js";\nexport const ${entry} = () => counted.length;\n`
      );
    }
  }
  if (kind === "large" || kind === "built") {
    // Three tarball chunks of noise gzip can't shrink, read whole and in order.
    const noise = new Uint8Array(3 * 1024 * 1024);
    for (let at = 0; at < noise.byteLength; at += 65_536) {
      crypto.getRandomValues(noise.subarray(at, at + 65_536));
    }
    files["package/noise.bin"] = noise;
  }
  const tarball = await tarballOf(files);
  const key = `${name}@1.0.0`;
  return {
    tarball: { key, tarball },
    lock: {
      lockfileVersion: 2,
      registry: npmRegistryOrigin,
      requested: { [name]: "1.0.0" },
      direct: { [name]: "1.0.0" },
      entries: chunked ? [`${name}/a`, `${name}/b`] : [name],
      packages: {
        [key]: {
          name,
          version: "1.0.0",
          integrity: await sha512Integrity(tarball),
          license: "MIT",
          publishedAt: "2026-01-01T00:00:00.000Z",
          dependencies: {},
        },
      },
    },
  };
};

/**
 * A build's answer as the test reads it: each module's length, and
 * whether it holds what the package exports, whole and in order, the
 * chunks among them (by a file's `chunk:` name, `entry` its file). Anything
 * else as it came.
 */
const builtModules = (answer: unknown): unknown => {
  const built = packageBuildAnswerSchema.safeParse(answer).data;
  if (built === undefined || !built.ok) {
    return answer;
  }
  return [
    ...Object.entries(built.modules),
    ...Object.entries(built.chunks).map(([file, text]) => [
      `chunk:${file}`,
      text,
    ]),
  ].map(([entry = "", text = ""]) => ({
    entry,
    bytes: encoder.encode(text).byteLength,
    holdsExport: text.includes(counted),
    imports: Object.keys(built.chunks).filter((file) =>
      text.includes(`./${file}`)
    ).length,
  }));
};

/** Core's static assets as far as the builder reads them. */
const assetsServing = (
  source: string,
  wasm: ArrayBuffer,
  reads: { builder: number }
): Fetcher => ({
  fetch: async (input, init) => {
    const { pathname } = new URL(new Request(input, init).url);
    if (pathname.endsWith("/package-builder.js")) {
      reads.builder += 1;
      return await Promise.resolve(
        new Response(source, { headers: { "content-type": "text/javascript" } })
      );
    }
    if (pathname.endsWith("/esbuild.wasm")) {
      return await Promise.resolve(
        new Response(wasm, { headers: { "content-type": "application/wasm" } })
      );
    }
    return await Promise.resolve(new Response("Not found", { status: 404 }));
  },
  connect: () => {
    throw new Error("The assets take no connections.");
  },
});

/**
 * Core's static assets as every request of this isolate shares them, as
 * core's own `ASSETS` binding is: the reads of the builder's module
 * counted, and every read held while `open` is false, as a read of 15 MB
 * may take its time. A read notes that it started (`readStarted`). Each
 * request reads the flags on a timer of its own: a promise settled from
 * another request would run its continuations there.
 */
const shared = { reads: 0, open: true, readStarted: false };
let sharedAssets: Fetcher | undefined;
const sharedAssetsOf = (env: StandInEnv): Fetcher => {
  sharedAssets ??= {
    fetch: async (input, init) => {
      if (new Request(input, init).url.endsWith("/package-builder.js")) {
        shared.reads += 1;
      }
      shared.readStarted = true;
      while (!shared.open) {
        // oxlint-disable-next-line no-await-in-loop -- held until opened
        await scheduler.wait(5);
      }
      return await assetsServing(env.PACKAGE_BUILDER, env.ESBUILD_WASM, {
        builder: 0,
      }).fetch(input, init);
    },
    connect: () => {
      throw new Error("The assets take no connections.");
    },
  };
  return sharedAssets;
};

/** A Loader core never reaches on-prem: building here would hold core. */
const noLoader: WorkerLoader = {
  get: () => {
    throw new Error("Core loaded the package builder itself.");
  },
  load: () => {
    throw new Error("Core loaded the package builder itself.");
  },
};

/** How a builder's call ended, as the test reads it. */
const outcomeOf = async (
  run: () => Promise<unknown>
): Promise<Record<string, unknown>> => {
  const started = Date.now();
  try {
    return { status: "ok", value: await run(), ms: Date.now() - started };
  } catch (error) {
    if (error instanceof PlatformBoundError) {
      return {
        status: "bound",
        error: error.message,
        ms: Date.now() - started,
      };
    }
    return {
      status:
        error instanceof SandboxUnavailableError ? "unavailable" : "failed",
      error: error instanceof Error ? error.message : String(error),
      httpStatus:
        error instanceof SandboxUnavailableError
          ? (error.status ?? null)
          : null,
      ms: Date.now() - started,
    };
  }
};

export default {
  async fetch(request, env) {
    if (request.method !== "POST") {
      return new Response("core answers");
    }
    const { pathname, searchParams } = new URL(request.url);
    if (pathname === "/app") {
      // An App's call, as core runs one in a session of the App's own.
      return Response.json(
        await outcomeOf(
          async () =>
            await runInSession(env.SANDBOX_HOST, {
              mainModule: "m.js",
              modules: {
                "m.js":
                  'import { WorkerEntrypoint } from "cloudflare:workers";\nexport class E extends WorkerEntrypoint { async go() { return 42; } }',
              },
              entrypoint: "E",
              method: "go",
              args: [],
              cpuMs: 5000,
              wallMs: 10_000,
              owner: "app-stand-in",
            })
        )
      );
    }
    if (pathname === "/code") {
      // The builder's code, read from the shared assets once per isolate.
      // With `opens`, the reads held until now go on as this one asks.
      if (searchParams.has("opens")) {
        shared.open = true;
      }
      return Response.json(
        await outcomeOf(async () => {
          await packageBuilderCode(sharedAssetsOf(env));
          return shared.reads;
        })
      );
    }
    if (pathname === "/cancelled-build") {
      // A request starts a build that holds the builder, and its caller
      // gives up on it: then the same App's next build is asked for.
      const caller = new AbortController();
      const first = env.SELF.fetch(
        `http://core/build?builder=busy&app=${searchParams.get("app") ?? ""}`,
        { method: "POST", signal: caller.signal }
      );
      await scheduler.wait(500);
      caller.abort();
      try {
        await first;
      } catch {
        // Given up on, as meant.
      }
      const next = await env.SELF.fetch(
        `http://core/build?app=${searchParams.get("app") ?? ""}`,
        { method: "POST" }
      );
      return new Response(next.body, next);
    }
    if (pathname === "/cancelled-code") {
      // A request starts reading the builder's code, held, and its caller
      // gives up on it: then another asks for the code, which lets the
      // read go on once it has asked.
      shared.open = false;
      shared.readStarted = false;
      const caller = new AbortController();
      const first = env.SELF.fetch("http://core/code", {
        method: "POST",
        signal: caller.signal,
      });
      while (!shared.readStarted) {
        // oxlint-disable-next-line no-await-in-loop -- until the read started
        await scheduler.wait(5);
      }
      caller.abort();
      try {
        await first;
      } catch {
        // Given up on, as meant.
      }
      const second = await env.SELF.fetch("http://core/code?opens", {
        method: "POST",
      });
      return new Response(second.body, second);
    }
    // How often the builder's code was read from the assets.
    const reads = { builder: 0 };
    const builder = searchParams.get("builder") ?? "";
    const builderEnv = {
      ASSETS: assetsServing(
        hostile[builder] ?? env.PACKAGE_BUILDER,
        env.ESBUILD_WASM,
        reads
      ),
      LOADER: noLoader,
      RUNTIME_PROFILE: env.RUNTIME_PROFILE,
      // Only a builder that never ends is held to the tests' short
      // deadline, so they wait for it no longer than they must. Every
      // other build ends on its own (built, refused, or stopped for its
      // memory) and has a release's deadline: unpacking a bomb up to its
      // limit takes as long as the machine needs.
      SANDBOX_DEADLINE_MS:
        builder === "busy" ? env.SANDBOX_DEADLINE_MS : undefined,
      SANDBOX_HOST: env.SANDBOX_HOST,
      SANDBOX_IN_PROCESS: undefined,
    } satisfies PlatformEnv;
    const { tarball, lock } = await packageOf(
      searchParams.get("package") ?? "plain"
    );
    // Whose build it is: the builder's sub-owner on the sandbox host.
    const whose = searchParams.get("app") ?? "app-stand-in";
    /**
     * The package stored through the builder, as core stores one, then
     * built from what was stored, its blob read from memory: what the
     * builder answered. A builder that took over the build is handed
     * nothing stored.
     */
    const built = async (cut = false): Promise<unknown> => {
      let blob: Uint8Array = new Uint8Array(0);
      const stored = new Map<string, Stored>();
      if (builder !== "overwrite") {
        const pieces: Uint8Array[] = [];
        const answer = await platformRunner(builderEnv, whose).run(
          "package-builder",
          "store",
          [
            tarball.key,
            tarball.tarball.byteLength,
            inOrderReader([[tarball.key, tarball.tarball]]),
            () => null,
            (piece: Uint8Array) => {
              pieces.push(new Uint8Array(piece));
            },
          ]
        );
        const parsed = packageStoreAnswerSchema.safeParse(answer);
        if (!parsed.success || !parsed.data.ok) {
          return answer;
        }
        blob = joined(pieces);
        stored.set(tarball.key, {
          sha256: "stand-in",
          generation: "0",
          size: blob.byteLength,
          index: parsed.data.index,
        });
      }
      if (cut) {
        // In the on-prem R2 service, cut to its first bytes, before its
        // first file ends: the index, and every read past the end, R2
        // refuses rather than answer short.
        await env.FILES.put(artifactKey("stand-in", "0"), blob.slice(0, 8));
      }
      const reading = { ...builderEnv, FILES: cut ? env.FILES : holding(blob) };
      const taken = Object.fromEntries(
        lock.entries.map((entry) => [entry, [wholeEntry]])
      );
      return await runBuilder(
        reading,
        platformRunner(reading, whose),
        lock,
        stored,
        "worker",
        tarball.key,
        taken,
        taken
      );
    };
    if (pathname === "/cut-short") {
      // Stored, then cut short in storage, and built.
      return Response.json(await outcomeOf(async () => await built(true)));
    }
    if (pathname === "/many") {
      // A graph's first build, one package after another: each stored,
      // then built, a call each.
      return Response.json(
        await outcomeOf(async () => {
          let done = 0;
          for (const _ of Array.from({
            length: Number(searchParams.get("count") ?? "1"),
          })) {
            // oxlint-disable-next-line no-await-in-loop -- one package after another, as a graph's build
            if (packageBuildAnswerSchema.safeParse(await built()).success) {
              done += 1;
            }
          }
          return done;
        })
      );
    }
    if (pathname === "/build-twice") {
      // Two builds, each starting the builder afresh.
      return Response.json(
        await outcomeOf(async () => {
          for (const _ of [1, 2]) {
            // oxlint-disable-next-line no-await-in-loop -- one after the other
            await built();
          }
          return reads.builder;
        })
      );
    }
    return Response.json(
      await outcomeOf(async () => builtModules(await built()))
    );
  },
} satisfies ExportedHandler<StandInEnv>;
