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
// out, as it says what there is. Folders are no items: a deleted one's ID
// in `deleted` is one the Brain never held.
//
// A folder un-shared, for a drive whose files' readers change with their
// folders' (`DriveFeed.rereadsUnshared`): its files' readers change, but
// the feed names the folder alone. Under `Prefer: hierarchicalsharing`
// "sharing information is returned for the root of the permissions
// hierarchy, as well as items that explicitly have sharing changes", and
// "in cases where the sharing change is to remove sharing from an item you
// will find an empty sharing facet"
// (https://learn.microsoft.com/en-us/onedrive/developer/rest-api/concepts/scan-guidance);
// the facet's property is `shared` (driveItem resource). So a folder, not
// the drive's root, that comes in the changes with an empty `shared`
// facet (no property but OData's annotations) has the whole drive read
// again (`Reread`), each file's readers with it: delta reads no one
// folder's files in OneDrive for Business ("only supported on the root
// folder"), and its children would need a stack no checkpoint holds. The
// round of changes it came in is read to its end first, so nothing of it
// waits, then the drive from no token, as a listing's pages are, in the
// changes, then the changes on from where that round ended, which name
// again whatever changed meanwhile. A file whose readers didn't change is
// the record connect holds already and goes nowhere. At most one re-read
// at a time: while one is pending or under way, up to the end of the
// round of changes after it (`Unshared`), another empty facet is left to
// the daily relisting, so a feed that sends them more often than
// documented can't keep the drive re-reading. The changes wait behind it,
// as they did behind the native sync's relisting it replaces.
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
// drive, or in none, has no content here, never another drive's bytes. A
// drive whose files' versions name their readers (`DriveSharing`) reads
// the item and its readers again after the bytes, and answers the version
// it read them at, or that the file changed while they came (`moved`).

/**
 * Every request one call of the connector may send (connect's
 * `connectorIsolateRequests`): a content read counts its own.
 */
export const requestsPerRead = 50;

/**
 * The largest file whose content is read: what a tool reads
 * (`maxReadBytes`), as the native sync of libraries it replaced read,
 * so no file has content that it hadn't before.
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
 * Graph's `shared` facet, with whatever it holds, so an empty one can be
 * told from one that names a share.
 */
const sharedFacet = v.record(v.json()).nullable().optional();

/** A file as its content is read: its size and type, what it is and where, its eTag. */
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

const itemFields = "eTag,size,file,remoteItem,deleted,parentReference";

/** An ID a path can carry as `{item}`: the egress's own rule for a segment. */
export const itemId = v.string().segment();

/**
 * How a drive whose files' versions name their readers (a person's own
 * OneDrive) reads a file's readers again with its content: who reads the
 * file `id` now ("gone" where Graph no longer has it; never "late"), and
 * the version a file of `eTag` and `readers` is, as its records name it.
 */
export interface DriveSharing {
  readersOf: (id: string) => Promise<DriveReaders | "gone">;
  versionOf: (eTag: string, readers: DriveReaders) => Promise<string>;
}

/**
 * A drive whose files' content a sync reads: its ID, which an item must
 * name to be its own; the routes of an item and of its download, each
 * filled with `path` and the item's ID as `{item}`; and, where its files'
 * versions name their readers, how to read those again (`sharing`): its
 * content is then answered with the version it was read at.
 */
export interface DriveFiles {
  driveId: string;
  routes: { item: string; content: string };
  path: Readonly<Record<string, string>>;
  sharing?: DriveSharing;
}

/** Starts a new listing: the checkpoint isn't one to go on from. */
export const restart = (why: string): ToolError =>
  new ToolError(why, { code: "restart" });

/** The code of a ToolError, if `error` is one. */
export const codeOf = (error: unknown): string | undefined =>
  error instanceof ToolError ? error.details?.code : undefined;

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
 * page's examples write it, as the native sync reads them: its last path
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
  remoteItem: facet,
  folder: facet,
  root: facet,
  shared: sharedFacet,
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

