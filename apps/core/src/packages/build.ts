import { appCodeKind, sourceCode } from "@grasp-os/compiler";
import type { PackageTarget, PackageTypes } from "@grasp-os/compiler";
import { packageImportsOf } from "@grasp-os/runtime/definition";
import type { AuditActor } from "@grasp-os/shared/audit";
import { chunkBytes } from "@grasp-os/shared/chunks";
import { dependencyErrors, packageKey } from "@grasp-os/shared/dependencies";
import type { DependencySubject } from "@grasp-os/shared/dependencies";
import { sha256HexOfBytes } from "@grasp-os/shared/encoding";
import { errorFields, log } from "@grasp-os/shared/log";
import {
  entryPackage,
  packageBuildAnswerSchema,
  packageErrors,
  packageTypesAnswerSchema,
  packageTypesBlobSchema,
  packageTypesLockSchema,
  packageTypesSchema,
  isTooLargeSentence,
  tooLargeSentence,
  tooLargeThroughSentence,
} from "@grasp-os/shared/packages";
import type {
  GraspLock,
  PackageBuildAnswer,
  PackageImports,
  PackageTypesLock,
} from "@grasp-os/shared/packages";
import { waitUntil } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { auditedBatch, outboxed } from "../audit-outbox.ts";
import type { OutboxEnv } from "../audit-outbox.ts";
import {
  cacheKeyOf,
  keepInCache,
  readCache,
  writeCache,
} from "../build-cache.ts";
import type { CacheEnv } from "../build-cache.ts";
import { packageTypes } from "../db/core/schema.ts";
import { PlatformBoundError, platformRunner } from "../platform-sandbox.ts";
import type { PlatformEnv, PlatformRunner } from "../platform-sandbox.ts";
import { SandboxUnavailableError, sessionHost } from "../sandboxed.ts";
import {
  approvedLock,
  auditTargetOf,
  auditTypesMalware,
  latestApproval,
} from "./approvals.ts";
import { resolveTypes, typesWithout } from "./graph.ts";
import { scanPackages } from "./malware.ts";
import { cleanScanMaxAgeMs } from "./rescan.ts";
import {
  StoreRefusedError,
  abortUpload,
  checkStorable,
  finishUpload,
  forgetStored,
  startUpload,
  storedPackagesOf,
  storedReader,
  storedTypesOnlyOf,
  storedVersions,
} from "./stored.ts";
import type { RangeReads, Stored, StoredEnv, Upload } from "./stored.ts";

/** What building an approved graph reads from core's env. */
export type PackageBuildEnv = StoredEnv & CacheEnv & OutboxEnv;

// Building an approved graph: each package version stored once from its
// tarball, checked against the lock's integrity (stored.ts), then each
// package the App's code reaches bundled on its own into one module, down
// to what the App and the packages that import it take of it
// (`builtPackages`), by the package builder
// (packages/compiler/src/packages), reading only the files it loads, in
// an isolate of its own: on
// Cloudflare a Dynamic Worker whose CPU the runtime bounds, with no
// network or bindings; on-prem the sandbox host, whose supervisor bounds
// it; nowhere else (`sessionHost` refuses). What
// could go wrong, and what stops it:
//
// - Building what nobody approved: the lock comes from the approval alone
//   (`approvedLock`); a graph that is pending, denied or revoked builds
//   nothing.
// - Other bytes than approved: each tarball's SHA-512 must be the lock's
//   integrity, the one the approval's hash covers, before it is stored;
//   a build reads only its lock's packages, each read checked against
//   what was stored (stored.ts).
// - A version reported as malware since it was approved: the clock scans
//   every approval again (rescan.ts) and revokes its graph at once on a
//   report. A build asks neither source itself: it uses a graph only
//   while the approval's last clean scan is at most `cleanScanMaxAgeMs`
//   old, and is refused, logged as an error, past it.
// - What the builder answers: its code is Grasp's, but it handled hostile
//   bytes, so its answer is checked like any input.
//
// - A cached build standing in for governance: a package's built bytes
//   may come from the build cache (`buildOneCached`), keyed by its
//   version's integrity and its dependencies' versions; the approval, its
//   last clean scan's age and the audit are checked on every build all
//   the same.

/**
 * Most bytes of files core takes from the sandbox host for one build:
 * held whole in memory twice (its pieces, then joined), so well under an
 * isolate's memory.
 */
const maxModuleBytes = 8 * 1024 * 1024;

/** `chunks`, in order, as one. */
const joined = (chunks: readonly Uint8Array[]): Uint8Array => {
  const bytes = new Uint8Array(
    chunks.reduce((total, chunk) => total + chunk.byteLength, 0)
  );
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return bytes;
};

/**
 * What the package builder answers for building package version `key`
 * of `lock` from its packages as stored (`stored`), for `target`, each
 * entry down to what is taken of it (`taken`; `app`, what the App's own
 * code takes), in `runner`'s builder (one per graph's build, its
 * packages built in it one after another): its files, or why not;
 * checked by its caller. The builder reads
 * the stored files it loads through `storedReader`, and writes each file
 * it built back a piece at a time, wherever it runs: on the sandbox host
 * neither fits one of a session's messages.
 */
