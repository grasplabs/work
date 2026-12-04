import { querySubscriptionLimits } from "@grasp-os/shared/pages";
import { storeMaxTables } from "@grasp-os/shared/store-limits";
import { tableNameSchema } from "@grasp-os/shared/stores";
import { z } from "zod";

import {
  acceptWatcher,
  closeWatcher,
  personWatcherSchema,
  sendFrame,
  setWatcherState,
  watchEnds,
  watchersOf,
} from "./socket-watchers.ts";
import type { TableWriters } from "./store-host.ts";

// The live queries a business store's object tells of its writes
// (data-store.ts): each one core is keeping fresh for a page
// (query-subscriptions.ts) is a socket core's Worker opened to the store
// (upstream.ts), which hibernates with it (socket-watchers.ts), so a page
// left open on a store nobody writes costs nothing. The socket carries the
// tables its query read and the generation it read each at, and is tagged
// by each of those tables. Every write that moves a table's generation (a
// commit, a schema change that rewrote records) is told here once its
// transaction is over (store-host.ts, `onTablesMoved`): the sockets
// tagged by a table it moved, whose read is older, are told its name, and
// core reads that query again. A write wakes no page that didn't read its
// tables, and no object but the store, which the write woke already.
// Threat model, and how each is closed:
//
// - A change slips between a query's read and its watch (read, then
//   subscribe): the socket names the generations its read saw, compared
//   with the store's own as it is accepted, with nothing awaited between,
//   and told at once when one moved on.
// - A write lands while a socket is down (the object reset, a deploy):
//   core opens it again from what its query last read, compared as
//   above, so the write is told then. Nothing durable is needed.
// - A telling twice, or late: a socket is told only of a table it read at
//   an older generation than the one now, and takes that generation as
//   told, so each write is told once. A telling a read already saw only
//   reads the query again, whose answer is the same and pushes nothing
//   (query-subscriptions.ts `#publish`).
// - A table a query read is dropped or renamed while its socket is down:
//   as core opens it again, a table it read that the store no longer
//   holds is told, and the query read again.
// - Pages gone without a word fill the object: a socket whose Worker is
//   gone is closed by the runtime; this object holds each person to
//   `querySubscriptionLimits.perPerson` sockets and the store to
//   `storeMaxWatches`, past either of which a page's watch is refused for
//   core to try again later, and nothing is let go of for it (letting a
//   person's oldest go would have their tabs displace each other's
//   queries for ever).
// - Accepting costs what the object holds: it counts the person's sockets
//   by tag, and the store's all (about 0.4 ms at the bound, 10,000: a
//   count kept in memory would have to be rebuilt after every sleep and
//   kept through every close); a write reads back only its tables'
//   sockets.
// - Telling leaks data: a telling carries table names only, to core,
//   which reads the query again as its person before anything reaches a
//   page. Whether the write was the watch's own person's (`mine`) is told
//   to that person's watches alone, never whose it was: core tells their
//   page its query was read again even when it reads the same
//   (query-subscriptions.ts `#publish`), so their page knows its
//   optimistic update is in, while anyone else's page still never hears
//   of a write it can't see.

/** Most watches one store keeps at once, across everyone. */
export const storeMaxWatches = 10_000;

/**
 * Most tables a socket is tagged by, one tag each: the Hibernation API
 * takes 10 tags a socket, one of which names the person. A query that read
 * more is tagged as reading any (`anyTable`), and its read compared at
 * each write.
 */
const maxTableTags = 9;

/** The tag of a socket whose query read more tables than it has tags for. */
const anyTable = "*";

/** The tag of a socket of a query that read `table`. */
const tableTag = (table: string): string => `t:${table}`;

/** The tag of a socket of `principal`'s. */
const principalTag = (principal: string): string => `p:${principal}`;

/** What a query read: each table, at the generation it read it. */
const readSetSchema = z
  .record(tableNameSchema, z.int().nonnegative())
  .refine((read) => Object.keys(read).length <= storeMaxTables);

/** What a watch's socket carries: whose it is, and what its query read. */
const storeWatcherSchema = personWatcherSchema.extend({
  readSet: readSetSchema,
});

/**
 * What a watch is told: the tables a write moved past its read, and the
 * generation each moved to (none for a table the store no longer holds),
 * so a read that began before the write and saw it needn't read again;
 * and whether the write was the watch's own person's (`mine`).
 */
export const storeToldSchema = z.object({
  tables: z.array(z.string()),
  generations: z.record(z.string(), z.number()),
  mine: z.boolean(),
});

/** The address core opens a watch of `storeId` at, for `principal`'s query that read `readSet`. */
export const storeWatchUrl = (
  storeId: string,
  principal: string,
  readSet: Readonly<Record<string, number>>
): string =>
  `https://store/watch?${new URLSearchParams({
    store: storeId,
    principal,
    read: JSON.stringify(readSet),
  }).toString()}`;

