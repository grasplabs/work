import { brainPagePartSchema } from "@grasp-os/shared/brain-sync";
import { connectErrors } from "@grasp-os/shared/connect";
import type {
  ConnectorEventsAck,
  EventListener,
} from "@grasp-os/shared/connector-events";
import { connectionIdSchema } from "@grasp-os/shared/ids";
import {
  relistDueAt,
  readerProofMaxAgeMs as relistMs,
} from "@grasp-os/shared/source-readers";
import { syncErrors } from "@grasp-os/shared/sync";
import type { SyncContentRequest } from "@grasp-os/shared/sync";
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

import { declaredSyncTypes } from "../src/events/declared-events.ts";
import { maxDeliveryAttempts, outboxMax } from "../src/events/event-outbox.ts";
import { pollIntervalMs, syncTimeMs } from "../src/events/event-polling.ts";
import { recordHash, syncIndex } from "../src/sync/sync-index.ts";
import {
  addConnection,
  auditEvents,
  heldPicks,
  someone,
  steeredIndexes,
  classesNow,
} from "./connect.ts";
import {
  samplePlacesHeader,
  samplePlacesHost,
} from "./fixtures/sample-places-connector.ts";
import { fakeInternet } from "./internet.ts";
import { fakeProviders } from "./oauth-provider.ts";
import { queryPlansOf } from "./query-plans.ts";

// The Brain's sources (sync/brain-sources.ts `syncBrainSources`,
// events/event-outbox.ts `takeBrainPages`, `ackBrainPages`), through connect's
// public path as core's clock will drive it, the app faked at the
// network's edge. The ways it can go wrong come first:
//
// - The Brain reading where connect's rules don't let it: a sync that
//   isn't one of Brain items, one whose read reaches others, a place no
//   admin picked, a place an admin picks read on a personal connection,
//   or a connection or a sync core no longer names, or never did.
// - A workflow starting, stopping or reading a source of the Brain's, or
//   its events, or the Brain a workflow's.
// - One consumer's index handed to the other, as a release makes a sync
//   one of Brain items: the Brain would then hear only what changed since
//   the workflows' last page, never the items read before.
// - A page counted as the Brain's before core has it: taken and never
//   acked, acked twice, or acked once its source stopped.
// - One consumer's full lane of the outbox holding the other's reads back,
//   or one's drop of a disconnected connection's events taking the
//   other's, or recorded twice.
// - A person erased whose Brain sources' indexes live on, or whose
//   sources go on reading, or hand over what they read, once their
//   erasure began.
// - A connection the Brain reads that connect's own rules refuse: a
//   client's connector named as a release's, or one disconnected.
// - Content read for a page the Brain doesn't hold: another source's
//   page, a page the workflows' lane holds, one core rejected or that
//   failed too often, one connect hasn't handed core yet, or any once its
//   source stopped or its owner's erasure began; or a read the ack, the
//   discard of its page or a relist's page overtakes answered from what
//   the index no longer holds.
// - Core never told where a stream stands: a part without its stream or
//   whether more follow, a relist told as other than the listing it is,
//   or a listing's end not told because its last page held nothing, so
//   core waits for some later page to end the listing.

// Registered first: the internet hands sign-in's own requests on to them.
fakeProviders();

/** Who connects every account here, as an admin: a personal one is theirs. */
const owner = someone("admin");

/** The account a key signs in to: each connection another. */
let accounts = 0;

/** Whose the account a key signs in to is, by their address. */
let signingIn = owner.email;

/** The app's notes, a page of them from each cursor (`from`), and the next. */
type NotePages = Record<string, { ids: string[]; next: string | null }>;

/** The app's notes as each test begins: three, on two pages. */
const someNotes = (): NotePages => ({
  first: { ids: ["n1", "n2"], next: "2" },
  "2": { ids: ["n3"], next: null },
});

let notePages = someNotes();

/** The notes shared with others, each with the accounts it names its readers. */
let sharedNotes: Record<string, string[]> = {};

/** Whether the app rate limits its notes, for an hour, as an hour's quota spent. */
let notesLimited = false;

/** The key of an account whose every read of its notes fails, the app saying whose they are. */
const failingKey = "fail-key";

/** The key of an account whose notes the app rate limits, for an hour. */
const limitedKey = "limit-key";

/** The key of an account whose notes are its own, `b1` for `n1`. */
const otherKey = "b-key";

/**
 * Run once as the app is first asked for a site's items, before it
 * answers: an admin acting while connect reads.
 */
let beforeSiteItems: ((site: string) => Promise<void>) | undefined;

/**
 * How the app refuses a read of the notes of the account `key` signs in
 * to, if it does: rate limited, for an hour, while all its notes are
 * (`notesLimited`) or for `limitedKey`; failing, saying whose they are,
 * for `failingKey`.
 */
const notesRefusal = (key: string | null): Response | undefined => {
  if (notesLimited || key === limitedKey) {
    return Response.json(
      { error: "Too many requests" },
      { status: 429, headers: { "retry-after": "3600" } }
    );
  }
  return key === failingKey
    ? Response.json(
        { error: "The notes of jane.doe@acme.test are locked" },
        { status: 500 }
      )
    : undefined;
};

const { sent } = fakeInternet(async (request, url) => {
  if (url.hostname === samplePlacesHost && url.pathname === "/v1/me") {
    accounts += 1;
    return Response.json({ id: `account-${accounts}`, email: signingIn });
  }
  if (url.hostname === samplePlacesHost && url.pathname === "/v1/notes") {
    const refused = notesRefusal(request.headers.get(samplePlacesHeader));
    if (refused !== undefined) {
      return refused;
    }
    const own = request.headers.get(samplePlacesHeader) === otherKey;
    const page = notePages[url.searchParams.get("from") ?? "first"];
    return Response.json({
      notes: (page?.ids ?? []).map((id) => ({
        id: own ? id.replace(/^n/u, "b") : id,
        version: "v1",
        title: `Note ${id}`,
        ...(sharedNotes[id] === undefined
          ? {}
          : { sharedWith: sharedNotes[id] }),
      })),
      next: page?.next ?? null,
    });
  }
  const site = /^\/v1\/sites\/(?<site>[^/]+)\/items$/u.exec(url.pathname)
    ?.groups?.site;
  if (url.hostname === samplePlacesHost && site !== undefined) {
    const before = beforeSiteItems;
    beforeSiteItems = undefined;
    await before?.(site);
    return Response.json({ items: [{ id: "i1", title: "Item i1" }] });
  }
  const text =
    /^\/v1\/(?:(?:sites|folders)\/[^/]+\/)?texts\/(?<id>[^/]+)$/u.exec(
      url.pathname
    )?.groups?.id;
  if (url.hostname === samplePlacesHost && text !== undefined) {
    return Response.json({ text: `Text of ${text}` });
  }
  return Response.json({ items: [] });
});

const audit = auditEvents();

const notes = "sample-places/brain-notes";

/** The same notes as `notes`, read the same way, but none of the Brain's items. */
const notesPages = "sample-places/notes-pages";

/**
 * Core naming `connections` and the `syncs` it takes for the Brain: every
 * sync the release declares, unless said.
 */
const syncBrain = async (
  connections: readonly string[],
  syncs: readonly string[] = declaredSyncTypes()
): Promise<void> => {
  await exports.default.syncBrainSources({
    connections: [...connections],
    syncs: [...syncs],
    dropped: [],
  });
};

/** A connection to the sample app, `scope`, made by `person` with `key`. */
const connected = async (
  scope: "personal" | "shared",
  person = owner,
  key = "a-key"
): Promise<string> => {
  signingIn = person.email;
  const { connectionId } = await exports.default.connectWithKey({
    classes: classesNow.classes,
    person,
    provider: "sample-places",
    scope,
    key,
  });
  return connectionIdSchema.parse(connectionId);
};

/** `owner` picks exactly `places` of the sample app's sites on `connection`, for the Brain's sync of them. */
const pickSites = async (
  connection: string,
  places: string[]
): Promise<void> => {
  await exports.default.pickSyncPlaces({
    person: owner,
    connectionId: connection,
    feed: "brain-sites",
    from: await heldPicks(connection, "brain-sites"),
    places,
    audience: { kind: "everyone" },
  });
};

/** Each source connect has, as `<consumer> <connection>:<type>:<resource>`. */
const sources = async (): Promise<string[]> => {
  const { results } = await env.DB.prepare(
    "SELECT consumer, connection_id, type, resource FROM event_sources ORDER BY consumer, connection_id, type, resource"
  ).all<{
    consumer: string;
    connection_id: string;
    type: string;
    resource: string;
  }>();
  return results.map(
    (row) => `${row.consumer} ${row.connection_id}:${row.type}:${row.resource}`
  );
};

/** The ID of each source connect has, by the key `sources` names it by. */
const sourceIds = async (): Promise<Record<string, string>> => {
  const { results } = await env.DB.prepare(
    "SELECT id, consumer, connection_id, type, resource FROM event_sources"
  ).all<{
    id: string;
    consumer: string;
    connection_id: string;
    type: string;
    resource: string;
  }>();
  return Object.fromEntries(
    results.map((row) => [
      `${row.consumer} ${row.connection_id}:${row.type}:${row.resource}`,
      row.id,
    ])
  );
};

/** The listener of `owner`'s trigger on `type` at `connection`. */
const listener = (
  connection: string,
  type: string,
  action: string
): EventListener => ({
  type,
  connection: connectionIdSchema.parse(connection),
  resource: null,
  owner: owner.userId,
  action,
});

const pageEventSchema = z.looseObject({
  type: z.string(),
  payload: z.looseObject({
    records: z.array(z.looseObject({ id: z.string() })),
  }),
});

/** The IDs of the records the events `taken` carry, in order. */
const recordsOf = (taken: readonly { event: string }[]): string[] =>
  taken.flatMap(({ event }) =>
    pageEventSchema.parse(JSON.parse(event)).payload.records.map(({ id }) => id)
  );

/** The paths of the requests for the app's notes that left connect, as sent. */
const noteReads = (): string[] =>
  sent
    .filter(({ path }) => path.startsWith("/v1/notes"))
    .map(({ path }) => path);

