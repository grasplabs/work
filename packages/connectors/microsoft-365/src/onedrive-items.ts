import { ToolError, brainItem, sync, v } from "@grasp-os/sdk/connector";
import type { Api, BrainContent } from "@grasp-os/sdk/connector";

import {
  codeOf,
  driveContent,
  drivePage,
  itemId,
  requestsPerRead,
  together,
} from "./drive-delta.ts";
import type {
  DriveFeed,
  DriveReaders,
  DriveSharing,
  FileReaders,
} from "./drive-delta.ts";
import { Permissions, readersOfPermissions } from "./drive-sharing.ts";

// A person's own OneDrive as the Brain's items, on the declared sync:
// every file in it, then what changed and what went away, each file's
// content read by its ID when the Brain asks for it. Core files each by
// who may read it (brain-sync.ts `brainSyncsTaken`, `routes: "readers"`):
// one shared with others in the company's store for exactly them, one
// only its owner reads, or whose readers can't be told, in its owner's.
//
// Whose drive: the signed-in person's (`/me/drive`), so the sync takes no
// place, and only theirs. A file shared with them lives in its owner's
// drive, and its shortcut in theirs (`remoteItem`) is never followed: it
// goes away. The drive is read only once its owner is the signed-in
// person (`GET /me`), their Entra object ID in lower case, as connect
// names the connection's own account (sign-in.ts `ownReader: "subject"`):
// a drive owned by another ID (a drive reassigned, an owner that isn't a
// user's object ID) fails the page, as its files would be named the
// person's.
//
// Who reads each file: what its permissions say, read for each file the
// page passes on (`GET /me/drive/items/{item}/permissions`, under the
// read action's own `GET /me/drive/items/{item}`), by drive-sharing.ts's
// rule: the owner always; whoever a permission that lets them read
// (`read` or `write`) and hasn't expired is granted to, inherited or not;
// the people a specific-people link names; groups as groups; a link for
// anyone or for the organisation as a `link`, which counts for nobody.
// Whether a permission has expired is judged at the page's own time. It
// fails closed: a list Graph pages, refuses (403: the SDK can't tell it
// from a 401), or answers past what a read takes (`too_large`, which
// would otherwise fail every try), gives `null` readers, which core keeps
// for the owner alone, never a guess; one for an item Graph no longer has
// (404) says the file is gone. Any other failure fails the page, which is
// read again.
//
// A file's version is its eTag and a digest of its readers
// (`versionOf`): either changing is a new version. Graph documents its
// eTag as "ETag for the entire item (metadata + content)" and its cTag as
// "not changed if only the metadata is changed" (driveItem resource), and
// documents nothing that moves on a change of an item's permissions
// alone. So the version names the readers itself, and a content read
// reads them again after the bytes (drive-delta.ts `DriveSharing`): its
// content is answered with the version it was read at, so core keeps it
// only under the readers the page named for that version, and a file
// whose eTag moved while its bytes came answers none, `moved`. Neither
// part grows in any documented order, so core takes the versions as
// unordered: content read at another version than the page's is withheld
// and handed again (brain-sync.ts `whereRead`).
//
// How long a page takes is what bounds it, not only what it costs:
// connect gives a poll 10 s, and a page past it passes nothing on and is
// read again, so a page that never fits would hold the sync, its daily
// relisting and the un-shares it brings. So a page reads the permissions
// of at most `sharingReads` files, `sharingBatch` at a time, in batches
// one after another, a count and never a clock deciding how many: a page
// waits on at most `sharingBatches` + 2 answers one after another (the
// drive and the person beside the latest token, then the feed, on a
// listing's first page; the drive and the person beside the feed on any
// other, then the batches). The files past them are the next page's
// (drive-delta.ts `OpenDrive`), never passed on without readers. When
// reads sent together fail, the page fails as the first of them in the
// page's order did, never as whichever failed sooner.
//
// How it reads, and what goes away: the walk of a drive's delta feed
// every declared drive sync shares (drive-delta.ts `drivePage`), each
// page reading the drive, for its ID and owner, and the person beside
// the feed: nothing of the feed is passed on unless the drive is theirs.
// The feed asks for sharing only for the roots of permission hierarchies
// (`Prefer: hierarchicalsharing`) and no parents of changed items
// (`deltaExcludeParent`). A folder un-shared, which comes as an empty
// `shared` facet on the folder alone, has the whole drive read again in
// its changes, each file's readers with it, as the native sync this
// replaced relisted it (drive-delta.ts `rereadsUnshared`): the readers
// narrow before any new text of the files under it is kept.
//
// Content is read by ID (drive-delta.ts `driveContent`), through the read
// action's own routes: the drive, for its ID, the item, for its size,
// type and eTag, then its download, which Graph answers with a redirect
// to the file's storage that connect's egress follows once without the
// token, then the item and its permissions again. Connect's egress binds
// `{item}` to the IDs asked for; an item Graph says is now in another
// drive, or in none, has no content here, never another drive's bytes. A
// file whose download Graph refuses stays with no content at its version.
//
// NEEDS A REAL TENANT TO CONFIRM (not documented by Microsoft): that
// OneDrive for Business honours `token=latest` (the delta page documents
// it without naming a kind of drive); that a drive's owner, as
// `GET /me/drive` names them, is the signed-in person's Entra object ID,
// as `GET /me` names it (where it isn't, the sync reads nothing); that a
// change of one file's sharing alone puts it in the feed (where it
// doesn't, its new readers come at the daily relisting); that an item's
// permissions are never paged; that group grants and specific-people
// links come as the permission page describes them; that the roles of a
// grant made to a person directly, of one inherited from a folder
// (`inheritedFrom` set) and of a specific-people link (`link.scope`
// `users`) come as `read` or `write`, as the permission page's examples
// write them (a tenant answering a SharePoint role such as `sp.full
// control`, or `owner`, names nobody by it: the file goes to fewer
// readers, to its owner alone where none is left); that an item's eTag
// read by `GET /me/drive/items/{item}` is the one the delta feed names for
// the same state (where it answers the state the Brain holds, the page is
// read again, for 30 minutes at most; at any other, the file's content is
// withheld and handed again); that `Prefer: hierarchicalsharing` changes
// only which items carry the `shared` facet, as the delta page describes
// it ("sharing information is returned for the root of the permissions
// hierarchy, and items that explicitly have sharing changes"), never which
// items the feed names (the page doesn't say); that a folder un-shared
// comes in the feed with an empty `shared` object, the facet's only
// documented property (the scan guidance says "an empty sharing facet"
// and gives no JSON of it: where it comes otherwise, the folder's files
// wait for the daily relisting); and how long Graph takes to answer
// `sharingBatch` permission reads at once. Microsoft documents a file's
// sharing changes in the feed only with `Prefer: deltashowsharingchanges`,
// for OneDrive for Business and SharePoint, on `Sites.FullControl.All`,
// which the connector doesn't ask for: a change of one file's sharing
// alone, a sharing link expiring, or a folder moved under another whose
// readers its files then inherit, may come only with the daily relisting.

