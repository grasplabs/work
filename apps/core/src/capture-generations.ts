import { and, desc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";

import { captureGenerations } from "./db/core/schema.ts";

// Core's record of the captures people forgot (capture-forgetting.ts), as
// capture and every read of a person's own store consult it: which key an
// item's reads go to now, which keys' erasure is still owed, and each
// connection's consent. Reads of core's database alone, with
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
 * The latest choice on `connectionId` (capture-forgetting.ts) to keep a
 * forgotten item again, as SQL: its row, the one of the highest consent
 * revision, in one indexed step.
 */
const latestChoiceOf = (db: DrizzleD1Database, connectionId: string) =>
  db
    .select({ consent: captureGenerations.consent })
    .from(captureGenerations)
    .where(eq(captureGenerations.connectionId, connectionId))
    .orderBy(desc(captureGenerations.revision))
    .limit(1);

/**
 * The consent of `connectionId` now: the token its latest choice to keep
 * a forgotten item again wrote, random and its own (capture-forgetting.ts
 * `allowCapture`), "" for none. Taken before a call that may be kept is
 * sent (connection-capture.ts `captureConsentOf`) and compared as its
 * read is kept (`captureIdAt`): a revision alone may repeat once core's
 * database is restored and a choice made again, a token never does.
 */
export const consentOf = async (
  env: Pick<Env, "DB">,
  connectionId: string
): Promise<string> => {
  const [row] = await latestChoiceOf(drizzle(env.DB), connectionId);
  return row?.consent ?? "";
};

/**
 * The key a read of what `first` names (`captureIdOf`) through
 * `connectionId` is kept under now, given the consent of its connection
 * seen before its call was sent (`seen`, `consentOf`; undefined when it
 * couldn't be read): its generation's (capture-forgetting.ts), or
 * undefined to keep it nowhere. Nowhere for a read whose consent wasn't
 * read, and nowhere while its person has it forgotten. An item with no
 * row (never forgotten, as core's database says) goes to its first key
 * whatever choice on another item crossed its call: no choice opens that
 * key, and one a forget closed (a row core's database lost in a restore)
 * stays closed in the Brain, which refuses the read. Any item with a row
 * is kept nowhere for a read whose call crossed a change of the
 * connection's consent (a choice made, or one core's database lost in a
 * restore): what is kept is optional, so a read that may predate the
 * choice it would be kept under, however its hosts' clocks run, is kept
 * nowhere. Its row and the connection's consent in one batch.
 */
export const captureIdAt = async (
  env: Pick<Env, "DB">,
  { connectionId, first }: { connectionId: string; first: string },
  seen: string | undefined
): Promise<string | undefined> => {
  const db = drizzle(env.DB);
  const [[row], [latest]] = await db.batch([
    db
      .select({
        generation: captureGenerations.generation,
        forgotten: captureGenerations.forgotten,
      })
      .from(captureGenerations)
      .where(eq(captureGenerations.sourceId, first)),
    latestChoiceOf(db, connectionId),
  ]);
  if (seen === undefined) {
    return undefined;
  }
  if (row === undefined) {
    return first;
  }
  if (seen !== (latest?.consent ?? "") || row.forgotten) {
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
