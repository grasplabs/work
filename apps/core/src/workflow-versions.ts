import { generatedWorkflowEntry } from "@grasp-os/compiler";
import { draftErrors } from "@grasp-os/shared/drafts";
import { sha256Hex, utf8Bytes } from "@grasp-os/shared/encoding";
import { messageOf } from "@grasp-os/shared/errors";
import { canonicalJson } from "@grasp-os/shared/json";
import { errorFields, log } from "@grasp-os/shared/log";
import {
  catalogBindingKinds,
  workflowNamespace,
  workflowResourceErrors,
} from "@grasp-os/shared/workflow-resources";
import type {
  CatalogBindingKind,
  WorkflowDefinitionProblem,
  WorkflowPublishedDiagram,
  WorkflowResourceVersion,
  SteeredWrite,
  WorkflowVersionBinding,
  WorkflowVersionSource,
  WorkflowDraftOutdated,
} from "@grasp-os/shared/workflow-resources";
import type { CheckedWorkflow } from "@grasp-os/workflow-schema/check";
import { eachStep, workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import type { WorkflowDocument } from "@grasp-os/workflow-schema/format";
import type { SealedTask } from "@grasp-os/workflow-schema/sealed";
import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  isNotNull,
  lt,
  sql,
} from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import type { DraftKind } from "./apps/drafts/drafts.ts";
import type { DraftState } from "./apps/drafts/store.ts";
import {
  newSeal,
  sealReferencedSql,
} from "./apps/versions/sealed-artifacts.ts";
import { auditedBatch, outboxed } from "./audit-outbox.ts";
import type { Acting } from "./auth/identity.ts";
import {
  sdkResourceBindings,
  workflowResources,
  workflowResourceVersions,
} from "./db/core/schema.ts";
import { inList, isUniqueViolation, notNullFailed } from "./db/d1.ts";
import {
  isOutdated,
  readContract,
  storedInput,
  readWorkflowDefinition,
  readWorkflowBuild,
  readWorkflowVersion,
} from "./versions.ts";
import type {
  StoredContract,
  WorkflowVersionRead,
  WorkflowVersionRow,
} from "./versions.ts";
import {
  buildSummary,
  compiledTasksOf,
  compileWorkflow,
  generatedSourceOf,
  reviewedTasksOf,
  releaseBuild,
  storeBuild,
} from "./workflow-builds.ts";
import type { CompiledBuild } from "./workflow-builds.ts";
import { resolveCatalogKeys } from "./workflow-catalog.ts";
import type { ResolvedCatalogContract } from "./workflow-catalog.ts";
import {
  checkDefinition,
  contractOf,
  definitionInvalid,
  inspectDefinition,
  parsedJson,
} from "./workflow-definition-checks.ts";
import type {
  Inspection,
  PinnedBinding,
} from "./workflow-definition-checks.ts";
import { checkedDocument } from "./workflow-diagram.ts";
import { workflowManifestFormat } from "./workflow-manifests.ts";
import {
  liveWorkflow,
  requireWorkflowRole,
  workflowEntry,
  workflowRoleIn,
  workflowUnavailable,
} from "./workflow-resources.ts";
import type { LiveWorkflow } from "./workflow-resources.ts";
import {
  requireEventAnswers,
  requireStepsNamed,
} from "./workflows/candidate-answers.ts";
import { requireFilesFixture } from "./workflows/run-files.ts";
import { drawnFor } from "./workflows/step-apps.ts";

// The versions of an independent workflow (workflow-resources.ts): checked,
// compiled, sealed and stored as one is published (workflow-publish.ts says
// when), and read back, each part against its hash. A version pins its
// definition, its contract, its bindings and its build.
//
// Threat model, and how each is closed:
//
// - Authority from source text. The resource a version is published to is
//   the one the call names by its host-minted ID, which the caller must
//   build; its owner is whoever created it, never anything the definition
//   says: a workflow/1 document names no workflow, and its semantic
//   version is the one publication gives it (`buildVersion`).
// - A stored version altered behind the registry's back. A definition is
//   hashed as canonical JSON at publication and checked again before it
//   is served; a contract is checked against its hash before a binding
//   pins it. A mismatch is refused (`workflow.version_corrupt`) and
//   logged, never used. A version's definition, contract and manifest are
//   bounded so its row stays within D1's limit.
// - A version changing after publication. A version is a row written once
//   (`(workflow_resource_id, version)` and its semantic version are unique,
//   and the database refuses any update, deletion or insert over either
//   or over a version's rowid, whatever the conflict clause: migrations
//   0080 and 0101); a publish whose batch's answer was lost is answered,
//   tried again, as the publish it is (workflow-publish.ts,
//   `retriedBatch`).
// - A version running other code than its definition's. Publication
//   generates SDK TypeScript from the checked definition, compiles it and
//   seals it into the version's manifest, by hash (workflow-builds.ts):
//   what a version runs is fixed with it, and nothing compiles later.
// - Two publications racing. A publication names the current version it
//   built on; its batch inserts the version only while that is still the
//   current one and the workflow is live, and moves the current version in
//   the same transaction (`draft.conflict` otherwise).

/**
 * A stored version whose definition or contract doesn't match its hash:
 * logged for Grasp, and refused, never used.
 */
