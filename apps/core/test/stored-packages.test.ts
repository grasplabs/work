import { actorOf } from "@grasp-os/shared/audit";
import {
  packageErrors,
  packageLimits,
  storedPackageFormat,
  wholeEntry,
} from "@grasp-os/shared/packages";
import type { PackageImports } from "@grasp-os/shared/packages";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { createApp } from "../src/apps.ts";
import type { Acting } from "../src/auth/identity.ts";
import { cacheKeyOf } from "../src/build-cache.ts";
import { buildPackages, preparePackageTypes } from "../src/packages/build.ts";
import { decideDependency } from "../src/packages/requests.ts";
import { resolveDependencies } from "../src/packages/resolve.ts";
import {
  checkStorable,
  readsAtOnce,
  storedPackagesOf,
  storedReader,
} from "../src/packages/stored.ts";
import { artifactKey } from "../src/sealed-artifacts.ts";
import { codeOf } from "./built-packages.ts";
import {
  manifestEntry,
  named,
  publish,
  reportToOsv,
  rescanDue,
  rescannedUntil,
} from "./npm.ts";
import { person } from "./sealed-apps.ts";
import { outcome, unique } from "./sign-in.ts";

// Package versions stored once for every App (src/packages/stored.ts),
// and builds reading only the files they load: what a build reads, that a
// version is stored once an approved lock builds and never before, made
// again when it is gone or of another format, never used once changed in
// storage, read again when storage doesn't answer, never read once
// revoked, and how many storage reads a build has waiting at once.

/** Every entry taken whole. */
const whole = (entries: readonly string[]): PackageImports =>
  Object.fromEntries(entries.map((entry) => [entry, [wholeEntry]]));

/** A new App of a new builder's, its packages `names` asked for and approved, taking `entries`. */
const approvedApp = async (names: string[], entries?: string[]) => {
  const builder = await person("builder");
  const { id: app } = await createApp(env, builder, { name: `s-${unique()}` });
  const request = await resolveDependencies(env, builder, {
    app,
    purpose: "Chart the quarter.",
    dependencies: names.map((name) => ({ name, range: "^1.0.0" })),
    ...(entries === undefined ? {} : { entries }),
  });
  // What the approval tells the App's object reaches nothing: these tests
  // store and read packages as each asks, nothing in the background.
  const { APP_PREVIEWS: previews } = env;
  env.APP_PREVIEWS = new Proxy(previews, {
    get: (target, property): unknown => {
      const value: unknown = Reflect.get(target, property);
      if (property !== "getByName" || typeof value !== "function") {
        return typeof value === "function" ? value.bind(target) : value;
      }
      return (name: string): unknown =>
        new Proxy(Reflect.apply(value, target, [name]), {
          get: (stub, method): unknown =>
            method === "packagesApproved"
              ? async (): Promise<void> => {
                  await Promise.resolve();
                }
              : Reflect.get(stub, method),
        });
    },
  });
  try {
    await decideDependency(env, builder, request.id, {
      approved: true,
      graphHash: request.graphHash,
    });
  } finally {
    env.APP_PREVIEWS = previews;
  }
  return { builder, app, request };
};

/** The build of `app`'s approved graph `graphHash`, taken whole, by `builder`. */
const built = async (builder: Acting, app: string, graphHash: string) =>
  await buildPackages(
    env,
    actorOf(builder),
    { type: "app", id: app },
    graphHash,
    "browser",
    whole
  );

/** Where `integrity`'s stored blob is: its artifact's key and its size; undefined while it isn't stored. */
const storedAt = async (
  integrity: string
): Promise<{ key: string; size: number } | undefined> => {
  const row = await env.DB.prepare(
    `SELECT stored_packages.sha256 AS sha256, stored_packages.size AS size, sdk_artifacts.generation AS generation
     FROM stored_packages JOIN sdk_artifacts USING (sha256) WHERE integrity = ?`
  )
    .bind(integrity)
    .first<{ sha256: string; size: number; generation: string }>();
  return row === null
    ? undefined
    : { key: artifactKey(row.sha256, row.generation), size: row.size };
};

/** How many rows store `integrity`. */
const rowsOf = async (integrity: string): Promise<number> =>
  (await env.DB.prepare(
    "SELECT count(*) AS n FROM stored_packages WHERE integrity = ?"
  )
    .bind(integrity)
    .first<number>("n")) ?? 0;

/** The row storing `integrity`: its seal and format. */
const rowOf = async (integrity: string) =>
  await env.DB.prepare(
    "SELECT seal_id AS seal, format FROM stored_packages WHERE integrity = ?"
  )
    .bind(integrity)
    .first<{ seal: string; format: string }>();

