import {
  brainItem,
  fromBase64,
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
  PlaceChoice,
  PlaceChoices,
  SyncPage,
} from "@grasp-os/sdk/connector";

import { apisHost, nextOf } from "./google.ts";

// A shared connection's picked shared drives, as the Brain's items
// (GRA-1758): each shared drive an admin picked is a place, read through
// its own change feed. It reads nothing of the connected account's own
// Drive: the person's own Drive waits for its own decision.
//
// It replaces shared-drive-sync.ts, and keeps what that sync says of each
// item exactly (its ID, Drive's `version`, its title, when it changed,
// who changed it, no readers), so the cutover neither adds the Brain's
// items again nor leaves old ones behind. Until that cutover (GRA-2311,
// which deletes shared-drive-sync.ts) it is named `shared-drives-declared`,
// as no declared sync that lists places may share a native sync's name;
// GRA-2311 renames it to `shared-drives`, the name the admins' picks are
// kept by. The listing of places below is a copy of shared-drive-sync.ts's.
//
// Where it is held. Drive has no path per drive: it takes a shared drive
// in the query (`corpora=drive&driveId=…`) and a file by its ID alone, so
// connect's egress can't bind its listing or its change feed to the
// place. Its read action, `drive.files.list`, is held to its drive by its
// code alone too, so this sync's own routes may leave the drive out
// (connect's `ownRouteProblem`), and this code holds them there:
//
// - Every page first reads the drive itself (`drives.get`,
//   `/drive/v3/drives/{driveId}`, which connect's egress binds to the
//   place): a drive the account can no longer see, or an ID that is no
//   shared drive, answers 404 and fails the page before any file of it
//   is asked for.
// - Every listing and change feed call names the place (`driveId`, with
//   `corpora=drive` where Google asks for it), as Google documents for
//   shared drives
//   (https://developers.google.com/workspace/drive/api/guides/enable-shareddrives).
// - A file Drive gives back from anywhere else, or in the bin, is left out
//   of a listing and comes as deleted in changes (`isHeld`).
// - Content is read by ID (`content.routes`), whose `{item}` connect's
//   egress binds to the IDs asked for; nothing binds those requests to
//   the drive, so each file's metadata is read first, and its content only
//   while Drive says it is in the place and not in the bin, and again after
//   its bytes (`contentOf`).
//
// How it reads: a listing takes the change feed's start token first
// (`changes.getStartPageToken`), then reads every file of the drive
// (`files.list`), a Google page at a time, and ends at that start token,
// where its changes go on (`changes.list`): nothing changed while it went
// on is missed. Google's links are never asked for or followed: every
// request goes to www.googleapis.com. A token Drive no longer knows (410,
// or a 404 to a token this sync kept) starts a new listing; a request
// that sent no kept token fails as Drive answered.
//
// What goes away: a change Drive marks `removed` (deleted, or out of the
// account's reach: Drive doesn't say which), one with no file, a file in
// the bin, and one in another drive. A listing leaves them out, as it
// says what there is. Folders are no items: a folder's change gives
// nothing, but a removed one, whose ID the Brain never held.
//
// Who may read what it brings is the connection's Brain audience, which an
// admin chooses inside Grasp (GRA-1831): the drive's own permissions are
// not mirrored, so none are read, and every item's readers are null.
//
// The places to pick: the shared drives the account is a member of
// (`drives.list`,
// https://developers.google.com/workspace/drive/api/reference/rest/v3/drives/list),
// whole pages of Google's at a time, going on from Google's own page token.
//
// NEEDS A REAL GOOGLE ACCOUNT TO CONFIRM (not documented by Google): what
// `changes.list` answers for a page token it no longer takes (410 or 404
// is read as that; a 400 fails the page); that `alt=media` never answers
// with a redirect (none is followed: the egress refuses it); and that
// `drives.list` answers 400 for a page token it rejects.

const filesRoute = `${apisHost}/drive/v3/files`;
const fileRoute = `${filesRoute}/{item}`;
const exportRoute = `${fileRoute}/export`;
const changesRoute = `${apisHost}/drive/v3/changes`;
const startRoute = `${changesRoute}/startPageToken`;
const drivesRoute = `${apisHost}/drive/v3/drives`;
const driveRoute = `${drivesRoute}/{driveId}`;

