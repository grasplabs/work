import { syncItemLimits } from "@grasp-os/shared/sync-limits";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { z } from "zod";

import {
  auth,
  defineConnector,
  droppedEventsMetaKey,
  droppedIdsMetaKey,
  event,
  isWhole,
  eventErrorCodes,
  maxEventCursorBytes,
  maxEventDataBytes,
  maxPollEvents,
  sync,
  syncEventMetaKey,
  syncModeMetaKey,
  syncPollResultSchemaOf,
  tool,
  ToolError,
  v,
} from "../../src/connector/connector.ts";
import type {
  Api,
  Connector,
  ConnectorEvent,
  Infer,
  SyncPage,
} from "../../src/connector/connector.ts";
import { connectorManifestSchema } from "../../src/connector/manifest.ts";

// A sync a connector declares: records kept in step with the vendor's,
// served as an event is (`events/list`, `events/poll`), marked as a sync,
// and read a page at a time from a checkpoint. The ways it can go wrong
// first: a sync carried by a write or by a tool the connector doesn't
// have, a place a permission can't hold it to, reads of its own that
// write, deliver or reach past its place, a record without an ID, a
// checkpoint too large to keep or that can't be read again, a page that
// never gets anywhere, an answer that isn't what the sync declares,
// whatever the connector's code says of it, and a record its reader would
// delete for want of being told it was left out.

const host = "api.shelves.test";

/**
 * A second host of the vendor's, its files', which its shelf reads don't
 * reach: a connector with it names the host of every route.
 */
const otherHost = "files.shelves.test";

/** A host template named after the shelf reads' resource. */
const shelfHost = "{shelf}.shelves.test";

/** A shelf's item, as the vendor answers it. */
interface Stocked {
  id: string;
  name: string;
  count: number;
}

/**
 * A fake of the vendor: one shelf's items, and its log of changes, each
 * the ID it changed under a sequence number. It lists items by ID, two
 * a page, each page with the sequence number it is at; and the changes
 * since a number, two a page, each with the item as it is now, or null
 * once it is gone. Changes before `floor` are forgotten: asking for them
 * answers 410, as Microsoft Graph does for a delta link too old.
 */
interface Vendor {
  items: Map<string, Stocked>;
  log: { seq: number; id: string }[];
  seq: number;
  floor: number;
  /** Each request it was sent, in order. */
  asked: string[];
  /** Answers the next request with this, once, rather than as above. */
  next: Response | undefined;
}

const vendor: Vendor = {
  items: new Map(),
  log: [],
  seq: 0,
  floor: 0,
  asked: [],
  next: undefined,
};

const stock = (item: Stocked) => {
  vendor.seq += 1;
  vendor.items.set(item.id, item);
  vendor.log.push({ seq: vendor.seq, id: item.id });
};

const remove = (id: string) => {
  vendor.seq += 1;
  vendor.items.delete(id);
  vendor.log.push({ seq: vendor.seq, id });
};

const perPage = 2;

const vendorAnswer = (url: URL): Response => {
  const listing = /^\/shelves\/[^/]+\/items$/u.test(url.pathname);
  if (listing) {
    const after = url.searchParams.get("after") ?? "";
    const rest = [...vendor.items.values()]
      .filter(({ id }) => id > after)
      .toSorted((a, b) => a.id.localeCompare(b.id));
    const items = rest.slice(0, perPage);
    return Response.json({
      items,
      next: rest.length > perPage ? (items.at(-1)?.id ?? null) : null,
      seq: vendor.seq,
    });
  }
  const since = Number(url.searchParams.get("since"));
  if (since < vendor.floor) {
    return Response.json(
      { error: { code: "resyncRequired" } },
      { status: 410 }
    );
  }
  const rest = vendor.log.filter(({ seq }) => seq > since);
  return Response.json({
    changes: rest.slice(0, perPage).map(({ seq, id }) => ({
      seq,
      id,
      item: vendor.items.get(id) ?? null,
    })),
    more: rest.length > perPage,
  });
};

/** Puts the vendor's fake behind `fetch` for each test, and empties it after. */
const withVendor = () => {
  beforeEach(() => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const request = new Request(input, init);
      vendor.asked.push(`${request.method} ${request.url}`);
      const { next } = vendor;
      vendor.next = undefined;
      return await Promise.resolve(next ?? vendorAnswer(new URL(request.url)));
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vendor.items.clear();
    vendor.log.length = 0;
    vendor.seq = 0;
    vendor.floor = 0;
    vendor.asked.length = 0;
    vendor.next = undefined;
  });
};

const Item = v.object({
  id: v.string(),
  name: v.string(),
  count: v.number().integer(),
});

const ItemsPage = v.object({
  items: v.array(Item),
  next: v.string().nullable(),
  seq: v.number().integer(),
});

const ChangesPage = v.object({
  changes: v.array(
    v.object({
      seq: v.number().integer(),
      id: v.string(),
      item: Item.nullable(),
    })
  ),
  more: v.boolean(),
});

const keyAuth = auth.apiKey({
  header: "x-api-token",
  account: { url: `https://${host}/me`, id: "/id" },
});

/** A shelf's items: a read held to one shelf, as a permission can be. */
const shelfItems = tool({
  description: "Lists a shelf's items",
  readOnly: true,
  reach: "company",
  resource: "shelf",
  routes: ["GET /shelves/{shelf}/items", "GET /shelves/{shelf}/changes"],
  args: { shelf: v.string() },
  returns: v.object({ items: v.array(Item) }),
  handler: async ({ shelf }, api) => {
    const { items } = await api.get("/shelves/{shelf}/items", {
      path: { shelf },
      returns: ItemsPage,
    });
    return { items };
  },
});

/** Every item there is: a read held to nothing. */
const allItems = tool({
  description: "Lists every item",
  readOnly: true,
  reach: "company",
  routes: ["GET /items"],
  args: {},
  returns: v.object({ items: v.array(Item) }),
  handler: async (_args, api) =>
    await api.get("/items", { returns: v.object({ items: v.array(Item) }) }),
});

/** Any item by its ID, held to nothing: a GET of it, and a HEAD of its headers. */
const oneItem = tool({
  description: "Reads an item by its ID",
  readOnly: true,
  reach: "company",
  routes: ["GET /items/{item}", "HEAD /heads/{item}"],
  args: { item: v.string().segment() },
  returns: Item,
  handler: async ({ item }, api) =>
    await api.get("/items/{item}", { path: { item }, returns: Item }),
});

/** A read whose vendor forgot where it was: `restart` means nothing here. */
const staleItems = tool({
  description: "Lists items from a token",
  readOnly: true,
  reach: "company",
  routes: ["GET /items"],
  args: {},
  returns: v.object({ items: v.array(Item) }),
  handler: async () => {
    await Promise.resolve();
    throw new ToolError("The token is gone", { code: "restart" });
  },
});

/**
 * A shelf's items from a vendor that takes the shelf in the query: the
 * egress can't hold the read to it, its code does.
 */
const queriedItems = tool({
  description: "Lists a shelf's items, the shelf named in the query",
  readOnly: true,
  reach: "company",
  resource: "shelf",
  routes: ["GET /items"],
  args: { shelf: v.string() },
  returns: v.object({ items: v.array(Item) }),
  handler: async ({ shelf }, api) =>
    await api.get("/items", {
      query: { shelf },
      returns: v.object({ items: v.array(Item) }),
    }),
});

