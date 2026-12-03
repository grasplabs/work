import { agentErrors } from "@grasp-os/shared/agent";
import { agentWakeInputSchema } from "@grasp-os/shared/agents";
import type { AgentWake } from "@grasp-os/shared/agents";
import { actorOf } from "@grasp-os/shared/audit";
import { requireAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { nextScheduledRun } from "@grasp-os/shared/workflows";
import { and, asc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { companyAgent } from "./agents.ts";
import { auditedBatch, outboxedIfChanged } from "./audit-outbox.ts";
import { nameableRole } from "./auth/identity.ts";
import { agentWakes } from "./db/core/schema.ts";
import { readOrganization } from "./organization.ts";

// An agent's wake-ups, as settings its page keeps: a schedule, a person it
// works for, and what to ask it each time. Agents don't work yet, so
// nothing fires them: the agents pages list, make, pause and delete them,
// and they wait for agents to work again.
//
// The ways it can fail, which the tests start from: someone who isn't the
// company's own admin making one; one for someone who isn't a member, or
// for an agent the company doesn't have; a schedule that fires every
// minute.

/** Most wake-ups one agent has. */
const wakesPerAgent = 20;

/** The shortest time between two fires of one wake-up. */
const shortestGapMs = 60 * 60 * 1000;

/** A value to insert, as a column of the select that inserts it. */
const value = <T>(literal: T, column: string) => sql<T>`${literal}`.as(column);

type WakeRow = typeof agentWakes.$inferSelect;

const wakeOf = (row: WakeRow): AgentWake => ({
  id: row.id,
  agentId: row.agentId,
  cron: row.cron,
  timeZone: row.timeZone,
  personId: row.personId,
  opening: row.opening,
  state: row.state,
  nextAt: row.nextAt?.toISOString() ?? null,
  lastAt: row.lastAt?.toISOString() ?? null,
  lastOutcome: row.lastOutcome,
});

/** When `row`'s schedule next fires after `after`; undefined for one that names no time. */
const nextOf = (
  { cron, timeZone }: Pick<WakeRow, "cron" | "timeZone">,
  after: Date
): Date | undefined => nextScheduledRun({ cron, timeZone }, after, "skip");

/**
 * Whether the schedule names a time to come and never two closer than
 * {@link shortestGapMs}, as far as its next few times show.
 */
const firesRarely = (
  schedule: Pick<WakeRow, "cron" | "timeZone">,
  now: Date
): boolean => {
  let last = nextOf(schedule, now);
  if (last === undefined) {
    return false;
  }
  for (let step = 0; step < 4; step += 1) {
    const next = nextOf(schedule, last);
    if (next === undefined) {
      return true;
    }
    if (next.getTime() - last.getTime() < shortestGapMs) {
      return false;
    }
    last = next;
  }
  return true;
};

/**
 * The schedule `said` names, in the company's time zone when it names
 * none, and when it next fires; `agent.wake_invalid` for one that names
 * no time to come or fires more often than hourly. What a wake-up is
 * checked for before anything is made of it.
 */
const wakeScheduleOf = async (
  env: Env,
  said: { cron: string; timeZone?: string | undefined },
  now = new Date()
): Promise<{ schedule: { cron: string; timeZone: string }; nextAt: Date }> => {
  const organization = await readOrganization(env);
  const schedule = {
    cron: said.cron,
    timeZone: said.timeZone ?? organization.timeZone,
  };
  const nextAt = nextOf(schedule, now);
  if (nextAt === undefined || !firesRarely(schedule, now)) {
    throw agentErrors.create("agent.wake_invalid");
  }
  return { schedule, nextAt };
};

/** The wake-up `wakeId`, or `agent.wake_unknown`. */
const requireWake = async (env: Env, wakeId: unknown): Promise<WakeRow> => {
  const row =
    typeof wakeId === "string"
      ? await drizzle(env.DB)
          .select()
          .from(agentWakes)
          .where(eq(agentWakes.id, wakeId))
          .get()
      : undefined;
  if (row === undefined) {
    throw agentErrors.create("agent.wake_unknown");
  }
  return row;
};

/** The agent `agentId`'s wake-ups, the oldest first. Its admins' alone. */
export const listAgentWakes = async (
  env: Env,
  identity: Identity,
  agentId: unknown
): Promise<AgentWake[]> => {
  requireAdmin(identity);
  if (typeof agentId !== "string") {
    throw agentErrors.create("agent.unknown");
  }
  const rows = await drizzle(env.DB)
    .select()
    .from(agentWakes)
    .where(eq(agentWakes.agentId, agentId))
    .orderBy(asc(agentWakes.madeAt), asc(agentWakes.id));
  return rows.map(wakeOf);
};

/**
 * Makes a wake-up of the agent `agentId`. Throws `agent.unknown` for an
 * agent the company doesn't have, and `agent.wake_invalid` for what isn't
 * a wake-up: a schedule that names no time to come or fires more often
 * than hourly, a person who isn't a member, no opening line, or one more
 * than an agent may have; `agent.wake_staff` for one of Grasp's staff as
 * the person it works for.
 */
export const makeAgentWake = async (
  env: Env,
  identity: Identity,
  agentId: unknown,
  input: unknown,
  now = new Date()
): Promise<AgentWake> => {
  requireAdmin(identity);
  // Never a person's own agent: it works only when its owner asks.
  const agent = await companyAgent(env, agentId);
  const parsed = agentWakeInputSchema.safeParse(input);
  if (!parsed.success) {
    throw agentErrors.create("agent.wake_invalid");
  }
  const db = drizzle(env.DB);
  const [{ schedule, nextAt }, person] = await Promise.all([
    wakeScheduleOf(env, parsed.data, now),
    nameableRole(env, parsed.data.personId),
  ]);
  if (person === undefined) {
    throw agentErrors.create("agent.wake_invalid");
  }
  // It works as the person it names: one of the company's own members,
  // never one of Grasp's staff, who are no member and are named for
  // nothing (identity.ts `nameableRole`).
  if (person === "staff") {
    throw agentErrors.create("agent.wake_staff");
  }
  const row: WakeRow = {
    id: `wake-${crypto.randomUUID()}`,
    agentId: agent.id,
    ...schedule,
    personId: parsed.data.personId,
    opening: parsed.data.opening,
    state: "on",
    nextAt,
    lastAt: null,
    lastOutcome: null,
    madeBy: identity.userId,
    madeAt: now,
    changedBy: identity.userId,
    changedAt: now,
  };
  await auditedBatch(env, db, [
    // Only while the agent has room for one more, counted in the statement
    // that inserts it: two made at once can't both be the last.
    db.insert(agentWakes).select(
      db
        .select({
          id: value(row.id, "id"),
          agentId: value(row.agentId, "agent_id"),
          cron: value(row.cron, "cron"),
          timeZone: value(row.timeZone, "time_zone"),
          personId: value(row.personId, "person_id"),
          opening: value(row.opening, "opening"),
          state: value(row.state, "state"),
          nextAt: value(nextAt.getTime(), "next_at"),
          lastAt: value(null, "last_at"),
          lastOutcome: value(null, "last_outcome"),
          madeBy: value(row.madeBy, "made_by"),
          madeAt: value(now.getTime(), "made_at"),
          changedBy: value(row.changedBy, "changed_by"),
          changedAt: value(now.getTime(), "changed_at"),
        })
        .from(sql`(SELECT 1)`)
        .where(
          sql`(SELECT count(*) FROM ${agentWakes} WHERE ${agentWakes.agentId} = ${row.agentId}) < ${wakesPerAgent}`
        )
    ),
    outboxedIfChanged(db, {
      actor: actorOf(identity),
      action: "agent.wake.made",
      target: { type: "agent", id: agent.id },
      // What it asks is the admin's own text: its length, never the text.
      detail: {
        wake: row.id,
        cron: row.cron,
        timeZone: row.timeZone,
        person: row.personId,
        openingLength: String(row.opening.length),
      },
    }),
  ]);
  const kept = await db
    .select({ id: agentWakes.id })
    .from(agentWakes)
    .where(eq(agentWakes.id, row.id))
    .get();
  if (kept === undefined) {
    // The agent had all it may have by the time this one was written.
    throw agentErrors.create("agent.wake_invalid");
  }
  return wakeOf(row);
};

/**
 * Pauses the wake-up `wakeId`, which then doesn't fire, or turns it back
 * on, from its schedule's next time. Throws `agent.wake_unknown`, and
 * `agent.wake_invalid` for what isn't a yes or no.
 */
export const setAgentWakePaused = async (
  env: Env,
  identity: Identity,
  wakeId: unknown,
  paused: unknown,
  now = new Date()
): Promise<void> => {
  requireAdmin(identity);
  if (typeof paused !== "boolean") {
    throw agentErrors.create("agent.wake_invalid");
  }
  const row = await requireWake(env, wakeId);
  const state = paused ? "paused" : "on";
  if (row.state === state) {
    // As it is already: nothing is written and nothing recorded.
    return;
  }
  const db = drizzle(env.DB);
  await auditedBatch(env, db, [
    db
      .update(agentWakes)
      .set({
        state,
        // Paused, it has no next time; on again, its schedule's next one,
        // never the ones it slept through.
        nextAt: paused ? null : (nextOf(row, now) ?? null),
        changedBy: identity.userId,
        changedAt: now,
      })
      .where(and(eq(agentWakes.id, row.id), eq(agentWakes.state, row.state))),
    outboxedIfChanged(db, {
      actor: actorOf(identity),
      action: "agent.wake.paused",
      target: { type: "agent", id: row.agentId },
      detail: { wake: row.id, paused: String(paused) },
    }),
  ]);
};

/** Deletes the wake-up `wakeId`; its chat stays its person's. Throws `agent.wake_unknown`. */
export const deleteAgentWake = async (
  env: Env,
  identity: Identity,
  wakeId: unknown
): Promise<void> => {
  requireAdmin(identity);
  const row = await requireWake(env, wakeId);
  const db = drizzle(env.DB);
  await auditedBatch(env, db, [
    db.delete(agentWakes).where(eq(agentWakes.id, row.id)),
    outboxedIfChanged(db, {
      actor: actorOf(identity),
      action: "agent.wake.deleted",
      target: { type: "agent", id: row.agentId },
      detail: { wake: row.id },
    }),
  ]);
};

/** Drops the wake-ups that work for `personId`: they are erased. */
export const dropAgentWakesFor = async (
  env: Env,
  personId: string
): Promise<void> => {
  await drizzle(env.DB)
    .delete(agentWakes)
    .where(eq(agentWakes.personId, personId));
};
