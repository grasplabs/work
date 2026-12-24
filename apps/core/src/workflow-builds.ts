import {
  appModuleName,
  compilerVersion,
  generatedWorkflowEntry,
  workflowSdkModules,
} from "@grasp-os/compiler";
import type { ReleaseArtifact } from "@grasp-os/shared/app-releases";
import { diagnosticCategory } from "@grasp-os/shared/diagnostics";
import { sha256Hex, sha256HexOfBytes } from "@grasp-os/shared/encoding";
import { isExpectedError } from "@grasp-os/shared/errors";
import { canonicalJson } from "@grasp-os/shared/json";
import { errorFields, log } from "@grasp-os/shared/log";
import { mapConcurrently } from "@grasp-os/shared/map-concurrently";
import { sharedRun } from "@grasp-os/shared/shared-runs";
import type { SharedRun } from "@grasp-os/shared/shared-runs";
import { workflowResourceErrors } from "@grasp-os/shared/workflow-resources";
import type { WorkflowVersionBuild } from "@grasp-os/shared/workflow-resources";
import type { CheckedWorkflow } from "@grasp-os/workflow-schema/check";
import {
  generateWorkflow,
  generatorVersion,
  taskAtLine,
} from "@grasp-os/workflow-schema/generate";
import { sealedTableSchema } from "@grasp-os/workflow-schema/sealed";
import type { SealedTable, SealedTask } from "@grasp-os/workflow-schema/sealed";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { buildGeneratedWorkflow, withinBuildWait } from "./builds.ts";
import { workflowResourceVersions } from "./db/core/schema.ts";
import {
  artifactKey,
  generationsOf,
  releaseSeal,
  storeArtifacts,
  verifiedArtifactBytes,
} from "./sealed-artifacts.ts";
import { readsAtOnce } from "./server-packages.ts";
import { readContract, readWorkflowVersion } from "./versions.ts";
import type { WorkflowVersionRead } from "./versions.ts";
import { buildOf, requireSeal } from "./workflow-manifests.ts";
import type { SealedBuild } from "./workflow-manifests.ts";
import type { PinnedResourceRun } from "./workflows/engine.ts";

// What a JSON workflow's version runs (platform specification 13.1, 19.1):
// its definition, checked at publication, translated into TypeScript on
// `@grasp-os/sdk/workflow` (@grasp-os/workflow-schema's generate.ts),
// type-checked and compiled into
// JavaScript by the App compiler, as App code is, and sealed with the
// version: the original JSON, the generated code, the compiled module, the
// table of tasks the host holds it to, a source map and the SDK
// modules it was compiled against, each a content-addressed artifact
// (sealed-artifacts.ts, as an App release's) named by the version's
// manifest. A run loads exactly those bytes, every hash checked;
// nothing is generated or compiled when a run starts or resumes.
//
// Threat model, and how each is closed:
//
// - An artifact that isn't its version's. The manifest names each
//   artifact by its SHA-256 and size, and the manifest is the version's
//   row, written once and hashed (`manifest_hash`, which every start pins
//   and immutability triggers keep). Loading checks the manifest against
//   its hash and the pin, every artifact against its entry, and the build's
//   executable identity against the artifacts (`workflow.version_corrupt`
//   otherwise, logged): bytes swapped in storage, a manifest edited, or a
//   start of one version loading another's code all fail closed.
// - Generated code changed after publication, or by the runtime. Bytes are
//   stored under their own hash, so anything written later is another
//   artifact no manifest names; the runtime has no write path to them.
// - A build of a newer SDK under an old manifest. The SDK modules the code
//   was compiled against are sealed with it and loaded from the seal, never
//   from what the host serves now; a build this host doesn't read, as
//   one an earlier platform release published, is refused as such
//   (`version.outdated`), to publish again.
// - A table holding what the run host has no rule for. The sealed table
//   loads only as the generator writes it (@grasp-os/workflow-schema's
//   sealed.ts, `sealedTableSchema`); anything else is
//   `workflow.version_corrupt`.
// - Bytes a sealed version names deleted. Its seal references every
//   artifact it names before uploading them, the version row is written
//   only while every reference stands, versions are never deleted, and an
//   artifact is collected only once nothing references it
//   (sealed-artifacts.ts).
// - Injection through the definition into code, and code reaching past
//   the SDK: closed by the generator (literals only, expressions printed
//   from their checked syntax tree) and the compiler (generated code may
//   import `@grasp-os/sdk/workflow` alone); see generate.ts.
// - A load that dies mid-read without settling (an object reset; not a
//   cancelled request, which `sharedRun` keeps it past) holds every later
//   load of that version in the isolate, or a load that
//   failed or ran on past its time is served as verified: loads of one
//   build share one only for as long as a load may take (`sharedRun`), and
//   only a load that verified every byte keeps its build (`verified`); a
//   failure keeps nothing (`loadWorkflowBuild`).

