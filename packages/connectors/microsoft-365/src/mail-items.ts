import {
  brainItem,
  mailAbout,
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
  ListedPlaces,
  SyncPage,
} from "@grasp-os/sdk/connector";

import { codeOf, itemId, requestsPerRead, restart } from "./drive-delta.ts";
import { deltaTokenOf, graphId, tokenGoneCodes } from "./graph.ts";
import type { DeltaToken } from "./graph.ts";
import { ownFolderMessagesRoute } from "./mail.ts";

// A person's own Outlook mailbox as the Brain's items, on the declared
// sync: every message of every mail folder, then what changed and what
// went away, each file attached to one an item of its own linked to its
// message (`partOf`), each one's content read by its ID when the Brain
// asks for it. It replaced the native sync of the same name, and says of
// each item exactly what that sync said (its ID, version, time, title,
// readers, what it is part of), so the cut-over neither added the Brain's
// items again nor left old ones behind (outlook-mail-declared-sync.test.ts
// pins them):
// - A message is `<folder>/<message>`, an attachment
//   `<folder>/<message>/<attachment>`: a message keeps its ID when it moves
//   (`Prefer: IdType="ImmutableId"`), so the copy that goes and the copy
//   that comes are two keys, and the order in which the two folders' pages
//   are taken can never erase the one that stays.
// - Its one reader is the mailbox's own person, by their Entra object ID
//   (`GET /me`), in lower case, as the sign-in's subject (`oid`) names
//   them: a person's mail is theirs alone, an attachment its message's.
//
// Whose mailbox: the signed-in account's own, as everything under `/me`
// is. A shared mailbox is never read: the sync reads `/me` alone, and
// connect runs a sync that lists its own places only on a personal
// connection. Its permission is me.mailFolders.messages.list's (mail.ts),
// held to one folder of that mailbox, which is the place.
//
// Its places are the mailbox's folders (mailFolder delta,
// https://learn.microsoft.com/en-us/graph/api/mailfolder-delta?view=graph-rest-1.0),
// less Deleted Items, Junk Email and Drafts and every folder under them,
// hidden folders and search folders, as the native sync listed them: message
// delta is per folder ("Delta query is a per-folder operation",
// https://learn.microsoft.com/en-us/graph/delta-query-messages). A folder
// whose ID no path can carry is no place, and is left out of the list.
//
// How a folder reads: its message delta
// (https://learn.microsoft.com/en-us/graph/api/message-delta?view=graph-rest-1.0),
// first every message, then what changed, each page's messages with their
// attachments' names, types and sizes (`$expand=attachments`, which message
// delta documents: "Delta query support `$select`, `$top`, and `$expand`
// for messages"), never their bytes. Graph's next and delta links are never
// followed: only their `$skiptoken` or `$deltatoken` is kept, which carries
// the query, and the request is built here. A token Graph no longer takes
// (a 410, or a resync code: `tokenGoneCodes`) starts a new listing, only
// where a token was sent: a listing's first page has none to have lost,
// and fails.
//
// What goes away: a message deleted or moved out of the folder, which
// comes under `@removed` ("reason": "deleted" either way), is a deleted ID
// of the changes; a listing names none, as what it doesn't list its end
// removes. Its attachments are its parts: the Brain removes them with it.
//
// What is left out, as the native sync left it: drafts (`isDraft`); inline
// attachments (pictures in the body, such as signatures); attachments that
// are an Outlook item (an attached message, event or contact) or a link to
// a cloud file; Bcc and Reply-To in a message's header lines. A message
// names at most `maxParts` of its files, which no message has in practice:
// a page holds `pageRecords` records, the message's own one of them. Unlike
// the native sync, a message or file whose ID isn't one path segment is left
// out too: a message's `/` would make its key read as another message's
// file, and no path could read its content.
//
// Content, by ID: a message's header lines and body as text; a file's
// bytes, up to `maxFileBytes`. One that is gone, or that Graph refuses for
// good (not found, gone, past what connect's egress reads of one answer,
// not a valid request), has none, and the read goes on; one refused for a
// while (throttled, unavailable, the egress) fails the read, to be asked
// again. So does a refusal of the message or the attachment itself, which
// the SDK can't tell from a token that lapsed (a 401): every item would
// otherwise be answered with none.
//
// NEEDS A REAL TENANT TO CONFIRM (not documented by Microsoft):
// - That `$expand=attachments($select=…)` on message delta leaves out
//   `contentBytes`. If Graph sent it anyway, it is never kept (the SDK
//   drops what `Entry` doesn't name), but a page of large files could pass
//   what connect's egress reads of one answer, and fail.
// - The largest page message delta gives (`odata.maxpagesize`): a page
//   takes whatever Graph gives, and splits it where it holds more records
//   than a page takes.
// - That mailFolder delta lists every folder, nested ones too, hidden ones
//   and search folders included or not (the native sync read it the same).
// - That a token read again answers the same messages in the same order:
//   a page split below goes on after the last message it passed, found by
//   its ID and `changeKey`, and from the page's start where it isn't found,
//   which reads some again but skips none.

const me = "/me";
const deltaRoute = `${ownFolderMessagesRoute}/delta`;
const foldersDeltaRoute = `${me}/mailFolders/delta`;
const inbox = "inbox";
const sentItems = "sentitems";
const folderRoute = `${me}/mailFolders/{folder}`;
const messageRoute = `${me}/messages/{message}`;
const attachmentRoute = `${messageRoute}/attachments/{attachment}`;
const attachmentValueRoute = `${attachmentRoute}/$value`;

/** Immutable IDs, as every request asks for them: a moved message keeps its ID. */
const immutable = 'IdType="ImmutableId"';

/** Immutable IDs, and bodies as text (message-delta, message-get). */
const prefer = `${immutable}, outlook.body-content-type="text"`;

