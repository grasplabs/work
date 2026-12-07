import {
  brainItem,
  fromBase64,
  sync,
  toBase64,
  ToolError,
  v,
} from "@grasp-os/sdk/connector";
import type {
  Api,
  BrainContent,
  Infer,
  InferInput,
  PlaceChoice,
  PlaceChoices,
  SyncPage,
} from "@grasp-os/sdk/connector";

import {
  codeOf,
  driveContent,
  itemId,
  requestsPerRead,
  restart,
  tokenOf,
} from "./drive-delta.ts";
import type { DriveFiles } from "./drive-delta.ts";
import { drive, nextOf, positionOf } from "./graph.ts";

// A shared connection's picked SharePoint document libraries, as the
// Brain's items (GRA-1759): each library an admin picked is a place, read
// through its own driveItem delta, every request naming the picked
// library (`/drives/{drive}`, which connect's egress binds to it). It
// reads nothing under `/me`.
//
// It replaces library-sync.ts, and keeps what that sync says of each
// item exactly (its ID, the eTag as its version, its title, when it
// changed, who changed it, no readers), so the cutover neither adds the
// Brain's items again nor leaves old ones behind. Until that cutover
// (GRA-2311, which deletes library-sync.ts) it is named
// `libraries-declared`, as no declared sync that lists places may share a
// native sync's name; GRA-2311 renames it to `libraries`, the name the
// admins' picks are kept by. The listing of places below is a copy of
// library-sync.ts's, whose deletion in GRA-2311 leaves this one alone.
//
// What a place is: a drive whose `driveType` is `documentLibrary`, which
// Graph gives SharePoint's document libraries alone ("OneDrive personal
// drives return `personal`. OneDrive for Business returns `business`.
// SharePoint document libraries return `documentLibrary`",
// https://learn.microsoft.com/en-us/graph/api/resources/drive?view=graph-rest-1.0).
// Every page reads the drive first and refuses any other kind, so a place
// that names someone's OneDrive is never read.
//
// How it reads (https://learn.microsoft.com/en-us/graph/api/driveitem-delta?view=graph-rest-1.0):
// a listing takes the delta's latest token first (`token=latest`, "returns
// empty response with latest delta token"), then reads the whole library
// from no token, a Graph page at a time, and ends at that latest token,
// where its changes go on: nothing changed while it went on is missed.
// Changes go on from each delta link's token. Graph's links are never
// followed: only their token is kept. A token Graph no longer knows (410,
// or a 404 to a token) starts a new listing.
// NEEDS A REAL TENANT TO CONFIRM: that SharePoint honours `token=latest`
// (the page documents it without naming a kind of drive). If it didn't,
// the listing would start from a timestamp token instead, which the page
// documents for SharePoint ("Using a timestamp in place of a token is only
// supported on OneDrive for Business and SharePoint"): the isolate's clock
// a few minutes back, as reading a change again changes nothing.
//
// What goes away: an entry with the `deleted` facet, one that is a
// shortcut to another drive's item (`remoteItem`), and one of another
// drive. A change's page names them in `deleted`; a listing leaves them
// out, as it says what there is. Folders are no items: a deleted one's ID
// in `deleted` is one the Brain never held.
//
// Who may read what it brings is the connection's Brain audience, which an
// admin chooses inside Grasp (GRA-1831): the library's permissions are not
// mirrored, so none are read (sparing SharePoint's 5 resource units a
// permissions call costs), and every item's readers are null.
//
// Content is read by ID (`content`, drive-delta.ts), through the read
// action's own routes: the item, for its size and type, then its
// download, which Graph answers with a redirect to the file on SharePoint
// that connect's egress follows once without the token (files.ts
// `drives.items.content.download`).
// Connect's egress binds `{item}` to the IDs asked for, and the place to
// `{drive}`; an item Graph says is now in another drive, or in none, has
// no content here, never another library's bytes.
//
// The places to pick: the SharePoint sites the account can find
// (`GET /sites?search=*`, https://learn.microsoft.com/en-us/graph/api/site-search?view=graph-rest-1.0),
// less personal OneDrive sites, and each site's document libraries
// (`GET /sites/{site}/drives`, https://learn.microsoft.com/en-us/graph/api/drive-list?view=graph-rest-1.0).
// A listing too long for one read goes on after the last site it
// finished, by its ID, in Graph's page of sites, and inside a site under
// way from Graph's position in its drives: every page read is kept.
//
// NEEDS A REAL TENANT TO CONFIRM (not documented by Microsoft): which
// sites `search=*` answers for a delegated account (the page says only
// that it searches "across a SharePoint tenant"); and that a delta token
// read again answers the same entries in the same order (a page split
// below goes on after the last entry it passed, found by its ID and eTag,
// and from the page's start where it isn't found, which reads some again
// but skips none).