const corrupt = (id: string, version: number) => {
  log.error("workflow.version_corrupt", { workflowId: id, version });
  return workflowResourceErrors.create("workflow.version_corrupt");
};

/** The most a version's manifest may take as text (`contractMaxBytes`, workflow-definition-checks.ts). */
const manifestMaxBytes = 64 * 1024;

/**
 * A semantic version's major number, exactly, however large, or 0 for one
 * that names none.
 */
const majorOf = (version: string): bigint => {
  const major = version.split(".", 1)[0] ?? "";
  return /^\d+$/u.test(major) ? BigInt(major) : 0n;
};

/**
 * The first contract version a workflow named `name` may publish: 1.0.0, or,
 * under a released name, the major version past every one its earlier holders
 * published.
 */
export const firstFreeVersion = async (
  env: Env,
  name: string
): Promise<string> => {
  const rows = await drizzle(env.DB)
    .select({ version: workflowResourceVersions.contractVersion })
    .from(workflowResources)
    .innerJoin(
      workflowResourceVersions,
      eq(workflowResourceVersions.workflowResourceId, workflowResources.id)
    )
    .where(
      and(
        eq(workflowResources.name, name),
        isNotNull(workflowResources.nameReleasedAt)
      )
    );
  let highest = 0n;
  for (const { version } of rows) {
    const major = majorOf(version);
    if (major > highest) {
      highest = major;
    }
  }
  return `${highest + 1n}.0.0`;
};

/** What a review reads of a version's binding: which contract it pinned. */
type PinnedContract = Pick<
  WorkflowVersionBinding,
  "alias" | "kind" | "contractId" | "fingerprint"
>;

/**
 * Where a version's manifest seals what its bindings pinned (`buildVersion`,
 * `PinnedBinding`): read for its review and its export alike.
 */
const manifestBindingsSchema = z.object({
  bindings: z.array(
    z.object({
      alias: z.string(),
      kind: z.enum(catalogBindingKinds),
      contractId: z.string(),
      fingerprint: z.string(),
    })
  ),
});

/**
 * What version `row`'s bindings pinned, as its manifest seals them, never
 * as a table that can be changed says: a review reads only what the
 * version's hash covers.
 */
const sealedBindingsOf = (
  row: Pick<WorkflowVersionRow, "workflowResourceId" | "version" | "manifest">
): PinnedContract[] => {
  // An outdated version never gets here: its review lists it as
  // refused (`versionOf`).
  const parsed = manifestBindingsSchema.safeParse(JSON.parse(row.manifest));
  if (!parsed.success) {
    throw corrupt(row.workflowResourceId, row.version);
  }
  return parsed.data.bindings.map(
    ({ alias, kind, contractId, fingerprint }) => ({
      alias,
      kind,
      contractId,
      fingerprint,
    })
  );
};

/** Reads catalog contracts by key: those the catalog holds intact. */
type CatalogLookup = (
  keys: readonly string[]
) => Promise<Map<string, ResolvedCatalogContract>>;

/**
 * A lookup that reads each catalog key once, however many reviews of one
 * answer ask for it, concurrently or not: a listing of many versions
 * pinning the same contract reads and hashes it once.
 */
const catalogOnce = (env: Env): CatalogLookup => {
  // Each key, by the read that loads it: set before anything is awaited,
  // so a review asking at the same time shares that read.
  const reads = new Map<
    string,
    Promise<Map<string, ResolvedCatalogContract>>
  >();
  return async (keys) => {
    const missing = [...new Set(keys)].filter((key) => !reads.has(key));
    if (missing.length > 0) {
      const read = resolveCatalogKeys(env, missing);
      for (const key of missing) {
        reads.set(key, read);
      }
    }
    const found = new Map<string, ResolvedCatalogContract>();
    for (const key of keys) {
      // oxlint-disable-next-line no-await-in-loop -- each read shared, once
      const read = await reads.get(key);
      const contract = read?.get(key);
      if (contract !== undefined) {
        found.set(key, contract);
      }
    }
    return found;
  };
};

/** `writes` with each alias once, a connector's operations merged. */
const mergedWrites = (writes: readonly SteeredWrite[]): SteeredWrite[] => {
  const merged = new Map<string, SteeredWrite>();
  for (const write of writes) {
    const seen = merged.get(write.alias);
    if (seen === undefined) {
      merged.set(write.alias, write);
    } else {
      merged.set(write.alias, {
        ...seen,
        operations: [...new Set([...seen.operations, ...write.operations])],
      });
    }
  }
  return [...merged.values()];
};

/** Whether `tasks` hold a JSON model task (`grasp.model`). */
const asksModelInTasks = (tasks: readonly SealedTask[]): boolean =>
  tasks.some(
    (task) => task.kind === "call" && task.call.name === "grasp.model"
  );

/**
 * Whether an operation of a binding only reads: the catalog contract its
 * binding pinned states it, and the catalog still holds that exact contract
 * (its fingerprint the one the version sealed). A binding, contract or
 * operation that isn't there, or a contract that changed, may write.
 */
