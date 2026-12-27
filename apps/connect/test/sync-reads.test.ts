import type { EventListener } from "@grasp-os/shared/connector-events";
import { connectionIdSchema } from "@grasp-os/shared/ids";
import { maxEventPayloadLength } from "@grasp-os/shared/poll-limits";
import {
  relistDueAt,
  readerProofMaxAgeMs as relistMs,
} from "@grasp-os/shared/source-readers";
import {
  deliveredConnectorEventSchema,
  recordsChangedSchema,
} from "@grasp-os/shared/workflows";
import { runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { z } from "zod";

import { maxDeliveryAttempts } from "../src/events/event-outbox.ts";
import {
  pollIntervalMs,
  syncFailedLimit,
} from "../src/events/event-polling.ts";
import { syncIndex } from "../src/sync/sync-index.ts";
import {
  auditEvents,
  classesNow,
  connectAccount,
  connectWith,
  ownAccount,
  someone,
  steeredIndexes,
} from "./connect.ts";
import type { IndexMethod } from "./connect.ts";
import { gmailInvoice } from "./fixtures/google-events.ts";
import { googleEventsFake } from "./google-events-fake.ts";
import { fakeInternet } from "./internet.ts";
import { fakeProviders } from "./oauth-provider.ts";

// Pipedrive's deals (fixtures/pipedrive/deals-sync.ts), a sync, read by
// connect where a listener names it, through its public path as core
// drives it: `syncEventSources` reads a page of each source that is due,
// staged in the source's index (sync/sync-index.ts) and kept in the outbox as
// `records.changed`; `takeConnectorEvents` and `ackConnectorEvents` are
// core taking them, each event read with core's own schema. The ways it
// can go wrong first: a page sent twice or lost, a record sent again
// unchanged, a failed page sending something, pages overtaking each
// other, two syncs at once, a source gone or its owner's erasure begun
// mid-read, the vendor's wait, a checkpoint the sync can't go on from, a
// listing that never ends, records left out, a page over what core
// takes, and sync pages crowding out everyone else's events.

const host = "api.pipedrive.com";
const type = "sample-pipedrive/deals";

/**
 * Longer than connect's read lease of two minutes (events/event-sources.ts).
 */
const leaseOutrun = 3 * 60_000;

/**
 * The longest a sync's source waits while its polls find nothing new
 * (events/event-polling.ts).
 */
const quietMaxWait = 15 * 60_000;

/**
 * How long a sync's source told failing waits between reads
 * (events/event-polling.ts).
 */
const day = 24 * 60 * 60_000;

interface Deal {
  id: number;
  title: string;
  status: "open" | "won" | "lost" | "deleted";
  is_deleted: boolean;
  pipeline_id: number;
  update_time: string;
}

/** Pipedrive's deals, deleted ones too, as it keeps them for 30 days. */
let deals: Deal[] = [];

/** What Pipedrive answers its next request for deals instead, once. */
let instead: ((url: URL) => Response | Promise<Response>) | undefined;

/** Whether Pipedrive answers every list of deals with none. */
let hidden = false;

/**
 * Whether Pipedrive's cursor of a list by ID goes from its third page back
 * to its second, as a broken vendor's might.
 */
let cycling = false;

/**
 * The time before which Pipedrive no longer answers changes, as a vendor
 * expires its change tokens: a list of deals updated since an earlier time
 * is refused (`since_expired`), which the sync takes as `restart`.
 */
let expiredBefore: string | null = null;

/** The cursor of a list by ID that Pipedrive fails every time, if any. */
let brokenCursor: string | null = null;

/** Whether Pipedrive fails every list by ID, its first page too. */
let listingDown = false;

/** Whether Pipedrive fails every list of deals updated since a time. */
let changesDown = false;

/** The accounts Pipedrive has signed in so far: each key is another's. */
let accounts = 0;

/** Whether Pipedrive's next key is the last one's account, signed in to again. */
let sameAccount = false;

/** When Pipedrive's clock starts, each test. */
const clockStart = Date.parse("2026-12-01T09:00:00Z");

/** Pipedrive's clock, a second at a time, as it writes times. */
let clock = clockStart;

const tick = (): string => {
  clock += 1000;
  return new Date(clock).toISOString().replace(".000Z", "Z");
};

const put = (id: number, changes: Partial<Deal> = {}): void => {
  const deal: Deal = {
    id,
    title: `Deal ${id}`,
    status: "open",
    is_deleted: false,
    pipeline_id: 1,
    ...deals.find((each) => each.id === id),
    ...changes,
    update_time: tick(),
  };
  deals = [...deals.filter((each) => each.id !== id), deal];
};

/** Deals `from` to `to`, each put in turn. */
const putEach = (from: number, to: number, changes: Partial<Deal> = {}) => {
  for (let id = from; id <= to; id += 1) {
    put(id, changes);
  }
};

/**
 * Deals `from` to `to` gone from Pipedrive without a trace, as a record
 * the vendor purged or the connection can no longer see: no change names
 * them, only a listing that no longer finds them.
 */
const purge = (from: number, to = from): void => {
  deals = deals.filter((deal) => deal.id < from || deal.id > to);
};

/**
 * Deal `id` changed at Pipedrive without its update time moving: a change
 * the vendor never reports (as Microsoft gives no signal for one file
 * unshared), which only a listing finds.
 */
const quietly = (id: number, changes: Partial<Deal>): void => {
  deals = deals.map((deal) =>
    deal.id === id ? { ...deal, ...changes } : deal
  );
};

/** Where a list goes on after the page at `offset` of `limit`, of `found`. */
const nextCursorOf = (
  offset: number,
  limit: number,
  found: number,
  byId: boolean
): string | null => {
  if (cycling && byId && offset === 2 * limit) {
    return btoa(String(limit));
  }
  return offset + limit < found ? btoa(String(offset + limit)) : null;
};

/**
 * Pipedrive's API v2 list of deals, as far as the sync asks it: by
 * status (all but deleted unless asked), updated since a time
 * (inclusive), sorted, a page at a time behind an opaque cursor. Of its
 * deals now, or of `all`, as a listing read from a snapshot answers.
 */
const dealsPage = (
  query: URLSearchParams,
  all: readonly Deal[] = deals
): Response => {
  const statuses = (query.get("status") ?? "open,won,lost").split(",");
  const since = query.get("updated_since");
  if (since !== null && expiredBefore !== null && since < expiredBefore) {
    return Response.json(
      { success: false, error: "since_expired" },
      { status: 400 }
    );
  }
  const sortBy = query.get("sort_by") === "update_time" ? "update_time" : "id";
  const found = (hidden ? [] : all)
    .filter(
      (deal) =>
        statuses.includes(deal.status) &&
        (since === null || deal.update_time >= since)
    )
    .toSorted((one, other) =>
      sortBy === "id"
        ? one.id - other.id
        : one.update_time.localeCompare(other.update_time) || one.id - other.id
    );
  if (query.get("sort_direction") === "desc") {
    found.reverse();
  }
  const offset = Number(atob(query.get("cursor") ?? btoa("0")));
  const limit = Number(query.get("limit") ?? "100");
  return Response.json({
    success: true,
    data: found.slice(offset, offset + limit),
    additional_data: {
      next_cursor: nextCursorOf(offset, limit, found.length, sortBy === "id"),
    },
  });
};

// Registered first: the internet hands sign-in's own requests on to them.
const providers = fakeProviders();
let google = googleEventsFake();
const { sent } = fakeInternet(async (request, url) => {
  if (url.hostname === "gmail.googleapis.com") {
    return await google.answer(request, url);
  }
  if (url.hostname !== host) {
    return new Response("Taken");
  }
  if (url.pathname === "/api/v1/users/me") {
    return Response.json({
      data: {
        id: sameAccount ? accounts : (accounts += 1),
        name: "Sales",
        email: "sales@acme.test",
      },
    });
  }
  if (url.pathname !== "/api/v2/deals") {
    return Response.json({ error: "No such route" }, { status: 404 });
  }
  if (
    (url.searchParams.get("sort_by") === "id" &&
      (listingDown ||
        (brokenCursor !== null &&
          url.searchParams.get("cursor") === brokenCursor))) ||
    (changesDown && url.searchParams.has("updated_since"))
  ) {
    return Response.json({ error: "Broken" }, { status: 500 });
  }
  const answer = instead;
  instead = undefined;
  return answer === undefined ? dealsPage(url.searchParams) : await answer(url);
});
const audit = auditEvents();

/** Connection `id`'s deals source, as `relistDueAt` names it. */
const sourceOf = (id: string) => ({ connectionId: id, type, resource: "" });

/**
 * The clock a minute past the start of the longest stretch of the day in
 * which no deals source of connections `ids` is due to be relisted, each
 * at its own time of day, a hash of its random connection ID
 * (`relistDueAt`): a test that spans less than a day over their count
 * (a day for one) reads no relist it doesn't ask for, whatever the IDs.
 */
const clearOfRelists = async (...ids: string[]): Promise<void> => {
  const now = Date.now();
  const times = await Promise.all(
    ids.map(async (id) => await relistDueAt(sourceOf(id), now))
  );
  const sorted = times.toSorted((x, y) => x - y);
  const gaps = sorted.map((time, at) => ({
    time,
    gap: (sorted[at + 1] ?? (sorted[0] ?? time) + relistMs) - time,
  }));
  const [widest] = gaps.toSorted((x, y) => y.gap - x.gap);
  vi.setSystemTime((widest?.time ?? now) + pollIntervalMs);
};

/**
 * A connection to Pipedrive, an admin's shared one unless `scope` says
 * personal, and the listener of its trigger on the deals sync.
 */
const connected = async (scope: "shared" | "personal" = "shared") => {
  // A personal key is one of the person's own: Pipedrive's account is
  // theirs by its address.
  const person = {
    ...someone("admin"),
    ...(scope === "personal" ? { email: "sales@acme.test" } : {}),
  };
  const { connectionId } = await exports.default.connectWithKey({
    classes: classesNow.classes,
    person,
    provider: "sample-pipedrive",
    scope,
    key: "a-pipedrive-key",
  });
  const id = connectionIdSchema.parse(connectionId);
  const listener: EventListener = {
    type,
    connection: id,
    resource: null,
    owner: person.userId,
    action: "deals.list",
  };
  await clearOfRelists(id);
  return { id, person, listener };
};

/** Someone's Gmail, and the listener of their trigger on mail received. */
const mailConnected = async () => {
  const person = someone();
  const account = ownAccount(person, "google");
  const id = connectionIdSchema.parse(
    await connectAccount(providers, person, account)
  );
  const listener: EventListener = {
    type: "google.mail.received",
    connection: id,
    resource: null,
    owner: person.userId,
    action: "gmail.users.messages.list",
  };
  return { id, address: account.email, listener };
};

/** Core's clock telling connect who listens, once: one page of each source due. */
const sync = async (
  listeners: EventListener[],
  connect: Pick<typeof exports.default, "syncEventSources"> = exports.default
): Promise<void> => {
  await connect.syncEventSources({
    listeners,
    classesOn: classesNow.classes,
  });
};

/** A minute (or `ms`) passes. */
const later = (ms = pollIntervalMs): void => {
  vi.setSystemTime(Date.now() + ms);
};

/** Connect as core takes and settles its outbox. */
interface Connect {
  takeConnectorEvents: () => Promise<{ id: string; event: string }[]>;
  ackConnectorEvents: (ack: {
    done: string[];
    failed: string[];
    triggered: string[];
    expired: string[];
    rejected: string[];
  }) => Promise<void>;
}

/** Each event of `taken` read as core reads it, its payload as `records.changed`. */
const asCoreReads = (taken: readonly { event: string }[]) =>
  taken.map(({ event }) => {
    const read = deliveredConnectorEventSchema.parse(JSON.parse(event));
    return { ...read, payload: recordsChangedSchema.parse(read.payload) };
  });

/**
 * Core taking one take of the outbox, each event read as core reads it
 * (`deliveredConnectorEventSchema`, its payload's bound included) and its
 * payload as `records.changed`, and settling each as delivered, through
 * `connect`.
 */
const delivered = async (connect: Connect = exports.default) => {
  const taken = await connect.takeConnectorEvents();
  if (taken.length > 0) {
    await connect.ackConnectorEvents({
      done: taken.map(({ id }) => id),
      failed: [],
      triggered: [],
      expired: [],
      rejected: [],
    });
  }
  return asCoreReads(taken);
};

type Delivered = Awaited<ReturnType<typeof delivered>>;

/** What each event core took carries: its records' IDs and the IDs deleted. */
const told = (events: Delivered) =>
  events.map(({ payload }) => ({
    records: payload.records.map(({ id }) => id),
    deleted: payload.deleted,
  }));

/**
 * One page's events as the consumer puts them together: its parts in
 * order, each numbered once, all of one sequence.
 */
const wholePage = (events: Delivered) => {
  const parts = events
    .map(({ payload }) => payload)
    .toSorted((one, other) => one.part - other.part);
  return {
    numbered: parts.map(({ part, parts: of }) => `${part}/${of}`),
    sequences: new Set(parts.map(({ sequence }) => sequence)).size,
    records: parts.flatMap(({ records }) => records.map(({ id }) => id)),
    deleted: parts.flatMap(({ deleted }) => deleted),
  };
};

/** How long each of `polls` waited, in minutes. */
const minutes = (polls: readonly { waited: number }[]) =>
  polls.map(({ waited }) => waited / 60_000);

/** The IDs `from` to `to`, as Pipedrive's deals sync names them. */
const ids = (from: number, to: number): string[] =>
  Array.from({ length: to - from + 1 }, (_, at) => String(from + at));

const sourceSchema = z.object({
  failures: z.number(),
  poll_at: z.number(),
  lost_at: z.number().nullable(),
  cursor: z.string().nullable(),
  failing_told_at: z.number().nullable(),
  quiet: z.number(),
});

/** The source of connection `id`, as it stands. */
const theSource = async (id: string) =>
  sourceSchema.parse(
    await env.DB.prepare(
      "SELECT failures, poll_at, lost_at, cursor, failing_told_at, quiet FROM event_sources WHERE connection_id = ?"
    )
      .bind(id)
      .first()
  );

/** When the source of connection `id` is due next. */
const pollAtOf = async (id: string): Promise<number> => {
  const { poll_at: pollAt } = await theSource(id);
  return pollAt;
};

/** The requests for deals that left connect, as sent. */
const dealRequests = (): string[] =>
  sent
    .filter(({ path }) => path.startsWith("/api/v2/deals"))
    .map(({ path }) => path);

/** The index of connection `id`'s deals sync, or of its sync `feed`. */
const indexOf = (id: string, feed = type) =>
  syncIndex(env, { connectionId: id, feed, place: "" });

/**
 * The tables of connection `id`'s index (of its sync `feed`) that hold a
 * row: all but its counters (`state`), the sources erased there
 * (`erased_sources`) and its migrations, which say nothing of any record.
 */
const heldIn = async (id: string, feed = type): Promise<string[]> =>
  await runInDurableObject(indexOf(id, feed), (_instance, state) =>
    state.storage.sql
      .exec<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*' AND name NOT IN ('state', 'erased_sources', '__drizzle_migrations') ORDER BY name"
      )
      .toArray()
      .map(({ name }) => name)
      .filter(
        (name) =>
          state.storage.sql.exec(`SELECT 1 FROM "${name}" LIMIT 1`).toArray()
            .length > 0
      )
  );

/** How many events of connection `id` wait in the outbox. */
const waitingOf = async (id: string): Promise<number> => {
  const row = await env.DB.prepare(
    "SELECT count(*) AS waiting FROM connector_events WHERE connection_id = ?"
  )
    .bind(id)
    .first<{ waiting: number }>();
  return row?.waiting ?? 0;
};

/** The IDs of connection `id`'s sources, as connect keeps them. */
const sourceIdsOf = async (id: string): Promise<string[]> => {
  const { results } = await env.DB.prepare(
    "SELECT id FROM event_sources WHERE connection_id = ? ORDER BY id"
  )
    .bind(id)
    .all<{ id: string }>();
  return results.map((row) => row.id);
};

/** What is left of connection `id`'s sync, and how many sources it has. */
const listedOf = async (id: string) => {
  const sources = await sourceIdsOf(id);
  return {
    held: await heldIn(id),
    waiting: await waitingOf(id),
    sources: sources.length,
  };
};

/** What is left of connection `id`'s sync: its index's rows and its events waiting. */
const leftOf = async (id: string) => ({
  held: await heldIn(id),
  waiting: await waitingOf(id),
});

/** The audit events of a source stopping, and of a person's erasure. */
const ended = async () => {
  const events = await audit.events();
  return events
    .filter(({ action }) =>
      ["connection.events.stopped", "connection.person_erased"].includes(action)
    )
    .map(({ action, detail }) => [action, detail]);
};

/**
 * Moves `stream` of connection `id`'s index on to `checkpoint`, through
 * its own stage and commit, as a page read there would: one the sync
 * can't go on from, for a test's sake.
 */
const moveTo = async (
  id: string,
  stream: "listing" | "changes" | "relist",
  checkpoint: string
): Promise<void> => {
  const index = indexOf(id);
  const at = await index.checkpoint(stream);
  const [source = ""] = await sourceIdsOf(id);
  const staged = await index.stage({
    source,
    stream,
    from: at.checkpoint,
    after: at.after,
    records: [],
    deleted: [],
    checkpoint,
    hasMore: stream !== "changes",
    leaseEnds: Date.now(),
    readAt: Date.now(),
    whole: true,
  });
  if (staged.outcome !== "staged") {
    throw new Error(`Not staged: ${staged.outcome}`);
  }
  await index.commit(staged.pageId);
};

/**
 * Has Pipedrive expire every checkpoint of changes it issued so far: one
 * from any time up to now it no longer answers.
 */
const expireChanges = (): void => {
  expiredBefore = tick();
};

/** The audit events of reading a sync and of its failing. */
const audited = async () => {
  const events = await audit.events();
  return events
    .filter(({ action }) =>
      [
        "connection.events.read",
        "connection.events.failed",
        "connection.events.refused",
      ].includes(action)
    )
    .map(({ action, detail }) => [action, detail]);
};

/** The audit events of a sync's failing, its reads left out. */
const failedAudited = async () => {
  const events = await audited();
  return events.filter(([action]) => action !== "connection.events.read");
};

/** What the audit log's `connection.events.truncated` events say. */
const truncations = async () => {
  const events = await audit.events();
  return events
    .filter(({ action }) => action === "connection.events.truncated")
    .map(({ detail }) => detail);
};

/**
 * Connect stopping in each of core's acks once it removed the events
 * acked, before the index's commit: the page is read again.
 */
const stoppedBeforeCommit = () =>
  steeredIndexes({
    commit: () => {
      throw new Error("Connect stopped before the commit");
    },
  });

/**
 * What core's start key of each event core took is made of, in order:
 * its connection and its ID (core's connector-events.ts).
 */
const startKeysOf = (events: Delivered) =>
  events.map(({ connection, id }) => [connection, id]);

/** Whether `events` have the start keys `before` had, in order. */
const sameKeys = (events: Delivered, before: Delivered): boolean =>
  JSON.stringify(startKeysOf(events)) === JSON.stringify(startKeysOf(before));

/** Each event's part, connection and ID, by part. */
const byPart = (events: Delivered) =>
  events
    .toSorted((one, other) => one.payload.part - other.payload.part)
    .map(({ connection, id, payload }) => [payload.part, connection, id]);

/** The IDs of the events of `connection` among `events`. */
const idsOf = (events: Delivered, connection: string): string[] =>
  events.filter((event) => event.connection === connection).map(({ id }) => id);

/** The IDs of `events` that one of `before` had too. */
const sharedKeys = (events: Delivered, before: Delivered): string[] =>
  events
    .map(({ id }) => id)
    .filter((eventId) => before.some((event) => event.id === eventId));

/** A gate a test opens: `passed` resolves once it is opened. */
const gate = () => {
  const { promise, resolve } = Promise.withResolvers<boolean>();
  return {
    open: () => {
      resolve(true);
    },
    passed: promise,
  };
};

/**
 * Connect's D1, held once until `held` opens: before the first statement
 * whose SQL `at` matches, or before the first batch (`"batch"`), opening
 * `reached` there.
 */
const heldDb = (
  at: RegExp | "batch",
  reached: ReturnType<typeof gate>,
  held: ReturnType<typeof gate>
): D1Database => {
  let holding = true;
  const wait = async (): Promise<void> => {
    if (holding) {
      holding = false;
      reached.open();
      await held.passed;
    }
  };
  const statement = (stmt: D1PreparedStatement): D1PreparedStatement =>
    new Proxy(stmt, {
      get: (target, name): unknown => {
        if (name === "bind") {
          return (...values: unknown[]) => statement(target.bind(...values));
        }
        const own: unknown = Reflect.get(target, name, target);
        if (typeof own !== "function") {
          return own;
        }
        return async (...args: unknown[]) => {
          await wait();
          const answer: unknown = await Reflect.apply(own, target, args);
          return answer;
        };
      },
    });
  return new Proxy(env.DB, {
    get: (target, name): unknown => {
      if (name === "prepare") {
        return (query: string) => {
          const stmt = target.prepare(query);
          return at !== "batch" && at.test(query) ? statement(stmt) : stmt;
        };
      }
      if (name === "batch") {
        return async (statements: D1PreparedStatement[]) => {
          if (at === "batch") {
            await wait();
          }
          return await target.batch(statements);
        };
      }
      const own: unknown = Reflect.get(target, name, target);
      return typeof own === "function" ? own.bind(target) : own;
    },
  });
};

type Connected = Awaited<ReturnType<typeof connected>>;

/** How a source's right to exist ends, each as core or a person causes it. */
type End = (connection: Connected) => Promise<void>;

