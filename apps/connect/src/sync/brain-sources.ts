import {
  brainDeltaRequestSchema,
  brainDroppedMax,
  brainSourcesSchema,
} from "@grasp-os/shared/brain-sync";
import type {
  BrainDeltaResult,
  BrainPlace,
  BrainSources,
  BrainSourcesHeld,
  BrainSyncState,
} from "@grasp-os/shared/brain-sync";
import { connectErrors } from "@grasp-os/shared/connect";
import { connectorEventsTakeMax } from "@grasp-os/shared/connector-events";
import { connectionIdSchema } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import { syncPlaceSchema } from "@grasp-os/shared/sync";
import { and, eq, gt, isNull, lte, not, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import type { Connection } from "../connectors/connections.ts";
import {
  connections,
  connectionTokens,
  connectorEvents,
  eventSources,
  syncPicks,
} from "../db/schema.ts";
import { connectionOwnerErased } from "../erasure/erased-people.ts";
import {
  declaredSyncOf,
  declaredSyncTypes,
  pollTimeoutMs,
} from "../events/declared-events.ts";
import type { DeclaredEvent } from "../events/declared-events.ts";
import { requestBudget } from "../events/event-kinds.ts";
import {
  connectionsOf,
  listenedOf,
  picksOf,
  reconcile,
} from "../events/event-listening.ts";
import type { SourcePick, Wanted } from "../events/event-listening.ts";
import {
  dropDisconnected,
  eventsPerRead,
  outboxHeld,
  outboxMax,
} from "../events/event-outbox.ts";
import {
  activeNow,
  pollDue,
  pollIntervalMs,
  readSyncSource,
  requestsPerRead,
  requestsPerSync,
  syncTimeMs,
} from "../events/event-polling.ts";
import type { Refusals } from "../events/event-polling.ts";
import {
  among,
  consumerMayRead,
  heldSql,
  isSyncSql,
  keyOf,
  laneOf,
  sourceAtSql,
} from "../events/event-sources.ts";
import {
  readBrainListings,
  brainListedSourcesOf,
  listBrainPlaces,
} from "./brain-listings.ts";
import { brainMayRead, effectivePick } from "./brain-places.ts";
import { syncPositionOf } from "./declared-syncs.ts";

// The Brain's sources (events/event-sources.ts says where they stand in the
// whole). The Brain reads a release's syncs of Brain items as workflows'
// listeners do (events/event-polling.ts), through sources of its own
// (`consumer`: `brain`), never a workflow's listener: core names the
// connections it reads into the Brain and the syncs it takes
// (`syncBrainSources`), and connect starts a source of each of those
// syncs on them where the Brain's rule lets it (brain-places.ts
// `brainMayRead`, `brainSourcesOf`; a sync of places a personal
// connection's account lists, at each place connect's own listing of it
// found: brain-listings.ts), its pages going to the Brain's own lane of
// the outbox (`laneOf`), which core takes and settles apart
// (`takeBrainPages`, `ackBrainPages`). What could go wrong, and what
// stops it:
//
// - Someone but core naming a connection for the Brain: these are RPC
//   methods of connect's entrypoint, which only core reaches, through
//   its service binding. Core names every connection in each range it
//   sends. A revoked one stops in its range. Only a complete walk polls,
//   excluding failed stops from every range, even if their lease failed.
// - A sync core can't apply read for it: core names the syncs it takes
//   each time too, and connect reads no other. One it stops naming is
//   wanted nowhere, so that call's reconcile stops its sources, their
//   waiting pages with them, before it returns (`stopSource`): none is
//   taken after it. A stop that fails (its index unreachable) leaves the
//   source for the next call, as an unpick's did, unpolled meanwhile.
// - The Brain reading where it may no longer, as an admin unpicks a place
//   or a release changes a sync: the one rule of where it reads
//   (`brainMayRead`) is read in the statement of every step of its
//   sources (starting one, its poll, keeping what a read found, core's
//   take, its content reads), so each stops at once, before the next call
//   stops the source.
// - A workflow starting, stopping or reading a Brain source, or the
//   reverse: each consumer reconciles only its own sources, and a
//   workflow's listener never starts one of a sync of Brain items
//   (`mayReadSync`). An event's lane is its source's consumer, fixed when
//   the source starts: each take hands out, and each ack settles, only its
//   own lane's events, ignoring the other's IDs; and only a source of the
//   Brain's has its items' content read (declared-syncs.ts
//   `readSyncContent`).
// - One consumer's index handed to the other, as a release makes a sync
//   one of Brain items, or no longer one: a source starts only where no
//   source of either consumer is (the key leaves the consumer out), and
//   the consumer that no longer wants it stops its own, erasing its index
//   before its row goes (`stopSource`). The other's then lists from the
//   start.
// - A page counted as the Brain's before it has it: a page commits only
//   once core acked its last event, as a workflow's (`commitTakenPages`);
//   a page taken and never acked is taken again, and read again if its
//   index replaced it; an ack of a source stopped since commits nothing.
// - Content read for what the Brain doesn't hold: only the records of a
//   source of the Brain's that its committed pages told core, or that
//   the one page its lane holds for core names, bound to that page in
//   the index's transaction, so not once it is discarded, given up,
//   replaced or its source stopped (declared-syncs.ts `readSyncContent`).
// - The Brain starving the workflows, or the reverse: each has its own
//   call with its own budget, time and places, and room in the outbox is
//   counted by lane (`outboxHeld`).
// - A person erased whose Brain sources live on: their erasure erases the
//   index of every source of their connections, the Brain's too, before
//   their sources go (erasure/person-erasure.ts), and no source of theirs
//   starts once it began.

/**
 * The places `sync` could be read at on `connection`, before the Brain's
 * rule says where it may (`brainMayRead`): the whole connection (`''`)
 * and each place an admin picked for it there, a place being one
 * (`syncPlaceSchema`). None of a sync that isn't
 * of Brain items.
 */
const brainCandidatesOf = (
  sync: DeclaredEvent,
  connection: Connection,
  picks: readonly SourcePick[]
): string[] =>
  sync.declared.record === "brainItem"
    ? [
        "",
        ...picks.flatMap(({ connectionId, feed, place }) =>
          connectionId === connection.id &&
          feed === sync.name &&
          syncPlaceSchema.safeParse(place).success
            ? [place]
            : []
        ),
      ]
    : [];

/**
 * Where the Brain reads, of the connections and syncs core names for it:
 * each release sync of Brain items core takes, at each place of it
 * (`brainCandidatesOf`; for a sync of listed places, brain-listings.ts
 * `brainListedSourcesOf`) the Brain's rule allows (`brainMayRead`, read
 * in one statement), on each of them connect has that isn't
 * disconnected. A sync of picked places starts only where it is still
 * picked, as a workflow's does.
 */
const brainSourcesOf = async (
  env: Env,
  { connections: ids, syncs }: BrainSources
): Promise<Wanted> => {
  const named = [...new Set(ids)];
  const found = await connectionsOf(env.DB, named);
  const picks = await picksOf(env.DB, named);
  // Of the release's, only those core takes: one it no longer names is
  // wanted nowhere, so reconcile stops its sources as it would a sync the
  // release no longer declares as the Brain's.
  const taken = new Set(syncs);
  const candidates = [...found.values()].flatMap((connection) =>
    connection.status === "disconnected"
      ? []
      : declaredSyncTypes().flatMap((type) => {
          const sync = taken.has(type) ? declaredSyncOf(type) : undefined;
          return sync === undefined
            ? []
            : brainCandidatesOf(sync, connection, picks).map((resource) => ({
                connectionId: connection.id,
                type,
                resource,
                sync,
              }));
        })
  );
  // Aliased, and its columns named by it: the rule's own subquery reads a
  // `json_each` too (brain-places.ts `brainMayRead`).
  const candidate = sql`json_each(${JSON.stringify(
    candidates.map(({ connectionId, type, resource }) => [
      connectionId,
      type,
      resource,
    ])
  )}) AS brain_candidate`;
  const wanted: Wanted = new Map();
  // A sync of listed places, at each place of connect's last whole
  // listing (brain-listings.ts), by SQL alone.
  for (const source of await brainListedSourcesOf(env, {
    connections: ids,
    syncs,
  })) {
    wanted.set(
      keyOf(source.connectionId, source.type, source.resource),
      source
    );
  }
  if (candidates.length === 0) {
    return wanted;
  }
  const rows = await drizzle(env.DB).all<{ at: number }>(
    sql`SELECT brain_candidate.key AS at FROM ${candidate} WHERE ${brainMayRead(
      {
        connectionId: sql`json_extract(brain_candidate.value, '$[0]')`,
        type: sql`json_extract(brain_candidate.value, '$[1]')`,
        resource: sql`json_extract(brain_candidate.value, '$[2]')`,
      }
    )}`
  );
  const allowed = new Set(rows.map(({ at }) => at));
  for (const [
    at,
    { connectionId, type, resource, sync },
  ] of candidates.entries()) {
    if (!allowed.has(at)) {
      continue;
    }
    wanted.set(keyOf(connectionId, type, resource), {
      connectionId,
      type,
      resource,
      ...(sync.declared.places?.kind === "picked"
        ? { pick: { connectionId, feed: sync.name, place: resource } }
        : {}),
    });
  }
  return wanted;
};

/** A place of a sync of the Brain's, as core and its answer name it. */
const brainPlaceKey = (connectionId: string, feed: string, place: string) =>
  JSON.stringify([connectionId, feed, place]);

/** The name of the sync of `type` (`<connector>/<sync>`), as core names it. */
const feedOfType = (type: string): string => type.slice(type.indexOf("/") + 1);

/**
 * Of the places core named as dropped (`dropped`), those connect still
 * reads for the Brain: a source's stop that failed, tried again at the
 * next call. Core erases none of them until then.
 */
const heldOf = async (
  env: Env,
  dropped: readonly BrainPlace[]
): Promise<BrainSourcesHeld["held"]> => {
  if (dropped.length === 0) {
    return [];
  }
  const asked = new Set(
    dropped.map(({ connectionId, feed, place }) =>
      brainPlaceKey(connectionId, feed, place)
    )
  );
  const rows = await drizzle(env.DB)
    .select({
      connectionId: eventSources.connectionId,
      type: eventSources.type,
      resource: eventSources.resource,
    })
    .from(eventSources)
    .where(
      and(
        eq(eventSources.consumer, "brain"),
        among(eventSources.connectionId, [
          ...new Set(dropped.map(({ connectionId }) => connectionId)),
        ])
      )
    );
  return rows.flatMap(({ connectionId, type, resource }) => {
    const feed = feedOfType(type);
    return asked.has(brainPlaceKey(connectionId, feed, resource))
      ? [{ connectionId, feed, place: resource }]
      : [];
  });
};

/**
 * The picks of each sync of picked places core takes (`syncs`) on each
 * shared connection it names that reports that sync (a native connection
 * to its connector, for its provider, as `brainMayRead` has it), with the
 * connection's version of them, read in one transaction so the two agree:
 * connect's fact, which core's copy follows (core's
 * brain/sync/dropped-places.ts `hideUnpickedPlaces`), a sync with none picked
 * too. A completed membership listing restricts these picks without editing
 * them.
 */
const brainPicksOf = async (
  env: Env,
  { connections: ids, syncs }: BrainSources
): Promise<BrainSourcesHeld["picks"]> => {
  const picking = [...new Set(syncs)].flatMap((type) => {
    const sync = declaredSyncOf(type);
    return sync?.declared.places?.kind === "picked"
      ? [
          {
            name: sync.name,
            manifest: sync.connector.manifest,
            membership: sync.declared.places.membership,
          },
        ]
      : [];
  });
  const named = [...new Set(ids)];
  if (named.length === 0 || picking.length === 0) {
    return [];
  }
  const db = drizzle(env.DB);
  const [shared, picked] = await db.batch([
    db
      .select({
        id: connections.id,
        version: connections.syncPicksVersion,
        server: connections.server,
        provider: connections.provider,
      })
      .from(connections)
      .where(
        and(
          among(connections.id, named),
          eq(connections.scope, "shared"),
          eq(connections.serverKind, "native"),
          not(connectionOwnerErased())
        )
      ),
    db
      .select({
        connectionId: syncPicks.connectionId,
        feed: syncPicks.feed,
        place: syncPicks.place,
        effective: effectivePick().mapWith(Boolean),
      })
      .from(syncPicks)
      .where(among(syncPicks.connectionId, named)),
  ]);
  return shared.flatMap(({ id, version, server, provider }) =>
    picking.flatMap(({ name, manifest, membership }) =>
      server === manifest.name && provider === manifest.provider
        ? [
            {
              connectionId: id,
              feed: name,
              version: version ?? 0,
              places: picked
                .filter(
                  (pick) =>
                    pick.connectionId === id &&
                    pick.feed === name &&
                    (membership !== true || pick.effective)
                )
                .map(({ place }) => place),
            },
          ]
        : []
    )
  );
};

/**
 * `ConnectApi.syncBrainSources`: the Brain's sources, as
 * `syncEventSources` has the workflows', once the listings due of its
 * syncs of listed places are read (brain-listings.ts): reconciled to where it reads the
 * syncs core names on the connections it names (`brainSourcesOf`), but
 * at no place core names as dropped, picked again or not. Every other
 * Brain source in the range is stopped, its index erased and its waiting pages
 * with it, before this call returns. Then what core's copy follows is
 * read (`brainPicksOf`, brain-listings.ts `readBrainListings`), and which
 * dropped places a stop that failed left read (`heldOf`). The last range polls
 * every range's due sources (`pollDue`) with the time and requests left after
 * all listings. It fills only the Brain's lane of the outbox (`laneOf`), so a
 * big listing for the Brain never holds a workflow's events back, nor the
 * reverse.
 */
export const syncBrainSources = async (
  env: Env,
  request: unknown
): Promise<BrainSourcesHeld> => {
  const named = connectErrors.parse(
    "connect.invalid",
    brainSourcesSchema,
    request
  );
  const dropped = new Set(
    named.dropped.map(({ connectionId, feed, place }) =>
      brainPlaceKey(connectionId, feed, place)
    )
  );
  const { after, through, progress } = named.range ?? {
    after: null,
    through: null,
  };
  const {
    start = after,
    startedAt = Date.now(),
    left = requestsPerSync,
    unstopped: prior = [],
  } = progress ?? {};
  if (left > requestsPerSync || startedAt > Date.now()) {
    throw connectErrors.create("connect.invalid");
  }
  const budget = requestBudget(left);
  // All ranges share one listing window and spend from the poll budget.
  const listUntil = startedAt + pollTimeoutMs;
  if (Date.now() < listUntil && budget.left > 0) {
    await listBrainPlaces(env, named, budget, listUntil);
  }
  const wanted = await brainSourcesOf(env, named);
  for (const [key, { connectionId, type, resource }] of wanted) {
    if (dropped.has(brainPlaceKey(connectionId, feedOfType(type), resource))) {
      wanted.delete(key);
    }
  }
  // Gaps in this range are revocations. Poll only after the walk has
  // returned to its starting boundary, including the open-ended tail.
  const scope = and(
    after === null ? undefined : gt(eventSources.connectionId, after),
    through === null ? undefined : lte(eventSources.connectionId, through)
  );
  const failed = await reconcile(env, "brain", wanted, scope);
  // Bound the continuation even during an outage. If the failures no
  // longer fit, keep reconciling but skip polling this entire run.
  const unstopped =
    prior === null || prior.length + failed.length > brainDroppedMax
      ? null
      : [...prior, ...failed];
  if (through === start) {
    await dropDisconnected(env, "brain");
  }
  const [held, picks, listed] = await Promise.all([
    heldOf(env, named.dropped),
    brainPicksOf(env, named),
    readBrainListings(env, named),
  ]);
  if (through !== start) {
    return {
      picks,
      listed,
      held,
      next: { start, after: through, startedAt, left: budget.left, unstopped },
    };
  }
  // No class is weighed as on: a poll of the Brain's the vendor refuses
  // marks no connection (`markIfRefusedForRights`), and fails as any other.
  if (unstopped === null) {
    return { picks, listed, held };
  }
  const until = startedAt + syncTimeMs;
  const polled = await pollDue(env, "brain", budget, until, [], unstopped);
  return { picks, listed, held, polled };
};

/** Tight bounds for an on-demand poll of a person's own sources (`syncBrainDelta`). */
const deltaRequestsMax = 60;

const deltaTimeMs = 8000;

const deltaSourcesMax = 12;

/**
 * Preflight for `syncBrainDelta` with `listing`: checks only active personal
 * Brain sync sources the Brain may read, belonging to `ownerUserId` and not
 * being erased. Answers `notListing` when none exist or any is not on its
 * listing from the start (`syncPositionOf`), `paused` when any matching source
 * or its connection is already paused or rate limited, and `listing` otherwise.
 */
const listingState = async (
  env: Env,
  {
    ownerUserId,
    connIds,
    syncTypes,
    now,
  }: {
    ownerUserId: string;
    connIds: readonly string[];
    syncTypes: readonly string[];
    now: number;
  }
): Promise<{
  state: "listing" | "paused" | "notListing";
  behind: string[];
}> => {
  const sources = await drizzle(env.DB)
    .select({
      source: eventSources,
      pausedUntil: connectionTokens.pausedUntil,
    })
    .from(eventSources)
    .innerJoin(connections, eq(connections.id, eventSources.connectionId))
    .leftJoin(
      connectionTokens,
      eq(connectionTokens.connectionId, eventSources.connectionId)
    )
    .where(
      and(
        eq(eventSources.consumer, "brain"),
        among(eventSources.connectionId, connIds),
        among(eventSources.type, syncTypes),
        isSyncSql(),
        consumerMayRead("brain", sourceAtSql),
        eq(connections.status, "active"),
        eq(connections.scope, "personal"),
        eq(connections.ownerUserId, ownerUserId),
        not(connectionOwnerErased())
      )
    );
  const behind = [...new Set(sources.map(({ source }) => source.connectionId))];
  if (sources.length === 0) {
    return { state: "notListing", behind };
  }
  if (
    sources.some(
      ({ source, pausedUntil }) =>
        (pausedUntil !== null && pausedUntil.getTime() > now) ||
        source.limitedSince !== null
    )
  ) {
    return { state: "paused", behind };
  }
  const positions = await Promise.all(
    sources.map(async ({ source }) => await syncPositionOf(env, source, now))
  );
  return {
    state: positions.every(({ stream }) => stream === "listing")
      ? "listing"
      : "notListing",
    behind,
  };
};

/**
 * `ConnectApi.syncBrainDelta`: bounded on-demand delta sync for one person's
 * own Brain sources: their mail and calendars when they click "Look again" on
 * Home, or the next page of their own drive's listing. Wakes quiet sources
 * (`failures = 0`, `limited_since IS NULL`, connection unpaused, no pending outbox page) by moving `poll_at` to now —
 * never bypassing rate-limit or error backoff — then polls at most one page
 * per eligible source within tight request/time bounds and returns the waiting
 * Brain pages for those connections and syncs alone, and which connections
 * were not read to their end (`behind`): one held back, past the bounds, or
 * whose read failed or has more to come; and each of the person's that
 * needs them to sign in again, as nothing of it can be read. One read to its
 * end within the last `pollIntervalMs` is not behind, whoever read it.
 * Asked for listings alone (`listing`), it reads, wakes and returns nothing
 * unless an eligible source named is on one and none is already paused or
 * rate limited (`notListing` or `paused`). Says whether a read was rate
 * limited (`limited`).
 */
export const syncBrainDelta = async (
  env: Env,
  request: unknown
): Promise<BrainDeltaResult> => {
  const named = connectErrors.parse(
    "connect.invalid",
    brainDeltaRequestSchema,
    request
  );
  const connIds = [...new Set(named.connections)];
  const syncTypes = [...new Set(named.syncs)];
  if (connIds.length === 0 || syncTypes.length === 0) {
    return { polled: 0, pages: [], behind: [] };
  }
  const db = drizzle(env.DB);
  const now = Date.now();
  if (named.listing === true) {
    const preflight = await listingState(env, {
      ownerUserId: named.ownerUserId,
      connIds,
      syncTypes,
      now,
    });
    if (preflight.state === "notListing") {
      return {
        polled: 0,
        pages: [],
        behind: preflight.behind,
        notListing: true,
      };
    }
    if (preflight.state === "paused") {
      return {
        polled: 0,
        pages: [],
        behind: preflight.behind,
        limited: true,
        paused: true,
      };
    }
  }
  const activePersonalOwner = sql`EXISTS (SELECT 1 FROM ${connections}
    WHERE ${connections.id} = ${eventSources.connectionId}
      AND ${connections.status} = 'active'
      AND ${connections.scope} = 'personal'
      AND ${connections.ownerUserId} = ${named.ownerUserId}
      AND NOT ${connectionOwnerErased()})`;
  const notPaused = sql`NOT EXISTS (SELECT 1 FROM ${connectionTokens}
    WHERE ${connectionTokens.connectionId} = ${eventSources.connectionId}
      AND ${connectionTokens.pausedUntil} > ${now})`;
  const noPendingPage = sql`NOT EXISTS (SELECT 1 FROM ${connectorEvents}
    WHERE ${connectorEvents.triggeredAt} IS NULL
      AND ${connectorEvents.sourceId} = ${eventSources.id})`;

  // Wake every healthy source that isn't due yet, however soon it would be:
  // never one rate-limited (`limited_since`), failing (`failures > 0`),
  // paused, or that a regular sync is reading now (`heldSql`).
  await db
    .update(eventSources)
    .set({
      pollAt: new Date(now),
      quiet: 0,
      updatedAt: new Date(now),
    })
    .where(
      and(
        eq(eventSources.consumer, "brain"),
        among(eventSources.connectionId, connIds),
        among(eventSources.type, syncTypes),
        isSyncSql(),
        eq(eventSources.failures, 0),
        isNull(eventSources.limitedSince),
        gt(eventSources.pollAt, new Date(now)),
        not(heldSql(now)),
        consumerMayRead("brain", sourceAtSql),
        activePersonalOwner,
        notPaused,
        noPendingPage
      )
    );

  let polled = 0;
  let limited = false;
  let room = outboxMax - (await outboxHeld(env.DB, "brain"));
  if (room >= eventsPerRead) {
    const due = await db
      .select({ source: eventSources, connection: connections })
      .from(eventSources)
      .innerJoin(connections, eq(connections.id, eventSources.connectionId))
      .where(
        and(
          eq(eventSources.consumer, "brain"),
          among(eventSources.connectionId, connIds),
          among(eventSources.type, syncTypes),
          isSyncSql(),
          eq(eventSources.failures, 0),
          isNull(eventSources.limitedSince),
          lte(eventSources.pollAt, new Date(now)),
          consumerMayRead("brain", sourceAtSql),
          eq(connections.status, "active"),
          eq(connections.scope, "personal"),
          eq(connections.ownerUserId, named.ownerUserId),
          not(connectionOwnerErased()),
          notPaused,
          noPendingPage
        )
      )
      .orderBy(eventSources.pollAt)
      .limit(deltaSourcesMax);

    const budget = requestBudget(deltaRequestsMax);
    const until = Date.now() + deltaTimeMs;
    const refusals: Refusals = { classesOn: [], stopped: new Set() };
    for (const { source, connection } of due) {
      if (
        budget.left < requestsPerRead ||
        Date.now() >= until ||
        room < eventsPerRead
      ) {
        break;
      }
      const listened = listenedOf(source.type);
      if (listened?.sync === undefined || !activeNow(connection, refusals)) {
        continue;
      }
      try {
        // oxlint-disable-next-line no-await-in-loop -- bounded delta pass, one source at a time
        const read = await readSyncSource(
          env,
          listened,
          source,
          connection,
          budget,
          refusals
        );
        if (read === null) {
          break;
        }
        polled += 1;
        limited ||= read.limited === true;
        room -= read.kept;
      } catch (error) {
        log.warn("events.delta_source_failed", {
          type: source.type,
          ...errorFields(error),
        });
      }
    }
  }

  const rows = await db
    .select({
      id: connectorEvents.id,
      event: connectorEvents.event,
      createdAt: connectorEvents.createdAt,
    })
    .from(connectorEvents)
    .innerJoin(connections, eq(connections.id, connectorEvents.connectionId))
    .where(
      and(
        lte(connectorEvents.retryAt, new Date()),
        eq(connections.status, "active"),
        eq(connections.scope, "personal"),
        eq(connections.ownerUserId, named.ownerUserId),
        not(connectionOwnerErased()),
        among(connectorEvents.connectionId, connIds),
        isNull(connectorEvents.triggeredAt),
        laneOf("brain"),
        sql`EXISTS (SELECT 1 FROM ${eventSources}
          WHERE ${eventSources.id} = ${connectorEvents.sourceId}
            AND ${among(eventSources.type, syncTypes)}
            AND ${brainMayRead(sourceAtSql)})`
      )
    )
    .orderBy(connectorEvents.retryAt)
    .limit(connectorEventsTakeMax);
  const behind = await db
    .selectDistinct({ id: eventSources.connectionId })
    .from(eventSources)
    .where(
      and(
        eq(eventSources.consumer, "brain"),
        among(eventSources.connectionId, connIds),
        among(eventSources.type, syncTypes),
        isSyncSql(),
        consumerMayRead("brain", sourceAtSql),
        activePersonalOwner,
        sql`coalesce(${eventSources.readAt}, 0) < ${now - pollIntervalMs}`
      )
    );
  // Read last: a poll above may be what found the sign-in gone.
  const signedOut = await db
    .select({ id: connections.id })
    .from(connections)
    .where(
      and(
        among(connections.id, connIds),
        eq(connections.status, "needs_reauth"),
        eq(connections.scope, "personal"),
        eq(connections.ownerUserId, named.ownerUserId),
        not(connectionOwnerErased())
      )
    );

  return {
    polled,
    pages: rows.map(({ id, event, createdAt }) => ({
      id,
      event,
      createdAt: createdAt.getTime(),
      triggered: false,
    })),
    behind: [...behind, ...signedOut].map(({ id }) => id),
    ...(limited ? { limited } : {}),
  };
};

/**
 * `ConnectApi.brainSyncStates`: where each source of the Brain's stands
 * (`BrainSyncState`), of the connections `asked` names or of every one:
 * its row, read in one statement with its connection's provider, never a
 * workflow's source nor one of a disconnected connection (its source is
 * stopping). Its index is never read: one Durable Object per source,
 * thousands for a company, is no read for a staff page. The latest failed
 * read is when its row was last written while it fails: each failed read
 * writes it (`failSyncRead`, `waitedOutLimit`), as does a page its listing
 * reads within the stretch (`failuresKept`), which goes on with it. A
 * source whose connection needs connecting again is not read and fails no
 * more (`pollDue`), so that is said of its connection: when its row was
 * last written, as it was marked so (credentials/tokens.ts `markDead`). Nothing
 * a vendor said is kept on the row, so none is answered.
 */
export const brainSyncStates = async (
  env: Env,
  asked?: unknown
): Promise<BrainSyncState[]> => {
  const of = connectErrors.parse(
    "connect.invalid",
    z.array(connectionIdSchema).optional(),
    asked
  );
  const rows = await drizzle(env.DB)
    .select({
      connectionId: eventSources.connectionId,
      type: eventSources.type,
      resource: eventSources.resource,
      failures: eventSources.failures,
      updatedAt: eventSources.updatedAt,
      limitedSince: eventSources.limitedSince,
      pollAt: eventSources.pollAt,
      readAt: eventSources.readAt,
      provider: connections.provider,
      status: connections.status,
      connectionUpdatedAt: connections.updatedAt,
    })
    .from(eventSources)
    .innerJoin(connections, eq(connections.id, eventSources.connectionId))
    .where(
      and(
        eq(eventSources.consumer, "brain"),
        not(eq(connections.status, "disconnected")),
        of === undefined ? undefined : among(eventSources.connectionId, of)
      )
    );
  return rows.map((row): BrainSyncState => ({
    connectionId: row.connectionId,
    provider: row.provider,
    feed: feedOfType(row.type),
    place: row.resource,
    failedAt: row.failures > 0 ? row.updatedAt.getTime() : null,
    inactiveAt:
      row.status === "active" ? null : row.connectionUpdatedAt.getTime(),
    limitedSince: row.limitedSince?.getTime() ?? null,
    pollAt: row.pollAt.getTime(),
    readAt: row.readAt?.getTime() ?? null,
  }));
};
