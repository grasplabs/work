import { brainItem, sync, ToolError, v } from "@grasp-os/sdk/connector";
import type { Api, BrainContent } from "@grasp-os/sdk/connector";

import { exportRoute, fileRoute, scopeContent } from "./drive-content.ts";
import type { FoundFile } from "./drive-content.ts";
import { drivePage, filesRoute, folderType, startRoute } from "./drive-feed.ts";
import type { DriveFeed, FileEntry } from "./drive-feed.ts";
import {
  chainOf,
  isOwnPermission,
  permissionFields,
  readersOfPermissions,
  readersUnder,
  rootAlias,
  soleParent,
} from "./drive-readers.ts";
import type { Folder, Reader } from "./drive-readers.ts";
import { nextOf, userinfoHost } from "./google.ts";

// A person's own Drive as the Brain's items (GRA-2311), on the declared
// sync: every file they own in My Drive, then what changed and what went
// away, each file's content read by its ID when the Brain asks for it. It
// replaced the native sync of the same name, whose files core kept under
// the same IDs (Drive's own). Core puts a file shared with others in its
// shared store for exactly those its readers name, and one only its owner
// may open, or whose readers are null, in its owner's own store.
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
// Who may read each file: its owner, the signed-in person, as the address
// Google's OpenID userinfo gives for the token (`email`), the claim the
// connection's own sign-in took its account from, and only while Google
// says it verified it (`email_verified`); every page reads it beside its
// files, and passes none on without it. And whoever the file is shared
// with, as the native sync said (drive-readers.ts): its permissions, which
// Drive gives with each file
// listed or changed, and under a folder with limited access only those
// added on the file itself. A file the person shared stays findable by
// those they shared it with.
//
// The folders above a file matter only where one of its permissions may
// be inherited: a file shared only on itself has the same readers under
// any folder, and none are read for it. For any other, the page reads the
// person's folders once, through the listing route it already has
// (`folderTreeOf`): the root of their My Drive, as the folder a child of
// it names (`'root' in parents`), and every folder the account can
// list, a thousand to a request, within a fixed number of requests. No
// route of its own reads a folder by its ID: the content route, which
// connect's egress holds to the IDs asked for, stays the only one that
// names a file. Where the readers can't be worked out whole (Drive gives
// no permissions, the folders don't fit in a page's requests, the file
// or a folder above it names other than one folder, or a chain of them
// leaves the listing, comes back on itself or doesn't reach the root), a
// file has no readers (`null`), and core keeps it for its owner alone:
// never a guess. A folder Drive names as "" is none (`soleParent`), so
// whatever is under it has no readers: one odd answer never stops the
// sync of the rest.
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
// (`modifiedTime`). Drive's own `version` moves with its sharing too. A
// change of its sharing alone still reaches core: connect sends a record
// whose hash changed, its readers included.
//
// Where it differs from the native sync it replaced, each on purpose:
// - The owner is always a reader, and a file shared only on itself has
//   its readers whatever the folders above it: the native sync gave such
//   a file none where it couldn't read its folders up to the root. Its
//   folders come from their listing, which holds what the account owns or
//   was shared, where the native sync read each by its ID: a folder the
//   listing leaves out gives the files under it that may inherit no
//   readers.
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
// its `driveId`, or as removed. Of its readers: that each file listed or
// changed carries its permissions with `permissionDetails`, inherited
// ones too; that sharing or un-sharing a file, or moving it out of a
// shared folder, gives a change of it, and un-sharing a folder a change
// of each file in it, as sharing a folder or turning on its limited
// access gives a change of each file under it (a folder's own change
// gives no item: the files' readers move only with their own changes,
// and at the latest with the daily relist); that
// folders with limited access behave as the guide says; that the `root` alias stands for the root in a query, and
// a child of the root names its ID among its `parents`; and that the
// folder listing holds every folder above a person's files.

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
const fileFields = `id,name,mimeType,modifiedTime,version,headRevisionId,trashed,driveId,ownedByMe,lastModifyingUser(emailAddress),parents,permissions(${permissionFields})`;

/**
 * The requests one page may send for its folders: the root's, and the
 * listing of every folder, at most `files.list`'s largest page (1,000)
 * each, so 2,000 folders. A count alone decides, never a clock, so no
 * file's readers depend on how fast Drive answered. A page sends at most
 * 6 of the 50 requests its isolate may (`connectorIsolateRequests`), and
 * waits on at most 4 answers one after another: the person's address
 * beside the start token, then the files, on a listing's first page (the
 * person's address beside the files, or the changes, on any other); the
 * root beside the folders' first page; their second page. Few enough to
 * answer inside the 10 s connect gives a poll (`pollTimeoutMs`), past
 * which it would fail, and be read again, on every try.
 */
const folderRequests = 3;

/** Folders per page of their listing: "The maximum value is 1000". */
const foldersPerPage = 1000;

/** A folder of the listing: where it is, and whether its access is limited. */
const FolderEntry = v.object({
  id: v.string().min(1),
  /** An empty ID among them is no folder (`soleParent`). */
  parents: v.array(v.string()).nullable().optional(),
  inheritedPermissionsDisabled: v.boolean().nullable().optional(),
});

const FolderListing = v.object({
  files: v.array(FolderEntry).nullable().optional(),
  nextPageToken: v.string().nullable().optional(),
  incompleteSearch: v.boolean().nullable().optional(),
});

