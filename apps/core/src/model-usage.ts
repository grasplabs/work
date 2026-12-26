import type { ProviderTrouble } from "@grasp-os/shared/ai-providers";
import {
  auditProvenanceMaxItems,
  createAuditEvent,
} from "@grasp-os/shared/audit";
import type { AuditEntry, AuditEvent } from "@grasp-os/shared/audit";
import { errorFields, log } from "@grasp-os/shared/log";
import { waitUntil } from "cloudflare:workers";
import { and, asc, eq, inArray, lt, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";

import {
  auditedBatch,
  eventOf,
  keepEvent,
  outboxedEvent,
} from "./audit-outbox.ts";
import type { Swept } from "./clock/cleanup.ts";
import {
  chatTurns,
  graspAiRequests,
  modelUsage,
  providerHealth,
} from "./db/core/schema.ts";
import { retriedBatch } from "./db/d1.ts";
import { settleRequest } from "./model-meter.ts";
import type { Settlement } from "./model-meter.ts";
import { nanosPerDollar } from "./model-prices.ts";
import { spendKeysOf, spendMonth } from "./model-spend.ts";
import type { SpendInput } from "./model-spend.ts";

// Grasp AI settlement, usage and the audit event commit together. When
// recording fails, the original hold remains visible for reconciliation.
// Other keys contribute only to the asynchronous overview.

/** What one response used, as its usage row keeps it. */
export interface UsageRecord {
  settlement?: Settlement;
  /** The provider request's ID: one row per response. */
  id: string;
  /** `<provider>/<model>`. */
  model: string;
  /** What the call was for, as its audit event says (`brain.recall_analysis`, say). */
  purpose: string;
  credential: "organization" | "platform" | "personal";
  /** Which of Grasp's own features, on Grasp's key. */
  feature?: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** US dollars at list prices. */
  cost: number;
  /**
   * Whether any of it is an estimate, not the provider's count. On Grasp's
   * AI such a request goes on holding part of the limit (`heldFor`).
   */
  estimated: boolean;
}

/**
 * How a provider's request fared, for its health: it worked, or it failed
 * as `failure` (a `TransportFailure`'s kind), with what that shows of the
 * provider (`trouble`), if anything.
 */
export interface ProviderNote {
  provider: string;
  credential: string;
  failed?: { failure: string; status?: number; trouble?: ProviderTrouble };
}

/** What the gateway records after one response. */
export interface ResponseRecord {
  /** When the response ended, in ms since the epoch: every try of its record says so. */
  at: number;
  /** Its `model.call` audit event. */
  entry: AuditEntry;
  /** Whom and what its spend counts for. */
  spend: SpendInput;
  /** What it used; none when no request was answered. */
  usage?: UsageRecord | UsageRecord[];
  /** How its provider fared; none for a call its caller cancelled, or one on another key than the organization's. */
  health?: ProviderNote;
}

/** How each provider's requests fared last, by whose key. */
export type ProviderHealth = typeof providerHealth.$inferSelect;

/**
 * Key for `provider_health.provider`: per-endpoint for OpenAI-compatible
 * endpoints so two custom endpoints never overwrite each other's status.
 */
export const healthKeyOf = (provider: string, keyId?: string): string =>
  provider === "openai-compatible" && keyId !== undefined
    ? `${provider}:${keyId}`
    : provider;

/**
 * The upsert that notes `note` in its provider's health: when it last
 * worked or failed, and for a failure that shows something of the
 * provider, its class since the first failure of that class after the last
 * that worked. A failure that shows nothing (a refusal of the request
 * itself) leaves the class as it was. Only a note newer than what the
 * provider's health says already is written: a record tried again, or one
 * that landed late, never puts an older result over a newer one.
 */
const healthNoted = (
  db: DrizzleD1Database,
  { provider, credential, failed }: ProviderNote,
  now: number
) => {
  const target = [providerHealth.provider, providerHealth.credential];
  const newer = sql`${now} > max(coalesce(${providerHealth.lastOkAt}, 0), coalesce(${providerHealth.lastFailedAt}, 0))`;
  if (failed === undefined) {
    return db
      .insert(providerHealth)
      .values({ provider, credential, lastOkAt: now })
      .onConflictDoUpdate({
        target,
        set: { lastOkAt: now, failingClass: null, failingSince: null },
        setWhere: newer,
      });
  }
  const noted = {
    lastFailedAt: now,
    lastFailure: failed.failure,
    lastStatus: failed.status ?? null,
  };
  const { trouble } = failed;
  return db
    .insert(providerHealth)
    .values({
      provider,
      credential,
      ...noted,
      failingClass: trouble ?? null,
      failingSince: trouble === undefined ? null : now,
    })
    .onConflictDoUpdate({
      target,
      set:
        trouble === undefined
          ? noted
          : {
              ...noted,
              failingClass: trouble,
              failingSince: sql`CASE WHEN ${providerHealth.failingClass} = ${trouble} THEN coalesce(${providerHealth.failingSince}, ${now}) ELSE ${now} END`,
            },
      setWhere: newer,
    });
};

const responseRows = (usage: ResponseRecord["usage"]) => {
  if (usage === undefined) {
    return [];
  }
  return Array.isArray(usage) ? usage : [usage];
};

/** The batch that records `record`'s usage and health, its event again by its ID. */
const recordOnce = async (
  env: Env,
  db: DrizzleD1Database & { $client: D1Database },
  { at, spend, usage, health }: Omit<ResponseRecord, "entry">,
  event: AuditEvent
): Promise<void> => {
  const statements = [];
  for (const { settlement, ...counts } of responseRows(usage)) {
    const costNanos = Math.round(counts.cost * nanosPerDollar);
    if (settlement) {
      if (
        settlement.reservation.id !== counts.id ||
        !Number.isSafeInteger(costNanos) ||
        costNanos < 0
      ) {
        throw new Error("Invalid Grasp AI settlement");
      }
      const { estimated } = counts;
      statements.push(
        settleRequest(db, settlement, { costNanos, estimated }, new Date(at))
      );
    }
    statements.push(
      db
        .insert(modelUsage)
        .values({
          ...counts,
          ...spendKeysOf(spend),
          feature: counts.feature ?? null,
          costNanos: settlement ? costNanos : null,
          period:
            settlement?.reservation.period ?? spendMonth(env, new Date(at)),
          createdAt: new Date(at),
        })
        .onConflictDoNothing()
    );
  }
  await auditedBatch(env, db, [
    outboxedEvent(db, event),
    ...statements,
    ...(health === undefined ? [] : [healthNoted(db, health, at)]),
  ]);
};

/** Records `record`'s usage and health once its event is stored. Never throws. */
const recordUsage = async (
  env: Env,
  record: Omit<ResponseRecord, "entry">,
  event: AuditEvent
): Promise<void> => {
  const db = drizzle(env.DB);
  try {
    await retriedBatch(async () => {
      await recordOnce(env, db, record, event);
    });
  } catch (error) {
    if (
      responseRows(record.usage).some((row) => row.settlement !== undefined)
    ) {
      await keepEvent(env, db, event);
    }
    log.error("model.usage_unrecorded", {
      ...errorFields(error),
      model: responseRows(record.usage)[0]?.model,
    });
  }
};

/**
 * Records one response (`ResponseRecord`): its audit event first, awaited,
 * as every audited action in core is, so it outlives the isolate; then its
 * usage and its provider's health, in the background unless `awaited`,
 * so the answer never waits on them. Never throws: a failure is logged.
 */
export const recordResponse = async (
  env: Env,
  { entry, ...record }: ResponseRecord,
  { awaited = false }: { awaited?: boolean } = {}
): Promise<void> => {
  // Never expected to be lost: the gateway refuses a call whose event
  // can't fit.
  const event = eventOf(entry);
  if (event === undefined) {
    return;
  }
  if (responseRows(record.usage).some((row) => row.settlement !== undefined)) {
    await recordUsage(env, record, event);
    return;
  }
  await keepEvent(env, drizzle(env.DB), event);
  const usage = recordUsage(env, record, event);
  if (awaited) {
    await usage;
    return;
  }
  waitUntil(usage);
};

/** How each provider's requests fared last, by whose key. */
export const providerHealthOf = async (
  env: Pick<Env, "DB">
): Promise<ProviderHealth[]> =>
  await drizzle(env.DB)
    .select()
    .from(providerHealth)
    .orderBy(asc(providerHealth.provider), asc(providerHealth.credential));

/**
 * Notes that the organization replaced `provider`'s key: its run of
 * failures, which the old key's refusals made, is over until a request
 * with the new key fails. When the last one failed stays.
 */
export const keyReplaced = async (
  env: Pick<Env, "DB">,
  provider: string
): Promise<void> => {
  await drizzle(env.DB)
    .update(providerHealth)
    .set({ failingClass: null, failingSince: null })
    .where(
      and(
        eq(providerHealth.provider, provider),
        eq(providerHealth.credential, "organization")
      )
    );
};

/** How long a usage row is kept: past a year, so the overview shows 13 months. */
export const usageKeptDays = 400;

/** Most usage rows one sweep deletes; the rest wait for the next. */
const usageSweptAtMost = 1000;

/**
 * Deletes usage rows, and chat turns' records (turn-records.ts), older
 * than {@link usageKeptDays}, at most {@link usageSweptAtMost} of each a
 * run, oldest first, from the clock: the spend overview reads months,
 * never older than a year back.
 */
export const sweepModelUsage = async (
  env: Pick<Env, "DB">,
  now: Date
): Promise<Swept> => {
  const before = new Date(now.getTime() - usageKeptDays * 24 * 60 * 60 * 1000);
  const db = drizzle(env.DB);
  const [usage, turns, requests] = await db.batch([
    db
      .delete(modelUsage)
      .where(
        inArray(
          modelUsage.id,
          db
            .select({ id: modelUsage.id })
            .from(modelUsage)
            .where(lt(modelUsage.createdAt, before))
            .orderBy(asc(modelUsage.createdAt))
            .limit(usageSweptAtMost)
        )
      ),
    db
      .delete(chatTurns)
      .where(
        inArray(
          chatTurns.id,
          db
            .select({ id: chatTurns.id })
            .from(chatTurns)
            .where(lt(chatTurns.sentAt, before))
            .orderBy(asc(chatTurns.sentAt))
            .limit(usageSweptAtMost)
        )
      ),
    db
      .delete(graspAiRequests)
      .where(
        inArray(
          graspAiRequests.id,
          db
            .select({ id: graspAiRequests.id })
            .from(graspAiRequests)
            .where(lt(graspAiRequests.createdAt, before))
            .orderBy(asc(graspAiRequests.createdAt))
            .limit(usageSweptAtMost)
        )
      ),
  ]);
  return {
    done: usage.meta.changes + turns.meta.changes + requests.meta.changes,
    full:
      usage.meta.changes === usageSweptAtMost ||
      turns.meta.changes === usageSweptAtMost ||
      requests.meta.changes === usageSweptAtMost,
  };
};

/** Whether `entry` makes an event the audit log takes. */
const fitsAuditLog = (entry: AuditEntry): boolean => {
  try {
    createAuditEvent(entry, "core");
    return true;
  } catch {
    return false;
  }
};

/**
 * A call's audit entry with as much of its provenance as the audit log
 * holds, each ID once: at most {@link auditProvenanceMaxItems}, halved
 * until the event fits (the rest of it is identifiers and small values,
 * well within the limit), and how many it left out. The rules judged the
 * call by all of it; the log names what fits, so a call that read a lot is
 * still recorded, never refused for it.
 */
export const keepingProvenance = (
  provenance: readonly string[],
  entryWith: (kept: string[], dropped: number) => AuditEntry
): AuditEntry => {
  const unique = [...new Set(provenance)];
  const entryKeeping = (kept: number): AuditEntry =>
    entryWith(unique.slice(0, kept), unique.length - kept);
  let kept = Math.min(unique.length, auditProvenanceMaxItems);
  while (kept > 0 && !fitsAuditLog(entryKeeping(kept))) {
    kept = Math.floor(kept / 2);
  }
  return entryKeeping(kept);
};
