import {
  eventsPollMethod,
  syncModeMetaKey,
  syncPageLimits,
  syncPollResultSchemaOf,
} from "@grasp-os/runtime/connector";
import { brainPagePartSchema } from "@grasp-os/shared/brain-sync";
import { connectionIdSchema } from "@grasp-os/shared/ids";
import { syncErrors } from "@grasp-os/shared/sync";
import { env, exports } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { nativeConnector } from "../src/connectors/bundled-connectors.ts";
import { eventServer } from "../src/connectors/connectors.ts";
import { connections, eventSources, syncPicks } from "../src/db/schema.ts";
import type { SourceConsumer } from "../src/db/schema.ts";
import {
  declaredSyncOf,
  declaredSyncTypes,
} from "../src/events/declared-events.ts";
import { requestBudget } from "../src/events/event-kinds.ts";
import { McpError } from "../src/mcp/mcp.ts";
import {
  commitTakenPage,
  eraseIndexOf,
  pageOfEvent,
  readSyncPage,
  syncPositionOf,
} from "../src/sync/declared-syncs.ts";
import { recordHash, syncIndex } from "../src/sync/sync-index.ts";
import { someone, classesNow } from "./connect.ts";
import { sampleDealsHost } from "./fixtures/sample-deals/app.ts";
import { fakeInternet } from "./internet.ts";
import { fakeProviders } from "./oauth-provider.ts";
import { callTool, toolError } from "./tool-calls.ts";

// A sync a release's connector declares, served as its events are and
// marked as one: Pipedrive's deals (fixtures/pipedrive/deals-sync.ts),
// polled end to end in a fresh isolate of the connector, as connect polls
// an event, held to the sync's read action. How connect reads a sync's
// pages where a listener names it is sync-reads.test.ts's.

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

/** How many times the sample CRM read each note's part, by `<note>/<part>`. */
const partReads = new Map<string, number>();

/**
 * The sample CRM's answer for a note's part at `path`, if it is one: the
 * ID the part is downloaded by, another on every read as Gmail's
 * attachment IDs are, and its download by the latest read's ID only.
 */
const partAnswer = (path: string): Response | undefined => {
  const part =
    /^\/api\/v2\/notes\/(?<note>[^/]+)\/parts\/(?<part>[^/]+)$/u.exec(
      path
    )?.groups;
  if (part !== undefined) {
    const key = `${part.note}/${part.part}`;
    const read = (partReads.get(key) ?? 0) + 1;
    partReads.set(key, read);
    return Response.json({ download: `${part.part}-${read}` });
  }
  const download =
    /^\/api\/v2\/notes\/(?<note>[^/]+)\/downloads\/(?<part>[^/-]+)-(?<read>\d+)$/u.exec(
      path
    )?.groups;
  if (download === undefined) {
    return undefined;
  }
  return partReads.get(`${download.note}/${download.part}`) ===
    Number(download.read)
    ? Response.json({ text: `Part ${download.part} of ${download.note}` })
    : Response.json({ error: "No such download" }, { status: 404 });
};

/** The sample CRM's answer for a note, its summary or an attachment, if `pathname` names one. */
const noteAnswer = (pathname: string): Response | undefined => {
  const summary =
    /^\/api\/v2\/pipelines\/\d+\/notes\/(?<id>[^/]+)\/summary$/u.exec(pathname)
      ?.groups?.id;
  if (summary !== undefined) {
    return Response.json({ text: `Summary of ${summary}` });
  }
  const details = /^\/api\/v2\/notes\/(?<id>[^/]+)\/details$/u.exec(pathname)
    ?.groups?.id;
  if (details !== undefined) {
    return Response.json({ text: `Details of ${details}` });
  }
  const stamp = /^\/api\/v2\/stamps\/(?<id>[^/]+)\/notes$/u.exec(pathname)
    ?.groups?.id;
  if (stamp !== undefined) {
    return Response.json({ text: `Stamp of ${stamp}` });
  }
  const note = /^\/api\/v2\/pipelines\/\d+\/notes\/(?<id>[^/]+)$/u.exec(
    pathname
  )?.groups?.id;
  if (note !== undefined) {
    return Response.json({ text: `Note ${note}` });
  }
  const attached =
    /^\/api\/v2\/notes\/(?<note>[^/]+)\/attachments\/(?<attachment>[^/]+)$/u.exec(
      pathname
    )?.groups;
  if (attached !== undefined) {
    return Response.json({
      text: `Attachment ${attached.attachment} of ${attached.note}`,
    });
  }
  return undefined;
};

