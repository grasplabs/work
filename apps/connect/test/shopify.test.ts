import { egressHeader, egressKind } from "@grasp-os/runtime/connector";
import { connectErrors } from "@grasp-os/shared/connect";
import type { ConnectionPerson } from "@grasp-os/shared/connect";
import { env, exports } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import shopifyConnector from "../../../packages/connectors/shopify/src/index.ts";
import { nativeConnector } from "../src/bundled-connectors.ts";
import { connectionTokens } from "../src/db/schema.ts";
import { maxEgressResponseBytes } from "../src/egress.ts";
import type { EgressProps } from "../src/egress.ts";
import { connectorCredentialFor } from "../src/tokens.ts";
import { auditEvents, classesNow, outcome, someone } from "./connect.ts";
import { fakeInternet, json } from "./internet.ts";
import { fakeProviders } from "./oauth-provider.ts";
import { callTool, outputOf, retryable, toolError } from "./tool-calls.ts";
import type { Input } from "./tool-calls.ts";

// The Shopify connector (packages/connectors/shopify) through connect, with
// Shopify faked where connect's requests leave it. How it can fail, or be
// made to:
//
// SH1  A shop's address that is not a Shopify shop's: the app's secret, or
//      a shop's token, sent to someone else's server.
// SH2  The secret or a token in an error, the audit log or the logs, and
//      so a customer's details.
// SH3  A token that lapsed, or that Shopify stopped taking: a call that
//      fails, or is never answered again.
// SH4  A secret Shopify refuses: a connection that looks connected.
// SH5  A rate limit not waited out, so Shopify keeps refusing the shop.
// SH6  Paging: a list that never ends, one that stops early, or a link to
//      the next page that leads a token elsewhere.
// SH7  Something changed in the shop: any request but a GET.
//      A request with an id that names something else, or nothing.
// SH8  More of the shop given than was asked for: what opens an order or
//      signs a customer in without a password.

const template = "{shop}.myshopify.com";
const shop = "acme-store.myshopify.com";
const api = "/admin/api/2026-10";
const tokenPath = "/admin/oauth/access_token";
const clientSecret = "shpss_a-secret&x=1";

/** Shopify, as each test sets it up. */
interface Shopify {
  /** Every token it gave, and those it takes now. */
  tokens: string[];
  taken: Set<string>;
  /** How it answers a sign-in, or a read, instead. */
  login?: () => Response;
  answer?: (url: URL) => Response;
}

/** A Shopify that knows nothing yet, for each test in the file. */
const fakeShopify = (): Shopify => {
  const state: Shopify = { tokens: [], taken: new Set() };
  beforeEach(() => {
    state.tokens = [];
    state.taken = new Set();
    delete state.login;
    delete state.answer;
  });
  return state;
};
const shopify = fakeShopify();

const order = {
  id: 450_789_469,
  name: "#1001",
  total_price: "409.94",
  customer: { id: 207_119_551, email: "ada@example.com", state: "enabled" },
  line_items: [{ id: 1, title: "Bike", price: "199.00", grams: 200 }],
  token: "opens-the-order",
  order_status_url: "https://acme-store.myshopify.com/1/orders/opens/it",
};
const product = { id: 11, title: "Bike", body_html: "<p>Fast</p>" };
const variant = { id: 21, product_id: 11, price: "199.00", sku: "BIKE" };
const customer = {
  id: 207_119_551,
  email: "ada@example.com",
  multipass_identifier: "signs-in",
};

/** Each path's answer: a list's records, or the one record. */
const records: Record<string, Record<string, unknown>> = {
  "/orders.json": { orders: [order] },
  "/orders/450789469.json": { order },
  "/products.json": { products: [product] },
  "/products/11.json": { product },
  "/products/11/variants.json": { variants: [variant] },
  "/variants/21.json": { variant },
  "/customers.json": { customers: [customer] },
  "/customers/207119551.json": { customer },
  "/customers/search.json": { customers: [customer] },
  "/shop.json": { shop: { id: 1, name: "Acme", source: "unread" } },
};

