import { brainErrors } from "@grasp-os/shared/brain";
import { connectionOwnersSchema } from "@grasp-os/shared/connections";
import { errorName, log } from "@grasp-os/shared/log";
import { and, asc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { auditedBatch, outboxedIfChanged } from "./audit-outbox.ts";
import { erasureBegan, memberMayAct } from "./auth/membership-sql.ts";
import {
  eraseSource,
  isBrainRestoring,
  ownCaptureKeyState,
} from "./brain/index.ts";
import { disconnectedSql } from "./brain/sync/rows.ts";
import {
  connectionOfCapture,
  mayHoldCapturesOf,
} from "./connection-capture-key.ts";
import { connectionAccessOf } from "./connection-owners.ts";
import { forgottenCaptures } from "./db/core/schema.ts";
import { insertWhere } from "./db/insert-where.ts";

// Forgetting one capture (GRA-2668, of GRA-1876; the threat model is on
// the issue). A capture is what a person's agent or run read through
// their own connection, kept in their own store alone
// (connection-capture.ts). Its key names the connection, the person, the
// tool and the item, hashed (connection-capture-key.ts `captureIdOf`), so
// the same item read again by the same tool, through the same connection,
// for the same person, lands on the same key. That key is all a forget
// covers, and a forget is final: the key stays closed in the Brain, so
// every later read of the item is refused there (`erased`). The way back
// is disconnecting the account and connecting it again, which makes a new
// connection, and so new keys.
//
// - Recorded first, then erased. The record is core's row of the key
//   (`forgotten_captures`, its erasure owed), with its audit event in the
//   same batch, written once and only for a key their own store knows.
//   While its erasure is owed, nothing of the key is served: every read of
//   their own store withholds it (brain/access.ts `owedForgetsOf`:
//   searches, reads, pins and exports alike), what is read again
//   meanwhile included, which goes with the rest. Then the key is erased
//   (`eraseSource`): every version, its passages and vectors, queued work
//   and any export holding it, in their own store, then in the shared
//   store's ledger, so a restore of an older copy erases it again. A
//   capture keeps no memories (it is added without `said`), so none are
//   drawn to erase. Only once both returned is the erasure recorded done
//   (`erasing` cleared), and only then does the forget answer. An erasure
//   that failed or was cut off is finished by the clock
//   (`completeOwedForgets`), or by asking again.
// - Recorded only while the person may act, their erasure hasn't begun,
//   and no disconnect of the connection was drained (brain/sync/rows.ts
//   `disconnectedSql`, written by that drain before it erases the connection's
//   captures, and kept for good) or, as connect says, is about to be.
// - Only the person's own captures, through a connection connect says is
//   theirs and of the kind capture keeps reads from (`mayHoldCapturesOf`),
//   asked again at each call. A key that names anything else, or that
//   their own store doesn't hold and they never forgot, is answered as one
//   that isn't there (`brain.forget_missing`), alike: someone else's
//   capture is in their own store, which no one else's call reaches.
// - Only that key: what another tool read of the same item, what was read
//   through another connection, another person's capture of it, a shared
//   connection's record of it (`connected`) and what Brain sync copied of
//   it (`sync`, keyed by sync's own item IDs, not tools') are kept by their
//   own rules and stay.
// - Audited by IDs alone: the connection, and the capture's key, a hash.
//
// A restore of core's database to before a forget loses its record, not
// the erasure: the key stays closed in the Brain, and forgetting it again
// records and erases it again. Known, and accepted: a forget neither store
// had erased by then is lost with its record, and its key served again, as
// before the forget, until its person forgets it again.

/** What a person names: a source of the Sources page. */
const sourceSchema = z.object({
  producer: z.literal("capture"),
  id: z.string(),
});

/** That nothing the person may forget is there, alike for every reason. */
const missing = (): Error => brainErrors.create("brain.forget_missing");

/**
 * The connection of the capture `source` names, read once, before anything
 * is asked; undefined for any other source, or a connection ID connect
 * doesn't take (its own check of what it is asked, an ID's length
 * included), so connect never refuses the call.
 */
const namedCaptureOf = (
  source: unknown
): { key: string; connectionId: string } | undefined => {
  const named = sourceSchema.safeParse(source);
  if (!named.success) {
    return undefined;
  }
  const key = named.data.id;
  const connectionId = connectionOfCapture(key);
  return connectionId !== undefined &&
    connectionOwnersSchema.safeParse([connectionId]).success
    ? { key, connectionId }
    : undefined;
};

type Forgotten = typeof forgottenCaptures.$inferSelect;

/**
 * Erases the capture `row` records forgotten, reason `deleted`, from its
 * person's own store, then the shared store's ledger (`eraseSource`), then
 * records it done. Throws, owing it still, when a store failed.
 */
const erased = async (
  env: Env,
  { sourceId, personId }: Pick<Forgotten, "sourceId" | "personId">
): Promise<void> => {
  await eraseSource(env, {
    source: { producer: "capture", id: sourceId },
    readers: { kind: "owner", personId },
    reason: "deleted",
  });
  await drizzle(env.DB)
    .update(forgottenCaptures)
    .set({ erasing: false })
    .where(eq(forgottenCaptures.sourceId, sourceId));
};

/**
 * Forgets `source`, one of `personId`'s own captures, for good: records
 * it, then erases it from both of the Brain's stores (the header). Answers
 * only once that is done. Safe to repeat, also at once and once connect
 * says its connection is disconnected: a key they forgot answers alike
 * each time and is recorded once. Throws `brain.forget_missing` for
 * anything else, and what the Brain throws when the erasure failed:
 * recorded all the same, nothing of it is served, and the clock finishes
 * it.
 */
export const forgetCapture = async (
  env: Env,
  personId: string,
  source: unknown
): Promise<void> => {
  // Asked alike whatever was named, and refused in one place for every
  // reason, so no answer tells someone else's capture from no one's.
  const named = namedCaptureOf(source);
  const [owner] = await (named === undefined
    ? Promise.resolve([])
    : connectionAccessOf(env, [named.connectionId]));
  if (
    named === undefined ||
    owner === undefined ||
    !mayHoldCapturesOf(owner, personId)
  ) {
    throw missing();
  }
  const { key, connectionId } = named;
  // Their store first, then core's row: a key a forget beside this one
  // erased meanwhile is read with its record.
  const state = await ownCaptureKeyState(env, {
    personId,
    source: { producer: "capture", id: key },
  });
  const db = drizzle(env.DB);
  // Nothing new is written for a connection a disconnect closes, or is
  // about to: its drain erases the rest.
  if (state !== "free" && owner.status !== "disconnected") {
    await auditedBatch(env, db, [
      insertWhere(
        db,
        forgottenCaptures,
        {
          sourceId: key,
          personId,
          connectionId,
          erasing: true,
          triedAt: null,
        },
        sql`NOT ${disconnectedSql(connectionId)} AND NOT ${erasureBegan(personId)} AND ${memberMayAct(personId)}`
      ).onConflictDoNothing(),
      outboxedIfChanged(db, {
        actor: { type: "person", userId: personId },
        action: "brain.capture.forgotten",
        target: { type: "connection", id: connectionId },
        detail: { source: key },
      }),
    ]);
  }
  const [row] = await db
    .select()
    .from(forgottenCaptures)
    .where(
      and(
        eq(forgottenCaptures.sourceId, key),
        eq(forgottenCaptures.personId, personId)
      )
    );
  if (row === undefined) {
    throw missing();
  }
  if (state === "held" || row.erasing) {
    await erased(env, row);
  }
};

/**
 * Most owed erasures one run of the clock finishes, at most four calls each
 * (its mark, their own store, the shared store, its record), two of them to
 * the Brain: about 200 Brain calls and 400 subrequests, with the read that
 * lists them, on top of the shares the shared erasures and Brain sync take
 * (shared-reads.ts `brainCallsPerTick`), out of the room the raised limit
 * leaves the clock's other tasks.
 */
const owedForgetsPerTick = 100;

/**
 * Finishes the erasures recorded forgets still owe (`erased`), a run's
 * share at a time, so one that failed or was cut off ends without anyone
 * asking again: those never tried by the clock first, then the one tried
 * longest ago, each noted as tried at `at` just before its own try, so a
 * few that keep failing, or hang past the clock's time, go to the back and
 * never keep the rest waiting. One finished meanwhile is left. One that
 * fails again is logged and left for a later run. The clock calls it.
 * Answers how many failed.
 */
export const completeOwedForgets = async (
  env: Env,
  at: Date
): Promise<number> => {
  const db = drizzle(env.DB);
  const owed = await db
    .select()
    .from(forgottenCaptures)
    .where(sql`${forgottenCaptures.erasing} = 1`)
    .orderBy(asc(forgottenCaptures.triedAt), asc(forgottenCaptures.sourceId))
    .limit(owedForgetsPerTick);
  let failed = 0;
  for (const row of owed) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- one erasure at a time
      const marked = await db
        .update(forgottenCaptures)
        .set({ triedAt: at })
        .where(
          and(
            eq(forgottenCaptures.sourceId, row.sourceId),
            sql`${forgottenCaptures.erasing} = 1`
          )
        )
        .returning({ sourceId: forgottenCaptures.sourceId });
      if (marked.length > 0) {
        // oxlint-disable-next-line no-await-in-loop -- one erasure at a time
        await erased(env, row);
      }
    } catch (error) {
      // A restore of the Brain is a wait, not a failure.
      failed += isBrainRestoring(error) ? 0 : 1;
      log.warn("brain.capture_forget_owed", {
        connectionId: row.connectionId,
        errorName: errorName(error),
      });
    }
  }
  return failed;
};

/**
 * Finishes every erasure `personId`'s forgets still owe (`erased`), one at
 * a time, for their own erasure (person-erasure.ts) before it drops their
 * rows, so none is dropped while the shared ledger may still lack it:
 * their own store answers an erasure alike once it was erased whole. None
 * is recorded once their erasure began. Throws, owing it still, when a
 * store failed: their erasure tries again.
 */
export const finishOwedForgetsOf = async (
  env: Env,
  personId: string
): Promise<void> => {
  const owed = await drizzle(env.DB)
    .select()
    .from(forgottenCaptures)
    .where(
      and(
        eq(forgottenCaptures.personId, personId),
        sql`${forgottenCaptures.erasing} = 1`
      )
    );
  for (const row of owed) {
    // oxlint-disable-next-line no-await-in-loop -- one erasure at a time
    await erased(env, row);
  }
};
