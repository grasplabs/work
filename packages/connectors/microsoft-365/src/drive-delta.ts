import {
  codeOf,
  contentBytes,
  fileContentBytes,
  isPathSegment,
  maxReadBytes,
  restart,
  syncPageLimits,
  toBase64,
  ToolError,
  v,
} from "@grasp-os/sdk/connector";
import type {
  Api,
  brainItem,
  BrainContent,
  Infer,
  InferInput,
  SyncPage,
} from "@grasp-os/sdk/connector";

import { graphHost, isSameDrive } from "./graph.ts";

// What every declared sync of a drive's files reads alike: its walk of the
// drive's delta feed (`drivePage`), the token of a delta link Graph hands
// back, and a file's content by its ID. Which drive it is, and who reads
// each of its files, stay each sync's own (`DriveFeed`).
//
// How a drive's feed is walked
// (https://learn.microsoft.com/en-us/graph/api/driveitem-delta?view=graph-rest-1.0):
// a listing takes the delta's latest token first (`token=latest`, "returns
// empty response with latest delta token"), then reads the whole drive
// from no token, a Graph page at a time, and ends at that latest token,
// where its changes go on: nothing changed while it went on is missed.
// Changes go on from each delta link's token. Graph's links are never
// followed: only their token is kept. A token Graph no longer knows (410,
// or a 404 to a token) starts a new listing.
//
// What goes away: an entry with the `deleted` facet, one that is a
// shortcut to another drive's item (`remoteItem`), and one of another
// drive. A change's page names them in `deleted`; a listing leaves them
// out. A live permission read that refuses a file or finds it gone names
// it in `deleted` in either mode, even on an otherwise empty listing.
//
// NEEDS A REAL TENANT TO CONFIRM (not documented by Microsoft): that a
// delta token read again answers the same entries in the same order (a
// page split below goes on after the last entry it passed, found by its ID
// and eTag, and from the page's start where it isn't found, which reads
// some again but skips none).
//
// Content is read by ID: the item, for its size and type, then its
// download, which Graph answers with a redirect to the file's storage that
// connect's egress follows once without the token. Connect's egress binds
// `{item}` to the IDs asked for; an item Graph says is now in another
// drive, or in none, has no content here, never another drive's bytes.

/** The content type of a file Graph names none for. */
const unknownType = "application/octet-stream";

const facet = v.object({}).nullable().optional();

