/**
 * What the admin's Platform page reads beside the client grid
 * (`fetchClientGrid`, `fetchGridLive`): each channel's progress and its
 * promotion history (src/rollout/progress.ts), and what staff did
 * (`staffEvents`). All of it is what the admin recorded.
 */
import "@tanstack/react-start/server-only";
import { and, desc, inArray, ne } from "drizzle-orm";

import type { Staff } from "../access.ts";
import { adminDatabase } from "../db/act.ts";
import type { AdminDatabase } from "../db/act.ts";
import { auditEvents } from "../db/schema.ts";
import type { ApprovalView } from "../rollout/approval-views.ts";
import type { PromotionEvent } from "../rollout/channels.ts";
import { channelsProgress } from "../rollout/progress.ts";
import type { ChannelProgress } from "../rollout/progress.ts";

/**
 * What someone at Grasp does to the platform by hand, as the admin's
 * audit log names it: promoting a release, asking for or declining a
 * change that takes two people, retrying a channel or a
 * client's deploy, adding, moving, pinning or rotating a client, and
 * switching or testing an alert channel. The
 * admin's own jobs (actor `system`) and each deploy's steps aren't "done
 * here".
 */
export const staffActions = [
  "channel.promote",
  "approval.request",
  "approval.decline",
  "channel.retry",
  "client.retry",
  "client.create",
  "client.discard",
  "client.channel",
  "client.pin",
  "client.unpin",
  "client.rotate_secrets",
  "client.apply_settings",
  "client.sign_in",
  "client.sealed_secret",
  "client.teams_bot",
  "client.staff_window",
  "alerts.on",
  "alerts.off",
  "alerts.test",
] as const;
export type StaffAction = (typeof staffActions)[number];

/** How many of what staff did the page lists: the latest. */
export const staffEventLimit = 10;

/** One thing someone at Grasp did, as the audit log keeps it: identifiers only. */
export interface StaffEvent {
  id: string;
  at: Date;
  actor: string;
  action: StaffAction;
  clientId: string | null;
  target: string | null;
}

const isStaffAction = (action: string): action is StaffAction =>
  staffActions.some((each) => each === action);

/** The latest of what staff did, newest first. */
export const staffEvents = async (db: AdminDatabase): Promise<StaffEvent[]> => {
  const rows = await db
    .select({
      id: auditEvents.id,
      at: auditEvents.at,
      actor: auditEvents.actor,
      action: auditEvents.action,
      clientId: auditEvents.clientId,
      target: auditEvents.target,
    })
    .from(auditEvents)
    .where(
      and(
        ne(auditEvents.actor, "system"),
        inArray(auditEvents.action, [...staffActions])
      )
    )
    .orderBy(desc(auditEvents.at), desc(auditEvents.id))
    .limit(staffEventLimit);
  return rows.flatMap(({ action, ...row }) =>
    isStaffAction(action) ? [{ ...row, action }] : []
  );
};

/** What the Platform page reads of the channels and staff's actions. */
export interface PlatformData {
  /** Edge, Beta, Stable. */
  channels: ChannelProgress[];
  /** The latest changes of a channel's release, newest first (`historyShown`). */
  history: PromotionEvent[];
  /** What staff did, the latest first (`staffEvents`). */
  events: StaffEvent[];
  /** Every change that waits for a second staff member's approval, the oldest first. */
  approvals: ApprovalView[];
}

/** What the Platform page reads, as `reader` sees it. */
export const platformData = async (
  envOf: Env,
  reader: Staff
): Promise<PlatformData> => {
  const db = adminDatabase(envOf.DB);
  const [{ channels, history, approvals }, events] = await Promise.all([
    channelsProgress(envOf, reader),
    staffEvents(db),
  ]);
  return { channels, history, events, approvals };
};
