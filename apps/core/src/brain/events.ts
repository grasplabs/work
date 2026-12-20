import {
  eventsPerAddMax,
  retiredTeamsPerPage,
  wellFormedString,
} from "@grasp-os/brain/contract";
import type {
  NewEvent,
  ObservedRoutine,
  PersonEvents,
} from "@grasp-os/brain/contract";
import type { AuditEvent } from "@grasp-os/shared/audit";
import { toHex } from "@grasp-os/shared/encoding";
import { identifierMaxLength } from "@grasp-os/shared/identifier";
import { errorFields, log } from "@grasp-os/shared/log";
import { minTeamShown } from "@grasp-os/shared/onboarding";
import { permissionActionSchema } from "@grasp-os/shared/permissions";
import { eq, gt } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { memberFrom, memberReads } from "../auth/identity.ts";
import { organizationId } from "../auth/membership-sql.ts";
import { retiredTeamIds, teams } from "../db/core/schema.ts";
import { derivedHmacKey } from "../derived-keys.ts";
import { sharedPersonErasureSchema } from "./erasure.ts";
import { teamGroup } from "./readers.ts";
import type { ReaderEnv } from "./readers.ts";
import { teamsOfAtLeast } from "./share-audiences.ts";
import { changeSchema } from "./source-keys.ts";
import { brain } from "./stores.ts";
import type { BrainEnv } from "./stores.ts";
import { checked, idSchema, teamPrefix } from "./validation.ts";

// Events (GRA-1763): what happened in people's work, kept by the Brain to
// find routines in, never read back by anyone (@grasp-os/brain's
// events.ts). A producer names the person who did a step; core turns them
// into their teams here, from its own records read now, and hands the
// Brain only those teams' groups, never the person. The ways an event
// could still point at one person, and how each is closed:
//
// - A small team's events are its few people's trail: an event is kept
//   only for a team of at least `minTeamShown` current members now, the
//   floor every figure about people holds to. A smaller team, no team, or
//   someone no longer a member, gives none, so a person's erasure has
//   nothing of theirs to find.
// - A row joined back to the audit log, or an item to its system: the
//   event's key is a MAC of the producer's key (for a call, its audit
//   event's id) and the team, and the item a MAC of its ID, each under a
//   key of core's own (`derivedHmacKey`), so whoever holds the Brain's
//   rows alone can't compute either.
// - A call pinned by its time: the Brain keeps each to the hour.
// - Figures from five events of one person, and events outliving their
//   person: each event carries who took it as a MAC of the person and the
//   team under a third key (`eventWhoPurpose`), so figures can count
//   distinct people, no tag can be computed or matched to a person
//   without core's key (one person's tags in two teams differ, though one
//   call's events in each of their teams co-occur), and a person's
//   erasure finds and deletes their events in every team
//   (`erasePersonShared`). A member removed but not erased keeps theirs, as
//   history.
// - A drain that read a person's teams before their erasure writing after
//   it: the erasure closes their tags in the Brain, which then refuses an
//   event under one.
// - A rotated auth secret, after which no erasure could compute the old
//   tags: each call names its key (`eventKeyIdLabel`), and the Brain drops
//   every event and closed tag made under another.
//
// The Brain deletes every event past its time on core's clock
// (`expireEvents`).

/** What the key of each event's MAC is derived for (`derivedHmacKey`). */
const eventKeyPurpose = "grasp-os/brain-event-key/v1";

/** What the key of each event item's MAC is derived for (`derivedHmacKey`). */
const eventItemPurpose = "grasp-os/brain-event-item/v1";

/** What the key of each event's tag of who took it is derived for (`derivedHmacKey`). */
const eventWhoPurpose = "grasp-os/brain-event-who/v1";

const observedStepSchema = z.strictObject({
  /** The producer's key for the step, the same on every retry. */
  key: changeSchema,
  personId: idSchema,
  /** What kind of step: a connection's action, as connect bounds it. */
  step: permissionActionSchema,
  /** The system it was in: its connector, as connect's catalog names it. */
  system: wellFormedString().min(1).max(identifierMaxLength),
  /** Whether it changed something in that system. */
  writes: z.boolean(),
  item: wellFormedString().min(1).nullable(),
  at: z.date(),
});

/**
 * One step a person took, as a producer hands it to `recordEvents`: its
 * key, the same on every retry; who took it, turned into their teams and
 * never kept; what kind of step (a connection's action); the ID of the
 * item it was on as its system names it, or null; and when, which the
 * Brain keeps to the hour.
 */
export type ObservedStep = z.infer<typeof observedStepSchema>;

/** `text`'s HMAC-SHA256 under `key`, in hex. */
const macOf = async (key: CryptoKey, text: string): Promise<string> =>
  toHex(
    new Uint8Array(
      await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(text))
    )
  );

/**
 * What names the keys events are made under, for the Brain (`keyId`): a
 * MAC of this under the `who` key, which identifies the key without
 * revealing it. The three event keys derive from the same secret, so one
 * id stands for all three; when it changes, the Brain drops what was made
 * under the old ones (its events.ts `underKey`).
 */