export const runBuilder = async (
  env: PlatformEnv & { FILES: RangeReads },
  runner: PlatformRunner,
  lock: GraspLock,
  stored: ReadonlyMap<string, Stored>,
  target: PackageTarget,
  key: string,
  taken: PackageImports,
  app: PackageImports
): Promise<unknown> => {
  const written = new Map<string, Uint8Array[]>();
  let bytes = 0;
  const write = (file: unknown, piece: unknown): void => {
    if (typeof file !== "string" || !(piece instanceof Uint8Array)) {
      throw new TypeError("A piece of a module isn't in its shape.");
    }
    bytes += piece.byteLength;
    if (bytes > maxModuleBytes) {
      throw new RangeError("The modules are larger than a build holds.");
    }
    written.set(file, [...(written.get(file) ?? []), piece]);
  };
  const answer = await runner.run("package-builder", "build", [
    lock,
    Object.fromEntries([...stored].map(([at, { index }]) => [at, index])),
    storedReader(env.FILES, stored),
    write,
    target,
    key,
    taken,
    app,
  ]);
  const parsed = packageBuildAnswerSchema.safeParse(answer);
  if (!parsed.success || !parsed.data.ok) {
    return answer;
  }
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
  const read = (files: Record<string, string>) =>
    Object.fromEntries(
      Object.keys(files).map((file) => [
        file,
        decoder.decode(joined(written.get(file) ?? [])),
      ])
    );
  return {
    ...parsed.data,
    modules: read(parsed.data.modules),
    chunks: read(parsed.data.chunks),
  };
};

/**
 * What a build of an approved graph's packages makes: the module of each
 * entry the App imports, or why not, and every file of the packages they
 * reach, each package's module and the chunks it loads as it runs, which
 * import each other by file.
 */
interface Bundled {
  modules: Record<string, string>;
  chunks: Record<string, string>;
  /** Each entry file a package's one module holds, by the file other files import (`packageFileOf`). */
  aliases: Record<string, string>;
  refused: Record<string, string[]>;
  /** When a package of it stopped the builder, if one did (`stoppedRetryMs`). */
  stoppedAt?: number;
}

/** `Bundled`, as the build cache keeps it. */
const bundledSchema = z.object({
  modules: z.record(z.string(), z.string()),
  chunks: z.record(z.string(), z.string()),
  aliases: z.record(z.string(), z.string()),
  refused: z.record(z.string(), z.array(z.string())),
  stoppedAt: z.number().optional(),
});

/** One package version's build, as the builder answers it (`packageBuildAnswerSchema`). */
const builtSchema = z.object({
  modules: z.record(z.string(), z.string()),
  chunks: z.record(z.string(), z.string()),
  aliases: z.record(z.string(), z.string()),
  refused: z.record(z.string(), z.array(z.string())),
  imports: z.record(z.string(), z.record(z.string(), z.array(z.string()))),
  /** When it stopped the builder, for a refusal of that (`stoppedRetryMs`). */
  stoppedAt: z.number().optional(),
});
type Built = z.infer<typeof builtSchema>;

/**
 * The plain refusal of `lock`'s packages past a limit (`limit`, `fact`):
 * `dependency.too_large`, naming one of `asked` (the App's own packages
 * unless said): the one that brings package `key` in, or, for the graph
 * as a whole, the largest by what its packages store (`sizes`).
 */
const tooLargeFor =
  (
    lock: GraspLock,
    asked: readonly string[],
    sizes: ReadonlyMap<string, number> = new Map()
  ) =>
  (limit: string, fact: string, key?: string) => {
    // What each package asked for brings, and what those store.
    const brings = asked.toSorted().map((asking) => {
      const keys = new Set<string>();
      const visit = (name: string, version: string | undefined) => {
        const at = `${name}@${version}`;
        if (version !== undefined && !keys.has(at)) {
          keys.add(at);
          for (const [next, its] of Object.entries(
            lock.packages[at]?.dependencies ?? {}
          )) {
            visit(next, its);
          }
        }
      };
      visit(asking, lock.direct[asking]);
      const bytes = [...keys].reduce(
        (total, at) => total + (sizes.get(at) ?? 0),
        0
      );
      return { name: asking, keys, bytes };
    });
    const one = brings.find(({ keys }) => key !== undefined && keys.has(key));
    const [largest] = brings.toSorted((a, b) => b.bytes - a.bytes);
    // Never empty: what is checked or built asks for a package.
    const name = (one ?? largest)?.name ?? "";
    return Object.assign(
      dependencyErrors.create("dependency.too_large", {
        package: name,
        limit,
        fact,
      }),
      { message: tooLargeSentence(name) }
    );
  };

/** Why the package builder's stop isn't the packages', for its caller to try again. */
const sandboxStopped = (error: PlatformBoundError): SandboxUnavailableError =>
  new SandboxUnavailableError(
    `The package builder was stopped before it finished: ${error.message}`,
    { cause: error }
  );

/**
 * What `storing` answers, storing or checking `lock`'s packages
 * (stored.ts). One that can't be stored is `dependency.too_large` past a
 * limit, naming one of `asked`, else `package.refused`.
 */
const refusedAs = async <Answer>(
  lock: GraspLock,
  asked: readonly string[],
  storing: () => Promise<Answer>
): Promise<Answer> => {
  try {
    return await storing();
  } catch (error) {
    if (error instanceof StoreRefusedError) {
      throw error.limit === undefined
        ? packageErrors.create("package.refused", {
            refusals: [...error.refusals],
          })
        : tooLargeFor(lock, asked, error.sizes)(
            error.limit,
            error.refusals.join(" "),
            error.key
          );
    }
    if (error instanceof PlatformBoundError) {
      // A stop storing one package is that package's whatever the load;
      // one the load can cause is the sandbox's, to try again.
      if (error.own) {
        throw tooLargeFor(lock, asked)(
          "build",
          "The package builder stopped on it: it took more memory or time than it has."
        );
      }
      throw sandboxStopped(error);
    }
    throw error;
  }
};

/** The stored versions of a graph's lock as its build reaches them (`storedVersions`), a refusal to store one said as `refusedAs` says it. */
const storedOnce = (
  env: PackageBuildEnv,
  whose: string,
  lock: GraspLock
): ReturnType<typeof storedVersions> => {
  const asked = Object.keys(lock.direct);
  const versions = storedVersions(env, whose, lock);
  return {
    of: async (key) =>
      await refusedAs(lock, asked, async () => await versions.of(key)),
    forget: versions.forget,
  };
};

