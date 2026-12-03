/**
 * What a person at Grasp did to an organization in this admin, as the
 * prototype's admin kept it by hand (its trail, `TrailEntry`), read from
 * the admin's own audit log. Of everything the admin records, only
 * adding the client has an entry there (`made`): its deploys and
 * settings are the setup's, not the onboarding's.
 */
import "@tanstack/react-start/server-only";
import type { TrailEntry } from "@grasp-os/shared/admin/trail";
import { and, asc, eq } from "drizzle-orm";

import type { AdminDatabase } from "../db/act.ts";
import { auditEvents } from "../db/schema.ts";

/** Client `clientId`'s trail: when it was added, as the audit log recorded it. */
export const organizationTrail = async (
  db: AdminDatabase,
  clientId: string
): Promise<TrailEntry[]> => {
  const added = await db
    .select({ at: auditEvents.at })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.clientId, clientId),
        eq(auditEvents.action, "client.create")
      )
    )
    .orderBy(asc(auditEvents.at))
    .limit(1);
  return added.map(({ at }) => ({ at: at.getTime(), what: "made" }));
};
