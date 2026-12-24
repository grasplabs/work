/**
 * Telling staff when a release or a rollout needs a person: a release
 * that didn't import, an organization whose deploy failed, and each one's
 * recovery; and notices of what staff did, so no account acts quietly
 * (src/alerts/notice.ts): every change to what Stable's organizations
 * run, and an alert channel switched off. Whatever writes the audit event of such a failure, or of its
 * end, calls `alert` beside it: the import (src/releases/import.ts), a
 * deploy's end (src/rollout/deploy.ts), the rollout pass for a halt
 * (src/rollout/scheduler.ts), and an organization's rollout for a 429
 * that blocks every rollout (src/rollout/api-budget.ts). `alert` only
 * records the change, for
 * the channels switched on then; `deliverAlerts`, at the end of each cron
 * run (src/index.ts), tells those still on (src/alerts/channels.ts):
 * mail and Discord (src/alerts/senders.ts).
 *
 * Each thing alerts once a state: its first failure is told, the same
 * failure again changes nothing, however often the every-minute cron or a
 * retry reports it, and its recovery is told once (one row a thing, in
 * `alerts`). Changes of one kind a run tells together go in one message
 * (two releases that recovered, one card listing both), but an
 * organization's are told on their own, each linked to its Setup. A
 * channel that refuses a message, or can't send yet, is tried again for a
 * day, backing off (`dueAt`), then given up on, logged. Nothing here ever
 * throws into what called it: an import or a rollout never fails for an
 * alert.
 */
import { channelIds } from "@grasp-os/shared/deployer/channel-ids";
import { alertChannelIds } from "@grasp-os/shared/deployer/platform";
import type { AlertChannel } from "@grasp-os/shared/deployer/platform";
import { log } from "@grasp-os/shared/log";
import { redact } from "@grasp-os/shared/redact";
import { and, eq, ne, or, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { z } from "zod";

import { adminDatabase } from "../db/act.ts";
import type { AdminDatabase } from "../db/act.ts";
import { invocationLeaseMs, withLease } from "../db/lease.ts";
import { alerts, clients } from "../db/schema.ts";
import { importRefusals, isFinalRefusal } from "../releases/import-refusals.ts";
import type { FinalImportRefusal } from "../releases/import-refusals.ts";
import { onChannels, setUpChannels, switchedOn } from "./channels.ts";
import type { AlertFacts, AlertOrganization } from "./message.ts";
import { factsOf, messageOf } from "./message.ts";
import {
  channelOffSchema,
  noticeKey,
  noticeKinds,
  stableChangeSchema,
} from "./notice.ts";
import type { AlertSender } from "./senders.ts";

/**
 * When a recovery's failure was recorded, in epoch milliseconds: set by
 * `alert` from the failure's row, never by its callers.
 */
const failedAtSchema = z.number().int().optional();

/**
 * What changed: a release that failed to import (by the import's code for
 * its refusal, if it refused it, its error's message, and when it's tried
 * next), that's refused for good, never tried again, or imported after
 * that;
 * an organization whose deploy of a release failed and wasn't restored to
 * the release before, whose restore was refused (it is left as the
 * failed deploy left it) or failed too (it may serve nothing, or still run the
 * release before, which it then names), or that deployed one
 * after that; a channel's rollout that halted (`since` it started or was
 * last resumed: each halt its own); a 429 that blocks the deployer token
 * `until` then; an organization set aside after platform faults in a
 * row (`since` its last deploy started: each time its own); and a notice
 * (src/alerts/notice.ts). Identifiers,
 * codes, counts and times, as the audit event has them, and an import's
 * error message, which is about the release CI built and never anything
 * written in Grasp: each code and message redacted and cut short
 * (`bounded`) before it's recorded.
 */
export const alertEventSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("import_failed"),
    releaseId: z.string(),
    code: z.enum(importRefusals).optional(),
    message: z.string(),
    retryAt: z.number().int(),
  }),
  z.object({
    kind: z.literal("import_refused"),
    releaseId: z.string(),
    code: z.custom<FinalImportRefusal>(isFinalRefusal),
    message: z.string(),
  }),
  z.object({
    kind: z.literal("imported"),
    releaseId: z.string(),
    failedAt: failedAtSchema,
  }),
  z.object({
    kind: z.literal("deploy_failed"),
    clientId: z.string(),
    releaseId: z.string(),
    code: z.string(),
    /** The failure's own words (the operation's `errorDetail`), where it has them. */
    detail: z.string().optional(),
    /** Put back on the release before, which it runs (`runs`) when that's known. */
    restored: z.literal(true).optional(),
    runs: z.string().optional(),
  }),
  z.object({
    kind: z.literal("restore_refused"),
    clientId: z.string(),
    releaseId: z.string(),
    code: z.string(),
    detail: z.string().optional(),
    /** Why going back was refused: the refusal's own code. */
    restoreCode: z.string().optional(),
  }),
  z.object({
    kind: z.literal("restore_failed"),
    clientId: z.string(),
    releaseId: z.string(),
    code: z.string(),
    detail: z.string().optional(),
    /** Why putting the release before back failed: its own code and words. */
    restoreCode: z.string().optional(),
    restoreDetail: z.string().optional(),
    /** The release it still runs whole, when that's sure (src/rollout/deploy.ts). */
    runs: z.string().optional(),
  }),
  z.object({
    kind: z.literal("deployed"),
    clientId: z.string(),
    releaseId: z.string(),
    failedAt: failedAtSchema,
  }),
  z.object({
    kind: z.literal("rollout_halted"),
    rolloutId: z.string(),
    channel: z.enum(channelIds),
    releaseId: z.string(),
    done: z.number().int(),
    failed: z.number().int(),
    since: z.number().int(),
  }),
  z.object({ kind: z.literal("rollout_blocked"), until: z.number().int() }),
  stableChangeSchema,
  channelOffSchema,
  z.object({
    kind: z.literal("setup_needs_person"),
    clientId: z.string(),
    /**
     * Why: its tries keep stopping (`stuck`), it stopped for something
     * Grasp can't fix by itself (`needs_person`), its release can't go
     * there (`release`: one that can resumes it), or it hasn't started for
     * what keeps it (`not_started`, src/hosting/placement.ts).
     */
    reason: z.enum(["stuck", "needs_person", "release", "not_started"]),
    code: z.string().optional(),
    /** When its episode started (src/hosting/attention.ts): each episode is told once. */
    since: z.number().int(),
  }),
  z.object({
    kind: z.literal("set_up"),
    clientId: z.string(),
    failedAt: failedAtSchema,
  }),
  z.object({
    kind: z.literal("deploy_set_aside"),
    clientId: z.string(),
    releaseId: z.string(),
    code: z.string(),
    since: z.number().int(),
  }),
]);
export type AlertEvent = z.infer<typeof alertEventSchema>;

