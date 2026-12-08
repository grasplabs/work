import { AsyncLocalStorage } from "node:async_hooks";

import { connectAccount, ownAccount, someone } from "./connect.ts";
import { fakeInternet } from "./internet.ts";
import { fakeProviders } from "./oauth-provider.ts";

// A person's Outlook mailbox as Microsoft Graph serves it, mocked at its
// host, for the tests of both of Microsoft 365's mail syncs: the native one
// (mail-sync.ts, outlook-mail-sync.test.ts) and the declared one that
// replaces it (mail-items.ts, outlook-mail-declared-sync.test.ts), so both
// read one Graph and say the same of it. It answers as Graph's reference
// pages document: a `$select`, an `$expand` or a query option a call
// doesn't take is refused, and a delta's skip and delta tokens carry the
// query of the round's first request, as Graph encodes it into them.

export const providers = fakeProviders();

export const graphHost = "graph.microsoft.com";
export const messagesPath = "/v1.0/me/messages";
export const foldersPath = "/v1.0/me/mailFolders";

export type Message = Record<string, unknown> & { id: string };

/** A folder's delta: each token's entries, and the delta token after them. */
type Feed = Record<string, { entries: Message[]; end: string }>;

/** What the mailbox holds, for each test to set. */
export interface Mailbox {
  /** The connected person's Entra object ID, as Graph's /me gives it. */
  owner: string;
  /** How many requests Graph has answered from it. */
  requests: number;
  /** Each folder's parent. */
  parents: Record<string, string | null>;
  /** Hidden folders, and search folders, by ID. */
  hidden: Set<string>;
  search: Set<string>;
  /** The most folders Graph puts in one page of mailFolder delta. */
  folderPage: number;
  /** A folder listing Graph answers with no folder and the same token on, for ever. */
  stuckListing: boolean;
  /** Folder listing skip tokens Graph no longer knows. */
  expiredListing: Set<string>;
  /** Messages whose next read drops its connection part-way, once. */
  dropOnce: Set<string>;
  /** Each folder's delta feed, by folder. */
  feeds: Record<string, Feed>;
  /** Each message as Graph reads it on its own, by ID. */
  messages: Record<string, Message>;
  /** Each message's attachments, by message ID. */
  attachments: Record<string, Record<string, unknown>[]>;
  /** Each attachment's bytes, by `<message>/<attachment>`. */
  contents: Record<string, string>;
  /**
   * The messages Graph puts in one page of a folder's delta whatever
   * `odata.maxpagesize` asks; undefined: as many as it asks.
   */
  messagePage: number | undefined;
  /**
   * Whether a delta's expanded attachments carry their bytes
   * (`contentBytes`) even where its `$select` leaves them out.
   */
  sendsBytes: boolean;
  /** A path answered only after `ms`. */
  slow?: { path: string; ms: number };
  /** Answers every request instead, when it answers. */
  answer?: (url: URL) => Response | undefined;
}

/** The well-known names Graph takes for folders. */
const wellKnown: Record<string, string> = {
  msgfolderroot: "root",
  searchfolders: "searches",
  deleteditems: "deleted",
  junkemail: "junk",
  drafts: "drafts",
};

/**
 * Each test's own mailbox, by its account's subject. Graph's requests are
 * answered from the mailbox of the account their token was issued to, so
 * a test that runs on past its end (a timeout doesn't stop it) changes
 * only its own.
 */
const mailboxes = new Map<string, Mailbox>();

/** A mailbox as each test starts it. */
export const newMailbox = (owner: string): Mailbox => ({
  messagePage: undefined,
  sendsBytes: false,
  owner,
  requests: 0,
  parents: {
    root: "top",
    searches: "root",
    inbox: "root",
    projects: "inbox",
    archive: "root",
    deleted: "root",
    "old-project": "deleted",
    junk: "root",
    drafts: "root",
  },
  hidden: new Set(),
  search: new Set(),
  folderPage: 1000,
  stuckListing: false,
  expiredListing: new Set(),
  dropOnce: new Set(),
  feeds: {},
  messages: {},
  attachments: {},
  contents: {},
});

/** The mailbox requests with no token answer from: the sync's, driven in this test. */
export const inProcess = new AsyncLocalStorage<Mailbox>();

/**
 * The mailbox of the account a request's bearer token was issued to; with
 * no token, that of the sync driven in this test.
 */
