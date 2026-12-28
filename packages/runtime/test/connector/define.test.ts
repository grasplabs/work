import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import type { AnySchema } from "../../src/common/value-schema.ts";
import type { ApiRequest } from "../../src/connector/api.ts";
import {
  attachedFiles,
  attachments,
  auth,
  classByRules,
  contentAs,
  defineConnector,
  egressTooLargeMessage,
  http,
  event,
  httpServer,
  httpRunnerBusy,
  isPaid,
  neverIn,
  page,
  runExclusive,
  tool,
  v,
} from "../../src/connector/connector.ts";
import type { ConnectorTool } from "../../src/connector/connector.ts";
import {
  connectorManifestSchema,
  shadowingConnectors,
  sharedMcpServers,
} from "../../src/connector/manifest.ts";
import {
  mcpManifestSchema,
  mcpServerAddress,
} from "../../src/connector/mcp-manifest.ts";
import {
  accountAddressesMethod,
  attachmentsMetaKey,
  changeMetaKey,
  confirmedMetaKey,
  declarationMethod,
  effectKeyMetaKey,
  findMetaKey,
  maxChangeBytes,
  notPerformedMetaKey,
  outcomeUnknownMetaKey,
  provenanceMetaKey,
  stampMetaKey,
} from "../../src/connector/protocol.ts";
import type { Connector } from "../../src/connector/server.ts";
import { signInHeaders, signInSchema } from "../../src/connector/sign-in.ts";
import { mcpRequest, throughEgress } from "./mcp-request.ts";

// A connector as @grasp-os/sdk/connector writes it, and the MCP server it
// becomes: what it refuses to be defined as, and what a call of each of
// its tools may send and answer. The ways it can go wrong first: a tool
// that writes twice, args that let unknown keys through, a route or scope
// it doesn't declare, a handler that reaches past its routes or writes
// again after its write, and a vendor's answer that isn't what it says.

const host = "api.stock.test";

const keyAuth = auth.apiKey({
  header: "x-api-key",
  account: { url: `https://${host}/v1/account`, id: "/id" },
});

/** The manifest of a connector on its vendor's own MCP server, its tools paid as `paid` says. */
const served = (paid?: true | { except: string[] }) =>
  defineConnector({
    id: "tracker",
    name: "Tracker",
    mcp: {
      url: "https://mcp.tracker.test/mcp",
      registration: "dcr",
      ...(paid === undefined ? {} : { paid }),
    },
  }).manifest;

/** A host template filled per connection, under the vendor's name. */
const companyHost = "{company}.stock.test";

/**
 * A connector on `hosts` that signs in with OAuth 2.0, its account read by
 * a lookup at the first, or from an ID token.
 */
const companySignIn =
  (
    hosts: string[],
    hostsFrom?: Record<string, string>,
    reads: "lookup" | "idToken" = "lookup"
  ) =>
  () =>
    defineConnector({
      id: "stock",
      name: "Stock",
      hosts,
      auth: auth.oauth2({
        hosts,
        authorizeUrl: "https://auth.stock.test/authorize",
        tokenUrl: "https://auth.stock.test/token",
        scopes: { "stock:read": "Read stock" },
        ...(hostsFrom === undefined ? {} : { hostsFrom }),
        ...(reads === "lookup"
          ? { account: { url: `https://${hosts[0]}/v1/account`, id: "/id" } }
          : { idToken: { issuer: "https://auth.stock.test", subject: "sub" } }),
      }),
      tools: {},
    });

const Stock = v.object({ sku: v.string(), onHand: v.number().integer() });

const getStock = tool({
  description: "Gets the stock of one product",
  readOnly: true,
  reach: "company",
  routes: ["GET /v1/stock/{sku}"],
  args: { sku: v.string().max(64) },
  returns: Stock,
  handler: async ({ api }, { sku }) =>
    await api.get("/v1/stock/{sku}", { path: { sku }, returns: Stock }),
});

const listStock = tool({
  description: "Lists the stock",
  readOnly: true,
  reach: "company",
  routes: ["GET /v1/stock"],
  args: {
    location: v.string().optional(),
    cursor: v.string().optional(),
  },
  returns: page(Stock),
  handler: async ({ api }, args) => {
    const { data, next_cursor: next } = await api.get("/v1/stock", {
      query: args,
      returns: v.object({
        data: v.array(Stock),
        next_cursor: v.string().nullable(),
      }),
    });
    return { items: data, next };
  },
});

const setStock = tool({
  description: "Sets the stock of one product",
  readOnly: false,
  reach: "company",
  resource: "sku",
  routes: ["GET /v1/stock/{sku}", "PUT /v1/stock/{sku}"],
  args: { sku: v.string(), onHand: v.number().integer() },
  returns: Stock,
  find: async ({ sku }, api) =>
    await api.get("/v1/stock/{sku}", { path: { sku }, returns: Stock }),
  handler: async ({ api }, { sku, onHand }) =>
    await api.put("/v1/stock/{sku}", {
      path: { sku },
      body: { onHand },
      returns: Stock,
    }),
});

/** A write that, wrongly, reads after it wrote. */
const writeThenRead = tool({
  description: "Sets the stock, then reads it back",
  readOnly: false,
  reach: "company",
  routes: ["GET /v1/stock/{sku}", "PUT /v1/stock/{sku}"],
  args: { sku: v.string() },
  returns: Stock,
  handler: async ({ api }, { sku }) => {
    await api.put("/v1/stock/{sku}", { path: { sku }, body: { onHand: 1 } });
    return await api.get("/v1/stock/{sku}", { path: { sku }, returns: Stock });
  },
});

/** A write that, wrongly, sends its write while a read is still out. */
const writeDuringRead = tool({
  description: "Reads and sets the stock at once",
  readOnly: false,
  reach: "company",
  routes: ["GET /v1/stock/{sku}", "PUT /v1/stock/{sku}"],
  args: { sku: v.string() },
  returns: Stock,
  handler: async ({ api }, { sku }) => {
    const [, written] = await Promise.all([
      api.get("/v1/stock/{sku}", { path: { sku } }),
      api.put("/v1/stock/{sku}", {
        path: { sku },
        body: { onHand: 1 },
        returns: Stock,
      }),
    ]);
    return written;
  },
});

/** A write whose lookup, wrongly, sends the write. */
const findByWriting = tool({
  description: "Sets the stock, and finds it by setting it again",
  readOnly: false,
  reach: "company",
  routes: ["GET /v1/stock/{sku}", "PUT /v1/stock/{sku}"],
  args: { sku: v.string() },
  returns: Stock,
  find: async ({ sku }, api) =>
    await api.put("/v1/stock/{sku}", {
      path: { sku },
      body: { onHand: 1 },
      returns: Stock,
    }),
  handler: async ({ api }, { sku }) =>
    await api.put("/v1/stock/{sku}", {
      path: { sku },
      body: { onHand: 1 },
      returns: Stock,
    }),
});

/** A write that, wrongly, reads while its write is still out. */
const readDuringWrite = tool({
  description: "Sets the stock and reads it at once",
  readOnly: false,
  reach: "company",
  routes: ["GET /v1/stock/{sku}", "PUT /v1/stock/{sku}"],
  args: { sku: v.string() },
  returns: Stock,
  handler: async ({ api }, { sku }) => {
    const [written] = await Promise.all([
      api.put("/v1/stock/{sku}", {
        path: { sku },
        body: { onHand: 1 },
        returns: Stock,
      }),
      api.get("/v1/stock/{sku}", { path: { sku } }),
    ]);
    return written;
  },
});

/** A write that, wrongly, holds a read's refusal and throws it after its write. */
const throwAfterWrite = tool({
  description: "Reads the stock, sets it, then fails as the read did",
  readOnly: false,
  reach: "company",
  routes: ["GET /v1/stock/{sku}", "PUT /v1/stock/{sku}"],
  args: { sku: v.string() },
  returns: Stock,
  handler: async ({ api }, { sku }) => {
    const read = await api
      .get("/v1/stock/{sku}", { path: { sku } })
      .then(() => {})
      .catch((error: unknown) => error);
    await api.put("/v1/stock/{sku}", { path: { sku }, body: { onHand: 1 } });
    throw read;
  },
});

/** A write whose vendor answers it with text. */
const zeroStock = tool({
  description: "Zeroes one product's stock",
  readOnly: false,
  reach: "company",
  routes: ["POST /v1/stock/{sku}/zero"],
  args: { sku: v.string() },
  returns: v.object({ answer: v.string() }),
  handler: async ({ api }, { sku }) => ({
    answer: String(await api.post("/v1/stock/{sku}/zero", { path: { sku } })),
  }),
});

/** A read whose handler asks for a route it didn't declare. */
const strayRead = tool({
  description: "Gets one product through another route",
  readOnly: true,
  reach: "company",
  routes: ["GET /v1/stock/{sku}"],
  args: { sku: v.string() },
  returns: Stock,
  handler: async ({ api }, { sku }) =>
    await api.get("/v1/admin/{sku}", { path: { sku }, returns: Stock }),
});

const stock = defineConnector({
  id: "stock",
  name: "Stock",
  hosts: [host],
  auth: keyAuth,
  tools: {
    "stock.get": getStock,
    "stock.list": listStock,
    "stock.update": setStock,
    "stock.writeThenRead": writeThenRead,
    "stock.stray": strayRead,
    "stock.writeDuringRead": writeDuringRead,
    "stock.findByWriting": findByWriting,
    "stock.zero": zeroStock,
    "stock.throwAfterWrite": throwAfterWrite,
    "stock.readDuringWrite": readDuringWrite,
  },
});

/** What the vendor was asked, in order. */
const asked: { method: string; url: string; body: string }[] = [];

/** The vendor answers each request with the next of `responses`. */
const vendorAnswers = (...responses: Response[]) => {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    asked.push({
      method: request.method,
      url: request.url,
      body: await request.text(),
    });
    return responses.shift() ?? new Response(null, { status: 500 });
  });
};

const rpc = async (
  connector: Pick<Connector, "fetch">,
  method: string,
  params: Record<string, unknown>
) => {
  const response = await connector.fetch(mcpRequest(method, params));
  return z
    .object({ result: z.record(z.string(), z.unknown()) })
    .parse(await response.json()).result;
};

const call = async (
  name: string,
  args: Record<string, unknown>,
  meta: Record<string, unknown> = {}
) => await rpc(stock, "tools/call", { name, arguments: args, _meta: meta });

const key = "a".repeat(64);

describe("a retained connector", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    asked.length = 0;
  });

  it("uses only the current egress for a write and its lookup, even after losing the answer", async () => {
    const args = { sku: "a", onHand: 2 };
    const update = (find: boolean) =>
      mcpRequest("tools/call", {
        name: "stock.update",
        arguments: args,
        _meta: { [effectKeyMetaKey]: key, [findMetaKey]: find },
      });
    const expiresAt = Date.now() + 30_000;
    vendorAnswers(Response.json({ ...args, onHand: 3 }));
    const write = vi
      .fn<(request: Request) => Promise<Response>>()
      .mockRejectedValue(new Error("Lost response"));
    const failed = await stock.fetch(update(false), {
      egress: { fetch: write },
      expiresAt,
    });
    await expect(failed.json()).resolves.toMatchObject({
      result: { isError: true, _meta: { [outcomeUnknownMetaKey]: true } },
    });
    const direct = await call("stock.update", args, {
      [effectKeyMetaKey]: key,
      [findMetaKey]: true,
    });
    expect(direct.structuredContent).toStrictEqual({ ...args, onHand: 3 });
    const url = `https://${host}/v1/stock/a`;
    const recovered = await throughEgress(
      stock,
      update(true),
      Response.json(args)
    );
    expect(recovered).toMatchObject({
      sent: [`GET ${url}`],
      message: { result: { structuredContent: args } },
    });
    expect(write).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ url, method: "PUT" })
    );
    expect(asked).toStrictEqual([{ url, method: "GET", body: "" }]);
  });

  it("releases the isolate immediately when the runner throws", async () => {
    const expiresAt = Date.now() + 30_000;
    await expect(
      runExclusive(expiresAt, () => {
        throw new Error("Cannot build the tool");
      })
    ).rejects.toThrow("Cannot build the tool");
    const reply = await stock.fetch(mcpRequest("ping", {}), {
      egress: { fetch: vi.fn<typeof fetch>() },
      expiresAt,
    });
    await expect(reply.json()).resolves.toMatchObject({ result: {} });
  });

  it("claims the isolate before reading the message and ignores late cleanup after a deadline", async () => {
    vendorAnswers();
    const clock = vi.spyOn(Date, "now").mockReturnValue(100);
    const egress = { fetch: vi.fn<typeof fetch>() };
    const pending = Promise.withResolvers<Response>();
    const invalid = await stock.fetch(mcpRequest("ping", {}), {
      egress,
      expiresAt: Number.NaN,
    });
    expect(invalid.status).toBe(504);
    const first = runExclusive(200, async () => await pending.promise);
    const message = mcpRequest("ping", {});
    const expired = await stock.fetch(message, { egress, expiresAt: 100 });
    const busy = await stock.fetch(message, { egress, expiresAt: 300 });
    expect({
      expired: expired.status,
      busy: busy.status,
      signal: busy.headers.get(httpRunnerBusy),
      read: message.bodyUsed,
    }).toStrictEqual({ expired: 504, busy: 503, signal: "1", read: false });
    clock.mockReturnValue(200);
    const provider = Promise.withResolvers<Response>();
    egress.fetch.mockReturnValue(provider.promise);
    const second = stock.fetch(
      mcpRequest("tools/call", { name: "stock.get", arguments: { sku: "a" } }),
      { egress, expiresAt: 300 }
    );
    pending.resolve(new Response());
    await first;
    const overlapping = await stock.fetch(message, { egress, expiresAt: 400 });
    provider.resolve(Response.json({ sku: "a", onHand: 1 }));
    const answer = await second;
    await expect(answer.json()).resolves.toMatchObject({
      result: { structuredContent: { sku: "a", onHand: 1 } },
    });
    expect(overlapping.status).toBe(503);
    const free = await stock.fetch(message, { egress, expiresAt: 400 });
    await expect(free.json()).resolves.toMatchObject({ result: {} });
  });
});