const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" });

/** The most characters of a failure's code or message an alert carries. */
const MAX_TEXT_CHARS = 300;

/**
 * `text` as an alert may carry it to a service outside, or a log line: every
 * credential in it redacted (over the whole text, so one split across
 * lines is caught), then on one line and cut to `MAX_TEXT_CHARS`. A code
 * is meant to be short, but one that's a raw error message must not fill
 * a message, nor an error's message that holds a document.
 */
export const safeText = (text: string): string => {
  const characters = Array.from(
    graphemes.segment(redact(text).replaceAll(/\s+/gu, " ").trim()),
    ({ segment }) => segment
  );
  return characters.length <= MAX_TEXT_CHARS
    ? characters.join("")
    : `${characters.slice(0, MAX_TEXT_CHARS - 1).join("")}…`;
};

/**
 * `event` with its code or message, and the words that come with a
 * code, where it has them, made safe to send (`safeText`). Its whole
 * text stays in the log beside it.
 */
const bounded = (event: AlertEvent): AlertEvent => {
  if (event.kind === "import_failed" || event.kind === "import_refused") {
    return { ...event, message: safeText(event.message) };
  }
  const fields: Record<string, unknown> = { ...event };
  for (const field of ["code", "detail", "restoreCode", "restoreDetail"]) {
    const text = fields[field];
    if (typeof text === "string") {
      fields[field] = safeText(text);
    }
  }
  return alertEventSchema.parse(fields);
};

/** How long a change is tried before it's given up on: a day. */
const lifetimeMs = 24 * 60 * 60 * 1000;

const minuteMs = 60_000;

/**
 * When a change recorded at `changedAt` that `attempts` runs tried is due
 * again: at once, then after 1, 2, 4 … minutes, at most an hour between
 * tries, so a channel that's down for hours still gets it, and its
 * service isn't pressed every minute meanwhile.
 */
const dueAt = (changedAt: Date, attempts: number): number => {
  let due = changedAt.getTime();
  for (let tried = 0; tried < attempts; tried += 1) {
    due += Math.min(2 ** tried, 60) * minuteMs;
  }
  return due;
};

