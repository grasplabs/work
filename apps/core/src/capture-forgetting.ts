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
import {
  brainErasureForStaff,
  eraseSource,
  ownCaptureKeyState,
  sourceKeyOf,
  isBrainRestoring,
} from "./brain/index.ts";
import { captureGroupOf } from "./brain/origins.ts";
import { closed as disconnected } from "./brain/sync.ts";
import {
  captureKeyOf,
  choiceKeyOf,
  forgottenKeyOf,
  retiredKeyOf,
} from "./capture-generations.ts";
import {
  captureKeyParts,
  mayHoldCapturesOf,
} from "./connection-capture-key.ts";
import type { CaptureKeyParts } from "./connection-capture-key.ts";
import { connectionAccessOf } from "./connection-owners.ts";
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
//   for a key theirs to forget (`forgetCapture`: one their own store
//   holds, the generation a choice opened before anything is read under
//   it, or one a choice retired, as core's row says) and only if the row
//   is as it was read: so a forget is audited once, at the moment it was
//   recorded, however often it is tried, and never for a key nothing kept
//   or opened, nor one a disconnect closed with its whole connection,
//   which the store answers alike. Their store is asked
//   before the row is read, so a key a forget beside this one erased
//   meanwhile is read with that forget's record. From the record on,
//   nothing more of the item is kept (capture-generations.ts
//   `captureIdAt`), and, while its erasure is owed, nothing of the key is served: every read of their
//   own store withholds it (brain/access.ts `personalSourceAccess`:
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
//   only from a generation their row said they forgot as they chose, read
//   before anything else the choice asks (a forget recorded after it takes
//   a choice of its own): its erasure finished first, then
//   the choice recorded in the Brain (capture-generations.ts
//   `choiceKeyOf`), then the item's next generation (a key their store
//   never closed, `captureKeyOf`) opened at the connection's next consent
//   revision with a random token of its own, recorded for good
//   (`capture_consents`), in one batch with its event. A read of the item is kept only if the
//   choice that opened its generation came before its call was sent, and
//   the revision its call saw still holds the token it saw
//   (capture-generations.ts `captureIdAt`): a read under way as they
//   chose, or across a restore of core's database that lost a choice, is
//   kept nowhere, however its hosts' clocks run, even when a choice made
//   again repeats the revision; a choice on another item of the
//   connection, however often made since, costs it nothing.
// - Every record and choice is written only while the person may act,
//   their erasure hasn't begun, and no disconnect of the connection was
//   drained (brain/sync.ts `closed`, written by that drain before it
//   erases the connection's captures, and kept for good): so a call held
//   up across a disconnect writes and records nothing once the drain is
//   done; and nothing new is written once connect says the connection is
//   disconnected, so a restore of core's database that lost the drain's
//   record writes nothing either. Nothing erased is ever opened again.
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
// its own key, while a forget of any generation since ends it. A choice
// goes on only from a write of its own or the same choice's beside it, and
// answers only once a choice opened a generation, never from another's
// forget or retirement, and is made only from the generation its person
// forgot last (or the one a pending retirement was chosen from) as core's
// row said when it was made, never from one a choice retired: a forget
// only the Brain holds counts where this choice records it again itself,
// never where a call beside it recorded it first, as a forget made while
// the choice waited does.
//
// A person's forget of a generation a choice retired, as core's row says,
// is theirs and comes first: recorded with its event (also where its
// record lost to that retirement beside it), it ends the choice pending on
// it, and nothing goes past it. Every forget's erasure records the forget
// in the Brain after its key (`forgottenKeyOf`), and a retirement before
// its key (`retiredKeyOf`), so a generation retired and then forgotten is
// told from one only retired once core's database alone is restored, to
// the retirement or to before it: a forget of it again is recorded with no
// second event, and the choice made again from the key they forgot first
// opens nothing past it; they choose again from the one they forgot last.
// One only the Brain records retired (core's database lost the
// retirement) is no one's to forget or choose from: refused, so the
// choice made again from the key they forgot retires it again and goes
// on. A generation a choice opened, as core's row says, is theirs to
// forget at once, before anything is read under it: that takes the choice
// back, audited once, and nothing more is kept until they choose again.
// Core's row holds only its item's latest generation, so of one let go
// past the Brain tells which it was: one a choice only retired (its
// retirement recorded, no forget after) is no one's to forget or choose
// from, refused as it was before it was passed (generation 0, which no
// choice retires, is never asked); one its person forgot answers as a
// repeat, writing and recording nothing: a forget's answer then says that
// key is forgotten and erased, a choice's that a choice was made from it,
// whatever is kept of the item under a later generation.
//
// Known, and accepted: a forget whose erasure reached neither of the
// Brain's stores (both failed, or it was cut off before them) is known to
// core's row alone, so a restore of core's database to before it loses it
// whole: its key is served again, as it was before the forget, until its
// person forgets it again. And what a read kept under a choice a restore
// then lost, before any choice since, stays as kept, as everything kept
// before a restore does, until its person forgets it or chooses again.
// A forget of a generation a choice retired that was cut off after its
// record, before its erasure recorded it in the Brain, is known to core's
// row alone until it is finished (by the clock, or a call about the item):
// a restore of core's database alone meanwhile takes that generation for
// one only retired again.
// Two choices at once of the same item may retire a generation between
// them, as each takes the other's record in the Brain for a lost one:
// both go on from that retirement, one opens the generation after, both
// answer once it is open, and nothing is kept under the one retired. Two
// choices at once from a forget only the Brain holds (core's database lost
// it): the one that records it again goes on, and the other takes that
// record for a forget made as it waited and is refused, answering when
// made again.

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
 * The parts of the capture key `source` names, read once, before anything
 * is asked; undefined for any other source, or a connection ID connect
 * doesn't take (its own check of what it is asked, an ID's length
 * included), so connect never refuses the call.
 */