const meRoute = "/me";
const driveRoute = "/me/drive";
const deltaRoute = "/me/drive/root/delta";
const itemRoute = "/me/drive/items/{item}";
const contentRoute = "/me/drive/items/{item}/content";
const permissionsRoute = "/me/drive/items/{item}/permissions";

/**
 * The permission reads sent at once: a Worker keeps six connections open
 * at a time and queues the rest, so more at once would wait in turn.
 */
const sharingBatch = 6;

/** The batches of permission reads a page sends, one after another. */
const sharingBatches = 2;

/**
 * The files a page reads the permissions of: 12 of the call's 50 requests
 * (`requestsPerRead`), beside the drive, the person, the latest token and
 * the feed.
 */
const sharingReads = sharingBatch * sharingBatches;

/**
 * The person's drive: its ID, and its owner's Entra object ID, which only
 * the comparison with the person's checks (`ownFeed`): a drive owned by a
 * group, or by no one, has none.
 */
const OwnDrive = v.object({
  id: v.string().min(1),
  owner: v
    .object({ user: v.object({ id: v.string() }).nullable().optional() })
    .nullable()
    .optional(),
});

/** The signed-in person: their Entra object ID. */
const Me = v.object({ id: v.string().min(1) });

/**
 * The person's drive, as its ID, and the person, as their Entra object ID
 * in lower case: two requests, read before anything of the drive, by its
 * listing and its content reads alike. A drive whose owner isn't the
 * signed-in person fails.
 */
const ownDrive = async (
  api: Api
): Promise<{ driveId: string; person: string }> => {
  const [own, me] = await together(
    api.get(driveRoute, { query: { $select: "id,owner" }, returns: OwnDrive }),
    api.get(meRoute, { query: { $select: "id" }, returns: Me })
  );
  const person = me.id.toLowerCase();
  if (own.owner?.user?.id?.toLowerCase() !== person) {
    throw new ToolError("This drive isn't the signed-in person's own", {
      code: "failed",
    });
  }
  return { driveId: own.id, person };
};

/**
 * Who reads the file `id` of the drive of `person` at `now`, from its
 * permissions: null where Graph refuses them, pages them, answers more of
 * them than a read takes (`too_large`), or the ID can't be sent as a
 * path segment; "gone" where Graph no longer has the item. Any other
 * failure fails the page, a refusal that asks for a wait (throttled)
 * too.
 */