/**
 * Messages asked of Graph per page of a folder's delta
 * (`odata.maxpagesize`), which it may not keep to.
 */
const deltaPageSize = 50;

/**
 * Folders asked of Graph per page of mailFolder delta: the most
 * Outlook's lists take a page.
 */
const folderPageSize = 1000;

/** A page's records, and its deleted IDs: at most this many each. */
const pageRecords = 100;

/** The files of one message a page names at most: the message is one record. */
const maxParts = pageRecords - 1;

/**
 * How long a page goes on asking Graph, in ms: within the 10 s connect
 * waits for a poll's answer, with room to answer.
 */
const pageMillis = 8000;

/** The largest file whose content is read: what a tool reads, as the native sync read. */
const maxFileBytes = 4 * 1024 * 1024;

/**
 * The content one read answers together, as JSON (`syncPageLimits
 * .contentBytes`): an item that would take it past this is left for the
 * Brain to ask for again.
 */
const maxReadBytes = 8 * 1024 * 1024;

/** The content type of a file Graph names none for. */
const unknownType = "application/octet-stream";

/**
 * An attachment, as a page lists it: its name, type and size, never its
 * bytes (`contentBytes` isn't named, so the SDK drops it if it comes).
 */
const AttachmentSchema = v.object({
  "@odata.type": v.string().nullable().optional(),
  id: v.string().nullable().optional(),
  name: v.string().nullable().optional(),
  contentType: v.string().nullable().optional(),
  size: v.number().nullable().optional(),
  isInline: v.boolean().nullable().optional(),
});
type Attachment = Infer<typeof AttachmentSchema>;

const attachmentFields = "id,name,contentType,size,isInline";

/** One entry of a folder's delta: a message as it now is, or one removed. */
const EntrySchema = v.object({
  id: v.string().min(1),
  "@removed": v.object({ reason: v.string().nullable().optional() }).optional(),
  changeKey: v.string().nullable().optional(),
  lastModifiedDateTime: v.string().nullable().optional(),
  subject: v.string().nullable().optional(),
  isDraft: v.boolean().nullable().optional(),
  attachments: v.array(AttachmentSchema).nullable().optional(),
});
type Entry = Infer<typeof EntrySchema>;

const entryFields = "id,changeKey,lastModifiedDateTime,subject,isDraft";

const Feed = v.object({
  value: v.array(EntrySchema),
  "@odata.nextLink": v.string().optional(),
  "@odata.deltaLink": v.string().optional(),
});
type FeedPage = Infer<typeof Feed>;

const Me = v.object({ id: v.string().min(1) });

/**
 * Whether Graph no longer takes the token the sync sent: a 410, the SDK's
 * `gone`, whatever code it names ("Synchronization reset": "410 Gone …
 * the application must restart with a full synchronization"), or one of
 * its codes for that (graph.ts `tokenGoneCodes`), whatever the status. A 404 isn't one: a folder that
 * is gone fails its page, and the folder listing drops its place. Without
 * a token, as a listing's first page reads, there is none to have lost:
 * the page fails, and is read again from there, never a listing started
 * over and over.
 */
const isTokenGone = (error: unknown, sentToken: boolean): boolean =>
  sentToken &&
  error instanceof ToolError &&
  (codeOf(error) === "gone" ||
    (error.reason !== undefined &&
      tokenGoneCodes.has(error.reason.toLowerCase())));

/**
 * Whether `id` can be read on its own path: connect's egress sends it as
 * one segment (`itemId`), no `/`, `\`, `?`, `#`, `%`, `;` or `:`, no
 * control character, not `.`, `..` or a batch endpoint's name.
 */
const isSegment = (id: string): boolean => {
  const checked = itemId["~standard"].validate(id);
  return !(checked instanceof Promise) && checked.issues === undefined;
};

/**
 * A place the engine takes (`ListedPlaces`): a segment of at most 256
 * characters, not `own`.
 */
const isPlace = (id: string): boolean =>
  id.length <= 256 && id !== "own" && isSegment(id);

/** Folders whose messages aren't mail to keep, nor any folder under them. */
const leftOutFolders = [
  "deleteditems",
  "junkemail",
  "drafts",
  "searchfolders",
] as const;

/** The mailbox's root: the folders a mail client shows are under it. */
const rootFolder = "msgfolderroot";

/**
 * A folder, as mailFolder delta and a folder's read give it
 * (https://learn.microsoft.com/en-us/graph/api/resources/mailfolder?view=graph-rest-1.0):
 * a search folder comes as `#microsoft.graph.mailSearchFolder`.
 */
const FolderEntrySchema = v.object({
  "@odata.type": v.string().nullable().optional(),
  id: v.string().min(1),
  "@removed": v.object({ reason: v.string().nullable().optional() }).optional(),
  parentFolderId: v.string().nullable().optional(),
  isHidden: v.boolean().nullable().optional(),
});
type FolderEntry = Infer<typeof FolderEntrySchema>;

const folderFields = "id,parentFolderId,isHidden";

const Folders = v.object({
  value: v.array(FolderEntrySchema),
  "@odata.nextLink": v.string().optional(),
  "@odata.deltaLink": v.string().optional(),
});
type FoldersPage = Infer<typeof Folders>;

const FolderId = v.object({ id: v.string().min(1) });

/** Whether a folder's messages are mail to keep, as far as a read found out. */
type Standing = "keep" | "leave";

/** Whether a folder, on its own, is left out: hidden, or a search folder. */
const isLeftOutItself = (folder: FolderEntry): boolean =>
  folder.isHidden === true ||
  folder["@odata.type"] === "#microsoft.graph.mailSearchFolder";

/** `bytes` in base64url, without padding. */
const base64Url = (bytes: Uint8Array): string =>
  toBase64(bytes).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");