/**
 * Package version `key` of `lock`, built for `target` from its packages
 * as stored (`stored`), each entry down to what is taken of it (`taken`;
 * `app`, what the App's own code takes), in the package builder's
 * isolate (`runner`). A builder stopped on it (memory or time, a memory
 * stop in a fresh builder too: platform-sandbox.ts) refuses each of its
 * entries as too large to use, kept in the build cache as any refusal:
 * the App's other packages build all the same, and the next write
 * doesn't build it again. A stored package
 * read back other than it was stored is stored again from its tarball,
 * and the build run again, once.
 */
const buildOne = async (
  env: PackageBuildEnv,
  stored: ReturnType<typeof storedVersions>,
  runner: PlatformRunner,
  lock: GraspLock,
  target: PackageTarget,
  key: string,
  taken: PackageImports,
  app: PackageImports
): Promise<Built> => {
  const build = async (): Promise<PackageBuildAnswer | undefined> => {
    const versions = new Map([[key, await stored.of(key)]]);
    let answer: unknown;
    try {
      answer = await runBuilder(
        env,
        runner,
        lock,
        versions,
        target,
        key,
        taken,
        app
      );
    } catch (error) {
      if (!(error instanceof PlatformBoundError)) {
        throw error;
      }
      if (error.own) {
        log.warn("packages.build_stopped", {
          package: key,
          verdict: error.verdict,
        });
        return undefined;
      }
      throw sandboxStopped(error);
    }
    const built = packageBuildAnswerSchema.safeParse(answer);
    if (!built.success) {
      throw new Error("The package builder answered in another shape.");
    }
    return built.data;
  };
  let built = await build();
  if (built?.ok === false) {
    log.warn("packages.stored_corrupt", { packages: built.corrupt.join(" ") });
    await stored.forget(built.corrupt);
    built = await build();
    if (built?.ok === false) {
      throw new Error(
        `Stored packages read back other than stored: ${built.corrupt.join(", ")}`
      );
    }
  }
  if (built === undefined) {
    const name = lock.packages[key]?.name ?? key;
    return {
      modules: {},
      chunks: {},
      aliases: {},
      refused: Object.fromEntries(
        Object.keys(taken).map((entry) => [entry, [tooLargeSentence(name)]])
      ),
      imports: {},
      stoppedAt: Date.now(),
    };
  }
  const { ok: _, ...answer } = built;
  if (
    Object.keys(taken).some(
      (entry) =>
        !Object.hasOwn(answer.refused, entry) &&
        Object.hasOwn(app, entry) &&
        !Object.hasOwn(answer.modules, entry)
    )
  ) {
    throw new Error("The package builder left out an entry.");
  }
  return answer;
};

/**
 * How long a graph's build that holds a refusal of a package that
 * stopped the builder (CPU, or memory in a fresh builder too) is kept
 * before it is built again: what stops a builder may also be how busy the
 * machine was, so a person is held to it for minutes at most, while every
 * write meanwhile is a read. The package's own build is never kept with
 * such a refusal (`buildOneCached`): an App whose imports change builds
 * it again, and another App never meets it.
 */
const stoppedRetryMs = 10 * 60 * 1000;

/**
 * What the build cache keeps under `key` for an answer (`schema`) that
 * may hold a refusal of a stopped builder (`stoppedAt`), else made
 * (`make`) and kept: one with such a refusal only where `keepStopped`,
 * and made again once older than `stoppedRetryMs`.
 */
const throughCacheRetryingStops = async <Answer extends { stoppedAt?: number }>(
  env: PackageBuildEnv,
  key: string,
  schema: z.ZodType<Answer>,
  make: () => Promise<Answer>,
  keepStopped: boolean
): Promise<Answer> => {
  const kept = await readCache(env, key);
  const parsed =
    kept === undefined ? undefined : schema.safeParse(JSON.parse(kept));
  if (
    parsed?.success === true &&
    (parsed.data.stoppedAt === undefined ||
      Date.now() - parsed.data.stoppedAt < stoppedRetryMs)
  ) {
    return parsed.data;
  }
  const made = await make();
  if (keepStopped || made.stoppedAt === undefined) {
    keepInCache(env, [[key, JSON.stringify(made)]]);
  }
  return made;
};

/**
 * `buildOne`, its answer kept in the build cache under what decides it:
 * the package version and its integrity, its dependencies in the lock
 * (whose entries' files its files import), `target`, what is taken of
 * each entry, and what of that the App's own code takes (which entries
 * get a module of the App's, and whether a name an entry lacks is the
 * App's to be refused for or a package's): the same package taken the
 * same way makes the same files, whichever App asked first, and a name
 * taken anew builds that package alone again.
 */
const buildOneCached = async (
  env: PackageBuildEnv,
  stored: ReturnType<typeof storedVersions>,
  runner: PlatformRunner,
  lock: GraspLock,
  target: PackageTarget,
  key: string,
  taken: PackageImports,
  app: PackageImports
): Promise<Built> => {
  const locked = lock.packages[key];
  return await throughCacheRetryingStops(
    env,
    await cacheKeyOf("package-build", [
      key,
      locked?.integrity,
      Object.entries(locked?.dependencies ?? {}).toSorted(([a], [b]) =>
        a < b ? -1 : 1
      ),
      target,
      taken,
      app,
    ]),
    builtSchema,
    async () =>
      await buildOne(env, stored, runner, lock, target, key, taken, app),
    false
  );
};

/** The most times one package is built again in one graph's build, as what other packages take of it grows. */
const maxRebuilds = 3;

