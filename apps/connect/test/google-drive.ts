import { scopeRefusal } from "./google-scopes.ts";
import { fakeInternet } from "./internet.ts";
import type { fakeProviders } from "./oauth-provider.ts";

// Google Drive as a shared drive and a person's own My Drive answer it,
// mocked at its host for the Google Workspace connector's syncs of the
// picked shared drives (drive-items.ts) and of the
// person's own Drive (own-drive-items.ts), with Google's OpenID userinfo,
// which says whose the token is. It follows the reference pages:
// each method answers only the query options its page lists, a shared
// drive's files only with `supportsAllDrives`, and a listing of one drive
// only with `corpora=drive`, its `driveId` and `includeItemsFromAllDrives`;
// and it refuses a call the connection's grant doesn't cover, as Google
// does (google-scopes.ts). Each test sets what Google holds (`google`)
// after `reset`.

export const apisHost = "www.googleapis.com";
export const userinfoHost = "openidconnect.googleapis.com";
export const pdf = "application/pdf";

/** Google's standard parameters, which every method takes. */
const standard = new Set(["fields", "alt", "prettyPrint", "quotaUser", "key"]);

/**
 * The query options each method's reference page lists, by path pattern:
 * any other is refused, as an unknown option is a mistake here.
 */
const documented: readonly { path: RegExp; options: readonly string[] }[] = [
  // https://developers.google.com/workspace/drive/api/reference/rest/v3/drives/list
  {
    path: /^\/drive\/v3\/drives$/u,
    options: ["pageSize", "pageToken", "q", "useDomainAdminAccess"],
  },
  // https://developers.google.com/workspace/drive/api/reference/rest/v3/drives/get
  { path: /^\/drive\/v3\/drives\/[^/]+$/u, options: ["useDomainAdminAccess"] },
  // https://developers.google.com/workspace/drive/api/reference/rest/v3/changes/getStartPageToken
  {
    path: /^\/drive\/v3\/changes\/startPageToken$/u,
    options: ["driveId", "supportsAllDrives"],
  },
  // https://developers.google.com/workspace/drive/api/reference/rest/v3/changes/list
  {
    path: /^\/drive\/v3\/changes$/u,
    options: [
      "pageToken",
      "driveId",
      "includeItemsFromAllDrives",
      "supportsAllDrives",
      "includeRemoved",
      "restrictToMyDrive",
      "pageSize",
      "spaces",
      "includeCorpusRemovals",
      "includePermissionsForView",
      "includeLabels",
    ],
  },
  // https://developers.google.com/workspace/drive/api/reference/rest/v3/files/list
  {
    path: /^\/drive\/v3\/files$/u,
    options: [
      "corpora",
      "driveId",
      "includeItemsFromAllDrives",
      "supportsAllDrives",
      "orderBy",
      "pageSize",
      "pageToken",
      "q",
      "spaces",
      "includePermissionsForView",
      "includeLabels",
    ],
  },
  // https://developers.google.com/workspace/drive/api/reference/rest/v3/files/export
  { path: /^\/drive\/v3\/files\/[^/]+\/export$/u, options: ["mimeType"] },
  // https://developers.google.com/workspace/drive/api/reference/rest/v3/files/get
  {
    path: /^\/drive\/v3\/files\/[^/]+$/u,
    options: [
      "acknowledgeAbuse",
      "supportsAllDrives",
      "includePermissionsForView",
      "includeLabels",
    ],
  },
];

/** Google's error answer: its status, and the reason its `errors` name. */
const failure = (status: number, reason?: string, message?: string): Response =>
  Response.json(
    {
      error: {
        code: status,
        message: message ?? reason ?? "Error",
        ...(reason === undefined ? {} : { errors: [{ reason }] }),
      },
    },
    { status }
  );

const badRequest = (): Response => failure(400, "badRequest");
const notFound = (): Response => failure(404, "notFound");

export type DriveFile = Record<string, unknown> & {
  id: string;
  driveId?: string;
};