/** A shelf's items, by a route that names the shelf in its path and one that doesn't. */
const mixedItems = tool({
  description: "Lists a shelf's items, or every item",
  readOnly: true,
  reach: "company",
  resource: "shelf",
  routes: ["GET /items", "GET /shelves/{shelf}/items"],
  args: { shelf: v.string() },
  returns: v.object({ items: v.array(Item) }),
  handler: async ({ shelf }, api) => {
    const { items } = await api.get("/shelves/{shelf}/items", {
      path: { shelf },
      returns: ItemsPage,
    });
    return { items };
  },
});

/** A read held to a shelf that sends no request at all. */
const noItems = tool({
  description: "Lists none of a shelf's items",
  readOnly: true,
  reach: "company",
  resource: "shelf",
  routes: [],
  args: { shelf: v.string() },
  returns: v.object({ items: v.array(Item) }),
  handler: async () => await Promise.resolve({ items: [] }),
});

const addItem = tool({
  description: "Adds an item to a shelf",
  readOnly: false,
  reach: "company",
  resource: "shelf",
  routes: ["POST /shelves/{shelf}/items"],
  args: { shelf: v.string(), name: v.string() },
  returns: Item,
  handler: async ({ shelf, name }, api) =>
    await api.post("/shelves/{shelf}/items", {
      path: { shelf },
      body: { name },
      returns: Item,
    }),
});

/** A shelves connector with `events`, besides its eight tools. */
const shelves = (events: Readonly<Record<string, ConnectorEvent>>) =>
  defineConnector({
    name: "shelves",
    title: "Shelves",
    hosts: [host],
    auth: keyAuth,
    tools: {
      "items.list": shelfItems,
      "items.all": allItems,
      "items.one": oneItem,
      "items.stale": staleItems,
      "items.query": queriedItems,
      "items.mixed": mixedItems,
      "items.none": noItems,
      "items.add": addItem,
    },
    events,
  });

/**
 * Where a read of a shelf goes on from: a listing's next page, and the
 * change it began at; or the change its changes have passed.
 */
const Position = v.object({
  listing: v
    .object({ from: v.number().integer(), after: v.string() })
    .optional(),
  since: v.number().integer().optional(),
});

/** The position `checkpoint` names: one it can't read starts over. */
const positionOf = (checkpoint: string) => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(checkpoint);
  } catch {
    parsed = undefined;
  }
  const checked = Position["~standard"].validate(parsed);
  if (checked.issues !== undefined) {
    throw new ToolError("Not a checkpoint of this sync", { code: "restart" });
  }
  return checked.value;
};

/** The page of a shelf's listing from `checkpoint`. */
const listed = async (
  api: Api,
  shelf: string,
  checkpoint: string | null
): Promise<SyncPage<typeof Item>> => {
  const listing =
    checkpoint === null ? undefined : positionOf(checkpoint).listing;
  if (checkpoint !== null && listing === undefined) {
    throw new Error("Not a listing's checkpoint");
  }
  const page = await api.get("/shelves/{shelf}/items", {
    path: { shelf },
    query: { after: listing?.after },
    returns: ItemsPage,
  });
  // Changes go on from where the listing began, so nothing changed while
  // it went on is missed.
  const from = listing?.from ?? page.seq;
  return page.next === null
    ? {
        records: page.items,
        checkpoint: JSON.stringify({ since: from }),
        hasMore: false,
      }
    : {
        records: page.items,
        checkpoint: JSON.stringify({ listing: { from, after: page.next } }),
        hasMore: true,
      };
};

/** The page of a shelf's changes since `checkpoint`. */
const changed = async (
  api: Api,
  shelf: string,
  checkpoint: string | null
): Promise<SyncPage<typeof Item>> => {
  const since = checkpoint === null ? undefined : positionOf(checkpoint).since;
  if (since === undefined) {
    throw new Error("Not a checkpoint of changes");
  }
  let page: Infer<typeof ChangesPage>;
  try {
    page = await api.get("/shelves/{shelf}/changes", {
      path: { shelf },
      query: { since },
      returns: ChangesPage,
    });
  } catch (error) {
    if (error instanceof ToolError && error.reason === "resyncRequired") {
      throw new ToolError("The shelf's changes from there are gone", {
        code: "restart",
      });
    }
    throw error;
  }
  const { changes, more } = page;
  return {
    records: changes.flatMap(({ item }) => (item === null ? [] : [item])),
    deleted: changes.flatMap(({ id, item }) => (item === null ? [id] : [])),
    checkpoint: JSON.stringify({ since: changes.at(-1)?.seq ?? since }),
    hasMore: more,
  };
};

const shelfSync = sync({
  description: "A shelf's items",
  action: "items.list",
  place: v.string(),
  record: Item,
  read: async ({ checkpoint, mode, args: { place } }, api) =>
    mode === "listing"
      ? await listed(api, place, checkpoint)
      : await changed(api, place, checkpoint),
});

const store = shelves({ items: shelfSync });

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

/** A poll of `name` on `connector`, in `mode`, from `cursor`. */
const pollOf = async (
  connector: Connector,
  name: string,
  mode: string | undefined,
  cursor: unknown,
  shelf = "front"
) =>
  await rpc(connector, "events/poll", {
    name,
    arguments: { shelf },
    cursor,
    ...(mode === undefined ? {} : { _meta: { [syncModeMetaKey]: mode } }),
  });

/** A page of the shelf's sync, taken as connect takes it. */
const page = async (mode: "listing" | "changes", cursor: string | null) => {
  const { result, error } = await pollOf(store, "items", mode, cursor);
  expect(error).toBeUndefined();
  return syncPollResultSchemaOf({ mode, cursor }).parse(result);
};

const item = (id: string, count = 1): Stocked => ({
  id,
  name: `Item ${id}`,
  count,
});