/** Why entries of a package aren't built when what the packages take of each other doesn't settle. */
const unsettled = (key: string): string =>
  `${key} and the packages that import it take more of each other with every build, more than a build follows.`;

/**
 * `taken` (by package key, then entry) with `more` added: the keys whose
 * names grew.
 */
const takenWith = (
  taken: Map<string, Map<string, Set<string>>>,
  more: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>>
): string[] =>
  Object.entries(more).flatMap(([key, entries]) => {
    const has = taken.get(key) ?? new Map<string, Set<string>>();
    taken.set(key, has);
    let grew = false;
    for (const [entry, names] of Object.entries(entries)) {
      const given = has.get(entry) ?? new Set<string>();
      has.set(entry, given);
      for (const name of names) {
        grew ||= !given.has(name);
        given.add(name);
      }
    }
    return grew ? [key] : [];
  });

/** `entries` (entry to names), sorted by entry and name, as the builder and the cache take them. */
const sortedImports = (
  entries: ReadonlyMap<string, ReadonlySet<string>> | undefined
): PackageImports =>
  Object.fromEntries(
    [...(entries ?? [])]
      .toSorted(([a], [b]) => (a < b ? -1 : 1))
      .map(([entry, names]) => [entry, [...names].toSorted()])
  );

/** What the App's code takes of `lock`'s entries (`imports`), by package key, then entry. */
const appTakenOf = (
  lock: GraspLock,
  imports: PackageImports
): Map<string, Map<string, Set<string>>> => {
  const app = new Map<string, Map<string, Set<string>>>();
  for (const [entry, names] of Object.entries(imports)) {
    const name = entryPackage(entry);
    const version = Object.hasOwn(lock.direct, name)
      ? lock.direct[name]
      : undefined;
    if (version !== undefined && lock.entries.includes(entry)) {
      const key = `${name}@${version}`;
      const entries = app.get(key) ?? new Map<string, Set<string>>();
      entries.set(entry, new Set(names));
      app.set(key, entries);
    }
  }
  return app;
};

/** Each package of `lock` reached from `keys`, by its place: each before every package it imports. */
const rankOf = (
  lock: GraspLock,
  keys: Iterable<string>
): Map<string, number> => {
  const order: string[] = [];
  const seen = new Set<string>();
  const visit = (key: string): void => {
    if (!seen.has(key)) {
      seen.add(key);
      for (const [name, version] of Object.entries(
        lock.packages[key]?.dependencies ?? {}
      )) {
        visit(`${name}@${version}`);
      }
      order.push(key);
    }
  };
  for (const key of [...keys].toSorted()) {
    visit(key);
  }
  return new Map(order.toReversed().map((key, at) => [key, at]));
};

/**
 * Why a package built can't load: the entry of another package it
 * imports whose build was refused (`entry`), and why that was (`why`),
 * as that package said, or as the one it couldn't load without said.
 */
interface Failing {
  entry: string;
  why: string[];
}

/**
 * Which packages built (`answers`) can't load, and why (`Failing`): one
 * that imports an entry whose build was refused, then each that imports
 * one that can't, until none is added.
 */
const failingOf = (
  answers: ReadonlyMap<string, Built>
): Map<string, Failing> => {
  const failing = new Map<string, Failing>();
  const whyOf = (its: Built["imports"]): Failing | undefined => {
    for (const [dependency, entries] of Object.entries(its)) {
      const through = failing.get(dependency);
      if (through !== undefined) {
        return through;
      }
      const refused = answers.get(dependency)?.refused ?? {};
      for (const entry of Object.keys(entries)) {
        const why = refused[entry];
        if (why !== undefined && why.length > 0) {
          return { entry, why };
        }
      }
    }
    return undefined;
  };
  for (let added = true; added;) {
    added = false;
    for (const [key, { imports: its }] of answers) {
      const why = failing.has(key) ? undefined : whyOf(its);
      if (why !== undefined) {
        failing.set(key, why);
        added = true;
      }
    }
  }
  return failing;
};

/**
 * Why the App's import of `entry` is refused where its package can't
 * load without another package's entry (`Failing`): said of the entry
 * the App imports, and what it can do, as the agent reads it. Too large:
 * import fewer names from it, or a lighter package
 * (`tooLargeThroughSentence`). Anything else, what that package said.
 */
const failingWhy = (
  entry: string,
  { entry: needed, why }: Failing
): string[] =>
  why.every((reason) => isTooLargeSentence(reason))
    ? [tooLargeThroughSentence(entryPackage(needed), entry)]
    : why.map(
        (reason) => `${entry} needs ${needed}, which can't be built: ${reason}`
      );

/** `record`'s entries sorted by key. */
const sortedRecord = <Value>(
  record: Record<string, Value>
): Record<string, Value> =>
  Object.fromEntries(
    Object.entries(record).toSorted(([a], [b]) => (a < b ? -1 : 1))
  );

/**
 * Each package version of `lock` the App's code reaches, built for
 * `target` (`build`, one at a time), down to what the App takes of its
 * entries (`imports`) and what each package built takes of the packages
 * it imports, which their builds then give. Packages are built in the
 * lock's order, those that import a package before it, so each is built
 * once what all its importers take is known; one whose names grow later
 * (packages that import each other) is built again, at most
 * `maxRebuilds` times, then refused (`unsettled`).
 *
 * An entry the App imports is refused where its own build refused it,
 * or where its package, or one it reaches, imports an entry whose build
 * was refused: it couldn't load (`failingOf`, `failingWhy`). Every file
 * of every package built is answered, each package's files named for it,
 * so files never meet; a package that can't load is none of them.
 */