/** What Google holds, for each test to set. */
export interface Google {
  /** The shared drives the account is a member of, in Google's order. */
  drives: { id: string; name: string }[];
  /** Every file, in listing order: shared drives' (`driveId`) and the account's own. */
  files: DriveFile[];
  /** Each shared drive's change feed, by page token. */
  changes: Record<string, Record<string, unknown>>;
  /** Each file's content, by ID. */
  contents: Record<string, string>;
  /** A file's content as raw bytes, where it is no text, by ID. */
  rawContents: Record<string, Uint8Array>;
  /**
   * The drive or file Google answers for another's ID, by the ID asked
   * for: an answer that isn't the one asked for.
   */
  aliases: Record<string, string>;
  /** IDs of drives and files whose every read Google refuses (403), and that no listing holds. */
  refused: Set<string>;
  /**
   * The ID of the account's My Drive root, which `files.get` answers for
   * its alias `root` and `'root' in parents` names. It is no file of
   * `files`: no listing holds it.
   */
  root: string;
  /**
   * IDs of folders the account can read by ID that a listing of its own
   * corpus leaves out ("Files owned by or shared to the user": one it
   * reaches only through a folder above it).
   */
  unlisted: Set<string>;
  /** How Google refuses a file's download alone, by ID: its status and reason, if it names one. */
  downloadRefusals: Record<string, { status: number; reason?: string }>;
  /** IDs of files whose download Google answers with a redirect to another host. */
  redirected: Set<string>;
  /**
   * What a file is by the time its download is answered, by ID: a file
   * changed, moved or binned while its bytes came.
   */
  changesOnDownload: Record<string, Record<string, unknown>>;
  /** How many of the next change feed reads Google rate limits (403). */
  throttledChanges: number;
  /** How many of the next downloads Google rate limits (403). */
  throttledDownloads: number;
  /**
   * How Google answers a page token, of the change feed or the listing,
   * it no longer takes, by token (`""` for the listing's first page,
   * which sends none): its status.
   */
  gone: Record<string, number>;
  /** How Google answers the next `changes.getStartPageToken`: its status. */
  startFails?: number;
  /** Where the change feed of the account's own files stands, where a test says: else `own-1`. */
  start?: string;
  /** What happens at Google once it answered a listing of the account's own files. */
  listed?: () => void;
  /** Whether files.list says its search was incomplete. */
  incomplete: boolean;
  /**
   * Files a listing of the account's own corpus answers after what its
   * query holds, whatever that says: what Drive should have left out.
   */
  strays: DriveFile[];
  /** How files.list refuses one query (`q`), where a test says: its status and reason. */
  refusedQuery?: { q: string; status: number; reason: string };
  /** How many files a page of the listing holds when no page size is asked. */
  listingPage: number;
  /**
   * The address of the account whose Drive alone holds a file or a shared
   * drive, by its ID: one not named here is in every account's.
   */
  heldBy: Record<string, string>;
  /**
   * How Google answers the next requests to Drive, one each, before
   * anything else: its status, its reason, if it names one, and its
   * message, if not the reason.
   */
  failures: { status: number; reason?: string; message?: string }[];
  /**
   * What Google's userinfo answers, where a test says: else the token's
   * account, its address verified unless the account says otherwise.
   */
  userinfo?: Record<string, unknown>;
  /**
   * Requests to Google (Drive or its userinfo) answered only once a batch
   * of them has all arrived: how many each of the next batches holds.
   * Requests of a batch sent one after another never get an answer.
   */
  together: number[];
  /**
   * How drives.get answers a drive the account doesn't have, where a test
   * says: else as Drive does, 404 `notFound`.
   */
  missingDrive?: () => Response;
}

export const google: Google = {
  drives: [],
  files: [],
  changes: {},
  contents: {},
  rawContents: {},
  aliases: {},
  refused: new Set(),
  root: "my-drive",
  unlisted: new Set(),
  downloadRefusals: {},
  redirected: new Set(),
  changesOnDownload: {},
  throttledChanges: 0,
  throttledDownloads: 0,
  gone: {},
  incomplete: false,
  strays: [],
  listingPage: 100,
  heldBy: {},
  failures: [],
  together: [],
};

/** How many requests of the batch `together` holds now have arrived. */
let arrived = 0;

