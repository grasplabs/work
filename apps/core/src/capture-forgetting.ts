import { brainErrors } from "@grasp-os/shared/brain";
import { connectionOwnersSchema } from "@grasp-os/shared/connect";
import type { ConnectionOwner } from "@grasp-os/shared/connect";
import { errorName, log } from "@grasp-os/shared/log";
import { and, asc, eq, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { z } from "zod";

import { auditedBatch, outboxedIfChanged } from "./audit-outbox.ts";
import { memberMayAct } from "./auth/membership-sql.ts";
import { captureGroupOf } from "./brain-next-origins.ts";
import {
  brainErasureForStaff,
  eraseSource,
  ownCaptureKeyState,
} from "./brain-next.ts";
import { closed as disconnected } from "./brain-sync.ts";
import { captureKeyOf } from "./capture-generations.ts";
import {
  captureKeyParts,
  mayHoldCapturesOf,
} from "./connection-capture-key.ts";
import type { CaptureKeyParts } from "./connection-capture-key.ts";
import { connectionOwnersOf } from "./connection-owners.ts";
import { captureGenerations } from "./db/core/schema.ts";
import { insertWhere } from "./db/insert-where.ts";
import { erasureBegan } from "./source-readers.ts";

// Forgetting one capture (GRA-2668, of GRA-1876; the threat model is on
// the issue). A capture is what a person's agent or run read through
// their own connection, kept in their own store alone
// (connection-capture.ts). Its key names the connection, the person, the
// tool and the item, hashed (connection-capture-key.ts `captureIdOf`), so
// the same item read again by the same tool, through the same connection,
// for the same person, lands on the same key. That key is all a forget
// covers.
//
// - Forgetting is recorded first, then erased. The record is core's row
//   of the item (`capture_generations`: its generation, forgotten, its
//   erasure owed), with its audit event in the same batch, written only
//   once their own store holds the key and only if the row is as it was
//   read: so a forget is audited once, at the moment it was recorded,
//   however often it is tried, and never for a key their store never held
//   (a key nothing kept, or one a disconnect closed with its whole
//   connection, which the store answers alike). Their store is asked
//   before the row is read, so a key a forget beside this one erased
//   meanwhile is read with that forget's record. From the record on,
//   nothing more of the item is kept (capture-generations.ts `captureIdAt`), and, while its
//   erasure is owed, nothing of the key is served: every read of their
//   own store withholds it (brain-host/access.ts `personalSourceAccess`:
//   searches, reads, pins and exports alike). Then the key is erased
//   (`eraseSource`): every version, its passages and vectors, queued work
//   and any export holding it, in their own store, then in the shared
//   store's ledger, so a restore of an older copy erases it again, and the
//   key stays closed: a capture under way is refused there (`erased`). A
//   capture keeps no memories (it is added without `said`), so none are
//   drawn to erase. Only once both returned is the erasure recorded done
//   (`erasing` cleared), and only then does the forget answer: what their
//   own store says of the key never stands in for it, as its key may be
//   closed there before the shared ledger has it. An erasure that failed
//   or was cut off is finished by the clock (`completeOwedForgets`), and
//   by any call about the item before it changes the row again; it only
//   ever erases a key a record names, so nothing named and never kept is
//   erased.
// - Keeping it again is the person's explicit choice (`allowCapture`),
//   made only while the connection is still their own and connected, and
//   only from a generation the record says they forgot: its erasure
//   finished first, then the item's next generation (a key their store
//   never closed, `captureKeyOf`) opened at the connection's next consent
//   revision with a random token of its own, written in one statement
//   with its event. A read of the connection is kept only if its call saw
//   the token of the connection's latest choice before it was sent and it
//   is still the latest (capture-generations.ts `consentOf`): a read under
//   way as they chose, or across a restore of core's database that lost
//   a choice, is kept nowhere, however its hosts' clocks run, even when a
//   choice made again repeats the revision.
// - Every record and choice is written only while the person may act,
//   their erasure hasn't begun, and no disconnect of the connection was
//   drained (brain-sync.ts `closed`, written by that drain before it
//   erases the connection's captures, and kept for good): so a call held
//   up across a disconnect writes and records nothing once the drain is
//   done. Nothing erased is ever opened again.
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
// A restore of core's database to before a record or a choice moves the
// row back while the Brain keeps its ledger: reads then go to a key the
// Brain refuses (kept nowhere, the safe side), and a forget of a
// generation past the row's records it there. A forget or a choice named
// from a generation the row no longer records forgotten (none, or one it
// says is kept) is recorded forgotten again, with no second event, when
// that very key was erased by its own key (`erasedByKey`): in their own
// store with its connection's group still open, or in the shared ledger,
// which only its forget writes there. Its erasure is then finished in
// both stores, so one whose shared write failed before the restore is
// still written there: the person can still keep the item again, and
// never by a key nothing erased, or a group's closing. A choice to keep
// it again never opens a generation the Brain closed since: when their
// store says the next one is erased, the choice opens nothing and is
// refused (`brain.forget_missing`). Where that next key was erased by its
// own key (`erasedByKey`, as for a forget lost above), it is recorded
// forgotten again and its erasure finished in both stores first, so the
// person chooses again from the generation they forgot last; where only
// its group's closing erased it (a disconnect), nothing is recorded.

/** What a person names: a source of the Sources page. */
const sourceSchema = z.object({
  producer: z.literal("capture"),
  id: z.string(),
});

/** That nothing the person may change is there, alike for every reason. */
const missing = (): Error => brainErrors.create("brain.forget_missing");

/** One of a person's own captures, as they named it, and whose it is. */
interface OwnCapture extends CaptureKeyParts {
  personId: string;
  /** Its connection's status now, as connect says at this call. */
  status: ConnectionOwner["status"];
}

/**
 * `source` as one of `personId`'s own captures: the parts of its key, and
 * whether its connection takes calls now. Throws `brain.forget_missing`
 * for any other.
 */
const ownCaptureOf = async (
  env: Pick<Env, "CONNECT">,
  personId: string,
  source: unknown
): Promise<OwnCapture> => {
  const named = sourceSchema.safeParse(source);
  const keyed = named.success ? captureKeyParts(named.data.id) : undefined;
  // Only a connection ID connect takes (its own check of what it is
  // asked, an ID's length included), so connect never refuses the call.
  const parts =
    keyed !== undefined &&
    connectionOwnersSchema.safeParse([keyed.connectionId]).success
      ? keyed
      : undefined;
  // Asked alike whatever was named, and refused in one place for every
  // reason, so no answer tells someone else's capture from no one's.
  const [owner] = await (parts === undefined
    ? Promise.resolve([])
    : connectionOwnersOf(env, [parts.connectionId]));
  if (
    parts === undefined ||
    owner === undefined ||
    !mayHoldCapturesOf(owner, personId)
  ) {
    throw missing();
  }
  return { ...parts, personId, status: owner.status };
};

/** The capture source of `key`. */
const captureSource = (key: string) => ({
  producer: "capture" as const,
  id: key,
});

type Row = typeof captureGenerations.$inferSelect;

/** Core's row of the item `first` names, if it was ever forgotten. */
const rowOf = async (
  db: DrizzleD1Database,
  first: string
): Promise<Row | undefined> => {
  const [row] = await db
    .select()
    .from(captureGenerations)
    .where(eq(captureGenerations.sourceId, first));
  return row;
};

/**
 * Whether `row` records `generation` forgotten: forgotten now, or one
 * since let go past (each is forgotten before the next opens).
 */
const recordsForgotten = (
  row: Row | undefined,
  generation: number
): row is Row =>
  row !== undefined &&
  (row.generation > generation ||
    (row.generation === generation && row.forgotten));

/**
 * The statement that moves the row of `capture`'s item from `read` (none
 * yet, or as it was read, settled: `settledRowOf`) to `to`, only if it is
 * still as read and owes no erasure, the person may still act, their
 * erasure hasn't begun and no disconnect of the connection was drained
 * (the header). Never a row owing an erasure, whatever was read: what it
 * owes is finished first, never written over. `outboxedIfChanged` after
 * it records it only if it moved.
 */
const moved = (
  db: DrizzleD1Database,
  { personId, connectionId, first }: OwnCapture,
  read: Row | undefined,
  to: {
    generation: number;
    forgotten: boolean;
    erasing: boolean;
    revision?: SQL;
    consent?: string;
  }
) => {
  const mayStill = sql`NOT ${disconnected(connectionId)} AND NOT ${erasureBegan(personId)} AND ${memberMayAct(personId)}`;
  if (read === undefined) {
    return insertWhere(
      db,
      captureGenerations,
      {
        sourceId: first,
        personId,
        connectionId,
        revision: 0,
        consent: "",
        triedAt: null,
        ...to,
      },
      sql`NOT EXISTS (SELECT 1 FROM ${captureGenerations} WHERE ${captureGenerations.sourceId} = ${first}) AND ${mayStill}`
    );
  }
  return (
    db
      .update(captureGenerations)
      // A generation newly owed is one the clock never tried.
      .set({ ...to, triedAt: null })
      .where(
        and(
          eq(captureGenerations.sourceId, first),
          eq(captureGenerations.generation, read.generation),
          eq(captureGenerations.forgotten, read.forgotten),
          sql`${captureGenerations.erasing} = 0`,
          mayStill
        )
      )
  );
};

/**
 * The connection's next consent revision, as SQL: one past the highest
 * any choice on it opened (capture-generations.ts `consentOf`), taken in
 * the statement that writes it, so no two choices share one.
 */
const nextRevision = (connectionId: string): SQL =>
  sql`(SELECT COALESCE(MAX(${captureGenerations.revision}), 0) + 1 FROM ${captureGenerations} WHERE ${captureGenerations.connectionId} = ${connectionId})`;

/**
 * Erases `key` for good, reason `deleted`, from `personId`'s own store,
 * then the shared store's ledger (`eraseSource`): both or a throw.
 */
const erased = async (
  env: Env,
  personId: string,
  key: string
): Promise<void> => {
  await eraseSource(env, {
    source: captureSource(key),
    readers: { kind: "owner", personId },
    reason: "deleted",
  });
};

/**
 * Finishes the erasure `row` owes: its generation's key erased in both of
 * the Brain's stores, then recorded done, only while the row still owes
 * it. Throws, owing it still, when a store failed.
 */
const finished = async (env: Env, row: Row): Promise<void> => {
  await erased(env, row.personId, captureKeyOf(row.sourceId, row.generation));
  await drizzle(env.DB)
    .update(captureGenerations)
    .set({ erasing: false })
    .where(
      and(
        eq(captureGenerations.sourceId, row.sourceId),
        eq(captureGenerations.generation, row.generation),
        sql`${captureGenerations.erasing} = 1`
      )
    );
};

/**
 * Core's row of the item `first` names, owing no erasure: each one it owes
 * finished first, read again after each, as a call beside this one may
 * have recorded the next generation forgotten meanwhile. What every
 * change to it starts from (`moved`), so none moves it on while an
 * erasure is owed. Ends: a row only comes to owe one by moving past the
 * generation and state it was in. Throws, owing it still, when a store
 * failed.
 */
const settledRowOf = async (
  env: Env,
  db: DrizzleD1Database,
  first: string
): Promise<Row | undefined> => {
  let row = await rowOf(db, first);
  while (row?.erasing === true) {
    // oxlint-disable-next-line no-await-in-loop -- each owed one in turn
    await finished(env, row);
    // oxlint-disable-next-line no-await-in-loop -- read again after each
    row = await rowOf(db, first);
  }
  return row;
};

/** What `personId`'s own store has of the capture `key`. */
const stateOf = async (env: Env, personId: string, key: string) =>
  await ownCaptureKeyState(env, { personId, source: captureSource(key) });

/**
 * Whether the shared store's ledger holds an erasure of exactly the
 * capture `key` (brain-next.ts `brainErasureForStaff`, by its key alone):
 * which only a forget of it writes there, once their own store erased it
 * (`erased`). A disconnect's closing of its connection's group is recorded
 * by the group's key, never this one's. Throws while the ledger can't be
 * read, to be asked again.
 */
const ledgerErased = async (env: Env, key: string): Promise<boolean> => {
  const { state } = await brainErasureForStaff(env, `capture:${key}`);
  if (state === "unavailable") {
    throw new Error("The Brain's ledger can't be read now: try again");
  }
  return state !== "not_erased";
};

/**
 * Whether the capture `key` of `capture`'s item was erased by its own
 * key: in their own store, where its connection's group is still open
 * (a disconnect closes that, and with it every key under it, whether it
 * ever held one or not), or else in the shared store's ledger
 * (`ledgerErased`). Only a forget erases a capture by its key (or an add
 * the shared ledger refused, once it already had that key's erasure), so
 * either way it was forgotten. Their own store first: a forget whose
 * shared write failed has only it.
 */
const erasedByKey = async (
  env: Env,
  { personId, connectionId }: OwnCapture,
  key: string
): Promise<boolean> => {
  if (
    (await stateOf(env, personId, key)) === "erased" &&
    (await ownCaptureKeyState(env, {
      personId,
      source: captureGroupOf(connectionId),
    })) !== "erased"
  ) {
    return true;
  }
  return await ledgerErased(env, key);
};

/**
 * Core's row of `capture`'s item, recorded forgotten in its generation
 * again where core's database lost it (`read`: a restore of it alone to
 * before the forget, or to an older row), only if that very key was
 * erased by its own key (`erasedByKey`), and settled: its erasure
 * finished in both stores, so a forget whose shared write failed before
 * the restore is written there too. No event: the forget was audited as
 * it was made. Throws `brain.forget_missing` for any other key, and once
 * they may no longer act or the connection was disconnected.
 */
const recordedAgain = async (
  env: Env,
  db: DrizzleD1Database,
  capture: OwnCapture,
  read: Row | undefined
): Promise<Row> => {
  const { first, generation } = capture;
  if (!(await erasedByKey(env, capture, captureKeyOf(first, generation)))) {
    throw missing();
  }
  await moved(db, capture, read, {
    generation,
    forgotten: true,
    erasing: true,
  });
  const now = await settledRowOf(env, db, first);
  if (!recordsForgotten(now, generation)) {
    throw missing();
  }
  return now;
};

/**
 * Forgets `source`, one of `personId`'s own captures: records it, then
 * erases it for good from both of the Brain's stores (the header). Answers
 * only once that is done. Safe to repeat, also at once and once its
 * connection was disconnected: a key they forgot answers alike each time.
 * Throws `brain.forget_missing` for anything else, and what the Brain
 * throws when the erasure failed: recorded all the same, nothing of it is
 * served, and the clock finishes it.
 */
export const forgetCapture = async (
  env: Env,
  personId: string,
  source: unknown
): Promise<void> => {
  const capture = await ownCaptureOf(env, personId, source);
  const { connectionId, first, generation } = capture;
  const key = captureKeyOf(first, generation);
  // Their store first, then core's row: a key a forget beside this one
  // erased meanwhile is read with its record.
  const state = await stateOf(env, personId, key);
  const db = drizzle(env.DB);
  const read = await settledRowOf(env, db, first);
  if (recordsForgotten(read, generation)) {
    // Recorded and erased before, by this item's record. A key their store
    // still holds under a record past it (a restore of core's database
    // alone): erased all the same.
    if (state === "held") {
      await erased(env, personId, key);
    }
    return;
  }
  // Only a key their own store holds, through a connection not
  // disconnected: not one nothing kept, nor one a disconnect closed with
  // its connection, or is about to, which its drain erases with the rest.
  // One it closed while core's record of its forget was lost: recorded
  // again (`recordedAgain`).
  if (capture.status === "disconnected") {
    throw missing();
  }
  if (state === "erased") {
    await recordedAgain(env, db, capture, read);
    return;
  }
  if (state !== "held") {
    throw missing();
  }
  await auditedBatch(env, db, [
    moved(db, capture, read, { generation, forgotten: true, erasing: true }),
    outboxedIfChanged(db, {
      actor: { type: "person", userId: personId },
      action: "brain.capture.forgotten",
      target: { type: "connection", id: connectionId },
      detail: { source: key },
    }),
  ]);
  // Recorded by a call beside this one, it is forgotten all the same; not
  // at all, they may no longer act, or it was disconnected.
  const recorded = await settledRowOf(env, db, first);
  if (!recordsForgotten(recorded, generation)) {
    throw missing();
  }
};

/**
 * Most owed erasures one run of the clock finishes, four calls each (its
 * mark, their own store, the shared store, its record), two of them to
 * the Brain: 200 Brain calls at most, within the share the shared
 * erasures take (shared-reads.ts `brainCallsPerTick`).
 */
const owedForgetsPerTick = 100;

/**
 * Finishes the erasures recorded forgets still owe (`finished`), a run's
 * share at a time, so one that failed or was cut off ends without anyone
 * asking again: those never tried by the clock first, then the one tried
 * longest ago, each noted as tried at `at` just before its own try, while
 * it still owes that generation's (one finished or moved on since is
 * left), so a few that keep failing, or hang past the clock's time, go to
 * the back and never keep the rest waiting, nor those after them in a run
 * they hang. One that fails again is logged and left for a later run.
 * The clock calls it.
 */
export const completeOwedForgets = async (
  env: Env,
  at: Date
): Promise<void> => {
  const db = drizzle(env.DB);
  const owed = await db
    .select()
    .from(captureGenerations)
    .where(sql`${captureGenerations.erasing} = 1`)
    .orderBy(asc(captureGenerations.triedAt), asc(captureGenerations.sourceId))
    .limit(owedForgetsPerTick);
  for (const row of owed) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- one erasure at a time
      const marked = await db
        .update(captureGenerations)
        .set({ triedAt: at })
        .where(
          and(
            eq(captureGenerations.sourceId, row.sourceId),
            eq(captureGenerations.generation, row.generation),
            sql`${captureGenerations.erasing} = 1`
          )
        )
        .returning({ sourceId: captureGenerations.sourceId });
      if (marked.length > 0) {
        // oxlint-disable-next-line no-await-in-loop -- one erasure at a time
        await finished(env, row);
      }
    } catch (error) {
      log.warn("brain.capture_forget_owed", {
        connectionId: row.connectionId,
        errorName: errorName(error),
      });
    }
  }
};

