import { actorOf, createAuditEvent } from "@grasp-os/shared/audit";
import type { SignInConfig } from "@grasp-os/shared/deployment-config";
import { errorFields, log } from "@grasp-os/shared/log";
import { roleSchema } from "@grasp-os/shared/roles";
import type { Role } from "@grasp-os/shared/roles";
import { and, desc, eq, ne, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";

import {
  auditedBatch,
  outboxedEventWhere,
  outboxedIfChanged,
  outboxedWhere,
  storedEvent,
} from "../audit/outbox.ts";
import { accounts, invitations, members, users } from "../db/core/schema.ts";
import { isBannedRefusal, retriedBatch } from "../db/d1.ts";
import { directoryProviderId, providerIds, signInConfig } from "./config.ts";
import { isErasedEmail, isErasedSubject, subjectsOf } from "./erased-people.ts";
import type { Join } from "./grasp-system.ts";
import {
  currentMembership,
  mayAct,
  mayNotAct,
  openInvitationAt,
  organizationId,
} from "./membership-sql.ts";

// Who becomes a member of the organization as they sign in, and as what:
// a new member (`ensureMember`), and one the directory made before they
// ever signed in (`adoptDirectoryMember`). auth.ts asks the gate before
// and after; `ensureMember` itself keeps out anyone erased, banned or
// removed.

/**
 * Makes a configured admin (deployment config, from Grasp's admin) an admin
 * when the organization has none, so a deployment can always be recovered
 * by signing in. Once it has one it always keeps one (the database's rule,
 * migration 0322), so this is for an organization whose people joined
 * before any admin did, and whose config then named one of them: the
 * configured admin is a member already, whom joining no longer makes an
 * admin. Never someone removed. The change and its audit event are one
 * batch: both are kept, or neither.
 */
const restoreAdmin = async (env: Env, userId: string): Promise<void> => {
  const db = drizzle(env.DB);
  const [membership] = await db
    .select({ id: members.id })
    .from(members)
    .where(currentMembership(userId));
  if (!membership) {
    return;
  }
  await auditedBatch(env, db, [
    db
      .update(members)
      .set({ role: "admin" })
      .where(
        and(
          eq(members.id, membership.id),
          mayAct(userId),
          sql`NOT EXISTS (
            SELECT 1 FROM ${members}
            WHERE ${members.organizationId} = ${organizationId}
              AND ${members.role} = 'admin'
              AND ${mayAct(members.userId)}
          )`
        )
      ),
    outboxedIfChanged(db, {
      actor: { type: "system" },
      action: "member.role.updated",
      target: { type: "member", id: membership.id },
      detail: { userId, role: "admin", reason: "no_admin_left" },
    }),
  ]);
};

/** That invitation `id` is open at `now`, as SQL on its own. */
const isOpenInvitation = (
  env: Pick<Env, "SIGN_IN">,
  id: string,
  now: number
): SQL => sql`EXISTS (
  SELECT 1 FROM ${invitations}
  WHERE ${invitations.id} = ${id} AND ${openInvitationAt(env, now)}
)`;

/** The open invitation of `email`, if any: the newest. */
export const openInvitation = async (
  env: Env,
  email: string,
  now: number
): Promise<{ id: string; role: string } | undefined> => {
  const [invitation] = await drizzle(env.DB)
    .select({ id: invitations.id, role: invitations.role })
    .from(invitations)
    .where(and(eq(invitations.email, email), openInvitationAt(env, now)))
    .orderBy(desc(invitations.createdAt))
    .limit(1);
  const role = roleSchema.safeParse(invitation?.role);
  return invitation && role.success
    ? { id: invitation.id, role: role.data }
    : undefined;
};

/**
 * What joining gives someone signing in with `email` at `now`: admin for
 * a configured admin; otherwise the role of their open invitation, only
 * while it is still open as the statement that gives it runs (`takenUp`,
 * `joinedAs`), or `user`. `taken` is the role the invitation is taken up with;
 * `configuredAdmin` whether they are one.
 * The one rule for a new member (`ensureMember`) and for a member the
 * directory made before they signed in (`adoptDirectoryMember`).
 */
const joiningOf = async (
  env: Env,
  admins: readonly string[],
  email: string | undefined,
  now: number
): Promise<{
  invitation: { id: string; taken: string } | undefined;
  configuredAdmin: boolean;
}> => {
  const configuredAdmin = email !== undefined && admins.includes(email);
  const invitation =
    email === undefined ? undefined : await openInvitation(env, email, now);
  return {
    configuredAdmin,
    invitation:
      invitation === undefined
        ? undefined
        : {
            id: invitation.id,
            taken: configuredAdmin ? "admin" : invitation.role,
          },
  };
};

/**
 * The statements that take up `invitation` for `userId`, as they join, and
 * record it, only where `joined` holds as they run and the invitation is
 * still open then: taken up once, by the join that gave its role. `taken`
 * is whether they did, as SQL for the batch's later statements.
 */
const takingUp = (
  env: Pick<Env, "SIGN_IN">,
  db: DrizzleD1Database,
  invitation: { id: string; taken: string },
  userId: string,
  now: number,
  joined: SQL
): { statements: [BatchItem<"sqlite">, BatchItem<"sqlite">]; taken: SQL } => {
  const accepted = createAuditEvent(
    {
      actor: actorOf({ userId, staff: false }),
      action: "member.invitation.accepted",
      target: { type: "invitation", id: invitation.id },
      detail: { userId, role: invitation.taken },
    },
    "core"
  );
  return {
    statements: [
      db
        .update(invitations)
        .set({ status: "accepted" })
        .where(
          and(
            eq(invitations.id, invitation.id),
            openInvitationAt(env, now),
            joined
          )
        ),
      outboxedEventWhere(db, accepted, sql`changes() > 0`),
    ],
    taken: storedEvent(accepted.id),
  };
};

/**
 * The statements that make a member the directory made before they signed
 * in join, at their first sign-in (`adoptDirectoryMember`), in its batch
 * after `moved` (the account moved to them there).
 */
const joinedAs = (
  env: Pick<Env, "SIGN_IN">,
  db: DrizzleD1Database,
  joining: Awaited<ReturnType<typeof joiningOf>>,
  memberId: string,
  membershipId: string | undefined,
  moved: SQL,
  now: number
): BatchItem<"sqlite">[] => {
  // Their first sign-in is their join, decided in the batch once the
  // account moved, and only while they may act (someone suspended, whose
  // sign-in `ensureMember` refuses after this, hasn't joined). Their
  // invitation first: taken up while they have the role the directory
  // made them with or the one it gives, never over one an admin gave them
  // since. Then the role, raised only from that one, so nothing is ever
  // lowered: the invitation's where it was taken up, a configured admin's,
  // or none. A configured admin's raise is recorded by the take-up's event
  // where there was one, else by its own: whichever the batch did.
  const joins = sql`${moved} AND ${mayAct(memberId)}`;
  const memberWith = (held: SQL) => sql`EXISTS (
    SELECT 1 FROM ${members}
    WHERE ${members.organizationId} = ${organizationId}
      AND ${members.userId} = ${memberId}
      AND ${members.role} IN ${held}
  )`;
  const invited =
    joining.invitation === undefined
      ? undefined
      : takingUp(
          env,
          db,
          joining.invitation,
          memberId,
          now,
          sql`${joins} AND ${memberWith(sql`(${joining.invitation.taken}, 'user')`)}`
        );
  const taken = invited?.taken ?? sql`0`;
  const raisedTo = joining.configuredAdmin
    ? sql`'admin'`
    : sql`CASE WHEN ${taken} THEN ${joining.invitation?.taken ?? "user"} ELSE 'user' END`;
  return [
    ...(invited?.statements ?? []),
    ...(joining.configuredAdmin && membershipId !== undefined
      ? [
          outboxedWhere(
            db,
            {
              actor: { type: "system" },
              action: "member.role.updated",
              target: { type: "member", id: membershipId },
              detail: { userId: memberId, role: "admin", reason: "joined" },
            },
            sql`${joins} AND ${memberWith(sql`('user')`)} AND NOT ${taken}`
          ),
        ]
      : []),
    db
      .update(members)
      .set({ role: raisedTo })
      .where(
        and(
          eq(members.organizationId, organizationId),
          eq(members.userId, memberId),
          eq(members.role, "user"),
          joins
        )
      ),
  ];
};

/**
 * The statements that take up `invitation` for `userId` in the sign-in
 * whose join made their membership `membershipId` as `joinedWith`: first
 * the raise to its role, only while the membership still has the role the
 * join gave it and the invitation is still open; then the take-up, only
 * once the membership has the invited role. Each compares and sets in the
 * batch, so a change an admin made since (a demotion among them) is never
 * undone, and once the invitation is taken up running them again (a retry
 * of a batch that landed though its answer was lost) does nothing. A
 * configured admin joined as admin already: their invitation is only
 * taken up.
 */
const takenUp = (
  env: Pick<Env, "SIGN_IN">,
  db: DrizzleD1Database,
  invitation: { id: string; taken: string },
  userId: string,
  membershipId: string,
  joinedWith: Role,
  now: number
): BatchItem<"sqlite">[] => {
  const asJoined = sql`${members.id} = ${membershipId} AND ${members.role} = ${joinedWith}`;
  const asInvited = sql`${members.id} = ${membershipId} AND ${members.role} = ${invitation.taken}`;
  const { statements } = takingUp(
    env,
    db,
    invitation,
    userId,
    now,
    sql`EXISTS (SELECT 1 FROM ${members} WHERE ${asInvited}) AND ${mayAct(userId)}`
  );
  return invitation.taken === joinedWith
    ? statements
    : [
        db
          .update(members)
          .set({ role: invitation.taken })
          .where(
            sql`${asJoined} AND ${mayAct(userId)} AND ${isOpenInvitation(env, invitation.id, now)}`
          ),
        ...statements,
      ];
};

/** The id of `userId`'s membership of the organization, if they have one. */
const membershipIdOf = async (
  env: Env,
  userId: string
): Promise<string | undefined> => {
  const [membership] = await drizzle(env.DB)
    .select({ id: members.id })
    .from(members)
    .where(
      and(
        eq(members.organizationId, organizationId),
        eq(members.userId, userId)
      )
    );
  return membership?.id;
};

/**
 * Makes someone signing in from the client's IdP a member of the
 * deployment's organization (seeded by migration 0318), through Better
 * Auth's `addMember` (`join`), unless they are banned. Runs on every
 * sign-in, so a membership whose creation failed is created next time; an
 * existing one, and its role, is kept, except that a configured admin is
 * made admin when nobody is one (`restoreAdmin`).
 *
 * A configured admin joins as admin, anyone else as a user. Someone with
 * an open invitation (`organization/members.ts`) takes it up in one batch after
 * the join (`takenUp`), and only the sign-in whose join made the membership
 * does, for that membership and while it has the role the join gave it: a
 * role an admin gave them since, in between or later, is never undone. The invited role is given only while the
 * invitation is still open as the batch runs, so one withdrawn, lapsed or
 * orphaned since it was read gives nothing, and it is taken up, audited,
 * once. On D1 nothing of Better Auth's rolls back: should that batch fail
 * after the join, they stay a user and the invitation stays open, for an
 * admin to give the role by hand.
 *
 * The plugin reads, then writes: two first sign-ins of one person at once
 * both ask, and the second write meets the unique membership
 * (`members_organization_user_idx`); that sign-in goes on as the member
 * the first made. Someone banned is not joined: the admin plugin refuses
 * their session before this runs, and a ban that lands after its check,
 * or the member the directory made that a first Microsoft sign-in takes
 * over (`adoptDirectoryMember`) banned already, is refused by the
 * database as the membership is written (migration 0322), whoever writes
 * it.
 */
export const ensureMember = async (
  env: Env,
  config: SignInConfig,
  userId: string,
  join: Join
): Promise<boolean> => {
  const db = drizzle(env.DB);
  const [user] = await db
    .select({ email: users.email })
    .from(users)
    .where(eq(users.id, userId));
  // Config emails are lowercased when parsed; Better Auth lowercases the IdP's.
  const email = user?.email.toLowerCase();
  // Someone an admin removed and then erased signs in again under the email
  // that was theirs: a new user to Better Auth, but kept out all the same
  // (organization/erasure/person-erasure.ts).
  if (email !== undefined && (await isErasedEmail(env, email))) {
    return false;
  }
  // And under an identity that was theirs, whatever address it brings now:
  // the subject their IdP verified, or the Entra object id their ID token
  // names, which the directory knew them by before they ever signed in.
  const held = await db
    .select({
      providerId: accounts.providerId,
      accountId: accounts.accountId,
      oid: accounts.oid,
    })
    .from(accounts)
    .where(eq(accounts.userId, userId));
  if (
    await isErasedSubject(
      env,
      held.flatMap((account) => subjectsOf(account, directoryProviderId))
    )
  ) {
    return false;
  }
  const now = Date.now();
  const joining = await joiningOf(env, config.admins, email, now);
  const joinedWith: Role = joining.configuredAdmin ? "admin" : "user";
  let joined: string | undefined;
  if ((await membershipIdOf(env, userId)) === undefined) {
    try {
      joined = await join(userId, joinedWith);
    } catch (error) {
      // Banned: refused as anyone banned is.
      if (isBannedRefusal(error)) {
        return false;
      }
      // Another sign-in of theirs made them a member first.
      if ((await membershipIdOf(env, userId)) === undefined) {
        throw error;
      }
    }
  }
  if (joining.invitation !== undefined && joined !== undefined) {
    const [first, ...rest] = takenUp(
      env,
      db,
      joining.invitation,
      userId,
      joined,
      joinedWith,
      now
    );
    // Safe to run again: the take-up holds only while the invitation is
    // open. Should it still fail, they stay a user, its admin told by the
    // log which invitation is left open.
    if (first !== undefined) {
      try {
        await retriedBatch(
          async () => await auditedBatch(env, db, [first, ...rest])
        );
      } catch (error) {
        log.error("member.invitation_not_taken_up", {
          userId,
          membershipId: joined,
          invitationId: joining.invitation.id,
          ...errorFields(error),
        });
      }
    }
  }
  if (joining.configuredAdmin) {
    await restoreAdmin(env, userId);
  }
  return !(await mayNotAct(env, userId));
};

/**
 * Folds the user Better Auth just made for a first Microsoft sign-in into
 * the member the directory made for the same Entra object id, the one
 * their sign-in's verified ID token names: their account moves to that
 * member, who takes their name and address, and the new user goes.
 * Answers the user id the session is for: the directory's member, or
 * `userId` when there is none, or `userId` isn't new.
 *
 * What else belongs to the new user (`moving`, from one user to another:
 * an interview of theirs) moves first, before the new user goes, so a
 * failure to move leaves it and the user as they were, adopted at the next
 * sign-in; moving again is harmless. Moved back whenever the member wasn't
 * adopted after all, the batch's failure among it: the batch is one
 * transaction, so whose the account is says whether it landed.
 */
export const adoptDirectoryMember = async (
  env: Env,
  userId: string,
  moving: (from: string, to: string) => Promise<void>,
  now = new Date()
): Promise<string> => {
  const db = drizzle(env.DB);
  const own = await db
    .select({
      id: accounts.id,
      providerId: accounts.providerId,
      oid: accounts.oid,
    })
    .from(accounts)
    .where(eq(accounts.userId, userId));
  const [signedIn] = own;
  // Only a user made just now by an Entra sign-in: that one account, and
  // no membership yet.
  if (
    own.length !== 1 ||
    signedIn === undefined ||
    signedIn.providerId !== providerIds.entra ||
    signedIn.oid === null
  ) {
    return userId;
  }
  // The object ID compared lower case, as the directory's daily read
  // keeps it (directory/people.ts), by `accounts_provider_oid_lower_idx`:
  // however Entra cases it in the token, it is the same person.
  const [held] = await db
    .select({ userId: accounts.userId })
    .from(accounts)
    .where(
      and(
        eq(accounts.providerId, directoryProviderId),
        sql`lower(${accounts.oid}) = lower(${signedIn.oid})`,
        ne(accounts.userId, userId)
      )
    );
  const [fresh] = await db
    .select({
      name: users.name,
      email: users.email,
      emailVerified: users.emailVerified,
    })
    .from(users)
    .where(eq(users.id, userId));
  if (held === undefined || fresh === undefined) {
    return userId;
  }
  const memberId = held.userId;
  // Their first sign-in is when they join: it gives them what a join gives
  // a new member (`joiningOf`), by the address it brings, as `ensureMember`
  // would have, had the directory not made them a member first.
  const joining = await joiningOf(
    env,
    signInConfig(env)?.admins ?? [],
    fresh.email.toLowerCase(),
    now.getTime()
  );
  const [membership] = await db
    .select({ id: members.id })
    .from(members)
    .where(
      and(
        eq(members.organizationId, organizationId),
        eq(members.userId, memberId)
      )
    );
  await moving(userId, memberId);
  const notYetMember = sql`NOT EXISTS (
    SELECT 1 FROM ${members} WHERE ${members.userId} = ${userId}
  )`;
  const moved = sql`EXISTS (
    SELECT 1 FROM ${accounts}
    WHERE ${accounts.id} = ${signedIn.id} AND ${accounts.userId} = ${memberId}
  )`;
  /** Whose the account is now: the member's once the batch landed. */
  const adoptedNow = async (): Promise<string> => {
    const [account] = await db
      .select({ userId: accounts.userId })
      .from(accounts)
      .where(eq(accounts.id, signedIn.id));
    return account?.userId ?? userId;
  };
  /** Moves back what moved, unless the member was adopted. */
  const unlessAdopted = async (adopted: string): Promise<void> => {
    if (adopted !== memberId) {
      await moving(memberId, adopted);
    }
  };
  const joiningStatements = joinedAs(
    env,
    db,
    joining,
    memberId,
    membership?.id,
    moved,
    now.getTime()
  );
  // One batch, in order: the account moves, the user made for it goes
  // (freeing their address), the member takes their name and address, and
  // the directory's account goes, as their sign-in names them from now on.
  const adopting = auditedBatch(env, db, [
    db
      .update(accounts)
      .set({ userId: memberId, updatedAt: now })
      .where(
        and(
          eq(accounts.id, signedIn.id),
          eq(accounts.userId, userId),
          notYetMember
        )
      ),
    db
      .delete(users)
      .where(
        and(
          eq(users.id, userId),
          sql`NOT EXISTS (SELECT 1 FROM ${accounts} WHERE ${accounts.userId} = ${userId})`
        )
      ),
    db
      .update(users)
      .set({
        name: fresh.name,
        email: fresh.email,
        emailVerified: fresh.emailVerified,
        updatedAt: now,
      })
      .where(and(eq(users.id, memberId), moved)),
    db
      .delete(accounts)
      .where(
        and(
          eq(accounts.providerId, directoryProviderId),
          eq(accounts.userId, memberId),
          moved
        )
      ),
    outboxedIfChanged(db, {
      actor: actorOf({ userId: memberId, staff: false }),
      action: "member.signed_in_from_directory",
      target: { type: "user", id: memberId },
    }),
    ...joiningStatements,
  ]);
  try {
    await adopting;
  } catch (error) {
    await unlessAdopted(await adoptedNow());
    throw error;
  }
  const adopted = await adoptedNow();
  await unlessAdopted(adopted);
  return adopted;
};