/** Moves on once a batch has all arrived, or the fake is reset. */
let batches = 0;

/** Answers every request held back, as all of its batch had arrived. */
const release = (): void => {
  arrived = 0;
  batches += 1;
};

/**
 * Waits, where `together` holds a batch, until all of it has arrived. Each
 * request waits in its own request's context: workerd runs nothing of one
 * request's on a promise another request settles.
 */
const allArrived = async (): Promise<void> => {
  const [batch] = google.together;
  if (batch === undefined) {
    return;
  }
  const mine = batches;
  arrived += 1;
  if (arrived >= batch) {
    google.together = google.together.slice(1);
    release();
  }
  for (;;) {
    if (batches !== mine) {
      return;
    }
    // oxlint-disable-next-line no-await-in-loop -- until the rest of the batch arrives
    await scheduler.wait(1);
  }
};

export const sales = { id: "drive-sales", name: "Sales" };
export const legal = { id: "drive-legal", name: "Legal" };

/** A file of a shared drive. */
export const fileIn = (
  driveId: string,
  id: string,
  fields: Record<string, unknown> = {}
): DriveFile => ({
  id,
  name: `${id}.pdf`,
  mimeType: pdf,
  size: "8",
  modifiedTime: "2026-11-10T09:00:00.000Z",
  version: "3",
  driveId,
  lastModifyingUser: { emailAddress: "Owner@Acme.test" },
  // A link Google gives, to a host nothing may send to.
  webContentLink: `https://drive.usercontent.example/download?id=${id}`,
  ...fields,
});

/** A file of the connected account's own My Drive. */
export const ownFile: DriveFile = {
  id: "own-notes",
  name: "Notes",
  mimeType: pdf,
  size: "8",
  modifiedTime: "2026-11-10T09:00:00.000Z",
  version: "1",
  ownedByMe: true,
};

export const reset = (): void => {
  google.drives = [sales, legal];
  google.files = [
    fileIn(sales.id, "price-list"),
    fileIn(sales.id, "contract"),
    fileIn(legal.id, "nda"),
    ownFile,
  ];
  // Nothing changed yet in either drive since its feed's start.
  google.changes = Object.fromEntries(
    [sales.id, legal.id].map((id) => [
      `${id}-1`,
      { newStartPageToken: `${id}-1`, changes: [] },
    ])
  );
  google.contents = {
    "price-list": "Coffee 3.20",
    contract: "%PDF-1.7",
    nda: "secret",
    "own-notes": "my own notes",
  };
  google.rawContents = {};
  google.aliases = {};
  google.refused = new Set();
  google.root = "my-drive";
  google.unlisted = new Set();
  google.downloadRefusals = {};
  google.redirected = new Set();
  google.changesOnDownload = {};
  google.throttledChanges = 0;
  google.throttledDownloads = 0;
  google.gone = {};
  google.startFails = undefined;
  google.start = undefined;
  google.listed = undefined;
  google.incomplete = false;
  google.strays = [];
  google.refusedQuery = undefined;
  google.listingPage = 100;
  google.heldBy = {};
  google.failures = [];
  google.userinfo = undefined;
  google.together = [];
  google.missingDrive = undefined;
  release();
};

/** Whether a call asked for shared drives' items, as Drive requires to give them. */
const allDrives = (url: URL): boolean =>
  url.searchParams.get("supportsAllDrives") === "true";

/** A page of `items` from `pageToken`, `pageSize` at a time. */
const paged = <Item>(url: URL, items: readonly Item[], fallback: number) => {
  const size = Number(url.searchParams.get("pageSize") ?? fallback);
  const from = Number(url.searchParams.get("pageToken") ?? 0);
  return {
    page: items.slice(from, from + size),
    next: from + size < items.length ? String(from + size) : undefined,
  };
};

/**
 * Whether the account at `address` has the file or shared drive `id` in
 * its Drive (`heldBy`).
 */
const holds = (address: string | undefined, id: string): boolean =>
  !Object.hasOwn(google.heldBy, id) || google.heldBy[id] === address;

/**
 * Whether `file` matches one clause of a query, as Drive's search terms
 * read it (https://developers.google.com/workspace/drive/api/guides/ref-search-terms),
 * for the clauses the syncs send: undefined for any other.
 */
