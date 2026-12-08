import { appCodeKind, sourceCode } from "@grasp-os/compiler";
import type { PackageTypes } from "@grasp-os/compiler";
import { packageImportsOf } from "@grasp-os/runtime/definition";
import type { AuditActor } from "@grasp-os/shared/audit";
import { packageKey } from "@grasp-os/shared/dependencies";
import type { DependencySubject } from "@grasp-os/shared/dependencies";
import { sha256HexOfBytes } from "@grasp-os/shared/encoding";
import { errorFields, log } from "@grasp-os/shared/log";
import {
  entryLoads,
  entryPackage,
  graspLockHash,
  packageBuildAnswerSchema,
  packageErrors,
  packageTypesBlobSchema,
  packageTypesLockSchema,
  packageTypesSchema,
} from "@grasp-os/shared/packages";
import type {
  GraspLock,
  PackageImports,
  PackageTypesLock,
} from "@grasp-os/shared/packages";
import { sharedRun } from "@grasp-os/shared/shared-runs";
import type { SharedRun } from "@grasp-os/shared/shared-runs";
import { waitUntil } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { auditedBatch, outboxed } from "../audit-outbox.ts";
import type { OutboxEnv } from "../audit-outbox.ts";
import { cacheKeyOf, readCache, writeCache } from "../build-cache.ts";
import type { CacheEnv } from "../build-cache.ts";
import { packageTypes } from "../db/core/schema.ts";
import {
  approvedLock,
  auditTargetOf,
  auditTypesMalware,
  latestApproval,
} from "./approvals.ts";
import {
  builderVersion,
  builderWaitMs,
  builtByBuilder,
  typesByBuilder,
} from "./builder.ts";
import type { BuildOutcome, BuilderEnv, PackageTarget } from "./builder.ts";
import { resolveTypes, typesWithout } from "./graph.ts";
import { scanPackages } from "./malware.ts";
import { cleanScanMaxAgeMs } from "./rescan.ts";

/** What building an approved graph reads from core's env. */
export type PackageBuildEnv = BuilderEnv &
  CacheEnv &
  OutboxEnv &
  Pick<Env, "CONNECT">;

// Building an approved graph: the package builder (packages/builder.ts)
// fetches each version of the lock, checks it against the lock's
// integrity, and bundles each entry the App imports into one module, the
// code they share in chunks. What could go wrong, and what stops it:
//
// - Building what nobody approved: the lock comes from the approval alone
//   (`approvedLock`); a graph that is pending, denied or revoked builds
//   nothing.
// - Other bytes than approved: the builder checks each tarball's SHA-512
//   against the lock's integrity, the one the approval's hash covers,
//   before a byte of it is unpacked, and refuses the build otherwise.
// - A version reported as malware since it was approved: the clock scans
//   every approval again (rescan.ts) and revokes its graph at once on a
//   report. A build asks neither source itself: it uses a graph only
//   while the approval's last clean scan is at most `cleanScanMaxAgeMs`
//   old, and is refused, logged as an error, past it.
// - What the builder answers: its code is Grasp's, but it handled hostile
//   bytes, so its answer is checked like any input.
// - A cached build standing in for governance: an App's modules may come
//   from the build cache, keyed by the graph's hash, which covers every
//   tarball's integrity, and the builder's version; the approval, its
//   last clean scan's age and the audit are checked on every build all
//   the same.
// - A build that fails or can't run now breaking an App: a published
//   App's modules are its release's, never built again; a draft's build
//   that the builder refuses or can't answer fails that build alone, with
//   why for the agent, and the App's preview keeps its last working
//   build (app-preview.ts).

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

/** A build's outcome as kept: as the builder answered it (`BuildOutcome`). */
const keptOutcomeSchema = z.union([
  z.object({ built: packageBuildAnswerSchema }),
  z.object({ refusal: z.string(), final: z.boolean() }),
]);

/**
 * The builds asked for now, by their key: two that ask for the same build
 * at once share one call of the builder (`sharedRun`), as pages.ts
 * shares a page build.
 */
const packageBuilds = new Map<string, SharedRun<string>>();

/**
 * Each entry of `imports` (lock `lock`'s, graph `graphHash`) built into one
 * ES module for `target`, down to what is taken of it, and the chunks the
 * entries share, by the package builder: kept in the build cache under
 * the graph, the target, what is taken and the builder's version, so the
 * same build is made once for every App, outlives a release of core, and
 * is made again by a new builder. A refusal of the whole build is
 * `package.refused`, with the builder's reason, kept where it is final;
 * the builder unavailable is `dependency.unchecked`, nothing kept. None
 * is asked for where nothing is imported.
 */