const libraryRoute = "/drives/{drive}";
const deltaRoute = "/drives/{drive}/root/delta";
const itemRoute = "/drives/{drive}/items/{item}";
const contentRoute = "/drives/{drive}/items/{item}/content";
const sitesRoute = "/sites";
const siteDrivesRoute = "/sites/{site}/drives";

const libraryType = "documentLibrary";

/**
 * The entries one page passes on at most, and so its records and its
 * deleted IDs: what a page may answer (a sync's 100), asked of Graph as
 * its page size (`$top`), which it may not keep to.
 */
const pageSize = 100;

const Library = v.object({
  id: v.string(),
  driveType: v.string().nullable().optional(),
});

const facet = v.object({}).nullable().optional();

/**
 * One entry of the delta feed
 * (https://learn.microsoft.com/en-us/graph/api/resources/driveitem?view=graph-rest-1.0).
 */
const DeltaEntry = v.object({
  id: v.string().min(1),
  name: v.string().nullable().optional(),
  eTag: v.string().nullable().optional(),
  lastModifiedDateTime: v.string().nullable().optional(),
  file: v
    .object({ mimeType: v.string().nullable().optional() })
    .nullable()
    .optional(),
  deleted: facet,
  remoteItem: facet,
  parentReference: v
    .object({ driveId: v.string().nullable().optional() })
    .nullable()
    .optional(),
  lastModifiedBy: v
    .object({
      user: v
        .object({ id: v.string().nullable().optional() })
        .nullable()
        .optional(),
    })
    .nullable()
    .optional(),
});
type Entry = Infer<typeof DeltaEntry>;

const entryFields =
  "id,name,eTag,lastModifiedDateTime,file,deleted,remoteItem,parentReference,lastModifiedBy";

const DeltaPage = v.object({
  value: v.array(DeltaEntry),
  "@odata.nextLink": v.string().optional(),
  "@odata.deltaLink": v.string().optional(),
});
type Feed = Infer<typeof DeltaPage>;

/**
 * Where a page of Graph's was split: the entry the next sync page starts
 * at (`at`), and the key of the one before it (`key`).
 */
const Split = v.object({ at: v.number().min(1), key: v.string() });
type SplitAt = Infer<typeof Split>;

/**
 * Where a read goes on: a listing from a token of its pages (none: its
 * first) and the latest token taken when it began, where its changes go
 * on; or changes from a token. Either way from where that token's Graph
 * page was split (`after`), if it was.
 */
const Checkpoint = v.union(
  v.object({
    listing: v.object({
      token: v.string().min(1).nullable(),
      began: v.string().min(1),
      after: Split.nullable(),
    }),
  }),
  v.object({
    changes: v.object({
      token: v.string().min(1),
      after: Split.nullable(),
    }),
  })
);
type Position = Infer<typeof Checkpoint>;

/**
 * The position `checkpoint` names: one it can't read, or doesn't recognise
 * as one mode's whole checkpoint (an empty or a mixed one), starts over.
 */
const checkpointPosition = (checkpoint: string): Position => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(checkpoint);
  } catch {
    parsed = undefined;
  }
  const checked = Checkpoint["~standard"].validate(parsed);
  if (checked instanceof Promise || checked.issues !== undefined) {
    throw restart("Not a checkpoint of this sync");
  }
  return checked.value;
};

/**
 * That `place` is a document library the account can open: its drive, of
 * the library kind. Anything else fails the read before any of it is
 * asked for. https://learn.microsoft.com/en-us/graph/api/drive-get?view=graph-rest-1.0
 */
