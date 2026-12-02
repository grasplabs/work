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

/** Where a poll of won deals goes on from: a time, and a page of it. */
const Position = v.object({ since: v.string(), page: v.string().optional() });

/** The position a cursor names; null for one that names none. */
const positionOf = (cursor: string): Infer<typeof Position> | null => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(cursor);
  } catch {
    return null;
  }
  const checked = Position["~standard"].validate(parsed);
  return checked.issues === undefined ? checked.value : null;
};

/** From now: the newest deal's update time, so nothing before it comes. */
const now = async (api: Api): Promise<string> => {
  const { data } = await api.get("/deals", {
    query: { sort_by: "update_time", sort_direction: "desc", limit: 1 },
    returns: DealsAnswer,
  });
  return JSON.stringify({
    since: data[0]?.update_time ?? "1970-01-01T00:00:00Z",
  });
};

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
    if (cursor === null) {
      return { events: [], cursor: await now(api), hasMore: false };
    }
    const position = positionOf(cursor);
    // A cursor it can't read again is no place to go on from: from now,
    // saying what lay between was skipped.
    if (position === null) {
      return {
        events: [],
        cursor: await now(api),
        hasMore: false,
        truncated: true,
      };
    }
    const { data, additional_data: more } = await api.get("/deals", {
      query: {
        status: "won",
        pipeline_id: args.pipeline_id,
        updated_since: position.since,
        sort_by: "update_time",
        sort_direction: "asc",
        limit: 50,
        cursor: position.page,
      },
      returns: DealsAnswer,
    });
    const won = data.flatMap((deal) =>
      deal.won_time === null
        ? []
        : [
            {
              id: String(deal.id),
              // A deal won, reopened and won again is won twice.
              version: deal.won_time,
              timestamp: deal.won_time,
              data: { id: deal.id, title: deal.title, wonAt: deal.won_time },
            },
          ]
    );
    // Updated since is inclusive: the last deal comes again next time,
    // under the same event ID, which the caller passes on once.
    const since = data.at(-1)?.update_time ?? position.since;
    return more.next_cursor === null
      ? { events: won, cursor: JSON.stringify({ since }), hasMore: false }
      : {
          events: won,
          cursor: JSON.stringify({ ...position, page: more.next_cursor }),
          hasMore: true,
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
  tools: { "deals.list": listDeals, "deals.update": updateDeal },
  events: { "deal.won": dealWon },
});