const mailboxOf = (
  authorization: string | null | undefined
): Mailbox | undefined => {
  const token = /^Bearer (?<token>.+)$/u.exec(authorization ?? "")?.groups
    ?.token;
  if (token === undefined) {
    return inProcess.getStore();
  }
  const account = providers.state.holders.get(token);
  return account === undefined ? undefined : mailboxes.get(account.subject);
};

/** Documented properties (resource pages), for the fake's `$select`. */
const messageProperties = new Set([
  "bccRecipients",
  "body",
  "bodyPreview",
  "categories",
  "ccRecipients",
  "changeKey",
  "conversationId",
  "conversationIndex",
  "createdDateTime",
  "flag",
  "from",
  "hasAttachments",
  "id",
  "importance",
  "inferenceClassification",
  "internetMessageHeaders",
  "internetMessageId",
  "isDeliveryReceiptRequested",
  "isDraft",
  "isRead",
  "isReadReceiptRequested",
  "lastModifiedDateTime",
  "parentFolderId",
  "receivedDateTime",
  "replyTo",
  "sender",
  "sentDateTime",
  "subject",
  "toRecipients",
  "uniqueBody",
  "webLink",
]);
const attachmentProperties = new Set([
  "contentType",
  "id",
  "isInline",
  "lastModifiedDateTime",
  "name",
  "size",
  "contentBytes",
  "contentId",
  "contentLocation",
]);
const folderProperties = new Set([
  "childFolderCount",
  "displayName",
  "id",
  "isHidden",
  "parentFolderId",
  "totalItemCount",
  "unreadItemCount",
]);

/**
 * The fields a request's `$select` names, or a 400 when it names one the
 * resource doesn't have, as Graph refuses it.
 */
const selected = (
  url: URL,
  known: ReadonlySet<string>
): string[] | Response => {
  const fields = (url.searchParams.get("$select") ?? "")
    .split(",")
    .filter(Boolean);
  return fields.every((name) => known.has(name))
    ? fields
    : Response.json(
        { error: { code: "RequestBroker--ParseUri" } },
        { status: 400 }
      );
};

/** Only the fields asked for, and the annotations, as Graph answers. */
const only = (
  each: Record<string, unknown>,
  fields: readonly string[]
): Record<string, unknown> =>
  fields.length === 0
    ? each
    : Object.fromEntries(
        Object.entries(each).filter(
          ([name]) => fields.includes(name) || name.startsWith("@")
        )
      );

const notFound = (): Response =>
  Response.json({ error: { code: "ErrorItemNotFound" } }, { status: 404 });

/**
 * A 400 when a request names a query option the endpoint doesn't take, as
 * Graph refuses it.
 */
const unknownOption = (url: URL, known: readonly string[]): Response | null =>
  [...url.searchParams.keys()].every((name) => known.includes(name))
    ? null
    : Response.json({ error: { code: "BadRequest" } }, { status: 400 });

/** A folder, as Graph gives it. */
const folderOf = (mailbox: Mailbox, id: string): Record<string, unknown> => ({
  ...(mailbox.search.has(id)
    ? { "@odata.type": "#microsoft.graph.mailSearchFolder" }
    : {}),
  id,
  parentFolderId: mailbox.parents[id] ?? null,
  isHidden: mailbox.hidden.has(id),
  displayName: id,
});

/**
 * The mailbox's folders, as mailFolder delta lists them: as many a page
 * as `odata.maxpagesize` asks and Graph gives, with a skip token on.
 */
const folderDelta = (mailbox: Mailbox, url: URL, prefer: string): Response => {
  const refused = unknownOption(url, ["$select", "$skiptoken", "$deltatoken"]);
  if (refused !== null) {
    return refused;
  }
  const fields = selected(url, folderProperties);
  if (fields instanceof Response) {
    return fields;
  }
  if (mailbox.expiredListing.has(url.searchParams.get("$skiptoken") ?? "")) {
    return Response.json(
      { error: { code: "SyncStateNotFound" } },
      { status: 410 }
    );
  }
  if (mailbox.stuckListing) {
    return Response.json({
      value: [],
      "@odata.nextLink": `https://${graphHost}${foldersPath}/delta?$skiptoken=stuck`,
    });
  }
  const asked = Number(
    /odata\.maxpagesize=(?<size>\d+)/u.exec(prefer)?.groups?.size ?? 10
  );
  const size = Math.min(asked, mailbox.folderPage);
  const from = Number(url.searchParams.get("$skiptoken") ?? 0);
  const all = Object.keys(mailbox.parents).filter((id) => id !== "top");
  const more = from + size < all.length;
  return Response.json({
    value: all
      .slice(from, from + size)
      .map((id) => only(folderOf(mailbox, id), fields)),
    ...(more
      ? {
          "@odata.nextLink": `https://${graphHost}${foldersPath}/delta?$skiptoken=${from + size}`,
        }
      : {
          "@odata.deltaLink": `https://${graphHost}${foldersPath}/delta?$deltatoken=f1`,
        }),
  });
};

