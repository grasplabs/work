import { definitionText, readDefinition } from "@grasp-os/runtime/definition";
import type { AppDefinition } from "@grasp-os/runtime/definition";
import { versionErrors } from "@grasp-os/shared/app-releases";
import { appErrors, appVersionSchema } from "@grasp-os/shared/apps";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { messageOf } from "@grasp-os/shared/errors";
import type { AppId } from "@grasp-os/shared/ids";
import { canonicalJson } from "@grasp-os/shared/json";
import { log } from "@grasp-os/shared/log";
import { workflowResourceErrors } from "@grasp-os/shared/workflow-resources";
import { checkWorkflow } from "@grasp-os/workflow-schema/check";
import type { CheckedWorkflow } from "@grasp-os/workflow-schema/check";
import { and, eq } from "drizzle-orm";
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
  if (definitionHash !== undefined && hash !== definitionHash) {
    throw new Error("A stored definition doesn't match its hash");
  }
  try {
    return { definition: readDefinition(JSON.parse(text)), text, hash };
  } catch (error) {
    if (definitionHash === undefined) {
      throw appErrors.create("app.definition_invalid", {
        issues: [messageOf(error)],
      });
    }
  }
  throw outdated();
};

/** An App version's row. */
export type AppVersionRow = typeof appVersions.$inferSelect;

/** One of an App's versions, which must exist (`app.version_not_found`). */
export const findVersion = async (
  env: Env,
  app: AppId,
  input: unknown
): Promise<AppVersionRow> => {
  const version = appVersionSchema.safeParse(input);
  const row = version.success
    ? await drizzle(env.DB)
        .select()
        .from(appVersions)
        .where(
          and(eq(appVersions.appId, app), eq(appVersions.version, version.data))
        )
        .get()
    : undefined;
  if (!row) {
    throw appErrors.create("app.version_not_found");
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
  const row = await findVersion(env, app, version);
  return { row, definition: await readStored(row) };
};

/**
 * A workflow's definition as a version stores it: its canonical JSON, one
 * text for equal definitions, and that text's SHA-256, as an App's is.
 */
export const workflowDefinitionText = async (
  document: unknown
): Promise<{ text: string; hash: string }> => {
  const text = canonicalJson(z.json().parse(document));
  return { text, hash: await sha256Hex(text) };
};

/** A workflow version's row. */
export type WorkflowVersionRow = typeof workflowResourceVersions.$inferSelect;

/** A workflow's version, read (`readWorkflowVersion`). */
export interface WorkflowVersionRead<Row = WorkflowVersionRow> {
  row: Row;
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

/** What of a workflow's version its definition is read from. */
type DefinitionRow = Pick<
  WorkflowVersionRow,
  | "workflowResourceId"
  | "version"
  | "definition"
  | "definitionHash"
  | "manifest"
  | "manifestHash"
>;

/**
 * `row`'s manifest as JSON, once checked against its hash
 * (`workflow.version_corrupt` otherwise) and of this Grasp's format
 * (`version.outdated` otherwise).
 */
const currentManifest = async (row: DefinitionRow): Promise<unknown> => {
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
 * `row`'s definition as JSON, once its manifest is of this Grasp's format
 * (`currentManifest`) and its stored text checked against its hash
 * (`workflow.version_corrupt` otherwise).
 */
const hashedDefinition = async (row: DefinitionRow): Promise<unknown> => {
  await currentManifest(row);
  if ((await sha256Hex(row.definition)) !== row.definitionHash) {
    throw corrupt(row, "definition");
  }
  try {
    return JSON.parse(row.definition);
  } catch {
    throw outdated();
  }
};

/**
 * A definition whose hash checked out, parsed as this release reads one:
 * `version.outdated` for one an earlier Grasp stored.
 */
const checkedDefinition = (parsed: unknown): CheckedWorkflow => {
  const checked = checkWorkflow(parsed);
  if (!checked.ok) {
    throw outdated();
  }
  return checked.workflow;
};

/**
 * `row`, a workflow's version found (`readWorkflowVersion`'s first step),
 * read on: its definition and manifest checked against their hashes
 * (`workflow.version_corrupt` otherwise), its seal checked, and its
 * definition and build parsed (`version.outdated` for what an earlier
 * Grasp stored).
 */
export const readWorkflowRow = async <
  Row extends DefinitionRow & Pick<WorkflowVersionRow, "sealId">,
>(
  row: Row
): Promise<WorkflowVersionRead<Row>> => {
  const parsed = await hashedDefinition(row);
  requireSeal(row.sealId);
  const checked = checkedDefinition(parsed);
  const build = buildOf(row.manifest);
  return { row, definition: row.definition, checked, build };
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
  version: unknown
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
  checkedDefinition(await hashedDefinition(row));
  return row.definition;
};