describe("registered GETs", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    asked.length = 0;
  });

  const request = http.get("/v2/warehouses/{warehouse}/stock", {
    query: ["cursor"],
    items: "data",
    next: "after",
  });
  const options = {
    description: "Lists products",
    readOnly: true,
    reach: "company",
    args: { warehouse: v.string().segment(), cursor: v.string().optional() },
    returns: page(Stock),
  } as const;
  const list = tool({ ...options, handler: request });
  const base = { id: "stock", name: "Stock", hosts: [host], auth: keyAuth };
  const changed = event({
    description: "Stock changed",
    action: list,
    payload: Stock,
    handler: async ({ cursor }) =>
      await Promise.resolve({
        events: [],
        hasMore: false,
        cursor: cursor ?? "start",
      }),
  });
  const name = "warehouses.stock.list";
  const defined = defineConnector({
    ...base,
    tools: [list, getStock],
    events: { changed },
  });

  it("uses the same names for the manifest, tool references and server", async () => {
    expect(Object.keys(defined.manifest.actions)).toStrictEqual([
      name,
      "stock.get",
    ]);
    expect(defined.manifest.events?.changed?.action).toBe(name);
    expect(defined.manifest.actions["stock.get"]?.http).toBeUndefined();
    expect(defined.declaration.tools?.[name]).toBe(list);
    await expect(rpc(defined, "tools/list", {})).resolves.toMatchObject({
      tools: [{ name }, { name: "stock.get" }],
    });
  });

  it("names a tool by its resource, and keeps its route, where the vendor's paths end in a format", () => {
    const listed = tool({
      ...options,
      handler: { ...request, path: `${request.path}.json` },
    });
    const item = tool({
      description: "Gets a product",
      readOnly: true,
      reach: "company",
      args: { sku: v.string().segment() },
      returns: Stock,
      handler: http.get("/v2/products/{sku}.json"),
    });
    const { actions } = defineConnector({
      ...base,
      tools: [listed, item],
    }).manifest;
    expect(
      Object.entries(actions).map(([each, { routes }]) => [
        each,
        routes[0]?.path,
      ])
    ).toStrictEqual([
      [name, `${request.path}.json`],
      ["products.get", "/v2/products/{sku}.json"],
    ]);
    expect(() => defineConnector({ ...base, tools: [list, listed] })).toThrow(
      `Duplicate tool: ${name}`
    );
  });

  it("keeps the public contract and route when replacing an explicit handler", () => {
    const manual = tool({
      ...options,
      routes: [`GET ${request.path}`],
      handler: async () => await Promise.resolve({ items: [], next: null }),
    });
    const original = defineConnector({ ...base, tools: { [name]: manual } });
    const optimized = defined.manifest.actions[name];
    expect(optimized?.http).toBeDefined();
    const publicAction = { ...optimized };
    delete publicAction.http;
    expect(publicAction).toStrictEqual(original.manifest.actions[name]);
  });

  it("refuses ambiguous names, missing references and unused arguments", () => {
    expect(() => defineConnector({ ...base, tools: [list, list] })).toThrow(
      "Duplicate tool"
    );
    expect(() =>
      defineConnector({ ...base, tools: [getStock], events: { changed } })
    ).toThrow("exactly once");
    expect(() =>
      defineConnector({
        ...base,
        tools: { "stock.list": list, "stock.alt.list": list },
        events: { changed },
      })
    ).toThrow("exactly once");
    expect(() =>
      defineConnector({
        ...base,
        tools: [tool({ ...options, handler: http.get(request.path) })],
      })
    ).toThrow("Every GET argument");
  });

  it("refuses conflicting route declarations and unsafe page fields", () => {
    const mixed = {
      ...options,
      handler: request,
      routes: ["GET /other"],
    } as const;
    // @ts-expect-error The same conflict must also be refused for untyped callers.
    expect(() => tool(mixed)).toThrow("declares its own route");
    const file = { ...options, handler: request, answersFile: true } as const;
    // @ts-expect-error File conversion belongs in a function handler.
    expect(() => tool(file)).toThrow(
      "File responses require a function handler"
    );
    expect(() =>
      defineConnector({
        ...base,
        tools: [
          tool({
            ...options,
            handler: { ...request, items: "constructor", next: "after" },
          }),
        ],
      })
    ).toThrow("isn't a prototype key");
  });

  it("leaves nested default handling inside the original connector", () => {
    const nested = page(
      v.object({ sku: v.string().default("draft"), onHand: v.number() })
    );
    const withDefault = tool({ ...options, returns: nested, handler: request });
    expect(
      defineConnector({ ...base, tools: [withDefault] }).manifest.actions[name]
        ?.http
    ).toBeUndefined();
  });

  it("keeps a large client connector callable without optional GET metadata", async () => {
    const fields = Object.fromEntries(
      Array.from({ length: 120 }, (_, i) => [`field${i}`, v.string()])
    );
    const large = tool({
      ...options,
      returns: page(v.object(fields)),
      handler: request,
    });
    const client = { ...base, id: "cc_0123456789abcdef0123456789abcdef" };
    expect(
      defineConnector({ ...client, tools: [large] }).manifest.actions[name]
        ?.http
    ).toBeDefined();
    const tools = Object.fromEntries(
      Array.from({ length: 40 }, (_, i) => [`stock${i}.list`, large])
    );
    const many = defineConnector({ ...client, tools });
    expect(many.manifest.actions["stock0.list"]?.http).toBeUndefined();
    await expect(rpc(many, "tools/list", {})).resolves.toHaveProperty(
      "tools.length",
      40
    );
    const item = tool({ ...options, answersItem: true, handler: request });
    expect(() =>
      defineConnector({ ...client, tools: { ...tools, "stock.get": item } })
    ).toThrow("identifier at the top level");
  });

  it("allows an item GET with a numeric id, and refuses a list passed off as one item", () => {
    const item = tool({
      ...options,
      answersItem: true,
      returns: v.object({ id: v.number() }),
      handler: http.get(request.path, { query: ["cursor"] }),
    });
    expect(
      defineConnector({ ...base, tools: { "stock.get": item } }).manifest
        .actions["stock.get"]?.http
    ).toBeDefined();
    const flag = tool({
      ...options,
      answersItem: true,
      returns: v.object({ id: v.boolean() }),
      handler: http.get(request.path, { query: ["cursor"] }),
    });
    expect(() =>
      defineConnector({ ...base, tools: { "stock.get": flag } })
    ).toThrow("identifier at the top level");
    const wrong = tool({ ...options, answersItem: true, handler: request });
    expect(() => defineConnector({ ...base, tools: [wrong] })).toThrow(
      "identifier at the top level"
    );
    expect(() =>
      defineConnector({
        ...base,
        tools: [wrong],
        errors: { code: () => "custom" },
      })
    ).toThrow("identifier at the top level");
    const withDefault = tool({
      ...options,
      answersItem: true,
      args: { ...options.args, cursor: v.string().default("start") },
      handler: request,
    });
    expect(() => defineConnector({ ...base, tools: [withDefault] })).toThrow(
      "identifier at the top level"
    );
  });

  it.each([
    {
      handler: http.get("/stock", { query: ["warehouse", "cursor"] }),
      path: "/stock?warehouse=west&cursor=next",
    },
    {
      handler: http.get("/stock/{warehouse}", { query: ["cursor"] }),
      path: "/stock/west?cursor=next",
    },
  ])(
    "keeps the authorized warehouse unchanged on $handler.path in both runners",
    async ({ handler, path }) => {
      const read = tool({
        ...options,
        resource: "warehouse",
        args: { warehouse: v.string().trim(), cursor: v.string().trim() },
        returns: Stock,
        handler,
      });
      const tools = { [name]: read };
      const fresh = defineConnector({
        ...base,
        tools,
        errors: { code: () => "custom" },
      });
      const connector = defineConnector({ ...base, tools }).manifest;
      const action = connector.actions[name];
      if (!action?.http) {
        throw new Error("Missing GET");
      }
      const stockItem = { sku: "a", onHand: 2 };
      vendorAnswers(Response.json(stockItem), Response.json(stockItem));
      const shared = httpServer({ connector, name, action }, fetch);
      const checkRead = async (runner: Pick<Connector, "fetch">) => {
        const readStock = async (warehouse: string) =>
          await rpc(runner, "tools/call", {
            name,
            arguments: { warehouse, cursor: " next " },
          });
        await expect(readStock(" west ")).resolves.toMatchObject({
          isError: true,
        });
        await expect(readStock("west\uD800")).resolves.toMatchObject({
          isError: true,
        });
        await expect(readStock("west")).resolves.toMatchObject({
          structuredContent: stockItem,
        });
      };
      await checkRead(fresh);
      await checkRead(shared);
      expect(asked.map(({ url }) => url)).toStrictEqual([
        `https://${host}${path}`,
        `https://${host}${path}`,
      ]);
    }
  );

  it("keeps a function handler's own resource normalization", async () => {
    const manual = tool({
      ...options,
      resource: "warehouse",
      routes: ["GET /stock"],
      args: { warehouse: v.string().trim() },
      returns: v.object({ warehouse: v.string() }),
      handler: async (_, args) => await Promise.resolve(args),
    });
    const connector = defineConnector({ ...base, tools: { [name]: manual } });
    await expect(
      rpc(connector, "tools/call", {
        name,
        arguments: { warehouse: " west " },
      })
    ).resolves.toMatchObject({ structuredContent: { warehouse: "west" } });
  });

  it("rechecks the plan against the declared operation when a manifest is read", () => {
    const action = defined.manifest.actions[name];
    if (!action?.http) {
      throw new Error("Missing GET");
    }
    const invalid = [
      { ...action, answersFile: true },
      { ...action, answersItem: true },
      { ...action, resource: "missing" },
      {
        ...action,
        http: { ...action.http, page: { items: "constructor", next: "after" } },
      },
      {
        ...action,
        http: {
          ...action.http,
          output: JSON.stringify(
            page(
              v.object({ sku: v.string().default("draft"), onHand: v.number() })
            ).descriptor
          ),
        },
      },
      { ...action, routes: [{ host, method: "POST", path: "/stock" }] },
      { ...action, http: { ...action.http, output: "{}" } },
      { ...action, http: { ...action.http, query: ["warehouse"] } },
      { ...action, http: { ...action.http, query: ["cursor", "cursor"] } },
      { ...action, http: { ...action.http, host: "other.test" } },
      {
        ...action,
        contract: { ...action.contract, output: action.contract.input },
      },
    ];
    for (const bad of invalid) {
      expect(
        connectorManifestSchema.safeParse({
          ...defined.manifest,
          actions: { ...defined.manifest.actions, [name]: bad },
        }).success
      ).toBeFalsy();
    }
  });

  it("rejects a cursor that would change on the next request", async () => {
    vendorAnswers(Response.json({ data: [], after: "west\uD800" }));
    await expect(
      rpc(defined, "tools/call", {
        name,
        arguments: { warehouse: "west" },
      })
    ).resolves.toMatchObject({ isError: true });
  });

  it("treats an omitted cursor as the last page even for an inherited name", async () => {
    const handler = http.get(request.path, {
      query: ["cursor"],
      items: "data",
      next: "toString",
    });
    const paged = defineConnector({
      ...base,
      tools: [tool({ ...options, handler })],
    });
    vendorAnswers(Response.json({ data: [] }));
    await expect(
      rpc(paged, "tools/call", {
        name,
        arguments: { warehouse: "west" },
      })
    ).resolves.toMatchObject({ structuredContent: { items: [], next: null } });
  });

  it("preserves argument checks, URL encoding, paging, projection and provider failures", async () => {
    const action = defined.manifest.actions[name];
    if (!action?.http) {
      throw new Error("Missing GET");
    }
    const requests: string[] = [];
    const runner = httpServer(
      { connector: defined.manifest, name, action },
      async (outgoing) => {
        requests.push(outgoing.url);
        return await Promise.resolve(
          requests.length === 1
            ? Response.json({
                data: [{ sku: "a", onHand: 2, secret: "private" }],
                after: "b",
              })
            : new Response(null, { status: 429 })
        );
      }
    );
    const read = async (args: Record<string, unknown>) =>
      await rpc(runner, "tools/call", { name, arguments: args });
    await expect(read({ warehouse: ".." })).resolves.toMatchObject({
      isError: true,
    });
    await expect(read({ warehouse: "test", extra: 1 })).resolves.toMatchObject({
      isError: true,
    });
    const result = await read({ warehouse: "west", cursor: "a&b" });
    expect(requests).toStrictEqual([
      `https://${host}/v2/warehouses/west/stock?cursor=a%26b`,
    ]);
    expect(result.structuredContent).toStrictEqual({
      items: [{ sku: "a", onHand: 2 }],
      next: "b",
    });
    await expect(read({ warehouse: "west" })).resolves.toMatchObject({
      isError: true,
    });
  });

  it.each(["{host}", "{tenant}.stock.test"])(
    "leaves %s for egress and binds only the path parameters",
    async (template) => {
      const original = defined.manifest.actions[name];
      const route = original?.routes[0];
      if (!original || !route) {
        throw new Error("Missing GET");
      }
      const connector = {
        ...defined.manifest,
        hosts: [template],
        credentialHosts: [template],
      };
      const sent: string[] = [];
      const runner = httpServer(
        {
          connector,
          name,
          action: { ...original, routes: [{ ...route, host: template }] },
        },
        async (req) => {
          sent.push(new URL(req.url).pathname);
          return await Promise.resolve(Response.json({ data: [] }));
        }
      );
      const answer = await rpc(runner, "tools/call", {
        name,
        arguments: { warehouse: "north" },
      });
      expect(answer.structuredContent).toStrictEqual({ items: [], next: null });
      expect(sent).toStrictEqual(["/v2/warehouses/north/stock"]);
    }
  );

  it("keeps vendor error callbacks in the connector isolate", () => {
    const custom = defineConnector({
      ...base,
      tools: [list],
      errors: { code: () => "custom" },
    });
    expect(custom.manifest.actions[name]?.http).toBeUndefined();
  });
});

describe("a tool's definition", () => {
  it("refuses a tool that declares two write routes", () => {
    expect(() =>
      tool({
        description: "Writes twice",
        readOnly: false,
        reach: "own",
        routes: ["POST /v1/a", "PATCH /v1/b"],
        args: {},
        returns: Stock,
        handler: async () => await Promise.resolve({ sku: "a", onHand: 1 }),
      })
    ).toThrow("at most one write route");
  });

  it("refuses a write that both repeats and finds its effect", () => {
    expect(() =>
      tool({
        description: "Both",
        readOnly: false,
        reach: "own",
        routes: ["GET /v1/a", "PUT /v1/a"],
        args: {},
        returns: Stock,
        repeatable: true,
        find: async () => await Promise.resolve(null),
        handler: async () => await Promise.resolve({ sku: "a", onHand: 1 }),
      })
    ).toThrow("either repeats or finds");
  });
});

/** A connector serving a tracker's MCP server, which takes a key. */
const tracker = (id: string, url = "https://mcp.tracker.test/mcp") =>
  defineConnector({
    id,
    name: "Tracker",
    mcp: { url, registration: { header: "X-Api-Key" } },
  });

/** A label change as a mail connector names it from its route. */
const relabelName = "gmail.users.messages.modify";
const relabelModify = "POST /v1/boxes/{box}/messages/{id}/modify";
const relabelSend = "POST /v1/boxes/{box}/messages/{id}/send";

/**
 * A write of a message's labels in the mailbox `box`, a name no rule reads
 * as people, sent to `route`.
 */
const labelChange = (
  route: typeof relabelModify | typeof relabelSend = relabelModify
) =>
  ({
    description: "Changes a message's labels",
    readOnly: false,
    reach: "own",
    routes: [route],
    args: {
      box: v.string().segment(),
      id: v.string().segment(),
      addLabelIds: v.array(v.string()).optional(),
    },
    resource: "box",
    returns: Stock,
    handler: async () => await Promise.resolve({ sku: "a", onHand: 1 }),
  }) as const;

