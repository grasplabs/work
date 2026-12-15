import { agentErrors } from "@grasp-os/shared/agent";
import { ownAgentsMax } from "@grasp-os/shared/agent-limits";
import { agentAudienceSchema, agentInputSchema } from "@grasp-os/shared/agents";
import type {
  Agent,
  AgentDetails,
  AgentSaid,
  AgentSettings,
} from "@grasp-os/shared/agents";
import { actorOf } from "@grasp-os/shared/audit";
import {
  companyToolClasses,
  companyToolClassSchema,
} from "@grasp-os/shared/connect";
import { requireAdmin, roleErrors } from "@grasp-os/shared/roles";
import { appClassAudienceSchema } from "@grasp-os/shared/stephen-reach";
import {
  and,
  asc,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  sql,
} from "drizzle-orm";
import type { SQLWrapper } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { agentAudienceOf } from "./agent-reach.ts";
import { wakeOf } from "./agent-wakes.ts";
import {
  agentOfRow,
  changeableAgent,
  companyAgent,
  firstAgentId,
  readAgent,
} from "./agents.ts";
import { auditedBatch, outboxedIfChanged } from "./audit-outbox.ts";
import type { Member } from "./auth/identity.ts";
import { activeMember } from "./auth/membership-sql.ts";
import {
  agentApps,
  agentDocuments,
  agentReach,
  agents,
  agentToolClasses,
  agentWakes,
} from "./db/core/schema.ts";
import { insertWhere } from "./db/insert-where.ts";
import { modelSettings } from "./models.ts";
import { ownAgentsOn, ownAgentsOnSql } from "./own-agents-switch.ts";
import {
  requireKnownTeams,
  storedNarrowing,
  teamsDetail,
} from "./stephen-reach.ts";
import { audienceOf, off, storedOf } from "./tool-classes.ts";

// The agent builder, as core keeps it: the company's admins making an
// agent, changing what it is called, pausing it, and saying whom
// it reaches and for whom it has each class of tools (agent-reach.ts).
//
// An agent starts with nothing. Making one writes, in the same batch as
// the agent itself, that it reaches nobody and has every class for
// nobody: a missing row would read as the layer above it (agent-reach.ts),
// so no agent exists, even for a moment, that answers people or acts for
// them before an admin said so. What the company has off stays off
// whatever an agent's row says: the class gate asks the company first.
//
// The company's own admins change agents, and every
// change is audited; one that changes nothing records nothing. What an
// agent is told is its instruction file in the Brain, saved and audited
// as instruction files are (instruction-files.ts), never here.
//
// The ways it can fail, which the tests start from: an agent that
// answers or acts before an admin gave it anyone; someone who isn't the
// company's own admin making or changing one; two agents under one name;
// the first agent's reach changed here, around Settings › Stephen; a
// change to an agent the company doesn't have; a change left unaudited.

/** What an admin said of an agent, or `agent.record_invalid`. */
const inputOf = (input: unknown): AgentSaid => {
  const parsed = agentInputSchema.safeParse(input);
  if (!parsed.success) {
    throw agentErrors.create("agent.record_invalid");
  }
  return parsed.data;
};

/**
 * A name as two agents may not share it: the same letters in any
 * capitalisation and any way of writing an accent are one name.
 */
const agentNameKey = (name: string): string =>
  name.normalize("NFKC").toLowerCase();

/** Refuses `name` when an agent other than `agentId` answers to it. */
const requireNameFree = async (
  env: Env,
  name: string,
  agentId: string
): Promise<void> => {
  const key = agentNameKey(name);
  const [taken, first] = await Promise.all([
    drizzle(env.DB)
      .select({ id: agents.id })
      .from(agents)
      .where(and(eq(agents.nameKey, key), ne(agents.id, agentId)))
      .get(),
    // The first agent's name while it has no row of its own.
    agentId === firstAgentId ? undefined : readAgent(env, firstAgentId),
  ]);
  if (
    taken !== undefined ||
    (first !== undefined && agentNameKey(first.name) === key)
  ) {
    throw agentErrors.create("agent.name_taken");
  }
};

/**
 * Runs `write`, a batch that names an agent: two admins who both found a
 * name free can both write it, and the index then refuses the second,
 * which is told what the first check would have said.
 */