const matchesClause = (
  file: DriveFile,
  clause: string
): boolean | undefined => {
  const parent = /^'(?<parent>[^']+)' in parents$/u.exec(clause)?.groups
    ?.parent;
  if (parent !== undefined) {
    // "The alias root can be used to refer to the root folder anywhere a
    // file ID is provided."
    const id = parent === "root" ? google.root : parent;
    return Array.isArray(file.parents) && file.parents.includes(id);
  }
  const type = /^mimeType (?<is>!?=) '(?<mimeType>[^']+)'$/u.exec(
    clause
  )?.groups;
  if (type !== undefined) {
    return (file.mimeType === type.mimeType) === (type.is === "=");
  }
  if (clause === "trashed = false") {
    return file.trashed !== true;
  }
  if (clause === "'me' in owners") {
    return file.ownedByMe === true;
  }
  // "contains", for a name: a match of the start of one of its words, in
  // any case. In a string, a backslash escapes the next character.
  const named = /^name contains '(?<text>(?:[^'\\]|\\.)+)'$/u
    .exec(clause)
    ?.groups?.text?.replaceAll(/\\(?<character>.)/gu, "$<character>");
  if (named !== undefined) {
    return String(file.name)
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .some((word) => word.startsWith(named.toLowerCase()));
  }
  return undefined;
};

/**
 * The files of the account's own corpus a query other than the listing of
 * its own files holds, clause by clause: what it can list (no shared
 * drive's, none refused, none left out of the listing). Undefined for a
 * query with a clause the fake doesn't read.
 */
const queried = (
  q: string,
  address: string | undefined
): DriveFile[] | undefined => {
  // One clause in parentheses is that clause.
  const clauses = q
    .split(" and ")
    .map(
      (clause) => /^\((?<inner>.*)\)$/u.exec(clause)?.groups?.inner ?? clause
    );
  const visible = google.files.filter(
    (file) =>
      file.driveId === undefined &&
      holds(address, file.id) &&
      !google.refused.has(file.id) &&
      !google.unlisted.has(file.id)
  );
  const matched = visible.map((file) =>
    clauses.map((clause) => matchesClause(file, clause))
  );
  return matched.some((each) => each.includes(undefined))
    ? undefined
    : visible.filter((_, index) =>
        (matched[index] ?? []).every((each) => each === true)
      );
};

/**
 * `files` in the order `orderBy` asks for: by "modifiedTime" ascending, or
 * with `desc` the latest first. Any other sort key leaves the order Drive
 * holds them in.
 */
const sorted = (files: DriveFile[], orderBy: string): DriveFile[] => {
  const order = /^modifiedTime(?<desc> desc)?$/u.exec(orderBy)?.groups;
  return order === undefined
    ? files
    : files.toSorted(
        (a, b) =>
          String(a.modifiedTime).localeCompare(String(b.modifiedTime)) *
          (order.desc === undefined ? 1 : -1)
      );
};

/** The `strays` a listing of `corpora` answers: none of a shared drive. */
const straysIn = (corpora: string): DriveFile[] =>
  corpora === "drive" ? [] : google.strays;

/** The clauses of the syncs' listing of the account's own files (own-drive-items.ts). */
const ownListing: ReadonlySet<string> = new Set([
  "'me' in owners",
  "trashed = false",
  "mimeType != 'application/vnd.google-apps.folder'",
]);

/** Whether `q` lists the account's own files by the syncs' clauses alone. */
const listsOwn = (q: string): boolean =>
  q.includes("'me' in owners") &&
  q.split(" and ").every((clause) => ownListing.has(clause));

/**
 * files.list, as Drive answers it for the corpus asked for. The listing
 * of the account's own files by the syncs' clauses (`listsOwn`) answers
 * every file it owns, what its query leaves out too, so the code's own
 * hold on them is what is tested; any other query of the account's corpus
 * is read clause by clause. A listing of that corpus answers the `strays`
 * after what it holds.
 */
