import { actorOf } from "@grasp-os/shared/audit";
import type { AuditEntry } from "@grasp-os/shared/audit";
import { toBase64, toHex } from "@grasp-os/shared/encoding";
import {
  eventSourceCreateSchema,
  eventSourceErrors,
  eventSourceRetention,
} from "@grasp-os/shared/event-sources";
import type {
  EventSource,
  EventSourceActivity,
  EventSourceWithSecret,
} from "@grasp-os/shared/event-sources";
import { identifierSchema } from "@grasp-os/shared/ids";
import {
  isAdmin,
  requireAdmin,
  requireBuilder,
  roleErrors,
} from "@grasp-os/shared/roles";
import { and, asc, eq, gt, isNotNull, isNull, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";

import { auditedBatch, outboxedIfChanged } from "./audit/outbox.ts";
import type { Acting } from "./auth/identity.ts";
import {
  eventSourceCounts,
  eventSourceDeliveries,
  eventSources,
  triggerResources,
  workflowResources,
} from "./db/core/schema.ts";
import { insertWhere } from "./db/insert-where.ts";
import { requireStillAdmin, stillAdminSql } from "./organization-admin.ts";
import { derivedHmacKey } from "./platform/derived-keys.ts";

// Event sources (GRA-1560): where an outside system sends events into the
// deployment, one per sender ("Stripe", "Shop system"), each an admin's
// to create, with one URL and one secret. Webhook triggers start
// workflows on a source's event types (trigger-resources.ts); how a
// delivery is checked and becomes an event is workflows/source-events.ts,
// whose threat model covers the endpoint. This registry's, written before
// the code:
//
// - Someone but an admin deciding what may send events in. Only an admin
//   creates, rotates, revokes or deletes a source (`requireAdmin`); each
//   change is audited. A source grants nothing by itself: a trigger on it starts a
//   workflow only once an admin grants that trigger `start`, naming the
//   source and the event type it starts on (permissions-open.ts).
// - The URL leaking. It ends in 128 random bits of the source's own,
//   never its ID (which builders and the audit log see), and is shown to
//   admins alone: builders list a source by name to start a workflow on
//   it, never its URL. It is not the credential: every delivery must be
//   signed with the source's secret.
// - The secret leaking from core. It is never stored: it is derived from
//   the source's ID and its secret's generation with a key of core's own
//   (`derivedHmacKey`), answered once to the admin who made it (created or
//   rotated), never listed, logged or audited. Rotating makes a new
//   generation, never one used before, so the old secret takes nothing
//   from then on; revoking takes nothing until a new one is made; deleting
//   the source clears its token, so its URL answers as one nobody has, and
//   the events it kept for waits reached later are taken by nothing from
//   then on, deleted on the clock (workflows/event-waits.ts).
//   Rotating core's auth secret changes them all. A delivery checked with
//   a secret rotated, revoked or deleted while it was admitted starts
//   nothing (source-events.ts).
// - Someone but an admin learning what a source received. What it kept of
//   its deliveries (workflows/source-deliveries.ts, whose threat model
//   covers them) is an admin's alone, as its URL is: a builder's listing
//   says nothing of it. Deleting a source deletes it all, in one batch.
// - Someone learning of a workflow they have no role in. A source's
//   listing names the workflows its triggers start for an admin alone,
//   who sees every workflow and its triggers; a builder's names none.

const secretPurpose = "grasp-os event source secret";

/** The prefix of a Standard Webhooks secret: its key follows, in base64. */
const secretPrefix = "whsec_";

/** Random bytes in a source's token. */
const tokenBytes = 16;

/** The key of source `id`'s secret at `generation`: never stored. */
export const sourceSecretKeyOf = async (
  env: Pick<Env, "BETTER_AUTH_SECRET">,
  id: string,
  generation: number
): Promise<Uint8Array<ArrayBuffer>> => {
  const key = await derivedHmacKey(env, secretPurpose, ["sign"]);
  const mac = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${id}\n${generation}`)
  );
  return new Uint8Array(mac);
};

/**
 * The secret of source `id` at `generation`, as Standard Webhooks writes
 * one: `whsec_` and its 32-byte key, in base64. Never stored.
 */
const secretOf = async (
  env: Pick<Env, "BETTER_AUTH_SECRET">,
  id: string,
  generation: number
): Promise<string> =>
  `${secretPrefix}${toBase64(await sourceSecretKeyOf(env, id, generation))}`;

export const sourceUnavailable = () =>
  eventSourceErrors.create("webhook.source_unavailable");

/** An audit entry of `by`'s `action` on source `id`. */
export const sourceEntry = (
  by: Acting,
  action: string,
  id: string,
  detail: AuditEntry["detail"] = {}
): AuditEntry => ({
  actor: by.actor ?? actorOf(by),
  action,
  target: { type: "event_source", id },
  detail,
});

/** A source's row, as `viewOf` reads it. */
type SourceRow = typeof eventSources.$inferSelect;

/** What a source that received nothing lately says of it. */
const quiet: EventSourceActivity = {
  lastEventAt: null,
  acceptedLastDay: 0,
  refusedLastDay: 0,
};

/** What an admin's listing adds to a source: what it received lately, the workflows it starts. */
interface Listed {
  activity: EventSourceActivity;
  workflows: { id: string; name: string }[];
}

/** What a source that received nothing and starts nothing adds. */
const unlisted = (): Listed => ({ activity: quiet, workflows: [] });

/**
 * Source `row` as `by` sees it: its URL's token, what it received lately
 * and the workflows it starts (`listed`), for an admin alone.
 */
const viewOf = (
  row: SourceRow,
  admin: boolean,
  listed = unlisted()
): EventSource => ({
  id: row.id,
  name: row.name,
  createdAt: row.createdAt.toISOString(),
  createdBy: row.createdBy,
  delivery:
    admin && row.token !== null
      ? {
          token: row.token,
          secret: row.secretRevokedAt === null ? "active" : "revoked",
        }
      : null,
  activity: admin ? listed.activity : null,
  workflows: admin ? listed.workflows : null,
});

const dayMs = 24 * 60 * 60 * 1000;

/**
 * What each source received lately, from its counts by the hour
 * (workflows/source-deliveries.ts): one statement, however many sources.
 */
const activityRead = (db: DrizzleD1Database) => {
  const now = Date.now();
  const accepted = sql`${eventSourceCounts.outcome} = 'accepted'`;
  const lastDay = sql`${eventSourceCounts.hour} > ${now - dayMs}`;
  return db
    .select({
      source: eventSourceCounts.sourceId,
      lastEventAt: sql<
        number | null
      >`MAX(CASE WHEN ${accepted} THEN ${eventSourceCounts.lastAt} END)`,
      acceptedLastDay: sql<number>`SUM(CASE WHEN ${accepted} AND ${lastDay}
        THEN ${eventSourceCounts.count} ELSE 0 END)`,
      refusedLastDay: sql<number>`SUM(CASE WHEN NOT ${accepted} AND ${lastDay}
        THEN ${eventSourceCounts.count} ELSE 0 END)`,
    })
    .from(eventSourceCounts)
    .where(
      gt(
        eventSourceCounts.hour,
        new Date(now - eventSourceRetention.deliveryMs)
      )
    )
    .groupBy(eventSourceCounts.sourceId);
};

/**
 * The live workflows the live webhook triggers start, by source, oldest
 * trigger first: one statement, however many sources. A live trigger's
 * workflow is live: a workflow's triggers go with it (triggers-deleted.ts).
 */
const startedRead = (db: DrizzleD1Database) =>
  db
    .select({
      source: triggerResources.eventSourceId,
      id: workflowResources.id,
      name: workflowResources.name,
    })
    .from(triggerResources)
    .innerJoin(
      workflowResources,
      eq(workflowResources.id, triggerResources.workflowResourceId)
    )
    .where(
      and(
        eq(triggerResources.kind, "webhook"),
        isNotNull(triggerResources.eventSourceId),
        isNull(triggerResources.deletedAt)
      )
    )
    .orderBy(asc(triggerResources.createdAt), asc(triggerResources.id));

/** The live source `id`, if there is one. */
export const liveSource = async (
  env: Env,
  id: unknown
): Promise<SourceRow | undefined> => {
  const parsed = identifierSchema.safeParse(id);
  if (!parsed.success) {
    return undefined;
  }
  return await drizzle(env.DB)
    .select()
    .from(eventSources)
    .where(
      and(eq(eventSources.id, parsed.data), isNull(eventSources.deletedAt))
    )
    .get();
};

/** The live sources, oldest first, for an admin or a builder (`EventSourcesApi.list`). */
export const listEventSources = async (
  env: Env,
  by: Acting
): Promise<EventSource[]> => {
  requireBuilder(by);
  const db = drizzle(env.DB);
  const live = db
    .select()
    .from(eventSources)
    .where(isNull(eventSources.deletedAt))
    .orderBy(asc(eventSources.createdAt), asc(eventSources.id));
  if (!isAdmin(by.role)) {
    const rows = await live;
    return rows.map((row) => viewOf(row, false));
  }
  const [rows, counts, started] = await db.batch([
    live,
    activityRead(db),
    startedRead(db),
  ]);
  const listed = new Map<string, Listed>(
    rows.map((row) => [row.id, unlisted()])
  );
  for (const { source, ...activity } of counts) {
    const of = listed.get(source);
    if (of !== undefined) {
      of.activity = {
        ...activity,
        lastEventAt:
          activity.lastEventAt === null
            ? null
            : new Date(activity.lastEventAt).toISOString(),
      };
    }
  }
  for (const { source, id, name } of started) {
    const of = listed.get(source ?? "");
    // Each workflow once, where its first trigger on the source puts it.
    if (of !== undefined && !of.workflows.some((each) => each.id === id)) {
      of.workflows.push({ id, name });
    }
  }
  return rows.map((row) => viewOf(row, true, listed.get(row.id)));
};

/** Creates a source for an admin, its secret answered this once (`EventSourcesApi.create`). */
export const createEventSource = async (
  env: Env,
  by: Acting,
  input: unknown
): Promise<EventSourceWithSecret> => {
  requireAdmin(by);
  const { name } = eventSourceErrors.parse(
    "webhook.source_invalid",
    eventSourceCreateSchema,
    input
  );
  const row: SourceRow = {
    id: crypto.randomUUID(),
    name,
    token: toHex(crypto.getRandomValues(new Uint8Array(tokenBytes))),
    secretGeneration: 1,
    secretRevokedAt: null,
    createdBy: by.userId,
    createdAt: new Date(),
    deletedAt: null,
  };
  const db = drizzle(env.DB);
  const [created] = await auditedBatch(env, db, [
    insertWhere(db, eventSources, row, stillAdminSql(env, by)),
    outboxedIfChanged(
      db,
      sourceEntry(by, "event_source.created", row.id, { name })
    ),
  ]);
  if (created.meta.changes === 0) {
    throw roleErrors.create("role.forbidden");
  }
  return {
    source: viewOf(row, true),
    secret: await secretOf(env, row.id, row.secretGeneration),
  };
};

/**
 * Makes source `id` a new secret, for an admin: its generation one more,
 * so the old secret takes nothing from then on, and a revoked one is
 * replaced. The new secret is answered this once, audited as rotated,
 * never itself.
 */
export const rotateSourceSecret = async (
  env: Env,
  by: Acting,
  id: unknown
): Promise<EventSourceWithSecret> => {
  requireAdmin(by);
  const source = await liveSource(env, id);
  if (source === undefined) {
    throw sourceUnavailable();
  }
  const db = drizzle(env.DB);
  const [[rotated]] = await auditedBatch(env, db, [
    db
      .update(eventSources)
      .set({
        secretGeneration: sql`${eventSources.secretGeneration} + 1`,
        secretRevokedAt: null,
      })
      .where(
        and(
          eq(eventSources.id, source.id),
          isNull(eventSources.deletedAt),
          stillAdminSql(env, by)
        )
      )
      .returning(),
    outboxedIfChanged(
      db,
      sourceEntry(by, "event_source.secret_rotated", source.id)
    ),
  ]);
  if (rotated === undefined) {
    await requireStillAdmin(env, by);
    throw sourceUnavailable();
  }
  return {
    source: viewOf(rotated, true),
    secret: await secretOf(env, rotated.id, rotated.secretGeneration),
  };
};

/**
 * Revokes source `id`'s secret, for an admin: it takes no delivery until
 * one makes a new one. Audited only when it had one.
 */
export const revokeSourceSecret = async (
  env: Env,
  by: Acting,
  id: unknown
): Promise<EventSource> => {
  requireAdmin(by);
  const source = await liveSource(env, id);
  if (source === undefined) {
    throw sourceUnavailable();
  }
  const db = drizzle(env.DB);
  const [changed] = await auditedBatch(env, db, [
    db
      .update(eventSources)
      .set({ secretRevokedAt: new Date() })
      .where(
        and(
          eq(eventSources.id, source.id),
          isNull(eventSources.deletedAt),
          isNull(eventSources.secretRevokedAt),
          stillAdminSql(env, by)
        )
      ),
    outboxedIfChanged(
      db,
      sourceEntry(by, "event_source.secret_revoked", source.id)
    ),
  ]);
  if (changed.meta.changes === 0) {
    await requireStillAdmin(env, by);
  }
  const revoked = await liveSource(env, source.id);
  if (revoked === undefined) {
    throw sourceUnavailable();
  }
  return viewOf(revoked, true);
};

/**
 * Deletes source `id`, for an admin: its token goes, so its URL answers as
 * one nobody has, and no trigger on it starts anything more (each start
 * reads the source live as it is admitted). What it kept of its
 * deliveries, and its counts, go in the same batch, and nothing is
 * written for it after (workflows/source-deliveries.ts). Audited.
 */
export const deleteEventSource = async (
  env: Env,
  by: Acting,
  id: unknown
): Promise<void> => {
  requireAdmin(by);
  const source = await liveSource(env, id);
  if (source === undefined) {
    throw sourceUnavailable();
  }
  const db = drizzle(env.DB);
  const gone = sql`EXISTS (SELECT 1 FROM ${eventSources}
    WHERE ${eventSources.id} = ${source.id} AND ${eventSources.deletedAt} IS NOT NULL)`;
  const [deleted] = await auditedBatch(env, db, [
    db
      .update(eventSources)
      .set({ deletedAt: new Date(), token: null })
      .where(
        and(
          eq(eventSources.id, source.id),
          isNull(eventSources.deletedAt),
          stillAdminSql(env, by)
        )
      ),
    outboxedIfChanged(db, sourceEntry(by, "event_source.deleted", source.id)),
    db
      .delete(eventSourceDeliveries)
      .where(and(eq(eventSourceDeliveries.sourceId, source.id), gone)),
    db
      .delete(eventSourceCounts)
      .where(and(eq(eventSourceCounts.sourceId, source.id), gone)),
  ]);
  if (deleted.meta.changes === 0) {
    await requireStillAdmin(env, by);
  }
};