/**
 * Finishes every erasure `personId`'s forgets still owe (`finished`), one
 * at a time, for their own erasure (person-erasure.ts) before it drops
 * their rows, so none is dropped while the shared ledger may still lack
 * it: their own store answers an erasure alike once it was erased whole.
 * None is recorded once their erasure began. Throws, owing it still, when
 * a store failed: their erasure tries again.
 */
export const finishOwedForgetsOf = async (
  env: Env,
  personId: string
): Promise<void> => {
  const owed = await drizzle(env.DB)
    .select()
    .from(captureGenerations)
    .where(
      and(
        eq(captureGenerations.personId, personId),
        sql`${captureGenerations.erasing} = 1`
      )
    );
  for (const row of owed) {
    // oxlint-disable-next-line no-await-in-loop -- one erasure at a time
    await finished(env, row);
  }
};

/**
 * Lets later reads of the item `source` names (one of `personId`'s own
 * captures, as it was when they forgot it) be kept again, under its next
 * generation alone, from the connection's next consent revision on (the
 * header): only while its connection is theirs and takes calls, and only
 * from the generation the record says they forgot last. Safe to repeat:
 * a key of a generation already let go past changes nothing. Throws
 * `brain.forget_missing` for anything else, and what the Brain throws
 * when an erasure owed failed.
 */