const statedReads = async (
  lookup: CatalogLookup,
  bindings: readonly PinnedContract[]
): Promise<(alias: string, operation: string) => boolean> => {
  const connectors = bindings.filter(({ kind }) => kind === "connector");
  const catalog = await lookup(connectors.map(({ contractId }) => contractId));
  return (alias, operation) => {
    const binding = connectors.find((each) => each.alias === alias);
    const contract =
      binding === undefined ? undefined : catalog.get(binding.contractId);
    return (
      contract !== undefined &&
      contract.fingerprint === binding?.fingerprint &&
      contract.contract.operations?.[operation]?.readOnly === true
    );
  };
};

/**
 * Whether a workflow uses what starts it (`args`) nowhere but in what it asks
 * an app: then it can't write its own question on what an app found. An app
 * that repeats the question in its answer gets round this, and nothing here
 * tells that from a record's own word.
 */
const argsOnlyAsk = ({ document, reads }: CheckedWorkflow): boolean => {
  const asks = eachStep(document.steps).flatMap(({ step, pointer }) =>
    step.type === "call" && "connection" in step ? [`${pointer}/args`] : []
  );
  return [...reads].every(
    ([pointer, roots]) =>
      !roots.has("args") ||
      asks.some((ask) => pointer === ask || pointer.startsWith(`${ask}/`))
  );
};

/**
 * Whether version `version` of workflow `id` does nothing but look things up
 * in apps, as it was sealed: it changes nothing, asks no model, person, App,
 * Soul or the Brain, waits for nothing, not to try again either, neither reads
 * nor keeps what one run leaves for the next, keeps no file, and answers in the apps' words alone (`argsOnlyAsk`).
 */
export const onlyLooksUp = async (
  env: Env,
  id: string,
  version: number
): Promise<boolean> => {
  const { row, checked } = await readWorkflowVersion(env, id, version);
  if (!argsOnlyAsk(checked) || checked.roots.has("state")) {
    return false;
  }
  const [readOnly, tasks] = await Promise.all([
    statedReads(catalogOnce(env), sealedBindingsOf(row)),
    reviewedTasksOf(
      env,
      id,
      version,
      row.manifest,
      row.manifestHash,
      row.sealId
    ),
  ]);
  return tasks.every((task) => {
    if (task.kind === "try") {
      return task.catch.retry === undefined;
    }
    if (task.kind !== "call") {
      return task.kind !== "wait" && task.kind !== "listen";
    }
    const { call, state } = task;
    return (
      call.name === "grasp.connector" &&
      call.into === undefined &&
      call.from === undefined &&
      state === undefined &&
      readOnly(call.binding, call.operation)
    );
  });
};

/**
 * What a version's review shows of the writes a model's answers may steer
 * (GRA-727), read from the version as sealed and the catalog, never
 * inspected again: when its build holds any model task, every write its
 * connector tasks may make. Conservative: any model task counts as
 * reaching every call, whatever their order or the flow of data between
 * them.
 *
 * A connector's operation counts as a write unless it surely only reads
 * (`statedReads`). So the flag shows whenever a write can't be ruled out.
 */
const steeringReview = async (
  lookup: CatalogLookup,
  bindings: readonly PinnedContract[],
  tasks: readonly SealedTask[]
): Promise<SteeredWrite[]> => {
  if (!asksModelInTasks(tasks)) {
    return [];
  }
  const readOnly = await statedReads(lookup, bindings);
  const connectorWrites = (
    alias: string,
    operations: readonly string[]
  ): SteeredWrite[] => {
    const writes = operations.filter(
      (operation) => !readOnly(alias, operation)
    );
    return writes.length === 0
      ? []
      : [{ alias, kind: "connector", operations: writes }];
  };
  const taskWrites = (task: SealedTask): SteeredWrite[] =>
    // A sleep, a decision, an event and a model call itself write nothing
    // of the organization's.
    task.kind === "call" && task.call.name === "grasp.connector"
      ? connectorWrites(task.call.binding, [task.call.operation])
      : [];
  return mergedWrites(tasks.flatMap(taskWrites));
};

/** A version's row as a listing reads it: not its definition or contract. */
type ListedVersionRow = Omit<WorkflowVersionRow, "contract" | "definition">;

/** The columns of a `ListedVersionRow`. */
const {
  contract: _contract,
  definition: _definition,
  ...listedVersionColumns
} = getTableColumns(workflowResourceVersions);

/**
 * The tasks version `row`'s build seals, for its review (GRA-727): read
 * only when its manifest pins a model binding, the only binding a model
 * task can name.
 */
const versionTasksOf = async (
  env: Env,
  row: ListedVersionRow,
  bindings: readonly PinnedContract[]
): Promise<readonly SealedTask[]> => {
  if (!bindings.some(({ kind }) => kind === "model")) {
    return [];
  }
  return await reviewedTasksOf(
    env,
    row.workflowResourceId,
    row.version,
    row.manifest,
    row.manifestHash,
    row.sealId
  );
};

/** A version's contract: its args, returns and parameters. */
export type VersionContract = StoredContract;

/**
 * The contract of `read`, a version read (versions.ts), checked against
 * its hash (`workflow.version_corrupt` otherwise; versions.ts
 * `readContract`), its input one this release reads (`storedInput`): what
 * a start, a form and a new version go by. A run under way took its input
 * already, and reads its contract without this.
 */
