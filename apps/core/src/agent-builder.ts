import type {
  Agent,
  AgentDetails,
  AgentSettings,
} from "@grasp-os/shared/agents";
import { companyToolClasses } from "@grasp-os/shared/company-tool-classes";
import { requireAdmin } from "@grasp-os/shared/roles";
import { and, asc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { agentAudienceOf } from "./agent-reach.ts";
import { wakeOf } from "./agent-wakes.ts";
import {
  agentOfRow,
  changeableAgent,
  firstAgentId,
  readAgent,
} from "./agents.ts";
import type { Member } from "./auth/identity.ts";
import {
  agentApps,
  agentDocuments,
  agentReach,
  agents,
  agentToolClasses,
  agentWakes,
} from "./db/core/schema.ts";
import { audienceOf, off } from "./tool-classes.ts";

/** Every agent of the company, the first one first, then by name: never a person's own. */
const listAgents = async (env: Env): Promise<Agent[]> => {
  const [first, rows] = await Promise.all([
    readAgent(env, firstAgentId),
    drizzle(env.DB)
      .select()
      .from(agents)
      .where(and(ne(agents.id, firstAgentId), isNull(agents.ownerId)))
      .orderBy(asc(sql`lower(${agents.name})`), asc(agents.id)),
  ]);
  return [
    ...(first === undefined ? [] : [first]),
    // Never one an admin deleted, whose row stays.
    ...rows.flatMap((row) => agentOfRow(row) ?? []),
  ];
};

/** The agents that are `userId`'s own, by name: never one they deleted. */
export const listOwnAgents = async (
  env: Pick<Env, "DB">,
  userId: string
): Promise<Agent[]> => {
  const rows = await drizzle(env.DB)
    .select()
    .from(agents)
    .where(eq(agents.ownerId, userId))
    .orderBy(asc(sql`lower(${agents.name})`), asc(agents.id));
  return rows.flatMap((row) => agentOfRow(row) ?? []);
};

/**
 * Whom an agent reaches and for whom it has each class, from its rows. A
 * class or a reach without a row reads as the layer above it, as the
 * gates read it (agent-reach.ts); one that can't be read, as nobody.
 */
const settingsOf = (
  whole: typeof agentReach.$inferSelect | undefined,
  rows: readonly (typeof agentToolClasses.$inferSelect)[]
): AgentSettings => {
  const stored = new Map(rows.map((row) => [row.toolClass, row]));
  return {
    on: whole?.on ?? true,
    audience:
      whole === undefined ? { who: "everyone" } : agentAudienceOf(whole),
    classes: companyToolClasses.map((toolClass) => {
      const row = stored.get(toolClass);
      return {
        toolClass,
        audience:
          row === undefined || row.who === "asClass"
            ? { who: "asClass" }
            : (audienceOf(row) ?? off),
      };
    }),
  };
};

/**
 * `agent` with its settings and wake-ups, from its rows: none for a
 * person's own, which has neither, and no settings for the first agent,
 * whose are Settings › Chat apps'.
 */
const detailsOf = (
  agent: Agent,
  reach: typeof agentReach.$inferSelect | undefined,
  classes: readonly (typeof agentToolClasses.$inferSelect)[],
  wakes: readonly (typeof agentWakes.$inferSelect)[]
): AgentDetails =>
  agent.ownerId === null
    ? {
        ...agent,
        settings: agent.id === firstAgentId ? null : settingsOf(reach, classes),
        wakes: wakes.map(wakeOf),
      }
    : { ...agent, settings: null, wakes: [] };

/** Wake-ups the oldest first, as an agent's pages list them. */
const oldestFirst = [asc(agentWakes.madeAt), asc(agentWakes.id)];

/**
 * Every agent of the company, as `listAgents` has them, each with whom it
 * reaches and its wake-ups, for its admins: each table read once for all
 * of them, never once an agent. Only the company's agents have such rows:
 * a deleted agent's reach and classes stay, so those two
 * are read for the agents still there; its wake-ups are deleted with it.
 */
export const listAgentDetails = async (
  env: Env,
  identity: Member
): Promise<AgentDetails[]> => {
  requireAdmin(identity);
  const db = drizzle(env.DB);
  const kept = db
    .select({ id: agents.id })
    .from(agents)
    .where(and(isNull(agents.ownerId), ne(agents.state, "deleted")));
  const [listed, reach, classes, wakes] = await Promise.all([
    listAgents(env),
    db.select().from(agentReach).where(inArray(agentReach.agentId, kept)),
    db
      .select()
      .from(agentToolClasses)
      .where(inArray(agentToolClasses.agentId, kept)),
    db
      .select()
      .from(agentWakes)
      .orderBy(...oldestFirst),
  ]);
  const reachOf = new Map(reach.map((row) => [row.agentId, row]));
  const classesOf = Map.groupBy(classes, (row) => row.agentId);
  const wakesOf = Map.groupBy(wakes, (row) => row.agentId);
  return listed.map((agent) =>
    detailsOf(
      agent,
      reachOf.get(agent.id),
      classesOf.get(agent.id) ?? [],
      wakesOf.get(agent.id) ?? []
    )
  );
};

/**
 * The agent `agentId` with whom it reaches and its wake-ups, for whoever
 * may change it (`changeableAgent`): its owner, or the company's admins
 * for one of the company's. Refused as `changeableAgent` refuses.
 */
export const readAgentDetails = async (
  env: Env,
  identity: Member,
  agentId: unknown
): Promise<AgentDetails> => {
  const agent = await changeableAgent(env, identity, agentId);
  if (agent.ownerId !== null) {
    return detailsOf(agent, undefined, [], []);
  }
  const db = drizzle(env.DB);
  // The first agent's settings are Settings › Chat apps': none to read here.
  const settled = agent.id !== firstAgentId;
  const [reach, classes, wakes] = await Promise.all([
    settled
      ? db
          .select()
          .from(agentReach)
          .where(eq(agentReach.agentId, agent.id))
          .get()
      : undefined,
    settled
      ? db
          .select()
          .from(agentToolClasses)
          .where(eq(agentToolClasses.agentId, agent.id))
      : [],
    db
      .select()
      .from(agentWakes)
      .where(eq(agentWakes.agentId, agent.id))
      .orderBy(...oldestFirst),
  ]);
  return detailsOf(agent, reach, classes, wakes);
};

/**
 * Drops the agents that are `personId`'s own, with their documents: they
 * are erased. Their rows go whole, the ones they deleted included, which
 * name them too.
 */
export const dropOwnAgentsOf = async (
  env: Pick<Env, "DB">,
  personId: string
): Promise<void> => {
  const db = drizzle(env.DB);
  const own = db
    .select({ id: agents.id })
    .from(agents)
    .where(eq(agents.ownerId, personId));
  await db.batch([
    db.delete(agentDocuments).where(inArray(agentDocuments.agentId, own)),
    db.delete(agentApps).where(inArray(agentApps.agentId, own)),
    db.delete(agents).where(eq(agents.ownerId, personId)),
  ]);
};
