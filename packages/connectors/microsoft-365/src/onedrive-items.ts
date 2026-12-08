import { ToolError, brainItem, sync, v } from "@grasp-os/sdk/connector";
import type { Api, BrainContent } from "@grasp-os/sdk/connector";

import { driveContent, drivePage, requestsPerRead } from "./drive-delta.ts";
import type { DriveFeed } from "./drive-delta.ts";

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
// goes away, as the native sync has it. Its one reader is the signed-in
// person (`GET /me`), their Entra object ID in lower case, as the native
// sync names the owner, and only once the drive's owner is that same ID:
// core files an item in the person's own store only where its readers
// are exactly the connection's account, so a drive owned by another ID (a
// drive reassigned, an owner that isn't a user's object ID) would file
// the person's files in the shared store, readable by that other ID. Such
// a drive fails the page instead. The people a file is shared with, and
// its sharing links, aren't readers. No permissions are read.
//
// How it reads, and what goes away: the walk of a drive's delta feed
// every declared drive sync shares (drive-delta.ts `drivePage`), each
// page reading the drive first, for its ID and owner, and the person. The feed's requests
// send what the native sync's do: sharing only for the roots of
// permission hierarchies (`Prefer: hierarchicalsharing`), which nothing
// here reads, and no parents of changed items (`deltaExcludeParent`).
//
// Where it differs from the native sync, each on purpose:
// - A file's version is its eTag alone: the native sync's held a digest
//   of its readers too, which here are always the owner.
// - A folder unshared doesn't list the drive again: that was for readers.
//   A listing's changes go on from the latest token taken when it began
//   (`token=latest`), not from a timestamp of Graph's clock.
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
// it without naming a kind of drive); and that a drive's owner, as
// `GET /me/drive` names them, is the signed-in person's Entra object ID,
// as `GET /me` names it (where it isn't, the sync reads nothing).

const meRoute = "/me";
const driveRoute = "/me/drive";
const deltaRoute = "/me/drive/root/delta";
const itemRoute = "/me/drive/items/{item}";
const contentRoute = "/me/drive/items/{item}/content";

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
  const [own, me] = await Promise.all([
    api.get(driveRoute, { query: { $select: "id,owner" }, returns: OwnDrive }),
    api.get(meRoute, { query: { $select: "id" }, returns: Me }),
  ]);
  const person = me.id.toLowerCase();
  if (own.owner?.user?.id?.toLowerCase() !== person) {
    throw new ToolError("This drive isn't the signed-in person's own", {
      code: "failed",
    });
  }
  return { driveId: own.id, person };
};

/** The person's own drive's delta feed, read by the person alone. */
const ownFeed = (api: Api): DriveFeed => ({
  delta: deltaRoute,
  path: {},
  headers: { prefer: "hierarchicalsharing", deltaexcludeparent: "true" },
  open: async () => {
    const { driveId, person } = await ownDrive(api);
    return { driveId, readers: [{ kind: "account", id: person }] };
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
  action: "me.drive.items.content.download",
  // The drive's own read is the action's (`GET /me/drive`); the person's
  // ID (`GET /me`) takes no scope beyond the sign-in's own.
  routes: [`GET ${meRoute}`, `GET ${deltaRoute}`],
  record: brainItem,
  read: async ({ checkpoint, mode }, api) =>
    await drivePage(api, ownFeed(api), { checkpoint, mode }),
  content: { read: onedriveContent },
});