export const allowCapture = async (
  env: Env,
  personId: string,
  source: unknown
): Promise<void> => {
  const capture = await ownCaptureOf(env, personId, source);
  const { connectionId, first, generation, status } = capture;
  if (status !== "active") {
    throw missing();
  }
  const db = drizzle(env.DB);
  // Any erasure owed finished first, so nothing of what they forgot stays
  // while its item is kept again. A forget core's database lost since is
  // recorded again first (`recordedAgain`).
  const settled = await settledRowOf(env, db, first);
  const read = recordsForgotten(settled, generation)
    ? settled
    : await recordedAgain(env, db, capture, settled);
  if (read.generation > generation) {
    return;
  }
  const next = generation + 1;
  const state = await stateOf(env, personId, captureKeyOf(first, next));
  if (state !== "free") {
    // Core's row is behind the Brain (a restore of its database alone):
    // the next generation was let go and kept since. One erased by its own
    // key was forgotten too: recorded so again, as a forget lost is
    // (`recordedAgain`, which refuses one only its group's closing erased,
    // writing nothing). Either way this choice, named from a generation
    // since passed, opens nothing: they choose again from the one they
    // forgot last.
    if (state === "erased") {
      await recordedAgain(env, db, { ...capture, generation: next }, read);
    }
    throw missing();
  }
  await auditedBatch(env, db, [
    moved(db, capture, read, {
      generation: next,
      forgotten: false,
      erasing: false,
      revision: nextRevision(connectionId),
      // Its own, never repeated, also after a restore of core's database
      // and the same revision taken again (capture-generations.ts
      // `consentOf`).
      consent: crypto.randomUUID(),
    }),
    outboxedIfChanged(db, {
      actor: { type: "person", userId: personId },
      action: "brain.capture.allowed",
      target: { type: "connection", id: connectionId },
      detail: { source: first, generation: next },
    }),
  ]);
  // Moved by a call beside this one, it was let go all the same; not at
  // all, they may no longer act, or it was disconnected.
  const now = await rowOf(db, first);
  if (now === undefined || now.generation <= generation) {
    throw missing();
  }
};