const listing = (url: URL, address: string | undefined): Response => {
  const corpora = url.searchParams.get("corpora") ?? "user";
  const driveId = url.searchParams.get("driveId");
  const token = url.searchParams.get("pageToken");
  const gone = google.gone[token ?? ""];
  if (gone !== undefined) {
    return failure(gone);
  }
  if (corpora === "drive") {
    // "The `driveId` must be specified in the request."
    if (
      driveId === null ||
      !allDrives(url) ||
      url.searchParams.get("includeItemsFromAllDrives") !== "true"
    ) {
      return badRequest();
    }
    if (!google.drives.some(({ id }) => id === driveId && holds(address, id))) {
      return notFound();
    }
  }
  const q = url.searchParams.get("q") ?? "";
  if (google.refusedQuery?.q === q) {
    return failure(google.refusedQuery.status, google.refusedQuery.reason);
  }
  const own = corpora === "drive" || listsOwn(q);
  const found = own
    ? google.files.filter(
        (file) =>
          holds(address, file.id) &&
          (corpora === "drive"
            ? file.driveId === driveId
            : file.ownedByMe === true)
      )
    : queried(q, address);
  if (found === undefined) {
    return badRequest();
  }
  const files = [
    ...sorted(found, url.searchParams.get("orderBy") ?? ""),
    ...straysIn(corpora),
  ];
  // Google may answer fewer than asked ("Partial or empty result pages
  // are possible even before the end of the files list").
  const size = Math.min(
    google.listingPage,
    Number(url.searchParams.get("pageSize") ?? 100)
  );
  const from = Number(token ?? 0);
  return Response.json({
    files: files.slice(from, from + size),
    ...(from + size < files.length
      ? { nextPageToken: String(from + size) }
      : {}),
    ...(google.incomplete ? { incompleteSearch: true } : {}),
  });
};

/** files.list, then what happens at Google once a listing of the account's own files was answered. */
const listingThen = (url: URL, address: string | undefined): Response => {
  const answer = listing(url, address);
  if (listsOwn(url.searchParams.get("q") ?? "")) {
    google.listed?.();
  }
  return answer;
};

/** Why `url` asks for a query option its method's page doesn't list, if it does. */
const undocumented = (url: URL): Response | undefined => {
  const method = documented.find((each) => each.path.test(url.pathname));
  if (method === undefined) {
    return notFound();
  }
  const unknown = [...url.searchParams.keys()].filter(
    (name) => !method.options.includes(name) && !standard.has(name)
  );
  return unknown.length > 0 ? badRequest() : undefined;
};

/** drives.list and drives.get. */
const drivesCall = (url: URL, address: string | undefined): Response => {
  const path = url.pathname;
  if (path === "/drive/v3/drives") {
    const token = url.searchParams.get("pageToken");
    if (token !== null && !/^\d+$/u.test(token)) {
      return badRequest();
    }
    const { page, next } = paged(
      url,
      google.drives.filter(({ id }) => holds(address, id)),
      10
    );
    return Response.json({
      drives: page,
      ...(next === undefined ? {} : { nextPageToken: next }),
    });
  }
  const id = decodeURIComponent(path.slice("/drive/v3/drives/".length));
  if (google.refused.has(id)) {
    return failure(403, "insufficientFilePermissions");
  }
  return google.drives.some((drive) => drive.id === id)
    ? Response.json({ id: google.aliases[id] ?? id })
    : (google.missingDrive ?? notFound)();
};

/** changes.getStartPageToken and changes.list. */
const changesCall = (url: URL): Response => {
  if (url.pathname === "/drive/v3/changes/startPageToken") {
    const driveId = url.searchParams.get("driveId");
    if (driveId !== null && !allDrives(url)) {
      return badRequest();
    }
    const fails = google.startFails;
    google.startFails = undefined;
    if (fails !== undefined) {
      return failure(fails);
    }
    return Response.json({
      startPageToken:
        driveId === null ? (google.start ?? "own-1") : `${driveId}-1`,
    });
  }
  if (google.throttledChanges > 0) {
    google.throttledChanges -= 1;
    return failure(403, "rateLimitExceeded");
  }
  // "The token for continuing a previous list request": required.
  const token = url.searchParams.get("pageToken") ?? "";
  if (token === "") {
    return badRequest();
  }
  const gone = google.gone[token];
  if (gone !== undefined) {
    return failure(gone);
  }
  const page = google.changes[token];
  return page === undefined ? notFound() : Response.json(page);
};