export const checkedContract = async ({
  row,
}: WorkflowVersionRead): Promise<VersionContract> => {
  const contract = await readContract(row);
  storedInput(JSON.stringify(contract.args));
  return contract;
};

/**
 * The contract of version `version` of workflow `id`, read
 * (`readWorkflowVersion`) and checked (`checkedContract`); undefined for
 * a version it never published.
 */
export const versionContract = async (
  env: Env,
  id: string,
  version: number
): Promise<VersionContract | undefined> => {
  let read: WorkflowVersionRead;
  try {
    read = await readWorkflowVersion(env, id, version);
  } catch (error) {
    if (workflowResourceErrors.codeOf(error) === "workflow.version_not_found") {
      return undefined;
    }
    throw error;
  }
  return await checkedContract(read);
};

/**
 * Whether version `version` of workflow `id` is outdated, its contract's
 * input included (`versionContract`): its draft is then published
 * unchanged, the same definition sealed as a new version on this release
 * (`PublishSteps.outdated`).
 */
export const versionOutdated = async (
  env: Env,
  id: string,
  version: number
): Promise<boolean> => {
  try {
    await versionContract(env, id, version);
    return false;
  } catch (error) {
    if (isOutdated(error)) {
      return true;
    }
    throw error;
  }
};

/**
 * Why a version that `error` ended the read of is listed as refused: an
 * earlier Grasp stored it, or what it stores is damaged. Undefined for any
 * other error.
 */
const refusalOf = (error: unknown): WorkflowResourceVersion["refused"] => {
  const code = isOutdated(error)
    ? "version.outdated"
    : workflowResourceErrors.codeOf(error);
  return code === "version.outdated" || code === "workflow.version_corrupt"
    ? { code, message: messageOf(error) }
    : undefined;
};

/**
 * A version's row, as the registry answers it: one an earlier Grasp stored,
 * or a damaged one, is listed as refused, with nothing of its build, where
 * its run, start, review and export are refused. So one version never hides
 * the others. Read `whole` (`versionContract`), that covers its definition and
 * contract; else its build alone (versions.ts, `readWorkflowBuild`).
 */
const versionOf = async (
  env: Env,
  lookup: CatalogLookup,
  row: ListedVersionRow,
  bindings: WorkflowVersionBinding[],
  whole: boolean
): Promise<WorkflowResourceVersion> => {
  const listed = {
    kind: "workflow" as const,
    resourceId: row.workflowResourceId,
    version: row.version,
    contractVersion: row.contractVersion,
    label: row.label,
    definitionHash: row.definitionHash,
    contractHash: row.contractHash,
    manifestHash: row.manifestHash,
    bindings,
    author: row.authorId,
    createdAt: row.createdAt.toISOString(),
  };
  try {
    if (whole) {
      await versionContract(env, row.workflowResourceId, row.version);
    }
    const build = await readWorkflowBuild(row);
    const sealedBindings = sealedBindingsOf(row);
    const modelSteeredWrites = await steeringReview(
      lookup,
      sealedBindings,
      await versionTasksOf(env, row, sealedBindings)
    );
    return { ...listed, modelSteeredWrites, build: buildSummary(build) };
  } catch (error) {
    const refused = refusalOf(error);
    if (refused === undefined) {
      throw error;
    }
    return { ...listed, modelSteeredWrites: [], build: null, refused };
  }
};

/** The bindings of the versions of `id` (only `versions`', if given), by version. */
export const versionBindingsOf = async (
  env: Env,
  id: string,
  versions?: readonly number[]
): Promise<Map<number, PinnedBinding[]>> => {
  const rows = await drizzle(env.DB)
    .select()
    .from(sdkResourceBindings)
    .where(
      and(
        eq(sdkResourceBindings.resourceId, id),
        versions === undefined
          ? undefined
          : inList(sdkResourceBindings.resourceVersion, versions)
      )
    )
    .orderBy(asc(sdkResourceBindings.alias));
  const byVersion = new Map<number, PinnedBinding[]>();
  for (const row of rows) {
    const list = byVersion.get(row.resourceVersion) ?? [];
    list.push({
      alias: row.alias,
      kind: row.kind,
      // The contract key the version declared, which `target_id` names
      // too.
      contractId: row.contractId ?? row.targetId,
      fingerprint: row.schemaHash,
    });
    byVersion.set(row.resourceVersion, list);
  }
  return byVersion;
};

/** The number of workflow `id`'s latest version; 0 while it has none. */
const latestVersionOf = async (env: Env, id: string): Promise<number> => {
  const row = await drizzle(env.DB)
    .select({ version: workflowResourceVersions.version })
    .from(workflowResourceVersions)
    .where(eq(workflowResourceVersions.workflowResourceId, id))
    .orderBy(desc(workflowResourceVersions.version))
    .limit(1)
    .get();
  return row?.version ?? 0;
};

/** A version about to be written: everything its row and manifest hold. */
interface Publication {
  workflow: LiveWorkflow;
  checked: CheckedWorkflow;
  bindings: PinnedBinding[];
  /** What it runs: the code generated from it, compiled (workflow-builds.ts). */
  compiled: CompiledBuild;
}

