import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import type { ValueShape } from "../../src/common/value-types.ts";
import {
  auth,
  defineConnector,
  droppedEventsMetaKey,
  event,
  eventErrorCodes,
  eventPollResultSchema,
  maxEventCursorBytes,
  maxEventDataBytes,
  maxPollEvents,
  serveConnector,
  tool,
  ToolError,
  v,
} from "../../src/connector/connector.ts";
import type { Connector, EventPoll } from "../../src/connector/connector.ts";
import { connectorManifestSchema } from "../../src/connector/manifest.ts";
import { deals, dealsHost, dealWon } from "./deals-connector.ts";
import { mcpRequest, throughEgress } from "./mcp-request.ts";

// An event a connector declares (MCP's Events extension, SEP-3415), and
// the `events/list` and `events/poll` its server answers. The ways it can
// go wrong first: an event carried by a write or by a tool the connector
// doesn't have, a poll that reaches past its read action's routes, a
// cursor too large to keep, and an answer that isn't what the event
// declares, whatever the connector's code says of it.

/** What the vendor was asked, in order. */
const asked: string[] = [];

/** The vendor answers each request with the next of `responses`. */
const vendorAnswers = (...responses: Response[]) => {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    asked.push(`${request.method} ${request.url}`);
    return await Promise.resolve(
      responses.shift() ?? new Response(null, { status: 500 })
    );
  });
};

const forgetVendor = () => {
  vi.restoreAllMocks();
  asked.length = 0;
};

interface Deal {
  id: number;
  title: string;
  status: "open" | "won" | "lost";
  won_time: string | null;
  update_time: string;
}

/** The vendor's page of `data`, and the cursor of the next, if any. */
const dealsPage = (data: Deal[], next: string | null = null) =>
  Response.json({
    data: data.map((deal) => ({ pipeline_id: 1, ...deal })),
    additional_data: { next_cursor: next },
  });

const wonAt = (id: number, time: string): Deal => ({
  id,
  title: `Deal ${id}`,
  status: "won",
  won_time: time,
  update_time: time,
});

const message = z.object({
  result: z.record(z.string(), z.unknown()).optional(),
  error: z
    .object({
      code: z.number(),
      message: z.string(),
      data: z.record(z.string(), z.unknown()).optional(),
    })
    .optional(),
});

/** The JSON-RPC answer of `connector` to `method` with `params`. */
const rpc = async (
  connector: Connector,
  method: string,
  params: Record<string, unknown> = {}
) => {
  const response = await connector.fetch(
    new Request("https://connector.internal/mcp", {
      method: "POST",
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    })
  );
  return message.parse(await response.json());
};

/** A poll of `deal.won` with `params`. */
const poll = async (params: Record<string, unknown>) =>
  await rpc(deals, "events/poll", { name: "deal.won", ...params });

/** The JSON-RPC error code of a poll of `deal.won` with `params`. */
const pollErrorCode = async (params: Record<string, unknown>) => {
  const { error } = await poll(params);
  return error?.code;
};

/** A cursor of `deal.won`: past deals up to `time`, those of `seen` at it. */
const at = (time: string, ...seen: string[]) =>
  JSON.stringify({ since: time, seen });

const dealWonInput = {
  type: "object",
  properties: { pipeline_id: { type: "integer" } },
  required: [],
  additionalProperties: false,
};

const dealWonPayload = {
  type: "object",
  properties: {
    id: { type: "integer" },
    title: { type: "string" },
    wonAt: { type: "string" },
  },
  required: ["id", "title", "wonAt"],
  additionalProperties: false,
};

const keyAuth = auth.apiKey({
  header: "x-api-token",
  account: { url: `https://${dealsHost}/users/me`, id: "/data/id" },
});

const Item = v.object({ id: v.string() });

/** A board's items: a read held to one board, as a permission can be. */
const boardItems = tool({
  description: "Lists a board's items",
  readOnly: true,
  reach: "company",
  resource: "board",
  routes: ["GET /boards/{board}/items"],
  args: { board: v.string() },
  returns: v.object({ items: v.array(Item) }),
  handler: async ({ api }, { board }) =>
    await api.get("/boards/{board}/items", {
      path: { board },
      returns: v.object({ items: v.array(Item) }),
    }),
});

const addItem = tool({
  description: "Adds an item to a board",
  readOnly: false,
  reach: "company",
  resource: "board",
  routes: ["POST /boards/{board}/items"],
  args: { board: v.string(), title: v.string() },
  returns: Item,
  handler: async ({ api }, { board, title }) =>
    await api.post("/boards/{board}/items", {
      path: { board },
      body: { title },
      returns: Item,
    }),
});