/**
 * A folder ID, short enough for the listing's cursor: the first 12 bytes
 * of its SHA-256, base64url. Graph's folder IDs run past 150 characters.
 */
const digestOf = async (id: string): Promise<string> => {
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(id)
  );
  return base64Url(new Uint8Array(hash, 0, 12));
};

/** A digest as `digestOf` writes it. */
const digestPattern = /^[\w-]{16}$/u;

/**
 * Where the folder listing stands, kept up to date before every request
 * so that a read can end at any of them:
 * - `wellKnown`: the digests of the mailbox's root and of the folders left
 *   out with what is under them, read once, on the listing's first read;
 * - `token`: Graph's skip token (none: from its start);
 * - `after`: the digest of the last folder of that page handled;
 * - `walk`: the folder after it, while its walk up is unfinished, and the
 *   ID of the next folder above it to read;
 * - `kept`: the digest of a folder known kept: the parent of the last
 *   folder kept (every folder above a kept one is kept).
 */
const ListingSchema = v.object({
  wellKnown: v
    .object({
      root: v.string(),
      inbox: v.string(),
      sentItems: v.string(),
      leftOut: v.array(v.string()),
    })
    .nullable(),
  token: v.string().min(1).nullable(),
  after: v.string().nullable(),
  walk: v.object({ folder: v.string(), next: v.string().min(1) }).nullable(),
  kept: v.string().nullable(),
});
type Listing = Infer<typeof ListingSchema>;

/** A listing's cursor: its position as JSON, its UTF-8 in base64url. */
const listingCursor = (listing: Listing): string =>
  base64Url(new TextEncoder().encode(JSON.stringify(listing)));

/** The bytes of base64url `text`, or undefined where it isn't that. */
const fromBase64Url = (text: string): Uint8Array | undefined => {
  if (!/^[\w-]*$/u.test(text)) {
    return undefined;
  }
  try {
    return Uint8Array.from(
      atob(text.replaceAll("-", "+").replaceAll("_", "/")),
      (char) => char.codePointAt(0) ?? 0
    );
  } catch {
    return undefined;
  }
};

/** Whether every digest a listing holds is one `digestOf` writes. */
const holdsDigests = (listing: Listing): boolean =>
  [
    ...(listing.wellKnown === null
      ? []
      : [
          listing.wellKnown.root,
          listing.wellKnown.inbox,
          listing.wellKnown.sentItems,
          ...listing.wellKnown.leftOut,
        ]),
    listing.after,
    listing.walk?.folder ?? null,
    listing.kept,
  ].every((digest) => digest === null || digestPattern.test(digest)) &&
  (listing.wellKnown === null ||
    listing.wellKnown.leftOut.length === leftOutFolders.length);

/** The listing a cursor this sync wrote names; any other starts it over. */
const listingOf = (cursor: string | null): Listing => {
  if (cursor === null) {
    return {
      wellKnown: null,
      token: null,
      after: null,
      walk: null,
      kept: null,
    };
  }
  const bytes = fromBase64Url(cursor);
  let parsed: unknown;
  try {
    parsed =
      bytes === undefined
        ? undefined
        : JSON.parse(
            new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(
              bytes
            )
          );
  } catch {
    parsed = undefined;
  }
  const checked = ListingSchema["~standard"].validate(parsed);
  if (
    checked instanceof Promise ||
    checked.issues !== undefined ||
    !holdsDigests(checked.value)
  ) {
    throw restart("Not a cursor of this listing");
  }
  return checked.value;
};

/** Ends a listing's read: no request or time left for the next request. */
class OutOfRoomError extends Error {
  constructor() {
    super("No room left in the read");
    this.name = "OutOfRoomError";
  }
}

/**
 * The folder listing's only way to Graph: a GET of `route` within the
 * read's room, which ends the read (`OutOfRoomError`) when no request or
 * time is left before it goes.
 */
type Ask = <
  Returns extends typeof Folders | typeof FolderEntrySchema | typeof FolderId,
>(
  route: string,
  request: {
    path?: Record<string, string>;
    query: Record<string, string>;
    headers?: Record<string, string>;
    returns: Returns;
  }
) => Promise<Infer<Returns>>;

/** A listing's reads: one GET at a time, while its time and requests last. */
const listingReads = (
  api: Api,
  { deadline, requests }: { deadline: number; requests: number }
): Ask => {
  let left = requests;
  return async (route, request) => {
    if (left <= 0 || Date.now() >= deadline) {
      throw new OutOfRoomError();
    }
    left -= 1;
    return await api.get(route, request);
  };
};

/** The digests of the root, inbox, sent items and excluded folders. */
const wellKnownOf = async (
  ask: Ask
): Promise<NonNullable<Listing["wellKnown"]>> => {
  const digests: string[] = [];
  for (const name of [rootFolder, inbox, sentItems, ...leftOutFolders]) {
    // oxlint-disable-next-line no-await-in-loop -- seven small reads, once a listing
    const { id } = await ask(folderRoute, {
      path: { folder: name },
      query: { $select: "id" },
      headers: { prefer: immutable },
      returns: FolderId,
    });
    // oxlint-disable-next-line no-await-in-loop -- one after another
    digests.push(await digestOf(id));
  }
  const [root, inboxId, sentId, ...leftOut] = digests;
  if (root === undefined || inboxId === undefined || sentId === undefined) {
    throw new Error("A well-known folder has no digest");
  }
  return { root, inbox: inboxId, sentItems: sentId, leftOut };
};

/**
 * One page of mailFolder delta, from its start (no token) or a skip token.
 * A token Graph no longer takes lists the folders again from the start.
 */
const folderPageOf = async (
  ask: Ask,
  token: string | null
): Promise<FoldersPage> => {
  try {
    return await ask(foldersDeltaRoute, {
      query: token === null ? { $select: folderFields } : { $skiptoken: token },
      headers: { prefer: `${prefer}, odata.maxpagesize=${folderPageSize}` },
      returns: Folders,
    });
  } catch (error) {
    if (isTokenGone(error, token !== null)) {
      throw restart("Graph no longer has the folder listing from there");
    }
    throw error;
  }
};

