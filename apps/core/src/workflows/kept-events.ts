import { errorFields, log } from "@grasp-os/shared/log";
import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";

import {
  eventWaitRefusals,
  eventWaits,
  keptEventKeys,
  keptEventTakes,
  keptEvents,
  permissions,
  stoppedConnections,
  workflowBindingApprovals,
} from "../db/core/schema.ts";
import { workspace } from "../durable-objects.ts";
import { personalWorkspaceId } from "../personal-workspace.ts";

// What a connection's kept events are for (event-waits.ts), and deleting
// the personal connections' ones that lost their use, with their
// payloads in their owners' Workspace objects: by the act that ended
// their use, in its own batch (an approval revoked or replaced:
// workflow-bindings.ts; a grant revoked: permissions.ts), which reach
// here without the routing and its imports.

/** What a connection's origin starts with (event-waits.ts `connectionOriginOf`). */
export const connectionPrefix = "connection:";

/**
 * The most kept events one statement deletes, with their keys (each at
 * most 256) and takes: within what one D1 statement does. An act that
 * ends a use deletes that many at most in its own batch, and the sweep
 * that many a batch (event-waits.ts `sweepEventWaits`).
 */
export const keptPerStatement = 100;

/** That a take's hold is over, its holder done with it or cut off: SQL on `kept_event_takes`. */
export const holdOverSql = (now: number): SQL =>
  sql`(${keptEventTakes.heldUntil} IS NULL OR ${keptEventTakes.heldUntil} <= ${now})`;

/**
 * That a take is open: nobody holds it, and it was never sent to its run
 * (`sent_at`) nor handed, so its run can't have its event and another
 * event's hand-off may delete it (event-waits.ts `takes`), as SQL on
 * `kept_event_takes`.
 */
export const openSql = (now: number): SQL =>
  sql`(${keptEventTakes.handedAt} IS NULL AND ${keptEventTakes.sentAt} IS NULL
    AND ${holdOverSql(now)})`;

/**
 * That a take goes with its kept event: nobody holds it, it wasn't
 * handed, and its wait is gone, as SQL on `kept_event_takes`. Any other
 * stays (a hand-off may be handing it, its wait would take another), and
 * the sweep deletes it a day on (event-waits.ts `sweepEventWaits`).
 */
const takeGoesSql = (now: number): SQL =>
  sql`(${keptEventTakes.handedAt} IS NULL AND ${holdOverSql(now)}
    AND NOT EXISTS (SELECT 1 FROM ${eventWaits}
      WHERE ${eventWaits.runId} = ${keptEventTakes.runId}
        AND ${eventWaits.step} = ${keptEventTakes.step}))`;

/** The takes of kept events `ids` (SQL: a query of their IDs) that go with them (`takeGoesSql`), as SQL. */
export const takesGoingSql = (ids: SQL, now: number): SQL =>
  sql`${keptEventTakes.eventId} IN ${ids} AND ${takeGoesSql(now)}`;

/**
 * That approval `approval` (an alias of `workflow_binding_approvals`) is
 * on a shared connection, or on a personal one whose owner consented to
 * it (`owner_consented_by`) and whose consent is still of use, as SQL
 * text: when connect listens for a wait's events (event-waits.ts
 * `waitListeners`) and core keeps them (`connectionInUseSql`). An admin's
 * grant and approval alone hear and keep nothing of a person's mailbox.
 *
 * The owner's consent is to the version they reviewed as they approved
 * (`reviewed_version`), not to later ones: a later version may do
 * something else with the mail, so it is asked again, by the owner
 * approving again (`consentedFor` is what a run's take and its wait
 * require). It is of use while that version is the workflow's live one,
 * or while a run of it is still under way (starting, running, paused),
 * which keeps what it was given consent for: once neither holds, connect
 * stops listening, and what was kept goes as when any use ends
 * (`unusedKeptDeleted`, in the batch that publishes a later version, and
 * the sweep). A new approval (another connection, another declaration,
 * one replacing it) has none. Today consent is given only by the owner
 * approving the binding themself (workflow-bindings.ts); an owner who
 * isn't an admin consenting in the web app, and revoking it there, comes
 * with GRA-2473.
 */
export const consented = (approval: string): string =>
  `(json_extract(${approval}.event_listen, '$.owner') IS NULL
    OR (${approval}.owner_consented_by = json_extract(${approval}.event_listen, '$.owner')
      AND (EXISTS (SELECT 1 FROM workflow_resources AS consented_live
          WHERE consented_live.id = ${approval}.workflow_resource_id
            AND consented_live.current_version = ${approval}.reviewed_version)
        OR EXISTS (SELECT 1 FROM workflow_resource_runs AS consented_run
          WHERE consented_run.workflow_resource_id = ${approval}.workflow_resource_id
            AND consented_run.status IN ('starting', 'running', 'paused')
            AND consented_run.version = ${approval}.reviewed_version))))`;