/** A list's answer: its first page names a second, which is the last. */
const answerTo = (url: URL): Response => {
  const body = records[url.pathname.slice(api.length)];
  if (body === undefined) {
    return json({ errors: "Not Found" }, 404);
  }
  const to = (info: string) =>
    `<https://${shop}${url.pathname}?limit=1&page_info=${info}>`;
  return Response.json(body, {
    headers: {
      link: url.searchParams.has("page_info")
        ? `${to("first")}; rel="previous"`
        : `${to("second")}; rel="next"`,
    },
  });
};

fakeProviders();
const internet = fakeInternet((request, url) => {
  if (url.hostname !== shop) {
    return new Response("Taken");
  }
  if (url.pathname === tokenPath) {
    const refusal = shopify.login?.();
    if (refusal !== undefined) {
      return refusal;
    }
    const token = `shpat_${crypto.randomUUID()}`;
    shopify.tokens.push(token);
    shopify.taken.add(token);
    return json({
      access_token: token,
      scope: "read_orders,read_products,read_customers",
      expires_in: 86_399,
    });
  }
  if (!shopify.taken.has(request.headers.get("x-shopify-access-token") ?? "")) {
    return json({ errors: "[API] Invalid API key or access token" }, 401);
  }
  return (shopify.answer ?? answerTo)(url);
});
const audit = auditEvents();

/** Connects the shop at `at` for the company, as an app of its own. */
const connect = async (
  at: string = shop,
  person: ConnectionPerson = someone("admin"),
  clientId = `client-${crypto.randomUUID()}`
) => {
  const { connectionId } = await exports.default.connectWithKey({
    classes: classesNow.classes,
    person,
    provider: "shopify",
    scope: "shared",
    fields: { clientId, clientSecret },
    hosts: { [template]: at },
  });
  return { id: connectionId, person };
};

type Connected = Awaited<ReturnType<typeof connect>>;

/** What left connect, each as its method and address. */
const requests = () =>
  internet.sent.map(({ method, host, path }) => `${method} ${host}${path}`);

/** Moves the connection's login and its token's expiry, as time would. */
const turnClock = async (
  { id }: Connected,
  change: { accessExpiresAt?: Date; updatedAt?: Date }
): Promise<void> => {
  await drizzle(env.DB)
    .update(connectionTokens)
    .set(change)
    .where(eq(connectionTokens.connectionId, id));
};

/** Every list, with a filter of its own, and where it reads. */
const lists: [string, Input, string, unknown][] = [
  [
    "orders.list",
    { status: "any", created_at_min: "2026-01-01T00:00:00Z" },
    "/orders.json",
    {
      id: 450_789_469,
      name: "#1001",
      total_price: "409.94",
      customer: { id: 207_119_551, email: "ada@example.com" },
      line_items: [{ id: 1, title: "Bike", price: "199.00" }],
    },
  ],
  [
    "products.list",
    { product_type: "Bikes" },
    "/products.json",
    { id: 11, title: "Bike" },
  ],
  [
    "products.variants.list",
    { product_id: 11 },
    "/products/11/variants.json",
    variant,
  ],
  [
    "customers.list",
    { ids: "207119551" },
    "/customers.json",
    { id: 207_119_551, email: "ada@example.com" },
  ],
  [
    "customers.search.list",
    { query: "email:ada@example.com" },
    "/customers/search.json",
    { id: 207_119_551, email: "ada@example.com" },
  ],
];