/** A board connector with `events`, besides its two tools. */
const boards = (events: Parameters<typeof defineConnector>[0]["events"]) =>
  defineConnector({
    name: "boards",
    title: "Boards",
    hosts: [dealsHost],
    auth: keyAuth,
    tools: { "items.list": boardItems, "items.add": addItem },
    events,
  });

/** An answer with nothing in it. */
const quiet = (): EventPoll<typeof Item> => ({
  events: [],
  cursor: "c",
  hasMore: false,
});

/** An item event: carried by `action`, taking `args`. */
const itemEvent = (action: string, args: ValueShape) =>
  event({
    description: "An item is added",
    action,
    args,
    payload: Item,
    handler: async () => await Promise.resolve(quiet()),
  });

const onBoard = { board: v.string() };

/** Each of `all`, by name, described as `description`. */
const describing = <Each extends object>(
  all: Readonly<Record<string, Each>>,
  description: string
) =>
  Object.fromEntries(
    Object.entries(all).map(([name, each]) => [name, { ...each, description }])
  );

describe("an event's definition", () => {
  it("is carried by one of the connector's own read-only tools: never a write, nor a tool it doesn't have", () => {
    expect(() =>
      boards({ "item.added": itemEvent("items.list", onBoard) })
    ).not.toThrow();
    expect(() =>
      boards({ "item.added": itemEvent("items.add", onBoard) })
    ).toThrow(
      "item.added: an event is carried by one of the connector's own read-only tools, which items.add isn't"
    );
    expect(() =>
      boards({ "item.added": itemEvent("items.get", onBoard) })
    ).toThrow("which items.get isn't");
  });

  it("describes itself, and each tool, in what a model can be given of every one", () => {
    const { manifest } = boards({
      "item.added": itemEvent("items.list", onBoard),
    });
    const { actions, events = {} } = manifest;
    const said = (ofTools: string, ofEvents: string) =>
      connectorManifestSchema.safeParse({
        ...manifest,
        actions: describing(actions, ofTools),
        events: describing(events, ofEvents),
      }).success;
    const most = "a".repeat(2000);
    expect([
      said(most, most),
      said(`${most}a`, most),
      said(most, `${most}a`),
    ]).toStrictEqual([true, false, false]);
  });

  it("refuses, in the manifest connect decides by, an event carried by a write or by an action the connector doesn't have", () => {
    const { manifest } = boards({
      "item.added": itemEvent("items.list", onBoard),
    });
    const refusalOf = (change: Record<string, unknown>) =>
      connectorManifestSchema
        .safeParse({
          ...manifest,
          events: {
            "item.added": { ...manifest.events?.["item.added"], ...change },
          },
        })
        .error?.issues.map(({ message: text }) => text);
    const refusal = [
      "An event is carried by one of the connector's own read-only actions, and requires that action's resource as an argument",
    ];
    const contract = manifest.events?.["item.added"]?.contract;
    const changes: Record<string, unknown>[] = [
      { action: "items.add" },
      { action: "items.get" },
      // Without the board, a permission held to one couldn't hold its polls.
      { input: [] },
      {
        contract: { ...contract, input: { ...contract?.input, required: [] } },
      },
      // Required, but a number: no board a permission names.
      {
        contract: {
          ...contract,
          input: {
            ...contract?.input,
            properties: { board: { type: "number" } },
          },
        },
      },
    ];
    expect(refusalOf({})).toBeUndefined();
    expect(changes.map(refusalOf)).toStrictEqual(changes.map(() => refusal));
  });

  it("refuses, in the manifest connect decides by, an event or a sync carried by a paid action, as a poll has nobody to ask", () => {
    const { manifest } = boards({
      "item.added": itemEvent("items.list", onBoard),
    });
    const refusalOf = (paid: Record<string, boolean>, sync?: true) =>
      connectorManifestSchema
        .safeParse({
          ...manifest,
          actions: {
            ...manifest.actions,
            "items.list": { ...manifest.actions["items.list"], ...paid },
          },
          events: {
            "item.added": {
              ...manifest.events?.["item.added"],
              ...(sync === undefined ? {} : { sync }),
            },
          },
        })
        .error?.issues.map(({ message: text }) => text);
    const refusal =
      "No event or sync is carried by a paid action: each call of one is asked for first, and a poll has nobody to ask";
    expect({
      free: refusalOf({}),
      event: refusalOf({ paid: true }),
      sync: refusalOf({ paid: true }, true)?.includes(refusal),
    }).toStrictEqual({ free: undefined, event: [refusal], sync: true });
  });

  it("refuses, in the manifest connect decides by, an event whose arguments or payload aren't closed, as its definition is refused", () => {
    // The SDK's own manifests parse: the fixture's, and one with no events.
    const { events: _none, ...withoutEvents } = deals.manifest;
    expect(
      [deals.manifest, withoutEvents].map(
        (each) => connectorManifestSchema.safeParse(each).success
      )
    ).toStrictEqual([true, true]);
    const won = deals.manifest.events?.["deal.won"];
    const refusalOf = (contract: Record<string, unknown>) =>
      connectorManifestSchema
        .safeParse({
          ...deals.manifest,
          events: {
            "deal.won": {
              ...won,
              contract: { ...won?.contract, ...contract },
            },
          },
        })
        .error?.issues.map(({ message: text }) => text);
    const refusal = [
      "An event's arguments and payload are closed object schemas: each names its properties and refuses any other, throughout",
    ];
    const { additionalProperties: _input, ...openInput } =
      won?.contract.input ?? {};
    const { additionalProperties: _payload, ...openPayload } =
      won?.contract.payload ?? {};
    const changes: Record<string, unknown>[] = [
      { input: openInput },
      { payload: openPayload },
      // A free-form value inside, as `v.json()` writes it.
      {
        payload: {
          ...won?.contract.payload,
          properties: { id: { type: "integer" }, raw: {} },
        },
      },
      // Closed, but no object.
      { input: { type: "string" } },
    ];
    expect(changes.map(refusalOf)).toStrictEqual(changes.map(() => refusal));
  });

  it("refuses events beside a vendor's MCP server, as it refuses tools there", () => {
    const { manifest } = defineConnector({
      name: "tracker",
      title: "Tracker",
      mcp: {
        url: "https://mcp.tracker.test/mcp",
        registration: { header: "X-Api-Key" },
      },
    });
    const refusals = connectorManifestSchema
      .safeParse({ ...manifest, events: deals.manifest.events })
      .error?.issues.map(({ message: text }) => text);
    expect(refusals).toContain(
      "A connector serving an MCP server has no hosts, scopes, actions or events of its own"
    );
  });

  it("requires its read action's resource as a string argument, so a permission held to one board holds every poll to it", () => {
    expect(() => boards({ "item.added": itemEvent("items.list", {}) })).toThrow(
      "item.added: its read action is held to its board, so the event takes it as a required string argument"
    );
    expect(() =>
      boards({ "item.added": itemEvent("items.list", { board: v.number() }) })
    ).toThrow("takes it as a required string argument");
    expect(() =>
      boards({
        "item.added": itemEvent("items.list", {
          board: v.string().optional(),
        }),
      })
    ).toThrow("takes it as a required string argument");
  });

  it("requires no argument but its read action's resource, as a poll is sent that alone", () => {
    const refusal =
      "An event requires no argument but its read action's resource: a poll is sent that alone";
    const { manifest } = boards({
      "item.added": itemEvent("items.list", {
        ...onBoard,
        since: v.string().optional(),
      }),
    });

    expect(() =>
      boards({
        "item.added": itemEvent("items.list", {
          ...onBoard,
          since: v.string(),
        }),
      })
    ).toThrow(refusal);
    expect(
      connectorManifestSchema
        .safeParse({
          ...manifest,
          events: {
            "item.added": {
              ...manifest.events?.["item.added"],
              contract: {
                ...manifest.events?.["item.added"]?.contract,
                input: {
                  ...manifest.events?.["item.added"]?.contract.input,
                  required: ["board", "since"],
                },
              },
            },
          },
        })
        .error?.issues.map(({ message: text }) => text)
    ).toStrictEqual([refusal]);
  });

  it("refuses args that let any key through, a payload that isn't a strict object, and a name that isn't lowercase words", () => {
    expect(() =>
      boards({
        "item.added": itemEvent("items.list", { ...onBoard, extra: v.json() }),
      })
    ).toThrow("its args must be strict objects throughout");
    expect(() =>
      boards({
        "item.added": event({
          description: "An item is added",
          action: "items.list",
          args: onBoard,
          payload: v.string(),
          handler: async () =>
            await Promise.resolve({ events: [], cursor: "c", hasMore: false }),
        }),
      })
    ).toThrow("item.added: an event's payload is an object");
    expect(() =>
      boards({
        "item.added": event({
          description: "An item is added",
          action: "items.list",
          args: onBoard,
          // A free-form value is what payload minimality refuses.
          payload: v.object({ id: v.string(), raw: v.json() }),
          handler: async () =>
            await Promise.resolve({ events: [], cursor: "c", hasMore: false }),
        }),
      })
    ).toThrow(
      "item.added: its payload must spell out its fields throughout, with no free-form value"
    );
    expect(() =>
      boards({ "Item Added": itemEvent("items.list", onBoard) })
    ).toThrow("Invalid string");
    // A name every object has, which a lookup by key would find anywhere.
    expect(() =>
      boards({ constructor: itemEvent("items.list", onBoard) })
    ).toThrow("Not an event's name");
  });

  it("refuses two events of one name", () => {
    const served = dealWon.serve("deal.won", {
      title: "Deals",
      hosts: [dealsHost],
      credentialHosts: [dealsHost],
      read: {
        action: "deals.list",
        routes: ["GET /deals"],
        resource: undefined,
      },
    });
    expect(() =>
      serveConnector(
        {
          name: "deals",
          provider: "deals",
          scopes: [],
          hosts: [dealsHost],
          credentialHosts: [dealsHost],
        },
        [],
        [served, served]
      )
    ).toThrow("Two events are named deal.won");
  });

  it("makes the manifest connect decides by: each event's read action, its arguments and its payload", () => {
    expect(deals.manifest.events).toStrictEqual({
      "deal.won": {
        description: "A deal is won",
        action: "deals.list",
        input: ["pipeline_id"],
        contract: { input: dealWonInput, payload: dealWonPayload },
      },
    });
    // Its polls reach its read action's routes, where its credential goes.
    expect(deals.manifest.actions["deals.list"]?.routes).toStrictEqual([
      { method: "GET", host: dealsHost, path: "/api/v2/deals" },
    ]);
    expect(deals.manifest.credentialHosts).toStrictEqual([dealsHost]);
  });
});

