import { requireAdmin, roleErrors } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { activeMember, memberMayAct } from "./auth/membership-sql.ts";

// That someone is an admin of the organization as a write lands, whatever
// their session said a moment ago: for everything only its admins change
// (`stillAdminSql`); and for what is the company's alone to decide (erasing
// a person, its opportunities), its own admins, never Grasp's staff
// (`companyAdmin`).

/**
 * Refuses anyone but one of the company's own admins, with
 * `role.forbidden`: Grasp's staff too, who act as one. Answers that they
 * still are one, as SQL, for the statement of the write to hold, as their
 * session may be a moment old.
 */
export const companyAdmin = (by: Identity): SQL => {
  requireAdmin(by);
  if (by.staff) {
    throw roleErrors.create("role.forbidden");
  }
  return memberMayAct(by.userId, ["admin"]);
};

/**
 * That `by` is still an active admin of the organization, as SQL: part of
 * the very statement that makes an admin's change, so an admin demoted or
 * removed after their session was checked changes nothing.
 */
export const stillAdminSql = (
  env: Pick<Env, "SIGN_IN">,
  by: { userId: string }
): SQL => activeMember(env, by.userId, ["admin"]);

/**
 * Whether `userId` is an admin of the organization now: asked when a write
 * guarded by `stillAdminSql` changed nothing, to tell "it already was so"
 * from "they stopped being an admin since their session was checked".
 */
export const stillAdmin = async (
  env: Env,
  userId: string
): Promise<boolean> => {
  const row = await drizzle(env.DB).get<{ admin: number }>(
    sql`SELECT ${stillAdminSql(env, { userId })} AS admin`
  );
  return row.admin === 1;
};

/**
 * Refuses with `role.forbidden` unless `by` is an admin of the
 * organization now (`stillAdmin`).
 */
export const requireStillAdmin = async (
  env: Env,
  by: { userId: string }
): Promise<void> => {
  if (!(await stillAdmin(env, by.userId))) {
    throw roleErrors.create("role.forbidden");
  }
};