/** Its trigger gone, or listening at another place: core lists it no more. */
const unpicked: End = async () => {
  await sync([]);
};

/** Its connection disconnected, then core's clock: its trigger still listens. */
const disconnected: End = async ({ id, person, listener }) => {
  await exports.default.disconnect({ person, connectionId: id });
  await sync([listener]);
};

/** Its owner erased. */
const erased: End = async ({ person }) => {
  await exports.default.erasePersonal({ ownerUserId: person.userId });
};

/**
 * A personal connection whose listing's first page core took, its second
 * due: the page a read in flight reads.
 */
const midListing = async (): Promise<Connected> => {
  const connection = await connected("personal");
  putEach(1, 150);
  await sync([connection.listener]);
  await delivered();
  return connection;
};

/** What is left once `end` came while the source's next page was read from Pipedrive. */
const endedWhileRead = async (end: End) => {
  const connection = await midListing();
  instead = async (url) => {
    await end(connection);
    return dealsPage(url.searchParams);
  };
  await sync([connection.listener]);
  return {
    ...(await leftOf(connection.id)),
    told: told(await delivered()),
  };
};

/** What is left once `end` came after the source's next page was staged, before it was kept. */
const endedOnceStaged = async (end: End) => {
  const connection = await midListing();
  const ending = steeredIndexes({
    stage: async (own, args) => {
      const staged = await own(...args);
      await end(connection);
      return staged;
    },
  });
  await sync([connection.listener], ending);
  return {
    ...(await leftOf(connection.id)),
    told: told(await delivered()),
  };
};

/**
 * What is left once `end` came while the source's next page waited for
 * core, which took it before and acks it after.
 */
const endedWhileTaken = async (end: End) => {
  const connection = await midListing();
  await sync([connection.listener]);
  const taken = await exports.default.takeConnectorEvents();
  await end(connection);
  await exports.default.ackConnectorEvents({
    done: taken.map(({ id }) => id),
    failed: [],
    triggered: [],
    expired: [],
    rejected: [],
  });
  return {
    ...(await leftOf(connection.id)),
    told: told(await delivered()),
  };
};

/** Nothing of a source left: no row of its index, no event waiting, nothing told. */
const nothingLeft = { held: [], waiting: 0, told: [] };

/** A declared event of this release's: a deal won, polled, never a sync. */
const declaredEvent = "sample-deals/deal.won";

/**
 * What is left of a source whose type an earlier release declared as a
 * sync, and that wrote its index then, once this release, which declares
 * the name as a plain event, sees `end` come: its index's rows, and
 * whether its row is still there.
 */
const redeclaredLeft = async (end: End) => {
  const connection = await connected("personal");
  const source = crypto.randomUUID();
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO event_sources (id, connection_id, type, resource, poll_at, created_at, updated_at) VALUES (?, ?, ?, '', ?, ?, ?)"
  )
    .bind(source, connection.id, declaredEvent, now, now, now)
    .run();
  // A page of changes it read then, through the index's own stage and
  // commit.
  const index = indexOf(connection.id, declaredEvent);
  const at = await index.checkpoint("changes");
  const staged = await index.stage({
    source,
    stream: "changes",
    from: at.checkpoint,
    after: at.after,
    records: [{ id: "7", hash: "a".repeat(64) }],
    deleted: [],
    checkpoint: "its checkpoint",
    hasMore: false,
    leaseEnds: now,
    readAt: now,
    whole: true,
  });
  if (staged.outcome !== "staged") {
    throw new Error(`Not staged: ${staged.outcome}`);
  }
  await index.commit(staged.pageId);
  const before = await heldIn(connection.id, declaredEvent);
  await end(connection);
  const sources = await sourceIdsOf(connection.id);
  return {
    before,
    held: await heldIn(connection.id, declaredEvent),
    listed: sources.includes(source),
  };
};

/** Its index held what the sync wrote; nothing of it is left. */
const redeclaredGone = {
  before: ["checkpoints", "records"],
  held: [],
  listed: false,
};

/** How many bytes `text` takes as UTF-8. */
const utf8Length = (text: string): number =>
  new TextEncoder().encode(text).length;

/**
 * Each record as near 16 KiB of UTF-8 JSON as `fill` allows, the most a
 * record may be.
 */
const fullTitle = (dealId: number, fill: string): string => {
  const record = {
    id: String(dealId),
    title: "",
    status: "open",
    pipeline_id: 1,
    stage_id: null,
    owner_id: null,
    value: null,
    currency: null,
    add_time: null,
    update_time: "2026-12-01T09:00:00Z",
    close_time: null,
    expected_close_date: null,
  };
  return fill.repeat(
    Math.floor((16 * 1024 - JSON.stringify(record).length) / utf8Length(fill))
  );
};

/** `count` events of `connection` in the outbox that core won't take for an hour. */
const fillOutbox = async (connection: string, count: number) => {
  await env.DB.prepare(
    `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
    INSERT INTO connector_events (id, key, connection_id, event, attempts, retry_at, created_at)
    SELECT 'filler-' || i, json_array('filler', i), ?, '{}', 0, ?, ? FROM n`
  )
    .bind(count, connection, Date.now() + 60 * 60_000, Date.now())
    .run();
};

/**
 * The clock an hour past connection `id`'s own time of day, its relist's
 * (`relistDueAt`): a listing that begins there is due again 23 hours on.
 */
const hourPastItsTime = async (id: string): Promise<void> => {
  vi.setSystemTime((await relistDueAt(sourceOf(id), Date.now())) + 3_600_000);
};

/** When connection `id`'s source is due to be listed again, as its index says. */
const relistTime = async (id: string): Promise<number> => {
  const { listedAt } = await indexOf(id).standing();
  return await relistDueAt(sourceOf(id), listedAt);
};

/** What connection `id`'s index says of the relist under way, and of the last listing. */
const relistOf = async (id: string) => {
  const { relist, listedAt, relistAfter } = await indexOf(id).standing();
  return { underWay: relist !== null, listedAt, relistAfter };
};

/** The requests for a listing's page, by ID, that left connect: a relist's too. */
const listingReads = (): string[] =>
  dealRequests().filter((path) => path.includes("sort_by=id"));

/** Those of `reads` that began a listing, naming no page of Pipedrive's. */
const fromTheStart = (reads: readonly string[]): number =>
  reads.filter((path) => !path.includes("cursor=")).length;

/** Pipedrive answering its next request for deals from `before`, a snapshot. */
const fromSnapshot = (before: readonly Deal[]): void => {
  instead = (url) => dealsPage(url.searchParams, before);
};

/**
 * A shared connection whose deals 1 to `count` were listed in full, the
 * listing begun an hour past its time of day, whose changes were read
 * once since: the clock at its relist, which its next read begins.
 */
const listedThenDue = async (count: number) => {
  const connection = await connected();
  await hourPastItsTime(connection.id);
  putEach(1, count);
  const began = Date.now();
  for (let page = 0; page < Math.ceil(count / 100); page += 1) {
    // oxlint-disable-next-line no-await-in-loop -- a page a sync
    await sync([connection.listener]);
    // oxlint-disable-next-line no-await-in-loop -- core takes each in turn
    await delivered();
  }
  const due = await relistTime(connection.id);
  vi.setSystemTime(due - pollIntervalMs);
  await sync([connection.listener]);
  await delivered();
  vi.setSystemTime(due);
  return { ...connection, began, due };
};

/** What `paths` asked Pipedrive for: its changes, a listing's page, or both. */
const kindsOf = (paths: readonly string[]): string[] => [
  ...new Set(
    paths.flatMap((path) => {
      if (path.includes("updated_since")) {
        return ["changes"];
      }
      return path.includes("sort_by=id") ? ["listing"] : [];
    })
  ),
];

/**
 * `polls` syncs, each followed by core's take and a minute: what each read
 * of Pipedrive (`kindsOf`), and what core was told of it (`told`).
 */
const pollsOf = async (listener: EventListener, polls: number) => {
  const taken = [];
  for (let poll = 0; poll < polls; poll += 1) {
    const asked = dealRequests().length;
    // oxlint-disable-next-line no-await-in-loop -- a page a sync
    await sync([listener]);
    const read = kindsOf(dealRequests().slice(asked));
    // oxlint-disable-next-line no-await-in-loop -- core takes each in turn
    taken.push({ read, told: told(await delivered()) });
    later();
  }
  return taken;
};

/**
 * `polls` of connection `id`'s source as `pollsOf` reads them, each once
 * the source is due: a quiet source waits longer between them.
 */
const duePollsOf = async (
  id: string,
  listener: EventListener,
  polls: number
) => {
  const taken = [];
  for (let poll = 0; poll < polls; poll += 1) {
    // oxlint-disable-next-line no-await-in-loop -- once the last was read
    vi.setSystemTime(Math.max(Date.now(), await pollAtOf(id)));
    // oxlint-disable-next-line no-await-in-loop -- a page a sync
    taken.push(...(await pollsOf(listener, 1)));
  }
  return taken;
};

/**
 * Connection `id`'s next poll, once its source is due: what it read of
 * Pipedrive (`kindsOf`) and told core (`sent`), core taking it, and as it
 * left the source: how long it waits, its quiet polls, failures and told
 * mark.
 */
const dueStep = async (id: string, listener: EventListener) => {
  vi.setSystemTime(Math.max(Date.now(), await pollAtOf(id)));
  const asked = dealRequests().length;
  await sync([listener]);
  const read = kindsOf(dealRequests().slice(asked));
  const toCore = told(await delivered());
  const source = await theSource(id);
  return {
    read,
    sent: toCore,
    wait: source.poll_at - Date.now(),
    quiet: source.quiet,
    failures: source.failures,
    told: source.failing_told_at,
  };
};

/** An hour. */
const anHour = 60 * 60_000;

/**
 * `reads` reads of connection `id`'s source that Pipedrive rate limits
 * for an hour, the first now, each later one once the source is due: how
 * each left it (failures, wait), and the hours since the first at which
 * one told its owner.
 */
const limitedReads = async (
  id: string,
  listener: EventListener,
  reads: number
) => {
  const began = Date.now();
  const waits = new Set<string>();
  const toldAt: number[] = [];
  for (let read = 0; read < reads; read += 1) {
    if (read > 0) {
      // oxlint-disable-next-line no-await-in-loop -- once the last was read
      vi.setSystemTime(await pollAtOf(id));
    }
    // oxlint-disable-next-line no-await-in-loop -- the tells before it
    const toldBefore = await failedAudited();
    instead = () =>
      Response.json(
        { error: "Too many requests" },
        { status: 429, headers: { "retry-after": "3600" } }
      );
    // oxlint-disable-next-line no-await-in-loop -- one limit a sync
    await sync([listener]);
    // oxlint-disable-next-line no-await-in-loop -- the source as it waits
    const waiting = await theSource(id);
    waits.add(JSON.stringify([waiting.failures, waiting.poll_at - Date.now()]));
    // oxlint-disable-next-line no-await-in-loop -- the tells after it
    const toldAfter = await failedAudited();
    if (toldAfter.length > toldBefore.length) {
      toldAt.push((Date.now() - began) / anHour);
    }
  }
  return { waits, toldAt };
};

/**
 * A poll of a relist under way, of a source that backed off to its sixth
 * quiet poll and doesn't fail, as `dueStep` sees it: what it read and
 * told core, and how long the source then waits.
 */
const relistPoll = (
  wait: number,
  read: string[],
  toCore: { records: string[]; deleted: string[] }[] = []
) => ({
  read,
  sent: toCore,
  wait,
  quiet: 6,
  failures: 0,
  told: null,
});

/**
 * A shared connection whose deals 1 to `count` were listed in full, the
 * listing begun an hour past its time of day, then polled quietly, each
 * poll once due, until its quiet wait reached its longest, and once more
 * ten minutes before its relist is due: the clock when that poll has it
 * due again, which its wait would pass (`capped`, 0 when it waits no
 * longer than to the relist).
 */
const quietToItsRelist = async (count: number) => {
  const connection = await connected();
  const { id, listener } = connection;
  await hourPastItsTime(id);
  putEach(1, count);
  for (let page = 0; page < Math.ceil(count / 100); page += 1) {
    // oxlint-disable-next-line no-await-in-loop -- a page a sync
    await sync([listener]);
    // oxlint-disable-next-line no-await-in-loop -- core takes each in turn
    await delivered();
  }
  const backedOff = await duePollsOf(id, listener, 5);
  const due = await relistTime(id);
  vi.setSystemTime(due - 10 * 60_000);
  const [before] = await pollsOf(listener, 1);
  const pollAt = await pollAtOf(id);
  vi.setSystemTime(pollAt);
  return { ...connection, due, backedOff, before, capped: pollAt - due };
};

/** A poll that read `read` and told core nothing. */
const quiet = (...read: string[]) => ({ read, told: [] });

/**
 * The polls of connection `id`'s next relist: one of its changes a minute
 * before it is due, then `polls` from when it is.
 */
const nextRelist = async (
  id: string,
  listener: EventListener,
  polls: number
) => {
  const due = await relistTime(id);
  vi.setSystemTime(due - pollIntervalMs);
  const before = await pollsOf(listener, 1);
  vi.setSystemTime(due);
  return [...before, ...(await pollsOf(listener, polls))];
};