const eventKeyIdLabel = "grasp-os/brain-event-key-id";

/** `personId`'s tag in team `team` (a group, `teamGroup`), under `whoKey`. */
const whoOf = async (
  whoKey: CryptoKey,
  personId: string,
  team: string
): Promise<string> => await macOf(whoKey, JSON.stringify([personId, team]));

/**
 * Keeps `steps` as the Brain's events, one per team each person is in
 * now that has at least `minTeamShown` current members: safe to repeat,
 * as each is kept once by its key and team. Server-side, for producers
 * alone: nothing answers them back.
 */
export const recordEvents = async (
  env: BrainEnv & ReaderEnv & Pick<Env, "BETTER_AUTH_SECRET">,
  steps: readonly ObservedStep[]
): Promise<void> => {
  const observed = checked(z.array(observedStepSchema), steps);
  const db = drizzle(env.DB);
  const teamsOf = new Map<string, string[]>();
  for (const personId of new Set(observed.map((step) => step.personId))) {
    // oxlint-disable-next-line no-await-in-loop -- one person at a time
    const [membership, memberTeams] = await db.batch(
      memberReads(env, db, personId)
    );
    const member = memberFrom(personId, membership, memberTeams);
    teamsOf.set(personId, member?.teams.map(({ id }) => id) ?? []);
  }
  const large = await teamsOfAtLeast(
    env.DB,
    [...new Set([...teamsOf.values()].flat())],
    minTeamShown
  );
  const [keyKey, itemKey, whoKey] = await Promise.all([
    derivedHmacKey(env, eventKeyPurpose, ["sign"]),
    derivedHmacKey(env, eventItemPurpose, ["sign"]),
    derivedHmacKey(env, eventWhoPurpose, ["sign"]),
  ]);
  const events: NewEvent[] = [];
  for (const { key, personId, step, system, writes, item, at } of observed) {
    // oxlint-disable-next-line no-await-in-loop -- one MAC at a time
    const marked = item === null ? null : await macOf(itemKey, item);
    for (const teamId of teamsOf.get(personId) ?? []) {
      if (large.has(teamId)) {
        const team = teamGroup(teamId);
        events.push({
          // oxlint-disable-next-line no-await-in-loop -- one MAC at a time
          key: await macOf(keyKey, JSON.stringify([key, team])),
          team,
          step,
          system,
          writes,
          item: marked,
          // oxlint-disable-next-line no-await-in-loop -- one MAC at a time
          who: await whoOf(whoKey, personId, team),
          at: at.toISOString(),
        });
      }
    }
  }
  for (let start = 0; start < events.length; start += eventsPerAddMax) {
    // oxlint-disable-next-line no-await-in-loop -- one page at a time
    await brain(env).addEvents({
      // oxlint-disable-next-line no-await-in-loop -- one page at a time
      keyId: await macOf(whoKey, eventKeyIdLabel),
      events: events.slice(start, start + eventsPerAddMax),
    });
  }
};

/**
 * `personId`'s events for their erasure: their tag in each of the
 * organization's teams, as core keeps them now (they may have left one),
 * under core's key now. Read live and retired IDs in one statement so
 * even a deletion whose cleanup is still owed cannot hide a tag from
 * this erasure or its replay after a restore.
 */
const eventsOfPerson = async (
  env: Env,
  personId: string
): Promise<PersonEvents | undefined> => {
  const db = drizzle(env.DB);
  const teamRows = await db
    .select({ id: teams.id })
    .from(teams)
    .where(eq(teams.organizationId, organizationId))
    .union(db.select({ id: retiredTeamIds.id }).from(retiredTeamIds));
  if (teamRows.length === 0) {
    return undefined;
  }
  const whoKey = await derivedHmacKey(env, eventWhoPurpose, ["sign"]);
  const who = await Promise.all(
    teamRows.map(async ({ id }) => await whoOf(whoKey, personId, teamGroup(id)))
  );
  return { keyId: await macOf(whoKey, eventKeyIdLabel), who };
};

/**
 * Erases from the shared store, for an admin's erasure of the member
 * `personId`, what the Brain derived about them and what is in their own
 * word, and keeps the company's documents, even where their text names
 * them (decided 16 November, GRA-1747: how the plan's "removes their
 * personal content everywhere" reads for what others may read). Which
 * entity is theirs is decided on `email` alone, the address their
 * sign-in verified, never on a name (the Brain's people.ts). With it, the
 * events of the steps they took (GRA-1763), by their tag in each team
 * (`eventsOfPerson`). Hidden from every read once it returns, and in the
 * Brain's ledger, so a restore of its storage can't bring any of it back;
 * deleted by the Brain's tick. Safe to repeat: the same person is the
 * same erasure, its email and events the first call's. One that throws
 * must be repeated.
 */