/** What a feed that re-reads a drive for a folder un-shared reads besides. */
const sharingFields = "folder,root,shared";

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
 * How a round of changes treats a folder un-shared (above): absent, one
 * has the drive read again at the round's end (`pending` from then on);
 * while one is pending, or the round after a re-read goes on (`quiet`),
 * another is left to the daily relisting.
 */
const Unshared = v.enum(["pending", "quiet"]);
type UnsharedMode = Infer<typeof Unshared>;

/**
 * A re-read of the drive for a folder un-shared, in its changes: from a
 * token of its pages (none: its first), the changes going on from
 * `resume` once it ends.
 */
const Reread = v.object({
  token: v.string().min(1).nullable(),
  after: Split.nullable(),
  resume: v.string().min(1),
});

/**
 * Where a read goes on: a listing from a token of its pages (none: its
 * first) and the latest token taken when it began, where its changes go
 * on; changes from a token, and how its round treats a folder un-shared;
 * or a re-read of the drive in its changes. Each from where that token's
 * Graph page was split (`after`), if it was.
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
      unshared: Unshared.optional(),
    }),
  }),
  v.object({ reread: Reread })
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
 * starts at it, so every page passes at least one file on. A file's
 * version is its eTag, or what `versionOf` makes of its eTag and readers.
 */
export interface OpenDrive {
  driveId: string;
  readersOf: (ids: readonly string[]) => Promise<FileReaders[]>;
  versionOf?: DriveSharing["versionOf"];
}

/**
 * A drive whose delta feed a sync walks: its delta route, filled with
 * `path`, the headers its feed's requests send, and what the drive is
 * (`open`), read on each page: before its feed where the feed
 * `checksFirst`, else beside it. `open` fails the page where the drive
 * isn't one to read, and nothing of the feed is passed on.
 */
