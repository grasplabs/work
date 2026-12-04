import {
  auth,
  defineConnector,
  event,
  page,
  tool,
  v,
} from "../../src/connector/connector.ts";
import type { Api, Infer } from "../../src/connector/connector.ts";

// A CRM connector shaped as Pipedrive's API v2 is, with one event: a deal
// won, read by polling the deals its `deals.list` tool lists, updated
// since the cursor's time. A test fixture: no release connector declares
// events yet.

export const dealsHost = "api.deals.test";

const status = v.enum(["open", "won", "lost"]);

const Deal = v.object({
  id: v.number().integer(),
  title: v.string(),
  status,
  pipeline_id: v.number().integer(),
  update_time: v.string(),
  won_time: v.string().nullable(),
});

const DealsAnswer = v.object({
  data: v.array(Deal),
  additional_data: v.object({ next_cursor: v.string().nullable() }),
});

const listDeals = tool({
  description: "Lists deals",
  readOnly: true,
  reach: "company",
  routes: ["GET /deals"],
  args: {
    status: status.optional(),
    pipeline_id: v.number().integer().optional(),
    updated_since: v.string().optional(),
    sort_by: v.enum(["id", "update_time"]).optional(),
    sort_direction: v.enum(["asc", "desc"]).optional(),
    limit: v.number().integer().min(1).max(500).optional(),
    cursor: v.string().optional(),
  },
  returns: page(Deal),
  handler: async (args, api) => {
    const { data, additional_data: more } = await api.get("/deals", {
      query: args,
      returns: DealsAnswer,
    });
    return { items: data, next: more.next_cursor };
  },
});

const updateDeal = tool({
  description: "Updates a deal",
  readOnly: false,
  reach: "company",
  routes: ["PATCH /deals/{id}"],
  args: { id: v.string(), title: v.string() },
  returns: Deal,
  handler: async ({ id, title }, api) => {
    const { data } = await api.patch("/deals/{id}", {
      path: { id },
      body: { title },
      returns: v.object({ data: Deal }),
    });
    return data;
  },
});

/**
 * Where a poll of won deals goes on from: the update time it has passed
 * deals up to, and the deals of exactly that time it has passed, which an
 * "updated since" listing lists again; and while a listing goes on over
 * pages, the time it lists from and the vendor's next page of it.
 *
 * A deal's ID is a whole number, of at most 16 digits, so its entry in
 * `seen` takes at most 19 bytes: a cursor holds some 200 deals of one
 * second within its 4 KiB, which keeps their IDs as they are. A vendor
 * whose IDs are longer, or have no bound, keeps a digest of each instead
 * (the connectors guide shows how).
 */
const Position = v.object({
  since: v.string(),
  seen: v.array(v.string()),
  listing: v.object({ since: v.string(), page: v.string() }).optional(),
});
type Place = Infer<typeof Position>;
type DealRecord = Infer<typeof Deal>;

/** The position a cursor names; null for one that names none. */
const positionOf = (cursor: string): Place | null => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(cursor);
  } catch {
    return null;
  }
  const checked = Position["~standard"].validate(parsed);
  return checked.issues === undefined ? checked.value : null;
};

/** A page of the won deals updated since `since`, oldest first. */
const wonSince = async (
  api: Api,
  pipeline: number | undefined,
  since: string,
  pageToken?: string
) =>
  await api.get("/deals", {
    query: {
      status: "won",
      pipeline_id: pipeline,
      updated_since: since,
      sort_by: "update_time",
      sort_direction: "asc",
      limit: 50,
      cursor: pageToken,
    },
    returns: DealsAnswer,
  });

/**
 * `position` moved past `deals`, listed oldest first, and the deals it
 * hadn't passed yet: one of its own time it hasn't seen, or a later one.
 * The vendor writes every time alike (`2026-12-01T09:00:00Z`), so times
 * compare as text.
 */
const past = (position: Place, deals: readonly DealRecord[]) => {
  let { since, seen } = position;
  const fresh: DealRecord[] = [];
  for (const deal of deals) {
    const id = String(deal.id);
    if (deal.update_time > since) {
      since = deal.update_time;
      seen = [id];
      fresh.push(deal);
    } else if (deal.update_time === since && !seen.includes(id)) {
      seen = [...seen, id];
      fresh.push(deal);
    }
  }
  return { fresh, position: { since, seen } };
};

/** `position` moved past every page of won deals from `pageToken` on. */
const pastAll = async (
  api: Api,
  pipeline: number | undefined,
  position: Place,
  pageToken?: string
): Promise<Place> => {
  const { data, additional_data: more } = await wonSince(
    api,
    pipeline,
    position.since,
    pageToken
  );
  const moved = past(position, data).position;
  return more.next_cursor === null
    ? moved
    : await pastAll(api, pipeline, moved, more.next_cursor);
};

/**
 * Now: past every won deal there is, so none of them is passed on. The
 * newest one's time, then every deal of that time (and any won since).
 */
const now = async (api: Api, pipeline: number | undefined): Promise<Place> => {
  const {
    data: [newest],
  } = await api.get("/deals", {
    query: {
      status: "won",
      pipeline_id: pipeline,
      sort_by: "update_time",
      sort_direction: "desc",
      limit: 1,
    },
    returns: DealsAnswer,
  });
  return newest === undefined
    ? { since: "1970-01-01T00:00:00Z", seen: [] }
    : await pastAll(api, pipeline, { since: newest.update_time, seen: [] });
};

/** A won deal as an event: won, reopened and won again is won twice. */
const wonEvent = (deal: DealRecord) =>
  deal.won_time === null
    ? []
    : [
        {
          id: String(deal.id),
          version: deal.won_time,
          timestamp: deal.won_time,
          data: { id: deal.id, title: deal.title, wonAt: deal.won_time },
        },
      ];

export const dealWon = event({
  description: "A deal is won",
  action: "deals.list",
  args: { pipeline_id: v.number().integer().optional() },
  payload: v.object({
    id: v.number().integer(),
    title: v.string(),
    wonAt: v.string(),
  }),
  poll: async ({ cursor, args }, api) => {
    const position = cursor === null ? null : positionOf(cursor);
    // From now; or, from a cursor it can't read again, from now saying
    // that what lay between was skipped.
    if (position === null) {
      return {
        events: [],
        cursor: JSON.stringify(await now(api, args.pipeline_id)),
        hasMore: false,
        ...(cursor === null ? {} : { truncated: true }),
      };
    }
    const listing = position.listing ?? { since: position.since };
    const { data, additional_data: more } = await wonSince(
      api,
      args.pipeline_id,
      listing.since,
      position.listing?.page
    );
    const { fresh, position: next } = past(position, data);
    return {
      events: fresh.flatMap(wonEvent),
      cursor: JSON.stringify(
        more.next_cursor === null
          ? next
          : {
              ...next,
              listing: { since: listing.since, page: more.next_cursor },
            }
      ),
      hasMore: more.next_cursor !== null,
    };
  },
});

export const deals = defineConnector({
  name: "deals",
  title: "Deals",
  hosts: [dealsHost],
  base: "/api/v2",
  auth: auth.apiKey({
    header: "x-api-token",
    account: { url: `https://${dealsHost}/api/v2/users/me`, id: "/data/id" },
  }),
  // The vendor answers a 403 `api_disabled` when its API is switched off
  // for the app.
  errors: {
    isServiceOff: (answered, code) =>
      answered === 403 && code === "api_disabled",
  },
  tools: { "deals.list": listDeals, "deals.update": updateDeal },
  events: { "deal.won": dealWon },
});
