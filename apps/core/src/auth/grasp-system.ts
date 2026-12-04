import { guestRole } from "@grasp-os/shared/roles";
import type { Role } from "@grasp-os/shared/roles";
import type { BetterAuthPlugin, User } from "better-auth";
import { createAuthEndpoint } from "better-auth/api";
import { z } from "zod";

import { isUniqueViolation } from "../db/d1.ts";
import { organizationId } from "./membership-sql.ts";

// Grasp's own Better Auth plugin: the fields a ban needs beside the admin
// plugin's (auth/bans.ts), and the write the system makes that the
// library has no session-less call for: inviting a guest. Its endpoint
// has no path, as the organization plugin's `addMember`: it is no HTTP
// route, only `auth.api`, and its caller has checked who may ask
// (guest-members.ts). Better Auth on D1 never rolls back, so it is safe
// to call again.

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
type BannableUser = User & { banned: boolean };

export const graspSystem = (join: Join) =>
  ({
    id: "grasp-system",
    schema: {
      user: {
        fields: {
          // When a ban began (auth/bans.ts): the removed people's list, a
          // suspension's "since", and the clock's disconnect retry read it.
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
