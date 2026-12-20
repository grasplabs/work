import { retiredTeamsPerPage } from "@grasp-os/brain/contract";
import { errorFields, log } from "@grasp-os/shared/log";
import { gt } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { retiredTeamIds } from "../db/core/schema.ts";
import { brain } from "./stores.ts";
import type { BrainEnv } from "./stores.ts";
import { teamGroup } from "./validation.ts";

// Auth loads the deletion hook lazily. Keep it independent of the
// membership checks that recording events needs from auth.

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
