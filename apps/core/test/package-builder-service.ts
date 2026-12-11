/**
 * The npm registry and the package builder in core's tests, in Node:
 *
 * - One npm registry for the run: connect's strict fake of it (connect's
 *   test/npm-registry-fake.ts), which the stand-in internet behind connect
 *   reaches through its `NPM` service (`npmService`, for metadata,
 *   advisories and the tests' controls) and the package builder over HTTP
 *   on a local port (`npmRegistryUrl`), so both read one copy. Tests
 *   publish packages with names of their own (test/npm.ts), so files
 *   running at once never reach each other's.
 * - Core's `PACKAGE_BUILDER`: the real builder (packages/builder), one a
 *   runtime, its builds in a folder of its own outside the repo, answering its
 *   version and naming it as the gateway does (`withVersion`). Each runtime
 *   (a Vitest worker's Miniflare) has its own controls
 *   (`PACKAGE_BUILDER_CONTROL`, test/package-builder.ts): the version it
 *   answers, an answer in place of a build's, and how many builds and
 *   types it was asked for.
 *
 * The on-prem project binds `PACKAGE_BUILDER` to the sandbox supervisor's
 * own builder instead (test/sandbox-setup.ts), which reads the same
 * registry. Imported by vite.config.ts and the setups (Node) alone.
 */
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

import { z } from "zod";

import {
  builderVersion,
  withVersion,
} from "../../../packages/builder/src/serve.ts";
import { builderServer } from "../../../packages/builder/src/server.ts";
import { builderLimits } from "../../../packages/builder/src/settings.ts";
import { npmRegistryFake } from "../../connect/test/npm-registry-fake.ts";
import {
  npmAdviseUrl,
  npmAdvisoriesAnswerUrl,
  npmAskedUrl,
  npmPublishUrl,
} from "./connect-providers.ts";

/** The run's registry, and where the builder reaches it. */
interface RunRegistry {
  npm: ReturnType<typeof npmRegistryFake>;
  url: string;
}

declare global {
  var coreNpmRegistry: Promise<RunRegistry> | undefined;
}

/**
 * The run's npm registry, served on a local port as well: started on
 * first use, once for the run (the config and the setups share this
 * process), and closed as the process ends.
 */
const runRegistry = async (): Promise<RunRegistry> => {
  globalThis.coreNpmRegistry ??= (async () => {
    const npm = npmRegistryFake();
    const server = createServer((incoming, outgoing) => {
      void (async () => {
        const answer = await npm.answer(
          new Request(`${npm.origin}${incoming.url ?? "/"}`, {
            method: incoming.method,
          })
        );
        outgoing.writeHead(answer.status, Object.fromEntries(answer.headers));
        outgoing.end(new Uint8Array(await answer.arrayBuffer()));
      })();
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    server.unref();
    const address = server.address();
    if (address === null || typeof address === "string") {
      throw new Error("The npm registry didn't listen on a port.");
    }
    return { npm, url: `http://127.0.0.1:${address.port}` };
  })();
  return await globalThis.coreNpmRegistry;
};

/** Where the package builder reaches the run's npm registry. */
export const npmRegistryUrl = async (): Promise<string> => {
  const { url } = await runRegistry();
  return url;
};

/**
 * The `NPM` service of the stand-in internet behind connect: the
 * registry's own answers, and the tests' controls of it (test/npm.ts).
 */
export const npmService = async (request: Request): Promise<Response> => {
  const { npm } = await runRegistry();
  const url = new URL(request.url);
  if (url.href === npmAskedUrl) {
    return Response.json(npm.asked.map(({ path: asked }) => asked));
  }
  if (request.method === "POST" && url.href === npmAdvisoriesAnswerUrl) {
    const { name, status } = z
      .object({ name: z.string(), status: z.number().nullable() })
      .parse(await request.json());
    npm.failAdvisoriesFor(
      name,
      status === null
        ? undefined
        : () => new Response("Unavailable", { status })
    );
    return new Response(null, { status: 204 });
  }
  if (request.method === "POST" && url.href === npmAdviseUrl) {
    const { name, advisory } = z
      .object({ name: z.string(), advisory: z.unknown() })
      .parse(await request.json());
    npm.advise(name, advisory);
    return new Response(null, { status: 204 });
  }
  if (request.method === "POST" && url.href === npmPublishUrl) {
    const published = z
      .looseObject({ name: z.string(), version: z.string() })
      .parse(await request.json());
    // SAFETY: the fake checks a version as it publishes it; what a test
    // sends is the fake's own `Published` (test/npm.ts `publish`).
    await npm.publish(published);
    return Response.json({
      integrity: npm.integrityOf(published.name, published.version),
    });
  }
  return await npm.answer(request);
};

/** A runtime's controls of its builder (test/package-builder.ts). */
const controlsSchema = z.object({
  version: z.string().optional(),
  versionStatus: z.number().nullable().optional(),
  build: z
    .object({ status: z.number(), body: z.unknown() })
    .nullable()
    .optional(),
  typesAnswer: z
    .object({ status: z.number(), body: z.unknown() })
    .nullable()
    .optional(),
  madeBy: z.string().nullable().optional(),
  hold: z.boolean().optional(),
  holdTypes: z.boolean().optional(),
  holdVersions: z.boolean().optional(),
  cutAt: z.number().int().min(0).nullable().optional(),
  large: z
    .object({ bytes: z.number().int().min(3) })
    .nullable()
    .optional(),
});

/** An answer a test sets: its status and its body, as JSON, or as it is where it is text. */
interface Fixed {
  status: number;
  body: unknown;
}

/** `fixed`, named as made by builder version `version`. */
const answerOf = (fixed: Fixed, version: string): Response => {
  const headers = { "x-builder-version": version };
  return typeof fixed.body === "string"
    ? new Response(fixed.body, { status: fixed.status, headers })
    : Response.json(fixed.body, { status: fixed.status, headers });
};

/**
 * `response`, its body cut `at` bytes into its files, past its manifest's
 * line: the stream fails there, as one whose builder went away midway
 * does.
 */
const cut = (response: Response, at: number): Response => {
  let line = true;
  let left = at;
  const body = response.body?.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform: (piece, controller) => {
        let rest = piece;
        if (line) {
          const end = piece.indexOf(0x0a);
          if (end === -1) {
            controller.enqueue(piece);
            return;
          }
          line = false;
          controller.enqueue(piece.subarray(0, end + 1));
          rest = piece.subarray(end + 1);
        }
        if (rest.byteLength >= left) {
          controller.enqueue(rest.subarray(0, left));
          left = 0;
          controller.error(new Error("The builder went away."));
          return;
        }
        left -= rest.byteLength;
        controller.enqueue(rest);
      },
    })
  );
  return new Response(body, {
    status: response.status,
    headers: response.headers,
  });
};