/**
 * What a delta round reads of each message: the fields its `$select`
 * names (none: all), and the attachments' fields its `$expand` names (an
 * empty list: all; null: no attachments).
 */
interface DeltaQuery {
  fields: string[];
  expand: string[] | null;
}

/** The query of a round's first request, or a 400 as Graph refuses one. */
const queryOf = (url: URL): DeltaQuery | Response => {
  const fields = url.searchParams.has("$select")
    ? selected(url, messageProperties)
    : [];
  if (fields instanceof Response) {
    return fields;
  }
  const expand = url.searchParams.get("$expand");
  if (expand === null) {
    return { fields, expand: null };
  }
  const named = /^attachments(?:\(\$select=(?<select>[^)]*)\))?$/u.exec(
    expand
  )?.groups;
  const expanded = (named?.select ?? "").split(",").filter(Boolean);
  return named === undefined ||
    !expanded.every((name) => attachmentProperties.has(name))
    ? Response.json({ error: { code: "BadRequest" } }, { status: 400 })
    : { fields, expand: expanded };
};

/** A query as a token carries it, as no character a URL changes. */
const carryOf = (query: DeltaQuery): string =>
  btoa(JSON.stringify(query))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");

/** The strings of `list`. */
const names = (list: unknown[]): string[] =>
  list.filter((each): each is string => typeof each === "string");

/** The query a token carries, or a 400 for one this fake didn't write. */
const carriedQuery = (carried: string): DeltaQuery | Response => {
  try {
    const query: unknown = JSON.parse(
      atob(carried.replaceAll("-", "+").replaceAll("_", "/"))
    );
    if (
      typeof query === "object" &&
      query !== null &&
      "fields" in query &&
      "expand" in query &&
      Array.isArray(query.fields) &&
      (query.expand === null || Array.isArray(query.expand))
    ) {
      return {
        fields: names(query.fields),
        expand: query.expand === null ? null : names(query.expand),
      };
    }
  } catch {
    // Not one of this fake's: refused below.
  }
  return Response.json({ error: { code: "BadRequest" } }, { status: 400 });
};

/**
 * A delta entry as `query` reads it: its fields, and, expanded, its
 * attachments' (their bytes too where the mailbox sends them anyway).
 */
const entryOf = (
  mailbox: Mailbox,
  entry: Message,
  query: DeltaQuery
): Record<string, unknown> => {
  if (query.expand === null || entry["@removed"] !== undefined) {
    return only(entry, query.fields);
  }
  const { expand } = query;
  return {
    ...only(entry, query.fields),
    attachments: (mailbox.attachments[entry.id] ?? []).map((each) => {
      const bytes = mailbox.contents[`${entry.id}/${String(each.id)}`];
      return {
        ...only(each, expand),
        ...(mailbox.sendsBytes && bytes !== undefined
          ? { contentBytes: btoa(bytes) }
          : {}),
      };
    }),
  };
};

/**
 * One page of a folder's delta: from its first listing (no token) or a
 * skip or delta token, as many messages as `odata.maxpagesize` asks.
 */
