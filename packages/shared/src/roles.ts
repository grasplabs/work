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

/**
 * What a role may do: Better Auth's own statements, which its organization
 * plugin checks on its routes (the organization, members, invitations,
 * teams), and building Apps, which Grasp checks (`canBuild`).
 */
const statements = { ...defaultStatements, app: ["build"] } as const;
const accessControl = createAccessControl(statements);

/** A role as `accessControl` makes it. */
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
  admin: accessControl.newRole({
    member: ["update", "delete"],
    team: ["create", "update", "delete"],
    app: ["build"],
  }),
  builder: accessControl.newRole({ app: ["build"] }),
  user: accessControl.newRole({}),
  // Someone outside the company: nothing here, as nowhere else (`mayAct`).
  [guestRole]: accessControl.newRole({}),
};

/** `roles` by name, for a role read from a membership row. */
const rolesByName: ReadonlyMap<string, RoleAccess> = new Map(
  Object.entries(roles)
);

/** Whether `role` may do all of `permissions` (`roles`). */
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
