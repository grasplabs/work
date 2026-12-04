/**
 * Alerts that tell staff what someone did, so no account acts quietly
 * (src/alerts/alert.ts): a change to what Stable's organizations run, and
 * an alert channel switched off. Each is recorded in the same batch as
 * what it tells (`noticeAlert`), for every channel set up whatever its
 * switch (the one switched off, for that), and delivered for up to a day,
 * backing off, rather than given up after a few runs (`noticeDueAt`).
 */
import "@tanstack/react-start/server-only";
import { channelIds } from "@grasp-os/shared/deployer/channel-ids";
import { alertChannelIds } from "@grasp-os/shared/deployer/platform";
import type { AlertChannel } from "@grasp-os/shared/deployer/platform";
import { sql } from "drizzle-orm";
import { z } from "zod";

import type { AdminDatabase } from "../db/act.ts";
import { alerts } from "../db/schema.ts";

/** A change to what Stable's organizations run, by `by` (a staff member, or `system`). */
export const stableChangeSchema = z.object({
  kind: z.literal("stable_change"),
  changeId: z.string(),
  change: z.discriminatedUnion("action", [
    z.object({
      action: z.literal("channel.promote"),
      fromReleaseId: z.string().nullable(),
      releaseId: z.string(),
    }),
    z.object({
      action: z.literal("client.pin"),
      clientId: z.string(),
      fromReleaseId: z.string().nullable(),
      releaseId: z.string().nullable(),
    }),
    z.object({
      action: z.literal("client.channel"),
      clientId: z.string(),
      channel: z.enum(channelIds),
      toChannel: z.enum(channelIds),
    }),
    z.object({
      action: z.literal("client.outside_window"),
      clientId: z.string(),
      releaseId: z.string(),
      /** It runs that release already: the deploy delivers new shared secrets. */
      redeploy: z.boolean(),
    }),
  ]),
  by: z.string(),
});

/** Alert channel `channel` switched off, by staff member `by`, at `at` (epoch ms). */
export const channelOffSchema = z.object({
  kind: z.literal("alerts_off"),
  channel: z.enum(alertChannelIds),
  by: z.string(),
  at: z.number().int(),
});

export type NoticeEvent =
  | z.infer<typeof stableChangeSchema>
  | z.infer<typeof channelOffSchema>;

/** The kinds that are notices. */
export const noticeKinds: ReadonlySet<string> = new Set([
  "stable_change",
  "alerts_off",
]);

/** Notice `event`'s row: each its own. */
export const noticeKey = (event: NoticeEvent): string =>
  event.kind === "stable_change"
    ? `stable:${event.changeId}`
    : `off:${event.channel}:${event.at}`;

/** The channels notice `event` goes to: every one for a change to Stable, the one switched off for that. */
const channelsOf = (event: NoticeEvent): readonly AlertChannel[] =>
  event.kind === "stable_change" ? alertChannelIds : [event.channel];

/**
 * Notice `event`, recorded at `now`, as a statement for the batch that
 * does what it tells, right after its audit event: recorded only when
 * that audit event was (`changes()`), so nothing it tells happens unseen,
 * nor is told without having happened.
 */
export const noticeAlert = (db: AdminDatabase, event: NoticeEvent, now: Date) =>
  db
    .insert(alerts)
    .select(
      sql`SELECT ${noticeKey(event)}, 1, ${JSON.stringify(event)}, ${now.getTime()}, ${JSON.stringify(channelsOf(event))}, 0, '[]' WHERE changes() > 0`
    );

/** How long a notice is tried before it's given up on: a day. */
export const noticeLifetimeMs = 24 * 60 * 60 * 1000;

const minuteMs = 60_000;

/**
 * When a notice recorded at `changedAt` that `attempts` runs tried is due
 * again: at once, then after 1, 2, 4 … minutes, at most an hour between
 * tries, so a channel that's down for hours still gets it, and its
 * service isn't pressed every minute meanwhile.
 */
export const noticeDueAt = (changedAt: Date, attempts: number): number => {
  let due = changedAt.getTime();
  for (let tried = 0; tried < attempts; tried += 1) {
    due += Math.min(2 ** tried, 60) * minuteMs;
  }
  return due;
};