const requireLibrary = async (api: Api, place: string): Promise<void> => {
  let library: Infer<typeof Library>;
  try {
    library = await api.get(libraryRoute, {
      path: { drive: place },
      query: { $select: "id,driveType" },
      returns: Library,
    });
  } catch (error) {
    // A drive Graph doesn't have is no library: the page fails. One it
    // refuses goes on as Graph's refusal, so connect counts the source as
    // refused (`connection.events.refused`) and reads it less often.
    if (codeOf(error) === "not_found") {
      throw new ToolError("No such document library for this account", {
        code: "failed",
      });
    }
    throw error;
  }
  if (library.id !== place || library.driveType !== libraryType) {
    throw new ToolError("Not a SharePoint document library", {
      code: "failed",
    });
  }
};

/**
 * One Graph page of the library's delta feed from `token` (none: from the
 * start), failing as Graph answers.
 */
const deltaOf = async (
  api: Api,
  place: string,
  token: string | null
): Promise<Feed> =>
  await api.get(deltaRoute, {
    path: { drive: place },
    query: {
      token: token ?? undefined,
      $select: entryFields,
      $top: pageSize,
    },
    returns: DeltaPage,
  });

/**
 * One Graph page of the library's delta feed from `token` (none: from the
 * start), starting a new listing where Graph no longer knows the token.
 */
const feedPage = async (
  api: Api,
  place: string,
  token: string | null
): Promise<Feed> => {
  try {
    return await deltaOf(api, place, token);
  } catch (error) {
    // Graph answers a delta token it no longer knows with a 410 Gone, the
    // SDK's `gone`, whatever code it names: the delta page documents
    // `resyncChangesApplyDifferences` and `resyncChangesUploadDifferences`
    // on it; the errors page names `resyncRequired`,
    // `resyncApplyDifferences` and `resyncUploadDifferences` with no
    // status, and none of them on another. A 404 to a token says the same.
    // Without a token, as the rest of a listing's first page reads, there
    // is none to have lost: the page fails, and is read again from there.
    const code = codeOf(error);
    if (token !== null && (code === "gone" || code === "not_found")) {
      throw restart("Graph no longer knows the library's delta token");
    }
    throw error;
  }
};

/**
 * The library's latest delta token: where a listing's changes go on.
 * `latest` is no token the listing kept, so Graph's refusal of it fails
 * the page as Graph answered.
 */
const latestToken = async (api: Api, place: string): Promise<string> => {
  const feed = await deltaOf(api, place, "latest");
  const link = feed["@odata.deltaLink"];
  if (link === undefined) {
    throw new ToolError("Graph's latest delta has no link", { code: "failed" });
  }
  return tokenOf(link);
};

/** An entry's key in its Graph page: its ID and eTag. */
const keyOf = ({ id, eTag }: Entry): string => `${id} ${eTag ?? ""}`;

/**
 * Whether an entry went away from the library: deleted, a shortcut, or
 * another drive's. An entry naming no drive is the library's own: it comes
 * from the library's own delta feed, Graph's itemReference says `driveId`
 * is "only returned if the item is located in a drive", and the delta page
 * says nothing of it being left out; library-sync.ts reads it so, and a
 * reading that dropped such entries would erase items the cutover keeps.
 * Content, which could hand over another drive's bytes, fails closed on
 * it instead (`contentOf`).
 */
const isGone = (place: string, entry: Entry): boolean =>
  (entry.deleted !== undefined && entry.deleted !== null) ||
  (entry.remoteItem !== undefined && entry.remoteItem !== null) ||
  (entry.parentReference?.driveId ?? place).toLowerCase() !==
    place.toLowerCase();

/** A file as the Brain's item. */
const itemOf = (entry: Entry): InferInput<typeof brainItem> => ({
  id: entry.id,
  kind: "file",
  // Missing, either leaves the item out of the page alone.
  version: entry.eTag ?? "",
  changedAt: entry.lastModifiedDateTime ?? "",
  title: entry.name ?? "",
  // The connection's Brain audience reads it (GRA-1831).
  readers: null,
  changedBy: entry.lastModifiedBy?.user?.id?.toLowerCase() ?? null,
  partOf: null,
});

/**
 * What `entries` say, each ID once as its last entry has it ("The same
 * item may appear more than once in a delta feed … You should use the
 * last occurrence you see"): the files there are, and the IDs gone.
 */
