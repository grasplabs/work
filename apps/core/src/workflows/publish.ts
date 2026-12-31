import { createAuditEvent } from "@grasp-os/shared/audit";
import { draftErrors } from "@grasp-os/shared/drafts";
import { workflowResourceErrors } from "@grasp-os/shared/workflow-resources";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { nextLabel, subjectEntry } from "../apps/drafts/drafts.ts";
import { landedLive, madeLiveStatement } from "../apps/drafts/object-drafts.ts";
import type { MadeLive } from "../apps/drafts/object-drafts.ts";
import { requireBoundAppsDeclare } from "../apps/workflow-bindings.ts";
import {
  auditedBatch,
  outboxedEventWhere,
  storedEvent,
} from "../audit/outbox.ts";
import { actingNow } from "../auth/identity.ts";
import type { Acting } from "../auth/identity.ts";
import {
  readEventContract,
  versionEventContract,
} from "../bindings/bound-workflows.ts";
import {
  workflowResources,
  workflowResourceVersions,
} from "../db/core/schema.ts";
import { retriedBatch } from "../db/d1.ts";
import type { PublishSteps } from "../versions/publish.ts";
import {
  bindingConnectionsSql,
  deletedPayloadsGone,
  unusedKeptDeleted,
} from "./kept-events.ts";
import { requireWorkflowRole } from "./resources.ts";
import { stillBuildsWorkflow } from "./roles.ts";
import { triggersFollowing } from "./trigger-resources.ts";
import {
  buildWorkflowVersion,
  definitionProblems,
  versionOutdated,
  workflowDraftDefinition,
} from "./versions.ts";

// Publishing an independent workflow (GRA-1665): its steps of
// versions/publish.ts's publish (`workflowSteps`); nothing else changes what it
// runs. Its draft is its definition (versions.ts,
// `workflowDraftDefinition`); building it checks it as the profile and the catalog
// do and compiles it once into the version's sealed build
// (versions.ts, `buildWorkflowVersion`); activating a version
// makes it the one the workflow runs: what a start by hand, an agent's,
// an App's binding and its triggers start from then on, for everyone.
//
// Threat model, and how each is closed:
//
// - Two publishes at once: each makes its
//   version live only over the version live when it began, compared and
//   set in the statement that does it; the other is `draft.conflict`.
// - A publisher who loses their role, team or share while it builds: their
//   rights are read again before it goes live (`actingNow`), and the
//   statement that makes it live holds only while they build the workflow
//   (`stillBuildsWorkflow`).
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
//   (bindings/approvals.ts), so going live copies nothing: a version that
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
//   workflow's live version it checked (apps/workflow-bindings.ts). An App
//   with no live version, or archived, holds nothing back: its next
//   publish checks its declaration against the version live then.
// - A batch whose answer was lost, tried again (`retriedBatch`): its event
//   is stored by the try that landed, and found by the one after; every
//   other statement holds only once, so the retry is answered as the
//   publish it is, and so is one found landed after the outbox drained
//   (apps/drafts/object-drafts.ts, `landedLive`), as an App's is.

/**
 * Makes `version` of workflow `id` live for `by`, who builds it, over
 * `basedOn`, the version live when the publish began, audited as
 * `version.published`, recording `made` in the batch
 * (`PublishSteps.activate`): its label, given now the first time it goes
 * live; its triggers' owners told. A version live already is answered
 * its label.
 */
const activate = async (
  env: Env,
  publisher: Acting,
  id: string,
  {
    version,
    basedOn,
    made,
  }: {
    version: number;
    basedOn: number | null;
    made: MadeLive | null;
  }
): Promise<string> => {
  // Building took a while: their role and teams as they are now.
  const by = await actingNow(env, publisher);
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
  const provides = async () =>
    await versionEventContract(env, workflow.id, version);
  // Checked as it was built, and again here: an App bound since.
  const appsDeclare = await requireBoundAppsDeclare(env, workflow.id, provides);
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
          appsDeclare,
          // Only by one who still builds it.
          stillBuildsWorkflow(env, by.userId, workflow.id)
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
    ...(made === null
      ? []
      : [
          madeLiveStatement(env, "workflow", workflow.id, {
            version,
            made,
            live,
          }),
        ]),
    // A personal connection's events kept under its owner's consent to
    // the version live before, no run of which is still under way: that
    // consent is to that version alone (kept-events.ts `consented`).
    // Last, so the batch's last results are the events it deleted.
    ...unusedKeptDeleted(
      db,
      bindingConnectionsSql(
        sql`approval.subject_type = 'workflow' AND approval.subject_id = ${workflow.id} AND approval.status = 'active'`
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
  // version live: an earlier try whose answer was lost landed when its
  // event is found, or, once the outbox drained it, the version is live
  // with this publish's revision (`landedLive`).
  if (
    await landedLive(env, "workflow", workflow.id, {
      version,
      made,
      eventId: event.id,
    })
  ) {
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
  // Their role taken away since it was read: refused as such.
  await requireWorkflowRole(
    env,
    await actingNow(env, by),
    workflow.id,
    "builder"
  );
  // An App bound since whose declaration this version doesn't fit: named.
  await requireBoundAppsDeclare(env, workflow.id, provides);
  throw draftErrors.create("draft.conflict");
};

/**
 * How a workflow's draft is published (versions/publish.ts): its definition
 * (`workflowDraftDefinition`, the starter for a draft never written),
 * checked as the profile and the catalog take it, with a
 * step after its start (`definitionProblems`, `requireSteps`), built as its next version
 * (`buildWorkflowVersion`), made live by `activate`.
 */
export const workflowSteps: PublishSteps = {
  check: async (env, by, id, { draft }) => {
    const { source } = await workflowDraftDefinition(env, id, draft);
    const { problems } = await definitionProblems(env, by, source, id, {
      requireSteps: true,
    });
    return {
      passed: problems.length === 0,
      problems: problems.map(({ pointer, message }) => ({
        at: pointer,
        line: null,
        message,
      })),
    };
  },
  build: async (env, by, id, { draft }) => {
    const workflow = await requireWorkflowRole(env, by, id, "builder");
    const { source } = await workflowDraftDefinition(env, id, draft);
    const built = await buildWorkflowVersion(
      env,
      by,
      workflow,
      source,
      // Before it is stored: a version no App bound to the workflow could
      // follow would never go live, and a version is never deleted.
      async ({ bindings, listens }) => {
        await requireBoundAppsDeclare(
          env,
          workflow.id,
          async () =>
            await readEventContract(
              env,
              workflow.id,
              undefined,
              bindings,
              async () => await Promise.resolve(listens)
            )
        );
      }
    );
    return built.version;
  },
  activate,
  // Stored by an earlier Grasp (versions/versions.ts, `version.outdated`): it
  // no longer runs, and nothing but a new version of the same definition
  // makes it run again.
  outdated: versionOutdated,
};
