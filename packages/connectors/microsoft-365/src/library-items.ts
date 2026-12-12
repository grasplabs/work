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
  PlaceChoice,
  PlaceChoices,
} from "@grasp-os/sdk/connector";

import {
  codeOf,
  driveContent,
  drivePage,
  itemId,
  requestsPerRead,
  restart,
} from "./drive-delta.ts";
import type { DriveFeed, DriveFiles } from "./drive-delta.ts";
import { drive, nextOf, positionOf } from "./graph.ts";

// A shared connection's picked SharePoint document libraries, as the
// Brain's items (GRA-1759): each library an admin picked is a place, read
// through its own driveItem delta, every request naming the picked
// library (`/drives/{drive}`, which connect's egress binds to it). It
// reads nothing under `/me`.
//
// It replaced the native sync of the same libraries (GRA-2311), and says
// what that sync said of each item exactly (its ID, the eTag as its
// version, its title, when it changed, who changed it, no readers), so
// the Brain kept every item it held under the same key. It is named
// `libraries`, the name the admins' picks are kept by.
//
// What a place is: a drive whose `driveType` is `documentLibrary`, which
// Graph gives SharePoint's document libraries alone ("OneDrive personal
// drives return `personal`. OneDrive for Business returns `business`.
// SharePoint document libraries return `documentLibrary`",
// https://learn.microsoft.com/en-us/graph/api/resources/drive?view=graph-rest-1.0).
// Every page reads the drive first and refuses any other kind, so a place
// that names someone's OneDrive is never read.
//
// How it reads, and what goes away: the walk of a drive's delta feed
// every declared drive sync shares (drive-delta.ts `drivePage`).
// NEEDS A REAL TENANT TO CONFIRM: that SharePoint honours `token=latest`
// (the page documents it without naming a kind of drive). If it didn't,
// the listing would start from a timestamp token instead, which the page
// documents for SharePoint ("Using a timestamp in place of a token is only
// supported on OneDrive for Business and SharePoint"): the isolate's clock
// a few minutes back, as reading a change again changes nothing.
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
// that it searches "across a SharePoint tenant").

const libraryRoute = "/drives/{drive}";
const deltaRoute = "/drives/{drive}/root/delta";
const itemRoute = "/drives/{drive}/items/{item}";
const contentRoute = "/drives/{drive}/items/{item}/content";
const sitesRoute = "/sites";
const siteDrivesRoute = "/sites/{site}/drives";

const libraryType = "documentLibrary";

const Library = v.object({
  id: v.string(),
  driveType: v.string().nullable().optional(),
});

/**
 * The code Graph's own 404 names for a drive it doesn't have for the
 * account: `{ error: { code: "itemNotFound" } }`.
 * https://learn.microsoft.com/en-us/graph/errors#code-property
 */
const libraryNotFound = "itemNotFound";

/**
 * That `place` is a document library the account can open: its drive, of
 * the library kind. Anything else fails the read before any of it is
 * asked for, one Graph answers 404 `itemNotFound` for (`libraryNotFound`)
 * as gone (`place_gone`). Only Graph's own answer says so: a 404 that
 * names no code or another (an empty or HTML body from something
 * between, a gateway's) fails the read as any, and drops nothing.
 * https://learn.microsoft.com/en-us/graph/api/drive-get?view=graph-rest-1.0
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
    // A drive Graph doesn't have for the account, deleted or out of its
    // reach, is a place gone: connect drops its pick, and the Brain erases
    // what it brought. One it refuses goes on as Graph's refusal, so
    // connect counts the source as refused (`connection.events.refused`)
    // and reads it less often: connecting again may fix that.
    if (
      error instanceof ToolError &&
      codeOf(error) === "not_found" &&
      error.reason === libraryNotFound
    ) {
      throw new ToolError("No such document library for this account", {
        code: "place_gone",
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
 * The picked library `place`'s delta feed: every page reads the library
 * first, before anything of its feed, and its files are read by the
 * connection's Brain audience (GRA-1831), so each file's readers are null,
 * with no request.
 */
const libraryFeed = (api: Api, place: string): DriveFeed => ({
  delta: deltaRoute,
  path: { drive: place },
  headers: {},
  checksFirst: true,
  open: async () => {
    await requireLibrary(api, place);
    return {
      driveId: place,
      readersOf: async (ids) => await Promise.resolve(ids.map(() => null)),
    };
  },
});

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

/** A place the engine takes (`syncPlaceSchema`). */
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
  read: async ({ checkpoint, mode, args }, api) =>
    await drivePage(api, libraryFeed(api, args.place), { checkpoint, mode }),
  content: { read: libraryContent },
});
