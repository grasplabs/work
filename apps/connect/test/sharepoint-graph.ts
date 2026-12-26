import { fakeInternet } from "./internet.ts";

// Microsoft Graph as SharePoint's document libraries answer it, mocked at
// its host for the Microsoft 365 connector's sync of them
// (library-items.ts), and SharePoint's storage a file's
// download is redirected to. It follows the reference pages: each call
// answers only the query options its page lists, and a `$select` only of
// the resource's properties. Each test sets what SharePoint holds
// (`sharePoint`) after `reset`.

export const graphHost = "graph.microsoft.com";
export const storageHost = "acme.sharepoint.com";

/** The query options each call's reference page lists, by path pattern. */
const documented: readonly { path: RegExp; options: readonly string[] }[] = [
  // https://learn.microsoft.com/en-us/graph/api/site-search?view=graph-rest-1.0
  // (and the `$skiptoken` of Graph's own next link).
  { path: /^\/v1\.0\/sites$/u, options: ["search", "$skiptoken"] },
  // https://learn.microsoft.com/en-us/graph/api/drive-list?view=graph-rest-1.0
  {
    path: /^\/v1\.0\/sites\/[^/]+\/drives$/u,
    options: ["$expand", "$select", "$skiptoken", "$top", "$orderby"],
  },
  // https://learn.microsoft.com/en-us/graph/api/drive-get?view=graph-rest-1.0
  { path: /^\/v1\.0\/drives\/[^/]+$/u, options: ["$select"] },
  // https://learn.microsoft.com/en-us/graph/api/driveitem-delta?view=graph-rest-1.0
  {
    path: /^\/v1\.0\/drives\/[^/]+\/root\/delta$/u,
    options: ["token", "$select", "$expand", "$top"],
  },
  // https://learn.microsoft.com/en-us/graph/api/driveitem-get?view=graph-rest-1.0
  {
    path: /^\/v1\.0\/drives\/[^/]+\/items\/[^/]+$/u,
    options: ["$expand", "$select"],
  },
  // https://learn.microsoft.com/en-us/graph/api/driveitem-get-content?view=graph-rest-1.0
  { path: /^\/v1\.0\/drives\/[^/]+\/items\/[^/]+\/content$/u, options: [] },
];

/** The drive resource's properties, for a `$select` of a drive. */
const driveProperties = new Set([
  "createdBy",
  "createdDateTime",
  "description",
  "driveType",
  "id",
  "lastModifiedBy",
  "lastModifiedDateTime",
  "name",
  "owner",
  "quota",
  "sharepointIds",
  "system",
  "webUrl",
]);

/** The driveItem resource's properties, for a `$select` of an item. */
const driveItemProperties = new Set([
  "audio",
  "bundle",
  "content",
  "createdBy",
  "createdDateTime",
  "cTag",
  "deleted",
  "description",
  "eTag",
  "file",
  "fileSystemInfo",
  "folder",
  "id",
  "image",
  "lastModifiedBy",
  "lastModifiedDateTime",
  "location",
  "malware",
  "name",
  "package",
  "parentReference",
  "pendingOperations",
  "photo",
  "publication",
  "remoteItem",
  "root",
  "searchResult",
  "shared",
  "sharepointIds",
  "size",
  "specialFolder",
  "video",
  "webDavUrl",
  "webUrl",
]);

const invalid = (): Response =>
  Response.json({ error: { code: "invalidRequest" } }, { status: 400 });

const itemNotFound = (): Response =>
  Response.json({ error: { code: "itemNotFound" } }, { status: 404 });

const accessDenied = (): Response =>
  Response.json({ error: { code: "accessDenied" } }, { status: 403 });

export type Entry = Record<string, unknown> & { id: string };

export interface Library {
  id: string;
  name: string;
  driveType: string;
}

/**
 * One token's page of a drive's delta feed: its entries, and either the
 * token of its next page (`next`, Graph's `@odata.nextLink`) or the one
 * its delta link carries (`end`); with neither, a page cut short.
 */
export interface FeedPage {
  entries: Entry[];
  end?: string;
  next?: string;
}

