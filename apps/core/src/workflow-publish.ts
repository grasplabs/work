import { createAuditEvent } from "@grasp-os/shared/audit";
import { draftErrors } from "@grasp-os/shared/drafts";
import { isRecord } from "@grasp-os/shared/json";
import { workflowResourceErrors } from "@grasp-os/shared/workflow-resources";
import type { WorkflowDefinitionProblem } from "@grasp-os/shared/workflow-resources";
import { and, eq, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { drizzle } from "drizzle-orm/d1";

import { requireBoundAppsDeclare } from "./app-workflow-bindings.ts";
import {
  auditedBatch,
  outboxedEventWhere,
  storedEvent,
} from "./audit-outbox.ts";
import type { Acting } from "./auth/identity.ts";
import {
  auditOutbox,
  workflowResources,
  workflowResourceVersions,
} from "./db/core/schema.ts";
import { retriedBatch } from "./db/d1.ts";
import type { Who } from "./draft-store.ts";
import { nextLabel, subjectEntry } from "./drafts.ts";
import type { PublishSteps } from "./publish.ts";
import { triggersFollowing } from "./trigger-resources.ts";
import {
  buildWorkflowVersion,
  definitionProblems,
  liveWorkflow,
  requireWorkflowRole,
  workflowFile,
} from "./workflow-resources.ts";
import {
  bindingConnectionsSql,
  deletedPayloadsGone,
  unusedKeptDeleted,
} from "./workflows/kept-events.ts";

// Publishing an independent workflow (GRA-1665): its steps of
// publish.ts's publish (`workflowSteps`); nothing else changes what it
// runs. Its draft is one
// file, `workflow.json`; building it checks it as the profile and the catalog
// do and compiles it once into the version's sealed build
// (workflow-resources.ts, `buildWorkflowVersion`); activating a version
// makes it the one the workflow runs: what a start by hand, an agent's,
// an App's binding and its triggers start from then on, for everyone.
//
// Threat model, and how each is closed:
//
// - Two publishes at once: each makes its
//   version live only over the version live when it began, compared and
//   set in the statement that does it; the other is `draft.conflict`.
// - A run changing under its feet: a run keeps the version it started on
//   to its end, whatever goes live since; only new starts take the new
//   one.
// - Another builder changing what runs as a trigger's person: a trigger
//   starts the version live (trigger-resources.ts), so making one live
//   changes what each trigger runs as its owner. Allowed, and audited for
//   each trigger it affects, by whoever made it live, in the batch that
//   does; each owner other than them is told (`triggersFollowing`).
// - New access without an admin: an approval is of one binding (alias,
//   kind, contract key and fingerprint), whichever version declares it
//   (workflow-bindings.ts), so going live copies nothing: a version that
//   declares a binding no active approval serves waits for an admin's,
//   and its starts are refused until then; a revoked one stays revoked
//   for every version, an earlier one published again included.
// - An App's pages naming what the workflow no longer takes: an App's
//   binding follows the workflow's live version, so a version whose
//   events, decisions or listen tasks differ from what an App binding it
//   declares never goes live (`workflow.app_binding_contract_changed`),
//   checked against what each binding keeps of its App's live version
//   (never the App's release, which may not load) and required still so
//   in the batch that makes it live, as an App's publish requires the
//   workflow's live version it checked (app-workflow-bindings.ts). An App
//   with no live version, or archived, holds nothing back: its next
//   publish checks its declaration against the version live then.
// - A batch whose answer was lost, tried again (`retriedBatch`): its event
//   is stored by the try that landed, and found by the one after; every
//   other statement holds only once, so the retry is answered as the
//   publish it is.

/**
 * Makes `version` of workflow `id` live for `by`, who builds it, over
 * `basedOn`, the version live when the publish began, audited as
 * `version.published`, with `alongside` in the batch (`PublishSteps.activate`): its
 * label, given now the first time it goes live; its triggers' owners
 * told. A version live already is answered its label.
 */
const activate = async (
  env: Env,
  by: Acting,
  id: string,
  {
    version,
    basedOn,
    alongside,
  }: {
    version: number;
    basedOn: number | null;
    alongside: (live: SQL) => Promise<BatchItem<"sqlite">[]>;
  }
): Promise<string> => {
  const workflow = await requireWorkflowRole(env, by, id, "builder");
  const row = await drizzle(env.DB)
    .select({ label: workflowResourceVersions.label })
    .from(workflowResourceVersions)
    .where(
      and(
        eq(workflowResourceVersions.workflowResourceId, workflow.id),
        eq(workflowResourceVersions.version, version)
      )
    )
    .get();
  if (row === undefined) {
    throw workflowResourceErrors.create("workflow.version_not_found");
  }
  if (workflow.currentVersion === version && row.label !== null) {
    return row.label;
  }
  if (workflow.currentVersion !== basedOn) {
    throw draftErrors.create("draft.conflict");
  }
  const appsDeclare = await requireBoundAppsDeclare(env, workflow.id, version);
  const label =
    row.label ??
    (await nextLabel(env, { kind: "workflow", id: workflow.id }, new Date()));
  const event = createAuditEvent(
    subjectEntry(
      by,
      "version.published",
      { kind: "workflow", id: workflow.id },
      { version, label, previous: basedOn }
    ),
    "core"
  );
  const live = storedEvent(event.id);
  const db = drizzle(env.DB);
  const triggers = await triggersFollowing(
    env,
    by,
    workflow.id,
    { version, previous: basedOn },
    live
  );
  const statements = [
    db
      .update(workflowResources)
      .set({ currentVersion: version })
      .where(
        and(
          eq(workflowResources.id, workflow.id),
          sql`${workflowResources.currentVersion} IS ${basedOn}`,
          sql`${workflowResources.deletedAt} IS NULL`,
          // An App bound, restored or declaring otherwise since its
          // declaration was checked.
          appsDeclare
        )
      )
      .returning({ id: workflowResources.id }),
    outboxedEventWhere(db, event, sql`changes() > 0`),
    db
      .update(workflowResourceVersions)
      .set({ label })
      .where(
        and(
          eq(workflowResourceVersions.workflowResourceId, workflow.id),
          eq(workflowResourceVersions.version, version),
          sql`${workflowResourceVersions.label} IS NULL`,
          live
        )
      ),
    ...triggers,
    ...(await alongside(live)),
    // A personal connection's events kept under its owner's consent to
    // the version live before, no run of which is still under way: that
    // consent is to that version alone (kept-events.ts `consented`).
    // Last, so the batch's last results are the events it deleted.
    ...unusedKeptDeleted(
      db,
      bindingConnectionsSql(
        sql`approval.workflow_resource_id = ${workflow.id} AND approval.status = 'active'`
      )
    ),
  ] as const;
  const results = await retriedBatch(
    async () => await auditedBatch(env, db, statements)
  );
  await deletedPayloadsGone(env, results);
  const [changed] = results;
  if (changed.length > 0) {
    return label;
  }
  // Only this call's batch stores its event, and only if it made the
  // version live: found stored, an earlier try landed and its answer was
  // lost. Once the outbox drained it, the version found live is answered
  // as made live all the same: what was asked holds.
  const ours = await db
    .select({ id: auditOutbox.id })
    .from(auditOutbox)
    .where(eq(auditOutbox.id, event.id))
    .get();
  const now = await liveWorkflow(env, workflow.id);
  if (now === undefined) {
    throw workflowResourceErrors.create("workflow.resource_unavailable");
  }
  if (ours !== undefined || now.currentVersion === version) {
    const kept = await db
      .select({ label: workflowResourceVersions.label })
      .from(workflowResourceVersions)
      .where(
        and(
          eq(workflowResourceVersions.workflowResourceId, workflow.id),
          eq(workflowResourceVersions.version, version)
        )
      )
      .get();
    return kept?.label ?? label;
  }
  // An App bound since whose declaration this version doesn't fit: named.
  await requireBoundAppsDeclare(env, workflow.id, version);
  throw draftErrors.create("draft.conflict");
};

/**
 * The statement that records who published version `version` of
 * workflow `id`, `by`, and from which draft revision, in the batch that
 * makes it live, after the statement that did (whose trigger cleared
 * both): only while `version` is the one live, so a retry after another
 * publish never writes over that one's, and only if `live` holds. What
 * its draft's object follows (draft-store.ts, the fence).
 */
export const madeLiveOf = (
  env: Env,
  id: string,
  version: number,
  revision: number,
  by: Who,
  live: SQL
): BatchItem<"sqlite"> =>
  drizzle(env.DB)
    .update(workflowResources)
    .set({ draftFromRevision: revision, draftMadeLiveBy: by })
    .where(
      and(
        eq(workflowResources.id, id),
        eq(workflowResources.currentVersion, version),
        live
      )
    );

/**
 * What keeps a definition that passes its check from being published: no
 * step after its start, so a run of it does nothing. A draft may have
 * none while it is written (workflow-editor.ts); a version may not.
 */
const noSteps: WorkflowDefinitionProblem = {
  code: "workflow.no_steps",
  message: "The workflow has no steps after its start.",
  pointer: "/steps",
  remedy: "Add a step after its start.",
};

/** Whether `definition` is a document with no steps at all. */
const stepless = (definition: string): boolean => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(definition);
  } catch {
    return false;
  }
  return (
    isRecord(parsed) && Array.isArray(parsed.steps) && parsed.steps.length === 0
  );
};