const bundleCached = async (
  env: PackageBuildEnv,
  graphHash: string,
  lock: GraspLock,
  target: PackageTarget,
  imports: PackageImports
): Promise<Bundled> => {
  const asked = Object.keys(imports).filter((entry) =>
    lock.entries.includes(entry)
  );
  if (asked.length === 0) {
    return { modules: {}, chunks: {}, refused: {}, commonJs: [] };
  }
  const version = await builderVersion(env);
  const key = await cacheKeyOf(
    "package-modules",
    [graphHash, target, imports],
    `builder-${version}`
  );
  const text = await sharedRun(
    packageBuilds,
    key,
    builderWaitMs,
    async (): Promise<string> => {
      const kept = await readCache(env, key);
      if (kept !== undefined) {
        return kept;
      }
      const { outcome, keep } = await builtByBuilder(
        env,
        { lock, target, imports },
        version
      );
      const made = JSON.stringify(outcome satisfies BuildOutcome);
      if (keep) {
        // Kept before it is answered, so whoever asks next finds it.
        await writeCache(env, key, made);
      }
      return made;
    }
  );
  const outcome = keptOutcomeSchema.parse(JSON.parse(text));
  if ("refusal" in outcome) {
    throw packageErrors.create("package.refused", {
      refusals: [outcome.refusal],
    });
  }
  const { modules, chunks, refused, commonJs } = outcome.built;
  if (
    asked.some(
      (entry) =>
        !Object.hasOwn(modules, entry) && !Object.hasOwn(refused, entry)
    )
  ) {
    throw new Error("The package builder left out an entry.");
  }
  return { modules, chunks, refused, commonJs };
};

/**
 * Checks, as packages are asked for (`asked`, by name), that each entry
 * of theirs in `lock` loads where an App runs it, built by the package
 * builder for a page and for server code, taking nothing of it but what
 * it does as it loads: one that loads in neither (a package made for
 * Node.js, say) is `package.refused` with why, before anyone is asked to
 * approve it; one for server code alone, or pages alone, is an App's to
 * import there, its build saying why where it can't; the builder unavailable
 * is `dependency.unchecked`, to try again. What it can't know is decided
 * at each build: what the App's code takes of each entry.
 */
export const checkPackages = async (
  env: PackageBuildEnv,
  lock: GraspLock,
  asked: readonly string[]
): Promise<void> => {
  const graphHash = await graspLockHash(lock);
  const imports = Object.fromEntries(
    lock.entries
      .filter((entry) => asked.includes(entryPackage(entry)))
      .map((entry) => [entry, [entryLoads]])
  );
  const [page, server] = await Promise.all([
    bundleCached(env, graphHash, lock, "browser", imports),
    bundleCached(env, graphHash, lock, "worker", imports),
  ]);
  const refusals = Object.entries(page.refused)
    .filter(([entry]) => entry in server.refused)
    .flatMap(([, why]) => why);
  if (refusals.length > 0) {
    throw packageErrors.create("package.refused", { refusals });
  }
};

/**
 * Each entry of `subject`'s current approved graph `graphHash`, built into
 * one ES module for `target`, by entry, and the chunks the entries share,
 * down to what `taken` says is taken of each of the graph's entries
 * (`PackageImports`), audited as an install by `actor`
 * (`dependency.built`); and the approval it stands on, which must have
 * been found clean at most `cleanScanMaxAgeMs` ago (`package.scan_overdue`
 * past it). The bytes may come from, and go to, the build cache
 * (`bundleCached`): the approval and its scan's age are checked, and the
 * build audited, all the same.
 */
export const buildPackages = async (
  env: PackageBuildEnv,
  actor: AuditActor,
  subject: DependencySubject,
  graphHash: string,
  target: PackageTarget,
  taken: (entries: readonly string[]) => PackageImports
): Promise<Bundled & { approval: string }> => {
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
  const { modules, chunks, refused, commonJs } = await bundleCached(
    env,
    graphHash,
    lock,
    target,
    taken(lock.entries)
  );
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
 * graph, target, that and the builder's version; none while it has no
 * approval. Each build checks the approval and its last clean scan's age
 * again, and is audited for the App. A graph revoked since is no
 * approval: the next build refuses what imports it, as not approved.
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
      )
  );
  // Why an entry didn't build for `target` too: the compiler says so
  // where the App imports it.
  return {
    text: JSON.stringify({ graphHash, modules, chunks, refused, commonJs }),
    graphHash,
  };
};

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

/** A types object's head: its size and SHA-256. */
type TypesHead = z.infer<typeof packageTypesBlobSchema>;

/**
 * Where graph `graphHash`'s package types made by builder version
 * `version` are kept: their head (`packageTypesBlobSchema`), a hundred
 * bytes or so, in the build cache, and their object beside it.
 */
interface TypesKeys {
  key: string;
  blobKey: string;
}