const said = (place: string, entries: readonly Entry[]) => {
  const last = new Map(entries.map((entry) => [entry.id, entry]));
  const records: InferInput<typeof brainItem>[] = [];
  const deleted: string[] = [];
  for (const entry of last.values()) {
    if (isGone(place, entry)) {
      deleted.push(entry.id);
    } else if (entry.file !== undefined && entry.file !== null) {
      records.push(itemOf(entry));
    }
  }
  return { records, deleted };
};

/**
 * Where a sync page starts in Graph's page: where it was split, where the
 * entry before it is still the one it was (Graph may say an entry twice in
 * a page, so its key alone could lead back to an earlier one); else after
 * the first entry of that key (a page that shifted), or from the start
 * where none is.
 */
const startOf = (feed: Feed, after: SplitAt | null): number => {
  if (after === null) {
    return 0;
  }
  const before = feed.value[after.at - 1];
  if (before !== undefined && keyOf(before) === after.key) {
    return after.at;
  }
  return feed.value.findIndex((entry) => keyOf(entry) === after.key) + 1;
};

/**
 * The entries of Graph's page a sync page passes on: from where it was
 * split (`after`), at most `pageSize`; and where it splits again, where
 * the page goes on past them.
 */
const portionOf = (feed: Feed, after: SplitAt | null) => {
  const start = startOf(feed, after);
  const end = start + pageSize;
  const entries = feed.value.slice(start, end);
  const last = entries.at(-1);
  return {
    entries,
    rest:
      end < feed.value.length && last !== undefined
        ? { at: end, key: keyOf(last) }
        : null,
  };
};

/** A page of a listing of `place` from `position` (null: its first). */
const listed = async (
  api: Api,
  place: string,
  position: Position | null
): Promise<SyncPage<typeof brainItem>> => {
  // A checkpoint of changes, read as a listing's: the caller asked wrong.
  if (position !== null && !("listing" in position)) {
    throw new Error("Not a listing's checkpoint");
  }
  await requireLibrary(api, place);
  const began = position?.listing.began ?? (await latestToken(api, place));
  const token = position?.listing.token ?? null;
  const feed = await feedPage(api, place, token);
  const { entries, rest } = portionOf(feed, position?.listing.after ?? null);
  // A listing says what there is: what is gone is left out.
  const { records } = said(place, entries);
  const next = feed["@odata.nextLink"];
  const end = next ?? feed["@odata.deltaLink"];
  // A page with neither link is cut short: ending the listing there would
  // erase every item it didn't reach. So is a last page whose delta link
  // carries no token, though the listing's changes go on from `began`.
  if (end === undefined) {
    throw new ToolError("Graph's delta page has no link on", {
      code: "failed",
    });
  }
  const onward = tokenOf(end);
  /** Where the listing goes on: in this Graph page, its next, or its changes. */
  const goOn = (checkpoint: Position) => ({
    records,
    checkpoint: JSON.stringify(checkpoint),
    hasMore: "listing" in checkpoint,
  });
  if (rest !== null) {
    return goOn({ listing: { token, began, after: rest } });
  }
  if (next === undefined) {
    return goOn({ changes: { token: began, after: null } });
  }
  return goOn({ listing: { token: onward, began, after: null } });
};

/** A page of `place`'s changes since `token`. */
const changed = async (
  api: Api,
  place: string,
  { token, after }: { token: string; after: SplitAt | null }
): Promise<SyncPage<typeof brainItem>> => {
  await requireLibrary(api, place);
  const feed = await feedPage(api, place, token);
  const next = feed["@odata.nextLink"];
  const end = next ?? feed["@odata.deltaLink"];
  // Checked before any of the page is passed on: a page cut short, or
  // with a link no token can be read from, passes on none of it.
  if (end === undefined) {
    throw new ToolError("Graph's delta page has no link on", {
      code: "failed",
    });
  }
  const onward = tokenOf(end);
  const { entries, rest } = portionOf(feed, after);
  const { records, deleted } = said(place, entries);
  if (rest !== null) {
    return {
      records,
      deleted,
      checkpoint: JSON.stringify({ changes: { token, after: rest } }),
      hasMore: true,
    };
  }
  return {
    records,
    deleted,
    checkpoint: JSON.stringify({ changes: { token: onward, after: null } }),
    hasMore: next !== undefined,
  };
};

/** The picked library `place`, as its content is read. */
const libraryFiles = (place: string): DriveFiles => ({
  driveId: place,
  routes: { item: itemRoute, content: contentRoute },
  path: { drive: place },
});