/** The text of the deflated range `at`, `length` of the blob stored at `key`. */
const inflatedRange = async (
  key: string,
  { at, length }: { at: number; length: number }
): Promise<string> => {
  const object = await env.FILES.get(key, { range: { offset: at, length } });
  return await new Response(
    object?.body.pipeThrough(new DecompressionStream("deflate-raw"))
  ).text();
};

const rangeSchema = z.object({ at: z.number(), length: z.number() });

/**
 * What is stored for `integrity`, as the blob holds it: the index a build
 * reads (`text`, and its size as the row gives it, what a build counts),
 * its code's files and other files; and its declaration files, from their
 * own section (`types`, null where it stores none).
 */
const storedIndexOf = async (integrity: string) => {
  const stored = await storedAt(integrity);
  const row = await env.DB.prepare(
    `SELECT "index" AS indexed FROM stored_packages WHERE integrity = ?`
  )
    .bind(integrity)
    .first<{ indexed: string }>();
  const indexed = rangeSchema
    .extend({ size: z.number(), types: rangeSchema.nullable() })
    .parse(JSON.parse(row?.indexed ?? "{}"));
  const text = await inflatedRange(stored?.key ?? "", indexed);
  const types =
    indexed.types === null
      ? null
      : z
          .array(z.tuple([z.string()]).rest(z.unknown()))
          .parse(
            JSON.parse(await inflatedRange(stored?.key ?? "", indexed.types))
          );
  return {
    text,
    counted: indexed.size,
    ...z
      .object({
        files: z.array(z.tuple([z.string()]).rest(z.unknown())),
        others: z.array(z.string()),
      })
      .parse(JSON.parse(text)),
    types,
  };
};

/** How many objects `run` wrote to the artifact store. */
const artifactsWrittenDuring = async (
  run: () => Promise<unknown>
): Promise<number> => {
  const spied = vi.spyOn(env.FILES, "put");
  try {
    await run();
    return spied.mock.calls.filter(([key]) => key.startsWith("artifacts/"))
      .length;
  } finally {
    spied.mockRestore();
  }
};

/** Whether `run` warned of a stored package read back other than stored. */
const warnedCorruptDuring = async (
  run: () => Promise<unknown>
): Promise<boolean> => {
  const warned = vi.spyOn(console, "warn");
  try {
    await run();
    return warned.mock.calls.some(
      ([entry]: unknown[]) =>
        typeof entry === "object" &&
        entry !== null &&
        Reflect.get(entry, "event") === "packages.stored_corrupt"
    );
  } finally {
    warned.mockRestore();
  }
};

/**
 * Runs `run` with the artifact store's reads failing: the first `times`
 * of them, as storage that doesn't answer fails one.
 */
const readsFailingDuring = async <T>(
  times: number,
  run: () => Promise<T>
): Promise<T> => {
  const files = env.FILES;
  const get = files.get.bind(files);
  let failed = 0;
  const spied = vi
    .spyOn(files, "get")
    .mockImplementation(async (...args: Parameters<R2Bucket["get"]>) => {
      if (args[0].startsWith("artifacts/") && failed < times) {
        failed += 1;
        throw new Error("Storage didn't answer.");
      }
      return await get(...args);
    });
  try {
    return await run();
  } finally {
    spied.mockRestore();
  }
};

/**
 * What `run` read of the artifact store: each read's key and how many
 * bytes it asked for.
 */
const readsDuring = async <T>(
  run: () => Promise<T>
): Promise<{ answer: T; reads: { key: string; length: number }[] }> => {
  const spied = vi.spyOn(env.FILES, "get");
  try {
    const answer = await run();
    return {
      answer,
      reads: spied.mock.calls.flatMap(([key, options]) =>
        key.startsWith("artifacts/")
          ? [
              {
                key,
                length:
                  options !== undefined &&
                  "range" in options &&
                  options.range !== undefined &&
                  "length" in options.range
                    ? (options.range.length ?? 0)
                    : -1,
              },
            ]
          : []
      ),
    };
  } finally {
    spied.mockRestore();
  }
};

/** A package of 200 modules, and an entry `./one` that imports one of them. */
const manyModules = async (): Promise<string> => {
  const name = named("many");
  await publish({
    name,
    version: "1.0.0",
    manifest: {
      type: "module",
      license: "MIT",
      exports: { ".": "./index.js", "./one": "./one.js" },
    },
    files: {
      ...Object.fromEntries(
        Array.from({ length: 200 }, (_, at) => [
          `m${at}.js`,
          `export const v${at} = ${JSON.stringify(`module ${at} `)} + ${JSON.stringify(Array.from({ length: 300 }, (__, item) => (at * 7919 + item * 104_729) % 1_000_003))}.join();`,
        ])
      ),
      "index.js": Array.from(
        { length: 200 },
        (_, at) => `export * from "./m${at}.js";`
      ).join("\n"),
      "one.js": 'export { v7 } from "./m7.js";',
    },
  });
  return name;
};