const namedOnce = async (write: () => Promise<unknown>): Promise<void> => {
  try {
    await write();
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.includes("UNIQUE constraint failed: agents.name_key")
    ) {
      throw agentErrors.create("agent.name_taken");
    }
    throw error;
  }
};

/**
 * Holds a write of an agent's row off one an admin deleted. Every change
 * reads the agent first and refuses a deleted one, but a delete can land
 * between that read and the write: the write then changes nothing, and
 * records nothing, so a deleted agent never comes back.
 */
const notDeleted = sql`${agents.state} IS NOT 'deleted'`;

/** The agent's row is still `ownerId`'s own, or still the company's for null. */
const ownedBy = (ownerId: string | null) =>
  sql`${agents.ownerId} IS ${ownerId}`;

/** The same for a write of another table's row of the agent `agentId`. */
const keptAgent = (agentId: SQLWrapper) =>
  sql`NOT EXISTS (SELECT 1 FROM ${agents} WHERE ${agents.id} = ${agentId} AND ${agents.state} = 'deleted')`;

/** Whether `said` is what `agent` already is. */
const unchanged = (agent: Agent, said: AgentSaid): boolean =>
  agent.name === said.name &&
  agent.face === said.face &&
  agent.job === said.job &&
  agent.modelRole === said.modelRole &&
  agent.model === said.model;

/**
 * Refuses a model the organization hasn't chosen, as an agent's own: one
 * it keeps from before is let be, so an agent whose model was taken away
 * can still be renamed. Its turns pass such a model over (workspace.ts).
 */
const requireModelChosen = async (
  env: Env,
  model: string | null,
  had: string | null
): Promise<void> => {
  if (model === null || model === had) {
    return;
  }
  const { models } = await modelSettings(env);
  if (!models.includes(model)) {
    throw agentErrors.create("agent.model_unknown");
  }
};

/**
 * What an audit event says of a person's own agent: that it is one.
 * Never its name or job, which are its owner's and the company's admins
 * read the log.
 */
const ownDetail: Record<string, string> = { own: "true" };

/** What an audit event says of an agent. */
const detailOf = ({
  name,
  face,
  job,
  modelRole,
  model,
}: AgentSaid): Record<string, string> => ({
  name,
  face,
  job,
  modelRole: modelRole ?? "none",
  model: model ?? "none",
});