/** The message `define` throws, if it throws. */
const refusalOf = (define: () => unknown): string | undefined => {
  try {
    define();
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
};

const withTool =
  (each: ReturnType<typeof tool>, hosts = [host]) =>
  () =>
    defineConnector({
      id: "stock",
      name: "Stock",
      hosts,
      auth: keyAuth,
      tools: { "stock.get": each },
    });

const relabel = (args: Record<string, ReturnType<typeof v.string>>) =>
  ({
    description: "Relabels a message",
    readOnly: false,
    reach: "own",
    routes: ["POST /v1/users/{userId}/labels"],
    args: { userId: v.string().segment(), ...args },
    resource: "userId",
    returns: Stock,
    handler: async () => await Promise.resolve({ sku: "a", onHand: 1 }),
  }) as const;

/** A tool that answers the stock, declared as `changes` say. */
const declared = (
  changes: Pick<
    Extract<Parameters<typeof tool>[0], { routes: unknown }>,
    "readOnly" | "reach" | "routes" | "args"
  >
) =>
  tool({
    description: "Declared",
    ...changes,
    ...(changes.readOnly ? { readOnly: true } : { readOnly: false }),
    returns: Stock,
    handler: async () => await Promise.resolve({ sku: "a", onHand: 1 }),
  });

const connectorWithTool = (name: string, each: ReturnType<typeof tool>) => () =>
  defineConnector({
    id: "stock",
    name: "Stock",
    hosts: [host],
    auth: keyAuth,
    tools: { [name]: each },
  });

/** Whether an MCP server at `url` may fix settings `query` in its address. */
const takenAt = (url: string, query?: unknown): boolean =>
  mcpManifestSchema.safeParse({ url, query, registration: "dcr" }).success;

/** Where a vendor counts installations at `url`, and the pointer to the count. */
const countedAt = (url: string, count = "/total_count") => ({ url, count });

describe("a connector's definition", () => {
  it("refuses a read that sends a write, names a change, or tells people it calls its own", () => {
    const read = { readOnly: true, reach: "own" } as const;
    expect(
      connectorWithTool(
        "stock.get",
        declared({ ...read, routes: ["POST /v1/stock/query"], args: {} })
      )
    ).toThrow(
      "stock.get: it is read-only, so it sends only GET and HEAD requests"
    );
    expect(
      connectorWithTool(
        "send_message",
        declared({ ...read, routes: ["GET /v1/stock/send"], args: {} })
      )
    ).toThrow(
      "send_message: it is read-only, but its name says it changes something"
    );
    expect(
      connectorWithTool(
        "get_x",
        declared({
          ...read,
          routes: ["GET /v1/stock/report"],
          args: { recipients: v.array(v.string()) },
        })
      )
    ).toThrow("get_x: its name or input says it reaches people");
  });

  it("refuses what Grasp never runs, by its name or a DELETE, and a message declared as its author's own", () => {
    const write = { readOnly: false, reach: "own" } as const;
    const addressed = declared({
      ...write,
      routes: ["POST /v1/notices"],
      args: { to: v.string() },
    });
    expect(connectorWithTool("stock.softDelete", setStock)).toThrow(
      "stock.softDelete: Grasp never runs it"
    );
    expect(
      connectorWithTool(
        "stock.zero",
        // A connector written without types still can't declare a DELETE.
        // @ts-expect-error -- DELETE is no route method
        declared({ ...write, routes: ["DELETE /v1/stock/{sku}"], args: {} })
      )
    ).toThrow("DELETE");
    expect(
      connectorWithTool(
        "notice.send",
        declared({
          ...write,
          routes: ["POST /v1/notices"],
          args: { username: v.string() },
        })
      )
    ).toThrow("notice.send: its name or input says it reaches people");
    expect(connectorWithTool("notice.submitDraft", addressed)).toThrow(
      "notice.submitDraft: its name or input says it reaches people"
    );
    expect(connectorWithTool("notice.createDraft", addressed)).not.toThrow();
  });

  it("refuses a draft that can send, and a message written where people talk, declared as its author's own", () => {
    const write = { readOnly: false, reach: "own" } as const;
    expect(
      connectorWithTool(
        "notice.createDraft",
        declared({
          ...write,
          routes: ["POST /v1/notices"],
          args: { to: v.string(), send: v.boolean() },
        })
      )
    ).toThrow("notice.createDraft: its name or input says it reaches people");
    expect(
      connectorWithTool(
        "chat.createMessage",
        declared({
          ...write,
          routes: ["POST /v1/notices"],
          args: { chatId: v.string(), content: v.string() },
        })
      )
    ).toThrow(
      "chat.createMessage: its name or input says it reaches people, or it writes where people talk"
    );
    // Any change people there see: a reaction, a pin, a like.
    for (const name of ["chats.react", "messages.pin", "messages.like"]) {
      expect(
        connectorWithTool(
          name,
          declared({ ...write, routes: ["POST /v1/notices"], args: {} })
        )
      ).toThrow(`${name}: its name or input says it reaches people`);
    }
    expect(
      connectorWithTool(
        "mail.label",
        declared({ ...write, routes: ["POST /v1/notices"], args: {} })
      )
    ).not.toThrow();
  });

  it("reads a mail tool's mailbox, which connect holds its call to, as no one a change reaches, and nothing else", () => {
    expect(
      connectorWithTool("labels.update", tool({ ...relabel({}), mail: true }))
    ).not.toThrow();
    // Not a mail tool: its user is someone a change acts on.
    expect(connectorWithTool("labels.update", tool(relabel({})))).toThrow(
      "labels.update: its name or input says it reaches people"
    );
    // Any other user it names still is.
    expect(
      connectorWithTool(
        "labels.update",
        tool({ ...relabel({ assignee: v.string() }), mail: true })
      )
    ).toThrow("labels.update: its name or input says it reaches people");
  });

  it("reads a mail tool with a mailbox that mails no one as sorting its own mail, whatever its name's words", () => {
    const sorting = connectorWithTool(
      relabelName,
      tool({ ...labelChange(), mail: true })
    );
    expect(sorting).not.toThrow();
    expect(sorting().manifest.actions[relabelName]).toMatchObject({
      readOnly: false,
      reach: "own",
    });
  });

  it("reads the same write as writing where people talk once it isn't mail, mails someone or has no mailbox, and as reaching others by a path that delivers", () => {
    const others =
      "its name or input says it reaches people, or it writes where people talk";
    const refused = (define: () => unknown): boolean =>
      refusalOf(define)?.includes(others) === true;
    const { resource: _resource, ...unbound } = labelChange();
    expect({
      notMail: refused(connectorWithTool(relabelName, tool(labelChange()))),
      // However its recipients are named.
      mailsSomeone: refused(
        connectorWithTool(
          relabelName,
          tool({ ...labelChange(), mail: { recipients: ["addLabelIds"] } })
        )
      ),
      noMailbox: refused(
        connectorWithTool(relabelName, tool({ ...unbound, mail: true }))
      ),
    }).toStrictEqual({
      notMail: true,
      mailsSomeone: true,
      noMailbox: true,
    });
    // Its path delivers: it reaches others by that, mail that it is.
    expect(
      connectorWithTool(
        relabelName,
        tool({ ...labelChange(relabelSend), mail: true })
      )
    ).toThrow("a route's path delivers to people, so it reaches others");
  });

  it("classes a server's tool by its name and input alone: one shaped as a native mail tool reaches others", () => {
    // A server's tool, an MCP server's, declares neither
    // `mail` nor a resource the rules could read: only a native connector's
    // manifest does.
    expect(
      classByRules(
        {
          name: "gmail.users.messages.modify",
          inputSchema: {
            type: "object",
            properties: {
              userId: { type: "string" },
              id: { type: "string" },
              addLabelIds: { type: "array", items: { type: "string" } },
            },
          },
          annotations: {},
        },
        "personal"
      )
    ).toBe("reach-others");
  });

  it("refuses a benign name for a route whose path names what Grasp never does, but not for a parameter's name", () => {
    const write = { readOnly: false, reach: "own", args: {} } as const;
    expect(
      connectorWithTool(
        "mail.tidy",
        declared({
          ...write,
          routes: ["POST /gmail/v1/users/{u}/messages/{id}/trash"],
        })
      )
    ).toThrow("mail.tidy: a route's path names what Grasp never does");
    expect(
      connectorWithTool(
        "mail.pass",
        declared({
          ...write,
          routes: ["POST /v1.0/users/{u}/messages/{id}/forward"],
        })
      )
    ).toThrow("mail.pass: a route's path names what Grasp never does");
    expect(
      connectorWithTool(
        "items.tidy",
        declared({ ...write, routes: ["POST /v1/items/{id}:batchDelete"] })
      )
    ).toThrow("items.tidy: a route's path names what Grasp never does");
    expect(
      connectorWithTool(
        "mail.store",
        declared({
          ...write,
          routes: ["POST /gmail/v1/users/{send}/messages/{trash}"],
        })
      )
    ).not.toThrow();
  });

  // How a declared read of payment records could act on one: by its name, a
  // route, or what a call puts in that route's path. A route may say what is
  // done with a record by a word between its collection and its parameter
  // (`/invoices/pay/{id}`); only `id` stands there, with one parameter after
  // it. What a vendor does on a GET it declares is the vendor's, as for
  // every other read.
  it("runs a declared read of payment records, held to its GET routes", () => {
    const allowed = [
      ["invoices.list", "GET /v1/customers/{customer}/invoices"],
      ["invoices.listInvoices", "GET /api/v2/invoices"],
      ["sales_invoices.get", "GET /v1/sales-invoices/{invoice}"],
      ["purchaseOrders.list", "GET /v1/purchaseOrders"],
      ["payments.get", "HEAD /v1/payments/{id}"],
      ["invoices.lines.list", "GET /v1/invoices/{id}/lines"],
      ["salesinvoices.list", "GET /salesinvoices"],
      ["salesinvoices.id.get", "GET /salesinvoices/{id}"],
      ["salesinvoices.id.get", "GET /salesinvoices/id/{id}"],
      ["invoices.lines.list", "GET /api/v1/invoices/id/{invoice}/lines"],
      ["purchaseorders.list", "GET /purchaseorders"],
      ["purchaseorderlines.list", "GET /purchaseorderlines"],
      ["purchaseorderreceiptlines.list", "GET /purchaseorderreceiptlines"],
      [
        "purchaseorderinvoicematching.list",
        "GET /purchaseorderinvoicematching",
      ],
      ["purchaseinvoices.list", "GET /purchaseinvoices"],
      ["purchaseinvoices.id.get", "GET /purchaseinvoices/{id}"],
      ["purchaseinvoices.id.get", "GET /purchaseinvoices/id/{id}"],
      ["purchaseinvoicelines.list", "GET /purchaseinvoicelines"],
      ["purchaseinvoiceapprovals.list", "GET /purchaseinvoiceapprovals"],
    ] as const;
    for (const [name, route] of allowed) {
      expect(
        connectorWithTool(
          name,
          declared({
            readOnly: true,
            reach: "company",
            routes: [route],
            args: { mode: v.string().optional() },
          })
        )
      ).not.toThrow();
    }
  });

  it("refuses a declared tool that names payment records and may do more than read them", () => {
    const read = { readOnly: true, reach: "company", args: {} } as const;
    const list = { ...read, routes: ["GET /v1/invoices"] } as const;
    const never = /Grasp never runs it|names what Grasp never does/u;
    const names = [
      "forget_invoices",
      "forgetinvoices.list",
      "forget_payments",
      "invoice_customer_list",
      "open_invoice_list",
      "openInvoices.list",
      "payinvoices.list",
      "orderinvoices.list",
      "approvepaymentinvoices.list",
      "get_invoices_bulkapprove",
      "invoices.approve.list",
      "invoices.payout.list",
      "invoices.list.pay",
      "betalen_invoices.list",
      "documents.list",
      "invoices",
      // No collection of payment records, or only what stands beside one.
      "get",
      "list",
      "id.get",
      "customers.list",
      // Not plain words, whatever verb is read in them.
      "invoices.get---",
      "invoices._get",
    ];
    const paths = [
      "/v1/invoices/{id}/forget",
      "/v1/invoices/{id}/{action}",
      "/v1/invoices/{id}/{subresource}",
      "/v1/invoices/v2/{id}",
      "/v1/{division}/invoices",
      "/v1/invoices/{id}:payout",
      "/v1/invoices/{id}:get",
      // `id` only between a collection and its one parameter.
      "/v1/invoices/id",
      "/v1/id/invoices",
      "/v1/id/{id}/invoices",
      "/v1/invoices/{x}/id",
      "/v1/invoices/id/id/{id}",
      "/v1/invoices/id/{id}/{action}",
      "/v1/invoices/id/{id}:pay",
      "/v1/customers/id/{customer}/invoices",
      "/v1/invoices/{x}/id/{y}",
      "/v1/invoices/ID/{id}",
      "/v1/invoices/id/lines",
      "/v1/invoices/{id}/lines/id/{line}",
      "/v1/invoices/pay/{id}",
      "/v1/invoices/by-number/{n}",
      "/v1/invoices/ids/{id}",
      ...[
        "approval",
        "approve",
        "bulkapprove",
        "charges",
        "draft",
        "invoice",
        "open",
        "pay",
        "payout",
        "receipt",
        "refunds",
        "reverse",
        "transfers",
        "withdrawal",
      ].map((piece) => `/v1/invoices/{id}/${piece}`),
    ];
    // Routes with no collection of payment records: the tool's name has one.
    const elsewhere = [
      "/v1/{id}",
      "/api/{id}",
      "/v1/{a}/api/{b}",
      "/v1",
      "/v1/customers",
      "/v1/customers/{invoices}",
    ];
    const tools: [string, ReturnType<typeof declared>][] = [
      ...names.map((name): [string, ReturnType<typeof declared>] => [
        name,
        declared(list),
      ]),
      ...paths.flatMap((path): [string, ReturnType<typeof declared>][] => {
        const each = declared({ ...read, routes: [`GET ${path}`] });
        return [
          ["invoices.get", each],
          ["documents.get", each],
        ];
      }),
      ...elsewhere.map((path): [string, ReturnType<typeof declared>] => [
        "invoices.get",
        declared({ ...read, routes: [`GET ${path}`] }),
      ]),
      [
        "invoices.list",
        declared({
          ...read,
          routes: ["GET /v1/invoices", "GET /v1/customers/{customer}"],
        }),
      ],
      ["invoices.list", declared({ ...read, routes: [] })],
      // No read, by its class or a route's method.
      ["invoices.list", declared({ ...list, reach: "others" })],
      ["invoices.list", declared({ ...list, readOnly: false })],
      ["invoices.list", declared({ ...list, routes: ["POST /v1/invoices"] })],
      // One record addressed by `id`, with no read in its method or name.
      ...(["PATCH", "POST", "PUT"] as const).map(
        (method): [string, ReturnType<typeof declared>] => [
          "invoices.id.get",
          declared({ ...read, routes: [`${method} /v1/invoices/id/{id}`] }),
        ]
      ),
      ...["invoices.id.pay", "invoices.id.delete", "invoices.id.approve"].map(
        (name): [string, ReturnType<typeof declared>] => [
          name,
          declared({ ...read, routes: ["GET /v1/invoices/id/{id}"] }),
        ]
      ),
      ["documents.store", declared({ ...list, readOnly: false })],
    ];
    for (const [name, each] of tools) {
      expect(connectorWithTool(name, each)).toThrow(never);
    }
    // Refused by the rules too, though a manifest takes neither: a name
    // outside plain ASCII, and a path that doesn't start at its host's root.
    for (const [name, path] of [
      ["invoices.getудалить", "/v1/invoices"],
      ["invoices.list", "delete/invoices"],
    ] as const) {
      expect(
        neverIn(name, {
          readOnly: true,
          reach: "company",
          routes: [{ method: "GET", path }],
        })
      ).toBe("name");
    }
    // Who a read tells makes it reach others, and so no read.
    for (const [name, schema] of [
      ["recipients", v.array(v.string())],
      ["sendNow", v.boolean()],
      ["webhook_url", v.string()],
    ] as const) {
      expect(
        connectorWithTool(
          "invoices.list",
          declared({ ...list, args: { [name]: schema } })
        )
      ).toThrow("invoices.list: ");
    }
  });

  it("lets a read of employees' leave name it in its name and path, and no path that leaves something", () => {
    const read = { readOnly: true, reach: "company", args: {} } as const;
    for (const [name, route] of [
      ["leave.list", "GET /v1/employees/{id}/leave"],
      ["leave_requests.list", "GET /api/v1/leave-requests"],
      ["list_leave", "GET /v1/leave"],
      ["leave.id.get", "GET /v1/leave/id/{id}"],
    ] as const) {
      expect(
        connectorWithTool(name, declared({ ...read, routes: [route] }))
      ).not.toThrow();
    }
    for (const [name, route] of [
      ["leave.list", "GET /v1/channels/leave"],
      ["leave.list", "GET /v1/channels/{channel}/leave"],
      ["leave.list", "GET /v1/employees/id/{id}/leave"],
      ["channels.list", "GET /v1/channels/leave"],
    ] as const) {
      expect(
        connectorWithTool(name, declared({ ...read, routes: [route] }))
      ).toThrow("changes");
    }
    for (const name of ["forget_leave", "leave_list", "list_leave_channel"]) {
      expect(
        connectorWithTool(
          name,
          declared({ ...read, routes: ["GET /v1/leave"] })
        )
      ).toThrow("changes");
    }
  });

  it("makes a write to a collection of what is sent to people reach others, a comment too, but not one that resolves a comment", () => {
    const write = { readOnly: false, reach: "own", args: {} } as const;
    for (const route of [
      "POST /repos/{o}/{r}/issues/{n}/comments",
      "POST /v1/accounts/{a}/sms",
      "POST /v1/posts",
      "POST /v2/ugcPosts",
      "POST /v1/docs/{d}/comments:batchCreate",
    ] as const) {
      expect(
        connectorWithTool("notes.save", declared({ ...write, routes: [route] }))
      ).toThrow("notes.save: a route's path delivers to people");
    }
    expect(
      connectorWithTool(
        "comments.resolve",
        declared({ ...write, routes: ["POST /v1/comments/{id}/resolve"] })
      )
    ).not.toThrow();
  });

  it("lets a read export a file, as Drive answers one in another format", () => {
    expect(
      connectorWithTool(
        "drive.files.get",
        declared({
          readOnly: true,
          reach: "own",
          routes: [
            "GET /drive/v3/files/{fileId}",
            "GET /drive/v3/files/{fileId}/export",
          ],
          args: {},
        })
      )
    ).not.toThrow();
  });

  it("reads a delivery word inside a path's joined word only to make a write reach others, never to refuse a read", () => {
    expect(
      connectorWithTool(
        "orders.read",
        declared({
          readOnly: true,
          reach: "company",
          routes: [
            "GET /v1/submissions",
            "GET /v1/deliveries",
            "GET /v1/senders",
            "GET /v1/publications",
            "GET /v1.0/me/mailFolders/sentitems/messages",
            "GET /api/chat.scheduledMessages.list",
          ],
          args: {},
        })
      )
    ).not.toThrow();
    expect(
      connectorWithTool(
        "mail.store",
        declared({
          readOnly: false,
          reach: "own",
          routes: ["POST /v1.0/me/sendmail"],
          args: {},
        })
      )
    ).toThrow("mail.store: a route's path delivers to people");
    expect(
      connectorWithTool(
        "mail.store",
        declared({
          readOnly: false,
          reach: "own",
          routes: ["POST /v1/messages/{id}/replyall"],
          args: {},
        })
      )
    ).toThrow("mail.store: a route's path delivers to people");
  });

  it("makes a write to a collection of what people said reach others, whatever it is named, a draft too", () => {
    const write = { readOnly: false, reach: "own", args: {} } as const;
    // It posts to them with no word that delivers.
    for (const [name, route] of [
      ["notes.save", "POST /v1.0/chats/{c}/messages"],
      ["notes.save", "POST /v1.0/teams/{t}/channels/{c}/messages"],
      ["notes.save", "POST /2010-04-01/Accounts/{a}/Messages.json"],
      ["notes.save", "POST /api/chat.meMessage"],
      ["notes.save", "POST /tickets/{t}/comments.json"],
      ["notes.save", "PUT /v1.0/chats/{c}/mEssages"],
      ["notes.save", "POST /v1/rooms/{r}/{id}:dms"],
      ["notes.save", "POST /v1/spaces/{s}/messages:batchCreate"],
      ["notes.save", "POST /v1.0/teams/{t}/channels/{c}/messages/{m}/replies"],
      ["notes.save", "POST /v1.0/chats/{c}/messages/{m}/replies"],
      ["notes.save", "POST /v1/comments/{id}/replies"],
      // A segment's or a last segment's words for how or which version.
      ["notes.save", "POST /v1/docs/{d}/comments/batch"],
      ["notes.save", "POST /v1/docs/{d}/comments/bulk"],
      ["notes.save", "POST /v1/chats/{c}/messages_v2"],
      ["notes.save", "POST /chats/{c}/messages2"],
      ["notes.save", "POST /chats/{c}/messages_latest"],
      ["notes.save", "POST /chats/{c}/messages_new"],
      ["notes.save", "POST /chats/{c}/messages_beta"],
      // A verb that adds, ending its segment or its path.
      ["notes.save", "POST /issues/{i}/comments/create"],
      ["notes.save", "POST /issues/{i}/comments/new"],
      ["notes.save", "POST /api/comments.add"],
      ["notes.save", "POST /api/files.comments.add"],
      ["notes.save", "POST /api/comments.create"],
      ["notes.save", "POST /comments_create"],
      ["notes.save", "POST /chats/{c}/messages/add"],
      ["notes.save", "POST /messages/create"],
      ["notes.save", "POST /messages/new"],
      ["notes.save", "POST /chats/{c}/messages/create2"],
      ["notes.save", "POST /api/comments.add2"],
      // Such words in any case, as a vendor may read a path.
      ["notes.save", "POST /chats/{c}/messages/cReate"],
      ["notes.save", "POST /chats/{c}/messages/bAtch"],
      ["notes.save", "POST /chats/{c}/messages/aDd"],
      ["notes.save", "POST /chats/{c}/messages/nEw"],
      // A custom method that reads and changes too, in any case, or that
      // has more than one part.
      ["notes.save", "POST /chats/{c}/messages:getOrCreate"],
      ["notes.save", "POST /chats/{c}/messages:searchAndCreate"],
      ["notes.save", "POST /chats/{c}/messages:findOrCreate"],
      ["notes.save", "POST /chats/{c}/messages:get_and_create"],
      ["notes.save", "POST /chats/{c}/messages:fetchAndPin"],
      ["notes.save", "POST /chats/{c}/messages:get_cReate"],
      ["notes.save", "POST /chats/{c}/messages:get_pOst"],
      ["notes.save", "POST /chats/{c}/messages:get:create"],
      // A reaction anywhere, a pin in a chat.
      ["notes.save", "POST /chats/{c}/messages/{m}/reactions"],
      ["notes.save", "POST /api/reactions.add"],
      ["notes.save", "POST /chats/{c}/pins"],
      ["notes.createDraft", "POST /v1.0/chats/{c}/MESSAGES"],
      // A ".json" ending that names no item, or one in another case or
      // twice, leaves the route a write to them.
      ["notes.save", "POST /tickets/{t}/comments/.json"],
      ["notes.save", "POST /tickets/{t}/comments/..json"],
      ["notes.save", "PATCH /tickets/{t}/comments/{id}.JSON"],
      ["notes.save", "PATCH /tickets/{t}/comments/{id}.json.json"],
    ] as const) {
      expect(
        connectorWithTool(name, declared({ ...write, routes: [route] }))
      ).toThrow(`${name}: a route's path delivers to people`);
    }
    // One message of it is flagged or labelled, not posted, by a mail tool
    // that sorts its own mailbox.
    for (const [name, route] of [
      ["users.messages.update", "PATCH /v1/boxes/{box}/messages/{id}"],
      [relabelName, relabelModify],
    ] as const) {
      expect(
        connectorWithTool(
          name,
          tool({ ...labelChange(), routes: [route], mail: true })
        )
      ).not.toThrow();
    }
    // A collection named only after a word for what is said, or after
    // templates of it, holds something else, and a search reads it.
    for (const [name, route] of [
      ["templates.create", "POST /v3/emailTemplates"],
      ["mailboxes.create", "POST /v1/mailboxes"],
      ["snippets.create", "POST /v2/mailboxes/{m}/saved-replies"],
      ["snippets.create", "POST /v1/canned_replies"],
      ["snippets.create", "POST /v1/quickReplies"],
      ["notes.save", "POST /v1/messages:search"],
      ["notes.save", "POST /v1/messages:batchGet"],
      ["notes.save", "POST /v1/messages:bulkGet"],
      ["notes.save", "POST /v1/docs/{d}/comments:batchSearch"],
      // Syncing them reads them in; a pin outside a chat is a bookmark;
      // a verb that edits what is there adds nothing.
      ["notes.save", "POST /chats/{c}/messages_sync"],
      ["notes.save", "POST /maps/{m}/pins"],
      ["notes.save", "POST /v1/boxes/{b}/messages/batchModify"],
      ["notes.save", "POST /v1/messages/{id}/create"],
      // One of them, written as JSON, is edited as one without it is.
      ["notes.save", "PATCH /tickets/{t}/comments/{id}"],
      ["notes.save", "PATCH /tickets/{t}/comments/{id}.json"],
    ] as const) {
      expect(
        connectorWithTool(name, declared({ ...write, routes: [route] }))
      ).not.toThrow();
    }
    expect(
      connectorWithTool(
        "notes.list",
        declared({
          readOnly: true,
          reach: "own",
          args: {},
          routes: ["GET /v1.0/chats/{c}/messages"],
        })
      )
    ).not.toThrow();
  });

  it("makes a write whose path delivers, by any method, reach others", () => {
    const write = { readOnly: false, reach: "own", args: {} } as const;
    expect(
      connectorWithTool(
        "mail.store",
        declared({
          ...write,
          routes: ["POST /gmail/v1/users/{u}/messages/send"],
        })
      )
    ).toThrow("mail.store: a route's path delivers to people");
    expect(
      connectorWithTool(
        "mail.store",
        declared({ ...write, routes: ["POST /v1.0/me/sendMail"] })
      )
    ).toThrow("mail.store: a route's path delivers to people");
    expect(
      connectorWithTool(
        "chat.note",
        declared({ ...write, routes: ["GET /api/chat.postMessage"] })
      )
    ).toThrow("chat.note: a route's path delivers to people");
    expect(
      connectorWithTool(
        "mail.store",
        declared({ ...write, routes: ["POST /v1.0/me/sendmail"] })
      )
    ).toThrow("mail.store: a route's path delivers to people");
    expect(
      connectorWithTool(
        "chat.note",
        declared({ ...write, routes: ["POST /api/chat.scheduleMessage"] })
      )
    ).toThrow("chat.note: a route's path delivers to people");
  });

  it("reads a name's and a path's words in any case", () => {
    const write = { readOnly: false, reach: "own", args: {} } as const;
    expect(
      connectorWithTool(
        "items.store",
        declared({ ...write, routes: ["POST /v1/items/pOst"] })
      )
    ).toThrow("items.store: a route's path delivers to people");
    expect(
      connectorWithTool(
        "notes.sEnd",
        declared({ ...write, routes: ["POST /v1/notes"] })
      )
    ).toThrow(
      "notes.sEnd: its name or input says it reaches people, or it writes where people talk, so it reaches others"
    );
  });

  it("refuses a read whose path changes or delivers", () => {
    const read = { readOnly: true, reach: "own", args: {} } as const;
    expect(
      connectorWithTool(
        "channel.history",
        declared({ ...read, routes: ["GET /api/chat.postMessage"] })
      )
    ).toThrow(
      "channel.history: it is read-only, but a route's path says it changes or delivers something"
    );
    for (const route of [
      "GET /api/conversations.archive",
      "GET /api/conversations.aRchive",
    ] as const) {
      expect(
        connectorWithTool(
          "channel.info",
          declared({ ...read, routes: [route] })
        )
      ).toThrow(
        "channel.info: it is read-only, but a route's path says it changes or delivers something"
      );
    }
    expect(
      connectorWithTool(
        "channel.history",
        declared({ ...read, routes: ["GET /api/chat.postmessage"] })
      )
    ).toThrow(
      "channel.history: it is read-only, but a route's path says it changes or delivers something"
    );
    expect(
      connectorWithTool(
        "channel.history",
        declared({ ...read, routes: ["GET /api/chat.pOstMessage"] })
      )
    ).toThrow(
      "channel.history: it is read-only, but a route's path says it changes or delivers something"
    );
    expect(
      connectorWithTool(
        "channel.history",
        declared({ ...read, routes: ["GET /api/chat.scheduleMessage"] })
      )
    ).toThrow(
      "channel.history: it is read-only, but a route's path says it changes or delivers something"
    );
  });

  it("makes accepting or declining an invitation reach its organiser, but not cancelling a job", () => {
    const write = { readOnly: false, reach: "own", args: {} } as const;
    for (const route of [
      "POST /v1.0/me/events/{id}/accept",
      "POST /v1.0/me/events/{id}/tentativelyAccept",
      "POST /v1.0/me/events/{id}/decline",
      "POST /v1.0/me/events/{id}/tentativelyaccept",
      "POST /v1.0/me/events/{id}/aCcept",
      "POST /v1.0/me/events/{id}/dEcline",
    ] as const) {
      expect(
        connectorWithTool(
          "calendar.rsvp",
          declared({ ...write, routes: [route] })
        )
      ).toThrow("calendar.rsvp: a route's path delivers to people");
    }
    expect(
      connectorWithTool(
        "jobs.cancel",
        declared({ ...write, routes: ["POST /v1/jobs/{id}/cancel"] })
      )
    ).not.toThrow();
  });

  it("lets a draft write its reply on the vendor's draft route, never on the route that sends it", () => {
    const write = { readOnly: false, reach: "own", args: {} } as const;
    expect(
      connectorWithTool(
        "mail.createReplyDraft",
        declared({
          ...write,
          routes: ["POST /v1.0/me/messages/{id}/createReply"],
        })
      )
    ).not.toThrow();
    expect(
      connectorWithTool(
        "mail.createReplyDraft",
        declared({ ...write, routes: ["POST /v1.0/me/messages/{id}/reply"] })
      )
    ).toThrow("mail.createReplyDraft: a route's path delivers to people");
    expect(
      connectorWithTool(
        "mail.createDraft",
        declared({
          ...write,
          routes: ["POST /gmail/v1/users/{u}/drafts/send"],
        })
      )
    ).toThrow("mail.createDraft: a route's path delivers to people");
    expect(
      connectorWithTool(
        "mail.tidy",
        declared({
          ...write,
          routes: ["POST /v1.0/me/messages/{id}/createReply"],
        })
      )
    ).toThrow("mail.tidy: a route's path delivers to people");
    expect(
      connectorWithTool(
        "mail.createReplyDraft",
        declared({
          ...write,
          routes: ["POST /v1/messages/{id}/addReply"],
        })
      )
    ).toThrow("mail.createReplyDraft: a route's path delivers to people");
  });

  it("refuses a route to a host it doesn't list, and a bare path among several hosts", () => {
    const elsewhere = tool({
      description: "Elsewhere",
      readOnly: true,
      reach: "own",
      routes: ["GET evil.test/v1/stock"],
      args: {},
      returns: Stock,
      handler: async () => await Promise.resolve({ sku: "a", onHand: 1 }),
    });
    expect(withTool(elsewhere)).toThrow("doesn't list");
    expect(withTool(getStock, [host, "files.stock.test"])).toThrow(
      "names no host"
    );
  });

  it("refuses a batch endpoint as a route, literal or around a parameter", () => {
    const read = { readOnly: true, reach: "own", args: {} } as const;
    const routes = [
      "GET /v1.0/$batch",
      "GET /batch/stock/v1",
      "GET /v1/$batch{id}",
    ] as const;
    const notATemplate: unknown = expect.stringContaining(
      '"message": "Not a path template"'
    );
    expect(
      routes.map((route) =>
        refusalOf(withTool(declared({ ...read, routes: [route] })))
      )
    ).toStrictEqual(routes.map(() => notATemplate));
  });

  it("sends its credential to its one host, and with several, only to those its sign-in names", () => {
    const files = "files.stock.test";
    expect(stock.manifest.credentialHosts).toStrictEqual([host]);
    const several = (hosts?: string[]) => () =>
      defineConnector({
        id: "stock",
        name: "Stock",
        hosts: [host, files],
        auth: auth.apiKey({
          ...(hosts === undefined ? {} : { hosts }),
          header: "x-api-key",
          account: { url: `https://${host}/v1/account`, id: "/id" },
        }),
        tools: {},
      });
    expect(several()).toThrow("names those its credential goes to");
    expect(several([host])().manifest.credentialHosts).toStrictEqual([host]);
    expect(several(["evil.test"])).toThrow("only to hosts of the connector's");
    // The account lookup carries the key: only where the key goes.
    expect(several([files])).toThrow("one of the hosts the credential goes to");
  });

  it("signs in with a login connect makes, of plain text fields it sends whole, only where the session goes", () => {
    const login = (
      overrides: { url?: string; fields?: Record<string, AnySchema> } = {}
    ) =>
      defineConnector({
        id: "stock",
        name: "Stock",
        hosts: [host, "files.stock.test"],
        auth: auth.login({
          hosts: [host],
          fields: overrides.fields ?? {
            user: v.string(),
            password: v.string(),
          },
          account: "user",
          request: {
            url: overrides.url ?? `https://${host}/api/login`,
            json: { user: "{user}", password: "{password}", remember: true },
          },
          token: { from: "/token", header: "authorization", prefix: "Bearer " },
          expiresIn: "/expiresIn",
        }),
        tools: {},
      });
    expect(login().manifest.signIn).toStrictEqual({
      kind: "login",
      name: "Stock",
      fields: ["user", "password"],
      account: "user",
      request: {
        url: `https://${host}/api/login`,
        json: { user: "{user}", password: "{password}", remember: true },
      },
      token: { from: "/token", header: "authorization", prefix: "Bearer " },
      expiresIn: "/expiresIn",
    });
    expect(() =>
      login({ fields: { user: v.string(), password: v.number() } })
    ).toThrow("password: a sign-in field is a plain v.string()");
    // The login carries the password: only where the session goes.
    expect(() => login({ url: "https://files.stock.test/api/login" })).toThrow(
      "The login goes to one of the hosts the credential goes to"
    );
    for (const end of ["?as=admin", "?", "#as", "#"]) {
      expect(() => login({ url: `https://${host}/api/login${end}` })).toThrow(
        "without a query string or fragment"
      );
    }
    expect(() =>
      login({
        fields: { user: v.string(), password: v.string(), code: v.string() },
      })
    ).toThrow("The login request sends each field");
  });

  it("signs in with fields sent in headers, each whole or in base64, checked only where they go", () => {
    const signedIn = (
      overrides: Partial<
        Pick<Parameters<typeof auth.fields>[0], "fields" | "headers" | "check">
      > = {}
    ) =>
      defineConnector({
        id: "stock",
        name: "Stock",
        hosts: [host, "files.stock.test"],
        auth: auth.fields({
          hosts: [host],
          fields: { user: v.string(), password: v.string() },
          account: "user",
          headers: {
            authorization: { prefix: "Basic ", base64: "{user}:{password}" },
            "user-agent": "Grasp",
          },
          check: { url: `https://${host}/api/me`, holds: "/id" },
          ...overrides,
        }),
        tools: {},
      });
    const signIn = signInSchema.parse(signedIn().manifest.signIn);
    expect(signIn).toStrictEqual({
      kind: "fields",
      name: "Stock",
      fields: ["user", "password"],
      account: "user",
      headers: {
        authorization: { prefix: "Basic ", base64: "{user}:{password}" },
        "user-agent": "Grasp",
      },
      check: { url: `https://${host}/api/me`, holds: "/id" },
    });
    // A field's text is sent as it is: a placeholder in it stands for nothing.
    expect(
      signIn.kind === "fields" &&
        signInHeaders(signIn, { user: "{password}", password: "pä$&" })
    ).toStrictEqual({
      headers: {
        authorization: "Basic e3Bhc3N3b3JkfTpww6QkJg==",
        "user-agent": "Grasp",
      },
      secrets: [
        "Basic e3Bhc3N3b3JkfTpww6QkJg==",
        "e3Bhc3N3b3JkfTpww6QkJg==",
        "pä$&",
      ],
    });
    const basic = { base64: "{user}:{password}" };
    const refused: [Parameters<typeof signedIn>[0], string][] = [
      [
        { fields: { user: v.string(), password: v.number() } },
        "password: a sign-in field is a plain v.string()",
      ],
      [{ headers: { "x-user": "{user}" } }, "The headers hold each field"],
      [
        { headers: { "x-key": basic, "x-other": "{other}" } },
        "The headers hold each field",
      ],
      // Spliced into a header as it is, a field could end it.
      [
        { headers: { "x-key": basic, "x-user": "id {user}" } },
        "A field's whole placeholder",
      ],
      [
        { headers: { "x-key": "{user} {password}" } },
        "A field's whole placeholder",
      ],
      [
        { fields: { user: v.string() }, headers: { "x-user": "{user}" } },
        "another is secret",
      ],
      [{ headers: { cookie: basic } }, "Not a header a sign-in may set"],
      [
        { check: { url: "https://files.stock.test/me", holds: "/id" } },
        "The sign-in's check goes to one of the hosts the credential goes to",
      ],
    ];
    for (const [overrides, reason] of refused) {
      expect(() => signedIn(overrides)).toThrow(reason);
    }
  });

  it("takes a host set per connection as a template, and refuses one that isn't", () => {
    const at = (template: string) => () =>
      defineConnector({
        id: "stock",
        name: "Stock",
        hosts: [host, template],
        auth: auth.apiKey({
          hosts: [host, template],
          header: "x-api-key",
          account: { url: `https://${template}/v1/account`, id: "/id" },
        }),
        tools: {},
      });
    expect(at("{host}")().manifest.credentialHosts).toStrictEqual([
      host,
      "{host}",
    ]);
    expect(at("{company}.stock.test")().manifest.hosts).toStrictEqual([
      host,
      "{company}.stock.test",
    ]);
    for (const template of [
      "{company}.test",
      "{company}.{region}.stock.test",
      "{Company}.stock.test",
      "{company}stock.test",
      "x.{company}.stock.test",
      // A template's stand-in, named as a fixed host.
      "company.stock.test.invalid",
      "{}",
    ]) {
      expect(at(template)).toThrow("Not a host, or a host template");
    }
    const twice = ["{company}.stock.test", "{company}.other.test"];
    expect(() =>
      defineConnector({
        id: "stock",
        name: "Stock",
        hosts: twice,
        auth: auth.apiKey({
          hosts: twice,
          header: "x-api-key",
          account: {
            url: "https://{company}.stock.test/v1/account",
            id: "/id",
          },
        }),
        tools: {},
      })
    ).toThrow("Each host template has a name of its own");
  });

  it("fills an OAuth sign-in's template under a fixed name from the token response with a lookup there, and refuses any other hostsFrom", () => {
    expect(
      companySignIn([companyHost], { [companyHost]: "/api_domain" })
    ).not.toThrow();
    const unfilled =
      "A host template is filled by a sign-in with a key or fields";
    const notOurs = "hostsFrom names only the connector's host templates";
    const refused: [string[], Record<string, string> | undefined, string][] = [
      [[companyHost], undefined, unfilled],
      // A whole host is only an admin's to give, never a token response's.
      [["{host}"], { "{host}": "/api_domain" }, unfilled],
      [
        [companyHost],
        { [companyHost]: "/api_domain", "{region}.stock.test": "/region" },
        notOurs,
      ],
      [
        [companyHost, host],
        { [companyHost]: "/api_domain", [host]: "/api_host" },
        notOurs,
      ],
    ];
    for (const [hosts, hostsFrom, refusal] of refused) {
      expect(companySignIn(hosts, hostsFrom)).toThrow(refusal);
    }
    // An ID token's subject is the vendor's, whatever host the response names.
    expect(
      companySignIn([companyHost], { [companyHost]: "/api_domain" }, "idToken")
    ).toThrow("A sign-in with hostsFrom reads its account with a lookup");
  });

  it("refuses args that let any key through", () => {
    const open = tool({
      description: "Open",
      readOnly: true,
      reach: "own",
      routes: ["GET /v1/stock"],
      args: { filters: v.record(v.string()) },
      returns: Stock,
      handler: async () => await Promise.resolve({ sku: "a", onHand: 1 }),
    });
    expect(withTool(open)).toThrow("strict objects throughout");
  });

  it("refuses a resource that isn't a string argument, and returns that aren't an object", () => {
    const numbered = tool({
      description: "Numbered",
      readOnly: true,
      reach: "own",
      resource: "id",
      routes: ["GET /v1/stock/{id}"],
      args: { id: v.number() },
      returns: Stock,
      handler: async () => await Promise.resolve({ sku: "a", onHand: 1 }),
    });
    const counted = tool({
      description: "Counted",
      readOnly: true,
      reach: "own",
      routes: ["GET /v1/count"],
      args: {},
      returns: v.number(),
      handler: async () => await Promise.resolve(1),
    });
    expect(withTool(numbered)).toThrow("string argument");
    expect(withTool(counted)).toThrow("returns an object");
  });

  it("refuses a scope its sign-in doesn't ask for", () => {
    expect(() =>
      defineConnector({
        id: "stock",
        name: "Stock",
        hosts: [host],
        auth: auth.oauth2({
          authorizeUrl: "https://auth.stock.test/authorize",
          tokenUrl: "https://auth.stock.test/token",
          scopes: { "stock:read": "Read stock" },
          account: { url: `https://${host}/v1/account`, id: "/id" },
        }),
        tools: {
          "stock.get": tool({
            description: "Gets",
            readOnly: true,
            reach: "own",
            scopes: ["stock:write"],
            routes: ["GET /v1/stock"],
            args: {},
            returns: Stock,
            handler: async () => await Promise.resolve({ sku: "a", onHand: 1 }),
          }),
        },
      })
    ).toThrow("scopes");
  });

  it("makes the manifest connect decides by: its sign-in, routes, recovery and resource, and what each tool says it does", () => {
    expect({
      provider: stock.manifest.provider,
      signIn: stock.manifest.signIn,
      update: stock.manifest.actions["stock.update"],
    }).toMatchObject({
      provider: "stock",
      signIn: { kind: "api_key", name: "Stock", header: "x-api-key" },
      update: {
        description: "Sets the stock of one product",
        readOnly: false,
        reach: "company",
        recovery: "find",
        resource: "sku",
        input: ["sku", "onHand"],
        routes: [
          { method: "GET", host, path: "/v1/stock/{sku}" },
          { method: "PUT", host, path: "/v1/stock/{sku}" },
        ],
      },
    });
  });

  it("is its provider's, its id unless it names one, and asks by class for nothing beyond its scopes", () => {
    const suite = defineConnector({
      id: "stock-suite",
      provider: "stock",
      name: "Stock",
      hosts: [host],
      auth: keyAuth,
      tools: { "stock.get": getStock },
    });
    expect([suite.manifest.provider, stock.manifest.provider]).toStrictEqual([
      "stock",
      "stock",
    ]);
    expect(() =>
      defineConnector({
        id: "stock",
        name: "Stock",
        hosts: [host],
        auth: auth.oauth2({
          authorizeUrl: "https://auth.stock.test/authorize",
          tokenUrl: "https://auth.stock.test/token",
          scopes: { "stock:read": "Read stock" },
          account: { url: `https://${host}/v1/account`, id: "/id" },
          rights: {
            signIn: [],
            classes: {
              "read-own": ["stock:read"],
              "change-own": ["stock:write"],
              "read-company": [],
              "change-company": [],
              "reach-others": [],
              "read-others": [],
            },
          },
        }),
        tools: { "stock.get": getStock },
      })
    ).toThrow("among its scopes");
  });

  it("serves its vendor's MCP server from its URL alone, with no hosts, sign-in or tools of its own", () => {
    const { manifest } = defineConnector({
      id: "tracker",
      name: "Tracker",
      mcp: { url: "https://mcp.tracker.test/mcp", registration: "dcr" },
    });
    expect(manifest).toStrictEqual({
      name: "tracker",
      title: "Tracker",
      provider: "tracker",
      mcp: { url: "https://mcp.tracker.test/mcp", registration: "dcr" },
      scopes: [],
      hosts: [],
      credentialHosts: [],
      actions: {},
    });
  });

  it("takes Grasp's own app at the vendor only with the vendor's sign-in pinned, a company's with it or without, and that sign-in with nothing else", () => {
    const url = "https://mcp.tracker.test/mcp";
    const oauth = {
      issuer: "https://auth.tracker.test",
      authorizationEndpoint: "https://auth.tracker.test/authorize",
      tokenEndpoint: "https://auth.tracker.test/token",
    };
    const pinMessage =
      'A server signed in to with Grasp\'s app (`registration: "grasp"`) names its vendor\'s sign-in (`oauth`), one with a company\'s (`"client"`) may, and no other does';
    const refused = (mcp: unknown): string[] =>
      mcpManifestSchema
        .safeParse(mcp)
        .error?.issues.map(({ message }) =>
          message === pinMessage ? "pin" : message
        ) ?? [];
    expect({
      pinned: refused({ url, registration: "grasp", oauth }),
      revocation: refused({
        url,
        registration: "grasp",
        oauth: {
          ...oauth,
          revocationEndpoint: "https://auth.tracker.test/revoke",
        },
      }),
      unpinned: refused({ url, registration: "grasp" }),
      dcr: refused({ url, registration: "dcr", oauth }),
      client: refused({ url, registration: "client", oauth }),
      clientUnpinned: refused({ url, registration: "client" }),
      header: refused({ url, registration: { header: "x-api-key" }, oauth }),
      plainHttp: refused({
        url,
        registration: "grasp",
        oauth: { ...oauth, tokenEndpoint: "http://auth.tracker.test/token" },
      }).length,
    }).toStrictEqual({
      pinned: [],
      revocation: [],
      unpinned: ["pin"],
      dcr: ["pin"],
      client: [],
      clientUnpinned: [],
      header: ["pin"],
      plainHttp: 1,
    });
  });

  it("takes a pinned sign-in's own codes for a grant that is gone only as plain codes", () => {
    const oauth = {
      issuer: "https://auth.tracker.test",
      authorizationEndpoint: "https://auth.tracker.test/authorize",
      tokenEndpoint: "https://auth.tracker.test/token",
    };
    const takes = (invalidGrantErrors: unknown): boolean =>
      mcpManifestSchema.safeParse({
        url: "https://mcp.tracker.test/mcp",
        registration: "grasp",
        oauth: { ...oauth, invalidGrantErrors },
      }).success;
    expect({
      codes: takes(["stale_refresh_token", "grant_expired_2"]),
      none: takes([]),
      empty: takes([""]),
      sentence: takes(["The refresh token is stale"]),
      tooLong: takes(["a".repeat(65)]),
      notAList: takes("stale_refresh_token"),
    }).toStrictEqual({
      codes: true,
      none: false,
      empty: false,
      sentence: false,
      tooLong: false,
      notAList: false,
    });
  });

  it("takes a pinned sign-in's own authorization parameters as a native sign-in's: none connect sets itself, in any case, each value a short printable one", () => {
    const oauth = {
      issuer: "https://auth.tracker.test",
      authorizationEndpoint: "https://auth.tracker.test/authorize",
      tokenEndpoint: "https://auth.tracker.test/token",
    };
    const takes = (authorizationParams: unknown): boolean =>
      mcpManifestSchema.safeParse({
        url: "https://mcp.tracker.test/mcp",
        registration: "grasp",
        oauth: { ...oauth, authorizationParams },
      }).success;
    // Every one connect writes in an authorization request, and those that
    // could carry or widen them past connect.
    const connects = [
      "response_type",
      "client_id",
      "redirect_uri",
      "scope",
      "state",
      "code_challenge",
      "code_challenge_method",
      "resource",
      "client_secret",
      "code_verifier",
      "nonce",
      "request",
      "request_uri",
      "response_mode",
      "authorization_details",
      "claims",
      "Redirect_URI",
      "STATE",
    ];
    expect({
      prompt: takes({ prompt: "select_account" }),
      two: takes({ prompt: "select_account consent", login: "octocat" }),
      none: takes({}),
      longest: takes({ prompt: "a".repeat(256) }),
      // Escaped where it is written: a value, never a second parameter.
      ampersand: takes({ prompt: "a&client_id=b" }),
      connects: connects.filter((name) => takes({ [name]: "x" })),
      empty: takes({ prompt: "" }),
      tooLong: takes({ prompt: "a".repeat(257) }),
      newline: takes({ prompt: "select_account\r\nx" }),
      nul: takes({ prompt: "a\u0000b" }),
      unicode: takes({ prompt: "sélect" }),
      edgeSpace: takes({ prompt: " select_account" }),
      notText: takes({ prompt: true }),
      notAName: takes({ "x-prompt": "a" }),
    }).toStrictEqual({
      prompt: true,
      two: true,
      none: true,
      longest: true,
      ampersand: true,
      connects: [],
      empty: false,
      tooLong: false,
      newline: false,
      nul: false,
      unicode: false,
      edgeSpace: false,
      notText: false,
      notAName: false,
    });
  });

  it("takes a pinned sign-in only as the URLs its vendor's metadata names, as written, on a DNS name", () => {
    const url = "https://mcp.tracker.test/mcp";
    const oauth = {
      issuer: "https://auth.tracker.test",
      authorizationEndpoint: "https://auth.tracker.test/authorize",
      tokenEndpoint: "https://auth.tracker.test/token",
      revocationEndpoint: "https://auth.tracker.test/revoke",
    };
    const takes = (pinned: Partial<typeof oauth>): boolean =>
      mcpManifestSchema.safeParse({
        url,
        registration: "grasp",
        oauth: { ...oauth, ...pinned },
      }).success;
    const endpoints = [
      "authorizationEndpoint",
      "tokenEndpoint",
      "revocationEndpoint",
    ] as const;
    const each = (value: string): boolean[] =>
      endpoints.map((name) => takes({ [name]: value }));
    expect({
      written: takes({}),
      issuerWithSlash: takes({ issuer: "https://auth.tracker.test/" }),
      issuerWithPath: takes({ issuer: "https://auth.tracker.test/oauth" }),
      issuerUserinfo: takes({ issuer: "https://me@auth.tracker.test" }),
      issuerPort: takes({ issuer: "https://auth.tracker.test:8443" }),
      issuerQuery: takes({ issuer: "https://auth.tracker.test/?a=1" }),
      issuerFragment: takes({ issuer: "https://auth.tracker.test/#a" }),
      issuerEmptyQuery: takes({ issuer: "https://auth.tracker.test/?" }),
      issuerEmptyFragment: takes({ issuer: "https://auth.tracker.test/#" }),
      issuerIp: takes({ issuer: "https://203.0.113.7" }),
      issuerBareName: takes({ issuer: "auth.tracker.test" }),
      userinfo: each("https://me:pw@auth.tracker.test/token"),
      port: each("https://auth.tracker.test:8443/token"),
      defaultPort: each("https://auth.tracker.test:443/token"),
      query: each("https://auth.tracker.test/token?a=1"),
      fragment: each("https://auth.tracker.test/token#a"),
      emptyQuery: each("https://auth.tracker.test/token?"),
      emptyFragment: each("https://auth.tracker.test/token#"),
      ipv4: each("https://203.0.113.7/token"),
      ipv6: each("https://[2001:db8::7]/token"),
      capitals: each("https://AUTH.tracker.test/token"),
    }).toStrictEqual({
      written: true,
      issuerWithSlash: true,
      issuerWithPath: true,
      issuerUserinfo: false,
      issuerPort: false,
      issuerQuery: false,
      issuerFragment: false,
      issuerEmptyQuery: false,
      issuerEmptyFragment: false,
      issuerIp: false,
      issuerBareName: false,
      userinfo: [false, false, false],
      port: [false, false, false],
      defaultPort: [false, false, false],
      query: [false, false, false],
      fragment: [false, false, false],
      emptyQuery: [false, false, false],
      emptyFragment: [false, false, false],
      ipv4: [false, false, false],
      ipv6: [false, false, false],
      capitals: [false, false, false],
    });
  });

  it("refuses, beside its vendor's MCP server, a name that isn't an app's, tools, hosts or scopes of its own, and a URL that isn't a server's", () => {
    const { manifest } = tracker("tracker");
    const withOwn = (own: Partial<typeof manifest>) =>
      connectorManifestSchema
        .safeParse({ ...manifest, ...own })
        .error?.issues.some(
          ({ message }) =>
            message ===
            "A connector serving an MCP server has no hosts, scopes, actions or events of its own"
        ) === true;
    expect(manifest.mcp?.registration).toStrictEqual({ header: "x-api-key" });
    expect(() => tracker("google-directory")).toThrow(
      "A reserved provider name"
    );
    expect(() => tracker("tracker", "http://mcp.tracker.test/mcp")).toThrow(
      "A server takes https"
    );
    expect(() =>
      tracker("tracker", "https://mcp.tracker.test/mcp?key=1")
    ).toThrow("Not a server URL");
    expect({
      tools: withOwn({ actions: stock.manifest.actions }),
      hosts: withOwn({ hosts: [host] }),
      scopes: withOwn({ scopes: ["read"] }),
    }).toStrictEqual({ tools: true, hosts: true, scopes: true });
  });

  it("uses the brand domain only for preparation, preserving the connection and its reach", async () => {
    const branded = defineConnector({
      ...stock.declaration,
      domain: "stock.com",
      catalog: {
        category: "CRM",
        tags: ["Order management"],
        products: ["Acme Stock"],
        region: "EU",
      },
    });
    expect(branded.manifest).toStrictEqual({
      ...stock.manifest,
      catalog: {
        group: "CRM",
        categories: ["Order management"],
        products: ["Acme Stock"],
        region: "EU",
      },
    });
    await expect(rpc(branded, declarationMethod, {})).resolves.toMatchObject({
      domain: "stock.com",
    });
  });

  it("refuses a URL, a private host or an address as the brand domain", () => {
    for (const domain of [
      "https://stock.com",
      "stock.com:443",
      "stock.com/path",
      "stock.internal",
      "127.0.0.1",
      "10.0.0.1.nip.io",
    ]) {
      expect(() => defineConnector({ ...stock.declaration, domain })).toThrow(
        "public domain"
      );
    }
  });

  it("refuses unexpected catalog fields even on a value supplied by reference", () => {
    const catalog = { category: "CRM" as const, typo: ["Inventory"] };
    expect(() => defineConnector({ ...stock.declaration, catalog })).toThrow(
      "category, tags, products and region"
    );
  });

  it("takes how the catalog shows a connector of the release, its own tools or its vendor's MCP server, and none for one made from a URL", () => {
    const catalog = { group: "CRM" as const, products: ["Stock"] };
    const madeFromUrl = `mcp_${"0".repeat(32)}`;
    const shown = { group: "CRM", categories: [], products: ["Stock"] };
    expect({
      own: connectorManifestSchema.parse({ ...stock.manifest, catalog })
        .catalog,
      mcp: defineConnector({
        id: "tracker",
        name: "Tracker",
        catalog: { category: "CRM", products: ["Stock"] },
        mcp: { url: "https://mcp.tracker.test/mcp", registration: "dcr" },
      }).manifest.catalog,
      madeFromUrl: connectorManifestSchema
        .safeParse({
          ...tracker("tracker").manifest,
          name: madeFromUrl,
          provider: madeFromUrl,
          catalog,
        })
        .error?.issues.map(({ message }) => message),
    }).toStrictEqual({
      own: shown,
      mcp: shown,
      madeFromUrl: [
        "A connector made from a URL has no catalog entry of its own",
      ],
    });
  });

  it("finds a connector serving an MCP server under another connector's provider, a suite's among them", () => {
    const { manifest } = tracker("tracker");
    const suite = { ...stock.manifest, name: "tracker-suite" };
    expect({
      apart: shadowingConnectors([manifest, stock.manifest]),
      shadowing: shadowingConnectors([
        manifest,
        { ...suite, provider: "tracker" },
      ]),
      // A suite's name is an app's, which the manifest alone takes: a
      // release holds no connector serving an MCP server under it beside
      // the suite's own.
      suiteNamed: shadowingConnectors([
        tracker("google").manifest,
        { ...suite, provider: "google" },
      ]),
    }).toStrictEqual({
      apart: [],
      shadowing: ["tracker"],
      suiteNamed: ["google"],
    });
  });

  it("fixes settings in its server's address in name order, of plain names and values alone, none that signing in or the transport uses, and none for one made from a URL", () => {
    const url = "https://mcp.tracker.test/mcp";
    const takes = (query: unknown): boolean =>
      mcpManifestSchema.safeParse({ url, query, registration: "dcr" }).success;
    const { manifest } = defineConnector({
      id: "tracker",
      name: "Tracker",
      mcp: {
        url,
        query: { read_only: "true", Mode: "tools", features: "docs,issues" },
        registration: "dcr",
      },
    });
    const madeFromUrl = `mcp_${"0".repeat(32)}`;
    const reserved = [
      "access_token",
      "Access_Token",
      "client_id",
      "code",
      "iss",
      "redirect_uri",
      "resource",
      "scope",
      "sessionId",
      "state",
    ];
    expect({
      address: manifest.mcp && mcpServerAddress(manifest.mcp),
      none: mcpServerAddress({ url }),
      plain: takes({ read_only: "true", features: "a,b", v: "1.2_x-y~z" }),
      empty: takes({}),
      emptyValue: takes({ read_only: "" }),
      twiceInAnyCase: takes({ read_only: "true", READ_ONLY: "false" }),
      ampersand: takes({ read_only: "true&read_only=false" }),
      equals: takes({ read_only: "a=b" }),
      fragment: takes({ read_only: "true#x" }),
      encoded: takes({ read_only: "%74rue" }),
      space: takes({ read_only: "tr ue" }),
      plus: takes({ read_only: "tr+ue" }),
      slash: takes({ mode: "../admin" }),
      question: takes({ mode: "a?b" }),
      at: takes({ mode: "me@host" }),
      notAscii: takes({ mode: "t\u043Eols" }),
      nameWithSpace: takes({ "read only": "true" }),
      nameFromDigit: takes({ "1mode": "a" }),
      nameBrackets: takes({ "features[]": "a" }),
      longestValue: takes({ mode: "a".repeat(256) }),
      longerValue: takes({ mode: "a".repeat(257) }),
      sixteen: takes(
        Object.fromEntries(
          Array.from({ length: 16 }, (_, at) => [`s${at}`, "1"])
        )
      ),
      seventeen: takes(
        Object.fromEntries(
          Array.from({ length: 17 }, (_, at) => [`s${at}`, "1"])
        )
      ),
      notText: takes({ read_only: true }),
      reserved: reserved.filter((name) => takes({ [name]: "x" })),
      madeFromUrl: connectorManifestSchema
        .safeParse({
          ...manifest,
          name: madeFromUrl,
          provider: madeFromUrl,
        })
        .error?.issues.map(({ message }) => message),
    }).toStrictEqual({
      address: `${url}?Mode=tools&features=docs,issues&read_only=true`,
      none: url,
      plain: true,
      empty: false,
      emptyValue: false,
      twiceInAnyCase: false,
      ampersand: false,
      equals: false,
      fragment: false,
      encoded: false,
      space: false,
      plus: false,
      slash: false,
      question: false,
      at: false,
      notAscii: false,
      nameWithSpace: false,
      nameFromDigit: false,
      nameBrackets: false,
      longestValue: true,
      longerValue: false,
      sixteen: true,
      seventeen: false,
      notText: false,
      reserved: [],
      madeFromUrl: [
        "A connector made from a URL fixes no settings in its server's address",
      ],
    });
  });

  it("counts Grasp's app's installations only for a server signed in to with it, on its issuer's host or a name under it, and never for one made from a URL", () => {
    const oauth = {
      issuer: "https://tracker.test/login",
      authorizationEndpoint: "https://tracker.test/login/authorize",
      tokenEndpoint: "https://tracker.test/login/token",
    };
    const server = {
      url: "https://mcp.tracker.test/mcp",
      registration: "grasp",
      oauth,
    };
    const counted = (installations: unknown, change: object = {}): boolean =>
      mcpManifestSchema.safeParse({ ...server, installations, ...change })
        .success;
    const { manifest } = defineConnector({
      id: "tracker",
      name: "Tracker",
      mcp: {
        ...server,
        registration: "grasp",
        installations: countedAt("https://api.tracker.test/user/installations"),
      },
    });
    const madeFromUrl = `mcp_${"0".repeat(32)}`;
    expect({
      underIssuer: counted(
        countedAt("https://api.tracker.test/user/installations")
      ),
      issuersHost: counted(countedAt("https://tracker.test/installations")),
      nested: counted(countedAt("https://tracker.test/x", "/data/count_1")),
      sibling: counted(countedAt("https://api.other.test/user/installations")),
      lookalike: counted(countedAt("https://eviltracker.test/installations")),
      suffixOnly: counted(countedAt("https://test/installations")),
      plainHttp: counted(countedAt("http://api.tracker.test/installations")),
      withQuery: counted(countedAt("https://api.tracker.test/i?per_page=1")),
      withPort: counted(
        countedAt("https://api.tracker.test:8443/installations")
      ),
      withCredentials: counted(countedAt("https://a:b@api.tracker.test/i")),
      escapedPointer: counted(countedAt("https://api.tracker.test/i", "/a~1b")),
      emptyPointer: counted(countedAt("https://api.tracker.test/i", "")),
      rootPointer: counted(countedAt("https://api.tracker.test/i", "/")),
      companyClient: counted(countedAt("https://api.tracker.test/i"), {
        registration: "client",
      }),
      registered: counted(countedAt("https://api.tracker.test/i"), {
        registration: "dcr",
        oauth: undefined,
      }),
      kept: manifest.mcp?.installations,
      madeFromUrl: connectorManifestSchema
        .safeParse({ ...manifest, name: madeFromUrl, provider: madeFromUrl })
        .error?.issues.some(
          ({ message }) =>
            message === "A connector made from a URL counts no installations"
        ),
    }).toStrictEqual({
      underIssuer: true,
      issuersHost: true,
      nested: true,
      sibling: false,
      lookalike: false,
      suffixOnly: false,
      plainHttp: false,
      withQuery: false,
      withPort: false,
      withCredentials: false,
      escapedPointer: false,
      emptyPointer: false,
      rootPointer: false,
      companyClient: false,
      registered: false,
      kept: countedAt("https://api.tracker.test/user/installations"),
      madeFromUrl: true,
    });
  });

  it("reads the accounts Grasp's app is installed on only by pointers and values of a bounded form, with two different values for each choice", () => {
    const server = {
      url: "https://mcp.tracker.test/mcp",
      registration: "grasp",
      oauth: {
        issuer: "https://tracker.test/login",
        authorizationEndpoint: "https://tracker.test/login/authorize",
        tokenEndpoint: "https://tracker.test/login/token",
      },
    };
    const accounts = {
      at: "/installations",
      name: "/account/login",
      kind: {
        at: "/account/type",
        organization: "Organization",
        personal: "User",
      },
      reach: { at: "/repository_selection", all: "all", selected: "selected" },
      suspended: "/suspended_at",
    };
    const listed = (change: object): boolean =>
      mcpManifestSchema.safeParse({
        ...server,
        installations: {
          ...countedAt("https://api.tracker.test/user/installations"),
          accounts: { ...accounts, ...change },
        },
      }).success;
    expect({
      whole: listed({}),
      nameAlone: mcpManifestSchema.safeParse({
        ...server,
        installations: {
          ...countedAt("https://api.tracker.test/user/installations"),
          accounts: { at: "/installations", name: "/account/login" },
        },
      }).success,
      noName: listed({ name: undefined }),
      escapedPointer: listed({ name: "/account~1login" }),
      rootPointer: listed({ at: "" }),
      deepPointer: listed({ name: "/a/b/c/d/e/f/g/h/i" }),
      longToken: listed({ name: `/${"a".repeat(65)}` }),
      sameKinds: listed({
        kind: { at: "/type", organization: "User", personal: "User" },
      }),
      sameReach: listed({
        reach: { at: "/selection", all: "all", selected: "all" },
      }),
      valueWithSpace: listed({
        kind: { at: "/type", organization: "An org", personal: "User" },
      }),
      longValue: listed({
        reach: { at: "/selection", all: "a".repeat(65), selected: "selected" },
      }),
      missingValue: listed({ kind: { at: "/type", organization: "Org" } }),
      unknownField: listed({ url: "https://elsewhere.test/x" }),
    }).toStrictEqual({
      whole: true,
      nameAlone: true,
      noName: false,
      escapedPointer: false,
      rootPointer: false,
      deepPointer: false,
      longToken: false,
      sameKinds: false,
      sameReach: false,
      valueWithSpace: false,
      longValue: false,
      missingValue: false,
      unknownField: false,
    });
  });

  it("fixes no setting that carries a credential or a session, and keeps the whole address within a URL's length", () => {
    const url = "https://mcp.tracker.test/mcp";
    const takes = (query: unknown): boolean => takenAt(url, query);
    // Within the length alone; with one setting, a character over it.
    const longUrl = `https://mcp.tracker.test/${"m".repeat(2048 - 25 - 3)}`;
    const reserved = [
      "api-key",
      "API_KEY",
      "apikey",
      "client_assertion",
      "client_assertion_type",
      "id_token",
      "key",
      "Mcp-Session-Id",
      "session-id",
    ];
    expect({
      reserved: reserved.filter((name) => takes({ [name]: "x" })),
      semicolon: takes({ mode: "a;b" }),
      longestName: takes({ [`n${"a".repeat(63)}`]: "1" }),
      longerName: takes({ [`n${"a".repeat(64)}`]: "1" }),
      longUrlAlone: takenAt(longUrl),
      longUrlWithSettings: takenAt(longUrl, { m: "1" }),
      atRoot: takenAt("https://mcp.tracker.test/", { mode: "tools" }),
      rootAddress: mcpServerAddress({
        url: "https://mcp.tracker.test/",
        query: { mode: "tools" },
      }),
      noneEmpty: mcpServerAddress({ url, query: {} }),
    }).toStrictEqual({
      reserved: [],
      semicolon: false,
      longestName: true,
      longerName: false,
      longUrlAlone: true,
      longUrlWithSettings: false,
      atRoot: true,
      rootAddress: "https://mcp.tracker.test/?mode=tools",
      noneEmpty: url,
    });
  });

  it("names the scopes its server's sign-in asks for as plain scope tokens, each once, only for a sign-in with OAuth, and none for one made from a URL", () => {
    const url = "https://mcp.tracker.test/mcp";
    const oauth = {
      issuer: "https://auth.tracker.test",
      authorizationEndpoint: "https://auth.tracker.test/authorize",
      tokenEndpoint: "https://auth.tracker.test/token",
    };
    const takes = (scopes: unknown, registration: unknown = "dcr"): boolean =>
      mcpManifestSchema.safeParse({
        url,
        registration,
        scopes,
        ...(registration === "grasp" && { oauth }),
      }).success;
    const { manifest } = defineConnector({
      id: "tracker",
      name: "Tracker",
      mcp: { url, registration: "dcr", scopes: ["issues:read", "docs:read"] },
    });
    const madeFromUrl = `mcp_${"0".repeat(32)}`;
    const keyed = () =>
      defineConnector({
        id: "tracker",
        name: "Tracker",
        mcp: {
          url,
          registration: { header: "X-Api-Key" },
          // @ts-expect-error A server taking a key in a header names no scopes.
          scopes: ["read"],
        },
      }).manifest;
    expect(keyed).toThrow(
      "Only a server signed in to with OAuth names the scopes its sign-in asks for"
    );
    expect({
      kept: manifest.mcp?.scopes,
      // RFC 6749 §3.3: %x21 / %x23-5B / %x5D-7E, its whole printable range.
      plain: takes(["read", "projects:read", "https://api.tracker.test/x"]),
      widest: takes(["!#$%&'()*+,-./09:;<=>?@AZ[]^_`az{|}~"]),
      dcr: takes(["read"], "dcr"),
      client: takes(["read"], "client"),
      grasp: takes(["read"], "grasp"),
      header: takes(["read"], { header: "X-Api-Key" }),
      empty: takes([]),
      emptyScope: takes([""]),
      twice: takes(["read", "read"]),
      twiceInOtherCase: takes(["read", "READ"]),
      space: takes(["read write"]),
      tab: takes(["read\twrite"]),
      quote: takes(['read"']),
      backslash: takes(["read\\"]),
      control: takes(["read\u0000"]),
      delete: takes(["read\u007F"]),
      notAscii: takes(["r\u0435ad"]),
      notText: takes([1]),
      notAList: takes("read"),
      sixtyFour: takes(Array.from({ length: 64 }, (_, at) => `s${at}`)),
      sixtyFive: takes(Array.from({ length: 65 }, (_, at) => `s${at}`)),
      madeFromUrl: connectorManifestSchema
        .safeParse({ ...manifest, name: madeFromUrl, provider: madeFromUrl })
        .error?.issues.map(({ message }) => message),
    }).toStrictEqual({
      kept: ["issues:read", "docs:read"],
      plain: true,
      widest: true,
      dcr: true,
      client: true,
      grasp: true,
      header: false,
      empty: false,
      emptyScope: false,
      twice: false,
      twiceInOtherCase: true,
      space: false,
      tab: false,
      quote: false,
      backslash: false,
      control: false,
      delete: false,
      notAscii: false,
      notText: false,
      notAList: false,
      sixtyFour: true,
      sixtyFive: false,
      madeFromUrl: [
        "A connector made from a URL names no scopes for its sign-in",
      ],
    });
  });

  it("finds connectors serving one MCP server, its path with a trailing slash or not", () => {
    const { manifest } = tracker("tracker");
    const again = tracker("tracker-again", "https://mcp.tracker.test/mcp/");
    const elsewhere = tracker(
      "tracker-elsewhere",
      "https://mcp.tracker.test/v2"
    );
    expect({
      apart: sharedMcpServers([manifest, elsewhere.manifest, stock.manifest]),
      shared: sharedMcpServers([manifest, elsewhere.manifest, again.manifest]),
    }).toStrictEqual({ apart: [], shared: [["tracker", "tracker-again"]] });
  });
});

const after = async (read: Response) => {
  vendorAnswers(read, Response.json({ sku: "a", onHand: 1 }));
  const result = await call(
    "stock.throwAfterWrite",
    { sku: "a" },
    { [effectKeyMetaKey]: key }
  );
  return [result._meta, result.content];
};

const updateStock = async () =>
  await call(
    "stock.update",
    { sku: "a", onHand: 2 },
    { [effectKeyMetaKey]: key }
  );

describe("a call of a tool", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    asked.length = 0;
  });

  it("sends its declared route, each path parameter one encoded segment, and answers the vendor's data", async () => {
    vendorAnswers(Response.json({ sku: "a b", onHand: 3 }));
    const result = await call("stock.get", { sku: "a b" });
    expect({ asked, result: result.structuredContent }).toStrictEqual({
      asked: [
        { method: "GET", url: `https://${host}/v1/stock/a%20b`, body: "" },
      ],
      result: { sku: "a b", onHand: 3 },
    });
  });

  it("refuses a path parameter that would be no segment of its own as the egress does, sending nothing", async () => {
    vendorAnswers(Response.json({ sku: "a", onHand: 1 }));
    const values = [
      "..",
      ".",
      "",
      "a1/..",
      "urn:li:1",
      "50%",
      "a;b",
      "$batch",
      "Batch",
      "a\uD800",
    ];
    const results = await Promise.all(
      values.map(
        async (sku) =>
          await call(
            "stock.update",
            { sku, onHand: 1 },
            { [effectKeyMetaKey]: key }
          )
      )
    );
    expect({
      refusals: results.map(({ isError, structuredContent, _meta }) => ({
        isError,
        structuredContent,
        _meta,
      })),
      asked,
    }).toMatchObject({
      refusals: values.map(() => ({
        isError: true,
        structuredContent: { error: { code: "egress_refused" } },
        _meta: undefined,
      })),
      asked: [],
    });
  });

  it("leaves out the fields a vendor's answer has beyond what the request reads", async () => {
    vendorAnswers(
      Response.json({ sku: "a", onHand: 3, warehouse: { id: "w1" } }),
      Response.json({
        data: [{ sku: "a", onHand: 1, added: "2026-11-25" }],
        next_cursor: null,
        total: 1,
      }),
      Response.json({ sku: "a", onHand: 2, updatedBy: "someone" })
    );
    const read = await call("stock.get", { sku: "a" });
    const list = await call("stock.list", {});
    const write = await call(
      "stock.update",
      { sku: "a", onHand: 2 },
      { [effectKeyMetaKey]: key }
    );
    expect([
      read.structuredContent,
      list.structuredContent,
      write.structuredContent,
    ]).toStrictEqual([
      { sku: "a", onHand: 3 },
      { items: [{ sku: "a", onHand: 1 }], next: null },
      { sku: "a", onHand: 2 },
    ]);
  });

  it("pages as items and next, leaving out the query parameters it isn't given", async () => {
    vendorAnswers(
      Response.json({ data: [{ sku: "a", onHand: 1 }], next_cursor: "c2" })
    );
    const result = await call("stock.list", { location: "amsterdam" });
    expect({
      url: asked[0]?.url,
      result: result.structuredContent,
    }).toStrictEqual({
      url: `https://${host}/v1/stock?location=amsterdam`,
      result: { items: [{ sku: "a", onHand: 1 }], next: "c2" },
    });
  });

  it("refuses an argument it doesn't declare, sending nothing", async () => {
    vendorAnswers(Response.json({ sku: "a", onHand: 1 }));
    const result = await call("stock.get", { sku: "a", admin: true });
    expect({ isError: result.isError, asked }).toStrictEqual({
      isError: true,
      asked: [],
    });
  });

  it("fails closed on a vendor's answer that isn't what it declares", async () => {
    vendorAnswers(Response.json({ sku: "a", onHand: "lots" }));
    const read = await call("stock.get", { sku: "a" });
    vendorAnswers(Response.json({ sku: "a", onHand: "lots" }));
    const write = await call(
      "stock.update",
      { sku: "a", onHand: 2 },
      {
        [effectKeyMetaKey]: key,
      }
    );
    expect({
      read: [read.isError, read.structuredContent, read._meta],
      write: [write.isError, write._meta],
    }).toStrictEqual({
      read: [
        true,
        {
          error: {
            code: "failed",
            message: "Stock's answer isn't what the connector expects",
          },
        },
        undefined,
      ],
      write: [true, { [outcomeUnknownMetaKey]: true }],
    });
  });

  it("refuses a read whose answer is more than a check reads as too large, so the caller asks for less", async () => {
    // Three steps an item: past the check's million.
    vendorAnswers(
      Response.json({
        data: Array.from({ length: 340_000 }, () => ({ sku: "a", onHand: 1 })),
        next_cursor: null,
      })
    );
    const read = await call("stock.list", {});
    expect([read.isError, read.structuredContent]).toStrictEqual([
      true,
      {
        error: {
          code: "too_large",
          message: "Stock's answer is too large to read: ask for less",
        },
      },
    ]);
  });

  it("refuses a read whose answer connect's egress cut off as too large, so the caller asks for less", async () => {
    // The egress errors the body once it is past what connect reads.
    vendorAnswers(
      new Response(
        new ReadableStream({
          pull: (controller) => {
            controller.error(new Error(egressTooLargeMessage));
          },
        })
      )
    );
    const read = await call("stock.list", {});
    expect([read.isError, read.structuredContent]).toStrictEqual([
      true,
      {
        error: {
          code: "too_large",
          message: "Stock's answer is too large to read: ask for less",
        },
      },
    ]);
  });

  it("refuses a route its tool doesn't declare, before it is sent", async () => {
    vendorAnswers(Response.json({ sku: "a", onHand: 1 }));
    const result = await call("stock.stray", { sku: "a" });
    expect({ isError: result.isError, asked }).toStrictEqual({
      isError: true,
      asked: [],
    });
  });

  it("sends nothing after its one write, and leaves that write's outcome unknown", async () => {
    vendorAnswers(
      Response.json({ sku: "a", onHand: 1 }),
      Response.json({ sku: "a", onHand: 1 })
    );
    const result = await call(
      "stock.writeThenRead",
      { sku: "a" },
      {
        [effectKeyMetaKey]: key,
      }
    );
    expect({
      sent: asked.map(({ method }) => method),
      isError: result.isError,
      meta: result._meta,
    }).toStrictEqual({
      sent: ["PUT"],
      isError: true,
      meta: { [outcomeUnknownMetaKey]: true },
    });
  });

  it("sends no write while a read is still out, and says nothing was done", async () => {
    vendorAnswers(Response.json({ sku: "a", onHand: 1 }));
    const result = await call(
      "stock.writeDuringRead",
      { sku: "a" },
      { [effectKeyMetaKey]: key }
    );
    expect({
      sent: asked.map(({ method }) => method),
      isError: result.isError,
      meta: result._meta,
    }).toStrictEqual({
      sent: ["GET"],
      isError: true,
      meta: { [notPerformedMetaKey]: true },
    });
  });

  it("answers a write's text where the vendor answers with text", async () => {
    vendorAnswers(new Response("Zeroed", { status: 200 }));
    const result = await call(
      "stock.zero",
      { sku: "a" },
      { [effectKeyMetaKey]: key }
    );
    expect(result.structuredContent).toStrictEqual({ answer: "Zeroed" });
  });

  it("leaves the outcome unknown once its write went out, whatever it throws after", async () => {
    const unknown = [
      { [outcomeUnknownMetaKey]: true },
      [{ type: "text", text: "The action's outcome is unknown" }],
    ];
    expect([
      await after(new Response(null, { status: 429 })),
      await after(new Response(null, { status: 404 })),
    ]).toStrictEqual([unknown, unknown]);
    expect(asked.map(({ method }) => method)).toStrictEqual([
      "GET",
      "PUT",
      "GET",
      "PUT",
    ]);
  });

  it("leaves the outcome unknown for a request refused while its write is out", async () => {
    vendorAnswers(Response.json({ sku: "a", onHand: 1 }));
    const result = await call(
      "stock.readDuringWrite",
      { sku: "a" },
      { [effectKeyMetaKey]: key }
    );
    expect({
      sent: asked.map(({ method }) => method),
      meta: result._meta,
    }).toStrictEqual({
      sent: ["PUT"],
      meta: { [outcomeUnknownMetaKey]: true },
    });
  });

  it("says a rate-limited write did nothing, and a refused one failed", async () => {
    vendorAnswers(
      new Response(null, { status: 429 }),
      new Response(null, { status: 400 })
    );
    const throttled = await updateStock();
    const refused = await updateStock();
    expect([
      [throttled.isError, throttled._meta],
      [refused.isError, refused._meta],
    ]).toStrictEqual([
      [true, { [notPerformedMetaKey]: true }],
      [true, undefined],
    ]);
  });

  it("looks a write's effect up by GET when connect asks it to find it", async () => {
    vendorAnswers(Response.json({ sku: "a", onHand: 2 }));
    const result = await call(
      "stock.update",
      { sku: "a", onHand: 2 },
      {
        [effectKeyMetaKey]: key,
        [findMetaKey]: true,
      }
    );
    expect({
      sent: asked.map(({ method }) => method),
      result: result.structuredContent,
    }).toStrictEqual({ sent: ["GET"], result: { sku: "a", onHand: 2 } });
  });

  it("lets a lookup send none of its tool's writes", async () => {
    vendorAnswers(Response.json({ sku: "a", onHand: 1 }));
    const result = await call(
      "stock.findByWriting",
      { sku: "a" },
      { [effectKeyMetaKey]: key, [findMetaKey]: true }
    );
    expect({ isError: result.isError, asked }).toStrictEqual({
      isError: true,
      asked: [],
    });
  });

  it("lists its tools with their schemas and hints, as MCP describes them", async () => {
    const { tools } = await rpc(stock, "tools/list", {});
    expect(tools).toContainEqual(
      expect.objectContaining({
        name: "stock.update",
        inputSchema: {
          type: "object",
          properties: { sku: { type: "string" }, onHand: { type: "integer" } },
          required: ["sku", "onHand"],
          additionalProperties: false,
        },
        annotations: {
          readOnlyHint: false,
          destructiveHint: true,
          openWorldHint: true,
        },
      })
    );
  });
});

