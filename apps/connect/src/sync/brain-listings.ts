import type {
  BrainSources,
  BrainSourcesHeld,
} from "@grasp-os/shared/brain-sync";
import { errorFields, log } from "@grasp-os/shared/log";
import { syncErrors } from "@grasp-os/shared/sync";
import type { SyncPlaces } from "@grasp-os/shared/sync";
import { and, eq, isNotNull, lte, not, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { alias } from "drizzle-orm/sqlite-core";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";

import {
  brainListedPlaces,
  brainListings,
  connections,
  syncPicks,
} from "../db/schema.ts";
import {
  connectionOwnerErased,
  erasureBegan,
} from "../erasure/erased-people.ts";
import { pollTimeoutMs } from "../events/declared-events.ts";
import type { DeclaredEvent } from "../events/declared-events.ts";
import type { RequestBudget } from "../events/event-kinds.ts";
import {
  brainListedSyncsOf,
  brainMayRead,
  effectivePick,
  listedPick,
} from "./brain-places.ts";
import { listCurrentSyncPlaces } from "./sync.ts";

// Where the Brain reads a sync of places a personal connection's account
// lists itself (`places: "listed"`: a mailbox's folders): at each place
// connect listed of it, for that sync, in its last whole listing, each a
// source of its own (brain-places.ts `brainMayRead`). Connect keeps that
// list (`brain_listed_places`) and reads it from the connector's own
// listing (sync.ts `listCurrentSyncPlaces`), a read a sync, within the Brain's
// call's budget and one poll's time of it (brain-sources.ts
// `syncBrainSources`), only of a sync and connection core names. For a
// shared connection with an authoritative membership list, the same
// walk restricts the admin's picks. It never grants access by itself.
// What could go wrong, and what stops it:
//
// - A listed sync read on a shared connection: no listing starts there,
//   none is written there, and the rule reads one only on a personal
//   connection.
// - A place connect didn't list read: the rule reads the list in the
//   statement of every step of a source, by connection and sync, so no
//   page, source row, or other connection's or sync's list adds one.
// - The list replaced by a listing given up part-way, so the folders it
//   didn't reach are stopped and erased: what a listing finds before its
//   end waits apart (`whole` false), and replaces the list only in the
//   batch of the read that reached its end (cursor null). A read that
//   fails changes nothing but when the next is due, or where it starts.
// - Pages of two listings mixed into one list: calls overlap, and a
//   vendor's cursors repeat (page numbers), so a read held up past a
//   restart can find the listing at its own cursor again, under the same
//   version, with another listing's pages found before it. Every write of
//   a read raises the listing's generation, and every statement of one is
//   fenced on the generation it read, so a read lands only if nothing
//   wrote the listing since: of two reads at once only one lands.
// - One hanging read taking the Brain's call: a read is given up after a
//   poll's time (`pollTimeoutMs`), and none starts once the call's
//   listings took that long together (brain-sources.ts `syncBrainSources`).
// - The list outliving its connection or its person: a disconnect
//   deletes it with the connection's tokens (credentials/oauth.ts `stop`), and
//   an erasure with their sources (erasure/person-erasure.ts); no write lands
//   on a connection disconnected or whose owner's erasure began, read in the
//   statement that writes.
//
// A folder no longer listed stops reading at once (the rule), and the
// same call's reconcile stops its source, erasing its index
// (events/event-sources.ts `stopSource`): a folder deleted is gone from the
// Brain within a day of it going (`brainListingDayMs`), sooner if its own
// source's read finds it gone.

/**
 * How often a whole list is read again: daily, so a folder deleted or
 * moved where the sync doesn't read stops within a day.
 */
export const brainListingDayMs = 24 * 60 * 60_000;

/** How long a listing that failed waits before its next read. */
const listingRetryMs = 60 * 60_000;

/**
 * Requests one read of a listing counts against the call's budget, as a
 * poll does (events/declared-events.ts `requestsPerPoll`): the connection's
 * credential and the call of its isolate.
 */
const requestsPerListing = 2;

/** A listing being read, as it stood when read. */
interface Listing {
  connectionId: string;
  feed: string;
  cursor: string | null;
  generation: number;
  scope: "personal" | "shared";
}

const fenced = alias(brainListings, "brain_fence");
const fencedConnection = alias(connections, "brain_fence_connection");

/** A cursor can repeat, so identify the page by generation on reads and writes. */
const sameGeneration = ({ connectionId, feed, generation }: Listing): SQL =>
  sql`${fenced.connectionId} = ${connectionId}
    AND ${fenced.feed} = ${feed}
    AND ${fenced.generation} = ${generation}`;

/** The connection lookup already checks the owner and connection status. */
const currentListing = (listing: Listing): SQL =>
  sql`${connections.scope} = ${listing.scope}
    AND EXISTS (SELECT 1 FROM ${brainListings} AS ${fenced} WHERE ${sameGeneration(listing)})`;

/**
 * That `listing` still stands as it was read, nothing having written it
 * since (its generation), on a connection of the same scope whose
 * owner's erasure hasn't begun, as SQL: the fence of every write of a
 * read of it.
 */
const standsSql = (listing: Listing): SQL =>
  sql`EXISTS (SELECT 1 FROM ${brainListings} AS ${fenced}
    JOIN ${connections} AS ${fencedConnection} ON ${fencedConnection.id} = ${fenced.connectionId}
    WHERE ${sameGeneration(listing)}
      AND ${fencedConnection.scope} = ${listing.scope}
      AND ${fencedConnection.status} <> 'disconnected'
      AND NOT ${erasureBegan(sql`${fencedConnection.ownerUserId}`)})`;

/**
 * `column IN (...ids)`, the IDs bound as one JSON parameter however many
 * there are: D1 binds at most 100 to a statement.
 */
const among = (column: SQLiteColumn, ids: readonly string[]): SQL =>
  sql`${column} IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`;

/** That the connection at hand may have `sync`'s places listed, as SQL. */
const listableSql = (sync: DeclaredEvent): SQL => {
  const scope =
    sync.declared.places?.kind === "picked"
      ? sql`${connections.scope} = 'shared' AND EXISTS (SELECT 1 FROM ${syncPicks}
        WHERE ${syncPicks.connectionId} = ${connections.id} AND ${syncPicks.feed} = ${sync.name})`
      : sql`${connections.scope} = 'personal'`;
  return sql`${scope}
    AND ${connections.serverKind} = 'native'
    AND ${connections.server} = ${sync.connector.manifest.name}
    AND ${connections.provider} = ${sync.connector.manifest.provider}
    AND NOT ${connectionOwnerErased()}`;
};

/** Keeps one read of `listing` that found `places` and goes on from `next`. */
const keepRead = async (
  env: Env,
  listing: Listing,
  places: readonly string[],
  next: string | null,
  now: number
): Promise<void> => {
  const db = drizzle(env.DB);
  const stands = standsSql(listing);
  const ofListing = and(
    eq(brainListedPlaces.connectionId, listing.connectionId),
    eq(brainListedPlaces.feed, listing.feed)
  );
  const whole = next === null;
  await db.batch([
    // A listing from the start drops what one given up before found.
    db
      .delete(brainListedPlaces)
      .where(
        and(
          ofListing,
          eq(brainListedPlaces.whole, false),
          listing.cursor === null ? stands : sql`0`
        )
      ),
    db
      .insert(brainListedPlaces)
      .select(
        sql`SELECT ${listing.connectionId}, ${listing.feed}, value, 0
          FROM json_each(${JSON.stringify(places)}) WHERE ${stands}`
      )
      .onConflictDoNothing(),
    // A changed membership moves the same version as an admin edit,
    // before replacing the old list, in the same fenced transaction.
    ...(whole && listing.scope === "shared"
      ? [
          db
            .update(connections)
            .set({
              syncPicksVersion: sql`coalesce(${connections.syncPicksVersion}, 0) + 1`,
            })
            .where(
              and(
                eq(connections.id, listing.connectionId),
                stands,
                sql`EXISTS (SELECT 1 FROM ${syncPicks}
                  WHERE ${syncPicks.connectionId} = ${listing.connectionId}
                    AND ${syncPicks.feed} = ${listing.feed}
                    AND ${effectivePick()} <> ${listedPick(false)})`
              )
            ),
        ]
      : []),
    // At its end, and only there, what it found replaces the list.
    db
      .delete(brainListedPlaces)
      .where(
        and(
          ofListing,
          eq(brainListedPlaces.whole, true),
          whole ? stands : sql`0`
        )
      ),
    db
      .update(brainListedPlaces)
      .set({ whole: true })
      .where(
        and(
          ofListing,
          eq(brainListedPlaces.whole, false),
          whole ? stands : sql`0`
        )
      ),
    db
      .update(brainListings)
      .set({
        ...(whole
          ? {
              cursor: null,
              dueAt: new Date(now + brainListingDayMs),
              listedAt: new Date(now),
              version: sql`${brainListings.version} + 1`,
            }
          : { cursor: next, dueAt: new Date(now) }),
        generation: sql`${brainListings.generation} + 1`,
      })
      .where(
        and(
          eq(brainListings.connectionId, listing.connectionId),
          eq(brainListings.feed, listing.feed),
          stands
        )
      ),
  ]);
};

/**
 * Takes a read of `listing` that failed with `error`: a cursor the vendor
 * no longer knows starts the listing again at the next call, dropping
 * what it found; anything else waits `listingRetryMs`, going on from
 * where it was. The list stays as it is either way.
 */
const failRead = async (
  env: Env,
  listing: Listing,
  error: unknown,
  now: number
): Promise<void> => {
  const db = drizzle(env.DB);
  const stands = standsSql(listing);
  const restart =
    syncErrors.codeOf(error) === "sync.restart" && listing.cursor !== null;
  log.warn("brain.listing_failed", {
    feed: listing.feed,
    code: syncErrors.codeOf(error),
    ...errorFields(error),
  });
  await db.batch([
    db
      .delete(brainListedPlaces)
      .where(
        and(
          eq(brainListedPlaces.connectionId, listing.connectionId),
          eq(brainListedPlaces.feed, listing.feed),
          eq(brainListedPlaces.whole, false),
          restart ? stands : sql`0`
        )
      ),
    db
      .update(brainListings)
      .set({
        ...(restart
          ? { cursor: null, dueAt: new Date(now) }
          : { dueAt: new Date(now + listingRetryMs) }),
        generation: sql`${brainListings.generation} + 1`,
      })
      .where(
        and(
          eq(brainListings.connectionId, listing.connectionId),
          eq(brainListings.feed, listing.feed),
          stands
        )
      ),
  ]);
};

/**
 * Reads the place and membership listings due for the syncs and
 * connections core names (`named`), a read each, the longest due
 * first, counted against the call's `budget`, starting none after
 * `until`: a listing that has never been read, one under way, and one
 * whose list was whole a day ago (`brainListingDayMs`), each given up
 * after a poll's time (`pollTimeoutMs`). A connection that gets one for
 * the first time is listed from the start.
 */
export const listBrainPlaces = async (
  env: Env,
  { connections: ids, syncs: types }: BrainSources,
  budget: RequestBudget,
  until: number
): Promise<void> => {
  const syncs = brainListedSyncsOf(types, true);
  const named = [...new Set(ids)];
  if (syncs.length === 0 || named.length === 0) {
    return;
  }
  const db = drizzle(env.DB);
  const now = Date.now();
  await Promise.all(
    syncs.map(
      async (sync) =>
        await db
          .insert(brainListings)
          .select(
            sql`SELECT ${connections.id}, ${sync.name}, NULL, 0, NULL, 0, 0
              FROM ${connections}
              WHERE ${among(connections.id, named)}
                AND ${connections.status} <> 'disconnected'
                AND ${listableSql(sync)}`
          )
          .onConflictDoNothing()
    )
  );
  // Each sync's on the connections of its own connector, as each was
  // written: two connectors may each declare a sync of the same name.
  const dueOf = await Promise.all(
    syncs.map(
      async (sync) =>
        await db
          .select({
            connectionId: brainListings.connectionId,
            feed: brainListings.feed,
            scope: connections.scope,
            cursor: brainListings.cursor,
            generation: brainListings.generation,
            dueAt: brainListings.dueAt,
          })
          .from(brainListings)
          .innerJoin(
            connections,
            eq(connections.id, brainListings.connectionId)
          )
          .where(
            and(
              among(brainListings.connectionId, named),
              eq(brainListings.feed, sync.name),
              lte(brainListings.dueAt, new Date(now)),
              eq(connections.status, "active"),
              listableSql(sync)
            )
          )
    )
  );
  const due = dueOf
    .flat()
    .toSorted((x, y) => x.dueAt.getTime() - y.dueAt.getTime());
  for (const listing of due) {
    if (Date.now() >= until || budget.left < requestsPerListing) {
      return;
    }
    for (let spent = 0; spent < requestsPerListing; spent += 1) {
      budget.spend();
    }
    let read: SyncPlaces | undefined;
    try {
      // Another sync may have advanced this listing while earlier accounts
      // were read. Skip the Worker load but keep the reserved request budget.
      // oxlint-disable-next-line no-await-in-loop -- a listing at a time, within the call's time
      read = await listCurrentSyncPlaces(
        env,
        {
          connectionId: listing.connectionId,
          feed: listing.feed,
          cursor: listing.cursor,
        },
        pollTimeoutMs,
        currentListing(listing)
      );
    } catch (error) {
      // oxlint-disable-next-line no-await-in-loop -- as it failed
      await failRead(env, listing, error, Date.now());
      continue;
    }
    if (read !== undefined) {
      // oxlint-disable-next-line no-await-in-loop -- as it was read
      await keepRead(env, listing, read.places, read.cursor, Date.now());
    }
  }
};

/**
 * Where the Brain reads each sync of listed places core takes (`syncs`)
 * on the connections it names: each place of its last whole listing on
 * each of them not disconnected, that the Brain's rule allows
 * (`brainMayRead`), read in the statement. By SQL alone, never bound as
 * values: a company's folders run past what a statement binds.
 */
export const brainListedSourcesOf = async (
  env: Env,
  {
    connections: ids,
    syncs: types,
  }: Pick<BrainSources, "connections" | "syncs">
): Promise<{ connectionId: string; type: string; resource: string }[]> => {
  const named = [...new Set(ids)];
  if (named.length === 0) {
    return [];
  }
  const db = drizzle(env.DB);
  const found = await Promise.all(
    [...new Set(types)].map(async (type) => {
      const [sync] = brainListedSyncsOf([type]);
      if (sync === undefined) {
        return [];
      }
      const rows = await db
        .select({
          connectionId: brainListedPlaces.connectionId,
          resource: brainListedPlaces.place,
        })
        .from(brainListedPlaces)
        .innerJoin(
          connections,
          eq(connections.id, brainListedPlaces.connectionId)
        )
        .where(
          and(
            among(brainListedPlaces.connectionId, named),
            eq(brainListedPlaces.feed, sync.name),
            eq(brainListedPlaces.whole, true),
            sql`${connections.status} <> 'disconnected'`,
            not(connectionOwnerErased()),
            brainMayRead({
              connectionId: brainListedPlaces.connectionId,
              type,
              resource: brainListedPlaces.place,
            })
          )
        );
      return rows.map((row) => ({ ...row, type }));
    })
  );
  return found.flat();
};

/**
 * The last whole list of each sync of listed places core takes (`syncs`)
 * on each personal connection it names that reports that sync, with its
 * version, read in one transaction so the two agree: connect's fact,
 * which core's copy follows by its version, as it follows the picks
 * (brain-sources.ts `brainPicksOf`). None of a listing never yet whole: an
 * empty list is one that was.
 */
export const readBrainListings = async (
  env: Env,
  { connections: ids, syncs: types }: BrainSources
): Promise<BrainSourcesHeld["listed"]> => {
  const syncs = brainListedSyncsOf(types);
  const named = [...new Set(ids)];
  if (syncs.length === 0 || named.length === 0) {
    return [];
  }
  const db = drizzle(env.DB);
  const feeds = syncs.map(({ name }) => name);
  const [listings, places] = await db.batch([
    db
      .select({
        connectionId: brainListings.connectionId,
        feed: brainListings.feed,
        version: brainListings.version,
        server: connections.server,
        provider: connections.provider,
      })
      .from(brainListings)
      .innerJoin(connections, eq(connections.id, brainListings.connectionId))
      .where(
        and(
          among(brainListings.connectionId, named),
          among(brainListings.feed, feeds),
          isNotNull(brainListings.listedAt),
          eq(connections.scope, "personal"),
          eq(connections.serverKind, "native"),
          not(connectionOwnerErased())
        )
      ),
    db
      .select({
        connectionId: brainListedPlaces.connectionId,
        feed: brainListedPlaces.feed,
        place: brainListedPlaces.place,
      })
      .from(brainListedPlaces)
      .where(
        and(
          among(brainListedPlaces.connectionId, named),
          among(brainListedPlaces.feed, feeds),
          eq(brainListedPlaces.whole, true)
        )
      ),
  ]);
  const placesOf = new Map<string, string[]>();
  for (const { connectionId, feed, place } of places) {
    const key = JSON.stringify([connectionId, feed]);
    const held = placesOf.get(key);
    if (held === undefined) {
      placesOf.set(key, [place]);
    } else {
      held.push(place);
    }
  }
  return listings.flatMap(({ connectionId, feed, version, server, provider }) =>
    syncs.some(
      ({ name, connector: { manifest } }) =>
        name === feed &&
        manifest.name === server &&
        manifest.provider === provider
    )
      ? [
          {
            connectionId,
            feed,
            version,
            places: (
              placesOf.get(JSON.stringify([connectionId, feed])) ?? []
            ).toSorted(),
          },
        ]
      : []
  );
};