/** Every agent of the company, the first one first, then by name: never a person's own. */
export const listAgents = async (env: Env): Promise<Agent[]> => {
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

/** A new agent's ID, for a caller that keeps it before the agent is made. */
export const newAgentId = (): string => `agent-${crypto.randomUUID()}`;

/**
 * Makes an agent, on, reaching nobody and with every class for nobody,
 * with the ID `id` (`newAgentId`).
 * Throws `agent.record_invalid` for what isn't an agent's name, job,
 * picture or model, and `agent.name_taken` for a name another agent has.
 */
export const makeAgent = async (
  env: Env,
  identity: Member,
  input: unknown,
  id = newAgentId()
): Promise<Agent> => {
  requireAdmin(identity);
  const made = inputOf(input);
  await Promise.all([
    requireNameFree(env, made.name, id),
    requireModelChosen(env, made.model, null),
  ]);
  const now = new Date();
  const by = { changedBy: identity.userId, changedAt: now };
  const db = drizzle(env.DB);
  await namedOnce(
    async () =>
      await auditedBatch(env, db, [
        // It reaches nobody and has no class before it exists.
        db
          .insert(agentReach)
          .values({ agentId: id, on: true, who: "nobody", teams: "[]", ...by }),
        db.insert(agentToolClasses).values(
          companyToolClasses.map((toolClass) => ({
            agentId: id,
            toolClass,
            who: "nobody" as const,
            teams: "[]",
            ...by,
          }))
        ),
        db.insert(agents).values({
          id,
          ...made,
          nameKey: agentNameKey(made.name),
          state: "on",
          madeBy: identity.userId,
          madeAt: now,
          ...by,
        }),
        outboxedIfChanged(db, {
          actor: actorOf(identity),
          action: "agent.made",
          target: { type: "agent", id },
          detail: detailOf(made),
        }),
      ])
  );
  return {
    id,
    ...made,
    state: "on",
    ownerId: null,
    offeredAt: null,
    madeBy: identity.userId,
    changedBy: identity.userId,
    changedAt: now.toISOString(),
  };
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
 * Refuses `name` when another of `ownerId`'s own agents has it: people
 * pick their agents by name. Not held by an index, as the company's
 * names are: two of one person's adds at once can both land, and the
 * person then renames one.
 */
const requireOwnNameFree = async (
  env: Env,
  ownerId: string,
  name: string,
  agentId: string
): Promise<void> => {
  const key = agentNameKey(name);
  const own = await listOwnAgents(env, ownerId);
  if (
    own.some((each) => each.id !== agentId && agentNameKey(each.name) === key)
  ) {
    throw agentErrors.create("agent.name_taken");
  }
};

/**
 * Makes an agent of `identity`'s own: on, theirs alone. It has no row of
 * reach, place or class: who reaches it is its owner, in Grasp's own chat
 * (agent-reach.ts), and each class is for it as the company has the class
 * for that person, so it does at most what the company's first agent may
 * do for them. Anyone of the company makes one.
 * Throws `agent.record_invalid`, `agent.name_taken` for a name another of
 * their own has, `agent.model_unknown`, `agent.too_many_own` past
 * {@link ownAgentsMax}, and `role.forbidden` for someone no longer one of
 * the company; the insert itself holds the last two.
 */
export const makeOwnAgent = async (
  env: Env,
  identity: Member,
  input: unknown,
  id = newAgentId()
): Promise<Agent> => {
  const made = inputOf(input);
  if (!(await ownAgentsOn(env))) {
    throw agentErrors.create("agent.own_off");
  }
  const ownerId = identity.userId;
  const [own] = await Promise.all([
    listOwnAgents(env, ownerId),
    requireOwnNameFree(env, ownerId, made.name, id),
    requireModelChosen(env, made.model, null),
  ]);
  if (own.length >= ownAgentsMax) {
    throw agentErrors.create("agent.too_many_own");
  }
  const now = new Date();
  const db = drizzle(env.DB);
  const room = sql`(SELECT count(*) FROM ${agents} WHERE ${agents.ownerId} = ${ownerId} AND ${agents.state} IS NOT 'deleted') < ${ownAgentsMax}`;
  // Still one of the company as the row lands: a person is removed before
  // they are erased, so a making that was under way when they were is
  // never kept past the erasure that dropped their agents.
  const member = activeMember(env, ownerId);
  await auditedBatch(env, db, [
    insertWhere(
      db,
      agents,
      {
        id,
        name: made.name,
        nameKey: null,
        face: made.face,
        job: made.job,
        modelRole: made.modelRole,
        model: made.model,
        state: "on",
        ownerId,
        offeredAt: null,
        madeBy: ownerId,
        madeAt: now,
        changedBy: ownerId,
        changedAt: now,
      },
      sql`${room} AND ${member} AND ${ownAgentsOnSql}`
    ),
    outboxedIfChanged(db, {
      actor: actorOf(identity),
      action: "agent.made",
      target: { type: "agent", id },
      detail: ownDetail,
    }),
  ]);
  const kept = await readAgent(env, id);
  if (kept === undefined) {
    // The insert's condition failed: full since the check, turned off,
    // or its owner is no longer one of the company.
    const [still, on] = await Promise.all([
      listOwnAgents(env, ownerId),
      ownAgentsOn(env),
    ]);
    if (!on) {
      throw agentErrors.create("agent.own_off");
    }
    throw still.length >= ownAgentsMax
      ? agentErrors.create("agent.too_many_own")
      : roleErrors.create("role.forbidden");
  }
  return kept;
};

/**
 * Changes what the agent `agentId` is called, its picture and its model. Throws
 * `agent.unknown` for an agent the company doesn't have,
 * `agent.record_invalid` for what isn't an agent's, and `agent.name_taken`.
 */
export const changeAgent = async (
  env: Env,
  identity: Member,
  agentId: unknown,
  input: unknown
): Promise<void> => {
  const agent = await changeableAgent(env, identity, agentId);
  const changed = inputOf(input);
  if (unchanged(agent, changed)) {
    // A change to nothing: nothing is written and nothing recorded, the
    // first agent's first row included.
    return;
  }
  const { ownerId } = agent;
  await Promise.all([
    ownerId === null
      ? requireNameFree(env, changed.name, agent.id)
      : requireOwnNameFree(env, ownerId, changed.name, agent.id),
    requireModelChosen(env, changed.model, agent.model),
  ]);
  const now = new Date();
  const by = { changedBy: identity.userId, changedAt: now };
  // A person's own agent keeps no key: two people may each name theirs alike.
  const named = {
    ...changed,
    nameKey: ownerId === null ? agentNameKey(changed.name) : null,
  };
  const db = drizzle(env.DB);
  const differs = or(
    sql`${agents.name} IS NOT ${changed.name}`,
    sql`${agents.face} IS NOT ${changed.face}`,
    sql`${agents.job} IS NOT ${changed.job}`,
    sql`${agents.modelRole} IS NOT ${changed.modelRole}`,
    sql`${agents.model} IS NOT ${changed.model}`
  );
  await namedOnce(
    async () =>
      await auditedBatch(env, db, [
        // The first agent's row is made the first time it is changed. Any
        // other agent has its row, and only that row is changed: one
        // deleted since it was read stays deleted, with its name free,
        // and one erased with its owner is never made again, least of
        // all as the company's.
        agent.id === firstAgentId
          ? db
              .insert(agents)
              .values({
                id: agent.id,
                ...named,
                state: agent.state,
                madeBy: identity.userId,
                madeAt: now,
                ...by,
              })
              .onConflictDoUpdate({
                target: agents.id,
                set: { ...named, ...by },
                setWhere: and(notDeleted, differs),
              })
          : db
              .update(agents)
              .set({ ...named, ...by })
              .where(
                and(
                  eq(agents.id, agent.id),
                  notDeleted,
                  ownedBy(ownerId),
                  differs
                )
              ),
        outboxedIfChanged(db, {
          actor: actorOf(identity),
          action: "agent.changed",
          target: { type: "agent", id: agent.id },
          detail: ownerId === null ? detailOf(changed) : ownDetail,
        }),
      ])
  );
};

/**
 * Pauses the agent `agentId`, which then takes no turn, or turns it back
 * on. Throws `agent.unknown`, and `agent.record_invalid` for what isn't a
 * yes or no.
 */
export const setAgentPaused = async (
  env: Env,
  identity: Member,
  agentId: unknown,
  paused: unknown
): Promise<void> => {
  const agent = await changeableAgent(env, identity, agentId);
  if (typeof paused !== "boolean") {
    throw agentErrors.create("agent.record_invalid");
  }
  const state = paused ? "paused" : "on";
  if (agent.state === state) {
    // As it is already: nothing is written and nothing recorded.
    return;
  }
  const now = new Date();
  const by = { changedBy: identity.userId, changedAt: now };
  const db = drizzle(env.DB);
  await auditedBatch(env, db, [
    // As `changeAgent` writes: the first agent's row made at its first
    // change, any other's own row changed, never one deleted or erased
    // with its owner since it was read.
    agent.id === firstAgentId
      ? db
          .insert(agents)
          .values({
            id: agent.id,
            name: agent.name,
            nameKey: agentNameKey(agent.name),
            face: agent.face,
            job: agent.job,
            modelRole: agent.modelRole,
            model: agent.model,
            state,
            madeBy: identity.userId,
            madeAt: now,
            ...by,
          })
          .onConflictDoUpdate({
            target: agents.id,
            set: { state, ...by },
            setWhere: and(notDeleted, sql`${agents.state} IS NOT ${state}`),
          })
      : db
          .update(agents)
          .set({ state, ...by })
          .where(
            and(
              eq(agents.id, agent.id),
              notDeleted,
              ownedBy(agent.ownerId),
              sql`${agents.state} IS NOT ${state}`
            )
          ),
    outboxedIfChanged(db, {
      actor: actorOf(identity),
      action: "agent.paused",
      target: { type: "agent", id: agent.id },
      detail: { paused: String(paused) },
    }),
  ]);
};

/**
 * Deletes the agent `agentId`, for good. Its row stays, marked deleted;
 * its name is free again; it reaches nobody and has every class for
 * nobody, whatever else reads its rows; its wake-ups, documents and apps
 * are gone. The chats people had with it, its audit events and its
 * instruction file stay. Throws `agent.first_stays` for the company's
 * first agent, and `agent.unknown`.
 */
export const deleteAgent = async (
  env: Env,
  identity: Member,
  agentId: unknown
): Promise<void> => {
  const agent = await changeableAgent(env, identity, agentId);
  if (agent.id === firstAgentId) {
    throw agentErrors.create("agent.first_stays");
  }
  const by = { changedBy: identity.userId, changedAt: new Date() };
  const nobody = { who: "nobody" as const, teams: "[]" };
  const db = drizzle(env.DB);
  // Every write only while the agent is still whose it was when checked:
  // one the company adopted meanwhile is no longer its former owner's.
  const stillWhose = sql`EXISTS (SELECT 1 FROM ${agents} WHERE ${agents.id} = ${agent.id} AND ${ownedBy(agent.ownerId)})`;
  await auditedBatch(env, db, [
    db
      .update(agentReach)
      .set({ on: false, ...nobody, ...by })
      .where(and(eq(agentReach.agentId, agent.id), stillWhose)),
    db
      .update(agentToolClasses)
      .set({ ...nobody, ...by })
      .where(and(eq(agentToolClasses.agentId, agent.id), stillWhose)),
    db
      .delete(agentWakes)
      .where(and(eq(agentWakes.agentId, agent.id), stillWhose)),
    db
      .delete(agentDocuments)
      .where(and(eq(agentDocuments.agentId, agent.id), stillWhose)),
    db
      .delete(agentApps)
      .where(and(eq(agentApps.agentId, agent.id), stillWhose)),
    // Last before the event, which is recorded only if this changed a
    // row: an agent deleted twice at once is recorded once.
    db
      .update(agents)
      .set({ state: "deleted", nameKey: null, ...by })
      .where(
        and(
          eq(agents.id, agent.id),
          ne(agents.state, "deleted"),
          ownedBy(agent.ownerId)
        )
      ),
    outboxedIfChanged(db, {
      actor: actorOf(identity),
      action: "agent.deleted",
      target: { type: "agent", id: agent.id },
      detail: agent.ownerId === null ? { name: agent.name } : { own: "true" },
    }),
  ]);
};

/** An agent whose reach and classes are set here: any but the first. */
const requireOwnSettings = async (
  env: Env,
  agentId: unknown
): Promise<string> => {
  // Never a person's own agent, which has neither: it is its owner's.
  const agent = await companyAgent(env, agentId);
  if (agent.id === firstAgentId) {
    throw agentErrors.create("agent.settings_elsewhere");
  }
  return agent.id;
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
 * whose are Settings › Stephen's.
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
 * a deleted agent's reach and classes stay (`deleteAgent`), so those two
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
  // The first agent's settings are Settings › Stephen's: none to read here.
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
 * Turns the agent `agentId` on or off for people, and says who may reach
 * it. Throws `agent.settings_elsewhere` for the first agent, whose reach is
 * Settings › Stephen's, `agent.unknown`, and `agent.record_invalid` for an
 * audience that isn't one, its maker alone for the first agent, which
 * nobody made, or a team the company doesn't have.
 */
export const setAgentReach = async (
  env: Env,
  identity: Member,
  agentId: unknown,
  on: unknown,
  audience: unknown
): Promise<void> => {
  requireAdmin(identity);
  const parsed = agentAudienceSchema.safeParse(audience);
  if (!(typeof on === "boolean" && parsed.success)) {
    throw agentErrors.create("agent.record_invalid");
  }
  if (parsed.data.who === "maker") {
    // The first agent, which nobody made, has no maker to be for.
    const { madeBy } = await companyAgent(env, agentId);
    if (madeBy === null) {
      throw agentErrors.create("agent.record_invalid");
    }
  }
  const id = await requireOwnSettings(env, agentId);
  const stored =
    parsed.data.who === "maker"
      ? { who: parsed.data.who, teams: "[]" }
      : storedOf(parsed.data);
  await requireKnownTeams(env, stored.teams);
  const by = { changedBy: identity.userId, changedAt: new Date() };
  const db = drizzle(env.DB);
  await auditedBatch(env, db, [
    db
      .insert(agentReach)
      .values({ agentId: id, on, ...stored, ...by })
      .onConflictDoUpdate({
        target: agentReach.agentId,
        set: { on, ...stored, ...by },
        setWhere: and(
          keptAgent(agentReach.agentId),
          or(
            sql`${agentReach.on} IS NOT ${on}`,
            sql`${agentReach.who} IS NOT ${stored.who}`,
            sql`${agentReach.teams} IS NOT ${stored.teams}`
          )
        ),
      }),
    outboxedIfChanged(db, {
      actor: actorOf(identity),
      action: "agent.reach.changed",
      target: { type: "agent", id },
      detail: {
        on: String(on),
        who: stored.who,
        ...teamsDetail(stored.teams),
      },
    }),
  ]);
};

/**
 * Says for whom the agent `agentId` has `toolClass`: as the company has
 * it, or fewer. Throws as `setAgentReach` does, and `agent.record_invalid` for
 * what isn't a class.
 */
export const setAgentToolClass = async (
  env: Env,
  identity: Member,
  agentId: unknown,
  toolClass: unknown,
  audience: unknown
): Promise<void> => {
  requireAdmin(identity);
  const parsedClass = companyToolClassSchema.safeParse(toolClass);
  const parsedAudience = appClassAudienceSchema.safeParse(audience);
  if (!(parsedClass.success && parsedAudience.success)) {
    throw agentErrors.create("agent.record_invalid");
  }
  const id = await requireOwnSettings(env, agentId);
  const stored = storedNarrowing(parsedAudience.data);
  await requireKnownTeams(env, stored.teams);
  const { who } = parsedAudience.data;
  const by = { changedBy: identity.userId, changedAt: new Date() };
  const db = drizzle(env.DB);
  await auditedBatch(env, db, [
    db
      .insert(agentToolClasses)
      .values({
        agentId: id,
        toolClass: parsedClass.data,
        who,
        teams: stored.teams,
        ...by,
      })
      .onConflictDoUpdate({
        target: [agentToolClasses.agentId, agentToolClasses.toolClass],
        set: { who, teams: stored.teams, ...by },
        setWhere: and(
          keptAgent(agentToolClasses.agentId),
          or(
            sql`${agentToolClasses.who} IS NOT ${who}`,
            sql`${agentToolClasses.teams} IS NOT ${stored.teams}`
          )
        ),
      }),
    outboxedIfChanged(db, {
      actor: actorOf(identity),
      action: "agent.class.changed",
      target: { type: "tool_class", id: `${id}/${parsedClass.data}` },
      detail: {
        agent: id,
        toolClass: parsedClass.data,
        who,
        ...teamsDetail(stored.teams),
      },
    }),
  ]);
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

/**
 * Offers `identity`'s own agent `agentId` to the company, or takes the
 * offer back: its admins then read what it is and is told, and may take
 * it on (`adoptAgent`). Its owner's alone to offer, while it is theirs.
 * Throws as `changeableAgent` does, `agent.unknown` for one of the
 * company's, and `agent.record_invalid` for what isn't a yes or no.
 * Audited when it changed, with whether it is offered: never its name,
 * which its owner hasn't shown anyone before.
 */
export const offerOwnAgent = async (
  env: Env,
  identity: Member,
  agentId: unknown,
  offered: unknown
): Promise<void> => {
  const agent = await changeableAgent(env, identity, agentId);
  if (agent.ownerId === null) {
    throw agentErrors.create("agent.unknown");
  }
  if (typeof offered !== "boolean") {
    throw agentErrors.create("agent.record_invalid");
  }
  const now = new Date();
  const db = drizzle(env.DB);
  await auditedBatch(env, db, [
    db
      .update(agents)
      .set({ offeredAt: offered ? now : null })
      .where(
        and(
          eq(agents.id, agent.id),
          notDeleted,
          ownedBy(agent.ownerId),
          offered ? isNull(agents.offeredAt) : isNotNull(agents.offeredAt)
        )
      ),
    outboxedIfChanged(db, {
      actor: actorOf(identity),
      action: "agent.offered",
      target: { type: "agent", id: agent.id },
      detail: { offered: String(offered) },
    }),
  ]);
};

/**
 * The agents people offered the company, the oldest offer first: for its
 * admins.
 */
export const listOfferedAgents = async (
  env: Env,
  identity: Member
): Promise<Agent[]> => {
  requireAdmin(identity);
  const rows = await drizzle(env.DB)
    .select()
    .from(agents)
    .where(and(isNotNull(agents.ownerId), isNotNull(agents.offeredAt)))
    .orderBy(asc(agents.offeredAt), asc(agents.id));
  return rows.flatMap((row) => agentOfRow(row) ?? []);
};

/** The agent `agentId`, while it is offered to the company; else `agent.not_offered`. */
const requireOffered = async (env: Env, agentId: unknown): Promise<Agent> => {
  const agent =
    typeof agentId === "string" ? await readAgent(env, agentId) : undefined;
  if (
    agent === undefined ||
    agent.ownerId === null ||
    agent.offeredAt === null
  ) {
    throw agentErrors.create("agent.not_offered");
  }
  return agent;
};

/**
 * Takes on the agent `agentId` its owner offered the company: it becomes
 * one of the company's, under its name, which must be free among the
 * company's (`agent.name_taken`), on, reaching nobody and with every class
 * for nobody, as one an admin makes, with its documents as its owner
 * left them. What its owner told it (their instruction file, in their own
 * store) doesn't go with it: it starts told nothing until an admin writes
 * its file (GRA-1833). Throws `agent.not_offered` for one that isn't
 * offered now. The company's own admins only.
 *
 * The batch holds what was read: the agent is taken on only while it is
 * still offered by the same owner, and its reach and classes are written
 * only once it is the company's, so an offer taken back meanwhile leaves
 * it as it was, and records nothing.
 */
export const adoptAgent = async (
  env: Env,
  identity: Member,
  agentId: unknown
): Promise<void> => {
  requireAdmin(identity);
  const agent = await requireOffered(env, agentId);
  await requireNameFree(env, agent.name, agent.id);
  const now = new Date();
  const by = { changedBy: identity.userId, changedAt: now };
  const db = drizzle(env.DB);
  // Still offered by its owner, under the name checked: what this call
  // adopts. Every write rests on it, before the agent changes, so a later
  // call, or one after a rename, writes nothing.
  const stillOffered = and(
    eq(agents.id, agent.id),
    notDeleted,
    ownedBy(agent.ownerId),
    isNotNull(agents.offeredAt),
    eq(agents.name, agent.name)
  );
  const isCompanys = sql`EXISTS (SELECT 1 FROM ${agents} WHERE ${stillOffered})`;
  await namedOnce(
    async () =>
      await auditedBatch(env, db, [
        // Reaching nobody, every class for nobody: as a new agent starts.
        insertWhere(
          db,
          agentReach,
          { agentId: agent.id, on: true, who: "nobody", teams: "[]", ...by },
          isCompanys
        )
          // Nobody, whatever a row under its ID said before.
          .onConflictDoUpdate({
            target: agentReach.agentId,
            set: { on: true, who: "nobody", teams: "[]", ...by },
          }),
        ...companyToolClasses.map((toolClass) =>
          insertWhere(
            db,
            agentToolClasses,
            {
              agentId: agent.id,
              toolClass,
              who: "nobody",
              teams: "[]",
              ...by,
            },
            isCompanys
          ).onConflictDoUpdate({
            target: [agentToolClasses.agentId, agentToolClasses.toolClass],
            set: { who: "nobody", teams: "[]", ...by },
          })
        ),
        // On, as the company's agents start: an owner's pause is theirs.
        db
          .update(agents)
          .set({
            ownerId: null,
            offeredAt: null,
            state: "on",
            nameKey: agentNameKey(agent.name),
            ...by,
          })
          .where(stillOffered),
        outboxedIfChanged(db, {
          actor: actorOf(identity),
          action: "agent.adopted",
          target: { type: "agent", id: agent.id },
          detail: detailOf({ ...agent, model: agent.model }),
        }),
      ])
  );
  const after = await readAgent(env, agent.id);
  if (after?.ownerId !== null) {
    throw agentErrors.create("agent.not_offered");
  }
};

/**
 * Declines the agent `agentId` offered to the company: it stays its
 * owner's, and no longer offered. Throws `agent.not_offered`. The
 * company's own admins only.
 */
export const declineAgent = async (
  env: Env,
  identity: Member,
  agentId: unknown
): Promise<void> => {
  requireAdmin(identity);
  const agent = await requireOffered(env, agentId);
  const db = drizzle(env.DB);
  await auditedBatch(env, db, [
    db
      .update(agents)
      .set({ offeredAt: null })
      .where(
        and(
          eq(agents.id, agent.id),
          ownedBy(agent.ownerId),
          isNotNull(agents.offeredAt)
        )
      ),
    outboxedIfChanged(db, {
      actor: actorOf(identity),
      action: "agent.declined",
      target: { type: "agent", id: agent.id },
      detail: { offered: "false" },
    }),
  ]);
};
