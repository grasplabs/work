import {
  appCodeKind,
  platformPackages,
  platformTarballs,
  sourceCode,
} from "@grasp-os/compiler";
import type { PackageTarget } from "@grasp-os/compiler";
import { packageImportsOf } from "@grasp-os/runtime/definition";
import type { AuditActor } from "@grasp-os/shared/audit";
import type { DependencySubject } from "@grasp-os/shared/dependencies";
import { sha512Integrity } from "@grasp-os/shared/encoding";
import { log } from "@grasp-os/shared/log";
import {
  packageBuildAnswerSchema,
  packageErrors,
  packageLimits,
} from "@grasp-os/shared/packages";
import type {
  BuildLock,
  GraspLock,
  KitSharedFiles,
  PackageImports,
  PackageTarball,
} from "@grasp-os/shared/packages";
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

/** What building an approved graph, or the platform's packages, reads from core's env. */
export type PackageBuildEnv = PlatformEnv &
  CacheEnv &
  OutboxEnv &
  Pick<Env, "DB" | "CONNECT" | "ASSETS">;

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

/**
 * What the package builder answers for building `lock` from `tarballs`
 * for `target`, each entry down to what the App's code takes of it
 * (`imports`), a page's taking the files the kit holds (`shared`) from
 * the kit, for `whose` (`app:<id>`, its sub-owner on the sandbox host):
 * the modules, or why not; checked by its caller.
 */
export const runBuilder = async (
  env: PlatformEnv,
  whose: string,
  lock: BuildLock,
  tarballs: PackageTarball[],
  target: PackageTarget,
  imports: PackageImports,
  shared: KitSharedFiles = {}
): Promise<unknown> => {
  const { inCore, run } = platformRunner(env, whose);
  if (inCore) {
    return await run("package-builder", "build", [
      lock,
      tarballs,
      target,
      imports,
      shared,
    ]);
  }
  // On the sandbox host neither the tarballs nor the modules fit one of a
  // session's messages: they go a chunk at a time, each read once, in order.
  const written = new Map<string, Uint8Array[]>();
  let bytes = 0;
  const write = (entry: unknown, chunk: unknown): void => {
    if (typeof entry !== "string" || !(chunk instanceof Uint8Array)) {
      throw new TypeError("A chunk of a module isn't in its shape.");
    }
    bytes += chunk.byteLength;
    if (bytes > maxModuleBytes) {
      throw new RangeError("The modules are larger than a build holds.");
    }
    written.set(entry, [...(written.get(entry) ?? []), chunk]);
  };
  const answer = await run("package-builder", "buildRead", [
    lock,
    tarballs.map(({ key, tarball }) => ({ key, size: tarball.byteLength })),
    inOrderReader(tarballs.map(({ key, tarball }) => [key, tarball] as const)),
    write,
    target,
    imports,
    shared,
  ]);
  const parsed = packageBuildAnswerSchema.safeParse(answer);
  if (!parsed.success || !parsed.data.ok) {
    return answer;
  }
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
  return {
    ok: true,
    refused: parsed.data.refused,
    commonJs: parsed.data.commonJs,
    modules: Object.fromEntries(
      Object.keys(parsed.data.modules).map((entry) => [
        entry,
        decoder.decode(joined(written.get(entry) ?? [])),
      ])
    ),
  };
};

/**
 * What one build of a graph makes: each entry's module, or why not, and
 * which modules stand in for a CommonJS entry.
 */
interface Bundled {
  modules: Record<string, string>;
  refused: Record<string, string[]>;
  commonJs: string[];
}

/**
 * Each entry of `lock` built into one ES module from `tarballs`, as
 * `runBuilder` builds it for `whose`, the answer checked like any input.
 */
