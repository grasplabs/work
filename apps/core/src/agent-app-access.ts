import { agentErrors } from "@grasp-os/shared/agent";
import type { AgentApp } from "@grasp-os/shared/agents";
import { actorOf } from "@grasp-os/shared/audit";
import type { Identity } from "@grasp-os/shared/rpc";
import { asc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { offeredApps } from "./agent-apps-offered.ts";
import { changeableAgent, firstAgentId } from "./agents.ts";
import { auditedBatch, outboxedIfChanged } from "./audit-outbox.ts";
import { agentApps, agents } from "./db/core/schema.ts";
import { insertWhere } from "./db/insert-where.ts";

// The apps an agent may use (GRA-1852): each a catalog entry the company
// offers, by `<source>:<id>`. Whoever manages an agent adds and removes
// them by hand on its page. Agents don't work yet (agent-scope.ts,
// `chatAgentId`), so nothing holds a call to them: they are settings kept
// for when agents work again. Every change is audited, with the app's key.
//
// The ways it can fail, which the tests start from: an app the company
// doesn't offer added; someone who doesn't manage the agent changing its
// apps; a deleted agent's apps left behind.

const appOf = (row: typeof agentApps.$inferSelect): AgentApp => ({
  app: row.app,
  name: row.name,
  state: row.state,
  source: row.source,
});

/** The rows of `agentId`'s apps, by name. */
const rowsOf = async (env: Pick<Env, "DB">, agentId: string) =>
  await drizzle(env.DB)
    .select()
    .from(agentApps)
    .where(eq(agentApps.agentId, agentId))
    .orderBy(asc(sql`lower(${agentApps.name})`), asc(agentApps.app));

/**
 * The apps of the agent `agentId`, by name, for whoever may read it: its
 * owner, or one of the company's admins. Throws as `changeableAgent` does.
 */
export const listAgentApps = async (
  env: Env,
  identity: Identity,
  agentId: unknown
): Promise<AgentApp[]> => {
  const agent = await changeableAgent(env, identity, agentId);
  const rows = await rowsOf(env, agent.id);
  return rows.map(appOf);
};

/**
 * Gives the agent `agentId` the app `app` the company offers, or takes it
 * off for good, by whoever may change the agent (its owner, or the
 * company's own admin). Throws as `changeableAgent` does, and
 * `agent.app_unknown` for adding an app the company doesn't offer (one
 * taken off needn't be). Audited when it changed.
 */
export const setAgentApp = async (
  env: Env,
  identity: Identity,
  agentId: unknown,
  app: unknown,
  on: unknown
): Promise<void> => {
  const agent = await changeableAgent(env, identity, agentId);
  if (
    agent.id === firstAgentId ||
    typeof app !== "string" ||
    typeof on !== "boolean"
  ) {
    throw agentErrors.create("agent.app_unknown");
  }
  // Its name as the catalog has it, taken off as much as added.
  const offeredNow = await offeredApps(env);
  const offered = offeredNow.get(app);
  if (on && offered === undefined) {
    throw agentErrors.create("agent.app_unknown");
  }
  const state = on ? ("on" as const) : ("removed" as const);
  const db = drizzle(env.DB);
  const by = { changedBy: identity.userId, changedAt: new Date() };
  // Only while the agent is still there, and still whose it was when
  // checked: nothing of one deleted, or erased with its owner, meanwhile.
  const stillThere = sql`EXISTS (SELECT 1 FROM ${agents} WHERE ${agents.id} = ${agent.id} AND ${agents.state} IS NOT 'deleted' AND ${agents.ownerId} IS ${agent.ownerId})`;
  await auditedBatch(env, db, [
    insertWhere(
      db,
      agentApps,
      {
        agentId: agent.id,
        app,
        name: offered?.name ?? app,
        state,
        source: "person",
        ...by,
      },
      stillThere
    ).onConflictDoUpdate({
      target: [agentApps.agentId, agentApps.app],
      set: { state, source: "person", ...by },
      setWhere: sql`${agentApps.state} IS NOT ${state} AND ${stillThere}`,
    }),
    outboxedIfChanged(db, {
      actor: actorOf(identity),
      action: "agent.app.changed",
      target: { type: "agent", id: agent.id },
      detail: { app, on: String(on) },
    }),
  ]);
};