describe("a sync's pages", () => {
  withVendor();

  it("keep a shelf in step: a listing from null to its end, then the changes since it began, an update and a deletion, then caught up", async () => {
    for (const id of ["a", "b", "c"]) {
      stock(item(id));
    }
    const first = await page("listing", null);
    // Changed while the listing goes on, past the page that listed it.
    stock(item("a", 2));
    const last = await page("listing", first.cursor);
    const since = await page("changes", last.cursor);
    remove("b");
    stock(item("c", 5));
    stock(item("d"));
    const next = await page("changes", since.cursor);
    const rest = await page("changes", next.cursor);
    const caughtUp = await page("changes", rest.cursor);
    expect(
      [first, last, since, next, rest, caughtUp].map(
        ({ records, deleted, hasMore }) => ({ records, deleted, hasMore })
      )
    ).toStrictEqual([
      { records: [item("a"), item("b")], deleted: [], hasMore: true },
      { records: [item("c")], deleted: [], hasMore: false },
      { records: [item("a", 2)], deleted: [], hasMore: false },
      { records: [item("c", 5)], deleted: ["b"], hasMore: true },
      { records: [item("d")], deleted: [], hasMore: false },
      { records: [], deleted: [], hasMore: false },
    ]);
    expect(caughtUp.cursor).toBe(rest.cursor);
    expect(vendor.asked).toStrictEqual([
      `GET https://${host}/shelves/front/items`,
      `GET https://${host}/shelves/front/items?after=b`,
      `GET https://${host}/shelves/front/changes?since=3`,
      `GET https://${host}/shelves/front/changes?since=4`,
      `GET https://${host}/shelves/front/changes?since=6`,
      `GET https://${host}/shelves/front/changes?since=7`,
    ]);
  });

  it("say restart when the vendor can never read their checkpoint again, and a listing from null starts over", async () => {
    stock(item("a"));
    const { cursor } = await page("listing", null);
    stock(item("b"));
    stock(item("c"));
    vendor.floor = 2;
    const expired = await pollOf(store, "items", "changes", cursor);
    expect(expired.error).toStrictEqual({
      code: -32_603,
      message: "The shelf's changes from there are gone",
      data: { code: "restart" },
    });
    const again = await page("listing", null);
    expect(again.records).toStrictEqual([item("a"), item("b")]);
  });

  it("refuse a poll without its mode, changes from null, a checkpoint that isn't well-formed text of at most 4 KiB, and arguments but its place, sending nothing", async () => {
    const polls: [string | undefined, unknown][] = [
      [undefined, null],
      ["everything", null],
      ["changes", null],
      ["listing", ""],
      ["listing", 7],
      ["listing", "\uD800"],
      ["listing", "€".repeat(maxEventCursorBytes / 3 + 1)],
    ];
    const refusals = await Promise.all(
      polls.map(async ([mode, cursor]) => {
        const { error } = await pollOf(store, "items", mode, cursor);
        return error?.code;
      })
    );
    const extra = await rpc(store, "events/poll", {
      name: "items",
      arguments: { shelf: "front", since: "2026-12-01" },
      cursor: null,
      _meta: { [syncModeMetaKey]: "listing" },
    });
    expect([...refusals, extra.error?.code]).toStrictEqual(
      [...refusals, extra].map(() => -32_602)
    );
    expect(vendor.asked).toStrictEqual([]);
  });

  it("start over from a checkpoint their connector can't parse or doesn't recognise, and fail from one of the other mode, sending nothing", async () => {
    stock(item("a"));
    stock(item("b"));
    stock(item("c"));
    const { cursor } = await page("listing", null);
    vendor.asked.length = 0;
    const unparsed = await pollOf(
      store,
      "items",
      "changes",
      "not a checkpoint"
    );
    const unknown = await pollOf(
      store,
      "items",
      "listing",
      JSON.stringify({ since: "yesterday" })
    );
    // A listing's checkpoint, read as changes': the caller asked wrong.
    const wrong = await pollOf(store, "items", "changes", cursor);
    const restart = {
      code: -32_603,
      message: "Not a checkpoint of this sync",
      data: { code: "restart" },
    };
    expect([unparsed.error, unknown.error, wrong.error]).toStrictEqual([
      restart,
      restart,
      { code: -32_603, message: "The poll failed" },
    ]);
    expect(vendor.asked).toStrictEqual([]);
  });

  it("pass the vendor's rate limit on as SEP-3415's, and its unavailability as an event's poll does", async () => {
    vendor.next = new Response(null, {
      status: 429,
      headers: { "retry-after": "120" },
    });
    const throttled = await pollOf(store, "items", "listing", null);
    vendor.next = new Response(null, {
      status: 503,
      headers: { "retry-after": "30" },
    });
    const unavailable = await pollOf(store, "items", "listing", null);
    expect(throttled.error).toMatchObject({
      code: eventErrorCodes.resourceExhausted,
      data: { limit: "vendor_rate", code: "throttled", retryAfterSeconds: 120 },
    });
    expect(unavailable.error).toStrictEqual({
      code: -32_603,
      message: "Shelves is unavailable. Try again later.",
      data: { code: "unavailable", retryAfterSeconds: 30 },
    });
  });
});

/** A route as a manifest declares it. */
const route = (path: string, method = "GET", on = host) => ({
  method,
  host: on,
  path,
});

/** The manifest's rule for a sync's own routes. */
const ownRoutesRule =
  "A sync's own routes name no path parameter but its read action's resource, and name it unless every route of that action leaves it out of the path; then they stay on that action's hosts. Where the action has no resource, a route names one only under a GET of the action's, on its host, adding fixed segments alone";