/** The tasks the generated module is held to. */
const tasksArtifact = "tasks.json";
/** Where the compiled module and the SDK modules are among the artifacts. */
const moduleDir = "modules/";
const sdkDir = "sdk/";

/**
 * The generated module's flat name, as the compiler names it and core's
 * run module imports it.
 */
export const generatedModule = appModuleName(generatedWorkflowEntry);

/**
 * The tasks `compiled` seals (`tasks.json`), read from its own bytes before
 * anything is stored. For a review of the version a publication answers.
 */
export const compiledTasksOf = (
  compiled: CompiledBuild
): readonly SealedTask[] => {
  const { build } = compiled;
  const entry = build.artifacts.find(({ path }) => path === tasksArtifact);
  const bytes =
    entry === undefined ? undefined : compiled.bytes.get(entry.sha256);
  if (bytes === undefined) {
    throw new Error("A compiled build holds no tasks.json");
  }
  return sealedTableSchema.parse(JSON.parse(new TextDecoder().decode(bytes)))
    .tasks;
};

/**
 * The executable identity of a build: its generator, compiler and every
 * artifact it runs (the generated and compiled code, the expression
 * table, the SDK). The definition is no artifact: its version's row holds
 * it, once. So two definitions that lower to the same program have the
 * same identity.
 */
const identityOf = async (build: {
  generator: string;
  compilerVersion: string;
  artifacts: readonly ReleaseArtifact[];
}): Promise<string> =>
  await sha256Hex(
    canonicalJson({
      generator: build.generator,
      compilerVersion: build.compilerVersion,
      artifacts: build.artifacts.map(({ path, sha256, bytes }) => ({
        path,
        sha256,
        bytes,
      })),
    })
  );

const encoder = new TextEncoder();

/** A version's build as compiled for publication: its seal and its bytes. */
export interface CompiledBuild {
  readonly build: SealedBuild;
  /** Each artifact's bytes, by its SHA-256. */
  readonly bytes: ReadonlyMap<string, Uint8Array>;
  /** Its tasks, as its table (`tasksArtifact`) seals them. */
  readonly tasks: readonly SealedTask[];
}

/**
 * Compiles `checked` into a build of workflow `whose`: generated (@grasp-os/workflow-schema's
 * generate.ts), built in the compiler's isolate and hashed, nothing stored
 * yet. Every checked document generates: the format has nothing the
 * generator doesn't lower. Generated code that doesn't build is the
 * platform's fault, never the definition's: it is logged and refused
 * (`workflow.build_failed`), and nothing is published.
 */