/** A pipeline's notes as the sample CRM lists them now, and those it says were deleted since. */
let pipelineNotes: {
  data: { id: string; attachments: string[] }[];
  deleted: string[];
} = { data: [], deleted: [] };

/** Where the sample CRM keeps its notes' files, which it redirects to. */
const notesStorage = "dl.files.sample-deals.test";

// Registered first: the internet hands sign-in's own requests on to them.
fakeProviders();
const { sent } = fakeInternet((_request, url) => {
  // The sample CRM (fixtures/sample-deals): its account lookup, and
  // whatever its pipeline sync reads.
  if (url.hostname === sampleDealsHost) {
    if (/^\/api\/v2\/pipelines\/\d+\/notes$/u.test(url.pathname)) {
      return Response.json(pipelineNotes);
    }
    // A note's text, its summary or an attachment, and a note's file,
    // which the app redirects to its storage for.
    const noted = noteAnswer(url.pathname);
    if (noted !== undefined) {
      return noted;
    }
    const part = partAnswer(url.pathname);
    if (part !== undefined) {
      return part;
    }
    const file = /^\/api\/v2\/notes\/(?<id>[^/]+)\/file$/u.exec(url.pathname)
      ?.groups?.id;
    if (file !== undefined) {
      return Response.redirect(`https://${notesStorage}/${file}`, 302);
    }
    // Pipeline 9 was deleted, and 8 too, which the app answers without
    // saying more.
    if (url.pathname === "/api/v2/pipelines/9/deals") {
      return Response.json({ error: { code: "deleted" } }, { status: 410 });
    }
    if (url.pathname === "/api/v2/pipelines/8/deals") {
      return new Response(null, { status: 410 });
    }
    // A change feed's token: the app has forgotten `forgotten`, fails on
    // `broken`, and answers any other with the next.
    const token = url.searchParams.get("token");
    if (url.pathname.endsWith("/changes") && token !== null) {
      if (token === "forgotten") {
        return new Response(null, { status: 410 });
      }
      return token === "broken"
        ? new Response(null, { status: 500 })
        : Response.json({ token: `after-${token}` });
    }
    return Response.json(
      url.pathname === "/api/v2/users/me"
        ? { data: { id: `crm-${(accounts += 1)}` } }
        : {}
    );
  }
  if (url.hostname === notesStorage) {
    return Response.json({ text: `Stored ${url.pathname.slice(1)}` });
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
    classes: classesNow.classes,
    person,
    provider: "sample-pipedrive",
    scope: "shared",
    key: "a-pipedrive-key",
  });
  return { id: connectionIdSchema.parse(connectionId), person };
};

