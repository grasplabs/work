import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { orgSettings } from "../db/core/schema.ts";

// Whether Grasp's staff may sign in and act here: the organization's own
// switch, as its admins set it under Settings › Workspace and
// organization/settings.ts keeps it, a row of `org_settings` under
// `staff_access`. On until an admin turns it off, so a deployment that never
// set it needs no row. One fact, one owner: Grasp's admin holds no copy of it,
// and nothing about it reaches core through its deployment config.
//
// While it is on, a staff member signed in through Grasp's Workspace is an
// admin here (membership-sql.ts `activeMember`, auth/identity.ts
// `memberReads`), marked as staff in their session and the audit log, and
// Grasp's admin may act (its kickoff, commands and opportunity deck) and
// read the organization's snapshot. Off, none of it: staff are refused at
// sign-in, signed out at once (organization/settings.ts), and whatever acts as
// one of them stops in the same statement that checks it.

/** The `org_settings` kind the switch is kept under. */
export const staffAccessKind = "staff_access";

/**
 * Whether Grasp's staff may be here now, as a SQL condition a read or a
 * write holds as it lands: true unless an admin turned it off. Values are
 * only ever written checked (organization/settings.ts), so its JSON always
 * reads. Its kind is a literal, not a bound value, as it goes into every check
 * of who acts (auth/membership-sql.ts), many to a statement.
 */
export const staffAccessOnSql = sql`NOT EXISTS (
  SELECT 1 FROM ${orgSettings}
  WHERE ${orgSettings.kind} = ${sql.raw(`'${staffAccessKind}'`)}
    AND json_extract(${orgSettings.value}, '$.on') = 0
)`;

/** Whether Grasp's staff may be here now (`staffAccessOnSql`). */
export const staffAccessOn = async (env: Pick<Env, "DB">): Promise<boolean> => {
  const row = await drizzle(env.DB).get<{ on: number }>(
    sql`SELECT ${staffAccessOnSql} AS "on"`
  );
  return row.on === 1;
};