export const compileWorkflow = async (
  env: Env,
  checked: CheckedWorkflow,
  /** Whose build it is: the workflow resource's ID. */
  whose: string
): Promise<CompiledBuild> => {
  // The same for every workflow: the code carries nothing of this
  // deployment (an export packages it), and one document is one program,
  // one build identity, whichever workflow publishes it.
  const generated = generateWorkflow(checked);
  // A build that runs past the build wait, or whose isolate gave up (its
  // CPU on a large module, or any stop of the sandbox host's: CPU, memory,
  // a crash, its deadline, never cached, builds.ts), is the platform's to
  // finish, never the definition's fault: the publication is refused as
  // one to try again (`workflow.build_slow`), and a late build runs on and
  // is cached for it.
  let built: Awaited<ReturnType<typeof buildGeneratedWorkflow>> | "late";
  try {
    built = await withinBuildWait(
      env,
      async () =>
        await buildGeneratedWorkflow(
          env,
          { [generatedWorkflowEntry]: generated.source },
          whose
        )
    );
  } catch (error) {
    // A refusal of the platform's own (no bounded compiler here) stays one.
    if (isExpectedError(error)) {
      throw error;
    }
    log.warn("workflow.build_unfinished", errorFields(error));
    built = "late";
  }
  if (built === "late") {
    throw workflowResourceErrors.create("workflow.build_slow");
  }
  if (!built.ok) {
    const [first] = built.diagnostics;
    // In the definition's terms: the step whose generated code the first
    // diagnostic is in, by its JSON Pointer and ID.
    const task =
      first?.line === undefined
        ? undefined
        : taskAtLine(generated.spans, first.line);
    log.error("workflow.build_failed", {
      diagnostics: built.diagnostics.length,
      rule: first?.rule,
      category:
        first === undefined ? undefined : diagnosticCategory(first.rule),
      line: first?.line,
      pointer: task?.pointer,
      taskId: task?.taskId,
      message: first?.message.slice(0, 300),
    });
    throw workflowResourceErrors.create("workflow.build_failed");
  }
  const sdk = await workflowSdkModules(env.ASSETS);
  const texts = new Map<string, string>([
    [generatedWorkflowEntry, generated.source],
    [
      tasksArtifact,
      // The table as the plain JSON it is, read back by `sealedTableSchema`.
      canonicalJson({
        tasks: generated.tasks,
        workflow: generated.workflow,
        params: generated.params,
      }),
    ],
  ]);
  for (const [name, code] of Object.entries(built.modules)) {
    texts.set(`${moduleDir}${name}`, code);
  }
  for (const [name, code] of Object.entries(sdk.modules)) {
    texts.set(`${sdkDir}${name}`, code);
  }
  const artifacts: ReleaseArtifact[] = [];
  const bytes = new Map<string, Uint8Array>();
  for (const [path, text] of [...texts].toSorted(([a], [b]) =>
    a < b ? -1 : 1
  )) {
    const encoded = encoder.encode(text);
    // oxlint-disable-next-line no-await-in-loop -- a few dozen, in order
    const sha256 = await sha256HexOfBytes(encoded);
    artifacts.push({ path, sha256, bytes: encoded.byteLength });
    bytes.set(sha256, encoded);
  }
  const identity: Omit<SealedBuild, "hash"> = {
    generator: generatorVersion,
    compilerVersion,
    artifacts,
  };
  return {
    build: { ...identity, hash: await identityOf(identity) },
    bytes,
    tasks: generated.tasks,
  };
};

/**
 * References and stores `compiled`'s bytes for seal `seal`, before the row
 * that names the seal is written.
 */
export const storeBuild = async (
  env: Env,
  seal: string,
  compiled: CompiledBuild
): Promise<void> => {
  await storeArtifacts(env, seal, compiled.bytes);
};

/**
 * Gives back what `storeBuild` referenced for seal `seal` once its row wasn't
 * written (another publication won the number, the workflow went, or
 * storing failed), or went (a test run swept).
 */
export const releaseBuild = async (env: Env, seal: string): Promise<void> => {
  await releaseSeal(env, seal);
};

/** What a version's answer says of its build (`WorkflowVersionBuild`). */
export const buildSummary = (build: SealedBuild): WorkflowVersionBuild => ({
  hash: build.hash,
});