/** What SharePoint holds, for each test to set. */
export interface SharePoint {
  /** The sites a search finds, a page at a time. */
  sitePages: { id: string; displayName: string }[][];
  /** Each site's drives. */
  drives: Record<string, Library[]>;
  /**
   * How many of a site's drives Graph answers a page, as it may ("The
   * service may return fewer"): all of them when unset.
   */
  drivesPerPage?: number;
  /**
   * Each drive's delta feed, by token: `""` for none, `latest` for what
   * `token=latest` answers (no entries, and the latest token).
   */
  feeds: Record<string, Record<string, FeedPage>>;
  /** Each file's bytes, by ID. */
  contents: Record<string, string>;
  /** A file's size where Graph says another than its bytes', by ID. */
  sizes: Record<string, number>;
  /** IDs of drives, or of items and their downloads, Graph refuses (403). */
  refused: Set<string>;
  /** IDs whose download alone Graph refuses (403): a file blocked from download. */
  blocked: Set<string>;
  /** Graph rejects the connection token on this file's download. */
  expired: Set<string>;
  /**
   * IDs of deleted items Graph answers as its delta last said them, the
   * `deleted` facet included, rather than as not found.
   */
  answersDeleted: Set<string>;
  /** How many of the next delta reads Graph rate limits (429). */
  throttledDeltas: number;
  /**
   * How Graph answers a delta token it no longer knows, by token: its
   * status, and its error page, or no body at all without one.
   */
  gone: Record<string, { status: number; error?: Record<string, unknown> }>;
}

export const sharePoint: SharePoint = {
  sitePages: [],
  drives: {},
  feeds: {},
  contents: {},
  sizes: {},
  refused: new Set(),
  blocked: new Set(),
  expired: new Set(),
  answersDeleted: new Set(),
  throttledDeltas: 0,
  gone: {},
};

/** Graph's clock, as its `Date` header gives it. */
const graphDate = "Tue, 17 Nov 2026 10:00:00 GMT";
/** When a listing began, by Graph's clock, as a timestamp token. */
export const listedAt = "2026-11-17T10:00:00Z";

export const salesSite = "acme.sharepoint.com,1111,2222";
export const legalSite = "acme.sharepoint.com,3333,4444";
export const personalSite = "acme-my.sharepoint.com,5555,6666";

export const salesDocs: Library = {
  id: "b!sales-docs",
  name: "Documents",
  driveType: "documentLibrary",
};
export const salesContracts: Library = {
  id: "b!sales-contracts",
  name: "Contracts",
  driveType: "documentLibrary",
};
export const legalDocs: Library = {
  id: "b!legal-docs",
  name: "Documents",
  driveType: "documentLibrary",
};
/** The connected account's own OneDrive, on its personal site. */
export const ownOneDrive: Library = {
  id: "b!own-onedrive",
  name: "OneDrive",
  driveType: "business",
};

/** A file in `library`. */
export const fileIn = (
  library: Library,
  id: string,
  fields: Record<string, unknown> = {}
): Entry => ({
  id,
  name: `${id}.pdf`,
  eTag: `"{${id}},1"`,
  lastModifiedDateTime: "2026-11-10T09:00:00Z",
  size: 8,
  file: { mimeType: "application/pdf" },
  parentReference: { driveId: library.id },
  lastModifiedBy: { user: { id: "5D33DD65-0000-4000-8000-000000000001" } },
  ...fields,
});

/**
 * Two sites, and a personal one, each library with its root folder and a
 * file, listed whole from no token, its changes from `t1` on, which the
 * listing, its catch-up from when it began and `token=latest` end at.
 */
export const reset = (): void => {
  sharePoint.drivesPerPage = undefined;
  sharePoint.sitePages = [
    [
      { id: salesSite, displayName: "Sales" },
      { id: personalSite, displayName: "Owner's OneDrive" },
    ],
    [{ id: legalSite, displayName: "Legal" }],
  ];
  sharePoint.drives = {
    [salesSite]: [salesDocs, salesContracts],
    [legalSite]: [legalDocs],
    [personalSite]: [ownOneDrive],
  };
  sharePoint.feeds = Object.fromEntries(
    [salesDocs, salesContracts, legalDocs, ownOneDrive].map((library) => [
      library.id,
      {
        "": {
          entries: [
            { id: `${library.id}-root`, name: "root", root: {}, folder: {} },
            fileIn(library, `${library.id}-file`),
          ],
          end: "t1",
        },
        latest: { entries: [], end: "t1" },
        [listedAt]: { entries: [], end: "t1" },
        t1: { entries: [], end: "t1" },
      },
    ])
  );
  sharePoint.contents = Object.fromEntries(
    [salesDocs, salesContracts, legalDocs, ownOneDrive].map(({ id }) => [
      `${id}-file`,
      `bytes of ${id}`,
    ])
  );
  sharePoint.sizes = {};
  sharePoint.refused = new Set();
  sharePoint.blocked = new Set();
  sharePoint.expired = new Set();
  sharePoint.answersDeleted = new Set();
  sharePoint.throttledDeltas = 0;
  sharePoint.gone = {};
};

