import { sha256Hex } from "@grasp-os/shared/encoding";
import type { SyncAbout, SyncItem } from "@grasp-os/shared/sync";
import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";

import { erasureBegan } from "../../auth/membership-sql.ts";
import {
  brainSyncItems,
  brainSyncSources,
  homeBriefDue,
  users,
} from "../../db/core/schema.ts";
import { insertWhere } from "../../db/insert-where.ts";
import type { SourceReaders } from "../index.ts";
import { SyncStoppedError } from "./budget.ts";
import type { Budget } from "./budget.ts";
import type { Routes, VerifiedOwner } from "./placement.ts";
import { sourceRowOf } from "./rows.ts";
import type { Database, Item, Kind, Reads, Source, Writes } from "./rows.ts";

// A page being applied: what its steps work with, and the checks and
// counters each of their writes carries.

/**
 * An item a page names: there, as it now is, or gone, named by its ID
 * alone (a declared sync's deletions name no kind).
 */
export type PresentItem = Extract<SyncItem, { gone: false }> & {
  about?: SyncAbout;
};

export type PageItem = PresentItem | { gone: true; id: string };

/** The items in one batch of a page, with its reader and version checks. */
export interface Applicable {
  items: readonly PageItem[];
  /**
   * The items whose readers in the shared store the page already changed
   * before their content was read (`applyPageItems`): not changed again.
   */
  narrowed?: ReadonlySet<string>;
  /**
   * The items whose content was read at another version than the page
   * names (`whereRead`): nothing of them added, and what the Brain holds of
   * them left as the page's removals made it.
   */
  withheld?: ReadonlySet<string>;
}

/** What a run holds while it applies a page. */
export interface Applying {
  env: Env;
  /** Reads, and batches of statements `write` made: never a write of its own. */
  db: Reads;
  /**
   * The audit outbox's own statements and Home's mark (`marksHomeDue`)
   * alone, each after a fenced write (`changes()`).
   */
  outbox: Database;
  /** Every write of the page, fenced by the source's lease (`writesOf`). */
  write: Writes;
  source: Source;
  verifiedOwner: VerifiedOwner | undefined;
  sequence: number;
  budget: Budget;
  /** When core read the page: every add and change of readers is as of then. */
  readAt: Date;
  /** How many of the page's items this read found nothing of to keep. */
  skipped: number;
  /** A listing populates the archive. Changes enter recent memory. */
  priority: "archive" | "recent";
  kind: Kind;
  routes: Routes;
  /**
   * Whether this run marks Home due (`marksHomeDue`): the clock's run does,
   * a Home brief's own delta sync (`syncPersonalHomeDelta`) doesn't.
   */
  marksHome: boolean;
  /**
   * The page's counters as stored, this read's included: as the claimed
   * row had them, each one up as this read counts it, so the commit needs
   * no read of its own (the run holds the source alone).
   */
  counts: { added: number; changed: number; removed: number };
}

/**
 * One of the page's counters, one up, while the run holds the source (and
 * `when` holds, if given: a write earlier in the same batch took effect).
 */
export const counted = (
  applying: Applying,
  counter: "added" | "changed" | "removed",
  when: SQL = sql`1 = 1`
) =>
  applying.write
    .update(
      brainSyncSources,
      { [counter]: sql`${brainSyncSources[counter]} + 1` },
      sql`${sourceRowOf(applying.source, applying.source.place)} AND ${when}`
    )
    .returning({ leaseId: brainSyncSources.leaseId });

/** The row of `item` as the statement `where` picks it. */
export const itemWhere = (applying: Applying, itemId: string): SQL =>
  sql`${brainSyncItems.connectionId} = ${applying.source.connectionId} AND ${brainSyncItems.feed} = ${applying.source.feed} AND ${brainSyncItems.itemId} = ${itemId}`;

/**
 * `row` as the run read it, still in the place the run acts for, as SQL:
 * the same generation, in this place (the run's lease the statement's
 * fence adds, `writesOf`). Every statement that holds, leaves or erases
 * an item for a place checks it in the statement itself: a page of
 * another place may have brought the item there since it was read
 * (`bringBack`), with the same generation, and what this place says of an
 * item no longer in it changes nothing.
 */
export const stillHere = (applying: Applying, row: Item): SQL =>
  sql`${itemWhere(applying, row.itemId)} AND ${brainSyncItems.generation} = ${row.generation} AND ${brainSyncItems.place} = ${applying.source.place}`;

/** Throws when a batch's last statement, the counter, found the run no longer holding its source. */
export const heldAfter = (counter: readonly unknown[]): void => {
  if (counter.length === 0) {
    throw new SyncStoppedError("lost");
  }
};

/** When the provider says `item` changed, or the read's time if it says none it can use. */
export const changedOf = (item: { changedAt: string }, readAt: Date): Date => {
  const at = new Date(item.changedAt);
  return Number.isNaN(at.getTime()) ? readAt : at;
};

/** `counter` one up in what this read knows of the page's counters, once stored. */
export const countedIn = (
  applying: Applying,
  counter: "added" | "changed" | "removed",
  stored: readonly unknown[]
): void => {
  heldAfter(stored);
  applying.counts[counter] += 1;
};

/**
 * A hash of `item`'s change marker, as its row keeps it: names no reader
 * and no content, and tells a page that passes over an item held at that
 * version from one that changed it.
 */
export const markerOf = async (item: { version: string }): Promise<string> =>
  await sha256Hex(item.version);

/** A change key: a hash of what makes a version this one. */
export const changeOf = async (parts: readonly unknown[]): Promise<string> =>
  await sha256Hex(JSON.stringify(parts));

/**
 * The calls core makes to resolve `readers` for the Brain: one batch for
 * a list of them (brain/source-readers.ts `ensureReaderPrincipals`), none for a
 * place's group or a person.
 */
export const readerCalls = (readers: SourceReaders): number =>
  readers.kind === "readers" ? 1 : 0;

/**
 * Home's mark for the person whose own mail or calendar changed
 * (`home_brief_due`, which the clock's `home.auto_refresh` drains), as the
 * statement after the write that records the change, in its batch: the
 * page's commit (`settle`), or an item's facts alone (`add`). Written
 * with it or not at all, only if the run still held its source (the
 * statement before it changed a row), and never for someone whose
 * erasure began. A repeat keeps the row's due time, so its place in the
 * queue and any cooldown, and moves `marked_at` on, by a millisecond at
 * the same clock time: a refresh that read the row before clears only the
 * mark it read (`drainDueHomeBriefs`).
 */
export const marksHomeDue = (applying: Applying, now: number) => {
  const { outbox, source, kind } = applying;
  if (
    !applying.marksHome ||
    source.personId === null ||
    (kind !== "mail" && kind !== "event")
  ) {
    return [];
  }
  const at = new Date(now);
  return [
    insertWhere(
      outbox,
      homeBriefDue,
      { userId: source.personId, dueAt: at, markedAt: at },
      sql`changes() > 0 AND EXISTS (SELECT 1 FROM ${users} WHERE ${users.id} = ${source.personId}) AND NOT ${erasureBegan(source.personId)}`
    ).onConflictDoUpdate({
      target: homeBriefDue.userId,
      set: {
        markedAt: sql`max(${homeBriefDue.markedAt} + 1, excluded.marked_at)`,
      },
    }),
  ];
};
