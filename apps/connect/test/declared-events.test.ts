import { maxEventCursorBytes } from "@grasp-os/runtime/connector";
import type { EventListener } from "@grasp-os/shared/connect";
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

import { connections } from "../src/db/schema.ts";
import {
  declaredPollsPerConnection,
  failedLimit,
  maxRepolls,
  ownShare,
  pollIntervalMs,
  syncTimeMs,
} from "../src/events.ts";
import { auditEvents, connectAccount, ownAccount, someone } from "./connect.ts";
import { invoiceMail } from "./fixtures/graph-events.ts";
import {
  sampleDealsHeader,
  sampleDealsHost,
} from "./fixtures/sample-deals/connector.ts";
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
// past them, an answer that isn't what the event declares, a source kept
// due for ever, and the vendor refusing.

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
/** What happens while the relay's next poll is out, when set. */
let whilePolled: (() => Promise<void>) | undefined;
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
    relayPolls.push(z.record(z.string(), z.unknown()).parse(JSON.parse(poll)));
    vi.setSystemTime(Date.now() + relayTakesMs);
    const during = whilePolled;
    whilePolled = undefined;
    await during?.();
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

/** An App of `connection`'s admin listening for `type`, by the read action its permission allows. */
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
  await exports.default.syncEventSources(listeners);
};

const sourcesSchema = z.array(
  z.object({
    type: z.string(),
    resource: z.string(),
    cursor: z.string().nullable(),
    failures: z.number(),
    poll_at: z.number(),
    repolls: z.number(),
  })
);