const messageDelta = (
  mailbox: Mailbox,
  url: URL,
  folder: string,
  prefer: string
): Response => {
  const refused = unknownOption(url, [
    "$select",
    "$expand",
    "$skiptoken",
    "$deltatoken",
  ]);
  if (refused !== null) {
    return refused;
  }
  const feed = mailbox.feeds[folder];
  if (feed === undefined) {
    return notFound();
  }
  const [token = "", from = "0", carried = ""] = (
    url.searchParams.get("$skiptoken") ??
    url.searchParams.get("$deltatoken") ??
    ""
  ).split("~");
  const query = carried === "" ? queryOf(url) : carriedQuery(carried);
  if (query instanceof Response) {
    return query;
  }
  const at = feed[token];
  if (at === undefined) {
    return Response.json(
      { error: { code: "SyncStateNotFound" } },
      { status: 410 }
    );
  }
  const size =
    mailbox.messagePage ??
    Number(/odata\.maxpagesize=(?<size>\d+)/u.exec(prefer)?.groups?.size ?? 10);
  const offset = Number(from);
  const value = at.entries
    .slice(offset, offset + size)
    .map((each) => entryOf(mailbox, each, query));
  const more = offset + size < at.entries.length;
  const base = `https://${graphHost}${foldersPath}('${folder}')/messages/delta`;
  const kept = carryOf(query);
  return Response.json({
    value,
    ...(more
      ? {
          "@odata.nextLink": `${base}?$skiptoken=${token}~${offset + size}~${kept}`,
        }
      : { "@odata.deltaLink": `${base}?$deltatoken=${at.end}~0~${kept}` }),
  });
};

/**
 * A folder's messages, as its list (message-list) gives them, newest
 * first: those its delta's listing holds.
 */
const folderMessages = (
  mailbox: Mailbox,
  url: URL,
  folder: string
): Response => {
  const refused = unknownOption(url, [
    "$select",
    "$top",
    "$orderby",
    "$filter",
    "$search",
    "$skip",
  ]);
  if (refused !== null) {
    return refused;
  }
  const fields = selected(url, messageProperties);
  if (fields instanceof Response) {
    return fields;
  }
  const listing = mailbox.feeds[folder]?.[""];
  return listing === undefined
    ? notFound()
    : Response.json({
        value: listing.entries
          .filter((each) => each["@removed"] === undefined)
          .map((each) => only(each, fields)),
      });
};

/** The query options a message's read, its attachments or a file take. */
const optionsOf = (
  part: string | undefined,
  attachment: string | undefined,
  value: string | undefined
): string[] => {
  if (part !== undefined && attachment === undefined) {
    return ["$select", "$skiptoken"];
  }
  return value === undefined ? ["$select"] : [];
};

/** A message, its attachments, or an attachment's bytes. */
const messageAnswer = (
  mailbox: Mailbox,
  url: URL,
  rest: string[]
): Response => {
  const [id = "", part, attachment, value] = rest;
  const message = mailbox.messages[id];
  if (message === undefined) {
    return notFound();
  }
  const refused = unknownOption(url, optionsOf(part, attachment, value));
  if (refused !== null) {
    return refused;
  }
  if (part === undefined && mailbox.dropOnce.delete(id)) {
    // The connection drops after the headers, part-way through the body.
    return new Response(
      new ReadableStream({
        start: (controller) => {
          controller.enqueue(new TextEncoder().encode('{"subject":'));
          controller.error(new Error("The connection was reset"));
        },
      })
    );
  }
  if (part === undefined) {
    const fields = selected(url, messageProperties);
    return fields instanceof Response
      ? fields
      : Response.json(only(message, fields));
  }
  if (attachment === undefined) {
    const fields = selected(url, attachmentProperties);
    return fields instanceof Response
      ? fields
      : Response.json({
          value: (mailbox.attachments[id] ?? []).map((each) =>
            only(each, fields)
          ),
        });
  }
  if (value === undefined) {
    const fields = selected(url, attachmentProperties);
    const found = (mailbox.attachments[id] ?? []).find(
      (each) => each.id === attachment
    );
    if (fields instanceof Response) {
      return fields;
    }
    return found === undefined
      ? notFound()
      : Response.json(only(found, fields));
  }
  const content = mailbox.contents[`${id}/${attachment}`];
  return value === "$value" && content !== undefined
    ? new Response(content)
    : notFound();
};

/**
 * The mailbox's folders: their delta, a folder's message delta or list,
 * or a folder read on its own; undefined for any other path.
 */