describe("signing in to a shop", () => {
  it("trades the app's ID and secret for a token at the shop's own address, and reads with it", async () => {
    const connection = await connect(shop, someone("admin"), "an-app");
    const answer = await outputOf(callTool(connection, "shop.show", {}));
    const [login, read] = internet.sent;

    expect(answer).toStrictEqual({ id: 1, name: "Acme" });
    expect(requests()).toStrictEqual([
      `POST ${shop}${tokenPath}`,
      `GET ${shop}${api}/shop.json`,
    ]);
    expect(Object.fromEntries(new URLSearchParams(login?.body))).toStrictEqual({
      grant_type: "client_credentials",
      client_id: "an-app",
      client_secret: clientSecret,
    });
    expect(read?.headers).toMatchObject({
      "x-shopify-access-token": shopify.tokens[0],
    });
  });

  it("SH1: sends nothing to an address that isn't one shop's under myshopify.com", async () => {
    const ends = await Promise.all(
      [
        "evil.test",
        "myshopify.com",
        "acme.myshopify.com.evil.test",
        "evilmyshopify.com",
        "a.b.myshopify.com",
        "acme.myshopify.com/@evil.test",
        "https://acme.myshopify.com",
        "acme.myshopify.com:8443",
        "{shop}.myshopify.com",
      ].map(async (address) => await outcome(connect(address)))
    );

    expect(ends).not.toContain("ok");
    expect(internet.sent).toStrictEqual([]);
  });

  it("SH4: connects nothing with a secret Shopify refuses, and stops a connection whose secret it no longer takes", async () => {
    const connection = await connect();
    shopify.login = () => json({ error: "invalid_client" }, 400);
    const refused = await outcome(connect());
    await turnClock(connection, { accessExpiresAt: new Date(0) });
    const ends = [
      await outcome(callTool(connection, "shop.show", {})),
      await outcome(callTool(connection, "shop.show", {})),
    ];

    expect(refused).toBe("connection.provider_refused");
    expect(ends).toStrictEqual([
      "connect.connection_inactive",
      "connect.connection_inactive",
    ]);
    // One login each: a refused secret is never sent again and again.
    expect(requests()).toStrictEqual(
      Array.from({ length: 3 }, () => `POST ${shop}${tokenPath}`)
    );
  });

  it("SH3: takes a new token once the one it has lapsed, and once Shopify stops taking it, and still answers the call", async () => {
    const connection = await connect();
    await turnClock(connection, { accessExpiresAt: new Date(0) });
    const lapsed = await outcome(callTool(connection, "orders.list", {}));
    await turnClock(connection, { updatedAt: new Date(0) });
    shopify.taken.clear();
    const revoked = await outcome(callTool(connection, "orders.list", {}));

    expect([lapsed, revoked]).toStrictEqual(["ok", "ok"]);
    expect(requests()).toStrictEqual([
      `POST ${shop}${tokenPath}`,
      `POST ${shop}${tokenPath}`,
      `GET ${shop}${api}/orders.json`,
      `GET ${shop}${api}/orders.json`,
      `POST ${shop}${tokenPath}`,
      `GET ${shop}${api}/orders.json`,
    ]);
    expect(new Set(shopify.tokens).size).toBe(3);
  });

  it("SH2: writes neither the secret, a token nor a customer's details to the logs, the audit log or an error", async () => {
    const logged: string[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        logged.push(JSON.stringify(args));
      });
    }
    const connection = await connect();
    await callTool(connection, "customers.search.list", {
      query: "email:ada@example.com",
    });
    shopify.answer = () =>
      json({ errors: `${shopify.tokens.join(",")} ada@example.com` }, 403);
    const errors = [
      await toolError(callTool(connection, "customers.list", {})),
      await toolError(
        callTool(connection, "customers.get", { customer_id: 207_119_551 })
      ),
    ];
    shopify.login = () => json({ error: clientSecret }, 401);
    await turnClock(connection, { accessExpiresAt: new Date(0) });
    await outcome(callTool(connection, "customers.list", {}));
    const written = JSON.stringify([await audit.events(), errors, logged]);

    expect(logged).not.toHaveLength(0);
    expect(errors).toMatchObject([
      { error: { code: "access_denied" } },
      { error: { code: "access_denied" } },
    ]);
    expect(
      [clientSecret, ...shopify.tokens, "ada@example.com"].filter((secret) =>
        written.includes(secret)
      )
    ).toStrictEqual([]);
  });
});

