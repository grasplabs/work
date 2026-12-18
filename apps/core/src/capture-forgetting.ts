import { brainErrors } from "@grasp-os/shared/brain";
import { connectionOwnersSchema } from "@grasp-os/shared/connect";
import type { ConnectionOwner } from "@grasp-os/shared/connect";
import { errorName, log } from "@grasp-os/shared/log";
import { and, eq, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { z } from "zod";

import { auditedBatch, outboxedIfChanged } from "./audit-outbox.ts";
import { memberMayAct } from "./auth/membership-sql.ts";
import { eraseSource, ownCaptureKeyState } from "./brain-next.ts";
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
//   revision, written in one statement with its event. A read is kept in
//   it only if its call saw that revision before it was sent
//   (capture-generations.ts `consentRevisionOf`): a read under way as
//   they chose is kept nowhere, however its hosts' clocks run.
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
// generation past the row's records it there. A choice to keep it again
// never opens a generation the Brain closed since: each one its store says
// is erased is recorded forgotten again and its erasure finished in both
// stores before the next is tried, so the choice opens the first key their
// store never closed, and its event names that one.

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
const recordsForgotten = (row: Row | undefined, generation: number) =>
  row !== undefined &&
  (row.generation > generation ||
    (row.generation === generation && row.forgotten));

/**
 * The statement that moves the row of `capture`'s item from `read` (none
 * yet, or as it was read) to `to`, only if it is still as read, the
 * person may still act, their erasure hasn't begun and no disconnect of
 * the connection was drained (the header). `outboxedIfChanged` after it
 * records it only if it moved.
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
  }
) => {
  const mayStill = sql`NOT ${disconnected(connectionId)} AND NOT ${erasureBegan(personId)} AND ${memberMayAct(personId)}`;
  if (read === undefined) {
    return insertWhere(
      db,
      captureGenerations,
      { sourceId: first, personId, connectionId, revision: 0, ...to },
      sql`NOT EXISTS (SELECT 1 FROM ${captureGenerations} WHERE ${captureGenerations.sourceId} = ${first}) AND ${mayStill}`
    );
  }
  return db
    .update(captureGenerations)
    .set(to)
    .where(
      and(
        eq(captureGenerations.sourceId, first),
        eq(captureGenerations.generation, read.generation),
        eq(captureGenerations.forgotten, read.forgotten),
        eq(captureGenerations.erasing, read.erasing),
        mayStill
      )
    );
};

/**
 * The connection's next consent revision, as SQL: one past the highest
 * any choice on it opened (capture-generations.ts `consentRevisionOf`),
 * taken in the statement that writes it, so no two choices share one.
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
 * Core's row of the item `first` names, with any erasure it owes finished
 * first: what every change to it starts from, so none moves it on while an
 * erasure is owed.
 */
const settledRowOf = async (
  env: Env,
  db: DrizzleD1Database,
  first: string
): Promise<Row | undefined> => {
  const row = await rowOf(db, first);
  if (row?.erasing !== true) {
    return row;
  }
  await finished(env, row);
  return await rowOf(db, first);
};

/** What `personId`'s own store has of the capture `key`. */
const stateOf = async (env: Env, personId: string, key: string) =>
  await ownCaptureKeyState(env, { personId, source: captureSource(key) });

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
  if (state !== "held" || capture.status === "disconnected") {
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

/** Most owed erasures one run of the clock finishes, three calls each. */
const owedForgetsPerTick = 100;

/**
 * Finishes the erasures recorded forgets still owe (`finished`), a run's
 * share at a time, so one that failed or was cut off ends without anyone
 * asking again. One that fails again is logged and left for the next run.
 * The clock calls it.
 */
export const completeOwedForgets = async (env: Env): Promise<void> => {
  const owed = await drizzle(env.DB)
    .select()
    .from(captureGenerations)
    .where(sql`${captureGenerations.erasing} = 1`)
    .limit(owedForgetsPerTick);
  for (const row of owed) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- one erasure at a time
      await finished(env, row);
    } catch (error) {
      log.warn("brain.capture_forget_owed", {
        connectionId: row.connectionId,
        errorName: errorName(error),
      });
    }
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
  // while its item is kept again.
  const read = await settledRowOf(env, db, first);
  if (read !== undefined && read.generation > generation) {
    return;
  }
  if (read?.generation !== generation || !read.forgotten) {
    throw missing();
  }
  const next = generation + 1;
  const state = await stateOf(env, personId, captureKeyOf(first, next));
  if (state !== "free") {
    // Core's row is behind the Brain (a restore of its database alone):
    // the next generation was let go and kept since. One the Brain closed
    // was forgotten too: recorded so again, owing its erasure, which is
    // finished in both stores (its forget was audited as it was made).
    // Either way this choice, named from a generation since passed, opens
    // nothing: they choose again from the one they forgot last.
    if (state === "erased") {
      await moved(db, capture, read, {
        generation: next,
        forgotten: true,
        erasing: true,
      });
      await settledRowOf(env, db, first);
    }
    throw missing();
  }
  await auditedBatch(env, db, [
    moved(db, capture, read, {
      generation: next,
      forgotten: false,
      erasing: false,
      revision: nextRevision(connectionId),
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