/**
 * That approval `approval` (an alias of `workflow_binding_approvals`)
 * lets a run of version `version` (SQL) take a connection's event, as SQL
 * text: on a shared connection always; on a personal one only where its
 * owner consented to it and the run is of the version they reviewed
 * (`consented`). Read in the statement that takes the event, live or
 * kept (event-waits.ts `takingSql`).
 */
export const consentedFor = (approval: string, version: number): string =>
  `(json_extract(${approval}.event_listen, '$.owner') IS NULL
    OR (${approval}.owner_consented_by = json_extract(${approval}.event_listen, '$.owner')
      AND ${approval}.reviewed_version = ${Math.trunc(version)}))`;

/**
 * The connections the approvals `which` names (SQL on an alias
 * `approval` of `workflow_binding_approvals`) are on, as a query of their
 * IDs: what an act on those approvals may end the use of
 * (`unusedKeptDeleted`).
 */
export const bindingConnectionsSql = (which: SQL): SQL =>
  sql`(SELECT held.object_id FROM workflow_binding_approvals AS approval
    JOIN permissions AS held ON held.id = json_extract(approval.target, '$.permissionId')
    WHERE held.object_type = 'connection' AND ${which})`;

/**
 * That no disconnect stopped connection `id` (`stopped_connections`), as
 * SQL read in the statement it guards: nothing of a disconnected
 * connection's is kept or taken, however late an event connect read
 * before is delivered.
 */
export const notStoppedSql = (id: string | SQL): SQL =>
  sql`NOT EXISTS (SELECT 1 FROM ${stoppedConnections}
    WHERE ${stoppedConnections.connectionId} = ${id})`;

/**
 * That a connection's event of `type`, read by `action`, on `connection`'s
 * part `resource` (each a value, or SQL on the statement it is in) has a
 * use, as SQL: an active approval whose contract takes the type by that
 * action (as its approval kept it), of a live workflow, through that
 * workflow's active grant on the connection and part allowing the
 * action, a personal connection's only with its owner's consent
 * (`consented`), the connection not stopped (`notStoppedSql`). What
 * keeping a delivered event requires (event-waits.ts), and what a kept
 * one's use is (`unusedSql`): one definition, so they never disagree. A
 * type only a trigger listens for on the same connection is never kept.
 */
export const connectionInUseSql = ({
  connection,
  resource,
  action,
  type,
}: {
  connection: string | SQL;
  resource: string | null | SQL;
  action: string | SQL;
  type: string | SQL;
}): SQL =>
  sql`(EXISTS (SELECT 1 FROM ${workflowBindingApprovals} AS approval
    JOIN ${permissions} AS held
      ON held.id = json_extract(approval.target, '$.permissionId')
    WHERE approval.status = 'active' AND approval.kind = 'event'
      AND EXISTS (SELECT 1 FROM json_each(approval.event_listen, '$.actions') AS listened
        WHERE listened.key = ${type} AND listened.value = ${action})
      AND held.status = 'active' AND held.subject_type = 'workflow'
      AND held.subject_id = approval.workflow_resource_id
      AND held.object_type = 'connection' AND held.object_id = ${connection}
      AND held.resource IS ${resource}
      AND EXISTS (SELECT 1 FROM json_each(held.actions) WHERE value = ${action})
      AND EXISTS (SELECT 1 FROM workflow_resources AS live
        WHERE live.id = approval.workflow_resource_id AND live.deleted_at IS NULL)
      AND ${sql.raw(consented("approval"))})
    AND ${notStoppedSql(connection)})`;

/** A kept event's connection or part, as SQL on `kept_events` (`$[0]`, `$[1]`). */
const originPart = (at: "$[0]" | "$[1]"): SQL =>
  sql`json_extract(substr(${keptEvents.origin}, ${connectionPrefix.length + 1}), ${at})`;

/**
 * That a personal connection's kept event has no use any more, as SQL on
 * `kept_events`: `connectionInUseSql` no longer holds for it. Deleted by
 * the act that ended the last use (`unusedKeptDeleted`), and by the sweep
 * for whatever that left.
 */
export const unusedSql = sql`(${keptEvents.ownerId} IS NOT NULL AND NOT ${connectionInUseSql(
  {
    connection: originPart("$[0]"),
    resource: originPart("$[1]"),
    action: sql`${keptEvents.action}`,
    type: sql`${keptEvents.eventType}`,
  }
)})`;

