/**
 * Pipedrive's deals, kept in step as a sync, carried by the generated
 * `deals.list` (tools.gen.ts), which has no resource: the sync reads
 * every deal the connection may, and takes no place. A test fixture:
 * connect's tests poll it end to end (declared-syncs.test.ts).
 *
 * A listing lists deals by ID, a page of 100 at a time, Pipedrive's own
 * cursor between pages; changes list the deals updated since a time,
 * deleted ones too (Pipedrive keeps those 30 days), oldest first. Before
 * its first page a listing reads the time of the deal updated last, so
 * its changes go on from there and miss nothing changed while it went on.
 * "Updated since" lists the deals of that very time again: a sync may
 * read a record again, which changes nothing, so the checkpoint keeps the
 * time alone, never the deals seen at it, and stays small however many
 * deals change in one second.
 */
import { sync, ToolError, v } from "@grasp-os/sdk/connector";
import type { Api, Infer, SyncPage } from "@grasp-os/sdk/connector";

/** A deal, as the sync keeps it: what tells it apart, never free-form fields. */
const Deal = v.object({
  id: v.string(),
  title: v.string(),
  status: v.string(),
  pipeline_id: v.number().integer().nullable(),
  stage_id: v.number().integer().nullable(),
  owner_id: v.number().integer().nullable(),
  value: v.number().nullable(),
  currency: v.string().nullable(),
  add_time: v.string().nullable(),
  update_time: v.string().nullable(),
  close_time: v.string().nullable(),
  expected_close_date: v.string().nullable(),
});

/** Pipedrive's page of deals, as far as the sync reads it. */
const DealsAnswer = v.object({
  data: v
    .array(
      v.object({
        id: v.number().integer(),
        title: v.string().optional(),
        status: v.string().optional(),
        is_deleted: v.boolean().optional(),
        pipeline_id: v.number().integer().optional(),
        stage_id: v.number().integer().optional(),
        owner_id: v.number().integer().optional(),
        value: v.number().optional(),
        currency: v.string().optional(),
        add_time: v.string().optional(),
        update_time: v.string().nullable().optional(),
        close_time: v.string().nullable().optional(),
        expected_close_date: v.string().nullable().optional(),
      })
    )
    .optional(),
  additional_data: v
    .object({ next_cursor: v.string().nullable().optional() })
    .optional(),
});
type PipedriveDeal = NonNullable<Infer<typeof DealsAnswer>["data"]>[number];

/** Where a listing goes on from: its next page, and the time its changes start from. */
const ListingPosition = v.object({
  listing: v.object({ since: v.string(), page: v.string() }),
});

/**
 * Where changes go on from: the time, and while they go on over pages,
 * Pipedrive's next page and the latest time read so far.
 */
const ChangesPosition = v.object({
  since: v.string(),
  changes: v.object({ page: v.string(), latest: v.string() }).optional(),
});
type Changes = Infer<typeof ChangesPosition>;

/** One mode's checkpoint, whole: an empty or mixed one is neither. */
const Position = v.union(ListingPosition, ChangesPosition);
type Place = Infer<typeof Position>;

/** Before every deal: where changes start from with none yet. */
const start = "1970-01-01T00:00:00Z";

const perPage = 100;

/**
 * The position `checkpoint` names. One it can't parse or doesn't
 * recognise as one mode's, whole, such as one an older version of the
 * sync wrote, can't be gone on from: the sync starts over (`restart`).
 */
const positionOf = (checkpoint: string): Place => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(checkpoint);
  } catch {
    parsed = undefined;
  }
  const checked = Position["~standard"].validate(parsed);
  if (checked.issues !== undefined) {
    throw new ToolError("Not a checkpoint of Pipedrive's deals", {
      code: "restart",
    });
  }
  return checked.value;
};