const builtPackages = async (
  lock: GraspLock,
  imports: PackageImports,
  build: (
    key: string,
    taken: PackageImports,
    app: PackageImports
  ) => Promise<Built>
): Promise<Bundled> => {
  const app = appTakenOf(lock, imports);
  const rank = rankOf(lock, app.keys());
  const taken = new Map<string, Map<string, Set<string>>>();
  takenWith(
    taken,
    Object.fromEntries(
      [...app].map(([key, entries]) => [key, sortedImports(entries)])
    )
  );
  const answers = new Map<string, Built>();
  const builds = new Map<string, number>();
  const pending = new Set(app.keys());
  const firstPending = (): string | undefined => {
    const [first] = [...pending].toSorted(
      (a, b) => (rank.get(a) ?? 0) - (rank.get(b) ?? 0)
    );
    return first;
  };
  for (let key = firstPending(); key !== undefined; key = firstPending()) {
    pending.delete(key);
    const times = (builds.get(key) ?? 0) + 1;
    builds.set(key, times);
    const wanted = sortedImports(taken.get(key));
    const answer: Built =
      times > maxRebuilds
        ? {
            modules: {},
            chunks: {},
            aliases: {},
            refused: Object.fromEntries(
              Object.keys(wanted).map((entry) => [entry, [unsettled(key)]])
            ),
            imports: {},
          }
        : // oxlint-disable-next-line no-await-in-loop -- one package after another: each says what the next takes
          await build(key, wanted, sortedImports(app.get(key)));
    answers.set(key, answer);
    for (const grown of takenWith(taken, answer.imports)) {
      pending.add(grown);
    }
  }
  const failing = failingOf(answers);
  const bundled: Bundled = {
    modules: {},
    chunks: {},
    aliases: {},
    refused: {},
  };
  const stopped = [...answers.values()].flatMap(({ stoppedAt }) =>
    stoppedAt === undefined ? [] : [stoppedAt]
  );
  for (const [key, answer] of answers) {
    const why = failing.get(key);
    // A package that can't load is none of the build's files: they import
    // an entry that was never built.
    if (why === undefined) {
      Object.assign(bundled.chunks, answer.chunks);
      Object.assign(bundled.aliases, answer.aliases);
    }
    for (const [entry, reasons] of Object.entries(answer.refused)) {
      if (app.get(key)?.has(entry) === true) {
        bundled.refused[entry] = reasons;
      }
    }
    for (const [entry, module] of Object.entries(answer.modules)) {
      if (why === undefined) {
        bundled.modules[entry] = module;
      } else {
        bundled.refused[entry] = failingWhy(entry, why);
      }
    }
  }
  return {
    modules: sortedRecord(bundled.modules),
    chunks: sortedRecord(bundled.chunks),
    aliases: sortedRecord(bundled.aliases),
    refused: sortedRecord(bundled.refused),
    ...(stopped.length > 0 ? { stoppedAt: Math.min(...stopped) } : {}),
  };
};

/**
 * Checks, as `subject`'s packages are asked for (`asked`, by name), that
 * `lock` can be built at all, keeping nothing: every tarball not stored
 * yet fetched against its integrity, within the size limits and, all of
 * them, within what one request may download, then stored by the package
 * builder within what one version may unpack to and store, and the
 * result let go (`checkStorable`): a version is stored only once a lock
 * naming it is approved, as it first builds. Past a limit it is
 * `dependency.too_large`, naming the
 * asked package to change; a builder that couldn't be reached is
 * `dependency.unchecked`, to try again. What it can't know is decided at
 * build, and refused there the same way: what each entry the App imports
 * loads, and the bundler's memory.
 */
export const checkPackages = async (
  env: PackageBuildEnv,
  subject: DependencySubject,
  lock: GraspLock,
  asked: readonly string[]
): Promise<void> => {
  // Each check holds one tarball at a time, as a first build storing
  // does, and waits on no other request: a cancelled one never runs its
  // continuations, so a count of checks under way would never come down.
  try {
    // Without a sandbox to build in, as a build would be: unavailable.
    sessionHost(env);
    await refusedAs(lock, asked, async () => {
      await checkStorable(env, `${subject.type}:${subject.id}`, lock);
    });
  } catch (error) {
    throw error instanceof SandboxUnavailableError
      ? dependencyErrors.create("dependency.unchecked")
      : error;
  }
};

/**
 * Each entry of `subject`'s current approved graph `graphHash` the App
 * takes, as a module of its own for `target` on the module of its
 * package, and every package's files (`builtPackages`), down to what
 * `taken` says is taken of each of the graph's entries (`PackageImports`),
 * audited as an install by `actor` (`dependency.built`); and the approval
 * it stands on, which must have been found clean at most
 * `cleanScanMaxAgeMs` ago (`package.scan_overdue` past it). With
 * `cached`, each package's build may come from, and go to, the build
 * cache (`buildOneCached`): the approval and its scan's age are checked,
 * and the build audited, all the same.
 */