/**
 * The content of `ids` (drive-delta.ts `driveContent`), with every
 * request of the call left for it. Exported for connect's test of its
 * deadline alone, which the isolate sets itself and no test can pass.
 */
export const libraryContent = async (
  {
    ids,
    args,
    deadline,
  }: { ids: readonly string[]; args: { place: string }; deadline: number },
  api: Api
): Promise<BrainContent[]> =>
  await driveContent(api, libraryFiles(args.place), {
    ids,
    deadline,
    requests: requestsPerRead,
  });

/** A place the engine takes, as library-sync.ts's choices were (`syncPlaceSchema`). */
const placePattern = /^[^/\\?#%;:\p{Cc}]+$/u;

const isPlace = (id: string): boolean => {
  const checked = drive["~standard"].validate(id);
  return (
    id.length <= 256 &&
    placePattern.test(id) &&
    id !== "." &&
    id !== ".." &&
    id !== "own" &&
    !(checked instanceof Promise) &&
    checked.issues === undefined &&
    checked.value === id
  );
};

const GraphSite = v.object({
  id: v.string(),
  displayName: v.string().nullable().optional(),
  name: v.string().nullable().optional(),
});
type Site = Infer<typeof GraphSite>;

const Sites = v.object({
  value: v.array(GraphSite),
  "@odata.nextLink": v.string().optional(),
});

const Drives = v.object({
  value: v.array(
    v.object({
      id: v.string(),
      name: v.string().nullable().optional(),
      driveType: v.string().nullable().optional(),
    })
  ),
  "@odata.nextLink": v.string().optional(),
});

/** Whether a site is someone's OneDrive, on the `-my` host: no place. */
const isPersonal = (site: Site): boolean =>
  site.id.split(",")[0]?.toLowerCase().endsWith("-my.sharepoint.com") === true;

/**
 * A listing's position: Graph's page of sites (`page`), the last site
 * finished in it (`after`), and the site under way, if any (`site`), with
 * Graph's position in that site's drives (`drivePage`). Every page of
 * drives read is kept at once, so a site with more drives than one read
 * can list goes on where the last read stopped, never from its start.
 */
const ListingPosition = v.object({
  page: v.string().nullable(),
  after: v.string().nullable(),
  site: v.string().nullable(),
  drivePage: v.string().nullable(),
});
type Listing = Infer<typeof ListingPosition>;

/**
 * A listing's cursor: its position as JSON, its UTF-8 in base64url, as a
 * cursor's letters allow (a site's ID may be any text).
 */
const listingCursor = (listing: Listing): string =>
  toBase64(new TextEncoder().encode(JSON.stringify(listing)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");

/** The listing a cursor this sync wrote names; any other starts it over. */
const listingOf = (cursor: string | null): Listing => {
  if (cursor === null) {
    return { page: null, after: null, site: null, drivePage: null };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(
      new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(
        fromBase64(cursor)
      )
    );
  } catch {
    parsed = undefined;
  }
  const checked = ListingPosition["~standard"].validate(parsed);
  if (checked instanceof Promise || checked.issues !== undefined) {
    throw restart("Not a cursor of this listing");
  }
  return checked.value;
};

/** Out of room part-way through a listing. */
class OutOfRoomError extends Error {
  constructor() {
    super("Out of room part-way through a listing");
    this.name = "OutOfRoomError";
  }
}

/** A listing's reads: one GET at a time, while its time and requests last. */
const listingReads = (
  api: Api,
  { deadline, requests }: { deadline: number; requests: number }
) => {
  let left = requests;
  return async <Returns extends typeof Sites | typeof Drives>(
    route: string,
    request: {
      path?: Record<string, string>;
      query: Record<string, string>;
      returns: Returns;
    }
  ): Promise<Infer<Returns>> => {
    if (left <= 0 || Date.now() >= deadline) {
      throw new OutOfRoomError();
    }
    left -= 1;
    // SAFETY: `api.get` checks the answer against `returns`, which is `Returns`.
    return (await api.get(route, request)) as Infer<Returns>;
  };
};
type ListingRead = ReturnType<typeof listingReads>;

/**
 * Lists `site`'s document libraries into `choices`, one page of Graph's
 * at a time, from where `listing` stands in it, keeping each page's
 * libraries and position as soon as the page is read.
 */
const listSite = async (
  get: ListingRead,
  listing: Listing,
  site: Site,
  choices: PlaceChoice[]
): Promise<void> => {
  const within = site.displayName ?? site.name ?? "";
  if (listing.site !== site.id) {
    listing.site = site.id;
    listing.drivePage = null;
  }
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- one page after another
    const answer = await get(siteDrivesRoute, {
      path: { site: site.id },
      query: {
        $select: "id,name,driveType",
        ...positionOf(listing.drivePage ?? undefined),
      },
      returns: Drives,
    });
    for (const library of answer.value) {
      if (library.driveType === libraryType && isPlace(library.id)) {
        choices.push({ place: library.id, title: library.name ?? "", within });
      }
    }
    const next = nextOf(answer["@odata.nextLink"]);
    if (next === null) {
      break;
    }
    listing.drivePage = next;
  }
  listing.after = site.id;
  listing.site = null;
  listing.drivePage = null;
};

/**
 * Lists the document libraries of the SharePoint sites the account can
 * find into `choices`, from where `listing` stands, until Graph's last
 * page of sites or `OutOfRoomError`.
 */
const listSites = async (
  get: ListingRead,
  listing: Listing,
  choices: PlaceChoice[]
): Promise<void> => {
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- one page after another
    const sites = await get(sitesRoute, {
      // The page documents `search` alone.
      query: { search: "*", ...positionOf(listing.page ?? undefined) },
      returns: Sites,
    });
    const start =
      listing.after === null
        ? 0
        : sites.value.findIndex(({ id }) => id === listing.after) + 1;
    for (const site of sites.value.slice(start)) {
      // Someone's OneDrive, or a site no path can name (the egress's own
      // rule for a segment): no libraries of it are offered.
      const named = itemId["~standard"].validate(site.id);
      if (
        isPersonal(site) ||
        named instanceof Promise ||
        named.issues !== undefined
      ) {
        listing.after = site.id;
      } else {
        // oxlint-disable-next-line no-await-in-loop -- one site after another
        await listSite(get, listing, site, choices);
      }
    }
    const next = nextOf(sites["@odata.nextLink"]);
    if (next === null) {
      return;
    }
    listing.page = next;
    listing.after = null;
  }
};

/**
 * The document libraries of the SharePoint sites the account can find, a
 * read at a time, going on from the cursor: after the last site finished,
 * by its ID, in Graph's page of sites, and inside a site under way from
 * Graph's own position in its drives.
 */
const choicesOf = async (
  {
    cursor,
    deadline,
    requests,
  }: { cursor: string | null; deadline: number; requests: number },
  api: Api
): Promise<PlaceChoices> => {
  const listing = listingOf(cursor);
  const from = listingCursor(listing);
  const choices: PlaceChoice[] = [];
  try {
    await listSites(
      listingReads(api, { deadline, requests }),
      listing,
      choices
    );
    return { choices, cursor: null };
  } catch (error) {
    if (!(error instanceof OutOfRoomError)) {
      throw error;
    }
  }
  const at = listingCursor(listing);
  // Nothing moved on: Graph is too slow for one read to take one page.
  if (at === from && choices.length === 0) {
    throw new ToolError("Microsoft 365 didn't answer in time", {
      code: "unavailable",
    });
  }
  return { choices, cursor: at };
};

/** A shared connection's picked document libraries: their files, changes and deletions. */
export const libraryItems = sync({
  description:
    "The files of the SharePoint document libraries an admin picked, with their changes and deletions",
  action: "drives.items.content.download",
  place: drive,
  choices: {
    routes: [`GET ${sitesRoute}`, `GET ${siteDrivesRoute}`],
    list: choicesOf,
  },
  routes: [`GET ${libraryRoute}`, `GET ${deltaRoute}`],
  record: brainItem,
  read: async ({ checkpoint, mode, args }, api) => {
    const position =
      checkpoint === null ? null : checkpointPosition(checkpoint);
    if (mode === "listing") {
      return await listed(api, args.place, position);
    }
    if (position === null || !("changes" in position)) {
      throw new Error("Not a checkpoint of changes");
    }
    return await changed(api, args.place, position.changes);
  },
  content: { read: libraryContent },
});
