import { errorFields, log } from "@grasp-os/shared/log";
import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";

import {
  eventWaitRefusals,
  keptEventKeys,
  keptEventTakes,
  keptEvents,
} from "../db/core/schema.ts";
import { workspace } from "../durable-objects.ts";
import { personalWorkspaceId } from "../personal-workspace.ts";

// Deleting the kept events of personal connections that lost their use
// (event-waits.ts), and their payloads in their owners' Workspace
// objects: by the act that ended their use, in its own batch (an
// approval revoked or replaced: workflow-bindings.ts; a grant revoked:
// permissions.ts), which reach here without the routing and its imports.

/** What a connection's origin starts with (event-waits.ts `connectionOriginOf`). */
export const connectionPrefix = "connection:";

/**
 * That a personal connection's kept event has no use any more, as SQL on
 * `kept_events`: no active approval of a live workflow on its connection
 * and part, through the workflow's active grant, that its owner consented
 * to (`consented`). Deleted by the act that ended the last such approval
 * (`unusedKeptDeleted`), and by the sweep for whatever that left.
 */
export const unusedSql =
  sql.raw(`(kept_events.owner_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM workflow_binding_approvals AS approval
  JOIN permissions AS held ON held.id = json_extract(approval.target, '$.permissionId')
  WHERE approval.status = 'active' AND approval.kind = 'event'
    AND json_extract(approval.event_listen, '$.owner') = kept_events.owner_id
    AND approval.owner_consented_by = kept_events.owner_id
    AND held.status = 'active' AND held.object_type = 'connection'
    AND held.subject_id = approval.workflow_resource_id
    AND held.object_id = json_extract(substr(kept_events.origin, ${connectionPrefix.length + 1}), '$[0]')
    AND held.resource IS json_extract(substr(kept_events.origin, ${connectionPrefix.length + 1}), '$[1]')
    AND EXISTS (SELECT 1 FROM workflow_resources AS live
      WHERE live.id = approval.workflow_resource_id AND live.deleted_at IS NULL)))`);

/** A personal connection's kept event of one of `connections` (SQL: their IDs), as SQL on `kept_events`. */
const personalOfSql = (connections: SQL): SQL =>
  sql`(${keptEvents.ownerId} IS NOT NULL
    AND json_extract(substr(${keptEvents.origin}, ${connectionPrefix.length + 1}), '$[0]') IN ${connections})`;

/**
 * The personal connections' kept events of `connections` (SQL: a query
 * of their IDs), before an act that may end their use: for
 * `unusedPayloadsDeleted` after it.
 */
export const personalKeptOf = async (
  env: Env,
  connections: SQL
): Promise<{ id: string; ownerId: string | null }[]> =>
  await drizzle(env.DB)
    .select({ id: keptEvents.id, ownerId: keptEvents.ownerId })
    .from(keptEvents)
    .where(personalOfSql(connections));

/**
 * The statements that delete, in the batch of an act that may end their
 * use (an approval revoked or replaced, a grant revoked), the personal
 * connections' kept events of `connections` (SQL: a query of their IDs)
 * that have none left after it (`unusedSql`), with their keys, takes and
 * refusals, read in each statement. At most `keptPerSource` events of
 * each origin, each with at most `maxLeaves` keys. Their payloads in
 * their owners' objects go after (`unusedPayloadsDeleted`), and at their
 * day by the object's own alarm should that fail.
 */
export const unusedKeptDeleted = (db: DrizzleD1Database, connections: SQL) => {
  const theirs = sql`${personalOfSql(connections)} AND ${unusedSql}`;
  const ids = sql`(SELECT ${keptEvents.id} FROM ${keptEvents} WHERE ${theirs})`;
  return [
    db.delete(keptEventTakes).where(sql`${keptEventTakes.eventId} IN ${ids}`),
    db.delete(keptEventKeys).where(sql`${keptEventKeys.eventId} IN ${ids}`),
    db
      .delete(eventWaitRefusals)
      .where(sql`${eventWaitRefusals.eventId} IN ${ids}`),
    db.delete(keptEvents).where(theirs),
  ] as const;
};

/**
 * Deletes the payloads of the personal connections' events among `events`
 * from their owners' Workspace objects (`keptPayloadIn`): the IDs of
 * those whose owner's object couldn't be asked now. A disconnect asks
 * before D1 deletes the events, keeping in D1 those it couldn't until it
 * can; an act that ends a use, and the sweep, after, for only what D1
 * deleted (`unusedPayloadsDeleted`).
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

/**
 * Deletes from their owners' objects the payloads of those of `before`
 * (`personalKeptOf`) that D1 no longer keeps, after the act that deleted
 * them (`unusedKeptDeleted`). One an object couldn't be asked for now
 * goes at its day all the same (`Workspace.expireEventPayloads`), and is
 * never handed: D1 has no event of it.
 */
export const unusedPayloadsDeleted = async (
  env: Env,
  before: readonly { id: string; ownerId: string | null }[]
): Promise<void> => {
  if (before.length === 0) {
    return;
  }
  const { results } = await env.DB.prepare(
    "SELECT value AS id FROM json_each(?) WHERE value NOT IN (SELECT id FROM kept_events)"
  )
    .bind(JSON.stringify(before.map(({ id }) => id)))
    .all<{ id: string }>();
  const gone = new Set(results.map(({ id }) => id));
  await payloadsDeleted(
    env,
    before.filter(({ id }) => gone.has(id))
  );
};