/** A piece of a large file's text: what it repeats. */
const largePiece = "a".repeat(1024 * 1024);

/**
 * A file of `bytes` bytes: `export const <name> = "aaa…";`, as the pieces
 * it streams in, never one string of it.
 */
const largeFile = (name: string, bytes: number): string[] => {
  const head = `export const ${name} = "`;
  const tail = '";\n';
  let left = bytes - head.length - tail.length;
  const pieces = [head];
  while (left > 0) {
    const size = Math.min(left, largePiece.length);
    pieces.push(size === largePiece.length ? largePiece : "a".repeat(size));
    left -= size;
  }
  pieces.push(tail);
  return pieces;
};

/** The SHA-256 of `pieces`, one after another, as hex. */
const sha256Of = (pieces: readonly string[]): string => {
  const hash = createHash("sha256");
  for (const piece of pieces) {
    hash.update(piece);
  }
  return hash.digest("hex");
};

/**
 * A page build of `entry` that comes to `bytes` bytes in all, as the
 * builder answers one (contract 2): two files of half of it each, and
 * the entry's file importing both, which exports their length. Streamed
 * a piece at a time.
 */
const largeBuild = (
  entry: string,
  bytes: number,
  version: string
): Response => {
  const half = Math.floor(bytes / 2);
  const parts = [largeFile("part1", half), largeFile("part2", half)];
  const [first = "", second = ""] = parts.map(sha256Of);
  const main = [
    `import { part1 } from "./${first}.js";\nimport { part2 } from "./${second}.js";\nexport const size = part1.length + part2.length;\nexport default size;\n`,
  ];
  const mainSha = sha256Of(main);
  const files = [...parts, main];
  const manifest = {
    files: files.map((pieces, at) => ({
      address: at === 2 ? mainSha : sha256Of(pieces),
      sha256: sha256Of(pieces),
      size: pieces.reduce((sum, piece) => sum + piece.length, 0),
      type: "js",
      imports: at === 2 ? [first, second] : [],
      kit: [],
    })),
    entries: {
      [entry]: {
        file: mainSha,
        exports: ["size", "default"],
        commonJs: false,
        whole: false,
      },
    },
    refused: {},
  };
  const encoder = new TextEncoder();
  const all = [[`${JSON.stringify(manifest)}\n`], ...files].flat();
  let at = 0;
  return new Response(
    new ReadableStream<Uint8Array>({
      pull: (controller) => {
        const piece = all[at];
        at += 1;
        if (piece === undefined) {
          controller.close();
          return;
        }
        controller.enqueue(encoder.encode(piece));
      },
    }),
    { status: 200, headers: { "x-builder-version": version } }
  );
};

