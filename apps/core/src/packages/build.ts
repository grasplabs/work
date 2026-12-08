import { appCodeKind, sourceCode } from "@grasp-os/compiler";
import type { PackageTypes } from "@grasp-os/compiler";
import { packageImportsOf } from "@grasp-os/runtime/definition";
import type { AuditActor } from "@grasp-os/shared/audit";
import { dependencyErrors, packageKey } from "@grasp-os/shared/dependencies";
import type { DependencySubject } from "@grasp-os/shared/dependencies";
import { sha256HexOfBytes } from "@grasp-os/shared/encoding";
import { appIdSchema } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import {
  packageAnswerBytes,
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
import type { z } from "zod";

import { auditedBatch, outboxed } from "../audit-outbox.ts";
import type { OutboxEnv } from "../audit-outbox.ts";
import {
  cacheKeyOf,
  forgetCache,
  readCache,
  readCacheBytes,
  writeCache,
  writeCacheBytes,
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
  answerOf,
  asciiText,
  atOnce,
  builderRunMs,
  builderVersion,
  builtByBuilder,
  typesByBuilder,
} from "./builder.ts";
import type {
  BuildAnswered,
  BuildRequest,
  BuilderEnv,
  OneAtATime,
  PackageTarget,
} from "./builder.ts";
import { resolveTypes, typesWithout } from "./graph.ts";
import { scanPackages } from "./malware.ts";
import { cleanScanMaxAgeMs } from "./rescan.ts";

/** What building an approved graph reads from core's env. */
export type PackageBuildEnv = BuilderEnv &
  CacheEnv &
  OutboxEnv &
  Pick<Env, "CONNECT" | "APP_PREVIEWS" | "DURABLE_OBJECT_JURISDICTION"> & {
    FILES: Pick<R2Bucket, "get" | "put" | "delete">;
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
//   App's own object (`bundleInObject`), which outlives whoever asks, and
//   which holds what was refused (`HeldRefusals`). An object that resets
//   or goes under a build answers the packages couldn't be checked now.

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
 * The builds and the types asked for now, by their key: two that ask for
 * the same at once share one call of the builder (`sharedRun`), as
 * pages.ts shares a page build. Only ever started in an App's object
 * (`bundleInObject`, app-preview.ts), which outlives what it starts.
 */
const packageBuilds = new Map<string, SharedRun<BuildAnswered>>();
const packageTypeRuns = new Map<string, SharedRun<PackageTypes>>();

/** The answer of a build of nothing: none is asked for where nothing is imported. */
const nothingBuilt = JSON.stringify({
  ok: true,
  modules: {},
  chunks: {},
  refused: {},
  commonJs: [],
});

/** Whether `imports` takes anything of `lock`: none is asked for otherwise. */
const takesAny = (lock: GraspLock, imports: PackageImports): boolean =>
  Object.keys(imports).some((entry) => lock.entries.includes(entry));

/** What a key with no answer kept under it answers. */
const noAnswer: BuildAnswered | undefined = undefined;

/**
 * The answer kept under `key` for `request`, read whole in its turn
 * (`inTurn`): a build, or a refusal for good, as it was kept. Anything
 * else kept there (not whole, not ASCII, a refusal for now) is deleted,
 * and none answered.
 */
const keptAnswer = async (
  env: PackageBuildEnv,
  key: string,
  request: Extract<BuildRequest, { target: unknown }>,
  inTurn: OneAtATime
): Promise<BuildAnswered | undefined> =>
  await inTurn(async (): Promise<BuildAnswered | undefined> => {
    let kept = await readCacheBytes(env, key, packageAnswerBytes);
    if (kept !== undefined) {
      const { status } = kept;
      try {
        const text = asciiText(kept.bytes);
        // Its bytes let go of before its text is parsed.
        kept = undefined;
        const answer = answerOf(text, request, status);
        if (!("refusal" in answer) || answer.final) {
          return answer;
        }
      } catch {
        // Logged: deleted and asked for again, below.
      }
      await forgetCache(env, key);
    }
    return noAnswer;
  });

/** How long a refusal held in an App's object is answered again to an explicit ask: its sentence says to try again in a minute. */
export const heldRefusalMs = 60_000;

/**
 * What an App's object holds of its packages' builds that didn't build,
 * in memory, by their key (`bundleHeld`): the refusal, for good or for
 * now, or the builder unavailable, and when. Asked the same again, it
 * answers that again, the builder asked nothing, until an explicit ask
 * finds it a minute old (`askedAgain`).
 */
export type HeldRefusals = Map<string, { error: Error; at: number }>;

/**
 * What an App's object keeps of its packages' builds: what didn't build
 * (`refused`), and the one turn its answers are read in (`inTurn`).
 */
export interface PackageWork {
  readonly refused: HeldRefusals;
  readonly inTurn: OneAtATime;
}

/**
 * An explicit ask (app-preview.ts `checked`, asked): every refusal held
 * at least `heldRefusalMs` asked again by the next build, one held less
 * answered again as it is, the builder asked nothing.
 */
export const askedAgain = (refused: HeldRefusals): void => {
  const now = Date.now();
  for (const [key, { at }] of refused) {
    if (now - at >= heldRefusalMs) {
      refused.delete(key);
    }
  }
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
 * Each entry of `imports` (lock `lock`'s, graph `graphHash`) built into one
 * ES module for `target`, down to what is taken of it, and the chunks the
 * entries share, by the package builder of version `version`, in an App's
 * object (app-preview.ts `packageModules`): its answer's text as it came
 * (`answerOf`), kept in the build cache under the graph, the target, what
 * is taken and the builder's version (`packageModulesKey`), so the same
 * build is made once for every App, outlives a release of core, and is
 * made again by a new builder. Read and kept in the object's turn
 * (`PackageWork.inTurn`). A refusal of the whole build is
 * `package.refused`, with the builder's reason and whether it is final
 * (`final`), kept where it is final; the builder unavailable is
 * `dependency.unchecked`, nothing kept. Either is held by the object
 * under the same key (`HeldRefusals`), so the same ask answers it again.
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
  const held = work.refused.get(key);
  if (held !== undefined) {
    throw held.error;
  }
  let answered: BuildAnswered;
  try {
    answered = await sharedRun(
      packageBuilds,
      key,
      builderRunMs,
      async (): Promise<BuildAnswered> =>
        (await keptAnswer(env, key, request, work.inTurn)) ??
        (await builtByBuilder(
          env,
          request,
          version,
          async (bytes, status) => {
            await writeCacheBytes(env, key, bytes, status);
          },
          work.inTurn
        ))
    );
  } catch (error) {
    if (
      error instanceof Error &&
      dependencyErrors.codeOf(error) !== undefined
    ) {
      work.refused.set(key, { error, at: Date.now() });
    }
    throw error;
  }
  if ("refusal" in answered) {
    const error = packageErrors.create("package.refused", {
      refusals: [answered.refusal],
      final: answered.final,
    });
    work.refused.set(key, { error, at: Date.now() });
    throw error;
  }
  return answered.text;
};

/**
 * `bundleHeld` in App `app`'s object, wherever it is asked from: in
 * process within the object's own work (durable-objects.ts
 * `objectNamed`), through its stub otherwise, so a build outlives a call
 * that ends first, and is asked once per change however many ask. An
 * object that resets or goes as it builds (`brokeOnTheWay`) is the
 * packages unchecked for now, never asked again here: the next ask
 * builds it.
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
 * (`package.scan_overdue` past it); the key its build is kept under
 * (`packageModulesKey`), what a build of the App's code is keyed by, read
 * before anything is built; and its text (`text`), each entry built into
 * one ES module and the chunks they share, by its App's object
 * (`bundleInObject`), only once asked for, and then audited as an install
 * by `actor` (`dependency.built`). None is asked for where nothing is
 * taken.
 */
const packagesBuilt = async (
  env: PackageBuildEnv,
  actor: AuditActor,
  subject: DependencySubject,
  graphHash: string,
  target: PackageTarget,
  taken: (entries: readonly string[]) => PackageImports
): Promise<{ approval: string; key: string; text: () => Promise<string> }> => {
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
    return {
      approval,
      key: "none",
      text: async () => await Promise.resolve(nothingBuilt),
    };
  }
  const version = await builderVersion(env);
  let made: Promise<string> | undefined;
  return {
    approval,
    key: await packageModulesKey(graphHash, target, imports, version),
    text: async () =>
      await (made ??= (async () => {
        const text = await bundleInObject(
          env,
          subject.id,
          version,
          graphHash,
          lock,
          target,
          imports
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
        return text;
      })()),
  };
};

/** `packagesBuilt`, read: its modules, chunks and refusals by entry (for its tests). */
export const buildPackages = async (
  ...args: Parameters<typeof packagesBuilt>
): Promise<Bundled & { approval: string }> => {
  const { approval, text } = await packagesBuilt(...args);
  const { modules, chunks, refused, commonJs } = packageBuildAnswerSchema.parse(
    JSON.parse(await text())
  );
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
 * approval. What stands for them where a build of the App's code is
 * keyed (`key`), read with no call of the App's object, so a build found
 * in the build cache wakes it for nothing; their text (`text`) only once
 * a build is made. Each build checks the approval and its last clean
 * scan's age again, and each build of them is audited for the App. A
 * graph revoked since is no approval: the next build refuses what
 * imports it, as not approved.
 */
export const appPackageModules = async (
  env: PackageBuildEnv,
  app: string,
  target: PackageTarget,
  files: Readonly<Record<string, string>>
): Promise<
  { key: string; text: () => Promise<string>; graphHash: string } | undefined
> => {
  const subject: DependencySubject = { type: "app", id: app };
  const graphHash = await latestApproval(env, subject);
  if (graphHash === undefined) {
    return undefined;
  }
  const { key, text } = await packagesBuilt(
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
  const graph = JSON.stringify(graphHash);
  return {
    // What stands for the text where a build is keyed: the same key, the
    // same text, made by the same builder.
    key: `{"graphHash":${graph},"packages":${JSON.stringify(key)}}`,
    // Why an entry didn't build for `target` too: the compiler says so
    // where the App imports it. The answer as it came, its graph put
    // first: never written out again (a string joined, not copied).
    text: async () => {
      const made = await text();
      return `{"graphHash":${graph},${made.slice(1)}`;
    },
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

/** The most a types object's head is: its size and a SHA-256, in JSON. */
const typesHeadBytes = 1024;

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
const typesKeysOf = async (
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
 * handed it: its list, and its files' bytes; `head` names it. Thrown
 * where its lengths don't add up: its list past its end, or its files'
 * sizes other than the bytes after the list.
 */
const typesOfObject = (object: Uint8Array, head: TypesHead): PackageTypes => {
  const length =
    object.byteLength < 4
      ? Number.POSITIVE_INFINITY
      : new DataView(
          object.buffer,
          object.byteOffset,
          object.byteLength
        ).getUint32(0, true);
  if (4 + length > object.byteLength) {
    throw new Error("The package types object isn't whole.");
  }
  const list = packageTypesSchema.parse(
    JSON.parse(new TextDecoder().decode(object.subarray(4, 4 + length)))
  );
  const blob = object.subarray(4 + length);
  if (list.files.reduce((sum, [, size]) => sum + size, 0) !== blob.byteLength) {
    throw new Error("The package types object isn't whole.");
  }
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
  graphHash: string,
  known?: TypesKeys
): Promise<(TypesHead & { keys: TypesKeys }) | undefined> => {
  try {
    const keys = known ?? (await typesKeysOf(env, graphHash));
    // Lives its age with its object, never refreshed apart from it.
    const text = await readCache(env, keys.key, {
      refresh: false,
      maxBytes: typesHeadBytes,
    });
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
    if (object.size !== head.size) {
      await object.body.cancel();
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
  graphHash: string,
  keys: TypesKeys
): Promise<PackageTypes | undefined> => {
  const entry = await keptTypesEntry(env, graphHash, keys);
  return entry === undefined
    ? undefined
    : await withKeptBlob(env, graphHash, entry);
};

/**
 * Makes the types of App `app`'s approved graph `graphHash` ready for its
 * checks: pinned (`pinnedTypesOf`), gathered by the package builder into
 * one object, checked whole, and kept with a small entry in the build
 * cache, under the builder's version; two that ask at once share one
 * call of the builder (`sharedRun`). Run once a graph is approved, and by
 * a check that finds them not ready, never in its way. What fails is
 * thrown, nothing kept, and never tried again here: the next check
 * starts it again.
 */
export const preparePackageTypes = async (
  env: PackageBuildEnv,
  app: string,
  graphHash: string,
  /** The turn the App's object reads its packages' answers in (`PackageWork.inTurn`). */
  inTurn: OneAtATime = atOnce
): Promise<PackageTypes> => {
  // The builder's version read once, for the key; what is kept read
  // inside the run, so two at once never both make them.
  const keys = await typesKeysOf(env, graphHash);
  const { key, blobKey, version } = keys;
  return await sharedRun(
    packageTypeRuns,
    key,
    builderRunMs,
    async (): Promise<PackageTypes> => {
      const kept = await inTurn(
        async () => await keptPackageTypes(env, graphHash, keys)
      );
      if (kept !== undefined) {
        return kept;
      }
      const subject: DependencySubject = { type: "app", id: app };
      const { lock } = await approvedLock(env, subject, graphHash);
      const types = await pinnedTypesOf(env, subject, graphHash, lock);
      return await typesByBuilder(
        env,
        { lock, types },
        version,
        inTurn,
        async (bytes, keep) => {
          const head: TypesHead = {
            size: bytes.byteLength,
            sha256: await sha256HexOfBytes(bytes),
          };
          const made = typesOfObject(bytes, head);
          if (keep) {
            // The object first: a head is kept only once what it names is.
            await env.FILES.put(blobKey, bytes);
            await writeCache(env, key, JSON.stringify(head));
          }
          return made;
        }
      );
    }
  );
};

/** `preparePackageTypes`, its failure logged, never thrown: for `waitUntil`. */
export const preparedInBackground = async (
  env: PackageBuildEnv,
  app: string,
  graphHash: string,
  inTurn: OneAtATime = atOnce
): Promise<void> => {
  try {
    await preparePackageTypes(env, app, graphHash, inTurn);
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
 * in the App's object where they aren't kept, or their object can't be
 * read as their head names it (`preparePackageTypes`), should their start
 * at the approval not have made them (app-preview.ts `packagesApproved`).
 * A check never waits for types: handed none, it checks as one of an App
 * without them does (its verdict marked `typesLater`, app-gate.ts). A
 * release's seal alone waits (`waited`), and is refused for now without
 * them. A head
 * whose object can't be read is a miss, as no head is: the check runs
 * without them, its parts kept by no one (pages.ts), and they are made
 * again in the App's object.
 */
export interface PackageTypesNow {
  readonly graphHash: string;
  /** Their object's head, where they are kept: what keys a check, its SHA-256. */
  readonly entry: TypesHead | undefined;
  /** Their types whole, the blob read once: none where they aren't kept, or the blob can't be read now. */
  readonly types: () => Promise<PackageTypes | undefined>;
  /** Whether they couldn't be had so far: not kept, or their blob not read (`types`). */
  readonly missed: () => boolean;
  /**
   * Their types whole, waited for: made in the App's object first where
   * `types` has none (`typesWanted`), then read as kept. What a release's
   * seal is checked with; none where they still can't be had.
   */
  readonly waited: () => Promise<PackageTypes | undefined>;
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

/** What a check is handed of types not kept. */
const notKept: PackageTypes | undefined = undefined;

/**
 * Graph `graphHash`'s package types, made in App `app`'s object first
 * (`typesWanted`, which waits for them), then read as kept: none where
 * they still can't be had (logged where made).
 */
const madeAndRead = async (
  env: PackageBuildEnv,
  app: string,
  graphHash: string
): Promise<PackageTypes | undefined> => {
  await typesWanted(env, app, graphHash);
  const entry = await keptTypesEntry(env, graphHash);
  return entry === undefined
    ? undefined
    : await withKeptBlob(env, graphHash, entry);
};

/** App `app`'s package types of graph `graphHash` for its checks (`PackageTypesNow`). */
export const packageTypesOf = async (
  env: PackageBuildEnv,
  app: string,
  graphHash: string
): Promise<PackageTypesNow> => {
  const kept = await keptTypesEntry(env, graphHash);
  if (kept === undefined) {
    waitUntil(typesWanted(env, app, graphHash));
    return {
      graphHash,
      entry: undefined,
      types: async () => {
        await Promise.resolve(notKept);
      },
      missed: () => true,
      waited: async () => await madeAndRead(env, app, graphHash),
    };
  }
  let whole: Promise<PackageTypes | undefined> | undefined;
  let missed = false;
  const handed: PackageTypesNow = {
    graphHash,
    entry: { size: kept.size, sha256: kept.sha256 },
    types: async () => {
      whole ??= (async () => {
        const read = await withKeptBlob(env, graphHash, kept);
        if (read === undefined) {
          // Their object gone, or not the one their head names: a miss,
          // made again in the App's object (`preparePackageTypes` reads
          // them whole, and makes what it can't read).
          missed = true;
          waitUntil(typesWanted(env, app, graphHash));
        }
        return read;
      })();
      return await whole;
    },
    missed: () => missed,
    waited: async () =>
      (await handed.types()) ?? (await madeAndRead(env, app, graphHash)),
  };
  return handed;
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

/** Whether graph `graphHash`'s package types are kept: their small entry alone, never their blob. */
export const packageTypesKept = async (
  env: PackageBuildEnv,
  graphHash: string
): Promise<boolean> => (await keptTypesEntry(env, graphHash)) !== undefined;