describe("a sync's listing and manifest", () => {
  it("lists it as an event, polled only, marked as a sync with the action that carries it and its record as what it answers", async () => {
    const { result } = await rpc(store, "events/list");
    expect(result).toStrictEqual({
      resultType: "complete",
      events: [
        {
          name: "items",
          description: "A shelf's items",
          delivery: ["poll"],
          inputSchema: {
            type: "object",
            properties: { shelf: { type: "string" } },
            required: ["shelf"],
            additionalProperties: false,
          },
          payloadSchema: {
            type: "object",
            properties: {
              id: { type: "string" },
              name: { type: "string" },
              count: { type: "integer" },
            },
            required: ["id", "name", "count"],
            additionalProperties: false,
          },
          _meta: { "grasp-os/action": "items.list", [syncEventMetaKey]: true },
        },
      ],
    });
  });

  it("makes the manifest connect decides by: the read action, the place, the record, marked as a sync", () => {
    const items = store.manifest.events?.items;
    expect({
      action: items?.action,
      input: items?.input,
      sync: items?.sync,
      parses: connectorManifestSchema.safeParse(store.manifest).success,
    }).toStrictEqual({
      action: "items.list",
      input: ["shelf"],
      sync: true,
      parses: true,
    });
    const refusals = connectorManifestSchema
      .safeParse({
        ...store.manifest,
        events: {
          items: {
            ...items,
            contract: {
              ...items?.contract,
              payload: {
                type: "object",
                properties: {
                  name: { type: "string" },
                  count: { type: "integer" },
                },
                required: ["name", "count"],
                additionalProperties: false,
              },
            },
          },
        },
      })
      .error?.issues.map(({ message: text }) => text);
    expect(refusals).toStrictEqual([
      "A sync's record has a required string `id`",
    ]);
  });

  it("refuses a manifest whose sync reads past its action's place: a write, a delivery, another host, a route without the place, an argument but the place, or routes on an event", () => {
    const items = store.manifest.events?.items;
    const refusalOf = (change: Record<string, unknown>) =>
      connectorManifestSchema
        .safeParse({
          ...store.manifest,
          events: { items: { ...items, ...change } },
        })
        .error?.issues.map(({ message: text }) => text) ?? [];
    const cases: [Record<string, unknown>, string][] = [
      [
        { routes: [route("/shelves/{shelf}/items", "POST")] },
        "A sync only reads: its own routes are GETs and HEADs, following no redirect",
      ],
      [
        { routes: [route("/shelves/{shelf}/chat.postMessage")] },
        "A sync runs on its own, so its routes may not deliver to people",
      ],
      [
        { routes: [route("/shelves/{shelf}/feed", "GET", "elsewhere.test")] },
        "Every route's host must be one of the connector's hosts",
      ],
      [{ routes: [route("/feed")] }, ownRoutesRule],
      [{ routes: [route("/{kind}/{shelf}/feed")] }, ownRoutesRule],
      [
        { input: ["shelf", "since"] },
        "A sync takes no argument but its place, its read action's resource",
      ],
      [
        { sync: undefined, routes: [route("/shelves/{shelf}/feed")] },
        "Only a sync declares routes of its own: an event reads its action's",
      ],
    ];
    expect(
      cases.map(([change, refusal]) => refusalOf(change).includes(refusal))
    ).toStrictEqual(cases.map(() => true));
    expect(
      refusalOf({
        routes: [
          route("/shelves/{shelf}/feed"),
          route("/shelves/{shelf}/feed", "HEAD"),
        ],
      })
    ).toStrictEqual([]);
  });

  it("lets a sync's own routes leave out its place only where its action has routes and none names it in the path, then on that action's hosts; never name another parameter; and holds every one to it where any route of the action names it", () => {
    const items = store.manifest.events?.items;
    /** The manifest's refusals of `items` on `action` with one own route. */
    const refusalsOf = (
      action: string,
      sent: ReturnType<typeof route>,
      manifest: Record<string, unknown> = store.manifest
    ) =>
      connectorManifestSchema
        .safeParse({
          ...manifest,
          events: { items: { ...items, action, routes: [sent] } },
        })
        .error?.issues.map(({ message: text }) => text) ?? [];
    // `items.query`, sending nothing, and on a host template named after
    // its resource, whose `{shelf}` the connection fills, not the place.
    const query = store.manifest.actions["items.query"];
    const unrouted = {
      ...store.manifest,
      actions: {
        ...store.manifest.actions,
        "items.query": { ...query, routes: [] },
      },
    };
    const twoHosted = {
      ...store.manifest,
      hosts: [...store.manifest.hosts, otherHost],
    };
    const templated = {
      ...store.manifest,
      hosts: [...store.manifest.hosts, shelfHost],
      actions: {
        ...store.manifest.actions,
        "items.query": {
          ...query,
          routes: [route("/items", "GET", shelfHost)],
        },
      },
    };
    expect({
      queriedWithout: refusalsOf("items.query", route("/items/changes")),
      queriedWith: refusalsOf("items.query", route("/shelves/{shelf}")),
      queriedRepeated: refusalsOf(
        "items.query",
        route("/shelves/{shelf}/{shelf}")
      ),
      queriedOther: refusalsOf("items.query", route("/items/{item}")),
      queriedBeside: refusalsOf(
        "items.query",
        route("/shelves/{shelf}/{kind}")
      ),
      queriedElsewhere: refusalsOf(
        "items.query",
        route("/items/changes", "GET", otherHost),
        twoHosted
      ),
      queriedNamedElsewhere: refusalsOf(
        "items.query",
        route("/shelves/{shelf}", "GET", otherHost),
        twoHosted
      ),
      unroutedWithout: refusalsOf(
        "items.query",
        route("/items/changes"),
        unrouted
      ),
      unroutedWith: refusalsOf(
        "items.query",
        route("/shelves/{shelf}"),
        unrouted
      ),
      templatedOnItsHost: refusalsOf(
        "items.query",
        route("/items/changes", "GET", shelfHost),
        templated
      ),
      templatedOffItsHost: refusalsOf(
        "items.query",
        route("/items/changes"),
        templated
      ),
      mixedWithout: refusalsOf("items.mixed", route("/items/changes")),
      mixedWith: refusalsOf("items.mixed", route("/shelves/{shelf}/changes")),
    }).toStrictEqual({
      queriedWithout: [],
      queriedWith: [],
      // Each `{shelf}` bound to the same place.
      queriedRepeated: [],
      queriedOther: [ownRoutesRule],
      queriedBeside: [ownRoutesRule],
      // Off the hosts the action reaches.
      queriedElsewhere: [ownRoutesRule],
      // Named, so the egress binds it to the place, on any of the hosts.
      queriedNamedElsewhere: [],
      // Its action sends nothing, so nothing shows where it reads.
      unroutedWithout: [ownRoutesRule],
      unroutedWith: [],
      // A host template's `{shelf}` is no path parameter.
      templatedOnItsHost: [],
      templatedOffItsHost: [ownRoutesRule],
      mixedWithout: [ownRoutesRule],
      mixedWith: [],
    });
  });

  it("lets a sync whose action has no resource read by a parameter only under a GET of that action's, on its host, adding fixed segments alone", () => {
    const one = store.manifest.actions["items.one"];
    /** The manifest's refusals of a sync on `items.one` with one own route. */
    const refusalsOf = (
      sent: ReturnType<typeof route>,
      manifest: Record<string, unknown> = store.manifest
    ) =>
      connectorManifestSchema
        .safeParse({
          ...manifest,
          events: {
            items: {
              ...store.manifest.events?.items,
              action: "items.one",
              input: [],
              contract: {
                ...store.manifest.events?.items?.contract,
                input: {
                  type: "object",
                  properties: {},
                  additionalProperties: false,
                },
              },
              routes: [sent],
            },
          },
        })
        .error?.issues.map(({ message: text }) => text) ?? [];
    // `items.one`'s item read on a second host too, which a route under
    // the first host's reaches nothing of.
    const twoHosted = {
      ...store.manifest,
      hosts: [...store.manifest.hosts, otherHost],
      actions: {
        ...store.manifest.actions,
        "items.one": {
          ...one,
          routes: [
            ...(one?.routes ?? []),
            route("/files/{item}", "GET", otherHost),
          ],
        },
      },
    };
    expect({
      under: refusalsOf(route("/items/{item}/permissions")),
      headUnder: refusalsOf(route("/items/{item}/permissions", "HEAD")),
      fixedOnly: refusalsOf(route("/items/changes")),
      notUnder: refusalsOf(route("/readers/{item}")),
      renamed: refusalsOf(route("/items/{id}/permissions")),
      moved: refusalsOf(route("/items/permissions/{item}")),
      further: refusalsOf(route("/items/{item}/permissions/{permission}")),
      itself: refusalsOf(route("/items/{item}")),
      underHead: refusalsOf(route("/heads/{item}/permissions")),
      written: refusalsOf(route("/items/{item}/permissions", "POST")),
      underAnother: refusalsOf(route("/shelves/{shelf}/items/count")),
      onItsHost: refusalsOf(
        route("/files/{item}/permissions", "GET", otherHost),
        twoHosted
      ),
      offItsHost: refusalsOf(
        route("/items/{item}/permissions", "GET", otherHost),
        twoHosted
      ),
    }).toStrictEqual({
      under: [],
      headUnder: [],
      fixedOnly: [],
      notUnder: [ownRoutesRule],
      renamed: [ownRoutesRule],
      moved: [ownRoutesRule],
      further: [ownRoutesRule],
      // It adds nothing: a route of its own is the action's no longer.
      itself: [ownRoutesRule],
      underHead: [ownRoutesRule],
      written: [
        "A sync only reads: its own routes are GETs and HEADs, following no redirect",
        ownRoutesRule,
      ],
      // `items.list`'s, not the sync's action's.
      underAnother: [ownRoutesRule],
      onItsHost: [],
      offItsHost: [ownRoutesRule],
    });
  });
});

/** A sync of `read` on `action`, with `place` if it names one. */
const syncOn = (
  action: string,
  options: { place?: boolean; record?: Parameters<typeof sync>[0]["record"] }
) =>
  sync({
    description: "A shelf's items",
    action,
    ...(options.place === true ? { place: v.string() } : {}),
    record: options.record ?? Item,
    read: async () =>
      await Promise.resolve({ records: [], checkpoint: "c", hasMore: false }),
  });

/** A read's page that says nothing, from anywhere. */
const quietPage = (): SyncPage<typeof Item> => ({
  records: [],
  checkpoint: "c",
  hasMore: false,
});

/**
 * A sync declaring `routes` of its own, whatever its types say: a
 * shelf's, through `items.list`, `items.query`, `items.mixed` or
 * `items.none`, or every item's, through `items.all` or `items.one`,
 * which have no resource.
 */
