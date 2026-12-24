import { ValueDefinitionError } from "@grasp-os/runtime/app";
import type { ValueDescriptor } from "@grasp-os/runtime/app";
import { definitionText, readDefinition } from "@grasp-os/runtime/definition";
import type { AppDefinition } from "@grasp-os/runtime/definition";
import { descriptorFromText } from "@grasp-os/runtime/host";
import { versionErrors } from "@grasp-os/shared/app-releases";
import type { ReleaseManifest } from "@grasp-os/shared/app-releases";
import { appErrors, appVersionSchema } from "@grasp-os/shared/apps";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { messageOf } from "@grasp-os/shared/errors";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { AppId } from "@grasp-os/shared/ids";
import { deepFreeze } from "@grasp-os/shared/json";
import { log } from "@grasp-os/shared/log";
import { workflowResourceErrors } from "@grasp-os/shared/workflow-resources";
import { checkWorkflow } from "@grasp-os/workflow-schema/check";
import type {
  CheckedWorkflow,
  CheckResult,
} from "@grasp-os/workflow-schema/check";
import { and, eq, getTableColumns } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { appVersions, workflowResourceVersions } from "./db/core/schema.ts";
import {
  buildOf,
  requireManifestFormat,
  requireSeal,
} from "./workflow-manifests.ts";
import type { SealedBuild } from "./workflow-manifests.ts";

// Reading a version, an App's or a workflow's: one reader per kind, each
// taking the same steps in the same order.
//
// 1. Find its row (`app.version_not_found`, `workflow.version_not_found`).
// 2. Check what it stores against the hashes it was stored with: its
//    definition, and its build's manifest. A mismatch is corruption, an
//    internal error, never read on. A workflow's manifest says its format
//    first (`requireManifestFormat`), so a version an earlier Grasp stored
//    is outdated before its definition is hashed by this Grasp's rule.
// 3. Check its seal: a build sealed before seals is outdated.
// 4. Parse it: its definition, and its build's marker.
//
// What an earlier Grasp stored is outdated (`version.outdated`): a hash
// that checks out on text that doesn't parse, or a build marker that
// isn't this release's. That is the whole rule: no definition format's
// number is compared. A version is never changed or converted; its
// builders publish it again (publish.ts, `PublishSteps.outdated`). An
// App's build is its release, a row of its own, read and checked by
// app-releases.ts with the same refusal.

/** The refusal of a version an earlier Grasp stored, to publish again. */
export const outdated = () => versionErrors.create("version.outdated");

/** Whether `error` is the refusal of an outdated version (`outdated`). */
export const isOutdated = (error: unknown): boolean =>
  versionErrors.codeOf(error) === "version.outdated";

/** How many reads of each kind one isolate keeps (`keptByHash`). */
const keptMax = 16;

/**
 * Reads of a version's stored text, kept by that text's SHA-256, as
 * app-releases.ts keeps verified releases (`verified`): equal hashes are
 * equal text, so equal reads. Asked only once the text was read and
 * checked against the hash its row holds, which every read still does,
 * so a text changed in storage is refused before anything kept is
 * answered. A read that throws keeps nothing; one kept is frozen, so no
 * reader changes what another is answered.
 */
const keptByHash = <Read>(): ((hash: string, read: () => Read) => Read) => {
  const kept = new Map<string, Read>();
  return (hash, read) => {
    const warm = kept.get(hash);
    if (warm !== undefined) {
      kept.delete(hash);
      kept.set(hash, warm);
      return warm;
    }
    const fresh = deepFreeze(read());
    kept.set(hash, fresh);
    if (kept.size > keptMax) {
      const [oldest] = kept.keys();
      if (oldest !== undefined) {
        kept.delete(oldest);
      }
    }
    return fresh;
  };
};

/**
 * A definition as Grasp holds it: itself, its text (`definitionText`,
 * one text for equal definitions, which is what is stored and compared)
 * and that text's SHA-256.
 */
export interface StoredDefinition {
  definition: AppDefinition;
  text: string;
  hash: string;
}

/** `definition` as Grasp holds it. */
export const storedDefinition = async (
  definition: AppDefinition
): Promise<StoredDefinition> => {
  const text = definitionText(definition);
  return { definition, text, hash: await sha256Hex(text) };
};

/** The App definitions versions store, as read (`keptByHash`). */
const appDefinitions = keptByHash<AppDefinition>();