/** A version's executable build, loaded and verified, as a run runs it. */
export interface LoadedBuild {
  readonly hash: string;
  /** The compiled generated module, by flat name. */
  readonly modules: Readonly<Record<string, string>>;
  /** The SDK modules it was compiled against, by flat name. */
  readonly sdk: Readonly<Record<string, string>>;
  readonly tasks: readonly SealedTask[];
  /** Whether the workflow has an output, evaluated in `workflow:output`. */
  readonly workflow: SealedTable["workflow"];
  /** The parameters its code reads: those not sensitive. */
  readonly params: readonly string[];
  /** The generated TypeScript, for export. */
  readonly source: string;
}

const corrupt = (id: string, version: number, what: string): Error => {
  log.error("workflow.build_corrupt", { workflow: id, version, what });
  return workflowResourceErrors.create("workflow.version_corrupt");
};

/** The text of artifact `entry`, checked against its hash and size. */
const artifactText = async (
  env: Env,
  generations: ReadonlyMap<string, string>,
  entry: ReleaseArtifact
): Promise<string | undefined> => {
  const generation = generations.get(entry.sha256);
  if (generation === undefined) {
    return undefined;
  }
  const object = await env.FILES.get(artifactKey(entry.sha256, generation));
  const bytes = await verifiedArtifactBytes(
    object === null ? undefined : await object.arrayBuffer(),
    entry
  );
  return bytes === undefined
    ? undefined
    : new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
};

/**
 * Builds loaded and verified, by manifest hash: a version never changes.
 * Only a load that verified the identity and every artifact puts one
 * here, so a failed load leaves nothing, and two loads of one hash can
 * only put the same build.
 */
const verified = new Map<string, LoadedBuild>();
const verifiedMax = 32;

/**
 * The tasks each version's build seals, by manifest hash, for its review:
 * a version never changes. Small, so many more are kept than builds.
 */
const reviewedTasks = new Map<string, readonly SealedTask[]>();
const reviewedTasksMax = 1024;

/**
 * The tasks version `version` of `id` seals, for its review (GRA-727):
 * read from its `tasks.json` alone, hash-checked against the manifest
 * (`manifest`, which the caller has checked against `manifestHash`),
 * never by loading the whole build, so a listing of many versions reads
 * one small file for each, and none twice.
 */
export const reviewedTasksOf = async (
  env: Env,
  id: string,
  version: number,
  manifest: string,
  manifestHash: string,
  sealId: string | null
): Promise<readonly SealedTask[]> => {
  const kept =
    verified.get(manifestHash)?.tasks ?? reviewedTasks.get(manifestHash);
  if (kept !== undefined) {
    return kept;
  }
  requireSeal(sealId);
  let build: SealedBuild;
  try {
    build = buildOf(manifest);
  } catch (error) {
    if (isExpectedError(error)) {
      throw error;
    }
    throw corrupt(id, version, "build");
  }
  const entry = build.artifacts.find(({ path }) => path === tasksArtifact);
  const text =
    entry === undefined
      ? undefined
      : await artifactText(
          env,
          await generationsOf(env, [entry.sha256]),
          entry
        );
  let tasks: readonly SealedTask[] | undefined;
  try {
    tasks =
      text === undefined
        ? undefined
        : sealedTableSchema.safeParse(JSON.parse(text)).data?.tasks;
  } catch {
    // Sealed bytes that aren't JSON: corrupt, as ones of the wrong shape.
    tasks = undefined;
  }
  if (tasks === undefined) {
    throw corrupt(id, version, tasksArtifact);
  }
  const frozen = Object.freeze(tasks.map((task) => Object.freeze(task)));
  if (reviewedTasks.size >= reviewedTasksMax) {
    const [oldest] = reviewedTasks.keys();
    if (oldest !== undefined) {
      reviewedTasks.delete(oldest);
    }
  }
  reviewedTasks.set(manifestHash, frozen);
  return frozen;
};

/**
 * The generated TypeScript of `read`'s build, a version read (versions.ts
 * `readWorkflowVersion`, which checked its manifest against its hash): read
 * from its one artifact, checked against its entry and the build's
 * identity against the manifest's artifacts (`workflow.version_corrupt`
 * otherwise), never by loading the whole build. For its source and export.
 */
