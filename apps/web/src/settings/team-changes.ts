import type { CoreConnection } from "../core-connection.ts";

// Changes to the organization's teams, as an admin makes them: over
// `/rpc`, through core's `members` (core's organization-teams.ts), which
// checks the role in each change and audits it. Reading them all is
// core's too (`members.teams()`).

type Core = Pick<CoreConnection, "withSession">;

export const createTeam = async (core: Core, name: string): Promise<void> => {
  await core.withSession(
    async (session) => await session.members.createTeam(name)
  );
};

export const renameTeam = async (
  core: Core,
  teamId: string,
  name: string
): Promise<void> => {
  await core.withSession(async (session) => {
    await session.members.renameTeam(teamId, name);
  });
};

export const deleteTeam = async (core: Core, teamId: string): Promise<void> => {
  await core.withSession(async (session) => {
    await session.members.deleteTeam(teamId);
  });
};

export const addTeamMember = async (
  core: Core,
  teamId: string,
  userId: string
): Promise<void> => {
  await core.withSession(async (session) => {
    await session.members.addTeamMember(teamId, userId);
  });
};

export const removeTeamMember = async (
  core: Core,
  teamId: string,
  userId: string
): Promise<void> => {
  await core.withSession(async (session) => {
    await session.members.removeTeamMember(teamId, userId);
  });
};
