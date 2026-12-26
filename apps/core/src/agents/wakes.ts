import type { AgentWake } from "@grasp-os/shared/agents";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { agentWakes } from "../db/core/schema.ts";

// Historical configuration only. No wake runs.
type WakeRow = typeof agentWakes.$inferSelect;

/** A wake-up as its row says it. */
export const wakeOf = (row: WakeRow): AgentWake => ({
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

/** Drops the wake-ups that work for `personId`: they are erased. */
export const dropAgentWakesFor = async (
  env: Env,
  personId: string
): Promise<void> => {
  await drizzle(env.DB)
    .delete(agentWakes)
    .where(eq(agentWakes.personId, personId));
};
