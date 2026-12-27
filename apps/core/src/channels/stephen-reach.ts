import { agentErrors } from "@grasp-os/shared/agent";
import { actorOf } from "@grasp-os/shared/audit";
import { chatPlatformSchema } from "@grasp-os/shared/chat-platforms";
import { connectionErrors } from "@grasp-os/shared/connections-api";
import { requireAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import {
  placeAudienceSchema,
  stephenPlaces as alwaysShown,
} from "@grasp-os/shared/stephen-reach";
import type {
  PlaceAudience,
  StephenFor,
  StephenPlaceSetting,
  StephenReach,
} from "@grasp-os/shared/stephen-reach";
import { toolClassAudienceSchema } from "@grasp-os/shared/tool-classes";
import type { ToolClassAudience } from "@grasp-os/shared/tool-classes";
import { asc, eq, or, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { auditedBatch, outboxedIfChanged } from "../audit/outbox.ts";
import { organizationId } from "../auth/membership-sql.ts";
import {
  audienceOf,
  off,
  storedOf,
  storedTeamsSchema,
  takesIn,
} from "../connections/tool-classes.ts";
import { stephenPlaces, stephenReach, teams } from "../db/core/schema.ts";
import { inList } from "../db/d1.ts";
import { insertWhere } from "../db/insert-where.ts";
import { requireStillAdmin, stillAdminSql } from "../organization/admin.ts";

// Settings › Chat apps (GRA-727): the one place that says who can reach the
// company's assistant in its chat apps and what he may do for whom. Not
// the onboarding interviewer, also called Stephen: this is the assistant
// people chat with in Teams and the other chat apps.
//
// Two layers, the second only narrowing the first:
// - Stephen as a whole: on or off in every chat app, and who may reach
//   him (nobody, everyone, or some teams).
// - Each place (a chat platform, by its adapter's name): who reaches him
//   there, as for Stephen or fewer, and whether he does things there or
//   only answers.
// What he may do with each tool of a suite or a connector is chosen on
// each connection's page (connections/tool-classes.ts `toolChoiceGate`,
// GRA-2383).
//
// The chat door asks `stephenFor` on every message, before it reads it,
// so a change of who reaches him holds from the next message on. Whether
// he acts is asked again where each change begins (`requireActs`), never
// carried there from the door, so that one holds at once: in the middle of
// a turn, and for a card that already waits. What he remembers of what a
// person tells him (chat/assistant/remember.ts) goes on where he only answers:
// it is that person's alone, shown to them and theirs to undo.
//
// Admins change these settings, and every change is audited; one that
// changes nothing records nothing. The ways it can fail, which the tests
// start from: a place or an app reaching more people than Stephen or the
// class; someone outside the audience reaching him; a change made, held or
// offered from a place where he only answers; a change that puts back what
// another admin changed beside it; a change left unaudited or made by
// someone who isn't the company's admin.

/** The one row Stephen as a whole has. */
const stephenId = "stephen";

/** Stephen as a whole until an admin changes him: on, for everyone. */
const defaultReach = { on: true, audience: { who: "everyone" } } as const;

/** A place until an admin changes it: as for Stephen, and he acts there. */
const defaultPlace = { audience: { who: "asStephen" }, acts: true } as const;

const reachChangeSchema = z
  .object({
    on: z.boolean().optional(),
    audience: toolClassAudienceSchema.optional(),
  })
  .refine(({ on, audience }) => on !== undefined || audience !== undefined);
const placeChangeSchema = z.object({
  audience: placeAudienceSchema.optional(),
  acts: z.boolean().optional(),
});

/** A stored place or app class audience, or off when it can't be read. */
const narrowingOf = <Kept extends string>(
  row: { who: string; teams: string },
  kept: Kept
): ToolClassAudience | { who: Kept } =>
  row.who === kept ? { who: kept } : (audienceOf(row) ?? off);

/** Refuses teams the company doesn't have. */
export const requireKnownTeams = async (
  env: Env,
  stored: string
): Promise<void> => {
  const teamIds = storedTeamsSchema.parse(JSON.parse(stored));
  if (teamIds.length === 0) {
    return;
  }
  const known = await drizzle(env.DB)
    .select({ id: teams.id })
    .from(teams)
    .where(inList(teams.id, teamIds));
  if (known.length !== teamIds.length) {
    throw connectionErrors.create("connection.invalid");
  }
};

/** An audience as stored, `kept` (`asStephen`, `asClass`) as it is. */
export const storedNarrowing = (
  audience: ToolClassAudience | { who: string }
): { who: string; teams: string } => {
  const parsed = toolClassAudienceSchema.safeParse(audience);
  return parsed.success
    ? storedOf(parsed.data)
    : { who: audience.who, teams: "[]" };
};

/** Each change's teams, as an audit event's flat detail. */
export const teamsDetail = (stored: string): Record<string, string> =>
  Object.fromEntries(
    storedTeamsSchema
      .parse(JSON.parse(stored))
      .map((team, index) => [`team${index + 1}`, team])
  );

/** Settings › Chat apps as the company has it now, for admins to read. */
export const readStephenReach = async (env: Env): Promise<StephenReach> => {
  const db = drizzle(env.DB);
  const [whole, places, companyTeams] = await Promise.all([
    db.select().from(stephenReach).where(eq(stephenReach.id, stephenId)).get(),
    db.select().from(stephenPlaces),
    db
      .select({ teamId: teams.id, name: teams.name })
      .from(teams)
      .where(eq(teams.organizationId, organizationId))
      .orderBy(asc(teams.name), asc(teams.id)),
  ]);
  const storedPlaces = new Map(places.map((row) => [row.place, row]));
  const placeNames = [
    ...new Set([...alwaysShown, ...storedPlaces.keys()]),
  ].toSorted();
  return {
    on: whole?.on ?? defaultReach.on,
    audience:
      whole === undefined ? defaultReach.audience : (audienceOf(whole) ?? off),
    changedBy: whole?.changedBy ?? null,
    changedAt: whole?.changedAt.toISOString() ?? null,
    places: placeNames.map((place): StephenPlaceSetting => {
      const row = storedPlaces.get(place);
      return row === undefined
        ? { place, ...defaultPlace, changedBy: null, changedAt: null }
        : {
            place,
            audience: narrowingOf(row, "asStephen"),
            acts: row.acts,
            changedBy: row.changedBy,
            changedAt: row.changedAt.toISOString(),
          };
    }),
    teams: companyTeams,
  };
};

/**
 * Turns Stephen on or off in every chat app, or says who may reach him;
 * what is left out stays as it is. Throws `connection.invalid` for neither,
 * an audience that isn't one, or a team the company doesn't have.
 */
export const setStephenReach = async (
  env: Env,
  identity: Identity,
  on: unknown,
  audience: unknown
): Promise<void> => {
  requireAdmin(identity);
  const parsed = reachChangeSchema.safeParse({ on, audience });
  if (!parsed.success) {
    throw connectionErrors.create("connection.invalid");
  }
  const stored =
    parsed.data.audience === undefined
      ? undefined
      : storedOf(parsed.data.audience);
  if (stored !== undefined) {
    await requireKnownTeams(env, stored.teams);
  }
  const changed = { changedBy: identity.userId, changedAt: new Date() };
  const next = {
    on: parsed.data.on ?? sql`${stephenReach.on}`,
    who: stored?.who ?? sql`${stephenReach.who}`,
    teams: stored?.teams ?? sql`${stephenReach.teams}`,
  };
  const db = drizzle(env.DB);
  const [written] = await auditedBatch(env, db, [
    insertWhere(
      db,
      stephenReach,
      {
        id: stephenId,
        on: parsed.data.on ?? defaultReach.on,
        ...(stored ?? storedOf(defaultReach.audience)),
        ...changed,
      },
      stillAdminSql(env, identity)
    ).onConflictDoUpdate({
      target: stephenReach.id,
      set: { ...next, ...changed },
      setWhere: or(
        sql`${stephenReach.on} IS NOT ${next.on}`,
        sql`${stephenReach.who} IS NOT ${next.who}`,
        sql`${stephenReach.teams} IS NOT ${next.teams}`
      ),
    }),
    outboxedIfChanged(db, {
      actor: actorOf(identity),
      action: "stephen.reach.changed",
      target: { type: "stephen", id: stephenId },
      detail: {
        ...(parsed.data.on === undefined ? {} : { on: String(parsed.data.on) }),
        ...(stored === undefined
          ? {}
          : { who: stored.who, ...teamsDetail(stored.teams) }),
      },
    }),
  ]);
  if (written.meta.changes === 0) {
    await requireStillAdmin(env, identity);
  }
};

/**
 * Narrows who reaches Stephen in `place`, or says whether he acts there;
 * what is left out stays as it is. With neither, adds the place as it comes
 * (`defaultPlace`) unless it has a row. Throws `connection.invalid` for a
 * place, audience or team that isn't one.
 */
export const setStephenPlace = async (
  env: Env,
  identity: Identity,
  place: unknown,
  audience: unknown,
  acts: unknown
): Promise<void> => {
  requireAdmin(identity);
  const parsedPlace = chatPlatformSchema.safeParse(place);
  const parsed = placeChangeSchema.safeParse({ audience, acts });
  if (!(parsedPlace.success && parsed.success)) {
    throw connectionErrors.create("connection.invalid");
  }
  const stored =
    parsed.data.audience === undefined
      ? undefined
      : {
          who: parsed.data.audience.who,
          teams: storedNarrowing(parsed.data.audience).teams,
        };
  if (stored !== undefined) {
    await requireKnownTeams(env, stored.teams);
  }
  const changed = { changedBy: identity.userId, changedAt: new Date() };
  const next = {
    who: stored?.who ?? sql`${stephenPlaces.who}`,
    teams: stored?.teams ?? sql`${stephenPlaces.teams}`,
    acts: parsed.data.acts ?? sql`${stephenPlaces.acts}`,
  };
  const db = drizzle(env.DB);
  const [written] = await auditedBatch(env, db, [
    insertWhere(
      db,
      stephenPlaces,
      {
        place: parsedPlace.data,
        ...(stored ?? { who: defaultPlace.audience.who, teams: "[]" }),
        acts: parsed.data.acts ?? defaultPlace.acts,
        ...changed,
      },
      stillAdminSql(env, identity)
    ).onConflictDoUpdate({
      target: stephenPlaces.place,
      set: { ...next, ...changed },
      setWhere: or(
        sql`${stephenPlaces.who} IS NOT ${next.who}`,
        sql`${stephenPlaces.teams} IS NOT ${next.teams}`,
        sql`${stephenPlaces.acts} IS NOT ${next.acts}`
      ),
    }),
    outboxedIfChanged(db, {
      actor: actorOf(identity),
      action: "stephen.place.changed",
      target: { type: "stephen_place", id: parsedPlace.data },
      detail: {
        place: parsedPlace.data,
        ...(stored === undefined
          ? {}
          : { who: stored.who, ...teamsDetail(stored.teams) }),
        ...(parsed.data.acts === undefined
          ? {}
          : { acts: String(parsed.data.acts) }),
      },
    }),
  ]);
  if (written.meta.changes === 0) {
    await requireStillAdmin(env, identity);
  }
};

/**
 * What Stephen does for `userId` in `place`, as Settings › Chat apps has it
 * now: for the chat door to ask on every message, before it reads it, and
 * for `requireActs`. He
 * reaches them only while he is on, they are in his audience and in the
 * place's; he acts for them only where the place lets him.
 */
export const stephenFor = async (
  env: Env,
  userId: string,
  place: string
): Promise<StephenFor> => {
  const db = drizzle(env.DB);
  const [whole, row] = await Promise.all([
    db.select().from(stephenReach).where(eq(stephenReach.id, stephenId)).get(),
    db.select().from(stephenPlaces).where(eq(stephenPlaces.place, place)).get(),
  ]);
  const on = whole?.on ?? defaultReach.on;
  const audience: ToolClassAudience =
    whole === undefined ? defaultReach.audience : (audienceOf(whole) ?? off);
  const placeAudience: PlaceAudience =
    row === undefined ? defaultPlace.audience : narrowingOf(row, "asStephen");
  const reaches =
    on &&
    (await takesIn(env, audience, userId)) &&
    (placeAudience.who === "asStephen" ||
      (await takesIn(env, placeAudience, userId)));
  return { reaches, acts: reaches && (row?.acts ?? defaultPlace.acts) };
};

/**
 * Refuses (`agent.answers_only`) a change for `userId` from `place`, a
 * chat app, unless Stephen does things for them there now.
 * Asked as each change begins and again as it is confirmed. Refused too when
 * `place` is missing or can't be a chat app's name; one no admin changed
 * lets him act (`defaultPlace`).
 */
export const requireActs = async (
  env: Env,
  userId: string,
  place: string | undefined
): Promise<void> => {
  const known = chatPlatformSchema.safeParse(place);
  const { acts } = known.success
    ? await stephenFor(env, userId, known.data)
    : { acts: false };
  if (!acts) {
    throw agentErrors.create("agent.answers_only");
  }
};

/**
 * Whether Stephen is on, `place` lets him do things and neither is set to
 * nobody, as a statement runs: for one that admits a change after
 * `requireActs` let it through. Whether the person is in the teams he is
 * narrowed to, only `requireActs` checks.
 */
export const actsAsItRuns = (place: string) =>
  sql`NOT EXISTS (SELECT 1 FROM ${stephenReach} WHERE ${stephenReach.id} = ${stephenId} AND (${stephenReach.on} = 0 OR ${stephenReach.who} = 'nobody'))
    AND NOT EXISTS (SELECT 1 FROM ${stephenPlaces} WHERE ${stephenPlaces.place} = ${place} AND (${stephenPlaces.acts} = 0 OR ${stephenPlaces.who} = 'nobody'))`;