describe("the shop's lists", () => {
  it.each(lists)(
    "SH6, SH8: %s reads a page and the one after it, with its filters on the first alone, and only the fields it declares",
    async (action, input, path, item) => {
      const connection = await connect();
      internet.sent.length = 0;
      const first = await outputOf(
        callTool(connection, action, { ...input, limit: 1 })
      );
      const second = await outputOf(
        callTool(connection, action, {
          ...input,
          limit: 1,
          page_info: "second",
        })
      );
      const { product_id: _path, ...filters } = input;

      expect([first, second]).toStrictEqual([
        { items: [item], next: "second" },
        { items: [item], next: null },
      ]);
      expect(
        internet.sent.map(({ path: sent }) => {
          const url = new URL(sent, `https://${shop}`);
          return [url.pathname, Object.fromEntries(url.searchParams)];
        })
      ).toStrictEqual([
        [`${api}${path}`, { ...filters, limit: "1" }],
        [`${api}${path}`, { page_info: "second", limit: "1" }],
      ]);
    }
  );

  it("SH6: asks once a call, however often the shop names a next page, and never at the address it names", async () => {
    const connection = await connect();
    internet.sent.length = 0;
    shopify.answer = () =>
      Response.json(records["/orders.json"], {
        headers: {
          link: '<https://evil.test/orders.json?page_info=again>; rel="next"',
        },
      });
    const first = await outputOf(callTool(connection, "orders.list", {}));
    const second = await outputOf(
      callTool(connection, "orders.list", { page_info: "again" })
    );

    expect([first, second]).toMatchObject([
      { next: "again" },
      { next: "again" },
    ]);
    expect(requests()).toStrictEqual([
      `GET ${shop}${api}/orders.json`,
      `GET ${shop}${api}/orders.json?page_info=again`,
    ]);
  });

  it.each([
    ["<https://a.test/?page_info=n>; rel=next", "n"],
    [
      '<https://a.test/?page_info=n>; title="a, b; rel=x"; REL="last next"',
      "n",
    ],
    [
      '<https://a.test/?page_info=p>; rel="previous", <https://a.test/?page_info=n&limit=2>; rel="next"',
      "n",
    ],
    ['<https://a.test/?page_info=p>; rel="previous"', null],
    ['<https://a.test/?page_info=p>; title="rel=next"', null],
    ["", null],
  ])("SH6: reads the next page from the link header %s", async (link, next) => {
    const connection = await connect();
    shopify.answer = () => Response.json({ orders: [] }, { headers: { link } });

    await expect(
      outputOf(callTool(connection, "orders.list", {}))
    ).resolves.toStrictEqual({ items: [], next });
  });

  it("fails rather than end early where Shopify's answer isn't a page it can read", async () => {
    const connection = await connect();
    const ends = [];
    for (const answer of [
      () => json({ errors: "none" }),
      // A list where one thing belongs.
      () => json({ orders: [{ ...order, shipping_address: [] }] }),
      () => new Response("<html>"),
      () =>
        Response.json(
          { orders: [] },
          { headers: { link: "<https://a.test/>; rel=next" } }
        ),
    ]) {
      shopify.answer = answer;
      // oxlint-disable-next-line no-await-in-loop -- one answer after another
      ends.push(await toolError(callTool(connection, "orders.list", {})));
    }

    expect(ends).toMatchObject(
      Array.from({ length: 4 }, () => ({ error: { code: "failed" } }))
    );
  });
});

describe("one record of the shop", () => {
  it.each([
    ["orders.get", { order_id: 450_789_469 }, lists[0]?.[3]],
    ["products.get", { product_id: 11 }, product],
    ["variants.get", { variant_id: 21 }, variant],
    ["customers.get", { customer_id: 207_119_551 }, lists[3]?.[3]],
  ])(
    "SH8: %s reads it by its id, and only the fields it declares",
    async (action, input, record) => {
      const connection = await connect();

      await expect(
        outputOf(callTool(connection, action, input))
      ).resolves.toStrictEqual(record);
    }
  );
});