export const buildPackages = async (
  env: PackageBuildEnv,
  actor: AuditActor,
  subject: DependencySubject,
  graphHash: string,
  target: PackageTarget,
  taken: (entries: readonly string[]) => PackageImports,
  cached = false
): Promise<Bundled & { approval: string }> => {
  // Refused at once where nothing bounds the builder, before any tarball
  // is fetched.
  sessionHost(env);
  const { approval, lock, scannedAt } = await approvedLock(
    env,
    subject,
    graphHash
  );
  if (
    scannedAt === undefined ||
    Date.now() - scannedAt.getTime() > cleanScanMaxAgeMs
  ) {
    // No rescan of it has succeeded for that long: staff's to see.
    log.error("dependencies.scan_overdue", {
      [subject.type]: subject.id,
      approval,
      graphHash,
      scannedAt: scannedAt?.toISOString(),
    });
    throw packageErrors.create("package.scan_overdue");
  }
  const imports = taken(lock.entries);
  const whose = `${subject.type}:${subject.id}`;
  const built = async (): Promise<Bundled> => {
    // One builder for the graph's packages, each built in it in turn,
    // the lock's stored versions read once for all of them.
    const runner = platformRunner(env, whose);
    const stored = storedOnce(env, whose, lock);
    return await builtPackages(
      lock,
      imports,
      async (key, wanted, app) =>
        await (cached ? buildOneCached : buildOne)(
          env,
          stored,
          runner,
          lock,
          target,
          key,
          wanted,
          app
        )
    );
  };
  // Cached, the whole graph's build is one read: each package's beneath
  // it, so a name taken anew builds that package alone again. The App's
  // own, as it may hold a refusal of a builder's stop.
  const graphKey = await cacheKeyOf("package-graph", [
    whose,
    graphHash,
    target,
    sortedImports(
      new Map(
        Object.entries(imports).map(([entry, names]) => [entry, new Set(names)])
      )
    ),
  ]);
  const { modules, chunks, aliases, refused } = cached
    ? await throughCacheRetryingStops(env, graphKey, bundledSchema, built, true)
    : await built();
  const db = drizzle(env.DB);
  await auditedBatch(env, db, [
    outboxed(db, {
      actor,
      action: "dependency.built",
      target: auditTargetOf(subject),
      detail: {
        [subject.type]: subject.id,
        graphHash,
        approval,
        target,
        entries: lock.entries.length,
      },
    }),
  ]);
  return { approval, modules, chunks, aliases, refused };
};

/**
 * Which of a build's files it compiles for `target`, where it imports
 * packages from: a page build, the App's front end (`src/`, the server
 * code it reads for the references' types aside); a server build, its
 * server code and tests. Declarations hold types alone.
 */
const compiledFor: Record<PackageTarget, (path: string) => boolean> = {
  browser: (path) => sourceCode.isFile(path) && !path.endsWith(".d.ts"),
  worker: (path) => appCodeKind(path) !== undefined,
};

/**
 * What an App's page (`browser`) or server (`worker`) build of `files` is
 * handed of its approved packages (the compiler's `packageModulesFile`):
 * its current approval's graph, each package built for `target` down to
 * what the files take of it (`packageImportsOf`), each package's bytes
 * cached (`buildOneCached`); none while it has no approval. Each build
 * checks the approval and its last clean scan's age again, and is
 * audited for the App. A graph revoked since is no approval: the next build refuses
 * what imports it, as not approved.
 */
export const appPackageModules = async (
  env: PackageBuildEnv,
  app: string,
  target: PackageTarget,
  files: Readonly<Record<string, string>>
): Promise<{ text: string; graphHash: string } | undefined> => {
  const subject: DependencySubject = { type: "app", id: app };
  const graphHash = await latestApproval(env, subject);
  if (graphHash === undefined) {
    return undefined;
  }
  const { modules, chunks, aliases, refused } = await buildPackages(
    env,
    { type: "system" },
    subject,
    graphHash,
    target,
    (entries) =>
      packageImportsOf(
        Object.entries(files).filter(([path]) => compiledFor[target](path)),
        entries
      ),
    true
  );
  // Why an entry didn't build for `target` too: the compiler says so
  // where the App imports it.
  return {
    text: JSON.stringify({ graphHash, modules, chunks, aliases, refused }),
    graphHash,
  };
};

/**
 * Where the object of the package types kept under `key` is (their list,
 * then their files): the entry there is its head alone, its size and
 * SHA-256 (`packageTypesBlobSchema`).
 */
const blobKeyOf = (key: string): string => key.replace(/\.json$/u, ".blob");

/**
 * The types-only part of approved graph `graphHash` (`lock`) of
 * `subject`, pinned (`package_types`): resolved (graph.ts
 * `resolveTypes`) and scanned for malware, with its own call, the first
 * time, after the approval, and the same every time after, so a draft's
 * write and its publish check against the same types. Types found to be
 * malware are left out, audited. Anything that may pass next time (the
 * registry, connect or a malware source down) is thrown: nothing pinned.
 */
const pinnedTypesOf = async (
  env: PackageBuildEnv,
  subject: DependencySubject,
  graphHash: string,
  lock: GraspLock
): Promise<PackageTypesLock> => {
  const db = drizzle(env.DB);
  const pinned = async () =>
    await db
      .select({ types: packageTypes.types })
      .from(packageTypes)
      .where(eq(packageTypes.graphHash, graphHash))
      .get();
  const kept = await pinned();
  if (kept !== undefined) {
    return packageTypesLockSchema.parse(kept.types);
  }
  const resolved = await resolveTypes(env.CONNECT, lock);
  const refs = Object.values(resolved.packages);
  const { malware } =
    refs.length === 0 ? { malware: [] } : await scanPackages(env, refs);
  const [first, ...rest] = malware;
  if (first !== undefined) {
    await auditTypesMalware(env, { type: "system" }, subject, [first, ...rest]);
  }
  const types =
    first === undefined
      ? resolved
      : typesWithout(
          resolved,
          new Set(malware.map(({ package: ref }) => packageKey(ref)))
        );
  // The first to pin it, should two make it at once.
  await db
    .insert(packageTypes)
    .values({ graphHash, types, createdAt: new Date() })
    .onConflictDoNothing();
  const winner = await pinned();
  return packageTypesLockSchema.parse(winner?.types ?? types);
};

/**
 * The types of `lock`'s packages and its pinned types-only part `types`
 * (subject `whose`'s, as stored), read and answered by the package
 * builder (the compiler's `packages/types.ts`), their blob streamed into
 * `blobKey` as it is written, checked by storage against the SHA-256 the
 * builder says first: core holds a piece at a time, never the blob. A
 * types-only package that can't be stored for good is left out
 * (`storedTypesOnlyOf`). A stored package read back other than stored is
 * stored again from its tarball, and the types read again, once, as a
 * build does.
 */
