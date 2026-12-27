import { ToolError, v } from "@grasp-os/sdk/connector";
import type { Api, VendorErrors } from "@grasp-os/sdk/connector";

// Microsoft Graph, as this connector's tools reach it: graph.microsoft.com,
// through connect's egress, which adds the token and lets through only the
// called tool's routes (threat model R9, Q11).
//
// Addressing. Every route names its resources by ID, one path segment
// each: `/users/{mailbox}/messages/{message}`, `/drives/{drive}/items/{item}`.
// Graph's path addressing (`/root:/folder/file.pdf:`) isn't used for
// anything a call names: a path value would carry `/` and `:`, which the
// egress refuses in a parameter, and one template couldn't bind it. Mail
// and calendars go through `/users/{mailbox}`, so the egress binds every
// request to the mailbox a call's capability names: a call for one mailbox
// can't reach another. Files go through `/drives/{drive}`, a OneDrive or a
// SharePoint document library alike, bound the same way, and SharePoint
// lists through `/sites/{site}`. What is the person's own alone (their To
// Do, OneNote, Teams chats and meetings) goes through `/me`.
//
// Batch (`/$batch`) is never declared, and the egress strips method
// override headers. None of the endpoints used echoes request headers into
// its answer (the token would reach this code if one did): Graph's answers
// carry its own `request-id` and `client-request-id`, which this code
// doesn't send.

export const graphHost = "graph.microsoft.com";

/** Graph's v1.0 API: every route is under it. */
export const graphBase = "/v1.0";

/**
 * Where a download may be redirected to: Graph answers a file's `/content`
 * with a redirect to a pre-authenticated URL on the tenant's SharePoint
 * (`<tenant>.sharepoint.com`, `<tenant>-my.sharepoint.com` for OneDrive),
 * which connect's egress follows once, without the token.
 */
export const downloadHosts = ["*.sharepoint.com"];

/** A property of an object, if `value` is one. */
const propertyOf = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null
    ? Reflect.get(value, name)
    : undefined;

/**
 * How Graph's error answers read: `{ error: { code } }`, whose code
 * (`ErrorItemNotFound`) is passed on, never its message. 409 (a conflict)
 * and 413 refuse a request as not valid, besides 400 and 422.
 */
export const graphErrors = {
  code: (body) => {
    const code = propertyOf(propertyOf(body, "error"), "code");
    return typeof code === "string" ? code : undefined;
  },
  invalid: [400, 409, 413, 422],
} satisfies VendorErrors;

/**
 * A Graph ID (a message's, an event's, an item's, a list's) or a
 * well-known folder name (`inbox`): one path segment.
 */
export const graphId = v.string().min(1).max(512).segment();

/** A mailbox: its address (`invoices@example.com`) or its user ID. */
export const mailbox = v.string().min(1).max(256).segment();

/**
 * What each mail tool's description says of its mailbox, as no argument
 * carries words of its own: a chat's agent names it by its address alone
 * (connect's calls/mailboxes.ts), and Graph's `me` is a path of its own, never
 * a mailbox here.
 */
export const mailboxNamed =
  "Name the mailbox by its email address, such as name@company.com: me isn't taken.";

/** A drive: a OneDrive's or a SharePoint document library's ID, `b!...`. */
export const drive = v.string().min(3).max(256).segment();

/**
 * Whether Graph's `driveId` names the drive `inDrive`, whatever its case:
 * Graph's own pages write one ID in more than one.
 */
export const isSameDrive = (
  driveId: string | null | undefined,
  inDrive: string
): boolean => driveId?.toLowerCase() === inDrive.toLowerCase();

/**
 * An OData string literal of `text`: in single quotes, each one in it
 * doubled (OData's ABNF, `SQUOTE-in-string`).
 */
export const odataString = (text: string): string =>
  `'${text.replaceAll("'", "''")}'`;

/** How many items a page holds: Graph's `$top`. */
export const top = v.number().integer().min(1).max(50).optional();

/** Where a list goes on: a previous page's `next`, with the same arguments. */
export const next = v.string().min(1).max(4096).optional();

/** A page of a Graph collection, as Graph answers it. */
export const graphPage = <Item extends Parameters<typeof v.array>[0]>(
  item: Item
) =>
  v.object({
    value: v.array(item),
    "@odata.nextLink": v.string().optional(),
  });

/**
 * The names of the query parameters that carry Graph's position in a
 * collection: `$skip` and `$skiptoken`, or as some collections write it,
 * `skipToken`. A next page is asked for on the tool's own route, with the
 * tool's own query and only these taken from Graph's `@odata.nextLink`:
 * the link is never followed as a URL.
 */
const positionParameter = /^\$?skip(?:token)?$/iu;

/** The parameters of `query` that carry a position, as they are named. */
const positionIn = (query: URLSearchParams): [string, string][] =>
  [...query].filter(([name]) => positionParameter.test(name));

/**
 * A page's `next` for Graph's `@odata.nextLink`, or null at the end: only
 * its position (`positionParameter`).
 */