/**
 * A folder up a walk, read on its own
 * (https://learn.microsoft.com/en-us/graph/api/mailfolder-get?view=graph-rest-1.0):
 * null when no path can name it, or Graph refuses the request for good
 * (`invalid`), no longer has it, or answers more than connect reads of
 * one. Any other failure (a refusal, a rate limit, Graph down) fails the
 * listing's read, to be read again: a folder taken as unreadable is left
 * out, and its items with it.
 */
const folderOf = async (ask: Ask, id: string): Promise<FolderEntry | null> => {
  if (!isSegment(id)) {
    return null;
  }
  try {
    return await ask(folderRoute, {
      path: { folder: id },
      query: { $select: folderFields },
      headers: { prefer: immutable },
      returns: FolderEntrySchema,
    });
  } catch (error) {
    const code = codeOf(error);
    if (code === "not_found" || code === "too_large" || code === "invalid") {
      return null;
    }
    throw error;
  }
};

/** What one read of the folder listing knows: its standings, by digest. */
interface Read {
  ask: Ask;
  listing: Listing;
  known: Map<string, Standing>;
  /** The folders of Graph's page being handled, by ID. */
  listed: ReadonlyMap<string, FolderEntry>;
}

/**
 * Records a folder's standing; a kept folder's parent is kept too (the
 * mailbox's root aside), and is carried to the next read.
 */
const decide = async (
  read: Read,
  folder: FolderEntry,
  standing: Standing
): Promise<void> => {
  const digest = await digestOf(folder.id);
  read.known.set(digest, standing);
  const parent = folder.parentFolderId;
  if (
    standing === "keep" &&
    parent !== null &&
    parent !== undefined &&
    digest !== read.listing.wellKnown?.root
  ) {
    const kept = await digestOf(parent);
    read.known.set(kept, "keep");
    read.listing.kept = kept;
  }
};

/**
 * A folder's standing: left out itself, or as the folder above it, walked
 * up through the folders of the page, then one read of Graph's each, to a
 * folder known. A walk an earlier read left unfinished goes on from its
 * next folder.
 */
const standingOf = async (
  read: Read,
  folder: FolderEntry,
  digest: string
): Promise<Standing> => {
  const decided = read.known.get(digest);
  if (decided !== undefined) {
    await decide(read, folder, decided);
    return decided;
  }
  const { walk } = read.listing;
  const path = [folder];
  let next =
    walk?.folder === digest ? walk.next : (folder.parentFolderId ?? null);
  let standing: Standing | undefined = isLeftOutItself(folder)
    ? "leave"
    : undefined;
  while (standing === undefined) {
    if (next === null) {
      // Outside the mailbox's root: not mail a client shows.
      standing = "leave";
      break;
    }
    const id: string = next;
    // oxlint-disable-next-line no-await-in-loop -- one folder up at a time
    standing = read.known.get(await digestOf(id));
    if (standing !== undefined) {
      break;
    }
    read.listing.walk = { folder: digest, next: id };
    const above =
      // oxlint-disable-next-line no-await-in-loop -- one folder up at a time
      read.listed.get(id) ?? (await folderOf(read.ask, id));
    if (above === null || path.some((each) => each.id === id)) {
      // Unreadable, or a loop: not mail a client shows.
      standing = "leave";
      break;
    }
    path.push(above);
    if (isLeftOutItself(above)) {
      standing = "leave";
      break;
    }
    next = above.parentFolderId ?? null;
  }
  // From the top down, so the folder itself is decided last and its parent
  // is the one carried as kept.
  for (const each of path.toReversed()) {
    // oxlint-disable-next-line no-await-in-loop -- one after another
    await decide(read, each, standing);
  }
  read.listing.walk = null;
  return standing;
};

/**
 * Lists the mailbox's folders from where `listing` stands, adding those to
 * keep that are places to `places`, until Graph's last page or
 * `OutOfRoomError`.
 */
const listFolders = async (
  ask: Ask,
  listing: Listing,
  places: string[]
): Promise<void> => {
  const wellKnown = listing.wellKnown ?? (await wellKnownOf(ask));
  listing.wellKnown = wellKnown;
  const { root, leftOut } = wellKnown;
  const aliases = new Map([
    [wellKnown.inbox, inbox],
    [wellKnown.sentItems, sentItems],
  ]);
  const known = new Map<string, Standing>([
    [root, "keep"],
    ...leftOut.map((digest): [string, Standing] => [digest, "leave"]),
  ]);
  if (listing.kept !== null) {
    known.set(listing.kept, "keep");
  }
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- one page after another
    const page = await folderPageOf(ask, listing.token);
    const next = page["@odata.nextLink"];
    const end = page["@odata.deltaLink"];
    // A page cut short, with no link on or one no token can be read from,
    // fails the read before any of it is taken: ending the listing there
    // would drop every folder after it.
    if (next === undefined && end === undefined) {
      throw new ToolError("Graph's folder page has no link on", {
        code: "failed",
      });
    }
    const onward =
      next === undefined
        ? (deltaTokenOf(end ?? "", "delta"), null)
        : deltaTokenOf(next, "skip").value;
    const read: Read = {
      ask,
      listing,
      known,
      listed: new Map(page.value.map((folder) => [folder.id, folder])),
    };
    // oxlint-disable-next-line no-await-in-loop -- the page's digests at once
    const digests = await Promise.all(
      page.value.map(async ({ id }) => await digestOf(id))
    );
    const from =
      listing.after === null ? 0 : digests.indexOf(listing.after) + 1;
    for (const [index, folder] of page.value.entries()) {
      const digest = digests[index];
      if (index < from || digest === undefined) {
        continue;
      }
      if (
        folder["@removed"] === undefined &&
        // oxlint-disable-next-line no-await-in-loop -- one folder after another
        (await standingOf(read, folder, digest)) === "keep" &&
        isPlace(folder.id)
      ) {
        // Use Graph's stable aliases for these folders so a content read
        // knows its role without an extra request outside its own folder.
        places.push(aliases.get(digest) ?? folder.id);
      }
      listing.after = digest;
    }
    if (onward === null) {
      return;
    }
    listing.token = onward;
    listing.after = null;
  }
};