/**
 * Writes `publication` as the workflow's next version, past every one it
 * has, in one batch with its bindings and its event: only while the
 * workflow is live. Not live itself: activating it is a publish's
 * (workflow-publish.ts). Answers the version written; another written at
 * once takes its number (a unique violation).
 */
const buildVersion = async (
  env: Env,
  by: Acting,
  publication: Publication
): Promise<WorkflowResourceVersion> => {
  const { workflow, checked, bindings, compiled } = publication;
  const definition = checked.text;
  const definitionHash = await sha256Hex(definition);
  // Bounded when the definition was checked (`inspectDefinition`).
  const contractText = canonicalJson(contractOf(checked));
  const contractHash = await sha256Hex(contractText);
  const version = (await latestVersionOf(env, workflow.id)) + 1;
  // A document names no version of its own: publication numbers it, past
  // every one an earlier holder of a released name published
  // (`firstFreeVersion`), so a contract key never names two workflows.
  const contractVersion = `${
    majorOf(await firstFreeVersion(env, workflow.name)) + BigInt(version - 1)
  }.0.0`;
  const manifest = canonicalJson({
    formatVersion: workflowManifestFormat,
    target: "workflow",
    resourceId: workflow.id,
    resourceVersion: version,
    namespace: workflowNamespace,
    name: workflow.name,
    contractVersion,
    definitionHash,
    contractHash,
    bindings: bindings.map((binding) => ({ ...binding })),
    // What the version runs, sealed with it: its build's artifacts by
    // hash, and its executable identity (workflow-builds.ts).
    build: compiled.build,
    artifactTrust: "unreviewed",
  });
  if (utf8Bytes(manifest) > manifestMaxBytes) {
    throw definitionInvalid([
      {
        code: "manifest.too_large",
        message: "What the version pins is larger than a version may hold.",
        pointer: "/bindings",
        remedy: "Declare fewer bindings.",
      },
    ]);
  }
  const manifestHash = await sha256Hex(manifest);
  // Before anything is written: a publication that lands answers it.
  const modelSteeredWrites = await steeringReview(
    catalogOnce(env),
    bindings,
    compiledTasksOf(compiled)
  );
  const createdAt = new Date();
  const db = drizzle(env.DB);
  // This publication's own seal: another publishing the same version at
  // once has its own, so neither gives back the other's references.
  const seal = newSeal();
  try {
    // Its build's bytes, referenced by its seal and stored, before the row
    // that names them; inside the cleanup, so a store that fails halfway
    // gives its references back too.
    await storeBuild(env, seal, compiled);
    await auditedBatch(env, db, [
      db.insert(workflowResourceVersions).values({
        // Only while the workflow is live: otherwise NULL, which fails
        // the batch.
        workflowResourceId: sql`(SELECT id FROM workflow_resources
        WHERE id = ${workflow.id} AND deleted_at IS NULL)`,
        version,
        contractVersion,
        definition,
        definitionHash,
        contract: contractText,
        contractHash,
        manifest,
        // The hash only while its seal references every artifact its build
        // names: otherwise NULL, which the column refuses, and the whole
        // publication with it (apps/versions/sealed-artifacts.ts).
        manifestHash: sql`(SELECT ${manifestHash} WHERE ${sealReferencedSql(seal, manifest, "$.build.artifacts")})`,
        authorId: by.userId,
        createdAt,
        sealId: seal,
      }),
      ...bindings.map((binding) =>
        db.insert(sdkResourceBindings).values({
          resourceId: workflow.id,
          resourceVersion: version,
          alias: binding.alias,
          kind: binding.kind,
          // A catalog contract, by its key: what serves it is an
          // approval's (binding-approvals.ts), never this row's.
          targetId: binding.contractId,
          contractId: binding.contractId,
          schemaHash: binding.fingerprint,
          manifestHash,
        })
      ),
      outboxed(
        db,
        workflowEntry(by, "workflow.version.built", workflow.id, {
          version,
          contractVersion,
          definitionHash,
          contractHash,
          manifestHash,
        })
      ),
    ]);
  } catch (error) {
    // Not written: this publication's references go back, and only those:
    // another's, and a saved version's, stay.
    try {
      await releaseBuild(env, seal);
    } catch (releaseError) {
      log.warn("workflow.build_release_failed", errorFields(releaseError));
    }
    throw error;
  }
  return {
    kind: "workflow",
    resourceId: workflow.id,
    version,
    contractVersion,
    label: null,
    definitionHash,
    contractHash,
    manifestHash,
    bindings,
    modelSteeredWrites,
    build: buildSummary(compiled.build),
    author: by.userId,
    createdAt: createdAt.toISOString(),
  };
};

/**
 * Builds `definition` as workflow `workflow`'s next version for `by`:
 * checked by the profile and the catalog, with a step
 * (`workflow.definition_invalid` with its problems), then by `admit`, of
 * what it binds and listens for, compiled once, here (no start or resume
 * compiles anything), and written, not live (`buildVersion`). Another
 * version built at once takes the number: `draft.conflict`.
 */