const builtFrom = async (
  env: PackageBuildEnv,
  whose: string,
  lock: BuildLock,
  tarballs: PackageTarball[],
  target: PackageTarget,
  imports: PackageImports
): Promise<Bundled> => {
  // A page's build takes the files the kit holds from the kit.
  const { shared } =
    target === "browser" ? await platformPackages(env.ASSETS) : { shared: {} };
  let answer: unknown;
  try {
    answer = await runBuilder(
      env,
      whose,
      lock,
      tarballs,
      target,
      imports,
      shared
    );
  } catch (error) {
    if (!(error instanceof PlatformBoundError)) {
      throw error;
    }
    // A stop the packages reach whatever the load is theirs; one the load
    // can cause is the sandbox's, to try again.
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
  const built = packageBuildAnswerSchema.safeParse(answer);
  if (!built.success) {
    throw new Error("The package builder answered in another shape.");
  }
  if (!built.data.ok) {
    throw packageErrors.create("package.refused", {
      refusals: built.data.refusals,
    });
  }
  const { modules, refused, commonJs } = built.data;
  if (
    lock.entries.some(
      (entry) =>
        !Object.hasOwn(modules, entry) && !Object.hasOwn(refused, entry)
    )
  ) {
    throw new Error("The package builder left out an entry.");
  }
  return { modules, refused, commonJs };
};

/**
 * Each entry of `lock` built into one ES module for `target`, down to
 * what the App's code takes of it (`imports`), from tarballs checked
 * against the lock's integrity, in the package builder's isolate for
 * `subject`.
 */
const bundle = async (
  env: PackageBuildEnv,
  subject: DependencySubject,
  lock: GraspLock,
  target: PackageTarget,
  imports: PackageImports
): Promise<Bundled> => {
  const locked = Object.values(lock.packages);
  const tarballs: PackageTarball[] = [];
  let archived = 0;
  for (const { name, version, integrity } of locked) {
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
  return await builtFrom(
    env,
    `${subject.type}:${subject.id}`,
    lock,
    tarballs,
    target,
    imports
  );
};

/** A cached build's text, read back as it was written. */
const bundledSchema = z.object({
  modules: z.record(z.string(), z.string()),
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
 * one ES module for `target`, by entry, down to what `taken` says is
 * taken of each of the graph's entries (`PackageImports`), audited as an
 * install by `actor` (`dependency.built`); and the approval it stands on,
 * which must have been found clean at most `cleanScanMaxAgeMs` ago
 * (`package.scan_overdue` past it). With `cached`, the bytes may come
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
  const { modules, refused, commonJs } = cached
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
  return { approval, modules, refused, commonJs };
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
 * What a page build of `files` takes of the release's platform packages
 * (the compiler's `PlatformPackages`), each entry built down to that from
 * the release's own tarballs, for `app`, the bytes cached by release and
 * what is taken; none when the files take none of them. No approval
 * stands behind them, and none is checked or audited: they are the
 * release's own code, as the kit is.
 */
const platformPackageModules = async (
  env: PackageBuildEnv,
  app: string,
  files: readonly (readonly [string, string])[]
): Promise<Bundled | undefined> => {
  const { lock } = await platformPackages(env.ASSETS);
  const imports = packageImportsOf(files, lock.entries);
  if (Object.keys(imports).length === 0) {
    return undefined;
  }
  // The release is part of every key (`cacheKeyOf`), and with it the
  // tarballs, the builder and the kit's files.
  const { text } = await throughCache(
    env,
    await cacheKeyOf("platform-package-modules", [imports]),
    async () => ({
      text: JSON.stringify(
        await builtFrom(
          env,
          `app:${app}`,
          lock,
          await platformTarballs(env.ASSETS, lock),
          "browser",
          imports
        )
      ),
      cache: true,
    })
  );
  return bundledSchema.parse(JSON.parse(text));
};

/**
 * What an App's page (`browser`) or server (`worker`) build of `files` is
 * handed of its packages (the compiler's `packageModulesFile`): its
 * current approval's graph, each entry bundled for `target` down to what
 * the files take of it (`packageImportsOf`), the bytes cached by graph,
 * target and that; and for a page build the platform packages its pages
 * take (`platformPackageModules`), which come before an approved entry of
 * the same name, as the kit's own modules do; none while it has neither.
 * Each build checks the approval and its last clean scan's age again, and
 * is audited for the App. A graph revoked since is no approval: the next
 * build refuses what imports it, as not approved.
 */
export const appPackageModules = async (
  env: PackageBuildEnv,
  app: string,
  target: PackageTarget,
  files: Readonly<Record<string, string>>
): Promise<string | undefined> => {
  const subject: DependencySubject = { type: "app", id: app };
  const compiled = Object.entries(files).filter(([path]) =>
    compiledFor[target](path)
  );
  const graphHash = await latestApproval(env, subject);
  const approved =
    graphHash === undefined
      ? undefined
      : await buildPackages(
          env,
          { type: "system" },
          subject,
          graphHash,
          target,
          (entries) => packageImportsOf(compiled, entries),
          true
        );
  const platform =
    target === "browser"
      ? await platformPackageModules(env, app, compiled)
      : undefined;
  if (approved === undefined && platform === undefined) {
    return undefined;
  }
  const own = new Set(
    Object.keys({ ...platform?.modules, ...platform?.refused })
  );
  const unless = <T>(record: Record<string, T> = {}): Record<string, T> =>
    Object.fromEntries(
      Object.entries(record).filter(([entry]) => !own.has(entry))
    );
  // Why an entry didn't build for `target` too: the compiler says so
  // where the App imports it.
  return JSON.stringify({
    graphHash,
    modules: { ...unless(approved?.modules), ...platform?.modules },
    refused: { ...unless(approved?.refused), ...platform?.refused },
    commonJs: [
      ...(approved?.commonJs ?? []).filter((entry) => !own.has(entry)),
      ...(platform?.commonJs ?? []),
    ],
    platform: [...own],
  });
};