/** What one runtime's builder answers and counts. */
interface BuilderState {
  version: string;
  /** `GET /version` answered with this status and nothing readable. */
  versionStatus: number | null;
  /** Each build answered with this instead of building. */
  build: Fixed | null;
  /** Each types request answered with this instead of gathering them. */
  typesAnswer: Fixed | null;
  /** The version each build's and types' answer names, other than `version`. */
  madeBy: string | null;
  /** Each build held until this is set false again. */
  hold: boolean;
  /** Each types request held until this is set false again. */
  holdTypes: boolean;
  /** Each ask of its version held until this is set false again. */
  holdVersions: boolean;
  /** Each 200 answer cut this many bytes into its files, past its manifest's line, its stream failing there. */
  cutAt: number | null;
  /** Each build answered with a page bundle of this many bytes in all (`largeBuild`). */
  large: { bytes: number } | null;
  /** How many times the version was asked for, and builds and types. */
  asked: number;
  builds: number;
  types: number;
  /** How many builds asked for each entry, by its name. */
  entries: Map<string, number>;
  /** How many types requests named each package the App depends on, by its name. */
  typed: Map<string, number>;
  /** The builds held, each let go by its function. */
  held: (() => void)[];
  /** The types requests held, each let go by its function. */
  heldTypes: (() => void)[];
  /** The asks of its version held, each let go by its function. */
  heldVersions: (() => void)[];
  /** What waits for the counts to reach what it waits for (`waited`). */
  waiting: (() => void)[];
}

/**
 * Each runtime's real builder, made on first use, its folder removed as
 * the process ends. One a runtime, as an install has its own: a builder
 * builds one at a time, so one shared by every Vitest worker would make
 * each file's builds wait behind every other file's.
 */
const builders = new WeakMap<
  object,
  Promise<(request: Request) => Promise<Response>>
>();

/** The builders' folders, each removed as the process ends. */
const workDirs: string[] = [];

const builderOf = async (
  runtime: object
): Promise<(request: Request) => Promise<Response>> => {
  const made =
    builders.get(runtime) ??
    (async () => {
      const workDir = mkdtempSync(path.join(tmpdir(), "grasp-core-builder-"));
      if (workDirs.length === 0) {
        process.once("exit", () => {
          for (const each of workDirs) {
            rmSync(each, { recursive: true, force: true });
          }
        });
      }
      workDirs.push(workDir);
      return builderServer({
        workDir,
        packagesUrl: await npmRegistryUrl(),
        limits: builderLimits,
      });
    })();
  builders.set(runtime, made);
  return await made;
};

/** The builder's version unless a test says otherwise. */
const runVersion = builderVersion();

const fresh = (): BuilderState => ({
  version: runVersion,
  versionStatus: null,
  build: null,
  typesAnswer: null,
  madeBy: null,
  hold: false,
  holdTypes: false,
  holdVersions: false,
  cutAt: null,
  large: null,
  asked: 0,
  builds: 0,
  types: 0,
  entries: new Map(),
  typed: new Map(),
  held: [],
  heldTypes: [],
  heldVersions: [],
  waiting: [],
});

/** Each runtime's state, by its Miniflare. */
const states = new WeakMap<object, BuilderState>();

const stateOf = (runtime: object): BuilderState => {
  const state = states.get(runtime) ?? fresh();
  states.set(runtime, state);
  return state;
};

/** Tells what waits on `state` that it changed; lets the held builds, types requests and version asks go unless held. */
const changed = (state: BuilderState): void => {
  if (!state.hold) {
    for (const release of state.held.splice(0)) {
      release();
    }
  }
  if (!state.holdTypes) {
    for (const release of state.heldTypes.splice(0)) {
      release();
    }
  }
  if (!state.holdVersions) {
    for (const release of state.heldVersions.splice(0)) {
      release();
    }
  }
  for (const check of state.waiting.splice(0)) {
    check();
  }
};

/**
 * Once `state`'s builds held, types requests held, version asks held and
 * version asks reach `held`, `heldTypes`, `heldVersions` and `asked`; or
 * once `signal` gives up on it, or `state` is no longer the runtime's
 * (`current`).
 */
const waited = async (
  state: BuilderState,
  {
    held,
    heldTypes,
    heldVersions,
    asked,
  }: { held: number; heldTypes: number; heldVersions: number; asked: number },
  signal: AbortSignal,
  current: () => boolean
): Promise<void> => {
  while (
    !signal.aborted &&
    current() &&
    (state.held.length < held ||
      state.heldTypes.length < heldTypes ||
      state.heldVersions.length < heldVersions ||
      state.asked < asked)
  ) {
    const { promise, resolve } = Promise.withResolvers<true>();
    const woken = (): void => {
      resolve(true);
    };
    state.waiting.push(woken);
    // Given up on by the test, or the builder reset: nothing waits on.
    signal.addEventListener("abort", woken, { once: true });
    try {
      // oxlint-disable-next-line no-await-in-loop -- until the next change
      await promise;
    } finally {
      signal.removeEventListener("abort", woken);
    }
  }
};

