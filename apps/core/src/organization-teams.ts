import { actorOf } from "@grasp-os/shared/audit";
import type { CodedError } from "@grasp-os/shared/errors";
import { identifierSchema } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import { teamErrors } from "@grasp-os/shared/members";
import type { OrganizationTeam } from "@grasp-os/shared/members";
import { rosterTeamSchema, teamNameKey } from "@grasp-os/shared/onboarding";
import { requireAdmin, roleErrors } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { and, asc, eq, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { drizzle } from "drizzle-orm/d1";

import {
  reachedLeavingTeam,
  revocationsOf,
  tellKept,
} from "./access-revocations.ts";
import { auditedBatch, outboxedIfChanged } from "./audit-outbox.ts";
import {
  activeMember,
  memberMayAct,
  memberNotRemoved,
  organizationId,
} from "./auth/membership-sql.ts";
import { teamMembers, teams } from "./db/core/schema.ts";
import { membershipKeyOf, pinStatement } from "./directory-teams.ts";
import { identityChanged } from "./identity-changes.ts";
import { onboardingStore } from "./onboarding/store.ts";
import { namedOnListUnmade } from "./staff-list-teams.ts";

// The organization's teams (Settings › Members), kept in Better Auth's own
// tables (`teams`, `team_members`), which core alone writes: an admin's
// changes come here over `/rpc` (members.ts), the directory's read places
// people (directory-teams.ts), and the staff list makes the teams it names
// (staff-list-teams.ts). None of Better Auth's team routes is on
// (auth/routes.ts), and its organization plugin keeps no teams of its own. Each change is one batch: the change, its audit event
// (with the actor as they are, staff apart), the hand pin it puts on a
// membership, a revocation for every App it may take from someone, and the
// team's count, all only while the admin still is one, checked in the
// statements themselves. Who is in a team is part of who they are: their
// open connections read it again once it committed (identity-changes.ts).

/**
 * The organization's teams by name, each with its members' user IDs, in
 * one read. For an admin's list of teams (Settings › Members), who
 * manages teams they aren't in. The caller checks the role.
 */
export const teamsWithMembers = async (
  env: Env
): Promise<OrganizationTeam[]> => {
  const rows = await drizzle(env.DB)
    .select({ id: teams.id, name: teams.name, userId: teamMembers.userId })
    .from(teams)
    .leftJoin(teamMembers, eq(teamMembers.teamId, teams.id))
    .where(eq(teams.organizationId, organizationId))
    .orderBy(asc(teams.name), asc(teams.id));
  const byId = new Map<string, OrganizationTeam>();
  for (const { id, name, userId } of rows) {
    const team = byId.get(id) ?? { id, name, memberIds: [] };
    if (userId !== null) {
      team.memberIds.push(userId);
    }
    byId.set(id, team);
  }
  return [...byId.values()];
};

/** Logs a refusal, IDs only, and hands back the error to throw. */
const refusal = (by: Identity, error: CodedError): CodedError => {
  log.warn("team.refused", { actor: by.userId, reason: error.code });
  return error;
};

/** That `by` is an admin now, as a SQL condition: Grasp's staff while let in. */
const isAdminNow = (env: Pick<Env, "SIGN_IN">, by: Identity): SQL =>
  activeMember(env, by.userId, ["admin"]);

/** That team `teamId` is the organization's, as a SQL condition. */
const teamExists = (teamId: string): SQL => sql`EXISTS (
  SELECT 1 FROM ${teams}
  WHERE ${teams.id} = ${teamId} AND ${teams.organizationId} = ${organizationId}
)`;

/** That `userId` is in team `teamId`, as a SQL condition. */
const inTeam = (teamId: string, userId: string): SQL => sql`EXISTS (
  SELECT 1 FROM ${teamMembers}
  WHERE ${teamMembers.teamId} = ${teamId} AND ${teamMembers.userId} = ${userId}
)`;

/** Team `teamId`'s count of its people, set again from its rows. */
const recount = (db: DrizzleD1Database, teamId: string) =>
  db
    .update(teams)
    .set({
      memberCount: sql`(SELECT count(*) FROM ${teamMembers} WHERE ${teamMembers.teamId} = ${teamId})`,
    })
    .where(eq(teams.id, teamId));

/** An ID as the client sent it, or `team.invalid`: the page never sends one malformed. */
const idOf = (by: Identity, id: unknown): string => {
  const parsed = identifierSchema.safeParse(id);
  if (!parsed.success) {
    throw refusal(by, teamErrors.create("team.invalid"));
  }
  return parsed.data;
};

/**
 * A team's name as the client sent it, trimmed: as the staff list takes
 * one, which names these same teams (GRA-2055). Refused when the list
 * gives a team it hasn't made yet the name: the confirm keeps the list's
 * team by its id, so it would be a second of the name.
 */
const nameOf = async (
  env: Env,
  by: Identity,
  name: unknown
): Promise<string> => {
  const parsed = rosterTeamSchema.shape.name.safeParse(name);
  if (!parsed.success) {
    throw refusal(by, teamErrors.create("team.name_invalid"));
  }
  if (await namedOnListUnmade(env, parsed.data)) {
    throw refusal(by, teamErrors.create("team.name_on_staff_list"));
  }
  return parsed.data;
};

/** Where a change that changed nothing stood, read after it. */
const standing = async (
  env: Env,
  by: Identity,
  teamId: string,
  userId?: string
): Promise<{ admin: boolean; team: boolean; person: boolean }> => {
  const row = await drizzle(env.DB).get<{
    admin: number;
    team: number;
    person: number;
  }>(
    sql`SELECT ${isAdminNow(env, by)} AS admin, ${teamExists(teamId)} AS team,
      ${userId === undefined ? sql`1` : memberMayAct(userId)} AS person`
  );
  return {
    admin: row.admin === 1,
    team: row.team === 1,
    person: row.person === 1,
  };
};

/** Why a change refused as things stand `now`, as the error to throw. */
const refusalOf = (
  by: Identity,
  now: Awaited<ReturnType<typeof standing>>
): CodedError => {
  if (!now.admin) {
    return refusal(by, roleErrors.create("role.forbidden"));
  }
  if (!now.team) {
    return refusal(by, teamErrors.create("team.not_found"));
  }
  return refusal(
    by,
    teamErrors.create(now.person ? "team.not_in_team" : "team.person_gone")
  );
};

/** Why a change to team `teamId` changed nothing, read after it. */
const unchanged = async (
  env: Env,
  by: Identity,
  teamId: string,
  userId?: string
): Promise<CodedError> =>
  refusalOf(by, await standing(env, by, teamId, userId));

/** Makes a team named `name` with nobody in it, while the admin still is one. */
export const createTeam = async (
  env: Env,
  by: Identity,
  name: unknown
): Promise<{ id: string }> => {
  requireAdmin(by);
  const named = await nameOf(env, by, name);
  const id = crypto.randomUUID();
  const now = Date.now();
  const db = drizzle(env.DB);
  const [made] = await auditedBatch(env, db, [
    db
      .insert(teams)
      .select(
        sql`SELECT ${id}, ${named}, 0, ${organizationId}, ${now}, ${now}
          WHERE ${isAdminNow(env, by)}`
      )
      .returning({ id: teams.id }),
    outboxedIfChanged(db, {
      actor: actorOf(by),
      action: "team.created",
      target: { type: "team", id },
    }),
  ]);
  if (made.length === 0) {
    throw refusal(by, roleErrors.create("role.forbidden"));
  }
  return { id };
};

/**
 * Renames team `teamId` to `name`, while the admin still is one. The staff
 * list names these same teams (GRA-2055), and their names change here
 * alone: the list's name follows at once. The rename is kept whatever
 * comes of that, so a failure is logged, not answered: the list's next
 * save takes the name from here again (`intoMembersTeams`).
 */
export const renameTeam = async (
  env: Env,
  by: Identity,
  teamId: unknown,
  name: unknown
): Promise<void> => {
  requireAdmin(by);
  const id = idOf(by, teamId);
  const parsed = rosterTeamSchema.shape.name.safeParse(name);
  if (!parsed.success) {
    throw refusal(by, teamErrors.create("team.name_invalid"));
  }
  const db = drizzle(env.DB);
  const [team] = await db
    .select({ name: teams.name })
    .from(teams)
    .where(and(eq(teams.id, id), eq(teams.organizationId, organizationId)));
  if (team === undefined) {
    throw refusal(by, teamErrors.create("team.not_found"));
  }
  if (team.name === parsed.data) {
    return;
  }
  // Only a name the list doesn't give a team it hasn't made yet, unless
  // the team is called so already (its case or spacing changing).
  const named =
    teamNameKey(parsed.data) === teamNameKey(team.name)
      ? parsed.data
      : await nameOf(env, by, parsed.data);
  const [renamed] = await auditedBatch(env, db, [
    db
      .update(teams)
      .set({ name: named, updatedAt: new Date() })
      .where(
        and(
          eq(teams.id, id),
          eq(teams.organizationId, organizationId),
          isAdminNow(env, by)
        )
      )
      .returning({ id: teams.id }),
    outboxedIfChanged(db, {
      actor: actorOf(by),
      action: "team.updated",
      target: { type: "team", id },
    }),
  ]);
  if (renamed.length === 0) {
    throw await unchanged(env, by, id);
  }
  try {
    await onboardingStore(env).renameTeam(id, named);
  } catch (error) {
    log.error("onboarding.team_rename_unfollowed", {
      teamId: id,
      ...errorFields(error),
    });
  }
};

/**
 * Deletes team `teamId`, while the admin still is one, with what hangs on
 * it (its memberships, pins and directory links go with it). Refused while
 * the staff list, saved or as last confirmed, names it, so the list never
 * names a team gone. It may take an App from anyone, as whom a team's
 * provenance let read is unknown once it is gone: a revocation for every
 * App, for everyone, kept in its batch. Its people's open connections
 * read their teams again.
 */
export const deleteTeam = async (
  env: Env,
  by: Identity,
  teamId: unknown
): Promise<void> => {
  requireAdmin(by);
  const id = idOf(by, teamId);
  if (await onboardingStore(env).listsTeam(id)) {
    throw refusal(by, teamErrors.create("team.on_staff_list"));
  }
  const db = drizzle(env.DB);
  const going = sql`${teamExists(id)} AND ${isAdminNow(env, by)}`;
  const [kept, left, deleted] = await auditedBatch(env, db, [
    revocationsOf(db, undefined, null, going),
    db
      .delete(teamMembers)
      .where(and(eq(teamMembers.teamId, id), going))
      .returning({ userId: teamMembers.userId }),
    db
      .delete(teams)
      .where(
        and(
          eq(teams.id, id),
          eq(teams.organizationId, organizationId),
          isAdminNow(env, by)
        )
      )
      .returning({ id: teams.id }),
    outboxedIfChanged(db, {
      actor: actorOf(by),
      action: "team.deleted",
      target: { type: "team", id },
    }),
  ]);
  if (deleted.length === 0) {
    throw await unchanged(env, by, id);
  }
  identityChanged(
    env,
    left.map(({ userId }) => userId)
  );
  await tellKept(env, kept);
};

/** A team and a member of it, as the client named them. */
const pairOf = (
  by: Identity,
  teamId: unknown,
  userId: unknown
): { teamId: string; userId: string } => ({
  teamId: idOf(by, teamId),
  userId: idOf(by, userId),
});

/**
 * Puts the member `userId` in team `teamId`, while they are a member who
 * may act (never a guest, someone suspended or Grasp's staff: teams are the
 * company's) and the admin still is one. Pinned there in the same batch
 * (directory-teams.ts), so the directory's read never takes them out. Put
 * in already (by the directory, say), it changes nothing but the pin.
 * Audited whenever the pin is written, so a hand pin is always explained.
 */
export const addTeamMember = async (
  env: Env,
  by: Identity,
  teamId: unknown,
  userId: unknown
): Promise<void> => {
  requireAdmin(by);
  const pair = pairOf(by, teamId, userId);
  const joinable = sql`${teamExists(pair.teamId)} AND ${memberMayAct(pair.userId)}
    AND ${isAdminNow(env, by)}`;
  const db = drizzle(env.DB);
  const key = await membershipKeyOf(pair.teamId, pair.userId);
  const [added] = await auditedBatch(env, db, [
    db
      .insert(teamMembers)
      .select(
        sql`SELECT ${crypto.randomUUID()}, ${pair.teamId}, ${pair.userId}, ${key}, ${Date.now()}
          WHERE ${joinable} AND NOT ${inTeam(pair.teamId, pair.userId)}`
      )
      .onConflictDoNothing()
      .returning({ userId: teamMembers.userId }),
    pinStatement(db, { ...pair, kept: true }, joinable),
    outboxedIfChanged(db, {
      actor: actorOf(by),
      action: "team.member.added",
      target: { type: "team", id: pair.teamId },
      detail: { userId: pair.userId, pinned: "in" },
    }),
    recount(db, pair.teamId),
  ]);
  if (added.length > 0) {
    identityChanged(env, [pair.userId]);
    return;
  }
  // In the team already, as the admin wants them: nothing to refuse.
  const now = await standing(env, by, pair.teamId, pair.userId);
  if (!(now.admin && now.team && now.person)) {
    throw refusalOf(by, now);
  }
};

/**
 * Takes the member `userId` out of team `teamId`, while they are in it and
 * the admin still is one, suspended or not. Pinned out in the same batch,
 * under the same condition (directory-teams.ts), so the directory's read
 * never puts them back, also once a suspension ends; a revocation is kept
 * for every App leaving it may take from them (`reachedLeavingTeam`).
 */
export const removeTeamMember = async (
  env: Env,
  by: Identity,
  teamId: unknown,
  userId: unknown
): Promise<void> => {
  requireAdmin(by);
  const pair = pairOf(by, teamId, userId);
  // The pin's own condition too (`pinStatement`): taken out only when
  // pinned out, as the event says.
  const leaving = sql`${inTeam(pair.teamId, pair.userId)} AND ${isAdminNow(env, by)}
    AND ${memberNotRemoved(pair.userId)}`;
  const db = drizzle(env.DB);
  const [, kept, removed] = await auditedBatch(env, db, [
    pinStatement(db, { ...pair, kept: false }, leaving),
    revocationsOf(
      db,
      reachedLeavingTeam(pair.teamId, pair.userId),
      [pair.userId],
      leaving
    ),
    db
      .delete(teamMembers)
      .where(
        and(
          eq(teamMembers.teamId, pair.teamId),
          eq(teamMembers.userId, pair.userId),
          leaving
        )
      )
      .returning({ userId: teamMembers.userId }),
    outboxedIfChanged(db, {
      actor: actorOf(by),
      action: "team.member.removed",
      target: { type: "team", id: pair.teamId },
      detail: { userId: pair.userId, pinned: "out" },
    }),
    recount(db, pair.teamId),
  ]);
  if (removed.length === 0) {
    throw await unchanged(env, by, pair.teamId, pair.userId);
  }
  identityChanged(env, [pair.userId]);
  await tellKept(env, kept);
};