export const generatedSourceOf = async (
  env: Env,
  read: WorkflowVersionRead
): Promise<string> => {
  const { row, build } = read;
  const kept = verified.get(row.manifestHash)?.source;
  if (kept !== undefined) {
    return kept;
  }
  if ((await identityOf(build)) !== build.hash) {
    throw corrupt(row.workflowResourceId, row.version, "identity");
  }
  const entry = build.artifacts.find(
    ({ path }) => path === generatedWorkflowEntry
  );
  const text =
    entry === undefined
      ? undefined
      : await artifactText(
          env,
          await generationsOf(env, [entry.sha256]),
          entry
        );
  if (text === undefined) {
    throw corrupt(row.workflowResourceId, row.version, generatedWorkflowEntry);
  }
  return text;
};

/**
 * The loads running now in this isolate, by manifest hash: loads of a
 * build asked for while one runs share it. A load runs on past the
 * request that started it, so a cancelled request leaves it to finish for
 * the next; one that dies without settling (an object reset) is waited
 * for only as long as a load may take (`sharedRun`, `buildReadMs`), never
 * until the build is evicted.
 */
const verifying = new Map<string, SharedRun<LoadedBuild>>();

/**
 * The longest a load of a build takes: its manifest bounds how many
 * artifacts it reads (one R2 read and one hash of each), one after the
 * other, so a base for the first plus a share for each. A real build has
 * a few dozen and loads in well under a second; past this, a load is
 * taken for abandoned and the next to ask reads it anew.
 */
const buildReadBaseMs = 5000;

/** {@link buildReadBaseMs}'s share for each artifact a build reads. */
const buildArtifactReadMs = 100;

/**
 * How long a load of `build` may take before it is taken for abandoned,
 * or less where tests set `WORKFLOW_BUILD_READ_MS`.
 */
const buildReadMs = (env: Env, build: SealedBuild): number => {
  const bound = buildReadBaseMs + build.artifacts.length * buildArtifactReadMs;
  const set = Number(env.WORKFLOW_BUILD_READ_MS);
  return Number.isInteger(set) && set > 0 && set < bound ? set : bound;
};

const verifiedBuild = async (
  env: Env,
  id: string,
  version: number,
  build: SealedBuild
): Promise<LoadedBuild> => {
  if ((await identityOf(build)) !== build.hash) {
    throw corrupt(id, version, "identity");
  }
  const generations = await generationsOf(
    env,
    build.artifacts.map(({ sha256 }) => sha256)
  );
  // As a package load reads its files: a failure stops the rest.
  const texts = new Map<string, string>();
  await mapConcurrently(build.artifacts, readsAtOnce, async (entry) => {
    const text = await artifactText(env, generations, entry);
    if (text === undefined) {
      throw corrupt(id, version, entry.path);
    }
    texts.set(entry.path, text);
  });
  const modules: Record<string, string> = {};
  const sdk: Record<string, string> = {};
  let tasksText: string | undefined;
  let source: string | undefined;
  for (const [path, text] of texts) {
    if (path.startsWith(moduleDir)) {
      modules[path.slice(moduleDir.length)] = text;
    } else if (path.startsWith(sdkDir)) {
      sdk[path.slice(sdkDir.length)] = text;
    } else if (path === tasksArtifact) {
      tasksText = text;
    } else if (path === generatedWorkflowEntry) {
      source = text;
    }
  }
  const tasks =
    tasksText === undefined
      ? undefined
      : sealedTableSchema.safeParse(JSON.parse(tasksText)).data;
  if (
    tasks === undefined ||
    source === undefined ||
    !Object.hasOwn(modules, generatedModule)
  ) {
    throw corrupt(id, version, "contents");
  }
  // Shared by every load of the version in this isolate: frozen, so no
  // caller changes what another runs.
  return Object.freeze({
    hash: build.hash,
    modules: Object.freeze(modules),
    sdk: Object.freeze(sdk),
    tasks: Object.freeze(tasks.tasks.map((task) => Object.freeze(task))),
    workflow: Object.freeze(tasks.workflow),
    params: Object.freeze(tasks.params),
    source,
  });
};

