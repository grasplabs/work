import { agentErrors } from "@grasp-os/shared/agent";
import type { Agent } from "@grasp-os/shared/agents";
import { requireAdmin, roleErrors } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { workspaceAgentIdSchema } from "./agent-scope.ts";
import { organizationId } from "./auth/membership-sql.ts";
import { agents } from "./db/core/schema.ts";

// The company's agents, as records the agents pages list and edit. The
// first of them, Stephen, has the organization's ID. What an agent is told
// is its instruction file in the Brain (instruction-files.ts), never its
// row: the row's `instructions` column is no longer read or written, and
// goes in a later release (expand, then contract).
//
// Core keeps a row only for an agent an admin made or changed, as its
// other settings do. The first agent has none until then and reads as
// Grasp ships it. Any other ID without a row is no agent at all.
//
// Agents don't answer yet: every chat and chat app's conversation runs as
// the platform's assistant (`chatAgentId` in agent-scope.ts), which shares
// the organization's ID with the first agent but reads nothing of it. No
// record here, the first agent's included, changes what a chat does.

/** The first agent's ID: the organization's, which it has had all along. */
export const firstAgentId = organizationId;

/** The first agent until an admin changes it: as Grasp ships it. */
const firstAgent: Agent = {
  id: firstAgentId,
  name: "Stephen",
  face: "stephen",
  job: "Answers from what the company told Grasp, and helps people in their own apps.",
  modelRole: null,
  model: null,
  state: "on",
  ownerId: null,
  offeredAt: null,
  madeBy: null,
  changedBy: null,
  changedAt: null,
};

/** An agent's row as its record; undefined for one an admin deleted. */
export const agentOfRow = (
  row: typeof agents.$inferSelect
): Agent | undefined =>
  row.state === "deleted"
    ? undefined
    : {
        id: row.id,
        name: row.name,
        face: row.face,
        job: row.job,
        modelRole: row.modelRole,
        model: row.model,
        state: row.state,
        ownerId: row.ownerId,
        offeredAt: row.offeredAt?.toISOString() ?? null,
        // The first agent's row is made at its first change, by whoever
        // changed it: nobody made the agent itself.
        madeBy: row.id === firstAgentId ? null : row.madeBy,
        changedBy: row.changedBy,
        changedAt: row.changedAt.toISOString(),
      };

/** What core keeps under an agent's ID: the agent, that it was deleted, or nothing. */
const kept = async (
  env: Env,
  id: string
): Promise<Agent | "deleted" | undefined> => {
  if (!workspaceAgentIdSchema.safeParse(id).success) {
    return undefined;
  }
  const row = await drizzle(env.DB)
    .select()
    .from(agents)
    .where(eq(agents.id, id))
    .get();
  if (row === undefined) {
    // A copy: what a caller does to it never reaches the next read.
    return id === firstAgentId ? { ...firstAgent } : undefined;
  }
  return agentOfRow(row) ?? "deleted";
};

/**
 * The agent with this ID, or undefined when the company has none: an ID
 * nobody made, one an admin deleted, or one that could never be an
 * agent's.
 */
export const readAgent = async (
  env: Env,
  id: string
): Promise<Agent | undefined> => {
  const found = await kept(env, id);
  return found === "deleted" ? undefined : found;
};

// Whose an agent is. One of the company's is made and changed by the
// company's own admins, and read by admins, Grasp's staff among them. A
// person's own agent (`ownerId`) is theirs alone: only they read, change
// and ask it, and to anyone else, an admin included, it is an agent the
// company doesn't have. Every read and change of an agent by a person
// goes through one of the three below, so none forgets the other kind.

/**
 * The instruction file of `agent`, as the Brain places it: one of a
 * person's own with that person (`ownerId`), so it is kept in their own
 * store, readable by them alone; one of the company's, or an ID nobody
 * made, under the company (core's brain-next.ts).
 */
export const agentInstructionFile = ({
  id,
  ownerId,
}: Pick<Agent, "id" | "ownerId">):
  | { scope: "agent"; agentId: string }
  | { scope: "agent"; agentId: string; ownerId: string } =>
  ownerId === null
    ? { scope: "agent", agentId: id }
    : { scope: "agent", agentId: id, ownerId };

/** Who reads or changes an agent: a signed-in person, or a member as core's records have them. */
type Person = Pick<Identity, "userId" | "role" | "staff">;

/** Whether `agent` is `identity`'s own. Never Grasp staff's: they are no one of the company. */
export const isOwnAgent = (agent: Agent, identity: Person): boolean =>
  agent.ownerId !== null &&
  agent.ownerId === identity.userId &&
  !identity.staff;

/** Refuses anyone but the company's own admin. */
const requireCompanysAdmin = (identity: Person): void => {
  requireAdmin(identity);
  if (identity.staff) {
    throw roleErrors.create("role.forbidden");
  }
};

/**
 * The company's agent `agentId`, for what only a company's agent has: an
 * audience, places, classes, wake-ups. Throws `agent.unknown` for none,
 * and for a person's own agent, whoever asks.
 */
export const companyAgent = async (
  env: Env,
  agentId: unknown
): Promise<Agent> => {
  const agent =
    typeof agentId === "string" ? await readAgent(env, agentId) : undefined;
  if (agent === undefined || agent.ownerId !== null) {
    throw agentErrors.create("agent.unknown");
  }
  return agent;
};

/**
 * The agent `agentId`, for `identity` to change: their own, or one of the
 * company's for its own admin. Anyone else is refused as they were before
 * people had agents of their own (`role.forbidden`), whatever the ID, so
 * the refusal tells nobody which IDs name an agent; another person's own
 * agent is `agent.unknown` to an admin, as an ID nobody made.
 */
export const changeableAgent = async (
  env: Env,
  identity: Person,
  agentId: unknown
): Promise<Agent> => {
  const agent =
    typeof agentId === "string" ? await readAgent(env, agentId) : undefined;
  if (agent !== undefined && isOwnAgent(agent, identity)) {
    return agent;
  }
  requireCompanysAdmin(identity);
  if (agent === undefined || agent.ownerId !== null) {
    throw agentErrors.create("agent.unknown");
  }
  return agent;
};

/**
 * The agent `agentId`, for `identity` to read: their own, or one of the
 * company's for an admin, Grasp's staff among them. Refused as
 * {@link changeableAgent} refuses.
 */
export const readableAgent = async (
  env: Env,
  identity: Person,
  agentId: unknown
): Promise<Agent> => {
  const agent =
    typeof agentId === "string" ? await readAgent(env, agentId) : undefined;
  if (agent !== undefined && isOwnAgent(agent, identity)) {
    return agent;
  }
  requireAdmin(identity);
  if (agent === undefined || agent.ownerId !== null) {
    throw agentErrors.create("agent.unknown");
  }
  return agent;
};
