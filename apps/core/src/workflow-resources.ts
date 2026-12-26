import { actorOf, createAuditEvent } from "@grasp-os/shared/audit";
import type { AuditEntry } from "@grasp-os/shared/audit";
import {
  businessProcessSchema,
  storedProcessOf,
} from "@grasp-os/shared/business-processes";
import type { BusinessProcess } from "@grasp-os/shared/business-processes";
import { isAdmin, requireBuilder, roleErrors } from "@grasp-os/shared/roles";
import type { MemberRole } from "@grasp-os/shared/subject-members";
import {
  workflowNameSchema,
  workflowNamespace,
  workflowResourceErrors,
  workflowTitleSchema,
} from "@grasp-os/shared/workflow-resources";
import type { WorkflowResource } from "@grasp-os/shared/workflow-resources";
import {
  and,
  eq,
  exists,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  sql,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import {
  auditedBatch,
  outboxed,
  outboxedEventWithDetailWhere,
  outboxedIfChanged,
} from "./audit-outbox.ts";
import { activeMember } from "./auth/auth.ts";
import { actingNow } from "./auth/identity.ts";
import type { Acting } from "./auth/identity.ts";
import {
  workflowResourceLifecycles,
  workflowResourceMembers,
  workflowResourceProcesses,
  workflowResources,
} from "./db/core/schema.ts";
import { inList, isUniqueViolation, notNullFailed } from "./db/d1.ts";
import { insertWhere } from "./db/insert-where.ts";
import { ceilingOf, roleFromMembers, rowsOf } from "./sharing.ts";
import { stillBuildsWorkflow } from "./workflow-roles.ts";
import { quotaLimits } from "./workflows/quotas.ts";

// Independent workflows (platform specification 3, 13.2, 15, 16 and 24):
// each a resource of its own, with its own owner, members and immutable
// versions, never part of an App. This is their registry: who may see,
// publish and share one, and what it is called. What a definition must be
// is workflow-definition-checks.ts', what a published version pins is
// workflow-versions.ts', and deleting one is workflow-deletion.ts'.
// Starting one, App bindings and parameter snapshots build on them.
//
// Threat model, and how each is closed:
//
// - A name answering for two workflows. Names are global to the deployment
//   and aren't reused, deleted workflows' included, until an admin releases a
//   deleted one's name (`releaseWorkflowName`, once nothing names any version
//   of it). Even then no workflow publishes a semantic version an earlier
//   holder of its name published (workflow-versions.ts,
//   `firstFreeVersion`), so a contract key never names two workflows. A
//   builder learns whether a name is held (`workflow.name_taken`), nothing
//   else of it. Refused creations are audited, and each person may create at
//   most the quota limits' `workflowResourcesPerPerson`, deleted ones
//   included, so names can't be hoarded without trace.
// - An App gaining a workflow. Nothing here reads Apps: no column, key or
//   role of an App reaches a workflow, so neither grouping a workflow with
//   an App, nor sharing, nor deleting that App, gives anyone a role in it
//   or removes it. Who has one is its owner, the organization's admins,
//   and whom it is shared with, read from the database on every call, each
//   capped by their organization role (a `user` never builds), as for
//   Apps (app-access.ts). Anyone else gets `workflow.resource_unavailable`,
//   the same as for a workflow that doesn't exist.
// - A role taken away while a call runs. A call reads who asks once, as it
//   begins, so each change of a workflow or its triggers holds the right
//   again in the statement that makes it (workflow-roles.ts,
//   `stillBuildsWorkflow`): whoever was demoted, unshared or removed since
//   changes and records nothing, and is refused as they would be now
//   (`requireStillBuilds`).

/**
 * Moves workflow `id`'s policy generation on, for a batch that changes who
 * may start or follow it: a start admitted under the generation before is
 * refused (workflow-starts.ts).
 */
export const nextGeneration = (
  db: ReturnType<typeof drizzle>,
  id: string,
  landed?: SQL
) =>
  db
    .update(workflowResources)
    .set({ policyGeneration: sql`${workflowResources.policyGeneration} + 1` })
    .where(and(eq(workflowResources.id, id), landed));

/**
 * That the batch's previous statement changed a row, as SQL: for the
 * statement right after a write, which then changes a row only if the
 * write did, so the one after it can ask the same (`outboxedIfChanged`).
 */
export const previousChanged = sql`changes() > 0`;

/** The audit log's target type of a workflow resource. */
export const workflowTargetType = "workflow_resource";

/** A live workflow as the registry reads it. */
export interface LiveWorkflow {
  id: string;
  name: string;
  title: string | null;
  owner: string;
  currentVersion: number | null;
  /** The live version's label (`YY.MM.N`), or null while none is live. */
  liveLabel: string | null;
  createdAt: Date;
}

export const workflowUnavailable = () =>
  workflowResourceErrors.create("workflow.resource_unavailable");

/** What a read of live workflows selects: `LiveWorkflow`'s columns. */
const liveColumns = {
  id: workflowResources.id,
  name: workflowResources.name,
  title: workflowResources.title,
  owner: workflowResources.ownerId,
  currentVersion: workflowResources.currentVersion,
  liveLabel: sql<string | null>`(SELECT live.label
    FROM workflow_resource_versions AS live
    WHERE live.workflow_resource_id = ${workflowResources.id}
      AND live.version = ${workflowResources.currentVersion})`,
  createdAt: workflowResources.createdAt,
};

/**
 * `by`'s role in each of `workflows`, by ID, in one read: builder for the
 * organization's admins; their ceiling for its owner; for whom it is
 * shared with, the highest of the rows that are theirs (their own, their
 * teams'), capped by their ceiling (`roleFromMembers`). A workflow they
 * have no role in has no entry.
 */
const rolesIn = async (
  env: Env,
  by: Acting,
  workflows: readonly Pick<LiveWorkflow, "id" | "owner">[]
): Promise<Map<string, MemberRole>> => {
  const roles = new Map<string, MemberRole>();
  if (isAdmin(by.role)) {
    for (const { id } of workflows) {
      roles.set(id, "builder");
    }
    return roles;
  }
  const shared = workflows.filter(({ owner }) => owner !== by.userId);
  const rows =
    shared.length === 0
      ? []
      : await drizzle(env.DB)
          .select({
            id: workflowResourceMembers.workflowResourceId,
            role: workflowResourceMembers.role,
          })
          .from(workflowResourceMembers)
          .where(
            and(
              inList(
                workflowResourceMembers.workflowResourceId,
                shared.map(({ id }) => id)
              ),
              rowsOf(workflowResourceMembers, by)
            )
          );
  // Grouped once: each workflow then reads only its own rows.
  const rowRoles = new Map<string, MemberRole[]>();
  for (const row of rows) {
    const list = rowRoles.get(row.id) ?? [];
    list.push(row.role);
    rowRoles.set(row.id, list);
  }
  for (const { id, owner } of workflows) {
    const role =
      owner === by.userId
        ? ceilingOf(by)
        : roleFromMembers(by, rowRoles.get(id) ?? []);
    if (role !== undefined) {
      roles.set(id, role);
    }
  }
  return roles;
};

/**
 * `by`'s role in each live workflow of `ids`, by ID (`rolesIn`): what
 * `requireWorkflowRole` reads for one, for a whole listing at once.
 */
export const workflowRoles = async (
  env: Env,
  by: Acting,
  ids: readonly string[]
): Promise<Map<string, MemberRole>> => {
  if (ids.length === 0) {
    return new Map();
  }
  const live = await drizzle(env.DB)
    .select({ id: workflowResources.id, owner: workflowResources.ownerId })
    .from(workflowResources)
    .where(
      and(
        inList(workflowResources.id, [...new Set(ids)]),
        isNull(workflowResources.deletedAt)
      )
    );
  return await rolesIn(env, by, live);
};

/** `by`'s role in `workflow` (`rolesIn`), undefined when they have none. */
export const workflowRoleIn = async (
  env: Env,
  by: Acting,
  workflow: Pick<LiveWorkflow, "id" | "owner">
): Promise<MemberRole | undefined> => {
  const roles = await rolesIn(env, by, [workflow]);
  return roles.get(workflow.id);
};

/**
 * A live workflow as its draft's object follows it (draft-store.ts
 * `Live`): what moves its draft's generation, and the draft revision its
 * live version was published from.
 */
type DraftFollowed = Pick<
  typeof workflowResources.$inferSelect,
  | "draftGeneration"
  | "draftFromRevision"
  | "draftMadeLiveBy"
  | "policyGeneration"
>;

/** The live workflow `id`, or undefined. */
export const liveWorkflow = async (
  env: Env,
  id: unknown
): Promise<(LiveWorkflow & DraftFollowed) | undefined> => {
  if (typeof id !== "string" || id.length === 0 || id.length > 128) {
    return undefined;
  }
  const row = await drizzle(env.DB)
    .select({
      ...liveColumns,
      policyGeneration: workflowResources.policyGeneration,
      draftGeneration: workflowResources.draftGeneration,
      draftFromRevision: workflowResources.draftFromRevision,
      draftMadeLiveBy: workflowResources.draftMadeLiveBy,
    })
    .from(workflowResources)
    .where(
      and(eq(workflowResources.id, id), isNull(workflowResources.deletedAt))
    )
    .get();
  return row;
};

/**
 * The live workflow `id` and `by`'s role in it, which must be `needed` or
 * more: a workflow they have no role in is `workflow.resource_unavailable`,
 * as one that doesn't exist; too low a role is `role.forbidden`. Whom it
 * is shared with is read now; `by`'s role and teams are their identity as
 * read for this call, so a write it lets in holds the right itself
 * (`stillBuildsWorkflow`).
 */
export const requireWorkflowRole = async (
  env: Env,
  by: Acting,
  id: unknown,
  needed: MemberRole
): Promise<LiveWorkflow & DraftFollowed & { role: MemberRole }> => {
  const workflow = await liveWorkflow(env, id);
  const role =
    workflow === undefined
      ? undefined
      : await workflowRoleIn(env, by, workflow);
  if (workflow === undefined || role === undefined) {
    throw workflowUnavailable();
  }
  if (needed === "builder" && role !== "builder") {
    throw roleErrors.create("role.forbidden");
  }
  return { ...workflow, role };
};

/**
 * After a builder's write to workflow `id` changed nothing: refuses `by`
 * as any call of theirs is refused now, if that was because they no
 * longer build it (`stillBuildsWorkflow`) or it is gone.
 */
export const requireStillBuilds = async (
  env: Env,
  by: Acting,
  id: string
): Promise<void> => {
  await requireWorkflowRole(env, await actingNow(env, by), id, "builder");
};

const resourceOf = (
  workflow: LiveWorkflow,
  role: MemberRole,
  { process, paused }: { process: BusinessProcess | null; paused: boolean }
): WorkflowResource => ({
  id: workflow.id,
  namespace: workflowNamespace,
  name: workflow.name,
  title: workflow.title,
  owner: workflow.owner,
  currentVersion: workflow.currentVersion,
  liveLabel: workflow.liveLabel,
  role,
  process,
  paused,
  createdAt: workflow.createdAt.toISOString(),
});

/** Which of `workflows` are paused (workflow-pause.ts), in one read. */
const pausedAmong = async (
  env: Env,
  workflows: readonly string[]
): Promise<Set<string>> => {
  if (workflows.length === 0) {
    return new Set();
  }
  const rows = await drizzle(env.DB)
    .select({ id: workflowResourceLifecycles.workflowResourceId })
    .from(workflowResourceLifecycles)
    .where(
      and(
        inList(workflowResourceLifecycles.workflowResourceId, workflows),
        isNotNull(workflowResourceLifecycles.pausedAt)
      )
    );
  return new Set(rows.map(({ id }) => id));
};

/**
 * The business process each of `workflows` serves, by ID, in one read: a
 * workflow none was set for has no entry.
 */
const processesOf = async (
  env: Env,
  workflows: readonly string[]
): Promise<Map<string, BusinessProcess>> => {
  if (workflows.length === 0) {
    return new Map();
  }
  const rows = await drizzle(env.DB)
    .select({
      id: workflowResourceProcesses.workflowResourceId,
      process: workflowResourceProcesses.process,
    })
    .from(workflowResourceProcesses)
    .where(inList(workflowResourceProcesses.workflowResourceId, workflows));
  return new Map(
    rows.flatMap(({ id, process }) => {
      const stored = storedProcessOf(process);
      return stored === null ? [] : [[id, stored] as const];
    })
  );
};

/** The business process workflow `id` serves; null for none. */
const processOf = async (
  env: Env,
  id: string
): Promise<BusinessProcess | null> => {
  const processes = await processesOf(env, [id]);
  return processes.get(id) ?? null;
};

export const workflowEntry = (
  by: Acting,
  action: string,
  id: string,
  detail: AuditEntry["detail"] = {}
): AuditEntry => ({
  actor: by.actor ?? actorOf(by),
  action,
  target: { type: workflowTargetType, id },
  detail,
});

/**
 * A title as given (`workflowTitleSchema`): null or only white space is no
 * title; anything else that isn't one is `workflow.resource_invalid`.
 */
const titleOf = (input: unknown): string | null =>
  input === null || (typeof input === "string" && input.trim() === "")
    ? null
    : workflowResourceErrors.parse(
        "workflow.resource_invalid",
        workflowTitleSchema,
        input
      );

/**
 * Creates a workflow named `name`, owned by `by`, who must build: its ID
 * random, audited with its row; `title` is the name people
 * see, if one is given. A name any workflow has had is
 * `workflow.name_taken`; a person who has created as many as the quota
 * limits allow, deleted ones included, gets `workflow.resource_limit`. Both
 * refusals are audited.
 */
export const createWorkflowResource = async (
  env: Env,
  by: Acting,
  name: unknown,
  title?: unknown,
  /** Admits the write, right before it commits: throws to create nothing. */
  admit?: () => Promise<void>,
  /** Its ID, where one was kept for it before (chat-binding.ts `parts`). */
  id: string = crypto.randomUUID()
): Promise<WorkflowResource> => {
  requireBuilder(by);
  const parsed = workflowResourceErrors.parse(
    "workflow.resource_invalid",
    workflowNameSchema,
    name
  );
  const given = title === undefined ? null : titleOf(title);
  const cap = quotaLimits(env).workflowResourcesPerPerson;
  const createdAt = new Date();
  const db = drizzle(env.DB);
  const refuse = async (
    reason: "workflow.name_taken" | "workflow.resource_limit"
  ): Promise<never> => {
    await auditedBatch(env, db, [
      outboxed(db, {
        actor: by.actor ?? actorOf(by),
        action: "workflow.create_refused",
        detail: { name: parsed, reason },
      }),
    ]);
    throw workflowResourceErrors.create(reason);
  };
  await admit?.();
  try {
    await auditedBatch(env, db, [
      db.insert(workflowResources).values({
        // Only while `by` still builds and is under the cap, both read in
        // this statement: otherwise NULL, which fails the batch.
        id: sql`(SELECT ${id} WHERE (SELECT COUNT(*) FROM workflow_resources
          WHERE owner_id = ${by.userId}) < ${cap}
            AND ${activeMember(env, by.userId, ["builder", "admin"])})`,
        name: parsed,
        title: given,
        ownerId: by.userId,
        createdAt,
      }),
      outboxed(
        db,
        workflowEntry(by, "workflow.created", id, {
          name: parsed,
          ...(given === null ? {} : { title: given }),
        })
      ),
    ]);
  } catch (error) {
    if (notNullFailed(error, "workflow_resources.id")) {
      requireBuilder(await actingNow(env, by));
      return await refuse("workflow.resource_limit");
    }
    if (isUniqueViolation(error)) {
      return await refuse("workflow.name_taken");
    }
    throw error;
  }
  return resourceOf(
    {
      id,
      name: parsed,
      title: given,
      owner: by.userId,
      currentVersion: null,
      liveLabel: null,
      createdAt,
    },
    ceilingOf(by),
    { process: null, paused: false }
  );
};

/** Workflow `id`, for anyone with a role in it. */
export const getWorkflowResource = async (
  env: Env,
  by: Acting,
  id: unknown
): Promise<WorkflowResource> => {
  const workflow = await requireWorkflowRole(env, by, id, "user");
  const [process, paused] = await Promise.all([
    processOf(env, workflow.id),
    pausedAmong(env, [workflow.id]),
  ]);
  return resourceOf(workflow, workflow.role, {
    process,
    paused: paused.has(workflow.id),
  });
};

/**
 * Sets the name people see for workflow `id` to `input`
 * (`workflowTitleSchema`), or clears it with null or an empty one, for its
 * builders, as its business process is set: it names nobody and grants
 * nothing, and `name`, which everything references, stays. The change and
 * its audit event are one batch, the event stored first, while the title
 * before is there to read; setting what is set changes and records
 * nothing. The event has the title
 * and the one before, as the business
 * process's has: everyone with a role reads a title in place of the name,
 * and two workflows may share one, so what it was called when is on
 * record.
 */
export const setWorkflowTitle = async (
  env: Env,
  by: Acting,
  id: unknown,
  input: unknown
): Promise<WorkflowResource> => {
  const workflow = await requireWorkflowRole(env, by, id, "builder");
  const title = titleOf(input);
  const changes = and(
    eq(workflowResources.id, workflow.id),
    isNull(workflowResources.deletedAt),
    sql`${workflowResources.title} IS NOT ${title}`,
    stillBuildsWorkflow(env, by.userId, workflow.id)
  );
  const db = drizzle(env.DB);
  const [, written] = await auditedBatch(env, db, [
    outboxedEventWithDetailWhere(
      db,
      createAuditEvent(
        workflowEntry(by, "workflow.title_set", workflow.id, { title }),
        "core"
      ),
      {
        previousTitle: sql`(SELECT ${workflowResources.title}
          FROM ${workflowResources} WHERE ${workflowResources.id} = ${workflow.id})`,
      },
      exists(
        db
          .select({ id: workflowResources.id })
          .from(workflowResources)
          .where(changes)
      )
    ),
    db.update(workflowResources).set({ title }).where(changes),
  ]);
  if (written.meta.changes === 0) {
    await requireStillBuilds(env, by, workflow.id);
  }
  return await getWorkflowResource(env, by, workflow.id);
};

/**
 * Sets the business process workflow `id` serves to `input`
 * (`businessProcessSchema`), or clears it with null, for its builders. The
 * change and its audit event are one batch, as a title's are
 * (`setWorkflowTitle`); setting what is set changes and records nothing.
 */
export const setWorkflowProcess = async (
  env: Env,
  by: Acting,
  id: unknown,
  input: unknown
): Promise<WorkflowResource> => {
  const workflow = await requireWorkflowRole(env, by, id, "builder");
  const process = workflowResourceErrors.parse(
    "workflow.resource_invalid",
    businessProcessSchema.nullable(),
    input
  );
  const processes = workflowResourceProcesses;
  const before = sql`(SELECT ${processes.process} FROM ${processes}
    WHERE ${processes.workflowResourceId} = ${workflow.id})`;
  const changes = sql`${before} IS NOT ${process} AND EXISTS (
    SELECT 1 FROM ${workflowResources}
    WHERE ${workflowResources.id} = ${workflow.id}
      AND ${workflowResources.deletedAt} IS NULL)
    AND ${stillBuildsWorkflow(env, by.userId, workflow.id)}`;
  const set = { setBy: by.userId, setAt: new Date() };
  const db = drizzle(env.DB);
  const [, written] = await auditedBatch(env, db, [
    outboxedEventWithDetailWhere(
      db,
      createAuditEvent(
        workflowEntry(by, "workflow.process_set", workflow.id, { process }),
        "core"
      ),
      { previousProcess: before },
      changes
    ),
    process === null
      ? db
          .delete(processes)
          .where(and(eq(processes.workflowResourceId, workflow.id), changes))
      : insertWhere(
          db,
          processes,
          { workflowResourceId: workflow.id, ...set, process },
          changes
        ).onConflictDoUpdate({
          target: processes.workflowResourceId,
          set: { ...set, process },
        }),
  ]);
  if (written.meta.changes === 0) {
    await requireStillBuilds(env, by, workflow.id);
  }
  return await getWorkflowResource(env, by, workflow.id);
};

/** The live workflows `by` has a role in, by name. */
export const listWorkflowResources = async (
  env: Env,
  by: Acting
): Promise<WorkflowResource[]> => {
  const db = drizzle(env.DB);
  // An admin's every workflow. Anyone else's: those they own, by owner
  // (`workflow_resources_owner_idx`), and those shared with them, found
  // from their own member rows (`workflow_resource_members_member_idx`),
  // not checked workflow by workflow, so the list reads theirs, never
  // every workflow. Their role in each is still `rolesIn`'s to decide.
  const theirs = isAdmin(by.role)
    ? undefined
    : or(
        eq(workflowResources.ownerId, by.userId),
        inArray(
          workflowResources.id,
          db
            .select({ id: workflowResourceMembers.workflowResourceId })
            .from(workflowResourceMembers)
            .where(rowsOf(workflowResourceMembers, by))
        )
      );
  // By name, sorted here rather than by SQLite: an order it could read
  // from the name index tempts it to walk every workflow in that order
  // and check each, once it has statistics. A name is lowercase letters,
  // digits and dashes, unique among live workflows, so this is SQLite's
  // own order.
  const found = await db
    .select(liveColumns)
    .from(workflowResources)
    .where(and(isNull(workflowResources.deletedAt), theirs));
  const rows = found.toSorted((one, other) => {
    if (one.name === other.name) {
      return 0;
    }
    return one.name < other.name ? -1 : 1;
  });
  const ids = rows.map(({ id }) => id);
  const [roles, processes, paused] = await Promise.all([
    rolesIn(env, by, rows),
    processesOf(env, ids),
    pausedAmong(env, ids),
  ]);
  return rows.flatMap((row) => {
    const role = roles.get(row.id);
    return role === undefined
      ? []
      : [
          resourceOf(row, role, {
            process: processes.get(row.id) ?? null,
            paused: paused.has(row.id),
          }),
        ];
  });
};

/**
 * Whether workflow `id`'s owner lets people ask Stephen to start it in a
 * chat app (`workflow_resources.askable`), for anyone with a role in it.
 */
export const workflowAskable = async (
  env: Env,
  by: Acting,
  id: unknown
): Promise<boolean> => {
  const workflow = await requireWorkflowRole(env, by, id, "user");
  const [row] = await drizzle(env.DB)
    .select({ askable: workflowResources.askable })
    .from(workflowResources)
    .where(eq(workflowResources.id, workflow.id));
  return row?.askable === true;
};

/**
 * Lets people ask Stephen to start workflow `id` in a chat app, or stops
 * that, for `by`, who must own it: whom he may offer it to is whoever
 * could start it themselves (channels/workflow-offers.ts).
 * A change is audited; setting what it is already records nothing.
 */
export const setWorkflowAskable = async (
  env: Env,
  by: Acting,
  id: unknown,
  askable: unknown
): Promise<void> => {
  const requireOwner = async (person: Acting): Promise<LiveWorkflow> => {
    const owned = await requireWorkflowRole(env, person, id, "user");
    if (owned.owner !== person.userId) {
      throw roleErrors.create("role.forbidden");
    }
    return owned;
  };
  const workflow = await requireOwner(by);
  const allowed = workflowResourceErrors.parse(
    "workflow.resource_invalid",
    z.boolean(),
    askable
  );
  const db = drizzle(env.DB);
  const [written] = await auditedBatch(env, db, [
    db
      .update(workflowResources)
      .set({ askable: allowed })
      .where(
        and(
          eq(workflowResources.id, workflow.id),
          isNull(workflowResources.deletedAt),
          ne(workflowResources.askable, allowed),
          // Who owns it never changes: its owner may, while they may act.
          activeMember(env, by.userId)
        )
      ),
    outboxedIfChanged(
      db,
      workflowEntry(by, "workflow.askable_changed", workflow.id, {
        askable: allowed,
      })
    ),
  ]);
  if (written.meta.changes === 0) {
    await requireOwner(await actingNow(env, by));
  }
};
