import { connectAccount, ownAccount, someone } from "./connect.ts";
import { fakeInternet } from "./internet.ts";
import type { fakeProviders } from "./oauth-provider.ts";

// A person's OneDrive as Microsoft Graph serves it, for the tests of both
// syncs of it: the native one (onedrive-sync.ts) and the declared one
// (onedrive-items.ts), so each test of the cutover can run both against
// one drive.

export const graphHost = "graph.microsoft.com";
export const storageHost = "acme-my.sharepoint.com";
export const drivePath = "/v1.0/me/drive";
export const deltaPath = `${drivePath}/root/delta`;
export const driveId = "b!own-drive";

export type Entry = Record<string, unknown> & { id: string };

/** What the person's OneDrive holds, for each test to set. */
export interface Drive {
  /** The Entra object ID of the drive's owner, as the drive names it. */
  owner: string;
  /** The connected person's Entra object ID, in lower case. */
  person: string;
  /** Its `driveType`: a work account's `business`, or `personal`. */
  type: string;
  /** How the feed's delta link carries its token. */
  deltaLinkForm: "parenthesised" | "query";
  /** A path answered only after `ms`. */
  slow?: { path: string; ms: number };
  /** The delta feed: each token's entries, and the token after them. */
  feed: Record<string, { entries: Entry[]; end: string }>;
  /** The token `token=latest` answers with: where the feed is now. */
  latest: string;
  /** The most entries Graph puts in a page, and whether it takes `$top`. */
  graphPage: number;
  honoursTop: boolean;
  /** Each item's permissions, by ID; none: Graph has no such item. */
  permissions: Record<string, unknown[]>;
  /** Each file's bytes, by ID. */
  contents: Record<string, string>;
  /** Answers every request instead, when it answers. */
  answer?: (url: URL) => Response | Promise<Response | undefined> | undefined;
  /**
   * Requests to Graph answered only once a batch of them has all arrived:
   * how many each of the next batches holds. Requests of a batch sent one
   * after another never get an answer. The person's own `/me` is the
   * sign-in's fake's, and in none.
   */
  together: number[];
}

/** The first listing's token: none. */
export const start = "";

/** Graph's clock, as its `Date` header gives it. */
const graphDate = "Tue, 17 Nov 2026 10:00:00 GMT";

/**
 * The timestamp token of when a listing began, by Graph's clock: where the
 * native sync's catch-up reads from, and the token `token=latest` answers
 * unless a test says otherwise, so one feed serves both syncs' catch-up.
 */
export const listedAt = "2026-11-17T10:00:00Z";

export const drive: Drive = {
  owner: "",
  person: "",
  type: "business",
  deltaLinkForm: "parenthesised",
  feed: {},
  latest: listedAt,
  graphPage: 200,
  honoursTop: true,
  permissions: {},
  contents: {},
  together: [],
};

/** How many requests of the batch `together` holds now have arrived. */
let arrived = 0;

/** Moves on once a batch has all arrived, or the fake is reset. */
let batches = 0;

/**
 * Waits, where `together` holds a batch, until all of it has arrived. Each
 * request waits in its own request's context: workerd runs nothing of one
 * request's on a promise another request settles.
 */
const allArrived = async (): Promise<void> => {
  const [batch] = drive.together;
  if (batch === undefined) {
    return;
  }
  const mine = batches;
  arrived += 1;
  if (arrived >= batch) {
    drive.together = drive.together.slice(1);
    arrived = 0;
    batches += 1;
  }
  for (;;) {
    if (batches !== mine) {
      return;
    }
    // oxlint-disable-next-line no-await-in-loop -- until the rest of the batch arrives
    await scheduler.wait(1);
  }
};

/**
 * The connected person's Entra object ID, in lower case, as both syncs
 * name the owner: the reader of every file of theirs.
 */
export const ownerId = (): string => drive.person;

export const reset = (owner: string): void => {
  drive.owner = owner;
  drive.person = owner.toLowerCase();
  drive.type = "business";
  drive.deltaLinkForm = "parenthesised";
  drive.slow = undefined;
  drive.feed = {};
  drive.latest = listedAt;
  drive.graphPage = 200;
  drive.honoursTop = true;
  drive.permissions = {};
  drive.contents = {};
  drive.answer = undefined;
  drive.together = [];
  arrived = 0;
  batches += 1;
};