describe("package versions stored for builds", () => {
  it("reads only the files a build loads: of a package of 200 modules, the index and the two its entry reaches", async () => {
    const name = await manyModules();
    const { builder, app, request } = await approvedApp(
      [name],
      [`${name}/one`]
    );
    const integrity = request.lock.packages[`${name}@1.0.0`]?.integrity ?? "";

    const { answer, reads } = await readsDuring(
      async () => await built(builder, app, request.graphHash)
    );
    const stored = await storedAt(integrity);
    const read = reads.reduce((total, { length }) => total + length, 0);

    expect({
      built: codeOf(answer.modules, answer.chunks, `${name}/one`).includes(
        "module 7 "
      ),
      other: codeOf(answer.modules, answer.chunks, `${name}/one`).includes(
        "module 8 "
      ),
      ofItsBlob: reads.every(({ key }) => key === stored?.key),
      // Its index, then `one.js` (read once to see it is an ES module, then
      // to build) and `m7.js`: at most four ranges, a small part of what
      // is stored.
      reads: reads.length <= 4,
      part: read * 10 < (stored?.size ?? 0),
    }).toStrictEqual({
      built: true,
      other: false,
      ofItsBlob: true,
      reads: true,
      part: true,
    });
  });

  it("stores a version once for every App that approves it, and builds each App the same files from it", async () => {
    const name = await manyModules();
    const first = await approvedApp([name]);
    const second = await approvedApp([name]);
    const integrity =
      first.request.lock.packages[`${name}@1.0.0`]?.integrity ?? "";

    const [one, two] = [
      await built(first.builder, first.app, first.request.graphHash),
      await built(second.builder, second.app, second.request.graphHash),
    ];

    expect({
      rows: await rowsOf(integrity),
      same:
        codeOf(one.modules, one.chunks, name) ===
        codeOf(two.modules, two.chunks, name),
      built: codeOf(one.modules, one.chunks, name).includes("module 199 "),
    }).toStrictEqual({ rows: 1, same: true, built: true });
  });

  it("stores a version a build finds missing, from its tarball, and builds the same files as before", async () => {
    const name = await manyModules();
    const { builder, app, request } = await approvedApp([name]);
    const integrity = request.lock.packages[`${name}@1.0.0`]?.integrity ?? "";
    const before = await built(builder, app, request.graphHash);
    await env.DB.prepare("DELETE FROM stored_packages WHERE integrity = ?")
      .bind(integrity)
      .run();

    const after = await built(builder, app, request.graphHash);

    expect({
      rows: await rowsOf(integrity),
      same:
        codeOf(after.modules, after.chunks, name) ===
        codeOf(before.modules, before.chunks, name),
    }).toStrictEqual({ rows: 1, same: true });
  });

  it("never uses a stored blob changed in storage, its files or its index: it is stored again from the tarball, and the build is what it was", async () => {
    const name = await manyModules();
    const { builder, app, request } = await approvedApp([name]);
    const integrity = request.lock.packages[`${name}@1.0.0`]?.integrity ?? "";
    const before = await built(builder, app, request.graphHash);
    const stored = await storedAt(integrity);
    if (stored === undefined) {
      throw new Error("Not stored.");
    }
    // Every byte but the length changed: its files and its index alike.
    const object = await env.FILES.get(stored.key);
    const bytes = new Uint8Array(
      (await object?.arrayBuffer()) ?? new ArrayBuffer(0)
    );
    await env.FILES.put(
      stored.key,
      bytes.map((byte) => (byte + 1) % 256)
    );
    const warned = vi.spyOn(console, "warn");

    const after = await built(builder, app, request.graphHash);
    const again = await env.FILES.get(stored.key);
    const restored = await again?.arrayBuffer();

    expect({
      same:
        codeOf(after.modules, after.chunks, name) ===
        codeOf(before.modules, before.chunks, name),
      noticed: warned.mock.calls.some(
        ([entry]: unknown[]) =>
          typeof entry === "object" &&
          entry !== null &&
          Reflect.get(entry, "event") === "packages.stored_corrupt"
      ),
      // Stored again: the same bytes as first stored.
      restored: restored?.byteLength,
    }).toStrictEqual({
      same: true,
      noticed: true,
      restored: bytes.byteLength,
    });
    warned.mockRestore();
  });

  it("keeps nothing of packages asked for and not approved: checked as they are asked for, denied or never decided, nothing is stored", async () => {
    const name = await manyModules();
    const builder = await person("builder");
    const [one, two] = [
      await createApp(env, builder, { name: `s-${unique()}` }),
      await createApp(env, builder, { name: `s-${unique()}` }),
    ];
    const ask = async (app: string) =>
      await resolveDependencies(env, builder, {
        app,
        purpose: "Chart the quarter.",
        dependencies: [{ name, range: "^1.0.0" }],
      });
    let integrity = "";

    const written = await artifactsWrittenDuring(async () => {
      // One never decided; one denied.
      const waiting = await ask(one.id);
      integrity = waiting.lock.packages[`${name}@1.0.0`]?.integrity ?? "";
      const denied = await ask(two.id);
      await decideDependency(env, builder, denied.id, {
        approved: false,
        graphHash: denied.graphHash,
      });
    });

    expect({ written, rows: await rowsOf(integrity) }).toStrictEqual({
      written: 0,
      rows: 0,
    });
  });

  it("stores a version whose package.json names dependencies the lock doesn't, under names npm takes and doesn't: the lock's are what it depends on", async () => {
    const name = named("odd-deps");
    await publish({
      name,
      version: "1.0.0",
      manifest: { type: "module", main: "index.js", license: "MIT" },
      entries: [
        manifestEntry(name, {
          type: "module",
          main: "index.js",
          dependencies: { JSONStream: "^1.0.0", "not a name!": "1.0.0" },
        }),
        { path: "package/index.js", content: "export const answer = 42;" },
      ],
    });
    const { builder, app, request } = await approvedApp([name]);

    const answer = await built(builder, app, request.graphHash);

    expect(
      codeOf(answer.modules, answer.chunks, name).includes("42")
    ).toBeTruthy();
  });

  it("stores a version again over a row of another format, or one whose index doesn't read, and builds the same files", async () => {
    const name = await manyModules();
    const { builder, app, request } = await approvedApp([name]);
    const integrity = request.lock.packages[`${name}@1.0.0`]?.integrity ?? "";
    const before = await built(builder, app, request.graphHash);
    const first = await rowOf(integrity);

    await env.DB.prepare(
      "UPDATE stored_packages SET format = ? WHERE integrity = ?"
    )
      .bind(`${storedPackageFormat}:before`, integrity)
      .run();
    const otherFormat = await built(builder, app, request.graphHash);
    const second = await rowOf(integrity);
    await env.DB.prepare(
      'UPDATE stored_packages SET "index" = ? WHERE integrity = ?'
    )
      .bind("{not json", integrity)
      .run();
    const unreadable = await built(builder, app, request.graphHash);
    const third = await rowOf(integrity);

    expect({
      same: [otherFormat, unreadable].map(
        ({ modules }) => modules[name] === before.modules[name]
      ),
      // Each stored again: a new seal, of this format, one row.
      seals: new Set([first?.seal, second?.seal, third?.seal]).size,
      formats: [first?.format, second?.format, third?.format],
      rows: await rowsOf(integrity),
    }).toStrictEqual({
      same: [true, true],
      seals: 3,
      formats: [storedPackageFormat, storedPackageFormat, storedPackageFormat],
      rows: 1,
    });
  });

  it("reads again what storage didn't answer, keeping the row: a read that fails is no corruption", async () => {
    const name = await manyModules();
    const { builder, app, request } = await approvedApp([name]);
    const integrity = request.lock.packages[`${name}@1.0.0`]?.integrity ?? "";
    const before = await built(builder, app, request.graphHash);
    const stored = await rowOf(integrity);
    let answer: Awaited<ReturnType<typeof built>> | undefined;
    let failing = "";

    // Twice: read a third time. Always: the build fails, and says so.
    const corrupt = await warnedCorruptDuring(async () => {
      answer = await readsFailingDuring(
        2,
        async () => await built(builder, app, request.graphHash)
      );
      failing = await readsFailingDuring(
        Number.POSITIVE_INFINITY,
        async () => await outcome(built(builder, app, request.graphHash))
      );
    });

    const after = await rowOf(integrity);

    expect({
      same: answer?.modules[name] === before.modules[name],
      failed: failing !== "ok",
      corrupt,
      kept: after?.seal === stored?.seal,
    }).toStrictEqual({ same: true, failed: true, corrupt: false, kept: true });
  });

  it("stores again a blob cut short in storage, before its index: a read past its end is no answer from storage, but a blob other than stored", async () => {
    const name = await manyModules();
    const { builder, app, request } = await approvedApp([name]);
    const integrity = request.lock.packages[`${name}@1.0.0`]?.integrity ?? "";
    const before = await built(builder, app, request.graphHash);
    const stored = await storedAt(integrity);
    if (stored === undefined) {
      throw new Error("Not stored.");
    }
    const first = await rowOf(integrity);
    // Its first kilobyte only: every file past it, and the index, gone.
    const object = await env.FILES.get(stored.key, {
      range: { offset: 0, length: 1024 },
    });
    await env.FILES.put(
      stored.key,
      new Uint8Array((await object?.arrayBuffer()) ?? new ArrayBuffer(0))
    );

    let after: Awaited<ReturnType<typeof built>> | undefined;
    const corrupt = await warnedCorruptDuring(async () => {
      after = await built(builder, app, request.graphHash);
    });
    const again = await rowOf(integrity);

    expect({
      same: after?.modules[name] === before.modules[name],
      corrupt,
      storedAgain: again?.seal !== first?.seal,
    }).toStrictEqual({ same: true, corrupt: true, storedAgain: true });
  });

  it("stores and checks on while another request's store never ends, as one whose request was cancelled: nothing waits for it", async () => {
    const [held, queued, next] = [
      await manyModules(),
      await manyModules(),
      await manyModules(),
    ];
    const asked = async (name: string) => {
      const { request } = await approvedApp([name]);
      return request.lock;
    };
    const [heldLock, queuedLock, nextLock] = [
      await asked(held),
      await asked(queued),
      await asked(next),
    ];
    // Storage that takes a blob's upload and doesn't end it until let
    // go: the request storing stops there, as one cancelled would.
    const uploading = Promise.withResolvers<null>();
    const uploads: { body: unknown; refuse: (error: Error) => void }[] = [];
    const letGo = new Error("Let go by the test.");
    let lettingGo = false;
    /** Ends `body`'s upload, refused, as storage would. */
    const refused = async (
      body: unknown,
      refuse: (error: Error) => void
    ): Promise<void> => {
      if (body instanceof ReadableStream) {
        await body.cancel(letGo);
      }
      refuse(letGo);
    };
    const neverEnds = {
      ...env,
      FILES: {
        get: env.FILES.get.bind(env.FILES),
        head: env.FILES.head.bind(env.FILES),
        put: async (_key: string, body: unknown): Promise<R2Object> => {
          const { promise, reject } = Promise.withResolvers<R2Object>();
          // Once the test lets go, an upload is refused as it comes.
          if (lettingGo) {
            await refused(body, reject);
          } else {
            uploads.push({ body, refuse: reject });
          }
          uploading.resolve(null);
          return await promise;
        },
      },
    };
    // Connect as it is, noting when the next request fetches its tarball.
    let fetching = false;
    const noting = {
      ...env,
      CONNECT: new Proxy(env.CONNECT, {
        get: (target, property): unknown =>
          property === "npmTarball"
            ? async (...args: Parameters<typeof target.npmTarball>) => {
                fetching = true;
                return await target.npmTarball(...args);
              }
            : Reflect.get(target, property),
      }),
    };

    // One stopped mid-store, one asked for after it, then the next.
    // What each stopped store came to, observed from the start: once let
    // go, it fails.
    const stopped = [
      outcome(storedPackagesOf(neverEnds, "app:held", heldLock)),
    ];
    await uploading.promise;
    stopped.push(
      outcome(storedPackagesOf(neverEnds, "app:queued", queuedLock))
    );
    const checking = checkStorable(noting, "app:next", nextLock);
    // The next looks up what is stored, then fetches its tarball, all
    // before storage answers a query asked after its own: it has gone on
    // by then, or it waits on the stopped ones.
    await scheduler.wait(0);
    await env.DB.prepare("SELECT 1").first();
    const wentOn = fetching;
    // Let go of the stopped ones, whatever they come to.
    lettingGo = true;
    for (const { body, refuse } of uploads) {
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      await refused(body, refuse);
    }
    await checking;
    const stored = await storedPackagesOf(env, "app:next", nextLock);
    const stoppedEnded = await Promise.all(stopped);

    expect({
      stoppedFailed: stoppedEnded.every((how) => how !== "ok"),
      wentOnBeforeTheStoppedEnded: wentOn,
      stored: [...stored.keys()],
    }).toStrictEqual({
      stoppedFailed: true,
      wentOnBeforeTheStoppedEnded: true,
      stored: [`${next}@1.0.0`],
    });
  });

  it("stores a version's declaration files beside its code for the type check, in a section of their own that costs a build nothing, and none, never refusing it, past what a version stores of them", async () => {
    const [typed, heavy] = [named("typed"), named("heavy-types")];
    await publish({
      name: typed,
      version: "1.0.0",
      manifest: { type: "module", main: "index.js", types: "index.d.ts" },
      files: {
        "index.js": "export const answer = 42;",
        "index.d.ts": "export declare const answer: number;",
        "lib/more.d.mts": "export {};",
        "README.md": "Typed.",
      },
    });
    await publish({
      name: heavy,
      version: "1.0.0",
      entries: [
        manifestEntry(heavy, { type: "module", main: "index.js" }),
        { path: "package/index.js", content: "export const answer = 42;" },
        { path: "package/index.d.ts", content: "export {};" },
        // More declarations than a version stores, in one file no build reads.
        {
          path: "package/huge.d.ts",
          zeros: packageLimits.typesBytes + 1024 * 1024,
        },
      ],
    });
    const { builder, app, request } = await approvedApp([typed, heavy]);
    const integrityOf = (name: string) =>
      request.lock.packages[`${name}@1.0.0`]?.integrity ?? "";

    const answer = await built(builder, app, request.graphHash);
    const [own, past] = [
      await storedIndexOf(integrityOf(typed)),
      await storedIndexOf(integrityOf(heavy)),
    ];

    expect({
      built: [typed, heavy].map((name) =>
        codeOf(answer.modules, answer.chunks, name).includes("42")
      ),
      own: {
        files: own.files.map(([path]) => path).toSorted(),
        types: own.types?.map(([path]) => path).toSorted(),
        others: own.others.toSorted(),
        // What a build reads and counts of it: its index alone, which
        // lists no declaration file: only the types section does.
        index: Object.keys(
          z.record(z.string(), z.unknown()).parse(JSON.parse(own.text))
        ).toSorted(),
        counted: own.counted === new TextEncoder().encode(own.text).byteLength,
      },
      past: { types: past.types, others: past.others.toSorted() },
    }).toStrictEqual({
      built: [true, true],
      own: {
        files: ["index.js", "package.json"],
        types: ["index.d.ts", "lib/more.d.mts"],
        others: ["README.md"],
        index: ["files", "manifest", "nested", "others"],
        counted: true,
      },
      past: { types: null, others: [] },
    });
  });

  it("reads a graph's types for the type check from its stored blobs, a blob changed in storage stored again from the tarball, and keeps them as one blob, made again once it is gone", async () => {
    const name = named("typed");
    const declared = "export declare const answer: number;\n";
    await publish({
      name,
      version: "1.0.0",
      manifest: { type: "module", main: "index.js", types: "index.d.ts" },
      files: {
        "index.js": "export const answer = 42;",
        "index.d.ts": declared,
      },
    });
    const { builder, app, request } = await approvedApp([name]);
    await built(builder, app, request.graphHash);
    const stored = await storedAt(
      request.lock.packages[`${name}@1.0.0`]?.integrity ?? ""
    );
    if (stored === undefined) {
      throw new Error("Not stored.");
    }
    const object = await env.FILES.get(stored.key);
    const bytes = new Uint8Array(
      (await object?.arrayBuffer()) ?? new ArrayBuffer(0)
    );
    await env.FILES.put(
      stored.key,
      bytes.map((byte) => (byte + 1) % 256)
    );
    const warned = vi.spyOn(console, "warn");
    /** Each file of the App's package types, a package.json by the types it names. */
    const filesOf = async () => {
      const types = await preparePackageTypes(env, app, request.graphHash);
      let offset = 0;
      return Object.fromEntries(
        (types?.files ?? []).map(([file, size]) => {
          const text = new TextDecoder().decode(
            types?.blob.subarray(offset, offset + size)
          );
          offset += size;
          return [
            file,
            file.endsWith("/package.json")
              ? z.object({ types: z.string() }).parse(JSON.parse(text)).types
              : text,
          ];
        })
      );
    };

    const first = await filesOf();
    const again = await env.FILES.get(stored.key);
    const restored = await again?.arrayBuffer();
    const noticed = warned.mock.calls.some(
      ([entry]: unknown[]) =>
        typeof entry === "object" &&
        entry !== null &&
        Reflect.get(entry, "event") === "packages.stored_corrupt"
    );
    warned.mockRestore();
    // The blob gone, its entry kept: made again.
    const key = await cacheKeyOf("package-types", [request.graphHash]);
    await env.FILES.delete(key.replace(/\.json$/u, ".blob"));
    const remade = await filesOf();

    const files = {
      [`${name}@1.0.0/package.json`]: "index.d.ts",
      [`${name}@1.0.0/index.d.ts`]: declared,
    };
    expect({
      first,
      noticed,
      restored: restored?.byteLength,
      remade,
    }).toStrictEqual({
      first: files,
      noticed: true,
      restored: bytes.byteLength,
      remade: files,
    });
  });

  it("never keeps a graph's types without a types-only package connect failed just now: the check fails, and the next one has them", async () => {
    const name = named("untyped");
    await publish({
      name,
      version: "1.0.0",
      manifest: { type: "module", main: "index.js" },
      files: { "index.js": "export const answer = 42;" },
    });
    await publish({
      name: `@types/${name}`,
      version: "1.0.0",
      manifest: { types: "index.d.ts" },
      files: { "index.d.ts": "export declare const answer: number;\n" },
    });
    const { app, request } = await approvedApp([name]);
    const down = {
      ...env,
      CONNECT: new Proxy(env.CONNECT, {
        get: (target, property): unknown =>
          property === "npmTarball"
            ? async (...args: Parameters<typeof target.npmTarball>) =>
                z
                  .object({ name: z.string() })
                  .parse(args[0])
                  .name.startsWith("@types/")
                  ? await Promise.reject(
                      packageErrors.create("package.registry_unavailable")
                    )
                  : await target.npmTarball(...args)
            : Reflect.get(target, property),
      }),
    };

    const failed = await outcome(
      preparePackageTypes(down, app, request.graphHash)
    );
    const types = await preparePackageTypes(env, app, request.graphHash);

    expect({
      failed,
      loose: types?.loose,
      files: types?.files.map(([file]) => file).toSorted(),
    }).toStrictEqual({
      failed: "package.registry_unavailable",
      loose: [],
      files: [
        `${name}@1.0.0/package.json`,
        `@types/${name}@1.0.0/index.d.ts`,
        `@types/${name}@1.0.0/package.json`,
      ].toSorted(),
    });
  });

  it("stores a version again whose declaration file is changed in storage, its index whole, and reads its types as they were", async () => {
    const name = named("typed");
    const declared = "export declare const answer: number;\n";
    await publish({
      name,
      version: "1.0.0",
      manifest: { type: "module", main: "index.js", types: "index.d.ts" },
      files: {
        "index.js": "export const answer = 42;",
        "index.d.ts": declared,
      },
    });
    const { builder, app, request } = await approvedApp([name]);
    await built(builder, app, request.graphHash);
    const integrity = request.lock.packages[`${name}@1.0.0`]?.integrity ?? "";
    const stored = await storedAt(integrity);
    const { types } = await storedIndexOf(integrity);
    const [at, length] = z
      .tuple([z.string(), z.number(), z.number(), z.number()])
      .rest(z.unknown())
      .transform((record) => [record[2], record[3]] as const)
      .parse(types?.[0]);
    if (stored === undefined) {
      throw new Error("Not stored.");
    }
    // The declaration file's bytes alone changed.
    const object = await env.FILES.get(stored.key);
    const bytes = new Uint8Array(
      (await object?.arrayBuffer()) ?? new ArrayBuffer(0)
    );
    await env.FILES.put(
      stored.key,
      bytes.map((byte, index) =>
        index >= at && index < at + length ? (byte + 1) % 256 : byte
      )
    );
    const warned = vi.spyOn(console, "warn");

    const read = await preparePackageTypes(env, app, request.graphHash);
    const noticed = warned.mock.calls.some(
      ([entry]: unknown[]) =>
        typeof entry === "object" &&
        entry !== null &&
        Reflect.get(entry, "event") === "packages.stored_corrupt"
    );
    warned.mockRestore();
    const again = await env.FILES.get(stored.key);
    const restored = new Uint8Array(
      (await again?.arrayBuffer()) ?? new ArrayBuffer(0)
    );
    let offset = 0;
    const files = Object.fromEntries(
      read.files.map(([file, size]) => {
        const text = new TextDecoder().decode(
          read.blob.subarray(offset, offset + size)
        );
        offset += size;
        return [file, text];
      })
    );

    expect({
      noticed,
      restored: restored.every((byte, index) => byte === bytes[index]),
      declared: files[`${name}@1.0.0/index.d.ts`],
    }).toStrictEqual({ noticed: true, restored: true, declared });
  });

  it("types a package loosely whose types reach a types-only package that can't be stored, never partly", async () => {
    const [name, shared] = [named("untyped"), named("shared-types")];
    await publish({
      name,
      version: "1.0.0",
      manifest: { type: "module", main: "index.js" },
      files: { "index.js": "export const answer = 42;" },
    });
    await publish({
      name: shared,
      version: "1.0.0",
      manifest: { types: "index.d.ts" },
      files: { "index.d.ts": "export type Answer = number;\n" },
    });
    await publish({
      name: `@types/${name}`,
      version: "1.0.0",
      manifest: { types: "index.d.ts", dependencies: { [shared]: "^1.0.0" } },
      files: {
        "index.d.ts": `import type { Answer } from "${shared}";\nexport declare const answer: Answer;\n`,
      },
    });
    const { app, request } = await approvedApp([name]);
    // No longer served, for good.
    const gone = {
      ...env,
      CONNECT: new Proxy(env.CONNECT, {
        get: (target, property): unknown =>
          property === "npmTarball"
            ? async (...args: Parameters<typeof target.npmTarball>) =>
                z.object({ name: z.string() }).parse(args[0]).name === shared
                  ? await Promise.reject(
                      packageErrors.create("package.not_found", {
                        package: shared,
                      })
                    )
                  : await target.npmTarball(...args)
            : Reflect.get(target, property),
      }),
    };

    const types = await preparePackageTypes(gone, app, request.graphHash);

    expect({ loose: types.loose }).toStrictEqual({ loose: [name] });
  });

  it("reads nothing stored of a graph revoked as malware: its build is refused first", async () => {
    const name = await manyModules();
    const { builder, app, request } = await approvedApp([name]);
    await reportToOsv(name, "1.0.0", "MAL-2026-40101");
    await rescannedUntil(request.id, rescanDue());

    const { answer, reads } = await readsDuring(
      async () => await outcome(built(builder, app, request.graphHash))
    );

    expect({ answer, reads: reads.length }).toStrictEqual({
      answer: "dependency.revoked",
      reads: 0,
    });
  });
});

