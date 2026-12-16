import {
  connectorIsolateRequests,
  eventErrorCodes,
  placesMethod,
  syncMethod,
  syncPlacesMethod,
  syncFailureSchema,
  syncPlacesResultSchema,
  syncResultSchema,
} from "@grasp-os/runtime/connector";
import type {
  Route,
  SyncFailure,
  SyncManifest,
} from "@grasp-os/runtime/connector";
import { createAuditEvent } from "@grasp-os/shared/audit";
import {
  connectErrors,
  connectionErrors,
  connectionOwnersMax,
} from "@grasp-os/shared/connect";
import type { ConnectionPerson } from "@grasp-os/shared/connect";
import { isRecord } from "@grasp-os/shared/json";
import type { Json } from "@grasp-os/shared/json";
import { isAdmin, roleErrors } from "@grasp-os/shared/roles";
import {
  ownPlace,
  pickSyncPlacesSchema,
  syncErrors,
  syncChoicesSchema,
  syncPageRequestSchema,
  syncPlaceChoicesRequestSchema,
  syncPlaceSchema,
  syncPlacesRequestSchema,
  personalConnectionsRequestSchema,
  syncPlacesSchema,
  syncSourcesRequestSchema,
} from "@grasp-os/shared/sync";
import type {
  PersonalConnection,
  PersonalConnectionPage,
  SyncChoices,
  SyncPage,
  SyncPlaceChoices,
  SyncPlaces,
  SyncSource,
  SyncSourcePage,
} from "@grasp-os/shared/sync";
import { and, asc, eq, gt, not, or, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { appRecord, nativeConnector } from "./bundled-connectors.ts";
import type { NativeConnector } from "./bundled-connectors.ts";
import { auditRefusal, connectionEvent } from "./connection-audit.ts";
import type { Connection } from "./connections.ts";
import { placesServer, syncServer } from "./connectors.ts";
import { auditOutbox, connections, syncPicks } from "./db/schema.ts";
import { rateLimitWait } from "./declared-events.ts";
import { connectionOwnerErased, erasureBegan } from "./erased-people.ts";
import { callTimeoutMs, McpError } from "./mcp.ts";
import { pausedWait, pauseFor } from "./tokens.ts";

/** A connector's answer that failed, as any of its sync's methods says. */
const failedSchema = z.object({ failure: syncFailureSchema });

// Native sync's read (GRA-1758): one page of one source's changes, for
// core, which applies it to the Brain and keeps the cursor. A source is a
// connection and a place in it, read by one of its connector's syncs
// (runtime/connector's sync.ts). Only the release's connectors sync, so
// their manifests are read from the release itself, not through
// `connectorFor`. The ways it can fail, which the tests start from:
//
// - The token leaving connect: the page is read in a fresh isolate of the
//   connection's own native connector, whose only way out is the egress,
//   which adds the token and lets through only the sync's GET routes. The
//   token is in the egress's props alone, never in the answer.
// - More read than the connection may sync: a personal connection syncs
//   only its own account: `own`, or, for a sync that lists places of the
//   account itself (a mailbox's folders, `places: "listed"`), one of
//   those, a single path segment bound to the routes' `{place}`, whose
//   routes stay in the account. A shared connection syncs only with a
//   sync of picked places (`places: "picked"`: shared drives, document
//   libraries), and only a place an admin picked on it (`sync_picks`),
//   read in the same statement as the connection; never its account's
//   own mail or files, which only `own` and `listed` syncs read, and a
//   personal connection never takes a sync of picked places. Checked
//   before the token is read. A route's `{place}` segment is bound to the
//   place asked for.
// - An unpicked place, or one the account no longer sees, kept: the places
//   of a shared connection's sync (`listSyncPlaces`) are the picked ones
//   its connector still lists, so core's sync run drops the source of a
//   place unpicked or gone, and erases what it brought.
// - Someone other than an admin picking: picks are an admin's alone,
//   each change one audit event, in the same batch.
// - A cursor as a link: a cursor is a position in an alphabet with no
//   `/ ? # % :` (`syncCursorSchema`), from core and from the connector
//   alike, and the connector builds every request itself.
// - A harmful answer: the page is checked strictly against the shared
//   shape and read up to the bound on a native connector's answer; one
//   that fails is refused whole, never half passed on.
// - A sync called as a tool: it is a method of its own on the connector's
//   server, reached only by this read; `connect.call` reaches tools alone.
//
// A sync a release's connector declares (runtime/connector's event.ts
// `sync`) that says how its places are found (`places` in its manifest)
// has its places listed, offered and picked here exactly as a native
// sync's, by its name, its picks kept in `sync_picks` alike; its pages
// are read where a listener names them (declared-syncs.ts), never through
// `readSyncPage` or `listSyncSources`, which are the native syncs'. Its
// listing runs in a fresh isolate whose egress lets through only the
// listing's own declared routes, each parameter unbound and one segment;
// the connector's manifest refuses a listing route that could match a
// declared request of the sync or its action (`routesOverlap`). That
// keeps a listing off the sync's own reads, not off every read inside a
// place: what else a listing route and its query reach is held by review
// of the connectors shipped with Grasp, the only ones that list places;
// its answer is checked by the connector's own server and again here
// (`syncPlacesSchema`, `syncChoicesSchema`), refused whole if one place
// isn't one; a JSON-RPC failure is taken by its code alone.

/**
 * The connection `connectionId`, if a native one a sync may read: not
 * disconnected, and not of someone whose erasure began, in the same
 * statement; with whether `place` is picked on it for `feed`. For a
 * queued listing, only while its generation is still `current`.
 */
const connectionOf = async (
  env: Env,
  connectionId: string,
  picked: { feed: string; place: string } | null = null,
  current?: SQL
): Promise<{ connection: Connection; picked: boolean } | undefined> =>
  await drizzle(env.DB)
    .select({
      connection: connections,
      picked:
        picked === null
          ? sql<boolean>`0`.mapWith(Boolean)
          : sql<boolean>`EXISTS (SELECT 1 FROM ${syncPicks} WHERE ${syncPicks.connectionId} = ${connections.id} AND ${syncPicks.feed} = ${picked.feed} AND ${syncPicks.place} = ${picked.place})`.mapWith(
              Boolean
            ),
    })
    .from(connections)
    .where(
      and(
        eq(connections.id, connectionId),
        eq(connections.serverKind, "native"),
        not(connectionOwnerErased()),
        current
      )
    )
    .get();

/**
 * Whether `place` is one the connection may sync with `sync`: on a
 * personal connection, its own account (`own`), or, for a sync that lists
 * its places, one in a place's alphabet; on a shared connection, with a
 * sync of picked places, a place an admin picked on it (`picked`).
 */
const mayRead = (
  connection: Connection,
  places: SyncManifest["places"],
  place: string,
  picked: boolean
): boolean => {
  if (connection.scope !== "personal") {
    return places === "picked" && picked;
  }
  switch (places) {
    case "own": {
      return place === ownPlace;
    }
    case "listed": {
      return syncPlaceSchema.safeParse(place).success;
    }
    case "picked": {
      return false;
    }
    default: {
      return places satisfies never;
    }
  }
};

/**
 * The error a connector's failure stands for, with the provider's reason
 * in its details where it named one, for core's log of it.
 */
const failureError = ({
  code,
  retryAfterSeconds,
  reason,
}: SyncFailure): Error => {
  const named = reason === undefined ? undefined : { reason };
  switch (code) {
    case "restart": {
      return syncErrors.create("sync.restart");
    }
    case "throttled": {
      return syncErrors.create(
        "sync.throttled",
        retryAfterSeconds === undefined
          ? named
          : { retryAfterMs: retryAfterSeconds * 1000, ...named }
      );
    }
    case "inactive": {
      return syncErrors.create("sync.inactive", named);
    }
    case "service_off": {
      return syncErrors.create("sync.service_off", named);
    }
    case "org_blocked": {
      return syncErrors.create("sync.org_blocked", named);
    }
    case "failed": {
      return syncErrors.create("sync.provider_failed", named);
    }
    default: {
      return code satisfies never;
    }
  }
};

/** The page a connector's answer holds, or the error it stands for. */
const pageOf = (result: unknown): SyncPage => {
  const parsed = syncResultSchema.safeParse(result);
  if (!parsed.success) {
    throw syncErrors.create("sync.provider_failed");
  }
  if ("page" in parsed.data) {
    return parsed.data.page;
  }
  throw failureError(parsed.data.failure);
};

/** The places a connector's answer holds, or the error it stands for. */
const placesOf = (result: unknown): SyncPlaces => {
  const parsed = syncPlacesResultSchema.safeParse(result);
  if (!parsed.success || "choices" in parsed.data) {
    throw syncErrors.create("sync.provider_failed");
  }
  if ("places" in parsed.data) {
    return parsed.data;
  }
  throw failureError(parsed.data.failure);
};

/** The places to pick a connector's answer holds, or the error it stands for. */
const choicesOf = (result: unknown): SyncChoices => {
  const parsed = syncPlacesResultSchema.safeParse(result);
  if (!parsed.success || "places" in parsed.data) {
    throw syncErrors.create("sync.provider_failed");
  }
  if ("choices" in parsed.data) {
    return parsed.data;
  }
  throw failureError(parsed.data.failure);
};

/**
 * A connector's sync `feed`, as connect lists its places: a native one
 * (runtime/connector's sync.ts), whose `routes` are its own; or a declared
 * one that says how its places are found, whose `routes` are its
 * listing's alone (`declared`).
 */
interface FeedSync {
  places: SyncManifest["places"];
  routes: Route[];
  declared: boolean;
}

/** The sync `feed` of `connector`'s manifest, native or declared with places. */
const feedSyncOf = (
  manifest: NativeConnector["manifest"],
  feed: string
): FeedSync | undefined => {
  const syncs = manifest.syncs ?? {};
  const native = Object.hasOwn(syncs, feed) ? syncs[feed] : undefined;
  if (native !== undefined) {
    return { places: native.places, routes: native.routes, declared: false };
  }
  const events = manifest.events ?? {};
  const declared = Object.hasOwn(events, feed) ? events[feed] : undefined;
  return declared?.sync === true && declared.places !== undefined
    ? {
        places: declared.places.kind,
        routes: declared.places.routes,
        declared: true,
      }
    : undefined;
};

/**
 * The connection found and its connector's sync `feed`, if it may
 * be read: a native connection, not disconnected, of the connector's own
 * provider; with whether `place` is picked on it.
 */
const syncOf = (
  found: Awaited<ReturnType<typeof connectionOf>>,
  feed: string
) => {
  const connection = found?.connection;
  if (connection === undefined || connection.status === "disconnected") {
    throw syncErrors.create("sync.not_found");
  }
  const connector = nativeConnector(connection.server);
  // Its token must never go to another provider's hosts.
  const sync =
    connector?.manifest.provider === connection.provider
      ? feedSyncOf(connector.manifest, feed)
      : undefined;
  if (connector === undefined || sync === undefined) {
    throw syncErrors.create("sync.not_found");
  }
  return { connection, connector, sync, picked: found?.picked === true };
};

/** A connection's sync whose places connect lists (`syncOf`). */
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

/**
 * Sends `method` to the connection's sync in a fresh isolate, its egress
 * held to the sync's routes with `{place}` bound to `place`.
 */
const sendToSync = async (
  env: Env,
  { connection, connector, sync }: FoundSync,
  place: string,
  method: string,
  params: Record<string, Json>
): Promise<unknown> => {
  if (connection.status !== "active") {
    throw syncErrors.create("sync.inactive");
  }
  try {
    const server = await syncServer(
      env,
      connection,
      connector,
      sync.routes,
      place
    );
    const result = await server.send(method, params);
    // A rate limit the connector names, with how long its provider asks
    // to wait (by `isThrottled`, say), pauses the connection for every
    // caller, as the egress does for one it can see.
    const failure = failedSchema.safeParse(result).data?.failure;
    if (
      failure?.code === "throttled" &&
      failure.retryAfterSeconds !== undefined
    ) {
      // What the pause in force has left, which may be longer.
      const wait = await pauseFor(
        env.DB,
        connection.id,
        failure.retryAfterSeconds
      );
      return { failure: { ...failure, retryAfterSeconds: wait } };
    }
    return result;
  } catch (error) {
    throw sendFailure(error);
  }
};

/**
 * The failure a declared sync's listing was refused with, by its JSON-RPC
 * code and the code in its `data` alone, nothing else the isolate says:
 * the vendor's rate limit (SEP-3415's ResourceExhausted) as throttled,
 * with its wait if it names one, held to an hour; its refusal of the
 * connection's access (Forbidden) as inactive; a cursor the vendor no
 * longer knows (`restart`); a service not switched on for Grasp or
 * switched off by the company (`service_off`, `org_blocked`); a host
 * unavailable for a while as throttled, as a declared poll takes it,
 * each waiting as long as asked, held to a minute to an hour
 * (declared-events.ts `rateLimitWait`); anything else as failed. Nothing here pauses the
 * connection: connect's egress does, for a host its credential goes to
 * (pause.ts), as for a declared event's poll.
 */
const declaredFailureOf = ({
  code,
  data,
}: {
  code: number;
  data: unknown;
}): SyncFailure => {
  if (code === eventErrorCodes.resourceExhausted) {
    return { code: "throttled", retryAfterSeconds: rateLimitWait(data) };
  }
  if (code === eventErrorCodes.forbidden) {
    return { code: "inactive" };
  }
  const named = isRecord(data) ? data.code : undefined;
  if (
    named === "restart" ||
    named === "service_off" ||
    named === "org_blocked"
  ) {
    return { code: named };
  }
  return named === "unavailable" &&
    isRecord(data) &&
    typeof data.retryAfterSeconds === "number"
    ? { code: "throttled", retryAfterSeconds: rateLimitWait(data) }
    : { code: "failed" };
};

/** What a declared sync's listing may answer, as connect takes it. */
const declaredPlacesSchema = z.union([syncPlacesSchema, syncChoicesSchema]);

/**
 * One read of a declared sync's places from `cursor`, in a fresh isolate
 * whose egress lets through only its listing's routes (`placesServer`),
 * within `timeoutMs`: its answer, checked (`declaredPlacesSchema`), or the
 * error its failure stands for (`declaredFailureOf`).
 */
const sendToListing = async (
  env: Env,
  { connection, connector, sync }: FoundSync,
  feed: string,
  cursor: string | null,
  timeoutMs: number
): Promise<unknown> => {
  if (connection.status !== "active") {
    throw syncErrors.create("sync.inactive");
  }
  let result: unknown;
  try {
    const server = await placesServer(
      env,
      connection,
      connector,
      sync.routes,
      timeoutMs
    );
    result = await server.send(placesMethod, { name: feed, cursor });
  } catch (error) {
    if (error instanceof McpError && error.refusal !== undefined) {
      throw failureError(declaredFailureOf(error.refusal));
    }
    throw sendFailure(error);
  }
  const parsed = declaredPlacesSchema.safeParse(result);
  if (!parsed.success) {
    throw syncErrors.create("sync.provider_failed");
  }
  return parsed.data;
};

/**
 * One read of the places of `found`'s sync `feed` from `cursor`, or of the
 * places to pick for it, unchecked: its connector's answer. A declared
 * sync's within `timeoutMs`; a native sync's within its own call's.
 */
const placesRead = async (
  env: Env,
  found: FoundSync,
  feed: string,
  cursor: string | null,
  timeoutMs: number
): Promise<unknown> =>
  found.sync.declared
    ? await sendToListing(env, found, feed, cursor, timeoutMs)
    : await sendToSync(env, found, ownPlace, syncPlacesMethod, {
        name: feed,
        cursor,
      });

/** One page of a source's changes, from the request's cursor on. */
export const readSyncPage = async (
  env: Env,
  request: unknown
): Promise<SyncPage> => {
  const { connectionId, feed, place, cursor, names, ids } = syncErrors.parse(
    "sync.invalid",
    syncPageRequestSchema,
    request
  );
  // One request each at most, within what a page may send.
  if (ids !== undefined && ids.length > connectorIsolateRequests) {
    throw syncErrors.create("sync.invalid");
  }
  const found = syncOf(
    await connectionOf(env, connectionId, { feed, place }),
    feed
  );
  // A declared sync's pages are read where a listener names them
  // (declared-syncs.ts), never here.
  if (found.sync.declared) {
    throw syncErrors.create("sync.not_found");
  }
  if (!mayRead(found.connection, found.sync.places, place, found.picked)) {
    throw syncErrors.create("sync.place_refused");
  }
  return pageOf(
    await sendToSync(env, found, place, syncMethod, {
      name: feed,
      place,
      cursor,
      ...(names === undefined ? {} : { names }),
      ...(ids === undefined ? {} : { ids: [...ids] }),
    })
  );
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
 * One read of the places a shared connection's sync of picked places can
 * read, from `cursor` on, as its connector lists what the connected
 * account sees.
 */
const choicesRead = async (
  env: Env,
  found: FoundSync,
  feed: string,
  cursor: string | null,
  timeoutMs: number
): Promise<SyncChoices> =>
  choicesOf(await placesRead(env, found, feed, cursor, timeoutMs));

/**
 * The places of a connection's sync, each a source of its own: `own` for
 * a sync of the whole account; the places a sync lists of its own account
 * (`places: "listed"`), read from the provider, a read at a time from
 * `cursor` when the list is longer than one read takes; on a shared
 * connection, of a sync of picked places, those picked that its connector
 * still lists, so a place unpicked or no longer seen is dropped, and none
 * of any other sync. A declared sync's read is given up after `timeoutMs`:
 * a call's, unless its caller has less time (brain-listings.ts). No
 * result when the connection is gone or the listing is no longer
 * `current`: never an empty page that would end the listing.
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
  const row = await connectionOf(env, connectionId, null, current);
  if (row === undefined) {
    return undefined;
  }
  const found = syncOf(row, feed);
  const shared = found.connection.scope !== "personal";
  if (shared !== (found.sync.places === "picked")) {
    return { places: [], cursor: null };
  }
  if (found.sync.places === "own") {
    return { places: [ownPlace], cursor: null };
  }
  if (found.sync.places === "listed") {
    return placesOf(await placesRead(env, found, feed, cursor, timeoutMs));
  }
  const listed = await choicesRead(env, found, feed, cursor, timeoutMs);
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
  request: unknown,
  timeoutMs = callTimeoutMs
): Promise<SyncPlaces> => {
  const places = await listCurrentSyncPlaces(env, request, timeoutMs);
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
  const found = await connectionOf(env, connectionId);
  const connection = found?.connection;
  if (
    connection === undefined ||
    connection.scope !== "shared" ||
    connection.status === "disconnected"
  ) {
    return null;
  }
  const manifest = nativeConnector(connection.server)?.manifest;
  if (manifest?.provider !== connection.provider) {
    return null;
  }
  const feed = [
    ...Object.keys(manifest.syncs ?? {}),
    ...Object.keys(manifest.events ?? {}),
  ].find((name) => feedSyncOf(manifest, name)?.places === "picked");
  return feed ?? null;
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
  if (found.sync.places !== "picked") {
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
  const listed = await choicesRead(env, found, sync, cursor, callTimeoutMs);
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
 * sync run drops it and erases what it brought. Answers the picks, and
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
  await pickableOrRefused(env, person, connectionId, feed);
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
  if (same) {
    // Nothing to change: still, never answer a page left open as if
    // what it shows were what is held.
    const now = await db
      .select({ unchanged: sql<number>`${unchanged}`, version: versionNow })
      .from(sql`(SELECT 1)`)
      .get();
    if (now?.unchanged !== 1) {
      return await changed();
    }
    return { places, version: now.version };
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
      // a place was confirmed for (core's sync-picks.ts, GRA-2207).
      who: audience.kind,
      ...(audience.kind === "team" ? { team: audience.teamId } : {}),
    }),
    "connect"
  );
  // The change is made only once its event is written, and its event only
  // while the picks are the ones the page started from: one transaction.
  const recorded = sql`EXISTS (SELECT 1 FROM ${auditOutbox} WHERE ${auditOutbox.id} = ${event.id})`;
  const [written, [bumped]] = await db.batch([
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
  ]);
  const version = bumped?.version ?? null;
  if (written.length === 0 || version === null) {
    return await changed();
  }
  return { places, version };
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
 * the one its person proves by it: connections.ts `personalAccounts`),
 * never the one it was connected under, which a rename leaves behind.
 * Null where the connector doesn't say, or the provider didn't give or
 * confirm it: core then tells none of the account's files from its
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
 * Of the active native connections after `after`, a page as connect's
 * pages of connections for core are (`connectionOwnersMax`): those that
 * are shared (`shared`), or a person's own whose erasure hasn't begun,
 * each of a connector of the release for its provider (others are left
 * out of the page, never of the paging), and where the next page starts.
 */
const nativeConnectionsAfter = async (
  env: Env,
  after: string | null,
  shared: boolean
) => {
  const personal = and(
    eq(connections.scope, "personal"),
    not(erasureBegan(sql`${connections.ownerUserId}`))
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
        shared ? or(eq(connections.scope, "shared"), personal) : personal,
        after === null ? undefined : gt(connections.id, after)
      )
    )
    .orderBy(asc(connections.id))
    .limit(connectionOwnersMax);
  return {
    rows: rows.flatMap((row) => {
      const manifest = nativeConnector(row.server)?.manifest;
      return manifest?.provider === row.provider ? [{ ...row, manifest }] : [];
    }),
    next: rows.length < connectionOwnersMax ? null : (rows.at(-1)?.id ?? null),
  };
};

/**
 * A page of the syncs core's sync run reads (GRA-1758), by connection ID
 * after `after`: each sync of each active native connection whose
 * connector is for the connection's provider, with its kind and how it
 * reads (`listSyncPlaces`). A person's own connection, of someone whose
 * erasure hasn't begun: its syncs of the whole account (`own`) and of
 * places it lists (`listed`). A shared connection: its syncs of places
 * an admin picks (`picked`), with no person, as it has none (GRA-1719).
 * Neither kind ever the other's syncs (`mayRead`).
 */
export const listSyncSources = async (
  env: Env,
  request: unknown
): Promise<SyncSourcePage> => {
  const { after } = syncErrors.parse(
    "sync.invalid",
    syncSourcesRequestSchema,
    request
  );
  const { rows, next } = await nativeConnectionsAfter(env, after, true);
  const sources = rows.flatMap((row) => {
    const { id, ownerUserId, provider, tenant, manifest } = row;
    // A shared connection has no person, and syncs only picked places;
    // a person's own never syncs them.
    const shared = ownerUserId === null;
    return Object.entries(manifest.syncs ?? {}).flatMap(
      ([feed, sync]): SyncSource[] =>
        (sync.places === "picked") === shared
          ? [
              {
                connectionId: id,
                ownerUserId,
                provider,
                tenant,
                account: ownReaderOf(row),
                feed,
                kind: sync.kind,
                places: sync.places,
              },
            ]
          : []
    );
  });
  return { sources, next };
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
  const { rows, next } = await nativeConnectionsAfter(env, after, false);
  return {
    connections: rows.flatMap((row): PersonalConnection[] =>
      row.ownerUserId === null || ownReaderKind(row.provider) === undefined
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
    next,
  };
};
