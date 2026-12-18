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
  sourceKeyOf,
} from "./brain-next.ts";
import { closed as disconnected } from "./brain-sync.ts";
import {
  captureKeyOf,
  choiceKeyOf,
  retiredKeyOf,
} from "./capture-generations.ts";
import {
  captureKeyParts,
  mayHoldCapturesOf,
} from "./connection-capture-key.ts";
import type { CaptureKeyParts } from "./connection-capture-key.ts";
import { connectionOwnersOf } from "./connection-owners.ts";
import { captureConsents, captureGenerations } from "./db/core/schema.ts";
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
//   nothing more of the item is kept (capture-generations.ts
//   `captureIdAt`), and, while its erasure is owed, nothing of the key is served: every read of their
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
//   only from a generation the record said they forgot as they chose (a
//   forget recorded while the choice waited, on an erasure owed, takes a
//   choice of its own): its erasure finished first, then the choice
//   recorded in the Brain (capture-generations.ts `choiceKeyOf`), then the
//   item's next generation (a key their store never closed,
//   `captureKeyOf`) opened at the connection's next consent revision with
//   a random token of its own, recorded for good (`capture_consents`), in
//   one batch with its event. A read of the item is kept only if the
//   choice that opened its generation came before its call was sent, and
//   the revision its call saw still holds the token it saw
//   (capture-generations.ts `captureIdAt`): a read under way as they
//   chose, or across a restore of core's database that lost a choice, is
//   kept nowhere, however its hosts' clocks run, even when a choice made
//   again repeats the revision; a choice on another item of the
//   connection, however often made since, costs it nothing.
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
// that very key was erased by its own key (`brainStateOf`): in their own
// store with its connection's group still open, or in the shared ledger,
// by that key exactly, which their own store is never taken for alone, as
// one that lost its storage answers every key free. Its erasure is then
// finished in both stores, so one whose shared write failed before the
// restore is still written there: the person can still keep the item
// again, and never by a key nothing erased, or a group's closing. A choice
// to keep it again never opens a generation the Brain closed since: where
// the next key was erased by its own key it is recorded forgotten again
// and the choice opens nothing (`brain.forget_missing`), so the person
// chooses again from the generation they forgot last; where only its
// group's closing erased it (a disconnect), nothing is recorded. Where the
// Brain holds a choice that opened the next generation and core's row
// doesn't (`opened`), that generation is retired, recorded forgotten and
// erased, before the choice opens the one after: so a read the lost choice
// let under way, held past the restore, is refused or erased, never kept
// under the new choice, nor beside what it keeps. A retirement records the
// generation its choice was made from (`retired_from`), so that choice,
// cut off before it opened the next, is finished when it is made again by
// its own key, while a forget of any generation since ends it. A choice goes on only from
// a write of its own or the same choice's beside it, and answers only once
// a choice opened a generation, never from another's forget or retirement.
//
// Known, and accepted: a forget whose erasure reached neither of the
// Brain's stores (both failed, or it was cut off before them) is known to
// core's row alone, so a restore of core's database to before it loses it
// whole: its key is served again, as it was before the forget, until its
// person forgets it again. And what a read kept under a choice a restore
// then lost, before any choice since, stays as kept, as everything kept
// before a restore does, until its person forgets it or chooses again.
// Two choices at once of the same item may retire a generation between
// them, as each takes the other's record in the Brain for a lost one:
// both go on from that retirement, one opens the generation after, both
// answer once it is open, and nothing is kept under the one retired.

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
 * That `personId` may still act on their capture through `connectionId`,
 * as SQL: they may act, their erasure hasn't begun and no disconnect of
 * the connection was drained (the header).
 */
const mayStillAct = ({
  personId,
  connectionId,
}: Pick<OwnCapture, "personId" | "connectionId">): SQL =>
  sql`NOT ${disconnected(connectionId)} AND NOT ${erasureBegan(personId)} AND ${memberMayAct(personId)}`;

/** That core's row of an item is still as `read`, owing no erasure, as SQL. */
const asRead = (read: Row): SQL | undefined =>
  and(
    eq(captureGenerations.sourceId, read.sourceId),
    eq(captureGenerations.generation, read.generation),
    eq(captureGenerations.forgotten, read.forgotten),
    sql`${captureGenerations.retiredFrom} IS ${read.retiredFrom}`,
    sql`${captureGenerations.erasing} = 0`
  );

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
    retiredFrom?: number;
    revision?: SQL;
  }
) => {
  // Every move but a retirement (`opened`) leaves no choice pending.
  const row = { retiredFrom: null, ...to };
  const mayStill = mayStillAct({ personId, connectionId });
  if (read === undefined) {
    return insertWhere(
      db,
      captureGenerations,
      {
        sourceId: first,
        personId,
        connectionId,
        revision: 0,
        triedAt: null,
        ...row,
      },
      sql`NOT EXISTS (SELECT 1 FROM ${captureGenerations} WHERE ${captureGenerations.sourceId} = ${first}) AND ${mayStill}`
    );
  }
  return (
    db
      .update(captureGenerations)
      // A generation newly owed is one the clock never tried.
      .set({ ...row, triedAt: null })
      .where(and(asRead(read), mayStill))
  );
};