/** A mail tool: one mailbox's messages, by count. */
const countMail = tool({
  description: "Counts the messages in a mailbox",
  readOnly: true,
  reach: "own",
  mail: true,
  resource: "mailbox",
  routes: [`GET ${host}/v1/mailboxes/{mailbox}/messages`],
  args: { mailbox: v.string().segment() },
  returns: v.object({ count: v.number() }),
  handler: async () => await Promise.resolve({ count: 0 }),
});

/** The tools of a connector that reaches a mailbox. */
const mailTools = { "messages.count": countMail };

/**
 * A connector on `hosts` with `tools`, a mail tool unless it says, whose
 * sign-in, its token going to `credential`, reads the account's addresses
 * at `route`.
 */
const reading = (
  route: `GET ${string}`,
  hosts = [host],
  credential = [host],
  tools: Readonly<Record<string, ConnectorTool>> = mailTools
) =>
  defineConnector({
    id: "stock",
    name: "Stock",
    hosts,
    auth: auth.oauth2({
      hosts: credential,
      authorizeUrl: "https://auth.stock.test/authorize",
      tokenUrl: "https://auth.stock.test/token",
      scopes: { "stock:read": "Read stock" },
      account: { url: `https://${host}/v1/account`, id: "/id" },
      addresses: {
        routes: [route],
        handler: async (api) => {
          const { primary, aliases } = await api.get("/v1/account/mail", {
            returns: v.object({
              primary: v.string(),
              aliases: v.array(v.string()),
            }),
          });
          return { receives: [primary], sends: [primary, ...aliases] };
        },
      },
    }),
    tools,
  });

