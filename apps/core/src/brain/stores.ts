import {
  brainOf,
  erasedSource,
  personalBrainOf,
} from "@grasp-os/brain/contract";
import type {
  Access,
  Brain,
  KeyState,
  Reader,
  SourceId,
} from "@grasp-os/brain/contract";
import { log } from "@grasp-os/shared/log";
import { and, eq, lte, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { brainOwnStores } from "../db/core/schema.ts";
import { inJurisdiction } from "../durable-objects.ts";

export type BrainEnv = Pick<Env, "BRAIN_STORE" | "DURABLE_OBJECT_JURISDICTION">;

// Two kinds of store (@grasp-os/brain `BrainStore`), both in core's
// jurisdiction: the shared one, holding what more than one person may
// read, and each person's own, holding what only they may read (`owner`).
// A source's store follows from its readers (`keptIn`), so a source
// keeps its kind of readers, and its person, for its whole life: who may
// read it changes only by a person's act that makes a new source (a new
// key). Narrowing a shared source to one person is refused (`keptIn`).
// Widening one person's own to a group can't be told apart from a new
// shared source without knowing whose it was, so producers never do it:
// were one to, the private versions would stay readable to their person
// alone and go with that person's erasure. Erasing a source closes its
// key in the shared store and, for one person's own, in theirs too
// (`eraseSource`). Whoever names a person's own store
// reaches what only they may read: `ownBrain` is the one place one is
// named, and each caller passes the reader core has just verified
// (`readerOf`), the owner named in the same call's access, or the person
// whose store is erased; never anyone else.

/** The shared store: what more than one person may read. */
export const brain = (env: BrainEnv) =>
  brainOf(inJurisdiction(env, env.BRAIN_STORE));

/** `person`'s own store: what only they may read (above). */
export const ownBrain = (env: BrainEnv, person: string): Brain =>
  personalBrainOf(inJurisdiction(env, env.BRAIN_STORE), person);

/**
 * The own store of `reader`, as `readerOf` verified them, or none for a
 * reader with no person (code's recall, as their teams alone): such a
 * reader never addresses anyone's own store.
 */
export const ownBrainOf = (env: BrainEnv, reader: Reader): Brain | undefined =>
  reader.person === null ? undefined : ownBrain(env, reader.person);

/**
 * What the reader's own store answers to `read`, or `missing` when it
 * fails, logged by a fixed name alone: where a read joins what is shared
 * with what is theirs, their own part may go missing, never the shared
 * part. (A recall that reads their own store fails instead: it would
 * answer as if they held nothing.)
 */
export const ownOr = async <T>(
  read: () => Promise<T>,
  missing: T
): Promise<T> => {
  try {
    return await read();
  } catch {
    log.warn("brain.own_store_unavailable", {});
    return missing;
  }
};

/** What an add that would narrow a shared source to one person answers. */
const narrowed =
  "Refused: a source keeps the readers it was first added for, so one added for more than one person can't become one person's own: add it as a new source";

/**
 * The refusal of an add of a key the shared store has (`keyState`): as
 * erased when an erasure closed it there (`erasedSource`, which
 * producers take as final), as narrowed when a version of it is kept.
 */
const refusalOf = (state: KeyState): Error =>
  new Error(state === "erased" ? erasedSource : narrowed);

/**
 * `add` run on the store `source` is kept in for `access` (`keptIn`).
 * One person's own only while the shared store was never given its key,
 * asked before and again after: a shared source is never narrowed into a
 * person's own store, where its shared versions would stay readable to
 * those taken off. A shared add of the key that landed in between (two
 * producers at once) has the key erased and closed in their own store,
 * every version of it, and this add refused; one after the second ask is
 * a widening, which producers never do. So an earlier version of theirs
 * is lost only when a team add of the same key lands between the two asks
 * of a later add of theirs: a producer's bug. A refusal at the first ask
 * erases nothing: it can't tell what an earlier add of theirs kept from a
 * copy a failed call left, and a refused call never erases a person's own
 * content. What a failed second ask or clean-up leaves is theirs alone to
 * read, and goes with their erasure.
 */
export const keptIn = async <T>(
  env: BrainEnv,
  source: SourceId,
  access: Access,
  add: (store: Brain) => Promise<T>
): Promise<T> => {
  if (access.kind !== "owner") {
    return await add(brain(env));
  }
  const shared = brain(env);
  const before = await shared.keyState(source);
  if (before !== "free") {
    throw refusalOf(before);
  }
  const own = ownBrain(env, access.person);
  const added = await add(own);
  const after = await shared.keyState(source);
  if (after !== "free") {
    // A clean-up that fails throws its own error: the add failed.
    await own.eraseSource({ source, reason: "deleted" });
    throw refusalOf(after);
  }
  return added;
};

// How people's own stores of the new Brain are doing, for Grasp's staff
// (brain/report.ts), without reading any of them: each store tells core
// its own numbers as its alarm's tick ends (brain/work.ts `alarmHostOf`),
// kept here as one row per store, and staff read only their sums. So a
// read of the report costs one query, whatever the number of people, and
// wakes no one's store. A row holds numbers and flags alone, keyed by the
// SHA-256 of the person's id: nothing of what the store holds, no id, no
// size (only whether it is near its limit). Erasing the person removes it
// (brain/erasure.ts `erasePerson`), and so does a tick that finds the store
// holding nothing any more, so the count is of stores that hold anything.

/** What one person's own store last told core of itself: numbers and flags. */
export interface OwnStoreHealth {
  /** When its tick ended. */
  reportedAt: Date;
  waiting: number;
  /** When the item waiting longest was added; null while none waits. */
  oldestWaitingAt: Date | null;
  parked: number;
  failing: boolean;
  notRebuilt: boolean;
  nearLimit: boolean;
}

/** The sums staff read: never a row, never a person. */
export interface OwnStoresTotals {
  /** People's own stores that hold anything, as their last tick found them. */
  stores: number;
  waiting: number;
  /** When the item waiting longest across them was added; null while none waits. */
  oldestWaitingAt: Date | null;
  parked: number;
  /** Stores whose last tick failed, or failed a step, whose queue is paused, or whose ledger isn't read through. */
  failing: number;
  /** Stores whose rebuild for the shipped model isn't done. */
  notRebuilt: number;
  /** Stores near what one object holds. */
  nearLimit: number;
}

const encoder = new TextEncoder();

/** A person's own store's row key: the SHA-256 of their id, in hex. */
const keyOf = async (person: string): Promise<string> =>
  [
    ...new Uint8Array(
      await crypto.subtle.digest("SHA-256", encoder.encode(person))
    ),
  ]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");

/**
 * Keeps what `person`'s own store told of itself: in place of what it
 * told before, unless that was reported later (a late write of an older
 * tick never replaces a newer one).
 */
export const keepOwnStoreHealth = async (
  env: Pick<Env, "DB">,
  person: string,
  health: OwnStoreHealth
): Promise<void> => {
  const row = { store: await keyOf(person), ...health };
  await drizzle(env.DB)
    .insert(brainOwnStores)
    .values(row)
    .onConflictDoUpdate({
      target: brainOwnStores.store,
      set: {
        reportedAt: health.reportedAt,
        waiting: health.waiting,
        oldestWaitingAt: health.oldestWaitingAt,
        parked: health.parked,
        failing: health.failing,
        notRebuilt: health.notRebuilt,
        nearLimit: health.nearLimit,
      },
      setWhere: lte(brainOwnStores.reportedAt, health.reportedAt),
    });
};

/**
 * Removes `person`'s row: once their own store was erased, or, as of a
 * tick that ended at `reportedAt`, once it holds nothing (a row a later
 * tick wrote stays).
 */
export const forgetOwnStoreHealth = async (
  env: Pick<Env, "DB">,
  person: string,
  reportedAt?: Date
): Promise<void> => {
  const store = eq(brainOwnStores.store, await keyOf(person));
  await drizzle(env.DB)
    .delete(brainOwnStores)
    .where(
      reportedAt === undefined
        ? store
        : and(store, lte(brainOwnStores.reportedAt, reportedAt))
    );
};

/** The sums of every row, in one query. */
export const ownStoresTotals = async (
  env: Pick<Env, "DB">
): Promise<OwnStoresTotals> => {
  const [totals] = await drizzle(env.DB)
    .select({
      stores: sql<number>`count(*)`,
      waiting: sql<number>`coalesce(sum(${brainOwnStores.waiting}), 0)`,
      oldestWaitingAt: sql<
        number | null
      >`min(${brainOwnStores.oldestWaitingAt})`,
      parked: sql<number>`coalesce(sum(${brainOwnStores.parked}), 0)`,
      failing: sql<number>`coalesce(sum(${brainOwnStores.failing}), 0)`,
      notRebuilt: sql<number>`coalesce(sum(${brainOwnStores.notRebuilt}), 0)`,
      nearLimit: sql<number>`coalesce(sum(${brainOwnStores.nearLimit}), 0)`,
    })
    .from(brainOwnStores);
  if (totals === undefined) {
    throw new Error("The sum of people's own stores came back empty");
  }
  return {
    ...totals,
    oldestWaitingAt:
      totals.oldestWaitingAt === null ? null : new Date(totals.oldestWaitingAt),
  };
};