const typesOf = async (
  env: PackageBuildEnv,
  whose: string,
  lock: GraspLock,
  types: PackageTypesLock,
  blobKey: string,
  again = true
): Promise<z.infer<typeof packageTypesBlobSchema>> => {
  const stored = new Map([
    ...(await storedPackagesOf(env, whose, lock)),
    ...(await storedTypesOnlyOf(env, whose, types)),
  ]);
  let said: z.infer<typeof packageTypesBlobSchema> | undefined;
  let upload: Upload | undefined;
  let received = 0;
  const begin = (blob: unknown): void => {
    const parsed = packageTypesBlobSchema.safeParse(blob);
    if (said !== undefined || !parsed.success) {
      throw new TypeError("The package types' blob isn't in its shape.");
    }
    said = parsed.data;
    upload = startUpload(env.FILES, blobKey, said.size, said.sha256);
  };
  const write = async (piece: unknown): Promise<void> => {
    if (
      said === undefined ||
      !(piece instanceof Uint8Array) ||
      piece.byteLength > chunkBytes ||
      received + piece.byteLength > said.size
    ) {
      throw new TypeError("A piece of the package types isn't in its shape.");
    }
    received += piece.byteLength;
    await upload?.writer.write(piece);
  };
  try {
    const answer = packageTypesAnswerSchema.safeParse(
      await platformRunner(env, whose).run("package-builder", "types", [
        lock,
        types,
        Object.fromEntries([...stored].map(([key, { index }]) => [key, index])),
        storedReader(env.FILES, stored),
        begin,
        write,
      ])
    );
    if (!answer.success) {
      throw new Error(
        "The package builder answered the types in another shape."
      );
    }
    if (!answer.data.ok) {
      if (!again) {
        throw new Error(
          `Stored packages read back other than stored: ${answer.data.corrupt.join(", ")}`
        );
      }
      log.warn("packages.stored_corrupt", {
        packages: answer.data.corrupt.join(" "),
      });
      await forgetStored(
        env,
        { ...types.packages, ...lock.packages },
        answer.data.corrupt
      );
      return await typesOf(env, whose, lock, types, blobKey, false);
    }
    const { ok: _, ...answered } = answer.data;
    // What the builder says of its object is checked like any input.
    if (
      upload === undefined ||
      said?.size !== answered.size ||
      said.sha256 !== answered.sha256 ||
      received !== answered.size
    ) {
      throw new Error("The package builder's types aren't what it said.");
    }
    await finishUpload(upload);
    return answered;
  } catch (error) {
    if (upload !== undefined) {
      await abortUpload(upload, error);
    }
    throw error;
  }
};

/** The object `head` names, kept at `blobKey`: none where it is gone or isn't the one its SHA-256 names. */
const typesBlobOf = async (
  env: PackageBuildEnv,
  blobKey: string,
  types: z.infer<typeof packageTypesBlobSchema>
): Promise<Uint8Array | undefined> => {
  const object = await env.FILES.get(blobKey);
  if (object === null) {
    return undefined;
  }
  const blob = new Uint8Array(await object.arrayBuffer());
  return blob.byteLength === types.size &&
    (await sha256HexOfBytes(blob)) === types.sha256
    ? blob
    : undefined;
};

/** Where graph `graphHash`'s package types are kept: their entry, and their blob beside it. */
const typesKeysOf = async (
  graphHash: string
): Promise<{ key: string; blobKey: string }> => {
  const key = await cacheKeyOf("package-types", [graphHash]);
  return { key, blobKey: blobKeyOf(key) };
};

/**
 * The head graph `graphHash`'s package types are kept under: their
 * object's size and SHA-256, a hundred bytes or so. One read, the test
 * of whether they are kept; none where they aren't, or where it can't be
 * read now (logged).
 */
const keptTypesEntry = async (
  env: PackageBuildEnv,
  graphHash: string
): Promise<z.infer<typeof packageTypesBlobSchema> | undefined> => {
  try {
    const { key } = await typesKeysOf(graphHash);
    const text = await readCache(env, key);
    return text === undefined
      ? undefined
      : packageTypesBlobSchema.parse(JSON.parse(text));
  } catch (error) {
    log.warn("packages.types_unread", { graphHash, ...errorFields(error) });
    return undefined;
  }
};

/**
 * The types `head` names, whole: their object read, its list and then
 * their files (`packageTypesSchema`), the SHA-256 naming them all. None
 * where it can't be read now, or isn't the one it names (logged).
 */
const withKeptBlob = async (
  env: PackageBuildEnv,
  graphHash: string,
  head: z.infer<typeof packageTypesBlobSchema>
): Promise<PackageTypes | undefined> => {
  try {
    const { blobKey } = await typesKeysOf(graphHash);
    const object = await typesBlobOf(env, blobKey, head);
    if (object === undefined) {
      return undefined;
    }
    const length = new DataView(
      object.buffer,
      object.byteOffset,
      object.byteLength
    ).getUint32(0, true);
    const list = packageTypesSchema.parse(
      JSON.parse(new TextDecoder().decode(object.subarray(4, 4 + length)))
    );
    const blob = object.subarray(4 + length);
    return {
      ...list,
      size: blob.byteLength,
      sha256: head.sha256,
      blob,
    };
  } catch (error) {
    log.warn("packages.types_unread", { graphHash, ...errorFields(error) });
    return undefined;
  }
};

/**
 * Graph `graphHash`'s package types as kept, whole: none until they are
 * made (`preparePackageTypes`), and none where they can't be read now
 * (storage failing, or the entry not in its shape), logged: what a check
 * then reads as not ready, never a failure.
 */
