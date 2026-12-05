/**
 * A stand-in for Stripe's REST API (`https://api.stripe.com/v1`): only the
 * key it was made with gets in, it answers the customers it holds, each
 * with its subscriptions where asked to expand them, and their invoices,
 * a page at a time, filtered by customer and status, as Stripe's list
 * endpoints do; and it counts every request, every one without the key
 * and every one not a GET, so a test can say how often the admin asked
 * and that it only ever read.
 *
 * Any other request goes to the stand-in for `fetch` set up before it
 * (the fake Cloudflare API, Access's keys), as test/access.ts chains.
 */
import { afterEach, beforeEach, vi } from "vite-plus/test";

import { stripeApi } from "../src/billing/stripe.ts";

/** A Stripe object, as its API answers it. */
type StripeObject = Record<string, unknown>;

/** What Stripe holds on one customer. */
export interface FakeCustomer {
  customer: StripeObject;
  subscriptions: StripeObject[];
  invoices: StripeObject[];
}

/** A Unix time `days` from `now`, in seconds. */
export const daysFrom = (now: Date, days: number): number =>
  Math.floor(now.getTime() / 1000) + days * 86_400;

/** What Stripe answers for something it doesn't have. */
const notFound = () =>
  Response.json(
    {
      error: {
        type: "invalid_request_error",
        code: "resource_missing",
        message: "No such customer",
      },
    },
    { status: 404 }
  );

/** A page of `items` after the one `after` names, `limit` long, as Stripe lists them. */
const pageOf = (items: StripeObject[], limit: number, after: string | null) => {
  const from =
    after === null ? 0 : items.findIndex(({ id }) => id === after) + 1;
  const data = items.slice(from, from + limit);
  return { object: "list", data, has_more: from + limit < items.length };
};

/** What the fake holds, and how it answers. */
interface FakeStripe {
  customers: Map<string, FakeCustomer>;
  /** Every request that reached it. */
  requests: number;
  /** Requests without the key as their bearer token. */
  unkeyed: number;
  /** Requests that would change something: anything not a GET. */
  writes: number;
  /** Whether Stripe is down: every request answers 500. */
  down: boolean;
  /** Every request's path and query, in order: `/customers/cus_1?expand[]=subscriptions`. */
  asked: string[];
  /** What each request waits on before it is answered, as a slow Stripe: none unless set. */
  held: (() => Promise<void>) | undefined;
  /** Whether every page of a list after the first answers 429, as a rate limit does. */
  limitedAfterFirstPage: boolean;
  /** Whether a list ignores its cursor and always says more follow, as a broken answer would. */
  stuck: boolean;
}

/** The fake Stripe API for each test in the file, letting in `key` only. */
export const fakeStripe = (key: string): FakeStripe => {
  const state: FakeStripe = {
    customers: new Map<string, FakeCustomer>(),
    requests: 0,
    unkeyed: 0,
    writes: 0,
    down: false,
    asked: [],
    held: undefined,
    limitedAfterFirstPage: false,
    stuck: false,
  };

  const answer = async (request: Request): Promise<Response> => {
    state.requests += 1;
    await state.held?.();
    const asked = new URL(request.url);
    state.asked.push(
      `${asked.pathname.replace(/^\/v1/u, "")}${decodeURIComponent(asked.search)}`
    );
    if (request.method !== "GET") {
      state.writes += 1;
    }
    if (request.headers.get("authorization") !== `Bearer ${key}`) {
      state.unkeyed += 1;
      return Response.json(
        { error: { type: "invalid_request_error" } },
        { status: 401 }
      );
    }
    if (state.down) {
      return Response.json({ error: { type: "api_error" } }, { status: 500 });
    }
    if (request.method !== "GET") {
      return Response.json(
        { error: { type: "invalid_request_error", code: "permission" } },
        { status: 403 }
      );
    }
    const url = new URL(request.url);
    const path = url.pathname.replace(/^\/v1/u, "");
    const query = url.searchParams;
    const customerPath = /^\/customers\/(?<id>[^/]+)$/u.exec(path)?.groups;
    if (customerPath !== undefined) {
      const held = state.customers.get(
        decodeURIComponent(customerPath.id ?? "")
      );
      if (held === undefined) {
        return notFound();
      }
      return Response.json(
        query.getAll("expand[]").includes("subscriptions")
          ? {
              ...held.customer,
              subscriptions: pageOf(
                held.subscriptions.filter(
                  ({ status }) => status !== "canceled"
                ),
                10,
                null
              ),
            }
          : held.customer
      );
    }
    if (path === "/invoices") {
      const customer = query.get("customer");
      const status = query.get("status");
      if (customer !== null && !state.customers.has(customer)) {
        // Stripe refuses a filter by a customer it doesn't have.
        return Response.json(
          {
            error: {
              type: "invalid_request_error",
              code: "resource_missing",
              param: "customer",
            },
          },
          { status: 400 }
        );
      }
      if (state.limitedAfterFirstPage && query.has("starting_after")) {
        return Response.json(
          { error: { type: "rate_limit_error" } },
          { status: 429 }
        );
      }
      const invoices = [...state.customers.entries()]
        .filter(([id]) => customer === null || id === customer)
        .flatMap(([, held]) => held.invoices)
        .filter((invoice) => status === null || invoice.status === status)
        .toSorted((a, b) => Number(b.created) - Number(a.created));
      const limit = Number(query.get("limit") ?? "10");
      return Response.json(
        state.stuck
          ? { ...pageOf(invoices, limit, null), has_more: true }
          : pageOf(invoices, limit, query.get("starting_after"))
      );
    }
    return notFound();
  };

  beforeEach(() => {
    const earlier = vi.isMockFunction(globalThis.fetch)
      ? vi.mocked(globalThis.fetch).getMockImplementation()
      : undefined;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const request = new Request(input, init);
      if (request.url.startsWith(`${stripeApi}/`)) {
        return await answer(request);
      }
      if (earlier === undefined) {
        throw new Error(`Unexpected outbound request to ${request.url}`);
      }
      return await earlier(input, init);
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    state.customers.clear();
    state.requests = 0;
    state.unkeyed = 0;
    state.writes = 0;
    state.down = false;
    state.asked = [];
    state.held = undefined;
    state.limitedAfterFirstPage = false;
    state.stuck = false;
  });

  return state;
};
