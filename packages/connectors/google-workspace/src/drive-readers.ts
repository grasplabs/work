import { v } from "@grasp-os/sdk/connector";

// Who may open a file of a person's own My Drive, as its permissions and
// the folders above it say (own-drive-items.ts): the rule the native sync
// of the person's own Drive gave each file, kept as it gave it.
//
// Readers come from the file's own `permissions`, which Google fills for
// anyone who can share it, as an owner can: a user or a group by address;
// a domain as the tenant only when its people can find the file in their
// own search (`allowFileDiscovery`), else as a link, like "anyone with the
// link": a link counts for nobody. A deleted permission names nobody.
//
// A folder above the file with limited access
// (https://developers.google.com/workspace/drive/api/guides/limited-expansive-access)
// keeps out everyone it would only inherit: "Only users you directly add
// to the folder's permissions can open it and access its content", and
// "The `owner` role in My Drive ... can always access folders with
// limited access". So the folders above a file are read up to the
// person's My Drive root (`chainOf`), and under one with limited access
// only the owner and a permission added on the file itself count
// (`readersUnder`). Google names where an inherited permission comes
// from only in shared drives (`inheritedFrom`, "only populated for items
// in shared drives"), so in My Drive no inherited one counts there.

/** A permission's fields that say who it lets open a file. */
export const permissionFields =
  "type,emailAddress,domain,allowFileDiscovery,deleted,role,permissionDetails(inherited)";

/**
 * A permission of a file, as far as it says who may open it.
 * https://developers.google.com/workspace/drive/api/reference/rest/v3/permissions
 */
export const Permission = v.object({
  type: v.string(),
  emailAddress: v.string().nullable().optional(),
  domain: v.string().nullable().optional(),
  allowFileDiscovery: v.boolean().nullable().optional(),
  deleted: v.boolean().nullable().optional(),
  role: v.string().nullable().optional(),
  /** "Whether this permission is inherited. This field is always populated." */
  permissionDetails: v
    .array(v.object({ inherited: v.boolean().nullable().optional() }))
    .nullable()
    .optional(),
});

/** A permission as the sync reads it. */
export interface PermissionEntry {
  readonly type: string;
  readonly emailAddress?: string | null | undefined;
  readonly domain?: string | null | undefined;
  readonly allowFileDiscovery?: boolean | null | undefined;
  readonly deleted?: boolean | null | undefined;
  readonly role?: string | null | undefined;
  readonly permissionDetails?:
    | readonly { readonly inherited?: boolean | null | undefined }[]
    | null
    | undefined;
}

/** Who may open a file: an account, a group, a tenant, or a link (nobody). */
export type Reader =
  | { kind: "account"; id: string }
  | { kind: "group"; id: string }
  | { kind: "tenant"; id: string }
  | { kind: "link" };

/**
 * Who `permissions` let open a file, in their order: a user or a group by
 * address; a domain as the tenant only when its people can find the file
 * in their own search, else as a link, like "anyone with the link".
 */
export const readersOfPermissions = (
  permissions: readonly PermissionEntry[]
): Reader[] =>
  permissions.flatMap((permission): Reader[] => {
    if (permission.deleted === true) {
      return [];
    }
    const address = permission.emailAddress?.toLowerCase() ?? "";
    const domain = permission.domain?.toLowerCase() ?? "";
    if (permission.type === "user" && address !== "") {
      return [{ kind: "account", id: address }];
    }
    if (permission.type === "group" && address !== "") {
      return [{ kind: "group", id: address }];
    }
    // The domain finds it in its own search only when Google says so.
    if (
      permission.type === "domain" &&
      domain !== "" &&
      permission.allowFileDiscovery === true
    ) {
      return [{ kind: "tenant", id: domain }];
    }
    if (permission.type === "domain" || permission.type === "anyone") {
      return [{ kind: "link" }];
    }
    return [];
  });

/**
 * Whether a permission counts whatever the folders above the file: the
 * owner's, or one added on the file itself (`inherited` false). Any other
 * may come from a folder, and counts only under none with limited access.
 */
export const isOwnPermission = ({
  role,
  permissionDetails,
}: PermissionEntry): boolean =>
  role === "owner" ||
  (permissionDetails ?? []).some(({ inherited }) => inherited === false);

/** A folder above a file, its own folder first, and whether its access is limited. */
export interface ChainFolder {
  id: string;
  limited: boolean;
}

/**
 * Who `permissions` let open a file in the folders `chain` (its own
 * first): under none with limited access, everyone they name; under one,
 * only the owner and a permission added on the file itself.
 */
export const readersUnder = (
  permissions: readonly PermissionEntry[],
  chain: readonly ChainFolder[]
): Reader[] =>
  readersOfPermissions(
    chain.some(({ limited }) => limited)
      ? permissions.filter(isOwnPermission)
      : permissions
  );

/**
 * A folder as a chain is walked: whether its access is limited
 * (`inheritedPermissionsDisabled`) and its own folder; null where it
 * can't be read.
 */
export type Folder = {
  id: string;
  limited: boolean;
  parent: string | null;
} | null;

/**
 * The one folder `parents` names: null where they name none, more than
 * one, or one with no ID. Drive says "A file can only have one parent
 * folder", but a file from before that rule may still name several; under
 * more than one, no one chain says what it inherits, so it has no readers
 * rather than those of whichever folder Drive named first. An empty ID is
 * no folder: never the root, which a root Drive named as "" would match.
 */
export const soleParent = (
  parents: readonly string[] | null | undefined
): string | null => {
  const [only] = parents?.length === 1 ? parents : [];
  return only === undefined || only === "" ? null : only;
};

/**
 * The alias of the person's My Drive root: "The alias `root` can be used
 * to refer to the root folder anywhere a file ID is provided"
 * (https://developers.google.com/workspace/drive/api/guides/folder).
 */
export const rootAlias = "root";

/**
 * The folders above a file whose own folder is `first`, up to the
 * person's My Drive root (`root`, never part of the chain), each with
 * whether its access is limited, as `folderOf` reads each: null when the
 * chain doesn't reach that root, whether a folder can't be read, a folder
 * has nothing above it short of the root, the chain comes back on itself,
 * or the file names no folder; "late" when `folderOf` had no room left.
 */
export const chainOf = async (
  first: string | null,
  root: string,
  folderOf: (id: string) => Promise<Folder | "late">
): Promise<ChainFolder[] | null | "late"> => {
  const chain: ChainFolder[] = [];
  const seen = new Set<string>();
  let next = first;
  while (next !== root) {
    if (next === null || seen.has(next)) {
      return null;
    }
    seen.add(next);
    // oxlint-disable-next-line no-await-in-loop -- up the chain, one folder at a time
    const folder = await folderOf(next);
    if (folder === null || folder === "late") {
      return folder;
    }
    chain.push({ id: next, limited: folder.limited });
    next = folder.parent;
  }
  return chain;
};