/**
 * The entries asked of Google per page of the listing or the change feed,
 * and so the records and deleted IDs one page passes on at most: what a
 * sync's page may answer (100). Google answers at most this many ("The
 * maximum number of files to return per page").
 */
const pageSize = 100;

/** Shared drives Google lists per page: its largest ("The maximum value is 100"). */
const drivesPageSize = 100;

/**
 * Every request one call of the connector may send (connect's
 * `connectorIsolateRequests`): a content read counts its own.
 */
const requestsPerRead = 50;

/** The requests a file's content takes: its metadata, its bytes, its metadata again. */
const requestsPerFile = 3;

/**
 * The largest file whose content is read: what a tool reads
 * (`maxReadBytes`), as shared-drive-sync.ts read, so no file has content
 * after the cutover that it hadn't before.
 */
const maxFileBytes = 4 * 1024 * 1024;

/**
 * The content one read answers together, as JSON (`syncPageLimits
 * .contentBytes`): a file that would take it past what is left of this is
 * left for the Brain to ask for again, and one past all of it gets none.
 * Checked before a download where Drive says a file's size, and again
 * after it, so no more is held than the read answers.
 */
const maxReadBytes = 8 * 1024 * 1024;

/** What a file's content takes as JSON besides itself: its ID, type, keys. */
const contentOverheadBytes = 1024;

const folderType = "application/vnd.google-apps.folder";
const googleAppsPrefix = "application/vnd.google-apps.";

const xlsx =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/**
 * Google's own formats with content to read, as what each is exported to:
 * documents and presentations as text; spreadsheets as an xlsx workbook,
 * every sheet of it, for core's extractor. As shared-drive-sync.ts reads
 * them.
 */
const exportAs: Readonly<Record<string, string>> = {
  "application/vnd.google-apps.document": "text/plain",
  "application/vnd.google-apps.spreadsheet": xlsx,
  "application/vnd.google-apps.presentation": "text/plain",
};

/** The parameters every Drive call of a shared drive sends. */
const ofAllDrives = { supportsAllDrives: true } as const;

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
  lastModifyingUser: v
    .object({ emailAddress: v.string().nullable().optional() })
    .nullable()
    .optional(),
});
type FileEntry = Infer<typeof DriveFile>;

const fileFields =
  "id,name,mimeType,modifiedTime,version,trashed,driveId,lastModifyingUser(emailAddress)";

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

const SharedDrive = v.object({ id: v.string() });

/** A file as its content is read: what it is, where, and which version. */
const FileState = v.object({
  id: v.string(),
  mimeType: v.string(),
  /** In bytes, as a string (an int64); none for Google's own formats. */
  size: v.string().nullable().optional(),
  version: v.string(),
  trashed: v.boolean().nullable().optional(),
  driveId: v.string().nullable().optional(),
});
type FoundFile = Infer<typeof FileState>;

const stateFields = "id,mimeType,size,version,trashed,driveId";

/** An ID a path can carry as `{item}`: the egress's own rule for a segment. */
const itemId = v.string().segment();

/** A shared drive's ID, as a place: one path segment, as `drives.get` takes it. */
const driveId = v.string().min(1).max(256).segment();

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
const restart = (why: string): ToolError =>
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
const codeOf = (error: unknown): string | undefined =>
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

/**
 * That `place` is a shared drive the account sees: Drive answers 404 for
 * one it doesn't, or for an ID that is no shared drive, which fails the
 * page before any of it is asked for. One it refuses goes on as Drive's
 * refusal, so connect counts the source as refused.
 * https://developers.google.com/workspace/drive/api/reference/rest/v3/drives/get
 */
const requireDrive = async (api: Api, place: string): Promise<void> => {
  let drive: Infer<typeof SharedDrive>;
  try {
    drive = await api.get(driveRoute, {
      path: { driveId: place },
      query: { fields: "id" },
      returns: SharedDrive,
    });
  } catch (error) {
    if (codeOf(error) === "not_found") {
      throw new ToolError("No such shared drive for this account", {
        code: "failed",
      });
    }
    throw error;
  }
  if (drive.id !== place) {
    throw new ToolError("Drive answered another shared drive", {
      code: "failed",
    });
  }
};

/** Whether a file is the place's: in that drive, and not in the bin. */
const isHeld = (place: string, file: FileEntry | FoundFile): boolean =>
  file.driveId === place && file.trashed !== true;

