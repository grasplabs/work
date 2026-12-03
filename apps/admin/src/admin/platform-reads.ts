/**
 * What the admin's Platform page reads beside the client grid
 * (`fetchClientGrid`, `fetchGridLive`): each channel's progress and its
 * promotion history (src/rollout/progress.ts), and what staff did
 * (`staffEvents`). All of it is what the admin recorded.
 */
import "@tanstack/react-start/server-only";
import { staffActions } from "@grasp-os/shared/deployer/platform";
import type {
  PlatformData,
  StaffAction,
  StaffEvent,
} from "@grasp-os/shared/deployer/platform";
import { and, desc, inArray, ne } from "drizzle-orm";

import { adminDatabase } from "../db/act.ts";
import type { AdminDatabase } from "../db/act.ts";
import { auditEvents } from "../db/schema.ts";
import { importFailures } from "../releases/queries.ts";
import { channelsProgress } from "../rollout/progress.ts";

/** How many of what staff did the page lists: the latest. */
export const staffEventLimit = 10;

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

/** What the Platform page reads. */
export const platformData = async (envOf: Env): Promise<PlatformData> => {
  const db = adminDatabase(envOf.DB);
  const [{ channels, history }, events, failures] = await Promise.all([
    channelsProgress(envOf),
    staffEvents(db),
    importFailures(db),
  ]);
  return { channels, history, events, importFailures: failures };
};
