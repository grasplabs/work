import { actorOf } from "@grasp-os/shared/audit";
import type { AuditActor, AuditEntry } from "@grasp-os/shared/audit";
import { canBuild, roleSchema } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import type {
  ShareCandidates,
  SubjectMemberRef,
} from "@grasp-os/shared/subject-members";
import { and, asc, eq, or, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";

import { readerOf } from "../apps/provenance.ts";
import type { Reader } from "../apps/provenance.ts";
import { isGuestNow } from "../auth/guest-codes.ts";
import { nameableRole } from "../auth/identity.ts";
import {
  activeMember,
  guestNow,
  mayAct,
  organizationId,
} from "../auth/membership-sql.ts";
import { members, teams, teamMembers, users } from "../db/core/schema.ts";
import { inList } from "../db/d1.ts";

// Sharing a resource with people and teams of the organization, the same
// for every kind that is shared (Apps, apps/members.ts; workflows,
// workflows/members.ts): who a member row is, who is still a member, whom a
// resource can be shared with, and what the audit log records. Each kind
// keeps its own table of members, with a `member_type` and a `member_id`
// column.

/** A member table's columns that say whom a row shares with. */
export interface MemberColumns {
  memberType: SQLiteColumn;
  memberId: SQLiteColumn;
}

/**
 * The most teams `rowsOf` binds one by one. SQLite looks each bound one up
 * in the member index whatever it knows of the table; a list read from
 * JSON (`inList`) it guesses at, and once it has statistics it may read
 * every member row instead. A statement may hold these rows four times
 * (an App's conditions on both sides of a permission), so ten keeps it
 * far inside D1's 100 bound values; someone in more teams than that is
 * rare, and their teams go as one list.
 */
const boundTeamsMax = 10;

/**
 * The member rows that are `by`'s: their own, or one of their teams'. As a
 * list of pairs, so SQLite looks each up by the table's key: as a person's
 * row `OR` a team's, someone in a few teams had it read everyone the
 * resource is shared with.
 */
export const rowsOf = (
  columns: MemberColumns,
  by: Pick<Identity, "userId" | "teams">
): SQL => {
  const ids = by.teams.map(({ id }) => id);
  if (ids.length <= boundTeamsMax) {
    const pairs = [
      sql`('person', ${by.userId})`,
      ...ids.map((id) => sql`('team', ${id})`),
    ];
    return sql`(${columns.memberType}, ${columns.memberId}) IN (VALUES ${sql.join(pairs, sql`, `)})`;
  }
  return (
    or(
      and(eq(columns.memberType, "person"), eq(columns.memberId, by.userId)),
      and(eq(columns.memberType, "team"), inList(columns.memberId, ids))
    ) ?? sql`0`
  );
};

/**
 * The member rows that still reach someone: a person in the organization
 * now, or a team that still exists. The rest reach nothing.
 */
export const stillMembers = (
  env: Pick<Env, "SIGN_IN">,
  columns: MemberColumns
): SQL =>
  or(
    and(eq(columns.memberType, "person"), activeMember(env, columns.memberId)),
    and(
      eq(columns.memberType, "team"),
      sql`EXISTS (SELECT 1 FROM ${teams} WHERE ${teams.id} = ${columns.memberId} AND ${teams.organizationId} = ${organizationId})`
    )
  ) ?? sql`0`;

/** A role in a shared resource: using it, or building it too. */
export type SharedRole = "user" | "builder";

/** The highest role `by`'s organization role lets them have in a resource. */
export const ceilingOf = (by: Pick<Identity, "role">): SharedRole =>
  canBuild(by.role) ? "builder" : "user";

/**
 * `by`'s role from the member rows that are theirs (their own, their
 * teams'), given by `roles`: the highest of them, capped by their ceiling.
 * Undefined when there are none.
 */
export const roleFromMembers = (
  by: Pick<Identity, "role">,
  roles: readonly SharedRole[]
): SharedRole | undefined => {
  if (roles.length === 0) {
    return undefined;
  }
  return roles.includes("builder") ? ceilingOf(by) : "user";
};

/** What `requireSharable` refuses with, worded for the kind of resource. */
export interface SharingRules {
  /** Its owner, who never needs sharing with. */
  owner: string;
  /** Whether the member must be in a role that builds. */
  builds: boolean;
  /** The refusal's error, with its issue. */
  invalid: (issue: string) => Error;
  /** The issue for sharing with the owner. */
  ownerIssue: string;
  /** The issue for sharing with someone whose role doesn't build. */
  buildsIssue: string;
  /**
   * The issue for sharing with a guest (roles.ts `guestRole`) in a role
   * that builds, where the kind may be shared with guests at all (Apps,
   * as their users); a kind without it isn't shared with guests.
   */
  guestIssue?: string;
}

/**
 * The organization's guests now, each by ID and named by their address
 * (a guest is made without a name, guest-members.ts), by address, each
 * marked so: whom an App's builders may share it with besides its people
 * (apps/members.ts), never anything else. An erased guest is never one
 * now: erasure comes after removal.
 */
export const organizationGuests = async (
  env: Env
): Promise<{ id: string; name: string; guest: true }[]> => {
  const rows = await drizzle(env.DB)
    .select({ id: users.id, name: users.email })
    .from(members)
    .innerJoin(users, eq(users.id, members.userId))
    .where(
      and(eq(members.organizationId, organizationId), guestNow(members.userId))
    )
    .orderBy(asc(users.email), asc(users.id));
  return rows.map((row) => ({ ...row, guest: true }));
};

/**
 * Refuses sharing with `member`: only with someone in the organization
 * now, or one of its teams; never with the owner; and, where the share
 * needs it, only with someone whose role in the organization builds. A
 * team can be shared with whatever its people's roles: each acts only as
 * their own role allows.
 */
export const requireSharable = async (
  env: Pick<Env, "DB">,
  member: SubjectMemberRef,
  rules: SharingRules
): Promise<void> => {
  if (member.type === "team") {
    const team = await drizzle(env.DB)
      .select({ id: teams.id })
      .from(teams)
      .where(
        and(eq(teams.id, member.id), eq(teams.organizationId, organizationId))
      )
      .get();
    if (!team) {
      throw rules.invalid("id: There's no such team.");
    }
    return;
  }
  if (member.id === rules.owner) {
    throw rules.invalid(rules.ownerIssue);
  }
  const named = await nameableRole(env, member.id);
  if (named === "staff") {
    throw rules.invalid(
      "id: Grasp's staff aren't shared with: they reach it as an admin."
    );
  }
  const role = named;
  if (
    role === undefined &&
    rules.guestIssue !== undefined &&
    (await isGuestNow(env, member.id))
  ) {
    // A guest is only ever its user.
    if (rules.builds) {
      throw rules.invalid(rules.guestIssue);
    }
    return;
  }
  if (role === undefined) {
    throw rules.invalid("id: There's no such member of the organization.");
  }
  if (rules.builds && !canBuild(role)) {
    throw rules.invalid(rules.buildsIssue);
  }
};

/**
 * The audit entry of a change by `by` to whom `target` is shared with.
 * The role is the one they have now, or had until unshared.
 */
export const memberEntry = (
  by: Pick<Identity, "userId" | "staff"> & { actor?: AuditActor },
  action: string,
  target: { type: string; id: string },
  member: SubjectMemberRef & { role: string }
): AuditEntry => ({
  // Whoever acts: an agent acting for the person when one does (an
  // `Acting`'s actor), the person themselves otherwise.
  actor: by.actor ?? actorOf(by),
  action,
  target,
  detail: { memberType: member.type, member: member.id, role: member.role },
});

/**
 * The organization's people, members now, and its teams, each by name and
 * ID alone, by name: whom `by` may share an App or a workflow with (its
 * Share dialog, for whoever may share it, which each kind checks first),
 * and whom a workflow's start names where its input takes a person
 * (workflows/start-form.ts). A builder needn't be an admin, so this, not
 * the organization's member list, is what they pick from; it says no more
 * of a person than a share names: no address, no organization role, nor a
 * team's members. A share core then refuses (a builder's role for someone
 * who doesn't build, the owner) is offered all the same, and refused by
 * the share, which decides.
 */
export const organizationPeopleAndTeams = async (
  env: Env
): Promise<ShareCandidates> => {
  const db = drizzle(env.DB);
  const [people, organizationTeams] = await Promise.all([
    db
      .select({ id: users.id, name: users.name })
      .from(members)
      .innerJoin(users, eq(users.id, members.userId))
      .where(
        and(eq(members.organizationId, organizationId), mayAct(members.userId))
      )
      .orderBy(asc(users.name), asc(users.id)),
    db
      .select({ id: teams.id, name: teams.name })
      .from(teams)
      .where(eq(teams.organizationId, organizationId))
      .orderBy(asc(teams.name), asc(teams.id)),
  ]);
  return { people, teams: organizationTeams };
};

/** The people a row reaches now, by user ID: the person, or a team's. */
const peopleReachedBy = async (
  env: Env,
  member: SubjectMemberRef
): Promise<string[]> => {
  if (member.type === "person") {
    return [member.id];
  }
  const inTeam = await drizzle(env.DB)
    .select({ userId: teamMembers.userId })
    .from(teamMembers)
    .where(eq(teamMembers.teamId, member.id));
  return inTeam.map(({ userId }) => userId);
};

/** All current recipients and their teams, read together for a share. */
export const shareReaders = async (
  env: Env,
  member: SubjectMemberRef
): Promise<Reader[]> => {
  const db = drizzle(env.DB);
  const people = await peopleReachedBy(env, member);
  if (people.length === 0) {
    return [];
  }
  const [roles, memberships] = await db.batch([
    db
      .select({ userId: members.userId, role: members.role })
      .from(members)
      .where(
        and(
          eq(members.organizationId, organizationId),
          inList(members.userId, people),
          mayAct(members.userId)
        )
      ),
    db
      .select({ userId: teamMembers.userId, teamId: teamMembers.teamId })
      .from(teamMembers)
      .innerJoin(teams, eq(teams.id, teamMembers.teamId))
      .where(
        and(
          inList(teamMembers.userId, people),
          eq(teams.organizationId, organizationId)
        )
      ),
  ]);
  const teamsByPerson = new Map<string, string[]>();
  for (const { userId, teamId } of memberships) {
    const teamIds = teamsByPerson.get(userId) ?? [];
    teamIds.push(teamId);
    teamsByPerson.set(userId, teamIds);
  }
  return roles.flatMap(({ userId, role }) => {
    // A role that isn't one of ours is no access, as auth/identity.ts has it.
    const known = roleSchema.safeParse(role);
    if (!known.success) {
      return [];
    }
    return [readerOf(userId, teamsByPerson.get(userId) ?? [])];
  });
};
