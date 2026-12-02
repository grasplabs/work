import { appCodeKind, sourceCode } from "@grasp-os/compiler";
import type { PackageTarget } from "@grasp-os/compiler";
import { packageImportsOf } from "@grasp-os/runtime/definition";
import type { AuditActor } from "@grasp-os/shared/audit";
import { dependencyErrors } from "@grasp-os/shared/dependencies";
import type { DependencySubject } from "@grasp-os/shared/dependencies";
import { log } from "@grasp-os/shared/log";
import {
  packageBuildStepSchema,
  packageErrors,
  tooLargeSentence,
} from "@grasp-os/shared/packages";
import type {
  GraspLock,
  PackageBuildState,
  PackageImports,
} from "@grasp-os/shared/packages";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { auditedBatch, outboxed } from "../audit-outbox.ts";
import type { OutboxEnv } from "../audit-outbox.ts";
import { cacheKeyOf, throughCache } from "../build-cache.ts";
import type { CacheEnv } from "../build-cache.ts";
import { PlatformBoundError, platformRunner } from "../platform-sandbox.ts";
import type { PlatformEnv } from "../platform-sandbox.ts";
import { SandboxUnavailableError, sessionHost } from "../sandboxed.ts";
import { approvedLock, auditTargetOf, latestApproval } from "./approvals.ts";
import { cleanScanMaxAgeMs } from "./rescan.ts";
import {
  StoreRefusedError,
  checkStorable,
  forgetStored,
  storedPackagesOf,
  storedReader,
} from "./stored.ts";
import type { RangeReads, Stored, StoredEnv } from "./stored.ts";

/** What building an approved graph reads from core's env. */
export type PackageBuildEnv = StoredEnv & CacheEnv & OutboxEnv;

// Building an approved graph: each package version stored once from its
// tarball, checked against the lock's integrity (stored.ts), then bundled
// into one module per entry, and the chunks the entries share, by the
// package builder (packages/compiler/src/packages), reading only the
// files it loads, in an isolate of its own: on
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
// - A cached build standing in for governance: an App's bundle bytes may
//   come from the build cache (`appPackageModules`), keyed by the graph's
//   hash, which covers every tarball's integrity; the approval, its last
//   clean scan's age and the audit are checked on every build all the
//   same.

/**
 * Most bytes of files core takes from the sandbox host for one build:
 * held whole in memory twice (its pieces, then joined), so well under an
 * isolate's memory.
 */
const maxModuleBytes = 8 * 1024 * 1024;

/**
 * Most bytes of where a build stands (`packageBuildStateSchema`, as JSON)
 * core carries from one call of the builder to the next: what the
 * entries start from and what each build loaded, far less than this for
 * the largest graphs.
 */
