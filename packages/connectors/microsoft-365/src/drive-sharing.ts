import { v } from "@grasp-os/sdk/connector";
import type { Infer } from "@grasp-os/sdk/connector";

import type { DriveReaders } from "./drive-delta.ts";

// Who may open a file of a person's own OneDrive, from its permissions
// (https://learn.microsoft.com/en-us/graph/api/driveitem-list-permissions?view=graph-rest-1.0):
// one rule for both syncs of the drive, the native one (onedrive-sync.ts)
// and the declared one (onedrive-items.ts), which keeps it once the native
// one is deleted. It reads only what Graph answered for one item; how the
// answer is asked for, and what a refusal means, stay each sync's own.
//
// An owner is given the whole list ("For a non-owner caller, only the
// sharing permissions that apply to the caller are returned"), which is
// why only the person's own drive is read for it.

/** One reader, as the Brain's item names one. */
type Reader = NonNullable<DriveReaders>[number];

const Identity = v
  .object({ id: v.string().nullable().optional() })
  .nullable()
  .optional();

/** A sharePointIdentitySet: who a permission is granted to. */
const Grantee = v.object({ user: Identity, group: Identity }).nullable();

/**
 * One permission of an item
 * (https://learn.microsoft.com/en-us/graph/api/resources/permission?view=graph-rest-1.0).
 */
const Permission = v.object({
  grantedToV2: Grantee.optional(),
  grantedToIdentitiesV2: v.array(Grantee).nullable().optional(),
  link: v
    .object({ scope: v.string().nullable().optional() })
    .nullable()
    .optional(),
});

/** An item's permissions, as Graph lists them: paged where it links on. */
export const Permissions = v.object({
  value: v.array(Permission),
  "@odata.nextLink": v.string().nullable().optional(),
});

type Granted = Infer<typeof Grantee> | undefined;

/** One permission, as either sync reads it from Graph's answer. */
type OnePermission = Omit<Infer<typeof Permission>, "grantedToIdentitiesV2"> & {
  grantedToIdentitiesV2?: readonly Granted[] | null;
};

/** An item's permissions, as either sync reads them from Graph's answer. */
interface PermissionList {
  value: readonly OnePermission[];
  "@odata.nextLink"?: string | null;
}

/** A Graph ID as a reader's: Entra object IDs are GUIDs, in lower case. */
const idOf = (identity: { id?: string | null } | null | undefined) => {
  const id = identity?.id?.toLowerCase() ?? "";
  return id === "" ? null : id;
};

/** The readers one grantee stands for: an account, a group, or nobody. */
const granteeReaders = (granted: Granted): Reader[] => {
  const user = idOf(granted?.user);
  if (user !== null) {
    return [{ kind: "account", id: user }];
  }
  const group = idOf(granted?.group);
  // A group's members are core's to know. A SharePoint site user without
  // an Entra user, a site group (an ID unique only in its site) and an app
  // are nobody here.
  return group === null ? [] : [{ kind: "group", id: group }];
};

/**
 * The readers one permission stands for
 * (https://learn.microsoft.com/en-us/graph/api/resources/sharinglink?view=graph-rest-1.0):
 * a link for anyone (`anonymous`) or for the organisation
 * (`organization`), or of a scope not named, is a `link`, which counts for
 * nobody; a link for specific people (`users`) is those people; a link
 * that gives only those who already have access (`existingAccess`) adds
 * nobody. Anything else is who it's granted to, inherited from a folder
 * or not: Graph lists an item's permissions as they apply to it now. An
 * invitation nobody has redeemed is granted to nobody yet.
 */
const permissionReaders = (permission: OnePermission): Reader[] => {
  if (permission.link !== null && permission.link !== undefined) {
    const scope = permission.link.scope ?? null;
    if (scope === "existingAccess") {
      return [];
    }
    if (scope !== "users") {
      return [{ kind: "link" }];
    }
  }
  return [
    permission.grantedToV2,
    ...(permission.grantedToIdentitiesV2 ?? []),
  ].flatMap(granteeReaders);
};

/** Readers, each once, in one order: the same list is the same readers. */
const settled = (readers: readonly Reader[]): Reader[] => {
  const byKey = new Map(
    readers.map((reader) => [JSON.stringify(reader), reader])
  );
  return [...byKey.keys()].toSorted().flatMap((key) => {
    const reader = byKey.get(key);
    return reader === undefined ? [] : [reader];
  });
};

/**
 * Who may open an item of `owner`'s drive (their Entra object ID, in
 * lower case): its owner and every permission's readers; null where Graph
 * pages the list (not documented for an item's permissions), since a list
 * read in part is never guessed.
 */
export const readersOfPermissions = (
  owner: string,
  permissions: PermissionList
): Reader[] | null => {
  const next = permissions["@odata.nextLink"];
  if (next !== undefined && next !== null) {
    return null;
  }
  return settled([
    { kind: "account", id: owner },
    ...permissions.value.flatMap(permissionReaders),
  ]);
};