/**
 * The definition a version's row, a chat's draft or a blueprint holds,
 * read and checked whole: the one reader of a stored definition. Checked
 * against the hash the row holds, where it holds one (a version's): a
 * mismatch is corruption, an internal error. `app.definition_invalid`
 * for one that doesn't read where the row holds no hash (a draft's, a
 * blueprint's), with the problem; `version.outdated` for one that
 * doesn't read where the row's hash matched: Grasp stored it so, and
 * reads it no more.
 */
export const readStored = async (stored: {
  readonly definition: string;
  readonly definitionHash?: string;
}): Promise<StoredDefinition> => {
  const { definition: text, definitionHash } = stored;
  const hash = await sha256Hex(text);
  if (definitionHash === undefined) {
    try {
      return { definition: readDefinition(JSON.parse(text)), text, hash };
    } catch (error) {
      throw appErrors.create("app.definition_invalid", {
        issues: [messageOf(error)],
      });
    }
  }
  if (hash !== definitionHash) {
    throw new Error("A stored definition doesn't match its hash");
  }
  try {
    // A version's, read once per isolate (`appDefinitions`).
    const definition = appDefinitions(hash, () =>
      readDefinition(JSON.parse(text))
    );
    return { definition, text, hash };
  } catch {
    throw outdated();
  }
};

/** An App version's row. */
export type AppVersionRow = typeof appVersions.$inferSelect;

/**
 * An App version's row as `findVersion` reads it: every column but its
 * definition and that definition's hash, which only `readAppVersion`
 * reads, and checks.
 */
export type VersionRow = Omit<AppVersionRow, "definition" | "definitionHash">;

/** The columns of a version's row `findVersion` reads (`VersionRow`). */
export const versionColumns = (() => {
  const {
    definition: _definition,
    definitionHash: _definitionHash,
    ...rest
  } = getTableColumns(appVersions);
  return rest;
})();

/** Refused: no such version of the App. */
const appVersionNotFound = () => appErrors.create("app.version_not_found");

/**
 * The condition that finds version `input` of App `app`
 * (`app.version_not_found` for a version no number names).
 */
const appVersionWhere = (app: AppId, input: unknown) => {
  const version = appVersionSchema.safeParse(input);
  if (!version.success) {
    throw appVersionNotFound();
  }
  return and(eq(appVersions.appId, app), eq(appVersions.version, version.data));
};

/**
 * One of an App's versions, which must exist (`app.version_not_found`):
 * its row, but for its definition (`VersionRow`).
 */
export const findVersion = async (
  env: Env,
  app: AppId,
  input: unknown
): Promise<VersionRow> => {
  const row = await drizzle(env.DB)
    .select(versionColumns)
    .from(appVersions)
    .where(appVersionWhere(app, input))
    .get();
  if (row === undefined) {
    throw appVersionNotFound();
  }
  return row;
};

/** An App's version, read (`readAppVersion`). */
export interface AppVersionRead {
  row: AppVersionRow;
  definition: StoredDefinition;
}

/**
 * Version `version` of App `app`, read: its row found, its definition
 * checked against its hash and parsed (`readStored`). Its build is its
 * release, read by app-releases.ts. `version.outdated` for a definition
 * an earlier Grasp stored.
 */
export const readAppVersion = async (
  env: Env,
  app: AppId,
  version: unknown
): Promise<AppVersionRead> => {
  const row = await drizzle(env.DB)
    .select()
    .from(appVersions)
    .where(appVersionWhere(app, version))
    .get();
  if (row === undefined) {
    throw appVersionNotFound();
  }
  return { row, definition: await readStored(row) };
};

/**
 * The definition `release` was sealed with (`definitionHash`), its
 * version's, read (`readAppVersion`): only while that is still the
 * version's definition. What a release's stable IDs are read from
 * (apps.ts `releaseIdsOf`, `releaseFunctionsOf`), on every call of an App
 * by ID.
 */
export const releaseDefinitionOf = async (
  env: Env,
  release: {
    readonly manifest: Pick<
      ReleaseManifest,
      "resourceId" | "resourceVersion" | "definitionHash"
    >;
  }
): Promise<AppDefinition> => {
  const { resourceId, resourceVersion, definitionHash } = release.manifest;
  const { definition } = await readAppVersion(
    env,
    appIdSchema.parse(resourceId),
    resourceVersion
  );
  if (definition.hash !== definitionHash) {
    throw new Error("A release names another definition than its version's");
  }
  return definition.definition;
};