/** All that a call's failure tells its caller: its tool's error, or connect's. */
const endOf = async (promise: Promise<unknown>): Promise<unknown> => {
  try {
    return await toolError(promise);
  } catch (error) {
    const details: unknown =
      error instanceof Error ? Reflect.get(error, "details") : undefined;
    return { code: connectErrors.codeOf(error) ?? String(error), details };
  }
};

/** A tool's own error of `code`, and connect's of a call that did nothing. */
const failed = (code: string) => ({ error: { code } });
const unavailable = (retryAfterSeconds?: number) => ({
  code: "connect.server_unavailable",
  ...(retryAfterSeconds === undefined
    ? {}
    : { details: { retryAfterSeconds } }),
});

/** What the connector's own code answers a call of its tool `name`, as text. */
const answerOf = async (name: string, input: Input) => {
  const response = await shopifyConnector.fetch(
    new Request("https://connector.invalid/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: input },
      }),
    })
  );
  return await response.text();
};

const refusal = (status: number, wait?: string) => (): Response =>
  Response.json(
    { errors: "No" },
    { status, headers: wait === undefined ? {} : { "retry-after": wait } }
  );

describe("what Shopify, or connect's egress, refuses", () => {
  // A list is read with `fetch` and one record with `ctx.api`, whose errors
  // are the platform's: each answer here must read the same from both.
  it.each([
    ["a 402", refusal(402), failed("failed")],
    ["a 403", refusal(403), failed("access_denied")],
    ["a 403 that names a wait", refusal(403, "25"), unavailable(25)],
    ["a 404", refusal(404), failed("not_found")],
    ["a 410", refusal(410), failed("gone")],
    ["a 422", refusal(422), failed("invalid")],
    ["a 429 with a wait", refusal(429, "40"), unavailable(40)],
    ["a 429 with a blank wait", refusal(429, ""), unavailable(60)],
    [
      "a 429 with a wait no one can read",
      refusal(429, "soon"),
      unavailable(60),
    ],
    ["a 500", refusal(500), failed("failed")],
    ["a 503", refusal(503), unavailable()],
    ["a 503 with a wait", refusal(503, "20"), unavailable(20)],
    ["a 503 with a wait no one can read", refusal(503, "soon"), unavailable()],
    [
      "a redirect, which the egress refuses",
      () => Response.redirect("https://evil.test/orders.json", 302),
      failed("egress_failed"),
    ],
    [
      "no answer at all",
      (): Response => {
        throw new TypeError("Network connection lost.");
      },
      failed("egress_failed"),
    ],
    [
      "an answer past what the egress reads",
      () => new Response(new Uint8Array(maxEgressResponseBytes + 1)),
      failed("too_large"),
    ],
  ])(
    "%s reads the same from a list as from one record",
    async (_what, answer, expected) => {
      const [forList, forOne] = [await connect(), await connect()];
      shopify.answer = answer;
      const list = await endOf(callTool(forList, "orders.list", {}));
      const one = await endOf(callTool(forOne, "orders.get", { order_id: 1 }));

      expect(list).toMatchObject(expected);
      expect(list).toStrictEqual(one);
      expect(requests()).not.toContain("GET evil.test/orders.json");
    }
  );

  it("doesn't call an answer that broke off too large, from a list as from one record", async () => {
    const connection = await connect();
    shopify.answer = () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start: (controller) => {
            controller.enqueue(new TextEncoder().encode('{"orders":['));
            controller.error(new TypeError("Network connection lost."));
          },
        })
      );
    const ends = [
      await endOf(callTool(connection, "orders.list", {})),
      await endOf(callTool(connection, "orders.get", { order_id: 1 })),
    ];

    expect(ends[0]).toStrictEqual(ends[1]);
    expect(JSON.stringify(ends)).not.toContain("didn't fail");
    expect(JSON.stringify(ends)).not.toContain("too_large");
  });

  it.each(Object.values(egressKind))(
    "says connect's egress, not Shopify, gave the answer it marks %s, from a list as from one record",
    async (kind) => {
      // The connector's own code, as the egress lets no test make it refuse
      // a request a tool's routes allow.
      vi.mocked(globalThis.fetch).mockImplementation(
        async () =>
          await Promise.resolve(
            new Response(null, {
              status: 403,
              headers: { [egressHeader]: kind },
            })
          )
      );
      const list = await answerOf("orders.list", {});

      expect(list).toContain(`egress_${kind}`);
      expect(list).toBe(await answerOf("orders.get", { order_id: 1 }));
    }
  );

  it.each([
    ["orders.list", {}],
    ["orders.get", { order_id: 1 }],
  ])(
    "SH5: %s waits out a rate limit for as long as Shopify says, and so does every call after it",
    async (action, input) => {
      const connection = await connect();
      internet.sent.length = 0;
      shopify.answer = () =>
        Response.json(
          { errors: "Exceeded 2 calls per second for api client." },
          { status: 429, headers: { "retry-after": "40" } }
        );
      const limited = await retryable(callTool(connection, action, input));
      const after = await outcome(callTool(connection, "shop.show", {}));

      expect(limited).toStrictEqual({
        code: "connect.server_unavailable",
        retryAfterSeconds: 40,
      });
      expect(after).toBe("connect.rate_limited");
      expect(internet.sent).toHaveLength(1);
    }
  );
});