/**
 * The driveItem properties Graph knows (the driveItem resource page): a
 * `$select` of anything else is refused, as Graph refuses it.
 */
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

/** The feed's delta link to `token`, in the form the drive writes it. */
const deltaLinkTo = (token: string): string =>
  drive.deltaLinkForm === "query"
    ? `https://${graphHost}${deltaPath}?token=${token}`
    : `https://${graphHost}${deltaPath}?(token='${token}')`;

/**
 * One page of the feed from a token: as many entries as Graph puts in a
 * page (`$top` where it takes it) from where the token's `skip` says, with
 * a next link while more are left, in the unquoted `delta(token=…)` form
 * of Microsoft's delta page, and the delta link at the end, in its
 * `delta?(token='…')` form or the `?token=` form. `token=latest` answers
 * no entries and the latest token.
 */
const feedPage = (url: URL): Response => {
  const selected = (url.searchParams.get("$select") ?? "").split(",");
  if (selected.some((name) => name !== "" && !driveItemProperties.has(name))) {
    return Response.json(
      { error: { code: "invalidRequest" } },
      { status: 400 }
    );
  }
  if (url.searchParams.get("token") === "latest") {
    return Response.json(
      { value: [], "@odata.deltaLink": deltaLinkTo(drive.latest) },
      { headers: { date: graphDate } }
    );
  }
  const [token = "", skip = "0"] = (url.searchParams.get("token") ?? "").split(
    "~"
  );
  const at = drive.feed[token];
  if (at === undefined) {
    return Response.json(
      { error: { code: "resyncRequired" } },
      { status: 410 }
    );
  }
  const asked = url.searchParams.get("$top");
  const top =
    drive.honoursTop && asked !== null
      ? Math.min(Number(asked), drive.graphPage)
      : drive.graphPage;
  const from = Number(skip);
  const value = at.entries.slice(from, from + top);
  const more = from + top < at.entries.length;
  return Response.json(
    {
      value,
      ...(more
        ? {
            "@odata.nextLink": `https://${graphHost}${deltaPath}(token=${token}~${from + top})`,
          }
        : { "@odata.deltaLink": deltaLinkTo(at.end) }),
    },
    { headers: { date: graphDate } }
  );
};

/**
 * An item as Graph reads it on its own: its last entry in the feed, the
 * feed's tokens in the order they were set; none once deleted.
 */
const itemOf = (id: string): Entry | undefined => {
  const entries = Object.values(drive.feed).flatMap(({ entries: each }) =>
    each.filter((entry) => entry.id === id)
  );
  const last = entries.at(-1);
  return last === undefined || last.deleted !== undefined ? undefined : last;
};

/**
 * The rights Graph's reference pages list for what the syncs read of a
 * person's own drive, of those Grasp asks for: drive-get, driveitem-delta,
 * driveitem-get and driveitem-get-content take `Files.Read` at least
 * (https://learn.microsoft.com/en-us/graph/api/driveitem-delta?view=graph-rest-1.0).
 */
const fileRights = [
  "files.read",
  "files.readwrite",
  "files.read.all",
  "files.readwrite.all",
];

/**
 * Graph's 403 for a token that holds none of the call's rights, so a sync
 * that needs more than the class its read action is in fails here, not in
 * a client's tenant.
 */