/** A file as its content is read: its size and type, what it is and where. */
const Item = v.object({
  eTag: v.string().nullable().optional(),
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

/**
 * A drive whose files' content a sync reads: its ID, which an item must
 * name to be its own; the routes of an item and of its download, each
 * filled with `path` and the item's ID as `{item}`.
 */
export interface DriveFiles {
  /** OneDrive files have individual readers, bound to the version read. */
  perFileSharing?: true;
  driveId: string;
  routes: { item: string; content: string };
  path: Readonly<Record<string, string>>;
}

/** Graph refused this item. A 401 fails the whole read, as does a throttle. */
export const itemForbidden = (error: unknown): boolean =>
  error instanceof ToolError && error.accessStatus === 403;

/**
 * The delta function a link's last path segment calls, as Graph writes it
 * (`delta(token=…)`, or namespace-qualified, `microsoft.graph.delta(…)`):
 * what its parentheses hold, still percent-encoded.
 */
const deltaCall = /^(?:microsoft\.graph\.)?delta\(token=(?<held>.*)\)$/u;

/** A query parameter written as a call, `(token=…)`: what it holds. */
const tokenCall = /^\(token=(?<held>.*)\)$/u;

/** How a link may write a token's quote: as it is, or percent-encoded. */
const quoteForms = ["'", "%27"] as const;

/** Whether `text` holds a quote in either form. */
const holdsQuote = (text: string): boolean =>
  quoteForms.some((quote) => text.includes(quote));

/**
 * The token `(token=…)` holds, still percent-encoded: between a quote on
 * each side, holding none of its own but an encoded one, or bare, with no
 * quote at all; never across a `)`. Null for anything else: quotes around
 * nothing, one quote alone, a quote on one side.
 */
const tokenHeld = (held: string): string | null => {
  if (held.includes(")")) {
    return null;
  }
  const open = quoteForms.find((quote) => held.startsWith(quote));
  const close = quoteForms.find((quote) => held.endsWith(quote));
  if (open === undefined && close === undefined) {
    return holdsQuote(held) || held === "" ? null : held;
  }
  if (
    open === undefined ||
    close === undefined ||
    held.length <= open.length + close.length
  ) {
    return null;
  }
  const inner = held.slice(open.length, -close.length);
  return inner.includes("'") ? null : inner;
};

/**
 * The delta token of a link Graph handed back, in each form the delta
 * page's examples write it: its last path
 * segment calling `delta(token='…')` (or `delta(token=…)`,
 * namespace-qualified or not), a query parameter `(token='…')` among any
 * others, or `?token=…`; only from Graph, over HTTPS. The link itself is
 * never followed.
 */
export const tokenOf = (link: string): string => {
  let token: string | null = null;
  try {
    const url = new URL(link);
    if (url.protocol === "https:" && url.hostname === graphHost) {
      const held =
        deltaCall.exec(url.pathname.split("/").at(-1) ?? "")?.groups?.held ??
        url.search
          .slice(1)
          .split("&")
          .map((part) => tokenCall.exec(part)?.groups?.held)
          .find((each) => each !== undefined);
      if (held === undefined) {
        token = url.searchParams.get("token");
      } else {
        const raw = tokenHeld(held);
        token = raw === null ? null : decodeURIComponent(raw);
      }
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

/**
 * The entries one page passes on at most, and so its records and its
 * deleted IDs: what a page may answer (a sync's 100), asked of Graph as
 * its page size (`$top`), which it may not keep to.
 */
const pageSize = 100;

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
  folder: facet,
  root: facet,
  // Every key counts, even an unknown one. Only an empty facet means unshared.
  shared: v.record(v.json()).nullable().optional(),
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
      // A folder lost its sharing. Finish the round, scan the drive from
      // the root, then catch up from the round's saved delta token.
      sharing: v
        .union(
          v.literal("pending"),
          v.object({ scan: v.string().min(1).nullable() }),
          v.literal("catchUp")
        )
        .optional(),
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

/** Who may read a drive's file: as the Brain's item says it. */
export type DriveReaders = InferInput<typeof brainItem>["readers"];

/**
 * Who reads one file, as a feed found: its readers (null: the list
 * couldn't be read whole, never guessed); "gone" where the file is no
 * longer there; "late" where the page has no room left to find out.
 */
export type FileReaders = DriveReaders | "gone" | "late";

/**
 * What a page's drive is (`DriveFeed.open`): its ID, which an entry must
 * name to be its own, and who reads each of the files the page passes on
 * (`readersOf`, their IDs in the page's order), answered in that order.
 * A feed answers "late" for a tail of them alone and never for the first:
 * the page ends before the first file answered "late", and the next page
 * starts at it, so every page passes at least one file on.
 */
export interface OpenDrive {
  driveId: string;
  readersOf: (ids: readonly string[]) => Promise<FileReaders[]>;
}

/**
 * A drive whose delta feed a sync walks: its delta route, filled with
 * `path`, the headers its feed's requests send, and what the drive is
 * (`open`), read on each page: before its feed where the feed
 * `checksFirst`, else beside it. `open` fails the page where the drive
 * isn't one to read, and nothing of the feed is passed on.
 */
export interface DriveFeed {
  /** OneDrive must refresh inherited permissions when a folder loses sharing. */
  perFileSharing?: true;
  delta: string;
  path: Readonly<Record<string, string>>;
  headers: Readonly<Record<string, string>>;
  checksFirst: boolean;
  open: () => Promise<OpenDrive>;
}

/**
 * Two reads sent at once: their answers, or the failure of the first in
 * this order that failed, never of whichever failed sooner, so how fast
 * Graph answers never decides how a page fails.
 */
export const together = async <First, Second>(
  first: Promise<First>,
  second: Promise<Second>
): Promise<[First, Second]> => {
  const [one, two] = await Promise.allSettled([first, second]);
  if (one.status === "rejected") {
    throw one.reason;
  }
  if (two.status === "rejected") {
    throw two.reason;
  }
  return [one.value, two.value];
};

/**
 * What the feed's drive is (`open`) and the page's own reads of the feed
 * (`read`): one after the other where the feed `checksFirst`, else at
 * once.
 */
const opened = async <Answer>(
  feed: DriveFeed,
  read: () => Promise<Answer>
): Promise<[OpenDrive, Answer]> => {
  if (feed.checksFirst) {
    const open = await feed.open();
    return [open, await read()];
  }
  return await together(feed.open(), read());
};

/**
 * One Graph page of the drive's delta feed from `token` (none: from the
 * start), failing as Graph answers.
 */
const deltaOf = async (
  api: Api,
  feed: DriveFeed,
  token: string | null
): Promise<Feed> =>
  await api.get(feed.delta, {
    path: feed.path,
    query: {
      token: token ?? undefined,
      $select: feed.perFileSharing
        ? `${entryFields},folder,root,shared`
        : entryFields,
      $top: pageSize,
    },
    headers: feed.headers,
    returns: DeltaPage,
  });

/**
 * One Graph page of the drive's delta feed from `token` (none: from the
 * start), starting a new listing where Graph no longer knows the token.
 */
const feedPage = async (
  api: Api,
  feed: DriveFeed,
  token: string | null
): Promise<Feed> => {
  try {
    return await deltaOf(api, feed, token);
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
      throw restart("Graph no longer knows the drive's delta token");
    }
    throw error;
  }
};

/**
 * The drive's latest delta token: where a listing's changes go on.
 * `latest` is no token the listing kept, so Graph's refusal of it fails
 * the page as Graph answered.
 */
const latestToken = async (api: Api, feed: DriveFeed): Promise<string> => {
  const page = await deltaOf(api, feed, "latest");
  const link = page["@odata.deltaLink"];
  if (link === undefined) {
    throw new ToolError("Graph's latest delta has no link", { code: "failed" });
  }
  return tokenOf(link);
};

/** An entry's key in its Graph page: its ID and eTag. */
const keyOf = ({ id, eTag }: Entry): string => `${id} ${eTag ?? ""}`;

/**
 * Whether an entry went away from the drive `driveId`: deleted, a
 * shortcut, or another drive's. An entry naming no drive is the drive's
 * own: it comes from the drive's own delta feed, Graph's itemReference
 * says `driveId` is "only returned if the item is located in a drive", and
 * the delta page says nothing of it being left out. Dropping such entries
 * would erase items. Content, which could hand over another drive's bytes,
 * fails closed on it instead (`contentOf`).
 */
const isGone = (driveId: string, entry: Entry): boolean =>
  (entry.deleted !== undefined && entry.deleted !== null) ||
  (entry.remoteItem !== undefined && entry.remoteItem !== null) ||
  !isSameDrive(entry.parentReference?.driveId ?? driveId, driveId);

/** A file as the Brain's item, read by `readers`. */
const itemOf = (
  entry: Entry,
  readers: DriveReaders
): InferInput<typeof brainItem> => ({
  id: entry.id,
  kind: "file",
  // Missing, either leaves the item out of the page alone.
  version: entry.eTag ?? "",
  changedAt: entry.lastModifiedDateTime ?? "",
  title: entry.name ?? "",
  readers,
  changedBy: entry.lastModifiedBy?.user?.id?.toLowerCase() ?? null,
  partOf: null,
});

/** Whether an entry is a file. */
const isFile = (entry: Entry): boolean =>
  entry.file !== undefined && entry.file !== null;

/**
 * What `entries` say, each ID once as its last entry has it ("The same
 * item may appear more than once in a delta feed … You should use the
 * last occurrence you see"), in the order each ID first came: the files
 * there are, each with its readers as the feed finds them, and the IDs
 * gone; and how many of `entries` it passes on (`passed`): all of them,
 * or those before the first file the feed has no room for, where the page
 * ends. An ID whose last entry is past that end says nothing here: that
 * entry does, on the next page.
 */
const said = async (
  { driveId, readersOf }: OpenDrive,
  entries: readonly Entry[],
  mode: "listing" | "changes"
) => {
  const lastAt = new Map(entries.map((entry, index) => [entry.id, index]));
  const files = [...lastAt.values()]
    .filter((index) => {
      const entry = entries[index];
      return entry !== undefined && !isGone(driveId, entry) && isFile(entry);
    })
    .toSorted((one, other) => one - other);
  const found = await readersOf(files.map((index) => entries[index]?.id ?? ""));
  if (found.length !== files.length) {
    throw new Error("A feed answers the readers of every file it is asked");
  }
  const late = found.indexOf("late");
  if (late === 0) {
    throw new Error("A feed answers the readers of a page's first file");
  }
  const passed = late === -1 ? entries.length : (files[late] ?? 0);
  const readersAt = new Map(
    files.map((index, at): [number, FileReaders | undefined] => [
      index,
      found[at],
    ])
  );
  const records: InferInput<typeof brainItem>[] = [];
  const deleted: string[] = [];
  for (const index of lastAt.values()) {
    const entry = entries[index];
    const readers = readersAt.get(index);
    if (entry === undefined || index >= passed) {
      continue;
    }
    if (readers === "gone" || (mode === "changes" && isGone(driveId, entry))) {
      deleted.push(entry.id);
    } else if (readers !== undefined && readers !== "late") {
      records.push(itemOf(entry, readers));
    }
  }
  return { records, deleted, passed };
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
 * The entries of Graph's page a sync page may pass on: from where it was
 * split (`after`), at most `pageSize`, and where they start.
 */
const portionOf = (feed: Feed, after: SplitAt | null) => {
  const start = startOf(feed, after);
  return { start, entries: feed.value.slice(start, start + pageSize) };
};

/**
 * Where a page that passed on `passed` of the entries from `start` splits
 * Graph's page, where the page goes on past them; null where none are
 * left.
 */
const restOf = (
  feed: Feed,
  { start, entries }: { start: number; entries: readonly Entry[] },
  passed: number
): SplitAt | null => {
  const at = start + passed;
  const last = entries[passed - 1];
  return at < feed.value.length && last !== undefined
    ? { at, key: keyOf(last) }
    : null;
};

/** A page of a listing of `feed`'s drive from `position` (null: its first). */
const listed = async (
  api: Api,
  feed: DriveFeed,
  position: Position | null
): Promise<SyncPage<typeof brainItem>> => {
  // A checkpoint of changes, read as a listing's: the caller asked wrong.
  if (position !== null && !("listing" in position)) {
    throw new Error("Not a listing's checkpoint");
  }
  const token = position?.listing.token ?? null;
  const [open, { began, page }] = await opened(feed, async () => {
    // The latest token answered before the listing reads from none: a
    // change between the two is read again in its changes, never missed.
    const latest = position?.listing.began ?? (await latestToken(api, feed));
    return { began: latest, page: await feedPage(api, feed, token) };
  });
  const next = page["@odata.nextLink"];
  const end = next ?? page["@odata.deltaLink"];
  // A page with neither link is cut short: ending the listing there would
  // erase every item it didn't reach. So is a last page whose delta link
  // carries no token, though the listing's changes go on from `began`.
  // Checked before any file's readers are read.
  if (end === undefined) {
    throw new ToolError("Graph's delta page has no link on", {
      code: "failed",
    });
  }
  const onward = tokenOf(end);
  const portion = portionOf(page, position?.listing.after ?? null);
  const { records, deleted, passed } = await said(
    open,
    portion.entries,
    "listing"
  );
  const rest = restOf(page, portion, passed);
  /** Where the listing goes on: in this Graph page, its next, or its changes. */
  const goOn = (checkpoint: Position) => ({
    records,
    deleted,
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

/**
 * With hierarchical sharing Graph reports a folder losing its grant as
 * an empty shared facet. Its descendants need not be in the delta at all.
 * The root itself is never such a folder.
 * https://learn.microsoft.com/en-us/onedrive/developer/rest-api/concepts/scan-guidance
 */
const unsharedFolder = ({ folder, root, shared }: Entry): boolean =>
  Boolean(folder && !root && shared && Object.keys(shared).length === 0);

type Changes = Extract<Position, { changes: unknown }>["changes"];

/**
 * Finish the round so no change or deletion is skipped. A scan is itself
 * paged as changes, keeping the delta token aside while every file's
 * permissions are read again. Catch up from that token once before watching
 * again, so a repeated folder signal cannot keep a poll relisting forever.
 */
const nextChanges = (
  { token, sharing }: Changes,
  onward: string,
  more: boolean
): Changes => {
  if (typeof sharing === "object") {
    return { token, after: null, sharing: more ? { scan: onward } : "catchUp" };
  }
  if (!more && sharing === "pending") {
    return { token: onward, after: null, sharing: { scan: null } };
  }
  return {
    token: onward,
    after: null,
    ...(more && sharing ? { sharing } : {}),
  };
};

/** A page of the drive's changes, including inherited sharing changes. */
const changed = async (
  api: Api,
  feed: DriveFeed,
  position: Changes
): Promise<SyncPage<typeof brainItem>> => {
  const { token, after, sharing } = position;
  const from = typeof sharing === "object" ? sharing.scan : token;
  const [open, page] = await opened(
    feed,
    async () => await feedPage(api, feed, from)
  );
  const next = page["@odata.nextLink"];
  const end = next ?? page["@odata.deltaLink"];
  // Checked before any of the page is passed on: a page cut short, or
  // with a link no token can be read from, passes on none of it.
  if (end === undefined) {
    throw new ToolError("Graph's delta page has no link on", {
      code: "failed",
    });
  }
  const onward = tokenOf(end);
  const portion = portionOf(page, after);
  const { records, deleted, passed } = await said(
    open,
    portion.entries,
    "changes"
  );
  const rest = restOf(page, portion, passed);
  const current: Changes =
    feed.perFileSharing &&
    sharing === undefined &&
    page.value.some(unsharedFolder)
      ? { ...position, sharing: "pending" }
      : position;
  const changes =
    rest === null
      ? nextChanges(current, onward, next !== undefined)
      : { ...current, after: rest };
  return {
    records,
    deleted,
    checkpoint: JSON.stringify({ changes }),
    hasMore:
      rest !== null || next !== undefined || changes.sharing !== undefined,
  };
};

/**
 * One page of `feed`'s drive, in the listing or in its changes, from the
 * checkpoint the last page gave (null: a listing's first).
 */
export const drivePage = async (
  api: Api,
  feed: DriveFeed,
  {
    checkpoint,
    mode,
  }: { checkpoint: string | null; mode: "listing" | "changes" }
): Promise<SyncPage<typeof brainItem>> => {
  const position = checkpoint === null ? null : checkpointPosition(checkpoint);
  if (mode === "listing") {
    return await listed(api, feed, position);
  }
  if (position === null || !("changes" in position)) {
    throw new Error("Not a checkpoint of changes");
  }
  return await changed(api, feed, position.changes);
};

/** A file's item, as its read found it. */
type FoundItem = Infer<typeof Item>;

/**
 * A file in this drive, still present and no shortcut. A file in another
 * drive or without a drive ID could give us another drive's bytes.
 */
const isFileIn = (driveId: string, item: FoundItem): boolean =>
  item.file !== undefined &&
  item.file !== null &&
  (item.remoteItem === undefined || item.remoteItem === null) &&
  (item.deleted === undefined || item.deleted === null) &&
  isSameDrive(item.parentReference?.driveId, driveId);

/**
 * A OneDrive file can become readable again with the same eTag and readers.
 * Keep a refusal distinct from a permanent skip such as an oversized file.
 */
const unavailableIn = (drive: DriveFiles, error: unknown): boolean =>
  drive.perFileSharing === true &&
  (codeOf(error) === "not_found" || itemForbidden(error));

/** The bytes, a OneDrive refusal, or null where the download is skipped. */
const downloadOf = async (
  api: Api,
  drive: DriveFiles,
  id: string
): Promise<Uint8Array | "unavailable" | null> => {
  try {
    // Graph redirects to the file's storage, which the egress follows.
    const bytes = await api.get(drive.routes.content, {
      path: { ...drive.path, item: id },
      as: "bytes",
    });
    return bytes.byteLength > maxReadBytes ? null : bytes;
  } catch (error) {
    if (unavailableIn(drive, error)) {
      return "unavailable";
    }
    const code = codeOf(error);
    if (code === "not_found" || itemForbidden(error) || code === "too_large") {
      return null;
    }
    throw error;
  }
};

/** Metadata for a file still in this drive, with its version for OneDrive. */
const fileMetadata = async (api: Api, drive: DriveFiles, id: string) => {
  try {
    const item = await api.get(drive.routes.item, {
      path: { ...drive.path, item: id },
      query: {
        $select: drive.perFileSharing ? `${itemFields},eTag` : itemFields,
      },
      returns: Item,
    });
    const version = drive.perFileSharing ? (item.eTag ?? "") : undefined;
    if (version === "" || !isFileIn(drive.driveId, item)) {
      return null;
    }
    const size = item.size ?? 0;
    return {
      version,
      size,
      readable: size > 0 && size <= maxReadBytes,
      contentType: item.file?.mimeType ?? unknownType,
    };
  } catch (error) {
    if (unavailableIn(drive, error)) {
      return "unavailable" as const;
    }
    if (codeOf(error) === "not_found") {
      return null;
    }
    throw error;
  }
};

/** Why the file `id`, read at `version`, can't give its bytes any more, or null while it still can. */
const lostSince = async (
  api: Api,
  drive: DriveFiles,
  id: string,
  version: string
): Promise<Pick<BrainContent, "version" | "moved" | "unavailable"> | null> => {
  const current = await fileMetadata(api, drive, id);
  if (current === "unavailable") {
    return { unavailable: true };
  }
  if (current?.version === undefined) {
    return {};
  }
  if (current.version !== version) {
    return { moved: true, version: current.version };
  }
  return current.readable ? null : {};
};

/**
 * The content of the file `id` of `drive`, or null where none is
 * readable (an ID no path can carry, not a file, a shortcut, deleted, in
 * another drive or in none, empty, past `maxReadBytes` as Graph says or
 * as connect's egress finds, one Graph no longer has, or one whose
 * download it refuses); "later" where it would take the read past `room`
 * bytes or start its download past `deadline`; and the requests it took. A 403 or 404 during
 * a OneDrive read marks this file alone unavailable. SharePoint still
 * fails the read on a refusal of the item itself. What it reads is taken
 * off `room` from before its download, by the size Graph says, so files
 * read at once never pass it together.
 */
const contentOf = async (
  api: Api,
  drive: DriveFiles,
  id: string,
  { room, deadline }: { room: { left: number }; deadline: number }
): Promise<{
  content: BrainContent["content"] | "later";
  version?: string;
  moved?: true;
  unavailable?: true;
  requests: number;
}> => {
  if (!isPathSegment(id)) {
    return { content: null, requests: 0 };
  }
  const item = await fileMetadata(api, drive, id);
  if (item === "unavailable") {
    return { content: null, unavailable: true, requests: 1 };
  }
  if (item?.readable !== true) {
    return { content: null, requests: 1 };
  }
  const { version } = item;
  const held = fileContentBytes(item.size);
  if (held > room.left || Date.now() >= deadline) {
    return { content: "later", requests: 1 };
  }
  room.left -= held;
  const bytes = await downloadOf(api, drive, id);
  room.left += held;
  if (bytes === "unavailable") {
    return { content: null, unavailable: true, requests: 2 };
  }
  if (bytes === null) {
    return { content: null, requests: 2 };
  }
  // Larger than Graph said: left for a read with room for it.
  const taken = fileContentBytes(bytes.byteLength);
  if (taken > room.left) {
    return { content: "later", requests: 2 };
  }
  room.left -= taken;
  // OneDrive routes each version to its own readers. Confirm the file is
  // still in this drive and at the same eTag before releasing any bytes,
  // past the deadline too: two files slow to download may both end after
  // it, and a read that gave up both would answer nothing each time.
  if (version !== undefined) {
    const lost = await lostSince(api, drive, id, version);
    if (lost !== null) {
      room.left += taken;
      return { content: null, ...lost, requests: 3 };
    }
  }
  return {
    content: {
      type: "file",
      contentType: item.contentType,
      base64: toBase64(bytes),
    },
    ...(version === undefined ? {} : { version }),
    requests: drive.perFileSharing ? 3 : 2,
  };
};

/**
 * Files read at once: what makes a page of a library's hundred files slow is
 * waiting for SharePoint, a look and a download each. Two and no more:
 * it gives an app 1,250 units a minute in an organization of up to 1,000
 * people, for all it does there, and a request here takes one. Answered in a
 * tenth of a second, two at a time ask for 1,200; three would pass it alone
 * (https://learn.microsoft.com/en-us/sharepoint/dev/general-development/how-to-avoid-getting-throttled-or-blocked-in-sharepoint-online).
 */
const filesAtOnce = 2;

/**
 * The content of `ids` in `drive`, two files at a time (`filesAtOnce`),
 * taken and answered in order, while time, the `requests` the call has
 * left and room last: a file takes up to three requests on OneDrive and
 * two on SharePoint. The Brain asks for any IDs left out again. A file
 * that fails fails the read, once those under way have ended: the first in
 * their order if two do, not the sooner. Asking for a drive without an ID is
 * a mistake of the caller.
 */
export const driveContent = async (
  api: Api,
  drive: DriveFiles,
  {
    ids,
    deadline,
    requests,
  }: { ids: readonly string[]; deadline: number; requests: number }
): Promise<BrainContent[]> => {
  if (drive.driveId === "") {
    throw new Error("A drive's content is read by the drive's ID");
  }
  const read = new Map<string, BrainContent>();
  const requestsPerFile = drive.perFileSharing ? 3 : 2;
  let left = requests;
  const room = { left: syncPageLimits.contentBytes };
  /** What failed, by file. */
  const failed = new Map<string, unknown>();
  let ended = false;
  // One iterator shared by every reader: each takes the next file.
  const files = ids.values();
  const readFiles = async (): Promise<void> => {
    // Out of time, of requests for a whole file, or of room for even a
    // file without content: nothing more is asked.
    while (
      !ended &&
      Date.now() < deadline &&
      left >= requestsPerFile &&
      room.left >= contentBytes(null)
    ) {
      const next = files.next();
      if (next.done === true) {
        return;
      }
      const id = next.value;
      left -= requestsPerFile;
      // oxlint-disable-next-line no-await-in-loop -- each reader reads one file at a time
      const each = await contentOf(api, drive, id, { room, deadline }).catch(
        (error: unknown) => {
          failed.set(id, error);
        }
      );
      if (each === undefined) {
        ended = true;
        return;
      }
      left += requestsPerFile - each.requests;
      const none = each.content === null ? contentBytes(null) : 0;
      if (each.content === "later" || room.left < none) {
        ended = true;
        return;
      }
      room.left -= none;
      read.set(id, {
        id,
        content: each.content,
        ...(each.version === undefined ? {} : { version: each.version }),
        ...(each.moved === true ? { moved: true } : {}),
        ...(each.unavailable === true ? { unavailable: true } : {}),
      });
    }
  };
  await Promise.all(Array.from({ length: filesAtOnce }, readFiles));
  for (const id of ids) {
    if (failed.has(id)) {
      throw failed.get(id);
    }
  }
  return ids.flatMap((id) => read.get(id) ?? []);
};