const maxStateBytes = 4 * 1024 * 1024;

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
 * What the package builder answers for building `lock` from its packages
 * as stored (`stored`), for `target`, each entry down to what the App's
 * code takes of it (`imports`), for `whose` (`app:<id>`, its sub-owner on
 * the sandbox host): the modules, or why not; checked by its caller. Each
 * group of the build runs in a builder of its own, started afresh (a
 * Dynamic Worker on Cloudflare, a session's process on the sandbox host),
 * one after another, so no group's memory adds to another's: core carries
 * where the build stands from one to the next (`packageBuildStateSchema`),
 * checked like any answer. The builder reads the stored files it loads
 * through `storedReader`, and writes each file a build made back a piece
 * at a time, by that build's name, wherever it runs: on the sandbox host
 * neither fits one of a session's messages. Files of builds the state no
 * longer names are let go as each group ends.
 */
export const runBuilder = async (
  env: PlatformEnv & { FILES: RangeReads },
  whose: string,
  lock: GraspLock,
  stored: ReadonlyMap<string, Stored>,
  target: PackageTarget,
  imports: PackageImports
): Promise<Answered> => {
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
  /** Lets go of every file written by a build `kept` doesn't name. */
  const keepOnly = (kept: ReadonlySet<string>): void => {
    for (const [file, pieces] of written) {
      if (!kept.has(file.slice(0, file.indexOf("/")))) {
        written.delete(file);
        bytes -= pieces.reduce((total, piece) => total + piece.byteLength, 0);
      }
    }
  };
  const indexes = Object.fromEntries(
    [...stored].map(([key, { index }]) => [key, index])
  );
  let from: PackageBuildState | undefined;
  // Each call builds a group: the guessed ones, each entry alone at most
  // once, and those joined or split again, about four an entry at most.
  for (let calls = 0; ; calls += 1) {
    if (calls > 4 * lock.entries.length + 2) {
      throw new RangeError(
        "The package build took more calls than a build makes."
      );
    }
    const runner = platformRunner(env, whose);
    // oxlint-disable-next-line no-await-in-loop -- one group after another, each in a builder of its own
    const answered = await runner.run("package-builder", "build", [
      lock,
      indexes,
      storedReader(env.FILES, stored),
      write,
      target,
      imports,
      from,
    ]);
    const step = packageBuildStepSchema.safeParse(answered);
    if (!step.success) {
      return undefined;
    }
    if ("done" in step.data) {
      const answer = step.data.done;
      if (!answer.ok) {
        return answer;
      }
      keepOnly(
        new Set([
          ...Object.values(answer.modules),
          ...Object.values(answer.chunks),
        ])
      );
      const decoder = new TextDecoder("utf-8", {
        fatal: true,
        ignoreBOM: false,
      });
      const read = (files: Record<string, string>) =>
        Object.fromEntries(
          Object.entries(files).map(([file, made]) => [
            file,
            decoder.decode(joined(written.get(`${made}/${file}`) ?? [])),
          ])
        );
      return {
        ok: true,
        refused: answer.refused,
        commonJs: answer.commonJs,
        modules: read(answer.modules),
        chunks: read(answer.chunks),
      };
    }
    from = step.data.next;
    if (
      new TextEncoder().encode(JSON.stringify(from)).byteLength > maxStateBytes
    ) {
      throw new RangeError(
        "The package build's state is larger than a build carries."
      );
    }
    keepOnly(
      new Set([
        ...from.outcomes.map(({ written: was }) => was.made),
        ...from.alone.flatMap(([, known]) =>
          "written" in known && known.written !== undefined
            ? [known.written.made]
            : []
        ),
      ])
    );
  }
};

/**
 * What the builder's answers come to (`runBuilder`): the files, by their
 * text; or the stored packages read back other than stored; or, for an
 * answer in another shape, nothing.
 */
type Answered =
  | (Bundled & { ok: true })
  | { ok: false; corrupt: string[] }
  | undefined;

/**
 * What one build of a graph makes: each entry's module, or why not, the
 * chunks the entries share, and which modules stand in for a CommonJS
 * entry.
 */
interface Bundled {
  modules: Record<string, string>;
  chunks: Record<string, string>;
  refused: Record<string, string[]>;
  commonJs: string[];
}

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
    const alone = one !== undefined || Object.keys(lock.direct).length === 1;
    return Object.assign(
      dependencyErrors.create("dependency.too_large", {
        package: name,
        limit,
        fact,
      }),
      { message: tooLargeSentence(name, alone) }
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

/**
 * Each entry of `lock` built into one ES module for `target`, and the
 * chunks the entries share, down to what the App's code takes of each
 * (`imports`), from its packages as stored, in the package builder's
 * isolate for `subject`, reading only the files it loads. Past a limit,
 * `dependency.too_large` names one of `asked` (the App's own packages
 * unless said). A stored package read back other than it was stored is
 * stored again from its tarball, and the build run again, once.
 */
const bundle = async (
  env: PackageBuildEnv,
  subject: DependencySubject,
  lock: GraspLock,
  target: PackageTarget,
  imports: PackageImports,
  asked: readonly string[] = Object.keys(lock.direct)
): Promise<Bundled> => {
  const build = async () => {
    const stored = await refusedAs(
      lock,
      asked,
      async () =>
        await storedPackagesOf(env, `${subject.type}:${subject.id}`, lock)
    );
    let answer: Answered;
    try {
      answer = await runBuilder(
        env,
        `${subject.type}:${subject.id}`,
        lock,
        stored,
        target,
        imports
      );
    } catch (error) {
      if (!(error instanceof PlatformBoundError)) {
        throw error;
      }
      // A stop the packages reach whatever the load is theirs; one the
      // load can cause is the sandbox's, to try again.
      if (error.own) {
        throw tooLargeFor(
          lock,
          asked,
          new Map([...stored].map(([key, { size }]) => [key, size]))
        )(
          "build",
          "The package builder stopped on them: they took more memory or time than it has."
        );
      }
      throw sandboxStopped(error);
    }
    if (answer === undefined) {
      throw new Error("The package builder answered in another shape.");
    }
    return answer;
  };
  let built = await build();
  if (!built.ok) {
    // Read back other than stored: stored again from the tarball, once.
    log.warn("packages.stored_corrupt", { packages: built.corrupt.join(" ") });
    await forgetStored(env, lock, built.corrupt);
    built = await build();
    if (!built.ok) {
      throw new Error(
        `Stored packages read back other than stored: ${built.corrupt.join(", ")}`
      );
    }
  }
  const { modules, chunks, refused, commonJs } = built;
  if (
    lock.entries.some(
      (entry) =>
        !Object.hasOwn(modules, entry) && !Object.hasOwn(refused, entry)
    )
  ) {
    throw new Error("The package builder left out an entry.");
  }
  return { modules, chunks, refused, commonJs };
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

/** A cached build's text, read back as it was written. */
const bundledSchema = z.object({
  modules: z.record(z.string(), z.string()),
  chunks: z.record(z.string(), z.string()),
  refused: z.record(z.string(), z.array(z.string())),
  commonJs: z.array(z.string()),
});

/**
 * `bundle`, its bytes kept in the build cache under graph `graphHash`'s
 * hash, which covers every tarball's integrity, `target` and what is
 * taken of each entry (`imports`, sorted by entry and name): the same
 * graph and imports make the same modules, whichever App asked first; a
 * name taken anew builds again.
 */
const bundleCached = async (
  env: PackageBuildEnv,
  subject: DependencySubject,
  lock: GraspLock,
  graphHash: string,
  target: PackageTarget,
  imports: PackageImports
): Promise<Bundled> => {
  const { text } = await throughCache(
    env,
    await cacheKeyOf("package-modules", [graphHash, target, imports]),
    async () => ({
      text: JSON.stringify(await bundle(env, subject, lock, target, imports)),
      cache: true,
    })
  );
  return bundledSchema.parse(JSON.parse(text));
};

/**
 * Each entry of `subject`'s current approved graph `graphHash`, built into
 * one ES module for `target`, by entry, and the chunks the entries share,
 * down to what `taken` says is taken of each of the graph's entries
 * (`PackageImports`), audited as an install by `actor`
 * (`dependency.built`); and the approval it stands on, which must have
 * been found clean at most `cleanScanMaxAgeMs` ago (`package.scan_overdue`
 * past it). With `cached`, the bytes may come
 * from, and go to, the build cache under the graph's hash, `target` and
 * what is taken: the approval and its scan's age are checked, and the
 * build audited, all the same.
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
  const { modules, chunks, refused, commonJs } = cached
    ? await bundleCached(env, subject, lock, graphHash, target, imports)
    : await bundle(env, subject, lock, target, imports);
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
  return { approval, modules, chunks, refused, commonJs };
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
 * its current approval's graph, each entry bundled for `target` down to
 * what the files take of it (`packageImportsOf`), the bytes cached by
 * graph, target and that; none while it has no approval. Each build
 * checks the approval and its last clean scan's age again, and is
 * audited for the App. A graph revoked since is no approval: the next build refuses
 * what imports it, as not approved.
 */
export const appPackageModules = async (
  env: PackageBuildEnv,
  app: string,
  target: PackageTarget,
  files: Readonly<Record<string, string>>
): Promise<string | undefined> => {
  const subject: DependencySubject = { type: "app", id: app };
  const graphHash = await latestApproval(env, subject);
  if (graphHash === undefined) {
    return undefined;
  }
  const { modules, chunks, refused, commonJs } = await buildPackages(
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
  return JSON.stringify({ graphHash, modules, chunks, refused, commonJs });
};