describe("its MCP server's events", () => {
  it("lists each event as SEP-3415 describes it, polled only, with the action that carries it", async () => {
    const { result } = await rpc(deals, "events/list");
    expect(result).toStrictEqual({
      resultType: "complete",
      events: [
        {
          name: "deal.won",
          description: "A deal is won",
          delivery: ["poll"],
          inputSchema: dealWonInput,
          payloadSchema: dealWonPayload,
          _meta: { "grasp-os/action": "deals.list" },
        },
      ],
    });
  });

  it("serves the Events extension only where it declares events", async () => {
    const plain = defineConnector({
      name: "boards",
      title: "Boards",
      hosts: [dealsHost],
      auth: keyAuth,
      tools: { "items.list": boardItems },
    });
    const [withEvents, without, listed, polled] = await Promise.all([
      rpc(deals, "initialize"),
      rpc(plain, "initialize"),
      rpc(plain, "events/list"),
      rpc(plain, "events/poll", { name: "deal.won" }),
    ]);
    expect(withEvents.result?.capabilities).toStrictEqual({
      tools: { listChanged: false },
      extensions: { "io.modelcontextprotocol/events": {} },
    });
    expect(without.result?.capabilities).toStrictEqual({
      tools: { listChanged: false },
    });
    expect([listed.error?.code, polled.error?.code]).toStrictEqual([
      -32_601, -32_601,
    ]);
  });
});

