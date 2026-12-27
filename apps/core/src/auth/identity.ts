import type { AgentProposer } from "@grasp-os/shared/apps";
import type { AuditActor } from "@grasp-os/shared/audit";
import { roleErrors, roleSchema } from "@grasp-os/shared/roles";
import type { Role } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { and, asc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";

import {
  accounts,
  members,
  teamMembers,
  teams,
  users,
} from "../db/core/schema.ts";
import { inList } from "../db/d1.ts";
import { authFor } from "./auth.ts";
import { providerIds, signInConfig } from "./config.ts";
import { isGuestNow } from "./guest-codes.ts";
import {
  currentMembership,
  organizationId,
  staffNow,
} from "./membership-sql.ts";

/**
 * A member's reads as `memberOf` makes them, for one batch with others,
 * so what else is read is of the same snapshot of the database (core's
 * Brain module reads the shared connections' audiences so).
 */
export const memberReads = (
  env: Pick<Env, "SIGN_IN">,
  db: DrizzleD1Database,
  userId: string
) =>
  [
    // Their membership's role, or an admin's for one of Grasp's staff
    // while the organization lets them in (membership-sql.ts `staffNow`).
    db.select({ role: sql<string>`role`, staff: sql<number>`staff` }).from(
      sql`(SELECT ${members.role} AS role, 0 AS staff FROM ${members}
          WHERE ${currentMembership(userId)}
          UNION ALL SELECT 'admin', 1 WHERE ${staffNow(env, userId)}
          ORDER BY staff LIMIT 1)`
    ),
    db
      .select({ id: teams.id, name: teams.name })
      .from(teamMembers)
      .innerJoin(teams, eq(teams.id, teamMembers.teamId))
      .where(
        and(
          eq(teamMembers.userId, userId),
          eq(teams.organizationId, organizationId)
        )
      )
      // By name, then id: two teams of one name keep their order from one
      // reading to the next.
      .orderBy(asc(teams.name), asc(teams.id)),
  ] as const;

/**
 * A person's role in the organization, read now. `undefined` when they have
 * no membership, a removed one, or a role that isn't exactly one of ours:
 * no access.
 */
export const memberRole = async (
  env: Pick<Env, "DB" | "SIGN_IN">,
  userId: string
): Promise<Role | undefined> => {
  const [read] = memberReads(env, drizzle(env.DB), userId);
  const [membership] = await read;
  const role = roleSchema.safeParse(membership?.role);
  return role.success ? role.data : undefined;
};

/**
 * Whether `userId` is one of Grasp's staff (an account through the staff
 * provider), whether or not they may be here now: for an audit event of
 * what they did that is recorded later, from a row naming only them
 * (`actorOf`).
 */
export const isStaffUser = async (
  database: D1Database,
  userId: string
): Promise<boolean> => {
  const row = await drizzle(database)
    .select({ one: sql`1` })
    .from(accounts)
    .where(
      and(
        eq(accounts.userId, userId),
        eq(accounts.providerId, providerIds.staff)
      )
    )
    .get();
  return row !== undefined;
};

/** A person's name as their account holds it, read now; `undefined` for none. */
export const accountNameOf = async (
  database: D1Database,
  userId: string
): Promise<string | undefined> => {
  const [user] = await drizzle(database)
    .select({ name: users.name })
    .from(users)
    .where(eq(users.id, userId));
  const name = user?.name.trim();
  return name === undefined || name === "" ? undefined : name;
};

/** The teams of the organization a person is in, read now, by name. */
export const teamsOf = async (
  env: Pick<Env, "DB" | "SIGN_IN">,
  userId: string
): Promise<Identity["teams"]> => {
  const [, read] = memberReads(env, drizzle(env.DB), userId);
  return await read;
};

/**
 * A member of the organization, as the checks on what they may do see
 * them: an {@link Identity} without its session.
 */
export type Member = Pick<Identity, "userId" | "role" | "teams" | "staff">;

/**
 * Who acts: a member, or the chat's agent acting for one
 * (chat/assistant/builds.ts) with their role and rights, as `actor`, the audit
 * log's name for it.
 */
export type Acting = Member & {
  actor?: AuditActor;
  /** The chat's agent acting, as what it writes records it. */
  via?: AgentProposer;
};

/**
 * The member `userId`, from what `memberReads` read, or one of Grasp's
 * staff as an admin in no team; `undefined` with neither.
 */
export const memberFrom = (
  userId: string,
  membership: readonly { role: string; staff: number }[],
  memberTeams: Identity["teams"]
): Member | undefined => {
  const [read] = membership;
  const role = roleSchema.safeParse(read?.role);
  return role.success
    ? { userId, role: role.data, teams: memberTeams, staff: read?.staff === 1 }
    : undefined;
};

/**
 * A member's role and teams, read now; `undefined` once they have no
 * current membership. What `identify` finds of a signed-in member, for
 * whoever acts on a member's behalf without their session (an agent).
 */
export const memberOf = async (
  env: Pick<Env, "DB" | "SIGN_IN">,
  userId: string
): Promise<Member | undefined> => {
  // In one round trip, of one snapshot.
  const db = drizzle(env.DB);
  const [membership, memberTeams] = await db.batch(
    memberReads(env, db, userId)
  );
  return memberFrom(userId, membership, memberTeams);
};

/**
 * `by` with the role and teams they have now, for whoever goes on after
 * something slow (a build, its tests) on a right read before it;
 * `role.forbidden` once they have no current membership. The write itself
 * still holds the right (membership-sql.ts, `buildsNow`): this refuses
 * before anything is changed, and says why a write was refused.
 */
export const actingNow = async <By extends Member>(
  env: Pick<Env, "DB" | "SIGN_IN">,
  by: By
): Promise<By> => {
  const now = await memberOf(env, by.userId);
  if (now === undefined) {
    throw roleErrors.create("role.forbidden");
  }
  return { ...by, role: now.role, teams: now.teams };
};

/** `nameableRole` of `member`, as `memberOf` or `membersAmong` reads them. */
export const nameableRoleOf = (
  member: Member | undefined
): Role | "staff" | undefined => {
  if (member === undefined) {
    return undefined;
  }
  return member.staff ? "staff" : member.role;
};

/**
 * `userId` as someone a thing may name to do or own something later (a
 * decision's decider, whom a workflow or App is shared with, whom
 * a wake-up works for): an active member's role; `"staff"` for one of
 * Grasp's staff, who have no presence of their own in the company and so
 * may be named for nothing, however they act now; `undefined` for anyone
 * else. The one rule for every such naming.
 */
export const nameableRole = async (
  env: Pick<Env, "DB" | "SIGN_IN">,
  userId: string
): Promise<Role | "staff" | undefined> =>
  nameableRoleOf(await memberOf(env, userId));

/**
 * Of `userIds`, each member as `memberOf` reads one, in one round trip of
 * one snapshot whatever their number: their memberships as `memberReads`
 * reads each, and the teams of all of them at once. None read for none.
 */
export const membersAmong = async (
  env: Pick<Env, "DB" | "SIGN_IN">,
  userIds: readonly string[]
): Promise<Map<string, Member>> => {
  const found = new Map<string, Member>();
  if (userIds.length === 0) {
    return found;
  }
  const db = drizzle(env.DB);
  const [memberTeams, ...memberships] = await db.batch([
    // The teams `memberReads` reads of each, in its order.
    db
      .select({ userId: teamMembers.userId, id: teams.id, name: teams.name })
      .from(teamMembers)
      .innerJoin(teams, eq(teams.id, teamMembers.teamId))
      .where(
        and(
          inList(teamMembers.userId, userIds),
          eq(teams.organizationId, organizationId)
        )
      )
      .orderBy(asc(teams.name), asc(teams.id)),
    ...userIds.map((userId) => memberReads(env, db, userId)[0]),
  ]);
  for (const [index, userId] of userIds.entries()) {
    const member = memberFrom(
      userId,
      memberships[index] ?? [],
      memberTeams
        .filter((team) => team.userId === userId)
        .map(({ id, name }) => ({ id, name }))
    );
    if (member !== undefined) {
      found.set(userId, member);
    }
  }
  return found;
};

/**
 * Who `userId` is now as someone an App may act for after their call
 * (a committed mutation's notification, apps/notifications.ts): a member
 * (`memberOf`), or a guest (organization/guest-access.ts), an App's user in no
 * team. `undefined` for neither. What they may do in the App is then
 * `functionRoles`' to decide, as for their call itself.
 */
export const appUserOf = async (
  env: Pick<Env, "DB" | "SIGN_IN">,
  userId: string
): Promise<(Member & Pick<Identity, "guest">) | undefined> => {
  const member = await memberOf(env, userId);
  if (member !== undefined) {
    return member;
  }
  return (await isGuestNow(env, userId))
    ? { userId, role: "user", teams: [], staff: false, guest: true }
    : undefined;
};

/** A session, as Better Auth read it: whose, and how it was signed in. */
export interface ReadSession {
  userId: string;
  email: string;
  name: string;
  expiresAt: Date;
  staff: boolean;
  /** A session for the person's own interview alone (GRA-1790). */
  interview: boolean;
}

/**
 * Who a current session's person is, from their membership read now
 * (`memberFrom`): a member, or one of Grasp's staff, an admin while the
 * organization lets them in. `undefined` once they are neither, and for a
 * session that isn't what it was signed in as: a staff session is a staff
 * member's alone, and a member's session never stands for staff.
 *
 * A session for someone's interview alone is nobody's here (GRA-1790):
 * only the interview's own routes read such a session
 * (onboarding/interview-caller.ts).
 *
 * So is a guest's (roles.ts `guestRole`): their membership makes no member
 * of them, so every route that asks who a request comes from, the ones
 * added later included, answers a guest as nobody signed in. What is
 * open to guests is named in one place (organization/guest-access.ts), which
 * alone reads their identity (`guestIdentity`).
 */
const sessionIdentity = (
  session: ReadSession,
  member: Member | undefined
): Identity | undefined => {
  if (
    session.interview ||
    member === undefined ||
    member.staff !== session.staff
  ) {
    return undefined;
  }
  return {
    ...member,
    email: session.email,
    name: session.name,
    expiresAt: session.expiresAt.toISOString(),
  };
};

/**
 * Who a current session's person is as a guest, once their membership
 * read now says they are one (`guestNow`): an App's user, in no team,
 * marked `guest`. `undefined` for anyone else, a member, Grasp staff and
 * an interview's session among them, and once they are no guest
 * (removed). Only what a guest's session may reach asks this
 * (organization/guest-access.ts): everything else answers a guest as nobody.
 */
const guestIdentity = (
  session: ReadSession,
  guest: boolean
): Identity | undefined =>
  guest && !session.staff && !session.interview
    ? {
        userId: session.userId,
        email: session.email,
        name: session.name,
        expiresAt: session.expiresAt.toISOString(),
        role: "user",
        teams: [],
        staff: false,
        guest: true,
      }
    : undefined;

/**
 * Who `session`'s person is, from what was read of them now: their
 * membership (`memberFrom`), and, when a guest's session counts, whether
 * they are a guest (`guestNow`). As `signedInSession` decides it, for a
 * caller that read both in a batch of its own.
 */
export const sessionPerson = (
  session: ReadSession,
  member: Member | undefined,
  /** Whether they are a guest now, when a guest's session counts. */
  guest?: boolean
): Identity | undefined =>
  sessionIdentity(session, member) ?? guestIdentity(session, guest === true);

/** A signed-in session, as Better Auth and core's records have it now. */
export interface SignedInSession {
  /** Its ID: never its token, which only its cookie carries. */
  sessionId: string;
  expiresAt: Date;
  person: Identity;
}

/**
 * The session behind a request's cookie as Better Auth reads it, before
 * anything says who its person is now (`sessionPerson`); `undefined`
 * while sign-in isn't configured or there is none.
 */
export const readSession = async (
  env: Env,
  headers: Headers
): Promise<{ sessionId: string; read: ReadSession } | undefined> => {
  const config = signInConfig(env);
  const auth = await authFor(env, config);
  if (!(auth && config)) {
    return undefined;
  }
  const found = await auth.api.getSession({ headers });
  if (!found) {
    return undefined;
  }
  const { session, user } = found;
  return {
    sessionId: session.id,
    read: {
      userId: user.id,
      email: user.email,
      name: user.name,
      expiresAt: session.expiresAt,
      staff: session.staff,
      interview: session.interview,
    },
  };
};

/**
 * The session `readSession` found, and who it is for now, as
 * `signedInSession` says: `member` is their membership, read already.
 */
export const sessionNow = async (
  env: Env,
  { sessionId, read }: { sessionId: string; read: ReadSession },
  { guests, member }: { guests: boolean; member: Member | undefined }
): Promise<SignedInSession | undefined> => {
  // A guest has no membership `memberFrom` reads as a member's.
  const person = sessionPerson(
    read,
    member,
    guests && member === undefined && (await isGuestNow(env, read.userId))
  );
  return person === undefined
    ? undefined
    : { sessionId, expiresAt: read.expiresAt, person };
};

/**
 * The session behind a request's cookie and who it is, as `identify`
 * reads them; `undefined` as there.
 */
export const signedInSession = async (
  env: Env,
  headers: Headers,
  {
    guests = false,
    of,
  }: {
    /**
     * Whether a guest's session counts, as their identity (`guestIdentity`):
     * only for what organization/guest-access.ts opens to guests.
     */
    guests?: boolean;
    /**
     * Whose the session was when last read (an open connection's, read
     * again): their membership is read beside the session rather than
     * after it, one round trip less, and a session that is now anyone
     * else's counts as none.
     */
    of?: string;
  } = {}
): Promise<SignedInSession | undefined> => {
  const [found, theirs] = await Promise.all([
    readSession(env, headers),
    of === undefined ? undefined : memberOf(env, of),
  ]);
  if (found === undefined || (of !== undefined && found.read.userId !== of)) {
    return undefined;
  }
  return await sessionNow(env, found, {
    guests,
    member: of === undefined ? await memberOf(env, found.read.userId) : theirs,
  });
};

/**
 * Who a request comes from: the person behind its session cookie, with their
 * role and teams read now, from the database. Called on every request that
 * needs a person, so a revoked or expired session, a changed role, a
 * removal or staff access turned off takes effect on the next one; an open
 * RPC connection reads it again every few seconds (rpc.ts).
 * `undefined` means nobody is signed in.
 */
export const identify = async (
  env: Env,
  headers: Headers
): Promise<Identity | undefined> => {
  const signedIn = await signedInSession(env, headers);
  return signedIn?.person;
};
