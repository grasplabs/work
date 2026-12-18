import { and, eq, max, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { captureGenerations } from "./db/core/schema.ts";

// Core's record of the captures people forgot (capture-forgetting.ts), as
// capture and every read of a person's own store consult it: which key an
// item's reads go to now, which keys' erasure is still owed, and each
// connection's consent revision. Reads of core's database alone, with
// nothing of the Brain's, so the Brain's own module may read it too
// (brain-host/access.ts).

/**
 * The key a capture first kept under `first` (`captureIdOf`) is kept
 * under in `generation` (capture-forgetting.ts): `first` itself in the
 * first, then `<first>/<generation>`. Each is a key of its own, never the
 * group of another (only the connection's is: `captureGroupOf`), so
 * erasing one leaves the next free, and disconnecting the connection
 * erases them all.
 */
export const captureKeyOf = (first: string, generation: number): string =>
  generation === 0 ? first : `${first}/${generation}`;

/**
 * The consent revision of `connectionId` (capture-forgetting.ts): the
 * highest its choices to keep a forgotten item again opened, 0 for none,
 * read from the one place every choice writes it, in one indexed step.
 * Taken before a call that may be kept is sent (connection-capture.ts
 * `captureRevisionOf`), so what a choice opened is told from a call
 * already under way as it was made by core's database alone, never by any
 * host's clock.
 */
export const consentRevisionOf = async (
  env: Pick<Env, "DB">,
  connectionId: string
): Promise<number> => {
  const [row] = await drizzle(env.DB)
    .select({ revision: max(captureGenerations.revision) })
    .from(captureGenerations)
    .where(eq(captureGenerations.connectionId, connectionId));
  return row?.revision ?? 0;
};

/**
 * The key a read of what `first` names (`captureIdOf`) is kept under now,
 * given the consent revision of its connection seen before its call was
 * sent (`seen`, `consentRevisionOf`; undefined when it couldn't be read):
 * its generation's (capture-forgetting.ts), or undefined to keep it
 * nowhere. Nowhere while its person has it forgotten, and nowhere for a
 * read whose call may predate the choice that opened its generation: one
 * that saw a revision below the one the choice wrote, or none at all. So a
 * read already under way as they chose, however its hosts' clocks run, is
 * never kept in the generation the choice opened. An item never forgotten
 * is kept as ever, a revision seen or not.
 */
export const captureIdAt = async (
  env: Pick<Env, "DB">,
  first: string,
  seen: number | undefined
): Promise<string | undefined> => {
  const [row] = await drizzle(env.DB)
    .select({
      generation: captureGenerations.generation,
      forgotten: captureGenerations.forgotten,
      revision: captureGenerations.revision,
    })
    .from(captureGenerations)
    .where(eq(captureGenerations.sourceId, first));
  if (row === undefined) {
    return first;
  }
  if (row.forgotten || seen === undefined || seen < row.revision) {
    return undefined;
  }
  return captureKeyOf(first, row.generation);
};

/**
 * Of `personId`'s captures through `connectionIds`, the keys whose
 * forgetting is recorded and whose erasure is still owed
 * (capture-forgetting.ts): withheld from every read of their own store
 * until it is done. Only those rows, by an index that holds them alone.
 */
export const owedForgetsOf = async (
  env: Pick<Env, "DB">,
  personId: string,
  connectionIds: readonly string[]
): Promise<string[]> => {
  if (connectionIds.length === 0) {
    return [];
  }
  const rows = await drizzle(env.DB)
    .select({
      first: captureGenerations.sourceId,
      generation: captureGenerations.generation,
    })
    .from(captureGenerations)
    .where(
      and(
        sql`${captureGenerations.erasing} = 1`,
        eq(captureGenerations.personId, personId),
        sql`${captureGenerations.connectionId} IN (SELECT value FROM json_each(${JSON.stringify(connectionIds)}))`
      )
    );
  return rows.map(({ first, generation }) => captureKeyOf(first, generation));
};