/**
 * When `event`, a failure, is told though what it's about fails already:
 * an organization's failed deploy, unless the failure told last says the
 * same in every word, each field the message is made from (its kind,
 * release, code and words, its restore's code and words, and the release
 * it still runs): a retry that fails for another reason, or a restore
 * that ends otherwise, is told too, while the same failure again is told
 * once; one of an organization's setup in a new episode (`since`). Any
 * failure is told once what it's about no longer fails. `event` is as
 * it's stored (`bounded`), so the same failure is the same text.
 */
const againWhen = (event: AlertEvent): SQL | undefined => {
  if (
    event.kind === "deploy_failed" ||
    event.kind === "restore_refused" ||
    event.kind === "restore_failed"
  ) {
    return or(
      eq(alerts.failing, false),
      sql`${alerts.event} IS NOT ${JSON.stringify(event)}`
    );
  }
  // A release's refusal for good is told over its failure, or over its
  // refusal for another reason; a failure over a refusal, of the manifest
  // written since in its place.
  if (event.kind === "import_refused") {
    return or(
      eq(alerts.failing, false),
      sql`NOT (json_extract(${alerts.event}, '$.kind') = 'import_refused' AND json_extract(${alerts.event}, '$.code') IS ${event.code})`
    );
  }
  if (event.kind === "import_failed") {
    return or(
      eq(alerts.failing, false),
      sql`json_extract(${alerts.event}, '$.kind') = 'import_refused'`
    );
  }
  if (event.kind === "setup_needs_person") {
    return or(
      eq(alerts.failing, false),
      sql`json_extract(${alerts.event}, '$.since') IS NOT ${event.since}`
    );
  }
  return eq(alerts.failing, false);
};

/**
 * What `event` is about, one row a thing, and whether it says that thing
 * fails. A halt and a block are each a thing of their own, told once and
 * never recovered: a rollout halted again after a resume is a new halt.
 */
const subjectOf = (event: AlertEvent): { key: string; failing: boolean } => {
  if (event.kind === "rollout_halted") {
    return { key: `halt:${event.rolloutId}:${event.since}`, failing: true };
  }
  if (event.kind === "rollout_blocked") {
    return { key: `blocked:${event.until}`, failing: true };
  }
  if (event.kind === "deploy_set_aside") {
    return { key: `aside:${event.clientId}:${event.since}`, failing: true };
  }
  if (event.kind === "setup_needs_person" || event.kind === "set_up") {
    return {
      key: `setup:${event.clientId}`,
      failing: event.kind === "setup_needs_person",
    };
  }
  if (event.kind === "stable_change" || event.kind === "alerts_off") {
    return { key: noticeKey(event), failing: true };
  }
  return "clientId" in event
    ? {
        key: `deploy:${event.clientId}`,
        failing: event.kind !== "deployed",
      }
    : {
        key: `import:${event.releaseId}`,
        failing: event.kind !== "imported",
      };
};

/**
 * The statements that record `event` at `now`, only while `when` holds
 * (always, without it), for a caller to put in the batch that makes what
 * it says so: a failure for `channels` (those switched on), a recovery
 * for exactly the channels its failure reached. What changes, as `alert`.
 */
export const alertStatements = (
  db: AdminDatabase,
  given: AlertEvent,
  {
    channels,
    now = new Date(),
    when = sql`1`,
  }: {
    channels: ReadonlySet<AlertChannel>;
    now?: Date;
    when?: SQL;
  }
): [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]] => {
  const event = bounded(given);
  const { key, failing } = subjectOf(event);
  if (failing) {
    const change = {
      failing,
      event: JSON.stringify(event),
      changedAt: now,
      pending: JSON.stringify([...channels]),
      attempts: 0,
      told: "[]",
    };
    return [
      db
        .insert(alerts)
        .select(
          sql`SELECT ${key}, 1, ${change.event}, ${now.getTime()}, ${change.pending}, 0, '[]' WHERE ${when}`
        )
        .onConflictDoUpdate({
          target: alerts.key,
          // An urgent failure in place of one told already keeps the
          // channels that took that one: its recovery goes to them too.
          set: {
            ...change,
            told: sql`CASE WHEN ${alerts.failing} THEN ${alerts.told} ELSE '[]' END`,
          },
          setWhere: againWhen(event),
        }),
    ];
  }
  const failed = and(eq(alerts.key, key), eq(alerts.failing, true), when);
  // The recovery goes to the channels its failure reached; a failure that
  // reached none goes with it.
  return [
    db
      .update(alerts)
      .set({
        failing,
        // With when it failed, which the recovery tells.
        event: sql`json_set(${JSON.stringify(event)}, '$.failedAt', ${alerts.changedAt})`,
        changedAt: now,
        pending: sql`${alerts.told}`,
        attempts: 0,
      })
      .where(and(failed, ne(alerts.told, "[]"))),
    db.delete(alerts).where(and(failed, eq(alerts.told, "[]"))),
  ];
};