/**
 * A bucket whose reads wait until let go, one blob of `size` bytes of
 * each byte's own value under any key: the reads it has waiting, and a
 * way to let the oldest go.
 */
const heldBucket = (size: number) => {
  const blob = Uint8Array.from({ length: size }, (_, at) => at % 251);
  const waiting: {
    range: { offset: number; length: number };
    go: () => void;
  }[] = [];
  let most = 0;
  const files = {
    head: async () => await Promise.resolve({ size }),
    get: async (
      _key: string,
      { range }: { range: { offset: number; length: number } }
    ) => {
      const { promise, resolve } = Promise.withResolvers<null>();
      waiting.push({
        range,
        go: () => {
          resolve(null);
        },
      });
      most = Math.max(most, waiting.length);
      await promise;
      return {
        arrayBuffer: async () =>
          await Promise.resolve(
            blob.slice(range.offset, range.offset + range.length).buffer
          ),
      };
    },
  };
  return {
    files,
    blob,
    waiting,
    most: () => most,
    /** Lets the oldest waiting read go, and its answers settle. */
    goOne: async () => {
      waiting.shift()?.go();
      await scheduler.wait(0);
    },
  };
};

describe("a build's reads of stored packages", () => {
  it(`has at most ${readsAtOnce} storage reads waiting at once, reads of one blob near each other going as one, each answered its part`, async () => {
    const bucket = heldBucket(4 * 1024 * 1024);
    const read = storedReader(
      bucket.files,
      new Map([
        ["a@1.0.0", { sha256: "a", generation: "1", size: 4 * 1024 * 1024 }],
      ])
    );
    // Twelve reads far apart, then ten side by side.
    const far = Array.from(
      { length: 12 },
      async (_, at) => await read("a@1.0.0", at * 200_000, 1000)
    );
    const near = Array.from(
      { length: 10 },
      async (_, at) => await read("a@1.0.0", 3_000_000 + at * 100, 100)
    );
    await scheduler.wait(0);
    const atFirst = bucket.waiting.length;
    while (bucket.waiting.length > 0) {
      // oxlint-disable-next-line no-await-in-loop -- one read let go at a time
      await bucket.goOne();
    }
    const answers = await Promise.all([...far, ...near]);

    expect({
      atFirst,
      most: bucket.most(),
      // The answers are the very bytes of each range.
      right: answers.every((bytes, at) => {
        const offset = at < 12 ? at * 200_000 : 3_000_000 + (at - 12) * 100;
        return bytes.every(
          (byte, index) => byte === bucket.blob[offset + index]
        );
      }),
    }).toStrictEqual({ atFirst: readsAtOnce, most: readsAtOnce, right: true });
  });

  it("merges reads of one blob waiting together into one range, and refuses a read of a package the build wasn't given or past its blob", async () => {
    const bucket = heldBucket(1024 * 1024);
    const read = storedReader(
      bucket.files,
      new Map([
        ["a@1.0.0", { sha256: "a", generation: "1", size: 1024 * 1024 }],
      ])
    );
    // Six reads hold every place; ten side by side wait behind them.
    const holding = Array.from(
      { length: readsAtOnce },
      async (_, at) => await read("a@1.0.0", at * 100_000, 10)
    );
    const near = Array.from(
      { length: 10 },
      async (_, at) => await read("a@1.0.0", 900_000 + at * 1000, 1000)
    );
    await scheduler.wait(0);
    await bucket.goOne();
    // The ten went as one read, now waiting.
    const merged = bucket.waiting.at(-1)?.range;
    while (bucket.waiting.length > 0) {
      // oxlint-disable-next-line no-await-in-loop -- one read let go at a time
      await bucket.goOne();
    }
    await Promise.all([...holding, ...near]);
    const refused = await Promise.allSettled([
      read("b@1.0.0", 0, 10),
      read("a@1.0.0", 1024 * 1024 - 5, 10),
    ]);

    expect({
      merged,
      refused: refused.map(({ status }) => status),
    }).toStrictEqual({
      merged: { offset: 900_000, length: 10_000 },
      refused: ["rejected", "rejected"],
    });
  });
});