/** A file as the Brain's item, changed at `changedAt` as its entry says. */
const itemOf = (
  file: FileEntry,
  changedAt: string
): InferInput<typeof brainItem> => ({
  id: file.id,
  kind: "file",
  version: file.version,
  changedAt,
  title: file.name,
  // The connection's Brain audience reads it (GRA-1831).
  readers: null,
  changedBy: file.lastModifyingUser?.emailAddress?.toLowerCase() ?? null,
  partOf: null,
});

/**
 * Where `place`'s change feed stands, taken before anything is listed. It
 * sends no token, so Drive's refusal fails the page as Drive answered.
 * https://developers.google.com/workspace/drive/api/reference/rest/v3/changes/getStartPageToken
 */
const startOf = async (api: Api, place: string): Promise<string> => {
  const { startPageToken } = await api.get(startRoute, {
    query: { ...ofAllDrives, driveId: place },
    returns: StartToken,
  });
  return startPageToken;
};

/** A page of a listing of `place` from `position` (null: its first). */
const listed = async (
  api: Api,
  place: string,
  position: Position | null
): Promise<SyncPage<typeof brainItem>> => {
  // A checkpoint of changes, read as a listing's: the caller asked wrong.
  if (position !== null && !("listing" in position)) {
    throw new Error("Not a listing's checkpoint");
  }
  await requireDrive(api, place);
  const began = position?.listing.began ?? (await startOf(api, place));
  const token = position?.listing.token ?? null;
  // https://developers.google.com/workspace/drive/api/reference/rest/v3/files/list
  const page = await fromKept(
    token,
    async () =>
      await api.get(filesRoute, {
        query: {
          ...ofAllDrives,
          corpora: "drive",
          driveId: place,
          includeItemsFromAllDrives: true,
          q: `trashed = false and mimeType != '${folderType}'`,
          // An order no edit changes, as shared-drive-sync.ts lists.
          orderBy: "createdTime",
          pageSize,
          pageToken: token ?? undefined,
          fields: `nextPageToken,incompleteSearch,files(${fileFields})`,
        },
        returns: Listing,
      })
  );
  // Ending the listing on a search Drive says is incomplete would erase
  // every file it left out.
  if (page.incompleteSearch === true) {
    throw new ToolError("Drive's listing of the drive is incomplete", {
      code: "failed",
    });
  }
  // A listing says what there is: what is gone is left out.
  const records = (page.files ?? []).flatMap((file) =>
    file.mimeType === folderType || !isHeld(place, file)
      ? []
      : [itemOf(file, file.modifiedTime)]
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
 * What a change says: the file's item, its ID gone, or nothing (a folder,
 * or a change of no file, such as one of the drive itself).
 */
const saidBy = (
  place: string,
  change: ChangeEntry
): { item: InferInput<typeof brainItem> } | { gone: string } | null => {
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
  return isHeld(place, file)
    ? { item: itemOf(file, change.time) }
    : { gone: id };
};

/** A page of `place`'s changes since `token`. */
const changed = async (
  api: Api,
  place: string,
  token: string
): Promise<SyncPage<typeof brainItem>> => {
  await requireDrive(api, place);
  // https://developers.google.com/workspace/drive/api/reference/rest/v3/changes/list
  const page = await fromKept(
    token,
    async () =>
      await api.get(changesRoute, {
        query: {
          ...ofAllDrives,
          driveId: place,
          includeItemsFromAllDrives: true,
          pageToken: token,
          pageSize,
          fields: `nextPageToken,newStartPageToken,changes(fileId,removed,time,file(${fileFields}))`,
        },
        returns: Changes,
      })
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
  const last = new Map<string, ReturnType<typeof saidBy>>();
  for (const change of page.changes ?? []) {
    const said = saidBy(place, change);
    if (said !== null) {
      last.set("item" in said ? said.item.id : said.gone, said);
    }
  }
  const records: InferInput<typeof brainItem>[] = [];
  const deleted: string[] = [];
  for (const said of last.values()) {
    if (said !== null && "item" in said) {
      records.push(said.item);
    } else if (said !== null) {
      deleted.push(said.gone);
    }
  }
  return {
    records,
    deleted,
    checkpoint: JSON.stringify({ changes: { token: onward } }),
    hasMore: next !== null,
  };
};

/** Base64's length for `size` bytes. */
const base64Length = (size: number): number => Math.ceil(size / 3) * 4;

/** UTF-8's length of `text` as JSON. */
const jsonBytes = (text: string): number =>
  new TextEncoder().encode(JSON.stringify(text)).byteLength;

/**
 * How a file's content is read: the type it is exported to, its own
 * bytes (`media`), or null for none (another of Google's own formats, a
 * folder, or a stored file Drive says is past `maxFileBytes`).
 */
const howToRead = (
  file: FoundFile
): { export: string } | { media: true } | null => {
  if (Object.hasOwn(exportAs, file.mimeType)) {
    return { export: exportAs[file.mimeType] ?? "text/plain" };
  }
  if (file.mimeType.startsWith(googleAppsPrefix)) {
    return null;
  }
  return Number(file.size ?? 0) > maxFileBytes ? null : { media: true };
};

/** Whether `found` is the file `id` of `place`, as a content read may read it. */
const isReadableIn = (place: string, id: string, found: FoundFile): boolean =>
  found.id === id && isHeld(place, found);

/**
 * The reasons a refused download is known to pass, or to be no refusal of
 * the file at all
 * (https://developers.google.com/workspace/drive/api/guides/handle-errors):
 * the file's download quota (`downloadQuotaExceeded`), a token Google no
 * longer takes (a 401's `authError`, or the newer APIs' `UNAUTHENTICATED`)
 * and one without the scope (`insufficientPermissions`,
 * `ACCESS_TOKEN_SCOPE_INSUFFICIENT`), which hold for every file alike.
 * Each fails the read, which is tried again. Drive's rate limits come as
 * `throttled` already (`googleErrors.isThrottled`), and fail it too.
 */
const passingRefusals: ReadonlySet<string> = new Set([
  "downloadQuotaExceeded",
  "authError",
  "UNAUTHENTICATED",
  "insufficientPermissions",
  "ACCESS_TOKEN_SCOPE_INSUFFICIENT",
]);

/**
 * The bytes of the file `id`, as `how` reads them, or null where there are
 * none to read: gone, past what connect's egress reads of one answer
 * (`too_large`) whatever Drive said of its size, or its download refused
 * for a reason not known to pass (`passingRefusals`): its owner blocked
 * downloads (`cannotDownloadFile`), it is too large to export
 * (`exportSizeLimitExceeded`), or a reason Google may add. Such a file has
 * no content until its version moves, and a refusal of one file never
 * fails the files read with it, on every try. A refusal that names no
 * reason fails the read: it can't be told from a token refused.
 */
const downloadOf = async (
  api: Api,
  id: string,
  how: { export: string } | { media: true }
): Promise<Uint8Array | null> => {
  try {
    // `files.export` takes only `mimeType`
    // (https://developers.google.com/workspace/drive/api/reference/rest/v3/files/export).
    return "export" in how
      ? await api.get(exportRoute, {
          path: { item: id },
          query: { mimeType: how.export },
          as: "bytes",
        })
      : await api.get(fileRoute, {
          path: { item: id },
          query: { ...ofAllDrives, alt: "media" },
          as: "bytes",
        });
  } catch (error) {
    const code = codeOf(error);
    if (
      code === "not_found" ||
      code === "too_large" ||
      (code === "access_denied" &&
        error instanceof ToolError &&
        error.reason !== undefined &&
        !passingRefusals.has(error.reason))
    ) {
      return null;
    }
    throw error;
  }
};

/** The content `bytes` hold, as `how` read them: null for text that isn't UTF-8. */
const contentFrom = (
  found: FoundFile,
  how: { export: string } | { media: true },
  bytes: Uint8Array
): BrainContent["content"] => {
  if ("export" in how && how.export.startsWith("text/")) {
    try {
      return {
        type: "text",
        text: new TextDecoder("utf-8", {
          fatal: true,
          ignoreBOM: false,
        }).decode(bytes),
      };
    } catch {
      return null;
    }
  }
  return {
    type: "file",
    contentType: "export" in how ? how.export : found.mimeType,
    base64: toBase64(bytes),
  };
};

/** The bytes of JSON `content` takes in a read's answer, with its ID's. */
const sizeOf = (content: BrainContent["content"]): number => {
  if (content === null) {
    return contentOverheadBytes;
  }
  return (
    (content.type === "file"
      ? content.base64.length
      : jsonBytes(content.text)) + contentOverheadBytes
  );
};

/** The file `id`'s state as Drive says it is now, or null where Drive has it no longer. */
const stateOf = async (api: Api, id: string): Promise<FoundFile | null> => {
  try {
    return await api.get(fileRoute, {
      path: { item: id },
      query: { ...ofAllDrives, fields: stateFields },
      returns: FileState,
    });
  } catch (error) {
    if (codeOf(error) === "not_found") {
      return null;
    }
    throw error;
  }
};

/**
 * The content of the file `id` of `place`, or null where none is readable
 * (an ID no path can carry, one Drive no longer has, in the bin, in
 * another drive or in none, a folder or another of Google's own formats,
 * past `maxFileBytes` as Drive says or as its bytes are, content past a
 * whole read, text that isn't UTF-8, or one whose download Drive refuses
 * for the file itself); "later" where it would take the read past `room`
 * bytes or past `deadline`; "moved" where the file
 * changed, left its drive or went to the bin while its bytes were read;
 * and the requests it took. A refusal of the file's metadata fails the
 * read: the SDK can't tell a 401 (the token revoked) from a 403, and the
 * metadata is the change feed's, which the account reads; a file blocked
 * for download alone is refused at its download.
 */
const contentOf = async (
  api: Api,
  place: string,
  id: string,
  { room, deadline }: { room: number; deadline: number }
): Promise<{
  content: BrainContent["content"] | "later" | "moved";
  requests: number;
}> => {
  const named = itemId["~standard"].validate(id);
  if (named instanceof Promise || named.issues !== undefined) {
    return { content: null, requests: 0 };
  }
  const found = await stateOf(api, id);
  if (found === null || !isReadableIn(place, id, found)) {
    return { content: null, requests: 1 };
  }
  const how = howToRead(found);
  if (how === null) {
    return { content: null, requests: 1 };
  }
  if (
    ("media" in how &&
      base64Length(Number(found.size ?? 0)) + contentOverheadBytes > room) ||
    Date.now() >= deadline
  ) {
    return { content: "later", requests: 1 };
  }
  const bytes = await downloadOf(api, id, how);
  if (bytes === null || bytes.byteLength > maxFileBytes) {
    return { content: null, requests: 2 };
  }
  // Larger than Drive said, or an export, whose size only its bytes tell:
  // past what is left of the read, it is left for a read with room for
  // it, and its bytes are dropped here rather than held to the end of
  // the read. One past a whole read gets none (below).
  const content = contentFrom(found, how, bytes);
  const size = sizeOf(content);
  if (size > room && size <= maxReadBytes) {
    return { content: "later", requests: 2 };
  }
  // Content never runs ahead of the metadata it was let through by: a file
  // that changed, or left the drive, while its bytes came is left for the
  // Brain to ask for again, and its bytes are dropped.
  const now = await stateOf(api, id);
  if (
    now === null ||
    !isReadableIn(place, id, now) ||
    now.version !== found.version
  ) {
    return { content: "moved", requests: 3 };
  }
  return {
    content: size > maxReadBytes ? null : content,
    requests: 3,
  };
};

/**
 * The content of `ids`, one file at a time, in order, while time,
 * requests and room last: a file takes up to three requests. The IDs left
 * out are the Brain's to ask for again. Exported for connect's test of
 * its deadline alone, which the isolate sets itself and no test can pass.
 */
export const driveContent = async (
  {
    ids,
    args,
    deadline,
  }: { ids: readonly string[]; args: { place: string }; deadline: number },
  api: Api
): Promise<BrainContent[]> => {
  const read: BrainContent[] = [];
  let requests = requestsPerRead;
  let room = maxReadBytes;
  for (const id of ids) {
    // Out of time, of requests for a whole file, or of room for even a
    // file without content: nothing more is asked.
    if (
      Date.now() >= deadline ||
      requests < requestsPerFile ||
      room <= contentOverheadBytes
    ) {
      break;
    }
    // oxlint-disable-next-line no-await-in-loop -- one file after another, within the read's room
    const each = await contentOf(api, args.place, id, { room, deadline });
    if (each.content === "later") {
      break;
    }
    requests -= each.requests;
    if (each.content !== "moved") {
      read.push({ id, content: each.content });
      room -= sizeOf(each.content);
    }
  }
  return read;
};

/** A place the engine takes, as shared-drive-sync.ts's choices were (`syncPlaceSchema`). */
const placePattern = /^[^/\\?#%;:\p{Cc}]+$/u;

const isPlace = (id: string): boolean => {
  const checked = driveId["~standard"].validate(id);
  return (
    placePattern.test(id) &&
    id !== "." &&
    id !== ".." &&
    id !== "own" &&
    !(checked instanceof Promise) &&
    checked.issues === undefined &&
    checked.value === id
  );
};

const Drives = v.object({
  drives: v
    .array(v.object({ id: v.string(), name: v.string().nullable().optional() }))
    .nullable()
    .optional(),
  nextPageToken: v.string().nullable().optional(),
});

/**
 * A listing's cursor: Google's page token, its UTF-8 in base64url, as a
 * cursor's letters allow.
 */
const listingCursor = (token: string): string =>
  toBase64(new TextEncoder().encode(token))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");

/** The page token a cursor this sync wrote names; any other starts it over. */
const tokenOfCursor = (cursor: string): string => {
  let token = "";
  try {
    token = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(
      fromBase64(cursor)
    );
  } catch {
    token = "";
  }
  if (token === "") {
    throw restart("Not a cursor of this listing");
  }
  return token;
};

/**
 * The shared drives the account is a member of, a read at a time: whole
 * pages of Google's, while the read's time and requests last, going on
 * from Google's own page token, never from a position inside a page.
 */
const choicesOf = async (
  {
    cursor,
    deadline,
    requests,
  }: { cursor: string | null; deadline: number; requests: number },
  api: Api
): Promise<PlaceChoices> => {
  const from = cursor === null ? null : tokenOfCursor(cursor);
  let token = from;
  let left = requests;
  const choices: PlaceChoice[] = [];
  while (left > 0 && Date.now() < deadline) {
    left -= 1;
    let page: Infer<typeof Drives>;
    try {
      // oxlint-disable-next-line no-await-in-loop -- one page after another
      page = await api.get(drivesRoute, {
        query: {
          pageSize: drivesPageSize,
          pageToken: token ?? undefined,
          fields: "nextPageToken,drives(id,name)",
        },
        returns: Drives,
      });
    } catch (error) {
      // "If the token is rejected, throw it away and start paging again
      // from the first page."
      if (token !== null && codeOf(error) === "invalid") {
        throw restart("Drive rejected the page token");
      }
      throw error;
    }
    for (const each of page.drives ?? []) {
      if (isPlace(each.id)) {
        choices.push({ place: each.id, title: each.name ?? "", within: null });
      }
    }
    const next = nextOf(page.nextPageToken ?? undefined);
    if (next === null) {
      return { choices, cursor: null };
    }
    token = next;
  }
  // Out of room: what this read took, and on from Google's next page, even
  // where its pages offered no place. Nothing moved on: Google is too slow
  // for one read to take one page.
  if (token === from && choices.length === 0) {
    throw new ToolError("Google didn't answer in time", {
      code: "unavailable",
    });
  }
  return { choices, cursor: token === null ? null : listingCursor(token) };
};

/** A shared connection's picked shared drives: their files, changes and deletions. */
export const sharedDriveItems = sync({
  description:
    "The files of the shared drives an admin picked, with their changes and deletions",
  action: "drive.files.list",
  place: driveId,
  choices: { routes: [`GET ${drivesRoute}`], list: choicesOf },
  // The drive itself, bound to the place by connect's egress, and its
  // change feed, which takes the drive in the query: this code holds it.
  routes: [`GET ${driveRoute}`, `GET ${startRoute}`, `GET ${changesRoute}`],
  record: brainItem,
  read: async ({ checkpoint, mode, args }, api) => {
    const position =
      checkpoint === null ? null : checkpointPosition(checkpoint);
    if (mode === "listing") {
      return await listed(api, args.place, position);
    }
    if (position === null || !("changes" in position)) {
      throw new Error("Not a checkpoint of changes");
    }
    return await changed(api, args.place, position.changes.token);
  },
  // A file by its ID, which connect's egress binds to the IDs asked for:
  // its metadata, its bytes, and its export. None is a route of the read
  // action (`/drive/v3/files` alone).
  content: {
    routes: [`GET ${fileRoute}`, `GET ${exportRoute}`],
    read: driveContent,
  },
});