describe("a poll", () => {
  afterEach(forgetVendor);

  it("reads events through the poll's egress", async () => {
    vendorAnswers();
    const answer = await throughEgress(
      deals,
      mcpRequest("events/poll", { name: "deal.won" }),
      dealsPage([])
    );
    expect(answer).toMatchObject({
      sent: [
        `GET https://${dealsHost}/api/v2/deals?status=won&sort_by=update_time&sort_direction=desc&limit=1`,
      ],
      message: { result: { events: [], cursor: at("1970-01-01T00:00:00Z") } },
    });
    expect(asked).toStrictEqual([]);
  });

  it("from a null cursor answers no events and where to go on from now, past every deal there is", async () => {
    // Deal 7 and 8 were won at the newest time there is when the listener
    // starts: neither is ever passed on.
    vendorAnswers(
      dealsPage([wonAt(8, "2026-11-30T10:00:00Z")]),
      dealsPage([
        wonAt(7, "2026-11-30T10:00:00Z"),
        wonAt(8, "2026-11-30T10:00:00Z"),
      ])
    );
    const { result } = await poll({ cursor: null });
    expect(result).toStrictEqual({
      resultType: "complete",
      events: [],
      cursor: at("2026-11-30T10:00:00Z", "7", "8"),
      hasMore: false,
      truncated: false,
      _meta: { [droppedEventsMetaKey]: 0 },
    });
    expect(asked).toStrictEqual([
      `GET https://${dealsHost}/api/v2/deals?status=won&sort_by=update_time&sort_direction=desc&limit=1`,
      `GET https://${dealsHost}/api/v2/deals?status=won&updated_since=2026-11-30T10%3A00%3A00Z&sort_by=update_time&sort_direction=asc&limit=50`,
    ]);
    // The first poll after it: listed again from that time, they stay
    // passed; deal 9, won at that same time once the listener started,
    // isn't.
    vendorAnswers(
      dealsPage([
        wonAt(7, "2026-11-30T10:00:00Z"),
        wonAt(8, "2026-11-30T10:00:00Z"),
        wonAt(9, "2026-11-30T10:00:00Z"),
      ])
    );
    const next = await poll({ cursor: result?.cursor });
    expect(next.result?.events).toStrictEqual([
      {
        eventId: "9@2026-11-30T10%3A00%3A00Z",
        name: "deal.won",
        timestamp: "2026-11-30T10:00:00Z",
        data: { id: 9, title: "Deal 9", wonAt: "2026-11-30T10:00:00Z" },
      },
    ]);
    // An absent cursor is a null one; with no won deal, from the start.
    vendorAnswers(dealsPage([]));
    const absent = await poll({});
    expect(absent.result).toMatchObject({
      events: [],
      cursor: at("1970-01-01T00:00:00Z"),
    });
  });

  it("answers what happened since its cursor, each event's ID carrying its record's version: a repeat is the same event, a later win a new one", async () => {
    vendorAnswers(
      dealsPage([
        wonAt(7, "2026-11-30T10:00:00Z"),
        wonAt(8, "2026-11-30T11:00:00Z"),
      ])
    );
    const first = await poll({
      cursor: at("2026-11-30T10:00:00Z", "7"),
      arguments: { pipeline_id: 1 },
    });
    expect(first.result).toStrictEqual({
      resultType: "complete",
      events: [
        {
          eventId: "8@2026-11-30T11%3A00%3A00Z",
          name: "deal.won",
          timestamp: "2026-11-30T11:00:00Z",
          data: { id: 8, title: "Deal 8", wonAt: "2026-11-30T11:00:00Z" },
        },
      ],
      cursor: at("2026-11-30T11:00:00Z", "8"),
      hasMore: false,
      truncated: false,
      _meta: { [droppedEventsMetaKey]: 0 },
    });
    expect(asked).toStrictEqual([
      `GET https://${dealsHost}/api/v2/deals?status=won&pipeline_id=1&updated_since=2026-11-30T10%3A00%3A00Z&sort_by=update_time&sort_direction=asc&limit=50`,
    ]);
    // Deal 7 reopened and won again: the same record, a new event.
    vendorAnswers(
      dealsPage([
        wonAt(8, "2026-11-30T11:00:00Z"),
        wonAt(7, "2026-12-01T09:00:00Z"),
      ])
    );
    const again = await poll({ cursor: first.result?.cursor });
    expect(again.result?.events).toStrictEqual([
      {
        eventId: "7@2026-12-01T09%3A00%3A00Z",
        name: "deal.won",
        timestamp: "2026-12-01T09:00:00Z",
        data: { id: 7, title: "Deal 7", wonAt: "2026-12-01T09:00:00Z" },
      },
    ]);
  });

  it("says hasMore while the vendor has another page, and neither skips nor repeats a deal of the time a page ends at", async () => {
    vendorAnswers(dealsPage([wonAt(7, "2026-11-30T10:05:00Z")], "page-2"));
    const first = await poll({ cursor: at("2026-11-30T10:00:00Z") });
    expect(first.result).toMatchObject({
      hasMore: true,
      cursor: JSON.stringify({
        since: "2026-11-30T10:05:00Z",
        seen: ["7"],
        listing: { since: "2026-11-30T10:00:00Z", page: "page-2" },
      }),
    });
    // The next page starts at the time the last ended at: deal 7 again,
    // which isn't passed on twice, and deal 9, which isn't skipped.
    vendorAnswers(
      dealsPage([
        wonAt(7, "2026-11-30T10:05:00Z"),
        wonAt(9, "2026-11-30T10:05:00Z"),
        wonAt(11, "2026-11-30T10:09:00Z"),
      ])
    );
    const second = await poll({ cursor: first.result?.cursor });
    expect(second.result).toMatchObject({
      hasMore: false,
      cursor: at("2026-11-30T10:09:00Z", "11"),
    });
    expect(
      [first, second].flatMap(({ result }) =>
        z
          .array(z.object({ eventId: z.string() }))
          .parse(result?.events)
          .map(({ eventId }) => eventId)
      )
    ).toStrictEqual([
      "7@2026-11-30T10%3A05%3A00Z",
      "9@2026-11-30T10%3A05%3A00Z",
      "11@2026-11-30T10%3A09%3A00Z",
    ]);
    // The same listing, from the time it started at, on its next page.
    expect(asked[1]).toBe(
      `GET https://${dealsHost}/api/v2/deals?status=won&updated_since=2026-11-30T10%3A00%3A00Z&sort_by=update_time&sort_direction=asc&limit=50&cursor=page-2`
    );
  });

  it("says truncated when it goes on from later than its cursor, skipping what lay between", async () => {
    vendorAnswers(
      dealsPage([wonAt(9, "2026-12-01T08:00:00Z")]),
      dealsPage([wonAt(9, "2026-12-01T08:00:00Z")])
    );
    const { result } = await poll({ cursor: "not a position" });
    expect(result).toStrictEqual({
      resultType: "complete",
      events: [],
      cursor: at("2026-12-01T08:00:00Z", "9"),
      hasMore: false,
      truncated: true,
      _meta: { [droppedEventsMetaKey]: 0 },
    });
  });

  it("refuses a cursor that isn't well-formed text of at most 4 KiB, and arguments its event doesn't take, sending nothing", async () => {
    vendorAnswers();
    const fits = "x".repeat(maxEventCursorBytes);
    // Counted in bytes: three-byte characters fill it sooner.
    const cursors = [
      `${fits}x`,
      "€".repeat(maxEventCursorBytes / 3 + 1),
      7,
      "",
      { since: "now" },
      // Not text: a lone surrogate.
      "c\uD800",
    ];
    const argumentSets = [{ pipeline_id: "1" }, { owner: 1 }, "all"];
    const refused = await Promise.all([
      ...cursors.map(async (cursor) => await pollErrorCode({ cursor })),
      ...argumentSets.map(
        async (args) => await pollErrorCode({ cursor: fits, arguments: args })
      ),
    ]);
    expect(refused).toStrictEqual(
      Array.from(
        { length: cursors.length + argumentSets.length },
        () => -32_602
      )
    );
    const { error } = await poll({ cursor: fits, arguments: { owner: 1 } });
    expect(error?.message).toContain("Invalid arguments");
    expect(asked).toStrictEqual([]);
  });

  it("refuses an event it doesn't declare, and options SEP-3415 offers that it doesn't take", async () => {
    const [unknown, capped, bounded] = await Promise.all([
      rpc(deals, "events/poll", { name: "deal.lost" }),
      poll({ cursor: null, maxEvents: 10 }),
      poll({ cursor: null, maxAgeMs: 1000 }),
    ]);
    expect(unknown.error).toStrictEqual({
      code: eventErrorCodes.notFound,
      message: "No such event",
    });
    expect(capped.error).toStrictEqual({
      code: eventErrorCodes.unsupported,
      message: "A poll here takes no maxEvents",
      data: { option: "maxEvents" },
    });
    expect(bounded.error?.code).toBe(eventErrorCodes.unsupported);
  });

  it("passes the vendor's rate limit and its refusal of the connection on as SEP-3415's errors, and a service it switched off as a failed poll", async () => {
    const cursor = at("2026-11-30T10:00:00Z");
    vendorAnswers(
      new Response(null, { status: 429, headers: { "retry-after": "120" } }),
      new Response(null, { status: 401 }),
      new Response(null, { status: 500 }),
      Response.json({ error: { code: "api_disabled" } }, { status: 403 })
    );
    const throttled = await poll({ cursor });
    const refused = await poll({ cursor });
    const failed = await poll({ cursor });
    const switchedOff = await poll({ cursor });
    expect(throttled.error).toStrictEqual({
      code: eventErrorCodes.resourceExhausted,
      message:
        "Deals is rate limiting requests: nothing was done. Try again later.",
      data: { limit: "vendor_rate", code: "throttled", retryAfterSeconds: 120 },
    });
    expect(refused.error).toMatchObject({
      code: eventErrorCodes.forbidden,
      data: { code: "access_denied" },
    });
    expect(failed.error).toMatchObject({
      code: -32_603,
      data: { code: "failed" },
    });
    // No connection fixes it: never Forbidden, which connect holds against
    // the connection.
    expect(switchedOff.error).toMatchObject({
      code: -32_603,
      data: { code: "service_off" },
    });
  });
});

