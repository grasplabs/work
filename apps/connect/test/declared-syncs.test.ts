import {
  eventsPollMethod,
  syncModeMetaKey,
  syncPollResultSchemaOf,
} from "@grasp-os/runtime/connector";
import { connectionIdSchema } from "@grasp-os/shared/ids";
import { env, exports } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it } from "vite-plus/test";

import { nativeConnector } from "../src/bundled-connectors.ts";
import { eventServer } from "../src/connectors.ts";
import { connections } from "../src/db/schema.ts";
import { McpError } from "../src/mcp.ts";
import { someone } from "./connect.ts";
import { sampleDealsHost } from "./fixtures/sample-deals/connector.ts";
import { fakeInternet } from "./internet.ts";
import { fakeProviders } from "./oauth-provider.ts";

// A sync a release's connector declares, served as its events are and
// marked as one: Pipedrive's deals (fixtures/pipedrive/deals-sync.ts),
// polled end to end in a fresh isolate of the connector, as connect polls
// an event, held to the sync's read action. Connect doesn't keep a sync's
// records yet (GRA-2451): until it does, a sync is no event a trigger
// can listen for, and nothing polls it as one.

const host = "api.pipedrive.com";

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

/** The accounts Pipedrive has signed in so far: each key is another's. */
let accounts = 0;

/** Pipedrive's clock, a second at a time, as it writes times. */
let clock = Date.parse("2026-12-01T09:00:00Z");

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

/**
 * Pipedrive's API v2 list of deals, as far as the sync asks it: by
 * status (all but deleted unless asked), updated since a time
 * (inclusive), sorted, a page at a time behind an opaque cursor.
 */
const dealsPage = (query: URLSearchParams): Response => {
  const statuses = (query.get("status") ?? "open,won,lost").split(",");
  const since = query.get("updated_since");
  const sortBy = query.get("sort_by") === "update_time" ? "update_time" : "id";
  const found = deals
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
      next_cursor:
        offset + limit < found.length ? btoa(String(offset + limit)) : null,
    },
  });
};

// Registered first: the internet hands sign-in's own requests on to them.
fakeProviders();
const { sent } = fakeInternet((_request, url) => {
  // The sample CRM (fixtures/sample-deals): its account lookup, and
  // whatever its pipeline sync reads.
  if (url.hostname === sampleDealsHost) {
    return Response.json(
      url.pathname === "/api/v2/users/me"
        ? { data: { id: `crm-${(accounts += 1)}` } }
        : {}
    );
  }
  if (url.hostname !== host) {
    return new Response("Taken");
  }
  // Each key is another account's: each test connects its own.
  if (url.pathname === "/api/v1/users/me") {
    return Response.json({
      data: {
        id: (accounts += 1),
        name: "Sales",
        email: "sales@acme.test",
      },
    });
  }
  return url.pathname === "/api/v2/deals"
    ? dealsPage(url.searchParams)
    : Response.json({ error: "No such route" }, { status: 404 });
});

/** An admin's shared connection to Pipedrive. */
const connected = async () => {
  deals = [];
  const person = someone("admin");
  const { connectionId } = await exports.default.connectWithKey({
    person,
    provider: "pipedrive",
    scope: "shared",
    key: "a-pipedrive-key",
  });
  return { id: connectionIdSchema.parse(connectionId), person };
};

/** An admin's shared connection to the sample CRM. */
const crmConnected = async () => {
  const { connectionId } = await exports.default.connectWithKey({
    person: someone("admin"),
    provider: "sample-deals",
    scope: "shared",
    key: "a-deals-key",
  });
  return connectionIdSchema.parse(connectionId);
};

/**
 * What `sync`, of `connector` on connection `id`, answers a poll in `mode`
 * from `cursor`, unchecked: through a fresh isolate and the egress, as
 * connect polls an event, held to `place` if the sync takes one.
 */