/** A workflow version's row. */
export type WorkflowVersionRow = typeof workflowResourceVersions.$inferSelect;

/** A workflow's version, read (`readWorkflowVersion`). */
export interface WorkflowVersionRead {
  row: WorkflowVersionRow;
  /** Its definition, exactly as published. */
  definition: string;
  /** Its definition, parsed and checked as this release reads one. */
  checked: CheckedWorkflow;
  /** The build its manifest seals. */
  build: SealedBuild;
}

/**
 * A workflow's version whose stored definition or manifest doesn't match
 * its hash: logged for Grasp, and refused, never used.
 */
const corrupt = (
  row: Pick<WorkflowVersionRow, "workflowResourceId" | "version">,
  what: string
): Error => {
  log.error("workflow.version_corrupt", {
    workflowId: row.workflowResourceId,
    version: row.version,
    what,
  });
  return workflowResourceErrors.create("workflow.version_corrupt");
};

/** What of a workflow's version its manifest is read from. */
type ManifestRow = Pick<
  WorkflowVersionRow,
  "workflowResourceId" | "version" | "manifest" | "manifestHash"
>;

/** What of a workflow's version its definition is read from. */
type DefinitionRow = ManifestRow &
  Pick<WorkflowVersionRow, "definition" | "definitionHash">;

/**
 * `row`'s manifest as JSON, once checked against its hash
 * (`workflow.version_corrupt` otherwise) and of this Grasp's format
 * (`version.outdated` otherwise).
 */
const currentManifest = async (row: ManifestRow): Promise<unknown> => {
  if ((await sha256Hex(row.manifest)) !== row.manifestHash) {
    throw corrupt(row, "manifest");
  }
  let read: unknown;
  try {
    read = JSON.parse(row.manifest);
  } catch {
    // A manifest that hashes as stored but isn't JSON.
    throw corrupt(row, "build");
  }
  requireManifestFormat(read);
  return read;
};

/**
 * The build `row`, a workflow's version, seals, by its manifest and seal
 * alone, each checked as `readWorkflowRow` checks them: what a listing
 * reads of a workflow's older versions, whose definitions it neither shows
 * nor runs. A definition that is damaged, or that this release can't read,
 * is refused where it is read.
 */
export const readWorkflowBuild = async (
  row: ManifestRow & Pick<WorkflowVersionRow, "sealId">
): Promise<SealedBuild> => {
  await currentManifest(row);
  requireSeal(row.sealId);
  return buildOf(row.manifest);
};

/** The workflow definitions versions store, as checked (`keptByHash`). */
const workflowDefinitions = keptByHash<CheckResult>();

/**
 * That `row`'s manifest is of this Grasp's format (`currentManifest`) and
 * its stored definition matches its hash (`workflow.version_corrupt`
 * otherwise).
 */
const requireHashed = async (row: DefinitionRow): Promise<void> => {
  await currentManifest(row);
  if ((await sha256Hex(row.definition)) !== row.definitionHash) {
    throw corrupt(row, "definition");
  }
};

/**
 * `row`'s definition, its hash checked (`requireHashed`), parsed and
 * checked as this release reads one, once per isolate
 * (`workflowDefinitions`). Keep the verdict so a draft can distinguish
 * a mistyped result from a definition it must discard.
 */
const definitionCheck = (row: DefinitionRow): CheckResult =>
  workflowDefinitions(row.definitionHash, () => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(row.definition);
    } catch {
      throw outdated();
    }
    return checkWorkflow(parsed);
  });

/**
 * A version's contract, as stored (workflow-resources.ts writes it): the
 * SDK descriptors of what a run takes (`args`) and answers (`returns`),
 * its parameters' descriptors, labels and sensitivity, and its listen
 * tasks, by task ID, each with the event binding it listens through and
 * the types its filters name: what an App binding it may be held at, and
 * sent (bound-workflows.ts).
 */
const storedContractSchema = z.strictObject({
  args: z.json(),
  returns: z.json(),
  listens: z.record(
    z.string(),
    z.strictObject({ alias: z.string(), types: z.array(z.string()) })
  ),
  params: z.record(
    z.string(),
    z.strictObject({
      descriptor: z.json(),
      label: z.string(),
      sensitive: z.boolean(),
    })
  ),
});
export type StoredContract = z.infer<typeof storedContractSchema>;