export const buildWorkflowVersion = async (
  env: Env,
  by: Acting,
  workflow: LiveWorkflow,
  definition: string,
  admit: (built: {
    bindings: PinnedBinding[];
    listens: StoredContract["listens"];
  }) => Promise<void>
): Promise<WorkflowResourceVersion> => {
  const { checked, bindings } = await checkDefinition(
    env,
    by,
    definition,
    workflow.id,
    { requireSteps: true }
  );
  await admit({ bindings, listens: contractOf(checked).listens });
  const compiled = await compileWorkflow(env, checked, workflow.id);
  try {
    return await buildVersion(env, by, {
      workflow,
      checked,
      bindings,
      compiled,
    });
  } catch (error) {
    if (notNullFailed(error, "workflow_resource_versions.manifest_hash")) {
      // A reference of its build went before the row could name it, which
      // only a publication stalled past a day sees: publishing again
      // references afresh.
      throw draftErrors.create("draft.conflict");
    }
    if (
      notNullFailed(error, "workflow_resource_versions.workflow_resource_id")
    ) {
      throw workflowUnavailable();
    }
    if (isUniqueViolation(error)) {
      throw draftErrors.create("draft.conflict");
    }
    throw error;
  }
};

/**
 * The draft of a workflow with no version that nobody wrote yet: one that
 * passes, with no steps.
 */
export const starterDefinition = `${JSON.stringify(
  { $schema: workflowSchemaUrl, steps: [] },
  null,
  2
)}\n`;

/**
 * Version `version` of workflow `id`'s definition, as a draft builds on
 * it, whatever release sealed its build: null for a definition an earlier
 * Grasp stored (versions.ts, `version.outdated`), whose draft starts from
 * the starter.
 */
export const baseDefinitionOf = async (
  env: Env,
  id: string,
  version: number
): Promise<string | null> => {
  try {
    return await readWorkflowDefinition(env, id, version, "draft");
  } catch (error) {
    if (isOutdated(error)) {
      return null;
    }
    throw error;
  }
};

/**
 * The definition of workflow `id`'s draft (`draft`), as its editor and its
 * builders' agents read it, a test run runs it, and its check and publish
 * take it: its own (apps/drafts/store.ts, `definition`), as written, which the
 * check refuses when it is of another format (`workflow.version`); else
 * its base version's (`baseDefinitionOf`); else the starter, which passes
 * with no steps, saying so (`outdated`) when the base version is in a
 * format this Grasp doesn't read. Nothing is written until the draft is.
 */
export const workflowDraftDefinition = async (
  env: Env,
  id: string,
  { base, definition }: Pick<DraftState, "base" | "definition">
): Promise<{ source: string; outdated?: WorkflowDraftOutdated }> => {
  if (definition !== null) {
    return { source: definition };
  }
  const based = base === null ? null : await baseDefinitionOf(env, id, base);
  if (based !== null) {
    return { source: based };
  }
  return base === null
    ? { source: starterDefinition }
    : { source: starterDefinition, outdated: "starter" };
};

/**
 * What a test run of a workflow's draft runs (workflows/candidate-runs.ts),
 * compiled and checked exactly as a publication of it would be, against
 * the host's catalog; nothing is written. Its contract is the one a version of it would seal. Refused as
 * publication refuses it (`workflow.definition_invalid` with its problems).
 */
export const candidateBuildOf = async (
  env: Env,
  by: Acting,
  workflow: LiveWorkflow,
  definition: string,
  {
    fixtures,
    simulateWaits = false,
  }: {
    readonly fixtures: Readonly<Record<string, { readonly result: unknown }>>;
    readonly simulateWaits?: boolean | undefined;
  }
) => {
  const parsed = parsedJson(definition);
  const { checked, bindings } = await checkDefinition(
    env,
    by,
    definition,
    workflow.id,
    { parsed }
  );
  const compiled = await compileWorkflow(env, checked, workflow.id);
  requireStepsNamed(compiled.tasks, fixtures);
  requireEventAnswers(compiled.tasks, fixtures, simulateWaits);
  // Check even unvisited branches once for the whole test. A missing
  // answer fails only when its action is called.
  const files = [
    ...bindings.flatMap(({ alias, kind }) => (kind === "files" ? [alias] : [])),
    ...compiled.tasks.flatMap((task) =>
      task.kind === "call" && task.call.name === "grasp.files"
        ? [`${task.call.binding}/${task.id}`]
        : []
    ),
  ];
  await Promise.all(
    files.map(async (key) => {
      if (Object.hasOwn(fixtures, key)) {
        await requireFilesFixture(fixtures[key]?.result);
      }
    })
  );
  return {
    checked,
    bindings,
    compiled,
    definitionHash: await sha256Hex(checked.text),
    contract: contractOf(checked),
  };
};

/** A test run's build of a workflow's draft (`candidateBuildOf`). */
export type CandidateBuild = Awaited<ReturnType<typeof candidateBuildOf>>;

/**
 * What keeps `definition` from being saved, or with `requireSteps` from
 * being published, as `checkDefinition` checks it: no `problems` when
 * nothing does. Its checked `document`, which a diagram is drawn from
 * without checking it again, unless a problem leaves nothing sound to
 * draw: a call that still needs an input, or an early end part of its
 * result, is drawn, to be given it. Its refusals of the definition are
 * answered as problems, at their pointers; anything else (the catalog
 * unreachable) is thrown. What a workflow's draft is checked with
 * (workflow-editor.ts), which may have no steps yet, and, with
 * `requireSteps`, its publish (workflow-publish.ts).
 */