const pollSync = async (
  {
    id,
    connector: name,
    sync,
    place = null,
  }: {
    id: string;
    connector: string;
    sync: string;
    place?: string | null;
  },
  mode: "listing" | "changes",
  cursor: string | null
) => {
  const [connection] = await drizzle(env.DB)
    .select()
    .from(connections)
    .where(eq(connections.id, id));
  const connector = nativeConnector(name);
  const events = connector?.manifest.events ?? {};
  const declared = Object.hasOwn(events, sync) ? events[sync] : undefined;
  const action =
    declared === undefined
      ? undefined
      : connector?.manifest.actions[declared.action];
  if (
    connection === undefined ||
    connector === undefined ||
    declared === undefined ||
    action === undefined
  ) {
    throw new Error(`No ${name}/${sync} to poll on ${id}`);
  }
  const server = await eventServer(
    env,
    connection,
    connector,
    { action, declared },
    place,
    2 * 1024 * 1024,
    10_000
  );
  return await server.send(eventsPollMethod, {
    name: sync,
    arguments:
      action.resource === null || place === null
        ? {}
        : { [action.resource]: place },
    cursor,
    _meta: { [syncModeMetaKey]: mode },
  });
};

/** What Pipedrive's deals sync on `id` answers a poll, unchecked. */
const poll = async (
  id: string,
  mode: "listing" | "changes",
  cursor: string | null
) =>
  await pollSync({ id, connector: "pipedrive", sync: "deals" }, mode, cursor);

/** One page of the deals sync on `id`, in `mode`, from `cursor`, as connect takes it. */
const page = async (
  id: string,
  mode: "listing" | "changes",
  cursor: string | null
) =>
  syncPollResultSchemaOf({ mode, cursor }).parse(await poll(id, mode, cursor));

/** How a poll of the deals sync was refused: its JSON-RPC code and data. */
const refusalOf = async (
  id: string,
  mode: "listing" | "changes",
  cursor: string
) => {
  try {
    await poll(id, mode, cursor);
  } catch (error) {
    if (error instanceof McpError) {
      return error.refusal;
    }
    throw error;
  }
  throw new Error("The poll was answered");
};

const idsOf = ({ records }: { records: Record<string, unknown>[] }) =>
  records.map(({ id }) => id);

