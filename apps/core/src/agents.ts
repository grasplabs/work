import { agentErrors } from "@grasp-os/shared/agent";
import { faceOf } from "@grasp-os/shared/agents";
import type { Agent } from "@grasp-os/shared/agents";
import { requireAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { workspaceAgentIdSchema } from "./agent-scope.ts";
import { organizationId } from "./auth/membership-sql.ts";
import { agents } from "./db/core/schema.ts";
import { inList } from "./db/d1.ts";

// Historical records only, since agents can no longer be made (#4101):
// kept so an admin, or the person whose agent it was, finds and deletes its
// documents. Chat uses the platform identity independently of any row here.
// All of it but the first agent's name, which permissions/open.ts shows, goes
// in the release after the last deployment has deleted those documents:
// agent-builder.ts, agent-documents.ts, agent-reach.ts, agent-wakes.ts, the
// methods of connections/connections.ts that read them, their tables (`agents`,
// `agent_apps`, `agent_documents`, `agent_reach`, `agent_tool_classes`,
// `agent_wakes`), the settings of previous agents and what is kept of chats
// that set one up.
//
// The first agent has a default even without a row.

/** The first agent's ID: the organization's, which it has had all along. */
export const firstAgentId = organizationId;

/** The first agent when no record exists. */
const firstAgent: Agent = {
  id: firstAgentId,
  name: "Stephen",
  face: faceOf("evergreen"),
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

/**
 * The names of agents `ids` as `by` may know them, by ID: the company's,
 * and `by`'s own; the first agent as Grasp ships it when no row
 * exists. One deleted, another person's own, or an ID nobody made is left out.
 * One read, however many are named.
 */
export const agentNamesOf = async (
  env: Env,
  by: Pick<Identity, "userId">,
  ids: readonly string[]
): Promise<Map<string, string>> => {
  const unique = [...new Set(ids)];
  if (unique.length === 0) {
    return new Map();
  }
  const rows = await drizzle(env.DB)
    .select({
      id: agents.id,
      name: agents.name,
      state: agents.state,
      ownerId: agents.ownerId,
    })
    .from(agents)
    .where(inList(agents.id, unique))
    .all();
  const names = new Map(
    rows.flatMap(({ id, name, state, ownerId }) =>
      state === "deleted" || (ownerId !== null && ownerId !== by.userId)
        ? []
        : [[id, name] as const]
    )
  );
  if (
    unique.includes(firstAgentId) &&
    !rows.some(({ id }) => id === firstAgentId)
  ) {
    names.set(firstAgentId, firstAgent.name);
  }
  return names;
};

/**
 * The instruction file of `agent`, as the Brain places it: one of a
 * person's own with that person (`ownerId`), so it is kept in their own
 * store, readable by them alone; one of the company's, or an ID nobody
 * made, under the company (core's brain/index.ts).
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
type Person = Pick<Identity, "userId" | "role">;

/** Whether `agent` is `identity`'s own. */
export const isOwnAgent = (agent: Agent, identity: Person): boolean =>
  agent.ownerId !== null && agent.ownerId === identity.userId;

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
  requireAdmin(identity);
  if (agent === undefined || agent.ownerId !== null) {
    throw agentErrors.create("agent.unknown");
  }
  return agent;
};
