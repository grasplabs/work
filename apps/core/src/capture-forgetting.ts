import { brainErrors } from "@grasp-os/shared/brain";
import { connectionOwnersSchema } from "@grasp-os/shared/connect";
import { and, eq, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { z } from "zod";

import { auditedBatch, outboxedIfChanged } from "./audit-outbox.ts";
import { mayAct } from "./auth/membership-sql.ts";
import { eraseSource, ownCaptureKeyState } from "./brain-next.ts";
import { closed as disconnected } from "./brain-sync.ts";
import {
  captureKeyOf,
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
//   of the item (`capture_generations`: its generation, forgotten), with
//   its audit event in the same batch, written only once their own store
//   holds the key and only if the row is as it was read: so a forget is
//   audited once, at the moment it was recorded, however often it is
//   tried, and never for a key their store never held (a key nothing
//   kept, or one a disconnect closed with its whole connection, which the
//   store answers alike). From the record on, nothing more of the item is
//   kept (`captureIdAt`). Then the key is erased in their own store
//   (`eraseSource`): every version, its passages and vectors, queued work
//   and any export holding it, recorded in the Brain's ledger, so a
//   restore of an older copy erases it again, and the key stays closed:
//   a capture under way is refused there (`erased`). A capture keeps no
//   memories (it is added without `said`), so none are drawn to erase.
//   An erasure that failed or never ran is finished by the next call
//   about the key, a forget or a choice to keep it again: the record says
//   it is owed, and only a key still held is erased.
// - Keeping it again is the person's explicit choice (`allowCapture`),
//   made only while the connection is still their own and connected, and
//   only from a generation the record says they forgot: its erasure
//   finished first, then the item's next generation (a key never used,
//   `captureKeyOf`) and the moment of the choice, the database's own time
//   (`allowed_at`), written in one statement with its event. A read is
//   kept again only if core sent its call after that moment: a read under
//   way as they chose, or sent in the same millisecond, is kept nowhere.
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
// Brain refuses (kept nowhere, the safe side), a forget of a generation
// past the row's records it there, and a generation forgotten after the
// restored moment can't be let go again, as nothing records it: the
// person names the key it was kept under to forget it, and a choice to
// keep it again starts only from a record.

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
  /** Whether its connection takes calls now, as connect says at this call. */
  active: boolean;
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
  return { ...parts, personId, active: owner.status === "active" };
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

/** The database's own time as a statement runs, in milliseconds. */
const databaseNow = sql`CAST(unixepoch('subsec') * 1000 AS INTEGER)`;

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
  to: { generation: number; forgotten: boolean; allowedAt?: SQL }
) => {
  const mayStill = sql`NOT ${disconnected(connectionId)} AND NOT ${erasureBegan(personId)} AND ${mayAct(personId)}`;
  if (read === undefined) {
    return insertWhere(
      db,
      captureGenerations,
      {
        sourceId: first,
        personId,
        connectionId,
        allowedAt: null,
        ...to,
      },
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
        mayStill
      )
    );
};

/** Erases `key` from `personId`'s own store for good, reason `deleted`. */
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

/** What `personId`'s own store has of the capture `key`. */
const stateOf = async (env: Env, personId: string, key: string) =>
  await ownCaptureKeyState(env, { personId, source: captureSource(key) });

/**
 * Forgets `source`, one of `personId`'s own captures: records it, then
 * erases it for good from their own store (the header). Safe to repeat,
 * also once its connection was disconnected: a key they forgot answers
 * alike each time. Throws `brain.forget_missing` for anything else, and
 * what the Brain throws when the erasure failed: then it must be asked
 * again.
 */
export const forgetCapture = async (
  env: Env,
  personId: string,
  source: unknown
): Promise<void> => {
  const capture = await ownCaptureOf(env, personId, source);
  const { connectionId, first, generation } = capture;
  const key = captureKeyOf(first, generation);
  const db = drizzle(env.DB);
  const read = await rowOf(db, first);
  const state = await stateOf(env, personId, key);
  if (!recordsForgotten(read, generation)) {
    // Only a key their own store holds: not one nothing kept, nor one a
    // disconnect closed with its connection, which it answers alike.
    if (state !== "held") {
      throw missing();
    }
    await auditedBatch(env, db, [
      moved(db, capture, read, { generation, forgotten: true }),
      outboxedIfChanged(db, {
        actor: { type: "person", userId: personId },
        action: "brain.capture.forgotten",
        target: { type: "connection", id: connectionId },
        detail: { source: key },
      }),
    ]);
    // Recorded by a call beside this one, it is forgotten all the same;
    // not at all, they may no longer act, or it was disconnected.
    if (!recordsForgotten(await rowOf(db, first), generation)) {
      throw missing();
    }
  }
  // Recorded: erased, unless an earlier call already did.
  if (state === "held") {
    await erased(env, personId, key);
  }
};

/**
 * Lets later reads of the item `source` names (one of `personId`'s own
 * captures, as it was before they forgot it) be kept again, under its next
 * generation, from now on (the header): only while its connection is
 * theirs and takes calls, and only from a generation they forgot. Safe to
 * repeat: one already let go past changes nothing. Throws
 * `brain.forget_missing` for anything else.
 */
export const allowCapture = async (
  env: Env,
  personId: string,
  source: unknown
): Promise<void> => {
  const capture = await ownCaptureOf(env, personId, source);
  const { connectionId, first, generation, active } = capture;
  if (!active) {
    throw missing();
  }
  const db = drizzle(env.DB);
  const read = await rowOf(db, first);
  if (read !== undefined && read.generation > generation) {
    return;
  }
  if (read?.generation !== generation || !read.forgotten) {
    throw missing();
  }
  // A forget that stopped before its erasure: finished first, so nothing
  // of what they forgot stays while its item is kept again.
  const key = captureKeyOf(first, generation);
  if ((await stateOf(env, personId, key)) === "held") {
    await erased(env, personId, key);
  }
  const next = generation + 1;
  await auditedBatch(env, db, [
    moved(db, capture, read, {
      generation: next,
      forgotten: false,
      allowedAt: databaseNow,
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
