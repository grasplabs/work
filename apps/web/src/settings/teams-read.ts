import type {
  DirectoryPlacement,
  Member,
  OrganizationTeam,
} from "@grasp-os/shared/members";

import type { CoreConnection } from "../core/core-connection.ts";
import { loadFromCore } from "../core/load-from-core.tsx";
import type { Loaded } from "../core/load-from-core.tsx";

// Settings › Teams' reads, for its route's loader: a module of its own,
// which imports nothing of the page, so the loader comes with the app and
// the page's code stays in its own file (routes/_shell.settings.teams.tsx).

/** What the tab shows: the teams, and the members to put in them. */
export interface TeamsData {
  teams: OrganizationTeam[];
  members: Member[];
  /** Whom the directory leaves for an admin to place (directory-placement.tsx). */
  placement: DirectoryPlacement;
}

/** The tab's reads, all at once; never sent once the tab was left (`left`). */
export const readTeams = async (
  core: Pick<CoreConnection, "withSession">,
  left: AbortSignal
): Promise<Loaded<TeamsData>> =>
  await loadFromCore(
    core,
    async (session) => {
      const [teams, members, placement] = await Promise.all([
        session.members.teams(),
        session.members.list(),
        session.members.directoryPlacement(),
      ]);
      return { teams, members, placement };
    },
    left
  );