const folderAnswer = (
  mailbox: Mailbox,
  url: URL,
  prefer: string
): Response | undefined => {
  const path = url.pathname;
  if (path === `${foldersPath}/delta`) {
    return folderDelta(mailbox, url, prefer);
  }
  const delta =
    /^\/v1\.0\/me\/mailFolders\/(?<folder>[^/]+)\/messages\/delta$/u.exec(path)
      ?.groups?.folder;
  if (delta !== undefined) {
    return messageDelta(mailbox, url, delta, prefer);
  }
  const listed = /^\/v1\.0\/me\/mailFolders\/(?<folder>[^/]+)\/messages$/u.exec(
    path
  )?.groups?.folder;
  if (listed !== undefined) {
    return folderMessages(mailbox, url, wellKnown[listed] ?? listed);
  }
  if (path.startsWith(`${foldersPath}/`)) {
    const name = path.slice(foldersPath.length + 1);
    const refused = unknownOption(url, ["$select"]);
    if (refused !== null) {
      return refused;
    }
    const fields = selected(url, folderProperties);
    if (fields instanceof Response) {
      return fields;
    }
    const id = wellKnown[name] ?? name;
    return Object.hasOwn(mailbox.parents, id)
      ? Response.json(only(folderOf(mailbox, id), fields))
      : notFound();
  }
  return undefined;
};

export const internet = fakeInternet(async (request, url) => {
  const mailbox = mailboxOf(request.headers.get("authorization"));
  if (mailbox === undefined) {
    return new Response(null, { status: 401 });
  }
  mailbox.requests += 1;
  if (mailbox.slow?.path === url.pathname) {
    await scheduler.wait(mailbox.slow.ms);
  }
  const answered = mailbox.answer?.(url);
  if (answered !== undefined) {
    return answered;
  }
  if (url.hostname !== graphHost) {
    return notFound();
  }
  const path = url.pathname;
  const folders = folderAnswer(
    mailbox,
    url,
    request.headers.get("prefer") ?? ""
  );
  if (folders !== undefined) {
    return folders;
  }
  if (path.startsWith(`${messagesPath}/`)) {
    return messageAnswer(
      mailbox,
      url,
      path.slice(messagesPath.length + 1).split("/")
    );
  }
  return notFound();
});

/** What reached Graph from a test's own connection. */
export const sentToGraph = (mailbox: Mailbox) =>
  internet.sent.filter(
    ({ host, headers }) =>
      host === graphHost && mailboxOf(headers.authorization) === mailbox
  );

/**
 * A chain of `depth` folders under the inbox, each in the one before,
 * listed deepest first ahead of the other folders: its IDs, top first.
 */
export const chainOf = (mailbox: Mailbox, depth: number): string[] => {
  const chain = Array.from({ length: depth }, (_, index) => `d${index + 1}`);
  mailbox.parents = {
    ...Object.fromEntries(
      chain
        .map((id, index): [string, string] => [
          id,
          index === 0 ? "inbox" : `d${index}`,
        ])
        .toReversed()
    ),
    ...mailbox.parents,
  };
  return chain;
};

/** Someone's own Microsoft account, connected, with a mailbox of its own. */
export const connected = async (): Promise<{
  connectionId: string;
  mailbox: Mailbox;
  person: ReturnType<typeof someone>;
}> => {
  const person = someone();
  const account = ownAccount(person);
  const mailbox = newMailbox(account.subject.toLowerCase());
  mailboxes.set(account.subject, mailbox);
  const connectionId = await connectAccount(providers, person, account);
  return { connectionId, mailbox, person };
};

/** A message, as a folder's delta lists it and as Graph reads it. */
export const message = (
  mailbox: Mailbox,
  id: string,
  fields: Record<string, unknown> = {}
): Message => {
  const whole: Message = {
    id,
    changeKey: `${id}-1`,
    lastModifiedDateTime: "2026-11-10T09:00:00Z",
    isDraft: false,
    hasAttachments: false,
    subject: `About ${id}`,
    body: { contentType: "text", content: `Body of ${id}` },
    from: { emailAddress: { name: "Ann", address: "ann@acme.test" } },
    toRecipients: [{ emailAddress: { address: "me@acme.test" } }],
    sentDateTime: "2026-11-10T08:59:00Z",
    ...fields,
  };
  mailbox.messages[id] = whole;
  return whole;
};

export const removed = (id: string): Message => ({
  id,
  "@removed": { reason: "deleted" },
});

export const owner = (mailbox: Mailbox) => [
  { kind: "account", id: mailbox.owner },
];

export const pdf = {
  "@odata.type": "#microsoft.graph.fileAttachment",
  id: "pdf",
  name: "Offer.pdf",
  contentType: "application/pdf",
  size: 8,
  isInline: false,
};