describe("a sync connect reads where a listener names it", () => {
  beforeEach(async () => {
    deals = [];
    instead = undefined;
    hidden = false;
    cycling = false;
    sameAccount = false;
    expiredBefore = null;
    brokenCursor = null;
    listingDown = false;
    changesDown = false;
    google = googleEventsFake();
    clock = clockStart;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-02T09:00:00Z"));
    await env.DB.batch([
      env.DB.prepare("DELETE FROM event_sources"),
      env.DB.prepare("DELETE FROM connector_events"),
    ]);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("lists Pipedrive's deals from the start to the end, one records.changed a page, then reads their changes", async () => {
    const { id, listener } = await connected();
    putEach(1, 250);
    const pages = [];
    for (let page = 0; page < 3; page += 1) {
      // oxlint-disable-next-line no-await-in-loop -- a page a sync, each taken before the next
      await sync([listener]);
      // oxlint-disable-next-line no-await-in-loop -- core takes each in turn
      pages.push(await delivered());
    }
    const afterListing = await theSource(id);
    later();
    put(120, { title: "Renewal" });
    put(3, { status: "deleted", is_deleted: true });
    await sync([listener]);
    const changes = await delivered();
    const events = [...pages.flat(), ...changes];

    expect({
      told: [...pages, changes].map(told),
      sequences: events.map(({ payload }) => payload.sequence),
      parts: events.map(({ payload }) => [payload.part, payload.parts]),
      lostAt: afterListing.lost_at,
      audited: await audited(),
    }).toStrictEqual({
      told: [
        [{ records: ids(1, 100), deleted: [] }],
        [{ records: ids(101, 200), deleted: [] }],
        [{ records: ids(201, 250), deleted: [] }],
        // Deal 250, read again from when the listing began, unchanged.
        [{ records: ["120"], deleted: ["3"] }],
      ],
      sequences: [1, 2, 3, 4],
      parts: [
        [1, 1],
        [1, 1],
        [1, 1],
        [1, 1],
      ],
      lostAt: null,
      audited: [
        [
          "connection.events.read",
          { consumer: "workflows", type, count: 100, deleted: 0 },
        ],
        [
          "connection.events.read",
          { consumer: "workflows", type, count: 100, deleted: 0 },
        ],
        [
          "connection.events.read",
          { consumer: "workflows", type, count: 50, deleted: 0 },
        ],
        [
          "connection.events.read",
          { consumer: "workflows", type, count: 1, deleted: 1 },
        ],
      ],
    });
    const [first] = events;
    expect(first).toMatchObject({
      connection: id,
      owner: null,
      action: "deals.list",
      type,
    });
    expect(first).not.toHaveProperty("resource");
    expect(first?.payload.records[0]).toStrictEqual({
      id: "1",
      title: "Deal 1",
      status: "open",
      pipeline_id: 1,
      stage_id: null,
      owner_id: null,
      value: null,
      currency: null,
      add_time: null,
      update_time: "2026-12-01T09:00:01Z",
      close_time: null,
      expected_close_date: null,
    });
  });

  it("sends a record that hasn't changed once only", async () => {
    const { listener } = await connected();
    putEach(1, 3);
    const deliveries = [];
    for (const change of [undefined, undefined, undefined, 2]) {
      if (change !== undefined) {
        put(change, { status: "won" });
      }
      // oxlint-disable-next-line no-await-in-loop -- a page a sync
      await sync([listener]);
      // oxlint-disable-next-line no-await-in-loop -- core takes each in turn
      deliveries.push(told(await delivered()));
      later(quietMaxWait);
    }
    expect(deliveries).toStrictEqual([
      [{ records: ids(1, 3), deleted: [] }],
      // Deal 3, updated last, read again from when the listing began.
      [],
      // The time read last, read again.
      [],
      [{ records: ["2"], deleted: [] }],
    ]);
  });

  it("sends nothing for a page that failed, and reads it again", async () => {
    const { id, listener } = await connected();
    putEach(1, 150);
    await sync([listener]);
    const first = told(await delivered());
    instead = () => Response.json({ error: "Broken" }, { status: 500 });
    await sync([listener]);
    const failed = {
      told: told(await delivered()),
      source: await theSource(id),
    };
    later();
    await sync([listener]);
    expect({
      first,
      failed: { told: failed.told, failures: failed.source.failures },
      again: told(await delivered()),
    }).toStrictEqual({
      first: [{ records: ids(1, 100), deleted: [] }],
      failed: { told: [], failures: 1 },
      again: [{ records: ids(101, 150), deleted: [] }],
    });
  });

  it("fails a page Pipedrive answers 410 for, which its sync doesn't take for a restart, and reads it again from the same checkpoint", async () => {
    const { id, listener } = await connected();
    putEach(1, 150);
    await sync([listener]);
    const first = told(await delivered());
    instead = () => new Response(null, { status: 410 });
    await sync([listener]);
    const failed = {
      told: told(await delivered()),
      source: await theSource(id),
    };
    later();
    await sync([listener]);
    expect({
      first,
      failed: {
        told: failed.told,
        failures: failed.source.failures,
        lostAt: failed.source.lost_at,
      },
      again: told(await delivered()),
    }).toStrictEqual({
      first: [{ records: ids(1, 100), deleted: [] }],
      // Failed, not started over: nothing lost, no listing from the start.
      failed: { told: [], failures: 1, lostAt: null },
      again: [{ records: ids(101, 150), deleted: [] }],
    });
  });

  it("reads a source's next page only once core took the one before", async () => {
    const { listener } = await connected();
    putEach(1, 250);
    await sync([listener]);
    const read = dealRequests().length;
    await sync([listener]);
    later();
    await sync([listener]);
    const waiting = dealRequests().length - read;
    const firstTake = told(await delivered());
    await sync([listener]);
    expect({
      waiting,
      firstTake,
      next: told(await delivered()),
    }).toStrictEqual({
      waiting: 0,
      firstTake: [{ records: ids(1, 100), deleted: [] }],
      next: [{ records: ids(101, 200), deleted: [] }],
    });
  });

  it("commits a page only once core took every part of it, reading nothing of its source meanwhile", async () => {
    const { id, listener } = await connected();
    for (let dealId = 1; dealId <= 100; dealId += 1) {
      put(dealId, { title: fullTitle(dealId, "x") });
    }
    await sync([listener]);
    const taken = await exports.default.takeConnectorEvents();
    const [first = "", ...rest] = taken.map((event) => event.id);
    await exports.default.ackConnectorEvents({
      done: [first],
      failed: [],
      triggered: [],
      expired: [],
      rejected: [],
    });
    const partly = await indexOf(id).checkpoint("changes");
    const read = dealRequests().length;
    later();
    await sync([listener]);
    const meanwhile = dealRequests().length - read;
    await exports.default.ackConnectorEvents({
      done: rest,
      failed: [],
      triggered: [],
      expired: [],
      rejected: [],
    });
    const whole = await indexOf(id).checkpoint("changes");
    put(7, { status: "won" });
    later();
    await sync([listener]);
    expect({
      parts: rest.length > 0,
      partly: partly.checkpoint,
      meanwhile,
      whole: whole.checkpoint !== null,
      next: told(await delivered()),
    }).toStrictEqual({
      parts: true,
      // The listing isn't finished until core took its last part.
      partly: null,
      meanwhile: 0,
      whole: true,
      next: [{ records: ["7"], deleted: [] }],
    });
  });

  it("commits a page once core started its triggers and put off its routing, then drops a put-off event alone, never reading its page again", async () => {
    const { id, listener } = await connected();
    for (let dealId = 1; dealId <= 100; dealId += 1) {
      put(dealId, { title: fullTitle(dealId, "x") });
    }
    await sync([listener]);
    const taken = await exports.default.takeConnectorEvents();
    const [first = "", ...rest] = taken.map((event) => event.id);
    await exports.default.ackConnectorEvents({
      done: [first],
      failed: [],
      triggered: rest,
      expired: [],
      rejected: [],
    });
    const committed = await indexOf(id).checkpoint("changes");
    const putOff = await exports.default.takeConnectorEvents();
    // A day on, core drops them: they go, and their page stays committed.
    await exports.default.ackConnectorEvents({
      done: [],
      failed: [],
      triggered: [],
      expired: rest,
      rejected: [],
    });
    put(7, { status: "won" });
    later();
    await sync([listener]);
    const events = await audit.events();
    expect({
      parts: rest.length > 0,
      committed: committed.checkpoint !== null,
      putOff: putOff
        .map((event) => ({ id: event.id, triggered: event.triggered }))
        .toSorted((one, other) => one.id.localeCompare(other.id)),
      next: told(await delivered()),
      dropped: events
        .filter(({ action }) => action === "connection.events.dropped")
        .map(({ detail }) => detail),
    }).toStrictEqual({
      parts: true,
      committed: true,
      putOff: rest
        .map((event) => ({ id: event, triggered: true }))
        .toSorted((one, other) => one.id.localeCompare(other.id)),
      next: [{ records: ["7"], deleted: [] }],
      dropped: [{ reason: "expired", count: rest.length }],
    });
  });

  it("reads a source's next page while events of its last that core put off are still in the outbox", async () => {
    const { listener } = await connected();
    for (let dealId = 1; dealId <= 100; dealId += 1) {
      put(dealId, { title: fullTitle(dealId, "x") });
    }
    await sync([listener]);
    const taken = await exports.default.takeConnectorEvents();
    const [first = "", ...rest] = taken.map((event) => event.id);
    await exports.default.ackConnectorEvents({
      done: [first],
      failed: [],
      triggered: rest,
      expired: [],
      rejected: [],
    });
    put(7, { status: "won" });
    later();
    const read = dealRequests().length;
    await sync([listener]);
    const next = await exports.default.takeConnectorEvents();
    expect({
      parts: rest.length > 0,
      requests: dealRequests().length - read,
      fresh: told(asCoreReads(next.filter(({ triggered }) => !triggered))),
      putOff: next.filter(({ triggered }) => triggered).length,
    }).toStrictEqual({
      parts: true,
      requests: 1,
      fresh: [{ records: ["7"], deleted: [] }],
      putOff: rest.length,
    });
  });

  it("reads a page again whose events core put off before connect committed it, as the same events, and commits it once core takes them", async () => {
    const { id, listener } = await connected();
    putEach(1, 100);
    await sync([listener]);
    const taken = await exports.default.takeConnectorEvents();
    // Connect stops in core's ack once the events are put off, before the
    // index's commit.
    await stoppedBeforeCommit().ackConnectorEvents({
      done: [],
      failed: [],
      triggered: taken.map((event) => event.id),
      expired: [],
      rejected: [],
    });
    const stopped = await indexOf(id).checkpoint("changes");
    // Its put-off events hold nothing back: the page is read again, and
    // core takes it again, its put-off events beside it, its ack
    // committing it.
    later();
    await sync([listener]);
    const retaken = await exports.default.takeConnectorEvents();
    await exports.default.ackConnectorEvents({
      done: retaken.map((event) => event.id),
      failed: [],
      triggered: [],
      expired: [],
      rejected: [],
    });
    const committed = await indexOf(id).checkpoint("changes");
    put(7, { status: "won" });
    later();
    await sync([listener]);
    expect({
      stopped: stopped.checkpoint,
      // The same events, whose triggers core starts once, by their IDs.
      again: asCoreReads(retaken.filter((event) => !event.triggered))
        .map((event) => event.id)
        .toSorted(),
      committed: committed.checkpoint !== null,
      next: told(await delivered()),
    }).toStrictEqual({
      stopped: null,
      again: asCoreReads(taken)
        .map((event) => event.id)
        .toSorted(),
      committed: true,
      next: [{ records: ["7"], deleted: [] }],
    });
  });

  it("moves nothing on a failed delivery, and commits the page once core took it", async () => {
    const { id, listener } = await connected();
    putEach(1, 150);
    await sync([listener]);
    const taken = await exports.default.takeConnectorEvents();
    await exports.default.ackConnectorEvents({
      done: [],
      failed: taken.map((event) => event.id),
      triggered: [],
      expired: [],
      rejected: [],
    });
    const failed = await indexOf(id).checkpoint("listing");
    const read = dealRequests().length;
    later();
    await sync([listener]);
    const meanwhile = dealRequests().length - read;
    const again = await delivered();
    await sync([listener]);
    const next = await delivered();
    expect({
      moved: failed.checkpoint !== null,
      meanwhile,
      told: [asCoreReads(taken), again, next].map(told),
      sequences: [...asCoreReads(taken), ...again, ...next].map(
        ({ payload }) => payload.sequence
      ),
    }).toStrictEqual({
      moved: false,
      meanwhile: 0,
      told: [
        [{ records: ids(1, 100), deleted: [] }],
        [{ records: ids(1, 100), deleted: [] }],
        [{ records: ids(101, 150), deleted: [] }],
      ],
      sequences: [1, 1, 2],
    });
  });

  it("reads a page core never took again, losing nothing, once its delivery failed too often and it was dropped", async () => {
    const { id, listener } = await connected();
    putEach(1, 150);
    await sync([listener]);
    await delivered();
    later();
    await sync([listener]);
    await env.DB.prepare("UPDATE connector_events SET attempts = ?")
      .bind(maxDeliveryAttempts - 1)
      .run();
    const taken = await exports.default.takeConnectorEvents();
    await exports.default.ackConnectorEvents({
      done: [],
      failed: taken.map((event) => event.id),
      triggered: [],
      expired: [],
      rejected: [],
    });
    const changes = await indexOf(id).checkpoint("changes");
    later();
    await sync([listener]);
    const again = await delivered();
    const events = await audit.events();
    expect({
      dropped: told(asCoreReads(taken)),
      finished: changes.checkpoint !== null,
      again: told(again),
      audited: events
        .filter(({ action }) => action === "connection.events.dropped")
        .map(({ detail }) => detail),
    }).toStrictEqual({
      dropped: [{ records: ids(101, 150), deleted: [] }],
      finished: false,
      again: [{ records: ids(101, 150), deleted: [] }],
      audited: [{ type, attempts: maxDeliveryAttempts, count: 1 }],
    });
  });

  it("drops a page whole when core rejects a part of it, committing nothing of it whatever core takes after, and reads it again", async () => {
    const { id, listener } = await connected();
    for (let dealId = 1; dealId <= 100; dealId += 1) {
      put(dealId, { title: fullTitle(dealId, "x") });
    }
    await sync([listener]);
    const taken = await exports.default.takeConnectorEvents();
    const [first = "", second = "", ...rest] = taken.map((event) => event.id);
    await exports.default.ackConnectorEvents({
      done: [first],
      failed: [],
      triggered: [],
      expired: [],
      rejected: [],
    });
    await exports.default.ackConnectorEvents({
      done: [],
      failed: [],
      rejected: [second],
      triggered: [],
      expired: [],
    });
    // The rest of the page, which core was delivering meanwhile.
    await exports.default.ackConnectorEvents({
      done: rest,
      failed: [],
      triggered: [],
      expired: [],
      rejected: [],
    });
    const changes = await indexOf(id).checkpoint("changes");
    later();
    await sync([listener]);
    const again = wholePage(await delivered());
    const events = await audit.events();
    expect({
      finished: changes.checkpoint !== null,
      again: { ...again, numbered: again.numbered.length },
      audited: events
        .filter(({ action }) => action === "connection.events.dropped")
        .map(({ detail }) => detail),
    }).toStrictEqual({
      finished: false,
      again: {
        numbered: taken.length,
        sequences: 1,
        records: ids(1, 100),
        deleted: [],
      },
      audited: [{ type, reason: "invalid", count: taken.length - 1 }],
    });
  });

  it("loses nothing of a page core never took because its connection was disconnected: reconnected, core gets every record", async () => {
    const before = await connected();
    putEach(1, 150);
    await sync([before.listener]);
    await delivered();
    later();
    await sync([before.listener]);
    // Core takes nothing more before the connection is disconnected.
    await exports.default.disconnect({
      person: before.person,
      connectionId: before.id,
    });
    await sync([]);
    const left = await indexOf(before.id).checkpoint("changes");
    const after = await connected();
    const records: unknown[] = [];
    for (let page = 0; page < 3; page += 1) {
      later();
      // oxlint-disable-next-line no-await-in-loop -- a page a sync
      await sync([after.listener]);
      // oxlint-disable-next-line no-await-in-loop -- core takes each in turn
      for (const { records: some } of told(await delivered())) {
        records.push(...some);
      }
    }
    expect({
      left: left.checkpoint,
      records: [...new Set(records)].toSorted(
        (one, other) => Number(one) - Number(other)
      ),
    }).toStrictEqual({
      // The disconnected connection's index stands where core last took
      // its page, its listing unfinished.
      left: null,
      records: ids(1, 150),
    });
  });

  it("commits a page with nothing to tell at once: its source reads on a minute later", async () => {
    const { id, listener } = await connected();
    putEach(1, 3);
    await sync([listener]);
    await delivered();
    later();
    await sync([listener]);
    const source = await theSource(id);
    expect({
      held: await exports.default.takeConnectorEvents(),
      due: source.poll_at - Date.now(),
    }).toStrictEqual({ held: [], due: pollIntervalMs });
  });

  it("reads a page again from where its index stands when the index moved before core's ack, and reads on", async () => {
    const { id, listener } = await connected();
    putEach(1, 150);
    await sync([listener]);
    // Another read's empty listing committed while core holds the page:
    // its commit is refused.
    const index = indexOf(id);
    const at = await index.checkpoint("listing");
    const [source = ""] = await sourceIdsOf(id);
    const staged = await index.stage({
      source,
      stream: "listing",
      from: null,
      after: at.after,
      records: [],
      deleted: [],
      checkpoint: null,
      hasMore: false,
      leaseEnds: Date.now() + leaseOutrun,
      readAt: Date.now(),
      whole: true,
    });
    await index.commit(staged.outcome === "staged" ? staged.pageId : "");
    const refused = await delivered();
    later();
    await sync([listener]);
    const again = await delivered();
    await sync([listener]);
    const next = await delivered();
    later();
    await sync([listener]);
    expect({
      told: [refused, again, next].map(told),
      after: told(await delivered()),
    }).toStrictEqual({
      told: [
        [{ records: ids(1, 100), deleted: [] }],
        [{ records: ids(1, 100), deleted: [] }],
        [{ records: ids(101, 150), deleted: [] }],
      ],
      after: [],
    });
  });

  it("reads a page again, losing nothing, when connect stopped in core's ack after removing its events, before the commit", async () => {
    const { id, listener } = await connected();
    putEach(1, 150);
    await sync([listener]);
    let stops = 1;
    const stopping = steeredIndexes({
      commit: async (own, args) => {
        if (stops > 0) {
          stops -= 1;
          throw new Error("Connect stopped before the commit");
        }
        return await own(...args);
      },
    });
    const stopped = await delivered(stopping);
    const listing = await indexOf(id).checkpoint("listing");
    later();
    await sync([listener]);
    const again = await delivered();
    await sync([listener]);
    const next = await delivered();
    expect({
      moved: listing.checkpoint !== null,
      told: [stopped, again, next].map(told),
      sequences: [...stopped, ...again, ...next].map(
        ({ payload }) => payload.sequence
      ),
    }).toStrictEqual({
      // Nothing committed: the page is read again from the same place.
      moved: false,
      told: [
        [{ records: ids(1, 100), deleted: [] }],
        [{ records: ids(1, 100), deleted: [] }],
        [{ records: ids(101, 150), deleted: [] }],
      ],
      sequences: [1, 2, 3],
    });
  });

  it("lists from the start once more, and gives the source its place back, when connect stopped in core's ack after the commit that finished the listing", async () => {
    const { id, listener } = await connected();
    putEach(1, 3);
    await sync([listener]);
    await delivered();
    await moveTo(id, "changes", "not a checkpoint");
    later();
    // The restart: the source lost its place, and lists from the start.
    await sync([listener]);
    put(2, { status: "won" });
    later();
    await sync([listener]);
    let stops = 1;
    const stopping = steeredIndexes({
      commit: async (own, args) => {
        const answer = await own(...args);
        if (stops > 0) {
          stops -= 1;
          throw new Error("Connect stopped after the commit");
        }
        return answer;
      },
    });
    const listed = told(await delivered(stopping));
    const stopped = await theSource(id);
    const read = dealRequests().length;
    later();
    await sync([listener]);
    const relisted = told(await delivered());
    const after = await theSource(id);
    put(3, { status: "won" });
    later();
    await sync([listener]);
    const next = told(await delivered());
    expect({
      listed,
      lost: stopped.lost_at !== null,
      relisted,
      found: after.lost_at,
      listings: dealRequests()
        .slice(read)
        .filter((path) => path.includes("sort_by=id")).length,
      next,
    }).toStrictEqual({
      listed: [{ records: ["2"], deleted: [] }],
      lost: true,
      // Every deal as the finished listing left it: nothing to tell.
      relisted: [],
      found: null,
      listings: 1,
      next: [{ records: ["3"], deleted: [] }],
    });
  });

  it("commits nothing of a page one of whose parts an overlapping ack drops, whatever the other ack read before", async () => {
    const { id, listener } = await connected();
    for (let dealId = 1; dealId <= 100; dealId += 1) {
      put(dealId, { title: fullTitle(dealId, "x") });
    }
    await sync([listener]);
    const taken = await exports.default.takeConnectorEvents();
    const [first = "", second = "", ...rest] = taken.map((event) => event.id);
    const reached = gate();
    const held = gate();
    // One run of core's pump settles the second part, held once it read
    // the events it settles, before it looks up their sources.
    const settling = connectWith({
      DB: heldDb(/"event_sources"/u, reached, held),
    }).ackConnectorEvents({
      done: [second],
      failed: [],
      triggered: [],
      expired: [],
      rejected: [],
    });
    await reached.passed;
    // Another rejects the first meanwhile.
    await exports.default.ackConnectorEvents({
      done: [],
      failed: [],
      rejected: [first],
      triggered: [],
      expired: [],
    });
    held.open();
    await settling;
    await exports.default.ackConnectorEvents({
      done: rest,
      failed: [],
      triggered: [],
      expired: [],
      rejected: [],
    });
    const changes = await indexOf(id).checkpoint("changes");
    later();
    await sync([listener]);
    const again = wholePage(await delivered());
    expect({
      finished: changes.checkpoint !== null,
      again: again.records,
    }).toStrictEqual({
      finished: false,
      again: ids(1, 100),
    });
  });

  it("commits a page once when two overlapping acks settle its parts, losing nothing", async () => {
    const { id, listener } = await connected();
    for (let dealId = 1; dealId <= 100; dealId += 1) {
      put(dealId, { title: fullTitle(dealId, "x") });
    }
    await sync([listener]);
    const taken = await exports.default.takeConnectorEvents();
    const [first = "", ...rest] = taken.map((event) => event.id);
    const outcomes: unknown[] = [];
    const counting = {
      commit: async (own: IndexMethod, args: unknown[]) => {
        const answer = await own(...args);
        outcomes.push(answer);
        return answer;
      },
    };
    // Each run of core's pump holds before it removes what it settles,
    // having read everything else: both have read before either removes.
    const reachedOne = gate();
    const heldOne = gate();
    const one = steeredIndexes(counting, {
      DB: heldDb("batch", reachedOne, heldOne),
    }).ackConnectorEvents({
      done: [first],
      failed: [],
      triggered: [],
      expired: [],
      rejected: [],
    });
    await reachedOne.passed;
    const reachedOther = gate();
    const heldOther = gate();
    const other = steeredIndexes(counting, {
      DB: heldDb("batch", reachedOther, heldOther),
    }).ackConnectorEvents({
      done: rest,
      failed: [],
      triggered: [],
      expired: [],
      rejected: [],
    });
    await reachedOther.passed;
    heldOne.open();
    await one;
    heldOther.open();
    await other;
    const changes = await indexOf(id).checkpoint("changes");
    put(7, { status: "won" });
    later();
    await sync([listener]);
    expect({
      outcomes,
      finished: changes.checkpoint !== null,
      next: told(await delivered()),
    }).toStrictEqual({
      outcomes: ["finished"],
      finished: true,
      next: [{ records: ["7"], deleted: [] }],
    });
  });

  it("drops only the page it discarded, never a later page of its source that core is still taking", async () => {
    const { id, listener } = await connected();
    for (let dealId = 1; dealId <= 150; dealId += 1) {
      put(dealId, { title: fullTitle(dealId, "x") });
    }
    await sync([listener]);
    const taken = await exports.default.takeConnectorEvents();
    const [first = "", second = "", ...rest] = taken.map((event) => event.id);
    await exports.default.ackConnectorEvents({
      done: [first, ...rest],
      failed: [],
      triggered: [],
      expired: [],
      rejected: [],
    });
    // One run of core's pump rejects the second part, held at the index's
    // discard, having read the outbox.
    const discarding = gate();
    const held = gate();
    const rejecting = steeredIndexes({
      discard: async (own, args) => {
        discarding.open();
        await held.passed;
        return await own(...args);
      },
    }).ackConnectorEvents({
      done: [],
      failed: [],
      rejected: [second],
      triggered: [],
      expired: [],
    });
    await discarding.passed;
    // Another settles it as done meanwhile, which commits the page, and
    // the sync keeps the next.
    await exports.default.ackConnectorEvents({
      done: [second],
      failed: [],
      triggered: [],
      expired: [],
      rejected: [],
    });
    later();
    await sync([listener]);
    const next = await exports.default.takeConnectorEvents();
    const [nextFirst = "", ...nextRest] = next.map((event) => event.id);
    // Core settles the next page's first part, held once it read the
    // outbox, while the rejecting run goes on.
    const reached = gate();
    const settlingHeld = gate();
    const settling = connectWith({
      DB: heldDb("batch", reached, settlingHeld),
    }).ackConnectorEvents({
      done: [nextFirst],
      failed: [],
      triggered: [],
      expired: [],
      rejected: [],
    });
    await reached.passed;
    held.open();
    await rejecting;
    settlingHeld.open();
    await settling;
    const early = await indexOf(id).checkpoint("changes");
    const waiting = await exports.default.takeConnectorEvents();
    await exports.default.ackConnectorEvents({
      done: nextRest,
      failed: [],
      triggered: [],
      expired: [],
      rejected: [],
    });
    const changes = await indexOf(id).checkpoint("changes");
    const events = await audit.events();
    expect({
      early: early.checkpoint !== null,
      waiting: waiting.map((event) => event.id),
      finished: changes.checkpoint !== null,
      records: wholePage(asCoreReads(next)).records,
      dropped: events.filter(
        ({ action }) => action === "connection.events.dropped"
      ),
    }).toStrictEqual({
      early: false,
      waiting: nextRest,
      finished: true,
      records: ids(101, 150),
      dropped: [],
    });
  });

  it("goes on with the rest of core's ack when one source's index can't discard, that source's events waiting as failed ones do", async () => {
    const one = await connected();
    const other = await connected();
    await clearOfRelists(one.id, other.id);
    putEach(1, 3);
    await sync([one.listener, other.listener]);
    const taken = await exports.default.takeConnectorEvents();
    const reads = asCoreReads(taken);
    const of = (connection: string) =>
      taken
        .filter((_, at) => reads[at]?.connection === connection)
        .map((event) => event.id);
    await steeredIndexes({
      discard: () => {
        throw new Error("The index can't be reached");
      },
    }).ackConnectorEvents({
      done: of(one.id),
      failed: [],
      rejected: of(other.id),
      triggered: [],
      expired: [],
    });
    const [committed, kept] = await Promise.all([
      indexOf(one.id).checkpoint("changes"),
      indexOf(other.id).checkpoint("changes"),
    ]);
    const left = await env.DB.prepare(
      "SELECT id, attempts FROM connector_events"
    ).all();
    const events = await audit.events();
    expect({
      committed: committed.checkpoint !== null,
      kept: kept.checkpoint !== null,
      left: left.results,
      takenNow: await exports.default.takeConnectorEvents(),
      dropped: events.filter(
        ({ action }) => action === "connection.events.dropped"
      ),
    }).toStrictEqual({
      committed: true,
      kept: false,
      left: of(other.id).map((event) => ({ id: event, attempts: 1 })),
      // The kept events wait a minute, as a failed one does.
      takenNow: [],
      dropped: [],
    });
  });

  it("sends a page again under the same event IDs, losing nothing, when a sync reads its source while core's ack commits it", async () => {
    const { id, listener } = await connected();
    putEach(1, 150);
    const committing = gate();
    const held = gate();
    const slow = steeredIndexes({
      commit: async (own, args) => {
        committing.open();
        await held.passed;
        return await own(...args);
      },
    });
    await sync([listener]);
    // Core takes the page, and its ack, having removed its events, is
    // held at the commit while another sync comes.
    const acking = delivered(slow);
    await committing.passed;
    later();
    await sync([listener]);
    held.open();
    // The late commit is refused: the sync staged the page again.
    const first = await acking;
    const second = await delivered();
    await sync([listener]);
    const next = told(await delivered());
    later();
    await sync([listener]);
    const changes = await indexOf(id).checkpoint("changes");
    expect({
      told: [told(first), told(second), next],
      // What core's start key is made of: the same, so no trigger starts
      // twice for the page sent again.
      startKeys: startKeysOf(second),
      listed: changes.checkpoint !== null,
      after: told(await delivered()),
    }).toStrictEqual({
      told: [
        [{ records: ids(1, 100), deleted: [] }],
        [{ records: ids(1, 100), deleted: [] }],
        [{ records: ids(101, 150), deleted: [] }],
      ],
      startKeys: startKeysOf(first),
      listed: true,
      after: [],
    });
  });

  it("gives a page read again from the same place, unchanged, the same event IDs, whichever sequence it has", async () => {
    const { listener } = await connected();
    putEach(1, 150);
    await sync([listener]);
    const first = await delivered(stoppedBeforeCommit());
    later();
    await sync([listener]);
    const again = await delivered(stoppedBeforeCommit());
    expect({
      startKeys: startKeysOf(again),
      sequences: again.map(({ payload }) => payload.sequence),
    }).toStrictEqual({
      startKeys: startKeysOf(first),
      sequences: [2],
    });
  });

  it("gives a page read again from the same place other event IDs once a record of it changed", async () => {
    const { listener } = await connected();
    putEach(1, 150);
    await sync([listener]);
    const first = await delivered(stoppedBeforeCommit());
    later();
    await sync([listener]);
    const unchanged = await delivered(stoppedBeforeCommit());
    put(7, { title: "Deal 7, renamed" });
    later();
    await sync([listener]);
    const changed = await delivered(stoppedBeforeCommit());
    expect({
      unchanged: sameKeys(unchanged, first),
      changed: sharedKeys(changed, first),
      told: told(changed),
    }).toStrictEqual({
      unchanged: true,
      changed: [],
      told: [{ records: ids(1, 100), deleted: [] }],
    });
  });

  it("gives a page read again from the same place other event IDs when it leads to another checkpoint", async () => {
    const { listener } = await connected();
    putEach(1, 150);
    await sync([listener]);
    const first = await delivered(stoppedBeforeCommit());
    later();
    await sync([listener]);
    const unchanged = await delivered(stoppedBeforeCommit());
    // The same deals, its cursor written otherwise: the same place in
    // Pipedrive's list, another checkpoint to the index.
    instead = async () => {
      const page = dealsPage(
        new URLSearchParams({ sort_by: "id", limit: "100" })
      );
      const { data } = z
        .object({ data: z.array(z.unknown()) })
        .parse(await page.json());
      return Response.json({
        success: true,
        data,
        additional_data: { next_cursor: btoa("0100") },
      });
    };
    later();
    await sync([listener]);
    const otherCheckpoint = await delivered(stoppedBeforeCommit());
    expect({
      unchanged: sameKeys(unchanged, first),
      otherCheckpoint: sharedKeys(otherCheckpoint, first),
      told: told(otherCheckpoint),
    }).toStrictEqual({
      unchanged: true,
      otherCheckpoint: [],
      told: [{ records: ids(1, 100), deleted: [] }],
    });
  });

  it("gives another source's page of the same records other event IDs", async () => {
    const one = await connected();
    const other = await connected();
    await clearOfRelists(one.id, other.id);
    putEach(1, 3);
    await sync([one.listener, other.listener]);
    const first = await delivered(stoppedBeforeCommit());
    later();
    await sync([one.listener, other.listener]);
    const again = await delivered(stoppedBeforeCommit());
    expect({
      again: [idsOf(again, one.id), idsOf(again, other.id)],
      shared: idsOf(first, one.id).filter((eventId) =>
        idsOf(first, other.id).includes(eventId)
      ),
    }).toStrictEqual({
      again: [idsOf(first, one.id), idsOf(first, other.id)],
      shared: [],
    });
  });

  it("gives every part of a page read again from the same place, unchanged, its same event ID", async () => {
    const { listener } = await connected();
    for (let dealId = 1; dealId <= 100; dealId += 1) {
      put(dealId, { title: fullTitle(dealId, "x") });
    }
    await sync([listener]);
    const first = await delivered(stoppedBeforeCommit());
    later();
    await sync([listener]);
    const again = await delivered(stoppedBeforeCommit());
    expect({
      parts: first.length > 1,
      again: byPart(again),
    }).toStrictEqual({
      parts: true,
      again: byPart(first),
    });
  });

  it("gives a page read again from the same place other event IDs when it differs only in an ID it deletes", async () => {
    const { listener } = await connected();
    putEach(1, 3);
    await sync([listener]);
    await delivered();
    put(1, { title: "Deal 1, renamed" });
    later();
    await sync([listener]);
    const first = await delivered(stoppedBeforeCommit());
    later();
    await sync([listener]);
    const unchanged = await delivered(stoppedBeforeCommit());
    // The same changes, and deal 2 deleted at the time of deal 1's change:
    // the same records, the same checkpoint, one more ID deleted.
    instead = async (url) => {
      const { data, additional_data } = z
        .object({
          data: z.array(z.object({ update_time: z.string() }).loose()),
          additional_data: z.unknown(),
        })
        .parse(await dealsPage(url.searchParams).json());
      const deal = deals.find((each) => each.id === 2);
      return Response.json({
        success: true,
        data: [
          ...data,
          {
            ...deal,
            status: "deleted",
            is_deleted: true,
            update_time: data.at(-1)?.update_time,
          },
        ],
        additional_data,
      });
    };
    later();
    await sync([listener]);
    const deleting = await delivered(stoppedBeforeCommit());
    expect({
      told: [told(first), told(deleting)],
      unchanged: sameKeys(unchanged, first),
      deleting: sharedKeys(deleting, first),
    }).toStrictEqual({
      told: [
        [{ records: ["1"], deleted: [] }],
        [{ records: ["1"], deleted: ["2"] }],
      ],
      unchanged: true,
      deleting: [],
    });
  });

  it("gives a page read again from the same place other event IDs when it differs only in an ID it left out", async () => {
    const { listener } = await connected();
    putEach(1, 3);
    await sync([listener]);
    const first = await delivered(stoppedBeforeCommit());
    later();
    await sync([listener]);
    const unchanged = await delivered(stoppedBeforeCommit());
    // A deal too large to send, updated before the others: the listing's
    // records and checkpoint stay as they were, and it names deal 4 left
    // out.
    const earliest = deals[0]?.update_time ?? "";
    put(4, { title: "x".repeat(17_000) });
    deals = deals.map((deal) =>
      deal.id === 4 ? { ...deal, update_time: earliest } : deal
    );
    later();
    await sync([listener]);
    const leavingOut = await delivered(stoppedBeforeCommit());
    expect({
      told: [told(first), told(leavingOut)],
      unchanged: sameKeys(unchanged, first),
      leavingOut: sharedKeys(leavingOut, first),
    }).toStrictEqual({
      told: [
        [{ records: ids(1, 3), deleted: [] }],
        [{ records: ids(1, 3), deleted: [] }],
      ],
      unchanged: true,
      leavingOut: [],
    });
  });

  it("keeps nothing of a read that outlived its lease before staging, and the newer read's page reaches core once", async () => {
    const { id, listener } = await connected();
    putEach(1, 150);
    await sync([listener]);
    await delivered();
    const staging = gate();
    const stageHeld = gate();
    // The first sync's read of the second page, held before it stages.
    const old = steeredIndexes({
      stage: async (own, args) => {
        staging.open();
        await stageHeld.passed;
        return await own(...args);
      },
    });
    const first = sync([listener], old);
    await staging.passed;
    later(leaseOutrun);
    // The second reads the same page, stages it and keeps its events,
    // which core hasn't taken yet.
    await sync([listener]);
    stageHeld.open();
    await first;
    const taken = told(await delivered());
    const events = await audited();
    const reads = events.filter(
      ([action]) => action === "connection.events.read"
    );
    later();
    await sync([listener]);
    const changes = await indexOf(id).checkpoint("changes");
    const source = await theSource(id);
    const next = told(await delivered());
    expect({
      taken,
      reads: reads.length,
      failures: source.failures,
      listed: changes.checkpoint !== null,
      next,
    }).toStrictEqual({
      taken: [{ records: ids(101, 150), deleted: [] }],
      // The first page's and the second's, each once.
      reads: 2,
      failures: 0,
      listed: true,
      next: [],
    });
  });

  it("keeps nothing of a read that outlived its lease after staging, and the newer read's page reaches core once", async () => {
    const { id, listener } = await connected();
    putEach(1, 150);
    await sync([listener]);
    await delivered();
    const staged = gate();
    const keepHeld = gate();
    // The first sync's read of the second page, held after it staged,
    // before it keeps its events.
    const old = steeredIndexes({
      stage: async (own, args) => {
        const answer = await own(...args);
        staged.open();
        await keepHeld.passed;
        return answer;
      },
    });
    const first = sync([listener], old);
    await staged.passed;
    later(leaseOutrun);
    // The second reads the same page, stages it over the first's, keeps
    // its events and commits it, all before the first goes on.
    await sync([listener]);
    keepHeld.open();
    await first;
    const taken = told(await delivered());
    const events = await audited();
    const reads = events.filter(
      ([action]) => action === "connection.events.read"
    );
    later();
    await sync([listener]);
    const changes = await indexOf(id).checkpoint("changes");
    const next = told(await delivered());
    expect({
      taken,
      reads: reads.length,
      listed: changes.checkpoint !== null,
      next,
    }).toStrictEqual({
      taken: [{ records: ids(101, 150), deleted: [] }],
      // The first page's and the second's, each once.
      reads: 2,
      listed: true,
      next: [],
    });
  });

  it("keeps a page read within its lease, however long it took", async () => {
    const { listener } = await connected();
    putEach(1, 3);
    const staging = gate();
    const held = gate();
    const slow = steeredIndexes({
      stage: async (own, args) => {
        staging.open();
        await held.passed;
        return await own(...args);
      },
    });
    const first = sync([listener], slow);
    await staging.passed;
    // A minute: inside the read's two-minute lease.
    later(60_000);
    held.open();
    await first;
    expect(told(await delivered())).toStrictEqual([
      { records: ids(1, 3), deleted: [] },
    ]);
  });

  it("sends nothing and loses nothing when two syncs read a page with no changes at once, the first outliving its lease", async () => {
    const { listener } = await connected();
    putEach(1, 3);
    await sync([listener]);
    await delivered();
    const committing = gate();
    const held = gate();
    const slow = steeredIndexes({
      commit: async (own, args) => {
        committing.open();
        await held.passed;
        return await own(...args);
      },
    });
    later();
    // The changes since the listing: nothing new, committed at once.
    const first = sync([listener], slow);
    await committing.passed;
    later(leaseOutrun);
    // The second reads the same page from the same place, and commits it.
    await sync([listener]);
    held.open();
    // The first's commit comes too late: its page is no longer staged.
    await first;
    const taken = told(await delivered());
    put(2, { status: "won" });
    later();
    await sync([listener]);
    expect({ taken, next: told(await delivered()) }).toStrictEqual({
      taken: [],
      next: [{ records: ["2"], deleted: [] }],
    });
  });

  it("keeps nothing and moves no index when the source stops being listened for while its page is read", async () => {
    const { id, listener } = await connected();
    putEach(1, 3);
    const dropping = steeredIndexes({
      stage: async (own, args) => {
        const staged = await own(...args);
        // Its listener gone: another sync removed the source meanwhile.
        await env.DB.prepare(
          "DELETE FROM event_sources WHERE connection_id = ?"
        )
          .bind(id)
          .run();
        return staged;
      },
    });
    await sync([listener], dropping);
    const changes = await indexOf(id).checkpoint("changes");
    expect({
      told: told(await delivered()),
      changes: changes.checkpoint,
    }).toStrictEqual({ told: [], changes: null });
  });

  it("keeps nothing and moves no index when the owner's erasure begins after their page was staged", async () => {
    const { id, person, listener } = await connected("personal");
    putEach(1, 3);
    const erasing = steeredIndexes({
      stage: async (own, args) => {
        const staged = await own(...args);
        await env.DB.prepare(
          "INSERT INTO erased_people (user_id, began_at) VALUES (?, ?)"
        )
          .bind(person.userId, Date.now())
          .run();
        return staged;
      },
    });
    await sync([listener], erasing);
    const changes = await indexOf(id).checkpoint("changes");
    expect({
      told: told(await delivered()),
      changes: changes.checkpoint,
    }).toStrictEqual({ told: [], changes: null });
  });

  it("stages nothing of a page whose owner's erasure began while it was read", async () => {
    const { person, listener } = await connected("personal");
    putEach(1, 3);
    instead = async () => {
      await env.DB.prepare(
        "INSERT INTO erased_people (user_id, began_at) VALUES (?, ?)"
      )
        .bind(person.userId, Date.now())
        .run();
      return Response.json({ success: true, data: [] });
    };
    let stages = 0;
    const counting = steeredIndexes({
      stage: async (own, args) => {
        stages += 1;
        return await own(...args);
      },
    });
    await sync([listener], counting);
    expect({ stages, told: told(await delivered()) }).toStrictEqual({
      stages: 0,
      told: [],
    });
  });

  it("erases a source's index and drops its waiting page once its trigger stops listening there, and a place picked again lists from the start, numbered on, under other event IDs", async () => {
    const { id, listener } = await connected();
    putEach(1, 150);
    await sync([listener]);
    const first = await delivered();
    // The listing's second page waits for core as the trigger goes.
    await sync([listener]);
    await sync([]);
    const left = await leftOf(id);
    const recorded = await ended();
    await sync([listener]);
    const again = await delivered();
    expect({
      left,
      recorded,
      told: told(again),
      sequences: again.map(({ payload }) => payload.sequence),
      shared: sharedKeys(again, first),
    }).toStrictEqual({
      left: { held: [], waiting: 0 },
      recorded: [
        [
          "connection.events.stopped",
          { consumer: "workflows", type, dropped: 1 },
        ],
      ],
      // Nothing inherited: the listing starts over, after the pages before.
      told: [{ records: ids(1, 100), deleted: [] }],
      sequences: [3],
      shared: [],
    });
  });

  it("leaves nothing of a source unpicked while its page is read from Pipedrive", async () => {
    await expect(endedWhileRead(unpicked)).resolves.toStrictEqual(nothingLeft);
  });

  it("leaves nothing of a source unpicked once its page was staged, before it was kept", async () => {
    await expect(endedOnceStaged(unpicked)).resolves.toStrictEqual(nothingLeft);
  });

  it("leaves nothing of a source unpicked while its page waits for core, and core's ack after commits nothing", async () => {
    await expect(endedWhileTaken(unpicked)).resolves.toStrictEqual(nothingLeft);
  });

  it("leaves nothing of a source whose connection is disconnected while its page is read from Pipedrive", async () => {
    await expect(endedWhileRead(disconnected)).resolves.toStrictEqual(
      nothingLeft
    );
  });

  it("leaves nothing of a source whose connection is disconnected once its page was staged, before it was kept", async () => {
    await expect(endedOnceStaged(disconnected)).resolves.toStrictEqual(
      nothingLeft
    );
  });

  it("leaves nothing of a source whose connection is disconnected while its page waits for core, and core's ack after commits nothing", async () => {
    await expect(endedWhileTaken(disconnected)).resolves.toStrictEqual(
      nothingLeft
    );
  });

  it("leaves nothing of a source whose owner is erased while its page is read from Pipedrive", async () => {
    await expect(endedWhileRead(erased)).resolves.toStrictEqual(nothingLeft);
  });

  it("leaves nothing of a source whose owner is erased once its page was staged, before it was kept", async () => {
    await expect(endedOnceStaged(erased)).resolves.toStrictEqual(nothingLeft);
  });

  it("leaves nothing of a source whose owner is erased while its page waits for core, and core's ack after commits nothing", async () => {
    await expect(endedWhileTaken(erased)).resolves.toStrictEqual(nothingLeft);
  });

  it("stops nothing and drops nothing of a source whose index can't be erased, and stops it on the next sync, recorded once", async () => {
    const { id, listener } = await midListing();
    await sync([listener]);
    await sync(
      [],
      steeredIndexes({
        erase: () => {
          throw new Error("The index can't be reached");
        },
      })
    );
    const kept = { ...(await listedOf(id)), recorded: await ended() };
    await sync([]);
    expect({
      kept,
      left: await listedOf(id),
      recorded: await ended(),
    }).toStrictEqual({
      kept: {
        held: [
          "checkpoints",
          "listing_checkpoints",
          "records",
          "staged",
          "staged_records",
        ],
        waiting: 1,
        sources: 1,
        recorded: [],
      },
      left: { held: [], waiting: 0, sources: 0 },
      recorded: [
        [
          "connection.events.stopped",
          { consumer: "workflows", type, dropped: 1 },
        ],
      ],
    });
  });

  it("reads nothing of a source in the sync whose stop of it failed at its first step, and stops it on the next sync, recorded once", async () => {
    const { id } = await midListing();
    const before = dealRequests().length;
    // D1 refuses the stop's first write, which moves the source's next
    // read past the lease, so the source is still due as the sync polls.
    const failingStop = new Proxy(env.DB, {
      get: (db, property): unknown => {
        const own: unknown = Reflect.get(db, property, db);
        if (typeof own !== "function") {
          return own;
        }
        return property === "prepare"
          ? (query: string) => {
              if (
                query.startsWith('update "event_sources" set "poll_at" = max(')
              ) {
                throw new Error("D1 refused the write");
              }
              return db.prepare(query);
            }
          : own.bind(db);
      },
    });
    await sync([], connectWith({ DB: failingStop }));
    const { sources } = await listedOf(id);
    const kept = {
      sources,
      read: dealRequests().length - before,
      recorded: await ended(),
    };
    await sync([]);
    const left = await listedOf(id);
    expect({
      kept,
      left: left.sources,
      recorded: await ended(),
    }).toStrictEqual({
      kept: { sources: 1, read: 0, recorded: [] },
      left: 0,
      recorded: [
        [
          "connection.events.stopped",
          { consumer: "workflows", type, dropped: 0 },
        ],
      ],
    });
  });

  it("finishes stopping a source on the next sync when connect stopped after erasing its index, before dropping its page, recorded once", async () => {
    const { id, listener } = await midListing();
    await sync([listener]);
    await sync(
      [],
      steeredIndexes({
        erase: async (own, args) => {
          await own(...args);
          throw new Error("Connect stopped after the erase");
        },
      })
    );
    const kept = { ...(await listedOf(id)), recorded: await ended() };
    await sync([]);
    expect({
      kept,
      left: await listedOf(id),
      recorded: await ended(),
    }).toStrictEqual({
      // The source still listed, for the next sync to stop: its index
      // erased already.
      kept: { held: [], waiting: 1, sources: 1, recorded: [] },
      left: { held: [], waiting: 0, sources: 0 },
      recorded: [
        [
          "connection.events.stopped",
          { consumer: "workflows", type, dropped: 1 },
        ],
      ],
    });
  });

  it("erases the index a source wrote under a sync once its trigger stops listening, after a release declared its name as a plain event", async () => {
    await expect(redeclaredLeft(unpicked)).resolves.toStrictEqual(
      redeclaredGone
    );
  });

  it("erases the index a source wrote under a sync once its connection is disconnected, after a release declared its name as a plain event", async () => {
    await expect(redeclaredLeft(disconnected)).resolves.toStrictEqual(
      redeclaredGone
    );
  });

  it("erases the index a source wrote under a sync with its owner, after a release declared its name as a plain event", async () => {
    await expect(redeclaredLeft(erased)).resolves.toStrictEqual(redeclaredGone);
  });

  it("keeps nothing of a read whose source's stop died after the erase, before removing it", async () => {
    const connection = await midListing();
    const dyingStop = steeredIndexes({
      erase: async (own, args) => {
        await own(...args);
        throw new Error("Connect stopped after the erase");
      },
    });
    const ending = steeredIndexes({
      stage: async (own, args) => {
        const staged = await own(...args);
        await sync([], dyingStop);
        return staged;
      },
    });
    await sync([connection.listener], ending);
    const left = await listedOf(connection.id);
    expect({ ...left, told: told(await delivered()) }).toStrictEqual({
      // The source still listed, for the next sync to stop: the read's
      // lease taken from it, its page kept nowhere.
      held: [],
      waiting: 0,
      sources: 1,
      told: [],
    });
  });

  it("stops a source whose index was erased for it while its trigger still listened, and starts it afresh from the start", async () => {
    const { id, listener } = await connected();
    putEach(1, 150);
    await sync([listener]);
    await delivered();
    const [before = ""] = await sourceIdsOf(id);
    // Erased by a sync that stopped before it removed the source, while
    // another sync still listed it.
    await indexOf(id).erase(before);
    await sync([listener]);
    const stopped = { told: told(await delivered()), recorded: await ended() };
    await sync([listener]);
    const [after] = await sourceIdsOf(id);
    expect({
      stopped,
      fresh: after !== undefined && after !== before,
      told: told(await delivered()),
    }).toStrictEqual({
      stopped: {
        told: [],
        recorded: [
          [
            "connection.events.stopped",
            { consumer: "workflows", type, dropped: 0 },
          ],
        ],
      },
      fresh: true,
      told: [{ records: ids(1, 100), deleted: [] }],
    });
  });

  it("stops a source whose index was erased for it before asking its failing vendor anything, counting no failure", async () => {
    const { id, listener } = await connected();
    putEach(1, 150);
    await sync([listener]);
    await delivered();
    const [before = ""] = await sourceIdsOf(id);
    // Erased by a sync that stopped before it removed the source, while
    // another sync still listed it; Pipedrive failing from then on.
    await indexOf(id).erase(before);
    const asked = dealRequests().length;
    instead = () => Response.json({ error: "Broken" }, { status: 500 });
    later();
    await sync([listener]);
    const events = await audit.events();
    expect({
      asked: dealRequests().slice(asked),
      left: await sourceIdsOf(id),
      recorded: events
        .filter(({ action }) =>
          [
            "connection.events.stopped",
            "connection.events.failed",
            "connection.events.refused",
          ].includes(action)
        )
        .map(({ action, detail }) => [action, detail]),
    }).toStrictEqual({
      asked: [],
      left: [],
      recorded: [
        [
          "connection.events.stopped",
          { consumer: "workflows", type, dropped: 0 },
        ],
      ],
    });
  });

  it("keeps a person's erasure pending, losing nothing, while an index of theirs can't be erased, and completes it on the next try, recorded once", async () => {
    const { id, person, listener } = await midListing();
    await sync([listener]);
    const unreachable = steeredIndexes({
      erase: () => {
        throw new Error("The index can't be reached");
      },
    });
    const first = await unreachable
      .erasePersonal({ ownerUserId: person.userId })
      .then(() => "erased")
      .catch(() => "pending");
    const kept = { ...(await listedOf(id)), recorded: await ended() };
    const next = await exports.default.erasePersonal({
      ownerUserId: person.userId,
    });
    expect({
      first,
      kept,
      next,
      left: await listedOf(id),
      recorded: await ended(),
    }).toStrictEqual({
      first: "pending",
      kept: {
        held: [
          "checkpoints",
          "listing_checkpoints",
          "records",
          "staged",
          "staged_records",
        ],
        waiting: 1,
        sources: 1,
        recorded: [],
      },
      next: { connections: 1 },
      left: { held: [], waiting: 0, sources: 0 },
      recorded: [
        [
          "connection.person_erased",
          { ownerUserId: person.userId, connections: 1, syncIndexes: 1 },
        ],
      ],
    });
  });

  it("waits as Pipedrive asks while it is unavailable, counting no failure, then reads on", async () => {
    const { id, listener } = await connected();
    putEach(1, 3);
    instead = () =>
      Response.json(
        { error: "Down for maintenance" },
        { status: 503, headers: { "retry-after": "120" } }
      );
    await sync([listener]);
    const waiting = await theSource(id);
    const before = told(await delivered());
    later(120_000);
    await sync([listener]);
    expect({
      wait: waiting.poll_at - (Date.now() - 120_000),
      failures: waiting.failures,
      before,
      after: told(await delivered()),
    }).toStrictEqual({
      wait: 120_000,
      failures: 0,
      before: [],
      after: [{ records: ids(1, 3), deleted: [] }],
    });
  });

  it("lists from the start again after a checkpoint of changes the sync can't go on from, then reads on from where that listing ends", async () => {
    const { id, listener } = await connected();
    putEach(1, 3);
    await sync([listener]);
    await delivered();
    await moveTo(id, "changes", "not a checkpoint");
    later();
    await sync([listener]);
    const restarted = await theSource(id);
    later();
    await sync([listener]);
    const relisted = {
      told: told(await delivered()),
      source: await theSource(id),
    };
    put(2, { status: "won" });
    later();
    await sync([listener]);
    // Committed once core took it.
    const after = told(await delivered());
    const changes = await indexOf(id).checkpoint("changes");
    expect({
      restarted: [restarted.failures, restarted.lost_at !== null],
      relisted: [relisted.told, relisted.source.lost_at],
      changes: changes.checkpoint,
      after,
    }).toStrictEqual({
      restarted: [1, true],
      // Every deal as it was: nothing to tell.
      relisted: [[], null],
      changes: JSON.stringify({ since: "2026-12-01T09:00:04Z" }),
      after: [{ records: ["2"], deleted: [] }],
    });
  });

  it("tells once and reads the source only daily when the sync restarts again in a listing begun from a restart", async () => {
    const { id, listener } = await connected();
    putEach(1, 150);
    for (let page = 0; page < 2; page += 1) {
      // oxlint-disable-next-line no-await-in-loop -- a page a sync
      await sync([listener]);
      // oxlint-disable-next-line no-await-in-loop -- core takes each in turn
      await delivered();
    }
    await moveTo(id, "changes", "not a checkpoint");
    later();
    await sync([listener]);
    later();
    // The listing from the start, its first page: every deal as it was.
    await sync([listener]);
    await moveTo(id, "listing", "not a checkpoint either");
    await sync([listener]);
    const failed = await theSource(id);
    const listing = await indexOf(id).checkpoint("listing");
    const failedEvents = await audited();
    expect({
      due: failed.poll_at,
      failures: failed.failures,
      listing: listing.checkpoint,
      audited: failedEvents.filter(
        ([action]) => action === "connection.events.failed"
      ),
    }).toStrictEqual({
      due: Date.now() + day,
      failures: syncFailedLimit,
      // Abandoned: its next read lists from the start.
      listing: null,
      audited: [
        [
          "connection.events.failed",
          { consumer: "workflows", type, failures: 48, failsSource: true },
        ],
      ],
    });
  });

  it("tells once, reading nothing more for a day, then lists once a day, when the sync restarts again on the checkpoint its own listing ends with, every day", async () => {
    const { id, listener } = await connected();
    putEach(1, 3);
    await sync([listener]);
    await delivered();
    expireChanges();
    later();
    // The restart: the source lists from the start.
    await sync([listener]);
    later();
    // The listing, whole in one page, ends at the time it began, which
    // Pipedrive expired already.
    await sync([listener]);
    later();
    await sync([listener]);
    const failed = await theSource(id);
    const failedAt = Date.now();
    const asked = dealRequests().length;
    for (let hour = 0; hour < 2; hour += 1) {
      later(60 * 60_000);
      // oxlint-disable-next-line no-await-in-loop -- a sync an hour
      await sync([listener]);
    }
    const after = await theSource(id);
    const withinTheDay = dealRequests().length - asked;
    const listedBefore = dealRequests().filter(
      (path) => path.includes("sort_by=id") && !path.includes("cursor=")
    ).length;
    // Three days on, a sync an hour, no one signing in: each day's read
    // lists, the listing finishes, and its changes restart again.
    for (let hour = 0; hour < 3 * 24; hour += 1) {
      later(60 * 60_000);
      // oxlint-disable-next-line no-await-in-loop -- a sync an hour
      await sync([listener]);
    }
    const listed =
      dealRequests().filter(
        (path) => path.includes("sort_by=id") && !path.includes("cursor=")
      ).length - listedBefore;
    const failedEvents = await audited();
    expect({
      failed: [failed.failures, failed.poll_at],
      after: [after.failures, after.poll_at],
      withinTheDay,
      listed,
      audited: failedEvents.filter(
        ([action]) => action === "connection.events.failed"
      ),
    }).toStrictEqual({
      failed: [syncFailedLimit, failedAt + day],
      after: [syncFailedLimit, failedAt + day],
      withinTheDay: 0,
      listed: 3,
      // Told once: a listing finishing ends no stretch of failing.
      audited: [
        [
          "connection.events.failed",
          { consumer: "workflows", type, failures: 48, failsSource: true },
        ],
      ],
    });
  });

  it("tells once when a sync that restarted again loses its lease before counting it, and another restarts after it", async () => {
    const { listener } = await connected();
    putEach(1, 3);
    await sync([listener]);
    await delivered();
    expireChanges();
    later();
    await sync([listener]);
    later();
    // The listing ends at the time it began, which Pipedrive expired.
    await sync([listener]);
    later();
    const answered = gate();
    const held = gate();
    // The first sync's read, held once the index answered its restart.
    const slow = steeredIndexes({
      restart: async (own, args) => {
        const answer = await own(...args);
        answered.open();
        await held.passed;
        return answer;
      },
    });
    const first = sync([listener], slow);
    await answered.passed;
    later(leaseOutrun);
    await sync([listener]);
    held.open();
    await first;
    for (let hour = 0; hour < 12; hour += 1) {
      later(60 * 60_000);
      // oxlint-disable-next-line no-await-in-loop -- the listing again
      await sync([listener]);
      later();
      // oxlint-disable-next-line no-await-in-loop -- and the restart again
      await sync([listener]);
    }
    const failedEvents = await audited();
    expect(
      failedEvents.filter(([action]) => action === "connection.events.failed")
    ).toStrictEqual([
      [
        "connection.events.failed",
        { consumer: "workflows", type, failures: 48, failsSource: true },
      ],
    ]);
  });

  it("lists from the start once, failing nothing, when a healthy sync's first restart loses its lease before counting it", async () => {
    const { id, listener } = await connected();
    putEach(1, 3);
    await sync([listener]);
    await delivered();
    expireChanges();
    later();
    const answered = gate();
    const held = gate();
    const slow = steeredIndexes({
      restart: async (own, args) => {
        const answer = await own(...args);
        answered.open();
        await held.passed;
        return answer;
      },
    });
    const first = sync([listener], slow);
    await answered.passed;
    later(leaseOutrun);
    // The second reads the same changes, and restarts.
    await sync([listener]);
    held.open();
    await first;
    const restarted = await theSource(id);
    const asked = dealRequests().length;
    put(2, { status: "won" });
    later();
    // The listing, ending at a time Pipedrive still answers.
    await sync([listener]);
    await delivered();
    later();
    await sync([listener]);
    const after = await theSource(id);
    const failedEvents = await audited();
    expect({
      restarted: [restarted.failures, restarted.lost_at !== null],
      listings: dealRequests()
        .slice(asked)
        .filter((path) => path.includes("sort_by=id")).length,
      after: [after.failures, after.lost_at],
      failedEvents: failedEvents.filter(
        ([action]) => action === "connection.events.failed"
      ),
    }).toStrictEqual({
      restarted: [1, true],
      listings: 1,
      after: [0, null],
      failedEvents: [],
    });
  });

  it("gives up nothing of a newer listing when a read that outlived its lease restarts late", async () => {
    const { id, listener } = await connected();
    putEach(1, 250);
    for (let page = 0; page < 3; page += 1) {
      // oxlint-disable-next-line no-await-in-loop -- a page a sync
      await sync([listener]);
      // oxlint-disable-next-line no-await-in-loop -- core takes each in turn
      await delivered();
    }
    expireChanges();
    later();
    const reached = gate();
    const held = gate();
    // The first sync's read, held just before it tells the index of its restart.
    const slow = steeredIndexes({
      restart: async (own, args) => {
        reached.open();
        await held.passed;
        return await own(...args);
      },
    });
    const first = sync([listener], slow);
    await reached.passed;
    later(leaseOutrun);
    // The second restarts, and lists two pages from the start.
    await sync([listener]);
    later();
    await sync([listener]);
    await delivered();
    await sync([listener]);
    await delivered();
    const listing = await indexOf(id).checkpoint("listing");
    held.open();
    await first;
    const after = await indexOf(id).checkpoint("listing");
    const asked = dealRequests().length;
    await sync([listener]);
    const next = dealRequests().slice(asked);
    const source = await theSource(id);
    const failedEvents = await audited();
    expect({
      kept: after,
      next: next.map((path) => path.includes("cursor=")),
      failures: source.failures,
      failedEvents: failedEvents.filter(
        ([action]) => action === "connection.events.failed"
      ),
    }).toStrictEqual({
      kept: listing,
      // The listing's third page, from where the second sync left it.
      next: [true],
      failures: 0,
      failedEvents: [],
    });
  });

  it("lists from the start again, failing nothing, on a restart after changes were read since the last one", async () => {
    const { listener, id } = await connected();
    putEach(1, 3);
    await sync([listener]);
    await delivered();
    expireChanges();
    later();
    await sync([listener]);
    put(2, { status: "won" });
    later();
    // The listing, ending at a time Pipedrive still answers.
    await sync([listener]);
    await delivered();
    later();
    // A page of changes, read from the listing's checkpoint.
    await sync([listener]);
    await delivered();
    expireChanges();
    later();
    await sync([listener]);
    const restarted = await theSource(id);
    const failedEvents = await audited();
    expect({
      failures: restarted.failures,
      wait: restarted.poll_at - Date.now(),
      lost: restarted.lost_at !== null,
      failedEvents: failedEvents.filter(
        ([action]) => action === "connection.events.failed"
      ),
    }).toStrictEqual({
      failures: 1,
      wait: 60_000,
      lost: true,
      failedEvents: [],
    });
  });

  it("counts failures afresh once a page of changes is kept after a failed listing finishes: two outages each one short of the limit tell nothing, a stray one waits a minute, a refusal is one", async () => {
    const { id, listener } = await connected();
    putEach(1, 250);
    /** `times` reads in a row that Pipedrive answers with `status`. */
    const outage = async (times: number, status = 500) => {
      for (let read = 0; read < times; read += 1) {
        later(60 * 60_000);
        instead = () => Response.json({ error: "Broken" }, { status });
        // oxlint-disable-next-line no-await-in-loop -- one read a sync
        await sync([listener]);
      }
    };
    /** A page read, once the source is due, and taken by core. */
    const page = async () => {
      later(60 * 60_000);
      await sync([listener]);
      await delivered();
    };
    await outage(syncFailedLimit - 1);
    // The listing, its first page to its last, begun just past the
    // source's time of day.
    await hourPastItsTime(id);
    await page();
    const listing = await theSource(id);
    await page();
    await page();
    const finished = await theSource(id);
    // Its first page of changes, which ends the stretch.
    await page();
    // A page of changes that fails.
    later();
    instead = () => Response.json({ error: "Broken" }, { status: 500 });
    await sync([listener]);
    const stray = await theSource(id);
    const strayWait = stray.poll_at - Date.now();
    later();
    await page();
    const before = await relistOf(id);
    await outage(syncFailedLimit - 1);
    await page();
    // The relist came due during the outage, which held it back: it reads
    // now, its three pages each after a page of changes, then a page of
    // changes with nothing more to read.
    const relist = await pollsOf(listener, 6);
    const after = await relistOf(id);
    // Once due: a quiet page has the next wait longer than a minute.
    vi.setSystemTime(await pollAtOf(id));
    instead = () => Response.json({ error: "Refused" }, { status: 403 });
    await sync([listener]);
    const refused = await theSource(id);
    const events = await audited();
    expect({
      relist,
      relisted: after.listedAt !== before.listedAt,
      listing: listing.failures,
      finished: finished.failures,
      stray: [stray.failures, strayWait],
      refused: [refused.failures, refused.poll_at - Date.now()],
      told: events
        .filter(([action]) => action !== "connection.events.read")
        .map(([action]) => action),
    }).toStrictEqual({
      relist: [
        quiet("listing"),
        quiet("changes"),
        quiet("listing"),
        quiet("changes"),
        quiet("listing"),
        quiet("changes"),
      ],
      relisted: true,
      // Still failing through the listing, its last page too.
      listing: syncFailedLimit - 1,
      finished: syncFailedLimit - 1,
      stray: [1, 60_000],
      refused: [1, 60_000],
      told: [],
    });
  });

  it("counts one failure, auditing once, when two syncs fail one source at its limit, the first outliving its lease", async () => {
    const { id, listener } = await connected();
    putEach(1, 3);
    for (let read = 0; read < syncFailedLimit - 1; read += 1) {
      instead = () => Response.json({ error: "Broken" }, { status: 500 });
      // oxlint-disable-next-line no-await-in-loop -- one failure a sync
      await sync([listener]);
      later(60 * 60_000);
    }
    const reading = gate();
    const held = gate();
    // The first sync's read, held before it polls.
    const slow = steeredIndexes({
      standing: async (own, args) => {
        reading.open();
        await held.passed;
        return await own(...args);
      },
    });
    const first = sync([listener], slow);
    await reading.passed;
    later(leaseOutrun);
    instead = () => Response.json({ error: "Broken" }, { status: 500 });
    await sync([listener]);
    const second = await theSource(id);
    const secondAt = Date.now();
    instead = () => Response.json({ error: "Broken" }, { status: 500 });
    held.open();
    await first;
    const after = await theSource(id);
    const events = await audited();
    expect({
      second: [second.failures, second.poll_at],
      after: [after.failures, after.poll_at],
      failed: events.filter(
        ([action]) => action === "connection.events.failed"
      ),
    }).toStrictEqual({
      second: [syncFailedLimit, secondAt + day],
      after: [syncFailedLimit, secondAt + day],
      failed: [
        [
          "connection.events.failed",
          { consumer: "workflows", type, failures: 48 },
        ],
      ],
    });
  });

  it("polls a quiet source after 1, 2, 4, 8 and then every 15 minutes, and a minute after a page with changes", async () => {
    const { id, listener } = await connected();
    // Listed an hour past its time of day: no relist is due in this test.
    await hourPastItsTime(id);
    putEach(1, 3);
    await sync([listener]);
    await delivered();
    /**
     * The source's next poll, as it waits: a second before it is due
     * nothing is asked of Pipedrive, and once it is due one page is. How
     * long it waited.
     */
    const nextPoll = async () => {
      const { poll_at: due } = await theSource(id);
      const waited = due - Date.now();
      const asked = dealRequests().length;
      vi.setSystemTime(due - 1000);
      await sync([listener]);
      const early = dealRequests().length - asked;
      vi.setSystemTime(due);
      await sync([listener]);
      return { waited, early, asked: dealRequests().length - asked };
    };
    const quietPolls = [];
    for (let poll = 0; poll < 7; poll += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one poll after another
      quietPolls.push(await nextPoll());
    }
    put(2, { status: "won" });
    const changed = await nextPoll();
    const told2 = told(await delivered());
    const after = [];
    for (let poll = 0; poll < 2; poll += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one poll after another
      after.push(await nextPoll());
    }
    expect({
      quiet: minutes(quietPolls),
      changed: minutes([changed]),
      told: told2,
      after: minutes(after),
      early: [...quietPolls, changed, ...after].map(({ early }) => early),
      asked: [...quietPolls, changed, ...after].map(({ asked }) => asked),
    }).toStrictEqual({
      // After the listing's page with changes, a minute; then each quiet
      // poll waits longer.
      quiet: [1, 1, 2, 4, 8, 15, 15],
      changed: [15],
      told: [{ records: ["2"], deleted: [] }],
      // A page with changes has the source read again in a minute, and
      // quiet polls back off from there anew.
      after: [1, 1],
      early: Array.from({ length: 10 }, () => 0),
      asked: Array.from({ length: 10 }, () => 1),
    });
  });

  it("tells its owner once at a source's 48th failure in a row, then reads it only daily, telling nothing more, until a page of its changes is kept, and tells a second stretch again", async () => {
    const { id, listener } = await connected();
    putEach(1, 3);
    /** A read Pipedrive fails, then the wait out to the next. */
    const failing = async () => {
      instead = () => Response.json({ error: "Broken" }, { status: 500 });
      await sync([listener]);
      later(60 * 60_000);
    };
    for (let read = 1; read < syncFailedLimit; read += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one failure a sync
      await failing();
    }
    const beforeLast = { source: await theSource(id), told: await audited() };
    instead = () => Response.json({ error: "Broken" }, { status: 500 });
    await sync([listener]);
    const failedAt = Date.now();
    const failed = await theSource(id);
    const asked = dealRequests().length;
    // A sync an hour, up to a second short of a day: nothing is read.
    for (let hour = 1; hour < 24; hour += 1) {
      vi.setSystemTime(failedAt + hour * 60 * 60_000);
      // oxlint-disable-next-line no-await-in-loop -- a sync an hour
      await sync([listener]);
    }
    vi.setSystemTime(failedAt + day - 1000);
    await sync([listener]);
    const withinTheDay = dealRequests().length - asked;
    // A day on, read again, and failing still.
    vi.setSystemTime(failedAt + day);
    instead = () => Response.json({ error: "Broken" }, { status: 500 });
    await sync([listener]);
    const again = await theSource(id);
    // A day on again, Pipedrive answers.
    vi.setSystemTime(failedAt + 2 * day);
    await sync([listener]);
    const read = told(await delivered());
    const listed = await theSource(id);
    // The listing finished, core took its page: its changes a minute on.
    later();
    await sync([listener]);
    const kept = await theSource(id);
    const told2 = await env.DB.prepare(
      "SELECT failing_told_at FROM event_sources WHERE connection_id = ?"
    )
      .bind(id)
      .first("failing_told_at");
    const toldOnce = await failedAudited();
    // Then Pipedrive fails it again, as long, from its next read a minute
    // on: another stretch.
    later();
    for (let failure = 0; failure < syncFailedLimit; failure += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one failure a sync
      await failing();
    }
    expect({
      beforeLast: [beforeLast.source.failures, beforeLast.told],
      failed: [failed.failures, failed.poll_at],
      withinTheDay,
      again: [again.failures, again.poll_at],
      read,
      listed: listed.failures,
      kept: [kept.failures, told2],
      told: toldOnce,
      second: await failedAudited(),
    }).toStrictEqual({
      // The 47th failure tells nothing.
      beforeLast: [47, []],
      failed: [syncFailedLimit, failedAt + day],
      withinTheDay: 0,
      again: [syncFailedLimit + 1, failedAt + 2 * day],
      read: [{ records: ids(1, 3), deleted: [] }],
      // A listing ends no stretch; its first page of changes does: its
      // next failure counts from one, and a later stretch is told again.
      listed: syncFailedLimit + 1,
      kept: [0, null],
      told: [
        [
          "connection.events.failed",
          { consumer: "workflows", type, failures: 48 },
        ],
      ],
      second: [
        [
          "connection.events.failed",
          { consumer: "workflows", type, failures: 48 },
        ],
        [
          "connection.events.failed",
          { consumer: "workflows", type, failures: 48 },
        ],
      ],
    });
  });

  it("ends no stretch of failing with a page of changes whose commit failed, telling nothing again, and counts on from the limit", async () => {
    const { id, listener } = await connected();
    putEach(1, 3);
    await sync([listener]);
    await delivered();
    for (let read = 0; read < syncFailedLimit; read += 1) {
      later(60 * 60_000);
      instead = () => Response.json({ error: "Broken" }, { status: 500 });
      // oxlint-disable-next-line no-await-in-loop -- one failure a sync
      await sync([listener]);
    }
    // Its daily read: Pipedrive answers a page of changes with nothing
    // new, and its commit fails.
    const { poll_at: due } = await theSource(id);
    vi.setSystemTime(due);
    const failing = steeredIndexes({
      commit: () => {
        throw new Error("The index couldn't commit");
      },
    });
    await sync([listener], failing);
    const after = await theSource(id);
    expect({
      after: after.failures,
      told: await failedAudited(),
    }).toStrictEqual({
      after: syncFailedLimit + 1,
      told: [
        [
          "connection.events.failed",
          { consumer: "workflows", type, failures: 48 },
        ],
      ],
    });
  });

  it("counts nothing against a key replaced while a read with the old one was out, the source failing, and reads it at once", async () => {
    const { id, person, listener } = await connected();
    putEach(1, 3);
    for (let read = 1; read < syncFailedLimit; read += 1) {
      instead = () => Response.json({ error: "Broken" }, { status: 500 });
      // oxlint-disable-next-line no-await-in-loop -- one failure a sync
      await sync([listener]);
      later(60 * 60_000);
    }
    let signedInAt = 0;
    // The read with the old key: while Pipedrive answers it, the key is
    // replaced, and then it fails.
    instead = async () => {
      later();
      sameAccount = true;
      await exports.default.connectWithKey({
        classes: classesNow.classes,
        person,
        provider: "sample-pipedrive",
        scope: "shared",
        key: "a-pipedrive-key-again",
      });
      signedInAt = Date.now();
      return Response.json({ error: "Broken" }, { status: 500 });
    };
    await sync([listener]);
    const after = await theSource(id);
    await sync([listener]);
    const events = await audit.events();
    expect({
      after: [after.failures, after.poll_at],
      read: told(await delivered()),
      failed: await failedAudited(),
      reconnected: events.filter(
        ({ action }) => action === "connection.reconnected"
      ).length,
    }).toStrictEqual({
      // Its failures forgotten, due as the key was replaced: the read
      // with the old key, its lease gone, counted nothing.
      after: [0, signedInAt],
      read: [{ records: ids(1, 3), deleted: [] }],
      failed: [],
      reconnected: 1,
    });
  });

  it("tells again, once, and reads only daily, when a source failed by restarting again restarts again once signed in to again, its listing finished", async () => {
    const { id, person, listener } = await connected();
    putEach(1, 3);
    await sync([listener]);
    await delivered();
    expireChanges();
    later();
    // The restart: the source lists from the start.
    await sync([listener]);
    later();
    // The listing ends at the time it began, which Pipedrive expired.
    await sync([listener]);
    later();
    // The restart again: the source fails.
    await sync([listener]);
    sameAccount = true;
    await exports.default.connectWithKey({
      classes: classesNow.classes,
      person,
      provider: "sample-pipedrive",
      scope: "shared",
      key: "a-pipedrive-key-again",
    });
    const resumed = await theSource(id);
    // Signed in again: it lists from the start, and the listing finishes.
    await sync([listener]);
    const listed = await theSource(id);
    // Its changes, from where the listing ended, which Pipedrive expired.
    await sync([listener]);
    const failedAt = Date.now();
    const failed = await theSource(id);
    const asked = dealRequests().length;
    for (let hour = 0; hour < 12; hour += 1) {
      later(60 * 60_000);
      // oxlint-disable-next-line no-await-in-loop -- a sync an hour
      await sync([listener]);
    }
    expect({
      resumed: resumed.failures,
      listed: [listed.failures, listed.lost_at],
      failed: [failed.failures, failed.poll_at],
      asked: dealRequests().length - asked,
      told: await failedAudited(),
    }).toStrictEqual({
      resumed: 0,
      listed: [0, null],
      failed: [syncFailedLimit, failedAt + day],
      // Not listed again hourly: read only daily.
      asked: 0,
      // One notice each stretch: before the sign-in, and after it.
      told: [
        [
          "connection.events.failed",
          { consumer: "workflows", type, failures: 48, failsSource: true },
        ],
        [
          "connection.events.failed",
          { consumer: "workflows", type, failures: 48, failsSource: true },
        ],
      ],
    });
  });

  it("tells of a source Pipedrive refused 48 times in a row as refused, and reads it only daily", async () => {
    const { id, listener } = await connected();
    putEach(1, 3);
    for (let read = 0; read < syncFailedLimit; read += 1) {
      later(60 * 60_000);
      instead = () => Response.json({ error: "Refused" }, { status: 403 });
      // oxlint-disable-next-line no-await-in-loop -- one refusal a sync
      await sync([listener]);
    }
    const refused = await theSource(id);
    expect({
      refused: [refused.failures, refused.poll_at],
      told: await failedAudited(),
    }).toStrictEqual({
      refused: [syncFailedLimit, Date.now() + day],
      told: [
        [
          "connection.events.refused",
          { consumer: "workflows", type, failures: 48, status: 403 },
        ],
      ],
    });
  });

  it("keeps a source read only daily to its day when Pipedrive rate limits its daily read for less, counting no failure", async () => {
    const { id, listener } = await connected();
    putEach(1, 3);
    for (let read = 0; read < syncFailedLimit; read += 1) {
      later(60 * 60_000);
      instead = () => Response.json({ error: "Broken" }, { status: 500 });
      // oxlint-disable-next-line no-await-in-loop -- one failure a sync
      await sync([listener]);
    }
    const { poll_at: due } = await theSource(id);
    vi.setSystemTime(due);
    instead = () =>
      Response.json(
        { error: "Too many requests" },
        { status: 429, headers: { "retry-after": "300" } }
      );
    await sync([listener]);
    const limited = await theSource(id);
    expect([limited.failures, limited.poll_at]).toStrictEqual([
      syncFailedLimit,
      due + day,
    ]);
  });

  it("counts no failure while Pipedrive's rate limit holds, waiting as it asks, and tells its owner once when it has held for more than a day, until a read is kept", async () => {
    const { id, listener } = await connected();
    putEach(1, 3);
    // Every hour for 30 hours: a day exactly tells nothing yet.
    const first = await limitedReads(id, listener, 30);
    // Pipedrive answers: the listing is kept, then a page of its changes.
    vi.setSystemTime(await pollAtOf(id));
    await sync([listener]);
    const after = told(await delivered());
    later();
    await sync([listener]);
    const kept = await theSource(id);
    // Limited again once it is due: a fresh stretch, told again a day on.
    vi.setSystemTime(await pollAtOf(id));
    const second = await limitedReads(id, listener, 30);
    const once = {
      waits: new Set([JSON.stringify([0, anHour])]),
      toldAt: [25],
    };
    const tell = [
      "connection.events.failed",
      {
        type,
        consumer: "workflows",
        failures: 0,
        status: 429,
        rateLimited: true,
      },
    ];
    expect({
      first,
      after,
      kept: [kept.failures, kept.failing_told_at],
      second,
      told: await failedAudited(),
    }).toStrictEqual({
      first: once,
      after: [{ records: ids(1, 3), deleted: [] }],
      kept: [0, null],
      second: once,
      told: [tell, tell],
    });
  });

  it("starts a rate limit's day over when the key is replaced, telling nothing, and still waits as Pipedrive asked", async () => {
    const { id, person, listener } = await connected();
    putEach(1, 3);
    // Limited every hour for 20 hours, then the key replaced.
    const before = await limitedReads(id, listener, 21);
    const { poll_at: due } = await theSource(id);
    later();
    sameAccount = true;
    await exports.default.connectWithKey({
      classes: classesNow.classes,
      person,
      provider: "sample-pipedrive",
      scope: "shared",
      key: "a-pipedrive-key-again",
    });
    const signedIn = await theSource(id);
    // Limited on, every hour, to 30 hours since the first: a day since
    // the first, but not since the key was replaced.
    vi.setSystemTime(due);
    const after = await limitedReads(id, listener, 10);
    expect({
      before: before.toldAt,
      signedIn: signedIn.poll_at,
      after: after.toldAt,
      told: await failedAudited(),
    }).toStrictEqual({
      before: [],
      signedIn: due,
      after: [],
      told: [],
    });
  });

  it("tells of a rate limit that goes on a day after a key replaced while the read that would have told was out, and not before", async () => {
    const { id, person, listener } = await connected();
    putEach(1, 3);
    // Limited every hour for 24 hours: a day exactly tells nothing.
    const before = await limitedReads(id, listener, 25);
    // The read 25 hours on: while Pipedrive answers it, the key is
    // replaced, and then it is rate limited.
    vi.setSystemTime(await pollAtOf(id));
    instead = async () => {
      sameAccount = true;
      await exports.default.connectWithKey({
        classes: classesNow.classes,
        person,
        provider: "sample-pipedrive",
        scope: "shared",
        key: "a-pipedrive-key-again",
      });
      return Response.json(
        { error: "Too many requests" },
        { status: 429, headers: { "retry-after": "3600" } }
      );
    };
    await sync([listener]);
    const signedInAt = Date.now();
    const signedIn = await theSource(id);
    // Limited on, every hour, for 30 hours more.
    vi.setSystemTime(await pollAtOf(id));
    const after = await limitedReads(id, listener, 30);
    const tells = await failedAudited();
    expect({
      before: before.toldAt,
      signedIn: [signedIn.failing_told_at, signedIn.poll_at - signedInAt],
      after: after.toldAt,
      told: tells.length,
    }).toStrictEqual({
      before: [],
      // Told nothing, and marked told of nothing: the read's day began
      // with the key.
      signedIn: [null, anHour],
      // A day and an hour after the key was replaced.
      after: [24],
      told: 1,
    });
  });

  it("keeps the wait Pipedrive asked for when the key is replaced after a rate limit of a day was told, forgetting it was told", async () => {
    const { id, person, listener } = await connected();
    putEach(1, 3);
    const limited = await limitedReads(id, listener, 26);
    const { poll_at: due } = await theSource(id);
    later();
    sameAccount = true;
    await exports.default.connectWithKey({
      classes: classesNow.classes,
      person,
      provider: "sample-pipedrive",
      scope: "shared",
      key: "a-pipedrive-key-again",
    });
    const signedIn = await theSource(id);
    expect({
      told: limited.toldAt,
      signedIn: [signedIn.poll_at, signedIn.failing_told_at],
    }).toStrictEqual({ told: [25], signedIn: [due, null] });
  });

  it("counts no failure while the connection waits to be signed in to again, however long", async () => {
    const { id, listener } = await connected();
    putEach(1, 3);
    await env.DB.prepare(
      "UPDATE connections SET status = 'needs_reauth' WHERE id = ?"
    )
      .bind(id)
      .run();
    for (let read = 0; read < syncFailedLimit + 2; read += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one sync a while
      await sync([listener]);
      later(60 * 60_000);
    }
    const held = await theSource(id);
    expect({
      held: held.failures,
      asked: dealRequests(),
      told: await audited(),
    }).toStrictEqual({ held: 0, asked: [], told: [] });
  });

  it("counts nothing and tells nothing when the read that would fail the 48th time outlived its lease and another read the source well meanwhile", async () => {
    const { id, listener } = await connected();
    putEach(1, 3);
    for (let read = 1; read < syncFailedLimit; read += 1) {
      instead = () => Response.json({ error: "Broken" }, { status: 500 });
      // oxlint-disable-next-line no-await-in-loop -- one failure a sync
      await sync([listener]);
      later(60 * 60_000);
    }
    const reading = gate();
    const held = gate();
    // The first sync's read, held once it took the source, before it polls.
    const slow = steeredIndexes({
      standing: async (own, args) => {
        reading.open();
        await held.passed;
        return await own(...args);
      },
    });
    const first = sync([listener], slow);
    await reading.passed;
    later(leaseOutrun);
    // The second reads the page well, and core takes it.
    await sync([listener]);
    const read = told(await delivered());
    const second = await theSource(id);
    // The first's poll fails once it goes on.
    instead = () => Response.json({ error: "Broken" }, { status: 500 });
    held.open();
    await first;
    const after = await theSource(id);
    expect({
      read,
      second: second.failures,
      after: [after.failures, after.poll_at],
      failed: await failedAudited(),
    }).toStrictEqual({
      read: [{ records: ids(1, 3), deleted: [] }],
      // A listing's page ends no stretch; the first's failure, its lease
      // gone, counts nothing on top of it.
      second: syncFailedLimit - 1,
      after: [syncFailedLimit - 1, second.poll_at],
      failed: [],
    });
  });

  it("fails nothing of a long listing whose pages fail now and then, more often in all than the limit", async () => {
    const { id, listener } = await connected();
    putEach(1, 1200);
    for (let page = 0; page < 11; page += 1) {
      instead = () => Response.json({ error: "Broken" }, { status: 500 });
      // oxlint-disable-next-line no-await-in-loop -- a page that fails
      await sync([listener]);
      later();
      // oxlint-disable-next-line no-await-in-loop -- then reads
      await sync([listener]);
      // oxlint-disable-next-line no-await-in-loop -- core takes each in turn
      await delivered();
    }
    await sync([listener]);
    await delivered();
    const source = await theSource(id);
    const changes = await indexOf(id).checkpoint("changes");
    const failedEvents = await audited();
    expect({
      failures: source.failures,
      listed: changes.checkpoint !== null,
      failedEvents: failedEvents.filter(
        ([action]) => action === "connection.events.failed"
      ),
    }).toStrictEqual({ failures: 0, listed: true, failedEvents: [] });
  });

  it("lists from the start again, failing nothing, when the sync restarts in a listing begun because changes left a record out", async () => {
    const { id, listener } = await connected();
    putEach(1, 150);
    for (let page = 0; page < 2; page += 1) {
      // oxlint-disable-next-line no-await-in-loop -- a page a sync
      await sync([listener]);
      // oxlint-disable-next-line no-await-in-loop -- core takes each in turn
      await delivered();
    }
    put(2, { title: "x".repeat(17_000) });
    later();
    // Changes that leave deal 2 out: the source lists again.
    await sync([listener]);
    await delivered();
    later();
    await sync([listener]);
    await delivered();
    await moveTo(id, "listing", "not a checkpoint");
    await sync([listener]);
    const restarted = await theSource(id);
    const listing = await indexOf(id).checkpoint("listing");
    expect({
      failures: restarted.failures,
      wait: restarted.poll_at - Date.now(),
      lost: restarted.lost_at !== null,
      listing: listing.checkpoint,
    }).toStrictEqual({
      failures: 1,
      wait: 60_000,
      lost: true,
      listing: null,
    });
  });

  it("lists from the start again after a page of changes left a record out", async () => {
    const { id, listener } = await connected();
    putEach(1, 3);
    await sync([listener]);
    await delivered();
    put(2, { title: "x".repeat(17_000) });
    later();
    await sync([listener]);
    const leftOut = await theSource(id);
    const listed = dealRequests().length;
    later();
    await sync([listener]);
    expect({
      lostAt: leftOut.lost_at !== null,
      next: dealRequests()
        .slice(listed)
        .some((path) => path.includes("sort_by=id")),
    }).toStrictEqual({ lostAt: true, next: true });
  });

  it("keeps a record a listing left out, never deleting it at the listing's end", async () => {
    const { id, listener } = await connected();
    putEach(1, 3);
    await sync([listener]);
    await delivered();
    put(2, { title: "x".repeat(17_000) });
    later();
    // Changes, then the listing they lead to, each leave deal 2 out.
    await sync([listener]);
    const changes = told(await delivered());
    later();
    await sync([listener]);
    const listing = told(await delivered());
    const source = await theSource(id);
    later();
    // The changes on from the listing: no deletion went before them.
    await sync([listener]);
    expect({
      changes,
      listing,
      lost: source.lost_at,
      next: told(await delivered()),
    }).toStrictEqual({
      changes: [],
      listing: [],
      lost: null,
      next: [],
    });
  });

  it("tells core what a finished listing didn't see, in pages of deletions of their own each committed once core took them, before it reads on", async () => {
    const { id, listener } = await connected();
    putEach(1, 250);
    for (let page = 0; page < 3; page += 1) {
      // oxlint-disable-next-line no-await-in-loop -- a page a sync
      await sync([listener]);
      // oxlint-disable-next-line no-await-in-loop -- core takes each in turn
      await delivered();
    }
    purge(1, 150);
    await moveTo(id, "changes", "not a checkpoint");
    later();
    // The restart: the source lists from the start.
    await sync([listener]);
    later();
    // The listing, whole in one page: every deal left as it was.
    await sync([listener]);
    const listed = told(await delivered());
    const asked = dealRequests().length;
    const deletions = [];
    for (let page = 0; page < 2; page += 1) {
      later();
      // oxlint-disable-next-line no-await-in-loop -- a page a sync
      await sync([listener]);
      // oxlint-disable-next-line no-await-in-loop -- core takes each in turn
      deletions.push(await delivered());
    }
    const duringDeletions = dealRequests().slice(asked);
    put(200, { status: "won" });
    later();
    await sync([listener]);
    const changes = await delivered();
    const events = await audited();
    const sequences = [...deletions.flat(), ...changes].map(
      ({ payload }) => payload.sequence
    );
    // In the order of their IDs as text, as the index hands them out.
    const purged = ids(1, 150).toSorted();
    expect({
      listed,
      told: [...deletions, changes].map(told),
      duringDeletions,
      ordered: sequences.toSorted((x, y) => x - y),
      audited: events.slice(-3),
    }).toStrictEqual({
      listed: [],
      told: [
        [{ records: [], deleted: purged.slice(0, 100) }],
        [{ records: [], deleted: purged.slice(100) }],
        // The changes from when the listing began: deal 200, and deal 250
        // read again, unchanged, so not told.
        [{ records: ["200"], deleted: [] }],
      ],
      // Read from the index alone.
      duringDeletions: [],
      ordered: sequences,
      audited: [
        [
          "connection.events.read",
          { consumer: "workflows", type, count: 0, deleted: 100 },
        ],
        [
          "connection.events.read",
          { consumer: "workflows", type, count: 0, deleted: 50 },
        ],
        [
          "connection.events.read",
          { consumer: "workflows", type, count: 1, deleted: 0 },
        ],
      ],
    });
  });

  it("holds a page of deletions core hasn't settled, and sends it again under the same event IDs, losing nothing, when connect stopped before its commit", async () => {
    const { id, listener } = await connected();
    putEach(1, 3);
    await sync([listener]);
    await delivered();
    purge(2);
    await moveTo(id, "changes", "not a checkpoint");
    later();
    // The restart, then the listing that no longer finds deal 2.
    await sync([listener]);
    later();
    await sync([listener]);
    await delivered();
    later();
    await sync([listener]);
    // Core takes the page of deletions and never answers.
    const unsettled = asCoreReads(await exports.default.takeConnectorEvents());
    const asked = dealRequests().length;
    later(leaseOutrun);
    await sync([listener]);
    const held = await exports.default.takeConnectorEvents();
    const waiting = {
      requests: dealRequests().length - asked,
      outbox: held.length,
    };
    // Core settles it, and connect stops in its ack before the commit.
    const stopped = await delivered(stoppedBeforeCommit());
    later();
    await sync([listener]);
    const again = await delivered();
    put(3, { status: "won" });
    later();
    await sync([listener]);
    const after = await delivered();
    expect({
      told: [unsettled, stopped, again, after].map(told),
      waiting,
      sameIds: sameKeys(again, unsettled),
    }).toStrictEqual({
      told: [
        [{ records: [], deleted: ["2"] }],
        [{ records: [], deleted: ["2"] }],
        // Not committed: the same page again, read from the index.
        [{ records: [], deleted: ["2"] }],
        [{ records: ["3"], deleted: [] }],
      ],
      // Nothing read and nothing more kept while core holds it.
      waiting: { requests: 0, outbox: 1 },
      sameIds: true,
    });
  });

  it("gives up a listing whose source failed too often in a row, deleting nothing, and the next listing deletes only what it didn't see", async () => {
    const { id, listener } = await connected();
    putEach(1, 250);
    await sync([listener]);
    await delivered();
    // Deal 50, which the listing saw, and deal 150, which it never reached.
    purge(50);
    purge(150);
    for (let read = 0; read < 10; read += 1) {
      instead = () => Response.json({ error: "Broken" }, { status: 500 });
      later(60 * 60_000);
      // oxlint-disable-next-line no-await-in-loop -- one failure a sync
      await sync([listener]);
    }
    const failed = await theSource(id);
    const failedWait = failed.poll_at - Date.now();
    const listing = await indexOf(id).checkpoint("listing");
    const asked = dealRequests().length;
    const pages = [];
    for (let page = 0; page < 4; page += 1) {
      later(60 * 60_000);
      // oxlint-disable-next-line no-await-in-loop -- a page a sync
      await sync([listener]);
      // oxlint-disable-next-line no-await-in-loop -- core takes each in turn
      pages.push(...told(await delivered()));
    }
    const events = await audited();
    expect({
      failed: [failed.failures, failedWait],
      listing: listing.checkpoint,
      fromStart: dealRequests()
        .slice(asked)
        .filter((path) => path.includes("sort_by=id"))
        .map((path) => path.includes("cursor=")),
      deleted: pages.flatMap(({ deleted }) => deleted),
      failedEvents: events.filter(
        ([action]) => action === "connection.events.failed"
      ),
    }).toStrictEqual({
      failed: [10, 60 * 60_000],
      // Given up: the source lists from the start.
      listing: null,
      fromStart: [false, true, true],
      deleted: ["50"],
      // Told only at its limit (`syncFailedLimit`).
      failedEvents: [],
    });
  });

  it("tells at once and reads the source only daily when a listing comes back to a checkpoint it already reached, giving the listing up", async () => {
    const { id, listener } = await connected();
    putEach(1, 300);
    cycling = true;
    const pages = [];
    for (let page = 0; page < 3; page += 1) {
      // oxlint-disable-next-line no-await-in-loop -- a page a sync
      await sync([listener]);
      // oxlint-disable-next-line no-await-in-loop -- core takes each in turn
      pages.push(told(await delivered()));
    }
    const failed = await theSource(id);
    const listing = await indexOf(id).checkpoint("listing");
    const failedEvents = await audited();
    expect({
      pages,
      due: failed.poll_at,
      failures: failed.failures,
      listing: listing.checkpoint,
      audited: failedEvents.filter(
        ([action]) => action === "connection.events.failed"
      ),
    }).toStrictEqual({
      pages: [
        [{ records: ids(1, 100), deleted: [] }],
        [{ records: ids(101, 200), deleted: [] }],
        // Its second page again, never told.
        [],
      ],
      due: Date.now() + day,
      failures: syncFailedLimit,
      listing: null,
      audited: [
        [
          "connection.events.failed",
          { consumer: "workflows", type, failures: 48, failsSource: true },
        ],
      ],
    });
  });

  it("finishes a listing that saw nothing while the source had records, deleting nothing and failing nothing, records the gap it may leave, and reads the changes on from it", async () => {
    const { id, listener } = await connected();
    putEach(1, 3);
    await sync([listener]);
    await delivered();
    await moveTo(id, "changes", "not a checkpoint");
    later();
    // The restart: the source lists from the start.
    await sync([listener]);
    hidden = true;
    later();
    await sync([listener]);
    const empty = {
      told: told(await delivered()),
      source: await theSource(id),
      now: Date.now(),
    };
    hidden = false;
    put(2, { status: "won" });
    const listed = dealRequests().length;
    later();
    await sync([listener]);
    const events = await audit.events();
    expect({
      empty: [
        empty.told,
        empty.source.failures,
        empty.source.lost_at,
        empty.source.poll_at - empty.now,
      ],
      next: dealRequests()
        .slice(listed)
        .map((path) => path.includes("updated_since")),
      changes: told(await delivered()),
      audited: events
        .filter(({ action }) =>
          [
            "connection.events.truncated",
            "connection.events.failed",
            "connection.events.refused",
          ].includes(action)
        )
        .map(({ action, target, detail }) => [action, target, detail]),
    }).toStrictEqual({
      // Due at once: a finished listing's changes come next.
      empty: [[], 0, null, 0],
      // Its changes, from the time it began: every deal Pipedrive answers
      // again, deals 1 and 3 unchanged, and no deletion before them.
      next: [true],
      changes: [{ records: ["2"], deleted: [] }],
      // Changes made before it began may never be read: the audit log says
      // so, with the records kept.
      audited: [
        [
          "connection.events.truncated",
          { type: "connection", id },
          { type, consumer: "workflows", emptyListing: true, records: 3 },
        ],
      ],
    });
  });

  it("records an empty listing's gap with the page it keeps, before the commit, so a commit lost after it loses no record", async () => {
    const { id, listener } = await connected();
    putEach(1, 3);
    await sync([listener]);
    await delivered();
    await moveTo(id, "changes", "not a checkpoint");
    later();
    // The restart: the source lists from the start.
    await sync([listener]);
    hidden = true;
    const stopping = steeredIndexes({
      commit: () => {
        throw new Error("Connect stopped before the commit");
      },
    });
    later();
    await sync([listener], stopping);
    const lost = await truncations();
    // Read again, it is kept and committed: at least once.
    later(60 * 60_000);
    await sync([listener]);
    hidden = false;
    put(2, { status: "won" });
    const listed = dealRequests().length;
    later();
    await sync([listener]);
    expect({
      lost,
      next: dealRequests()
        .slice(listed)
        .map((path) => path.includes("updated_since")),
      changes: told(await delivered()),
    }).toStrictEqual({
      lost: [{ type, consumer: "workflows", emptyListing: true, records: 3 }],
      next: [true],
      changes: [{ records: ["2"], deleted: [] }],
    });
  });

  it("tells of a listing whose page always fails at its 48th failure across the listings it gives up, once, and reads it only daily from then on", async () => {
    const { id, listener } = await connected();
    putEach(1, 250);
    brokenCursor = btoa("100");
    const counts: number[] = [];
    for (
      let read = 0;
      (counts.at(-1) ?? 0) < syncFailedLimit && read < 200;
      read += 1
    ) {
      later(60 * 60_000);
      // oxlint-disable-next-line no-await-in-loop -- one read a sync
      await sync([listener]);
      // oxlint-disable-next-line no-await-in-loop -- core takes each in turn
      await delivered();
      // oxlint-disable-next-line no-await-in-loop -- the source as it stands
      const { failures } = await theSource(id);
      counts.push(failures);
    }
    const source = await theSource(id);
    const listing = await indexOf(id).checkpoint("listing");
    expect({
      // From the start: the first, then once each listing given up, at
      // each tenth failure in a row, until the limit.
      fromStart: dealRequests().filter(
        (path) => path.includes("sort_by=id") && !path.includes("cursor=")
      ).length,
      // The first page read again after each listing given up leaves the
      // count as it was: it never falls back once it reached ten.
      fellBack: counts.some(
        (count, at) => count >= 10 && count < (counts[at - 1] ?? 0)
      ),
      failing: [source.failures, source.poll_at],
      listing: listing.checkpoint,
      told: await failedAudited(),
    }).toStrictEqual({
      fromStart: 1 + Math.floor(syncFailedLimit / 10),
      fellBack: false,
      failing: [syncFailedLimit, Date.now() + day],
      // Its daily read goes on from the page that failed.
      listing: JSON.stringify({
        listing: { since: "2026-12-01T09:04:10Z", page: btoa("100") },
      }),
      told: [
        [
          "connection.events.failed",
          { consumer: "workflows", type, failures: 48 },
        ],
      ],
    });
  });

  it("keeps a listing's place through a stray failure in its source's stretch of failing, counting it on, and finishes it, telling nothing short of the limit", async () => {
    const { id, listener } = await connected();
    putEach(1, 250);
    /** One read once the source is due, failing with `status` if given. */
    const read = async (status?: number) => {
      later(60 * 60_000);
      if (status !== undefined) {
        instead = () => Response.json({ error: "Broken" }, { status });
      }
      await sync([listener]);
      await delivered();
    };
    for (let failure = 0; failure < 10; failure += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one read a sync
      await read(500);
    }
    // The listing's first page, then a stray failure of its second.
    await read();
    const reached = await indexOf(id).checkpoint("listing");
    await read(500);
    const stray = await theSource(id);
    const strayWait = stray.poll_at - Date.now();
    const kept = await indexOf(id).checkpoint("listing");
    const asked = dealRequests().length;
    await read();
    await read();
    const listing = await indexOf(id).checkpoint("listing");
    const events = await audited();
    expect({
      stray: [stray.failures, strayWait],
      kept: kept.checkpoint,
      // Read on from its place: neither page from the start.
      fromStart: dealRequests()
        .slice(asked)
        .filter((path) => path.includes("sort_by=id"))
        .map((path) => !path.includes("cursor=")),
      finished: listing.checkpoint,
      failedEvents: events.filter(
        ([action]) => action === "connection.events.failed"
      ),
    }).toStrictEqual({
      // The stretch goes on through the page read again: one more failure
      // of it, waiting the hour, giving nothing up (only each tenth does).
      stray: [11, 60 * 60_000],
      kept: reached.checkpoint,
      fromStart: [false, false],
      finished: null,
      failedEvents: [],
    });
  });

  it("gives up nothing of a listing when a read that outlived its lease fails at what would be its source's limit", async () => {
    const { id, listener } = await connected();
    putEach(1, 350);
    await sync([listener]);
    await delivered();
    for (let read = 0; read < 9; read += 1) {
      instead = () => Response.json({ error: "Broken" }, { status: 500 });
      later(60 * 60_000);
      // oxlint-disable-next-line no-await-in-loop -- one failure a sync
      await sync([listener]);
    }
    const reached = gate();
    const held = gate();
    // The first sync's read, held once it knows where it reads from.
    const slow = steeredIndexes({
      nextDeletions: async (own, args) => {
        reached.open();
        await held.passed;
        return await own(...args);
      },
    });
    later(60 * 60_000);
    const first = sync([listener], slow);
    await reached.passed;
    later(leaseOutrun);
    // The second reads the listing's second page, which core takes.
    await sync([listener]);
    await delivered();
    const listing = await indexOf(id).checkpoint("listing");
    // The first reads that page late, and fails.
    instead = () => Response.json({ error: "Broken" }, { status: 500 });
    held.open();
    await first;
    const source = await theSource(id);
    const events = await audited();
    expect({
      kept: await indexOf(id).checkpoint("listing"),
      failures: source.failures,
      failedEvents: events.filter(
        ([action]) => action === "connection.events.failed"
      ),
    }).toStrictEqual({ kept: listing, failures: 0, failedEvents: [] });
  });

  it("hands core a page well over what one event may carry whole, as parts core takes, each record and ID once and in order", async () => {
    const { listener } = await connected();
    for (let dealId = 1; dealId <= 100; dealId += 1) {
      put(dealId, { title: fullTitle(dealId, "x") });
    }
    await sync([listener]);
    const listing = wholePage(await delivered());
    later();
    for (let dealId = 1; dealId <= 60; dealId += 1) {
      put(dealId, { title: fullTitle(dealId, "y") });
    }
    putEach(61, 100, { status: "deleted", is_deleted: true });
    await sync([listener]);
    const changes = wholePage(await delivered());
    expect({
      listing: {
        ...listing,
        numbered: listing.numbered.length > 1,
      },
      changes: {
        ...changes,
        numbered: changes.numbered.length > 1,
      },
      eachOnce: [listing, changes].every(({ numbered }) =>
        numbered.every((part, at) => part === `${at + 1}/${numbered.length}`)
      ),
    }).toStrictEqual({
      listing: {
        numbered: true,
        sequences: 1,
        records: ids(1, 100),
        deleted: [],
      },
      changes: {
        numbered: true,
        sequences: 1,
        records: ids(1, 60),
        deleted: ids(61, 100),
      },
      eachOnce: true,
    });
  });

  it("parts a page of text beyond ASCII by its UTF-8 bytes, so no part is more than a run's input may hold", async () => {
    const { listener } = await connected();
    // Three bytes of UTF-8 for each character core counts: by characters
    // alone, a part would be some 192 KiB, past a run's 128 KiB of input.
    for (let dealId = 1; dealId <= 50; dealId += 1) {
      put(dealId, { title: fullTitle(dealId, "漢") });
    }
    // Four bytes for each two.
    for (let dealId = 51; dealId <= 100; dealId += 1) {
      put(dealId, { title: fullTitle(dealId, "\u{1F4C8}") });
    }
    await sync([listener]);
    const events = await delivered();
    const json = events
      .map(({ payload }) => payload)
      .toSorted((one, other) => one.part - other.part)
      .map((part) => JSON.stringify(part));
    expect({
      records: wholePage(events).records,
      biggest: Math.max(...json.map(utf8Length)) <= maxEventPayloadLength,
    }).toStrictEqual({ records: ids(1, 100), biggest: true });
  });

  it("goes on reading another person's mail while many small pages wait for core", async () => {
    const mail = await mailConnected();
    const pages = [await connected(), await connected(), await connected()];
    await clearOfRelists(...pages.map(({ id }) => id));
    put(1);
    const listeners = [mail.listener, ...pages.map(({ listener }) => listener)];
    // Each source's one-record page, which core doesn't take, and the
    // Gmail source primed.
    await sync(listeners);
    await fillOutbox(mail.id, 9800);
    google.receive(mail.address, gmailInvoice(1, Date.now()));
    later();
    await sync(listeners);
    const { results } = await env.DB.prepare(
      "SELECT count(*) AS mail FROM connector_events WHERE connection_id = ? AND id NOT LIKE 'filler-%'"
    )
      .bind(mail.id)
      .all<{ mail: number }>();
    expect(results).toStrictEqual([{ mail: 1 }]);
  });

  it("reads mail due behind many syncs, with room for a read but less than many pages", async () => {
    const mail = await mailConnected();
    const pages = await Promise.all(
      Array.from({ length: 25 }, async () => await connected())
    );
    await clearOfRelists(...pages.map(({ id }) => id));
    const listeners = [mail.listener, ...pages.map(({ listener }) => listener)];
    // The Gmail source primed, and every deals source read.
    await sync(listeners);
    await env.DB.prepare(
      "UPDATE event_sources SET poll_at = CASE type WHEN ? THEN ? ELSE ? END"
    )
      .bind(type, Date.now() - 2 * 60_000, Date.now() - 60_000)
      .run();
    // Room for 170 events.
    await fillOutbox(mail.id, 9830);
    google.receive(mail.address, gmailInvoice(1, Date.now()));
    await sync(listeners);
    later();
    await sync(listeners);
    const { results } = await env.DB.prepare(
      "SELECT count(*) AS mail FROM connector_events WHERE connection_id = ? AND id NOT LIKE 'filler-%'"
    )
      .bind(mail.id)
      .all<{ mail: number }>();
    expect(results).toStrictEqual([{ mail: 1 }]);
  });

  // The daily relist (sync/sync-index.ts): each test names the invariant it
  // holds the index and its caller to.

  it("[listed] lists a source again in full at its own time of day, 23 hours after a listing begun an hour past it, and tells core of a change and a deletion Pipedrive never reported", async () => {
    const { id, listener } = await connected();
    await hourPastItsTime(id);
    putEach(1, 3);
    const began = Date.now();
    await pollsOf(listener, 1);
    quietly(2, { title: "Renamed, unreported" });
    purge(3);
    const due = await relistTime(id);
    const polls = await nextRelist(id, listener, 2);
    expect({
      dueIn: due - began,
      polls,
      relist: await relistOf(id),
    }).toStrictEqual({
      dueIn: 23 * 3_600_000,
      polls: [
        // A minute before: its changes, which say nothing of either.
        quiet("changes"),
        { read: ["listing"], told: [{ records: ["2"], deleted: [] }] },
        // What the relist didn't see, from the index alone.
        { read: [], told: [{ records: [], deleted: ["3"] }] },
      ],
      relist: { underWay: false, listedAt: due, relistAfter: null },
    });
  });

  it("[listed] puts each source's relist at its own time of day, the first after its last listing began, so within a day of it", async () => {
    const listedAt = Date.parse("2026-12-02T09:00:00Z");
    const [one, other] = await Promise.all(
      [sourceOf("connection-one"), sourceOf("connection-other")].map(
        async (source) => await relistDueAt(source, listedAt)
      )
    );
    const after = await relistDueAt(sourceOf("connection-one"), one ?? 0);
    expect({
      within: [one, other].map(
        (due = 0) => due > listedAt && due <= listedAt + day
      ),
      apart: one !== other,
      sameTimeNextDay: after - (one ?? 0),
      neverListed: await relistDueAt(sourceOf("connection-one"), null),
    }).toStrictEqual({
      within: [true, true],
      apart: true,
      sameTimeNextDay: day,
      neverListed: 0,
    });
  });

  it("[listed] relists a source whose index was written before it kept when the source was listed on its next turn, then at its own time of day", async () => {
    const { id, listener } = await connected();
    await hourPastItsTime(id);
    putEach(1, 3);
    const began = Date.now();
    await pollsOf(listener, 1);
    // As the release that keeps it finds an index written before it.
    await runInDurableObject(indexOf(id), (_instance, state) => {
      state.storage.sql.exec("UPDATE state SET listed_at = NULL");
    });
    const polls = await pollsOf(listener, 3);
    const { listedAt } = await relistOf(id);
    expect({
      polls,
      listedAt: (listedAt ?? 0) - began,
      dueIn: (await relistTime(id)) - (listedAt ?? 0),
    }).toStrictEqual({
      polls: [quiet("changes"), quiet("listing"), quiet("changes")],
      listedAt: 2 * pollIntervalMs,
      dueIn: 23 * 3_600_000 - 2 * pollIntervalMs,
    });
  });

  it("[relist] tells core nothing of a relist that finds nothing changed, committing each of its pages at once", async () => {
    const { id, listener, due } = await listedThenDue(250);
    const polls = await pollsOf(listener, 5);
    expect({ polls, relist: await relistOf(id) }).toStrictEqual({
      polls: [
        quiet("listing"),
        quiet("changes"),
        quiet("listing"),
        quiet("changes"),
        quiet("listing"),
      ],
      relist: { underWay: false, listedAt: due, relistAfter: null },
    });
  });

  it("[changes] tells core a change read while a relist goes on at once, and the relist's end leaves the changes where they read on from", async () => {
    const { id, listener } = await listedThenDue(250);
    const [first] = await pollsOf(listener, 1);
    put(120, { title: "Renewal" });
    const [changed] = await pollsOf(listener, 1);
    const changesAt = await indexOf(id).checkpoint("changes");
    const rest = await pollsOf(listener, 3);
    const changesAfter = await indexOf(id).checkpoint("changes");
    const relist = await relistOf(id);
    expect({
      polls: [first, changed, ...rest],
      changesFromTheSame: changesAfter.checkpoint === changesAt.checkpoint,
      underWay: relist.underWay,
    }).toStrictEqual({
      polls: [
        quiet("listing"),
        { read: ["changes"], told: [{ records: ["120"], deleted: [] }] },
        // Deal 120 as the change brought it: nothing to tell.
        quiet("listing"),
        quiet("changes"),
        quiet("listing"),
      ],
      changesFromTheSame: true,
      underWay: false,
    });
  });

  it("[newer] never tells core a version older than a change read since the relist began, whichever of the two read the deal first", async () => {
    const { id, listener } = await listedThenDue(150);
    // Deal 50's relist page is read before its change.
    const [relisted] = await pollsOf(listener, 1);
    // Deal 120's change is read before its relist page, which Pipedrive
    // answers from a snapshot of before it.
    const before = deals;
    put(50, { title: "Changed after its relist page" });
    put(120, { title: "Changed before its relist page" });
    const [changed] = await pollsOf(listener, 1);
    fromSnapshot(before);
    const [stale] = await pollsOf(listener, 1);
    // The next day's relist, of Pipedrive as it is: core has it already.
    const nextDay = await nextRelist(id, listener, 3);
    expect({ polls: [relisted, changed, stale], nextDay }).toStrictEqual({
      polls: [
        quiet("listing"),
        {
          read: ["changes"],
          told: [{ records: ["50", "120"], deleted: [] }],
        },
        quiet("listing"),
      ],
      nextDay: [
        quiet("changes"),
        quiet("listing"),
        quiet("changes"),
        quiet("listing"),
      ],
    });
  });

  it("[newer] never brings back a deal a change deleted since the relist began, though the relist's page from before it lists the deal", async () => {
    const { id, listener } = await listedThenDue(150);
    const [relisted] = await pollsOf(listener, 1);
    const before = deals;
    put(120, { status: "deleted", is_deleted: true });
    const [deleted] = await pollsOf(listener, 1);
    fromSnapshot(before);
    const [stale, next] = await pollsOf(listener, 2);
    const nextDay = await nextRelist(id, listener, 3);
    expect({ polls: [relisted, deleted, stale, next], nextDay }).toStrictEqual({
      polls: [
        quiet("listing"),
        { read: ["changes"], told: [{ records: [], deleted: ["120"] }] },
        quiet("listing"),
        // No deletion of it again: the relist never saw it.
        quiet("changes"),
      ],
      nextDay: [
        quiet("changes"),
        quiet("listing"),
        quiet("changes"),
        quiet("listing"),
      ],
    });
  });

  it("[empty] deletes nothing of a relist Pipedrive answers with no deal, records the gap once, and core keeps every deal", async () => {
    const { id, listener, due } = await listedThenDue(3);
    hidden = true;
    const [empty] = await pollsOf(listener, 1);
    hidden = false;
    put(2, { status: "won" });
    const [changed] = await pollsOf(listener, 1);
    expect({
      polls: [empty, changed],
      truncations: await truncations(),
      relist: await relistOf(id),
    }).toStrictEqual({
      polls: [
        quiet("listing"),
        { read: ["changes"], told: [{ records: ["2"], deleted: [] }] },
      ],
      truncations: [
        { type, consumer: "workflows", emptyListing: true, records: 3 },
      ],
      relist: { underWay: false, listedAt: due, relistAfter: null },
    });
  });

  it("[failures] starts the relist over from the start when its page can't be read on from, and gives it up until its next time of day once that happened ten times, the source keeping its place and its changes read on", async () => {
    const { id, listener, due } = await listedThenDue(150);
    const listings = listingReads().length;
    const polls = [];
    for (let lost = 0; lost < 10; lost += 1) {
      // The relist's first page, and a page of changes, in turn.
      // oxlint-disable-next-line no-await-in-loop -- a page a sync
      polls.push(...(await pollsOf(listener, 2)));
      // Its checkpoint lost, every time: Pipedrive answers `restart`.
      // oxlint-disable-next-line no-await-in-loop -- before its next page
      await moveTo(id, "relist", "not a checkpoint");
      // oxlint-disable-next-line no-await-in-loop -- a page a sync
      polls.push(...(await pollsOf(listener, 3)));
    }
    const relisted = listingReads().slice(listings);
    const givenUp = await relistOf(id);
    const source = await theSource(id);
    const after = await duePollsOf(id, listener, 2);
    const failedEvents = await audited();
    expect({
      polls,
      relisted: [relisted.length, fromTheStart(relisted)],
      givenUp,
      after,
      source: { lostAt: source.lost_at, failures: source.failures },
      failed: failedEvents.filter(
        ([action]) => action === "connection.events.failed"
      ),
    }).toStrictEqual({
      polls: Array.from({ length: 10 }, () => [
        quiet("listing"),
        quiet("changes"),
        quiet("changes"),
        // The checkpoint refused before anything is asked.
        quiet(),
        quiet("changes"),
      ]).flat(),
      // Each try reads its first page again: never past it.
      relisted: [10, 10],
      givenUp: {
        underWay: false,
        listedAt: due - 23 * 3_600_000,
        relistAfter: due + 24 * 3_600_000,
      },
      after: [quiet("changes"), quiet("changes")],
      source: { lostAt: null, failures: 0 },
      failed: [],
    });
  });

  it("[failures] gives up the relist until its next time of day at once when its page leads back to a checkpoint it already reached, failing nothing of the source", async () => {
    const { id, listener, due } = await listedThenDue(250);
    // For good: reading it again never mends it.
    cycling = true;
    const polls = await pollsOf(listener, 6);
    const givenUp = await relistOf(id);
    const source = await theSource(id);
    const after = await duePollsOf(id, listener, 2);
    const failedEvents = await audited();
    expect({
      polls,
      givenUp,
      after,
      source: { lostAt: source.lost_at, failures: source.failures },
      failed: failedEvents.filter(
        ([action]) => action === "connection.events.failed"
      ),
    }).toStrictEqual({
      polls: [
        quiet("listing"),
        quiet("changes"),
        quiet("listing"),
        quiet("changes"),
        // Its third page leads back to where its first did.
        quiet("listing"),
        quiet("changes"),
      ],
      givenUp: {
        underWay: false,
        listedAt: due - 23 * 3_600_000,
        relistAfter: due + 24 * 3_600_000,
      },
      after: [quiet("changes"), quiet("changes")],
      source: { lostAt: null, failures: 0 },
      failed: [],
    });
  });

  it("[failures] counts a relist's page core won't take as its failure, reading the changes next, and gives the relist up until its next time of day after ten", async () => {
    const { id, listener, due } = await listedThenDue(150);
    // Changed with no signal: every try of the relist's first page tells it.
    quietly(20, { title: "Renamed quietly" });
    const polls = [];
    for (let tried = 0; tried < 10; tried += 1) {
      const asked = dealRequests().length;
      // oxlint-disable-next-line no-await-in-loop -- a page a sync
      await sync([listener]);
      const read = kindsOf(dealRequests().slice(asked));
      // oxlint-disable-next-line no-await-in-loop -- core refuses each in turn
      const taken = await exports.default.takeConnectorEvents();
      // oxlint-disable-next-line no-await-in-loop -- core refuses each in turn
      await exports.default.ackConnectorEvents({
        done: [],
        failed: [],
        triggered: [],
        expired: [],
        rejected: taken.map((event) => event.id),
      });
      later();
      // oxlint-disable-next-line no-await-in-loop -- the next read in turn
      const [next] = await pollsOf(listener, 1);
      polls.push([{ read, refused: taken.length }, next]);
    }
    const givenUp = await relistOf(id);
    const after = await duePollsOf(id, listener, 2);
    expect({ polls, givenUp, after }).toStrictEqual({
      polls: Array.from({ length: 10 }, () => [
        { read: ["listing"], refused: 1 },
        quiet("changes"),
      ]),
      givenUp: {
        underWay: false,
        listedAt: due - 23 * 3_600_000,
        relistAfter: due + 24 * 3_600_000,
      },
      after: [quiet("changes"), quiet("changes")],
    });
  });

  it("[turns] reads no relist while a page of changes core took waits for its commit, so core is told that page again, if at all, under the same event IDs", async () => {
    const { id, listener } = await connected();
    await hourPastItsTime(id);
    putEach(1, 150);
    for (let page = 0; page < 2; page += 1) {
      // oxlint-disable-next-line no-await-in-loop -- a page a sync
      await sync([listener]);
      // oxlint-disable-next-line no-await-in-loop -- core takes each in turn
      await delivered();
    }
    // A page of changes: the relist's turn next, once it is due.
    later();
    await pollsOf(listener, 1);
    const due = await relistTime(id);
    // A change read a minute before the relist is due.
    vi.setSystemTime(due - pollIntervalMs);
    put(7, { status: "won" });
    await sync([listener]);
    // Core takes the page and acks it; connect is held before the commit.
    const reached = gate();
    const held = gate();
    const acking = delivered(
      steeredIndexes({
        commit: async (own, args) => {
          reached.open();
          await held.passed;
          return await own(...args);
        },
      })
    );
    await reached.passed;
    // The relist is due, and would fail.
    vi.setSystemTime(due);
    listingDown = true;
    const asked = dealRequests().length;
    await sync([listener]);
    const windowRead = kindsOf(dealRequests().slice(asked));
    held.open();
    const first = await acking;
    listingDown = false;
    later();
    await sync([listener]);
    const again = await delivered();
    expect({
      windowRead,
      first: told(first),
      again: told(again),
      sameIds: sameKeys(again, first),
    }).toStrictEqual({
      windowRead: ["changes"],
      first: [{ records: ["7"], deleted: [] }],
      again: [{ records: ["7"], deleted: [] }],
      sameIds: true,
    });
  });

  it("[failures] counts no failure of a relist read that lands after a later read staged the relist's page, which core is told once", async () => {
    const { listener } = await listedThenDue(150);
    // Changed with no signal: the relist's first page tells it.
    quietly(20, { title: "Renamed quietly" });
    // A read of the relist fails at Pipedrive; its count is held.
    const reached = gate();
    const held = gate();
    listingDown = true;
    const failing = sync(
      [listener],
      steeredIndexes({
        relistFailed: async (own, args) => {
          reached.open();
          await held.passed;
          return await own(...args);
        },
      })
    );
    await reached.passed;
    // The next read, a poll interval on, reads the page and keeps it.
    listingDown = false;
    later();
    await sync([listener]);
    held.open();
    await failing;
    const first = await delivered();
    later();
    const rest = await pollsOf(listener, 3);
    expect({ first: told(first), rest }).toStrictEqual({
      first: [{ records: ["20"], deleted: [] }],
      rest: [quiet("changes"), quiet("listing"), quiet("changes")],
    });
  });

  it("[turns] tells core a relist's page it took once, its commit held while a read of the relist fails", async () => {
    const { listener } = await listedThenDue(150);
    quietly(20, { title: "Renamed quietly" });
    await sync([listener]);
    // Core takes the relist's first page and acks it; connect is held
    // before the commit.
    const reached = gate();
    const held = gate();
    const acking = delivered(
      steeredIndexes({
        commit: async (own, args) => {
          reached.open();
          await held.passed;
          return await own(...args);
        },
      })
    );
    await reached.passed;
    listingDown = true;
    const asked = dealRequests().length;
    await sync([listener]);
    const windowRead = kindsOf(dealRequests().slice(asked));
    held.open();
    const first = await acking;
    listingDown = false;
    later();
    const rest = await pollsOf(listener, 3);
    expect({ windowRead, first: told(first), rest }).toStrictEqual({
      windowRead: ["listing"],
      first: [{ records: ["20"], deleted: [] }],
      rest: [quiet("changes"), quiet("listing"), quiet("changes")],
    });
  });

  it("[turns] reads the changes next when a relist's page core took never commits and the relist then fails", async () => {
    const { listener } = await listedThenDue(150);
    quietly(20, { title: "Renamed quietly" });
    await sync([listener]);
    const taken = await delivered(stoppedBeforeCommit());
    listingDown = true;
    later();
    const polls = await pollsOf(listener, 3);
    expect({ taken: told(taken), polls }).toStrictEqual({
      taken: [{ records: ["20"], deleted: [] }],
      polls: [quiet("listing"), quiet("changes"), quiet("listing")],
    });
  });

  it("[failures] has a failed page of the relist wait the poll interval, touching none of the source's failures, wait or told mark, its changes read next", async () => {
    const { id, listener } = await listedThenDue(150);
    listingDown = true;
    await sync([listener]);
    const failed = await theSource(id);
    const wait = failed.poll_at - Date.now();
    later();
    const [next] = await pollsOf(listener, 1);
    expect({
      failures: failed.failures,
      told: failed.failing_told_at,
      wait,
      next,
    }).toStrictEqual({
      failures: 0,
      told: null,
      wait: pollIntervalMs,
      next: quiet("changes"),
    });
  });

  it("[failures] reads no relist while the source's changes fail, so their stretch of failing is told once, however long, and the relist goes on once they read again", async () => {
    const { id, listener } = await connected();
    await hourPastItsTime(id);
    putEach(1, 150);
    for (let page = 0; page < 2; page += 1) {
      // oxlint-disable-next-line no-await-in-loop -- a page a sync
      await sync([listener]);
      // oxlint-disable-next-line no-await-in-loop -- core takes each in turn
      await delivered();
    }
    // A page of changes: the relist's turn next, once it is due.
    later();
    const [changed] = await pollsOf(listener, 1);
    const { relistTurn } = await indexOf(id).standing();
    const due = await relistTime(id);
    changesDown = true;
    const read = [];
    const waits = [];
    // Hourly, from before the relist is due to well past it, up to the
    // limit; then daily, as the source is read from then on, twice.
    for (let poll = 0; poll < syncFailedLimit + 2; poll += 1) {
      if (poll < syncFailedLimit) {
        later(60 * 60_000);
      } else {
        // oxlint-disable-next-line no-await-in-loop -- once it is due
        vi.setSystemTime(await pollAtOf(id));
      }
      const asked = dealRequests().length;
      // oxlint-disable-next-line no-await-in-loop -- one read a sync
      await sync([listener]);
      read.push(...kindsOf(dealRequests().slice(asked)));
      if (poll >= syncFailedLimit - 1) {
        // oxlint-disable-next-line no-await-in-loop -- as this read left it
        waits.push((await pollAtOf(id)) - Date.now());
      }
    }
    const failing = await theSource(id);
    changesDown = false;
    vi.setSystemTime(failing.poll_at);
    const back = await pollsOf(listener, 2);
    const events = await audited();
    expect({
      changed,
      relistTurn,
      crossed: Date.now() > due,
      read: [...new Set(read)],
      waits,
      failures: failing.failures,
      told: events
        .filter(([action]) => action !== "connection.events.read")
        .map(([action]) => action),
      back,
    }).toStrictEqual({
      changed: quiet("changes"),
      relistTurn: true,
      crossed: true,
      read: ["changes"],
      // Read only daily from its 48th failure on, the relist overdue.
      waits: [day, day, day],
      failures: syncFailedLimit + 2,
      told: ["connection.events.failed"],
      // Its changes read again, the overdue relist at once after them.
      back: [quiet("changes"), quiet("listing")],
    });
  });

  it("[relist] relists a quiet source backed off to 15 minutes on time, its pages, a failed one and the changes read while it goes on no quiet polls, and backs off on from where it was once it finished", async () => {
    const { id, listener, due, backedOff, before, capped } =
      await quietToItsRelist(150);
    const relisted = [await dueStep(id, listener), await dueStep(id, listener)];
    // The relist's last page fails once.
    listingDown = true;
    relisted.push(await dueStep(id, listener));
    listingDown = false;
    relisted.push(
      await dueStep(id, listener),
      await dueStep(id, listener),
      await dueStep(id, listener)
    );
    const finished = await relistOf(id);
    const [afterIt] = await duePollsOf(id, listener, 1);
    expect({
      backedOff,
      before,
      capped,
      relisted,
      listed: finished.listedAt === due,
      afterIt,
    }).toStrictEqual({
      backedOff: Array.from({ length: 5 }, () => quiet("changes")),
      before: quiet("changes"),
      // Its sixth quiet poll would wait 15 minutes: it waits to the relist.
      capped: 0,
      relisted: [
        relistPoll(0, ["listing"]),
        // The relist under way: the changes read on, caught up, at once.
        relistPoll(0, ["changes"]),
        relistPoll(pollIntervalMs, ["listing"]),
        relistPoll(0, ["changes"]),
        relistPoll(0, ["listing"]),
        // The relist finished: the seventh quiet poll waits 15 minutes.
        { ...relistPoll(15 * 60_000, ["changes"]), quiet: 7 },
      ],
      listed: true,
      afterIt: quiet("changes"),
    });
  });

  it("[relist] leaves a quiet source's quiet polls as they were when its relist tells core of a change and a deletion Pipedrive never reported, backing off on once it finished", async () => {
    const { id, listener } = await quietToItsRelist(150);
    quietly(20, { title: "Renamed quietly" });
    purge(150);
    const relisted = [];
    for (let poll = 0; poll < 5; poll += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one poll after another
      relisted.push(await dueStep(id, listener));
    }
    expect(relisted).toStrictEqual([
      // Core takes the page with the change, more of the relist to read.
      relistPoll(0, ["listing"], [{ records: ["20"], deleted: [] }]),
      relistPoll(0, ["changes"]),
      relistPoll(0, ["listing"]),
      // What the relist didn't see, from the index alone, a minute on.
      relistPoll(pollIntervalMs, [], [{ records: [], deleted: ["150"] }]),
      // The seventh quiet poll waits 15 minutes.
      { ...relistPoll(15 * 60_000, ["changes"]), quiet: 7 },
    ]);
  });

  it("[failures] waits as long as Pipedrive asks when it rate limits a relist's page, counting no failure, its changes read next while the limit lasts", async () => {
    const { id, listener } = await listedThenDue(150);
    const { quiet: quietPolls } = await theSource(id);
    // The relist's page rate limited, what its listing asks before it not.
    const limiting = (url: URL) => {
      if (url.searchParams.get("sort_by") !== "id") {
        instead = limiting;
        return dealsPage(url.searchParams);
      }
      return Response.json(
        { error: "Too many requests" },
        { status: 429, headers: { "retry-after": "300" } }
      );
    };
    instead = limiting;
    const limited = await dueStep(id, listener);
    vi.setSystemTime(Date.now() + 300_000 - 1000);
    const asked = dealRequests().length;
    await sync([listener]);
    const early = dealRequests().length - asked;
    const [next] = await duePollsOf(id, listener, 1);
    expect({ limited, early, next }).toStrictEqual({
      limited: {
        read: ["listing"],
        sent: [],
        wait: 300_000,
        quiet: quietPolls,
        failures: 0,
        told: null,
      },
      early: 0,
      next: quiet("changes"),
    });
  });

  it("[failures] reads the overdue relist first, its changes next, once someone signs in again to a connection whose source's changes failed past its time", async () => {
    const { id, person, listener } = await connected();
    await hourPastItsTime(id);
    putEach(1, 150);
    for (let page = 0; page < 2; page += 1) {
      // oxlint-disable-next-line no-await-in-loop -- a page a sync
      await sync([listener]);
      // oxlint-disable-next-line no-await-in-loop -- core takes each in turn
      await delivered();
    }
    // A page of changes: the relist's turn next, once it is due.
    later();
    await pollsOf(listener, 1);
    const due = await relistTime(id);
    changesDown = true;
    for (let poll = 0; poll < syncFailedLimit; poll += 1) {
      later(60 * 60_000);
      // oxlint-disable-next-line no-await-in-loop -- one read a sync
      await sync([listener]);
    }
    const failing = await theSource(id);
    changesDown = false;
    sameAccount = true;
    await exports.default.connectWithKey({
      classes: classesNow.classes,
      person,
      provider: "sample-pipedrive",
      scope: "shared",
      key: "a-pipedrive-key-again",
    });
    const signedIn = await theSource(id);
    const back = await pollsOf(listener, 2);
    expect({
      overdue: Date.now() > due,
      failing: [failing.failures, failing.failing_told_at === null],
      signedIn: [
        signedIn.failures,
        signedIn.failing_told_at,
        signedIn.poll_at <= Date.now(),
      ],
      back,
      told: await failedAudited(),
    }).toStrictEqual({
      overdue: true,
      failing: [syncFailedLimit, false],
      signedIn: [0, null, true],
      // The relist's turn, which the page of changes before the stretch
      // gave it, then the changes'.
      back: [quiet("listing"), quiet("changes")],
      told: [
        [
          "connection.events.failed",
          { consumer: "workflows", type, failures: syncFailedLimit },
        ],
      ],
    });
  });

  it("[failures] holds a relist under way while its source's changes fail, told once at the limit and read only daily, then reads it on from where it was once a page of changes is kept", async () => {
    const { id, listener } = await listedThenDue(250);
    // Two of its three pages, a page of changes between them: the
    // changes' turn next.
    const begun = await pollsOf(listener, 3);
    const underWay = await relistOf(id);
    changesDown = true;
    const read = [];
    const waits = [];
    for (let poll = 0; poll < syncFailedLimit + 2; poll += 1) {
      if (poll < syncFailedLimit) {
        later(60 * 60_000);
      } else {
        // oxlint-disable-next-line no-await-in-loop -- once it is due
        vi.setSystemTime(await pollAtOf(id));
      }
      const asked = dealRequests().length;
      // oxlint-disable-next-line no-await-in-loop -- one read a sync
      await sync([listener]);
      read.push(...kindsOf(dealRequests().slice(asked)));
      if (poll >= syncFailedLimit - 1) {
        // oxlint-disable-next-line no-await-in-loop -- as this read left it
        waits.push((await pollAtOf(id)) - Date.now());
      }
    }
    const held = await relistOf(id);
    changesDown = false;
    vi.setSystemTime(await pollAtOf(id));
    const listings = listingReads().length;
    const back = await pollsOf(listener, 2);
    const resumed = listingReads().slice(listings);
    const source = await theSource(id);
    const events = await audited();
    expect({
      begun,
      underWay: underWay.underWay,
      read: [...new Set(read)],
      waits,
      held: held.underWay,
      back,
      resumed: [resumed.length, fromTheStart(resumed)],
      source: [source.failures, source.failing_told_at],
      told: events
        .filter(([action]) => action !== "connection.events.read")
        .map(([action]) => action),
    }).toStrictEqual({
      begun: [quiet("listing"), quiet("changes"), quiet("listing")],
      underWay: true,
      // Only its changes, however long they fail: never the relist.
      read: ["changes"],
      waits: [day, day, day],
      held: true,
      // Its changes kept end the stretch; the relist reads its last page.
      back: [quiet("changes"), quiet("listing")],
      // From where it was, never from the start.
      resumed: [1, 0],
      source: [0, null],
      told: ["connection.events.failed"],
    });
  });

  it("[failures] gives up a relist whose page fails ten times in a row until its next time of day, deleting nothing, its changes read between every two tries", async () => {
    const { id, listener, due } = await listedThenDue(150);
    listingDown = true;
    put(7, { status: "won" });
    const polls = await pollsOf(listener, 20);
    const givenUp = await relistOf(id);
    listingDown = false;
    const listings = listingReads().length;
    vi.setSystemTime((givenUp.relistAfter ?? 0) - pollIntervalMs);
    const [waiting] = await pollsOf(listener, 1);
    vi.setSystemTime(givenUp.relistAfter ?? 0);
    const [again] = await pollsOf(listener, 1);
    expect({
      polls,
      givenUp,
      relistAfterDue: (givenUp.relistAfter ?? 0) - due,
      polled: [waiting, again],
      fromTheStart: fromTheStart(listingReads().slice(listings)),
    }).toStrictEqual({
      polls: Array.from({ length: 10 }, (_, tried) => [
        quiet("listing"),
        tried === 0
          ? { read: ["changes"], told: [{ records: ["7"], deleted: [] }] }
          : quiet("changes"),
      ]).flat(),
      givenUp: {
        underWay: false,
        listedAt: due - 23 * 3_600_000,
        relistAfter: due + 24 * 3_600_000,
      },
      relistAfterDue: 24 * 3_600_000,
      polled: [quiet("changes"), quiet("listing")],
      fromTheStart: 1,
    });
  });

  it("[listing] gives up the relist under way for the listing a restart of the changes begins, which deletes once what it didn't see and sets when the source was listed", async () => {
    const { id, listener, due } = await listedThenDue(250);
    const [relisted] = await pollsOf(listener, 1);
    purge(5);
    await moveTo(id, "changes", "not a checkpoint");
    const polls = await pollsOf(listener, 7);
    expect({
      polls: [relisted, ...polls],
      relist: await relistOf(id),
    }).toStrictEqual({
      polls: [
        quiet("listing"),
        // The relist's turn, the changes' page moved on since.
        quiet("listing"),
        // Its changes restart: the source lists from the start.
        quiet(),
        quiet("listing"),
        quiet("listing"),
        quiet("listing"),
        { read: [], told: [{ records: [], deleted: ["5"] }] },
        quiet("changes"),
      ],
      relist: {
        underWay: false,
        listedAt: due + 3 * pollIntervalMs,
        relistAfter: null,
      },
    });
  });

  it("[erased] keeps nothing of a relist's page read while its source stopped being listened for, and the place picked again lists from the start as another source", async () => {
    const { id, listener } = await listedThenDue(150);
    quietly(120, { title: "Renamed, unreported" });
    await pollsOf(listener, 1);
    // A deletion read while the relist goes on: the index keeps its ID.
    put(130, { status: "deleted", is_deleted: true });
    await pollsOf(listener, 1);
    instead = async (url) => {
      await sync([]);
      return dealsPage(url.searchParams);
    };
    await sync([listener]);
    const left = { ...(await leftOf(id)), told: told(await delivered()) };
    await sync([listener]);
    const pickedAgain = told(await delivered());
    expect({ left, pickedAgain }).toStrictEqual({
      left: nothingLeft,
      pickedAgain: [{ records: ids(1, 100), deleted: [] }],
    });
  });

  it("[relist] tells core a relist's page again under the same event IDs, losing nothing, when connect stopped in core's ack before its commit", async () => {
    const { listener } = await listedThenDue(150);
    quietly(20, { title: "Renamed, unreported" });
    quietly(120, { title: "Renamed too" });
    await sync([listener]);
    const first = await delivered(stoppedBeforeCommit());
    later();
    await sync([listener]);
    const again = await delivered();
    later();
    const rest = await pollsOf(listener, 3);
    expect({
      told: [told(first), told(again)],
      sameKeys: sameKeys(again, first),
      rest,
    }).toStrictEqual({
      told: [
        [{ records: ["20"], deleted: [] }],
        [{ records: ["20"], deleted: [] }],
      ],
      sameKeys: true,
      rest: [
        quiet("changes"),
        { read: ["listing"], told: [{ records: ["120"], deleted: [] }] },
        quiet("changes"),
      ],
    });
  });

  it("[relist] tells core once what a relist didn't see when connect stopped right after its last page's commit, and again under the same event IDs when that page's commit was lost", async () => {
    const { id, listener } = await listedThenDue(150);
    purge(140);
    await pollsOf(listener, 2);
    const stoppedAfterCommit = steeredIndexes({
      commit: async (own, args) => {
        await own(...args);
        throw new Error("Connect stopped after the commit");
      },
    });
    // The relist's last page, with nothing to tell: committed by the read.
    await sync([listener], stoppedAfterCommit);
    later();
    await sync([listener]);
    const first = await delivered(stoppedBeforeCommit());
    later();
    await sync([listener]);
    const again = await delivered();
    // Its quiet polls back off on from where they were before the relist.
    const rest = await duePollsOf(id, listener, 2);
    expect({
      told: [told(first), told(again)],
      sameKeys: sameKeys(again, first),
      rest,
    }).toStrictEqual({
      told: [
        [{ records: [], deleted: ["140"] }],
        [{ records: [], deleted: ["140"] }],
      ],
      sameKeys: true,
      rest: [quiet("changes"), quiet("changes")],
    });
  });
});
