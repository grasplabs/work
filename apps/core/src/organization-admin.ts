import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { activeMember } from "./auth/auth.ts";

// Who changes the organization's own settings (organization.ts,
// organization-logo.ts): its admins.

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
