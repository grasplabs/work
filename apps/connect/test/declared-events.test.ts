import {
  droppedEventsMetaKey,
  maxEventCursorBytes,
} from "@grasp-os/runtime/connector";
import type { EventListener } from "@grasp-os/shared/connect";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { connectionIdSchema } from "@grasp-os/shared/ids";
import { env, exports } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { z } from "zod";

import { connections, connectionTokens } from "../src/db/schema.ts";
import { pollTimeoutMs } from "../src/declared-events.ts";
import {
  failedLimit,
  outboxMax,
  pollIntervalMs,
  readsPerSync,
  syncTimeMs,
} from "../src/events.ts";
import {
  auditEvents,
  classesNow,
  connectAccount,
  connectWith,
  ownAccount,
  someone,
} from "./connect.ts";
import { invoiceMail } from "./fixtures/graph-events.ts";
import {
  sampleDealsHeader,
  sampleDealsHost,
} from "./fixtures/sample-deals/app.ts";
import { graphEventsFake } from "./graph-events-fake.ts";
import type { GraphEventsFake } from "./graph-events-fake.ts";
import { fakeInternet } from "./internet.ts";
import { fakeProviders } from "./oauth-provider.ts";

// Events a release's connector declares (MCP's Events extension), as
// core's clock drives connect to listen for them: each poll runs in a
// fresh isolate of the connector, held to the event's read action, and
// what it answers is kept only once checked. `sample-deals` is a CRM's
// connector built on the SDK, whose `deal.won` polls its deals;
// `sample-relay` is the same app's manifest run by code that answers a
// poll with whatever its vendor says (test/global-setup.ts), for what no
// connector built on the SDK would answer. The ways it can go wrong first:
// hearing past the permission's read action or resource, a poll reaching
// past them, an answer that isn't what the event declares, a slow
// connector holding up other sources, and the vendor refusing.

const dealWon = "sample-deals/deal.won";
const pipelineDealWon = "sample-deals/pipeline.deal.won";
const relayWon = "sample-relay/deal.won";
const relayPipelineWon = "sample-relay/pipeline.deal.won";

interface Deal {
  id: number;
  title: string;
  status: "open" | "won" | "lost";
  pipeline_id: number;
  update_time: string;
  won_time: string | null;
}

/** The app's deals. */
let deals: Deal[] = [];
/** How the app answers its next request instead, when set. */
let instead: (() => Response) | undefined;
/** What the relay's vendor answers each poll, in turn; then nothing new. */
let relayAnswers: unknown[] = [];
/** The params of each poll the relay was sent, in order. */
let relayPolls: Record<string, unknown>[] = [];
/** How long each poll of the relay takes, by the clock. */
let relayTakesMs = 0;
/**
 * How many of its first polls the relay's vendor holds until the test
 * lets them answer: plain values, which the request's context looks for,
 * as a resolver made in the test can't be used there.
 */
const relayHold = { held: 0, letGo: false };
/** Microsoft Graph, for a mailbox's events beside a connector's. */
let graph: GraphEventsFake = graphEventsFake();

/** A whole second, as the app writes times. */
const iso = (ms = Date.now()): string =>
  new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(".000Z", "Z");

/** The app's page of the deals `query` asks for, of `pipeline` if it names one. */
const dealsPage = (query: URLSearchParams, pipeline?: number) => {
  const status = query.get("status");
  const since = query.get("updated_since");
  const found = deals
    .filter(
      (deal) =>
        (pipeline === undefined || deal.pipeline_id === pipeline) &&
        (status === null || deal.status === status) &&
        (since === null || deal.update_time >= since)
    )
    .toSorted(
      (one, other) =>
        one.update_time.localeCompare(other.update_time) || one.id - other.id
    );
  if (query.get("sort_direction") === "desc") {
    found.reverse();
  }
  const offset = Number(query.get("cursor") ?? "0");
  const limit = Number(query.get("limit") ?? "100");
  return Response.json({
    data: found.slice(offset, offset + limit),
    additional_data: {
      next_cursor:
        offset + limit < found.length ? String(offset + limit) : null,
    },
  });
};

const nothingNew = {
  result: {
    resultType: "complete",
    events: [],
    cursor: "relay-cursor",
    hasMore: false,
    truncated: false,
    _meta: { [droppedEventsMetaKey]: 0 },
  },
};

const pipelinePath = /^\/api\/v2\/pipelines\/(?<pipeline>[^/]+)\/deals$/u;

// Registered first: the internet hands sign-in's own requests on to them.
const providers = fakeProviders();
const internet = fakeInternet(async (request, url) => {
  if (url.hostname === "graph.microsoft.com") {
    return graph.answer(request, url);
  }
  if (url.hostname !== sampleDealsHost) {
    return new Response("Taken");
  }
  const answer = instead;
  if (answer !== undefined) {
    instead = undefined;
    return answer();
  }
  // Each key is another account's: each test connects its own.
  if (url.pathname === "/api/v2/users/me") {
    return Response.json({ data: { id: `account-${crypto.randomUUID()}` } });
  }
  const poll = url.searchParams.get("poll");
  if (poll !== null) {
    const index = relayPolls.length;
    relayPolls.push(z.record(z.string(), z.unknown()).parse(JSON.parse(poll)));
    while (index < relayHold.held && !relayHold.letGo) {
      // oxlint-disable-next-line no-await-in-loop -- waits for the test
      await scheduler.wait(5);
    }
    vi.setSystemTime(Date.now() + relayTakesMs);
    return Response.json(relayAnswers.shift() ?? nothingNew);
  }
  if (url.pathname === "/api/v2/deals") {
    return dealsPage(url.searchParams);
  }
  const inPipeline = pipelinePath.exec(url.pathname)?.groups?.pipeline;
  return inPipeline === undefined
    ? Response.json({ error: "No such route" }, { status: 404 })
    : dealsPage(url.searchParams, Number(inPipeline));
});
const audit = auditEvents();

/** A minute (or `ms`) passes. */
const later = (ms = pollIntervalMs): void => {
  vi.setSystemTime(Date.now() + ms);
};

/** An admin's shared connection to `provider`, with a key the app takes. */
const connected = async (provider = "sample-deals") => {
  const person = someone("admin");
  const { connectionId } = await exports.default.connectWithKey({
    person,
    provider,
    scope: "shared",
    key: "a-deals-key",
  });
  return { id: connectionIdSchema.parse(connectionId), person };
};