/**
 * What keeps `definition`, whose `whose` names its workflow or blueprint,
 * from being published for `by`: its problems as the profile and the
 * catalog find them (`definitionProblems`), else `noSteps` when it has
 * none. Empty when nothing does.
 */
export const publishProblems = async (
  env: Env,
  by: Acting | undefined,
  definition: string,
  whose: string
): Promise<WorkflowDefinitionProblem[]> => {
  const problems = await definitionProblems(env, by, definition, whose);
  return problems.length === 0 && stepless(definition) ? [noSteps] : problems;
};

/**
 * How a workflow's draft is published (publish.ts): its one file,
 * `workflow.json`, checked as the profile and the catalog take it, with a
 * step after its start (`publishProblems`), built as its next version
 * (`buildWorkflowVersion`), refused with no steps, made live by
 * `activate`.
 */
export const workflowSteps: PublishSteps = {
  check: async (env, by, id, { files }) => {
    const problems = await publishProblems(
      env,
      by,
      files.get(workflowFile) ?? "",
      id
    );
    return {
      passed: problems.length === 0,
      problems: problems.map(({ pointer, message }) => ({
        at: pointer,
        line: null,
        message,
      })),
    };
  },
  build: async (env, by, id, { files }) => {
    const workflow = await requireWorkflowRole(env, by, id, "builder");
    const definition = files.get(workflowFile) ?? "";
    if (stepless(definition)) {
      throw workflowResourceErrors.create("workflow.definition_invalid", {
        problems: [{ ...noSteps }],
      });
    }
    const built = await buildWorkflowVersion(env, by, workflow, definition);
    return built.version;
  },
  activate,
};
