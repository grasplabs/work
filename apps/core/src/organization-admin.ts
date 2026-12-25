import { requireAdmin, roleErrors } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { activeMember } from "./auth/auth.ts";
import { memberMayAct } from "./auth/membership-sql.ts";

// Who changes the organization's own settings (organization.ts,
// organization-logo.ts): its admins; and who decides what is the
// company's alone (erasing a person, its opportunities): its own admins,
// never Grasp's staff.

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
 * Whether `userId` is an admin of the organization now: asked when a write
 * guarded by `activeMember` changed nothing, to tell "it already was so"
 * from "they stopped being an admin since their session was checked".
 */
export const stillAdmin = async (
  env: Env,
  userId: string
): Promise<boolean> => {
  const row = await drizzle(env.DB).get<{ admin: number }>(
    sql`SELECT ${activeMember(env, userId, ["admin"])} AS admin`
  );
  return row.admin === 1;
};
