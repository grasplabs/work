import type { BrainSyncConnection } from "@grasp-os/shared/brain-report";
import type { BrainSyncState } from "@grasp-os/shared/brain-sync";
import { withinTime } from "@grasp-os/shared/deadline";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { errorFields, log } from "@grasp-os/shared/log";
import { readerProofMaxAgeMs } from "@grasp-os/shared/source-readers";
import { eq, isNotNull, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { brainSyncItems, brainSyncSources } from "../../db/core/schema.ts";
import { pollMs } from "./budget.ts";
import { placeKeyOf } from "./rows.ts";

// Where each connection's syncs stand, for staff: core's rows merged with
// what connect says of its own.

/** A time a grouped read gave in milliseconds, as ISO 8601; null as null. */
const isoOf = (ms: number | null): string | null =>
  ms === null ? null : new Date(ms).toISOString();

/**
 * Where a declared sync's places stand at connect, for the staff's view
 * of the Brain (`syncForStaff`): failing (a read failed, or the vendor's
 * rate limit holds it), its latest error by code and time (a failure's
 * when it was, a rate limit's since when it holds), behind since when (a
 * run of the clock went by without connect reading a place due), and why
 * a place couldn't be read there, if one couldn't
 * (`BrainSyncConnection.unread`).
 */
interface SyncStanding {
  failing: boolean;
  error: { code: string; at: number } | null;
  behindSince: number | null;
  unread: BrainSyncConnection["unread"];
}

/**
 * Where one place stands at connect at `now`, from connect's state of it
 * (`BrainSyncState`): codes core names, never what a vendor said. A
 * connection that needs connecting again is `sync.inactive`, a failure
 * `sync.failed` and a rate limit `sync.throttled`,
 * the first before the others, which end only once it is connected again.
 */
const placeAtConnect = (state: BrainSyncState, now: number): SyncStanding => {
  let error: SyncStanding["error"] = null;
  if (state.inactiveAt !== null) {
    error = { code: "sync.inactive", at: state.inactiveAt };
  } else if (state.failedAt !== null) {
    error = { code: "sync.failed", at: state.failedAt };
  } else if (state.limitedSince !== null) {
    error = { code: "sync.throttled", at: state.limitedSince };
  }
  return {
    failing: error !== null,
    error,
    behindSince: state.pollAt < now - pollMs ? state.pollAt : null,
    unread: undefined,
  };
};

/** A place connect couldn't say anything of, and why. */
const unreadAtConnect = (
  unread: NonNullable<SyncStanding["unread"]>
): SyncStanding => ({
  failing: false,
  error: null,
  behindSince: null,
  unread,
});

/** The earlier of two times, either null for none. */
const earlierOf = (one: number | null, other: number | null): number | null => {
  if (one === null) {
    return other;
  }
  return other === null ? one : Math.min(one, other);
};

/**
 * Two places, or core's view and connect's, as one connection's
 * sync: failing if either is, the later error, the earlier behind, and
 * connect unreachable over a place it doesn't read.
 */
const mergedAtConnect = (
  one: SyncStanding,
  other: SyncStanding
): SyncStanding => {
  let error = one.error ?? other.error;
  if (one.error !== null && other.error !== null) {
    error = other.error.at > one.error.at ? other.error : one.error;
  }
  return {
    failing: one.failing || other.failing,
    error,
    behindSince: earlierOf(one.behindSince, other.behindSince),
    unread:
      one.unread === "unreachable" || other.unread === "unreachable"
        ? "unreachable"
        : (one.unread ?? other.unread),
  };
};

/**
 * How long staff's read and a person's Home wait for connect's answer: well
 * inside the time the admin gives the whole read (its `healthTimeoutMs`,
 * 5 s), so a slow connect leaves the rest of Brain health to show.
 */
export const connectStatesWithinMs = 3000;

/**
 * Where every source of the Brain's stands at connect, or those of
 * `connections` alone, in one call; none when connect can't be reached or
 * doesn't answer within {@link connectStatesWithinMs}, which is logged.
 * Staff's view then says the places it reads are unread, never fine.
 */
export const statesAtConnect = async (
  env: Pick<Env, "CONNECT">,
  connections?: readonly string[]
): Promise<BrainSyncState[] | undefined> => {
  try {
    return await withinTime(
      async () => await env.CONNECT.brainSyncStates(connections),
      connectStatesWithinMs
    );
  } catch (error) {
    log.warn("brain.sync.connect_unread", errorFields(error));
    return undefined;
  }
};

/**
 * Where each connection's declared syncs stand at connect, by
 * `${connection}\n${feed}`: each place core keeps (`declared`), and each place
 * connect reads that core keeps no row of yet, as before a first page applied
 * (a library deleted before it was ever read), with its connection's provider.
 * A place core dropped counts no more, whatever connect still reads there. A
 * place core keeps that connect doesn't read is `not_read`; every place core
 * keeps is `unreachable` when connect didn't answer (`states` undefined).
 */
const declaredAtConnect = (
  declared: readonly {
    connectionId: string;
    feed: string;
    place: string;
    provider: string;
    dropped: boolean;
  }[],
  states: readonly BrainSyncState[] | undefined,
  now: number
): Map<string, SyncStanding & { provider: string | undefined }> => {
  const kept = new Set(declared.map(placeKeyOf));
  const read = new Map(
    (states ?? []).map((state) => [placeKeyOf(state), state])
  );
  const synced = new Map<
    string,
    SyncStanding & { provider: string | undefined }
  >();
  const addPlace = (
    row: { connectionId: string; feed: string },
    at: SyncStanding,
    provider?: string
  ) => {
    const key = `${row.connectionId}\n${row.feed}`;
    const known = synced.get(key);
    synced.set(key, {
      ...(known === undefined ? at : mergedAtConnect(known, at)),
      provider: known?.provider ?? provider,
    });
  };
  for (const row of declared) {
    if (row.dropped) {
      continue;
    }
    const state = read.get(placeKeyOf(row));
    if (states === undefined) {
      addPlace(row, unreadAtConnect("unreachable"), row.provider);
    } else {
      addPlace(
        row,
        state === undefined
          ? unreadAtConnect("not_read")
          : placeAtConnect(state, now),
        row.provider
      );
    }
  }
  for (const state of states ?? []) {
    if (!kept.has(placeKeyOf(state))) {
      addPlace(state, placeAtConnect(state, now), state.provider);
    }
  }
  return synced;
};

/**
 * Staff see a hash of the connection ID, counts, times and errors, never
 * the account, places or contents. Merge core's applied pages with one
 * call to connect for all places, including those without a page yet.
 * Ignore dropped places. If connect is unreachable, mark the places
 * unread instead of reporting success. A place is overdue a day after
 * its next full listing was due. Count places, even within one feed.
 */
export const syncForStaff = async (
  env: Pick<Env, "DB" | "CONNECT">
): Promise<{
  overdueRelists: number;
  connections: BrainSyncConnection[];
  connectAnswered: boolean;
}> => {
  const db = drizzle(env.DB);
  const now = Date.now();
  const s = brainSyncSources;
  const latestError = (column: SQL) =>
    sql`(SELECT ${column} FROM ${brainSyncSources} AS e WHERE e.connection_id = ${s.connectionId} AND e.feed = ${s.feed} AND e.dropped = 0 AND e.last_error_at IS NOT NULL ORDER BY e.last_error_at DESC LIMIT 1)`;
  const [rows, held, declared, states] = await Promise.all([
    db
      .select({
        connectionId: s.connectionId,
        feed: s.feed,
        provider: sql<string>`max(${s.provider})`,
        listing: sql<number>`max(${s.listingOpen})`,
        relisting: sql<number>`max(${s.relisting})`,
        overdue: sql<number>`sum(${s.relistAt} < ${now - readerProofMaxAgeMs})`,
        syncedAt: sql<number | null>`max(${s.lastSuccessAt})`,
        failing: sql<number>`max(${s.lastErrorAt} IS NOT NULL AND (${s.lastSuccessAt} IS NULL OR ${s.lastErrorAt} > ${s.lastSuccessAt}))`,
        errorCode: sql<string | null>`${latestError(sql`e.last_error`)}`,
        errorAt: sql<number | null>`${latestError(sql`e.last_error_at`)}`,
      })
      .from(s)
      .where(eq(s.dropped, false))
      .groupBy(s.connectionId, s.feed)
      .all(),
    db
      .select({
        connectionId: brainSyncItems.connectionId,
        feed: brainSyncItems.feed,
        items: sql<number>`count(*)`,
      })
      .from(brainSyncItems)
      .where(isNotNull(brainSyncItems.store))
      .groupBy(brainSyncItems.connectionId, brainSyncItems.feed)
      .all(),
    db
      .select({
        connectionId: s.connectionId,
        feed: s.feed,
        place: s.place,
        // Its own, so a place added between this read and the grouped
        // one still names its provider.
        provider: s.provider,
        dropped: s.dropped,
      })
      .from(s)
      .all(),
    statesAtConnect(env),
  ]);
  const itemsOf = new Map(
    held.map((row) => [`${row.connectionId}\n${row.feed}`, row.items])
  );
  const atConnect = declaredAtConnect(declared, states, now);
  const fromRows = rows.map((row) => {
    const key = `${row.connectionId}\n${row.feed}`;
    const ownView: SyncStanding = {
      failing: row.failing === 1,
      error:
        row.errorCode === null || row.errorAt === null
          ? null
          : { code: row.errorCode, at: row.errorAt },
      behindSince: null,
      unread: undefined,
    };
    const there = atConnect.get(key);
    atConnect.delete(key);
    return {
      row,
      view: there === undefined ? ownView : mergedAtConnect(ownView, there),
    };
  });
  // Places connect reads of a connection's sync core keeps no row of yet:
  // no page of it applied, so listing from the start, holding nothing.
  const fromConnect = [...atConnect].map(([key, view]) => {
    const [connectionId = "", feed = ""] = key.split("\n");
    return {
      row: {
        connectionId,
        feed,
        provider: view.provider ?? "",
        listing: 1,
        relisting: 0,
        overdue: 0,
        syncedAt: null,
      },
      view,
    };
  });
  const connections = await Promise.all(
    [...fromRows, ...fromConnect].map(
      async ({ row, view }): Promise<BrainSyncConnection> => {
        const hash = await sha256Hex(row.connectionId);
        const activePhase = row.relisting === 1 ? "relisting" : "changes";
        return {
          connection: hash.slice(0, 12),
          provider: row.provider,
          feed: row.feed,
          phase: row.listing === 1 ? "listing" : activePhase,
          items: itemsOf.get(`${row.connectionId}\n${row.feed}`) ?? 0,
          syncedAt: isoOf(row.syncedAt),
          behindSince: isoOf(view.behindSince),
          relistOverdue: row.overdue > 0,
          error:
            view.error === null
              ? null
              : {
                  code: view.error.code,
                  at: new Date(view.error.at).toISOString(),
                },
          failing: view.failing,
          ...(view.unread === undefined ? {} : { unread: view.unread }),
        };
      }
    )
  );
  return {
    overdueRelists: rows.reduce((count, row) => count + row.overdue, 0),
    connections: connections.toSorted(
      (one, other) =>
        one.connection.localeCompare(other.connection) ||
        one.feed.localeCompare(other.feed)
    ),
    connectAnswered: states !== undefined,
  };
};