const selectsOnly = (url: URL, properties: ReadonlySet<string>): boolean =>
  (url.searchParams.get("$select") ?? "")
    .split(",")
    .every((name) => name === "" || properties.has(name));

/** A library's drive, by ID, wherever it is. */
const libraryOf = (id: string): Library | undefined =>
  Object.values(sharePoint.drives)
    .flat()
    .find((library) => library.id === id);

const deltaPage = (driveId: string, url: URL): Response => {
  if (!selectsOnly(url, driveItemProperties)) {
    return invalid();
  }
  if (sharePoint.throttledDeltas > 0) {
    sharePoint.throttledDeltas -= 1;
    return Response.json(
      { error: { code: "activityLimitReached" } },
      { status: 429, headers: { "retry-after": "7" } }
    );
  }
  const token = url.searchParams.get("token") ?? "";
  const gone = sharePoint.gone[token];
  if (gone !== undefined) {
    return gone.error === undefined
      ? new Response(null, { status: gone.status })
      : Response.json({ error: gone.error }, { status: gone.status });
  }
  const at = sharePoint.feeds[driveId]?.[token];
  if (at === undefined) {
    // "the service returns an HTTP 410 Gone error with an error response
    // containing one of the error codes below"
    return Response.json(
      { error: { code: "resyncChangesApplyDifferences" } },
      { status: 410 }
    );
  }
  const base = `https://${graphHost}/v1.0/drives/${driveId}/root`;
  return Response.json(
    {
      value: at.entries,
      ...(at.next === undefined
        ? {}
        : { "@odata.nextLink": `${base}/delta?token=${at.next}` }),
      ...(at.next === undefined && at.end !== undefined
        ? { "@odata.deltaLink": `${base}/delta?(token='${at.end}')` }
        : {}),
    },
    { headers: { date: graphDate } }
  );
};

/** Whether `url` asks only for query options its call's page lists. */
const isDocumented = (url: URL): boolean => {
  const call = documented.find((each) => each.path.test(url.pathname));
  if (call === undefined) {
    return false;
  }
  // OData's option names are case-insensitive (`$skipToken`, `$skiptoken`).
  const known = new Set(call.options.map((name) => name.toLowerCase()));
  return [...url.searchParams.keys()].every((name) =>
    known.has(name.toLowerCase())
  );
};

/** A page of the sites a search finds, with Graph's next link while more are left. */
const siteSearch = (url: URL): Response => {
  if (url.searchParams.get("search") === null) {
    return invalid();
  }
  const page = Number(url.searchParams.get("$skiptoken") ?? 0);
  const next = page + 1 < sharePoint.sitePages.length;
  return Response.json({
    value: sharePoint.sitePages[page] ?? [],
    ...(next
      ? {
          "@odata.nextLink": `https://${graphHost}/v1.0/sites?search=*&$skiptoken=${page + 1}`,
        }
      : {}),
  });
};

/**
 * An item of `library` as its delta last said it, unless deleted since
 * and not one Graph answers deleted (`answersDeleted`).
 */
const itemIn = (library: Library, item: string): Entry | undefined => {
  const said = Object.values(sharePoint.feeds[library.id] ?? {})
    .flatMap(({ entries }) => entries)
    .filter(({ id }) => id === item);
  const last = said.at(-1);
  return last === undefined ||
    (last.deleted !== undefined && !sharePoint.answersDeleted.has(item))
    ? undefined
    : last;
};

