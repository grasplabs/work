import { ToolError, v } from "@grasp-os/sdk/connector";
import type {
  Api,
  brainItem,
  Infer,
  InferInput,
  SyncPage,
} from "@grasp-os/sdk/connector";

import { Permission } from "./drive-readers.ts";
import { apisHost, nextOf } from "./google.ts";

// What every declared sync of Drive's files reads alike: its walk of the
// files (`drivePage`), a listing and then the change feed, and where it
// goes on. Which files it lists, which of those Drive gives back are its
// own and what each is as the Brain's item stay each sync's own
// (`DriveFeed`).
//
// How it reads: a listing takes the change feed's start token first
// (`changes.getStartPageToken`), then reads every file of the feed
// (`files.list`), a Google page at a time, and ends at that start token,
// where its changes go on (`changes.list`): nothing changed while it went
// on is missed. What the feed reads on each page (`DriveFeed.open`) is
// sent beside the page's own requests, but where the feed must check its
// place before any file of it is asked for (`checksFirst`); a page that
// fails fails as `open` did, else as its own requests did. Google's
// links are never asked for or followed: every request goes to
// www.googleapis.com. A token Drive no longer knows (410,
// or a 404 to a token this sync kept) starts a new listing; a request
// that sent no kept token fails as Drive answered.
//
// What goes away: a change Drive marks `removed` (deleted, or out of the
// account's reach: Drive doesn't say which), one with no file, and a file
// the feed doesn't hold (`holds`). A listing leaves them out, as it says
// what there is. Folders are no items: a folder's change gives nothing,
// but a removed one, whose ID the Brain never held.
//
// NEEDS A REAL GOOGLE ACCOUNT TO CONFIRM (not documented by Google): what
// `changes.list` answers for a page token it no longer takes (410 or 404
// is read as that; a 400 fails the page).

export const filesRoute = `${apisHost}/drive/v3/files`;
export const changesRoute = `${apisHost}/drive/v3/changes`;
export const startRoute = `${changesRoute}/startPageToken`;

/**
 * The entries asked of Google per page of the listing or the change feed,
 * and so the records and deleted IDs one page passes on at most: what a
 * sync's page may answer (100). Google answers at most this many ("The
 * maximum number of files to return per page").
 */
const pageSize = 100;

export const folderType = "application/vnd.google-apps.folder";

/** A file of the listing or the change feed, as far as an item says it. */
const DriveFile = v.object({
  id: v.string().min(1),
  name: v.string(),
  mimeType: v.string(),
  modifiedTime: v.string(),
  /** Moves with every change of the file. */
  version: v.string(),
  trashed: v.boolean().nullable().optional(),
  driveId: v.string().nullable().optional(),
  /** Asked only where a feed reads it (`DriveFeed.fields`). */
  ownedByMe: v.boolean().nullable().optional(),
  /** Asked only where a feed reads it (`DriveFeed.fields`). */
  headRevisionId: v.string().nullable().optional(),
  lastModifyingUser: v
    .object({ emailAddress: v.string().nullable().optional() })
    .nullable()
    .optional(),
  /**
   * Asked only where a feed reads it: its folder (drive-readers.ts
   * `soleParent`, which takes an empty ID for none).
   */
  parents: v.array(v.string()).nullable().optional(),
  /** Asked only where a feed reads it: who it is shared with (drive-readers.ts). */
  permissions: v.array(Permission).nullable().optional(),
});
export type FileEntry = Infer<typeof DriveFile>;

const Listing = v.object({
  files: v.array(DriveFile).nullable().optional(),
  nextPageToken: v.string().nullable().optional(),
  /**
   * "Whether the search process was incomplete. If true, then some search
   * results might be missing": a listing that ended there would erase
   * them.
   */
  incompleteSearch: v.boolean().nullable().optional(),
});

const Change = v.object({
  fileId: v.string().nullable().optional(),
  removed: v.boolean().nullable().optional(),
  time: v.string(),
  file: DriveFile.nullable().optional(),
});
type ChangeEntry = Infer<typeof Change>;

const Changes = v.object({
  changes: v.array(Change).nullable().optional(),
  nextPageToken: v.string().nullable().optional(),
  newStartPageToken: v.string().nullable().optional(),
});