/**
 * What the hostile event's poll answers, by the board it is polled for:
 * a well-formed answer with each of a change's fields set over it, as a
 * connector's code could, whatever its types say.
 */
const hostileAnswers = new Map<string, EventPoll<typeof Item>>();

const answerWith = (change: Record<string, unknown>) => {
  const answer = quiet();
  for (const [field, value] of Object.entries(change)) {
    Reflect.set(answer, field, value);
  }
  return answer;
};

const hostile = boards({
  "item.added": event({
    description: "An item is added",
    action: "items.list",
    args: onBoard,
    payload: Item,
    handler: async (_ctx, args) =>
      await Promise.resolve(hostileAnswers.get(args.board) ?? quiet()),
  }),
  "item.limited": event({
    description: "An item is limited",
    action: "items.list",
    args: onBoard,
    payload: Item,
    // The connector's own error, with the wait its board names.
    handler: async (_ctx, args) => {
      await Promise.resolve();
      throw new ToolError("Slow down", {
        code: "throttled",
        retryAfterSeconds: Number(args.board),
      });
    },
  }),
  "item.seen": event({
    description: "An item is seen",
    action: "items.list",
    args: onBoard,
    payload: Item,
    handler: async ({ api }) => {
      // Past its read action's routes: a write to the board.
      await api.post("/boards/{board}/items", { path: { board: "b" } });
      return quiet();
    },
  }),
});