export interface DriveFeed {
  delta: string;
  path: Readonly<Record<string, string>>;
  headers: Readonly<Record<string, string>>;
  checksFirst: boolean;
  /** Whether a folder un-shared in its changes has the drive read again (above). */
  rereadsUnshared: boolean;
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
      $select: feed.rereadsUnshared
        ? `${entryFields},${sharingFields}`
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
 * the delta page says nothing of it being left out; the native syncs read
 * it so, and a reading that dropped such entries would erase items the
 * cutover keeps. Content, which could hand over another drive's bytes,
 * fails closed on it instead (`contentOf`).
 */
const isGone = (driveId: string, entry: Entry): boolean =>
  (entry.deleted !== undefined && entry.deleted !== null) ||
  (entry.remoteItem !== undefined && entry.remoteItem !== null) ||
  (entry.parentReference?.driveId ?? driveId).toLowerCase() !==
    driveId.toLowerCase();

/**
 * A file's version, from its eTag: the eTag, or what the drive makes of
 * it and `readers` (`OpenDrive.versionOf`). An eTag missing is none, which
 * leaves the item out of the page alone.
 */
const versionOf = async (
  { versionOf: made }: OpenDrive,
  entry: Entry,
  readers: DriveReaders
): Promise<string> => {
  const eTag = entry.eTag ?? "";
  return eTag === "" || made === undefined ? eTag : await made(eTag, readers);
};

/** A file as the Brain's item, read by `readers`, at `version`. */
const itemOf = (
  entry: Entry,
  readers: DriveReaders,
  version: string
): InferInput<typeof brainItem> => ({
  id: entry.id,
  kind: "file",
  // Missing, either leaves the item out of the page alone.
  version,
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
 * Whether an entry says a folder was un-shared: a folder, not the drive's
 * root, with an empty `shared` facet, OData's annotations aside (above).
 */
const isUnsharedFolder = ({ folder, root, shared }: Entry): boolean =>
  folder !== undefined &&
  folder !== null &&
  (root === undefined || root === null) &&
  shared !== undefined &&
  shared !== null &&
  Object.keys(shared).every((key) => key.startsWith("@"));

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
const said = async (open: OpenDrive, entries: readonly Entry[]) => {
  const { driveId, readersOf } = open;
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
  const kept: [Entry, DriveReaders][] = [];
  const deleted: string[] = [];
  for (const index of lastAt.values()) {
    const entry = entries[index];
    const readers = readersAt.get(index);
    if (entry === undefined || index >= passed) {
      continue;
    }
    if (isGone(driveId, entry) || readers === "gone") {
      deleted.push(entry.id);
    } else if (readers !== undefined && readers !== "late") {
      kept.push([entry, readers]);
    }
  }
  const records = await Promise.all(
    kept.map(async ([entry, readers]) =>
      itemOf(entry, readers, await versionOf(open, entry, readers))
    )
  );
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
  // A listing says what there is: what is gone is left out.
  const { records, passed } = await said(open, portion.entries);
  const rest = restOf(page, portion, passed);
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

/**
 * A page of `feed`'s drive's changes since `token`, whose round treats a
 * folder un-shared as `unshared` says (`Unshared`): where one comes in a
 * round that watches for it, the round goes on `pending`, and at its end
 * the drive is read again (`reread`).
 */
const changed = async (
  api: Api,
  feed: DriveFeed,
  {
    token,
    after,
    unshared,
  }: { token: string; after: SplitAt | null; unshared?: UnsharedMode }
): Promise<SyncPage<typeof brainItem>> => {
  const [open, page] = await opened(
    feed,
    async () => await feedPage(api, feed, token)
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
  const { records, deleted, passed } = await said(open, portion.entries);
  const rest = restOf(page, portion, passed);
  const mode: UnsharedMode | undefined =
    unshared === undefined &&
    feed.rereadsUnshared &&
    portion.entries.slice(0, passed).some(isUnsharedFolder)
      ? "pending"
      : unshared;
  /** Where the changes go on: from `at`, in the round's mode. */
  const goOn = (at: { token: string; after: SplitAt | null }) => ({
    records,
    deleted,
    checkpoint: JSON.stringify({
      changes: { ...at, ...(mode === undefined ? {} : { unshared: mode }) },
    }),
    hasMore: true,
  });
  if (rest !== null) {
    return goOn({ token, after: rest });
  }
  if (next !== undefined) {
    return goOn({ token: onward, after: null });
  }
  // The round's end.
  if (mode === "pending") {
    return {
      records,
      deleted,
      checkpoint: JSON.stringify({
        reread: { token: null, after: null, resume: onward },
      }),
      hasMore: true,
    };
  }
  return {
    records,
    deleted,
    checkpoint: JSON.stringify({ changes: { token: onward, after: null } }),
    hasMore: false,
  };
};

/**
 * A page of a re-read of `feed`'s drive for a folder un-shared
 * (`Reread`): as a listing's page reads it, each file with its readers as
 * they are now, and what is gone as deleted, as changes say it; at its
 * end, the changes on from `resume`, `quiet` for that round.
 */
const reread = async (
  api: Api,
  feed: DriveFeed,
  { token, after, resume }: Infer<typeof Reread>
): Promise<SyncPage<typeof brainItem>> => {
  const [open, page] = await opened(
    feed,
    async () => await feedPage(api, feed, token)
  );
  const next = page["@odata.nextLink"];
  const end = next ?? page["@odata.deltaLink"];
  if (end === undefined) {
    throw new ToolError("Graph's delta page has no link on", {
      code: "failed",
    });
  }
  const onward = tokenOf(end);
  const portion = portionOf(page, after);
  const { records, deleted, passed } = await said(open, portion.entries);
  const rest = restOf(page, portion, passed);
  const position: Position =
    rest === null && next === undefined
      ? { changes: { token: resume, after: null, unshared: "quiet" } }
      : {
          reread: {
            token: rest === null ? onward : token,
            after: rest,
            resume,
          },
        };
  return {
    records,
    deleted,
    checkpoint: JSON.stringify(position),
    hasMore: true,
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
  if (position !== null && "reread" in position) {
    return await reread(api, feed, position.reread);
  }
  if (position === null || !("changes" in position)) {
    throw new Error("Not a checkpoint of changes");
  }
  return await changed(api, feed, position.changes);
};

/** Base64's length for `size` bytes. */
const base64Length = (size: number): number => Math.ceil(size / 3) * 4;

/** A file's item, as its read found it. */
type FoundItem = Infer<typeof Item>;

/**
 * Whether `item` is a file of the drive `driveId`: a file, no shortcut,
 * not deleted, in this drive (one moved to another drive under the same
 * ID, or named in no drive, could be another's bytes).
 */
const isFileIn = (driveId: string, item: FoundItem): boolean => {
  const inDrive = item.parentReference?.driveId;
  return (
    item.file !== undefined &&
    item.file !== null &&
    (item.remoteItem === undefined || item.remoteItem === null) &&
    (item.deleted === undefined || item.deleted === null) &&
    typeof inDrive === "string" &&
    inDrive.toLowerCase() === driveId.toLowerCase()
  );
};

/** Whether a file has content to read: neither empty nor past `maxFileBytes`. */
const hasContent = (item: FoundItem): boolean => {
  const size = item.size ?? 0;
  return size > 0 && size <= maxFileBytes;
};

/**
 * The bytes of the file `id` of `drive`, or null where there are none to
 * read: gone, blocked from download, or past what connect's egress reads
 * of one answer (`too_large`), whatever Graph said of its size.
 */
const downloadOf = async (
  api: Api,
  drive: DriveFiles,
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
 * The file `id` of `drive` as Graph has it now, or null where it no
 * longer has it. A refusal fails the read: the SDK can't tell a 401 (the
 * token revoked, Conditional Access) from a 403, and the item's metadata
 * is the delta's, which the account reads; a file blocked for download
 * alone is refused at its download.
 */
const itemNow = async (
  api: Api,
  drive: DriveFiles,
  id: string
): Promise<FoundItem | null> => {
  try {
    return await api.get(drive.routes.item, {
      path: { ...drive.path, item: id },
      query: { $select: itemFields },
      returns: Item,
    });
  } catch (error) {
    if (codeOf(error) === "not_found") {
      return null;
    }
    throw error;
  }
};

/** One file's answer to a content read, or "later", and the requests it took. */
interface FileRead {
  read: Omit<BrainContent, "id"> | "later";
  requests: number;
}

/**
 * The file `id` of `drive` as it is now, its eTag and its readers read
 * together, two requests, and the version they make (`DriveSharing`):
 * undefined where Graph no longer has it, it is no file of the drive, or
 * it names no eTag.
 */
const versionNow = async (
  api: Api,
  drive: DriveFiles,
  sharing: DriveSharing,
  id: string
): Promise<{ eTag: string; version: string } | undefined> => {
  const [item, readers] = await together(
    itemNow(api, drive, id),
    sharing.readersOf(id)
  );
  const eTag = item?.eTag ?? "";
  if (
    item === null ||
    readers === "gone" ||
    !isFileIn(drive.driveId, item) ||
    eTag === ""
  ) {
    return undefined;
  }
  return { eTag, version: await sharing.versionOf(eTag, readers) };
};

/**
 * What a drive whose versions name their readers answers for the file
 * `id`, `before` as Graph had it before its `content` (none, where it has
 * none to read) came: the version it is at once it came, its eTag and
 * readers read again (`versionNow`), so its content is never kept for
 * readers it wasn't read for. Where its eTag moved meanwhile, none,
 * `moved`, with the version it changed to. Where it is gone, or names no
 * version, none and no version: none readable.
 */
const versioned = async (
  api: Api,
  drive: DriveFiles,
  sharing: DriveSharing,
  {
    id,
    before,
    content,
  }: { id: string; before: FoundItem; content: BrainContent["content"] }
): Promise<Omit<BrainContent, "id">> => {
  const now = await versionNow(api, drive, sharing, id);
  if (now === undefined) {
    return { content: null };
  }
  if (now.eTag !== (before.eTag ?? "")) {
    return { content: null, version: now.version, moved: true };
  }
  return { content, version: now.version };
};

/**
 * The content of the file `id` of `drive`, or null where none is
 * readable (an ID no path can carry, not a file, a shortcut, deleted, in
 * another drive or in none, empty, past `maxFileBytes` as Graph says or
 * as connect's egress finds, one Graph no longer has, or one whose
 * download it refuses); "later" where it would take the read past `room`
 * bytes or past `deadline`; and the requests it took. Of a drive whose
 * versions name their readers, with the version it was read at
 * (`versioned`): two requests more, the item and its permissions read
 * together, for content and for a file of the drive with none to read
 * alike. The item is read again rather than its first read's eTag taken:
 * paired with the permissions read beside it, it is what tells a file
 * written after its first read, and before its permissions were read,
 * as moved, never its new readers under its old eTag.
 */
const contentOf = async (
  api: Api,
  drive: DriveFiles,
  id: string,
  { room, deadline }: { room: number; deadline: number }
): Promise<FileRead> => {
  const named = itemId["~standard"].validate(id);
  if (named instanceof Promise || named.issues !== undefined) {
    return { read: { content: null }, requests: 0 };
  }
  const item = await itemNow(api, drive, id);
  if (item === null || !isFileIn(drive.driveId, item)) {
    return { read: { content: null }, requests: 1 };
  }
  const { sharing } = drive;
  if (!hasContent(item)) {
    if (sharing === undefined) {
      return { read: { content: null }, requests: 1 };
    }
    // None to read, at the version it is at now.
    return {
      read: await versioned(api, drive, sharing, {
        id,
        before: item,
        content: null,
      }),
      requests: 3,
    };
  }
  if (
    base64Length(item.size ?? 0) + contentOverheadBytes > room ||
    Date.now() >= deadline
  ) {
    return { read: "later", requests: 1 };
  }
  const bytes = await downloadOf(api, drive, id);
  // Larger than Graph said: left for a read with room for it.
  if (
    bytes !== null &&
    bytes.byteLength <= maxFileBytes &&
    base64Length(bytes.byteLength) + contentOverheadBytes > room
  ) {
    return { read: "later", requests: 2 };
  }
  const content: BrainContent["content"] =
    bytes === null || bytes.byteLength > maxFileBytes
      ? null
      : {
          type: "file",
          contentType: item.file?.mimeType ?? unknownType,
          base64: toBase64(bytes),
        };
  if (sharing === undefined) {
    return { read: { content }, requests: 2 };
  }
  return {
    read: await versioned(api, drive, sharing, { id, before: item, content }),
    requests: 4,
  };
};

/**
 * The content of `ids` in `drive`, one file at a time, in order, while
 * time, the `requests` the call has left and room last: a file takes up
 * to two requests, or four of a drive whose versions name their readers.
 * The IDs left out are the Brain's to ask for again. A drive named by no
 * ID has no files: asking for its content is a mistake of the caller's.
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
  const perFile = drive.sharing === undefined ? 2 : 4;
  const read: BrainContent[] = [];
  let left = requests;
  let room = maxReadBytes;
  for (const id of ids) {
    if (Date.now() >= deadline || left < perFile) {
      break;
    }
    // oxlint-disable-next-line no-await-in-loop -- one file after another, within the read's room
    const each = await contentOf(api, drive, id, { room, deadline });
    if (each.read === "later") {
      break;
    }
    read.push({ id, ...each.read });
    left -= each.requests;
    room -=
      each.read.content?.type === "file"
        ? each.read.content.base64.length + contentOverheadBytes
        : contentOverheadBytes;
  }
  return read;
};
