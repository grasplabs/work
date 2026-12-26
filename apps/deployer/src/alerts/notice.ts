/**
 * Alerts that tell staff what someone did, so no account acts quietly
 * (src/alerts/alert.ts): a change to what Stable's organizations run, and
 * an alert channel switched off. Each is recorded in the same batch as
 * what it tells (`noticeAlert`), for every channel set up whatever its
 * switch (the one switched off, for that).
 */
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
