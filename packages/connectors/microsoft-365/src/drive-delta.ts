import { toBase64, ToolError, v } from "@grasp-os/sdk/connector";
import type {
  Api,
  brainItem,
  BrainContent,
  Infer,
  InferInput,
  SyncPage,
} from "@grasp-os/sdk/connector";

import { graphHost } from "./graph.ts";

// One drive's files as the Brain's items, read through its driveItem
// delta: a sync's pages of them, and their content by ID. A sync names its
// drive (`DeltaDrive`): its ID, its routes and their path parameters, and
// what one of its files is as an item. Every request is built here, on
// those routes.
//
// How it reads (https://learn.microsoft.com/en-us/graph/api/driveitem-delta?view=graph-rest-1.0):
// a listing takes the delta's latest token first (`token=latest`, "returns
// empty response with latest delta token"), then reads the whole drive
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
// Content is read by ID: the item, for its size and type, then its
// download, which Graph answers with a redirect to the file's storage that
// connect's egress follows once without the token. Connect's egress binds
// `{item}` to the IDs asked for; an item Graph says is now in another
// drive, or in none, has no content here, never another drive's bytes.
//
// NEEDS A REAL TENANT TO CONFIRM (not documented by Microsoft): that a
// delta token read again answers the same entries in the same order (a
// page split below goes on after the last entry it passed, found by its
// ID and eTag, and from the page's start where it isn't found, which
// reads some again but skips none).

/**
 * The entries one page passes on at most, and so its records and its
 * deleted IDs: what a page may answer (a sync's 100), asked of Graph as
 * its page size (`$top`), which it may not keep to.
 */
const pageSize = 100;

/**
 * Every request one call of the connector may send (connect's
 * `connectorIsolateRequests`): a content read counts its own.
 */
const requestsPerRead = 50;

/**
 * The largest file whose content is read: what a tool reads
 * (`maxReadBytes`), as library-sync.ts read, so no file has content after
 * the cutover that it hadn't before.
 */
const maxFileBytes = 4 * 1024 * 1024;

/**
 * The content one read answers together, as JSON (`syncPageLimits
 * .contentBytes`): a file that would take it past this is left for the
 * Brain to ask for again.
 */
const maxReadBytes = 8 * 1024 * 1024;

/** What a file's content takes as JSON besides its base64: its ID, type, keys. */
const contentOverheadBytes = 1024;

/** The content type of a file Graph names none for. */
const unknownType = "application/octet-stream";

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
export type Entry = Infer<typeof DeltaEntry>;

const entryFields =
  "id,name,eTag,lastModifiedDateTime,file,deleted,remoteItem,parentReference,lastModifiedBy";

const DeltaPage = v.object({
  value: v.array(DeltaEntry),
  "@odata.nextLink": v.string().optional(),
  "@odata.deltaLink": v.string().optional(),
});
type Feed = Infer<typeof DeltaPage>;

/** A file as its content is read: its size and type, what it is and where. */
const Item = v.object({
  size: v.number().min(0).nullable().optional(),
  file: v
    .object({ mimeType: v.string().nullable().optional() })
    .nullable()
    .optional(),
  remoteItem: facet,
  deleted: facet,
  parentReference: v
    .object({ driveId: v.string().nullable().optional() })
    .nullable()
    .optional(),
});

const itemFields = "size,file,remoteItem,deleted,parentReference";

/** An ID a path can carry as `{item}`: the egress's own rule for a segment. */
export const itemId = v.string().segment();

/**
 * A drive a sync reads: its ID, which an entry or item must name to be
 * its own; its routes, each filled with `path` (and an item's with
 * `{item}`); and what one of its files is as the Brain's item.
 */
export interface DeltaDrive {
  id: string;
  routes: { delta: string; item: string; content: string };
  path: Readonly<Record<string, string>>;
  recordOf: (entry: Entry) => InferInput<typeof brainItem>;
}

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
      token: v.string().nullable(),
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
export type Position = Infer<typeof Checkpoint>;