type Connected = Awaited<ReturnType<typeof connected>>;

/** A trigger of `connection`'s admin listening for `type`, by the read action its permission allows. */
const listener = (
  { id, person }: Connected,
  type = dealWon,
  changes: Partial<EventListener> = {}
): EventListener => ({
  type,
  connection: id,
  resource: null,
  owner: person.userId,
  action: type.endsWith("pipeline.deal.won")
    ? "pipelines.deals.list"
    : "deals.list",
  ...changes,
});

const sync = async (listeners: EventListener[]): Promise<void> => {
  await exports.default.syncEventSources({
    listeners,
    classesOn: classesNow.classes,
  });
};

const sourcesSchema = z.array(
  z.object({
    type: z.string(),
    resource: z.string(),
    cursor: z.string().nullable(),
    failures: z.number(),
    poll_at: z.number(),
  })
);

/** Where connect listens. */
const sources = async () => {
  const { results } = await env.DB.prepare(
    "SELECT type, resource, cursor, failures, poll_at FROM event_sources ORDER BY rowid"
  ).all();
  return sourcesSchema.parse(results);
};

/** The one source, as it stands. */
const theSource = async () => {
  const [source, ...others] = await sources();
  if (source === undefined || others.length > 0) {
    throw new Error("Not one source");
  }
  return source;
};

/** The events waiting in the outbox, oldest first. */
const outboxed = async (): Promise<Record<string, unknown>[]> => {
  const { results } = await env.DB.prepare(
    "SELECT event FROM connector_events ORDER BY rowid"
  ).all<{ event: string }>();
  return results.map(({ event }) =>
    z.record(z.string(), z.unknown()).parse(JSON.parse(event))
  );
};

/** The IDs of the events waiting in the outbox, oldest first. */
const outboxedIds = async (): Promise<unknown[]> => {
  const events = await outboxed();
  return events.map(({ id }) => id);
};

/**
 * The audit events of listening and reading, in the order recorded: those
 * of `actions` only, when it names any.
 */
const listening = async (...actions: string[]) => {
  const events = await audit.events();
  return events
    .filter(
      ({ action }) =>
        action.startsWith("connection.events.") &&
        (actions.length === 0 || actions.includes(action))
    )
    .map(({ action, detail, provenance }) => ({ action, detail, provenance }));
};

/** The paths the app was asked for, with their queries. */
const appPaths = (): string[] =>
  internet.sent
    .filter(({ host }) => host === sampleDealsHost)
    .map(({ path }) => decodeURIComponent(path));

/** Deal `id`, won now, in pipeline 1 unless said. */
const won = (id: number, changes: Partial<Deal> = {}): Deal => {
  const time = iso();
  return {
    id,
    title: `Deal ${id}`,
    status: "won",
    pipeline_id: 1,
    update_time: time,
    won_time: time,
    ...changes,
  };
};

/** An event a poll answers, as the runtime's server writes it. */
const occurrence = (id: string, data: Record<string, unknown> = {}) => ({
  eventId: id,
  name: "deal.won",
  timestamp: "2026-12-02T09:00:00Z",
  data: { id: 1, title: "Deal 1", wonAt: "2026-12-02T09:00:00Z", ...data },
});

/** A poll's answer: `events`, a cursor, nothing more waiting. */
const answered = (
  fields: Record<string, unknown> = {}
): { result: Record<string, unknown> } => ({
  result: {
    resultType: "complete",
    events: [],
    cursor: "relay-next",
    hasMore: false,
    truncated: false,
    _meta: { [droppedEventsMetaKey]: 0 },
    ...fields,
  },
});

/** The relay's source, listened for and primed: its cursor `relay-cursor`. */
const primedRelay = async (type = relayWon, resource: string | null = null) => {
  const relay = await connected("sample-relay");
  const listeners = [listener(relay, type, { resource })];
  await sync(listeners);
  relayPolls = [];
  later();
  return { relay, listeners };
};

/** `owner`'s mailbox `resource` (their own for null) on Outlook `connection`, listened to. */
const mailboxOf = (
  connection: EventListener["connection"],
  owner: string,
  resource: string | null
): EventListener => ({
  type: "m365.mail.received",
  connection,
  resource,
  owner,
  action: "users.messages.list",
});

/** `connection`'s sources: how many, how many still due, their failures, and their waits. */
const sourcesOf = async (connection: string) =>
  await env.DB.prepare(
    `SELECT count(*) AS sources, sum(poll_at <= ?1) AS due,
       sum(failures) AS failures, min(poll_at) - ?1 AS soonest,
       max(poll_at) - ?1 AS latest
     FROM event_sources WHERE connection_id = ?2`
  )
    .bind(Date.now(), connection)
    .first();

/** Syncs as often as `times`, each once the source is due again. */
const syncWhenDue = async (
  listeners: EventListener[],
  times: number
): Promise<void> => {
  for (let at = 0; at < times; at += 1) {
    // oxlint-disable-next-line no-await-in-loop -- each after the last one's wait
    const due = await theSource();
    vi.setSystemTime(Math.max(Date.now(), due.poll_at));
    // oxlint-disable-next-line no-await-in-loop -- polls in turn
    await sync(listeners);
  }
};