/** A personal connection's kept event of one of `connections` (SQL: their IDs), as SQL on `kept_events`. */
const personalOfSql = (connections: SQL): SQL =>
  sql`(${keptEvents.ownerId} IS NOT NULL AND ${originPart("$[0]")} IN ${connections})`;

/** The personal kept events `unusedKeptDeleted` deletes, as SQL: a query of their IDs. */
const unusedKeptIdsSql = (connections: SQL): SQL =>
  sql`(SELECT ${keptEvents.id} FROM ${keptEvents}
    WHERE ${personalOfSql(connections)} AND ${unusedSql}
    ORDER BY ${keptEvents.id} LIMIT ${keptPerStatement})`;

/**
 * The statements that delete, in the batch of an act that may end their
 * use (an approval revoked or replaced, a grant revoked), the personal
 * connections' kept events of `connections` (SQL: a query of their IDs)
 * that have none left after it (`unusedSql`), with their keys, refusals
 * and takes nobody holds or was handed whose wait is gone, read in each
 * statement: `keptPerStatement` at most, so the
 * act never fails for a busy mailbox, the rest left to the sweep, which
 * deletes them the same way. None of them is handed meanwhile: a take
 * reads its run's approval and its owner's consent in its own statement
 * (event-waits.ts `takingSql`). Last, as the batch's last statement, the
 * events it deleted: pass the batch's results to `deletedPayloadsGone`.
 */
export const unusedKeptDeleted = (db: DrizzleD1Database, connections: SQL) => {
  const ids = unusedKeptIdsSql(connections);
  return [
    db.delete(keptEventTakes).where(takesGoingSql(ids, Date.now())),
    db.delete(keptEventKeys).where(sql`${keptEventKeys.eventId} IN ${ids}`),
    db
      .delete(eventWaitRefusals)
      .where(sql`${eventWaitRefusals.eventId} IN ${ids}`),
    db
      .delete(keptEvents)
      .where(sql`${keptEvents.id} IN ${ids}`)
      .returning({ id: keptEvents.id, ownerId: keptEvents.ownerId }),
  ] as const;
};

/**
 * Deletes the payloads of the personal connections' events among `events`
 * from their owners' Workspace objects (`keptPayloadIn`): the IDs of
 * those whose owner's object couldn't be asked now. A disconnect asks
 * before D1 deletes the events, keeping in D1 those it couldn't until it
 * can; an act that ends a use, and the sweep, after, for exactly the
 * events D1 deleted (`deletedPayloadsGone`). One an object couldn't be
 * asked for then goes at its day all the same
 * (`Workspace.expireEventPayloads`), and is never handed: D1 has no event
 * of it.
 */
export const payloadsDeleted = async (
  env: Env,
  events: readonly { id: string; ownerId: string | null }[]
): Promise<Set<string>> => {
  const byOwner = new Map<string, string[]>();
  for (const { id, ownerId } of events) {
    if (ownerId !== null) {
      byOwner.set(ownerId, [...(byOwner.get(ownerId) ?? []), id]);
    }
  }
  const undeleted = new Set<string>();
  await Promise.all(
    [...byOwner].map(async ([owner, ids]) => {
      try {
        await workspace(env, personalWorkspaceId(owner)).deleteEventPayloads(
          ids
        );
      } catch (error) {
        log.error("workflow.kept_payloads_undeleted", {
          events: ids.length,
          ...errorFields(error),
        });
        for (const id of ids) {
          undeleted.add(id);
        }
      }
    })
  );
  return undeleted;
};

/** A kept event a batch deleted, as `unusedKeptDeleted`'s last statement answers it. */
interface DeletedKept {
  id: string;
  ownerId: string | null;
}

const isDeletedKept = (row: unknown): row is DeletedKept =>
  typeof row === "object" &&
  row !== null &&
  "id" in row &&
  typeof row.id === "string" &&
  "ownerId" in row &&
  (row.ownerId === null || typeof row.ownerId === "string");

/**
 * Deletes from their owners' objects the payloads of exactly the events
 * a batch ending with `unusedKeptDeleted` deleted: `results`, the
 * batch's, whose last are those events. One kept meanwhile, which the
 * batch didn't delete, keeps its payload.
 */
export const deletedPayloadsGone = async (
  env: Env,
  results: readonly unknown[]
): Promise<void> => {
  const last: unknown = results.at(-1);
  const deleted = Array.isArray(last) ? last.filter(isDeletedKept) : [];
  if (deleted.length > 0) {
    await payloadsDeleted(env, deleted);
  }
};