/** Starts a new listing: the checkpoint isn't one to go on from. */
export const restart = (why: string): ToolError =>
  new ToolError(why, { code: "restart" });

/**
 * The position `checkpoint` names: one it can't read, or doesn't recognise
 * as one mode's whole checkpoint (an empty or a mixed one), starts over.
 */
export const checkpointPosition = (checkpoint: string): Position => {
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
 * The token at the end of a delta link's path, as Graph writes it:
 * `delta(token='…')` or `delta(token=…)`, percent-encoded as the link has
 * it.
 */
const pathToken = /\/delta\(token=(?<quote>'?)(?<token>[^')/]+)\k<quote>\)$/u;

/**
 * The token a delta link's whole query carries, as Graph writes it:
 * `delta?(token='…')`, the URL's parser having written its quotes as
 * `%27` (as it writes one the token holds).
 */
const queryToken = /^\?\(token=(?<quote>(?:%27)?)(?<token>[^)]+?)\k<quote>\)$/u;

/**
 * The delta token of a link Graph handed back, in each form the delta
 * page's examples write it (above) or as `?token=…`; only from Graph, over
 * HTTPS. The link itself is never followed.
 */
const tokenOf = (link: string): string => {
  let token: string | null = null;
  try {
    const url = new URL(link);
    if (url.protocol === "https:" && url.hostname === graphHost) {
      const quoted =
        pathToken.exec(url.pathname)?.groups?.token ??
        queryToken.exec(url.search)?.groups?.token;
      token =
        quoted === undefined
          ? url.searchParams.get("token")
          : decodeURIComponent(quoted);
    }
  } catch {
    throw new ToolError("Graph's delta link can't be read", {
      code: "failed",
    });
  }
  if (token === null || token === "") {
    throw new ToolError("Graph's delta link has no token", { code: "failed" });
  }
  return token;
};

/** The code of a ToolError, if `error` is one. */
export const codeOf = (error: unknown): string | undefined =>
  error instanceof ToolError ? error.details?.code : undefined;

/**
 * One Graph page of the drive's delta feed from `token` (none: from the
 * start), failing as Graph answers.
 */
const deltaOf = async (
  api: Api,
  drive: DeltaDrive,
  token: string | null
): Promise<Feed> =>
  await api.get(drive.routes.delta, {
    path: drive.path,
    query: {
      token: token ?? undefined,
      $select: entryFields,
      $top: pageSize,
    },
    returns: DeltaPage,
  });

/**
 * One Graph page of the drive's delta feed from `token` (none: from the
 * start), starting a new listing where Graph no longer knows the token.
 */