/** What `connector` answers when asked for the account's addresses. */
const addressesFrom = async (connector: Connector): Promise<unknown> => {
  const response = await connector.fetch(
    new Request("https://connector.internal/mcp", {
      method: "POST",
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: accountAddressesMethod,
        params: {},
      }),
    })
  );
  return await response.json();
};

describe("a sign-in's reader of the account's addresses", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    asked.length = 0;
  });

  it("reads only through the egress of this sign-in", async () => {
    vendorAnswers();
    const primary = "ada@stock.test";
    const answer = await throughEgress(
      reading("GET /v1/account/mail"),
      mcpRequest(accountAddressesMethod, {}),
      Response.json({ primary, aliases: [] })
    );
    expect(answer).toMatchObject({
      sent: [`GET https://${host}/v1/account/mail`],
      message: { result: { receives: [primary], sends: [primary] } },
    });
    expect(asked).toStrictEqual([]);
  });

  it("reads the addresses with the reads it declares, which its manifest names", async () => {
    const connector = reading("GET /v1/account/mail");
    vendorAnswers(
      Response.json({
        primary: "ada@stock.test",
        aliases: ["sales@stock.test"],
      })
    );
    expect({
      manifest: connector.manifest.addresses,
      answer: await addressesFrom(connector),
      asked: asked.map(({ method, url }) => `${method} ${url}`),
    }).toStrictEqual({
      manifest: {
        routes: [{ method: "GET", host, path: "/v1/account/mail" }],
      },
      answer: {
        jsonrpc: "2.0",
        id: 1,
        result: {
          receives: ["ada@stock.test"],
          sends: ["ada@stock.test", "sales@stock.test"],
        },
      },
      asked: [`GET https://${host}/v1/account/mail`],
    });
  });

  it("says a read that failed failed, and never what the vendor answered", async () => {
    vendorAnswers(
      Response.json({ error: { code: "ada@stock.test" } }, { status: 403 })
    );
    const answer = JSON.stringify(
      await addressesFrom(reading("GET /v1/account/mail"))
    );
    expect({
      failed: answer.includes("couldn't be read"),
      told: answer.includes("ada@stock.test"),
    }).toStrictEqual({ failed: true, told: false });
  });

  it("reads only on the hosts the credential goes to, only beside a mail tool, and nowhere for a connector without a reader", async () => {
    const other = "files.stock.test";
    expect(() =>
      reading(`GET ${other}/v1/account/mail`, [host, other], [host])
    ).toThrow("on hosts the credential goes to");
    // Its addresses count as a mailbox's: only a connector reaching one.
    expect(() =>
      reading("GET /v1/account/mail", [host], [host], {
        "stock.get": getStock,
      })
    ).toThrow(
      "Only a connector with a mail tool reads the account's addresses"
    );
    await expect(addressesFrom(stock)).resolves.toMatchObject({
      error: { message: "No reader of addresses" },
    });
  });
});