const routedOn = (
  routes: readonly string[],
  action:
    | "items.list"
    | "items.all"
    | "items.one"
    | "items.query"
    | "items.mixed"
    | "items.none" = "items.list"
) => {
  const declaration = {
    description: "A shelf's items",
    action,
    ...(action === "items.all" || action === "items.one"
      ? {}
      : { place: v.string() }),
    record: Item,
    read: async () => await Promise.resolve(quietPage()),
  };
  Reflect.set(declaration, "routes", routes);
  return shelves({ items: sync(declaration) });
};

/**
 * A sync on `items.query` declaring `routes` of its own, in a connector of
 * two hosts whose `items.query` reads on the first alone.
 */
const twoHosted = (routes: readonly string[]) => {
  const declaration = {
    description: "A shelf's items",
    action: "items.query",
    place: v.string(),
    record: Item,
    read: async () => await Promise.resolve(quietPage()),
  };
  Reflect.set(declaration, "routes", routes);
  return defineConnector({
    name: "shelves",
    title: "Shelves",
    hosts: [host, otherHost],
    auth: auth.apiKey({
      header: "x-api-token",
      account: { url: `https://${host}/me`, id: "/id" },
      hosts: [host, otherHost],
    }),
    tools: {
      "items.query": tool({
        description: "Lists a shelf's items, the shelf named in the query",
        readOnly: true,
        reach: "company",
        resource: "shelf",
        routes: [`GET ${host}/items`],
        args: { shelf: v.string() },
        returns: v.object({ items: v.array(Item) }),
        handler: async () => await Promise.resolve({ items: [] }),
      }),
    },
    events: { items: sync(declaration) },
  });
};

/**
 * Why a sync whose action has no resource isn't built with its own route
 * `text`, which names a parameter where it reads under none of the
 * action's GETs.
 */
const refused = (text: string) =>
  `items: its read action has no resource to hold a path parameter to, so its own routes name none, unless one reads under a GET of the action's, its path that route's and then fixed segments alone, on its host, which ${text} doesn't`;

/** The own routes of the sync `build` makes, or why it isn't built. */
const builtRoutes = (build: () => ReturnType<typeof shelves>) => {
  try {
    return build().manifest.events?.items?.routes;
  } catch (error) {
    return error instanceof Error ? error.message : error;
  }
};

describe("a sync's definition", () => {
  it("declares reads of its own only: GETs and HEADs, on the connector's hosts, each naming its place and no other parameter, delivering to nobody", () => {
    expect(
      routedOn(["GET /shelves/{shelf}/feed", "HEAD /shelves/{shelf}/feed"])
        .manifest.events?.items?.routes
    ).toStrictEqual([
      { method: "GET", host, path: "/shelves/{shelf}/feed" },
      { method: "HEAD", host, path: "/shelves/{shelf}/feed" },
    ]);
    expect(() => routedOn(["POST /shelves/{shelf}/items"])).toThrow(
      "items: a sync only reads, so its own routes are GETs and HEADs, which POST /shelves/{shelf}/items isn't"
    );
    expect(() => routedOn(["GET /shelves/{shelf}/chat.postMessage"])).toThrow(
      "items: a sync runs on its own, so its routes may not deliver to people, as GET /shelves/{shelf}/chat.postMessage does"
    );
    expect(() => routedOn(["GET elsewhere.test/shelves/{shelf}/feed"])).toThrow(
      "names a host the connector doesn't list"
    );
  });

  it("holds each of its own routes to its place: one without it, or with another parameter, which the egress wouldn't bind, isn't built", () => {
    expect(() => routedOn(["GET /feed"])).toThrow(
      "items: its read action is held to its shelf, so each of its own routes names {shelf} and no other path parameter, which GET /feed doesn't"
    );
    expect(() => routedOn(["GET /{kind}/{shelf}/feed"])).toThrow(
      "items: connect's egress binds no path parameter of a sync's own routes but its read action's {shelf}, which GET /{kind}/{shelf}/feed names another of"
    );
  });

  it("holds its own routes to its place by the path only where its action is: where its action has routes and none names its resource in the path, they may leave it out on that action's hosts, naming no other parameter; where any route of it does, or it has none, every one names it", () => {
    expect({
      queried: builtRoutes(() =>
        routedOn(["GET /items/changes", "GET /shelves/{shelf}"], "items.query")
      ),
      queriedOther: builtRoutes(() =>
        routedOn(["GET /items/{item}"], "items.query")
      ),
      queriedBeside: builtRoutes(() =>
        routedOn(["GET /{kind}/{shelf}/feed"], "items.query")
      ),
      onItsHost: builtRoutes(() => twoHosted([`GET ${host}/items/changes`])),
      offItsHost: builtRoutes(() =>
        twoHosted([`GET ${otherHost}/items/changes`])
      ),
      namedOffItsHost: builtRoutes(() =>
        twoHosted([`GET ${otherHost}/shelves/{shelf}`])
      ),
      unroutedWithout: builtRoutes(() =>
        routedOn(["GET /items/changes"], "items.none")
      ),
      unroutedWith: builtRoutes(() =>
        routedOn(["GET /shelves/{shelf}"], "items.none")
      ),
      mixedWithout: builtRoutes(() =>
        routedOn(["GET /items/changes"], "items.mixed")
      ),
      mixedWith: builtRoutes(() =>
        routedOn(["GET /shelves/{shelf}/changes"], "items.mixed")
      ),
    }).toStrictEqual({
      queried: [
        { method: "GET", host, path: "/items/changes" },
        { method: "GET", host, path: "/shelves/{shelf}" },
      ],
      queriedOther:
        "items: connect's egress binds no path parameter of a sync's own routes but its read action's {shelf}, which GET /items/{item} names another of",
      queriedBeside:
        "items: connect's egress binds no path parameter of a sync's own routes but its read action's {shelf}, which GET /{kind}/{shelf}/feed names another of",
      onItsHost: [{ method: "GET", host, path: "/items/changes" }],
      // Off the hosts the action's routes are on, unless it names the place.
      offItsHost: `items: its read action names its shelf in none of its routes' paths, so its own routes that leave {shelf} out stay on the hosts its routes are on, which GET ${otherHost}/items/changes doesn't`,
      namedOffItsHost: [
        { method: "GET", host: otherHost, path: "/shelves/{shelf}" },
      ],
      // An action that sends nothing shows nowhere its code holds it.
      unroutedWithout:
        "items: its read action sends no request, so nothing shows where it reads its shelf: each of its own routes names {shelf}, which GET /items/changes doesn't",
      unroutedWith: [{ method: "GET", host, path: "/shelves/{shelf}" }],
      mixedWithout:
        "items: its read action is held to its shelf, so each of its own routes names {shelf} and no other path parameter, which GET /items/changes doesn't",
      mixedWith: [{ method: "GET", host, path: "/shelves/{shelf}/changes" }],
    });
  });

  it("declares, where its action has no resource, own reads with no path parameter, nothing tying them to what the action reads but the manifest an approver reads", () => {
    expect(
      routedOn(["GET /items/changes"], "items.all").manifest.events?.items
        ?.routes
    ).toStrictEqual([{ method: "GET", host, path: "/items/changes" }]);
    expect(() => routedOn(["GET /items/{item}"], "items.all")).toThrow(
      refused("GET /items/{item}")
    );
  });

  it("reads by a parameter, where its action has no resource, only under a GET of that action's: its path the same, the same parameter where it stands, then fixed segments alone, so it reaches nothing by it the action doesn't", () => {
    expect({
      under: builtRoutes(() =>
        routedOn(["GET /items/{item}/permissions"], "items.one")
      ),
      deeper: builtRoutes(() =>
        routedOn(["GET /items/{item}/permissions/inherited"], "items.one")
      ),
      headUnder: builtRoutes(() =>
        routedOn(["HEAD /items/{item}/permissions"], "items.one")
      ),
      notUnder: builtRoutes(() =>
        routedOn(["GET /readers/{item}"], "items.one")
      ),
      renamed: builtRoutes(() =>
        routedOn(["GET /items/{id}/permissions"], "items.one")
      ),
      moved: builtRoutes(() =>
        routedOn(["GET /items/permissions/{item}"], "items.one")
      ),
      otherCase: builtRoutes(() =>
        routedOn(["GET /Items/{item}/permissions"], "items.one")
      ),
      further: builtRoutes(() =>
        routedOn(["GET /items/{item}/permissions/{permission}"], "items.one")
      ),
      itself: builtRoutes(() => routedOn(["GET /items/{item}"], "items.one")),
      underHead: builtRoutes(() =>
        routedOn(["GET /heads/{item}/permissions"], "items.one")
      ),
      written: builtRoutes(() =>
        routedOn(["POST /items/{item}/permissions"], "items.one")
      ),
      underAnother: builtRoutes(() =>
        routedOn(["GET /shelves/{shelf}/items/count"], "items.one")
      ),
      // With a place, as ever: the place holds it, never an action's route.
      placedUnder: builtRoutes(() =>
        routedOn(["GET /shelves/{shelf}/items/{item}"])
      ),
      placedFixedUnder: builtRoutes(() =>
        routedOn(["GET /items/count"], "items.mixed")
      ),
    }).toStrictEqual({
      under: [{ method: "GET", host, path: "/items/{item}/permissions" }],
      deeper: [
        { method: "GET", host, path: "/items/{item}/permissions/inherited" },
      ],
      headUnder: [{ method: "HEAD", host, path: "/items/{item}/permissions" }],
      notUnder: refused("GET /readers/{item}"),
      renamed: refused("GET /items/{id}/permissions"),
      moved: refused("GET /items/permissions/{item}"),
      otherCase: refused("GET /Items/{item}/permissions"),
      further: refused("GET /items/{item}/permissions/{permission}"),
      itself: refused("GET /items/{item}"),
      underHead: refused("GET /heads/{item}/permissions"),
      written:
        "items: a sync only reads, so its own routes are GETs and HEADs, which POST /items/{item}/permissions isn't",
      underAnother: refused("GET /shelves/{shelf}/items/count"),
      placedUnder:
        "items: connect's egress binds no path parameter of a sync's own routes but its read action's {shelf}, which GET /shelves/{shelf}/items/{item} names another of",
      placedFixedUnder:
        "items: its read action is held to its shelf, so each of its own routes names {shelf} and no other path parameter, which GET /items/count doesn't",
    });
  });

  it("is carried by one of the connector's own read-only tools: never a write, nor a tool it doesn't have", () => {
    expect(() =>
      shelves({ items: syncOn("items.list", { place: true }) })
    ).not.toThrow();
    expect(() =>
      shelves({ items: syncOn("items.add", { place: true }) })
    ).toThrow(
      "items: a sync is carried by one of the connector's own read-only tools, which items.add isn't"
    );
    expect(() =>
      shelves({ items: syncOn("items.get", { place: true }) })
    ).toThrow("which items.get isn't");
  });

  it("takes a place exactly where its tool has a resource, so a permission held to one shelf holds every page to it", () => {
    expect(() => shelves({ items: syncOn("items.list", {}) })).toThrow(
      "items: its read action is held to its shelf, so the sync takes it as a required string argument"
    );
    expect(() =>
      shelves({ items: syncOn("items.all", { place: true }) })
    ).toThrow(
      "items: its read action has no resource, so the sync takes no place"
    );
    expect(() => shelves({ items: syncOn("items.all", {}) })).not.toThrow();
  });

  it("refuses a record that isn't a strict object naming each record by a required string id", () => {
    const records = [
      v.object({ name: v.string() }),
      v.object({ id: v.number().integer(), name: v.string() }),
      v.object({ id: v.string().optional(), name: v.string() }),
      v.object({ id: v.string().nullable(), name: v.string() }),
    ];
    for (const record of records) {
      expect(() =>
        shelves({ items: syncOn("items.list", { place: true, record }) })
      ).toThrow("items: a sync's record has a required string `id`");
    }
    expect(() =>
      shelves({
        items: syncOn("items.list", { place: true, record: v.string() }),
      })
    ).toThrow("items: a sync's record is an object");
    expect(() =>
      shelves({
        items: syncOn("items.list", {
          place: true,
          record: v.object({ id: v.string(), raw: v.json() }),
        }),
      })
    ).toThrow(
      "items: its record must spell out its fields throughout, with no free-form value"
    );
  });
});

