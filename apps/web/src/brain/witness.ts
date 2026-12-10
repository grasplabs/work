import type { Source, Team, Workspace } from "@grasp-os/shared/brain";
import { minTeamShown } from "@grasp-os/shared/onboarding";

import { latest } from "./history.ts";

/**
 * Who gave `source`, as the company may read it: the team they speak for,
 * and their role in it only where five or more in that team hold the role
 * now, so a label never points at one person. Core already leaves the role
 * out below that floor (`witnessed` in core's brain-rpc.ts); this keeps it
 * to the same team. Nobody for a source no team gave, such as a document.
 */
export const witnessOf = (
  ws: Workspace,
  source: Source
): { team: Team; role: string | undefined } | undefined => {
  const team = ws.teams.find((each) => each.id === source.teamIds?.[0]);
  if (team === undefined) {
    return undefined;
  }
  const holders =
    latest(team.counts)?.roles?.find((role) => role.name === source.who)
      ?.people ?? 0;
  return {
    team,
    role:
      source.who !== undefined && holders >= minTeamShown
        ? source.who
        : undefined,
  };
};
