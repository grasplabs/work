import { and, isNull, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";

import type { Acting } from "./auth/identity.ts";
import { triggerResources } from "./db/core/schema.ts";
import { revokedWith } from "./permissions/permissions.ts";

/**
 * The statements deleting, for `by`, the triggers `which` finds (a
 * condition on `trigger_resources`): the one way a trigger goes, alone
 * (trigger-resources.ts `deleteTriggerResource`) or with the workflow it
 * starts (workflow-deletion.ts `deleteWorkflowResource`). Each live one
 * starts nothing more and gives up its address, for mail to it to bounce
 * (email-addresses.ts); the Clock's schedule run reads only live triggers
 * (workflows/schedule-triggers.ts), and a deleted one counts against
 * nobody's triggers. Their permissions, asked for or granted, are revoked
 * by `by` in the same batch, each audited (`revokedWith`), so no request
 * of a trigger that is gone waits for an admin. None lands after: a
 * request names only a live trigger (`requestPermission`).
 *
 * `deleted` first, then `revoked`, so the caller can audit the deletion
 * right after the statement that made it.
 */
export const triggersDeleted = (
  db: DrizzleD1Database,
  by: Acting,
  which: SQL
) => ({
  deleted: db
    .update(triggerResources)
    .set({ deletedAt: new Date(), emailAddress: null })
    .where(and(which, isNull(triggerResources.deletedAt))),
  revoked: revokedWith(
    db,
    by,
    sql`SELECT ${triggerResources.id} FROM ${triggerResources} WHERE ${which}`
  ),
});
