import { and, asc, eq } from "drizzle-orm";

import type { AdminDatabase } from "../db/act.ts";
import { auditEvents } from "../db/schema.ts";

/** When client `clientId` was added, as the audit log recorded it; null where it has no record of it. */
export const addedAt = async (
  db: AdminDatabase,
  clientId: string
): Promise<number | null> => {
  const [added] = await db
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
  return added?.at.getTime() ?? null;
};