/** A child of the root, as far as it says which folder the root is. */
const RootChildren = v.object({
  files: v
    .array(v.object({ parents: v.array(v.string()).nullable().optional() }))
    .nullable()
    .optional(),
});

/** Every folder the account can list, by ID, and the ID of its My Drive root. */
interface FolderTree {
  root: string;
  folders: ReadonlyMap<string, NonNullable<Folder>>;
}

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
 * The signed-in person, the owner every item names as a reader: the
 * address Google verified for the token, in lower case. Any other answer
 * fails the page: none of its files is passed on.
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

/**
 * The ID of the person's My Drive root, as the folder a child of it names
 * (`'root' in parents`, the alias standing for the root's ID in a query
 * as anywhere a file ID is provided): null where Drive gives no child,
 * which a partial page it may answer gives too, or the child names other
 * than one folder. One request.
 */
const rootOf = async (api: Api): Promise<string | null> => {
  const { files } = await api.get(filesRoute, {
    query: {
      corpora: "user",
      q: `'${rootAlias}' in parents`,
      pageSize: 1,
      fields: "files(parents)",
    },
    returns: RootChildren,
  });
  return soleParent(files?.[0]?.parents);
};

/** One page of the listing of every folder the account can list, from `token`. */
const folderPage = async (api: Api, token: string | null) =>
  await api.get(filesRoute, {
    query: {
      corpora: "user",
      q: `mimeType = '${folderType}' and trashed = false`,
      pageSize: foldersPerPage,
      pageToken: token ?? undefined,
      fields:
        "nextPageToken,incompleteSearch,files(id,parents,inheritedPermissionsDisabled)",
    },
    returns: FolderListing,
  });

/**
 * Every folder the account can list (`files.list` over its own corpus,
 * "Files owned by or shared to the user"), with its My Drive root's ID,
 * the root read beside the listing's first page: null where that root
 * can't be found, the listing doesn't end within `folderRequests`, or
 * Drive says it searched incompletely. Each fails closed for the files
 * that need the folders, and the daily relist reads them again. A folder
 * it leaves out ends every chain through it with no readers
 * (`readersOf`).
 */
const folderTreeOf = async (api: Api): Promise<FolderTree | null> => {
  const [root, first] = await Promise.all([rootOf(api), folderPage(api, null)]);
  if (root === null) {
    return null;
  }
  const folders = new Map<string, NonNullable<Folder>>();
  let page = first;
  for (let sent = 2; ; sent += 1) {
    if (page.incompleteSearch === true) {
      return null;
    }
    for (const folder of page.files ?? []) {
      folders.set(folder.id, {
        id: folder.id,
        limited: folder.inheritedPermissionsDisabled === true,
        parent: soleParent(folder.parents),
      });
    }
    const token = nextOf(page.nextPageToken ?? undefined);
    if (token === null) {
      return { root, folders };
    }
    if (sent >= folderRequests) {
      return null;
    }
    // oxlint-disable-next-line no-await-in-loop -- one page of Drive's after another
    page = await folderPage(api, token);
  }
};

/**
 * Who may open `file`, as the native sync said (drive-readers.ts), and
 * its owner always: null where it can't be worked out whole, never a
 * guess. Where every permission that names anyone is the owner's or was
 * added on the file itself, the readers are the same under every chain
 * of folders, so none are read; any other file needs the person's
 * folders (`tree`), read once a page, and a chain of them that reaches
 * the root.
 */
const readersOf = async (
  file: FileEntry,
  owner: string,
  tree: () => Promise<FolderTree | null>
): Promise<Reader[] | null> => {
  const { permissions } = file;
  if (permissions === null || permissions === undefined) {
    return null;
  }
  let readers: Reader[];
  const mayInherit = permissions.filter(
    (permission) => !isOwnPermission(permission)
  );
  if (readersOfPermissions(mayInherit).length === 0) {
    readers = readersOfPermissions(permissions);
  } else {
    const known = await tree();
    if (known === null) {
      return null;
    }
    const chain = await chainOf(
      soleParent(file.parents),
      known.root,
      async (id) => await Promise.resolve(known.folders.get(id) ?? null)
    );
    if (chain === null || chain === "late") {
      return null;
    }
    readers = readersUnder(permissions, chain);
  }
  return readers.some((each) => each.kind === "account" && each.id === owner)
    ? readers
    : [{ kind: "account", id: owner }, ...readers];
};

/** The person's own files: every page reads who they are. */
const ownFeed = (api: Api): DriveFeed => ({
  start: {},
  listing: {
    corpora: "user",
    q: `'me' in owners and trashed = false and mimeType != '${folderType}'`,
  },
  changes: {},
  fields: fileFields,
  // Who the person is goes beside the page's files: no file is passed on
  // without it.
  checksFirst: false,
  open: async () => {
    const owner = await readerOf(api);
    // The folders, read for the first file of the page that needs them.
    let tree: Promise<FolderTree | null> | undefined;
    const folders = async (): Promise<FolderTree | null> => {
      tree ??= folderTreeOf(api);
      return await tree;
    };
    return {
      holds: isOwn,
      itemOf: async (file) => ({
        id: file.id,
        kind: "file",
        version: versionOf(file),
        changedAt: file.modifiedTime,
        title: file.name,
        readers: await readersOf(file, owner, folders),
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
  // Where the change feed stands, the listing of the person's own files
  // and of the folders the account can list, and who they are: none names
  // a parameter. This code holds each file to the person's own (above);
  // of a folder it asks only where it is and whether its access is
  // limited.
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