/**
 * Records `event` at `now` when it changes the state of what it's about,
 * to be told by the next cron run: a first failure, or an urgent one
 * after any other, to the channels switched on now; a recovery
 * after one, to exactly the channels that took
 * the failure (one still waiting to take it gets neither), and dropped
 * with the failure, at once, when none took it: nobody was told it
 * failed. The same state again changes nothing; a recovery of something
 * not failing too. Logged, never thrown, when it can't be recorded.
 */
export const alert = async (
  db: AdminDatabase,
  given: AlertEvent,
  now = new Date()
): Promise<void> => {
  try {
    await db.batch(
      alertStatements(db, given, { channels: await switchedOn(db), now })
    );
  } catch (error) {
    log.error("alerts.not_recorded", {
      key: subjectOf(bounded(given)).key,
      error: error instanceof Error ? error.name : "unknown",
    });
  }
};

const pendingSchema = z.array(z.enum(alertChannelIds));

/**
 * Row `row`'s event, the channels it still has to tell, and those its
 * failure reached; null when it can't be read.
 */
const readStored = (
  row: typeof alerts.$inferSelect
): {
  event: AlertEvent;
  pending: AlertChannel[];
  told: AlertChannel[];
} | null => {
  try {
    return {
      event: alertEventSchema.parse(JSON.parse(row.event)),
      pending: pendingSchema.parse(JSON.parse(row.pending)),
      told: pendingSchema.parse(JSON.parse(row.told)),
    };
  } catch {
    return null;
  }
};

/** The organization `event` is about; null for a release, a rollout or a move of Stable. */
export const clientOf = (event: AlertEvent): string | null => {
  if ("clientId" in event) {
    return event.clientId;
  }
  return event.kind === "stable_change" &&
    event.change.action !== "channel.promote"
    ? event.change.clientId
    : null;
};

/** The organization `event` is about, as the deployer keeps it; null for a release, or one it doesn't hold. */
const organizationOf = async (
  db: AdminDatabase,
  event: AlertEvent
): Promise<AlertOrganization | null> => {
  const clientId = clientOf(event);
  if (clientId === null) {
    return null;
  }
  const [organization] = await db
    .select({ name: clients.name })
    .from(clients)
    .where(eq(clients.id, clientId));
  return organization ?? null;
};

/**
 * Saves `told` as the channels row `row`'s failure reached, while the row
 * still holds that change: whether it did.
 */
const saveTold = async (
  db: AdminDatabase,
  row: typeof alerts.$inferSelect,
  told: ReadonlySet<AlertChannel>
): Promise<boolean> => {
  const saved = await db
    .update(alerts)
    .set({ told: JSON.stringify([...told]) })
    .where(and(eq(alerts.key, row.key), eq(alerts.changedAt, row.changedAt)))
    .returning({ key: alerts.key });
  return saved.length > 0;
};

/** One recorded change as a run tells it. */
interface Delivery {
  row: typeof alerts.$inferSelect;
  /** Null when its row can't be read: nothing is sent of it. */
  facts: AlertFacts | null;
  /** The channels it still has to tell, and those its failure reached. */
  pending: readonly AlertChannel[];
  told: Set<AlertChannel>;
  /** The channels that refused it or can't send yet: tried again when due. */
  left: AlertChannel[];
  /** Changed since this run read it: left whole to the next run. */
  changed: boolean;
  /** Not due again yet (`dueAt`): left whole to its time. */
  waiting: boolean;
}

/** Row `row` as this run, at `now`, tells it. */
const deliveryOf = async (
  env: Env,
  db: AdminDatabase,
  row: typeof alerts.$inferSelect,
  now: Date
): Promise<Delivery> => {
  const stored = readStored(row);
  if (stored === null) {
    log.error("alerts.unreadable", { key: row.key });
  }
  return {
    row,
    facts:
      stored === null
        ? null
        : factsOf(env, {
            event: stored.event,
            organization: await organizationOf(db, stored.event),
            at: row.changedAt,
            toldAt: now,
          }),
    pending: stored?.pending ?? [],
    told: new Set(stored?.told),
    left: [],
    changed: false,
    waiting: false,
  };
};