/** Load the artifacts of an already checked manifest and seal. */
const loadArtifacts = async (
  env: Env,
  id: string,
  version: number,
  hash: string,
  build: SealedBuild
): Promise<LoadedBuild> =>
  await sharedRun(verifying, hash, buildReadMs(env, build), async () => {
    const loaded = await verifiedBuild(env, id, version, build);
    // A load that ran on past being taken for abandoned keeps what is
    // there already: the same build, as the hash is the same.
    if (!verified.has(hash)) {
      verified.set(hash, loaded);
      if (verified.size > verifiedMax) {
        const [oldest] = verified.keys();
        if (oldest !== undefined) {
          verified.delete(oldest);
        }
      }
    }
    return loaded;
  });

/** `loadWorkflowBuild`'s work, of the manifest `row` keeps. */
const loadSealedBuild = async (
  env: Env,
  id: string,
  version: number,
  row: { manifest: string; manifestHash: string; sealId: string | null },
  pinned: string | undefined
): Promise<LoadedBuild> => {
  const hash = await sha256Hex(row.manifest);
  if (hash !== row.manifestHash || (pinned !== undefined && pinned !== hash)) {
    throw corrupt(id, version, "manifest");
  }
  requireSeal(row.sealId);
  const kept = verified.get(hash);
  if (kept !== undefined) {
    return kept;
  }
  let build: SealedBuild;
  try {
    build = buildOf(row.manifest);
  } catch (error) {
    if (isExpectedError(error)) {
      throw error;
    }
    throw corrupt(id, version, "build");
  }
  return await loadArtifacts(env, id, version, hash, build);
};

/** An activation takes its executable and output contract from one verified version. */
export const loadRunVersion = async (
  env: Env,
  { workflow, version, manifest }: PinnedResourceRun,
  buildHash: string
) => {
  const { row, build } = await readWorkflowVersion(env, workflow, version);
  if (row.manifestHash !== manifest) {
    throw corrupt(workflow, version, "manifest");
  }
  if (build.hash !== buildHash) {
    throw corrupt(workflow, version, "run's build");
  }
  const contract = await readContract(row);
  return {
    build:
      verified.get(manifest) ??
      (await loadArtifacts(env, workflow, version, manifest, build)),
    output: JSON.stringify(contract.returns),
  };
};

/**
 * The executable build of version `version` of workflow `id`, verified:
 * its manifest against its hash and, with `pinned`, the manifest hash a
 * start froze; then every artifact against its entry, and the build's
 * identity against them (`workflow.version_corrupt` otherwise).
 */
export const loadWorkflowBuild = async (
  env: Env,
  id: string,
  version: number,
  pinned?: string
): Promise<LoadedBuild> => {
  const row = await drizzle(env.DB)
    .select({
      manifest: workflowResourceVersions.manifest,
      manifestHash: workflowResourceVersions.manifestHash,
      sealId: workflowResourceVersions.sealId,
    })
    .from(workflowResourceVersions)
    .where(
      and(
        eq(workflowResourceVersions.workflowResourceId, id),
        eq(workflowResourceVersions.version, version)
      )
    )
    .get();
  if (row === undefined) {
    throw workflowResourceErrors.create("workflow.version_not_found");
  }
  return await loadSealedBuild(env, id, version, row, pinned);
};

/**
 * The executable build of a test run of workflow `id`'s draft checkpoint
 * (workflows/candidate-runs.ts), from the manifest its row keeps, verified
 * as a version's is (`loadWorkflowBuild`): the manifest against its hash
 * and the one the run was pinned to, then every artifact, and the build's
 * identity against them.
 */
export const loadCandidateBuild = async (
  env: Env,
  id: string,
  row: { manifest: string; manifestHash: string; reservation: string },
  pinned: string
): Promise<LoadedBuild> =>
  // Version 0: no version's, for what a corrupt build's report names.
  await loadSealedBuild(
    env,
    id,
    0,
    { ...row, sealId: row.reservation },
    pinned
  );