/** Where connect listens. */
const sources = async () => {
  const { results } = await env.DB.prepare(
    "SELECT type, resource, cursor, failures, poll_at, repolls FROM event_sources ORDER BY rowid"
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

describe("events a connector declares", () => {
  beforeEach(async () => {
    deals = [];
    instead = undefined;
    relayAnswers = [];
    relayPolls = [];
    relayTakesMs = 0;
    whilePolled = undefined;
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
      more: [more.poll_at, more.repolls],
      all: all.map(
        ({ payload }) => z.object({ id: z.number() }).parse(payload).id
      ),
      caughtUp: [caughtUp.poll_at, caughtUp.repolls],
    }).toStrictEqual({
      first: 50,
      more: [moreAt, 1],
      all: Array.from({ length: 120 }, (_, at) => at + 1),
      caughtUp: [moreAt + pollIntervalMs, 0],
    });
  });

  it("pass on a deal won again after it was reopened as a new event, never the same win twice", async () => {
    const crm = await connected();
    await sync([listener(crm)]);
    later();
    const first = won(3);
    deals.push(first);
    await sync([listener(crm)]);
    later();
    // Reopened, then won again.
    Object.assign(first, {
      status: "open",
      won_time: null,
      update_time: iso(),
    });
    await sync([listener(crm)]);
    later();
    Object.assign(first, {
      status: "won",
      won_time: iso(),
      update_time: iso(),
    });
    await sync([listener(crm)]);
    later();
    await sync([listener(crm)]);

    await expect(outboxedIds()).resolves.toStrictEqual([
      `3@${encodeURIComponent("2026-12-02T09:01:00Z")}`,
      `3@${encodeURIComponent("2026-12-02T09:03:00Z")}`,
    ]);
  });

  it("pass on an event answered twice, in one page or the next, once", async () => {
    const { relay, listeners } = await primedRelay();
    relayAnswers = [
      answered({ events: [occurrence("1@a"), occurrence("1@a")] }),
      answered({ events: [occurrence("1@a")], cursor: "relay-later" }),
    ];
    await sync(listeners);
    later();
    await sync(listeners);
    const reads = await listening("connection.events.read");
    const [first] = await outboxed();

    expect({
      outbox: await outboxedIds(),
      reads: reads.map(({ detail, provenance }) => [detail.count, provenance]),
      connection: first?.connection,
    }).toStrictEqual({
      outbox: ["1@a"],
      reads: [
        [1, ["1@a"]],
        [1, ["1@a"]],
      ],
      connection: relay.id,
    });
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
      "with data its event doesn't declare",
      answered({ events: [occurrence("1@a", { id: "one" })] }),
    ],
    [
      "with data beyond what its event declares",
      answered({ events: [occurrence("1@a", { amount: 1000 })] }),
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
    [
      "with an event ID longer than an event is delivered under",
      answered({ events: [occurrence(`1@${"v".repeat(200)}`)] }),
    ],
    [
      "with an event ID that looks hashed",
      answered({ events: [occurrence(`sha256:${"0".repeat(64)}`)] }),
    ],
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

  it("keep the fresh cursor of a truncated answer, and the events after its gap, as a poll that succeeded, recording each run of gaps once", async () => {
    const { listeners } = await primedRelay();
    relayAnswers = [
      answered({ truncated: true, cursor: "relay-fresh" }),
      answered({
        truncated: true,
        cursor: "relay-fresher",
        events: [occurrence("2@b")],
      }),
      answered({ cursor: "relay-on" }),
      answered({ truncated: true, cursor: "relay-again" }),
    ];
    await sync(listeners);
    const gap = await theSource();
    const gapAt = Date.now();
    for (let poll = 1; poll < 4; poll += 1) {
      later();
      // oxlint-disable-next-line no-await-in-loop -- polls in turn
      await sync(listeners);
    }
    const after = await theSource();
    const recorded = await listening(
      "connection.events.truncated",
      "connection.events.read"
    );

    expect({
      gap: [gap.cursor, gap.failures, gap.poll_at - gapAt],
      after: [after.cursor, after.failures],
      outbox: await outboxedIds(),
      recorded: recorded.map(({ action, detail }) => [action, detail]),
    }).toStrictEqual({
      gap: ["relay-fresh", 0, pollIntervalMs],
      after: ["relay-again", 0],
      outbox: ["2@b"],
      // As a run of truncated polls begins, not at each of them.
      recorded: [
        ["connection.events.truncated", { type: relayWon }],
        ["connection.events.read", { type: relayWon, count: 1 }],
        ["connection.events.truncated", { type: relayWon }],
      ],
    });
  });

  it("poll a source that always says more is waiting at once only so many times in a row, then a minute apart until it has caught up", async () => {
    const { listeners } = await primedRelay();
    /** A sync whose poll answers `answer`: how long the source then waits, and its polls in a row that said more. */
    const syncAnswering = async (answer: unknown) => {
      relayAnswers = [answer];
      await sync(listeners);
      const { poll_at: pollAt, repolls } = await theSource();
      return [pollAt - Date.now(), repolls];
    };
    const waits: number[][] = [];
    // Each sync polls a source that is due once, at most as many syncs as
    // it takes the cap to stop it being due at once.
    for (let at = 0; at <= maxRepolls; at += 1) {
      // oxlint-disable-next-line no-await-in-loop -- syncs in turn
      waits.push(await syncAnswering(answered({ hasMore: true })));
    }
    later();
    const stillMore = await syncAnswering(answered({ hasMore: true }));
    later();
    const caughtUp = await syncAnswering(answered());

    expect({
      polled: relayPolls.length,
      waits,
      stillMore,
      caughtUp,
    }).toStrictEqual({
      polled: maxRepolls + 3,
      waits: [
        ...Array.from({ length: maxRepolls }, (_, at) => [0, at + 1]),
        [pollIntervalMs, maxRepolls],
      ],
      stillMore: [pollIntervalMs, maxRepolls],
      caughtUp: [pollIntervalMs, 0],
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

  it("record a gap again once a failure broke the run of truncated polls", async () => {
    const { listeners } = await primedRelay();
    relayAnswers = [
      answered({ truncated: true, cursor: "relay-fresh" }),
      { error: { code: -32_603, message: "The poll failed" } },
      answered({ truncated: true, cursor: "relay-fresher" }),
    ];
    for (let poll = 0; poll < 3; poll += 1) {
      // oxlint-disable-next-line no-await-in-loop -- each after the last one's wait
      const due = await theSource();
      vi.setSystemTime(Math.max(Date.now(), due.poll_at));
      // oxlint-disable-next-line no-await-in-loop -- polls in turn
      await sync(listeners);
    }
    const recorded = await listening("connection.events.truncated");

    expect(recorded).toHaveLength(2);
  });

  it("record a source whose connector rate limits it so often in a row as failing", async () => {
    const { listeners } = await primedRelay();
    for (let attempt = 1; attempt <= failedLimit; attempt += 1) {
      relayAnswers = [{ error: { code: -32_025, message: "Rate limited" } }];
      // oxlint-disable-next-line no-await-in-loop -- each after the last one's wait
      const due = await theSource();
      vi.setSystemTime(Math.max(Date.now(), due.poll_at));
      // oxlint-disable-next-line no-await-in-loop -- polls in turn
      await sync(listeners);
    }
    const throttled = await theSource();
    const recorded = await listening("connection.events.failed");

    expect({
      throttled: [throttled.failures, throttled.poll_at - Date.now()],
      recorded: recorded.map(({ detail }) => detail),
    }).toStrictEqual({
      throttled: [failedLimit, pollIntervalMs],
      recorded: [{ type: relayWon, status: 429, failures: failedLimit }],
    });
  });

  it("take the app's refusal of the connection's access as a failed read, keeping the source and its cursor", async () => {
    const crm = await connected();
    await sync([listener(crm)]);
    const { cursor } = await theSource();
    later();
    instead = () => Response.json({ error: "Unauthorized" }, { status: 401 });
    await sync([listener(crm)]);
    const refused = await theSource();

    expect([
      refused.cursor,
      refused.failures,
      refused.poll_at - Date.now(),
    ]).toStrictEqual([cursor, 1, pollIntervalMs]);
  });

  it("read a source refused access so often in a row only daily, and say so once", async () => {
    const { listeners } = await primedRelay();
    for (let attempt = 1; attempt <= failedLimit; attempt += 1) {
      relayAnswers = [{ error: { code: -32_024, message: "Forbidden" } }];
      // oxlint-disable-next-line no-await-in-loop -- each after the last one's wait
      const due = await theSource();
      vi.setSystemTime(Math.max(Date.now(), due.poll_at));
      // oxlint-disable-next-line no-await-in-loop -- reads in turn
      await sync(listeners);
    }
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

  it("back off from a poll that failed any other way", async () => {
    const { listeners } = await primedRelay();
    relayAnswers = [{ error: { code: -32_603, message: "The poll failed" } }];
    await sync(listeners);
    const once = await theSource();
    const onceWait = once.poll_at - Date.now();
    vi.setSystemTime(once.poll_at);
    relayAnswers = [{ error: { code: -32_603, message: "The poll failed" } }];
    await sync(listeners);
    const twice = await theSource();

    expect({
      once: [once.cursor, once.failures, onceWait],
      twice: [twice.cursor, twice.failures, twice.poll_at - Date.now()],
    }).toStrictEqual({
      once: ["relay-cursor", 1, pollIntervalMs],
      twice: ["relay-cursor", 2, 2 * pollIntervalMs],
    });
  });

  it("poll with the permission's resource as the event's argument, and let the poll reach only the read action's routes, for that resource", async () => {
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
    const deals_ = await probe(`${app}/deals`);
    const update = await probe(`${app}/deals/1`);

    expect({ own, other, deals: deals_, update }).toStrictEqual({
      own: { cursor: "status:200", sent: ["/api/v2/pipelines/7/deals"] },
      other: { cursor: "status:403", sent: [] },
      deals: { cursor: "status:403", sent: [] },
      update: { cursor: "status:403", sent: [] },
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
        "/api/v2/pipelines/7/deals",
      ],
    });
  });

  it("listen only where the permission allows the event's read action, on the resource the action is held to", async () => {
    const crm = await connected();
    const relay = await connected("sample-relay");
    const { action: _action, ...unsaid } = listener(crm);
    await sync([
      // Not the action the manifest names, or none.
      listener(crm, dealWon, { action: "deals.update" }),
      unsaid,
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

  it("listen for no events of a connector made from a URL", async () => {
    const crm = await connected();
    // As core makes a URL-made connector's ID.
    const id = `mcp_${crypto.randomUUID().replaceAll("-", "")}`;
    await drizzle(env.DB)
      .update(connections)
      .set({ serverKind: "connector", server: id, provider: id })
      .where(eq(connections.id, crm.id));
    await sync([listener(crm, `${id}/deal.won`), listener(crm, dealWon)]);

    await expect(sources()).resolves.toStrictEqual([]);
  });

  it("listen for no event carried by a tool Grasp never runs, however read-only its connector says it is", async () => {
    // Connected as the relay, and then made a connection to `sample-never`
    // (test/global-setup.ts), whose `deal.won` rides `payments.list`.
    const relay = await connected("sample-relay");
    await drizzle(env.DB)
      .update(connections)
      .set({ server: "sample-never", provider: "sample-never" })
      .where(eq(connections.id, relay.id));
    await sync([
      listener(relay, "sample-never/deal.won", { action: "payments.list" }),
    ]);

    await expect(sources()).resolves.toStrictEqual([]);
    expect(relayPolls).toStrictEqual([]);
  });

  it("keep nothing a poll found for a source stopped while it was out, nor record it", async () => {
    const { listeners } = await primedRelay();
    relayAnswers = [answered({ events: [occurrence("1@a")] })];
    // Another sync stops listening there meanwhile.
    whilePolled = async () => {
      await env.DB.prepare("DELETE FROM event_sources").run();
    };
    await sync(listeners);

    expect({
      outbox: await outboxed(),
      reads: await listening("connection.events.read"),
    }).toStrictEqual({ outbox: [], reads: [] });
  });

  it("read a mailbox in the sync a slow connector's poll takes all the time of, and the source that poll kept from its turn first in the next", async () => {
    const person = someone();
    const account = ownAccount(person);
    const outlook = connectionIdSchema.parse(
      await connectAccount(providers, person, account)
    );
    const relay = await connected("sample-relay");
    const listeners = [
      listener(relay, relayWon),
      listener(relay, relayPipelineWon, { resource: "7" }),
      {
        type: "m365.mail.received",
        connection: outlook,
        resource: null,
        owner: person.userId,
      },
    ];
    await sync(listeners);
    later();
    const mail = invoiceMail(account.subject, 1, new Date().toISOString());
    graph.receive(account.subject, mail);
    relayPolls = [];
    relayTakesMs = syncTimeMs;
    await sync(listeners);
    const slow = relayPolls.map(({ name }) => name);
    const outbox = await outboxedIds();
    relayTakesMs = 0;
    await sync(listeners);
    const [, next, ...more] = relayPolls.map(({ name }) => name);

    expect({
      outbox,
      slow: slow.length,
      next: next !== undefined && next !== slow[0],
      more,
    }).toStrictEqual({ outbox: [mail.id], slow: 1, next: true, more: [] });
  });

  it("poll so many of one connection's sources in a sync at most, priming and reading together, the rest in the next", async () => {
    const relay = await connected("sample-relay");
    const listeners = Array.from(
      { length: declaredPollsPerConnection + 1 },
      (_, at) => listener(relay, relayPipelineWon, { resource: String(at + 1) })
    );
    await sync(listeners);
    const first = await sources();
    const firstPolls = relayPolls.length;
    await sync(listeners);
    const second = await sources();

    expect({
      first: [first.filter(({ cursor }) => cursor === null).length, firstPolls],
      second: [
        second.filter(({ cursor }) => cursor === null).length,
        relayPolls.length - firstPolls,
      ],
    }).toStrictEqual({
      first: [1, declaredPollsPerConnection],
      second: [0, declaredPollsPerConnection],
    });
  });

  it("leave a connector's events their share of each sync however many mailboxes are due, and the mailboxes the rest", async () => {
    const person = someone();
    const outlook = connectionIdSchema.parse(
      await connectAccount(providers, person, ownAccount(person))
    );
    const relay = await connected("sample-relay");
    const mailboxes = Array.from({ length: 30 }, (_, at) => ({
      type: "m365.mail.received",
      connection: outlook,
      resource: `box-${at + 1}@example.com`,
      owner: person.userId,
    }));
    const listeners = [...mailboxes, listener(relay, relayWon)];
    /** A sync a minute after the last: the mailbox reads and the polls it made. */
    const nextSync = async () => {
      internet.sent.length = 0;
      relayPolls = [];
      await sync(listeners);
      later();
      return [
        internet.sent.filter(({ host }) => host === "graph.microsoft.com")
          .length,
        relayPolls.map(({ cursor }) => cursor),
      ];
    };
    const syncs = [await nextSync(), await nextSync(), await nextSync()];

    // Every mailbox is due at each sync: without its share, the connector
    // would never get a turn.
    expect(syncs).toStrictEqual([
      // Primed, then read from where it took.
      [ownShare, [null, "relay-cursor"]],
      [ownShare, ["relay-cursor"]],
      [ownShare, ["relay-cursor"]],
    ]);
  });
});