const namedPartsOf = (source: unknown): CaptureKeyParts | undefined => {
  const named = sourceSchema.safeParse(source);
  const keyed = named.success ? captureKeyParts(named.data.id) : undefined;
  return keyed !== undefined &&
    connectionOwnersSchema.safeParse([keyed.connectionId]).success
    ? keyed
    : undefined;
};

/**
 * `parts` (`namedPartsOf`) as one of `personId`'s own captures, and whether
 * its connection takes calls now, as connect says. Throws
 * `brain.forget_missing` for any other.
 */
const ownCaptureOf = async (
  env: Pick<Env, "CONNECT">,
  personId: string,
  parts: CaptureKeyParts | undefined
): Promise<OwnCapture> => {
  // Asked alike whatever was named, and refused in one place for every
  // reason, so no answer tells someone else's capture from no one's.
  const [owner] = await (parts === undefined
    ? Promise.resolve([])
    : connectionAccessOf(env, [parts.connectionId]));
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

/** Core's row of `personId`'s item `first` names, if they ever forgot it. */
const rowOf = async (
  db: DrizzleD1Database,
  { personId, first }: Pick<OwnCapture, "personId" | "first">
): Promise<Row | undefined> => {
  const [row] = await db
    .select()
    .from(captureGenerations)
    .where(
      and(
        eq(captureGenerations.sourceId, first),
        eq(captureGenerations.personId, personId)
      )
    );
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
 * Whether core's row of `capture`'s item is still as `read` and `moved`'s
 * guards still hold: asked just before a choice is recorded in the Brain
 * (`choiceKeyOf`), which nothing takes back, so a choice that waited across
 * a disconnect, the start of their erasure, the end of their membership,
 * or a move of the row records nothing there. The write after it checks
 * them all again.
 */
const stillAsRead = async (
  db: DrizzleD1Database,
  capture: OwnCapture,
  read: Row
): Promise<boolean> => {
  const [row] = await db
    .select({ sourceId: captureGenerations.sourceId })
    .from(captureGenerations)
    .where(and(asRead(read), mayStillAct(capture)));
  return row !== undefined;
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
 * Whether `row` records `generation` retired by a choice (`opened`) and
 * not forgotten by its person since: what a forget of that generation
 * records as theirs, ending the choice pending on it.
 */
const retiredAs = (row: Row | undefined, generation: number): row is Row =>
  row?.generation === generation && pendingChoiceOf(row) !== undefined;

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
 * That core's row still owes the erasure `row` owed as it was read, as
 * SQL: that generation's, as a retirement from the same origin or as its
 * person's forget (`retired_from` none), never the other one's.
 */
const owes = (row: Row): SQL | undefined =>
  and(
    eq(captureGenerations.sourceId, row.sourceId),
    eq(captureGenerations.generation, row.generation),
    sql`${captureGenerations.retiredFrom} IS ${row.retiredFrom}`,
    sql`${captureGenerations.erasing} = 1`
  );

/**
 * Finishes the erasure `row` owes: its generation's key erased in both of
 * the Brain's stores, a retired one's after its retirement is recorded
 * there (`retiredKeyOf`), a forgotten one's before its person's forget is
 * (`forgottenKeyOf`; never generation 0's, which no choice retires), then
 * recorded done, only while the row still owes it as it was read (`owes`):
 * never the erasure a forget of a retired generation came to owe
 * meanwhile. Throws, owing it still, when a store failed.
 */
const finished = async (env: Env, row: Row): Promise<void> => {
  const key = captureKeyOf(row.sourceId, row.generation);
  if (row.retiredFrom === null) {
    await erased(env, row.personId, key);
    if (row.generation > 0) {
      await erased(
        env,
        row.personId,
        forgottenKeyOf(row.sourceId, row.generation)
      );
    }
  } else {
    await erased(env, row.personId, retiredKeyOf(row.sourceId, row.generation));
    await erased(env, row.personId, key);
  }
  await drizzle(env.DB)
    .update(captureGenerations)
    .set({ erasing: false })
    .where(owes(row));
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
    row = await rowOf(db, { personId: row.personId, first: row.sourceId });
  }
  return row;
};

/** Core's row of `capture`'s item, settled (`settled`). */
const settledRowOf = async (
  env: Env,
  db: DrizzleD1Database,
  capture: Pick<OwnCapture, "personId" | "first">
): Promise<Row | undefined> => await settled(env, db, await rowOf(db, capture));

/** What `personId`'s own store has of the capture `key`. */
const stateOf = async (env: Env, personId: string, key: string) =>
  await ownCaptureKeyState(env, { personId, source: captureSource(key) });

/**
 * Whether the shared store's ledger holds an erasure of exactly the
 * capture `key` (brain/index.ts `brainErasureForStaff`, by its key alone):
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
 * so, with no retirement recorded or a forget recorded after it
 * (`retirementStands`), was forgotten.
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
 * Whether the Brain records `generation` of `capture`'s item retired by a
 * choice (`retiredKeyOf`) and not forgotten by its person since
 * (`forgottenKeyOf`, which every forget's erasure past generation 0 writes
 * after its key): what a choice goes on past, where a forget of it is never
 * gone past. Never generation 0, which no choice retires, so it is not
 * asked.
 */
const retirementStands = async (
  env: Env,
  capture: OwnCapture,
  generation: number
): Promise<boolean> =>
  generation > 0 &&
  (await brainStateOf(
    env,
    capture,
    retiredKeyOf(capture.first, generation)
  )) === "erased" &&
  (await brainStateOf(
    env,
    capture,
    forgottenKeyOf(capture.first, generation)
  )) !== "erased";

/**
 * Whether `row`, core's row of `capture`'s item, records its generation
 * forgotten by its person: forgotten now, and not only retired by the
 * choice pending on it (`retiredAs`); or let go past, unless the Brain
 * records it only retired (`retirementStands`, asked only then), as core's
 * row keeps only its latest generation's.
 */
const forgottenBy = async (
  env: Env,
  capture: OwnCapture,
  row: Row | undefined
): Promise<boolean> => {
  const { generation } = capture;
  if (!recordsForgotten(row, generation)) {
    return false;
  }
  return row.generation === generation
    ? !retiredAs(row, generation)
    : !(await retirementStands(env, capture, generation));
};

/**
 * Core's row of `capture`'s item, recorded forgotten in its generation by
 * its person again where core's database lost it (a restore of it alone to
 * before the forget, or to an older row, or to the retirement the forget
 * ended), and settled: its erasure finished in both stores, so a forget
 * whose shared write failed before the restore is written there too. No
 * event: the forget was audited as it was made. Only where the Brain proved
 * the forget (`recordedAgain`), and only by this call's own write: core's
 * row is read once the Brain answered, and a forget is written in core
 * before the Brain, so a row still without it as this call writes is one
 * core's database lost. Undefined where it wrote nothing: core's row
 * records it already, or came to between its read and its write (a call
 * beside this one, a forget made just now among them, which is never a
 * choice's consent), or they may no longer act, or the connection was
 * disconnected.
 */
const recordAgain = async (
  env: Env,
  db: DrizzleD1Database,
  capture: OwnCapture
): Promise<Row | undefined> => {
  const { generation } = capture;
  const read = await settledRowOf(env, db, capture);
  if (recordsForgotten(read, generation) && !retiredAs(read, generation)) {
    return undefined;
  }
  const { meta } = await moved(db, capture, read, {
    generation,
    forgotten: true,
    erasing: true,
  });
  return meta.changes > 0 ? await settledRowOf(env, db, capture) : undefined;
};

/**
 * `recordAgain`, only if its person forgot that very key, as the Brain
 * says: erased by its own key (`brainStateOf`), and not only retired by a
 * choice (`retirementStands`). Throws `brain.forget_missing` for any
 * other key.
 */
const recordedAgain = async (
  env: Env,
  db: DrizzleD1Database,
  capture: OwnCapture
): Promise<Row | undefined> => {
  const { first, generation } = capture;
  if (
    (await brainStateOf(env, capture, captureKeyOf(first, generation))) !==
      "erased" ||
    (await retirementStands(env, capture, generation))
  ) {
    throw missing();
  }
  return await recordAgain(env, db, capture);
};

/** Whether `row` has `generation` open: a choice opened it, and no one forgot it since. */
const openAs = (row: Row | undefined, generation: number): boolean =>
  row?.generation === generation && !row.forgotten;

/**
 * Records `capture`'s forget from `read`, core's row of its item settled,
 * not yet recording it as its person's (none, an older generation, one a
 * choice opened, or this one retired by a choice: `retiredAs`), its own
 * store's `state` of the key asked before `read`: core's row after,
 * settled. Recorded with its event, ending a choice pending on it: a key
 * their store holds; one core's row has open, as a choice opened it,
 * before anything was read under it, so the choice is taken back at once;
 * one core's row records retired, as theirs now. Without: one the Brain
 * holds forgotten by them (a forget core's database lost), audited as it
 * was made. Throws `brain.forget_missing` for any other key: one nothing
 * kept or opened, one only the Brain records retired (core's database lost
 * the retirement, and the choice made again retires it again), and one
 * only a disconnect's closing erased. Never asked once connect says the
 * connection is disconnected (`forgetCapture`).
 */
const recordedFrom = async (
  env: Env,
  db: DrizzleD1Database & { $client: D1Database },
  capture: OwnCapture,
  read: Row | undefined,
  state: Awaited<ReturnType<typeof stateOf>>
): Promise<Row | undefined> => {
  const { personId, connectionId, first, generation } = capture;
  const key = captureKeyOf(first, generation);
  const retired = retiredAs(read, generation);
  const brain =
    retired || state !== "held"
      ? await brainStateOf(env, capture, key)
      : "held";
  const forgottenBefore =
    brain === "erased" && !(await retirementStands(env, capture, generation));
  if (forgottenBefore) {
    await recordAgain(env, db, capture);
    return await settledRowOf(env, db, capture);
  }
  if (
    !retired &&
    brain !== "held" &&
    !(brain === "free" && openAs(read, generation))
  ) {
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
  return await settledRowOf(env, db, capture);
};

/**
 * Forgets `source`, one of `personId`'s own captures: records it, then
 * erases it for good from both of the Brain's stores (the header). Answers
 * only once that is done. Theirs to forget: a key their store holds, the
 * generation a choice opened before anything is read under it (taking the
 * choice back), and one a choice retired as core's row says (ending the
 * choice pending on it). Safe to repeat, also at once and once connect
 * says its connection is disconnected, when nothing new is written: a key
 * they forgot answers alike each time, writing and recording nothing more,
 * which is all a repeat's answer says (`forgottenBy`): that key is
 * forgotten and erased, whatever is kept of its item under a later
 * generation. Throws `brain.forget_missing` for
 * anything else, a key a choice only retired among them, pending or let go
 * past, and what the Brain throws when the erasure failed: recorded all
 * the same, nothing of it is served, and the clock finishes it.
 */
export const forgetCapture = async (
  env: Env,
  personId: string,
  source: unknown
): Promise<void> => {
  const capture = await ownCaptureOf(env, personId, namedPartsOf(source));
  const { first, generation } = capture;
  const key = captureKeyOf(first, generation);
  // Their store first, then core's row: a key a forget beside this one
  // erased meanwhile is read with its record.
  const state = await stateOf(env, personId, key);
  const db = drizzle(env.DB);
  const read = await settledRowOf(env, db, capture);
  if (recordsForgotten(read, generation) && !retiredAs(read, generation)) {
    // Recorded and erased before, by this item's record, unless a choice
    // only retired it before it was let go past. A key their store still
    // holds under a record past it (a restore of core's database alone):
    // erased all the same.
    if (!(await forgottenBy(env, capture, read))) {
      throw missing();
    }
    if (state === "held") {
      await erased(env, personId, key);
    }
    return;
  }
  if (capture.status === "disconnected") {
    // Nothing new is written for a connection a disconnect closes, or is
    // about to, also where core's database lost the drain's fence: its
    // drain erases the rest.
    throw missing();
  }
  const recorded = await recordedFrom(env, db, capture, read, state);
  // A choice beside this one that retired this very key as it was
  // recorded: their forget ends that choice all the same.
  const now =
    !retiredAs(read, generation) && retiredAs(recorded, generation)
      ? await recordedFrom(env, db, capture, recorded, state)
      : recorded;
  // Recorded by a call beside this one, it is forgotten all the same; not
  // at all, they may no longer act, its disconnect was drained, or only a
  // choice's retirement holds it, pending or let go past since.
  if (!(await forgottenBy(env, capture, now))) {
    throw missing();
  }
};

/**
 * Most owed erasures one run of the clock finishes, at most six calls each
 * (its mark, their own store and the shared store for its key and again
 * for its forget's or retirement's record, `finished`, then its record),
 * four of them to the Brain: about 400 Brain calls and 600 subrequests,
 * with the read that lists them, on top of the shares the shared erasures and
 * Brain sync take (shared-reads.ts `brainCallsPerTick`), out of the room
 * the raised limit leaves the clock's other tasks.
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
 * The clock calls it. Answers how many failed.
 */
export const completeOwedForgets = async (
  env: Env,
  at: Date
): Promise<number> => {
  const db = drizzle(env.DB);
  const owed = await db
    .select()
    .from(captureGenerations)
    .where(sql`${captureGenerations.erasing} = 1`)
    .orderBy(asc(captureGenerations.triedAt), asc(captureGenerations.sourceId))
    .limit(owedForgetsPerTick);
  let failed = 0;
  for (const row of owed) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- one erasure at a time
      const marked = await db
        .update(captureGenerations)
        .set({ triedAt: at })
        .where(owes(row))
        .returning({ sourceId: captureGenerations.sourceId });
      if (marked.length > 0) {
        // oxlint-disable-next-line no-await-in-loop -- one erasure at a time
        await finished(env, row);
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
 * Whether `read`, core's row of an item, is one a choice made from
 * `origin` goes on from (`opened`): that generation forgotten by its
 * person, or a retirement a choice from it left pending.
 */
const goesOnFrom = (read: Row, origin: number): boolean =>
  read.forgotten && (pendingChoiceOf(read) ?? read.generation) === origin;

/**
 * Opens the generation after core's row of `capture`'s item, settled, for
 * a choice made from `origin`, the generation its person forgot last as
 * they chose (`allowCapture`), when core's row had choice revision
 * `revision`: its choice recorded in both of the Brain's stores
 * (`choiceKeyOf`), then written, at the connection's next consent revision
 * with a random token of its own (`capture_consents`), with its event (the
 * header). A next generation the Brain erased by its key, while core's row
 * stayed, was forgotten since (core's row behind the Brain): recorded so
 * again (`recordedAgain`), and this choice, named from a generation since
 * passed, opens nothing (`brain.forget_missing`): they choose again from
 * the one they forgot last. One only its group's closing erased opens
 * nothing either. One a choice opened whose record core's database lost
 * (the Brain holds the choice, core's row doesn't) is retired first:
 * recorded forgotten, with no event, as retired by a choice from `origin`,
 * and erased in both stores, so what a read under way kept, or keeps
 * later, of the choice that was lost is erased or refused, never kept
 * under this one; then this choice opens the one after.
 *
 * Each step is a write from the row as it was read, and goes on only from
 * a row it goes on from (`goesOnFrom`), read again after each step and
 * moved on by it: `origin` forgotten, or a retirement a choice from
 * `origin` left pending (this one's write, or the same choice's made
 * again, beside it or cut off before), never from anything else, as a
 * forget, or another choice, made meanwhile came after it. Answers once a
 * choice opened a generation since they chose (a revision past
 * `revision`, which only a choice raises), by this call or one beside it,
 * whatever came after: never on a retirement still pending, nor on a
 * forget alone. Throws `brain.forget_missing` for anything else.
 */
const opened = async (
  env: Env,
  capture: OwnCapture,
  origin: number,
  revision: number
): Promise<void> => {
  const { personId, connectionId, first } = capture;
  const db = drizzle(env.DB);
  let read = await settledRowOf(env, db, capture);
  // Generation 0 is the least a row holds: each step must move it past.
  let last = -1;
  while (
    read !== undefined &&
    read.generation > last &&
    goesOnFrom(read, origin)
  ) {
    last = read.generation;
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
      const now = await rowOf(db, capture);
      if (now === undefined || now.generation <= read.generation) {
        // oxlint-disable-next-line no-await-in-loop -- once
        if (!(await retirementStands(env, capture, next))) {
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
    } else if (
      // A row moved since it was read (the same choice beside this one
      // opened the next, say) records nothing: it is read again below.
      // oxlint-disable-next-line no-await-in-loop -- each step in turn
      await stillAsRead(db, capture, read)
    ) {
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
    read = await settledRowOf(env, db, capture);
  }
  // Not opened since they chose: they may no longer act, it was
  // disconnected, or a forget, or another choice's retirement, is all that
  // moved it.
  if (read === undefined || read.revision <= revision) {
    throw missing();
  }
};

/**
 * Lets later reads of the item `source` names (one of `personId`'s own
 * captures, as it was when they forgot it) be kept again, under its next
 * generation (`opened`), from the connection's next consent revision on
 * (the header): only while its connection is theirs and takes calls, and
 * only from a generation they forgot before they chose, as core's row
 * said as it was asked, or as the Brain says where core's database lost
 * it, recorded again by this very call (`recordAgain`): never one
 * forgotten after it was asked, which takes a choice of its own. Safe to
 * repeat: made again by its key, a choice cut off after it retired a
 * generation is finished, and a key of a generation its person
 * forgot and a choice since let go past changes nothing, which is all its
 * answer then says: a choice was made from it. A key of a generation a
 * choice retired, which they never forgot, pending or let go past, is
 * refused. Throws `brain.forget_missing` for anything else, and what the
 * Brain throws when an erasure owed failed.
 */
export const allowCapture = async (
  env: Env,
  personId: string,
  source: unknown
): Promise<void> => {
  const parts = namedPartsOf(source);
  const db = drizzle(env.DB);
  // Their row as they chose, read before anything else is asked (connect
  // among them) or any erasure owed is finished: a forget recorded after
  // it is never this choice's consent.
  const asked =
    parts === undefined
      ? undefined
      : await rowOf(db, { personId, first: parts.first });
  const capture = await ownCaptureOf(env, personId, parts);
  const { generation, status } = capture;
  if (status !== "active") {
    throw missing();
  }
  const now = await settled(env, db, asked);
  const recorded =
    recordsForgotten(asked, generation) && recordsForgotten(now, generation)
      ? asked
      : await recordedAgain(env, db, capture);
  // A retirement pending as they chose that its person forgot, as the
  // Brain says where core's database lost their forget: recorded theirs
  // again by this call, so the choice pending on it never goes on. A
  // forget recorded since, by a call beside this one, came after this
  // choice: it opens nothing.
  const chosen =
    recorded !== undefined &&
    pendingChoiceOf(recorded) !== undefined &&
    !(await retirementStands(env, capture, recorded.generation))
      ? await recordAgain(env, db, {
          ...capture,
          generation: recorded.generation,
        })
      : recorded;
  if (chosen === undefined) {
    throw missing();
  }
  // The generation a choice is made from: the one they forgot last, or,
  // where a choice made from it was cut off after it retired a generation,
  // that choice's, which this finishes. Never a generation a choice
  // retired, which they never forgot; one they forgot let go past changes
  // nothing.
  const origin = pendingChoiceOf(chosen) ?? chosen.generation;
  if (
    generation > origin ||
    (generation < origin && (await retirementStands(env, capture, generation)))
  ) {
    throw missing();
  }
  if (generation === origin) {
    await opened(env, capture, origin, asked?.revision ?? 0);
  }
};