/** An item, as `GET /drives/{drive}/items/{item}` answers it. */
const itemCall = (library: Library, item: string, url: URL): Response => {
  const found = itemIn(library, item);
  if (sharePoint.refused.has(item)) {
    return accessDenied();
  }
  if (found === undefined || !selectsOnly(url, driveItemProperties)) {
    return found === undefined ? itemNotFound() : invalid();
  }
  const bytes = sharePoint.contents[item];
  return Response.json({
    ...found,
    size:
      sharePoint.sizes[item] ??
      (bytes === undefined ? 0 : new TextEncoder().encode(bytes).byteLength),
  });
};

/** A drive's own calls: the drive, its delta, an item, an item's content. */
const driveCall = (library: Library, rest: string, url: URL): Response => {
  if (rest === "") {
    if (sharePoint.refused.has(library.id)) {
      return accessDenied();
    }
    return selectsOnly(url, driveProperties)
      ? Response.json({
          // Drive IDs compare without case: Graph may answer another one.
          id: library.id.toUpperCase(),
          driveType: library.driveType,
        })
      : invalid();
  }
  if (rest === "/root/delta") {
    return deltaPage(library.id, url);
  }
  const { item, content } =
    /^\/items\/(?<item>[^/]+)(?<content>\/content)?$/u.exec(rest)?.groups ?? {};
  if (item === undefined) {
    return itemNotFound();
  }
  if (content === undefined) {
    return itemCall(library, decodeURIComponent(item), url);
  }
  if (sharePoint.expired.has(item)) {
    return Response.json(
      { error: { code: "InvalidAuthenticationToken" } },
      { status: 401 }
    );
  }
  if (sharePoint.refused.has(item) || sharePoint.blocked.has(item)) {
    return accessDenied();
  }
  if (sharePoint.contents[item] !== undefined) {
    // Graph redirects to the file on SharePoint, as it does.
    return Response.redirect(`https://${storageHost}/download/${item}`, 302);
  }
  return itemNotFound();
};

/** A site's drives, or a drive's own calls. */
const siteOrDriveCall = (url: URL): Response => {
  const [, kind = "", id = "", rest = ""] =
    /^\/v1\.0\/(?<kind>sites|drives)\/(?<id>[^/]+)(?<rest>\/.*)?$/u.exec(
      url.pathname
    ) ?? [];
  const decoded = decodeURIComponent(id);
  if (kind === "sites" && rest === "/drives") {
    const drives = sharePoint.drives[decoded];
    if (drives === undefined || !selectsOnly(url, driveProperties)) {
      return itemNotFound();
    }
    // Graph's position in the site's drives, as its next link carries it.
    const from = Number(url.searchParams.get("$skiptoken") ?? 0);
    const size = sharePoint.drivesPerPage ?? drives.length;
    const next = from + size;
    return Response.json({
      value: drives.slice(from, next),
      ...(next < drives.length
        ? {
            "@odata.nextLink": `https://${graphHost}/v1.0/sites/${encodeURIComponent(decoded)}/drives?$select=id,name,driveType&$skiptoken=${next}`,
          }
        : {}),
    });
  }
  const library = libraryOf(decoded);
  return kind === "drives" && library !== undefined
    ? driveCall(library, rest, url)
    : itemNotFound();
};

/**
 * Graph and SharePoint's storage on the fake internet, for every test of
 * the file that calls it, after the OAuth providers (`fakeProviders`).
 */
export const sharePointGraph = () => {
  const internet = fakeInternet((_request, url) => {
    if (url.hostname === storageHost) {
      const content =
        sharePoint.contents[url.pathname.slice("/download/".length)];
      return content === undefined ? itemNotFound() : new Response(content);
    }
    if (url.hostname !== graphHost) {
      return itemNotFound();
    }
    if (!isDocumented(url)) {
      return documented.some((each) => each.path.test(url.pathname))
        ? invalid()
        : itemNotFound();
    }
    return url.pathname === "/v1.0/sites"
      ? siteSearch(url)
      : siteOrDriveCall(url);
  });
  /** What reached Graph, by path. */
  const sentToGraph = () =>
    internet.sent
      .filter(({ host }) => host === graphHost)
      .map(({ path }) => path.split("?")[0] ?? "");
  return { internet, sentToGraph };
};