/**
 * The input descriptor a workflow's version stores as `text`:
 * `version.outdated` for one this release can't read, which an earlier one
 * stored.
 */
export const storedInput = (text: string): ValueDescriptor => {
  try {
    return descriptorFromText(text);
  } catch (error) {
    throw error instanceof ValueDefinitionError ? outdated() : error;
  }
};

/** The workflow contracts versions store, as read (`keptByHash`). */
const workflowContracts = keptByHash<StoredContract>();

/**
 * The contract `row`, a workflow's version, stores, checked against its
 * hash (`workflow.version_corrupt` otherwise) and parsed once per isolate
 * (`workflowContracts`); `version.outdated` for one of another shape. A run
 * under way reads it so; a start, a form and an App binding the workflow
 * read it through `versionContract` (workflow-resources.ts), which checks
 * its input too.
 */
export const readContract = async (
  row: Pick<
    WorkflowVersionRow,
    "workflowResourceId" | "version" | "contract" | "contractHash"
  >
): Promise<StoredContract> => {
  if ((await sha256Hex(row.contract)) !== row.contractHash) {
    throw corrupt(row, "contract");
  }
  return workflowContracts(row.contractHash, () => {
    try {
      return storedContractSchema.parse(JSON.parse(row.contract));
    } catch {
      throw outdated();
    }
  });
};

/**
 * `row`, a workflow's version found (`readWorkflowVersion`'s first step),
 * read on: its definition and manifest checked against their hashes
 * (`workflow.version_corrupt` otherwise), its seal checked, and its
 * definition and build parsed (`version.outdated` for what an earlier
 * Grasp stored).
 */
export const readWorkflowRow = async (
  row: WorkflowVersionRow
): Promise<WorkflowVersionRead> => {
  await requireHashed(row);
  requireSeal(row.sealId);
  const result = definitionCheck(row);
  if (!result.ok) {
    throw outdated();
  }
  const build = buildOf(row.manifest);
  return { row, definition: row.definition, checked: result.workflow, build };
};

/** Refused: no such version of the workflow. */
const versionNotFound = () =>
  workflowResourceErrors.create("workflow.version_not_found");

/**
 * The condition that finds version `version` of workflow `id`
 * (`workflow.version_not_found` for a version no number names).
 */
const versionWhere = (id: string, version: unknown) => {
  if (typeof version !== "number" || !Number.isSafeInteger(version)) {
    throw versionNotFound();
  }
  return and(
    eq(workflowResourceVersions.workflowResourceId, id),
    eq(workflowResourceVersions.version, version)
  );
};

/**
 * Version `version` of workflow `id`, read (`readWorkflowRow`), its row
 * found first (`workflow.version_not_found` for none).
 */
export const readWorkflowVersion = async (
  env: Env,
  id: string,
  version: unknown
): Promise<WorkflowVersionRead> => {
  const row = await drizzle(env.DB)
    .select()
    .from(workflowResourceVersions)
    .where(versionWhere(id, version))
    .get();
  if (row === undefined) {
    throw versionNotFound();
  }
  return await readWorkflowRow(row);
};

/**
 * The definition of version `version` of workflow `id`, as published,
 * read as `readWorkflowVersion` reads it but for its build, whose
 * artifacts it never fetches: what its builders read, and what a draft
 * builds on. `version.outdated` for a version an earlier Grasp stored.
 */
export const readWorkflowDefinition = async (
  env: Env,
  id: string,
  version: unknown,
  purpose: "published" | "draft" = "published"
): Promise<string> => {
  const row = await drizzle(env.DB)
    .select({
      workflowResourceId: workflowResourceVersions.workflowResourceId,
      version: workflowResourceVersions.version,
      definition: workflowResourceVersions.definition,
      definitionHash: workflowResourceVersions.definitionHash,
      manifest: workflowResourceVersions.manifest,
      manifestHash: workflowResourceVersions.manifestHash,
    })
    .from(workflowResourceVersions)
    .where(versionWhere(id, version))
    .get();
  if (row === undefined) {
    throw versionNotFound();
  }
  await requireHashed(row);
  const result = definitionCheck(row);
  // A builder can correct a literal that once passed. Only its text is
  // editable: publishing and test runs check the draft from scratch.
  if (
    result.ok ||
    (purpose === "draft" &&
      result.problems.length === 1 &&
      result.problems[0]?.code === "workflow.result_type")
  ) {
    return row.definition;
  }
  throw outdated();
};