const recordOf = (deal: PipedriveDeal): Infer<typeof Deal> => ({
  id: String(deal.id),
  title: deal.title ?? "",
  status: deal.status ?? "",
  pipeline_id: deal.pipeline_id ?? null,
  stage_id: deal.stage_id ?? null,
  owner_id: deal.owner_id ?? null,
  value: deal.value ?? null,
  currency: deal.currency ?? null,
  add_time: deal.add_time ?? null,
  update_time: deal.update_time ?? null,
  close_time: deal.close_time ?? null,
  expected_close_date: deal.expected_close_date ?? null,
});

/** Whether Pipedrive says `deal` is deleted. */
const gone = (deal: PipedriveDeal): boolean =>
  deal.is_deleted === true || deal.status === "deleted";

/** The time of the deal updated last, or `start` for none. */
const lastUpdate = async (api: Api): Promise<string> => {
  const { data = [] } = await api.get("/deals", {
    query: { sort_by: "update_time", sort_direction: "desc", limit: 1 },
    returns: DealsAnswer,
  });
  return data[0]?.update_time ?? start;
};

/** A page of the listing, from where `listing` left off, or the first. */
const listed = async (
  api: Api,
  listing: Infer<typeof ListingPosition>["listing"] | undefined
): Promise<SyncPage<typeof Deal>> => {
  const since = listing?.since ?? (await lastUpdate(api));
  const { data = [], additional_data: more } = await api.get("/deals", {
    query: {
      sort_by: "id",
      sort_direction: "asc",
      limit: perPage,
      cursor: listing?.page,
    },
    returns: DealsAnswer,
  });
  const page = more?.next_cursor ?? null;
  return {
    records: data.map(recordOf),
    checkpoint: JSON.stringify(
      page === null ? { since } : { listing: { since, page } }
    ),
    hasMore: page !== null,
  };
};

/**
 * The deals updated since `since`, from Pipedrive's `page`. A time
 * Pipedrive no longer answers changes from (`since_expired`, as a vendor
 * expires a change token) can't be gone on from: the sync starts over.
 */
const changesFrom = async (api: Api, since: string, page?: string) => {
  try {
    return await api.get("/deals", {
      query: {
        status: "open,won,lost,deleted",
        updated_since: since,
        sort_by: "update_time",
        sort_direction: "asc",
        limit: perPage,
        cursor: page,
      },
      returns: DealsAnswer,
    });
  } catch (error) {
    if (error instanceof ToolError && error.reason === "since_expired") {
      throw new ToolError("Pipedrive no longer answers changes from then", {
        code: "restart",
      });
    }
    throw error;
  }
};

/** A page of the changes since `position`'s time. */
const changed = async (
  api: Api,
  { since, changes }: Changes
): Promise<SyncPage<typeof Deal>> => {
  const { data = [], additional_data: more } = await changesFrom(
    api,
    since,
    changes?.page
  );
  // Pipedrive writes every time alike (`2026-12-01T09:00:00Z`), so times
  // compare as text.
  let latest = changes?.latest ?? since;
  for (const { update_time: time } of data) {
    if (time !== null && time !== undefined && time > latest) {
      latest = time;
    }
  }
  const page = more?.next_cursor ?? null;
  return {
    records: data.filter((deal) => !gone(deal)).map(recordOf),
    deleted: data.filter(gone).map(({ id }) => String(id)),
    checkpoint: JSON.stringify(
      page === null ? { since: latest } : { since, changes: { page, latest } }
    ),
    hasMore: page !== null,
  };
};

export const deals = sync({
  description: "Pipedrive's deals",
  action: "deals.list",
  record: Deal,
  handler: async ({ api, checkpoint, mode }) => {
    const position = checkpoint === null ? null : positionOf(checkpoint);
    // A whole checkpoint of the other mode is the caller's mistake: it fails.
    if (mode === "listing") {
      if (position !== null && !("listing" in position)) {
        throw new Error("Not a listing's checkpoint");
      }
      return await listed(api, position?.listing);
    }
    if (position === null || !("since" in position)) {
      throw new Error("Not a checkpoint of changes");
    }
    return await changed(api, position);
  },
});
