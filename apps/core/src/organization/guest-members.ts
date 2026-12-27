import { actorOf, auditEventSchema } from "@grasp-os/shared/audit";
import { sha256Hex } from "@grasp-os/shared/encoding";
import type { CodedError } from "@grasp-os/shared/errors";
import { log } from "@grasp-os/shared/log";
import { memberErrors } from "@grasp-os/shared/members";
import type { Guest } from "@grasp-os/shared/members";
import { canBuild, guestRole, roleErrors } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { and, asc, eq, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { keepEvent, uuidFromHash } from "../audit/outbox.ts";
import { systemAuth } from "../auth/auth.ts";
import { signInConfig } from "../auth/config.ts";
import { emailHashOf, erasedAddress } from "../auth/erased-people.ts";
import {
  activeMember,
  guestNow,
  notBanned,
  openInvitationAt,
  organizationId,
  removedUser,
} from "../auth/membership-sql.ts";
import {
  invitations,
  members,
  personErasures,
  users,
} from "../db/core/schema.ts";
import { mailSends } from "../platform/mail.ts";

// Guests (roles.ts `guestRole`, GRA-2235): someone outside the company an
// admin or a builder invites by address, who signs in with a code mailed
// to them (auth/guest-codes.ts) and reaches nothing of the company
// (identity.ts, membership-sql.ts `mayAct`). Inviting makes their Better
// Auth user and a `guest` membership at once, through the library's own
// `createUser` and `addMember` (auth/grasp-system.ts `inviteGuest`): no
// invitation row, and no user made at sign-in. What stops each way it
// could be misused (the threat model is on the issue):
//
// - Taking a colleague's address, to lock them out of their own sign-in
//   (account linking is off, so their SSO would find someone else's user)
//   or to sign in as them: refused for any address a user holds already
//   (a member, suspended, removed, someone signed in for an interview,
//   Grasp staff who signed in), an erased person's, one an open member
//   invitation names, a configured admin's, and any at the company's own
//   sign-in domains or Grasp staff's. The address is unique to one user,
//   so two invitations at once make one; anyone banned is never made a
//   member again (migration 0322).
// - Someone who may not build inviting: admins and builders who may act
//   alone, checked as the invitation is asked for, as the library's own
//   permission checks are.
// - Unseen: inviting is audited as the inviter, by the guest's user ID.
//
// A guest stays a guest: no role change makes one a member (members.ts).
// An admin removes a guest as any member: a ban, which ends their
// sessions.

const guestEmailSchema = z.email().max(254).toLowerCase();

/** That someone holds `email` as their user's address, as SQL. */
const isUserEmail = (email: string): SQL => sql`EXISTS (
  SELECT 1 FROM ${users} WHERE lower(${users.email}) = ${email}
)`;

/** That an admin removed whoever held `email`, as SQL. */
const isRemovedEmail = (email: string): SQL => sql`EXISTS (
  SELECT 1 FROM ${users}
  WHERE lower(${users.email}) = ${email} AND ${removedUser}
)`;

/** Logs a refusal, IDs only, and hands back the error to throw. */
const refusal = (by: Identity, error: CodedError): CodedError => {
  log.warn("guest.refused", { actor: by.userId, reason: error.code });
  return error;
};

/** Whether `email` is the company's or Grasp's own, by its config. */
const companyOrStaffAddress = (env: Env, email: string): boolean => {
  const config = signInConfig(env);
  const domain = email.slice(email.lastIndexOf("@") + 1);
  return (
    config === undefined ||
    config.domains.includes(domain) ||
    config.staff?.hostedDomain === domain ||
    config.admins.includes(email)
  );
};

/** The guest who holds `email` now, if one does. */
const guestHolding = async (
  env: Env,
  email: string
): Promise<string | undefined> => {
  const [guest] = await drizzle(env.DB)
    .select({ userId: users.id })
    .from(users)
    .where(and(eq(users.email, email), guestNow(users.id)));
  return guest?.userId;
};

/** Why inviting `email` as a guest made nobody, read after the fact. */
const inviteRefusal = async (
  env: Env,
  email: string,
  erased: SQL
): Promise<CodedError> => {
  const row = await drizzle(env.DB).get<{
    user: number;
    removed: number;
    erased: number;
  }>(
    sql`SELECT ${isUserEmail(email)} AS user, ${isRemovedEmail(email)} AS removed, ${erased} AS erased`
  );
  if (row.removed === 1 || row.erased === 1) {
    return memberErrors.create("member.invite_removed");
  }
  return row.user === 1
    ? memberErrors.create("member.guest_refused")
    : roleErrors.create("role.forbidden");
};

/**
 * Records that `by` invited the guest `userId` (`member.guest_invited`),
 * as of when their user was made. The event is the same however often a
 * call of `by`'s keeps it: its ID comes from the guest and the inviter,
 * its time from the database, and the outbox and the log keep an ID once.
 * So the call whose membership landed though D1's answer was lost records
 * it as any other does, and a retry of it records nothing more.
 */
const keepInvited = async (
  env: Env,
  by: Identity,
  userId: string
): Promise<void> => {
  const db = drizzle(env.DB);
  const [user] = await db
    .select({ createdAt: users.createdAt })
    .from(users)
    .where(eq(users.id, userId));
  if (user === undefined) {
    return;
  }
  const action = "member.guest_invited";
  await keepEvent(
    env,
    db,
    auditEventSchema.parse({
      actor: actorOf(by),
      action,
      target: { type: "user", id: userId },
      id: uuidFromHash(await sha256Hex(`${action}:${userId}:${by.userId}`)),
      at: user.createdAt.toISOString(),
      source: "core",
    })
  );
};

/**
 * Invites `email` as a guest: makes their user and their `guest`
 * membership (`graspSystem.inviteGuest`), audited (`keepInvited`), while
 * nobody else holds the address and the inviter may build. Answers the
 * guest's user ID; for an address that is a guest's already, that guest's,
 * with nothing changed or recorded.
 */
export const inviteGuest = async (
  env: Env,
  by: Identity,
  email: unknown
): Promise<{ userId: string }> => {
  if (!canBuild(by.role)) {
    throw refusal(by, roleErrors.create("role.forbidden"));
  }
  // A guest signs in with a mailed code alone: none can sign in where the
  // deployment sends no mail.
  if (!mailSends(env)) {
    throw refusal(by, memberErrors.create("member.guest_no_mail"));
  }
  const address = guestEmailSchema.safeParse(
    typeof email === "string" ? email.trim() : email
  );
  if (!address.success) {
    throw refusal(by, memberErrors.create("member.guest_email"));
  }
  if (companyOrStaffAddress(env, address.data)) {
    throw refusal(by, memberErrors.create("member.guest_refused"));
  }
  const already = await guestHolding(env, address.data);
  if (already !== undefined) {
    return { userId: already };
  }
  const db = drizzle(env.DB);
  // Someone erased: their address is gone from `users`, kept only as a
  // keyed hash (organization/erasure/person-erasure.ts), made with a key only
  // the Worker holds, so neither the library's insert nor a trigger can check
  // it: checked here, just before. Until an erasure frees the address it is
  // still the removed person's user's, which the address's uniqueness keeps;
  // only an erasure both asked for and run in between could slip past.
  const erased = sql`EXISTS (
    SELECT 1 FROM ${personErasures}
    WHERE ${erasedAddress(await emailHashOf(env, address.data))}
  )`;
  const now = Date.now();
  const open = await db.get<{ open: number }>(
    sql`SELECT NOT ${erased}
      AND NOT EXISTS (
        SELECT 1 FROM ${invitations}
        WHERE ${invitations.email} = ${address.data}
          AND ${openInvitationAt(env, now)}
      )
      AND ${activeMember(env, by.userId, ["admin", "builder"])} AS open`
  );
  if (open.open !== 1) {
    throw refusal(by, await inviteRefusal(env, address.data, erased));
  }
  const auth = await systemAuth(env);
  const { userId } = await auth.api.inviteGuest({
    body: { email: address.data },
  });
  if (userId === null) {
    throw refusal(by, await inviteRefusal(env, address.data, erased));
  }
  await keepInvited(env, by, userId);
  return { userId };
};

/** The organization's guests, by address. For admins. */
export const guestsOf = async (env: Env): Promise<Guest[]> => {
  const rows = await drizzle(env.DB)
    .select({
      userId: members.userId,
      email: users.email,
      invitedAt: members.createdAt,
    })
    .from(members)
    .innerJoin(users, eq(users.id, members.userId))
    .where(
      and(
        eq(members.organizationId, organizationId),
        eq(members.role, guestRole),
        notBanned(members.userId)
      )
    )
    .orderBy(asc(users.email));
  return rows.map(({ invitedAt, ...guest }) => ({
    ...guest,
    invitedAt: invitedAt.toISOString(),
  }));
};
