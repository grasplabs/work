import type { CompanyToolClass } from "@grasp-os/shared/company-tool-classes";
import type {
  ConnectionEvent,
  EventListener,
} from "@grasp-os/shared/connector-events";
import { connectionIdSchema } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import { syncPlaceSchema } from "@grasp-os/shared/sync";
import { toolClassOf } from "@grasp-os/shared/tool-classes";
import { and, eq, ne, not, notExists, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { recordEventIf } from "../audit.ts";
import type { Connection } from "../connectors/connections.ts";
import { accessTokenFor } from "../credentials/tokens.ts";
import { connections, eventSources, syncPicks } from "../db/schema.ts";
import type { SourceConsumer } from "../db/schema.ts";
import {
  connectionOwnerErased,
  ownerErased,
} from "../erasure/erased-people.ts";
import { readerPauses } from "../network/pause.ts";
import {
  declaredEventOf,
  declaredSyncOf,
  declaredTypesOf,
  pollDeclared,
  reportsDeclared,
} from "./declared-events.ts";
import type { DeclaredEvent } from "./declared-events.ts";
import { readMaxItems, SourceError } from "./event-kinds.ts";
import type {
  EventSource,
  PollAnswer,
  PollContext,
  PollRequest,
  ProviderAccess,
  RequestBudget,
} from "./event-kinds.ts";
import {
  among,
  atOf,
  consumerMayRead,
  keyOf,
  kindOf,
  kinds,
  sourceEntry,
  stopSource,
} from "./event-sources.ts";
import type { SourceKey } from "./event-sources.ts";

// Where connect listens, for whom, and starting and stopping sources to
// match (event-sources.ts says where that stands in the whole).
//
// Where connect listens is only ever what a listener's permission covers:
// the mailbox or drive the permission names, or the account's own for a
// permission on the whole connection; and on a personal connection only
// for its owner's (a listener of no owner, a workflow's binding on a
// shared connection, listens on a shared one alone). Each listener names
// the read action its permission allows (`EventListener.action`), and
// connect listens only where that is the type's own read action, as
// connect knows it (`mayListen`); core checks every event again as it
// delivers it, by the rule calls are authorized by.

/** Most pages one read goes through. */
const readMaxPages = 5;

/** Goes through a provider's pages, as `PollContext.pages` says. */
const pagesWith =
  (access: ProviderAccess): PollContext["pages"] =>
  async (page, start) => {
    const items: Awaited<ReturnType<typeof page>>["items"] = [];
    let url = start;
    for (let read = 0; read < readMaxPages; read += 1) {
      // oxlint-disable-next-line no-await-in-loop -- each page names the next
      const { items: found, next, end } = await page(access, url);
      items.push(...found);
      if (end !== undefined) {
        return { items, cursor: end, hasMore: false };
      }
      if (next === undefined) {
        throw new SourceError("The provider handed back no link to go on");
      }
      url = next;
      if (items.length >= readMaxItems) {
        break;
      }
    }
    return { items, cursor: url, hasMore: true };
  };

/**
 * The poll of `source` from where it stands: its cursor, or none
 * (`PollRequest.cursor`).
 */
const pollRequestOf = (source: EventSource): PollRequest => ({
  cursor: source.cursor,
  resource: source.resource,
  startedAt: source.createdAt,
  caughtUpAt: source.readAt,
});

/** How connect listens for an event type, and polls its sources. */
export type ListenedEvent = ListenedAs & {
  /** Polls `source`, counted against the sync's `budget`. */
  poll: (
    env: Env,
    source: EventSource,
    connection: Connection,
    budget: RequestBudget
  ) => Promise<PollAnswer>;
  sync: undefined;
};

/**
 * How connect listens for a declared sync, whose sources' pages it reads
 * (sync/declared-syncs.ts).
 */
export type ListenedSync = ListenedAs & { sync: DeclaredEvent };

/** How connect listens for an event type or a sync. */
export type Listened = ListenedEvent | ListenedSync;

/** What an event type and a sync share, as connect listens for them. */
export interface ListenedAs {
  /** The read action whose data its events carry. */
  action: string;
  /** What it says happened, in English. */
  description: string;
  /** Whether a source of it is a part of the connection: never, either way, or always. */
  resource: ConnectionEvent["resource"];
  /** Whether `connection` reports it. */
  reports: (connection: Connection) => boolean;
  /** Whether a permission's `resource` (a part of the connection) is one of its sources. */
  isSource: (resource: string) => boolean;
  /**
   * Its read action's class, and whether it only reads, by which a poll
   * the vendor refuses is weighed as a refused call of the action is
   * (`markIfRefusedForRights`): a declared event's or sync's; none of
   * connect's own types.
   */
  readAs?: { toolClass: CompanyToolClass; readOnly: boolean };
}

/**
 * How connect listens for a declared event or sync, `declared`: by its
 * read action, its sources a part of the connection exactly where the
 * action takes one, on a native connection to its own connector.
 */
const listenedAsDeclared = (declared: DeclaredEvent): ListenedAs => ({
  action: declared.declared.action,
  description: declared.declared.description,
  resource: declared.action.resource === null ? "none" : "required",
  reports: (connection) => reportsDeclared(declared, connection),
  isSource: () => true,
  readAs: {
    toolClass: toolClassOf(declared.action),
    readOnly: declared.action.readOnly,
  },
});

/**
 * How connect listens for `type`, if it does: one of its own, a declared
 * event, or a declared sync.
 */
export const listenedOf = (type: string): Listened | undefined => {
  const kind = kindOf(type);
  if (kind !== undefined) {
    return {
      action: kind.action,
      description: kind.description,
      resource: kind.wholeConnection ? "optional" : "required",
      reports: (connection) =>
        connection.serverKind === "native" &&
        connection.provider === kind.provider &&
        connection.server === kind.server,
      isSource: kind.isResource,
      sync: undefined,
      poll: async (env, source, connection, budget) => {
        // The token may be refreshed: a request of its own.
        budget.spend();
        const access = {
          token: await accessTokenFor(env, connection.id),
          budget,
          pauses: readerPauses(env.DB, connection.id),
        };
        return await kind.poll(pollRequestOf(source), {
          connection,
          access,
          pages: pagesWith(access),
        });
      },
    };
  }
  const event = declaredEventOf(type);
  if (event !== undefined) {
    return {
      ...listenedAsDeclared(event),
      sync: undefined,
      poll: async (env, source, connection, budget) =>
        await pollDeclared(
          env,
          event,
          pollRequestOf(source),
          connection,
          budget
        ),
    };
  }
  const sync = declaredSyncOf(type);
  return sync === undefined ? undefined : { ...listenedAsDeclared(sync), sync };
};

/** The places picked on connections, each as `pickKey` names it. */
type Picked = ReadonlySet<string>;

/** A pick of `place` on `connectionId` for its sync `feed`, as `Picked` holds it. */
const pickKey = (connectionId: string, feed: string, place: string): string =>
  JSON.stringify([connectionId, feed, place]);

/**
 * Whether a workflow's listener may have connect read declared sync
 * `sync` on `connection`. Never a sync of the Brain's items: their titles
 * and readers are the Brain's to apply, by its reader rules, and a run
 * would get them without that filter (the Brain listens through a
 * listener of its own). Never one whose read action reaches others (a
 * read receipt, attendees told): a source reads every minute, unattended.
 * A sync that declares places is held to its connection's scope at
 * `place` (the listener's part of the connection): one that lists places
 * of the account itself only on a personal connection, one whose places
 * an admin picks only on a shared one where an admin picked `place` for
 * it (`picked`), any other on either. A place of either kind is a place
 * (`syncPlaceSchema`): one path segment, never `own`.
 */
const mayReadSync = (
  sync: DeclaredEvent,
  connection: Connection,
  place: string | null,
  picked: Picked
): boolean => {
  if (
    sync.declared.record === "brainItem" ||
    toolClassOf(sync.action) === "reach-others"
  ) {
    return false;
  }
  const places = sync.declared.places?.kind;
  if (places === undefined) {
    return true;
  }
  if (place === null || !syncPlaceSchema.safeParse(place).success) {
    return false;
  }
  switch (places) {
    case "listed": {
      return connection.scope === "personal";
    }
    case "picked": {
      return (
        connection.scope === "shared" &&
        picked.has(pickKey(connection.id, sync.name, place))
      );
    }
    default: {
      return places satisfies never;
    }
  }
};

/**
 * Whether `listened`'s sources may be `resource` of `connection` (null:
 * all of it), one that reports the type: exactly as the type has its
 * sources (the whole connection, a part, or either), a part only of the
 * kind the type reads, and a sync only as `mayReadSync` lets it, by the
 * places `picked`.
 */
const fitsSource = (
  listened: Listened,
  connection: Connection,
  resource: string | null,
  picked: Picked
): boolean =>
  listened.reports(connection) &&
  (resource === null
    ? listened.resource !== "required"
    : listened.resource !== "none" && listened.isSource(resource)) &&
  (listened.sync === undefined ||
    mayReadSync(listened.sync, connection, resource, picked));

/**
 * Whether `listener` may have connect listen on `connection` for its
 * type: one not disconnected, shared or its own; where the listener's
 * permission allows the type's own read action; and on a part of the
 * connection its sources may be (`fitsSource`).
 */
const mayListen = (
  listener: EventListener,
  listened: Listened,
  connection: Connection | undefined,
  picked: Picked
): connection is Connection =>
  connection !== undefined &&
  connection.status !== "disconnected" &&
  (connection.scope === "shared" ||
    connection.ownerUserId === listener.owner) &&
  listener.action === listened.action &&
  fitsSource(listened, connection, listener.resource, picked);

/**
 * The connections `ids` name, but for one whose owner's erasure began:
 * connect listens on none of theirs, for a workflow or for the Brain, from
 * the moment it begins, not only once their connection is disconnected.
 */
export const connectionsOf = async (
  db: D1Database,
  ids: readonly string[]
): Promise<Map<string, Connection>> => {
  const rows = await drizzle(db)
    .select()
    .from(connections)
    .where(and(among(connections.id, ids), not(connectionOwnerErased())));
  return new Map(rows.map((row) => [row.id, row]));
};

/** The pick a source of a sync of picked places starts at. */
export interface SourcePick {
  connectionId: string;
  feed: string;
  place: string;
}

/** The places picked on `connectionIds` (`sync_picks`), for any sync. */
export const picksOf = async (
  db: D1Database,
  connectionIds: readonly string[]
): Promise<SourcePick[]> =>
  await drizzle(db)
    .select({
      connectionId: syncPicks.connectionId,
      feed: syncPicks.feed,
      place: syncPicks.place,
    })
    .from(syncPicks)
    .where(among(syncPicks.connectionId, connectionIds));

/**
 * That `pick` is still picked, as SQL, for a source starting at it: true
 * for a source with no pick to hold to.
 */
const stillPickedSql = (pick: SourcePick | undefined): SQL =>
  pick === undefined
    ? sql`1`
    : sql`EXISTS (SELECT 1 FROM ${syncPicks}
        WHERE ${syncPicks.connectionId} = ${pick.connectionId}
          AND ${syncPicks.feed} = ${pick.feed}
          AND ${syncPicks.place} = ${pick.place})`;

/**
 * The events connection `connectionId` reports (`ConnectApi.connectionEvents`):
 * connect's own types for its provider and the events its release
 * connector declares, for a native connection; none for any other, or an
 * ID connect doesn't know.
 */
export const connectionEvents = async (
  env: Env,
  connectionId: unknown
): Promise<ConnectionEvent[]> => {
  const id = connectionIdSchema.safeParse(connectionId);
  if (!id.success) {
    return [];
  }
  const found = await connectionsOf(env.DB, [id.data]);
  const connection = found.get(id.data);
  if (connection === undefined) {
    return [];
  }
  return [...Object.keys(kinds), ...declaredTypesOf(connection.server)].flatMap(
    (type) => {
      const listened = listenedOf(type);
      return listened?.reports(connection) === true
        ? [
            {
              type,
              description: listened.description,
              action: listened.action,
              resource: listened.resource,
            },
          ]
        : [];
    }
  );
};

/** The places `picks` picked, each as `pickKey` names it. */
const pickedOf = (picks: readonly SourcePick[]): Picked =>
  new Set(
    picks.map(({ connectionId, feed, place }) =>
      pickKey(connectionId, feed, place)
    )
  );

/**
 * Whether connect would listen for `type` on `part` of connection
 * `connectionId` (null: all of it), as a listener there that it allows
 * otherwise (`ConnectApi.listensOn`): a connection not disconnected,
 * whose type's sources may be that part (`fitsSource`, as `mayListen`
 * asks, a sync's places picked now included). False for anything connect
 * doesn't know.
 */
export const listensOn = async (
  env: Env,
  connectionId: unknown,
  type: unknown,
  part: unknown
): Promise<boolean> => {
  const id = connectionIdSchema.safeParse(connectionId);
  if (
    !id.success ||
    typeof type !== "string" ||
    (part !== null && typeof part !== "string")
  ) {
    return false;
  }
  const listened = listenedOf(type);
  const found = await connectionsOf(env.DB, [id.data]);
  const connection = found.get(id.data);
  return (
    listened !== undefined &&
    connection !== undefined &&
    connection.status !== "disconnected" &&
    fitsSource(
      listened,
      connection,
      part,
      pickedOf(await picksOf(env.DB, [id.data]))
    )
  );
};

/** A source a consumer wants, by its key, with the pick it starts at, if any. */
export type Wanted = Map<string, SourceKey & { pick?: SourcePick }>;

/**
 * Where the workflows' `listeners` may have connect listen
 * (`mayListen`), each place once.
 */
export const listenedFor = async (
  env: Env,
  listeners: readonly EventListener[]
): Promise<Wanted> => {
  const ids = [...new Set(listeners.map(({ connection }) => connection))];
  const found = await connectionsOf(env.DB, ids);
  const picks = await picksOf(env.DB, ids);
  const picked = pickedOf(picks);
  const wanted: Wanted = new Map();
  for (const listener of listeners) {
    const listened = listenedOf(listener.type);
    const connection = found.get(listener.connection);
    if (
      listened !== undefined &&
      mayListen(listener, listened, connection, picked)
    ) {
      const resource = listener.resource ?? "";
      wanted.set(keyOf(connection.id, listener.type, resource), {
        connectionId: connection.id,
        type: listener.type,
        resource,
        ...(listened.sync?.declared.places?.kind === "picked"
          ? {
              pick: {
                connectionId: connection.id,
                feed: listened.sync.name,
                place: resource,
              },
            }
          : {}),
      });
    }
  }
  return wanted;
};

/** Source keys read at once during reconciliation, including revoked sources. */
const sourcesPerPage = 1000;

/**
 * Starts `consumer`'s sources where it wants them (`wanted`) and connect
 * doesn't read for it yet, and stops every other of its own in `scope`
 * (`stopSource`), each recorded in the audit log exactly when it happens;
 * never a source of the other consumer's. A source that can't be stopped
 * now (its index unreachable) stays, for the next sync, and the others go
 * on; its ID is returned, so this sync doesn't poll it.
 *
 * A source starts only where no source of either consumer is (the key
 * leaves the consumer out): the two never hold one place at once, nor its
 * index. A release that makes a sync one of Brain items, or no longer
 * one, has the consumer that wanted it stop its source, its index erased
 * with it, before the other starts its own, which lists from the start.
 *
 * A sync of picked places is wanted only at a place picked when the picks
 * are read, and starts only where it is still picked, read in the
 * statement that starts it. An admin's unpick after that read leaves a
 * running source until the next sync's reconcile, which reads the picks
 * afresh before it polls anything and stops it: what is read meanwhile
 * is at most this sync's one poll of it.
 */
export const reconcile = async (
  env: Env,
  consumer: SourceConsumer,
  wanted: Wanted,
  scope?: SQL
): Promise<string[]> => {
  const db = drizzle(env.DB);
  const kept = new Set<string>();
  // Sources whose stop failed: none is polled in this sync, which may not
  // have moved its next read past the lease (`stopSource`'s first step).
  const unstopped: string[] = [];
  // A range can lose every connection at once, or one connection can
  // have many places. Walk the unique source keys, never an offset that
  // shifts as we stop sources, and leave the poll cursors in D1.
  const { id, connectionId, type, resource } = eventSources;
  let after: SQL | undefined;
  do {
    // oxlint-disable-next-line no-await-in-loop -- resume after the last source key
    const existing = await db
      .select({
        id,
        connectionId,
        type,
        resource,
        consumer: eventSources.consumer,
      })
      .from(eventSources)
      .where(and(eq(eventSources.consumer, consumer), scope, after))
      .orderBy(connectionId, type, resource)
      .limit(sourcesPerPage);
    const last = existing.at(-1);
    after =
      existing.length === sourcesPerPage && last !== undefined
        ? sql`(${connectionId}, ${type}, ${resource}) > (${last.connectionId}, ${last.type}, ${last.resource})`
        : undefined;
    for (const source of existing) {
      const key = keyOf(source.connectionId, source.type, source.resource);
      if (wanted.has(key)) {
        kept.add(key);
        continue;
      }
      try {
        // oxlint-disable-next-line no-await-in-loop -- one change at a time, each audited
        await stopSource(env, source);
      } catch (error) {
        unstopped.push(source.id);
        log.error("events.source_stop_failed", {
          type: source.type,
          ...errorFields(error),
        });
      }
    }
  } while (after !== undefined);
  const now = new Date();
  for (const [key, source] of wanted) {
    if (kept.has(key)) {
      continue;
    }
    const same = and(
      eq(eventSources.connectionId, source.connectionId),
      eq(eventSources.type, source.type),
      eq(eventSources.resource, source.resource)
    );
    // oxlint-disable-next-line no-await-in-loop -- one change at a time, each audited
    await recordEventIf(
      env,
      sourceEntry("connection.events.started", {
        connectionId: source.connectionId,
        type: source.type,
        resource: source.resource,
        consumer,
      }),
      {
        from: connections,
        // Nowhere for a connection disconnected or whose owner's erasure
        // began, nor at a place unpicked since the picks were read, nor
        // for the Brain where its rule no longer allows.
        where:
          and(
            eq(connections.id, source.connectionId),
            ne(connections.status, "disconnected"),
            notExists(db.select().from(eventSources).where(same)),
            sql`NOT ${ownerErased(source.connectionId)}`,
            stillPickedSql(source.pick),
            consumerMayRead(consumer, atOf(source))
          ) ?? sql`0`,
      },
      // Under the same condition in its own statement: the event's
      // condition gates only the event, and a connection disconnected
      // since it was read, or whose owner's erasure began
      // (erasure/person-erasure.ts), starts listening nowhere, nor a sync of
      // picked places at a place no longer picked: each is read in the
      // statement that starts the source, never only before it.
      [
        db
          .insert(eventSources)
          .select(
            sql`SELECT ${crypto.randomUUID()}, ${source.connectionId},
              ${source.type}, ${source.resource}, NULL, ${now.getTime()}, 0,
              0, NULL, NULL, ${now.getTime()}, ${now.getTime()}, NULL, NULL,
              ${consumer}, NULL, NULL
              WHERE EXISTS (
                  SELECT 1 FROM ${connections}
                  WHERE ${connections.id} = ${source.connectionId}
                    AND ${connections.status} != 'disconnected'
                )
                AND NOT ${ownerErased(source.connectionId)}
                AND ${stillPickedSql(source.pick)}
                AND ${consumerMayRead(consumer, atOf(source))}
                AND NOT EXISTS (
                  SELECT 1 FROM ${eventSources}
                  WHERE ${eventSources.connectionId} = ${source.connectionId}
                    AND ${eventSources.type} = ${source.type}
                    AND ${eventSources.resource} = ${source.resource}
                )`
          )
          .onConflictDoNothing(),
      ]
    );
  }
  return unstopped;
};
