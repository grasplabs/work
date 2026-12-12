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
} from "@grasp-os/sdk/connector";

import { exportRoute, fileRoute, scopeContent } from "./drive-content.ts";
import type { FoundFile } from "./drive-content.ts";
import {
  changesRoute,
  codeOf,
  drivePage,
  folderType,
  restart,
  startRoute,
} from "./drive-feed.ts";
import type { DriveFeed, FileEntry } from "./drive-feed.ts";
import { apisHost, nextOf } from "./google.ts";

// A shared connection's picked shared drives, as the Brain's items
// (GRA-1758): each shared drive an admin picked is a place, read through
// its own change feed. It reads nothing of the connected account's own
// Drive: the person's own Drive waits for its own decision.
//
// It replaced the native sync of the same name, `shared-drives`, the name
// the admins' picks are kept by, and says of each item what that sync
// said (its ID, Drive's `version`, its title, when it changed, who
// changed it, no readers), so core kept the Brain's items under the same
// keys and markers through the cut-over
// (`*_shared_drives_cut_over.sql`).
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
//   its bytes (drive-content.ts).
//
// How it reads, and what goes away: the walk of Drive's files every
// declared Drive sync shares (drive-feed.ts `drivePage`), each page
// reading the drive first. A file in the bin, or in another drive, is one
// the place doesn't hold (`isHeld`).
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
// NEEDS A REAL GOOGLE ACCOUNT TO CONFIRM (not documented by Google): that
// `drives.list` answers 400 for a page token it rejects.

const drivesRoute = `${apisHost}/drive/v3/drives`;
const driveRoute = `${drivesRoute}/{driveId}`;

/** Shared drives Google lists per page: its largest ("The maximum value is 100"). */
const drivesPageSize = 100;

/** The parameters every Drive call of a shared drive sends. */
const ofAllDrives = { supportsAllDrives: true } as const;

/** A file's fields the listing and the change feed ask for. */
const fileFields =
  "id,name,mimeType,modifiedTime,version,trashed,driveId,lastModifyingUser(emailAddress)";

/** A file's fields its content read asks for. */
const stateFields = "id,mimeType,size,version,trashed,driveId";

const SharedDrive = v.object({ id: v.string() });

/** A shared drive's ID, as a place: one path segment, as `drives.get` takes it. */
const driveId = v.string().min(1).max(256).segment();

/**
 * The reason Drive's own 404 names in its `errors` for a shared drive it
 * doesn't have for the account: `{ error: { code: 404, errors: [{ reason:
 * "notFound", location: "driveId" }] } }`.
 * https://developers.google.com/workspace/drive/api/guides/handle-errors
 */
const driveNotFound = "notFound";

/**
 * That `place` is a shared drive the account sees: Drive answers 404
 * `notFound` (`driveNotFound`) for one it doesn't (deleted, or one the
 * account is no longer a member of), or for an ID that is no shared
 * drive, which ends the page before any of it is asked for as a place
 * gone (`place_gone`): connect drops its pick, and the Brain erases what
 * it brought. Only Drive's own answer says so: a 404 that names no reason
 * or another (an empty or HTML body from something between, a gateway's)
 * fails the read as any, and drops nothing. One it refuses goes on as
 * Drive's refusal, so connect counts the source as refused.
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
    if (
      error instanceof ToolError &&
      codeOf(error) === "not_found" &&
      error.reason === driveNotFound
    ) {
      throw new ToolError("No such shared drive for this account", {
        code: "place_gone",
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
 * The shared drive `place`'s files: every listing and change feed call
 * names it (`driveId`, with `corpora=drive` where Google asks for it), as
 * Google documents for shared drives
 * (https://developers.google.com/workspace/drive/api/guides/enable-shareddrives),
 * and every page reads the drive itself first (`requireDrive`).
 */
const sharedDriveFeed = (api: Api, place: string): DriveFeed => ({
  start: { ...ofAllDrives, driveId: place },
  listing: {
    ...ofAllDrives,
    corpora: "drive",
    driveId: place,
    includeItemsFromAllDrives: true,
    q: `trashed = false and mimeType != '${folderType}'`,
  },
  changes: { ...ofAllDrives, driveId: place, includeItemsFromAllDrives: true },
  fields: fileFields,
  // No file of a drive the account may no longer see is asked for.
  checksFirst: true,
  open: async () => {
    await requireDrive(api, place);
    return { holds: (file) => isHeld(place, file), itemOf };
  },
});

/**
 * The content of `ids` of `place`, those `isHeld` holds
 * (drive-content.ts `scopeContent`). Exported for connect's test of its
 * deadline alone, which the isolate sets itself and no test can pass.
 */
export const driveContent = async (
  {
    ids,
    args,
    deadline,
  }: { ids: readonly string[]; args: { place: string }; deadline: number },
  api: Api
): Promise<BrainContent[]> =>
  await scopeContent(
    api,
    {
      fields: stateFields,
      holds: (found) => isHeld(args.place, found),
    },
    { ids, deadline }
  );

/** A place connect takes (`syncPlaceSchema`): one path segment, never `own`. */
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
  read: async ({ checkpoint, mode, args }, api) =>
    await drivePage(api, sharedDriveFeed(api, args.place), {
      checkpoint,
      mode,
    }),
  // A file by its ID, which connect's egress binds to the IDs asked for:
  // its metadata, its bytes, and its export. None is a route of the read
  // action (`/drive/v3/files` alone).
  content: {
    routes: [`GET ${fileRoute}`, `GET ${exportRoute}`],
    read: driveContent,
  },
});
