import { brainItem, sync, ToolError, v } from "@grasp-os/sdk/connector";
import type { Api, BrainContent } from "@grasp-os/sdk/connector";

import { exportRoute, fileRoute, scopeContent } from "./drive-content.ts";
import type { FoundFile } from "./drive-content.ts";
import { drivePage, filesRoute, folderType, startRoute } from "./drive-feed.ts";
import type { DriveFeed, FileEntry } from "./drive-feed.ts";
import { userinfoHost } from "./google.ts";

// A person's own Drive as the Brain's items (GRA-2311), on the declared
// sync: every file they own in My Drive, then what changed and what went
// away, each file's content read by its ID when the Brain asks for it. It
// stands beside drive-sync.ts, the native sync of the same name, until
// GRA-2311's cutover moves core onto it and deletes that one.
//
// Whose files: the signed-in account's, so the sync takes no place, and
// the Brain reads it on a person's own connection alone. It is carried by
// `drive.changes.list` (drive.ts), which reaches only the person's own
// files, but Drive has no path that holds a call to them: its change feed
// and its listing name every file the account can open, and a file is
// `/drive/v3/files/{id}` wherever it is. So this code holds every read to
// them (`isOwn`): a file is the person's while Drive says the account owns
// it (`ownedByMe`), in My Drive (no `driveId`), and not in the bin. Files
// shared with them are their owner's to sync, and shared drives a shared
// connection's picked places (drive-items.ts): neither is listed, and a
// change of either comes as deleted, an ID the Brain never held.
//
// Its one reader is the signed-in person, as the address Google's OpenID
// userinfo gives for the token (`email`), the claim the connection's own
// sign-in took its account from, and only while Google says it verified
// it (`email_verified`): core keeps an item in a person's own store only
// where its readers are exactly the connection's account. Every page
// reads it before any file. The people a file is shared with aren't
// readers: no permissions are read.
//
// How it reads, and what goes away: the walk of Drive's files every
// declared Drive sync shares (drive-feed.ts `drivePage`), over the
// account's own corpus (`corpora=user`, owned by `me`), and its change
// feed with no `driveId`. A file deleted, out of reach, in the bin, given
// to another owner or moved to a shared drive goes away.
//
// A file's version is what moves when its content does: its head
// revision (`headRevisionId`), which Drive gives only for a file with
// bytes of its own, and else, for Google's own documents, spreadsheets
// and presentations, which have no such field, when it last changed
// (`modifiedTime`). Drive's own `version` moves with its sharing too.
//
// Where it differs from the native sync, each on purpose:
// - Its one reader is the owner: the native sync's readers were the
//   file's permissions.
// - Its version moves with its content alone, as above: the native sync's
//   was Drive's `version`. At the cutover the Brain so reads each file's
//   content once again.
// - When it changed is when the file last changed (`modifiedTime`), in a
//   listing and in changes alike: the native sync's change was the
//   change's time, which a sharing change moves too.
//
// Content is read by ID (drive-content.ts `scopeContent`), whose `{item}`
// connect's egress binds to the IDs asked for: each file's metadata
// first, its content only while it is the person's own (`isOwn`), and its
// metadata again after its bytes.
//
// NEEDS A REAL GOOGLE ACCOUNT TO CONFIRM (not documented by Google): that
// putting a folder in the bin, or moving one to a shared drive, gives a
// change for each file the person owns in it (where it doesn't, the
// source's daily relist removes them); that `headRevisionId` moves with
// every new content of a file with bytes, and `modifiedTime` with every
// edit of a Google document, spreadsheet or presentation; and that a
// file moved to a shared drive comes in the account's change feed with
// its `driveId`, or as removed.

const userinfoRoute = `${userinfoHost}/v1/userinfo`;

/**
 * The account the token is for, as Google's OpenID userinfo says it: its
 * address, and whether Google verified it. Needs only the sign-in's own
 * `email` scope.
 * https://developers.google.com/identity/openid-connect/openid-connect#obtaininguserprofileinformation
 */