export const nextOf = (nextLink: string | undefined): string | null => {
  if (nextLink === undefined) {
    return null;
  }
  let link: URL;
  try {
    link = new URL(nextLink);
  } catch {
    throw new Error("Microsoft 365's next page link isn't a URL");
  }
  const position = positionIn(link.searchParams);
  if (link.hostname !== graphHost || position.length === 0) {
    throw new Error("Microsoft 365's next page link has no position");
  }
  return new URLSearchParams(position).toString();
};

/**
 * A token of a delta query Graph writes as a query parameter, as Outlook's
 * (messages, mail folders, calendar views) do: a next page's `$skiptoken`
 * (`skip`), or the round's end, its `$deltatoken` (`delta`). A drive's
 * delta writes its token otherwise (drive-delta.ts `tokenOf`).
 */
export interface DeltaToken {
  kind: "skip" | "delta";
  value: string;
}

/**
 * The `kind` token a link Graph handed back carries; the link itself is
 * never followed. A link that isn't Graph's, or carries no such token,
 * fails the read: a page whose way on can't be read passes nothing on.
 */
export const deltaTokenOf = (
  link: string,
  kind: DeltaToken["kind"]
): DeltaToken => {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    throw new ToolError("Graph's link isn't a URL", { code: "failed" });
  }
  const value = url.searchParams.get(`$${kind}token`) ?? "";
  if (url.protocol !== "https:" || url.hostname !== graphHost || value === "") {
    throw new ToolError("Graph's link has no token", { code: "failed" });
  }
  return { kind, value };
};

/**
 * The codes Graph names a delta or skip token it no longer takes by, in
 * lower case, as an answer's code is matched whatever its case (Graph's
 * own pages write one code in more than one): `syncStateNotFound` ("Delta
 * query overview", its token duration,
 * https://learn.microsoft.com/en-us/graph/delta-query-overview: "a
 * 40X-series error with error codes such as syncStateNotFound");
 * `syncStateInvalid`, the same code's twin for a token Graph can't read,
 * which no page of Microsoft's names, kept as a token it can't read is as
 * lost (a code never sent costs nothing); and the resync codes of
 * OneDrive's error codes
 * (https://learn.microsoft.com/en-us/onedrive/developer/rest-api/concepts/errors)
 * and its delta's 410
 * (https://learn.microsoft.com/en-us/graph/api/driveitem-delta?view=graph-rest-1.0).
 */
export const tokenGoneCodes: ReadonlySet<string> = new Set([
  "syncstatenotfound",
  "syncstateinvalid",
  "resyncrequired",
  "resyncapplydifferences",
  "resyncuploaddifferences",
  "resyncchangesapplydifferences",
  "resyncchangesuploaddifferences",
]);

/**
 * The query that asks for the page `at` (a `next` from `nextOf`) names:
 * none for the first page.
 */
export const positionOf = (
  at: string | undefined
): Readonly<Record<string, string>> => {
  if (at === undefined) {
    return {};
  }
  const position = positionIn(new URLSearchParams(at));
  if (position.length === 0) {
    throw new ToolError("That isn't a page this tool handed out", {
      code: "invalid",
    });
  }
  return Object.fromEntries(position);
};

/** Who the token is for, by every name Graph knows them by. */
const Me = v.object({
  id: v.string().nullable().optional(),
  mail: v.string().nullable().optional(),
  userPrincipalName: v.string().nullable().optional(),
  proxyAddresses: v.array(v.string()).nullable().optional(),
});

/** An Exchange proxy address that is an email address: `SMTP:` or `smtp:`. */
const smtpPrefix = /^smtp:/iu;

/**
 * Every name of the person the token is for, in lower case: their ID,
 * address, sign-in name and each email alias. A tool that reads them
 * declares `GET /me` (`User.Read`, which every sign-in has).
 */
export const ownNamesOf = async (api: Api): Promise<ReadonlySet<string>> => {
  const me = await api.get("/me", {
    query: { $select: "id,mail,userPrincipalName,proxyAddresses" },
    returns: Me,
  });
  return new Set(
    [
      me.id,
      me.mail,
      me.userPrincipalName,
      ...(me.proxyAddresses ?? [])
        .filter((address) => smtpPrefix.test(address))
        .map((address) => address.replace(smtpPrefix, "")),
    ].flatMap((name) => (typeof name === "string" ? [name.toLowerCase()] : []))
  );
};

/**
 * The extended property what this connector makes carries its call's
 * effect key in, so a call of unknown outcome can find it again: a named
 * MAPI string property in a property set of our own. Graph keeps it on a
 * message (and the Sent Items copy of one it sent), an event and a To Do
 * task.
 */
export const effectPropertyId =
  "String {c30928d5-7050-44f2-99d3-ce09d5cd6e60} Name GraspEffect";

/** The fields a write's body adds to carry the call's effect `key`, if any. */
export const effectTag = (key: string | null) =>
  key === null
    ? {}
    : { singleValueExtendedProperties: [{ id: effectPropertyId, value: key }] };

/**
 * Graph's `$filter` for what carries the effect `key`: mail and events
 * take it; To Do doesn't, and is read with the tag expanded instead. The
 * key is 64 hex characters (connect derives it), so it can't break out of
 * the filter's string literal.
 */
export const effectFilter = (key: string): string =>
  `singleValueExtendedProperties/Any(ep: ep/id eq '${effectPropertyId}' and ep/value eq '${key}')`;