const refusal = (
  providers: ReturnType<typeof fakeProviders>,
  request: Request,
  url: URL
): Response | undefined => {
  if (url.hostname !== graphHost || !url.pathname.startsWith(drivePath)) {
    return undefined;
  }
  const token =
    request.headers.get("authorization")?.replace(/^Bearer /u, "") ?? "";
  const granted = new Set(
    (providers.state.holders.get(token)?.granted ?? "")
      .split(" ")
      .map((each) =>
        each.replace(/^https:\/\/graph\.microsoft\.com\//u, "").toLowerCase()
      )
  );
  return fileRights.some((each) => granted.has(each))
    ? undefined
    : Response.json({ error: { code: "accessDenied" } }, { status: 403 });
};

const notFound = (): Response =>
  Response.json({ error: { code: "itemNotFound" } }, { status: 404 });

/** What Graph answers of the person's own drive, past the delta feed. */
const driveAnswer = (path: string): Response => {
  if (path === drivePath) {
    return Response.json({
      id: driveId,
      driveType: drive.type,
      owner: { user: { id: drive.owner, displayName: "Owner" } },
    });
  }
  const [, id = "", what] =
    /^\/v1\.0\/me\/drive\/items\/(?<id>[^/]+)(?:\/(?<what>[a-z]+))?$/u.exec(
      path
    ) ?? [];
  if (what === undefined) {
    const found = itemOf(decodeURIComponent(id));
    return found === undefined ? notFound() : Response.json(found);
  }
  if (what === "permissions") {
    const permissions = drive.permissions[id];
    return permissions === undefined
      ? notFound()
      : Response.json({ value: permissions });
  }
  if (what === "content" && drive.contents[id] !== undefined) {
    // Graph redirects to the file on SharePoint, as it does.
    return Response.redirect(`https://${storageHost}/download/${id}`, 302);
  }
  return notFound();
};

/**
 * The drive at Graph's host, and its files' bytes at SharePoint's, for
 * every test of the file; `providers` must be made first.
 */
export const oneDriveGraph = (providers: ReturnType<typeof fakeProviders>) => {
  const internet = fakeInternet(async (request, url) => {
    if (url.hostname === graphHost) {
      await allArrived();
    }
    if (drive.slow?.path === url.pathname) {
      await scheduler.wait(drive.slow.ms);
    }
    const answered = await drive.answer?.(url);
    if (answered !== undefined) {
      return answered;
    }
    if (url.hostname === storageHost) {
      const id = url.pathname.slice("/download/".length);
      const content = drive.contents[id];
      return content === undefined
        ? new Response(null, { status: 404 })
        : new Response(content);
    }
    if (url.hostname !== graphHost) {
      return new Response(null, { status: 404 });
    }
    const refused = refusal(providers, request, url);
    if (refused !== undefined) {
      return refused;
    }
    return url.pathname === deltaPath
      ? feedPage(url)
      : driveAnswer(url.pathname);
  });
  /** What reached Graph. */
  const sentToGraph = () =>
    internet.sent.filter(({ host }) => host === graphHost);
  return { internet, sentToGraph };
};

export const colleague = "5d33dd65-0000-4000-8000-000000000002";
export const sales = "5d33dd65-0000-4000-8000-0000000000aa";

/**
 * Someone's own Microsoft account, connected with `classes` (the
 * defaults: none named), their drive emptied and owned by them: the
 * connection, and who. Graph's `/me` answers the account's Entra object
 * ID, its subject (oauth-provider.ts), so the drive's owner is that ID.
 */
export const connected = async (
  providers: ReturnType<typeof fakeProviders>,
  classes?: ("read-own" | "change-own")[]
) => {
  // An Entra object ID of their own, as Graph names one, and before
  // every other ID the tests name, in the order readers are listed.
  const person = {
    ...someone(),
    accounts: [
      {
        provider: "microsoft" as const,
        subject: `0${crypto.randomUUID().slice(1)}`,
      },
    ],
  };
  const account = ownAccount(person);
  reset(account.subject);
  const id = await connectAccount(
    providers,
    person,
    account,
    classes === undefined ? {} : { classes }
  );
  return { id, person };
};

/** A file in the person's drive. */
export const file = (
  id: string,
  fields: Record<string, unknown> = {}
): Entry => ({
  id,
  name: `${id}.pdf`,
  eTag: `"{${id}},1"`,
  lastModifiedDateTime: "2026-11-10T09:00:00Z",
  size: 8,
  file: { mimeType: "application/pdf" },
  parentReference: { driveId, id: "root-id" },
  lastModifiedBy: { user: { id: ownerId().toUpperCase() } },
  ...fields,
});

/** The drive's owner alone, as its item's permissions name them. */
export const ownerOnly = (): unknown[] => [
  { id: "o", roles: ["owner"], grantedToV2: { user: { id: ownerId() } } },
];
