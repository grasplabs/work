import { appCodeKind, sourceCode } from "@grasp-os/compiler";
import type { PackageTypesRequest } from "@grasp-os/compiler";
import { packageImportsOf } from "@grasp-os/runtime/definition";
import { dependencyErrors, packageKey } from "@grasp-os/shared/dependencies";
import type { DependencySubject } from "@grasp-os/shared/dependencies";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { appIdSchema } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import {
  packageErrors,
  packageManifestBytes,
  packageTypesLockSchema,
} from "@grasp-os/shared/packages";
import type {
  GraspLock,
  PackageImports,
  PackageManifest,
  PackageTypesHead,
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
import {
  cacheKeyOf,
  forgetCache,
  readCache,
  writeCache,
} from "../build-cache.ts";
import type { CacheEnv } from "../build-cache.ts";
import { packageTypes } from "../db/core/schema.ts";
import { brokeOnTheWay, objectNamed } from "../durable-objects.ts";
import {
  approvedLock,
  auditTargetOf,
  auditTypesMalware,
  latestApproval,
} from "./approvals.ts";
import {
  builderRunMs,
  builderVersion,
  builtByBuilder,
  manifestOf,
  typesByBuilder,
  keptTypesHeadOf,
} from "./builder.ts";
import type { BuildRequest, BuilderEnv, PackageTarget } from "./builder.ts";
import {
  packageManifestMaxAgeMs,
  packageTypesBlobKey,
  recordedAs,
} from "./files.ts";
import { resolveTypes, typesWithout } from "./graph.ts";
import { scanPackages } from "./malware.ts";
import { cleanScanMaxAgeMs } from "./rescan.ts";

/** What building an approved graph reads from core's env. */
export type PackageBuildEnv = BuilderEnv &
  CacheEnv &
  OutboxEnv &
  Pick<Env, "CONNECT" | "APP_PREVIEWS" | "DURABLE_OBJECT_JURISDICTION"> & {
    FILES: Pick<R2Bucket, "get" | "head" | "put" | "delete">;
  };

// Building an approved graph: the package builder (packages/builder.ts)
// fetches each version of the lock, checks it against the lock's
// integrity, and bundles each entry the App imports into one module, the
// code they share in chunks. What could go wrong, and what stops it:
//
// - Building what nobody approved: the lock comes from the approval alone
//   (`approvedLock`); a graph that is pending, denied or revoked builds
//   nothing, and nothing is fetched or built as packages are asked for. A
//   package that can't be built is told to the agent in plain words when
//   an App builds it after its approval.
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
//   tarball's integrity, and the builder's version; the approval and its
//   last clean scan's age are checked on every build all the same, and
//   each build of them audited.
// - A build that fails or can't run now breaking an App: a published
//   App's modules are its release's, never built again; a draft's build
//   that the builder refuses or can't answer fails that build alone, with
//   why for the agent, and the App's preview keeps its last working
//   build (app-preview.ts).
// - A build started by a call that ends before it does (a call over core's
//   Worker's `/rpc` ends with its connection): every build runs in the
//   App's own object (`bundleInObject`), which outlives whoever asks. An
//   object that resets or goes under a build answers the packages
//   couldn't be checked now; the next ask, in the object as it is then,
//   builds at once.
// - A builder asked over and over while it can't answer: its "not now"
//   (unavailable, or a refusal it doesn't say is final) is held a minute
//   for the App that had it, whatever build (or, apart, types) it asks
//   for, never by graph or import names (`unlessHeld`, `versionFor`), so
//   no edit, reload or check of it asks again meanwhile; past the minute,
//   its next ask, whichever, asks. Only a refusal the builder says is final
//   is kept, by graph and builder version: a new builder, or an explicit
//   check (`checkedExplicitly`), asks again.
// - Package bytes held whole: never. The builder's files go from its
//   answer into storage by stream (builder.ts), a build of App code is
//   handed their manifest alone (at most `packageManifestBytes`), and a
//   frame or a release copies them storage to storage (files.ts). What
//   an App's object holds for its packages, whatever their size: a
//   manifest, and one piece of an answer as it streams.

/**
 * What a final refusal kept under a build's key reads: the builder's
 * reason, and when it was kept (`at`, ms), so an explicit check after it
 * asks again (`checkedExplicitly`). Never a manifest's shape
 * (`packageManifestSchema`).
 */
const keptRefusalSchema = z.strictObject({
  refusal: z.string().min(1).max(500),
  at: z.number().int().nonnegative(),
});
type KeptRefusal = z.infer<typeof keptRefusalSchema>;

/** A final refusal kept under a key (`keptRefusalSchema`): none for any other line. */
const keptRefusalOf = (line: string): KeptRefusal | undefined => {
  let refused: unknown;
  try {
    refused = JSON.parse(line);
  } catch {
    return undefined;
  }
  const refusal = keptRefusalSchema.safeParse(refused);
  return refusal.success ? refusal.data : undefined;
};

/** `refusal`, final, as it is kept under a key, from now. */
const refusalLine = (refusal: string): string =>
  JSON.stringify({ refusal, at: Date.now() });

/** `package.refused`, with the builder's reason and whether it is final. */
const refusedWith = (refusal: string, final: boolean): Error =>
  packageErrors.create("package.refused", { refusals: [refusal], final });

/**
 * How long the builder's "not now" is held for an App (`unlessHeld`,
 * `versionFor`): its sentences say to try again in a minute.
 */
export const builderHoldMs = 60_000;

/** The builder's "not now" an App had, and when. */
interface NotNow {
  readonly error: Error;
  readonly at: number;
}

/**
 * A "not now" `held` that ran out, held again from now while the one ask
 * past it is under way (`unlessHeld`, `versionFor`); none where there
 * was none, so asks of a builder that answered go on at once.
 */
const probing = (held: NotNow | undefined): NotNow | undefined =>
  held === undefined ? undefined : { error: held.error, at: Date.now() };

/** Where an App's "not now" of its builds, or of its types, is held: in its object's `PackageWork`. */
interface NotNowHold {
  notNow: NotNow | undefined;
}

/**
 * `ask` of the builder for the App whose hold `hold` is, unless its
 * "not now" is held under `builderHoldMs`: that thrown again instead,
 * the builder asked nothing. Past it, `ask` asks, its "not now" held
 * again from then until it answers (`probing`): every other ask of the
 * App meanwhile gets that, so a builder just back is asked once, not by
 * all that waited. The builder unavailable (`dependency.unchecked`), or
 * what `notNowOf` makes of a refusal for now, held from then: a "not now"
 * of the builder, never of what was asked, so asking anything else of it
 * within the minute asks nothing. An ask that never answers (its object
 * reset) leaves the hold to end by itself.
 */
const unlessHeld = async <T>(
  hold: NotNowHold,
  ask: () => Promise<T>,
  notNowOf: (answer: T) => Error | undefined
): Promise<T> => {
  const held = hold.notNow;
  if (held !== undefined && Date.now() - held.at < builderHoldMs) {
    throw held.error;
  }
  const mine = probing(held);
  hold.notNow = mine;
  /**
   * A "not now" this ask found holds from now, whoever set the one
   * before; an answer lets go only of the hold this ask set, never one
   * another ask found meanwhile.
   */
  const settled = (next: NotNow | undefined): void => {
    if (next !== undefined || hold.notNow === mine) {
      hold.notNow = next;
    }
  };
  try {
    const answer = await ask();
    const error = notNowOf(answer);
    settled(error === undefined ? undefined : { error, at: Date.now() });
    return answer;
  } catch (error) {
    settled(
      error instanceof Error &&
        dependencyErrors.codeOf(error) === "dependency.unchecked"
        ? { error, at: Date.now() }
        : undefined
    );
    throw error;
  }
};

/** A refusal for now as it is held (`unlessHeld`): none for an answer, or a final refusal. */
const refusedForNow = (
  answered: { refusal: string; final: boolean } | { line: string }
): Error | undefined =>
  "refusal" in answered && !answered.final
    ? refusedWith(answered.refusal, false)
    : undefined;

/** How many Apps' failures to read the builder's version an isolate holds (`versionFor`), the oldest let go of first. */
const versionHoldsMax = 1024;

/**
 * The failures to read the builder's version (builder.ts
 * `builderVersion`) this isolate holds, by the App that asked, and when:
 * answered again within `builderHoldMs`, whatever the App asks it for.
 */
const versionHolds = new Map<string, NotNow>();

/**
 * The builder's version, as App `app` asks it: a failure to read it held
 * for the App (`versionHolds`), and held again while the one read past
 * that hold is under way (`probing`). Never one read shared by asks at
 * the same time: an ask made after the builder was deployed would take
 * the version a read started before it, and its build be refused as made
 * by another version.
 */
const versionFor = async (
  env: PackageBuildEnv,
  app: string
): Promise<string> => {
  const held = versionHolds.get(app);
  if (held !== undefined && Date.now() - held.at < builderHoldMs) {
    throw held.error;
  }
  const mine = probing(held);
  versionHolds.delete(app);
  if (mine !== undefined) {
    versionHolds.set(app, mine);
  }
  /** Lets go of the hold this read set, never one another read set meanwhile. */
  const letGo = (): void => {
    if (versionHolds.get(app) === mine) {
      versionHolds.delete(app);
    }
  };
  try {
    const version = await builderVersion(env);
    letGo();
    return version;
  } catch (error) {
    if (!(error instanceof Error)) {
      letGo();
      throw error;
    }
    // Its own entry first, so the oldest let go of is another App's.
    versionHolds.delete(app);
    for (const oldest of versionHolds.keys()) {
      if (versionHolds.size < versionHoldsMax) {
        break;
      }
      versionHolds.delete(oldest);
    }
    versionHolds.set(app, { error, at: Date.now() });
    throw error;
  }
};

/** The manifest of a build of nothing: none is asked for where nothing is imported. */
const nothingBuilt = JSON.stringify({ files: [], entries: {}, refused: {} });

/** Whether `imports` takes anything of `lock`: none is asked for otherwise. */
const takesAny = (lock: GraspLock, imports: PackageImports): boolean =>
  Object.keys(imports).some((entry) => lock.entries.includes(entry));

/**
 * The most a kept manifest or types head is: the builder's line, and a
 * little for a refusal kept in its place.
 */
const keptLineBytes = packageManifestBytes + 1024;

/** What is kept under a build's key: its manifest line, as the builder answered it, or a final refusal. */
type KeptBuild = { line: string; manifest: PackageManifest } | KeptRefusal;

/** What a key with nothing usable kept under it answers. */
const noAnswer: KeptBuild | undefined = undefined;

/**
 * The answer kept under `key` for `request`: a build's manifest line, as
 * the builder answered it, or a final refusal. None where nothing is
 * kept, or it is older than `packageManifestMaxAgeMs` (files.ts), so
 * every file it names is still kept; anything else kept there (not in
 * its shape) is deleted, and none answered. A manifest is at most
 * `packageManifestBytes`: all of an answer that is ever held.
 */
const keptAnswer = async (
  env: PackageBuildEnv,
  key: string,
  request: Extract<BuildRequest, { target: unknown }>
): Promise<KeptBuild | undefined> => {
  const line = await readCache(env, key, {
    refresh: false,
    maxBytes: keptLineBytes,
    maxAgeMs: packageManifestMaxAgeMs,
  });
  if (line === undefined) {
    return noAnswer;
  }
  const manifest = manifestOf(line, request);
  if (manifest !== undefined) {
    return { line, manifest };
  }
  const refusal = keptRefusalOf(line);
  if (refusal !== undefined) {
    return refusal;
  }
  log.error("packages.kept_not_whole", { key });
  await forgetCache(env, key);
  return noAnswer;
};

/**
 * The builder's version as App `app`'s code built against an approved
 * graph is checked by (`currentApproval`): `unread` where it can't be
 * read now, so no verdict kept by a version is used.
 */
const builderVersionFor = async (
  env: PackageBuildEnv,
  app: string
): Promise<string> => {
  try {
    return await versionFor(env, app);
  } catch {
    return "unread";
  }
};

/**
 * The App's approved packages as they are now, as a verdict and an
 * inspection are keyed by them (app-gate.ts `GateStore.verdict`,
 * app-inspection.ts `inspectionKey`): the graph of its latest approval,
 * which an approval changes and a revocation of it changes back, with the
 * version of the package builder that builds it (`builderVersionFor`), so
 * a builder's release checks the draft again, never answering what the
 * one before refused or passed; null for none.
 */
export const currentApproval = async (
  env: PackageBuildEnv,
  app: string
): Promise<string | null> => {
  const graph = await latestApproval(env, { type: "app", id: app });
  return graph === undefined
    ? null
    : `${graph}@${await builderVersionFor(env, app)}`;
};

/**
 * What an App's object keeps of its packages' builds and types: the runs
 * under way, by key, so two that ask the same at once share one ask of
 * the builder (`sharedRun`); the builder's last "not now" of its builds
 * and of its types, each held apart (`unlessHeld`), as a check needs its
 * build and never waits for its types; and when it was last checked
 * explicitly (`checkedAt`, ms), before which no final refusal kept is
 * answered: it is asked again. Only ever in an App's object
 * (app-preview.ts), which outlives what it starts; a new object holds
 * none.
 */
export interface PackageWork {
  readonly builds: Map<string, SharedRun<string>>;
  readonly types: Map<string, SharedRun<PackageTypesHead>>;
  readonly buildsHeld: NotNowHold;
  readonly typesHeld: NotNowHold;
  checkedAt: number;
}

/** An App's object's `PackageWork`, empty. */
export const newPackageWork = (): PackageWork => ({
  builds: new Map(),
  types: new Map(),
  buildsHeld: { notNow: undefined },
  typesHeld: { notNow: undefined },
  checkedAt: 0,
});

/**
 * An explicit ask (app-preview.ts `checked`, asked): every final refusal
 * kept before it asked again by the next build or types of the App, as
 * the agent may have changed what the builder sees since.
 */
export const checkedExplicitly = (work: PackageWork): void => {
  work.checkedAt = Date.now();
};

/** Where graph `graphHash`'s build for `target` of what `imports` takes is kept, by builder version `version`. */
const packageModulesKey = async (
  graphHash: string,
  target: PackageTarget,
  imports: PackageImports,
  version: string
): Promise<string> =>
  await cacheKeyOf(
    "package-modules",
    [graphHash, target, imports],
    `builder-${version}`
  );

/**
 * Each entry of `imports` (lock `lock`'s, graph `graphHash`) built for
 * `target`, down to what is taken of it, by the package builder of
 * version `version`, in an App's object (app-preview.ts
 * `packageModules`): the manifest of its files, as the builder answered
 * it, every file it names kept by its SHA-256 (builder.ts
 * `builtByBuilder`), and the manifest kept last, in the build cache under
 * the graph, the target, what is taken and the builder's version
 * (`packageModulesKey`), so the same build is made once for every App,
 * outlives a release of core, and is made again by a new builder. A
 * refusal of the whole build is `package.refused`, with the builder's
 * reason and whether it is final (`final`), kept where it is final and
 * answered from there until an explicit check after it
 * (`checkedExplicitly`); the builder unavailable is
 * `dependency.unchecked`, nothing kept; either held a minute for the App
 * (`unlessHeld`), whatever build it asks for.
 */
export const bundleHeld = async (
  env: PackageBuildEnv,
  work: PackageWork,
  version: string,
  graphHash: string,
  lock: GraspLock,
  target: PackageTarget,
  imports: PackageImports
): Promise<string> => {
  const request = { lock, target, imports };
  const key = await packageModulesKey(graphHash, target, imports, version);
  return await sharedRun(
    work.builds,
    key,
    builderRunMs,
    async (): Promise<string> => {
      // Kept: answered as it is, never written again, so it ages with
      // the files it names (files.ts `packageManifestMaxAgeMs`); a final
      // refusal kept before an explicit check asked again.
      const kept = await keptAnswer(env, key, request);
      if (kept !== undefined && "line" in kept) {
        return kept.line;
      }
      if (kept !== undefined && kept.at >= work.checkedAt) {
        throw refusedWith(kept.refusal, true);
      }
      const answered = await unlessHeld(
        work.buildsHeld,
        async () => await builtByBuilder(env, request, version),
        refusedForNow
      );
      if ("refusal" in answered) {
        if (answered.final) {
          await writeCache(env, key, refusalLine(answered.refusal));
        }
        throw refusedWith(answered.refusal, answered.final);
      }
      // Last, once every file it names is kept: a cut answer keeps none.
      await writeCache(env, key, answered.line);
      return answered.line;
    }
  );
};

/**
 * `bundleHeld` in App `app`'s object, wherever it is asked from: in
 * process within the object's own work (durable-objects.ts
 * `objectNamed`), through its stub otherwise, so a build outlives a call
 * that ends first, and is asked once per change however many ask. An
 * object that resets or goes as it builds (`brokeOnTheWay`) is the
 * packages unchecked for now, never asked again here: the next ask
 * builds it, in the object as it is then, which holds nothing of it.
 */
const bundleInObject = async (
  env: PackageBuildEnv,
  app: string,
  version: string,
  graphHash: string,
  lock: GraspLock,
  target: PackageTarget,
  imports: PackageImports
): Promise<string> => {
  try {
    return await objectNamed(
      env,
      env.APP_PREVIEWS,
      appIdSchema.parse(app)
    ).packageModules(version, graphHash, lock, target, imports);
  } catch (error) {
    if (!brokeOnTheWay(error)) {
      throw error;
    }
    log.warn("packages.object_reset", { app, ...errorFields(error) });
    throw dependencyErrors.create("dependency.unchecked");
  }
};

/**
 * Of `subject`'s current approved graph `graphHash`, what a build for
 * `target` is handed, down to what `taken` says is taken of each of the
 * graph's entries (`PackageImports`): the approval it stands on, which
 * must have been found clean at most `cleanScanMaxAgeMs` ago
 * (`package.scan_overdue` past it); the key its manifest is kept under
 * (`packageModulesKey`), which carries the builder's version; and the
 * manifest (`line`): as kept, read with no call of the App's object, or
 * else made by its object (`bundleInObject`), which answers a final
 * refusal kept there too. None is asked for where nothing is taken.
 */
const packagesBuilt = async (
  env: PackageBuildEnv,
  subject: DependencySubject,
  graphHash: string,
  target: PackageTarget,
  taken: (entries: readonly string[]) => PackageImports
): Promise<{
  approval: string;
  key: string;
  line: string;
  lock: GraspLock;
}> => {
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
  if (!takesAny(lock, imports)) {
    return { approval, key: "none", line: nothingBuilt, lock };
  }
  const version = await versionFor(env, subject.id);
  const key = await packageModulesKey(graphHash, target, imports, version);
  const request = { lock, target, imports };
  const kept = await keptAnswer(env, key, request);
  const line =
    kept !== undefined && "line" in kept
      ? kept.line
      : await bundleInObject(
          env,
          subject.id,
          version,
          graphHash,
          lock,
          target,
          imports
        );
  return { approval, key, line, lock };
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
 * its current approval's graph, each entry built for `target` down to
 * what the files take of it (`packageImportsOf`), as the manifest of the
 * builder's files, which are kept apart (files.ts); none while it has no
 * approval. What stands for them where a build of the App's code is
 * keyed (`key`): the graph and the manifest's own SHA-256, so a build is
 * kept only as long as the files it names (files.ts
 * `packageManifestMaxAgeMs`); where its manifest is kept (`manifestKey`,
 * which carries the builder's version); and the text the build is
 * handed (`text`), audited for the App as a build of them
 * (`dependency.built`) the first time it is read, which is only once a
 * build is made. Each call checks the approval and its last clean scan's
 * age again. A graph revoked since is no approval: the next build
 * refuses what imports it, as not approved.
 */
export const appPackageModules = async (
  env: PackageBuildEnv,
  app: string,
  target: PackageTarget,
  files: Readonly<Record<string, string>>
): Promise<
  | {
      key: string;
      manifestKey: string;
      text: () => Promise<string>;
      graphHash: string;
    }
  | undefined
> => {
  const subject: DependencySubject = { type: "app", id: app };
  const graphHash = await latestApproval(env, subject);
  if (graphHash === undefined) {
    return undefined;
  }
  const { approval, key, line, lock } = await packagesBuilt(
    env,
    subject,
    graphHash,
    target,
    (entries) =>
      packageImportsOf(
        Object.entries(files).filter(([path]) => compiledFor[target](path)),
        entries
      )
  );
  const graph = JSON.stringify(graphHash);
  let audited: Promise<void> | undefined;
  return {
    key: `{"graphHash":${graph},"manifest":${JSON.stringify(await sha256Hex(line))}}`,
    manifestKey: key,
    text: async () => {
      audited ??= (async () => {
        const db = drizzle(env.DB);
        await auditedBatch(env, db, [
          outboxed(db, {
            actor: { type: "system" },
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
      })();
      await audited;
      return `{"graphHash":${graph},"manifest":${line}}`;
    },
    graphHash,
  };
};

/**
 * Forgets the manifests kept under `keys`, each the very key a build read
 * it by (`appPackageModules`, pages.ts `WithManifest`): for a stage, a
 * seal or a call that found a file one names gone (files.ts
 * `PackageFileGoneError`), so the next build asks the builder again,
 * which puts its files again. Whether every one went: a build after one
 * that didn't still reads it. Logged, never thrown.
 */
export const forgetManifests = async (
  env: Pick<PackageBuildEnv, "FILES">,
  keys: readonly (string | null)[]
): Promise<boolean> => {
  let forgot = true;
  for (const key of new Set(keys)) {
    if (key !== null) {
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      forgot = (await forgetCache(env, key)) && forgot;
    }
  }
  return forgot;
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

/** Where graph `graphHash`'s package types made by builder version `version` are kept: their head, in the build cache. */
const typesKeyOf = async (
  env: PackageBuildEnv,
  app: string,
  graphHash: string
): Promise<{ key: string; version: string }> => {
  const version = await versionFor(env, app);
  const key = await cacheKeyOf(
    "package-types",
    [graphHash],
    `builder-${version}`
  );
  return { key, version };
};

/**
 * The types head kept under `key` (`packageTypesHeadSchema`): what a
 * check of them is handed and keyed by, at most `packageManifestBytes`;
 * or the builder's final refusal of them (`keptRefusalOf`), as a
 * build's is. None where nothing is kept, it is older than
 * `packageManifestMaxAgeMs` (files.ts), or it can't be read now (logged).
 */
const keptTypesHead = async (
  env: PackageBuildEnv,
  key: string
): Promise<PackageTypesHead | KeptRefusal | undefined> => {
  const line = await readCache(env, key, {
    refresh: false,
    maxBytes: keptLineBytes,
    maxAgeMs: packageManifestMaxAgeMs,
  });
  if (line === undefined) {
    return undefined;
  }
  const head = keptTypesHeadOf(line);
  if (head !== undefined) {
    return head;
  }
  const refusal = keptRefusalOf(line);
  if (refusal !== undefined) {
    return refusal;
  }
  log.error("packages.kept_not_whole", { key });
  await forgetCache(env, key);
  return undefined;
};

/** The head graph `graphHash`'s package types are kept under for the builder now; none where it, or the builder's version, can't be read now (logged). */
const keptTypesOf = async (
  env: PackageBuildEnv,
  app: string,
  graphHash: string
): Promise<PackageTypesHead | undefined> => {
  try {
    const { key } = await typesKeyOf(env, app, graphHash);
    const kept = await keptTypesHead(env, key);
    return kept === undefined || "refusal" in kept ? undefined : kept;
  } catch (error) {
    log.warn("packages.types_unread", { graphHash, ...errorFields(error) });
    return undefined;
  }
};

/**
 * Whether the blob of types `head` names is kept as it names it: its
 * size, and the SHA-256 storage recorded as it was put, its bytes never
 * read.
 */
const blobKept = async (
  env: PackageBuildEnv,
  head: PackageTypesHead
): Promise<boolean> => {
  const kept = await env.FILES.head(packageTypesBlobKey(head.sha256));
  return (
    kept !== null && kept.size === head.size && recordedAs(kept, head.sha256)
  );
};

/**
 * Makes the types of App `app`'s approved graph `graphHash` ready for its
 * checks, in its object (`work`): pinned (`pinnedTypesOf`), gathered by
 * the package builder into one blob, streamed into storage as it comes
 * (builder.ts `typesByBuilder`), and their head kept last, in the build
 * cache, under the builder's version; two that ask at once share one
 * call of the builder (`sharedRun`). Run once a graph is approved, and by
 * a check that finds them not ready, never in its way. What fails is
 * thrown; a final refusal kept under their key, as a build's
 * (`bundleHeld`), answered from there by every object until the builder
 * changes or the App is checked explicitly after it
 * (`checkedExplicitly`); the builder's "not now" held a minute by the
 * builder (builder.ts `unlessHeld`).
 */
export const preparePackageTypes = async (
  env: PackageBuildEnv,
  work: PackageWork,
  app: string,
  graphHash: string
): Promise<PackageTypesHead> => {
  const { key, version } = await typesKeyOf(env, app, graphHash);
  return await sharedRun(
    work.types,
    key,
    builderRunMs,
    async (): Promise<PackageTypesHead> => {
      const kept = await keptTypesHead(env, key);
      // Refused for good, kept since the last explicit check: answered
      // as it is, the builder asked nothing.
      if (kept !== undefined && "refusal" in kept) {
        if (kept.at >= work.checkedAt) {
          throw refusedWith(kept.refusal, true);
        }
      } else if (kept !== undefined && (await blobKept(env, kept))) {
        // Their head kept, and the blob it names: made. Their blob gone
        // or changed: made again, their head written over last.
        return kept;
      }
      const subject: DependencySubject = { type: "app", id: app };
      const { lock } = await approvedLock(env, subject, graphHash);
      const types = await pinnedTypesOf(env, subject, graphHash, lock);
      const answered = await unlessHeld(
        work.typesHeld,
        async () => await typesByBuilder(env, { lock, types }, version),
        refusedForNow
      );
      if ("refusal" in answered) {
        // Kept where final, as a build's refusal is.
        if (answered.final) {
          await writeCache(env, key, refusalLine(answered.refusal));
        }
        throw refusedWith(answered.refusal, answered.final);
      }
      // Last, once their blob is kept: a cut answer keeps none.
      await writeCache(env, key, answered.line);
      return answered.manifest;
    }
  );
};

/** `preparePackageTypes`, its failure logged, never thrown: for `waitUntil`. */
export const preparedInBackground = async (
  env: PackageBuildEnv,
  work: PackageWork,
  app: string,
  graphHash: string
): Promise<void> => {
  try {
    await preparePackageTypes(env, work, app, graphHash);
  } catch (error) {
    log.warn("packages.types_not_ready", {
      app,
      graphHash,
      ...errorFields(error),
    });
  }
};

/**
 * A lock's package types as a check is handed them: their head, which
 * lists their files (the compiler's `PackageTypesRequest`), and a reader
 * of their blob (`read`), which the checker reads it with, a range at a
 * time, where it runs (the compiler's checker.ts): the blob is never
 * read whole here.
 */
export interface PackageTypesHanded {
  readonly request: PackageTypesRequest;
  readonly read: (offset: number, length: number) => Promise<Uint8Array>;
}

/**
 * `head`'s types as a check is handed them: none where their blob isn't
 * kept as their head names it (its size, and the SHA-256 storage
 * recorded as it was put), logged. Its ranges are read from storage as
 * the checker asks for them, one at a time.
 */
const handedOf = async (
  env: PackageBuildEnv,
  graphHash: string,
  head: PackageTypesHead
): Promise<PackageTypesHanded | undefined> => {
  const key = packageTypesBlobKey(head.sha256);
  try {
    if (!(await blobKept(env, head))) {
      log.warn("packages.types_unread", { graphHash, why: "blob" });
      return undefined;
    }
  } catch (error) {
    log.warn("packages.types_unread", { graphHash, ...errorFields(error) });
    return undefined;
  }
  return {
    request: { ...head.list, size: head.size, sha256: head.sha256 },
    read: async (offset, length) => {
      const range = await env.FILES.get(key, { range: { offset, length } });
      if (range === null) {
        throw new Error("The package types are gone.");
      }
      return new Uint8Array(await range.arrayBuffer());
    },
  };
};

/**
 * The types App `app`'s checks of its approved graph `graphHash` are
 * handed, the graph its build bundled (`appPackageModules`), never chosen
 * again: whether they are kept, from their head alone (`keptTypesOf`),
 * whose SHA-256 keys a check; and their head and blob's reader
 * (`PackageTypesHanded`), should a check run. Their preparation started
 * in the App's object where they aren't kept, or their blob isn't as
 * their head names it (`preparePackageTypes`), should their start at the
 * approval not have made them (app-preview.ts `packagesApproved`). A
 * check never waits for types: handed none, it checks as one of an App
 * without them does (its verdict marked `typesLater`, app-gate.ts). A
 * release's seal alone waits (`waited`), and is refused for now without
 * them.
 */
export interface PackageTypesNow {
  readonly graphHash: string;
  /**
   * Their head, where they are kept: what keys a check, their list (which
   * entries are typed loosely) with their object's size and SHA-256.
   */
  readonly entry: PackageTypesHead | undefined;
  /** Their types as a check is handed them: none where they aren't kept, or their blob isn't. */
  readonly types: () => Promise<PackageTypesHanded | undefined>;
  /** Whether they couldn't be had so far: not kept, or their blob not (`types`). */
  readonly missed: () => boolean;
  /**
   * Their types, waited for: made in the App's object first where `types`
   * has none (`typesWanted`), then read as kept. What a release's seal is
   * checked with; none where they still can't be had.
   */
  readonly waited: () => Promise<PackageTypesHanded | undefined>;
}

/**
 * Has App `app`'s object make graph `graphHash`'s package types ready
 * (app-preview.ts `prepareTypes`), which outlives whoever asks. Logged,
 * never thrown: for `waitUntil`.
 */
const typesWanted = async (
  env: PackageBuildEnv,
  app: string,
  graphHash: string
): Promise<void> => {
  try {
    await objectNamed(
      env,
      env.APP_PREVIEWS,
      appIdSchema.parse(app)
    ).prepareTypes(graphHash);
  } catch (error) {
    log.warn("packages.types_not_ready", {
      app,
      graphHash,
      ...errorFields(error),
    });
  }
};

/**
 * Graph `graphHash`'s package types, made in App `app`'s object first
 * (`typesWanted`, which waits for them), then read as kept: none where
 * they still can't be had (logged where made).
 */
const madeAndRead = async (
  env: PackageBuildEnv,
  app: string,
  graphHash: string
): Promise<PackageTypesHanded | undefined> => {
  await typesWanted(env, app, graphHash);
  const head = await keptTypesOf(env, app, graphHash);
  return head === undefined ? undefined : await handedOf(env, graphHash, head);
};

/** App `app`'s package types of graph `graphHash` for its checks (`PackageTypesNow`). */
export const packageTypesOf = async (
  env: PackageBuildEnv,
  app: string,
  graphHash: string
): Promise<PackageTypesNow> => {
  const head = await keptTypesOf(env, app, graphHash);
  if (head === undefined) {
    waitUntil(typesWanted(env, app, graphHash));
    return {
      graphHash,
      entry: undefined,
      // None: their head isn't kept.
      types: async () => {
        await Promise.resolve(head);
      },
      missed: () => true,
      waited: async () => await madeAndRead(env, app, graphHash),
    };
  }
  let handed: Promise<PackageTypesHanded | undefined> | undefined;
  let missed = false;
  const now: PackageTypesNow = {
    graphHash,
    entry: head,
    types: async () => {
      handed ??= (async () => {
        const found = await handedOf(env, graphHash, head);
        if (found === undefined) {
          // Their blob gone, or not the one their head names: a miss,
          // made again in the App's object.
          missed = true;
          waitUntil(typesWanted(env, app, graphHash));
        }
        return found;
      })();
      return await handed;
    },
    missed: () => missed,
    waited: async () =>
      (await now.types()) ?? (await madeAndRead(env, app, graphHash)),
  };
  return now;
};

/**
 * The package types of App `app`'s current approval as a gate starts,
 * read once for every check of it (`packageTypesOf`): none for an App
 * with no approved packages.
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

/**
 * Whether graph `graphHash`'s package types are kept: their head, and the
 * blob it names as it names it (`blobKept`), its bytes never read. False
 * where either can't be read now (logged).
 */
export const packageTypesKept = async (
  env: PackageBuildEnv,
  app: string,
  graphHash: string
): Promise<boolean> => {
  const head = await keptTypesOf(env, app, graphHash);
  if (head === undefined) {
    return false;
  }
  try {
    return await blobKept(env, head);
  } catch (error) {
    log.warn("packages.types_unread", { graphHash, ...errorFields(error) });
    return false;
  }
};