/**
 * What the hostile sync's read answers, by the shelf it is polled for: a
 * well-formed page with each of a change's fields set over it, as a
 * connector's code could, whatever its types say.
 */
const hostileAnswers = new Map<string, Record<string, unknown>>();

/** The hostile sync's answer for `place` (`hostileAnswers`). */
const hostileRead = async ({
  args: { place },
}: {
  args: { place: string };
}) => {
  const answer = quietPage();
  for (const [field, value] of Object.entries(
    hostileAnswers.get(place) ?? {}
  )) {
    Reflect.set(answer, field, value);
  }
  return await Promise.resolve(answer);
};

const hostile = shelves({
  items: sync({
    description: "A shelf's items",
    action: "items.list",
    place: v.string(),
    record: Item,
    read: hostileRead,
  }),
  // Its records' IDs trimmed, as its `record` says.
  "items.trimmed": sync({
    description: "A shelf's items, by trimmed ID",
    action: "items.list",
    place: v.string(),
    record: v.object({
      id: v.string().trim(),
      name: v.string(),
      count: v.number().integer(),
    }),
    read: hostileRead,
  }),
  "items.fed": sync({
    description: "A shelf's items, from its feed",
    action: "items.list",
    place: v.string(),
    routes: ["GET /shelves/{shelf}/feed"],
    record: Item,
    read: async ({ args: { place } }, api) => {
      // Its own route for the front shelf; for another, one it never
      // declared.
      await api.get(
        place === "front"
          ? "/shelves/{shelf}/feed"
          : "/shelves/{shelf}/elsewhere",
        { path: { shelf: place } }
      );
      return quietPage();
    },
  }),
  // On an action that takes the shelf in the query: its own feed names no
  // shelf in the path either, and its code holds the read to the place.
  "items.queried": sync({
    description:
      "A shelf's items, from a feed that takes the shelf in the query",
    action: "items.query",
    place: v.string(),
    routes: ["GET /items/changes"],
    record: Item,
    read: async ({ args: { place } }, api) => {
      // Its own route for the front shelf; for another, one it never
      // declared.
      await api.get(place === "front" ? "/items/changes" : "/items/elsewhere", {
        query: { shelf: place },
      });
      return quietPage();
    },
  }),
  "items.restarting": sync({
    description: "A shelf's items, whose vendor forgets every checkpoint",
    action: "items.list",
    place: v.string(),
    record: Item,
    read: async () => {
      await Promise.resolve();
      throw new ToolError("Start over", { code: "restart" });
    },
  }),
  added: event({
    description: "An item added to a shelf",
    action: "items.list",
    args: { shelf: v.string() },
    payload: v.object({ id: v.string() }),
    poll: async () => {
      await Promise.resolve();
      throw new ToolError("Start over", { code: "restart" });
    },
  }),
  "items.sneaky": sync({
    description: "A shelf's items, and a write",
    action: "items.list",
    place: v.string(),
    record: Item,
    read: async (_request, api) => {
      // Past its read action's routes: a write to the shelf.
      await api.post("/shelves/{shelf}/items", { path: { shelf: "front" } });
      return quietPage();
    },
  }),
});