const sharingOf = async (
  api: Api,
  { person, now }: { person: string; now: number },
  id: string
): Promise<DriveReaders | "gone"> => {
  const named = itemId["~standard"].validate(id);
  if (named instanceof Promise || named.issues !== undefined) {
    return null;
  }
  try {
    const permissions = await api.get(permissionsRoute, {
      path: { item: id },
      returns: Permissions,
    });
    return readersOfPermissions(person, permissions, now);
  } catch (error) {
    const code = codeOf(error);
    if (code === "not_found") {
      return "gone";
    }
    // Refused, or one file's sharing past what a read takes: failing the
    // page would fail it on every try, holding back every file after it.
    if (code === "access_denied" || code === "too_large") {
      return null;
    }
    throw error;
  }
};

/**
 * Who reads each of the files `ids`, in order: the first `sharingReads`
 * from their permissions, `sharingBatch` at a time, a batch's failure the
 * first of it in this order; the rest "late", for the next page.
 */
const sharingOfEach = async (
  api: Api,
  owner: { person: string; now: number },
  ids: readonly string[]
): Promise<FileReaders[]> => {
  const found: FileReaders[] = [];
  const read = ids.slice(0, sharingReads);
  for (let at = 0; at < read.length; at += sharingBatch) {
    // oxlint-disable-next-line no-await-in-loop -- one batch after another, a count of them
    const batch = await Promise.allSettled(
      read
        .slice(at, at + sharingBatch)
        .map(async (id) => await sharingOf(api, owner, id))
    );
    for (const each of batch) {
      if (each.status === "rejected") {
        throw each.reason;
      }
      found.push(each.value);
    }
  }
  return [...found, ...ids.slice(read.length).map(() => "late" as const)];
};

/** The SHA-256 of `text`, in hex. */
const digestOf = async (text: string): Promise<string> => {
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text)
  );
  return [...new Uint8Array(hash)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
};

/**
 * A file's version: its eTag and the SHA-256 of its readers as JSON, in
 * hex, so a change of either is a new version (above). The native sync
 * this replaced wrote the same, so core's migration keeps what it held at
 * each version (0341_onedrive_cut_over.sql).
 */
export const versionOf = async (
  eTag: string,
  readers: DriveReaders
): Promise<string> => `${eTag} ${await digestOf(JSON.stringify(readers))}`;

/**
 * How a content read reads a file's readers again (drive-delta.ts
 * `DriveSharing`): as a page does, at the time it reads them.
 */
const sharingNow = (api: Api, person: string): DriveSharing => ({
  readersOf: async (id) =>
    await sharingOf(api, { person, now: Date.now() }, id),
  versionOf,
});

/** The person's own drive's delta feed: read only where it is theirs. */
const ownFeed = (api: Api): DriveFeed => ({
  delta: deltaRoute,
  path: {},
  headers: { prefer: "hierarchicalsharing", deltaexcludeparent: "true" },
  checksFirst: false,
  rereadsUnshared: true,
  open: async () => {
    const { driveId, person } = await ownDrive(api);
    return {
      driveId,
      // The page's one time: whether a permission has expired.
      readersOf: async (ids) =>
        await sharingOfEach(api, { person, now: Date.now() }, ids),
      versionOf,
    };
  },
});

/**
 * The content of `ids` (drive-delta.ts `driveContent`), each with the
 * version it was read at (`sharingNow`), with every request of the call
 * but the two that check the drive is the person's left for it. Exported
 * for connect's test of its deadline alone, which the isolate sets itself
 * and no test can pass.
 */
export const onedriveContent = async (
  { ids, deadline }: { ids: readonly string[]; deadline: number },
  api: Api
): Promise<BrainContent[]> => {
  // Past the deadline, nothing more is sent: not even the drive's read.
  if (ids.length === 0 || Date.now() >= deadline) {
    return [];
  }
  const { driveId, person } = await ownDrive(api);
  return await driveContent(
    api,
    {
      driveId,
      routes: { item: itemRoute, content: contentRoute },
      path: {},
      sharing: sharingNow(api, person),
    },
    { ids, deadline, requests: requestsPerRead - 2 }
  );
};

/** The person's own OneDrive: its files, changes and deletions. */
export const onedriveItems = sync({
  description: "The files of a person's own OneDrive, for the Brain",
  action: "me.drive.items.content.download",
  // The drive's own read is the action's (`GET /me/drive`); the person's
  // ID (`GET /me`) takes no scope beyond the sign-in's own. A file's
  // permissions are read under the action's `GET /me/drive/items/{item}`,
  // which the egress lets through for any item of the person's drive.
  routes: [`GET ${meRoute}`, `GET ${deltaRoute}`, `GET ${permissionsRoute}`],
  record: brainItem,
  read: async ({ checkpoint, mode }, api) =>
    await drivePage(api, ownFeed(api), { checkpoint, mode }),
  content: { read: onedriveContent },
});