const StartToken = v.object({ startPageToken: v.string().min(1) });

/**
 * Where a read goes on: a listing from a page token of Google's (none: its
 * first page) and the change feed's start token taken when it began, where
 * its changes go on; or changes from a page token.
 */
const Checkpoint = v.union(
  v.object({
    listing: v.object({
      token: v.string().min(1).nullable(),
      began: v.string().min(1),
    }),
  }),
  v.object({ changes: v.object({ token: v.string().min(1) }) })
);
type Position = Infer<typeof Checkpoint>;

/** Starts a new listing: the checkpoint isn't one to go on from. */
export const restart = (why: string): ToolError =>
  new ToolError(why, { code: "restart" });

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

/** The code of a ToolError, if `error` is one. */
export const codeOf = (error: unknown): string | undefined =>
  error instanceof ToolError ? error.details?.code : undefined;

/**
 * `read`'s answer, where it sent a page token this sync kept (`token`):
 * Drive's 410 Gone, or a 404 to it, says it no longer knows the token, and
 * starts a new listing. A request that sent none has no token to have
 * lost: it fails as Drive answered, and is read again from there.
 */
const fromKept = async <Answer>(
  token: string | null,
  read: () => Promise<Answer>
): Promise<Answer> => {
  try {
    return await read();
  } catch (error) {
    const code = codeOf(error);
    if (token !== null && (code === "gone" || code === "not_found")) {
      throw restart("Drive no longer knows the page token");
    }
    throw error;
  }
};

/** What a page's files are: which the feed holds, and each as the Brain's item. */
export interface OpenFeed {
  /** Whether a file Drive gave back is the feed's: else it is gone. */
  holds: (file: FileEntry) => boolean;
  /**
   * A file the feed holds as the Brain's item, its entry changed at
   * `changedAt`: it may read more of Drive first, as one page reads it.
   */
  itemOf: (
    file: FileEntry,
    changedAt: string
  ) => InferInput<typeof brainItem> | Promise<InferInput<typeof brainItem>>;
}

/**
 * The files a sync walks: the parameters that hold each of its Drive calls
 * to them (the start token's, the listing's, ending in its `q`, and the
 * change feed's), the fields of a file it asks for, and what it reads
 * on each page (`open`), which fails the page where the feed isn't one to
 * read: beside the page's requests, or before any of them where it
 * `checksFirst`.
 */
export interface DriveFeed {
  start: Readonly<Record<string, string | boolean>>;
  listing: Readonly<Record<string, string | boolean>>;
  changes: Readonly<Record<string, string | boolean>>;
  fields: string;
  open: () => Promise<OpenFeed>;
  checksFirst: boolean;
}

/**
 * Both answers of `first` and `second`, sent at once. Where either fails,
 * the page fails as `first` did if it failed, else as `second` did, never
 * as whichever failed sooner: how fast Drive answers never decides how a
 * page fails.
 */