export const definitionProblems = async (
  env: Env,
  /** Who saves it; none for a blueprint, which names no App. */
  by: Acting | undefined,
  definition: string,
  /** Whose definition it is: the workflow's ID, or a blueprint's. */
  whose: string,
  { read, requireSteps }: Pick<Inspection, "read" | "requireSteps"> = {}
): Promise<{
  problems: WorkflowDefinitionProblem[];
  document?: WorkflowDocument;
}> => {
  const inspected = await inspectDefinition(env, by, definition, whose, {
    read,
    requireSteps,
  });
  return inspected.ok
    ? {
        problems: inspected.incomplete,
        document: inspected.checked.document,
      }
    : { problems: inspected.problems };
};

/** Most versions one `workflowVersions` call answers. */
const versionsPerPage = 100;

/**
 * Workflow `id`'s versions, newest first, a page at a time: the newest
 * {@link versionsPerPage}, or those before `before`. For anyone with a
 * role in it.
 */
export const workflowVersions = async (
  env: Env,
  by: Acting,
  id: unknown,
  before?: unknown
): Promise<WorkflowResourceVersion[]> => {
  const workflow = await requireWorkflowRole(env, by, id, "user");
  const until =
    before === undefined
      ? undefined
      : workflowResourceErrors.parse(
          "workflow.resource_invalid",
          z.int().min(1),
          before
        );
  const rows = await drizzle(env.DB)
    .select(listedVersionColumns)
    .from(workflowResourceVersions)
    .where(
      and(
        eq(workflowResourceVersions.workflowResourceId, workflow.id),
        until === undefined
          ? undefined
          : lt(workflowResourceVersions.version, until)
      )
    )
    .orderBy(desc(workflowResourceVersions.version))
    .limit(versionsPerPage);
  const bindings = await versionBindingsOf(
    env,
    workflow.id,
    rows.map(({ version }) => version)
  );
  // One lookup for the whole listing: each contract read once.
  const lookup = catalogOnce(env);
  // The live version whole, as it is the one that runs: checking every
  // older one's definition would cost each visit to the workflow's page.
  return await Promise.all(
    rows.map(
      async (row) =>
        await versionOf(
          env,
          lookup,
          row,
          bindings.get(row.version) ?? [],
          row.version === workflow.currentVersion
        )
    )
  );
};

/** Version `version` of workflow `id`, for anyone with a role in it. */
export const workflowVersion = async (
  env: Env,
  by: Acting,
  id: unknown,
  version: unknown
): Promise<WorkflowResourceVersion> => {
  const workflow = await requireWorkflowRole(env, by, id, "user");
  const row =
    typeof version === "number" && Number.isSafeInteger(version)
      ? await drizzle(env.DB)
          .select(listedVersionColumns)
          .from(workflowResourceVersions)
          .where(
            and(
              eq(workflowResourceVersions.workflowResourceId, workflow.id),
              eq(workflowResourceVersions.version, version)
            )
          )
          .get()
      : undefined;
  if (row === undefined) {
    throw workflowResourceErrors.create("workflow.version_not_found");
  }
  const bindings = await versionBindingsOf(env, workflow.id, [row.version]);
  return await versionOf(
    env,
    catalogOnce(env),
    row,
    bindings.get(row.version) ?? [],
    true
  );
};

/**
 * The definition of version `version` of workflow `id`, exactly as
 * published, read (versions.ts, `readWorkflowDefinition`): text that no
 * longer hashes to what was published is refused
 * (`workflow.version_corrupt`), never handed out, and one an earlier
 * Grasp stored is `version.outdated`.
 */
export const publishedDefinition = async (
  env: Env,
  id: string,
  version: unknown
): Promise<string> => await readWorkflowDefinition(env, id, version);

/**
 * The definition of version `version` of workflow `id`, exactly as
 * published (`publishedDefinition`), for its builders: its parameters'
 * defaults may be sensitive.
 */
export const workflowDefinition = async (
  env: Env,
  by: Acting,
  id: unknown,
  version: unknown
): Promise<string> => {
  const workflow = await requireWorkflowRole(env, by, id, "builder");
  return await publishedDefinition(env, workflow.id, version);
};

/**
 * The live version of workflow `id` drawn, for `by`, who needs only a
 * role in it: a person it is shared with to use sees the steps of what
 * runs, on its canvas. Only the diagram leaves, never the definition, which can hold
 * a sensitive default; the draft stays its builders' (workflow-editor.ts).
 * Null while nothing is published.
 */
export const publishedDiagram = async (
  env: Env,
  by: Acting,
  id: unknown
): Promise<WorkflowPublishedDiagram | null> => {
  const workflow = await requireWorkflowRole(env, by, id, "user");
  const version = workflow.currentVersion;
  if (version === null) {
    return null;
  }
  const definition = await publishedDefinition(env, workflow.id, version);
  return {
    version,
    diagram: await drawnFor(
      env,
      by,
      workflow.id,
      checkedDocument(definition),
      version
    ),
  };
};