/**
 * The mailbox's folders to sync, a read at a time, going on from the
 * cursor; a read that moved nothing on waits as for a rate limit.
 */
const placesOf = async (
  {
    cursor,
    deadline,
    requests,
  }: { cursor: string | null; deadline: number; requests: number },
  api: Api
): Promise<ListedPlaces> => {
  const listing = listingOf(cursor);
  const from = listingCursor(listing);
  const places: string[] = [];
  try {
    await listFolders(
      listingReads(api, { deadline, requests }),
      listing,
      places
    );
    return { places, cursor: null };
  } catch (error) {
    if (!(error instanceof OutOfRoomError)) {
      throw error;
    }
  }
  const at = listingCursor(listing);
  // Nothing moved on: Graph is too slow for one read to take one page.
  if (places.length === 0 && at === from) {
    throw new ToolError("Microsoft 365 didn't answer in time", {
      code: "unavailable",
    });
  }
  return { places, cursor: at };
};

// A folder's messages.

/**
 * Where a page of Graph's was split: the entry the next sync page starts
 * at (`at`), and the key of the one before it (`key`).
 */
const Split = v.object({ at: v.number().integer().min(1), key: v.string() });
type SplitAt = Infer<typeof Split>;

const Token = v.object({
  kind: v.enum(["skip", "delta"]),
  value: v.string().min(1),
});

/**
 * Where a folder's read goes on: its listing from a skip token (none: its
 * first page), or its changes from a token; either way from where that
 * token's Graph page was split (`after`), if it was. Each is one mode's
 * whole checkpoint; an empty or a mixed one is neither.
 */
const Checkpoint = v.union(
  v.object({
    listing: v.object({
      skip: v.string().min(1).nullable(),
      after: Split.nullable(),
    }),
  }),
  v.object({ changes: v.object({ token: Token, after: Split.nullable() }) })
);
type Position = Infer<typeof Checkpoint>;