/** A poll of the hostile event answering `change`, from `cursor`. */
const pollHostile = async (
  board: string,
  change: Record<string, unknown>,
  cursor: string | null = "c"
) => {
  hostileAnswers.set(board, answerWith(change));
  return await rpc(hostile, "events/poll", {
    name: "item.added",
    arguments: { board },
    cursor,
  });
};

const occurrence = (overrides: Record<string, unknown> = {}) => ({
  id: "i1",
  timestamp: "2026-12-01T09:00:00.123+01:00",
  data: { id: "i1" },
  ...overrides,
});

const notDeclared = {
  code: -32_603,
  message: "The connector's poll answer isn't what its event declares",
};

describe("a poll's answer, never taken on the connector's word", () => {
  afterEach(forgetVendor);

  it("fails a poll whose handler answers what its event doesn't declare as a whole", async () => {
    const changes: Record<string, unknown>[] = [
      { events: "none" },
      { events: Array.from({ length: maxPollEvents + 1 }, () => occurrence()) },
      { cursor: 7 },
      { cursor: "" },
      { cursor: "x".repeat(maxEventCursorBytes + 1) },
      { cursor: null },
      { hasMore: "yes" },
      { hasMore: undefined },
      { truncated: 1 },
      // Not text: a lone surrogate, which no cursor can carry.
      { cursor: "c\uD800" },
    ];
    // By its place in the list: a change that isn't text (a lone
    // surrogate) can't be printed where a failure reports it.
    const answered = await Promise.all(
      changes.map(async (change, index) => {
        const { error } = await pollHostile(`bad-${index}`, change);
        return { index, error };
      })
    );
    expect(answered).toStrictEqual(
      changes.map((_change, index) => ({ index, error: notDeclared }))
    );
    // A value that throws as it is read, outside an occurrence, too.
    hostileAnswers.set(
      "throwing",
      Object.defineProperty(quiet(), "cursor", {
        get: () => {
          throw new Error("Read me not");
        },
      })
    );
    const throwing = await rpc(hostile, "events/poll", {
      name: "item.added",
      arguments: { board: "throwing" },
      cursor: "c",
    });
    expect(throwing.error).toStrictEqual(notDeclared);
  });

  it("leaves out alone each occurrence that isn't what its event declares, counting it, and answers the others and its cursor", async () => {
    const throwing = Object.defineProperty(occurrence(), "data", {
      get: () => {
        throw new Error("Read me not");
      },
    });
    const unfit: unknown[] = [
      7,
      occurrence({ id: "" }),
      occurrence({ id: 7 }),
      occurrence({ version: "" }),
      occurrence({ timestamp: "yesterday" }),
      occurrence({ timestamp: "2026-13-01T09:00:00Z" }),
      occurrence({ timestamp: "2026-02-30T09:00:00Z" }),
      occurrence({ timestamp: "2026-12-01T24:00:00Z" }),
      occurrence({ timestamp: "2026-12-01T09:00:00+24:00" }),
      // Not text: a lone surrogate, which no event ID can carry.
      occurrence({ id: "i\uD800" }),
      occurrence({ version: "\uDC00v" }),
      occurrence({ data: { id: 1 } }),
      occurrence({ data: { id: "i1", body: "undeclared" } }),
      occurrence({ data: "i1" }),
      occurrence({ id: "x".repeat(600) }),
      // Its ID fits, but not once its `@`, percent-encoded, is.
      occurrence({ id: "@".repeat(171) }),
      occurrence({ data: { id: "x".repeat(maxEventDataBytes) } }),
      // A value that throws as it is read.
      throwing,
    ];
    const events: unknown[] = [occurrence({ id: "first" })];
    // A hole: no occurrence where one is counted.
    events.length = 2;
    events.push(...unfit, occurrence({ id: "last", version: "v2" }));
    const { result } = await pollHostile("mixed", {
      events,
      cursor: "past-all",
      hasMore: true,
    });
    expect(result).toStrictEqual({
      resultType: "complete",
      events: [
        {
          eventId: "first",
          name: "item.added",
          timestamp: "2026-12-01T09:00:00.123+01:00",
          data: { id: "i1" },
        },
        {
          eventId: "last@v2",
          name: "item.added",
          timestamp: "2026-12-01T09:00:00.123+01:00",
          data: { id: "i1" },
        },
      ],
      cursor: "past-all",
      hasMore: true,
      truncated: false,
      _meta: { [droppedEventsMetaKey]: unfit.length + 1 },
    });
    // What connect takes of it: every one left out, counted.
    const alone = await pollHostile("alone", {
      events: [occurrence({ data: "i1" })],
    });
    expect(eventPollResultSchema.parse(alone.result)).toMatchObject({
      events: [],
      cursor: "c",
      _meta: { [droppedEventsMetaKey]: 1 },
    });
  });

  it("from a null cursor fails a poll that answers events or more to come, as no backfill", async () => {
    const changes = [
      { events: [occurrence()] },
      { hasMore: true },
      { truncated: true },
    ];
    const answered = await Promise.all(
      changes.map(async (change, index) => {
        const { error } = await pollHostile(`now-${index}`, change, null);
        return error;
      })
    );
    expect(answered).toStrictEqual(changes.map(() => notDeclared));
    const { result } = await pollHostile("now-quiet", {}, null);
    expect(result?.events).toStrictEqual([]);
  });

  it("answers hasMore as often as its handler says: capping a source that never runs dry is its caller's", async () => {
    // One poll is one call: the server keeps nothing between polls, and
    // connect polls a source that said so again at its next sync.
    const endless = { events: [occurrence()], hasMore: true };
    const answered = await Promise.all(
      ["a", "b", "c"].map(async (board) => {
        const { result } = await pollHostile(board, endless);
        return result?.hasMore;
      })
    );
    expect(answered).toStrictEqual([true, true, true]);
  });

  it("passes on a wait the connector's own error names as whole seconds, none to an hour, and none it can't mean", async () => {
    const waits = ["120", "2.5", "1e12", "-5", "Infinity", "x"];
    const answered = await Promise.all(
      waits.map(async (board) => {
        const { error } = await rpc(hostile, "events/poll", {
          name: "item.limited",
          arguments: { board },
          cursor: "c",
        });
        return error?.data;
      })
    );
    const throttled = { limit: "vendor_rate", code: "throttled" };
    expect(answered).toStrictEqual([
      { ...throttled, retryAfterSeconds: 120 },
      { ...throttled, retryAfterSeconds: 3 },
      { ...throttled, retryAfterSeconds: 3600 },
      { ...throttled, retryAfterSeconds: 0 },
      throttled,
      throttled,
    ]);
  });

  it("sends a poll only on its read action's routes, refusing any other before it is sent", async () => {
    vendorAnswers();
    const { error } = await rpc(hostile, "events/poll", {
      name: "item.seen",
      arguments: { board: "b" },
      cursor: "c",
    });
    expect(error).toMatchObject({
      code: -32_603,
      message: "POST /boards/{board}/items isn't one of the tool's routes",
    });
    expect(asked).toStrictEqual([]);
  });

  it("is taken by connect only as the poll result schema says, whatever the isolate answers", async () => {
    vendorAnswers(dealsPage([wonAt(7, "2026-11-30T10:00:00Z")]));
    const { result } = await poll({ cursor: at("2026-11-30T10:00:00Z") });
    expect(eventPollResultSchema.safeParse(result).success).toBeTruthy();
    const won = {
      eventId: "7",
      name: "deal.won",
      timestamp: "2026-11-30T10:00:00Z",
      data: { id: 7 },
    };
    const valid = {
      resultType: "complete",
      events: [won],
      cursor: "c",
      hasMore: false,
      truncated: false,
      _meta: { [droppedEventsMetaKey]: 1 },
    };
    expect(eventPollResultSchema.safeParse(valid).success).toBeTruthy();
    const changes: Record<string, unknown>[] = [
      { resultType: "incomplete" },
      { events: Array.from({ length: maxPollEvents + 1 }, () => won) },
      { cursor: null },
      { cursor: "€".repeat(maxEventCursorBytes / 3 + 1) },
      { hasMore: "true" },
      { truncated: undefined },
      { nextPollMs: 0 },
      { events: [{ ...won, eventId: "" }] },
      { events: [{ ...won, eventId: "x".repeat(513) }] },
      { events: [{ ...won, name: "Deal Won" }] },
      { events: [{ ...won, timestamp: "1 Dec 2026" }] },
      { events: [{ ...won, data: [7] }] },
      { events: [{ ...won, data: { blob: "x".repeat(maxEventDataBytes) } }] },
      { events: [{ ...won, extra: true }] },
      // The count of those left out: always said, a whole number, and
      // with those kept, no more than a poll answers.
      { _meta: undefined },
      { _meta: {} },
      { _meta: { [droppedEventsMetaKey]: -1 } },
      { _meta: { [droppedEventsMetaKey]: 0.5 } },
      { _meta: { [droppedEventsMetaKey]: maxPollEvents } },
      { _meta: { [droppedEventsMetaKey]: 0, extra: true } },
    ];
    expect(
      changes.map((change) => ({
        change,
        taken: eventPollResultSchema.safeParse({ ...valid, ...change }).success,
      }))
    ).toStrictEqual(changes.map((change) => ({ change, taken: false })));
  });
});