/** The tables of `connection`'s index of `feed` (the Brain's notes, unless said) that hold a row. */
const heldIn = async (connection: string, feed = notes): Promise<string[]> =>
  await runInDurableObject(
    syncIndex(env, { connectionId: connection, feed, place: "" }),
    (_instance, state) =>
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

/** A note of the app's as the Brain's sync reads it. */
const noteRecord = (id: string) => ({
  id,
  kind: "file",
  version: "v1",
  changedAt: "2026-12-01T09:00:00Z",
  title: `Note ${id}`,
  readers: null,
  changedBy: null,
  partOf: null,
});

/**
 * A source of `consumer`'s on `connection`'s `feed`, as a release
 * before this one had it, its index holding the notes `ids` as read, its
 * page committed. Its ID.
 */
const readBefore = async (
  consumer: "workflows" | "brain",
  connection: string,
  feed: string,
  ids: readonly string[],
  place = ""
): Promise<string> => {
  const source = crypto.randomUUID();
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO event_sources (id, connection_id, type, resource, poll_at, created_at, updated_at, consumer) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
  )
    .bind(source, connection, feed, place, now, now, now, consumer)
    .run();
  const index = syncIndex(env, { connectionId: connection, feed, place });
  const at = await index.checkpoint("listing");
  const staged = await index.stage({
    source,
    stream: "listing",
    from: at.checkpoint,
    after: at.after,
    records: await Promise.all(
      ids.map(async (id) => ({ id, hash: await recordHash(noteRecord(id)) }))
    ),
    deleted: [],
    checkpoint: "2",
    hasMore: true,
    leaseEnds: Date.now() + 60_000,
    readAt: Date.now(),
    whole: true,
  });
  if (staged.outcome !== "staged") {
    throw new Error(`Not staged: ${staged.outcome}`);
  }
  await index.commit(staged.pageId);
  return source;
};

/** Puts `count` events in the outbox for `connection`, as read by `source`. */
const fillOutbox = async (
  connection: string,
  source: string,
  count: number
): Promise<void> => {
  await env.DB.prepare(
    "INSERT INTO connector_events (id, key, connection_id, event, retry_at, created_at) WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?) SELECT 'filler-' || i, json_array(?, i), ?, '{}', 0, 0 FROM n"
  )
    .bind(count, source, connection)
    .run();
};

/** The IDs of the events in the outbox, whoever's. */
const outboxed = async (): Promise<string[]> => {
  const { results } = await env.DB.prepare(
    "SELECT id FROM connector_events ORDER BY id"
  ).all<{ id: string }>();
  return results.map(({ id }) => id);
};

/** The types the events `taken` are of, in order. */
const typesOf = (taken: readonly { event: string }[]): string[] =>
  taken.map(({ event }) => pageEventSchema.parse(JSON.parse(event)).type);

/** The IDs of the events `taken`. */
const idsOf = (taken: readonly { id: string }[]): string[] =>
  taken.map(({ id }) => id);

/** The IDs of the events `taken` of `connection`. */
const idsOn = (
  taken: readonly { id: string; event: string }[],
  connection: string
): string[] =>
  taken.flatMap(({ id, event }) =>
    z.looseObject({ connection: z.string() }).parse(JSON.parse(event))
      .connection === connection
      ? [id]
      : []
  );

const brainEventSchema = z.looseObject({ payload: brainPagePartSchema });

/**
 * Each part the events `taken` carry, as core reads it: its stream,
 * whether more of it follow, its records' IDs and the IDs it deletes.
 */
const partsOf = (taken: readonly { event: string }[]) =>
  taken.map(({ event }) => {
    const { payload } = brainEventSchema.parse(JSON.parse(event));
    return [
      payload.stream,
      payload.more,
      payload.records.map(({ id }) => id),
      payload.deleted,
    ];
  });

/**
 * What connect answers core's read of the Brain's notes `ids` on
 * `connection`, through `connect`, or the code it refused with.
 */
const contentOf = async (
  connection: string,
  ids: readonly string[],
  connect: {
    readSyncContent: (request: SyncContentRequest) => Promise<unknown>;
  } = exports.default,
  { type = notes, place = "" }: { type?: string; place?: string } = {}
) => {
  try {
    return await connect.readSyncContent({
      connectionId: connection,
      type,
      place,
      ids: [...ids],
    });
  } catch (error) {
    return syncErrors.codeOf(error) ?? String(error);
  }
};

/** The content of the notes `ids`, as the app answers it. */
const texts = (ids: readonly string[]) =>
  ids.map((id) => ({ id, content: { type: "text", text: `Text of ${id}` } }));

/** The paths of the requests for items' texts that left connect, as sent. */
const textReads = (): string[] =>
  sent.filter(({ path }) => path.includes("texts/")).map(({ path }) => path);

/**
 * Connect, `ack` of the Brain's pages landing in each content read after
 * it found the page in the outbox, before the index answers.
 */
const overtakenBy = (ack: ConnectorEventsAck) =>
  steeredIndexes({
    held: async (own, args) => {
      await exports.default.ackBrainPages(ack);
      return await own(...args);
    },
  });

/**
 * One run of core's clock for the Brain on `connection`: its sources read,
 * each event taken and acked. The parts taken (`partsOf`).
 */
const run = async (connection: string) => {
  await syncBrain([connection]);
  const taken = await exports.default.takeBrainPages();
  await exports.default.ackBrainPages({
    done: idsOf(taken),
    failed: [],
    triggered: [],
    expired: [],
    rejected: [],
  });
  return partsOf(taken);
};

/**
 * Each part `parts` names (`partsOf`) as core reads where a listing
 * ends: its stream, whether more of it follow, whether it ends a complete
 * listing, and the IDs it deletes.
 */
const endsOf = async (connection: string, count: number) => {
  const ends: [string, boolean, boolean, string[]][] = [];
  for (let at = 0; at < count; at += 1) {
    vi.setSystemTime(Date.now() + pollIntervalMs);
    // oxlint-disable-next-line no-await-in-loop -- a run at a time
    await syncBrain([connection]);
    // oxlint-disable-next-line no-await-in-loop -- a run at a time
    const taken = await exports.default.takeBrainPages();
    // oxlint-disable-next-line no-await-in-loop -- a run at a time
    await exports.default.ackBrainPages({
      done: idsOf(taken),
      failed: [],
      triggered: [],
      expired: [],
      rejected: [],
    });
    for (const { event } of taken) {
      const { payload } = brainEventSchema.parse(JSON.parse(event));
      ends.push([
        payload.stream,
        payload.more,
        payload.complete,
        payload.deleted,
      ]);
    }
  }
  return ends;
};

/** Runs of core's clock (`run`) a minute apart, `count` of them, every part taken in order. */
const runs = async (connection: string, count: number) => {
  const told: ReturnType<typeof partsOf> = [];
  for (let at = 0; at < count; at += 1) {
    vi.setSystemTime(Date.now() + pollIntervalMs);
    // oxlint-disable-next-line no-await-in-loop -- a run at a time
    told.push(...(await run(connection)));
  }
  return told;
};

/**
 * The clock past the time of day `connection`'s notes are relisted at,
 * after the listing that ended last (`relistDueAt`).
 */
const pastRelistTime = async (connection: string): Promise<void> => {
  const { listedAt } = await syncIndex(env, {
    connectionId: connection,
    feed: notes,
    place: "",
  }).standing();
  vi.setSystemTime(
    Math.max(
      await relistDueAt(
        { connectionId: connection, type: notes, resource: "" },
        listedAt
      ),
      Date.now()
    )
  );
};

/**
 * The clock where neither `connection`'s notes nor its notes' pages
 * relist for half a day: at the start of the longer stretch between
 * their times of day (`relistDueAt`, hashed from a connection ID each
 * test makes anew), so hours of reads from here never meet a relist by
 * the chance of that hash.
 */
const clearOfRelists = async (connection: string): Promise<void> => {
  const now = Date.now();
  const dues = await Promise.all(
    [notes, notesPages].map(
      async (feed) =>
        await relistDueAt(
          { connectionId: connection, type: feed, resource: "" },
          now
        )
    )
  );
  const [first = now, second = now] = dues.toSorted((a, b) => a - b);
  vi.setSystemTime(second - first >= relistMs / 2 ? first : second);
};

/**
 * Core's clocks every 15 minutes, `rounds` of them, from where no relist
 * is due for half a day (`clearOfRelists`), the Brain's run and the
 * workflows' sync of `pages` in turn, each taking and settling what it
 * read: both sources list and then read their changes. Each source's
 * index as it then stands: whether it is the relist's turn, as it is
 * once a page of its changes committed.
 */
const readBoth = async (
  connection: string,
  pages: EventListener,
  rounds = 8
) => {
  await clearOfRelists(connection);
  for (let round = 0; round < rounds; round += 1) {
    vi.setSystemTime(Date.now() + 15 * 60_000);
    // oxlint-disable-next-line no-await-in-loop -- one round at a time
    await run(connection);
    // oxlint-disable-next-line no-await-in-loop -- one round at a time
    await exports.default.syncEventSources({
      listeners: [pages],
      classesOn: [],
    });
    // oxlint-disable-next-line no-await-in-loop -- one round at a time
    const taken = await exports.default.takeConnectorEvents();
    // oxlint-disable-next-line no-await-in-loop -- one round at a time
    await exports.default.ackConnectorEvents({
      done: idsOf(taken),
      failed: [],
      triggered: [],
      expired: [],
      rejected: [],
    });
  }
  const turns = await Promise.all(
    [notes, notesPages].map(async (feed) => {
      const standing = await syncIndex(env, {
        connectionId: connection,
        feed,
        place: "",
      }).standing();
      return standing.relistTurn;
    })
  );
  return turns;
};

/** The clock where both sources' relists on `connection` are due. */
const relistsDue = async (connection: string): Promise<void> => {
  const dues = await Promise.all(
    [notes, notesPages].map(async (feed) => {
      const { listedAt } = await syncIndex(env, {
        connectionId: connection,
        feed,
        place: "",
      }).standing();
      return await relistDueAt(
        { connectionId: connection, type: feed, resource: "" },
        listedAt
      );
    })
  );
  vi.setSystemTime(Math.max(Date.now(), ...dues));
};

/**
 * The audit log's tells of sources the app has rate limited for over a
 * day, by their type: how many each.
 */
