import type { Statement, ThinkingGround } from "@grasp-os/shared/brain";

import type { FigureWork } from "./hours.ts";
import type { NeuronState } from "./layout.ts";

// What a shape of Grasp's thinking is drawn from, apart from how it is
// drawn (shapes.ts): an answer's card takes it from core's narrow read
// (`brain.thinking`, `cardGround`), with no brain to build, where every
// team is known.

/** A team the shape may show, in the brain's order. */
export interface GroundTeam {
  id: string;
  name: string;
  state: NeuronState;
}

/** Something a team in the brain said, with that team and who said it, as a role. */
export type GroundStatement = Pick<
  Statement,
  "id" | "text" | "kind" | "sourceId"
> & { teamId: string; who?: string };

/** What a shape of Grasp's thinking is drawn from. */
export interface ShapeGround {
  teams: readonly GroundTeam[];
  /** Only what the teams in `teams` said. */
  statements: readonly GroundStatement[];
  works: readonly FigureWork[];
}

/** What an answer's card draws a thinking from: core's narrow read, every team known. */
export const cardGround = (read: ThinkingGround): ShapeGround => {
  const teams = read.teams.map(({ id, name }): GroundTeam => ({
    id,
    name,
    state: "known",
  }));
  const inBrain = new Set(teams.map(({ id }) => id));
  return {
    teams,
    statements: read.statements.filter(({ teamId }) => inBrain.has(teamId)),
    works: read.workflows,
  };
};
