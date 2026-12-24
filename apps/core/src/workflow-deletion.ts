import {
  actorOf,
  auditDetailMaxKeys,
  createAuditEvent,
} from "@grasp-os/shared/audit";
import { errorFields, log } from "@grasp-os/shared/log";
import { isAdmin, roleErrors } from "@grasp-os/shared/roles";
import {
  workflowNameSchema,
  workflowResourceErrors,
} from "@grasp-os/shared/workflow-resources";
import type { WorkflowBinders } from "@grasp-os/shared/workflow-resources";
import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import {
  auditedBatch,
  outboxed,
  outboxedEventWithDetailWhere,
  outboxedIfChanged,
  storedEvent,
} from "./audit-outbox.ts";
import type { Acting } from "./auth/identity.ts";
import {
  triggerResources,
  workflowResources,
  workflowState,
  workflowStateWrites,
} from "./db/core/schema.ts";
import { eraseDraft } from "./draft-erasures.ts";
import { stillAdmin, stillAdminSql } from "./organization-admin.ts";
import { triggersDeleted } from "./triggers-deleted.ts";
import {
  requireStillBuilds,
  requireWorkflowRole,
  workflowEntry,
  workflowTargetType,
} from "./workflow-resources.ts";
import { stillBuildsWorkflow } from "./workflow-roles.ts";

// Deleting an independent workflow (workflow-resources.ts), and releasing a
// deleted one's name for another to take.
//
// Threat model, and how each is closed:
//
// - Deleting a workflow something runs. Deletion is refused while a
//   trigger or an App binding may start it, or a run of it is live
//   (`workflow.resource_bound`), checked in the statement that marks it
//   deleted. A refusal whose hold is gone by the time it is read tries
//   that statement once more, then answers `workflow.resource_busy`: never
//   bound by nothing, and never deleted past the guard. The refusal and
//   its event name what holds it. A deleted workflow
//   keeps its row and versions, for the audit log and recovery, and is
//   never served again; a share racing the deletion writes nothing.
// - A released name still meaning the old workflow. An admin releases one
//   only once nothing names any version of it (`releaseWorkflowName`), and
//   its versions' numbers are never published again under the name
//   (workflow-versions.ts, `firstFreeVersion`).

/**
 * `counts` and as many of `groups` as fit beside them in one audit event's
 * detail (`auditDetailMaxKeys` fields in all), each group's fields named
 * with its place in its list (`trigger3`, `appBinding2` and `app2`),
 * earlier lists first. The counts always say how many there are.
 */
const namedWithin = (
  counts: Record<string, string | number>,
  lists: readonly Record<string, string>[][]
): Record<string, string | number> => {
  let room = auditDetailMaxKeys - Object.keys(counts).length;
  const named: Record<string, string> = {};
  for (const list of lists) {
    for (const [index, group] of list.entries()) {
      const fields = Object.entries(group);
      if (fields.length > room) {
        return { ...counts, ...named };
      }
      for (const [field, value] of fields) {
        named[`${field}${index + 1}`] = value;
      }
      room -= fields.length;
    }
  }
  return { ...counts, ...named };
};

/**
 * The triggers that may start `id`, as SQL rows of their IDs: live,
 * enabled, starting `id`, and holding an active
 * `start` grant on it. A trigger that can't start it pins nothing.
 */
const pinningTriggersSql = (id: string) => sql`SELECT trigger.id AS id
    FROM trigger_resources AS trigger
    WHERE trigger.workflow_resource_id = ${id} AND trigger.deleted_at IS NULL
      AND trigger.enabled = 1
      AND EXISTS (SELECT 1 FROM permissions AS allowed
        WHERE allowed.subject_type = 'trigger' AND allowed.subject_id = trigger.id
          AND allowed.object_type = 'workflow' AND allowed.object_id = ${id}
          AND allowed.status = 'active'
          AND EXISTS (SELECT 1 FROM json_each(allowed.actions) WHERE value = 'start'))`;

