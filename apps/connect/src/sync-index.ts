import { sha256Hex } from "@grasp-os/shared/encoding";
import { canonicalJson } from "@grasp-os/shared/json";
import type { Json } from "@grasp-os/shared/json";
import { DurableObject } from "cloudflare:workers";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import { migrate } from "drizzle-orm/durable-sqlite/migrator";

import migrations from "./db/sync-index/migrations/migrations.js";
import {
  checkpoints,
  records,
  staged,
  stagedRecords,
  state,
  tombstones,
} from "./db/sync-index/schema.ts";

// One sync source's index: a connection, one of its connector's syncs
// (its feed) and a place in it. A sync reads a page of records from a
// stream's checkpoint; connect stages the page here, which diffs it
// against what core has, tells core what changed in one event, and
// commits the page once core took it. Connect keeps ids and hashes,
// never the records.
//
// The ways it can fail, and how each is closed:
//
// - The index running ahead of core. A page changes nothing until it is
//   committed, which the caller does once core took the page's event; a
//   staged page that never is (the event failed, connect stopped) is
//   replaced by the next stage, so core is told of it again. Were the
//   index to move first, a deletion core never heard of would be lost
//   for good: the record would be gone from both sides of the next diff.
// - A commit landing twice, or late. Only the staged page commits; the
//   page committed last is kept, so the same commit sent again is
//   answered as made and changes nothing; any other page is refused as
//   stale. The check and the write are one synchronous transaction.
// - A listing finished early. Only a listing's last page, committed and
//   not a restart, finishes it; a failed page is never committed, and a
//   restart opens a new listing, keeping what the old one saw until the
//   new one finishes. Finishing turns every record of an older
//   generation into a tombstone in the same transaction as the page.
// - Dying half-way. Each commit is one transaction: after a restart the
//   index is as before it, the page still staged, or as after it.
// - Size. A listing may see some 200,000 ids: none is ever loaded at once.
//   A page is diffed in SQL against the ids it names, a finished listing
//   tombstones in two statements, and deletions go out in pages of
//   `deletionsPerPage`.

/** A sync's two streams: the changes since its checkpoint, and a full listing. */
export type IndexStream = "changes" | "listing";

/** A record as the index knows it: its id and the hash of it (`recordHash`). */
export interface IndexedRecord {
  id: string;
  hash: string;
}

/**
 * One page a sync read: its records as ids and hashes, the ids the vendor
 * said were deleted, the stream's next checkpoint (null for none), and
 * whether the stream has more. A listing's page also says whether it
 * restarts the listing: the vendor dropped its cursor, and the caller read
 * from the start. An id both among the records and deleted is deleted.
 */
export type IndexPage = {
  records: readonly IndexedRecord[];
  deleted: readonly string[];
  checkpoint: string | null;
  hasMore: boolean;
} & ({ stream: "changes" } | { stream: "listing"; restart: boolean });

/**
 * A staged page: its id, to commit it with, and what core is to be told of
 * it, the ids it adds or changes and the ids it deletes.
 */
export interface StagedPage {
  pageId: string;
  changed: string[];
  deleted: string[];
}

/** A staged page of deletions a finished listing found. */
export interface DeletionPage {
  pageId: string;
  deleted: string[];
}

/**
 * What a commit did: committed the staged page, found it committed
 * already (the same commit again), or refused a page that isn't staged.
 */
export type CommitOutcome = "committed" | "replayed" | "stale";

/** A sync source: a connection, one of its connector's syncs, and a place in it. */
export interface IndexSource {
  connectionId: string;
  feed: string;
  place: string;
}

/** How many deletions one page carries. */
export const deletionsPerPage = 100;

/** A record's hash: the SHA-256 of its canonical JSON, in hex. */
export const recordHash = async (record: Json): Promise<string> =>
  await sha256Hex(canonicalJson(record));

type Db = DrizzleSqliteDODatabase;