/**
 * `deliveries` in the groups told in one message each: of one kind, and
 * an organization's on their own.
 */
const groupsOf = (deliveries: readonly Delivery[]): Delivery[][] => {
  const groups = new Map<string, Delivery[]>();
  for (const delivery of deliveries) {
    const event = delivery.facts?.event;
    if (event === undefined) {
      continue;
    }
    // Changes to Stable waiting together go as one message, a line each,
    // so a burst never presses the webhook's rate limit.
    const key =
      event.kind === "stable_change"
        ? event.kind
        : `${event.kind} ${"clientId" in event ? event.clientId : ""}`;
    groups.set(key, [...(groups.get(key) ?? []), delivery]);
  }
  return [...groups.values()];
};

/** The most changes to Stable one message lists. */
export const noticesPerMessage = 10;

/**
 * `groups` as the messages channel `channel` gets, each with how many of
 * its changes it lists: changes to Stable at most `noticesPerMessage` to
 * a message, so none outgrows what a channel takes. Discord gets as many
 * such messages as it takes; mail one, listing the first and counting the
 * rest. Every other kind as it was grouped, all listed.
 */
const boundedOf = (
  groups: readonly Delivery[][],
  channel: AlertChannel
): [Delivery[], number][] =>
  groups.flatMap((group): [Delivery[], number][] => {
    if (group[0]?.facts?.event.kind !== "stable_change") {
      return [[group, group.length]];
    }
    if (channel === "mail") {
      return [[group, Math.min(group.length, noticesPerMessage)]];
    }
    const parts: [Delivery[], number][] = [];
    for (let at = 0; at < group.length; at += noticesPerMessage) {
      const part = group.slice(at, at + noticesPerMessage);
      parts.push([part, part.length]);
    }
    return parts;
  });

/**
 * Tells `group` to channel `channel` (`send`) in one message. A
 * failure's channel is saved as told before the send, so a recovery
 * recorded while it's on its way goes to that channel too, and taken back
 * if it refuses: a run that dies in between tells that failure again,
 * never loses its recovery. Saved only while the row still holds this
 * change: one that changed since is left to the next run, and not sent.
 */
const tellGroup = async (
  env: Env,
  db: AdminDatabase,
  channel: AlertChannel,
  send: AlertSender,
  group: readonly Delivery[],
  shown = group.length
): Promise<void> => {
  const sending: Delivery[] = [];
  const facts: AlertFacts[] = [];
  for (const delivery of group) {
    if (delivery.row.failing) {
      delivery.told.add(channel);
      // oxlint-disable-next-line no-await-in-loop -- a handful a run
      if (!(await saveTold(db, delivery.row, delivery.told))) {
        // It recovered or changed since this run read it: the next run
        // tells what it holds now.
        delivery.changed = true;
        continue;
      }
    }
    if (delivery.facts !== null) {
      sending.push(delivery);
      facts.push(delivery.facts);
    }
  }
  const [first, ...rest] = facts.slice(0, shown);
  if (first === undefined) {
    return;
  }
  const refused = await send(
    messageOf(env, [first, ...rest], facts.length - 1 - rest.length)
  );
  if (refused === null) {
    return;
  }
  for (const delivery of sending) {
    log.warn("alerts.refused", {
      key: delivery.row.key,
      channel,
      code: refused,
    });
    delivery.left.push(channel);
    if (delivery.row.failing) {
      delivery.told.delete(channel);
      // oxlint-disable-next-line no-await-in-loop -- as above
      await saveTold(db, delivery.row, delivery.told);
    }
  }
};

/**
 * What's left of `delivery` once each channel had its turn: the channels
 * that refused it, tried again for a day (`lifetimeMs`), then given up on. A
 * change that recovered is gone once told, and so is one that can't be
 * read and told no channel. Saved only while the row still holds this
 * change.
 */