/**
 * The App bindings that may start a version of `id`, as SQL rows of each
 * binding's ID and its App's: active, their App holding an active `start`
 * grant on it. A binding grants nothing, so one whose App can't start it
 * pins nothing: no builder of some App keeps a workflow from being deleted
 * by binding it.
 */
const pinningAppsSql = (id: string) => sql`SELECT pinned.id AS id,
      pinned.app_id AS app
    FROM app_workflow_bindings AS pinned
    WHERE pinned.workflow_resource_id = ${id} AND pinned.status = 'active'
      AND EXISTS (SELECT 1 FROM permissions AS allowed
        WHERE allowed.subject_type = 'app' AND allowed.subject_id = pinned.app_id
          AND allowed.object_type = 'workflow' AND allowed.object_id = ${id}
          AND allowed.status = 'active'
          AND EXISTS (SELECT 1 FROM json_each(allowed.actions) WHERE value = 'start'))`;

/**
 * How many runs of `id` haven't ended, as SQL: a run admitted is
 * `starting` until the engine's first word of it (workflows/
 * resource-runs.ts), so it counts from its receipt's statement on.
 */
const liveRunsSql = (id: string) => sql`(SELECT COUNT(*)
    FROM workflow_resource_runs AS run
    WHERE run.workflow_resource_id = ${id}
      AND run.status IN ('starting', 'running', 'paused'))`;

/**
 * That something still pins a version of `id`, as SQL: a trigger that may
 * start it, an active App binding whose App may start it, or a run of it that
 * hasn't ended: its builders terminate one (workflows/resource-runs.ts) to
 * delete it sooner. An App binding removed pins nothing: an App that needs it
 * again binds it again.
 */
const boundSql = (id: string) => sql`(EXISTS (${pinningTriggersSql(id)})
  OR EXISTS (${pinningAppsSql(id)})
  OR ${liveRunsSql(id)} > 0)`;

/**
 * Deletes workflow `id` in one statement that requires no trigger, App
 * binding or live run to hold it: whether it was deleted. Its triggers that
 * were left (disabled, or whose start no admin granted) go with it in the
 * same batch, as a trigger goes (triggers-deleted.ts), counted in its one
 * audit event.
 */
const deletedOnce = async (
  env: Env,
  by: Acting,
  id: string
): Promise<boolean> => {
  const db = drizzle(env.DB);
  const now = new Date();
  const event = createAuditEvent(
    workflowEntry(by, "workflow.deleted", id),
    "core"
  );
  const triggers = triggersDeleted(
    db,
    by,
    and(eq(triggerResources.workflowResourceId, id), storedEvent(event.id)) ??
      sql`0`
  );
  const [deleted] = await auditedBatch(env, db, [
    db
      .update(workflowResources)
      .set({
        deletedAt: now,
        policyGeneration: sql`${workflowResources.policyGeneration} + 1`,
      })
      .where(
        and(
          eq(workflowResources.id, id),
          isNull(workflowResources.deletedAt),
          sql`NOT ${boundSql(id)}`,
          stillBuildsWorkflow(env, by.userId, id)
        )
      )
      .returning({ id: workflowResources.id }),
    outboxedEventWithDetailWhere(
      db,
      event,
      {
        triggers: sql`(SELECT COUNT(*) FROM ${triggerResources}
          WHERE ${triggerResources.workflowResourceId} = ${id}
            AND ${triggerResources.deletedAt} IS NULL)`,
      },
      sql`changes() > 0`
    ),
    triggers.deleted,
    ...triggers.revoked,
    // Its draft is its object's, erased once this lands (`eraseDraft`).
    // What it kept between its runs (workflow-state.ts): no run of it
    // reads or writes it again.
    db.delete(workflowState).where(
      sql`${workflowState.workflowResourceId} IN (SELECT id
        FROM workflow_resources WHERE id = ${id} AND deleted_at IS NOT NULL)`
    ),
    db.delete(workflowStateWrites).where(
      sql`${workflowStateWrites.workflowResourceId} IN (SELECT id
        FROM workflow_resources WHERE id = ${id} AND deleted_at IS NOT NULL)`
    ),
  ]);
  if (deleted.length === 0) {
    return false;
  }
  // Its draft, which can hold a sensitive default, erased; the clock's
  // when this fails (draft-erasures.ts).
  try {
    await eraseDraft(env, "workflow", id);
  } catch (error) {
    log.warn("draft.unerased", {
      kind: "workflow",
      id,
      ...errorFields(error),
    });
  }
  return true;
};