/**
 * Throws `brain.forget_missing` unless core's row of `capture`'s item is
 * still as `read` and `moved`'s guards still hold: asked just before a
 * choice is recorded in the Brain (`choiceKeyOf`), which nothing takes
 * back, so a choice that waited across a disconnect, the start of their
 * erasure, the end of their membership, or a move of the row records
 * nothing there. The write after it checks them all again.
 */
const stillAsRead = async (
  db: DrizzleD1Database,
  capture: OwnCapture,
  read: Row
): Promise<void> => {
  const [row] = await db
    .select({ sourceId: captureGenerations.sourceId })
    .from(captureGenerations)
    .where(and(asRead(read), mayStillAct(capture)));
  if (row === undefined) {
    throw missing();
  }
};

/**
 * The connection's next consent revision, as SQL: one past the highest
 * any choice on it recorded (`capture_consents`, capture-generations.ts
 * `consentOf`), taken in the statement that writes it, so no two choices
 * share one.
 */
const nextRevision = (connectionId: string): SQL =>
  sql`(SELECT COALESCE(MAX(${captureConsents.revision}), 0) + 1 FROM ${captureConsents} WHERE ${captureConsents.connectionId} = ${connectionId})`;

/**
 * The generation the choice still pending on `row` was made from: a
 * choice to keep its item again that retired `row`'s generation
 * (`opened`) and was cut off before it opened the next, with no forget
 * since. Undefined for any other row.
 */
const pendingChoiceOf = (row: Row | undefined): number | undefined =>
  row?.forgotten === true && row.retiredFrom !== null
    ? row.retiredFrom
    : undefined;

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
 * the Brain's stores, a retired one's after its retirement is recorded
 * there (`retiredKeyOf`), then recorded done, only while the row still
 * owes it. Throws, owing it still, when a store failed.
 */
const finished = async (env: Env, row: Row): Promise<void> => {
  if (row.retiredFrom !== null) {
    await erased(env, row.personId, retiredKeyOf(row.sourceId, row.generation));
  }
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
 * `read`, core's row of an item, owing no erasure: each one it owes
 * finished first, read again after each, as a call beside this one may
 * have recorded the next generation forgotten meanwhile; a row that owes
 * none as it was read. What every change to it starts from (`moved`), so
 * none moves it on while an erasure is owed. Ends: a row only comes to owe
 * one by moving past the generation and state it was in. Throws, owing it
 * still, when a store failed.
 */
const settled = async (
  env: Env,
  db: DrizzleD1Database,
  read: Row | undefined
): Promise<Row | undefined> => {
  let row = read;
  while (row?.erasing === true) {
    // oxlint-disable-next-line no-await-in-loop -- each owed one in turn
    await finished(env, row);
    // oxlint-disable-next-line no-await-in-loop -- read again after each
    row = await rowOf(db, row.sourceId);
  }
  return row;
};

/** Core's row of the item `first` names, settled (`settled`). */
const settledRowOf = async (
  env: Env,
  db: DrizzleD1Database,
  first: string
): Promise<Row | undefined> => await settled(env, db, await rowOf(db, first));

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
  const { state } = await brainErasureForStaff(
    env,
    sourceKeyOf(captureSource(key))
  );
  if (state === "unavailable") {
    throw new Error("The Brain's ledger can't be read now: try again");
  }
  return state !== "not_erased";
};

/**
 * What the Brain has of the capture `key` of `capture`'s item: `held`
 * while their own store keeps a version of it; `erased` once it was erased
 * by its own key, in their own store where its connection's group is still
 * open (a disconnect closes that, and with it every key under it, whether
 * it ever held one or not), or else in the shared store's ledger
 * (`ledgerErased`), by that key exactly; `closed` when only its group's
 * closing erased it; `free` otherwise. The ledger is asked whenever their
 * own store doesn't say: a store that lost its storage answers every key
 * free until it is written again, and a forget whose shared write failed
 * has only their own store's. Only a forget erases a capture by its key
 * (or a choice retiring a generation core's database lost, which records
 * the retirement first: `opened`, `retiredKeyOf`; or an add the shared
 * ledger refused, once it already had that key's erasure), so a key erased
 * so, with no retirement recorded, was forgotten.
 */