describe("a declared sync", () => {
  it("keeps Pipedrive's deals in step through its isolate: a listing from null to its end, then the changes since it began, an update and a deletion, then caught up", async () => {
    const { id } = await connected();
    for (let deal = 1; deal <= 150; deal += 1) {
      put(deal);
    }
    const first = await page(id, "listing", null);
    // Changed while the listing goes on, on the page it already read.
    put(7, { status: "won" });
    const last = await page(id, "listing", first.cursor);
    const since = await page(id, "changes", last.cursor);
    put(120, { title: "Renewal" });
    put(3, { status: "deleted", is_deleted: true });
    const next = await page(id, "changes", since.cursor);
    const caughtUp = await page(id, "changes", next.cursor);
    expect({
      first: { count: first.records.length, hasMore: first.hasMore },
      last: { count: last.records.length, hasMore: last.hasMore },
      since: { ids: idsOf(since), hasMore: since.hasMore },
      next: { ids: idsOf(next), deleted: next.deleted },
      caughtUp: { ids: idsOf(caughtUp), deleted: caughtUp.deleted },
    }).toStrictEqual({
      first: { count: 100, hasMore: true },
      last: { count: 50, hasMore: false },
      // From the deal updated last when the listing began, read again.
      since: { ids: ["150", "7"], hasMore: false },
      next: { ids: ["7", "120"], deleted: ["3"] },
      // The time it last read, read again: nothing new.
      caughtUp: { ids: [], deleted: ["3"] },
    });
    expect(since.records.find((record) => record.id === "7")).toMatchObject({
      id: "7",
      title: "Deal 7",
      status: "won",
    });
    expect(sent.every((request) => request.host === host)).toBeTruthy();
  });

  it("starts over from a checkpoint it can't read or recognise, empty or mixed, and fails one of the other mode, sending nothing", async () => {
    const { id } = await connected();
    put(1);
    const listed = await page(id, "listing", null);
    const before = sent.length;
    const since = "2026-12-01T09:00:00Z";
    const listing = JSON.stringify({ listing: { since, page: "next" } });
    const mixed = JSON.stringify({ since, listing: { since, page: "next" } });
    const refusals = [
      await refusalOf(id, "changes", "not a checkpoint"),
      await refusalOf(id, "changes", JSON.stringify({ since: 7 })),
      await refusalOf(id, "changes", "{}"),
      await refusalOf(id, "listing", "{}"),
      await refusalOf(id, "changes", mixed),
      await refusalOf(id, "listing", mixed),
      await refusalOf(id, "listing", listed.cursor),
      await refusalOf(id, "changes", listing),
    ];
    expect(refusals).toStrictEqual([
      { code: -32_603, data: { code: "restart" } },
      { code: -32_603, data: { code: "restart" } },
      // Neither mode's checkpoint, empty or mixed: not one to go on from.
      { code: -32_603, data: { code: "restart" } },
      { code: -32_603, data: { code: "restart" } },
      { code: -32_603, data: { code: "restart" } },
      { code: -32_603, data: { code: "restart" } },
      // A whole checkpoint of the other mode, such as a listing's last one
      // (changes') read as a listing's, is a caller's mistake, not a
      // checkpoint to start over from.
      { code: -32_603, data: undefined },
      { code: -32_603, data: undefined },
    ]);
    expect(sent.slice(before)).toStrictEqual([]);
  });

  it("holds a placed sync's own route to its place at the egress, refusing another place, a route it never declared and a write, sent past its API", async () => {
    const id = await crmConnected();
    const pipeline = {
      id,
      connector: "sample-deals",
      sync: "pipeline.deals",
      place: "7",
    };
    const pageOf = async (cursor: string | null) => {
      const mode: "listing" | "changes" =
        cursor === null ? "listing" : "changes";
      return syncPollResultSchemaOf({ mode, cursor }).parse(
        await pollSync(pipeline, mode, cursor)
      );
    };
    // Through the SDK's API: its own route, to its place.
    const read = await pageOf(null);
    // Past it, as code that skips the SDK could.
    const probed = await pageOf(
      JSON.stringify({
        probe: [
          "/api/v2/pipelines/7/changes",
          "/api/v2/pipelines/8/changes",
          "/api/v2/pipelines/7/stages",
          "/api/v2/pipelines/7/deals",
          "POST /api/v2/pipelines/7/changes",
        ],
      })
    );
    expect({
      read: read.records,
      probed: probed.records,
      sent: sent
        .filter(
          ({ host: to, path }) =>
            to === sampleDealsHost && path.startsWith("/api/v2/pipelines/")
        )
        .map(({ method, path }) => `${method} ${path}`)
        .toSorted(),
    }).toStrictEqual({
      read: [{ id: "/api/v2/pipelines/7/changes", status: 200 }],
      probed: [
        // Its own route, to its place.
        { id: "/api/v2/pipelines/7/changes", status: 200 },
        // Its own route, to another place.
        { id: "/api/v2/pipelines/8/changes", status: 403 },
        // A route neither it nor its action declares.
        { id: "/api/v2/pipelines/7/stages", status: 403 },
        // Its action's route, to its place.
        { id: "/api/v2/pipelines/7/deals", status: 200 },
        // A write to its own route: it only reads.
        { id: "POST /api/v2/pipelines/7/changes", status: 403 },
      ],
      // Reads alone, to its place: no write left the egress.
      sent: [
        "GET /api/v2/pipelines/7/changes",
        "GET /api/v2/pipelines/7/changes",
        "GET /api/v2/pipelines/7/deals",
      ],
    });
  });

  it("isn't an event a trigger can listen for, and isn't polled as one", async () => {
    const { id, person } = await connected();
    put(1);
    const offered = await exports.default.connectionEvents(id);
    await exports.default.syncEventSources([
      {
        type: "pipedrive/deals",
        connection: id,
        resource: null,
        owner: person.userId,
        action: "deals.list",
      },
    ]);
    const { results } = await env.DB.prepare(
      "SELECT type FROM event_sources WHERE connection_id = ?"
    )
      .bind(id)
      .all();
    expect({
      offered: offered.map(({ type }) => type),
      sources: results,
      polled: sent.filter(({ path }) => path.startsWith("/api/v2/deals")),
    }).toStrictEqual({ offered: [], sources: [], polled: [] });
  });
});