const noState = { generation: 0, listing: false, committed: null };

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** Stages `page`, dropping the page staged before and its records. */
const replaceStaged = (tx: Tx, page: typeof staged.$inferInsert): void => {
  tx.delete(staged).run();
  tx.delete(stagedRecords).run();
  tx.insert(staged).values(page).run();
};

/**
 * Applies the staged page's records at `generation`: each it has, added or
 * changed and seen by it (no longer a tombstone), each it deletes, gone.
 */
const applyRecords = (tx: Tx, generation: number): void => {
  tx.run(sql`
    INSERT INTO ${records} (id, hash, generation)
    SELECT id, hash, ${generation} FROM ${stagedRecords}
    WHERE hash IS NOT NULL
    ON CONFLICT (id) DO UPDATE SET
      hash = excluded.hash, generation = excluded.generation`);
  tx.run(sql`
    DELETE FROM ${tombstones}
    WHERE id IN (SELECT id FROM ${stagedRecords} WHERE hash IS NOT NULL)`);
  tx.run(sql`
    DELETE FROM ${records}
    WHERE id IN (SELECT id FROM ${stagedRecords} WHERE hash IS NULL)`);
};

/** One sync source's index of what core has of it. */
export class SyncIndex extends DurableObject<Env> {
  readonly #db: Db = drizzle(this.ctx.storage);
  /** Whether its schema is current; not after `erase`, which drops it. */
  #migrated = false;

  /** The index, its schema brought up to date on first use. */
  async #open(): Promise<Db> {
    if (!this.#migrated) {
      await migrate(this.#db, migrations);
      this.#migrated = true;
    }
    return this.#db;
  }

  /** Where `stream` reads on from; null to read from its start. */
  async checkpoint(stream: IndexStream): Promise<string | null> {
    const db = await this.#open();
    const row = db
      .select({ checkpoint: checkpoints.checkpoint })
      .from(checkpoints)
      .where(eq(checkpoints.stream, stream))
      .get();
    return row?.checkpoint ?? null;
  }

  /**
   * Diffs `page` against the index and stages it, in place of any page
   * staged before: the index changes only when it is committed.
   */
  async stage(page: IndexPage): Promise<StagedPage> {
    const db = await this.#open();
    const pageId = crypto.randomUUID();
    return db.transaction((tx) => {
      replaceStaged(tx, {
        pageId,
        stream: page.stream,
        checkpoint: page.checkpoint,
        hasMore: page.hasMore,
        restart: page.stream === "listing" && page.restart,
      });
      // The last of an id the page names twice counts; a deletion over
      // all.
      tx.run(sql`
        INSERT INTO ${stagedRecords} (id, hash)
        SELECT json_extract(value, '$.id'), json_extract(value, '$.hash')
        FROM json_each(${JSON.stringify(page.records)}) WHERE true
        ON CONFLICT (id) DO UPDATE SET hash = excluded.hash`);
      tx.run(sql`
        INSERT INTO ${stagedRecords} (id, hash)
        SELECT value, NULL FROM json_each(${JSON.stringify(page.deleted)})
        WHERE true
        ON CONFLICT (id) DO UPDATE SET hash = NULL`);
      const changed = tx
        .all<{ id: string }>(
          sql`
          SELECT s.id FROM ${stagedRecords} s
          LEFT JOIN ${records} r ON r.id = s.id
          WHERE s.hash IS NOT NULL AND (r.hash IS NULL OR r.hash <> s.hash)
          ORDER BY s.id`
        )
        .map(({ id }) => id);
      // Only what core has: an id it was never told of, it needn't forget.
      const deleted = tx
        .all<{ id: string }>(
          sql`
          SELECT s.id FROM ${stagedRecords} s
          JOIN ${records} r ON r.id = s.id
          WHERE s.hash IS NULL
          ORDER BY s.id`
        )
        .map(({ id }) => id);
      return { pageId, changed, deleted };
    });
  }