const brainStateOf = async (
  env: Env,
  { personId, connectionId }: OwnCapture,
  key: string
): Promise<"held" | "erased" | "closed" | "free"> => {
  const own = await stateOf(env, personId, key);
  if (own === "held") {
    return "held";
  }
  if (
    own === "erased" &&
    (await ownCaptureKeyState(env, {
      personId,
      source: captureGroupOf(connectionId),
    })) !== "erased"
  ) {
    return "erased";
  }
  if (await ledgerErased(env, key)) {
    return "erased";
  }
  return own === "erased" ? "closed" : "free";
};

/**
 * Core's row of `capture`'s item, recorded forgotten in its generation
 * again where core's database lost it (a restore of it alone to before
 * the forget, or to an older row), only if that very key was erased by its
 * own key (`brainStateOf`), and settled: its erasure finished in both
 * stores, so a forget whose shared write failed before the restore is
 * written there too. No event: the forget was audited as it was made.
 * Core's row is read only once the Brain answered, so a forget it holds
 * by then predates the erasure the Brain showed: undefined when it
 * already records it, as a call beside this one may have, there and then.
 * Throws `brain.forget_missing` for any other key, and once they may no
 * longer act or the connection was disconnected.
 */
const recordedAgain = async (
  env: Env,
  db: DrizzleD1Database,
  capture: OwnCapture
): Promise<Row | undefined> => {
  const { first, generation } = capture;
  const state = await brainStateOf(
    env,
    capture,
    captureKeyOf(first, generation)
  );
  if (state !== "erased") {
    throw missing();
  }
  const read = await settledRowOf(env, db, first);
  if (recordsForgotten(read, generation)) {
    return undefined;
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
  // One the Brain erased by its key while core's record of its forget was
  // lost: recorded again (`recordedAgain`).
  if (capture.status === "disconnected") {
    throw missing();
  }
  if (state !== "held") {
    await recordedAgain(env, db, capture);
    return;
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
 * the Brain (two more for a retired generation's record, `finished`, which
 * only a choice core's database lost leaves): about 200 Brain calls, within
 * the share the shared erasures take (shared-reads.ts `brainCallsPerTick`).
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
 * Opens the generation after `from`'s, core's row of `capture`'s item, its
 * generation forgotten and settled, for a choice made from `origin`, the
 * generation its person forgot last (`allowCapture`): its choice recorded
 * in both of the Brain's stores (`choiceKeyOf`), then written, at the
 * connection's next consent revision with a random token of its own
 * (`capture_consents`), with its event (the header). A next generation the
 * Brain erased by its key, while core's row stayed, was forgotten since
 * (core's row behind the Brain): recorded so again (`recordedAgain`), and
 * this choice, named from a generation since passed, opens nothing
 * (`brain.forget_missing`): they choose again from the one they forgot
 * last. One only its group's closing erased opens nothing either. One a
 * choice opened whose record core's database lost (the Brain holds the
 * choice, core's row doesn't) is retired first: recorded forgotten, with
 * no event, as retired by a choice from `origin`, and erased in both
 * stores, so what a read under way kept, or keeps later, of the choice
 * that was lost is erased or refused, never kept under this one; then this
 * choice opens the one after.
 *
 * Each step is a write from the row as it was read, and goes on only from
 * what core's row then says, read again: from a generation retired by a
 * choice from `origin` (this one's write, or the same choice's made again,
 * beside it or cut off before), never from anything else, as a forget, or
 * another choice, made meanwhile came after it. Answers once a choice
 * opened a generation since `from` (its revision is past `from`'s, which
 * only a choice raises), by this call or one beside it, whatever came
 * after: never on a retirement still pending, nor on a forget alone.
 * Throws `brain.forget_missing` for anything else.
 */
const opened = async (
  env: Env,
  capture: OwnCapture,
  from: Row,
  origin: number
): Promise<void> => {
  const { personId, connectionId, first } = capture;
  const db = drizzle(env.DB);
  let read = from;
  for (;;) {
    const next = read.generation + 1;
    // oxlint-disable-next-line no-await-in-loop -- each step in turn
    const state = await brainStateOf(env, capture, captureKeyOf(first, next));
    if (state === "closed") {
      throw missing();
    }
    if (state === "erased") {
      // Erased by a call beside this one, which core's row then records
      // (read below). Where it doesn't, core's database lost what erased
      // it: a retirement, which the Brain records apart (`retiredKeyOf`),
      // is recorded again as this choice's, and it goes on; anything else
      // was a forget, never moved on from.
      // oxlint-disable-next-line no-await-in-loop -- once
      const now = await rowOf(db, first);
      if (now === undefined || now.generation <= read.generation) {
        if (
          // oxlint-disable-next-line no-await-in-loop -- once
          (await brainStateOf(env, capture, retiredKeyOf(first, next))) !==
          "erased"
        ) {
          // oxlint-disable-next-line no-await-in-loop -- once, then refused
          await recordedAgain(env, db, { ...capture, generation: next });
          throw missing();
        }
        // oxlint-disable-next-line no-await-in-loop -- once
        await moved(db, capture, read, {
          generation: next,
          forgotten: true,
          erasing: true,
          retiredFrom: origin,
        });
      }
    } else if (
      // oxlint-disable-next-line no-await-in-loop -- each step in turn
      (await brainStateOf(env, capture, choiceKeyOf(first, next))) === "erased"
    ) {
      // oxlint-disable-next-line no-await-in-loop -- each step in turn
      await moved(db, capture, read, {
        generation: next,
        forgotten: true,
        erasing: true,
        retiredFrom: origin,
      });
    } else if (state === "held") {
      // Kept under a generation no choice opened: core's row is behind a
      // Brain it can't tell of.
      throw missing();
    } else {
      // oxlint-disable-next-line no-await-in-loop -- once, then answered
      await stillAsRead(db, capture, read);
      // oxlint-disable-next-line no-await-in-loop -- once, then answered
      await erased(env, personId, choiceKeyOf(first, next));
      // oxlint-disable-next-line no-await-in-loop -- once, then answered
      await auditedBatch(env, db, [
        moved(db, capture, read, {
          generation: next,
          forgotten: false,
          erasing: false,
          revision: nextRevision(connectionId),
        }),
        // Its own, never repeated, also after a restore of core's database
        // and the same revision taken again (capture-generations.ts
        // `captureIdAt`); only with the move before it.
        insertWhere(
          db,
          captureConsents,
          {
            connectionId,
            revision: sql`(SELECT ${captureGenerations.revision} FROM ${captureGenerations} WHERE ${captureGenerations.sourceId} = ${first})`,
            consent: crypto.randomUUID(),
            personId,
          },
          sql`changes() > 0`
        ),
        outboxedIfChanged(db, {
          actor: { type: "person", userId: personId },
          action: "brain.capture.allowed",
          target: { type: "connection", id: connectionId },
          detail: { source: first, generation: next },
        }),
      ]);
    }
    // oxlint-disable-next-line no-await-in-loop -- read again after each
    const now = await settledRowOf(env, db, first);
    if (
      now !== undefined &&
      now.generation > read.generation &&
      pendingChoiceOf(now) === origin
    ) {
      read = now;
      continue;
    }
    // Not opened since: they may no longer act, it was disconnected, or a
    // forget, or another choice's retirement, is all that moved it.
    if (now === undefined || now.revision <= read.revision) {
      throw missing();
    }
    return;
  }
};

/**
 * Lets later reads of the item `source` names (one of `personId`'s own
 * captures, as it was when they forgot it) be kept again, under its next
 * generation (`opened`), from the connection's next consent revision on
 * (the header): only while its connection is theirs and takes calls, and
 * only from a generation they forgot before they chose, as core's row
 * said then, or as the Brain says where core's database lost it
 * (`recordedAgain`): never one forgotten while this waited on an erasure
 * owed, which takes a choice of its own. Safe to repeat: made again by its
 * key, a choice cut off after it retired a generation is finished, and a
 * key of a generation let go past otherwise changes nothing. Throws
 * `brain.forget_missing` for anything else, and what the Brain throws
 * when an erasure owed failed.
 */
export const allowCapture = async (
  env: Env,
  personId: string,
  source: unknown
): Promise<void> => {
  const capture = await ownCaptureOf(env, personId, source);
  const { first, generation, status } = capture;
  if (status !== "active") {
    throw missing();
  }
  const db = drizzle(env.DB);
  // As they chose, before any erasure owed is finished, so nothing of what
  // they forgot stays while its item is kept again.
  const asked = await rowOf(db, first);
  const now = await settled(env, db, asked);
  const read =
    recordsForgotten(asked, generation) && recordsForgotten(now, generation)
      ? now
      : await recordedAgain(env, db, capture);
  if (read === undefined) {
    throw missing();
  }
  // The generation the choice is made from: the one they forgot last, or,
  // where a choice made from it or before was cut off after it retired a
  // generation, that choice's, which this finishes. A generation let go
  // past otherwise changes nothing.
  const pending = pendingChoiceOf(read);
  if (read.generation === generation) {
    await opened(env, capture, read, pending ?? generation);
  } else if (pending !== undefined && pending <= generation) {
    await opened(env, capture, read, pending);
  }
};