const mcpAnswer = async (body: unknown): Promise<unknown> => {
  const response = await stock.fetch(
    new Request("https://connector.internal/mcp", {
      method: "POST",
      body: JSON.stringify(body),
    })
  );
  return await response.json();
};

describe("its MCP server", () => {
  it("refuses what isn't a JSON-RPC request, or a call of one of its tools", async () => {
    const requests = [
      [],
      { jsonrpc: "1.0", id: 1, method: "ping" },
      { jsonrpc: "2.0", id: null, method: "ping" },
      { jsonrpc: "2.0", id: 1, method: 1 },
      { jsonrpc: "2.0", id: 1, method: "ping", params: [] },
    ];
    await expect(Promise.all(requests.map(mcpAnswer))).resolves.toStrictEqual(
      requests.map(() => ({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32_600, message: "Not a JSON-RPC request" },
      }))
    );
    const calls = [
      { name: "stock.nothing" },
      { name: "stock.get", arguments: null },
      { name: "stock.get", arguments: [] },
      { name: "stock.get", arguments: { sku: "a" }, _meta: "find" },
    ];
    await expect(
      Promise.all(
        calls.map(
          async (params) =>
            await mcpAnswer({
              jsonrpc: "2.0",
              id: 7,
              method: "tools/call",
              params,
            })
        )
      )
    ).resolves.toStrictEqual(
      calls.map(() => ({
        jsonrpc: "2.0",
        id: 7,
        error: { code: -32_602, message: "No such tool" },
      }))
    );
  });
});

