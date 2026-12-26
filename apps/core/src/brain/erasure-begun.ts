import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { personErasures } from "../db/core/schema.ts";
import { inList } from "../db/d1.ts";

// Whether a person's erasure has begun, by core's own record of it: from
// then on nothing new of theirs reaches the Brain.

/**
 * Of `personIds`, those whose erasure core's records say has begun: one
 * statement however many, the list bound as one value.
 */
export const erasuresBegun = async (
  env: Pick<Env, "DB">,
  personIds: readonly string[]
): Promise<Set<string>> => {
  if (personIds.length === 0) {
    return new Set();
  }
  const rows = await drizzle(env.DB)
    .select({ userId: personErasures.userId })
    .from(personErasures)
    .where(inList(personErasures.userId, [...new Set(personIds)]));
  return new Set(rows.map(({ userId }) => userId));
};

/** Whether core's records say `personId`'s erasure has begun. */
export const erasureBegun = async (
  env: Pick<Env, "DB">,
  personId: string
): Promise<boolean> => {
  const erasure = await drizzle(env.DB)
    .select({ userId: personErasures.userId })
    .from(personErasures)
    .where(eq(personErasures.userId, personId))
    .get();
  return erasure !== undefined;
};