export const keptPackageTypes = async (
  env: PackageBuildEnv,
  graphHash: string
): Promise<PackageTypes | undefined> => {
  const entry = await keptTypesEntry(env, graphHash);
  return entry === undefined
    ? undefined
    : await withKeptBlob(env, graphHash, entry);
};

/** How many times making a graph's types is tried, and the pause before the second (doubled before each after). */
const typesTries = 3;
const typesPauseMs = 500;

/**
 * Makes the types of App `app`'s approved graph `graphHash` ready for its
 * checks: pinned (`pinnedTypesOf`), their declaration files stored and
 * gathered into one blob, kept with a small entry in the build cache.
 * Run once a graph is approved, and by a check that finds them not ready,
 * never in its way. What fails just now is tried again a few times, then
 * thrown, nothing kept: the next check starts it again.
 */
export const preparePackageTypes = async (
  env: PackageBuildEnv,
  app: string,
  graphHash: string
): Promise<PackageTypes> => {
  const subject: DependencySubject = { type: "app", id: app };
  const { key, blobKey } = await typesKeysOf(graphHash);
  for (let tried = 1; ; tried += 1) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- one try after another
      const kept = await keptPackageTypes(env, graphHash);
      if (kept !== undefined) {
        return kept;
      }
      // oxlint-disable-next-line no-await-in-loop -- as above
      const { lock } = await approvedLock(env, subject, graphHash);
      // oxlint-disable-next-line no-await-in-loop -- as above
      const types = await pinnedTypesOf(env, subject, graphHash, lock);
      // oxlint-disable-next-line no-await-in-loop -- as above
      const made = await typesOf(env, `app:${app}`, lock, types, blobKey);
      // oxlint-disable-next-line no-await-in-loop -- as above
      await writeCache(env, key, JSON.stringify(made));
      // oxlint-disable-next-line no-await-in-loop -- as above
      const ready = await keptPackageTypes(env, graphHash);
      if (ready === undefined) {
        throw new Error("The package types weren't kept.");
      }
      return ready;
    } catch (error) {
      if (tried >= typesTries) {
        throw error;
      }
      log.warn("packages.types_retried", {
        app,
        graphHash,
        tried,
        ...errorFields(error),
      });
      // oxlint-disable-next-line no-await-in-loop -- a pause before the next try
      await scheduler.wait(typesPauseMs * 2 ** (tried - 1));
    }
  }
};

/** `preparePackageTypes`, its failure logged, never thrown: for `waitUntil`. */
export const preparedInBackground = async (
  env: PackageBuildEnv,
  app: string,
  graphHash: string
): Promise<void> => {
  try {
    await preparePackageTypes(env, app, graphHash);
  } catch (error) {
    log.warn("packages.types_not_ready", {
      app,
      graphHash,
      ...errorFields(error),
    });
  }
};

/**
 * The types App `app`'s checks of its approved graph `graphHash` are
 * handed, the graph its build bundled (`appPackageModules`), never chosen
 * again: whether they are kept, from their small entry alone
 * (`keptTypesEntry`), which keys a check; and the blob of their files,
 * read once should a check run, and only then. Their preparation started
 * where they aren't kept, or their object can't be read as their head
 * names it (`preparePackageTypes`), should their start at
 * the approval not have made them (app-preview.ts `packagesApproved`).
 * A check never waits for, or fails on, types: handed none, it checks as
 * one of an App without them does, and what it finds is never kept.
 */
export interface PackageTypesNow {
  readonly graphHash: string;
  /** Their object's head, where they are kept: what keys a check, its SHA-256. */
  readonly entry: z.infer<typeof packageTypesBlobSchema> | undefined;
  /** Their types whole, the blob read once: none where they aren't kept, or the blob can't be read now. */
  readonly types: () => Promise<PackageTypes | undefined>;
  /** Whether they were kept and yet a check was handed none: the blob couldn't be read. */
  readonly missed: () => boolean;
}

/** What a check is handed of types not kept. */
const notKept: PackageTypes | undefined = undefined;

/** App `app`'s package types of graph `graphHash` for its checks (`PackageTypesNow`). */
export const packageTypesOf = async (
  env: PackageBuildEnv,
  app: string,
  graphHash: string
): Promise<PackageTypesNow> => {
  const entry = await keptTypesEntry(env, graphHash);
  if (entry === undefined) {
    waitUntil(preparedInBackground(env, app, graphHash));
  }
  let whole: Promise<PackageTypes | undefined> | undefined;
  let missed = false;
  return {
    graphHash,
    entry,
    types: async () => {
      const read = await (whole ??=
        entry === undefined
          ? Promise.resolve(notKept)
          : withKeptBlob(env, graphHash, entry));
      if (entry !== undefined && read === undefined && !missed) {
        // Their object gone, or not the one their head names: made again
        // in the background, as for no head at all (`preparePackageTypes`
        // reads them whole, and makes what it can't read).
        missed = true;
        waitUntil(preparedInBackground(env, app, graphHash));
      }
      return read;
    },
    missed: () => missed,
  };
};

/**
 * The package types of App `app`'s current approval as a gate starts,
 * read once for every check of it (`packageTypesOf`): none for an App
 * with no approved packages. Its verdict is kept only where they were
 * kept and every check had them (app-gate.ts `gate`).
 */
export const packageTypesNow = async (
  env: PackageBuildEnv,
  app: string
): Promise<PackageTypesNow | undefined> => {
  const graphHash = await latestApproval(env, { type: "app", id: app });
  return graphHash === undefined
    ? undefined
    : await packageTypesOf(env, app, graphHash);
};

/** Whether graph `graphHash`'s package types are kept: their small entry alone, never their blob. */
export const packageTypesKept = async (
  env: PackageBuildEnv,
  graphHash: string
): Promise<boolean> => (await keptTypesEntry(env, graphHash)) !== undefined;
