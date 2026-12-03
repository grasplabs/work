import { env } from "cloudflare:workers";

import { openRpc, unique } from "./sign-in.ts";

/**
 * The `members` of whoever holds `session`, on a connection of their own
 * to core with `coreEnv`: the team changes the admin pages make (core's
 * organization-teams.ts).
 */
export const teamsAs = async (session: string, coreEnv: Env = env) => {
  const { core } = await openRpc(session, { coreEnv });
  return await core.authenticate().members;
};

/**
 * A new team with `members`, made by `admin` as the admin pages make one;
 * returns its ID.
 */
export const newTeam = async (
  admin: { session: string },
  members: { userId: string }[],
  name = `Team ${unique()}`
): Promise<string> => {
  const teams = await teamsAs(admin.session);
  const { id } = await teams.createTeam(name);
  for (const member of members) {
    // oxlint-disable-next-line no-await-in-loop -- one member at a time
    await teams.addTeamMember(id, member.userId);
  }
  return id;
};