/**
 * The portable source of version `version` of workflow `id`, for its
 * builders (`workflowDefinition`'s checks): the SDK TypeScript generated
 * from its definition, read (versions.ts, `readWorkflowVersion`) and read
 * back from its sealed build, checked (`generatedSourceOf`). The definition stays with the version,
 * for review. It goes one way: a version is only ever published from a
 * definition, so edited generated code never comes back as one.
 */
export const workflowSource = async (
  env: Env,
  by: Acting,
  id: unknown,
  version: unknown
): Promise<WorkflowVersionSource> => {
  const workflow = await requireWorkflowRole(env, by, id, "builder");
  const read = await readWorkflowVersion(env, workflow.id, version);
  return {
    files: { [generatedWorkflowEntry]: await generatedSourceOf(env, read) },
  };
};

/** A binding of a version, as a definition export follows it. */
export interface ExportedBinding {
  readonly alias: string;
  readonly kind: CatalogBindingKind;
}

/**
 * A workflow version as a definition export reads it (apps/definition-export.ts),
 * or why it can't: `missing` for a workflow or version that isn't there,
 * `forbidden` for one `by` doesn't build.
 */
export type ExportedWorkflowVersion =
  | { readonly status: "missing" | "forbidden" }
  | {
      readonly status: "found";
      readonly name: string;
      readonly contractVersion: string;
      readonly manifestHash: string;
      readonly definitionHash: string;
      readonly buildHash: string;
      /** The TypeScript generated from its definition. */
      readonly files: Readonly<Record<string, string>>;
      /** The exact versions of the workflows it binds, and its catalog kinds. */
      readonly bindings: readonly ExportedBinding[];
    };

/**
 * Version `version` of workflow `id`, for a definition export by `by`, who
 * must build the workflow, as for its source (`workflowSource`): read
 * (versions.ts, `readWorkflowVersion`), its generated code read back from
 * its sealed build, checked (`generatedSourceOf`, `workflow.version_corrupt`
 * otherwise), and what its manifest pins of its bindings. Never its parameters' values, its bindings' approvals or its
 * runs: none of them is read.
 */
export const exportedWorkflowVersion = async (
  env: Env,
  by: Acting,
  id: string,
  version: number
): Promise<ExportedWorkflowVersion> => {
  const workflow = await liveWorkflow(env, id);
  if (workflow === undefined) {
    return { status: "missing" };
  }
  if ((await workflowRoleIn(env, by, workflow)) !== "builder") {
    return { status: "forbidden" };
  }
  let read: WorkflowVersionRead;
  try {
    read = await readWorkflowVersion(env, workflow.id, version);
  } catch (error) {
    if (workflowResourceErrors.codeOf(error) === "workflow.version_not_found") {
      return { status: "missing" };
    }
    throw error;
  }
  const { row } = read;
  const source = await generatedSourceOf(env, read);
  const manifest = parsedJson(row.manifest);
  const pinned = manifestBindingsSchema.safeParse(manifest);
  if (!pinned.success) {
    throw corrupt(workflow.id, version);
  }
  return {
    status: "found",
    name: workflow.name,
    contractVersion: row.contractVersion,
    manifestHash: row.manifestHash,
    definitionHash: row.definitionHash,
    buildHash: read.build.hash,
    files: { [generatedWorkflowEntry]: source },
    bindings: pinned.data.bindings.map(({ alias, kind }) => ({ alias, kind })),
  };
};

/**
 * A workflow as drafts and versions see it (apps/drafts/drafts.ts, publish.ts): its
 * draft holds no files, only its definition (apps/drafts/store.ts), written by
 * its builders while it isn't deleted, over its live version. How it is
 * published is workflow-publish.ts' `workflowSteps`.
 */
export const workflowKind: DraftKind = {
  kind: "workflow",
  readable: async (env, by, input) => {
    const { id } = await requireWorkflowRole(env, by, input, "builder");
    return id;
  },
  editable: async (env, by, input) => {
    const { id } = await requireWorkflowRole(env, by, input, "builder");
    return id;
  },
  currentVersion: async (env, id) => {
    const workflow = await liveWorkflow(env, id);
    return workflow?.currentVersion ?? null;
  },
  // None: a version's definition is its own (`versionDefinition`). A
  // version it never published is refused all the same.
  versionFiles: async (env, id, version) => {
    const found =
      typeof version === "number" && Number.isSafeInteger(version)
        ? await drizzle(env.DB)
            .select({ version: workflowResourceVersions.version })
            .from(workflowResourceVersions)
            .where(
              and(
                eq(workflowResourceVersions.workflowResourceId, id),
                eq(workflowResourceVersions.version, version)
              )
            )
            .get()
        : undefined;
    if (found === undefined) {
      throw workflowResourceErrors.create("workflow.version_not_found");
    }
    return new Map();
  },
  versionDefinition: async (env, id, version) =>
    await baseDefinitionOf(env, id, version),
  versions: {
    list: async (env, by, id, before) =>
      await workflowVersions(env, by, id, before),
    get: async (env, by, id, version) =>
      await workflowVersion(env, by, id, version),
  },
};