describe("events a connector declares", () => {
  beforeEach(async () => {
    deals = [];
    instead = undefined;
    relayAnswers = [];
    relayPolls = [];
    relayTakesMs = 0;
    relayHold.held = 0;
    relayHold.letGo = false;
    graph = graphEventsFake();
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

  it("pass on no deal won before listening began, then each one won since, once, as the read action's data", async () => {
    deals.push(won(1));
    const crm = await connected();
    internet.sent.length = 0;
    await sync([listener(crm)]);
    const primed = await outboxed();
    later();
    deals.push(won(2));
    const wonAt = iso();
    await sync([listener(crm)]);
    later();
    await sync([listener(crm)]);

    expect({
      primed,
      outbox: await outboxed(),
      // The app's own key, on its own host, for every request.
      keys: [
        ...new Set(
          internet.sent.map(({ headers }) => headers[sampleDealsHeader])
        ),
      ],
    }).toStrictEqual({
      primed: [],
      outbox: [
        {
          id: `2@${encodeURIComponent(wonAt)}`,
          connection: crm.id,
          owner: null,
          action: "deals.list",
          type: dealWon,
          payload: { id: 2, title: "Deal 2", wonAt },
        },
      ],
      keys: ["a-deals-key"],
    });
    await expect(listening()).resolves.toStrictEqual([
      {
        action: "connection.events.started",
        detail: { type: dealWon },
        provenance: [],
      },
      {
        action: "connection.events.read",
        detail: { type: dealWon, count: 1 },
        provenance: [`2@${encodeURIComponent(wonAt)}`],
      },
    ]);
  });

  it("listen only where the permission allows the event's read action, on the resource the action is held to, of a release's connector", async () => {
    const crm = await connected();
    const relay = await connected("sample-relay");
    // A connector made from a URL, as core makes its ID: it declares
    // nothing connect listens for, whatever its connection says.
    const fromUrl = await connected();
    const urlId = `mcp_${crypto.randomUUID().replaceAll("-", "")}`;
    await drizzle(env.DB)
      .update(connections)
      .set({ serverKind: "connector", server: urlId, provider: urlId })
      .where(eq(connections.id, fromUrl.id));
    await sync([
      // Not the action the manifest names.
      listener(crm, dealWon, { action: "deals.update" }),
      listener(crm, pipelineDealWon, { action: "deals.list" }),
      // A resource of an action held to none, and none of one held to one.
      listener(crm, dealWon, { resource: "7" }),
      listener(crm, pipelineDealWon),
      // Another connector's event.
      listener(relay, dealWon),
      listener(crm, relayWon),
      // What isn't a declared event of a connector.
      listener(crm, "sample-deals/constructor", { action: "deals.list" }),
      listener(crm, "sample-deals/__proto__", { action: "deals.list" }),
      listener(crm, "sample-deals/deal.won/more"),
      listener(crm, "deal.won"),
      listener(crm, "sample-deals/deal.lost"),
      listener(crm, "constructor/deal.won"),
      listener(fromUrl, `${urlId}/deal.won`),
      listener(fromUrl, dealWon),
      // Two it may.
      listener(crm, dealWon),
      listener(crm, pipelineDealWon, { resource: "7" }),
    ]);

    const listened = await sources();

    expect(
      listened.map(({ type, resource }) => [type, resource])
    ).toStrictEqual([
      [dealWon, ""],
      [pipelineDealWon, "7"],
    ]);
  });

  it("list a release connector's declared events for its connections, and none for a connector made from a URL", async () => {
    const crm = await connected();
    const fromUrl = await connected();
    const urlId = `mcp_${crypto.randomUUID().replaceAll("-", "")}`;
    await drizzle(env.DB)
      .update(connections)
      .set({ serverKind: "connector", server: urlId, provider: urlId })
      .where(eq(connections.id, fromUrl.id));

    expect({
      crm: await exports.default.connectionEvents(crm.id),
      fromUrl: await exports.default.connectionEvents(fromUrl.id),
    }).toStrictEqual({
      crm: [
        {
          type: dealWon,
          description: "A deal is won",
          action: "deals.list",
          resource: "none",
        },
        {
          type: pipelineDealWon,
          description: "A deal in a pipeline is won",
          action: "pipelines.deals.list",
          resource: "required",
        },
      ],
      fromUrl: [],
    });
  });

  it("read a backlog page by page, polled again at once while more waits, each deal once", async () => {
    const crm = await connected();
    await sync([listener(crm)]);
    later();
    for (let id = 1; id <= 120; id += 1) {
      deals.push(won(id, { update_time: iso(Date.now() + id * 1000) }));
    }
    later(200_000);
    await sync([listener(crm)]);
    const first = await outboxedIds();
    const more = await theSource();
    const moreAt = Date.now();
    await sync([listener(crm)]);
    await sync([listener(crm)]);
    const caughtUp = await theSource();
    const all = await outboxed();

    expect({
      first: first.length,
      more: more.poll_at,
      all: all.map(
        ({ payload }) => z.object({ id: z.number() }).parse(payload).id
      ),
      caughtUp: caughtUp.poll_at,
    }).toStrictEqual({
      first: 50,
      more: moreAt,
      all: Array.from({ length: 120 }, (_, at) => at + 1),
      caughtUp: moreAt + pollIntervalMs,
    });
  });

  it("pass on an event whose ID is longer than an event is delivered under as its hash, once however often it is answered", async () => {
    const { listeners } = await primedRelay();
    const long = `1@${"v".repeat(300)}`;
    relayAnswers = [
      answered({ events: [occurrence(long), occurrence(long)] }),
      answered({ events: [occurrence(long)], cursor: "relay-later" }),
    ];
    await sync(listeners);
    later();
    await sync(listeners);

    await expect(outboxedIds()).resolves.toStrictEqual([
      `sha256:${await sha256Hex(long)}`,
    ]);
  });

  it.each([
    [
      "that isn't of the shared shape",
      answered({ reason: "x".repeat(10_000) }),
    ],
    [
      "with an event of another name",
      answered({ events: [{ ...occurrence("1@a"), name: "deal.lost" }] }),
    ],
    [
      "with a cursor over 4 KiB",
      answered({ cursor: "c".repeat(maxEventCursorBytes + 1) }),
    ],
    [
      "with more than 100 events",
      answered({
        events: Array.from({ length: 101 }, (_, at) => occurrence(`${at}@a`)),
      }),
    ],
    ["that is no answer", { result: "complete" }],
  ])(
    "keep nothing of an answer %s, nor move on, and count it a failure",
    async (_case, answer) => {
      const { listeners } = await primedRelay();
      relayAnswers = [answer];
      await sync(listeners);
      const source = await theSource();

      expect({
        outbox: await outboxed(),
        source: [source.cursor, source.failures, source.poll_at],
      }).toStrictEqual({
        outbox: [],
        source: ["relay-cursor", 1, Date.now() + pollIntervalMs],
      });
    }
  );

  it.each([
    ["events", { events: [occurrence("1@a")] }],
    ["more waiting", { hasMore: true }],
    ["a gap", { truncated: true }],
  ])(
    "take no position from a poll with no cursor that answered %s",
    async (_case, fields) => {
      const relay = await connected("sample-relay");
      relayAnswers = [answered(fields)];
      await sync([listener(relay, relayWon)]);
      const source = await theSource();

      expect({
        outbox: await outboxed(),
        source: [source.cursor, source.failures],
      }).toStrictEqual({ outbox: [], source: [null, 1] });
    }
  );

  it("keep the fresh cursor of a truncated answer, and the events after its gap, as a poll that succeeded, recording each such gap in its poll's one audit event", async () => {
    const { listeners } = await primedRelay();
    relayAnswers = [
      answered({ truncated: true, cursor: "relay-fresh" }),
      answered({
        truncated: true,
        cursor: "relay-fresher",
        events: [occurrence("2@b")],
      }),
      answered({ cursor: "relay-on" }),
    ];
    await sync(listeners);
    const gap = await theSource();
    const gapAt = Date.now();
    later();
    await sync(listeners);
    later();
    await sync(listeners);
    const recorded = await listening(
      "connection.events.truncated",
      "connection.events.read"
    );

    expect({
      gap: [gap.cursor, gap.failures, gap.poll_at - gapAt],
      cursors: relayPolls.map(({ cursor }) => cursor),
      outbox: await outboxedIds(),
      recorded: recorded.map(({ action, detail }) => [action, detail]),
    }).toStrictEqual({
      gap: ["relay-fresh", 0, pollIntervalMs],
      cursors: ["relay-cursor", "relay-fresh", "relay-fresher"],
      outbox: ["2@b"],
      recorded: [
        ["connection.events.truncated", { type: relayWon }],
        [
          "connection.events.read",
          { type: relayWon, count: 1, truncated: true },
        ],
      ],
    });
  });

  it("pass on the deals won beside one whose event doesn't fit, poll on past it, and record each poll's left-out count in its one audit event, saying since when its source has been leaving them out", async () => {
    const crm = await connected();
    await sync([listener(crm)]);
    later();
    // Deal 2's title makes its event more than an event may say.
    const unfit = { title: "x".repeat(17 * 1024) };
    deals.push(won(1), won(2, unfit), won(3));
    const firstAt = iso();
    const began = Date.now();
    await sync([listener(crm)]);
    const first = await theSource();
    // A quiet poll says nothing of whether deals fit again.
    later();
    await sync([listener(crm)]);
    later();
    // A poll whose every deal doesn't fit keeps nothing, and moves on.
    deals.push(won(4, unfit));
    await sync([listener(crm)]);
    later();
    deals.push(won(5));
    const lastAt = iso();
    await sync([listener(crm)]);
    const last = await theSource();
    // Kept with none left out: the next one left out begins again.
    later();
    const beganAgain = Date.now();
    deals.push(won(6, unfit));
    await sync([listener(crm)]);
    const recorded = await listening(
      "connection.events.read",
      "connection.events.dropped"
    );

    expect({
      failures: [first.failures, last.failures],
      outbox: await outboxedIds(),
      recorded,
    }).toStrictEqual({
      failures: [0, 0],
      outbox: [
        `1@${encodeURIComponent(firstAt)}`,
        `3@${encodeURIComponent(firstAt)}`,
        `5@${encodeURIComponent(lastAt)}`,
      ],
      recorded: [
        {
          action: "connection.events.read",
          detail: {
            type: dealWon,
            count: 2,
            dropped: 1,
            droppingSince: began,
          },
          provenance: [
            `1@${encodeURIComponent(firstAt)}`,
            `3@${encodeURIComponent(firstAt)}`,
          ],
        },
        {
          action: "connection.events.dropped",
          detail: {
            type: dealWon,
            reason: "not_declared",
            count: 1,
            droppingSince: began,
          },
          provenance: [],
        },
        {
          action: "connection.events.read",
          detail: { type: dealWon, count: 1 },
          provenance: [`5@${encodeURIComponent(lastAt)}`],
        },
        {
          action: "connection.events.dropped",
          detail: {
            type: dealWon,
            reason: "not_declared",
            count: 1,
            droppingSince: beganAgain,
          },
          provenance: [],
        },
      ],
    });
  });

  it("keep and record a poll's reads and what it left out once, when two syncs poll one cursor after the first's lease ran out", async () => {
    const { listeners } = await primedRelay();
    // The second sync's poll answers first, and keeps the cursor; the
    // first's answers after, with a deal the vendor won meanwhile.
    relayAnswers = [
      answered({
        events: [occurrence("1@a")],
        _meta: { [droppedEventsMetaKey]: 2 },
      }),
      answered({
        events: [occurrence("1@a"), occurrence("2@b")],
        _meta: { [droppedEventsMetaKey]: 2 },
      }),
    ];
    relayHold.held = 1;
    const slow = sync(listeners);
    while (relayPolls.length < 1) {
      // oxlint-disable-next-line no-await-in-loop -- waiting on the poll
      await scheduler.wait(5);
    }
    // The first sync's lease on the source runs out while it polls.
    later(3 * pollIntervalMs);
    const began = Date.now();
    await sync(listeners);
    relayHold.letGo = true;
    await slow;
    const raced = await outboxedIds();
    // The vendor answers the deal the overtaken poll read to the next
    // poll from the kept cursor.
    relayAnswers = [
      answered({ cursor: "relay-on", events: [occurrence("2@b")] }),
    ];
    later();
    await sync(listeners);
    const source = await theSource();

    expect({
      polled: relayPolls.map(({ cursor }) => cursor),
      source: [source.cursor, source.failures],
      raced,
      outbox: await outboxedIds(),
      recorded: await listening(
        "connection.events.read",
        "connection.events.dropped"
      ),
    }).toStrictEqual({
      polled: ["relay-cursor", "relay-cursor", "relay-next"],
      source: ["relay-on", 0],
      raced: ["1@a"],
      outbox: ["1@a", "2@b"],
      recorded: [
        {
          action: "connection.events.read",
          detail: {
            type: relayWon,
            count: 1,
            dropped: 2,
            droppingSince: began,
          },
          provenance: ["1@a"],
        },
        {
          action: "connection.events.read",
          detail: { type: relayWon, count: 1 },
          provenance: ["2@b"],
        },
      ],
    });
  });

  it("take the count of what a poll left out only as its server always says it, within what a poll answers", async () => {
    const { listeners } = await primedRelay();
    relayAnswers = [
      answered({
        cursor: "relay-on",
        events: [occurrence("1@a")],
        _meta: { [droppedEventsMetaKey]: 2 },
      }),
      answered({
        truncated: true,
        cursor: "relay-fresh",
        _meta: { [droppedEventsMetaKey]: 1 },
      }),
      // No count, and one past what a poll answers: refused whole.
      answered({ cursor: "relay-silent", _meta: {} }),
      answered({
        cursor: "relay-over",
        events: [occurrence("2@b")],
        _meta: { [droppedEventsMetaKey]: 100 },
      }),
    ];
    const began = Date.now();
    await syncWhenDue(listeners, 4);
    const refused = await theSource();
    const recorded = await listening(
      "connection.events.read",
      "connection.events.dropped",
      "connection.events.truncated"
    );

    expect({
      source: [refused.cursor, refused.failures],
      outbox: await outboxedIds(),
      recorded: recorded.map(({ action, detail }) => [action, detail]),
    }).toStrictEqual({
      source: ["relay-fresh", 2],
      outbox: ["1@a"],
      recorded: [
        [
          "connection.events.read",
          { type: relayWon, count: 1, dropped: 2, droppingSince: began },
        ],
        [
          "connection.events.dropped",
          {
            type: relayWon,
            reason: "not_declared",
            count: 1,
            truncated: true,
            droppingSince: began,
          },
        ],
      ],
    });
  });

  it("keep nothing of a poll that dies midway, and poll again from the same cursor once it has waited", async () => {
    const { listeners } = await primedRelay();
    // The vendor's answer isn't JSON: the connector's code throws.
    instead = () => new Response("{");
    await sync(listeners);
    const died = await theSource();
    const diedOutbox = await outboxed();
    relayAnswers = [answered({ events: [occurrence("1@a")] })];
    await syncWhenDue(listeners, 1);
    const after = await theSource();

    expect({
      died: [died.cursor, died.failures, diedOutbox],
      retried: relayPolls.map(({ cursor }) => cursor),
      after: [after.cursor, after.failures, await outboxedIds()],
    }).toStrictEqual({
      died: ["relay-cursor", 1, []],
      retried: ["relay-cursor"],
      after: ["relay-next", 0, ["1@a"]],
    });
  });

  it("read a mailbox due after a slow connector's source in the very next sync, once the connector's poll took all of one", async () => {
    const person = someone();
    const account = ownAccount(person);
    const outlook = connectionIdSchema.parse(
      await connectAccount(providers, person, account)
    );
    const relay = await connected("sample-relay");
    const listeners = [
      listener(relay, relayWon),
      {
        type: "m365.mail.received",
        connection: outlook,
        resource: null,
        owner: person.userId,
        action: "users.messages.list",
      },
    ];
    await sync(listeners);
    later();
    // The connector's source is due the longest, so it is polled first.
    await env.DB.prepare(
      "UPDATE event_sources SET poll_at = poll_at - 1000 WHERE type = ?"
    )
      .bind(relayWon)
      .run();
    const mail = invoiceMail(account.subject, 1, new Date().toISOString());
    graph.receive(account.subject, mail);
    relayPolls = [];
    relayTakesMs = syncTimeMs;
    await sync(listeners);
    const slowSync = await outboxedIds();
    relayTakesMs = 0;
    await sync(listeners);

    expect({
      polls: relayPolls.length,
      slowSync,
      next: await outboxedIds(),
    }).toStrictEqual({ polls: 1, slowSync: [], next: [mail.id] });
  });

  it("prime a new source while the outbox is full, however many sources with a position are due longer", async () => {
    const relay = await connected("sample-relay");
    const pipelines = Array.from({ length: 51 }, (_, at) =>
      listener(relay, relayPipelineWon, { resource: String(at + 1) })
    );
    await sync(pipelines);
    // Every one of them has a position, and is due longer than a new one.
    await env.DB.prepare(
      "UPDATE event_sources SET cursor = 'relay-cursor', poll_at = ?"
    )
      .bind(Date.now() - pollIntervalMs)
      .run();
    // The outbox full: core hasn't taken what it holds.
    await env.DB.prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
      INSERT INTO connector_events (id, key, connection_id, event, attempts, retry_at, created_at)
      SELECT 'held-' || i, json_array('held', i), ?, '{}', 0, ?, ? FROM n`
    )
      .bind(outboxMax, relay.id, Date.now(), Date.now())
      .run();
    later();
    relayPolls = [];
    const fresh = listener(relay, relayPipelineWon, { resource: "new" });
    await sync([...pipelines, fresh]);
    const primed = await env.DB.prepare(
      "SELECT cursor FROM event_sources WHERE resource = 'new'"
    ).first<{ cursor: string | null }>();

    expect({ polls: relayPolls, cursor: primed?.cursor }).toStrictEqual({
      polls: [
        {
          name: "pipeline.deal.won",
          arguments: { pipeline: "new" },
          cursor: null,
        },
      ],
      cursor: "relay-cursor",
    });
  });

  it("read a due mailbox however many new sources wait for their first poll, due longer", async () => {
    const person = someone();
    const account = ownAccount(person);
    const outlook = connectionIdSchema.parse(
      await connectAccount(providers, person, account)
    );
    const mailbox: EventListener = {
      type: "m365.mail.received",
      connection: outlook,
      resource: null,
      owner: person.userId,
      action: "users.messages.list",
    };
    const relay = await connected("sample-relay");
    const pipelines = Array.from({ length: 51 }, (_, at) =>
      listener(relay, relayPipelineWon, { resource: String(at + 1) })
    );
    await sync([mailbox, ...pipelines]);
    // The connector's sources all without a position again, as new, and
    // due longer than the mailbox.
    await env.DB.prepare(
      "UPDATE event_sources SET cursor = NULL, failures = 0, poll_at = ? WHERE type = ?"
    )
      .bind(Date.now(), relayPipelineWon)
      .run();
    later();
    const mail = invoiceMail(account.subject, 1, new Date().toISOString());
    graph.receive(account.subject, mail);
    relayPolls = [];
    await sync([mailbox, ...pipelines]);

    expect({
      outbox: await outboxedIds(),
      primed: relayPolls.length,
    }).toStrictEqual({ outbox: [mail.id], primed: 25 });
  });

  it("read a mailbox due longer than new sources whose first polls hang and fail, and poll no more of them once one took their connector's share of the sync", async () => {
    const person = someone();
    const account = ownAccount(person);
    const outlook = connectionIdSchema.parse(
      await connectAccount(providers, person, account)
    );
    const mailbox: EventListener = {
      type: "m365.mail.received",
      connection: outlook,
      resource: null,
      owner: person.userId,
      action: "users.messages.list",
    };
    await sync([mailbox]);
    later(pollIntervalMs + 1000);
    const relay = await connected("sample-relay");
    const pipelines = Array.from({ length: 5 }, (_, at) =>
      listener(relay, relayPipelineWon, { resource: String(at + 1) })
    );
    relayAnswers = pipelines.map(() => ({
      error: { code: -32_603, message: "The vendor didn't answer" },
    }));
    relayTakesMs = pollTimeoutMs;
    const mail = invoiceMail(account.subject, 1, new Date().toISOString());
    graph.receive(account.subject, mail);
    await sync([mailbox, ...pipelines]);
    const after = await sources();

    expect({
      outbox: await outboxedIds(),
      firstPolls: relayPolls.map(({ arguments: args }) => args),
      untouched: after.filter(
        ({ type, failures }) => type === relayPipelineWon && failures === 0
      ).length,
    }).toStrictEqual({
      outbox: [mail.id],
      firstPolls: [{ pipeline: "1" }],
      untouched: 4,
    });
  });

  it("read a mailbox due after a connector's new sources in the same sync, once the connector's polls took their share of it, and its other sources first in the next", async () => {
    const person = someone();
    const account = ownAccount(person);
    const outlook = connectionIdSchema.parse(
      await connectAccount(providers, person, account)
    );
    const mailbox: EventListener = {
      type: "m365.mail.received",
      connection: outlook,
      resource: null,
      owner: person.userId,
      action: "users.messages.list",
    };
    const relay = await connected("sample-relay");
    const pipelines = Array.from({ length: 8 }, (_, at) =>
      listener(relay, relayPipelineWon, { resource: String(at + 1) })
    );
    const listeners = [mailbox, ...pipelines];
    await sync(listeners);
    // The connector's sources all new again, and due longer than the
    // mailbox.
    await env.DB.prepare(
      "UPDATE event_sources SET cursor = NULL, failures = 0, poll_at = ? WHERE type = ?"
    )
      .bind(Date.now() - 1000, relayPipelineWon)
      .run();
    later();
    const mail = invoiceMail(account.subject, 1, new Date().toISOString());
    graph.receive(account.subject, mail);
    // Each poll answers well inside its own time, eight of them more than
    // the sync's.
    relayTakesMs = 6000;
    relayPolls = [];
    await sync(listeners);
    const first = relayPolls.map(({ arguments: args }) => args);
    const firstOutbox = await outboxedIds();
    relayPolls = [];
    later();
    await sync(listeners);

    expect({
      first,
      firstOutbox,
      next: relayPolls.map(({ arguments: args }) => args),
    }).toStrictEqual({
      first: [{ pipeline: "1" }, { pipeline: "2" }],
      firstOutbox: [mail.id],
      next: [{ pipeline: "3" }, { pipeline: "4" }],
    });
  });

  it("read a mailbox and prime another connector's new source in the same sync, however many of a slow connector's sources fill the places ahead of them", async () => {
    const person = someone();
    const account = ownAccount(person);
    const outlook = connectionIdSchema.parse(
      await connectAccount(providers, person, account)
    );
    const mailbox: EventListener = {
      type: "m365.mail.received",
      connection: outlook,
      resource: null,
      owner: person.userId,
      action: "users.messages.list",
    };
    const crm = await connected();
    await sync([mailbox, listener(crm)]);
    const relay = await connected("sample-relay");
    const pipelines = Array.from({ length: 60 }, (_, at) =>
      listener(relay, relayPipelineWon, { resource: String(at + 1) })
    );
    const listeners = [mailbox, listener(crm), ...pipelines];
    await sync(listeners);
    // Half the connector's sources with a position and half new, more of
    // each than a sync has places for, all due longer than the mailbox
    // and the CRM's source, which is new again.
    await env.DB.prepare(
      `UPDATE event_sources SET failures = 0, poll_at = ?,
        cursor = CASE WHEN CAST(resource AS INTEGER) <= 30 THEN 'relay-cursor' END
      WHERE type = ?`
    )
      .bind(Date.now() - 1000, relayPipelineWon)
      .run();
    await env.DB.prepare(
      "UPDATE event_sources SET cursor = NULL, failures = 0, poll_at = ? WHERE type = ?"
    )
      .bind(Date.now(), dealWon)
      .run();
    later();
    const mail = invoiceMail(account.subject, 1, new Date().toISOString());
    graph.receive(account.subject, mail);
    relayTakesMs = 6000;
    relayPolls = [];
    await sync(listeners);
    const crmSource = await env.DB.prepare(
      "SELECT cursor FROM event_sources WHERE type = ?"
    )
      .bind(dealWon)
      .first<{ cursor: string | null }>();

    expect({
      relayPolls: relayPolls.length,
      outbox: await outboxedIds(),
      dealsPrimed: typeof crmSource?.cursor,
    }).toStrictEqual({
      relayPolls: 2,
      outbox: [mail.id],
      dealsPrimed: "string",
    });
  });

  it("keep nothing of an answer that comes after its poll's time, and count it a failure", async () => {
    const { listeners } = await primedRelay();
    // The call's deadline is a timer: faked here, in the test's own
    // context, where the sync below runs.
    const now = Date.now();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(now);
    relayAnswers = [answered({ events: [occurrence("late@a")] })];
    relayHold.held = 1;
    const polling = connectWith({}).syncEventSources({
      listeners,
      classesOn: classesNow.classes,
    });
    while (relayPolls.length === 0) {
      // oxlint-disable-next-line no-await-in-loop -- waiting on the poll
      await scheduler.wait(5);
    }
    vi.advanceTimersByTime(pollTimeoutMs);
    relayHold.letGo = true;
    await polling;
    const source = await theSource();

    expect({
      outbox: await outboxedIds(),
      source: [source.cursor, source.failures],
    }).toStrictEqual({ outbox: [], source: ["relay-cursor", 1] });
  });

  it("record a page's reads in one audit event with their count, naming the items that don't fit in it in its continuations under its request ID, each within what an audit event holds", async () => {
    const { listeners } = await primedRelay();
    // Two bytes a character: a hundred of them would be some 40 KB.
    const ids = Array.from({ length: 100 }, (_, at) =>
      `${at}@`.padEnd(200, "é")
    );
    relayAnswers = [
      answered({ events: ids.map((id) => occurrence(id)) }),
      answered({ events: [occurrence("next@a")] }),
    ];
    await sync(listeners);
    const reads = await listening(
      "connection.events.read",
      "connection.events.read.provenance"
    );
    later();
    await sync(listeners);
    const recorded = await audit.events();
    const requests = recorded
      .filter(({ action }) => action.startsWith("connection.events.read"))
      .map(({ requestId }) => requestId);
    const [firstPoll] = requests;

    // One poll's events share its request ID, which no other poll has.
    expect({
      firstPoll: typeof firstPoll,
      polls: requests.map((id) => (id === firstPoll ? 1 : 2)),
      distinct: new Set(requests).size,
    }).toStrictEqual({
      firstPoll: "string",
      polls: [...Array.from({ length: 10 }, () => 1), 2],
      distinct: 2,
    });
    expect({
      reads: reads.map(({ action, detail, provenance }) => [
        action,
        detail,
        provenance.length,
      ]),
      named: reads.flatMap(({ provenance }) => provenance),
    }).toStrictEqual({
      reads: [
        ["connection.events.read", { type: relayWon, count: 100 }, 10],
        ...Array.from({ length: 9 }, () => [
          "connection.events.read.provenance",
          { type: relayWon },
          10,
        ]),
      ],
      named: ids,
    });
  });

  it("wait out the app's rate limit as long as it asks, then read on", async () => {
    const crm = await connected();
    await sync([listener(crm)]);
    later();
    instead = () =>
      Response.json(
        { error: "Too many requests" },
        { status: 429, headers: { "retry-after": "120" } }
      );
    await sync([listener(crm)]);
    const throttled = await theSource();
    const throttledAt = Date.now();
    later();
    deals.push(won(4));
    await sync([listener(crm)]);
    const waiting = await outboxed();
    later();
    await sync([listener(crm)]);

    expect({
      throttled: [throttled.poll_at - throttledAt, throttled.failures],
      waiting,
      after: await outboxedIds(),
    }).toStrictEqual({
      throttled: [120_000, 1],
      waiting: [],
      after: [`4@${encodeURIComponent("2026-12-02T09:02:00Z")}`],
    });
  });

  it("wait out the app being unavailable as long as it says", async () => {
    const { listeners } = await primedRelay();
    relayAnswers = [
      {
        error: {
          code: -32_603,
          message: "Down for maintenance",
          data: { code: "unavailable", retryAfterSeconds: 120 },
        },
      },
    ];
    await sync(listeners);
    const source = await theSource();

    expect([source.poll_at - Date.now(), source.failures]).toStrictEqual([
      120_000, 1,
    ]);
  });

  it.each([
    [{ retryAfterSeconds: 86_400 }, 3_600_000],
    [{ retryAfterSeconds: 0 }, pollIntervalMs],
    [undefined, pollIntervalMs],
  ])(
    "wait out a rate limit whose wait is %j at most an hour and at least a minute",
    async (data, wait) => {
      const { listeners } = await primedRelay();
      relayAnswers = [
        {
          error: {
            code: -32_025,
            message: "Rate limited",
            ...(data === undefined ? {} : { data }),
          },
        },
      ];
      await sync(listeners);
      const source = await theSource();

      expect([source.poll_at - Date.now(), source.failures]).toStrictEqual([
        wait,
        1,
      ]);
    }
  );

  it("read a source refused access so often in a row only daily, and say so once", async () => {
    const { listeners } = await primedRelay();
    relayAnswers = Array.from({ length: failedLimit }, () => ({
      error: { code: -32_024, message: "Forbidden" },
    }));
    await syncWhenDue(listeners, failedLimit);
    const refused = await theSource();
    const recorded = await listening("connection.events.refused");

    expect({
      refused: [refused.cursor, refused.failures, refused.poll_at - Date.now()],
      recorded: recorded.map(({ detail }) => detail),
    }).toStrictEqual({
      refused: ["relay-cursor", failedLimit, 24 * 60 * 60_000],
      recorded: [{ type: relayWon, status: 403, failures: failedLimit }],
    });
  });

  it.each([
    // A service not switched on for Grasp: the connector's `service_off`.
    "service_off",
    // One the company's own settings at the vendor switched off.
    "org_blocked",
  ])(
    "read a source whose poll fails as %s hourly from its first failure, never as refused",
    async (code) => {
      const { listeners } = await primedRelay();
      // As the connector's server fails the poll with it.
      relayAnswers = Array.from({ length: failedLimit }, () => ({
        error: {
          code: -32_603,
          message: "Switched off",
          data: { code },
        },
      }));
      await sync(listeners);
      const first = await theSource();
      const firstWait = first.poll_at - Date.now();
      await syncWhenDue(listeners, failedLimit - 1);
      const failed = await theSource();
      const recorded = await listening(
        "connection.events.refused",
        "connection.events.failed"
      );

      expect({
        first: [first.failures, firstWait],
        failed: [failed.cursor, failed.failures, failed.poll_at - Date.now()],
        recorded: recorded.map(({ action, detail }) => ({ action, detail })),
      }).toStrictEqual({
        first: [1, 60 * 60_000],
        failed: ["relay-cursor", failedLimit, 60 * 60_000],
        // Each says which, for the inbox to say what to do (core's
        // connector-source-notices.ts): Grasp support switches a service
        // on; only the company lifts its own block.
        recorded: [
          {
            action: "connection.events.failed",
            detail: {
              type: relayWon,
              failures: failedLimit,
              ...(code === "service_off"
                ? { serviceOff: true }
                : { orgBlocked: true }),
            },
          },
        ],
      });
    }
  );

  it("read a mailbox whose renewal Entra refuses for the company's own settings hourly from its first failure, as one they block, never holding it against the connection", async () => {
    const person = someone();
    const outlook = connectionIdSchema.parse(
      await connectAccount(providers, person, ownAccount(person))
    );
    const listeners = [
      {
        type: "m365.mail.received",
        connection: outlook,
        resource: null,
        owner: person.userId,
        action: "users.messages.list",
      },
    ];
    await sync(listeners);
    later();
    await drizzle(env.DB)
      .update(connectionTokens)
      .set({ accessExpiresAt: new Date(0) })
      .where(eq(connectionTokens.connectionId, outlook));
    // AADSTS53003: a Conditional Access rule blocks Grasp's app.
    providers.state.refresh = () =>
      providers.oauthError("invalid_grant", 400, [53_003]);
    try {
      await sync(listeners);
      const first = await theSource();
      const firstWait = first.poll_at - Date.now();
      await syncWhenDue(listeners, failedLimit - 1);
      const failed = await theSource();
      const [connection] = await drizzle(env.DB)
        .select({ status: connections.status })
        .from(connections)
        .where(eq(connections.id, outlook));
      const recorded = await listening(
        "connection.events.refused",
        "connection.events.failed"
      );
      expect({
        first: [first.failures, firstWait],
        failed: [failed.failures, failed.poll_at - Date.now()],
        recorded: recorded.map(({ action, detail }) => ({ action, detail })),
        status: connection?.status,
      }).toStrictEqual({
        first: [1, 60 * 60_000],
        failed: [failedLimit, 60 * 60_000],
        recorded: [
          {
            action: "connection.events.failed",
            detail: {
              type: "m365.mail.received",
              failures: failedLimit,
              orgBlocked: true,
            },
          },
        ],
        status: "active",
      });
    } finally {
      providers.state.refresh = undefined;
    }
  });

  it("give a sync's places to another connection once its company's settings refuse a connection a token, asking Entra once in the hour, its mailboxes due later then too, and read them all again once allowed", async () => {
    const person = someone();
    const blocked = connectionIdSchema.parse(
      await connectAccount(providers, person, ownAccount(person))
    );
    const other = someone();
    const healthy = connectionIdSchema.parse(
      await connectAccount(providers, other, ownAccount(other))
    );
    // More of the blocked connection's mailboxes than a sync reads.
    const listeners = [
      ...Array.from({ length: readsPerSync + 1 }, (_, at) =>
        mailboxOf(
          blocked,
          person.userId,
          at === 0 ? null : `box-${at}@acme.test`
        )
      ),
      mailboxOf(healthy, other.userId, null),
    ];
    // Primed, over as many syncs as their places take.
    await sync(listeners);
    await sync(listeners);
    later();
    // The blocked connection's mailboxes fell due before the other's, but
    // four, due at their own minutes within the hour.
    const due = Date.now();
    const minuteMs = 60_000;
    const staggered = [5, 15, 30, 45];
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE event_sources SET poll_at = ? WHERE connection_id = ?"
      ).bind(due - 10 * minuteMs, blocked),
      env.DB.prepare(
        "UPDATE event_sources SET poll_at = ? WHERE connection_id = ?"
      ).bind(due - minuteMs, healthy),
      ...staggered.map((minutes, at) =>
        env.DB.prepare(
          "UPDATE event_sources SET poll_at = ? WHERE connection_id = ? AND resource = ?"
        ).bind(due + minutes * minuteMs, blocked, `box-${at + 1}@acme.test`)
      ),
    ]);
    // The other's token outlasts the hour; the blocked one's ran out.
    await drizzle(env.DB)
      .update(connectionTokens)
      .set({ accessExpiresAt: new Date(due + 24 * 60 * minuteMs) })
      .where(eq(connectionTokens.connectionId, healthy));
    await drizzle(env.DB)
      .update(connectionTokens)
      .set({ accessExpiresAt: new Date(0) })
      .where(eq(connectionTokens.connectionId, blocked));
    const renewals = () =>
      providers.state.requests.filter(
        ({ form }) => form.get("grant_type") === "refresh_token"
      ).length;
    const before = renewals();
    // AADSTS53003: a Conditional Access rule blocks Grasp's app.
    providers.state.refresh = () =>
      providers.oauthError("invalid_grant", 400, [53_003]);
    let first: Record<string, unknown>;
    let inTheHour: number;
    try {
      await sync(listeners);
      const healthyAfter = await sourcesOf(healthy);
      first = {
        renewals: renewals() - before,
        blocked: await sourcesOf(blocked),
        healthy: healthyAfter?.due,
      };
      // A sync at each minute a mailbox was due at, and at the hour's last.
      for (const minutes of [1, ...staggered, 59]) {
        vi.setSystemTime(due + minutes * minuteMs);
        // oxlint-disable-next-line no-await-in-loop -- syncs in turn
        await sync(listeners);
      }
      inTheHour = renewals() - before;
    } finally {
      providers.state.refresh = undefined;
    }
    // Allowed again: each mailbox is read once its hour is up.
    vi.setSystemTime(due + 60 * minuteMs);
    await sync(listeners);
    await sync(listeners);
    const allowed = await sourcesOf(blocked);
    expect({
      first,
      inTheHour,
      allowed: { due: allowed?.due, failures: allowed?.failures },
    }).toStrictEqual({
      first: {
        renewals: 1,
        // The one read failed; the others, those due later in the hour
        // too, wait the same hour with it, unread.
        blocked: {
          sources: readsPerSync + 1,
          due: 0,
          failures: 1,
          soonest: 60 * minuteMs,
          latest: 60 * minuteMs,
        },
        // Read in the same sync, in a place the blocked ones left.
        healthy: 0,
      },
      inTheHour: 1,
      allowed: { due: 0, failures: 0 },
    });
  });

  it("send a poll the event's name, the permission's resource as its argument, and the source's cursor", async () => {
    const relay = await connected("sample-relay");
    const listeners = [listener(relay, relayPipelineWon, { resource: "7" })];
    await sync(listeners);
    later();
    await sync(listeners);

    expect({
      polls: relayPolls,
      sent: appPaths().map((path) => path.split("?")[0]),
    }).toStrictEqual({
      polls: [
        {
          name: "pipeline.deal.won",
          arguments: { pipeline: "7" },
          cursor: null,
        },
        {
          name: "pipeline.deal.won",
          arguments: { pipeline: "7" },
          cursor: "relay-cursor",
        },
      ],
      sent: [
        "/api/v2/users/me",
        "/api/v2/pipelines/7/deals",
        "/api/v2/pipelines/7/deals",
      ],
    });
  });

  it("let a poll reach only the read action's routes, for the permission's resource", async () => {
    const { listeners } = await primedRelay(relayPipelineWon, "7");
    const probe = async (url: string) => {
      await env.DB.prepare("UPDATE event_sources SET cursor = ?")
        .bind(`probe:${url}`)
        .run();
      internet.sent.length = 0;
      later();
      await sync(listeners);
      const { cursor } = await theSource();
      return { cursor, sent: appPaths() };
    };
    const app = `https://${sampleDealsHost}/api/v2`;
    const own = await probe(`${app}/pipelines/7/deals`);
    const other = await probe(`${app}/pipelines/8/deals`);
    const allDeals = await probe(`${app}/deals`);
    const update = await probe(`${app}/deals/1`);

    expect({ own, other, allDeals, update }).toStrictEqual({
      own: { cursor: "status:200", sent: ["/api/v2/pipelines/7/deals"] },
      other: { cursor: "status:403", sent: [] },
      allDeals: { cursor: "status:403", sent: [] },
      update: { cursor: "status:403", sent: [] },
    });
  });
});