const together = async <First, Second>(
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
 * What the feed reads on a page (`open`) and the page's own reads of
 * Drive (`read`): at once, or one after the other where the feed
 * `checksFirst`.
 */
const opened = async <Answer>(
  feed: DriveFeed,
  read: () => Promise<Answer>
): Promise<[OpenFeed, Answer]> => {
  if (feed.checksFirst) {
    const open = await feed.open();
    return [open, await read()];
  }
  return await together(feed.open(), read());
};

/**
 * Where the feed's change feed stands, taken before anything is listed. It
 * sends no token, so Drive's refusal fails the page as Drive answered.
 * https://developers.google.com/workspace/drive/api/reference/rest/v3/changes/getStartPageToken
 */
const startOf = async (api: Api, feed: DriveFeed): Promise<string> => {
  const { startPageToken } = await api.get(startRoute, {
    query: { ...feed.start },
    returns: StartToken,
  });
  return startPageToken;
};

/** A page of a listing of `feed` from `position` (null: its first). */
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
  const kept = position?.listing.began;
  const [open, [began, page]] = await opened(feed, async () => {
    // The start token answered before the page is asked for: a change
    // Drive made after it is in the change feed, which a page read first
    // could miss.
    const at = kept ?? (await startOf(api, feed));
    // https://developers.google.com/workspace/drive/api/reference/rest/v3/files/list
    const listing = await fromKept(
      token,
      async () =>
        await api.get(filesRoute, {
          query: {
            ...feed.listing,
            // An order no edit changes, as the native syncs list.
            orderBy: "createdTime",
            pageSize,
            pageToken: token ?? undefined,
            fields: `nextPageToken,incompleteSearch,files(${feed.fields})`,
          },
          returns: Listing,
        })
    );
    return [at, listing] as const;
  });
  // Ending the listing on a search Drive says is incomplete would erase
  // every file it left out.
  if (page.incompleteSearch === true) {
    throw new ToolError("Drive's listing of the drive is incomplete", {
      code: "failed",
    });
  }
  // A listing says what there is: what is gone is left out.
  const records = await Promise.all(
    (page.files ?? [])
      .filter((file) => file.mimeType !== folderType && open.holds(file))
      .map(async (file) => await open.itemOf(file, file.modifiedTime))
  );
  const next = nextOf(page.nextPageToken ?? undefined);
  return next === null
    ? {
        records,
        checkpoint: JSON.stringify({ changes: { token: began } }),
        hasMore: false,
      }
    : {
        records,
        checkpoint: JSON.stringify({ listing: { token: next, began } }),
        hasMore: true,
      };
};

/**
 * What a change says: the file the feed holds, as it now is, and when it
 * changed; its ID gone; or nothing (a folder, or a change of no file, such
 * as one of the drive itself).
 */
const saidBy = (
  open: OpenFeed,
  change: ChangeEntry
): { file: FileEntry; changedAt: string } | { gone: string } | null => {
  // An empty ID names nothing: passed on, it would be left out as no ID,
  // and a page of changes that leaves one out lists the drive again.
  const id = change.file?.id ?? change.fileId;
  if (id === null || id === undefined || id === "") {
    return null;
  }
  const { file } = change;
  if (change.removed === true || file === null || file === undefined) {
    return { gone: id };
  }
  if (file.mimeType === folderType) {
    return null;
  }
  return open.holds(file) ? { file, changedAt: change.time } : { gone: id };
};

/** A page of `feed`'s changes since `token`. */
const changed = async (
  api: Api,
  feed: DriveFeed,
  token: string
): Promise<SyncPage<typeof brainItem>> => {
  // https://developers.google.com/workspace/drive/api/reference/rest/v3/changes/list
  const [open, page] = await opened(
    feed,
    async () =>
      await fromKept(
        token,
        async () =>
          await api.get(changesRoute, {
            query: {
              ...feed.changes,
              pageToken: token,
              pageSize,
              fields: `nextPageToken,newStartPageToken,changes(fileId,removed,time,file(${feed.fields}))`,
            },
            returns: Changes,
          })
      )
  );
  const next = nextOf(page.nextPageToken ?? undefined);
  const onward = next ?? nextOf(page.newStartPageToken ?? undefined);
  // Checked before any of the page is passed on: a page with neither
  // token is cut short, and none of it is passed on.
  if (onward === null) {
    throw new ToolError("Drive's change feed has no next position", {
      code: "failed",
    });
  }
  // Each file once, as its last change in the page has it.
  const last = new Map<string, NonNullable<ReturnType<typeof saidBy>>>();
  for (const change of page.changes ?? []) {
    const said = saidBy(open, change);
    if (said !== null) {
      last.set("file" in said ? said.file.id : said.gone, said);
    }
  }
  const said = [...last.values()];
  const records = await Promise.all(
    said.flatMap((each) =>
      "file" in each
        ? [(async () => await open.itemOf(each.file, each.changedAt))()]
        : []
    )
  );
  const deleted = said.flatMap((each) => ("gone" in each ? [each.gone] : []));
  return {
    records,
    deleted,
    checkpoint: JSON.stringify({ changes: { token: onward } }),
    hasMore: next !== null,
  };
};

/**
 * One page of `feed`, in the listing or in its changes, from the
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
  return await changed(api, feed, position.changes.token);
};