/** What keeps workflow `id` from being deleted (`boundSql`), as read now. */
interface Blockers {
  triggers: string[];
  appBindings: { id: string; app: string }[];
  liveRuns: number;
}

/** What holds workflow `id` now: each kind `boundSql` refuses a deletion for. */
const blockersOf = async (env: Env, id: string): Promise<Blockers> => {
  const db = drizzle(env.DB);
  const triggerRows = await db.all<{ id: string }>(
    sql`${pinningTriggersSql(id)} ORDER BY trigger.id`
  );
  const appBindings = await db.all<{ id: string; app: string }>(
    sql`${pinningAppsSql(id)} ORDER BY pinned.app_id, pinned.id`
  );
  const [live] = await db.all<{ count: number }>(
    sql`SELECT ${liveRunsSql(id)} AS count`
  );
  return {
    triggers: triggerRows.map(({ id: trigger }) => trigger),
    appBindings,
    liveRuns: live?.count ?? 0,
  };
};

/**
 * Audits and throws the refusal of `by`'s deletion of workflow `id`:
 * `workflow.resource_bound` with what holds it (`blockers`) when something
 * does; else
 * `workflow.resource_busy`, the guard having refused it for something gone
 * by the time it was read, twice.
 */
const refuseDeletion = async (
  env: Env,
  by: Acting,
  id: string,
  { triggers, appBindings, liveRuns }: Blockers,
  blocked: boolean
): Promise<never> => {
  const reason = blocked ? "workflow.resource_bound" : "workflow.resource_busy";
  const db = drizzle(env.DB);
  await auditedBatch(env, db, [
    outboxed(
      db,
      workflowEntry(
        by,
        "workflow.delete_refused",
        id,
        namedWithin(
          {
            reason,
            triggers: triggers.length,
            appBindings: appBindings.length,
            liveRuns,
          },
          [
            triggers.map((trigger) => ({ trigger })),
            appBindings.map(({ id: appBinding, app }) => ({ appBinding, app })),
          ]
        )
      )
    ),
  ]);
  if (!blocked) {
    throw workflowResourceErrors.create("workflow.resource_busy");
  }
  throw workflowResourceErrors.create("workflow.resource_bound", {
    // A workflow's builders manage every trigger that starts it
    // (trigger-resources.ts), and only they delete it: they see them all.
    triggers: { ids: triggers, hidden: 0 },
    // And remove any App binding to it (app-workflow-bindings.ts): they
    // see them all, with their Apps.
    appBindings,
    liveRuns,
  } satisfies WorkflowBinders);
};

/**
 * Deletes workflow `id` for `by`, who must build it, in one statement
 * that lands only while they still build it and nothing holds it
 * (`deletedOnce`): no trigger able to start it, no App binding able to
 * start it, and no run of it still live. Otherwise
 * `workflow.resource_bound`, audited with what holds it, and answered with
 * its triggers, App bindings and live runs (`WorkflowBinders`). A refusal
 * that finds nothing holding it (the hold gone in between) tries the
 * statement once more, then answers `workflow.resource_busy`, audited the
 * same. Its row and versions stay, never served again.
 */