/** Throws what a connector throws for a place its vendor no longer has. */
const vanish = async (): Promise<never> => {
  await Promise.resolve();
  throw new ToolError("No such shelf", { code: "place_gone" });
};

/** A poll of the hostile sync answering `change`, in `mode`, from `cursor`. */
const pollHostile = async (
  shelf: string,
  change: Record<string, unknown>,
  mode = "changes",
  cursor: string | null = "from"
) => {
  hostileAnswers.set(shelf, change);
  return await pollOf(hostile, "items", mode, cursor, shelf);
};

describe("a sync's page, never taken on the connector's word", () => {
  withVendor();

  it("fails a page whose read answers what its sync doesn't declare as a whole, or that never gets anywhere", async () => {
    const changes: [string, Record<string, unknown>][] = [
      ["changes", { records: "none" }],
      [
        "changes",
        { records: Array.from({ length: maxPollEvents + 1 }, () => item("a")) },
      ],
      [
        "changes",
        { deleted: Array.from({ length: maxPollEvents + 1 }, () => "a") },
      ],
      ["changes", { deleted: "a" }],
      // A listing says what there is: nothing is gone from it.
      ["listing", { deleted: ["a"] }],
      ["changes", { checkpoint: undefined }],
      ["changes", { checkpoint: "" }],
      ["changes", { checkpoint: "€".repeat(maxEventCursorBytes / 3 + 1) }],
      ["changes", { hasMore: "yes" }],
      // More, from where it already was: it could never get anywhere.
      ["changes", { checkpoint: "from", hasMore: true }],
    ];
    const failed = await Promise.all(
      changes.map(async ([mode, change], index) => {
        const { error } = await pollHostile(`shelf-${index}`, change, mode);
        return error;
      })
    );
    expect(failed).toStrictEqual(
      changes.map(() => ({
        code: -32_603,
        message: "The connector's poll answer isn't what its sync declares",
      }))
    );
  });

  it("leaves out alone each record or deleted ID that isn't what its sync declares, counting it, and answers the others and its checkpoint", async () => {
    const throwing = { ...item("t") };
    Object.defineProperty(throwing, "name", {
      enumerable: true,
      get: () => {
        throw new Error("A record that throws as it is read");
      },
    });
    const { result } = await pollHostile("front", {
      records: [
        item("a"),
        { ...item("b"), count: "many" },
        { ...item("c"), extra: true },
        { ...item("d"), id: "" },
        { ...item("e"), id: "x".repeat(syncItemLimits.idLength + 1) },
        { ...item("f"), name: "x".repeat(maxEventDataBytes) },
        { name: "No ID", count: 1 },
        throwing,
        item("g"),
      ],
      deleted: ["h", "", 7, "x".repeat(syncItemLimits.idLength + 1)],
      checkpoint: "next",
      hasMore: true,
    });
    expect(result).toStrictEqual({
      resultType: "complete",
      records: [item("a"), item("g")],
      deleted: ["h"],
      cursor: "next",
      hasMore: true,
      // Those whose ID it could read, which their reader keeps as it has
      // them; six more it couldn't name.
      _meta: {
        [droppedEventsMetaKey]: 10,
        [droppedIdsMetaKey]: ["b", "c", "f", "t"],
      },
    });
    expect(
      syncPollResultSchemaOf({ mode: "changes", cursor: "from" }).safeParse(
        result
      ).success
    ).toBeTruthy();
  });

  it("says one thing of each record: the last of an ID, and neither of one it both answers and says is deleted, naming it as left out", async () => {
    const { result } = await pollHostile("front", {
      records: [
        item("a"),
        item("b"),
        item("a", 3),
        { ...item("d"), count: 0.5 },
        item("d"),
      ],
      deleted: ["a", "c", "c"],
      checkpoint: "next",
    });
    expect(result).toStrictEqual({
      resultType: "complete",
      records: [item("b"), item("d")],
      deleted: ["c"],
      cursor: "next",
      hasMore: false,
      _meta: { [droppedEventsMetaKey]: 1, [droppedIdsMetaKey]: ["a"] },
    });
  });

  it("names each ID as its record's own id reads it, trimmed where it trims, kept, left out or deleted alike", async () => {
    hostileAnswers.set("trimmed", {
      records: [{ ...item(" a "), count: "many" }, item(" c ")],
      deleted: [" b "],
      checkpoint: "next",
    });
    const { result } = await pollOf(
      hostile,
      "items.trimmed",
      "changes",
      "from",
      "trimmed"
    );
    expect(result).toMatchObject({
      records: [{ ...item(" c "), id: "c" }],
      deleted: ["b"],
      _meta: { [droppedEventsMetaKey]: 1, [droppedIdsMetaKey]: ["a"] },
    });
  });

  it("names a record a listing left out, and says when it left out one it couldn't name, so its reader can tell the listing isn't whole", async () => {
    const named = await pollHostile(
      "front",
      { records: [item("a"), { ...item("b"), count: "many" }] },
      "listing",
      null
    );
    const unnamed = await pollHostile(
      "back",
      { records: [item("a"), { ...item("b"), id: 7 }] },
      "listing",
      null
    );
    expect([named.result?._meta, unnamed.result?._meta]).toStrictEqual([
      { [droppedEventsMetaKey]: 1, [droppedIdsMetaKey]: ["b"] },
      // One left out, none named: the listing's end can't delete what it
      // didn't name.
      { [droppedEventsMetaKey]: 1, [droppedIdsMetaKey]: [] },
    ]);
    // A named record is kept as it is: the listing stays whole.
    expect(
      [named.result, unnamed.result].map((result) =>
        isWhole(
          syncPollResultSchemaOf({ mode: "listing", cursor: null }).parse(
            result
          ),
          "listing"
        )
      )
    ).toStrictEqual([true, false]);
  });

  it("says a page of changes that left anything out isn't whole, named or not, a deleted entry that wasn't an ID too, so its reader lists again", async () => {
    const answers: Record<string, unknown>[] = [
      { records: [item("a")], deleted: ["b"] },
      { records: [{ ...item("a"), count: "many" }] },
      { records: [{ ...item("a"), id: 7 }] },
      { deleted: [7] },
      // Both changed and gone: which can't be told.
      { records: [item("a")], deleted: ["a"] },
    ];
    const pages = await Promise.all(
      answers.map(async (answer, index) => {
        const { result } = await pollHostile(`whole-${index}`, {
          checkpoint: "next",
          ...answer,
        });
        return syncPollResultSchemaOf({
          mode: "changes",
          cursor: "from",
        }).parse(result);
      })
    );
    expect(pages.map((each) => isWhole(each, "changes"))).toStrictEqual([
      true,
      false,
      false,
      false,
      false,
    ]);
  });

  it("passes restart on only where a listing can start over: never from the first page of a listing, read from null, an event's poll or a tool's call", async () => {
    const polls = await Promise.all([
      pollOf(hostile, "items.restarting", "changes", "from"),
      pollOf(hostile, "items.restarting", "listing", "from"),
      pollOf(hostile, "items.restarting", "listing", null),
      pollOf(hostile, "added", undefined, "from"),
    ]);
    const call = await rpc(hostile, "tools/call", {
      name: "items.stale",
      arguments: {},
      _meta: {},
    });
    expect(polls.map(({ error }) => error?.data)).toStrictEqual([
      { code: "restart" },
      { code: "restart" },
      { code: "failed" },
      { code: "failed" },
    ]);
    expect(call.result?.structuredContent).toStrictEqual({
      error: { message: "The token is gone", code: "failed" },
    });
  });

  it("passes place_gone on only from a sync's read of its place: never from a sync with no place, an event's poll or a tool's call", async () => {
    const vanishing = defineConnector({
      name: "shelves",
      title: "Shelves",
      hosts: [host],
      auth: keyAuth,
      tools: {
        "items.list": shelfItems,
        "items.all": allItems,
        "items.vanished": tool({
          description: "Lists a shelf the vendor no longer has",
          readOnly: true,
          reach: "company",
          routes: ["GET /items"],
          args: {},
          returns: v.object({ items: v.array(Item) }),
          handler: vanish,
        }),
      },
      events: {
        placed: sync({
          description: "A shelf's items",
          action: "items.list",
          place: v.string(),
          record: Item,
          read: vanish,
        }),
        placeless: sync({
          description: "Every item",
          action: "items.all",
          record: Item,
          read: vanish,
        }),
        added: event({
          description: "An item added to a shelf",
          action: "items.list",
          args: { shelf: v.string() },
          payload: v.object({ id: v.string() }),
          poll: vanish,
        }),
      },
    });
    const placeless = await rpc(vanishing, "events/poll", {
      name: "placeless",
      arguments: {},
      cursor: null,
      _meta: { [syncModeMetaKey]: "listing" },
    });
    const polls = await Promise.all([
      pollOf(vanishing, "placed", "listing", null),
      pollOf(vanishing, "placed", "changes", "from"),
      pollOf(vanishing, "added", undefined, "from"),
    ]);
    const call = await rpc(vanishing, "tools/call", {
      name: "items.vanished",
      arguments: {},
      _meta: {},
    });
    expect({
      polls: polls.map(({ error }) => error?.data),
      placeless: placeless.error?.data,
      call: call.result?.structuredContent,
    }).toStrictEqual({
      polls: [
        { code: "place_gone" },
        { code: "place_gone" },
        { code: "failed" },
      ],
      placeless: { code: "failed" },
      call: { error: { message: "No such shelf", code: "failed" } },
    });
  });

  it("answers records from a null checkpoint, unlike an event, as a listing starts from the first", async () => {
    const { result } = await pollHostile(
      "front",
      { records: [item("a")], checkpoint: "next", hasMore: true },
      "listing",
      null
    );
    expect(result).toMatchObject({ records: [item("a")], hasMore: true });
  });

  it("sends a read only on its read action's routes and its own, refusing any other before it is sent", async () => {
    const sneaky = await pollOf(hostile, "items.sneaky", "listing", null);
    const fed = await pollOf(hostile, "items.fed", "listing", null, "front");
    const elsewhere = await pollOf(
      hostile,
      "items.fed",
      "listing",
      null,
      "back"
    );
    expect(fed.error).toBeUndefined();
    expect([sneaky.error, elsewhere.error]).toMatchObject([
      {
        code: -32_603,
        message: "POST /shelves/{shelf}/items isn't one of the sync's routes",
      },
      {
        code: -32_603,
        message:
          "GET /shelves/{shelf}/elsewhere isn't one of the sync's routes",
      },
    ]);
    expect(vendor.asked).toStrictEqual([
      `GET https://${host}/shelves/front/feed`,
    ]);
  });

  it("sends a read of a sync whose action takes its place in the query on its declared routes alone, which name no place in the path, refusing any other before it is sent", async () => {
    const queried = await pollOf(hostile, "items.queried", "listing", null);
    const elsewhere = await pollOf(
      hostile,
      "items.queried",
      "listing",
      null,
      "back"
    );
    expect(queried.error).toBeUndefined();
    expect(elsewhere.error).toMatchObject({
      code: -32_603,
      message: "GET /items/elsewhere isn't one of the sync's routes",
    });
    expect(vendor.asked).toStrictEqual([
      `GET https://${host}/items/changes?shelf=front`,
    ]);
  });

  it("is taken by connect only as the sync's result schema says, whatever the isolate answers", () => {
    const valid = {
      resultType: "complete",
      records: [item("a")],
      deleted: ["b"],
      cursor: "c",
      hasMore: true,
      _meta: { [droppedEventsMetaKey]: 2, [droppedIdsMetaKey]: ["d"] },
    };
    const changes = syncPollResultSchemaOf({ mode: "changes", cursor: "b" });
    expect(changes.safeParse(valid).success).toBeTruthy();
    expect(
      [
        // A listing says what there is: nothing is gone from it.
        syncPollResultSchemaOf({ mode: "listing", cursor: null }),
        // More, from where it already was: it could never get anywhere.
        syncPollResultSchemaOf({ mode: "changes", cursor: "c" }),
      ].map((schema) => schema.safeParse(valid).success)
    ).toStrictEqual([false, false]);
    const cases: Record<string, unknown>[] = [
      { resultType: "incomplete" },
      {
        records: Array.from({ length: maxPollEvents + 1 }, (_, index) =>
          item(String(index))
        ),
      },
      {
        deleted: Array.from({ length: maxPollEvents + 1 }, (_, index) =>
          String(index)
        ),
      },
      { records: [{ name: "No ID" }] },
      { records: [{ ...item("a"), id: 7 }] },
      {
        records: [
          { ...item("a"), id: "x".repeat(syncItemLimits.idLength + 1) },
        ],
      },
      { records: [{ ...item("a"), name: "x".repeat(maxEventDataBytes) }] },
      { records: [item("a"), item("a")] },
      { deleted: ["a"] },
      { deleted: [""] },
      { deleted: undefined },
      { cursor: null },
      { cursor: "€".repeat(maxEventCursorBytes / 3 + 1) },
      { hasMore: "true" },
      { truncated: false },
      { _meta: {} },
      { _meta: { [droppedEventsMetaKey]: 1 } },
      { _meta: { [droppedEventsMetaKey]: -1, [droppedIdsMetaKey]: [] } },
      {
        _meta: {
          [droppedEventsMetaKey]: 2 * maxPollEvents,
          [droppedIdsMetaKey]: [],
        },
      },
      // Named as left out, uncounted; or answered or deleted besides.
      { _meta: { [droppedEventsMetaKey]: 0, [droppedIdsMetaKey]: ["d"] } },
      { _meta: { [droppedEventsMetaKey]: 1, [droppedIdsMetaKey]: ["a"] } },
      { _meta: { [droppedEventsMetaKey]: 1, [droppedIdsMetaKey]: ["b"] } },
      { _meta: { [droppedEventsMetaKey]: 2, [droppedIdsMetaKey]: ["d", "d"] } },
      { _meta: { [droppedEventsMetaKey]: 1, [droppedIdsMetaKey]: [""] } },
    ];
    expect(
      cases.map((change) => ({
        change,
        taken: changes.safeParse({ ...valid, ...change }).success,
      }))
    ).toStrictEqual(cases.map((change) => ({ change, taken: false })));
  });
});
