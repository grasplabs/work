import { guestRole } from "@grasp-os/shared/roles";
import { and, eq, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { alias } from "drizzle-orm/sqlite-core";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";

import {
  accounts,
  invitations,
  members,
  personErasures,
  teamMembers,
  teams,
  users,
} from "../db/core/schema.ts";
import { conditionHolds, inList } from "../db/d1.ts";
import type { MemberColumns } from "../organization/sharing.ts";
import { providerIds, signInConfig } from "./config.ts";
import { staffAccessOnSql } from "./staff-access.ts";

// Who is a member of the organization now, as SQL, and the two reads that
// ask one of these alone (`isRemoved`, `mayNotAct`). Apart from auth.ts,
// which reaches the access revocations and loads the sign-in library, so
// the access checks those read, and any other, need neither.

/** The deployment's one organization, seeded by migration 0318. */
export const organizationId = "organization";

/** `users`, as `notBanned` reads it: apart from any caller's. */
const standingUser = alias(users, "standing_user");

/**
 * That `userId` (an ID, or the column holding one) isn't banned, as a SQL
 * condition: neither removed by an admin nor suspended by the directory
 * (Better Auth's admin plugin's `banned`, auth/bans.ts). A ban
 * outlives the membership a removal deletes, so nothing brings a removed
 * person back.
 */
export const notBanned = (
  userId: string | SQLiteColumn | SQL
): SQL => sql`NOT EXISTS (
  SELECT 1 FROM ${users} AS ${standingUser}
  WHERE ${standingUser.id} = ${userId} AND ${standingUser.banned}
)`;

/**
 * That an admin removed `userId` (an ID, or the column holding one), as
 * a SQL condition: banned for good (`removed`), the one ban the
 * directory never lifts. What erasure needs first
 * (organization/erasure/person-erasure.ts).
 */
export const removedSql = (
  userId: string | SQLiteColumn | SQL
): SQL => sql`EXISTS (
  SELECT 1 FROM ${users} AS ${standingUser}
  WHERE ${standingUser.id} = ${userId} AND ${standingUser.banned}
    AND ${standingUser.banReason} = 'removed'
)`;

/**
 * That a row of `users` is someone an admin removed (`removedSql`), as a
 * condition on that row itself, which the removal index serves
 * (`users_ban_idx`).
 */
export const removedUser: SQL = sql`${users.banReason} = 'removed' AND ${users.banned}`;

/** `members`, as `mayAct` reads it for a guest: apart from any caller's. */
const standingMembership = alias(members, "standing_membership");

/**
 * That `userId` (an ID, or a column holding one) may act, and be read as,
 * in the organization now, as a SQL condition: the one check everything
 * that decides so shares (sign-in, every RPC, Apps, agents and workflows
 * acting for them, Teams and Slack, the counts of a team's people, the
 * Brain's readers, sharing and the people directory). Not banned
 * (`notBanned`: removed by an admin, or suspended by the directory), nor
 * a guest (roles.ts `guestRole`): someone outside the company, who is
 * never someone in it.
 */
export const mayAct = (userId: string | SQLiteColumn | SQL): SQL =>
  sql`${notBanned(userId)} AND NOT EXISTS (
    SELECT 1 FROM ${members} AS ${standingMembership}
    WHERE ${standingMembership.organizationId} = ${organizationId}
      AND ${standingMembership.userId} = ${userId}
      AND ${standingMembership.role} = ${guestRole}
  )`;

/**
 * `userId`'s current membership of the organization, as a SQL condition on
 * `members`: none once they may no longer act (`mayAct`).
 */
export const currentMembership = (userId: string): SQL | undefined =>
  and(
    eq(members.organizationId, organizationId),
    eq(members.userId, userId),
    mayAct(userId)
  );

/** Whether an admin removed `userId` from the organization (`removedSql`). */
export const isRemoved = async (env: Env, userId: string): Promise<boolean> => {
  const row = await drizzle(env.DB).get<{ removed: number }>(
    sql`SELECT ${removedSql(userId)} AS removed`
  );
  return row.removed === 1;
};

/** Whether `userId` may no longer act or be read as (`mayAct`). */
export const mayNotAct = async (env: Env, userId: string): Promise<boolean> => {
  const row = await drizzle(env.DB).get<{ member: number }>(
    sql`SELECT ${mayAct(userId)} AS member`
  );
  return row.member === 0;
};

/** `members`, as `activeMember` reads it: apart from any caller's. */
const activeMembership = alias(members, "active_membership");

/**
 * That `userId` (an ID, or a column holding one) is a member of the
 * organization, with one of `roles` if given, while `standing` holds of
 * them, as a SQL condition. Its own read of `members` is aliased: a
 * caller's column of `members` (a query on members itself) is that
 * caller's row, never this read's.
 */
const memberWhile = (
  userId: string | SQLiteColumn | SQL,
  withRoles: readonly string[] | undefined,
  standing: (user: SQLiteColumn) => SQL
): SQL => sql`EXISTS (
  SELECT 1 FROM ${members} AS ${activeMembership}
  WHERE ${activeMembership.organizationId} = ${organizationId}
    AND ${activeMembership.userId} = ${userId}
    ${withRoles === undefined ? sql`` : sql`AND ${inList(activeMembership.role, withRoles)}`}
    AND ${standing(activeMembership.userId)}
)`;

/**
 * That `userId` is one of Grasp's staff while the organization lets them
 * in (staff-access.ts), as a SQL condition: someone who signed in through
 * the Workspace the deployment's sign-in names for staff now
 * (`SIGN_IN.staff`, the `hd` their latest sign-in kept), and is then an
 * admin here (`activeMember`). Never, where the deployment names no staff
 * Workspace, or names another since. Never a member of the organization:
 * no `members` row, so no list, team or count of its people holds them.
 *
 * The provider and the Workspace go in as literals, not bound values, so
 * a statement that checks many people stays within D1's 100 bound values:
 * a Workspace is a lowercase domain (`domainSchema`), nothing a literal's
 * quotes could hold.
 */
export const staffNow = (
  env: Pick<Env, "SIGN_IN">,
  userId: string | SQLiteColumn | SQL
): SQL => {
  const workspace = signInConfig(env)?.staff?.hostedDomain;
  if (workspace === undefined) {
    return sql`0`;
  }
  return sql`(EXISTS (
    SELECT 1 FROM ${accounts}
    WHERE ${accounts.userId} = ${userId}
      AND ${accounts.providerId} = ${sql.raw(`'${providerIds.staff}'`)}
      AND ${accounts.verifiedTenant} = ${sql.raw(`'${workspace}'`)}
  ) AND ${staffAccessOnSql})`;
};

/**
 * That `userId` is a member of the organization who may act now
 * (`mayAct`), with one of `roles` if given, as a SQL condition: one of
 * its own people, never Grasp's staff. For what is a person's own
 * presence in the company rather than an admin's power (who writes from
 * a chat app, who links an account of theirs there), and for what only
 * the company's own admins decide (organization/admin.ts, `companyAdmin`).
 */
export const memberMayAct = (
  userId: string | SQLiteColumn | SQL,
  withRoles?: readonly string[]
): SQL => memberWhile(userId, withRoles, mayAct);

/**
 * That `userId` may act now with one of `roles` if given, as a SQL
 * condition: a member who may (`mayAct`), or one of Grasp's staff while
 * the organization lets them in (`staffNow`), who act as an admin.
 */
export const activeMember = (
  env: Pick<Env, "SIGN_IN">,
  userId: string | SQLiteColumn | SQL,
  withRoles?: readonly string[]
): SQL => {
  if (withRoles !== undefined && !withRoles.includes("admin")) {
    return memberMayAct(userId, withRoles);
  }
  if (typeof userId !== "string") {
    return sql`(${memberMayAct(userId, withRoles)} OR ${staffNow(env, userId)})`;
  }
  // The ID bound once for both: a statement that checks many people
  // stays within D1's 100 bound values.
  const acting = sql.raw("acting.user_id");
  return sql`EXISTS (SELECT 1 FROM (SELECT ${userId} AS user_id) AS acting
    WHERE ${memberMayAct(acting, withRoles)} OR ${staffNow(env, acting)})`;
};

/**
 * That an invitation (a row of `invitations`) is open at `now`, as SQL: in
 * the organization, nobody has taken it up or withdrawn it, it hasn't
 * lapsed, and whoever made it is still an admin, so an admin's demotion or
 * removal also ends what they invited. Listing, inviting and joining all
 * read it (`organization/members.ts`), and joining checks it again in the
 * statements that act on it.
 */
export const openInvitationAt = (env: Pick<Env, "SIGN_IN">, now: number): SQL =>
  and(
    eq(invitations.organizationId, organizationId),
    eq(invitations.status, "pending"),
    sql`${invitations.expiresAt} > ${now}`,
    activeMember(env, invitations.inviterId, ["admin"])
  ) ?? sql`0`;

/**
 * That a member row of something shared (organization/sharing.ts) is `userId`'s
 * as the statement runs: their own, or a team's they are in then, whatever
 * teams their session said.
 *
 * What decides is the `OR`. The two lists after it follow from it and
 * change no answer: with them SQLite looks each of the person's own rows
 * up by the table's key, where the `OR` alone made it read everyone
 * the resource is shared with.
 */
export const rowsOfNow = (columns: MemberColumns, userId: string): SQL => {
  const theirTeams = sql`SELECT ${teamMembers.teamId} FROM ${teamMembers}
      INNER JOIN ${teams} ON ${teams.id} = ${teamMembers.teamId}
      WHERE ${teamMembers.userId} = ${userId}
        AND ${teams.organizationId} = ${organizationId}`;
  return sql`(((${columns.memberType} = 'person' AND ${columns.memberId} = ${userId})
    OR (${columns.memberType} = 'team' AND ${columns.memberId} IN (${theirTeams})))
    AND ${columns.memberType} IN ('person', 'team')
    AND ${columns.memberId} IN (SELECT ${userId} UNION ALL ${theirTeams}))`;
};

/**
 * That `userId` builds something shared as the statement runs, as SQL: an
 * admin of the organization, or someone whose role there builds and who
 * owns it (`owns`) or is shared with as a builder (`shared`, whose rows
 * are theirs by `rowsOfNow`). The one rule for Apps (apps/access.ts,
 * `stillBuiltBy`) and workflows (workflows/roles.ts,
 * `stillBuildsWorkflow`): role, teams and shares all read by the write it
 * guards, so any of them lost since the caller was let in stops it.
 */
export const buildsNow = (
  env: Pick<Env, "SIGN_IN">,
  userId: string,
  { owns, shared }: { owns: SQL; shared: SQL }
): SQL =>
  sql`(${activeMember(env, userId, ["admin"])}
    OR (${memberMayAct(userId, ["builder"])} AND (${owns} OR ${shared})))`;

/**
 * That `userId` is a member an admin hasn't removed, whether or not they
 * may act now, as a SQL condition: for the directory's tie, which holds a
 * suspended member too. A removal bans first, then deletes the
 * membership, so a membership a failed removal left counts as none.
 */
export const keptMember = (userId: string | SQLiteColumn | SQL): SQL =>
  memberWhile(userId, undefined, (user) => sql`NOT ${removedSql(user)}`);

/**
 * That `userId` is a guest now, as a SQL condition: a membership with the
 * role `guest` (roles.ts `guestRole`), not banned. The one check a
 * guest's way in reads: who is sent a code to sign in with, and whom a
 * code signs in (auth/guest-codes.ts). The directory never bans a guest:
 * it bans only members tied to its accounts, and a guest holds no account
 * at all.
 */
export const guestNow = (userId: string | SQLiteColumn | SQL): SQL =>
  memberWhile(userId, [guestRole], notBanned);

/**
 * That the erasure of the person `userId` began (`person_erasures`, kept
 * from the request on), as SQL. Every write that names a person, or an
 * address or account of theirs, carries `NOT` it in its own statement:
 * computed from what was read before the erasure, it writes nothing once
 * the erasure began, and nothing is left after its `identity` area ran
 * (organization/erasure/person-erasure.ts). Better Auth's own writes of
 * `accounts` carry it in a trigger (migration 0272).
 */
export const erasureBegan = (userId: string | SQLiteColumn | SQL): SQL =>
  sql`EXISTS (SELECT 1 FROM ${personErasures} WHERE ${personErasures.userId} = ${userId})`;

/** Whether `userId` may act now, and no erasure of theirs is recorded. */
export const mayActNow = async (env: Env, userId: string): Promise<boolean> =>
  await conditionHolds(
    env,
    sql`(${activeMember(env, userId)} AND NOT ${erasureBegan(userId)})`
  );
