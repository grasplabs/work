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
import type { DriveFeed, FileReaders } from "./drive-delta.ts";
import { Permissions, readersOfPermissions } from "./drive-sharing.ts";
import { fileTools } from "./files.ts";

// A person's own OneDrive as the Brain's items (GRA-2311), on the declared
// sync: every file in it, then what changed and what went away, each
// file's content read by its ID when the Brain asks for it. It replaces
// onedrive-sync.ts, the native sync of the same name, which stays until
// GRA-2311's cutover moves core onto this one and deletes it. Until then
// connect's tests hold both to the same items
// (onedrive-declared-sync.test.ts).
//
// Whose drive: the signed-in person's (`/me/drive`), so the sync takes no
// place, and only theirs. A file shared with them lives in its owner's
// drive, and its shortcut in theirs (`remoteItem`) is never followed: it
// goes away, as the native sync has it. The drive is read only once its
// owner is the signed-in person (`GET /me`), their Entra object ID in
// lower case, as the native sync names the owner: a drive owned by
// another ID (a drive reassigned, an owner that isn't a user's object ID)
// fails the page, as its files would be named the person's.
//
// Who reads each file: what its permissions say, read for each file the
// page passes on (`GET /me/drive/items/{item}/permissions`, under the
// read action's own `GET /me/drive/items/{item}`), by the rule the native
// sync shares (drive-sharing.ts): the owner always; whoever a permission
// that lets them read (`read` or `write`) and hasn't expired is granted
// to, inherited or not; the people a specific-people link names; groups as
// groups; a link for anyone or for the organisation as a `link`, which
// counts for nobody. Whether a permission has expired is judged at the
// page's own time. It fails closed: a list Graph pages, refuses (403:
// the SDK can't tell it from a 401), or answers past what a read takes
// (`too_large`, which would otherwise fail every try), gives `null` readers,
// which core keeps for the owner alone, never a guess; one for an item
// Graph no longer has (404) says the file is gone, as the native sync
// has it. Any other failure fails the page, which is read again.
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
// The feed's requests send what the native sync's do: sharing only for
// the roots of permission hierarchies (`Prefer: hierarchicalsharing`),
// which nothing here reads, and no parents of changed items
// (`deltaExcludeParent`).
//
// Where it differs from the native sync, each on purpose:
// - A file's version is its eTag alone: the native sync's held a digest
//   of its readers too. A change of sharing alone still reaches core:
//   connect stages each record by a hash of all of it, its readers too,
//   and passes on only those that changed.
// - A folder unshared doesn't list the drive again: its files' readers
//   change when each comes in the feed, or at the daily relisting. A
//   listing's changes go on from the latest token taken when it began
//   (`token=latest`), not from a timestamp of Graph's clock.
// - A file whose permissions can't be read (403) keeps its owner alone as
//   a reader, where the native sync removed it.
// - A file whose download Graph refuses, or no longer has, stays with no
//   content until the feed removes it: a content read can't remove one.
//   The native sync removed it.
//
// Content is read by ID (drive-delta.ts `driveContent`), through the read
// action's own routes: the drive, for its ID, the item, for its size and
// type, then its download, which Graph answers with a redirect to the
// file's storage that connect's egress follows once without the token.
// Connect's egress binds `{item}` to the IDs asked for; an item Graph says
// is now in another drive, or in none, has no content here, never another
// drive's bytes.
//
// NEEDS A REAL TENANT TO CONFIRM (not documented by Microsoft): that
// OneDrive for Business honours `token=latest` (the delta page documents
// it without naming a kind of drive); that a drive's owner, as
// `GET /me/drive` names them, is the signed-in person's Entra object ID,
// as `GET /me` names it (where it isn't, the sync reads nothing); that a
// change of one file's sharing alone puts it in the feed; that an item's
// permissions are never paged; that group grants and specific-people
// links come as the permission page describes them; and how long Graph
// takes to answer `sharingBatch` permission reads at once.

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
): Promise<FileReaders> => {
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

/** The person's own drive's delta feed: read only where it is theirs. */
const ownFeed = (api: Api): DriveFeed => ({
  delta: deltaRoute,
  path: {},
  headers: { prefer: "hierarchicalsharing", deltaexcludeparent: "true" },
  checksFirst: false,
  open: async () => {
    const { driveId, person } = await ownDrive(api);
    return {
      driveId,
      // The page's one time: whether a permission has expired.
      readersOf: async (ids) =>
        await sharingOfEach(api, { person, now: Date.now() }, ids),
    };
  },
});

/**
 * The content of `ids` (drive-delta.ts `driveContent`), with every request
 * of the call but the two that check the drive is the person's left for
 * it. Exported for connect's test
 * of its deadline alone, which the isolate sets itself and no test can
 * pass.
 */
export const onedriveContent = async (
  { ids, deadline }: { ids: readonly string[]; deadline: number },
  api: Api
): Promise<BrainContent[]> => {
  // Past the deadline, nothing more is sent: not even the drive's read.
  if (ids.length === 0 || Date.now() >= deadline) {
    return [];
  }
  const { driveId } = await ownDrive(api);
  return await driveContent(
    api,
    {
      driveId,
      routes: { item: itemRoute, content: contentRoute },
      path: {},
    },
    { ids, deadline, requests: requestsPerRead - 2 }
  );
};

/** The person's own OneDrive: its files, changes and deletions. */
export const onedriveItems = sync({
  description: "The files of a person's own OneDrive, for the Brain",
  action: fileTools["me.drive.items.content.download"],
  // The drive's own read is the action's (`GET /me/drive`); the person's
  // ID (`GET /me`) takes no scope beyond the sign-in's own. A file's
  // permissions are read under the action's `GET /me/drive/items/{item}`,
  // which the egress lets through for any item of the person's drive.
  routes: [`GET ${meRoute}`, `GET ${deltaRoute}`, `GET ${permissionsRoute}`],
  record: brainItem,
  handler: async ({ api, checkpoint, mode }) =>
    await drivePage(api, ownFeed(api), { checkpoint, mode }),
  content: { read: onedriveContent },
});
