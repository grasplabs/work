import { guestRole } from "@grasp-os/shared/roles";
import { and, eq, ne } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { members, users } from "../db/core/schema.ts";
import { inList } from "../db/d1.ts";

/**
 * The names of those of `ids` who are members now, by user ID. Someone
 * removed or erased keeps a user row, with a name, so only a membership
 * says they are still here; a guest's is no member's, and someone
 * suspended is still one.
 */
export const memberNamesOf = async (
  env: Pick<Env, "DB">,
  ids: readonly string[]
): Promise<Map<string, string>> => {
  if (ids.length === 0) {
    return new Map();
  }
  const rows = await drizzle(env.DB)
    .select({ id: users.id, name: users.name })
    .from(users)
    .innerJoin(members, eq(members.userId, users.id))
    .where(and(inList(users.id, ids), ne(members.role, guestRole)));
  return new Map(rows.map(({ id, name }) => [id, name]));
};
