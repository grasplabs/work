import type { PackageTarget } from "@grasp-os/compiler";
import type { AuditActor } from "@grasp-os/shared/audit";
import type { DependencySubject } from "@grasp-os/shared/dependencies";
import { sha512Integrity } from "@grasp-os/shared/encoding";
import { log } from "@grasp-os/shared/log";
import {
  packageBuildAnswerSchema,
  packageErrors,
  packageLimits,
} from "@grasp-os/shared/packages";
import type { GraspLock, PackageTarball } from "@grasp-os/shared/packages";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { auditedBatch, outboxed } from "../audit-outbox.ts";
import type { OutboxEnv } from "../audit-outbox.ts";
import { cacheKeyOf, throughCache } from "../build-cache.ts";
import type { CacheEnv } from "../build-cache.ts";
import { PlatformBoundError, platformRunner } from "../platform-sandbox.ts";
import type { PlatformEnv } from "../platform-sandbox.ts";
import { inOrderReader } from "../sandbox-session.ts";
import { SandboxUnavailableError, sessionHost } from "../sandboxed.ts";
import { approvedLock, auditTargetOf, latestApproval } from "./approvals.ts";
import { cleanScanMaxAgeMs } from "./rescan.ts";

/** What building an approved graph reads from core's env. */
export type PackageBuildEnv = PlatformEnv &
  CacheEnv &
  OutboxEnv &
  Pick<Env, "DB" | "CONNECT">;

// Building an approved graph: its tarballs fetched through connect and
// checked against the lock's integrity here, then bundled into one module
// per entry by the package builder (packages/compiler/src/packages), in
// an isolate of its own: on Cloudflare a Dynamic Worker whose CPU the
// runtime bounds, with no network or bindings; on-prem the sandbox host,
// whose supervisor bounds it; nowhere else (`sessionHost` refuses). What
// could go wrong, and what stops it:
//
// - Building what nobody approved: the lock comes from the approval alone
//   (`approvedLock`); a graph that is pending, denied or revoked builds
//   nothing.
// - Other bytes than approved: each tarball's SHA-512 must be the lock's
//   integrity, the one the approval's hash covers.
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
 * Most bytes of modules core takes from the sandbox host for one build:
 * held whole in memory twice (its chunks, then joined), so well under an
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

/** The package builder's methods for one kind of build: in one call, and read and written in chunks. */
type BuilderMethods =
  | readonly ["build", "buildRead"]
  | readonly ["prebuild", "prebuildRead"];

/**
 * What the package builder answers `methods` with for `lock` and
 * `tarballs` (and `argument`, the build's target or plan), for `whose`
 * (`app:<id>`, its sub-owner on the sandbox host), and what it wrote back
 * by name, on the sandbox host, where neither the tarballs nor what it
 * makes fit one of a session's messages: they go a chunk at a time,
 * each read once, in order. Checked by its caller.
 */
export const runBuilder = async (
  env: PlatformEnv,
  whose: string,
  [method, readMethod]: BuilderMethods,
  lock: GraspLock,
  tarballs: PackageTarball[],
  argument: unknown
): Promise<{ answer: unknown; written: ReadonlyMap<string, string> }> => {
  const { inCore, run } = platformRunner(env, whose);
  if (inCore) {
    return {
      answer: await run("package-builder", method, [lock, tarballs, argument]),
      written: new Map(),
    };
  }
  const chunks = new Map<string, Uint8Array[]>();
  let bytes = 0;
  const write = (name: unknown, chunk: unknown): void => {
    if (typeof name !== "string" || !(chunk instanceof Uint8Array)) {
      throw new TypeError("A chunk of a module isn't in its shape.");
    }
    bytes += chunk.byteLength;
    if (bytes > maxModuleBytes) {
      throw new RangeError("The modules are larger than a build holds.");
    }
    chunks.set(name, [...(chunks.get(name) ?? []), chunk]);
  };
  const answer = await run("package-builder", readMethod, [
    lock,
    tarballs.map(({ key, tarball }) => ({ key, size: tarball.byteLength })),
    inOrderReader(tarballs.map(({ key, tarball }) => [key, tarball] as const)),
    write,
    argument,
  ]);
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
  return {
    answer,
    written: new Map(
      [...chunks].map(([name, parts]) => [name, decoder.decode(joined(parts))])
    ),
  };
};

/**
 * The tarballs of every package of `lock`, each checked against the
 * lock's integrity, and all of them within what one build takes.
 */
const lockTarballs = async (
  env: Pick<Env, "CONNECT">,
  lock: GraspLock
): Promise<PackageTarball[]> => {
  const tarballs: PackageTarball[] = [];
  let archived = 0;
  for (const { name, version, integrity } of Object.values(lock.packages)) {
    // One at a time: connect reads each whole.
    // oxlint-disable-next-line no-await-in-loop
    const tarball = await env.CONNECT.npmTarball({ name, version, integrity });
    // oxlint-disable-next-line no-await-in-loop
    if ((await sha512Integrity(tarball)) !== integrity) {
      throw packageErrors.create("package.integrity_mismatch", {
        package: `${name}@${version}`,
      });
    }
    archived += tarball.byteLength;
    if (archived > packageLimits.archiveBytes) {
      throw packageErrors.create("package.quota", {
        limit: packageLimits.archiveBytes,
      });
    }
    tarballs.push({ key: `${name}@${version}`, tarball });
  }
  return tarballs;
};

/**
 * What the package builder answers `methods` with for `subject`'s
 * `lock`, its tarballs fetched and checked first (`lockTarballs`): a stop
 * the packages reach is theirs, refused as too large; one the load can
 * cause is the sandbox's, to try again.
 */