/** A file's bytes or export, as Drive answers its download. */
const download = (id: string, file: DriveFile): Response => {
  const content = google.rawContents[id] ?? google.contents[id];
  if (content === undefined) {
    return notFound();
  }
  const refusal = google.downloadRefusals[id];
  if (refusal !== undefined) {
    return failure(refusal.status, refusal.reason);
  }
  if (google.throttledDownloads > 0) {
    google.throttledDownloads -= 1;
    return failure(403, "rateLimitExceeded");
  }
  if (google.redirected.has(id)) {
    return new Response(null, {
      status: 302,
      headers: { location: `https://drive.usercontent.example/${id}` },
    });
  }
  const after = google.changesOnDownload[id];
  if (after !== undefined) {
    google.files = google.files.map((each) =>
      each === file ? { ...each, ...after } : each
    );
  }
  return new Response(content);
};

/** files.get, its bytes, and files.export. */
const fileCall = (url: URL): Response => {
  const [encoded = "", exported] = url.pathname
    .slice("/drive/v3/files/".length)
    .split("/");
  const id = decodeURIComponent(encoded);
  // The root, by its alias: none of `files`.
  if (id === "root" && exported === undefined) {
    return google.refused.has(id)
      ? failure(403, "insufficientFilePermissions")
      : Response.json({ id: google.root, inheritedPermissionsDisabled: false });
  }
  const answered = google.aliases[id] ?? id;
  const file = google.files.find((each) => each.id === answered);
  // A shared drive's file is there only for a call that supports them.
  if (
    file === undefined ||
    (file.driveId !== undefined && exported === undefined && !allDrives(url))
  ) {
    return notFound();
  }
  if (google.refused.has(id)) {
    return failure(403, "insufficientFilePermissions");
  }
  if (exported === "export" || url.searchParams.get("alt") === "media") {
    return download(id, file);
  }
  return Response.json(file);
};

/**
 * Drive on the fake internet, for every test of the file that calls it,
 * after the OAuth providers (`fakeProviders`), whose grants it reads.
 */
export const googleDrive = (providers: ReturnType<typeof fakeProviders>) => {
  const internet = fakeInternet(async (request, url) => {
    if (url.hostname === userinfoHost || url.hostname === apisHost) {
      await allArrived();
    }
    const refused = scopeRefusal(providers, request, url);
    if (refused !== undefined) {
      return refused;
    }
    if (url.hostname === userinfoHost && url.pathname === "/v1/userinfo") {
      const token =
        request.headers.get("authorization")?.replace(/^Bearer /u, "") ?? "";
      const account = providers.state.holders.get(token);
      if (account === undefined) {
        return failure(401, "authError");
      }
      return Response.json(
        google.userinfo ?? {
          sub: account.subject,
          email: account.email,
          email_verified: account.emailVerified ?? true,
        }
      );
    }
    if (url.hostname !== apisHost) {
      return notFound();
    }
    const wrong = undocumented(url);
    if (wrong !== undefined) {
      return wrong;
    }
    const failing = google.failures.shift();
    if (failing !== undefined) {
      return failure(failing.status, failing.reason, failing.message);
    }
    // Whose token it is: each account's Drive holds its own (`heldBy`).
    const address = providers.state.holders.get(
      request.headers.get("authorization")?.replace(/^Bearer /u, "") ?? ""
    )?.email;
    const path = url.pathname;
    if (path.startsWith("/drive/v3/drives")) {
      return drivesCall(url, address);
    }
    if (path.startsWith("/drive/v3/changes")) {
      return changesCall(url);
    }
    return path === "/drive/v3/files"
      ? listingThen(url, address)
      : fileCall(url);
  });
  /** What reached Google, as paths with their query. */
  const sentToGoogle = () =>
    internet.sent
      .filter(({ host }) => host === apisHost)
      .map(({ path }) => new URL(`https://${apisHost}${path}`));
  return { internet, sentToGoogle };
};