/** `TypesKeys` of graph `graphHash` under `env`'s builder's version now. */
export const typesKeysOf = async (
  env: PackageBuildEnv,
  graphHash: string
): Promise<TypesKeys & { version: string }> => {
  const version = await builderVersion(env);
  const key = await cacheKeyOf(
    "package-types",
    [graphHash],
    `builder-${version}`
  );
  return { key, blobKey: key.replace(/\.json$/u, ".blob"), version };
};

/**
 * A types object (`[u32 length][the list][each file]`) as a check is
 * handed it: its list, and its files' bytes; `head` names it.
 */
const typesOfObject = (object: Uint8Array, head: TypesHead): PackageTypes => {
  const length = new DataView(
    object.buffer,
    object.byteOffset,
    object.byteLength
  ).getUint32(0, true);
  const list = packageTypesSchema.parse(
    JSON.parse(new TextDecoder().decode(object.subarray(4, 4 + length)))
  );
  const blob = object.subarray(4 + length);
  return { ...list, size: blob.byteLength, sha256: head.sha256, blob };
};

/**
 * The head graph `graphHash`'s package types are kept under, for the
 * builder now: one read, the test of whether they are kept; none where
 * they aren't, or where it (or the builder's version) can't be read now
 * (logged).
 */
const keptTypesEntry = async (
  env: PackageBuildEnv,
  graphHash: string
): Promise<(TypesHead & { keys: TypesKeys }) | undefined> => {
  try {
    const keys = await typesKeysOf(env, graphHash);
    const text = await readCache(env, keys.key);
    return text === undefined
      ? undefined
      : { ...packageTypesBlobSchema.parse(JSON.parse(text)), keys };
  } catch (error) {
    log.warn("packages.types_unread", { graphHash, ...errorFields(error) });
    return undefined;
  }
};

/**
 * The types `head` names, whole, read from their object: none where it
 * can't be read now, or isn't the one it names (logged).
 */
const withKeptBlob = async (
  env: PackageBuildEnv,
  graphHash: string,
  head: TypesHead & { keys: TypesKeys }
): Promise<PackageTypes | undefined> => {
  try {
    const object = await env.FILES.get(head.keys.blobKey);
    if (object === null) {
      return undefined;
    }
    const bytes = new Uint8Array(await object.arrayBuffer());
    return bytes.byteLength === head.size &&
      (await sha256HexOfBytes(bytes)) === head.sha256
      ? typesOfObject(bytes, head)
      : undefined;
  } catch (error) {
    log.warn("packages.types_unread", { graphHash, ...errorFields(error) });
    return undefined;
  }
};

/**
 * Graph `graphHash`'s package types as kept, whole: none until they are
 * made (`preparePackageTypes`), and none where they can't be read now
 * (storage failing, the entry not in its shape, the builder's version
 * unknown), logged: what a check then reads as not ready, never a
 * failure.
 */
const keptPackageTypes = async (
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
 * checks: pinned (`pinnedTypesOf`), gathered by the package builder into
 * one object, and kept with a small entry in the build cache, under the
 * builder's version. Run once a graph is approved, and by a check that
 * finds them not ready, never in its way. What fails just now is tried
 * again a few times, then thrown, nothing kept: the next check starts it
 * again.
 */
export const preparePackageTypes = async (
  env: PackageBuildEnv,
  app: string,
  graphHash: string
): Promise<PackageTypes> => {
  const subject: DependencySubject = { type: "app", id: app };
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
      const { key, blobKey, version } = await typesKeysOf(env, graphHash);
      // oxlint-disable-next-line no-await-in-loop -- as above
      const { bytes, keep } = await typesByBuilder(
        env,
        { lock, types },
        version
      );
      const head: TypesHead = {
        size: bytes.byteLength,
        // oxlint-disable-next-line no-await-in-loop -- as above
        sha256: await sha256HexOfBytes(bytes),
      };
      const made = typesOfObject(bytes, head);
      if (keep) {
        // The object first: a head is kept only once what it names is.
        // oxlint-disable-next-line no-await-in-loop -- as above
        await env.FILES.put(blobKey, bytes);
        // oxlint-disable-next-line no-await-in-loop -- as above
        await writeCache(env, key, JSON.stringify(head));
      }
      return made;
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
  readonly entry: TypesHead | undefined;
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
  const kept = await keptTypesEntry(env, graphHash);
  if (kept === undefined) {
    waitUntil(preparedInBackground(env, app, graphHash));
  }
  let whole: Promise<PackageTypes | undefined> | undefined;
  let missed = false;
  return {
    graphHash,
    entry:
      kept === undefined ? undefined : { size: kept.size, sha256: kept.sha256 },
    types: async () => {
      const read = await (whole ??=
        kept === undefined
          ? Promise.resolve(notKept)
          : withKeptBlob(env, graphHash, kept));
      if (kept !== undefined && read === undefined && !missed) {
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
