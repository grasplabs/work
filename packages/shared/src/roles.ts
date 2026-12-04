import { createAccessControl } from "better-auth/plugins/access";
import type {
  Role as AccessRole,
  Statements,
} from "better-auth/plugins/access";
import { defaultStatements } from "better-auth/plugins/organization/access";
import { z } from "zod";

import { defineErrorFamily } from "./errors.ts";

/** Roles a member of the company has inside a deployment (from Better Auth). */
export const roleSchema = z.enum(["admin", "builder", "user"]);
export type Role = z.infer<typeof roleSchema>;

/**
 * The membership role of a guest: someone outside the company with an
 * account of the deployment, who reaches nothing of the platform. Not one
 * of `roleSchema`'s on purpose: a guest is never a member, so every check
 * that reads a membership's role as a member's finds none for them.
 */
export const guestRole = "guest";

// Roles and what each may do, as Better Auth's organization plugin defines
// them (its "Custom Permissions": https://www.better-auth.com/docs/plugins/organization):
// one access control over its own statements and Grasp's, the roles made
// of it, passed to the plugin (core's auth.ts) and, once the web has
// Better Auth's client, to its client plugin.

/**
 * What a role may be allowed: Better Auth's own statements, which its
 * organization plugin checks on its routes (the organization, members,
 * invitations, teams), and building Apps, which Grasp checks (`canBuild`).
 */
const statements = { ...defaultStatements, app: ["build"] } as const;

/** The access control the roles are made of. */
export const ac = createAccessControl(statements);

/** A role as `ac` makes it. */
type RoleAccess = AccessRole<Statements, typeof statements>;

/**
 * Each role and what it may do, the one place that says so: Better Auth's
 * organization plugin checks its routes against these (auth.ts), and
 * Grasp's own checks ask them too (`isAdmin`, `canBuild`). Admins manage
 * members and teams (the plugin asks for `member: update` and
 * `member: delete` to put someone on a team or take them off) and build;
 * builders build; users and guests do neither. A role not named here, such
 * as one a membership row holds by mistake, may do nothing.
 */
export const roles: Record<Role | typeof guestRole, RoleAccess> = {
  admin: ac.newRole({
    member: ["update", "delete"],
    team: ["create", "update", "delete"],
    app: ["build"],
  }),
  builder: ac.newRole({ app: ["build"] }),
  user: ac.newRole({}),
  // Someone outside the company: nothing here, as nowhere else (`mayAct`).
  [guestRole]: ac.newRole({}),
};

/** `roles` by name, for a role read from a membership row. */
const rolesByName: ReadonlyMap<string, RoleAccess> = new Map(
  Object.entries(roles)
);

/**
 * Whether `role` may do all of `permissions`: the role's own `authorize`,
 * the check Better Auth's `hasPermission` makes for each of a member's
 * roles, asked of a role core already read (identity.ts) rather than of a
 * session, so no request goes back to the database for it.
 */
const allows = (
  role: string,
  permissions: Parameters<RoleAccess["authorize"]>[0]
): boolean => rolesByName.get(role)?.authorize(permissions).success === true;

/** Admins: manage members, teams and permissions. */
export const isAdmin = (role: string): boolean =>
  allows(role, { member: ["update"] });

/** Admins and builders: build Apps and ask for the permissions they need. */
export const canBuild = (role: string): boolean =>
  allows(role, { app: ["build"] });

/** Why a call was refused for the caller's role. */
export const roleErrors = defineErrorFamily({
  "role.forbidden": "You don't have permission to do this.",
});

/** Refuses anyone but an admin, with `role.forbidden`. */
export const requireAdmin = ({ role }: { role: string }): void => {
  if (!isAdmin(role)) {
    throw roleErrors.create("role.forbidden");
  }
};

/** Refuses anyone who isn't an admin or a builder, with `role.forbidden`. */
export const requireBuilder = ({ role }: { role: string }): void => {
  if (!canBuild(role)) {
    throw roleErrors.create("role.forbidden");
  }
};
