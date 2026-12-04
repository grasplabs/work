import { guestRole } from "@grasp-os/shared/roles";
import type { Role } from "@grasp-os/shared/roles";
import type { BetterAuthPlugin, User } from "better-auth";
import { createAuthEndpoint } from "better-auth/api";
import { z } from "zod";

import { isUniqueViolation } from "../db/d1.ts";
import { organizationId } from "./membership-sql.ts";

// Grasp's own Better Auth plugin: the writes the system makes that the
// library has no session-less call for. Each endpoint has no path, as
// the organization plugin's `addMember`: it is no HTTP route, only
// `auth.api`, and its caller has checked who may ask (members.ts,
// directory-suspensions.ts, guest-members.ts). Better Auth on D1 never
// rolls back, so each is safe to call again.
//
// A ban is the admin plugin's (`banned`, `banReason`, `banExpires`): its
// own check refuses every new session of someone banned, before ours
// runs (auth.ts). Its routes need a session of its own global admin role,
// which nobody here holds, so they stay off (routes.ts); banning here
// makes the two writes its `banUser` makes, the ban and the end of every
// session, the ban compared and set in one statement.

/**
 * Why someone is banned (`users.ban_reason`): `removed` by an admin, for
 * good; `directory` by the directory's daily read, while it lists their
 * account turned off, which alone lifts it.
 */
export const banReasons = ["removed", "directory"] as const;
export type BanReason = (typeof banReasons)[number];

/** How `inviteGuest` makes a guest's user, to `validateUserInfo` (auth.ts). */
export const guestSource = "grasp-guest";

/**
 * Makes `userId` a member as `role`: Better Auth's own `addMember`.
 * Answers the id of the membership it made.
 */
export type Join = (
  userId: string,
  role: Role | typeof guestRole
) => Promise<string>;

/** A user as the admin plugin keeps them. */
type BannableUser = User & { banned: boolean; banReason: string | null };

const banSchema = z.object({
  userId: z.string(),
  reason: z.enum(banReasons),
});

export const graspSystem = (join: Join) =>
  ({
    id: "grasp-system",
    schema: {
      user: {
        fields: {
          // When the ban began: the removed people's list, a suspension's
          // "since", and the clock's disconnect retry read it.
          bannedAt: {
            type: "date",
            required: false,
            input: false,
            returned: false,
          },
          // When connect completed disconnecting someone removed
          // (members.ts `retryDisconnects`).
          disconnectedAt: {
            type: "date",
            required: false,
            input: false,
            returned: false,
          },
        },
      },
    },
    endpoints: {
      /**
       * Bans `userId` for `reason` and ends every session they have.
       * A removal bans anyone not removed already, a suspension on the
       * directory's word anyone not banned at all: a removal is never
       * made liftable by the directory. Answers whether this call banned
       * them. Their sessions end either way, so a call whose ban landed
       * though its answer was lost ends them when called again.
       */
      banPerson: createAuthEndpoint(
        { method: "POST", body: banSchema },
        async (context) => {
          const { userId, reason } = context.body;
          const now = new Date();
          const banned = await context.context.adapter.update<BannableUser>({
            model: "user",
            where:
              reason === "removed"
                ? [
                    { field: "id", value: userId },
                    { field: "banned", value: false, connector: "OR" },
                    { field: "banReason", value: "directory", connector: "OR" },
                  ]
                : [
                    { field: "id", value: userId },
                    { field: "banned", value: false },
                  ],
            update: {
              banned: true,
              banReason: reason,
              banExpires: null,
              bannedAt: now,
              disconnectedAt: null,
              updatedAt: now,
            },
          });
          await context.context.internalAdapter.deleteUserSessions(userId);
          return { banned: banned !== null && banned !== undefined };
        }
      ),
      /**
       * Lifts `userId`'s ban, only while it is one for `reason`: the
       * directory lifts its own ban, never an admin's removal that
       * overtook it. Answers whether this call lifted it.
       */
      unbanPerson: createAuthEndpoint(
        { method: "POST", body: banSchema },
        async (context) => {
          const { userId, reason } = context.body;
          const lifted = await context.context.adapter.update<BannableUser>({
            model: "user",
            where: [
              { field: "id", value: userId },
              { field: "banned", value: true },
              { field: "banReason", value: reason },
            ],
            update: {
              banned: false,
              banReason: null,
              banExpires: null,
              bannedAt: null,
              updatedAt: new Date(),
            },
          });
          return { lifted: lifted !== null && lifted !== undefined };
        }
      ),
      /**
       * Makes `email` a guest: their user, unproven until a code signs
       * them in, and their `guest` membership, through the library's own
       * `createUser` and `addMember`. Answers the guest's user id, and
       * whether this call made the membership; no user id when the
       * address is someone else's: anyone who signs in some other way,
       * anyone banned, any member. A user a failed call left without its
       * membership (no account, no membership) is made a guest now.
       */
      inviteGuest: createAuthEndpoint(
        { method: "POST", body: z.object({ email: z.string() }) },
        async (context) => {
          const { adapter, internalAdapter } = context.context;
          const { email } = context.body;
          const held = async () =>
            await adapter.findOne<BannableUser>({
              model: "user",
              where: [{ field: "email", value: email }],
            });
          let user = await held();
          if (user === null) {
            try {
              // No name: a guest is shown by their address while they
              // have one, and a name is kept after an erasure, so it
              // never holds the address.
              await internalAdapter.createUser(
                { email, name: "", emailVerified: false },
                { method: guestSource }
              );
            } catch (error) {
              // Another invitation made them first.
              if (!isUniqueViolation(error)) {
                throw error;
              }
            }
            user = await held();
          }
          if (user === null || user.banned) {
            return { userId: null, made: false };
          }
          const accounts = await adapter.count({
            model: "account",
            where: [{ field: "userId", value: user.id }],
          });
          if (accounts > 0) {
            return { userId: null, made: false };
          }
          const guest = user;
          const membership = async () =>
            await adapter.findOne<{ role: string }>({
              model: "member",
              where: [
                { field: "organizationId", value: organizationId },
                { field: "userId", value: guest.id },
              ],
            });
          const before = await membership();
          if (before !== null) {
            return before.role === guestRole
              ? { userId: guest.id, made: false }
              : { userId: null, made: false };
          }
          try {
            await join(guest.id, guestRole);
          } catch (error) {
            // Another invitation made them a guest first, or a removal
            // landed in between (the database refuses anyone banned).
            const after = await membership();
            if (after?.role !== guestRole) {
              throw error;
            }
            return { userId: guest.id, made: false };
          }
          return { userId: guest.id, made: true };
        }
      ),
    },
  }) satisfies BetterAuthPlugin;