const feedPage = async (
  api: Api,
  drive: DeltaDrive,
  token: string | null
): Promise<Feed> => {
  try {
    return await deltaOf(api, drive, token);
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
 * The drive's latest delta token: where a listing's changes go on.
 * `latest` is no token the listing kept, so Graph's refusal of it fails
 * the page as Graph answered.
 */
const latestToken = async (api: Api, drive: DeltaDrive): Promise<string> => {
  const feed = await deltaOf(api, drive, "latest");
  const link = feed["@odata.deltaLink"];
  if (link === undefined) {
    throw new ToolError("Graph's latest delta has no link", { code: "failed" });
  }
  return tokenOf(link);
};

/** An entry's key in its Graph page: its ID and eTag. */
const keyOf = ({ id, eTag }: Entry): string => `${id} ${eTag ?? ""}`;

/**
 * Whether an entry went away from the drive: deleted, a shortcut, or
 * another drive's. An entry naming no drive is the drive's own: it comes
 * from the drive's own delta feed, Graph's itemReference says `driveId`
 * is "only returned if the item is located in a drive", and the delta page
 * says nothing of it being left out; library-sync.ts reads it so, and a
 * reading that dropped such entries would erase items the cutover keeps.
 * Content, which could hand over another drive's bytes, fails closed on
 * it instead (`contentOf`).
 */
const isGone = (driveId: string, entry: Entry): boolean =>
  (entry.deleted !== undefined && entry.deleted !== null) ||
  (entry.remoteItem !== undefined && entry.remoteItem !== null) ||
  (entry.parentReference?.driveId ?? driveId).toLowerCase() !==
    driveId.toLowerCase();

/**
 * What `entries` say, each ID once as its last entry has it ("The same
 * item may appear more than once in a delta feed … You should use the
 * last occurrence you see"): the files there are, and the IDs gone.
 */
const said = (drive: DeltaDrive, entries: readonly Entry[]) => {
  const last = new Map(entries.map((entry) => [entry.id, entry]));
  const records: InferInput<typeof brainItem>[] = [];
  const deleted: string[] = [];
  for (const entry of last.values()) {
    if (isGone(drive.id, entry)) {
      deleted.push(entry.id);
    } else if (entry.file !== undefined && entry.file !== null) {
      records.push(drive.recordOf(entry));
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

/** A page of a listing of `drive` from `position` (null: its first). */
export const listed = async (
  api: Api,
  drive: DeltaDrive,
  position: Extract<Position, { listing: unknown }> | null
): Promise<SyncPage<typeof brainItem>> => {
  const began = position?.listing.began ?? (await latestToken(api, drive));
  const token = position?.listing.token ?? null;
  const feed = await feedPage(api, drive, token);
  const { entries, rest } = portionOf(feed, position?.listing.after ?? null);
  // A listing says what there is: what is gone is left out.
  const { records } = said(drive, entries);
  const next = feed["@odata.nextLink"];
  // A page with neither link is cut short: ending the listing there would
  // erase every item it didn't reach.
  if (next === undefined && feed["@odata.deltaLink"] === undefined) {
    throw new ToolError("Graph's delta page has no link on", {
      code: "failed",
    });
  }
  const nextToken = next === undefined ? null : tokenOf(next);
  /** Where the listing goes on: in this Graph page, its next, or its changes. */
  const goOn = (checkpoint: Position) => ({
    records,
    checkpoint: JSON.stringify(checkpoint),
    hasMore: "listing" in checkpoint,
  });
  if (rest !== null) {
    return goOn({ listing: { token, began, after: rest } });
  }
  if (nextToken === null) {
    return goOn({ changes: { token: began, after: null } });
  }
  return goOn({ listing: { token: nextToken, began, after: null } });
};

/** A page of `drive`'s changes since `token`. */
export const changed = async (
  api: Api,
  drive: DeltaDrive,
  { token, after }: { token: string; after: SplitAt | null }
): Promise<SyncPage<typeof brainItem>> => {
  const feed = await feedPage(api, drive, token);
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
  const { records, deleted } = said(drive, entries);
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

/** Base64's length for `size` bytes. */
const base64Length = (size: number): number => Math.ceil(size / 3) * 4;

/** A file's item, as its read found it. */
type FoundItem = Infer<typeof Item>;

/**
 * Whether `item` is a file of the drive `driveId` with content to read: a
 * file, no shortcut, not deleted, in this drive (one moved to another
 * drive under the same ID, or named in no drive, could be another's
 * bytes), neither empty nor past `maxFileBytes`.
 */
const isReadableIn = (driveId: string, item: FoundItem): boolean => {
  const size = item.size ?? 0;
  const inDrive = item.parentReference?.driveId;
  return (
    item.file !== undefined &&
    item.file !== null &&
    (item.remoteItem === undefined || item.remoteItem === null) &&
    (item.deleted === undefined || item.deleted === null) &&
    typeof inDrive === "string" &&
    inDrive.toLowerCase() === driveId.toLowerCase() &&
    size > 0 &&
    size <= maxFileBytes
  );
};

/**
 * The bytes of the file `id` of `drive`, or null where there are none to
 * read: gone, blocked from download, or past what connect's egress reads
 * of one answer (`too_large`), whatever Graph said of its size.
 */
const downloadOf = async (
  api: Api,
  drive: DeltaDrive,
  id: string
): Promise<Uint8Array | null> => {
  try {
    // Graph redirects to the file's storage, which the egress follows.
    return await api.get(drive.routes.content, {
      path: { ...drive.path, item: id },
      as: "bytes",
    });
  } catch (error) {
    const code = codeOf(error);
    if (
      code === "not_found" ||
      code === "access_denied" ||
      code === "too_large"
    ) {
      return null;
    }
    throw error;
  }
};

/**
 * The content of the file `id` of `drive`, or null where none is
 * readable (an ID no path can carry, not a file, a shortcut, deleted, in
 * another drive or in none, empty, past `maxFileBytes` as Graph says or
 * as connect's egress finds, one Graph no longer has, or one whose
 * download it refuses); "later" where it would take the read past `room`
 * bytes or past `deadline`; and the requests it took. A refusal of the
 * item itself fails the read: the SDK can't tell a 401 (the token
 * revoked, Conditional Access) from a 403, and the item's metadata is the
 * delta's, which the account reads; a file blocked for download alone is
 * refused at its download.
 */
const contentOf = async (
  api: Api,
  drive: DeltaDrive,
  id: string,
  { room, deadline }: { room: number; deadline: number }
): Promise<{
  content: BrainContent["content"] | "later";
  requests: number;
}> => {
  const named = itemId["~standard"].validate(id);
  if (named instanceof Promise || named.issues !== undefined) {
    return { content: null, requests: 0 };
  }
  let item: FoundItem;
  try {
    item = await api.get(drive.routes.item, {
      path: { ...drive.path, item: id },
      query: { $select: itemFields },
      returns: Item,
    });
  } catch (error) {
    if (codeOf(error) === "not_found") {
      return { content: null, requests: 1 };
    }
    throw error;
  }
  if (!isReadableIn(drive.id, item)) {
    return { content: null, requests: 1 };
  }
  if (
    base64Length(item.size ?? 0) + contentOverheadBytes > room ||
    Date.now() >= deadline
  ) {
    return { content: "later", requests: 1 };
  }
  const bytes = await downloadOf(api, drive, id);
  if (bytes === null || bytes.byteLength > maxFileBytes) {
    return { content: null, requests: 2 };
  }
  // Larger than Graph said: left for a read with room for it.
  if (base64Length(bytes.byteLength) + contentOverheadBytes > room) {
    return { content: "later", requests: 2 };
  }
  return {
    content: {
      type: "file",
      contentType: item.file?.mimeType ?? unknownType,
      base64: toBase64(bytes),
    },
    requests: 2,
  };
};

/**
 * The content of `ids` in `drive`, one file at a time, in order, while
 * time, requests and room last: a file takes up to two requests. The IDs
 * left out are the Brain's to ask for again.
 */
export const driveContent = async (
  api: Api,
  drive: DeltaDrive,
  { ids, deadline }: { ids: readonly string[]; deadline: number }
): Promise<BrainContent[]> => {
  const read: BrainContent[] = [];
  let requests = requestsPerRead;
  let room = maxReadBytes;
  for (const id of ids) {
    if (Date.now() >= deadline || requests < 2) {
      break;
    }
    // oxlint-disable-next-line no-await-in-loop -- one file after another, within the read's room
    const each = await contentOf(api, drive, id, { room, deadline });
    if (each.content === "later") {
      break;
    }
    read.push({ id, content: each.content });
    requests -= each.requests;
    room -=
      each.content?.type === "file"
        ? each.content.base64.length + contentOverheadBytes
        : contentOverheadBytes;
  }
  return read;
};