export const deleteWorkflowResource = async (
  env: Env,
  by: Acting,
  id: unknown
): Promise<void> => {
  const workflow = await requireWorkflowRole(env, by, id, "builder");
  // A refusal that finds nothing binding it lost a race with whatever
  // stopped binding it in between: tried once more, then answered as
  // busy rather than as bound by nothing.
  for (const last of [false, true]) {
    // oxlint-disable-next-line no-await-in-loop -- the retry follows the attempt
    if (await deletedOnce(env, by, workflow.id)) {
      return;
    }
    // oxlint-disable-next-line no-await-in-loop -- as above
    await requireStillBuilds(env, by, workflow.id);
    // oxlint-disable-next-line no-await-in-loop -- as above
    const blockers = await blockersOf(env, workflow.id);
    const blocked =
      blockers.triggers.length > 0 ||
      blockers.appBindings.length > 0 ||
      blockers.liveRuns > 0;
    if (blocked || last) {
      // oxlint-disable-next-line no-await-in-loop -- refused once, then thrown
      await refuseDeletion(env, by, workflow.id, blockers, blocked);
    }
  }
  // Never reached (the last try refuses whatever it finds), and never a
  // success if it were: a deletion only succeeds by its statement.
  throw workflowResourceErrors.create("workflow.resource_busy");
};

/**
 * What still names a version of workflow `id`, by kind, as SQL counts: any
 * live trigger that starts it, any active App binding to it whatever its
 * grants, and its runs that haven't ended. Stricter than what keeps it from
 * being deleted (`boundSql`): releasing its name is about who answers its
 * name, not who may start it.
 */
const namedBySql = (id: string) => sql`SELECT
    (SELECT COUNT(*) FROM trigger_resources AS trigger
      WHERE trigger.workflow_resource_id = ${id}
        AND trigger.deleted_at IS NULL) AS triggers,
    (SELECT COUNT(*) FROM app_workflow_bindings AS pinned
      WHERE pinned.workflow_resource_id = ${id}
        AND pinned.status = 'active') AS app_bindings,
    ${liveRunsSql(id)} AS live_runs`;

/**
 * How many times a release is tried in all when each miss finds nothing
 * pinning the workflow any more (a pin removed in between): after that,
 * it is refused.
 */
const releaseTries = 3;

/** The most of a refused name an audit event keeps. */
const workflowNameMaxShown = 128;

/** What `namedBySql` counts, as a row. */
const namedBySchema = z.object({
  triggers: z.number(),
  app_bindings: z.number(),
  live_runs: z.number(),
});

/**
 * Releases `name`, the name of a deleted workflow, for `by`, an admin of
 * the organization, so a new workflow may take it (GRA-562). Refused, and audited, while anything still names a version of
 * that workflow (`namedBySql`: `workflow.name_pinned`, with what does,
 * counted), and for a name no deleted workflow holds, a live one's
 * included (`workflow.name_unreleasable`, the same for both). A name
 * released already and taken by nobody since is released: that changes
 * and records nothing.
 *
 * The old workflow keeps its row, its versions and its name in them: only the
 * unique index skips it (migration 0107). A workflow may not publish a semantic
 * version a released workflow of its name published (`firstFreeVersion`), so
 * `workspace/<name>/<semver>` never names two workflows.
 */