/** What a build is answered with in place of building, where a test set one: a fixed answer, or a large page bundle of the first of `entries`. */
const setAnswer = async (
  state: BuilderState,
  request: Request,
  entries: readonly string[]
): Promise<Response | undefined> => {
  if (state.build === null && state.large === null) {
    return undefined;
  }
  await request.body?.cancel();
  const version = state.madeBy ?? state.version;
  if (state.build !== null) {
    return answerOf(state.build, version);
  }
  const [entry = ""] = entries;
  return largeBuild(entry, state.large?.bytes ?? 0, version);
};

/** Core's `PACKAGE_BUILDER`, for the runtime `runtime` (its Miniflare). */
export const packageBuilderService = async (
  request: Request,
  runtime: object
): Promise<Response> => {
  const state = stateOf(runtime);
  const { pathname } = new URL(request.url);
  if (pathname === "/version") {
    state.asked += 1;
    const { promise, resolve } = Promise.withResolvers<true>();
    state.heldVersions.push(() => {
      resolve(true);
    });
    changed(state);
    await promise;
    return state.versionStatus === null
      ? Response.json({ version: state.version })
      : Response.json({ unavailable: true }, { status: state.versionStatus });
  }
  if (pathname === "/types") {
    state.types += 1;
    const { lock } = z
      .object({ lock: z.object({ direct: z.record(z.string(), z.string()) }) })
      .parse(await request.clone().json());
    for (const name of Object.keys(lock.direct)) {
      state.typed.set(name, (state.typed.get(name) ?? 0) + 1);
    }
    const { promise, resolve } = Promise.withResolvers<true>();
    state.heldTypes.push(() => {
      resolve(true);
    });
    changed(state);
    await promise;
    if (state.typesAnswer !== null) {
      await request.body?.cancel();
      return answerOf(state.typesAnswer, state.madeBy ?? state.version);
    }
  }
  if (pathname === "/build") {
    state.builds += 1;
    const { imports } = z
      .object({ imports: z.record(z.string(), z.unknown()) })
      .parse(await request.clone().json());
    for (const entry of Object.keys(imports)) {
      state.entries.set(entry, (state.entries.get(entry) ?? 0) + 1);
    }
    const { promise, resolve } = Promise.withResolvers<true>();
    state.held.push(() => {
      resolve(true);
    });
    changed(state);
    await promise;
    const instead = await setAnswer(state, request, Object.keys(imports));
    if (instead !== undefined) {
      return instead;
    }
  }
  const answer = await withVersion(
    await builderOf(runtime),
    state.madeBy ?? state.version
  )(request);
  return state.cutAt !== null && answer.status === 200
    ? cut(answer, state.cutAt)
    : answer;
};

/**
 * `PACKAGE_BUILDER_CONTROL`: POST sets a runtime's controls
 * (`controlsSchema`, `null` undoing one), DELETE undoes them all, GET
 * reads `{ builds, types, versions, entryBuilds, entryTypes }` (the builds that
 * asked for entry `?entry=`, and the types requests whose App depends on
 * the package of that name), once as many builds and types requests are
 * held, as many asks of its version held, and the version was asked for
 * as often as `?held=`, `?heldTypes=`, `?heldVersions=` and `?asked=` say.
 */
export const packageBuilderControl = async (
  request: Request,
  runtime: object
): Promise<Response> => {
  const state = stateOf(runtime);
  if (request.method === "DELETE") {
    states.set(runtime, fresh());
    // What a test before held goes on, as the builder it is now.
    state.hold = false;
    state.holdTypes = false;
    state.holdVersions = false;
    changed(state);
    return new Response(null, { status: 204 });
  }
  if (request.method === "POST") {
    Object.assign(
      state,
      Object.fromEntries(
        Object.entries(controlsSchema.parse(await request.json())).filter(
          ([, value]) => value !== undefined
        )
      )
    );
    changed(state);
    return new Response(null, { status: 204 });
  }
  const { searchParams } = new URL(request.url);
  await waited(
    state,
    {
      held: Number(searchParams.get("held") ?? 0),
      heldTypes: Number(searchParams.get("heldTypes") ?? 0),
      heldVersions: Number(searchParams.get("heldVersions") ?? 0),
      asked: Number(searchParams.get("asked") ?? 0),
    },
    request.signal,
    () => states.get(runtime) === state
  );
  return Response.json({
    builds: state.builds,
    types: state.types,
    versions: state.asked,
    entryBuilds: state.entries.get(searchParams.get("entry") ?? "") ?? 0,
    entryTypes: state.typed.get(searchParams.get("entry") ?? "") ?? 0,
  });
};