describe("the shop stays as it is", () => {
  it("SH7: sends nothing for an id that is no record's, or a filter longer than any list of them", async () => {
    const connection = await connect();
    internet.sent.length = 0;
    const calls: [string, Input][] = [
      ...[1.5, 0, -1].flatMap((id): [string, Input][] => [
        ["orders.get", { order_id: id }],
        ["products.get", { product_id: id }],
        ["products.variants.list", { product_id: id }],
        ["variants.get", { variant_id: id }],
        ["customers.get", { customer_id: id }],
        ["products.list", { collection_id: id }],
      ]),
      ["orders.list", { ids: "1,".repeat(2049) }],
      ["orders.list", { name: "1".repeat(256) }],
      ["customers.search.list", { query: "a".repeat(1025) }],
    ];
    const ends = await Promise.all(
      calls.map(async ([action, input]) =>
        String(await toolError(callTool(connection, action, input)))
      )
    );

    expect(ends.filter((end) => !end.includes("Invalid input"))).toStrictEqual(
      []
    );
    expect(internet.sent).toStrictEqual([]);
  });

  it("SH7: lets no request but a GET of the API out, from any tool", async () => {
    const actions = nativeConnector("shopify")?.manifest.actions ?? {};
    const routes = Object.values(actions).flatMap((action) => action.routes);
    const connection = await connect();
    internet.sent.length = 0;
    const props: EgressProps = {
      connector: "shopify",
      connectionId: connection.id,
      callId: crypto.randomUUID(),
      run: crypto.randomUUID(),
      hosts: [template],
      credentialHosts: [template],
      routes,
      values: {},
      expiresAt: Date.now() + 30_000,
      ...(await connectorCredentialFor(env, connection.id)),
    };
    const egress = exports.ConnectorEgress({ props });
    const origin = "https://shop.myshopify.com.invalid";
    const refused = await Promise.all(
      ["POST", "PUT", "PATCH", "DELETE"].flatMap((method) =>
        [
          `${api}/orders.json`,
          `${api}/orders/450789469.json`,
          `${api}/graphql.json`,
          tokenPath,
        ].map(async (path) => {
          const response = await egress.fetch(`${origin}${path}`, { method });
          return response.status;
        })
      )
    );
    const read = await egress.fetch(`${origin}${api}/orders.json`);

    expect(routes).toHaveLength(10);
    expect(new Set(routes.map(({ method }) => method))).toStrictEqual(
      new Set(["GET"])
    );
    expect(new Set(refused)).toStrictEqual(new Set([403]));
    expect(read.status).toBe(200);
    expect(requests()).toStrictEqual([`GET ${shop}${api}/orders.json`]);
  });
});
