import { guestRole } from "@grasp-os/shared/roles";
import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";

import { accounts, memberRemovals, members } from "../db/core/schema.ts";
import { inList } from "../db/d1.ts";
import { staffAccessOnSql } from "../staff-access.ts";
import { providerIds, signInConfig } from "./config.ts";

// Who is a member of the organization now, as SQL: apart from auth.ts,
// which reaches the access revocations, so the access checks those read
// (project-sql.ts) can use it without a cycle.

/** The deployment's one organization, created on the first sign-in. */
export const organizationId = "organization";

/**
 * That an admin hasn't removed `userId` (an ID, or the column holding one)
 * from the organization, as a SQL condition. A removal is kept after the
 * membership goes, so every read and write of a membership checks it:
 * nothing brings a removed person back.
 */
export const notRemoved = (
  userId: string | SQLiteColumn | SQL
): SQL => sql`NOT EXISTS (
  SELECT 1 FROM ${memberRemovals}
  WHERE ${memberRemovals.organizationId} = ${organizationId}
    AND ${memberRemovals.userId} = ${userId}
)`;

/** `members`, as `mayAct` reads it for a suspension or a guest: apart from any caller's. */
const standingMembership = alias(members, "standing_membership");

/**
 * That `userId` (an ID, or a column holding one) may act, and be read as,
 * in the organization now, as a SQL condition: the one check everything
 * that decides so shares (sign-in, every RPC, Apps, agents and workflows
 * acting for them, Teams and Slack, the counts of a team's people, the
 * Brain's readers, sharing and the people directory). Neither removed by
 * an admin (`notRemoved`, which alone serves removal itself, erasure's
 * "removed first" and the directory's tie), nor suspended
 * (`members.suspended_at`, directory-suspensions.ts), nor a guest
 * (roles.ts `guestRole`): someone outside the company, who is never
 * someone in it.
 */
export const mayAct = (userId: string | SQLiteColumn | SQL): SQL =>
  sql`${notRemoved(userId)} AND NOT EXISTS (
    SELECT 1 FROM ${members} AS ${standingMembership}
    WHERE ${standingMembership.organizationId} = ${organizationId}
      AND ${standingMembership.userId} = ${userId}
      AND (${standingMembership.suspendedAt} IS NOT NULL
        OR ${standingMembership.role} = ${guestRole})
  )`;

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
 * presence in the company rather than an admin's power: who writes from
 * a chat app, who links an account of theirs there.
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
 * That `userId` is a member an admin hasn't removed, whether or not they
 * may act now, as a SQL condition: for removal itself and the directory's
 * tie (`notRemoved`).
 */
export const memberNotRemoved = (
  userId: string | SQLiteColumn | SQL,
  withRoles?: readonly string[]
): SQL => memberWhile(userId, withRoles, notRemoved);

/**
 * That `userId` is a guest now, as a SQL condition: a membership with the
 * role `guest` (roles.ts `guestRole`) that an admin hasn't removed. The
 * one check a guest's way in reads: who is sent a code to sign in with,
 * and whom a code signs in (auth/guest-codes.ts). A guest is never
 * suspended: the directory suspends only members tied to its accounts, and
 * a guest holds no account at all.
 */
export const guestNow = (userId: string | SQLiteColumn | SQL): SQL =>
  memberWhile(userId, [guestRole], notRemoved);