/** An admin's shared connection to the sample CRM. */
const crmConnected = async () => {
  const { connectionId } = await exports.default.connectWithKey({
    classes: classesNow.classes,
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
  await pollSync(
    { id, connector: "sample-pipedrive", sync: "deals" },
    mode,
    cursor
  );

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

  it("sends a sync whose read takes its place in the query on its own route without the place, binds one that names it to the place, and refuses any other, at the egress", async () => {
    const id = await crmConnected();
    const searched = {
      id,
      connector: "sample-deals",
      sync: "searched.deals",
      place: "7",
    };
    const pageOf = async (cursor: string | null) => {
      const mode: "listing" | "changes" =
        cursor === null ? "listing" : "changes";
      return syncPollResultSchemaOf({ mode, cursor }).parse(
        await pollSync(searched, mode, cursor)
      );
    };
    // Through the SDK's API: its own route, the place in the query.
    const read = await pageOf(null);
    // Past it, as code that skips the SDK could.
    const probed = await pageOf(
      JSON.stringify({
        probe: [
          "/api/v2/deals/feed?pipeline_id=7",
          "/api/v2/pipelines/7/summary",
          "/api/v2/pipelines/8/summary",
          "/api/v2/deals/search?pipeline_id=7",
          "/api/v2/deals/other",
          "/api/v2/pipelines/7/deals",
        ],
      })
    );
    expect({
      read: read.records,
      probed: probed.records,
      sent: sent
        .filter(({ host: to }) => to === sampleDealsHost)
        .map(({ method, path }) => `${method} ${path}`)
        .filter((each) => !each.includes("/users/me"))
        .toSorted(),
    }).toStrictEqual({
      read: [{ id: "/api/v2/deals/feed?pipeline_id=7", status: 200 }],
      probed: [
        // Its own route without the place: only its code held it.
        { id: "/api/v2/deals/feed?pipeline_id=7", status: 200 },
        // Its own route naming the place, to the place.
        { id: "/api/v2/pipelines/7/summary", status: 200 },
        // The same, to another place: the egress binds it.
        { id: "/api/v2/pipelines/8/summary", status: 403 },
        // Its action's route.
        { id: "/api/v2/deals/search?pipeline_id=7", status: 200 },
        // Routes neither it nor its action declares: another tool's too.
        { id: "/api/v2/deals/other", status: 403 },
        { id: "/api/v2/pipelines/7/deals", status: 403 },
      ],
      sent: [
        "GET /api/v2/deals/feed?pipeline_id=7",
        "GET /api/v2/deals/feed?pipeline_id=7",
        "GET /api/v2/deals/search?pipeline_id=7",
        "GET /api/v2/pipelines/7/summary",
      ],
    });
  });

  it("lets a sync of no place read under its action's route for any item that route reaches, and nothing further under it, at the egress", async () => {
    const id = await crmConnected();
    const followers = { id, connector: "sample-deals", sync: "deal.followers" };
    const pageOf = async (cursor: string | null) => {
      const mode: "listing" | "changes" =
        cursor === null ? "listing" : "changes";
      return syncPollResultSchemaOf({ mode, cursor }).parse(
        await pollSync(followers, mode, cursor)
      );
    };
    // Through the SDK's API: its own route, under the action's.
    const read = await pageOf(null);
    // Past it, as code that skips the SDK could.
    const probed = await pageOf(
      JSON.stringify({
        probe: [
          "/api/v2/deals/2/followers",
          "/api/v2/deals/2",
          "/api/v2/deals/2/followers/3",
          "/api/v2/deals/2/participants",
          "/api/v2/pipelines/7/followers",
          "POST /api/v2/deals/2/followers",
        ],
      })
    );
    expect({
      read: read.records,
      probed: probed.records,
      sent: sent
        .filter(({ host: to }) => to === sampleDealsHost)
        .map(({ method, path }) => `${method} ${path}`)
        .filter((each) => !each.includes("/users/me"))
        .toSorted(),
    }).toStrictEqual({
      read: [{ id: "/api/v2/deals/1/followers", status: 200 }],
      probed: [
        // Its own route, for another deal: the action reaches any.
        { id: "/api/v2/deals/2/followers", status: 200 },
        // Its action's route.
        { id: "/api/v2/deals/2", status: 200 },
        // Further under the deal than its own route: a second parameter.
        { id: "/api/v2/deals/2/followers/3", status: 403 },
        // Another part of the deal, which it never declared.
        { id: "/api/v2/deals/2/participants", status: 403 },
        // Followers of what the action doesn't read.
        { id: "/api/v2/pipelines/7/followers", status: 403 },
        // A write to its own route: it only reads.
        { id: "POST /api/v2/deals/2/followers", status: 403 },
      ],
      sent: [
        "GET /api/v2/deals/1/followers",
        "GET /api/v2/deals/2",
        "GET /api/v2/deals/2/followers",
      ],
    });
  });

  it("isn't offered as an event a trigger can listen for", async () => {
    const { id } = await connected();
    const offered = await exports.default.connectionEvents(id);
    expect(offered.map(({ type }) => type)).toStrictEqual([]);
  });
});

// A vendor's answer that what was asked for is gone for good (HTTP 410),
// as connector code sees it through the SDK's `api`: a code of its own,
// apart from not found and from any other failure, so a sync can start
// over on it, which the runtime never does by itself.
describe("a vendor's answer that something is gone", () => {
  it("fails a tool's call as gone, naming the vendor's own code if it gave one", async () => {
    const person = someone("admin");
    const { connectionId } = await exports.default.connectWithKey({
      classes: classesNow.classes,
      person,
      provider: "sample-deals",
      scope: "shared",
      key: "a-deals-key",
    });
    const listed = async (pipeline: string) =>
      await toolError(
        callTool(
          { id: connectionId, person },
          "pipelines.deals.list",
          { pipeline },
          { resource: pipeline }
        )
      );
    expect({
      named: await listed("9"),
      plain: await listed("8"),
    }).toStrictEqual({
      named: {
        error: {
          code: "gone",
          message: "Sample deals no longer has this item (deleted)",
        },
      },
      plain: {
        error: {
          code: "gone",
          message: "Sample deals no longer has this item",
        },
      },
    });
  });

  it("lets a sync start over when its checkpoint's token is gone, fail the page on any other failure, and fail it as gone where it doesn't catch that", async () => {
    const id = await crmConnected();
    const answerTo = async (sync: string, checkpoint: string) => {
      const feed = { id, connector: "sample-deals", sync, place: "7" };
      try {
        const { cursor } = syncPollResultSchemaOf({
          mode: "changes",
          cursor: checkpoint,
        }).parse(await pollSync(feed, "changes", checkpoint));
        return cursor;
      } catch (error) {
        if (error instanceof McpError) {
          return error.refusal;
        }
        throw error;
      }
    };
    expect({
      known: await answerTo("pipeline.feed", "first"),
      forgotten: await answerTo("pipeline.feed", "forgotten"),
      broken: await answerTo("pipeline.feed", "broken"),
      // A sync that doesn't take the app's 410 for a restart: the page
      // fails as gone, never a restart the sync didn't ask for.
      uncaught: await answerTo("pipeline.history", "forgotten"),
    }).toStrictEqual({
      known: "after-first",
      forgotten: { code: -32_603, data: { code: "restart" } },
      broken: { code: -32_603, data: { code: "failed" } },
      uncaught: { code: -32_603, data: { code: "gone" } },
    });
  });
});

// A sync of Brain items' content (sync/declared-syncs.ts `readSyncContent`),
// read for core by ID: the sample CRM's notes of a pipeline. The ways it
// can go wrong first: content read for a note the sync never listed, or
// listed in another pipeline, or in one no longer synced; a read reaching
// a note it wasn't asked for, another pipeline, or one ID's note with
// another's attachment, past the egress; a sync
// that carries no Brain items, or isn't the release's; more IDs than a
// page may request.

const notes = "sample-deals/pipeline-notes";

/**
 * Has connection `id`'s notes of pipeline `place` read, as a source of
 * `consumer`'s (the Brain's, unless said) at a place an admin picked:
 * the source, made now or before.
 */
const notesSource = async (
  id: string,
  place: string,
  consumer: SourceConsumer = "brain"
) => {
  const now = new Date();
  await drizzle(env.DB)
    .insert(syncPicks)
    .values({ connectionId: id, feed: "pipeline-notes", place, pickedAt: now })
    .onConflictDoNothing();
  await drizzle(env.DB)
    .insert(eventSources)
    .values({
      id: crypto.randomUUID(),
      connectionId: id,
      type: notes,
      resource: place,
      consumer,
      pollAt: now,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing();
  // The source listened for there, made now or before.
  const source = await drizzle(env.DB)
    .select()
    .from(eventSources)
    .where(
      and(
        eq(eventSources.connectionId, id),
        eq(eventSources.type, notes),
        eq(eventSources.resource, place)
      )
    )
    .get();
  if (source === undefined) {
    throw new Error("No source listened for");
  }
  return source;
};

/**
 * Has connection `id`'s notes of pipeline `place` read, as `notesSource`
 * has it, and its index hold `ids` for that source, through its own stage
 * and commit, as the listing's one page read there would, once core took
 * it. The source's ID.
 */
const listed = async (
  id: string,
  place: string,
  ids: readonly string[],
  consumer: SourceConsumer = "brain"
): Promise<string> => {
  const source = await notesSource(id, place, consumer);
  const index = syncIndex(env, { connectionId: id, feed: notes, place });
  const at = await index.checkpoint("listing");
  const staged = await index.stage({
    source: source.id,
    stream: "listing",
    from: at.checkpoint,
    after: at.after,
    records: await Promise.all(
      ids.map(async (each) => ({ id: each, hash: await recordHash({ each }) }))
    ),
    deleted: [],
    checkpoint: "read",
    hasMore: false,
    leaseEnds: Date.now(),
    readAt: Date.now(),
    whole: true,
  });
  if (staged.outcome !== "staged") {
    throw new Error(`Not staged: ${staged.outcome}`);
  }
  await index.commit(staged.pageId);
  return source.id;
};

/**
 * One page of connection `id`'s notes of pipeline `place`, read where its
 * index stands, staged and committed as once core took its events: what
 * it told core, the records' IDs and the IDs deleted.
 */
const notesRead = async (id: string, place: string) => {
  const source = await notesSource(id, place);
  const connection = await drizzle(env.DB)
    .select()
    .from(connections)
    .where(eq(connections.id, id))
    .get();
  const sync = declaredSyncOf(notes);
  if (connection === undefined || sync === undefined) {
    throw new Error("No connection or sync to read");
  }
  const now = Date.now();
  const read = await readSyncPage(
    env,
    sync,
    source,
    connection,
    requestBudget(50),
    { readAt: now, leaseEnds: now + 60_000 },
    await syncPositionOf(env, source, now)
  );
  if (!("events" in read)) {
    throw new Error(`Not read: ${JSON.stringify(read)}`);
  }
  const keys = new Set(read.events.map(({ key = "" }) => pageOfEvent(key)));
  await Promise.all(
    keys.size === 0
      ? [read.commit()]
      : [...keys].map(
          async (pageId) => await commitTakenPage(env, source, pageId)
        )
  );
  const payloads = read.events.map(({ payload }) =>
    brainPagePartSchema.parse(payload)
  );
  return {
    records: payloads.flatMap(({ records }) =>
      records.map(({ id: each }) => each)
    ),
    deleted: payloads.flatMap(({ deleted }) => deleted),
  };
};

/** What connect answers core's read of `ids` of `type` in `place`, or the code it refused with. */
const contentOf = async (
  connectionId: string,
  ids: readonly string[],
  { type = notes, place = "7" }: { type?: string; place?: string } = {}
) => {
  try {
    return await exports.default.readSyncContent({
      connectionId,
      type,
      place,
      ids: [...ids],
    });
  } catch (error) {
    return syncErrors.codeOf(error) ?? String(error);
  }
};

/** The requests for notes that left connect, as sent. */
const noteRequests = (): string[] =>
  sent
    .filter(
      ({ host: to, path }) => to === notesStorage || path.includes("/notes")
    )
    .map(({ host: to, path }) => `${to}${path}`);

describe("a sync of Brain items' content", () => {
  // The notes the sample CRM lists, as one test left them: none.
  beforeEach(() => {
    pipelineNotes = { data: [], deleted: [] };
  });

  it("tells core again of a note's attachments when the note comes back, which its deletion took with it", async () => {
    const id = await crmConnected();
    pipelineNotes = {
      data: [
        { id: "n1", attachments: ["a", "b"] },
        { id: "n2", attachments: [] },
      ],
      deleted: [],
    };
    const listing = await notesRead(id, "7");
    // The note deleted: core takes its attachments out with it.
    pipelineNotes = { data: [{ id: "n2", attachments: [] }], deleted: ["n1"] };
    const gone = await notesRead(id, "7");
    // And back, as it was.
    pipelineNotes = {
      data: [
        { id: "n1", attachments: ["a", "b"] },
        { id: "n2", attachments: [] },
      ],
      deleted: [],
    };
    const back = await notesRead(id, "7");
    expect({ listing, gone, back }).toStrictEqual({
      listing: { records: ["n1", "n1/a", "n1/b", "n2"], deleted: [] },
      gone: { records: [], deleted: ["n1"] },
      back: { records: ["n1", "n1/a", "n1/b"], deleted: [] },
    });
  });

  it("reads nothing for a source whose index was erased as it stopped, and for one picked again at the place only what that one listed", async () => {
    const id = await crmConnected();
    const first = await listed(id, "7", ["a", "b"]);
    const before = noteRequests().length;
    // Stopping: its index erased first, its row not yet gone.
    await eraseIndexOf(env, {
      id: first,
      connectionId: id,
      type: notes,
      resource: "7",
    });
    const stopping = await contentOf(id, ["a", "b"]);
    // Stopped, then picked again: another source at the place, which
    // listed only b.
    await drizzle(env.DB)
      .delete(eventSources)
      .where(eq(eventSources.id, first));
    await listed(id, "7", ["b"]);
    const again = await contentOf(id, ["a", "b"]);
    expect({
      stopping,
      again,
      sent: noteRequests().slice(before),
    }).toStrictEqual({
      stopping: "sync.not_found",
      again: {
        contents: [{ id: "b", content: { type: "text", text: "Note b" } }],
        notHeld: ["a"],
      },
      sent: [`${sampleDealsHost}/api/v2/pipelines/7/notes/b`],
    });
  });

  it("reads the notes the sync listed, by item in their pipeline, and a file through its redirect to the app's storage", async () => {
    const id = await crmConnected();
    await listed(id, "7", ["a", "file-1"]);
    const before = sent.length;
    await expect(contentOf(id, ["a", "file-1"])).resolves.toStrictEqual({
      contents: [
        { id: "a", content: { type: "text", text: "Note a" } },
        { id: "file-1", content: { type: "text", text: "Stored file-1" } },
      ],
      notHeld: [],
    });
    expect(
      sent.slice(before).map(({ host: to, path }) => `${to}${path}`)
    ).toStrictEqual([
      `${sampleDealsHost}/api/v2/pipelines/7/notes/a`,
      `${sampleDealsHost}/api/v2/notes/file-1/file`,
      `${notesStorage}/file-1`,
    ]);
  });

  it("answers a note the sync never listed as not held, unread, beside the listed ones it reads", async () => {
    const id = await crmConnected();
    await listed(id, "7", ["a"]);
    const before = noteRequests().length;
    expect({
      mixed: await contentOf(id, ["b", "a"]),
      none: await contentOf(id, ["b", "c"]),
      sent: noteRequests().slice(before),
    }).toStrictEqual({
      mixed: {
        contents: [{ id: "a", content: { type: "text", text: "Note a" } }],
        notHeld: ["b"],
      },
      none: { contents: [], notHeld: ["b", "c"] },
      sent: [`${sampleDealsHost}/api/v2/pipelines/7/notes/a`],
    });
  });

  it("refuses another pipeline, none, one a workflow's source reads, or one no longer synced, sending nothing", async () => {
    const id = await crmConnected();
    await listed(id, "7", ["a"]);
    await listed(id, "8", ["a"]);
    await listed(id, "6", ["a"], "workflows");
    const before = noteRequests().length;
    const refused = {
      elsewhere: await contentOf(id, ["a"], { place: "9" }),
      noPlace: await contentOf(id, ["a"], { place: "" }),
      readForWorkflows: await contentOf(id, ["a"], { place: "6" }),
    };
    // The Brain no longer reads the connection: connect stops its sources.
    await exports.default.syncBrainSources({
      connections: [],
      syncs: declaredSyncTypes(),
      dropped: [],
    });
    expect({
      ...refused,
      dropped: await contentOf(id, ["a"], { place: "8" }),
      sent: noteRequests().slice(before),
    }).toStrictEqual({
      elsewhere: "sync.not_found",
      noPlace: "sync.invalid",
      readForWorkflows: "sync.not_found",
      dropped: "sync.not_found",
      sent: [],
    });
  });

  it("holds the item and the pipeline at the egress to those asked for, whatever the sync's code reads", async () => {
    const id = await crmConnected();
    // All listed: `sneak` reads `secret`, which it wasn't asked for,
    // `astray` reads its own note in another pipeline, and `odd;one`, which
    // no shape splits into parts, reads an attachment of note n1. Through
    // the read action's own route, `summed` reads its own summary and
    // `oversummed` the summary of `secret`; and through another, which
    // names the note as the items' shapes do, `detailed` its own details
    // and `overdetailed` those of `secret`.
    await listed(id, "7", [
      "sneak",
      "secret",
      "astray",
      "odd;one",
      "n1/a1",
      "summed",
      "oversummed",
      "detailed",
      "overdetailed",
    ]);
    const before = noteRequests().length;
    expect({
      sneak: await contentOf(id, ["sneak"]),
      astray: await contentOf(id, ["astray"]),
      unsplit: await contentOf(id, ["odd;one"]),
      summed: await contentOf(id, ["summed"]),
      oversummed: await contentOf(id, ["oversummed"]),
      detailed: await contentOf(id, ["detailed"]),
      overdetailed: await contentOf(id, ["overdetailed"]),
      sent: noteRequests().slice(before),
    }).toStrictEqual({
      sneak: "sync.provider_failed",
      astray: "sync.provider_failed",
      unsplit: "sync.provider_failed",
      summed: {
        contents: [
          {
            id: "summed",
            content: { type: "text", text: "Summary of summed" },
          },
        ],
        notHeld: [],
      },
      oversummed: "sync.provider_failed",
      detailed: {
        contents: [
          {
            id: "detailed",
            content: { type: "text", text: "Details of detailed" },
          },
        ],
        notHeld: [],
      },
      overdetailed: "sync.provider_failed",
      sent: [
        `${sampleDealsHost}/api/v2/pipelines/7/notes/summed/summary`,
        `${sampleDealsHost}/api/v2/notes/detailed/details`,
      ],
    });
  });

  it("holds a part a `:` shape names at the egress on the read action's routes, to the IDs asked for", async () => {
    const id = await crmConnected();
    // Through the read action's route that names `{part}`, as the shape
    // `{note}:{part}` does: `n1:stamped` reads its own part's stamp,
    // `n1:overstamped` the stamp of the part `secret`.
    await listed(id, "7", ["n1:stamped", "n1:overstamped"]);
    const before = noteRequests().length;
    expect({
      stamped: await contentOf(id, ["n1:stamped"]),
      overstamped: await contentOf(id, ["n1:overstamped"]),
      sent: noteRequests().slice(before),
    }).toStrictEqual({
      stamped: {
        contents: [
          {
            id: "n1:stamped",
            content: { type: "text", text: "Stamp of stamped" },
          },
        ],
        notHeld: [],
      },
      overstamped: "sync.provider_failed",
      sent: [`${sampleDealsHost}/api/v2/stamps/stamped/notes`],
    });
  });

  it("reads an attachment by its note's ID and its own, and never one ID's note with another's attachment", async () => {
    const id = await crmConnected();
    await listed(id, "7", ["n1/a1", "n1/crossed", "n2/a2"]);
    const before = noteRequests().length;
    const read = await contentOf(id, ["n1/a1"]);
    // `n1/crossed` asks for note n1's attachment a2, which is n2's: each
    // part was asked for, never the two together.
    const crossed = await contentOf(id, ["n1/crossed", "n2/a2"]);
    expect({
      read,
      crossed,
      sent: noteRequests()
        .slice(before)
        .filter((each) => each.includes("/notes/n1/")),
    }).toStrictEqual({
      read: {
        contents: [
          {
            id: "n1/a1",
            content: { type: "text", text: "Attachment a1 of n1" },
          },
        ],
        notHeld: [],
      },
      crossed: "sync.provider_failed",
      sent: [`${sampleDealsHost}/api/v2/notes/n1/attachments/a1`],
    });
  });

  it("downloads a part by the ID its note gives it on that read, and never under a note not asked for", async () => {
    const id = await crmConnected();
    await listed(id, "7", ["n3:p1", "n3:elsewhere", "n9"]);
    const before = noteRequests().length;
    const first = await contentOf(id, ["n3:p1"]);
    const again = await contentOf(id, ["n3:p1"]);
    // `n3:elsewhere` looks its part up under n3, then downloads under n9,
    // a note it wasn't asked for, though the index holds it.
    const elsewhere = await contentOf(id, ["n3:elsewhere"]);
    const part = {
      contents: [
        { id: "n3:p1", content: { type: "text", text: "Part p1 of n3" } },
      ],
      notHeld: [],
    };
    expect({
      first,
      again,
      elsewhere,
      sent: noteRequests().slice(before),
    }).toStrictEqual({
      first: part,
      again: part,
      elsewhere: "sync.provider_failed",
      sent: [
        `${sampleDealsHost}/api/v2/notes/n3/parts/p1`,
        `${sampleDealsHost}/api/v2/notes/n3/downloads/p1-1`,
        `${sampleDealsHost}/api/v2/notes/n3/parts/p1`,
        `${sampleDealsHost}/api/v2/notes/n3/downloads/p1-2`,
        `${sampleDealsHost}/api/v2/notes/n3/parts/elsewhere`,
      ],
    });
  });

  it("reads only a release's sync that carries Brain items, and no more notes than a page may request, each once", async () => {
    const id = await crmConnected();
    const many = Array.from(
      { length: syncPageLimits.requests + 1 },
      (_, at) => `note-${at}`
    );
    await listed(id, "7", many);
    expect({
      deals: await contentOf(id, ["a"], {
        type: "sample-deals/pipeline.deals",
      }),
      fromUrl: await contentOf(id, ["a"], {
        type: `mcp_${"0".repeat(32)}/pipeline-notes`,
      }),
      other: await contentOf(id, ["a"], {
        type: "sample-pipedrive/deals",
        place: "",
      }),
      tooMany: await contentOf(id, many),
      twice: await contentOf(id, ["note-1", "note-1"]),
    }).toStrictEqual({
      deals: "sync.not_found",
      fromUrl: "sync.not_found",
      other: "sync.not_found",
      tooMany: "sync.invalid",
      twice: "sync.invalid",
    });
  });
});