// Notes: tools that answer items and files, take files, and report what
// they changed, as the old connector kit's tools could.

const Note = v.object({ id: v.string(), text: v.string() });

const FileAnswer = v.object({
  name: v.string(),
  contentType: v.string(),
  encoding: v.enum(["text", "base64"]),
  content: v.string(),
});

const Sheet = v.object({ sheetId: v.string(), title: v.string() });

const notesTools = {
  "sheets.get": tool({
    description: "Gets one sheet",
    readOnly: true,
    reach: "own",
    idField: "sheetId",
    routes: ["GET /v1/sheets/{sheetId}"],
    args: { sheetId: v.string() },
    returns: Sheet,
    handler: async ({ api }, { sheetId }) =>
      await api.get("/v1/sheets/{sheetId}", {
        path: { sheetId },
        returns: Sheet,
      }),
  }),
  "notes.list": tool({
    description: "Lists notes",
    readOnly: true,
    reach: "own",
    routes: ["GET /v1/notes"],
    args: {},
    returns: page(Note),
    handler: async ({ api }, _args) =>
      await api.get("/v1/notes", { returns: page(Note) }),
  }),
  "notes.get": tool({
    description: "Gets one note",
    readOnly: true,
    reach: "own",
    answersItem: true,
    routes: ["GET /v1/notes/{id}"],
    args: { id: v.string() },
    returns: v.object({ id: v.string().optional(), text: v.string() }),
    handler: async ({ api }, { id }) =>
      await api.get("/v1/notes/{id}", {
        path: { id },
        returns: v.object({ id: v.string().optional(), text: v.string() }),
      }),
  }),
  "notes.read": tool({
    description: "Reads a note's file",
    readOnly: true,
    reach: "own",
    answersFile: true,
    routes: ["GET /v1/notes/{id}/file"],
    redirects: { "GET /v1/notes/{id}/file": ["*.files.notes.test"] },
    args: { id: v.string(), as: v.enum(["text", "base64"]) },
    returns: FileAnswer,
    handler: async ({ api }, { id, as }) => ({
      name: "note.bin",
      contentType: "application/octet-stream",
      ...contentAs(
        await api.get("/v1/notes/{id}/file", { path: { id }, as: "bytes" }),
        as
      ),
    }),
  }),
  "notes.send": tool({
    description: "Sends a note with files",
    readOnly: false,
    reach: "others",
    takesFiles: true,
    describe: {
      title: "Send a note",
      fields: [
        { label: "Text", arg: "text" },
        { label: "Files", arg: "attachments" },
      ],
    },
    routes: ["POST /v1/notes"],
    args: { text: v.string(), attachments },
    returns: v.object({
      id: v.string(),
      files: v.array(v.object({ name: v.string(), bytes: v.number() })),
      stamp: v.string().nullable(),
      confirmed: v.boolean(),
    }),
    handler: async ({ api, call: toolCall }, { text, attachments: named }) => {
      const files = attachedFiles(named, toolCall);
      const { id } = await api.post("/v1/notes", {
        body: { text, files: files.map(({ name }) => name) },
        returns: v.object({ id: v.string() }),
      });
      return {
        id,
        files: files.map(({ name, bytes }) => ({
          name,
          bytes: bytes.byteLength,
        })),
        stamp: toolCall.stamp,
        confirmed: toolCall.confirmed,
      };
    },
  }),
  "notes.edit": tool({
    description: "Changes a note's text, reporting the change some times",
    readOnly: false,
    reach: "own",
    routes: ["PUT /v1/notes/{id}"],
    args: {
      id: v.string(),
      text: v.string(),
      times: v.number().integer(),
    },
    returns: Note,
    handler: async ({ api, call: toolCall }, { id, text, times }) => {
      const note = await api.put("/v1/notes/{id}", {
        path: { id },
        body: { text },
        returns: Note,
      });
      for (let time = 0; time < times; time += 1) {
        toolCall.changed({ before: { text: "old" }, after: { text } });
      }
      return note;
    },
  }),
};

const notes = defineConnector({
  id: "notes",
  name: "Notes",
  hosts: [host],
  auth: keyAuth,
  tools: notesTools,
});

const callNotes = async (
  name: string,
  args: Record<string, unknown>,
  meta: Record<string, unknown> = {}
) => await rpc(notes, "tools/call", { name, arguments: args, _meta: meta });

/** The requests the vendor saw, answering each with `answer`'s next. */
const vendorSees = (answer: () => Response): Request[] => {
  const seen: Request[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    seen.push(new Request(input, init));
    return await Promise.resolve(answer());
  });
  return seen;
};

const hexOf = async (bytes: Uint8Array): Promise<string> =>
  [
    ...new Uint8Array(
      await crypto.subtle.digest("SHA-256", new Uint8Array(bytes))
    ),
  ]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");

const base64Of = (bytes: Uint8Array): string =>
  btoa(String.fromCodePoint(...bytes));

/** A declaration as plain JavaScript could make it, past its types. */
const pastTypes = (
  base: Parameters<typeof tool>[0],
  extra: Record<string, unknown>
): ReturnType<typeof tool> => {
  const declaration = { ...base };
  for (const [name, value] of Object.entries(extra)) {
    Reflect.set(declaration, name, value);
  }
  return tool(declaration);
};

const withNotes = (each: ReturnType<typeof tool>) => () =>
  defineConnector({
    id: "notes",
    name: "Notes",
    hosts: [host],
    auth: keyAuth,
    tools: { "notes.one": each },
  });

describe("what a tool declares of items, files and confirmation", () => {
  const aRead = {
    description: "Reads",
    readOnly: true,
    reach: "own",
    routes: ["GET /v1/notes/{id}"],
    args: { id: v.string(), as: v.enum(["text", "base64"]), attachments },
    returns: v.object({ id: v.string() }).extend(FileAnswer.shape),
    handler: async () =>
      await Promise.resolve({
        id: "n1",
        name: "a",
        contentType: "text/plain",
        encoding: "text" as const,
        content: "",
      }),
  } as const;

  const aWrite = {
    ...aRead,
    readOnly: false,
    routes: ["GET /v1/notes/{id}", "PUT /v1/notes/{id}"],
  } as const;

  it("says in its manifest which tool is paid: its own where it says so, and its vendor's server's, every one or all but those named as free", () => {
    const own = defineConnector({
      id: "people",
      name: "People",
      hosts: [host],
      auth: auth.apiKey({
        header: "x-api-key",
        account: { url: `https://${host}/me`, id: "/id" },
      }),
      tools: Object.fromEntries(
        (["matches.list", "people.list"] as const).map((name) => [
          name,
          tool({
            description: "Lists people",
            readOnly: true,
            reach: "company",
            routes: ["GET /people"],
            args: {},
            returns: page(v.object({ id: v.string() })),
            ...(name === "matches.list" ? { paid: true as const } : {}),
            handler: async () =>
              await Promise.resolve({ items: [], next: null }),
          }),
        ])
      ),
    }).manifest;
    expect({
      own: [isPaid(own, "matches.list"), isPaid(own, "people.list")],
      // A name nothing declares, a built-in object's among them, is none.
      undeclared: [isPaid(own, "toString"), isPaid(served(), "find_phone")],
      every: isPaid(served(true), "added_later"),
      // Only the free ones are named: one the vendor adds or renames is paid.
      allBut: ["list_campaigns", "find_phone", "all_campaigns"].map((name) =>
        isPaid(served({ except: ["list_campaigns"] }), name)
      ),
    }).toStrictEqual({
      own: [true, false],
      undeclared: [false, false],
      every: true,
      allBut: [false, true, true],
    });
    expect(() => served({ except: [] })).toThrow(
      "expected array to have >=1 items"
    );
    expect(() =>
      served({ except: ["list_campaigns", "list_campaigns"] })
    ).toThrow("A tool that costs nothing is named once");
  });

  it("makes the manifest's card, items, files and redirects", () => {
    const { actions } = notes.manifest;
    expect({
      send: actions["notes.send"],
      get: actions["notes.get"]?.answersItem,
      read: [actions["notes.read"]?.answersFile, actions["notes.read"]?.routes],
    }).toMatchObject({
      send: {
        takesFiles: true,
        describe: {
          title: "Send a note",
          fields: [
            { label: "Text", input: "text" },
            { label: "Files", input: "attachments" },
          ],
        },
        contract: {
          input: {
            properties: {
              attachments: {
                type: "array",
                items: { properties: { file: { type: "string" } } },
              },
            },
          },
        },
      },
      get: true,
      read: [
        true,
        [
          {
            method: "GET",
            host,
            path: "/v1/notes/{id}/file",
            redirects: ["*.files.notes.test"],
          },
        ],
      ],
    });
  });

  const naming = (fields: readonly { label: string; arg: string }[]) =>
    withNotes(pastTypes(aWrite, { describe: { title: "Change", fields } }));

  it("refuses a card that names an arg it doesn't have, or one twice", () => {
    expect(naming([{ label: "Note", arg: "id" }])).not.toThrow();
    expect(naming([{ label: "Who", arg: "owner" }])).toThrow(
      "describes only its own input properties"
    );
    expect(
      naming([
        { label: "Note", arg: "id" },
        { label: "Again", arg: "id" },
      ])
    ).toThrow("describes only its own input properties");
  });

  it("makes the manifest's card show what a call makes, where its args hold each value, and refuses a place its args hold no text at", () => {
    const shows = {
      kind: "email",
      to: ["message", "toRecipients", "emailAddress", "address"],
      // Lists of lists, read item by item.
      cc: ["message", "ccGroups"],
      // A text that may be null: a branch of the union is one.
      subject: ["message", "subject"],
      body: ["message", "body", "content"],
    } as const;
    const send = {
      description: "Sends a message",
      readOnly: false,
      reach: "others",
      routes: ["POST /v1/messages"],
      args: {
        message: v.object({
          subject: v.string().nullable(),
          ccGroups: v.array(v.array(v.string())).optional(),
          // Texts fixed by the tool: a literal, one of several, or of a set.
          label: v.literal("Follow up"),
          tone: v.union(v.literal("plain"), v.literal("formal")),
          priority: v.literal(1),
          body: v.object({
            content: v.string(),
            contentType: v.enum(["text", "html"]),
          }),
          toRecipients: v.array(
            v.object({ emailAddress: v.object({ address: v.string() }) })
          ),
        }),
        saveToSent: v.boolean().optional(),
      },
      returns: v.object({ id: v.string() }),
      handler: async () => await Promise.resolve({ id: "m1" }),
    } as const;
    const card = {
      title: "Send an email",
      fields: [{ label: "Message", arg: "message" }],
    } as const;
    const showing = (subject: readonly string[]) =>
      withNotes(
        pastTypes(send, {
          describe: { ...card, shows: { ...shows, subject } },
        })
      );
    expect(
      withNotes(tool({ ...send, describe: { ...card, shows } }))().manifest
        .actions["notes.one"]?.describe
    ).toStrictEqual({
      title: "Send an email",
      fields: [{ label: "Message", input: "message" }],
      shows,
    });
    for (const subject of [
      ["message", "label"],
      ["message", "tone"],
      ["message", "body", "contentType"],
    ]) {
      expect(showing(subject)).not.toThrow();
    }
    for (const subject of [
      ["message", "cc"],
      ["message", "body"],
      ["message", "toRecipients", "emailAddress"],
      ["message", "priority"],
      ["saveToSent"],
      ["subject"],
    ]) {
      expect(showing(subject)).toThrow("shows only texts its own input holds");
    }
    // A record names no keys of its own: no text is known to be at one.
    const { manifest } = withNotes(
      tool({ ...send, describe: { ...card, shows } })
    )();
    const action = manifest.actions["notes.one"];
    const withInput = (message: unknown) => ({
      ...manifest,
      actions: {
        "notes.one": {
          ...action,
          contract: {
            output: action?.contract.output,
            input: {
              type: "object",
              properties: { message },
              additionalProperties: false,
            },
          },
        },
      },
    });
    const text = { type: "string" };
    const record = { type: "object", additionalProperties: text };
    expect(
      [
        withInput({
          type: "object",
          properties: {
            subject: text,
            body: { type: "object", properties: { content: text } },
            toRecipients: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  emailAddress: {
                    type: "object",
                    properties: { address: text },
                  },
                },
              },
            },
            ccGroups: { type: "array", items: { type: "array", items: text } },
          },
        }),
        withInput(record),
      ].map((each) => connectorManifestSchema.safeParse(each).error?.message)
    ).toStrictEqual([
      undefined,
      expect.stringContaining("shows only texts its own input holds"),
    ]);
  });

  it("takes provenance only from a string field its answer has", () => {
    expect(withNotes(pastTypes(aRead, { idField: "name" }))).not.toThrow();
    expect(withNotes(pastTypes(aRead, { idField: "sheetId" }))).toThrow(
      "its idField is a string field of its answer"
    );
    expect(
      withNotes(
        pastTypes(
          { ...aRead, returns: v.object({ id: v.number() }) },
          { idField: "id" }
        )
      )
    ).toThrow("its idField is a string field of its answer");
  });

  it("lets only a read answer an item or a file, and only a write take files", () => {
    expect(withNotes(pastTypes(aWrite, { answersItem: true }))).toThrow(
      "Only a read-only action answers an item"
    );
    expect(withNotes(pastTypes(aWrite, { answersFile: true }))).toThrow(
      "Only a read-only action answers a file"
    );
    expect(withNotes(pastTypes(aRead, { takesFiles: true }))).toThrow(
      "Only a write takes files"
    );
    expect(withNotes(pastTypes(aWrite, { takesFiles: true }))).not.toThrow();
  });

  it("refuses a write that takes files without exactly the SDK's attachments", () => {
    const own = {
      ...aWrite,
      args: { id: v.string(), attachments: v.array(Note).optional() },
    };
    const none = { ...aWrite, args: { id: v.string() } };
    expect(withNotes(pastTypes(own, { takesFiles: true }))).toThrow(
      "takes files has the SDK's `attachments`"
    );
    expect(withNotes(pastTypes(none, { takesFiles: true }))).toThrow(
      "takes files has the SDK's `attachments`"
    );
  });

  it("refuses a read that answers a file without the shape contentAs makes", () => {
    const textOnly = {
      ...aRead,
      args: { id: v.string(), as: v.enum(["text"]) },
    };
    const noContent = { ...aRead, returns: v.object({ id: v.string() }) };
    expect(withNotes(pastTypes(aRead, { answersFile: true }))).not.toThrow();
    expect(withNotes(pastTypes(textOnly, { answersFile: true }))).toThrow(
      "answers a file takes `as`"
    );
    expect(withNotes(pastTypes(noContent, { answersFile: true }))).toThrow(
      "answers a file takes `as`"
    );
  });

  it("follows redirects only from its own GET routes, to redirect hosts", () => {
    expect(() =>
      pastTypes(aWrite, {
        redirects: { "GET /v1/elsewhere": ["*.files.notes.test"] },
      })
    ).toThrow("redirects are for its own GET routes");
    expect(() =>
      pastTypes(aWrite, {
        redirects: { "PUT /v1/notes/{id}": ["*.files.notes.test"] },
      })
    ).toThrow("redirects are for its own GET routes");
    expect(
      withNotes(
        pastTypes(aWrite, {
          redirects: { "GET /v1/notes/{id}": ["files.notes.test"] },
        })
      )
    ).toThrow("Not a redirect host");
  });
});