/** The tables of `readSet` that `generations` moved past. */
const movedPast = (
  readSet: Readonly<Record<string, number>>,
  generations: Readonly<Record<string, number>>
): string[] =>
  Object.entries(readSet).flatMap(([table, read]) => {
    const now = Object.hasOwn(generations, table)
      ? generations[table]
      : undefined;
    return now !== undefined && now > read ? [table] : [];
  });

/**
 * Tells `socket`, which carries `state`, of `tables`, if any: those a
 * write moved past its read (`movedPast`), or, as it is accepted, those
 * the store no longer holds. Takes the generations of `generations` as
 * told. `mine`: the write was the socket's person's.
 */
const tell = (
  socket: WebSocket,
  state: z.infer<typeof storeWatcherSchema>,
  tables: readonly string[],
  generations: Readonly<Record<string, number>>,
  mine = false
): void => {
  if (tables.length === 0) {
    return;
  }
  const readSet = { ...state.readSet };
  const moved: Record<string, number> = {};
  for (const table of tables) {
    const generation = Object.hasOwn(generations, table)
      ? generations[table]
      : undefined;
    if (generation !== undefined) {
      moved[table] = generation;
    }
    readSet[table] = generation ?? readSet[table] ?? 0;
  }
  setWatcherState(socket, { ...state, readSet });
  sendFrame(socket, { tables, generations: moved, mine });
};

/**
 * Accepts core's socket for a live query of `request`'s store, which read
 * the tables its address names at those generations (`storeWatchUrl`),
 * and tells it at once of any that `current` (the store's generations now,
 * read with nothing awaited since; it throws for another store) moved
 * past, or no longer holds. Answers the upgrade, or a 400 for a request
 * that isn't one or another store's, or a 429 at the person's bound or the
 * store's.
 */
export const acceptStoreWatch = (
  ctx: DurableObjectState,
  request: Request,
  current: (
    storeId: string,
    tables: readonly string[]
  ) => Record<string, number>
): Response => {
  const url = new URL(request.url);
  const storeId = url.searchParams.get("store");
  const principal = url.searchParams.get("principal");
  let readSet: z.infer<typeof readSetSchema> | undefined;
  try {
    readSet = readSetSchema.parse(
      JSON.parse(url.searchParams.get("read") ?? "")
    );
  } catch {
    readSet = undefined;
  }
  if (
    request.headers.get("Upgrade")?.toLowerCase() !== "websocket" ||
    url.pathname !== "/watch" ||
    storeId === null ||
    principal === null ||
    principal === "" ||
    readSet === undefined
  ) {
    return new Response(null, { status: 400 });
  }
  const tables = Object.keys(readSet);
  let generations: Record<string, number>;
  try {
    generations = current(storeId, tables);
  } catch {
    return new Response(null, { status: 400 });
  }
  // Past the person's bound or the store's, the newcomer is refused and
  // nothing is let go of for it: an established watch keeps telling, and
  // core follows the refused query again later.
  if (
    ctx.getWebSockets(principalTag(principal)).length >=
      querySubscriptionLimits.perPerson ||
    ctx.getWebSockets().length >= storeMaxWatches
  ) {
    return new Response(null, { status: 429 });
  }
  const state = { personId: principal, readSet };
  const { socket, response } = acceptWatcher(
    ctx,
    state,
    [
      principalTag(principal),
      ...(tables.length > maxTableTags ? [anyTable] : tables.map(tableTag)),
    ],
    // Its place is never compared: counted among the person's alone.
    principalTag(principal)
  );
  // A table it read that the store no longer holds (dropped or renamed
  // while its socket was down) is told too: its query reads again.
  tell(
    socket,
    state,
    [
      ...movedPast(readSet, generations),
      ...tables.filter((table) => !Object.hasOwn(generations, table)),
    ],
    generations
  );
  return response;
};

/**
 * Tells every watch whose query read one of the tables `moved` names at
 * an older generation (store-host.ts, `onTablesMoved`): only those tagged
 * by one of them, or as reading any; as `mine` when its person wrote one
 * of the tables it is told of (`writers`, by table).
 */
export const tellStoreWatches = (
  ctx: DurableObjectState,
  moved: Readonly<Record<string, number>>,
  writers: TableWriters
): void => {
  const seen = new Set<WebSocket>();
  for (const tag of [...Object.keys(moved).map(tableTag), anyTable]) {
    for (const { socket, state } of watchersOf(ctx, storeWatcherSchema, tag)) {
      if (!seen.has(socket)) {
        seen.add(socket);
        const tables = movedPast(state.readSet, moved);
        tell(
          socket,
          state,
          tables,
          moved,
          tables.some(
            (table) => writers.get(table)?.has(state.personId) === true
          )
        );
      }
    }
  }
};

/** Ends every watch: the store was discarded, and is written no more. */
export const endStoreWatches = (ctx: DurableObjectState): void => {
  for (const socket of ctx.getWebSockets()) {
    closeWatcher(socket, watchEnds.gone, "Gone");
  }
};