export const releaseWorkflowName = async (
  env: Env,
  by: Acting,
  name: unknown
): Promise<void> => {
  const db = drizzle(env.DB);
  const shown =
    typeof name === "string" ? name.slice(0, workflowNameMaxShown) : null;
  // Every refusal is audited, under the workflow that holds the name when
  // one does.
  const refuse = async (
    reason: string,
    error: Error,
    holder?: string,
    detail: Record<string, number> = {}
  ): Promise<never> => {
    await auditedBatch(env, db, [
      outboxed(db, {
        actor: by.actor ?? actorOf(by),
        action: "workflow.name_release_refused",
        ...(holder === undefined
          ? {}
          : { target: { type: workflowTargetType, id: holder } }),
        detail: { name: shown, reason, ...detail },
      }),
    ]);
    throw error;
  };
  const forbidden = async (): Promise<never> =>
    await refuse("role.forbidden", roleErrors.create("role.forbidden"));
  if (!isAdmin(by.role)) {
    return await forbidden();
  }
  const unreleasable = async (holder?: string): Promise<never> =>
    await refuse(
      "workflow.name_unreleasable",
      workflowResourceErrors.create("workflow.name_unreleasable"),
      holder
    );
  const parsed = workflowNameSchema.safeParse(name);
  if (!parsed.success) {
    return await unreleasable();
  }
  const holder = await db
    .select({
      id: workflowResources.id,
      deletedAt: workflowResources.deletedAt,
    })
    .from(workflowResources)
    .where(
      and(
        eq(workflowResources.name, parsed.data),
        isNull(workflowResources.nameReleasedAt)
      )
    )
    .get();
  if (holder === undefined) {
    const released = await db
      .select({ id: workflowResources.id })
      .from(workflowResources)
      .where(
        and(
          eq(workflowResources.name, parsed.data),
          isNotNull(workflowResources.nameReleasedAt)
        )
      )
      .get();
    if (released !== undefined) {
      // Released already, and nobody took it since.
      return;
    }
    return await unreleasable();
  }
  if (holder.deletedAt === null) {
    return await unreleasable(holder.id);
  }
  // The release lands in one statement, only while nothing names the
  // workflow. One that lands nothing is asked why: released meanwhile by
  // another admin (a release), no longer an admin (refused), a pin that
  // went in between (tried again, a few times, then `workflow.name_busy`),
  // or a pin (refused).
  for (let tries = 1; ; tries += 1) {
    // oxlint-disable-next-line no-await-in-loop -- tried again only after a miss
    const [released] = await auditedBatch(env, db, [
      db
        .update(workflowResources)
        .set({ nameReleasedAt: new Date(), nameReleasedBy: by.userId })
        .where(
          and(
            eq(workflowResources.id, holder.id),
            isNotNull(workflowResources.deletedAt),
            isNull(workflowResources.nameReleasedAt),
            // Read as the release lands: a pin made since the check above
            // keeps the name.
            sql`(SELECT triggers + app_bindings + live_runs
              FROM (${namedBySql(holder.id)})) = 0`,
            stillAdminSql(env, by)
          )
        )
        .returning({ id: workflowResources.id }),
      outboxedIfChanged(
        db,
        workflowEntry(by, "workflow.name.released", holder.id, {
          name: parsed.data,
        })
      ),
    ]);
    if (released.length > 0) {
      return;
    }
    // oxlint-disable-next-line no-await-in-loop -- see above
    if (!(await stillAdmin(env, by.userId))) {
      // oxlint-disable-next-line no-await-in-loop -- refused, the loop ends
      return await forbidden();
    }
    // oxlint-disable-next-line no-await-in-loop -- see above
    const now = await db
      .select({ releasedAt: workflowResources.nameReleasedAt })
      .from(workflowResources)
      .where(eq(workflowResources.id, holder.id))
      .get();
    if (now?.releasedAt !== null && now?.releasedAt !== undefined) {
      return;
    }
    // oxlint-disable-next-line no-await-in-loop -- see above
    const counts = namedBySchema.parse(await db.get(namedBySql(holder.id)));
    const pinned = {
      triggers: counts.triggers,
      appBindings: counts.app_bindings,
      liveRuns: counts.live_runs,
    };
    if (Object.values(pinned).some((count) => count > 0)) {
      // oxlint-disable-next-line no-await-in-loop -- refused, the loop ends
      return await refuse(
        "workflow.name_pinned",
        workflowResourceErrors.create("workflow.name_pinned", pinned),
        holder.id,
        pinned
      );
    }
    if (tries >= releaseTries) {
      // oxlint-disable-next-line no-await-in-loop -- refused, the loop ends
      return await refuse(
        "workflow.name_busy",
        workflowResourceErrors.create("workflow.name_busy"),
        holder.id
      );
    }
  }
};