describe("a call of a tool that answers items and files", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("names what it read: each item's id, else the answer's own, else none", async () => {
    const answers = [
      {
        items: [
          { id: "n1", text: "a" },
          { id: "n2", text: "b" },
        ],
        next: null,
      },
      { id: "n3", text: "c" },
      { sheetId: "s1", title: "Invoices" },
      { sku: "a", onHand: 1 },
    ];
    vendorSees(() => Response.json(answers.shift()));
    const list = await callNotes("notes.list", {});
    const item = await callNotes("notes.get", { id: "n3" });
    const sheet = await callNotes("sheets.get", { sheetId: "s1" });
    const stockRead = await call("stock.get", { sku: "a" });
    expect([
      list._meta,
      item._meta,
      sheet._meta,
      stockRead._meta,
    ]).toStrictEqual([
      { [provenanceMetaKey]: ["n1", "n2"] },
      { [provenanceMetaKey]: ["n3"] },
      { [provenanceMetaKey]: ["s1"] },
      { [provenanceMetaKey]: [] },
    ]);
  });

  it("names a numeric id by its text, and nothing that isn't a finite number or a string", async () => {
    const Deal = v.object({ id: v.number(), title: v.string() });
    const deals = defineConnector({
      id: "deals",
      name: "Deals",
      hosts: [host],
      auth: keyAuth,
      tools: {
        "deals.list": tool({
          description: "Lists deals",
          readOnly: true,
          reach: "company",
          routes: ["GET /v1/deals"],
          args: {},
          returns: page(Deal),
          handler: async ({ api }, _args) =>
            await api.get("/v1/deals", { returns: page(Deal) }),
        }),
        "deals.get": tool({
          description: "Gets one deal",
          readOnly: true,
          reach: "company",
          answersItem: true,
          routes: ["GET /v1/deals/{id}"],
          args: { id: v.string() },
          returns: Deal,
          handler: async ({ api }, { id }) =>
            await api.get("/v1/deals/{id}", { path: { id }, returns: Deal }),
        }),
        "deals.find": tool({
          description: "Finds a deal by its title",
          readOnly: true,
          reach: "company",
          routes: ["GET /v1/deals/find"],
          args: {},
          returns: v.object({ id: v.boolean(), title: v.string() }),
          handler: async ({ api }, _args) =>
            await api.get("/v1/deals/find", {
              returns: v.object({ id: v.boolean(), title: v.string() }),
            }),
        }),
      },
    });
    const callDeals = async (name: string, args: Record<string, unknown>) =>
      await rpc(deals, "tools/call", { name, arguments: args, _meta: {} });
    const answers = [
      {
        items: [
          { id: 7, title: "a" },
          { id: 1.5, title: "b" },
        ],
        next: null,
      },
      { id: 42, title: "c" },
      { id: true, title: "d" },
    ];
    vendorSees(() => Response.json(answers.shift()));
    const list = await callDeals("deals.list", {});
    const item = await callDeals("deals.get", { id: "42" });
    const found = await callDeals("deals.find", {});
    expect([list._meta, item._meta, found._meta]).toStrictEqual([
      { [provenanceMetaKey]: ["7", "1.5"] },
      { [provenanceMetaKey]: ["42"] },
      { [provenanceMetaKey]: [] },
    ]);
  });

  it("fails a read that answers an item without naming exactly one", async () => {
    vendorSees(() => Response.json({ text: "no id" }));
    const unnamed = await callNotes("notes.get", { id: "n1" });
    vi.restoreAllMocks();
    vendorSees(() => Response.json({ id: "", text: "empty id" }));
    const empty = await callNotes("notes.get", { id: "n1" });
    expect([
      [unnamed.isError, unnamed._meta],
      [empty.isError, empty._meta],
    ]).toStrictEqual([
      [true, undefined],
      [true, undefined],
    ]);
  });

  it("answers a file's exact bytes as base64 or text, from a bytes answer", async () => {
    const bytes = new Uint8Array([0, 255, 128, 10]);
    vendorSees(() => new Response(bytes));
    const base64 = await callNotes("notes.read", { id: "n1", as: "base64" });
    const text = await callNotes("notes.read", { id: "n1", as: "text" });
    expect([base64.structuredContent, text.structuredContent]).toStrictEqual([
      {
        name: "note.bin",
        contentType: "application/octet-stream",
        encoding: "base64",
        content: base64Of(bytes),
      },
      {
        error: {
          code: "not_text",
          message: "This isn't text: read it as base64",
        },
      },
    ]);
  });
});

const entryOf = async (name: string, bytes: Uint8Array) => ({
  name,
  type: "text/plain",
  size: bytes.byteLength,
  sha256: await hexOf(bytes),
});

const sendWithFiles = async (
  named: unknown[],
  sent?: Record<string, string>,
  meta: Record<string, unknown> = {}
) =>
  await callNotes(
    "notes.send",
    { text: "hi", attachments: named },
    {
      [effectKeyMetaKey]: key,
      ...(sent === undefined ? {} : { [attachmentsMetaKey]: sent }),
      ...meta,
    }
  );

describe("a call of a write that takes files", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const one = new TextEncoder().encode("one");
  const two = new TextEncoder().encode("two!");

  it("gives the handler each file with its checked bytes, the stamp, and whether its person confirmed it", async () => {
    const seen = vendorSees(() => Response.json({ id: "n1" }));
    const stamp = "b".repeat(32);
    const result = await sendWithFiles(
      [await entryOf("one.txt", one), await entryOf("two.txt", two)],
      {
        [await hexOf(one)]: base64Of(one),
        [await hexOf(two)]: base64Of(two),
      },
      { [stampMetaKey]: stamp, [confirmedMetaKey]: true }
    );
    expect({
      body: await seen[0]?.text(),
      result: result.structuredContent,
      provenance: result._meta,
    }).toStrictEqual({
      body: JSON.stringify({ text: "hi", files: ["one.txt", "two.txt"] }),
      result: {
        id: "n1",
        files: [
          { name: "one.txt", bytes: 3 },
          { name: "two.txt", bytes: 4 },
        ],
        stamp,
        confirmed: true,
      },
      provenance: { [provenanceMetaKey]: [] },
    });
  });

  it("refuses files that aren't exactly those its digests name, sending nothing", async () => {
    const seen = vendorSees(() => Response.json({ id: "n1" }));
    const entry = await entryOf("one.txt", one);
    const twoHex = await hexOf(two);
    const results = await Promise.all([
      sendWithFiles([entry], {}),
      sendWithFiles([entry]),
      sendWithFiles([entry], {
        [entry.sha256]: base64Of(one),
        [twoHex]: base64Of(two),
      }),
      sendWithFiles([entry], { [entry.sha256]: base64Of(two) }),
      sendWithFiles([{ ...entry, size: 4 }], { [entry.sha256]: base64Of(one) }),
      sendWithFiles([], { [entry.sha256]: base64Of(one) }),
    ]);
    expect({
      results: results.map(({ isError, content }) => [isError, content]),
      seen: seen.length,
    }).toStrictEqual({
      results: results.map(() => [
        true,
        [
          {
            type: "text",
            text: "Invalid input: the attached files don't match",
          },
        ],
      ]),
      seen: 0,
    });
  });

  it("refuses files sent to a tool that takes none", async () => {
    const seen = vendorSees(() => Response.json({ id: "n1", text: "x" }));
    const result = await callNotes(
      "notes.edit",
      { id: "n1", text: "x", times: 0 },
      { [effectKeyMetaKey]: key, [attachmentsMetaKey]: {} }
    );
    expect([result.isError, result.content, seen.length]).toStrictEqual([
      true,
      [{ type: "text", text: "Invalid input: this tool takes no files" }],
      0,
    ]);
  });
});

const edit = async (text: string, times: number) =>
  await callNotes(
    "notes.edit",
    { id: "n1", text, times },
    { [effectKeyMetaKey]: key }
  );

describe("a call of a write that reports its change", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("passes the change it reports on, for the audit", async () => {
    vendorSees(() => Response.json({ id: "n1", text: "new" }));
    const result = await edit("new", 1);
    expect(result._meta).toStrictEqual({
      [provenanceMetaKey]: [],
      [changeMetaKey]: { before: { text: "old" }, after: { text: "new" } },
    });
  });

  it("leaves the outcome unknown for a change reported twice or past the limit, once its write went out", async () => {
    const seen = vendorSees(() => Response.json({ id: "n1", text: "x" }));
    const twice = await edit("x", 2);
    const large = await edit("x".repeat(maxChangeBytes), 1);
    expect({
      results: [
        [twice.isError, twice._meta],
        [large.isError, large._meta],
      ],
      sent: seen.map(({ method }) => method),
    }).toStrictEqual({
      results: [
        [true, { [outcomeUnknownMetaKey]: true }],
        [true, { [outcomeUnknownMetaKey]: true }],
      ],
      sent: ["PUT", "PUT"],
    });
  });
});

/** A write whose one request is `request`, and what the vendor saw. */
const sending = async (request: ApiRequest<undefined> & { as?: undefined }) => {
  const seen = vendorSees(() => Response.json({}));
  const connector = defineConnector({
    id: "files",
    name: "Files",
    hosts: [host],
    auth: keyAuth,
    tools: {
      "files.put": tool({
        description: "Puts a file",
        readOnly: false,
        reach: "own",
        routes: ["PUT /v1/files/{id}"],
        args: {},
        returns: v.object({}),
        handler: async ({ api }, _args) => {
          await api.put("/v1/files/{id}", { ...request, path: { id: "f1" } });
          return {};
        },
      }),
    },
  });
  const result = await rpc(connector, "tools/call", {
    name: "files.put",
    arguments: {},
    _meta: { [effectKeyMetaKey]: key },
  });
  return { result, seen };
};

const refusedBeforeSending = async (
  request: ApiRequest<undefined> & { as?: undefined }
) => {
  const { result, seen } = await sending(request);
  return [result.isError, result._meta, seen.length];
};

describe("what a request sends", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const refusal = [true, { [notPerformedMetaKey]: true }, 0];

  it("adds its headers", async () => {
    const { seen } = await sending({
      headers: { "if-match": 'W/"etag 1"', prefer: "return=minimal" },
      body: { a: 1 },
    });
    const [request] = seen;
    expect([
      request?.headers.get("if-match"),
      request?.headers.get("prefer"),
      request?.headers.get("content-type"),
    ]).toStrictEqual(['W/"etag 1"', "return=minimal", "application/json"]);
  });

  it("refuses a header the egress or the body sets, or one that isn't a lowercase token with a visible value", async () => {
    const names = [
      "authorization",
      "proxy-authorization",
      "cookie",
      "host",
      "connection",
      "content-length",
      "content-type",
      "transfer-encoding",
      "te",
      "upgrade",
      "forwarded",
      "x-forwarded-for",
      "x-forwarded-host",
      "x-http-method-override",
      "x-original-url",
      "x-rewrite-url",
      "x-method-override",
      "keep-alive",
      "trailer",
      "grasp-egress",
      "If-Match",
      "if match",
      "",
    ];
    const values = ["a\r\nx-evil: 1", "a\nb", "tab\there", "é"];
    const refusals = await Promise.all([
      ...names.map(
        async (name) => await refusedBeforeSending({ headers: { [name]: "1" } })
      ),
      ...values.map(
        async (value) =>
          await refusedBeforeSending({ headers: { "if-match": value } })
      ),
    ]);
    expect(refusals).toStrictEqual([...names, ...values].map(() => refusal));
  });

  it("sends a string or bytes body as it is, under its media type", async () => {
    const bytes = new Uint8Array([0, 255, 1]);
    const html = await sending({
      body: "<p>hi</p>",
      contentType: 'text/html; charset="utf-8"',
    });
    const binary = await sending({
      body: bytes,
      contentType: "application/octet-stream",
    });
    const json = await sending({ body: "plain" });
    expect([
      html.seen[0]?.headers.get("content-type"),
      await html.seen[0]?.text(),
      binary.seen[0]?.headers.get("content-type"),
      new Uint8Array((await binary.seen[0]?.arrayBuffer()) ?? []),
      await json.seen[0]?.text(),
    ]).toStrictEqual([
      'text/html; charset="utf-8"',
      "<p>hi</p>",
      "application/octet-stream",
      bytes,
      '"plain"',
    ]);
  });

  it("refuses bytes without a media type, a media type without a string or bytes body, and one that isn't a media type", async () => {
    const malformed = [
      "text",
      "text/",
      "/html",
      "text/html; charset",
      'text/html; charset="utf-8',
      "text /html",
      "text/html\r\nx-evil: 1",
      "text/html; charset=a b",
    ];
    const refusals = await Promise.all([
      refusedBeforeSending({ body: new Uint8Array([1]) }),
      refusedBeforeSending({ contentType: "text/plain" }),
      refusedBeforeSending({ body: { a: 1 }, contentType: "text/plain" }),
      ...malformed.map(
        async (contentType) =>
          await refusedBeforeSending({ body: "x", contentType })
      ),
    ]);
    expect(refusals).toStrictEqual([1, 2, 3, ...malformed].map(() => refusal));
  });

  it("refuses an answer read as bytes that also names returns", async () => {
    const request = {};
    Reflect.set(request, "as", "bytes");
    Reflect.set(request, "returns", v.object({}));
    await expect(refusedBeforeSending(request)).resolves.toStrictEqual(refusal);
  });
});