/** The position `checkpoint` names; one it can't read starts over. */
const positionOf = (checkpoint: string): Position => {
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
 * Where a read is: in `changes` or the listing, Graph's token from there
 * (none: the listing's first page), and where its Graph page was split.
 */
interface Reading {
  changes: boolean;
  token: DeltaToken | null;
  after: SplitAt | null;
}

/** The checkpoint a read goes on from at `reading`. */
const checkpointOf = ({ changes, token, after }: Reading): string => {
  if (changes) {
    if (token === null) {
      throw new Error("Changes go on from a token");
    }
    return JSON.stringify({ changes: { token, after } });
  }
  if (token?.kind === "delta") {
    throw new Error("A listing goes on from a skip token");
  }
  return JSON.stringify({ listing: { skip: token?.value ?? null, after } });
};

/** One page of a folder's delta: from a token, or its listing's start. */
const feedPage = async (
  api: Api,
  place: string,
  token: DeltaToken | null
): Promise<FeedPage> => {
  try {
    return await api.get(deltaRoute, {
      path: { folder: place },
      query:
        token === null
          ? {
              $select: entryFields,
              $expand: `attachments($select=${attachmentFields})`,
            }
          : { [`$${token.kind}token`]: token.value },
      headers: { prefer: `${prefer}, odata.maxpagesize=${deltaPageSize}` },
      returns: Feed,
    });
  } catch (error) {
    if (isTokenGone(error, token !== null)) {
      throw restart("Graph no longer has the folder's changes from there");
    }
    throw error;
  }
};

/** A message's key in a folder: `<folder>/<message>`. */
const keyIn = (place: string, id: string): string => `${place}/${id}`;

/** An entry's key in its Graph page: its ID and `changeKey`. */
const entryKeyOf = ({ id, changeKey }: Entry): string =>
  `${id}\n${changeKey ?? ""}`;

/**
 * Whether an attachment is a file to sync: a file, not inline, with an ID
 * (one Graph sends without one is no item, and fails no page).
 */
const isFile = (
  attachment: Attachment
): attachment is Attachment & { id: string } =>
  attachment["@odata.type"] === "#microsoft.graph.fileAttachment" &&
  attachment.isInline !== true &&
  typeof attachment.id === "string" &&
  attachment.id !== "";

type Item = InferInput<typeof brainItem>;

/**
 * A message as the Brain's items: itself, then each of its files, as the
 * native sync said them. One without a version or a time doesn't fit an
 * item, which the SDK then leaves out by its ID.
 */
/** Folds newlines in a header or title field so sender-supplied values cannot inject headers. */
const oneLine = (value: string): string =>
  value.replaceAll(/[\r\n]+/gu, " ").trim();

/**
 * Version of `textOf`'s written text format, folded into `item.version` for
 * message items (not attachments). Bump whenever header lines or formatting
 * written by `textOf` change so the next relist sees already-synced messages
 * as changed and re-writes them in the new format.
 */
const textFormatVersion = "v2";

const itemsOf = (place: string, owner: string, entry: Entry): Item[] => {
  const rawVersion = entry.changeKey ?? entry.lastModifiedDateTime ?? "";
  const message: Item = {
    id: keyIn(place, entry.id),
    kind: "mail",
    version: rawVersion === "" ? "" : `${textFormatVersion}:${rawVersion}`,
    changedAt: entry.lastModifiedDateTime ?? "",
    title: oneLine(entry.subject ?? ""),
    readers: [{ kind: "account", id: owner }],
    changedBy: null,
    partOf: null,
  };
  const files = (entry.attachments ?? [])
    .filter((each) => isFile(each) && isSegment(each.id))
    .slice(0, maxParts);
  return [
    message,
    ...files.map((file) => ({
      ...message,
      id: `${message.id}/${file.id}`,
      version: rawVersion,
      title: file.name ?? "",
      partOf: message.id,
    })),
  ];
};

/** Whether an entry says the message went away from the folder. */
const isRemoved = (entry: Entry): boolean => entry["@removed"] !== undefined;

/**
 * The page `entries` make, the last entry of each message counting (a
 * message that changed twice in a round may come twice): its items, and,
 * in changes, the messages gone as deleted IDs. A draft is neither, nor a
 * message whose ID isn't one path segment: its key would read as another
 * message's file (`<folder>/<message>/<attachment>`), and no path could
 * read its content.
 */
const pageOf = (
  place: string,
  owner: string,
  entries: readonly Entry[],
  changes: boolean
) => {
  const standing = [
    ...new Map(
      entries
        .filter((entry) => isSegment(entry.id))
        .map((entry) => [entry.id, entry])
    ).values(),
  ];
  return {
    records: standing
      .filter((entry) => !isRemoved(entry) && entry.isDraft !== true)
      .flatMap((entry) => itemsOf(place, owner, entry)),
    deleted: changes
      ? standing.filter(isRemoved).map(({ id }) => keyIn(place, id))
      : [],
  };
};

/** How many records and deleted IDs an entry adds to a page, at most. */
const weightOf = (entry: Entry): { records: number; deleted: number } => {
  if (isRemoved(entry)) {
    return { records: 0, deleted: 1 };
  }
  return {
    records:
      entry.isDraft === true
        ? 0
        : 1 +
          Math.min((entry.attachments ?? []).filter(isFile).length, maxParts),
    deleted: 0,
  };
};

/**
 * Where a sync page starts in Graph's page: where it was split, where the
 * entry before it is still the one it was; else after the first entry of
 * that key (a page that shifted), or from the start where none is.
 */
const startOf = (feed: FeedPage, after: SplitAt | null): number => {
  if (after === null) {
    return 0;
  }
  const before = feed.value[after.at - 1];
  if (before !== undefined && entryKeyOf(before) === after.key) {
    return after.at;
  }
  return feed.value.findIndex((entry) => entryKeyOf(entry) === after.key) + 1;
};

/** What one page reads with: which folder, whose mail, in which mode, until when. */
interface PageRead {
  api: Api;
  place: string;
  owner: string;
  changes: boolean;
  /** When it stops asking Graph (ms since the epoch). */
  until: number;
}

/**
 * The page from `at`, having taken `entries` and sent `sent` of the call's
 * requests: Graph's pages, one after another, while a request, time and
 * room for records are left, to the round's delta link, from which the
 * changes go on. Graph's page that would take the page past its records or
 * deleted IDs is split, the rest read again by the next page from there.
 */
const followFeed = async (
  read: PageRead,
  at: Reading,
  entries: readonly Entry[],
  sent: number
): Promise<SyncPage<typeof brainItem>> => {
  const { place, owner, changes } = read;
  const answer = (taken: readonly Entry[], on: Reading, hasMore: boolean) => ({
    ...pageOf(place, owner, taken, changes),
    checkpoint: checkpointOf(on),
    hasMore,
  });
  const feed = await feedPage(read.api, place, at.token);
  const next = feed["@odata.nextLink"];
  const end = feed["@odata.deltaLink"];
  // Checked before any of the page is passed on: a page cut short, or with
  // a link no token can be read from, passes on none of it. Ending a
  // listing there would erase every message it didn't reach.
  if (next === undefined && end === undefined) {
    throw new ToolError("Graph's delta page has no link on", {
      code: "failed",
    });
  }
  const onward =
    next === undefined
      ? deltaTokenOf(end ?? "", "delta")
      : deltaTokenOf(next, "skip");
  const taken = [...entries];
  const weight = { records: 0, deleted: 0 };
  for (const each of taken.map(weightOf)) {
    weight.records += each.records;
    weight.deleted += each.deleted;
  }
  const start = startOf(feed, at.after);
  for (const [index, entry] of feed.value.entries()) {
    if (index < start) {
      continue;
    }
    const each = weightOf(entry);
    if (
      weight.records + each.records > pageRecords ||
      weight.deleted + each.deleted > pageRecords
    ) {
      // Nothing of this Graph page taken yet: the page ends where it began,
      // and the next reads this Graph page again from there.
      if (index === start) {
        // One entry is at most a page: the entries before it are some.
        if (taken.length === 0) {
          throw new Error("An entry takes more than a page");
        }
        return answer(taken, at, true);
      }
      const before = feed.value[index - 1];
      if (before === undefined) {
        throw new Error("A page splits after an entry");
      }
      return answer(
        taken,
        { ...at, after: { at: index, key: entryKeyOf(before) } },
        true
      );
    }
    taken.push(entry);
    weight.records += each.records;
    weight.deleted += each.deleted;
  }
  if (next === undefined) {
    return answer(taken, { changes: true, token: onward, after: null }, false);
  }
  const on: Reading = { changes, token: onward, after: null };
  // A page full of records or deleted IDs asks Graph for no more.
  if (
    sent >= requestsPerRead ||
    Date.now() >= read.until ||
    weight.records >= pageRecords ||
    weight.deleted >= pageRecords
  ) {
    return answer(taken, on, true);
  }
  return await followFeed(read, on, taken, sent + 1);
};

/** The person's own Entra object ID, in lower case: their mail's reader. */
const ownerOf = async (api: Api): Promise<string> => {
  const { id } = await api.get(me, { query: { $select: "id" }, returns: Me });
  return id.toLowerCase();
};

/** One page of `place` from `from`. */
const readPage = async (
  api: Api,
  place: string,
  from: Reading
): Promise<SyncPage<typeof brainItem>> => {
  const until = Date.now() + pageMillis;
  const owner = await ownerOf(api);
  // The owner's read was the page's first request: the feed's first is
  // its second.
  return await followFeed(
    { api, place, owner, changes: from.changes, until },
    from,
    [],
    2
  );
};

// Content.

const Address = v.object({
  emailAddress: v
    .object({
      name: v.string().nullable().optional(),
      address: v.string().nullable().optional(),
    })
    .nullable()
    .optional(),
});

const classifications = new Map<string, "primary" | "updates">([
  ["focused", "primary"],
  ["other", "updates"],
]);
const MessageSchema = v.object({
  inferenceClassification: v.string().nullable().optional(),
  conversationId: v.string().nullable().optional(),
  receivedDateTime: v.string().nullable().optional(),
  internetMessageHeaders: v
    .array(v.object({ name: v.string(), value: v.string() }))
    .nullable()
    .optional(),
  id: v.string().nullable().optional(),
  subject: v.string().nullable().optional(),
  body: v
    .object({ content: v.string().nullable().optional() })
    .nullable()
    .optional(),
  from: Address.nullable().optional(),
  toRecipients: v.array(Address.nullable()).nullable().optional(),
  ccRecipients: v.array(Address.nullable()).nullable().optional(),
  sentDateTime: v.string().nullable().optional(),
  webLink: v.string().nullable().optional(),
});
type Message = Infer<typeof MessageSchema>;

const messageFields =
  "id,subject,body,from,toRecipients,ccRecipients,sentDateTime,conversationId,receivedDateTime,inferenceClassification,internetMessageHeaders,webLink";

/** A recipient, as a mail's header line writes it. */
const addressOf = (
  recipient: Infer<typeof Address> | null | undefined
): string => {
  const name = recipient?.emailAddress?.name ?? "";
  const address = recipient?.emailAddress?.address ?? "";
  if (name === "" || name === address) {
    return address;
  }
  return address === "" ? name : `${name} <${address}>`;
};

/**
 * A message's text: unforgeable v2 format header, its header lines, then its
 * body as text.
 */
const textOf = (message: Message): string => {
  const lines = [
    ["Format", "mail-v2"],
    ["From", oneLine(addressOf(message.from))],
    ["To", oneLine((message.toRecipients ?? []).map(addressOf).join(", "))],
    ["Cc", oneLine((message.ccRecipients ?? []).map(addressOf).join(", "))],
    ["Date", oneLine(message.sentDateTime ?? "")],
    ["Subject", oneLine(message.subject ?? "")],
    ["Link", oneLine(message.webLink ?? "")],
  ]
    .filter(([, value]) => value !== "")
    .map(([name, value]) => `${name}: ${value}`);
  return `${lines.join("\n")}\n\n${message.body?.content ?? ""}`;
};

/**
 * Codes that say an item has no content to read for good: gone, past what
 * connect's egress reads of one answer, or a request Graph won't take.
 * Any other failure (throttled, unavailable, the egress, Graph failing, a
 * refusal, which the SDK can't tell from a lapsed sign-in) fails the read,
 * to be asked again.
 */
const noContentCodes: ReadonlySet<string> = new Set([
  "not_found",
  "gone",
  "too_large",
  "invalid",
]);

/** Null where a read failed for good (`noContentCodes`); else the failure, thrown. */
const noContent = (error: unknown): null => {
  const code = codeOf(error);
  if (code !== undefined && noContentCodes.has(code)) {
    return null;
  }
  throw error;
};

/**
 * The shapes of an item's ID (`content.itemId`): a message in a folder,
 * and a file attached to it. The folder's part is named apart from the
 * place's `{folder}`.
 */
const itemShapes = ["{box}/{message}", "{box}/{message}/{attachment}"];

/** An item's ID, read: its message, and its file if it is one. */
interface ItemId {
  message: string;
  attachment: string | null;
}

/**
 * What `id` names in `place`: a message of it, or a file attached to one;
 * undefined for an ID of another folder, or with a part no path can carry.
 */
const itemIdOf = (place: string, id: string): ItemId | undefined => {
  const [box, message, attachment, ...rest] = id.split("/");
  if (
    box !== place ||
    message === undefined ||
    !isSegment(message) ||
    (attachment !== undefined && !isSegment(attachment)) ||
    rest.length > 0
  ) {
    return undefined;
  }
  return { message, attachment: attachment ?? null };
};

/** What one item's content read found, and the requests it took. */
interface Found {
  content: BrainContent["content"] | "later";
  about?: BrainContent["about"];
  requests: number;
}

/** What `content` takes of a read's answer: its bytes as JSON. */
const bytesOf = (content: BrainContent["content"]): number =>
  new TextEncoder().encode(JSON.stringify(content)).byteLength;

/** What an item's content takes as JSON besides its text or base64: its ID, type, keys. */
const contentOverheadBytes = 1024;

/** A message's text, or none (`noContent`). */
const messageContent = async (
  api: Api,
  message: string,
  place: string,
  room: number
): Promise<Found> => {
  let found: Message;
  try {
    found = await api.get(messageRoute, {
      path: { message },
      query: { $select: messageFields },
      headers: { prefer },
      returns: MessageSchema,
    });
  } catch (error) {
    return { content: noContent(error), requests: 1 };
  }
  const content = { type: "text" as const, text: textOf(found) };
  const size = bytesOf(content) + contentOverheadBytes;
  // Past what any read answers: no read will ever have room for it.
  if (size > maxReadBytes) {
    return { content: null, requests: 1 };
  }
  const about = mailAbout(
    {
      at: Date.parse(found.receivedDateTime ?? ""),
      thread: found.conversationId ?? "",
      sent: place === sentItems ? true : null,
      inInbox: place === inbox,
      category:
        classifications.get(found.inferenceClassification ?? "") ?? null,
      from: found.from?.emailAddress?.address ?? null,
      to: (found.toRecipients ?? []).map(
        (recipient) => recipient?.emailAddress?.address ?? ""
      ),
      title: oneLine(found.subject ?? ""),
    },
    found.internetMessageHeaders ?? []
  );
  return { content: size > room ? "later" : content, requests: 1, about };
};

/** Base64's length for `size` bytes. */
const base64Length = (size: number): number => Math.ceil(size / 3) * 4;

/**
 * A file attached to a message: its bytes, or none where it isn't a file
 * to sync (inline, an Outlook item, a link), is past `maxFileBytes` as
 * Graph says or as connect's egress finds, or is gone.
 */
const attachmentContent = async (
  api: Api,
  path: { message: string; attachment: string },
  { room, deadline }: { room: number; deadline: number }
): Promise<Found> => {
  let file: Attachment;
  try {
    file = await api.get(attachmentRoute, {
      path,
      query: { $select: attachmentFields },
      headers: { prefer: immutable },
      returns: AttachmentSchema,
    });
  } catch (error) {
    return { content: noContent(error), requests: 1 };
  }
  const size = file.size ?? 0;
  if (!isFile(file) || size > maxFileBytes) {
    return { content: null, requests: 1 };
  }
  if (
    base64Length(size) + contentOverheadBytes > room ||
    Date.now() >= deadline
  ) {
    return { content: "later", requests: 1 };
  }
  let bytes: Uint8Array;
  try {
    bytes = await api.get(attachmentValueRoute, {
      path,
      headers: { prefer: immutable },
      as: "bytes",
    });
  } catch (error) {
    // Its item was read: a refusal of its bytes alone is a file blocked.
    return {
      content: codeOf(error) === "access_denied" ? null : noContent(error),
      requests: 2,
    };
  }
  if (bytes.byteLength > maxFileBytes) {
    return { content: null, requests: 2 };
  }
  // Larger than Graph said: left for a read with room for it.
  if (base64Length(bytes.byteLength) + contentOverheadBytes > room) {
    return { content: "later", requests: 2 };
  }
  return {
    content: {
      type: "file",
      contentType:
        file.contentType === null ||
        file.contentType === undefined ||
        file.contentType === ""
          ? unknownType
          : file.contentType,
      base64: toBase64(bytes),
    },
    requests: 2,
  };
};

/** The content of the item `id` in `place` (`Found`). */
const contentOf = async (
  api: Api,
  place: string,
  id: string,
  bounds: { room: number; deadline: number }
): Promise<Found> => {
  const named = itemIdOf(place, id);
  if (named === undefined) {
    return { content: null, requests: 0 };
  }
  return named.attachment === null
    ? await messageContent(api, named.message, place, bounds.room)
    : await attachmentContent(
        api,
        { message: named.message, attachment: named.attachment },
        bounds
      );
};

/**
 * The content of `ids` in the folder `place`, one item at a time, in
 * order, while time, two requests (an item takes up to two) and room
 * last. One that doesn't fit what is left, or whose time ran out while it
 * was read, ends the read; one that no read could ever answer has none.
 * The IDs left out are the Brain's to ask for again.
 */
const mailContent = async (
  {
    ids,
    args,
    deadline,
  }: { ids: readonly string[]; args: { place: string }; deadline: number },
  api: Api
): Promise<BrainContent[]> => {
  const read: BrainContent[] = [];
  let left = requestsPerRead;
  let room = maxReadBytes;
  for (const id of ids) {
    if (Date.now() >= deadline || !(left >= 2)) {
      break;
    }
    // oxlint-disable-next-line no-await-in-loop -- one item after another, within the read's room
    const each = await contentOf(api, args.place, id, { room, deadline });
    left -= each.requests;
    // Left for a read with the room or the time for it: never none, as
    // an item that could never fit has none already.
    if (each.content === "later") {
      break;
    }
    read.push({
      id,
      content: each.content,
      ...(each.about === undefined ? {} : { about: each.about }),
    });
    room -= bytesOf(each.content) + contentOverheadBytes;
  }
  return read;
};

/** A person's own mailbox: each folder's messages and files, changes and removals. */
export const mailItems = sync({
  description:
    "The messages and attached files of each folder of a person's own mailbox, with their changes and removals",
  action: "me.mailFolders.messages.list",
  place: graphId,
  places: {
    routes: [`GET ${foldersDeltaRoute}`, `GET ${folderRoute}`],
    list: placesOf,
  },
  routes: [`GET ${deltaRoute}`],
  record: brainItem,
  read: async ({ checkpoint, mode, args }, api) => {
    const position = checkpoint === null ? null : positionOf(checkpoint);
    if (mode === "listing") {
      // A checkpoint of changes, read as a listing's: the caller asked wrong.
      if (position !== null && !("listing" in position)) {
        throw new Error("Not a listing's checkpoint");
      }
      const skip = position?.listing.skip ?? null;
      return await readPage(api, args.place, {
        changes: false,
        token: skip === null ? null : { kind: "skip", value: skip },
        after: position?.listing.after ?? null,
      });
    }
    if (position === null || !("changes" in position)) {
      throw new Error("Not a checkpoint of changes");
    }
    return await readPage(api, args.place, {
      changes: true,
      ...position.changes,
    });
  },
  content: {
    routes: [
      `GET ${messageRoute}`,
      `GET ${attachmentRoute}`,
      `GET ${attachmentValueRoute}`,
    ],
    itemId: itemShapes,
    read: mailContent,
  },
});
