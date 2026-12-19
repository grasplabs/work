import { and, desc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { captureConsents, captureGenerations } from "./db/core/schema.ts";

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
 * The key that records a choice to keep the item `first` names again from
 * generation `generation - 1` (capture-forgetting.ts `allowCapture`): erased
 * in both of the Brain's stores before the choice is written in core's
 * database, so the Brain, which a restore of core's database alone never
 * moves back, still knows a choice opened `generation` once core's record
 * of it is lost. Never a source's key: nothing is kept under it, and no key
 * a person names has its shape (connection-capture-key.ts `captureKeyParts`).
 */
export const choiceKeyOf = (first: string, generation: number): string =>
  `${captureKeyOf(first, generation)}/chosen`;

/**
 * The key that records the retirement of the item `first` names in
 * `generation` (capture-forgetting.ts `opened`: a generation a choice
 * opened whose record core's database lost, recorded forgotten by the
 * choice after it): erased in both of the Brain's stores before that
 * generation's own key is, so a restore of core's database alone to before
 * the retirement still tells it from a forget, which writes none. Never a
 * source's key, as `choiceKeyOf`.
 */
export const retiredKeyOf = (first: string, generation: number): string =>
  `${captureKeyOf(first, generation)}/retired`;

/**
 * The key that records its person's forget of the item `first` names in
 * `generation` (capture-forgetting.ts `forgetCapture`): erased in both of
 * the Brain's stores after that generation's own key, by every forget, so a
 * restore of core's database alone still tells a generation its person
 * forgot after a choice retired it (`retiredKeyOf`) from one only retired:
 * the choice that retired it never goes on past their forget. Never a
 * source's key, as `choiceKeyOf`.
 */
export const forgottenKeyOf = (first: string, generation: number): string =>
  `${captureKeyOf(first, generation)}/forgotten`;

/**
 * A connection's consent as a call through it saw it just before it was
 * sent (connection-capture.ts `captureConsentOf`): the revision of its
 * latest choice to keep a forgotten item again, and the random token that
 * choice drew (`capture_consents`, capture-forgetting.ts `allowCapture`);
 * 0 and "" for none.
 */
export interface Consent {
  revision: number;
  consent: string;
}

/** A connection no choice was made on. */
export const noChoice: Consent = { revision: 0, consent: "" };

/**
 * The consent of `connectionId` now (`Consent`): its latest choice, the
 * highest revision of its record, in one indexed step.
 */
export const consentOf = async (
  env: Pick<Env, "DB">,
  connectionId: string
): Promise<Consent> => {
  const [row] = await drizzle(env.DB)
    .select({
      revision: captureConsents.revision,
      consent: captureConsents.consent,
    })
    .from(captureConsents)
    .where(eq(captureConsents.connectionId, connectionId))
    .orderBy(desc(captureConsents.revision))
    .limit(1);
  return row ?? noChoice;
};

/**
 * The key a read of what `first` names (`captureIdOf`) through
 * `connectionId` is kept under now, given the consent of its connection
 * seen before its call was sent (`seen`, `consentOf`; undefined when it
 * couldn't be read): its generation's (capture-forgetting.ts), or
 * undefined to keep it nowhere. Nowhere for a read whose consent wasn't
 * read, and nowhere while its person has it forgotten. An item with no
 * row (never forgotten, as core's database says) goes to its first key:
 * no choice opens that key, and one a forget closed (a row core's
 * database lost in a restore) stays closed in the Brain, which refuses
 * the read. An item with a row is kept only if the choice that opened its
 * generation was made before the call was sent (its revision no later
 * than the one the call saw), and only while the revision the call saw
 * still holds the token it saw (`capture_consents`, never changed once
 * written): so a choice on another item of the connection, however often
 * made since, never costs a read under way its item, while a read whose
 * call may predate its own item's choice, or saw a choice core's database
 * lost in a restore (whose revisions then repeat, and tokens never), is
 * kept nowhere, however its hosts' clocks run. Its row and the choice the
 * call saw in one batch, each by its key.
 */
export const captureIdAt = async (
  env: Pick<Env, "DB">,
  { connectionId, first }: { connectionId: string; first: string },
  seen: Consent | undefined
): Promise<string | undefined> => {
  if (seen === undefined) {
    return undefined;
  }
  const db = drizzle(env.DB);
  const [[row], [saw]] = await db.batch([
    db
      .select({
        generation: captureGenerations.generation,
        forgotten: captureGenerations.forgotten,
        revision: captureGenerations.revision,
      })
      .from(captureGenerations)
      .where(eq(captureGenerations.sourceId, first)),
    db
      .select({ consent: captureConsents.consent })
      .from(captureConsents)
      .where(
        and(
          eq(captureConsents.connectionId, connectionId),
          eq(captureConsents.revision, seen.revision)
        )
      ),
  ]);
  if (row === undefined) {
    return first;
  }
  if (
    row.forgotten ||
    row.revision > seen.revision ||
    (saw?.consent ?? "") !== seen.consent
  ) {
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