export const erasePersonShared = async (
  env: Env,
  erased: { personId: string; email: string | null }
): Promise<void> => {
  const { personId, email } = checked(sharedPersonErasureSchema, erased);
  const events = await eventsOfPerson(env, personId);
  await brain(env).erasePersonShared({
    person: personId,
    identifiers: email === null ? [] : [{ type: "email", value: email }],
    reason: "person_erased",
    ...(events === undefined ? {} : { events }),
  });
};

/** The deletion hook closes just this team without advancing the clock's cursor. */
export const retireTeamEvents = async (
  env: BrainEnv,
  teamId: string
): Promise<void> => {
  await brain(env).retireEventTeams([teamGroup(teamId)]);
};

/**
 * Commit retention before touching D1. Walk the deletion trigger's permanent
 * IDs one page per minute, starting over at the end so a missed hook, an ID
 * inserted behind the cursor or a restored store is covered on the next pass.
 */
export const expireEvents = async (
  env: BrainEnv & Pick<Env, "DB">
): Promise<void> => {
  const store = brain(env);
  const after = await store.expireEvents();
  const retired = await drizzle(env.DB)
    .select()
    .from(retiredTeamIds)
    .where(after === null ? undefined : gt(retiredTeamIds.id, after))
    .orderBy(retiredTeamIds.id)
    .limit(retiredTeamsPerPage);
  if (retired.length > 0 || after !== null) {
    await store.retireEventTeams(
      retired.map(({ id }) => teamGroup(id)),
      retired.length === retiredTeamsPerPage
        ? (retired.at(-1)?.id ?? null)
        : null
    );
  }
};

/**
 * The routines seen in the teams' activity now (GRA-1764), each team by
 * its id: each full sequence completed by at least `minTeamShown` distinct
 * people of that team, as the Brain holds it in its read (@grasp-os/
 * brain's routines-observed.ts). Worked out at each call, never
 * kept. For admins' opportunities (opportunities.ts).
 */
export const observedRoutinesOf = async (
  env: BrainEnv
): Promise<SeenInTeam[]> => {
  const routines = await brain(env).observedRoutines();
  return routines.flatMap((routine) =>
    routine.team.startsWith(teamPrefix)
      ? [{ ...routine, team: routine.team.slice(teamPrefix.length) }]
      : []
  );
};

/** A routine seen in a team's activity (`observedRoutinesOf`): the team by its id. */
export type SeenInTeam = ObservedRoutine;

// The tool calls made through Grasp, as the Brain's events (GRA-1763):
// every call connect carries out is in its audit outbox as a
// `connection.call` event, which core drains (audit-drains.ts), so each
// call a person's agent or App made for them becomes a step of theirs,
// which core keeps for their teams (`recordEvents`). What
// is kept of a call, and what not:
//
// - Only a call that went through (`ok`), made for a person: never one
//   answered from an earlier one (a repeat), and never an independent
//   workflow's, which runs as the system, for no one's team.
// - The step is the call's action, in the system its connector is
//   (`provider`), and whether it changed something there (`sideEffect`).
//   Never its connection: a person's own connection names that person.
//   Never its input or its answer.
// - No item: what a call names as read is a record for a native tool,
//   but for a connector's its connector and tool (connect's policy.ts
//   `withProvenance`), which no item is. This also distinguishes a call
//   that only reads from a passive sync change, which carries an item.
// - Keyed by its audit event, so a drain that runs twice keeps it once.

/** The step a drained audit event is, if it is a call made for a person. */
const stepOf = (event: AuditEvent): ObservedStep[] => {
  const { detail } = event;
  if (
    event.source !== "connect" ||
    event.action !== "connection.call" ||
    detail.outcome !== "ok" ||
    detail.replayed === true ||
    detail.subjectType === "workflow" ||
    typeof detail.onBehalfOf !== "string" ||
    typeof detail.action !== "string" ||
    typeof detail.provider !== "string"
  ) {
    return [];
  }
  return [
    {
      key: event.id,
      personId: detail.onBehalfOf,
      step: detail.action,
      system: detail.provider,
      writes: detail.sideEffect === true,
      item: null,
      at: new Date(event.at),
    },
  ];
};

/**
 * Keeps the calls among `events` (connect's, as the log took them) as the
 * Brain's events. Never fails the drain: a failure is logged, and the
 * events it would have kept are not kept.
 */
export const recordCallEvents = async (
  env: Env,
  events: readonly AuditEvent[]
): Promise<void> => {
  const steps = events.flatMap(stepOf);
  if (steps.length === 0) {
    return;
  }
  try {
    await recordEvents(env, steps);
  } catch (error) {
    log.error("brain.events.record_failed", errorFields(error));
  }
};

/** The team is already gone. The clock repeats this even if the hook never ran. */
export const teamEventsDeleted = async (
  env: Env,
  teamId: string
): Promise<void> => {
  try {
    await retireTeamEvents(env, teamId);
  } catch (error) {
    log.error("brain.events.retirement_failed", errorFields(error));
  }
};
