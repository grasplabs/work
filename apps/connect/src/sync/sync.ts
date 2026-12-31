import { eventErrorCodes, placesMethod } from "@grasp-os/runtime/connector";
import { createAuditEvent } from "@grasp-os/shared/audit";
import { connectErrors } from "@grasp-os/shared/connect";
import type { ConnectionPerson } from "@grasp-os/shared/connection-person";
import { connectionOwnersMax } from "@grasp-os/shared/connections";
import { connectionErrors } from "@grasp-os/shared/connections-api";
import { isRecord } from "@grasp-os/shared/json";
import { isAdmin, roleErrors } from "@grasp-os/shared/roles";
import {
  pickSyncPlacesSchema,
  syncErrors,
  syncChoicesSchema,
  syncPlaceChoicesRequestSchema,
  syncPlacesRequestSchema,
  personalConnectionsRequestSchema,
  syncPlacesSchema,
} from "@grasp-os/shared/sync";
import type {
  PersonalConnection,
  PersonalConnectionPage,
  SyncPlaceChoices,
  SyncPlaces,
} from "@grasp-os/shared/sync";
import { and, asc, eq, gt, ne, not, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { z } from "zod";

import {
  appRecord,
  nativeConnector,
} from "../connectors/bundled-connectors.ts";
import {
  auditRefusal,
  connectionEvent,
} from "../connectors/connection-audit.ts";
import type { Connection } from "../connectors/connections.ts";
import { placesServer } from "../connectors/connectors.ts";
import { pausedWait } from "../credentials/tokens.ts";
import {
  auditOutbox,
  brainListedPlaces,
  brainListings,
  connections,
  syncPicks,
} from "../db/schema.ts";
import {
  connectionOwnerErased,
  erasureBegan,
} from "../erasure/erased-people.ts";
import { rateLimitWait } from "../events/declared-events.ts";
import { callTimeoutMs, McpError } from "../mcp/mcp.ts";
import { effectivePick } from "./brain-places.ts";

// Only a release connector may list places. Its listing gets an egress
// held to the listing's own routes, with parameters of one path
// segment. The manifest refuses any route that could also reach the
// sync's own reads. Check the provider before giving the isolate access
// to the connection, and check its whole answer before using any place.
//
// A personal connection lists its own places. A shared connection offers
// choices to admins alone. Their picks and the audit event change together.
// The Brain checks where it may read in brain-places.ts at every step.

const connectionOf = async (env: Env, connectionId: string, current?: SQL) =>
  await drizzle(env.DB)
    .select()
    .from(connections)
    .where(
      and(
        eq(connections.id, connectionId),
        eq(connections.serverKind, "native"),
        ne(connections.status, "disconnected"),
        not(connectionOwnerErased()),
        current
      )
    )
    .get();

/** The listing of a release sync on a connection of its own provider. */
const syncOf = (connection: Connection | undefined, feed: string) => {
  if (connection === undefined) {
    throw syncErrors.create("sync.not_found");
  }
  const connector = nativeConnector(connection.server);
  const events = connector?.manifest.events ?? {};
  const sync = Object.hasOwn(events, feed) ? events[feed] : undefined;
  if (
    connector?.manifest.provider !== connection.provider ||
    sync?.sync !== true ||
    sync.places === undefined
  ) {
    throw syncErrors.create("sync.not_found");
  }
  return { connection, connector, listing: sync.places };
};

type FoundSync = ReturnType<typeof syncOf>;

/**
 * What a send to a connection's connector that failed fails with: a
 * grant that ran out, or a renewal granted other access, is for its
 * person to reconnect; a paused connection waits; a renewal the provider
 * didn't answer, or a connector that didn't answer, a failure.
 */
const sendFailure = (error: unknown): unknown => {
  if (connectErrors.codeOf(error) === "connect.connection_inactive") {
    return syncErrors.create("sync.inactive");
  }
  const paused = pausedWait(error);
  if (paused !== undefined) {
    return syncErrors.create("sync.throttled", paused);
  }
  if (
    connectionErrors.codeOf(error) !== undefined ||
    error instanceof McpError
  ) {
    return syncErrors.create("sync.provider_failed");
  }
  return error;
};

/** Take only the error code and bounded wait from a listing's refusal. */
const listingFailure = ({
  code,
  data,
}: NonNullable<McpError["refusal"]>): Error => {
  if (code === eventErrorCodes.forbidden) {
    return syncErrors.create("sync.inactive");
  }
  const named = isRecord(data) ? data.code : undefined;
  if (
    code === eventErrorCodes.resourceExhausted ||
    (named === "unavailable" &&
      isRecord(data) &&
      typeof data.retryAfterSeconds === "number")
  ) {
    return syncErrors.create("sync.throttled", {
      retryAfterMs: rateLimitWait(data) * 1000,
    });
  }
  if (
    named === "restart" ||
    named === "service_off" ||
    named === "org_blocked"
  ) {
    return syncErrors.create(`sync.${named}`);
  }
  return syncErrors.create("sync.provider_failed");
};

/** One page of a listing, checked against the shape its caller expects. */
const sendToListing = async <T>(
  env: Env,
  { connection, connector, listing }: FoundSync,
  feed: string,
  cursor: string | null,
  timeoutMs: number,
  schema: z.ZodType<T>
): Promise<T> => {
  if (connection.status !== "active") {
    throw syncErrors.create("sync.inactive");
  }
  let result: unknown;
  try {
    const server = await placesServer(
      env,
      connection,
      connector,
      listing.routes,
      timeoutMs
    );
    result = await server.send(placesMethod, { name: feed, cursor });
  } catch (error) {
    if (error instanceof McpError && error.refusal !== undefined) {
      throw listingFailure(error.refusal);
    }
    throw sendFailure(error);
  }
  const parsed = schema.safeParse(result);
  if (!parsed.success) {
    throw syncErrors.create("sync.provider_failed");
  }
  return parsed.data;
};

/** The places picked on a shared connection for its sync `feed`. */
const picksOf = async (
  env: Env,
  connectionId: string,
  feed: string
): Promise<Set<string>> => {
  const rows = await drizzle(env.DB)
    .select({ place: syncPicks.place })
    .from(syncPicks)
    .where(
      and(eq(syncPicks.connectionId, connectionId), eq(syncPicks.feed, feed))
    );
  return new Set(rows.map(({ place }) => place));
};

/**
 * One listing page, restricted to admin picks on a shared connection.
 * A superseded listing has no result. An empty page would end the listing.
 */
export const listCurrentSyncPlaces = async (
  env: Env,
  request: unknown,
  timeoutMs: number,
  current?: SQL
): Promise<SyncPlaces | undefined> => {
  const { connectionId, feed, cursor } = syncErrors.parse(
    "sync.invalid",
    syncPlacesRequestSchema,
    request
  );
  const connection = await connectionOf(env, connectionId, current);
  if (connection === undefined) {
    return undefined;
  }
  const found = syncOf(connection, feed);
  const shared = found.connection.scope !== "personal";
  if (shared !== (found.listing.kind === "picked")) {
    return { places: [], cursor: null };
  }
  if (found.listing.kind === "listed") {
    return await sendToListing(
      env,
      found,
      feed,
      cursor,
      timeoutMs,
      syncPlacesSchema
    );
  }
  const listed = await sendToListing(
    env,
    found,
    feed,
    cursor,
    timeoutMs,
    syncChoicesSchema
  );
  const picks = await picksOf(env, connectionId, feed);
  return {
    places: listed.choices
      .map(({ place }) => place)
      .filter((place) => picks.has(place)),
    cursor: listed.cursor,
  };
};

/** A direct request for places always needs a connection to list. */
export const listSyncPlaces = async (
  env: Env,
  request: unknown
): Promise<SyncPlaces> => {
  const places = await listCurrentSyncPlaces(env, request, callTimeoutMs);
  if (places === undefined) {
    throw syncErrors.create("sync.not_found");
  }
  return places;
};

/**
 * Refuses, and audits the refusal, unless `person` is one of the company's
 * admins.
 */
const refuseUnlessAdmin = async (
  env: Env,
  person: ConnectionPerson,
  connectionId: string,
  feed: string | null
): Promise<void> => {
  if (isAdmin(person.role)) {
    return;
  }
  await auditRefusal(
    env,
    person,
    "connection.sync_places",
    {
      ...(feed === null ? {} : { feed }),
      outcome: "refused",
      reason: "role.forbidden",
    },
    connectionId
  );
  throw roleErrors.create("role.forbidden");
};

/**
 * The sync of picked places of a shared connection's connector, if it has
 * one (`places: "picked"`): none for a personal connection, a connection
 * that is no native one, or a connector without one.
 */
const pickedFeedOf = async (
  env: Env,
  connectionId: string
): Promise<string | null> => {
  const connection = await connectionOf(env, connectionId);
  if (connection?.scope !== "shared") {
    return null;
  }
  const manifest = nativeConnector(connection.server)?.manifest;
  if (manifest?.provider !== connection.provider) {
    return null;
  }
  return (
    Object.entries(manifest.events ?? {}).find(
      ([, sync]) => sync.sync === true && sync.places?.kind === "picked"
    )?.[0] ?? null
  );
};

/**
 * The connection and its sync `feed`, if an admin may pick its places: a
 * shared connection, not disconnected, whose sync reads picked places.
 */
const pickableOf = async (env: Env, connectionId: string, feed: string) => {
  const found = syncOf(await connectionOf(env, connectionId), feed);
  if (found.connection.scope !== "shared") {
    throw syncErrors.create("sync.not_shared");
  }
  if (found.listing.kind !== "picked") {
    throw syncErrors.create("sync.place_refused");
  }
  return found;
};

/**
 * `pickableOf`, with every refusal recorded in the audit log as an
 * admin's refused pick, as the refusals of who may pick are.
 */
const pickableOrRefused = async (
  env: Env,
  person: ConnectionPerson,
  connectionId: string,
  feed: string
) => {
  try {
    return await pickableOf(env, connectionId, feed);
  } catch (error) {
    const reason = syncErrors.codeOf(error);
    if (reason !== undefined) {
      await auditRefusal(
        env,
        person,
        "connection.sync_places",
        { feed, outcome: "refused", reason },
        connectionId
      );
    }
    throw error;
  }
};

/**
 * One read of the places an admin may pick for a shared connection's sync,
 * as its connector lists what the connected account sees, from `cursor`
 * on, each with its name and whether it is picked. For the company's
 * admins alone.
 */
export const syncPlaceChoices = async (
  env: Env,
  request: unknown
): Promise<SyncPlaceChoices | null> => {
  const { person, connectionId, feed, cursor } = syncErrors.parse(
    "sync.invalid",
    syncPlaceChoicesRequestSchema,
    request
  );
  await refuseUnlessAdmin(env, person, connectionId, feed ?? null);
  const sync = feed ?? (await pickedFeedOf(env, connectionId));
  if (sync === null) {
    return null;
  }
  const found = await pickableOrRefused(env, person, connectionId, sync);
  const listed = await sendToListing(
    env,
    found,
    sync,
    cursor,
    callTimeoutMs,
    syncChoicesSchema
  );
  const picks = await picksOf(env, connectionId, sync);
  return {
    feed: sync,
    choices: listed.choices.map((choice) => ({
      ...choice,
      picked: picks.has(choice.place),
    })),
    picks: [...picks],
    cursor: listed.cursor,
  };
};

/**
 * Sets the places a shared connection's sync reads to `places`, as one of
 * the company's admins picked them, from the picks their page started
 * from (`from`): the whole set, replacing the one before, with one audit
 * event (how many places, how many came and went, and the Brain audience
 * core says reads them, `audience`) in the same batch, and
 * only while the picks held are still `from`; else refused
 * (`sync.picks_changed`), with nothing changed. The same set again
 * changes and records nothing. A place no longer picked is refused from
 * the next read on, and is no longer among the sync's places, so core's
 * sync run drops it and erases what it brought. Answers the effective picks and
 * the connection's version of them (`syncPicksVersion`), one up with each
 * save that changed them: core hides what a save un-picked only for a
 * version newer than the last it hid for, so an older save that lands
 * late never drops a newer choice.
 */
export const pickSyncPlaces = async (
  env: Env,
  request: unknown
): Promise<{ places: string[]; version: number }> => {
  const { person, connectionId, feed, from, places, audience } =
    syncErrors.parse("sync.invalid", pickSyncPlacesSchema, request);
  await refuseUnlessAdmin(env, person, connectionId, feed);
  const { listing } = await pickableOrRefused(env, person, connectionId, feed);
  const db = drizzle(env.DB);
  const changed = async (): Promise<never> => {
    await auditRefusal(
      env,
      person,
      "connection.sync_places",
      { feed, outcome: "refused", reason: "sync.picks_changed" },
      connectionId
    );
    throw syncErrors.create("sync.picks_changed");
  };
  // One value each, so a set's size is bounded by D1's, not a statement's
  // bound parameters (`syncPicksSchema`).
  const asked = JSON.stringify(places);
  const started = JSON.stringify(from);
  const ofSync = sql`${syncPicks.connectionId} = ${connectionId} AND ${syncPicks.feed} = ${feed}`;
  const held = sql`(SELECT ${syncPicks.place} FROM ${syncPicks} WHERE ${ofSync})`;
  // The picks held are exactly the ones the admin's page started from.
  const unchanged = sql`(SELECT count(*) FROM ${held}) = ${from.length} AND NOT EXISTS (SELECT 1 FROM ${syncPicks} WHERE ${ofSync} AND ${syncPicks.place} NOT IN (SELECT value FROM json_each(${started})))`;
  const after = new Set(places);
  const same =
    from.length === places.length && from.every((place) => after.has(place));
  /** The connection's version of its picks, as it is now. */
  const versionNow = sql<number>`coalesce((SELECT ${connections.syncPicksVersion} FROM ${connections} WHERE ${connections.id} = ${connectionId}), 0)`;
  // Return the same view as syncBrainSources, with the version read
  // in the same transaction. Admin choices always show the raw picks.
  const effective = db
    .select({ place: syncPicks.place })
    .from(syncPicks)
    .where(
      and(
        ofSync,
        listing.kind === "picked" && listing.membership === true
          ? effectivePick()
          : undefined
      )
    );
  if (same) {
    // Nothing to change: still, never answer a page left open as if
    // what it shows were what is held.
    const [[now], kept] = await db.batch([
      db
        .select({ unchanged: sql<number>`${unchanged}`, version: versionNow })
        .from(sql`(SELECT 1)`),
      effective,
    ]);
    if (now?.unchanged !== 1) {
      return await changed();
    }
    return { places: kept.map(({ place }) => place), version: now.version };
  }
  // What came and went, counted in the same transaction as the write, from
  // the picks it replaces.
  const added = sql`(SELECT count(*) FROM json_each(${asked}) WHERE value NOT IN ${held})`;
  const removed = sql`(SELECT count(*) FROM ${held} AS kept WHERE kept.place NOT IN (SELECT value FROM json_each(${asked})))`;
  const event = createAuditEvent(
    connectionEvent(person, "connection.sync_places", connectionId, {
      feed,
      outcome: "ok",
      places: places.length,
      added: 0,
      removed: 0,
      // Who reads everything in the places picked, whatever the source's
      // permissions, as core held it at the save: what a save that picks
      // a place was confirmed for (core's brain/sync-picks.ts, GRA-2207).
      who: audience.kind,
      ...(audience.kind === "team" ? { team: audience.teamId } : {}),
    }),
    "connect"
  );
  // The change is made only once its event is written, and its event only
  // while the picks are the ones the page started from: one transaction.
  const recorded = sql`EXISTS (SELECT 1 FROM ${auditOutbox} WHERE ${auditOutbox.id} = ${event.id})`;
  const [written, [bumped], _removed, _added, _cleared, _restarted, kept] =
    await db.batch([
      db
        .insert(auditOutbox)
        .select(
          db
            .select({
              id: sql<string>`${event.id}`.as("id"),
              event:
                sql<string>`json_set(${JSON.stringify(event)}, '$.detail.added', ${added}, '$.detail.removed', ${removed})`.as(
                  "event"
                ),
              createdAt: sql<Date>`${Date.now()}`.as("created_at"),
            })
            .from(sql`(SELECT 1)`)
            .where(unchanged)
        )
        .returning({ id: auditOutbox.id }),
      // A version that only grows, one up with the change, in its
      // transaction: what core's hide of the places it un-picks goes by.
      db
        .update(connections)
        .set({
          syncPicksVersion: sql`coalesce(${connections.syncPicksVersion}, 0) + 1`,
        })
        .where(and(eq(connections.id, connectionId), recorded))
        .returning({ version: connections.syncPicksVersion }),
      db
        .delete(syncPicks)
        .where(
          and(
            eq(syncPicks.connectionId, connectionId),
            eq(syncPicks.feed, feed),
            sql`${syncPicks.place} NOT IN (SELECT value FROM json_each(${asked}))`,
            recorded
          )
        ),
      db
        .insert(syncPicks)
        .select(
          db
            .select({
              connectionId: sql<string>`${connectionId}`.as("connection_id"),
              feed: sql<string>`${feed}`.as("feed"),
              place: sql<string>`value`.as("place"),
              pickedAt: sql<Date>`${Date.now()}`.as("picked_at"),
            })
            .from(sql`json_each(${asked})`)
            // A `WHERE` also ends the `SELECT`, so SQLite reads `ON CONFLICT`
            // as the insert's (sqlite.org/lang_upsert.html, "Parsing
            // Ambiguity").
            .where(recorded)
        )
        .onConflictDoNothing(),
      // Unpicking the last drive can leave the listing idle indefinitely.
      // A later pick must prove membership again, even for the same ID.
      db
        .delete(brainListedPlaces)
        .where(
          and(
            eq(brainListedPlaces.connectionId, connectionId),
            eq(brainListedPlaces.feed, feed),
            sql`${brainListedPlaces.place} NOT IN (SELECT value FROM json_each(${asked}))`,
            recorded
          )
        ),
      // A membership listing reads only picked places. Restart it after a
      // save so no page read under earlier picks can land or be reused.
      db
        .update(brainListings)
        .set({
          cursor: null,
          dueAt: new Date(0),
          generation: sql`${brainListings.generation} + 1`,
        })
        .where(
          and(
            eq(brainListings.connectionId, connectionId),
            eq(brainListings.feed, feed),
            recorded
          )
        ),
      effective,
    ]);
  const version = bumped?.version ?? null;
  if (written.length === 0 || version === null) {
    return await changed();
  }
  return { places: kept.map(({ place }) => place), version };
};

/** How the connector of `provider` says its Brain items' readers name the connection's own account (`ownReader`). */
const ownReaderKind = (provider: string): "address" | "subject" | undefined => {
  const signIn = appRecord(provider)?.signIn;
  return signIn?.kind === "oauth2" || signIn?.kind === "api_key"
    ? signIn.ownReader
    : undefined;
};

/**
 * The connection's own account as its connector says its Brain items'
 * readers name it (`ownReaderKind`): by its stable ID, or by the address
 * the provider confirmed for it at the last renewal (`verifiedEmail`,
 * the one its person proves by it: connectors/connections.ts
 * `personalAccounts`), never the one it was connected under, which a rename
 * leaves behind. Null where the connector doesn't say, or the provider didn't
 * give or confirm it: core then tells none of the account's files from its
 * owner's own, and keeps each for its owner alone.
 */
export const ownReaderOf = ({
  provider,
  accountId,
  verifiedEmail,
}: {
  provider: string;
  accountId: string | null;
  verifiedEmail: string | null;
}): string | null => {
  const by = ownReaderKind(provider);
  if (by === "address") {
    return verifiedEmail;
  }
  return by === "subject" ? accountId : null;
};

/**
 * A page of the people's own connections whose accounts the Brain may
 * read, by connection ID after `after`, whatever syncs their connectors
 * have: each active one of a connector of the release for its provider,
 * of someone whose erasure hasn't begun, with its tenant and its own
 * account as its items' readers name it (`ownReaderOf`; null while the
 * provider confirms none). One whose connector doesn't say how its items
 * name its own account is left out: the Brain reads nothing of it it
 * couldn't tell its own from another's.
 */
export const listPersonalConnections = async (
  env: Env,
  request: unknown
): Promise<PersonalConnectionPage> => {
  const { after } = syncErrors.parse(
    "sync.invalid",
    personalConnectionsRequestSchema,
    request
  );
  const rows = await drizzle(env.DB)
    .select({
      id: connections.id,
      ownerUserId: connections.ownerUserId,
      provider: connections.provider,
      server: connections.server,
      tenant: connections.tenant,
      accountId: connections.accountId,
      verifiedEmail: connections.verifiedEmail,
    })
    .from(connections)
    .where(
      and(
        eq(connections.serverKind, "native"),
        eq(connections.status, "active"),
        eq(connections.scope, "personal"),
        not(erasureBegan(sql`${connections.ownerUserId}`)),
        after === null ? undefined : gt(connections.id, after)
      )
    )
    .orderBy(asc(connections.id))
    .limit(connectionOwnersMax);
  return {
    connections: rows.flatMap((row): PersonalConnection[] =>
      row.ownerUserId === null ||
      nativeConnector(row.server)?.manifest.provider !== row.provider ||
      ownReaderKind(row.provider) === undefined
        ? []
        : [
            {
              connectionId: row.id,
              ownerUserId: row.ownerUserId,
              provider: row.provider,
              tenant: row.tenant,
              account: ownReaderOf(row),
            },
          ]
    ),
    next: rows.length < connectionOwnersMax ? null : (rows.at(-1)?.id ?? null),
  };
};
