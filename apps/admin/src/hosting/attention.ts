/**
 * Where a client's self-healing provisioning stands, read from the audit
 * log alone (src/hosting/reconcile.ts writes it): its episode, the
 * automatic resumes in it, and whether the admin gave up and a person
 * needs to look (`provision.needs_attention`). No table of its own, so
 * nothing to drift: a staff member starting, resuming or switching the
 * client starts a new episode, which clears it, as does the reconciler
 * starting it from nothing.
 */
import "@tanstack/react-start/server-only";
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { z } from "zod";

import { alertStatements } from "../alerts/alert.ts";
import { switchedOn } from "../alerts/channels.ts";
import type { AdminDatabase } from "../db/act.ts";
import { auditEvents, clients } from "../db/schema.ts";
import { notifyChange } from "../live.ts";

/** What a resume by the reconciler is audited as. */
export const autoResumeAction = "provision.auto_resume";

/** What the reconciler giving up, once an episode, is audited as. */
export const needsAttentionAction = "provision.needs_attention";

/**
 * Why a person needs to look: its automatic resumes haven't got it
 * through (`stuck`), or it stopped for something the admin can't fix by
 * itself (`needs_person`).
 */
export const attentionReasons = ["stuck", "needs_person"] as const;
export type AttentionReason = (typeof attentionReasons)[number];

/** A client needing a person, as Setup and the Platform grid show it. */
export interface NeedsAttention {
  reason: AttentionReason;
  /** The automatic resumes it had when the admin gave up. */
  attempts: number;
  /** The code it stopped with, when it said one. */
  code: string | null;
  at: Date;
}

/**
 * What a staff member does that starts an episode afresh: adding the
 * client, placing it, starting or resuming it, or switching its release.
 */
const byHandActions = [
  "client.create",
  "client.place",
  "client.provision_placed",
  "provision.switch_release",
];

/** Where a client's episode stands, as its audit events tell it. */
export interface Episode {
  /** When staff last acted on its provisioning; the epoch when they never did. */
  startedAt: Date;
  /** The automatic resumes since. */
  attempts: number;
  lastAttemptAt: Date | null;
}

/**
 * When client `clientId`'s current episode started: when staff last acted
 * on its provisioning, or the reconciler last started it from nothing (an
 * automatic resume after no stop: once what kept it from starting was
 * fixed), whichever is later. A client that waited to start counts its
 * time from when it started.
 */
const episodeStart = async (
  db: AdminDatabase,
  clientId: string
): Promise<Date> => {
  const [started] = await db
    .select({ at: auditEvents.at })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.clientId, clientId),
        or(
          and(
            inArray(auditEvents.action, byHandActions),
            sql`${auditEvents.actor} <> 'system'`
          ),
          and(
            eq(auditEvents.action, autoResumeAction),
            sql`json_extract(${auditEvents.detail}, '$.after') IS NULL`
          )
        )
      )
    )
    .orderBy(desc(auditEvents.at))
    .limit(1);
  return started?.at ?? new Date(0);
};

/** Client `clientId`'s episode, from its audit events. */
export const episodeOf = async (
  db: AdminDatabase,
  clientId: string
): Promise<Episode> => {
  const startedAt = await episodeStart(db, clientId);
  const resumes = await db
    .select({ at: auditEvents.at })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.clientId, clientId),
        eq(auditEvents.action, autoResumeAction),
        sql`${auditEvents.at} > ${startedAt.getTime()}`
      )
    )
    .orderBy(desc(auditEvents.at));
  return {
    startedAt,
    attempts: resumes.length,
    lastAttemptAt: resumes[0]?.at ?? null,
  };
};

const detailSchema = z.object({
  attempts: z.number().int().nonnegative(),
  code: z.string().optional(),
});

/**
 * Whether client `clientId` needs a person in its current episode: the
 * latest `provision.needs_attention` since staff last acted on it; null
 * when there is none.
 */
export const needsAttentionOf = async (
  db: AdminDatabase,
  clientId: string
): Promise<NeedsAttention | null> => {
  const startedAt = await episodeStart(db, clientId);
  const [event] = await db
    .select({
      at: auditEvents.at,
      target: auditEvents.target,
      detail: auditEvents.detail,
    })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.clientId, clientId),
        eq(auditEvents.action, needsAttentionAction),
        sql`${auditEvents.at} > ${startedAt.getTime()}`
      )
    )
    .orderBy(desc(auditEvents.at))
    .limit(1);
  if (event === undefined) {
    return null;
  }
  const reason = z.enum(attentionReasons).safeParse(event.target);
  const detail = detailSchema.safeParse(JSON.parse(event.detail ?? "{}"));
  return {
    reason: reason.success ? reason.data : "needs_person",
    attempts: detail.success ? detail.data.attempts : 0,
    code: detail.success ? (detail.data.code ?? null) : null,
    at: event.at,
  };
};

/** That client `clientId` is still being provisioned, as SQL. */
export const stillProvisioning = (clientId: string): SQL =>
  sql`EXISTS (SELECT 1 FROM ${clients} WHERE ${clients.id} = ${clientId} AND ${clients.status} = 'provisioning')`;

/**
 * Records that client `clientId` needs a person for `reason`, once in
 * `episode`, and in the same batch tells staff where alerts go (Discord,
 * the last resort: `setup_needs_person`, src/alerts/alert.ts), as `told`
 * (its release can't go there, `release`; otherwise `reason`). Written
 * only while the client is still being provisioned, `episode` is still
 * the current one (no staff action on it since it started) and no such
 * event is since it started, in one conditional statement the alert's is
 * conditional on in turn: two runs at once record and tell it once, none
 * lands in an episode staff have since started afresh or for a client set
 * up since, and the tell never goes without the record, nor the record
 * without the tell. Whether this call recorded it.
 */
export const markNeedsAttention = async (
  db: AdminDatabase,
  clientId: string,
  episode: Episode,
  { reason, code }: { reason: AttentionReason; code: string | null },
  told: AttentionReason | "release" = reason
): Promise<boolean> => {
  const id = crypto.randomUUID();
  const detail = JSON.stringify({
    attempts: episode.attempts,
    ...(code === null ? {} : { code }),
  });
  const [recorded] = await db.batch([
    db
      .insert(auditEvents)
      .select(
        sql`SELECT ${id}, ${Date.now()}, 'system', ${needsAttentionAction}, ${clientId}, ${reason}, ${detail} WHERE ${stillProvisioning(clientId)} AND NOT EXISTS (SELECT 1 FROM ${auditEvents} WHERE ${auditEvents.clientId} = ${clientId} AND ${auditEvents.action} = ${needsAttentionAction} AND ${auditEvents.at} > ${episode.startedAt.getTime()}) AND NOT EXISTS (SELECT 1 FROM ${auditEvents} WHERE ${auditEvents.clientId} = ${clientId} AND ${inArray(auditEvents.action, byHandActions)} AND ${auditEvents.actor} <> 'system' AND ${auditEvents.at} > ${episode.startedAt.getTime()})`
      )
      .returning({ id: auditEvents.id }),
    ...alertStatements(
      db,
      {
        kind: "setup_needs_person",
        clientId,
        reason: told,
        ...(code === null ? {} : { code }),
        since: episode.startedAt.getTime(),
      },
      {
        channels: await switchedOn(db),
        when: sql`EXISTS (SELECT 1 FROM ${auditEvents} WHERE ${auditEvents.id} = ${id})`,
      }
    ),
  ]);
  if (recorded.length === 0) {
    return false;
  }
  notifyChange(clientId);
  return true;
};