  /**
   * Stages the next page of deletions a finished listing found, in place
   * of any page staged before; null when there are none. They leave the
   * index only when it is committed.
   */
  async nextDeletions(): Promise<DeletionPage | null> {
    const db = await this.#open();
    return db.transaction((tx) => {
      if (
        tx.select({ id: tombstones.id }).from(tombstones).get() === undefined
      ) {
        return null;
      }
      const pageId = crypto.randomUUID();
      replaceStaged(tx, {
        pageId,
        stream: "deletions",
        checkpoint: null,
        hasMore: false,
        restart: false,
      });
      tx.run(sql`
        INSERT INTO ${stagedRecords} (id, hash)
        SELECT id, NULL FROM ${tombstones}
        ORDER BY id LIMIT ${deletionsPerPage}`);
      const deleted = tx
        .select({ id: stagedRecords.id })
        .from(stagedRecords)
        .orderBy(stagedRecords.id)
        .all()
        .map(({ id }) => id);
      return { pageId, deleted };
    });
  }

  /**
   * Commits the staged page `pageId`: moves the index and the stream's
   * checkpoint, and, for a listing's last page, tombstones what the
   * listing didn't see. The same page again changes nothing; a page that
   * isn't staged is refused.
   */
  async commit(pageId: string): Promise<CommitOutcome> {
    const db = await this.#open();
    return db.transaction((tx) => {
      const current =
        tx.select().from(state).where(eq(state.id, 1)).get() ?? noState;
      const page = tx
        .select()
        .from(staged)
        .where(eq(staged.pageId, pageId))
        .get();
      if (page === undefined) {
        return current.committed === pageId ? "replayed" : "stale";
      }
      let { generation, listing } = current;
      if (page.stream === "deletions") {
        tx.run(
          sql`DELETE FROM ${tombstones} WHERE id IN (SELECT id FROM ${stagedRecords})`
        );
      } else {
        // A listing's first page, or one that restarts it, opens a new
        // generation; the old one's records stay until this one finishes.
        if (page.stream === "listing" && (page.restart || !listing)) {
          generation += 1;
          listing = true;
        }
        applyRecords(tx, generation);
        const finishes =
          page.stream === "listing" && !page.restart && !page.hasMore;
        if (finishes) {
          tx.run(sql`
            INSERT INTO ${tombstones} (id)
            SELECT id FROM ${records} WHERE generation < ${generation}
            ON CONFLICT (id) DO NOTHING`);
          tx.run(sql`DELETE FROM ${records} WHERE generation < ${generation}`);
          listing = false;
        }
        if (finishes || page.checkpoint === null) {
          tx.delete(checkpoints)
            .where(eq(checkpoints.stream, page.stream))
            .run();
        } else {
          tx.insert(checkpoints)
            .values({ stream: page.stream, checkpoint: page.checkpoint })
            .onConflictDoUpdate({
              target: checkpoints.stream,
              set: { checkpoint: page.checkpoint },
            })
            .run();
        }
      }
      tx.delete(staged).run();
      tx.delete(stagedRecords).run();
      const next = { generation, listing, committed: pageId };
      tx.insert(state)
        .values({ id: 1, ...next })
        .onConflictDoUpdate({ target: state.id, set: next })
        .run();
      return "committed";
    });
  }

  /** Deletes everything the index holds, its schema too. */
  async erase(): Promise<void> {
    await this.ctx.storage.deleteAll();
    this.#migrated = false;
  }
}

/**
 * The namespace to get an index from, in the EU unless turned off, as the
 * clock's (src/clock.ts).
 */
const indexNamespace = (
  env: Pick<Env, "SYNC_INDEX" | "DURABLE_OBJECT_JURISDICTION">
): DurableObjectNamespace<SyncIndex> =>
  env.DURABLE_OBJECT_JURISDICTION === "none"
    ? env.SYNC_INDEX
    : env.SYNC_INDEX.jurisdiction("eu");

/** The index of `source`, by its connection, feed and place. */
export const syncIndex = (
  env: Pick<Env, "SYNC_INDEX" | "DURABLE_OBJECT_JURISDICTION">,
  source: IndexSource
): DurableObjectStub<SyncIndex> =>
  indexNamespace(env).getByName(
    JSON.stringify([source.connectionId, source.feed, source.place])
  );