const settle = async (
  db: AdminDatabase,
  { row, left, facts }: Delivery,
  now: Date
): Promise<void> => {
  const notice = facts !== null && noticeKinds.has(facts.event.kind);
  const givenUp =
    left.length > 0 && now.getTime() - row.changedAt.getTime() >= lifetimeMs;
  if (givenUp) {
    log.error("alerts.given_up", { key: row.key, channels: left.join(",") });
  }
  const pending = givenUp ? [] : left;
  const still = and(
    eq(alerts.key, row.key),
    eq(alerts.changedAt, row.changedAt)
  );
  // A notice is gone once every channel it was for took it.
  await (pending.length === 0 && (!row.failing || notice)
    ? db.delete(alerts).where(still)
    : db
        .update(alerts)
        .set({ pending: JSON.stringify(pending), attempts: row.attempts + 1 })
        .where(still));
};

/**
 * Whether change `row` isn't due again yet at `now` (`dueAt`). One past
 * its day is tried once more, then given up on (`settle`).
 */
const isWaiting = (row: typeof alerts.$inferSelect, now: Date): boolean =>
  now.getTime() < dueAt(row.changedAt, row.attempts) &&
  now.getTime() - row.changedAt.getTime() < lifetimeMs;

/**
 * Tells the channels that are on and set up of each recorded change they
 * haven't been told yet: a pass at the end of each cron run, one run at a
 * time (the `alerts` lease, src/db/lease.ts), so runs that overlap never
 * send a change twice. A channel switched off since is passed over; one
 * that refuses it, isn't set up, or can't be read just now, keeps the
 * change, tried for a day, backing off. Changes of one kind go in one
 * message (`groupsOf`), and each message on its own: one that fails is
 * logged and the rest go on, its changes left to the next run. A notice
 * (src/alerts/notice.ts) goes to every channel set up, switched on or not.
 * Never throws.
 */
export const deliverAlerts = async (
  env: Env,
  now = new Date()
): Promise<void> => {
  const db = adminDatabase(env.DB);
  try {
    await withLease(db, "alerts", invocationLeaseMs, async () => {
      const rows = await db
        .select()
        .from(alerts)
        .where(ne(alerts.pending, "[]"));
      if (rows.length === 0) {
        return;
      }
      const senders = await onChannels(env);
      // A notice goes to every channel set up, whatever its switch.
      const noticeSenders = await setUpChannels(env);
      const deliveries: Delivery[] = [];
      for (const row of rows) {
        try {
          // oxlint-disable-next-line no-await-in-loop -- a handful a run
          deliveries.push(await deliveryOf(env, db, row, now));
        } catch (error) {
          log.error("alerts.delivery_failed", {
            key: row.key,
            error: error instanceof Error ? error.name : "unknown",
          });
        }
      }
      for (const delivery of deliveries) {
        delivery.waiting = isWaiting(delivery.row, now);
      }
      const passes: {
        channel: AlertChannel;
        send: AlertSender | null;
        notices: boolean;
      }[] = [
        ...[...senders].map(([channel, send]) => ({
          channel,
          send,
          notices: false,
        })),
        ...[...noticeSenders].map(([channel, send]) => ({
          channel,
          send,
          notices: true,
        })),
      ];
      for (const { channel, send, notices } of passes) {
        const due = deliveries.filter(
          (delivery) =>
            !delivery.changed &&
            !delivery.waiting &&
            delivery.facts !== null &&
            noticeKinds.has(delivery.facts.event.kind) === notices &&
            delivery.pending.includes(channel)
        );
        if (send === null) {
          for (const delivery of due) {
            log.warn("alerts.refused", {
              key: delivery.row.key,
              channel,
              code: "not_ready",
            });
            delivery.left.push(channel);
          }
          continue;
        }
        for (const [group, shown] of boundedOf(groupsOf(due), channel)) {
          try {
            // oxlint-disable-next-line no-await-in-loop -- one message at a time
            await tellGroup(env, db, channel, send, group, shown);
          } catch (error) {
            for (const delivery of group) {
              delivery.changed = true;
              log.error("alerts.delivery_failed", {
                key: delivery.row.key,
                error: error instanceof Error ? error.name : "unknown",
              });
            }
          }
        }
      }
      for (const delivery of deliveries) {
        if (delivery.changed || delivery.waiting) {
          continue;
        }
        try {
          // oxlint-disable-next-line no-await-in-loop -- a handful a run
          await settle(db, delivery, now);
        } catch (error) {
          log.error("alerts.delivery_failed", {
            key: delivery.row.key,
            error: error instanceof Error ? error.name : "unknown",
          });
        }
      }
    });
  } catch (error) {
    log.error("alerts.delivery_failed", {
      error: error instanceof Error ? error.name : "unknown",
    });
  }
};