export const builtBy = async (
  env: PackageBuildEnv,
  subject: DependencySubject,
  methods: BuilderMethods,
  lock: GraspLock,
  argument: unknown
): Promise<{ answer: unknown; written: ReadonlyMap<string, string> }> => {
  const tarballs = await lockTarballs(env, lock);
  try {
    return await runBuilder(
      env,
      `${subject.type}:${subject.id}`,
      methods,
      lock,
      tarballs,
      argument
    );
  } catch (error) {
    if (!(error instanceof PlatformBoundError)) {
      throw error;
    }
    if (error.own) {
      throw packageErrors.create("package.refused", {
        refusals: [
          "Building these packages took more memory or time than a build has: they are too large to build.",
        ],
      });
    }
    throw new SandboxUnavailableError(
      `The package builder was stopped before it finished: ${error.message}`,
      { cause: error }
    );
  }
};

/** What one build of a graph makes: each entry's module, or why not. */
interface Bundled {
  modules: Record<string, string>;
  refused: Record<string, string[]>;
}

/**
 * Each entry of `lock` built into one ES module for `target`, from
 * tarballs checked against the lock's integrity, in the package builder's
 * isolate for `subject`.
 */
const bundle = async (
  env: PackageBuildEnv,
  subject: DependencySubject,
  lock: GraspLock,
  target: PackageTarget
): Promise<Bundled> => {
  const { answer, written } = await builtBy(
    env,
    subject,
    ["build", "buildRead"],
    lock,
    target
  );
  const built = packageBuildAnswerSchema.safeParse(answer);
  if (!built.success) {
    throw new Error("The package builder answered in another shape.");
  }
  if (!built.data.ok) {
    throw packageErrors.create("package.refused", {
      refusals: built.data.refusals,
    });
  }
  const { refused } = built.data;
  const modules = Object.fromEntries(
    Object.entries(built.data.modules).map(([entry, code]) => [
      entry,
      written.get(entry) ?? code,
    ])
  );
  if (
    lock.entries.some(
      (entry) =>
        !Object.hasOwn(modules, entry) && !Object.hasOwn(refused, entry)
    )
  ) {
    throw new Error("The package builder left out an entry.");
  }
  return { modules, refused };
};

/** A cached build's text, read back as it was written. */
const bundledSchema = z.object({
  modules: z.record(z.string(), z.string()),
  refused: z.record(z.string(), z.array(z.string())),
});

/**
 * `bundle`, its bytes kept in the build cache under graph `graphHash`'s
 * hash, which covers every tarball's integrity, and `target`: the same
 * graph makes the same modules, whichever App asked first.
 */
const bundleCached = async (
  env: PackageBuildEnv,
  subject: DependencySubject,
  lock: GraspLock,
  graphHash: string,
  target: PackageTarget
): Promise<Bundled> => {
  const { text } = await throughCache(
    env,
    await cacheKeyOf("package-modules", [graphHash, target]),
    async () => ({
      text: JSON.stringify(await bundle(env, subject, lock, target)),
      cache: true,
    })
  );
  return bundledSchema.parse(JSON.parse(text));
};

/**
 * What `make` makes of `subject`'s current approved graph `graphHash`
 * for `target`, audited as an install by `actor` (`dependency.built`):
 * only while it is the subject's approval, and was found clean at most
 * `cleanScanMaxAgeMs` ago (`package.scan_overdue` past it, logged for
 * staff); and the approval it stands on. Every build of an App's
 * packages, for its pages and its server, passes here: whatever `make`
 * takes from a cache, the approval and its scan's age are checked, and
 * the build audited, all the same.
 */
export const fromApprovedGraph = async <T>(
  env: PackageBuildEnv,
  actor: AuditActor,
  subject: DependencySubject,
  graphHash: string,
  target: PackageTarget,
  make: (lock: GraspLock) => Promise<T>
): Promise<{ approval: string; made: T }> => {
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
  const made = await make(lock);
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
  return { approval, made };
};

/**
 * Each entry of `subject`'s current approved graph `graphHash`, built into
 * one ES module for `target`, by entry (`fromApprovedGraph`), and the
 * approval it stands on. With `cached`, the bytes may come from, and go
 * to, the build cache under the graph's hash and `target`.
 */
export const buildPackages = async (
  env: PackageBuildEnv,
  actor: AuditActor,
  subject: DependencySubject,
  graphHash: string,
  target: PackageTarget,
  cached = false
): Promise<Bundled & { approval: string }> => {
  const { approval, made } = await fromApprovedGraph(
    env,
    actor,
    subject,
    graphHash,
    target,
    async (lock) =>
      cached
        ? await bundleCached(env, subject, lock, graphHash, target)
        : await bundle(env, subject, lock, target)
  );
  return { approval, ...made };
};

/**
 * What an App's page (`browser`) or server (`worker`) build is handed of
 * its approved packages (the compiler's `packageModulesFile`): its
 * current approval's graph, each entry bundled for `target`, the bytes
 * cached by graph and target; none while it has no approval. Each build
 * checks the approval and its last clean scan's age again, and is
 * audited for the App. A graph revoked since is no approval: the next build refuses
 * what imports it, as not approved.
 */
export const appPackageModules = async (
  env: PackageBuildEnv,
  app: string,
  target: PackageTarget
): Promise<string | undefined> => {
  const subject: DependencySubject = { type: "app", id: app };
  const graphHash = await latestApproval(env, subject);
  if (graphHash === undefined) {
    return undefined;
  }
  const { modules, refused } = await buildPackages(
    env,
    { type: "system" },
    subject,
    graphHash,
    target,
    true
  );
  // Why an entry didn't build for `target` too: the compiler says so
  // where the App imports it.
  return JSON.stringify({ graphHash, modules, refused });
};