const limitTells = async (): Promise<Record<string, number>> => {
  const events = await audit.events();
  const told: Record<string, number> = {};
  for (const { action, detail } of events) {
    if (action === "connection.events.failed" && detail?.rateLimited === true) {
      const type = String(detail.type);
      told[type] = (told[type] ?? 0) + 1;
    }
  }
  return told;
};

/**
 * `hours` runs of core's clocks an hour apart (`each`, the first now),
 * the app rate limiting its notes all along: the tells by type
 * (`limitTells`) after the run 23 hours on, and after the last.
 */
const limitedHours = async (each: () => Promise<void>, hours: number) => {
  notesLimited = true;
  const began = Date.now();
  let byADay: Record<string, number> = {};
  for (let hour = 0; hour < hours; hour += 1) {
    vi.setSystemTime(began + hour * 60 * 60_000);
    // oxlint-disable-next-line no-await-in-loop -- one run an hour
    await each();
    if (hour === 23) {
      // oxlint-disable-next-line no-await-in-loop -- as it stood then
      byADay = await limitTells();
    }
  }
  return { byADay, after: await limitTells() };
};

describe("the Brain's sources", () => {
  beforeEach(async () => {
    notePages = someNotes();
    sharedNotes = {};
    notesLimited = false;
    await env.DB.batch([
      env.DB.prepare("DELETE FROM event_sources"),
      env.DB.prepare("DELETE FROM connector_events"),
    ]);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("reads the Brain's syncs only on the connections core names, at the places connect's rules allow, and stops where core no longer names one", async () => {
    const personal = await connected("personal");
    const shared = await connected("shared");
    await pickSites(shared, ["s1"]);
    await syncBrain([personal, shared]);
    const both = await sources();
    const taken = await exports.default.takeBrainPages();
    const owners = taken.map(({ event }) =>
      z
        .looseObject({ type: z.string(), owner: z.string().nullable() })
        .parse(JSON.parse(event))
    );
    await syncBrain([personal]);
    expect({
      both,
      owners: owners
        .map(({ type, owner: of }) => [type, of])
        .toSorted(([x], [y]) => String(x).localeCompare(String(y))),
      one: await sources(),
    }).toStrictEqual({
      // Never a sync of no Brain items, nor one whose read reaches others,
      // nor sites on the personal connection, where nobody picks them, nor
      // the shared connection's own notes: its account is one person's,
      // read only at places an admin picks.
      both: [
        `brain ${personal}:${notes}:`,
        `brain ${shared}:sample-places/brain-sites:s1`,
      ].toSorted(),
      // The personal connection's notes are its owner's; the site's,
      // which listed nothing, no one's.
      owners: [
        [notes, owner.userId],
        ["sample-places/brain-sites", null],
      ],
      one: [`brain ${personal}:${notes}:`],
    });
  });

  it("finds a source's waiting events by their index", async () => {
    const connection = await connected("personal");
    await syncBrain([connection]);
    const steps = await queryPlansOf(async () => {
      await syncBrain([connection]);
      await exports.default.syncBrainDelta({
        ownerUserId: owner.userId,
        connections: [connection],
        syncs: [notes],
      });
      // Core no longer names it: the source stops, and its events go.
      await syncBrain([]);
    });
    await expect(sources()).resolves.toStrictEqual([]);
    expect({
      // The Brain's extra read wakes, then picks, the sources with nothing
      // waiting; stopping one counts its events, then drops them.
      bySource: steps.filter((each) =>
        each.some((step) => step.includes("connector_events_source_idx"))
      ).length,
      // At most the first queue is read whole, never the events put off.
      scans: steps
        .flat()
        .filter(
          (step) =>
            step.startsWith("SCAN connector_events") &&
            !step.includes("connector_events_fresh_idx")
        ),
    }).toStrictEqual({ bySource: 4, scans: [] });
  });

  it("stops revoked IDs in gaps and at the end before polling every range", async () => {
    const first = await connected("personal");
    const second = await connected("personal", owner, otherKey);
    const [left, right] = first < second ? [first, second] : [second, first];
    const leftSource = await readBefore("brain", left, notes, ["n1"]);
    const rightSource = await readBefore("brain", right, notes, ["n1"]);
    await env.DB.prepare("UPDATE event_sources SET poll_at = 0 WHERE id = ?")
      .bind(rightSource)
      .run();
    const gap = `${left}-revoked`;
    const tail = `${right}-revoked`;
    await readBefore("brain", gap, notes, ["n1"]);
    await readBefore("brain", tail, notes, ["n1"]);
    const { next } = await exports.default.syncBrainSources({
      connections: [left],
      range: { after: null, through: left },
      syncs: [notes],
      dropped: [],
    });
    await expect(exports.default.takeBrainPages()).resolves.toStrictEqual([]);
    await expect(sources()).resolves.toStrictEqual(
      [left, gap, right, tail].map((id) => `brain ${id}:${notes}:`)
    );
    await exports.default.syncBrainSources({
      connections: [right],
      range: { after: left, through: null, progress: next },
      syncs: [notes],
      dropped: [],
    });
    const after = await exports.default.takeBrainPages();
    await expect(sourceIds()).resolves.toStrictEqual({
      [`brain ${left}:${notes}:`]: leftSource,
      [`brain ${right}:${notes}:`]: rightSource,
    });
    expect([
      idsOn(after, left).length,
      idsOn(after, right).length,
    ]).toStrictEqual([1, 1]);
    // Both connections' sources are polled at once, in no order.
    expect(
      new Set(
        sent
          .filter(({ path }) => path.startsWith("/v1/notes"))
          .map(({ headers }) => headers[samplePlacesHeader])
      )
    ).toStrictEqual(new Set(["a-key", otherKey]));
  });

  it("skips a failed stop from the first range even when its source is due again", async () => {
    const first = await connected("personal");
    const second = await connected("personal", owner, otherKey);
    const [left, right] = first < second ? [first, second] : [second, first];
    const revoked = await readBefore("brain", right, notes, ["n1"]);
    // Start at the tail and wrap back to the beginning.
    const { next } = await steeredIndexes({
      erase: async () => await Promise.reject(new Error("Index unavailable")),
    }).syncBrainSources({
      connections: [],
      range: { after: left, through: null },
      syncs: [notes],
      dropped: [],
    });
    // A failed stop need not have succeeded in moving the poll past the lease.
    await env.DB.prepare(
      "UPDATE event_sources SET poll_at = 0, leased_until = NULL WHERE id = ?"
    )
      .bind(revoked)
      .run();
    await exports.default.syncBrainSources({
      connections: [left],
      range: { after: null, through: left, progress: next },
      syncs: [notes],
      dropped: [],
    });
    const taken = await exports.default.takeBrainPages();
    expect(idsOn(taken, left)).toHaveLength(1);
    expect(idsOn(taken, right)).toHaveLength(0);
    await expect(sources()).resolves.toStrictEqual(
      [left, right].map((id) => `brain ${id}:${notes}:`)
    );
  });

  it("finishes revocations after the shared polling deadline and leaves due work for the next run", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const personal = await connected("personal");
    await readBefore("brain", `${personal}-revoked`, notes, ["n1"]);
    const { next } = await exports.default.syncBrainSources({
      connections: [personal],
      range: { after: null, through: personal },
      syncs: [notes],
      dropped: [],
    });
    // Skipping the gap would allow a global poll before revocations there.
    const skipped = await exports.default
      .syncBrainSources({
        connections: [],
        range: { after: `${personal}-revoked`, through: null, progress: next },
        syncs: [notes],
        dropped: [],
      })
      .catch((error: unknown) => connectErrors.codeOf(error));
    expect(skipped).toBe("connect.invalid");
    vi.setSystemTime(Date.now() + syncTimeMs);
    const late = await exports.default.syncBrainSources({
      connections: [],
      range: { after: personal, through: null, progress: next },
      syncs: [notes],
      dropped: [],
    });
    expect(late.polled).toStrictEqual({
      all: false,
      limited: [],
      listings: {},
    });
    await expect(sources()).resolves.toStrictEqual([
      `brain ${personal}:${notes}:`,
    ]);
    const whole = {
      before: await exports.default.takeBrainPages(),
      ...(await exports.default.syncBrainSources({
        connections: [personal],
        syncs: [notes],
        dropped: [],
      })),
    };
    const after = await exports.default.takeBrainPages();
    expect({
      before: whole.before.length,
      polled: whole.polled,
      after: after.length,
    }).toStrictEqual({
      before: 0,
      polled: { all: true, limited: [], listings: { [notes]: 1 } },
      after: 1,
    });
  });

  it("starts a source only of a sync core takes, on a personal connection or a shared one, and refuses a call that doesn't name the syncs", async () => {
    const personal = await connected("personal");
    const shared = await connected("shared");
    await pickSites(shared, ["s1"]);
    const sites = "sample-places/brain-sites";
    const refused = await Promise.all(
      [
        [personal],
        { connections: [personal] },
        { connections: [personal], syncs: [notes], more: true },
        {
          connections: [personal],
          syncs: [notes],
          dropped: [],
          range: { after: personal, through: null },
        },
      ].map(async (request) => {
        try {
          await exports.default.syncBrainSources(request);
          return "synced";
        } catch (error) {
          return connectErrors.codeOf(error) ?? String(error);
        }
      })
    );
    await syncBrain([personal, shared], []);
    const none = await sources();
    await syncBrain([personal, shared], [notes]);
    const notesOnly = await sources();
    await syncBrain([personal, shared], [sites]);
    expect({
      refused,
      none,
      notesOnly,
      sitesOnly: await sources(),
    }).toStrictEqual({
      refused: [
        "connect.invalid",
        "connect.invalid",
        "connect.invalid",
        "connect.invalid",
      ],
      none: [],
      notesOnly: [`brain ${personal}:${notes}:`],
      sitesOnly: [`brain ${shared}:${sites}:s1`],
    });
  });

  it("starts no source of a sync whose read takes a place but that declares no places, not even at the account's own address", async () => {
    const personal = await connected("personal");
    const shared = await connected("shared");
    await syncBrain([personal, shared], ["sample-places/brain-boards"]);
    await expect(sources()).resolves.toStrictEqual([]);
  });

  it("stops a sync core no longer takes, and hands over nothing of the page it read, nor its content", async () => {
    const personal = await connected("personal");
    await syncBrain([personal]);
    const waiting = await env.DB.prepare(
      "SELECT count(*) AS count FROM connector_events"
    ).first<{ count: number }>();
    await syncBrain([personal], ["sample-places/brain-sites"]);
    const reads = textReads().length;
    const recorded = await audit.events();
    expect({
      waiting: waiting?.count,
      taken: idsOf(await exports.default.takeBrainPages()),
      content: await contentOf(personal, ["n1"]),
      sources: await sources(),
      left: await env.DB.prepare(
        "SELECT count(*) AS count FROM connector_events"
      ).first<{ count: number }>(),
      reads: textReads().slice(reads),
      stopped: recorded
        .filter(({ action }) => action === "connection.events.stopped")
        .map(({ detail }) => detail),
    }).toStrictEqual({
      waiting: 1,
      taken: [],
      content: "sync.not_found",
      sources: [],
      left: { count: 0 },
      reads: [],
      stopped: [{ type: notes, consumer: "brain", dropped: 1 }],
    });
  });

  it("ignores an earlier membership list when the sync now accepts admin picks alone", async () => {
    const connectionId = await connected("shared");
    await pickSites(connectionId, ["s1"]);
    await env.DB.prepare(
      "INSERT INTO brain_listings (connection_id, feed, due_at, listed_at) VALUES (?, 'brain-sites', 0, 0)"
    )
      .bind(connectionId)
      .run();
    const saved = await exports.default.pickSyncPlaces({
      person: owner,
      connectionId,
      feed: "brain-sites",
      from: ["s1"],
      places: ["s1"],
      audience: { kind: "everyone" },
    });
    const { picks } = await exports.default.syncBrainSources({
      connections: [connectionId],
      syncs: ["sample-places/brain-sites"],
      dropped: [],
    });
    expect(saved.places).toStrictEqual(["s1"]);
    expect(picks).toStrictEqual([
      { connectionId, feed: "brain-sites", ...saved },
    ]);
  });

  it("asks the app nothing more of a site an admin unpicks while the same call reads another, and hands over none of it", async () => {
    const shared = await connected("shared");
    await pickSites(shared, ["s1", "s2"]);
    const kept: string[] = [];
    beforeSiteItems = async (site) => {
      kept.push(site);
      await pickSites(shared, [site]);
    };
    try {
      await syncBrain([shared]);
    } finally {
      beforeSiteItems = undefined;
    }
    const { results } = await env.DB.prepare(
      "SELECT DISTINCT s.resource AS resource FROM connector_events AS e JOIN event_sources AS s ON s.id = e.source_id"
    ).all<{ resource: string }>();
    expect({
      reads: sent
        .filter(({ path }) => /\/sites\/[^/]+\/items$/u.test(path))
        .map(({ path }) => path),
      outboxed: results.map(({ resource }) => resource),
    }).toStrictEqual({
      reads: [`/v1/sites/${kept[0]}/items`],
      outboxed: [kept[0]],
    });
  });

  it("hands the Brain no event put off, and refuses an ack of the Brain's that puts one off or lets one expire", async () => {
    const personal = await connected("personal");
    await syncBrain([personal]);
    const ids = idsOf(await exports.default.takeBrainPages());
    const none = {
      done: [],
      failed: [],
      triggered: [],
      expired: [],
      rejected: [],
    };
    const refused = await Promise.all(
      [
        { ...none, triggered: ids },
        { ...none, expired: ids },
      ].map(async (ack) => {
        try {
          await exports.default.ackBrainPages(ack);
          return "settled";
        } catch (error) {
          return connectErrors.codeOf(error) ?? String(error);
        }
      })
    );
    const again = idsOf(await exports.default.takeBrainPages());
    await env.DB.prepare("UPDATE connector_events SET triggered_at = ?")
      .bind(Date.now())
      .run();
    expect({
      refused,
      again,
      putOff: idsOf(await exports.default.takeBrainPages()),
    }).toStrictEqual({
      refused: ["connect.invalid", "connect.invalid"],
      again: ids,
      putOff: [],
    });
  });

  it("never drops an event of the Brain's as one the workflows put off past its day", async () => {
    const personal = await connected("personal");
    await syncBrain([personal]);
    const ids = idsOf(await exports.default.takeBrainPages());
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE connector_events SET triggered_at = 1, created_at = 0"
      ),
      env.DB.prepare(
        "UPDATE connections SET status = 'needs_reauth' WHERE id = ?"
      ).bind(personal),
    ]);
    await exports.default.syncEventSources({ listeners: [], classesOn: [] });
    const { results } = await env.DB.prepare(
      "SELECT id FROM connector_events"
    ).all<{ id: string }>();
    expect({ ids, left: results.map(({ id }) => id) }).toStrictEqual({
      ids: [expect.any(String)],
      left: ids,
    });
  });

  it("tells of each sync source on a connection its app has rate limited for over a day, once each, when the workflow's is read first and the connection's pause answers the Brain's", async () => {
    const personal = await connected("personal");
    const pages = listener(personal, notesPages, "notes.list");
    const told = await limitedHours(async () => {
      await exports.default.syncEventSources({
        listeners: [pages],
        classesOn: [],
      });
      await syncBrain([personal]);
    }, 30);
    expect({
      sources: await sources(),
      told,
    }).toStrictEqual({
      sources: [
        `brain ${personal}:${notes}:`,
        `workflows ${personal}:${notesPages}:`,
      ],
      told: { byADay: {}, after: { [notes]: 1, [notesPages]: 1 } },
    });
  });

  it("tells of a workflow's sync source rate limited for over a day when the Brain's source on its connection is read first, pausing the connection", async () => {
    const personal = await connected("personal");
    const pages = listener(personal, notesPages, "notes.list");
    const told = await limitedHours(async () => {
      await syncBrain([personal]);
      await exports.default.syncEventSources({
        listeners: [pages],
        classesOn: [],
      });
    }, 30);
    expect({
      sources: await sources(),
      told,
    }).toStrictEqual({
      sources: [
        `brain ${personal}:${notes}:`,
        `workflows ${personal}:${notesPages}:`,
      ],
      told: { byADay: {}, after: { [notes]: 1, [notesPages]: 1 } },
    });
  });

  it.each(["brain", "workflows"] as const)(
    "tells of each sync source on a connection its app rate limits for over a day once each, though both read their changes with a relist's turn to come, the source read first the %s",
    async (first) => {
      const personal = await connected("personal");
      const pages = listener(personal, notesPages, "notes.list");
      const turns = await readBoth(personal, pages);
      const brain = async () => {
        await syncBrain([personal]);
      };
      const workflows = async () => {
        await exports.default.syncEventSources({
          listeners: [pages],
          classesOn: [],
        });
      };
      const told = await limitedHours(async () => {
        await (first === "brain" ? brain() : workflows());
        await (first === "brain" ? workflows() : brain());
      }, 30);
      expect({ turns, told }).toStrictEqual({
        turns: [true, true],
        told: { byADay: {}, after: { [notes]: 1, [notesPages]: 1 } },
      });
    }
  );

  it("tells of each sync source on a connection its app rate limits for over a day once each when the limit begins with both their relists due", async () => {
    const personal = await connected("personal");
    const pages = listener(personal, notesPages, "notes.list");
    const turns = await readBoth(personal, pages);
    await relistsDue(personal);
    const told = await limitedHours(async () => {
      await syncBrain([personal]);
      await exports.default.syncEventSources({
        listeners: [pages],
        classesOn: [],
      });
    }, 30);
    expect({ turns, told }).toStrictEqual({
      turns: [true, true],
      told: { byADay: {}, after: { [notes]: 1, [notesPages]: 1 } },
    });
  });

  it("never lets a workflow's listener start, stop, take or settle what the Brain reads, nor the Brain a workflow's", async () => {
    const personal = await connected("personal");
    const plainNotes = listener(personal, "sample-places/notes", "notes.list");
    await exports.default.syncEventSources({
      listeners: [plainNotes],
      classesOn: [],
    });
    await syncBrain([personal]);
    const started = await sourceIds();
    // A workflow's event, waiting in the outbox beside the Brain's page.
    const workflowEvent = crypto.randomUUID();
    await env.DB.prepare(
      "INSERT INTO connector_events (id, key, connection_id, event, attempts, retry_at, created_at) VALUES (?, ?, ?, ?, 0, 0, 0)"
    )
      .bind(
        workflowEvent,
        JSON.stringify([
          started[`workflows ${personal}:sample-places/notes:`],
          "w1",
        ]),
        personal,
        JSON.stringify({ type: "sample-places/notes" })
      )
      .run();
    // A workflow's listener naming the Brain's sync, as core's would.
    await exports.default.syncEventSources({
      listeners: [plainNotes, listener(personal, notes, "notes.list")],
      classesOn: [],
    });
    const forWorkflows = await exports.default.takeConnectorEvents();
    const forBrain = await exports.default.takeBrainPages();
    // Each acks the other's events as failed, as never to be taken, and as
    // done, the last try of each counted already.
    await env.DB.prepare("UPDATE connector_events SET attempts = ?")
      .bind(maxDeliveryAttempts - 1)
      .run();
    const brainIds = forBrain.map(({ id }) => id);
    const crossed = async (as: "done" | "failed" | "rejected") => {
      const none = {
        done: [],
        failed: [],
        triggered: [],
        expired: [],
        rejected: [],
      };
      await exports.default.ackConnectorEvents({ ...none, [as]: brainIds });
      await exports.default.ackBrainPages({ ...none, [as]: [workflowEvent] });
    };
    await crossed("failed");
    await crossed("rejected");
    await crossed("done");
    const workflowsAgain = await exports.default.takeConnectorEvents();
    const afterAcks = {
      forWorkflows: workflowsAgain.map(({ id }) => id),
      forBrain: recordsOf(await exports.default.takeBrainPages()),
    };
    const kept = await sourceIds();
    await syncBrain([]);
    expect({
      kept,
      forWorkflows: forWorkflows.map(({ id }) => id),
      forBrain: recordsOf(forBrain),
      afterAcks,
      left: await sources(),
    }).toStrictEqual({
      kept: started,
      forWorkflows: [workflowEvent],
      forBrain: ["n1", "n2"],
      afterAcks: { forWorkflows: [workflowEvent], forBrain: ["n1", "n2"] },
      left: [`workflows ${personal}:sample-places/notes:`],
    });
  });

  it("takes a sync's place over from the workflows only once their source stopped, its index erased, and lists it from the start", async () => {
    const personal = await connected("personal");
    // Read for the workflows under an earlier release, which declared the
    // sync as a plain one: its index holds the two notes as read.
    await readBefore("workflows", personal, notes, ["n1", "n2"]);
    await syncBrain([personal]);
    const whileHeld = await sources();
    // The workflows' reconcile stops it: no listener may read the Brain's
    // items.
    await exports.default.syncEventSources({ listeners: [], classesOn: [] });
    await syncBrain([personal]);
    expect({
      whileHeld,
      read: recordsOf(await exports.default.takeBrainPages()),
      reads: noteReads(),
    }).toStrictEqual({
      whileHeld: [`workflows ${personal}:${notes}:`],
      read: ["n1", "n2"],
      reads: ["/v1/notes"],
    });
  });

  it("hands a sync's place back to the workflows only once the Brain's source stopped, its index erased, and lists it from the start", async () => {
    const personal = await connected("personal");
    // Read for the Brain under an earlier release, which declared the
    // sync as one of Brain items.
    await readBefore("brain", personal, notesPages, ["n1", "n2"]);
    const pages = listener(personal, notesPages, "notes.list");
    await exports.default.syncEventSources({
      listeners: [pages],
      classesOn: [],
    });
    const whileHeld = await sources();
    // The Brain's reconcile stops it: it reads no sync of plain items.
    await syncBrain([personal]);
    const indexLeft = await heldIn(personal, notesPages);
    await exports.default.syncEventSources({
      listeners: [pages],
      classesOn: [],
    });
    expect({
      whileHeld,
      indexLeft,
      forWorkflows: recordsOf(await exports.default.takeConnectorEvents()),
      forBrain: typesOf(await exports.default.takeBrainPages()),
      left: await sources(),
    }).toStrictEqual({
      whileHeld: [`brain ${personal}:${notesPages}:`],
      indexLeft: [],
      forWorkflows: ["n1", "n2"],
      forBrain: [notes],
      left: [
        `brain ${personal}:${notes}:`,
        `workflows ${personal}:${notesPages}:`,
      ],
    });
  });

  it("gives each consumer its own room in the outbox: a full lane holds back only its own consumer's reads", async () => {
    const personal = await connected("personal");
    // The workflows' lane full: events of a source that ended since.
    await fillOutbox(personal, "ended-source", outboxMax);
    await syncBrain([personal]);
    const forBrain = recordsOf(await exports.default.takeBrainPages());
    // Then the Brain's lane full instead.
    await env.DB.prepare(
      "DELETE FROM connector_events WHERE id GLOB 'filler-*'"
    ).run();
    const ids = await sourceIds();
    await fillOutbox(
      personal,
      ids[`brain ${personal}:${notes}:`] ?? "",
      outboxMax
    );
    await exports.default.syncEventSources({
      listeners: [listener(personal, notesPages, "notes.list")],
      classesOn: [],
    });
    expect({
      forBrain,
      forWorkflows: recordsOf(await exports.default.takeConnectorEvents()),
    }).toStrictEqual({ forBrain: ["n1", "n2"], forWorkflows: ["n1", "n2"] });
  });

  it("drops a disconnected connection's events lane by lane, the workflows' recorded once with what went, the Brain's as its source stops", async () => {
    const personal = await connected("personal");
    await syncBrain([personal]);
    const [page] = await exports.default.takeBrainPages();
    // A workflow's event of a source that ended since.
    await fillOutbox(personal, "ended-source", 1);
    await exports.default.disconnect({ person: owner, connectionId: personal });
    // Two of the workflows' syncs at once.
    await Promise.all([
      exports.default.syncEventSources({ listeners: [], classesOn: [] }),
      exports.default.syncEventSources({ listeners: [], classesOn: [] }),
    ]);
    const afterWorkflows = await outboxed();
    await syncBrain([personal]);
    const events = await audit.events();
    expect({
      afterWorkflows,
      left: await outboxed(),
      recorded: events
        .filter(({ action }) =>
          ["connection.events.dropped", "connection.events.stopped"].includes(
            action
          )
        )
        .map(({ action, detail }) => [action, detail]),
    }).toStrictEqual({
      afterWorkflows: [page?.id],
      left: [],
      recorded: [
        ["connection.events.dropped", { reason: "disconnected", count: 1 }],
        [
          "connection.events.stopped",
          { type: notes, consumer: "brain", dropped: 1 },
        ],
      ],
    });
  });

  it("starts nothing on a client's connector named as a release's, a disconnected connection, or a person's whose erasure began, and hands over nothing they read", async () => {
    const erasing = someone("admin");
    const theirs = await connected("personal", erasing);
    const gone = await connected("personal");
    const client = await addConnection({
      provider: "sample-places",
      serverKind: "connector",
      server: "sample-places",
    });
    await syncBrain([theirs, gone]);
    const read = await sources();
    // A workflow's event of theirs, of a source that ended since.
    await fillOutbox(theirs, "ended-source", 1);
    await exports.default.disconnect({ person: owner, connectionId: gone });
    await exports.default.beginErasure({ ownerUserId: erasing.userId });
    const taken = {
      forBrain: await exports.default.takeBrainPages(),
      forWorkflows: await exports.default.takeConnectorEvents(),
    };
    await syncBrain([theirs, gone, client]);
    expect({
      read,
      taken,
      left: await sources(),
      index: await heldIn(theirs),
    }).toStrictEqual({
      read: [`brain ${theirs}:${notes}:`, `brain ${gone}:${notes}:`].toSorted(),
      taken: { forBrain: [], forWorkflows: [] },
      left: [],
      index: [],
    });
  });

  it("commits a page only once core acked it: taken again until then, read on once, however often acked", async () => {
    const personal = await connected("personal");
    await syncBrain([personal]);
    const first = await exports.default.takeBrainPages();
    const again = await exports.default.takeBrainPages();
    // A sync before the ack reads nothing more.
    await syncBrain([personal]);
    const beforeAck = noteReads();
    const done = {
      done: first.map(({ id }) => id),
      failed: [],
      triggered: [],
      expired: [],
      rejected: [],
    };
    await exports.default.ackBrainPages(done);
    await exports.default.ackBrainPages(done);
    await syncBrain([personal]);
    const next = await exports.default.takeBrainPages();
    expect({
      first: recordsOf(first),
      again: again.map(({ id }) => id),
      beforeAck,
      next: recordsOf(next),
      reads: noteReads(),
    }).toStrictEqual({
      first: ["n1", "n2"],
      again: first.map(({ id }) => id),
      beforeAck: ["/v1/notes"],
      next: ["n3"],
      reads: ["/v1/notes", "/v1/notes?from=2"],
    });
  });

  it("commits nothing of a page whose source stopped between its take and its ack, and lists from the start where the Brain reads again", async () => {
    const personal = await connected("personal");
    await syncBrain([personal]);
    const taken = await exports.default.takeBrainPages();
    await syncBrain([]);
    await exports.default.ackBrainPages({
      done: taken.map(({ id }) => id),
      failed: [],
      triggered: [],
      expired: [],
      rejected: [],
    });
    const stopped = await sources();
    await syncBrain([personal]);
    const events = await audit.events();
    expect({
      stopped,
      relisted: recordsOf(await exports.default.takeBrainPages()),
      reads: noteReads(),
      recorded: events
        .filter(({ action }) => action.startsWith("connection.events.st"))
        .map(({ action, detail }) => [action, detail]),
    }).toStrictEqual({
      stopped: [],
      relisted: ["n1", "n2"],
      reads: ["/v1/notes", "/v1/notes"],
      // Each the Brain's, for core to tell no trigger's owner of it.
      recorded: [
        ["connection.events.started", { type: notes, consumer: "brain" }],
        [
          "connection.events.stopped",
          { type: notes, consumer: "brain", dropped: 1 },
        ],
        ["connection.events.started", { type: notes, consumer: "brain" }],
      ],
    });
  });

  it("erases the index of every Brain source of a person erased, with their sources", async () => {
    const erased = someone("admin");
    const personal = await connected("personal", erased);
    await syncBrain([personal]);
    const taken = await exports.default.takeBrainPages();
    await exports.default.ackBrainPages({
      done: taken.map(({ id }) => id),
      failed: [],
      triggered: [],
      expired: [],
      rejected: [],
    });
    const held = await heldIn(personal);
    await exports.default.erasePersonal({ ownerUserId: erased.userId });
    expect({
      held: held.includes("records"),
      left: await heldIn(personal),
      sources: await sources(),
    }).toStrictEqual({ held: true, left: [], sources: [] });
  });

  it("reads the content of a page core took before it acks it, and after, never of a note no page told core", async () => {
    const personal = await connected("personal");
    await syncBrain([personal]);
    const taken = await exports.default.takeBrainPages();
    const beforeAck = await contentOf(personal, ["n1", "n2", "n3"]);
    await exports.default.ackBrainPages({
      done: idsOf(taken),
      failed: [],
      triggered: [],
      expired: [],
      rejected: [],
    });
    expect({
      beforeAck,
      afterAck: await contentOf(personal, ["n2"]),
      reads: textReads(),
    }).toStrictEqual({
      beforeAck: { contents: texts(["n1", "n2"]), notHeld: ["n3"] },
      afterAck: { contents: texts(["n2"]), notHeld: [] },
      reads: ["/v1/texts/n1", "/v1/texts/n2", "/v1/texts/n2"],
    });
  });

  it("reads nothing of another source's page core took", async () => {
    const mine = await connected("personal");
    const theirs = await connected("personal", owner, otherKey);
    await syncBrain([mine, theirs]);
    const taken = await exports.default.takeBrainPages();
    expect({
      taken: recordsOf(taken).toSorted(),
      mine: await contentOf(mine, ["b1", "n1"]),
      theirs: await contentOf(theirs, ["n1", "b1"]),
      reads: textReads(),
    }).toStrictEqual({
      taken: ["b1", "b2", "n1", "n2"],
      mine: { contents: texts(["n1"]), notHeld: ["b1"] },
      theirs: { contents: texts(["b1"]), notHeld: ["n1"] },
      reads: ["/v1/texts/n1", "/v1/texts/b1"],
    });
  });

  it("reads nothing of a page the workflows' lane holds of a sync of Brain items, read for them under an earlier release", async () => {
    const personal = await connected("personal");
    const source = await readBefore("workflows", personal, notes, ["n1"]);
    // Its next page staged and kept for the workflows, as that release did.
    const index = syncIndex(env, {
      connectionId: personal,
      feed: notes,
      place: "",
    });
    const at = await index.checkpoint("listing");
    const staged = await index.stage({
      source,
      stream: "listing",
      from: at.checkpoint,
      after: at.after,
      records: [{ id: "n3", hash: await recordHash(noteRecord("n3")) }],
      deleted: [],
      checkpoint: null,
      hasMore: false,
      leaseEnds: Date.now() + 60_000,
      readAt: Date.now(),
      whole: true,
    });
    if (staged.outcome !== "staged") {
      throw new Error(`Not staged: ${staged.outcome}`);
    }
    await env.DB.prepare(
      "INSERT INTO connector_events (id, key, connection_id, event, retry_at, created_at) VALUES (?, ?, ?, '{}', 0, 0)"
    )
      .bind(
        crypto.randomUUID(),
        JSON.stringify([source, `${staged.pageId}.1`]),
        personal
      )
      .run();
    expect({
      read: await contentOf(personal, ["n1", "n3"]),
      reads: textReads(),
    }).toStrictEqual({ read: "sync.not_found", reads: [] });
  });

  it("reads nothing of a shared connection's own notes, though a source of them is left from an earlier release", async () => {
    const shared = await connected("shared");
    await readBefore("brain", shared, notes, ["n1"]);
    expect({
      read: await contentOf(shared, ["n1"]),
      reads: textReads(),
    }).toStrictEqual({ read: "sync.not_found", reads: [] });
  });

  it("hands core nothing of a site an admin unpicked while its page waited, reads nothing of it, and drops the page as the next sync stops its source", async () => {
    const shared = await connected("shared");
    await pickSites(shared, ["s1"]);
    await syncBrain([shared]);
    const site = { type: "sample-places/brain-sites", place: "s1" };
    const picked = await contentOf(shared, ["i1"], exports.default, site);
    const waiting = await outboxed();
    await pickSites(shared, []);
    const taken = await exports.default.takeBrainPages();
    const unpicked = await contentOf(shared, ["i1"], exports.default, site);
    await syncBrain([shared]);
    expect({
      picked,
      waiting: waiting.length,
      taken: idsOf(taken),
      unpicked,
      left: await outboxed(),
      sources: await sources(),
      reads: textReads(),
    }).toStrictEqual({
      picked: { contents: texts(["i1"]), notHeld: [] },
      waiting: 1,
      taken: [],
      unpicked: "sync.not_found",
      left: [],
      sources: [],
      reads: ["/v1/sites/s1/texts/i1"],
    });
  });

  it("reads nothing of a source of a sync the release now declares of listed places, though an admin picked its place before", async () => {
    const shared = await connected("shared");
    const folders = "sample-places/brain-folders";
    await readBefore("brain", shared, folders, ["f1"], "inbox");
    await env.DB.prepare(
      "INSERT INTO sync_picks (connection_id, feed, place, picked_at) VALUES (?, 'brain-folders', 'inbox', 0)"
    )
      .bind(shared)
      .run();
    expect({
      read: await contentOf(shared, ["f1"], exports.default, {
        type: folders,
        place: "inbox",
      }),
      reads: textReads(),
    }).toStrictEqual({ read: "sync.not_found", reads: [] });
  });

  it("reads nothing of a page core rejected or that failed too often, and its page again once it is read and handed over again", async () => {
    const personal = await connected("personal");
    await syncBrain([personal]);
    await exports.default.ackBrainPages({
      done: [],
      failed: [],
      rejected: idsOf(await exports.default.takeBrainPages()),
      triggered: [],
      expired: [],
    });
    const rejected = await contentOf(personal, ["n1"]);
    await syncBrain([personal]);
    const again = await exports.default.takeBrainPages();
    const readAgain = await contentOf(personal, ["n1"]);
    await env.DB.prepare("UPDATE connector_events SET attempts = ?")
      .bind(maxDeliveryAttempts - 1)
      .run();
    await exports.default.ackBrainPages({
      done: [],
      failed: idsOf(again),
      triggered: [],
      expired: [],
      rejected: [],
    });
    expect({
      rejected,
      readAgain,
      givenUp: await contentOf(personal, ["n1"]),
      left: await outboxed(),
      reads: textReads(),
    }).toStrictEqual({
      rejected: { contents: [], notHeld: ["n1"] },
      readAgain: { contents: texts(["n1"]), notHeld: [] },
      givenUp: { contents: [], notHeld: ["n1"] },
      left: [],
      reads: ["/v1/texts/n1"],
    });
  });

  it("reads nothing of a page core took once its source stopped, or once its owner's erasure began", async () => {
    const erasing = someone("admin");
    const theirs = await connected("personal", erasing);
    const stopped = await connected("personal");
    await syncBrain([theirs, stopped]);
    const taken = await exports.default.takeBrainPages();
    await syncBrain([theirs]);
    await exports.default.beginErasure({ ownerUserId: erasing.userId });
    expect({
      taken: recordsOf(taken),
      stopped: await contentOf(stopped, ["n1"]),
      erasing: await contentOf(theirs, ["n1"]),
      reads: textReads(),
    }).toStrictEqual({
      taken: ["n1", "n2", "n1", "n2"],
      stopped: "sync.not_found",
      erasing: "sync.not_found",
      reads: [],
    });
  });

  it("answers a read its page's ack overtakes from the index's records, one its page's discard overtakes as not held, and one between the ack's removal and its commit as not held until the commit lands", async () => {
    const acked = await connected("personal");
    const rejected = await connected("personal");
    const committing = await connected("personal");
    await syncBrain([acked, rejected, committing]);
    const taken = await exports.default.takeBrainPages();
    const overAck = await contentOf(
      acked,
      ["n1"],
      overtakenBy({
        done: idsOn(taken, acked),
        failed: [],
        triggered: [],
        expired: [],
        rejected: [],
      })
    );
    const overDiscard = await contentOf(
      rejected,
      ["n1"],
      overtakenBy({
        done: [],
        failed: [],
        rejected: idsOn(taken, rejected),
        triggered: [],
        expired: [],
      })
    );
    let betweenRemovalAndCommit: unknown;
    await steeredIndexes({
      commit: async (own, args) => {
        betweenRemovalAndCommit = await contentOf(committing, ["n1"]);
        return await own(...args);
      },
    }).ackBrainPages({
      done: idsOn(taken, committing),
      failed: [],
      triggered: [],
      expired: [],
      rejected: [],
    });
    expect({
      overAck,
      overDiscard,
      betweenRemovalAndCommit,
      committed: await contentOf(committing, ["n1"]),
    }).toStrictEqual({
      overAck: { contents: texts(["n1"]), notHeld: [] },
      overDiscard: { contents: [], notHeld: ["n1"] },
      betweenRemovalAndCommit: { contents: [], notHeld: ["n1"] },
      committed: { contents: texts(["n1"]), notHeld: [] },
    });
  });

  it("reads the content of a relist's page core took, a note new since the listing included, and none once core rejects it as the read goes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const personal = await connected("personal");
    await clearOfRelists(personal);
    await runs(personal, 3);
    await pastRelistTime(personal);
    notePages.first = { ids: ["n1", "n2", "n4"], next: "2" };
    await syncBrain([personal]);
    const relist = await exports.default.takeBrainPages();
    expect({
      relist: partsOf(relist),
      whileTaken: await contentOf(personal, ["n4"]),
      overReject: await contentOf(
        personal,
        ["n4"],
        overtakenBy({
          done: [],
          failed: [],
          rejected: idsOf(relist),
          triggered: [],
          expired: [],
        })
      ),
    }).toStrictEqual({
      relist: [["listing", true, ["n4"], []]],
      whileTaken: { contents: texts(["n4"]), notHeld: [] },
      overReject: { contents: [], notHeld: ["n4"] },
    });
  });

  it("tells each part of the Brain's pages its stream and whether more of it follow: a listing's, the changes', a relist's as a listing's, and the deletions after it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const personal = await connected("personal");
    const listing = await runs(personal, 2);
    notePages.end = { ids: ["n5"], next: null };
    const changes = await runs(personal, 1);
    notePages = { first: { ids: ["n1", "n2"], next: "2" } };
    await pastRelistTime(personal);
    expect({ listing, changes, relist: await runs(personal, 6) }).toStrictEqual(
      {
        listing: [
          ["listing", true, ["n1", "n2"], []],
          ["listing", false, ["n3"], []],
        ],
        changes: [["changes", false, ["n5"], []]],
        // Its first page, nothing in it changed, is told nothing; its end
        // is, with nothing in it changed too.
        relist: [
          ["listing", false, [], []],
          ["deletions", false, [], ["n3", "n5"]],
        ],
      }
    );
  });

  it("reads a page of the changes and then one of the relist a run, so a relist takes a run a page, never two", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    notePages = {
      first: { ids: ["n1"], next: "2" },
      "2": { ids: ["n2"], next: "3" },
      "3": { ids: ["n3"], next: null },
    };
    const personal = await connected("personal");
    await clearOfRelists(personal);
    await runs(personal, 4);
    await pastRelistTime(personal);
    const relist = [];
    for (let at = 0; at < 4; at += 1) {
      const before = noteReads().length;
      // oxlint-disable-next-line no-await-in-loop -- a run at a time
      const told = await run(personal);
      relist.push({ read: noteReads().slice(before), told });
      vi.setSystemTime(Date.now() + pollIntervalMs);
    }
    expect(relist).toStrictEqual([
      { read: ["/v1/notes"], told: [] },
      { read: ["/v1/notes?from=end", "/v1/notes?from=2"], told: [] },
      {
        read: ["/v1/notes?from=end", "/v1/notes?from=3"],
        told: [["listing", false, [], []]],
      },
      { read: ["/v1/notes?from=end"], told: [] },
    ]);
  });

  it("hands the Brain again at the relist each item that names its readers once the account they name the connection's by changes, and no other", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const personal = await connected("personal");
    const accountId = await env.DB.prepare(
      "SELECT account_id FROM connections WHERE id = ?"
    )
      .bind(personal)
      .first<string>("account_id");
    // Shared with a colleague, and with the account itself: core tells
    // the owner's own files from shared ones by the account's ID.
    sharedNotes = { n1: ["colleague", String(accountId)] };
    const listing = await runs(personal, 2);
    await pastRelistTime(personal);
    const unchanged = await runs(personal, 6);
    // A renewal confirms the account as another subject: what n1's
    // readers name the owner by no longer matches it.
    await env.DB.prepare("UPDATE connections SET account_id = ? WHERE id = ?")
      .bind("account-renewed", personal)
      .run();
    await pastRelistTime(personal);
    expect({
      listing,
      unchanged,
      renewed: await runs(personal, 6),
    }).toStrictEqual({
      listing: [
        ["listing", true, ["n1", "n2"], []],
        ["listing", false, ["n3"], []],
      ],
      unchanged: [["listing", false, [], []]],
      renewed: [
        ["listing", true, ["n1"], []],
        ["listing", false, [], []],
      ],
    });
  });

  it("commits an item core withholds from the page it took with no hash, still readable, and hands it again at the relist, and none it names by another page's sequence", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const personal = await connected("personal");
    await syncBrain([personal]);
    const taken = await exports.default.takeBrainPages();
    const { sequence: held } = brainEventSchema.parse(
      JSON.parse(String(taken[0]?.event))
    ).payload;
    const withhold = async (sequence: number, ids: string[]) => {
      try {
        await exports.default.withholdSyncRecords({
          connectionId: personal,
          type: notes,
          place: "",
          sequence,
          ids,
        });
        return "withheld";
      } catch (error) {
        return syncErrors.codeOf(error) ?? String(error);
      }
    };
    // A run whose lease ran out, naming a page that is no longer the one
    // held, and the run that holds it.
    const stale = await withhold(held + 1, ["n1"]);
    const withheld = await withhold(held, ["n2"]);
    await exports.default.ackBrainPages({
      done: idsOf(taken),
      failed: [],
      triggered: [],
      expired: [],
      rejected: [],
    });
    const rest = await runs(personal, 1);
    const readable = await contentOf(personal, ["n2"]);
    await pastRelistTime(personal);
    expect({
      stale,
      withheld,
      listing: partsOf(taken),
      rest,
      readable,
      relist: await runs(personal, 6),
    }).toStrictEqual({
      stale: "sync.not_found",
      withheld: "withheld",
      listing: [["listing", true, ["n1", "n2"], []]],
      rest: [["listing", false, ["n3"], []]],
      readable: { contents: texts(["n2"]), notHeld: [] },
      relist: [
        ["listing", true, ["n2"], []],
        ["listing", false, [], []],
      ],
    });
  });

  it("keeps when its source began leaving records out across a listing's end that told the Brain nothing changed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const personal = await connected("personal");
    notePages["2"] = { ids: [], next: null };
    await runs(personal, 1);
    // As a read that left a record out would have set it.
    const since = Date.now() - pollIntervalMs;
    await env.DB.prepare("UPDATE event_sources SET dropping_since = ?")
      .bind(since)
      .run();
    const end = await runs(personal, 1);
    const row = await env.DB.prepare(
      "SELECT dropping_since FROM event_sources"
    ).first<{ dropping_since: number | null }>();
    expect({ end, droppingSince: row?.dropping_since }).toStrictEqual({
      end: [["listing", false, [], []]],
      droppingSince: since,
    });
  });

  it("tells core a listing is complete only when the index can delete what it didn't see", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const personal = await connected("personal");
    const listing = await endsOf(personal, 2);
    // A relist that reads a note with no ID it can be named by.
    notePages = { first: { ids: ["n1", ""], next: null } };
    await pastRelistTime(personal);
    const cut = await endsOf(personal, 3);
    notePages = {};
    await pastRelistTime(personal);
    const empty = await endsOf(personal, 3);
    notePages = { first: { ids: ["n1"], next: null } };
    await pastRelistTime(personal);
    const whole = await endsOf(personal, 3);
    expect({ listing, cut, empty, whole }).toStrictEqual({
      listing: [
        ["listing", true, false, []],
        ["listing", false, true, []],
      ],
      cut: [["listing", false, false, []]],
      empty: [["listing", false, false, []]],
      whole: [
        ["listing", false, true, []],
        ["deletions", false, false, ["n2", "n3"]],
      ],
    });
  });

  it("keeps an empty notes listing unconfirmed even after another empty relist", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const personal = await connected("personal");
    notePages = {};
    const first = await endsOf(personal, 1);
    await pastRelistTime(personal);
    const repeated = await endsOf(personal, 3);
    expect({ first, repeated }).toStrictEqual({
      first: [["listing", false, false, []]],
      repeated: [["listing", false, false, []]],
    });
  });

  it("tells a first listing's end though its last page holds nothing, never a page of changes that holds nothing, and a relist that saw nothing as a gap, deleting nothing", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const personal = await connected("personal");
    await clearOfRelists(personal);
    notePages["2"] = { ids: [], next: null };
    const listing = await runs(personal, 3);
    notePages = {};
    await pastRelistTime(personal);
    const relist = await runs(personal, 3);
    const events = await audit.events();
    expect({
      listing,
      relist,
      gaps: events
        .filter(({ action }) => action === "connection.events.truncated")
        .map(({ detail }) => detail),
    }).toStrictEqual({
      listing: [
        ["listing", true, ["n1", "n2"], []],
        ["listing", false, [], []],
      ],
      relist: [["listing", false, [], []]],
      gaps: [
        { type: notes, consumer: "brain", emptyListing: true, records: 2 },
      ],
    });
  });

  it("syncBrainDelta wakes quiet personal sources immediately while respecting rate-limit, failure, and ownership boundaries", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const colleague = {
      ...owner,
      userId: "user-colleague",
      email: "colleague@acme.test",
    };
    const personal = await connected("personal", owner, "owner-key");
    const otherPersonal = await connected(
      "personal",
      colleague,
      "colleague-key"
    );
    const shared = await connected("shared", owner, "shared-key");
    await pickSites(shared, ["s1"]);

    await clearOfRelists(personal);
    // Drain initial listing for owner's personal connection so it enters quiet backoff.
    await runs(personal, 4);
    await syncBrain([personal, otherPersonal, shared]);

    // Put owner's source deep into quiet backoff (15 min ahead), colleague's due now.
    const now = Date.now();
    await env.DB.prepare(
      "UPDATE event_sources SET quiet = 5, poll_at = ?, failures = 0, limited_since = NULL WHERE connection_id = ? AND type = ?"
    )
      .bind(now + 15 * 60_000, personal, notes)
      .run();

    // Add a new note that the connector returns on its next delta poll (`from=end`).
    notePages.end = { ids: ["n4"], next: null };

    // Owner's delta sync wakes ONLY their quiet personal source, never colleague's or shared's.
    const woken = await exports.default.syncBrainDelta({
      ownerUserId: owner.userId,
      connections: [personal, otherPersonal, shared],
      syncs: [notes],
    });
    const wokenParts = partsOf(woken.pages);
    await exports.default.ackBrainPages({
      done: idsOf(woken.pages),
      failed: [],
      triggered: [],
      expired: [],
      rejected: [],
    });

    // Put owner's source in rate-limited backoff (`limited_since` set): delta MUST NOT wake or poll it.
    notePages.end = { ids: ["n5"], next: null };
    await env.DB.prepare(
      "UPDATE event_sources SET poll_at = ?, limited_since = ? WHERE connection_id = ? AND type = ?"
    )
      .bind(now + 10 * 60_000, now, personal, notes)
      .run();
    const whileLimited = await exports.default.syncBrainDelta({
      ownerUserId: owner.userId,
      connections: [personal],
      syncs: [notes],
    });

    // Put owner's source in failure backoff (`failures > 0`): delta MUST NOT wake or poll it.
    await env.DB.prepare(
      "UPDATE event_sources SET poll_at = ?, limited_since = NULL, failures = 2 WHERE connection_id = ? AND type = ?"
    )
      .bind(now + 10 * 60_000, personal, notes)
      .run();
    const whileFailing = await exports.default.syncBrainDelta({
      ownerUserId: owner.userId,
      connections: [personal],
      syncs: [notes],
    });

    // Source currently leased by an in-flight regular sync (`leased_until` its
    // `poll_at`): delta MUST NOT break the active lease or double-poll it.
    await env.DB.prepare(
      "UPDATE event_sources SET poll_at = ?1, leased_until = ?1, read_at = ?2, limited_since = NULL, failures = 0, quiet = 0 WHERE connection_id = ?3 AND type = ?4"
    )
      .bind(now + 90_000, now - 10 * 60_000, personal, notes)
      .run();
    const whileLeased = await exports.default.syncBrainDelta({
      ownerUserId: owner.userId,
      connections: [personal],
      syncs: [notes],
    });

    // The same moment, but only when it is next due: read now all the same.
    await env.DB.prepare(
      "UPDATE event_sources SET leased_until = ? WHERE connection_id = ? AND type = ?"
    )
      .bind(now - 60_000, personal, notes)
      .run();
    const dueSoon = await exports.default.syncBrainDelta({
      ownerUserId: owner.userId,
      connections: [personal],
      syncs: [notes],
    });

    // Both need signing in again: the owner is told of theirs alone.
    await env.DB.prepare(
      "UPDATE connections SET status = 'needs_reauth' WHERE id IN (?, ?, ?)"
    )
      .bind(personal, otherPersonal, shared)
      .run();
    const signedOut = await exports.default.syncBrainDelta({
      ownerUserId: owner.userId,
      connections: [personal, otherPersonal, shared],
      syncs: [notes],
    });

    expect({
      signedOut: { polled: signedOut.polled, behind: signedOut.behind },
      wokenPolled: woken.polled,
      wokenParts,
      wokenBehind: woken.behind,
      whileLimited: {
        polled: whileLimited.polled,
        pages: whileLimited.pages.length,
      },
      whileFailing: {
        polled: whileFailing.polled,
        pages: whileFailing.pages.length,
      },
      whileLeased: {
        polled: whileLeased.polled,
        pages: whileLeased.pages.length,
        behind: whileLeased.behind,
      },
      dueSoon: {
        polled: dueSoon.polled,
        parts: partsOf(dueSoon.pages),
        behind: dueSoon.behind,
      },
    }).toStrictEqual({
      signedOut: { polled: 0, behind: [personal] },
      wokenPolled: 1,
      wokenParts: [["changes", false, ["n4"], []]],
      // Never another person's connection, or a shared one.
      wokenBehind: [],
      whileLimited: { polled: 0, pages: 0 },
      whileFailing: { polled: 0, pages: 0 },
      whileLeased: { polled: 0, pages: 0, behind: [personal] },
      dueSoon: {
        polled: 1,
        parts: [["changes", false, ["n5"], []]],
        behind: [],
      },
    });
  });

  it("tells core of a rate limit, polling what is due or asked for a listing's next page", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const personal = await connected("personal");
    await clearOfRelists(personal);
    await runs(personal, 1);
    notesLimited = true;
    const delta = await exports.default
      .syncBrainDelta({
        ownerUserId: owner.userId,
        connections: [personal],
        syncs: [notes],
        listing: true,
      })
      .finally(() => {
        notesLimited = false;
      });
    const limited = await connected("personal", owner, limitedKey);
    const { polled } = await exports.default.syncBrainSources({
      connections: [limited],
      syncs: [notes],
      dropped: [],
    });
    expect({ due: polled?.limited, next: delta.limited }).toStrictEqual({
      due: ["sample-places"],
      next: true,
    });
  });

  it("reads on in a listing from the start when asked for listings alone, never in a relist's changes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const personal = await connected("personal");
    await clearOfRelists(personal);
    const readOn = async () => {
      const { polled, pages, notListing } =
        await exports.default.syncBrainDelta({
          ownerUserId: owner.userId,
          connections: [personal],
          syncs: [notes],
          listing: true,
        });
      await exports.default.ackBrainPages({
        done: idsOf(pages),
        failed: [],
        triggered: [],
        expired: [],
        rejected: [],
      });
      return { polled, parts: partsOf(pages), notListing };
    };
    const first = await runs(personal, 1);
    const listing = await readOn();
    await runs(personal, 2);
    // The relist's first page, with one more to come.
    notePages.first = { ids: ["n1", "n2", "n9"], next: "2" };
    await pastRelistTime(personal);
    const relist = await runs(personal, 1);
    expect({
      first,
      listing,
      relist,
      besideRelist: await readOn(),
    }).toStrictEqual({
      first: [["listing", true, ["n1", "n2"], []]],
      listing: {
        polled: 1,
        parts: [["listing", false, ["n3"], []]],
        notListing: undefined,
      },
      relist: [["listing", true, ["n9"], []]],
      besideRelist: { polled: 0, parts: [], notListing: true },
    });
  });

  it("declines a listing read for a removed, foreign, shared or erased source without touching its index", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const colleague = {
      ...owner,
      userId: "user-colleague-listing",
      email: "colleague-listing@acme.test",
    };
    const erasedUser = {
      ...owner,
      userId: "user-erased-listing",
      email: "erased-listing@acme.test",
    };
    const removed = await connected("personal", owner, "removed-key");
    const otherPersonal = await connected("personal", colleague, "other-key");
    const shared = await connected("shared", owner, "shared-listing-key");
    const erased = await connected("personal", erasedUser, "erased-key");
    await pickSites(shared, ["s1"]);
    await runs(removed, 1);
    await runs(otherPersonal, 1);
    await runs(erased, 1);
    await syncBrain([otherPersonal, shared, erased]);
    const now = Date.now();
    // Pausing another person's connection must never surface as a pause for owner.
    await env.DB.prepare(
      "INSERT INTO connection_tokens (connection_id, sealed, access_expires_at, generation, updated_at, paused_until) VALUES (?, '', ?, 0, ?, ?) ON CONFLICT (connection_id) DO UPDATE SET paused_until = excluded.paused_until"
    )
      .bind(otherPersonal, now + 60_000, now, now + 60_000)
      .run();
    await env.DB.prepare(
      "INSERT INTO erased_people (user_id, began_at) VALUES (?, ?)"
    )
      .bind(erasedUser.userId, now)
      .run();

    let standingCalls = 0;
    const api = steeredIndexes({
      standing: async (own, args) => {
        standingCalls += 1;
        return await own(...args);
      },
    });
    const ask = async (
      ownerUserId: string,
      connectionId: string,
      sync: string
    ) =>
      await api.syncBrainDelta({
        ownerUserId,
        connections: [connectionId],
        syncs: [sync],
        listing: true,
      });

    const [whenRemoved, whenOther, whenShared, whenErased] = await Promise.all([
      ask(owner.userId, removed, notes),
      ask(owner.userId, otherPersonal, notes),
      ask(owner.userId, shared, "sample-places/brain-sites"),
      ask(erasedUser.userId, erased, notes),
    ]);
    const expected = { polled: 0, pages: [], behind: [], notListing: true };
    expect({
      standingCalls,
      whenRemoved,
      whenOther,
      whenShared,
      whenErased,
    }).toStrictEqual({
      standingCalls: 0,
      whenRemoved: expected,
      whenOther: expected,
      whenShared: expected,
      whenErased: expected,
    });
  });

  it("reports a connection paused between passes in a listing read without asking the vendor", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const personal = await connected("personal");
    await clearOfRelists(personal);
    await runs(personal, 1);
    const now = Date.now();
    await env.DB.prepare(
      "INSERT INTO connection_tokens (connection_id, sealed, access_expires_at, generation, updated_at, paused_until) VALUES (?, '', ?, 0, ?, ?) ON CONFLICT (connection_id) DO UPDATE SET paused_until = excluded.paused_until"
    )
      .bind(personal, now + 60_000, now, now + 60_000)
      .run();

    const before = sent.length;
    const whilePaused = await exports.default.syncBrainDelta({
      ownerUserId: owner.userId,
      connections: [personal],
      syncs: [notes],
      listing: true,
    });
    const sentWhilePaused = sent.length - before;

    // Once the pause expires, the listing reads on normally.
    await env.DB.prepare(
      "UPDATE connection_tokens SET paused_until = ? WHERE connection_id = ?"
    )
      .bind(now - 1000, personal)
      .run();
    const afterPause = await exports.default.syncBrainDelta({
      ownerUserId: owner.userId,
      connections: [personal],
      syncs: [notes],
      listing: true,
    });
    await exports.default.ackBrainPages({
      done: idsOf(afterPause.pages),
      failed: [],
      triggered: [],
      expired: [],
      rejected: [],
    });

    expect({
      sentWhilePaused,
      whilePaused,
      afterPause: {
        polled: afterPause.polled,
        parts: partsOf(afterPause.pages),
        paused: afterPause.paused,
        limited: afterPause.limited,
      },
    }).toStrictEqual({
      sentWhilePaused: 0,
      whilePaused: {
        polled: 0,
        pages: [],
        behind: [personal],
        limited: true,
        paused: true,
      },
      afterPause: {
        polled: 1,
        parts: [["listing", false, ["n3"], []]],
        paused: undefined,
        limited: undefined,
      },
    });
  });

  it("answers where each source of the Brain's stands in one call, its failures, its connection to connect again, rate limit, next read and last whole one, of the connections asked for alone, never what the app said, nor a workflow's source or a disconnected connection's", async () => {
    const began = Date.now();
    vi.useFakeTimers({ toFake: ["Date"], now: began });
    const listed = await connected("personal");
    const failing = await connected("personal", owner, failingKey);
    const limited = await connected("personal", owner, limitedKey);
    const gone = await connected("personal");
    const signedOut = await connected("personal");
    // Three runs of core's clock: the listing, on two pages, read and
    // committed to its end; the others failing, or rate limited, all along.
    for (let at = 0; at < 3; at += 1) {
      vi.setSystemTime(Date.now() + pollIntervalMs);
      // oxlint-disable-next-line no-await-in-loop -- a run at a time
      await syncBrain([listed, failing, limited, gone, signedOut]);
      // oxlint-disable-next-line no-await-in-loop -- a run at a time
      const taken = await exports.default.takeBrainPages();
      // oxlint-disable-next-line no-await-in-loop -- a run at a time
      await exports.default.ackBrainPages({
        done: idsOf(taken),
        failed: [],
        triggered: [],
        expired: [],
        rejected: [],
      });
    }
    const read = Date.now();
    await readBefore("workflows", listed, notesPages, []);
    await exports.default.disconnect({ person: owner, connectionId: gone });
    // Marked as credentials/tokens.ts `markDead` marks it; then read on as
    // before.
    await env.DB.prepare(
      "UPDATE connections SET status = 'needs_reauth', updated_at = ? WHERE id = ?"
    )
      .bind(read, signedOut)
      .run();
    vi.setSystemTime(Date.now() + pollIntervalMs);
    await syncBrain([listed, failing, limited, signedOut]);

    const states = await exports.default.brainSyncStates();
    const within = (time: number | null) =>
      time !== null && time > began && time <= read + pollIntervalMs;
    const of = (connection: string) =>
      states
        .filter(({ connectionId }) => connectionId === connection)
        .map((state) => ({
          provider: state.provider,
          feed: state.feed,
          place: state.place,
          failedAt: state.failedAt === null ? null : within(state.failedAt),
          inactiveAt: state.inactiveAt,
          limitedSince:
            state.limitedSince === null ? null : within(state.limitedSince),
          pollAt: typeof state.pollAt,
          readAt: within(state.readAt),
        }));
    const source = {
      provider: "sample-places",
      feed: "brain-notes",
      place: "",
      failedAt: null,
      inactiveAt: null,
      limitedSince: null,
      pollAt: "number",
      readAt: true,
    };

    expect({
      listed: of(listed),
      failing: of(failing),
      limited: of(limited),
      gone: of(gone),
      signedOut: of(signedOut),
      ofOne: await exports.default.brainSyncStates([failing]),
      said: JSON.stringify(states).includes("jane.doe"),
    }).toStrictEqual({
      listed: [source],
      failing: [{ ...source, failedAt: true, readAt: false }],
      limited: [{ ...source, limitedSince: true, readAt: false }],
      gone: [],
      signedOut: [{ ...source, inactiveAt: read }],
      ofOne: states.filter(({ connectionId }) => connectionId === failing),
      said: false,
    });
  });
});