const Userinfo = v.object({
  email: v.string().nullable().optional(),
  email_verified: v.boolean().nullable().optional(),
});

/** A file's fields the listing and the change feed ask for. */
const fileFields =
  "id,name,mimeType,modifiedTime,version,headRevisionId,trashed,driveId,ownedByMe,lastModifyingUser(emailAddress)";

/** A file's fields its content read asks for. */
const stateFields = "id,mimeType,size,version,trashed,driveId,ownedByMe";

/**
 * Whether a file is the person's own, as Drive says: owned by the
 * account, in My Drive, and not in the bin.
 */
const isOwn = (file: FileEntry | FoundFile): boolean =>
  file.ownedByMe === true &&
  (file.driveId ?? null) === null &&
  file.trashed !== true;

/**
 * The signed-in person, as each item's one reader: the address Google
 * verified for the token, in lower case. Any other answer fails the page
 * before any file is read.
 */
const readerOf = async (api: Api): Promise<string> => {
  const { email, email_verified: verified } = await api.get(userinfoRoute, {
    returns: Userinfo,
  });
  if (
    email === null ||
    email === undefined ||
    email === "" ||
    verified !== true
  ) {
    throw new ToolError(
      "Google gave no verified address for the signed-in account",
      { code: "failed" }
    );
  }
  return email.toLowerCase();
};

/** The file's version: its head revision, or else when it last changed. */
const versionOf = (file: FileEntry): string =>
  file.headRevisionId === null ||
  file.headRevisionId === undefined ||
  file.headRevisionId === ""
    ? file.modifiedTime
    : file.headRevisionId;

/** The person's own files: every page reads who they are first. */
const ownFeed = (api: Api): DriveFeed => ({
  start: {},
  listing: {
    corpora: "user",
    q: `'me' in owners and trashed = false and mimeType != '${folderType}'`,
  },
  changes: {},
  fields: fileFields,
  open: async () => {
    const reader = await readerOf(api);
    return {
      holds: isOwn,
      itemOf: (file) => ({
        id: file.id,
        kind: "file",
        version: versionOf(file),
        changedAt: file.modifiedTime,
        title: file.name,
        readers: [{ kind: "account", id: reader }],
        changedBy: file.lastModifyingUser?.emailAddress?.toLowerCase() ?? null,
        partOf: null,
      }),
    };
  },
});

/**
 * The content of `ids` the person owns (drive-content.ts `scopeContent`).
 * Exported for connect's test of its deadline alone, which the isolate
 * sets itself and no test can pass.
 */
export const ownDriveContent = async (
  { ids, deadline }: { ids: readonly string[]; deadline: number },
  api: Api
): Promise<BrainContent[]> =>
  await scopeContent(
    api,
    { fields: stateFields, holds: isOwn },
    { ids, deadline }
  );

/** The files a person owns in their own My Drive: their changes and deletions. */
export const ownDriveItems = sync({
  description: "The files a person owns in their own My Drive, for the Brain",
  // The tool of the person's own Drive, which names no drive: the sync
  // takes no place, and is read on a person's own connection alone. Its
  // route is the change feed this sync reads.
  action: "drive.changes.list",
  // Where the change feed stands, the listing of the person's own files,
  // and who they are: none names a parameter, and this code holds each to
  // the person's own files (above).
  routes: [`GET ${startRoute}`, `GET ${filesRoute}`, `GET ${userinfoRoute}`],
  record: brainItem,
  read: async ({ checkpoint, mode }, api) =>
    await drivePage(api, ownFeed(api), { checkpoint, mode }),
  // A file by its ID, which connect's egress binds to the IDs asked for:
  // its metadata, its bytes, and its export.
  content: {
    routes: [`GET ${fileRoute}`, `GET ${exportRoute}`],
    read: ownDriveContent,
  },
});
