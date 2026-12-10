import type { Source, Statement, Workspace } from "@grasp-os/shared/brain";
import { onboardingIdPrefix } from "@grasp-os/shared/brain-records";
import { minTeamShown } from "@grasp-os/shared/onboarding";
import { isoWeekOf } from "@grasp-os/shared/work-knowledge";
import type { Confidence, RestsOn } from "@grasp-os/shared/work-knowledge";

import type { HeldStatement } from "./brain-records.ts";

// How far the brain knows each piece of work and each team, and which
// statements every reader may see tied to their source and teams (the
// floor): one rule, the same for an admin and a member, which `brain.read`
// (`servedBrain`), `brain.work` (brain-work.ts) and `brain.thinking`
// (brain-rpc.ts) all read. Threat model in
// packages/shared/src/work-knowledge.ts, each held by
// apps/core/test/work-knowledge.test.ts.
//
// - A piece of work (a workflow or a candidate) is heard when a drawing of
//   it stands (one shows from the first person who told it, GRA-1987, and
//   only while it stands), or five or more conversations told it: the
//   distinct sources of its statements that rest on what people said.
// - A statement of the onboarding's (a team's claim, the company's
//   opinions: ids only the onboarding may take) is the team's or the
//   company's, never one person's, so it keeps its source and team. An
//   admin's statement (a record) keeps them only once five or more
//   conversations told the piece of work it is about; one about no piece
//   of work has its one source alone, and never does.
// - A team is heard when a heard piece of its work is drawn in it, or a
//   statement every reader sees tied to it names it: what every reader
//   reads, never its lead's interview, which only admins read.

/** The brain as core holds it, before the floor: what `servedBrain` serves from. */
export type HeldWorkspace = Omit<Workspace, "statements" | "known"> & {
  statements: HeldStatement[];
};

/** What a source says a statement rests on. */
export const restsOnOf = (source: Source | undefined): RestsOn => {
  if (source === undefined) {
    return "said";
  }
  if (source.kind === "interview" || source.kind === "chat") {
    return "said";
  }
  if (source.kind === "runLog") {
    return "done";
  }
  return source.connection === "pulse" || source.connection === "signIn"
    ? "seen"
    : "written";
};

/** How far the brain knows its work and teams, and what the floor ties. */
export interface Known {
  /** Each workflow's and candidate's state, by id. */
  work: ReadonlyMap<string, Confidence>;
  /** Each team's state, by id. */
  teams: ReadonlyMap<string, Confidence>;
  /** The statements every reader may see with their source and teams. */
  tied: ReadonlySet<string>;
}

/** How far `ws` knows its work and teams, and which of its statements the floor ties. */
export const knownOf = (
  ws: Pick<
    HeldWorkspace,
    "sources" | "statements" | "workflows" | "candidates" | "teams"
  >
): Known => {
  const sources = new Map(ws.sources.map((source) => [source.id, source]));
  const conversations = new Map<string, Set<string>>();
  for (const { candidateId, sourceId } of ws.statements) {
    if (
      candidateId !== undefined &&
      restsOnOf(sources.get(sourceId)) === "said"
    ) {
      conversations.set(
        candidateId,
        (conversations.get(candidateId) ?? new Set()).add(sourceId)
      );
    }
  }
  const told = (work: string): boolean =>
    (conversations.get(work)?.size ?? 0) >= minTeamShown;
  const drawn = (id: string): boolean =>
    ws.workflows.some(
      (workflow) =>
        workflow.id === id && workflow.drawings?.at(-1) !== undefined
    );
  const work = new Map<string, Confidence>(
    [...ws.workflows, ...ws.candidates].map(({ id }) => [
      id,
      drawn(id) || told(id) ? "heard" : "waiting",
    ])
  );
  const tied = new Set(
    ws.statements
      .filter(
        ({ id, candidateId }) =>
          id.startsWith(onboardingIdPrefix) ||
          (candidateId !== undefined && told(candidateId))
      )
      .map(({ id }) => id)
  );
  const heardTeams = new Set([
    ...ws.workflows.flatMap(({ id, teamId }) =>
      teamId !== undefined && work.get(id) === "heard" ? [teamId] : []
    ),
    ...ws.statements.flatMap(({ id, teamIds }) =>
      tied.has(id) ? teamIds : []
    ),
  ]);
  const teams = new Map<string, Confidence>(
    ws.teams.map(({ id }) => [id, heardTeams.has(id) ? "heard" : "waiting"])
  );
  return { work, teams, tied };
};

/** The ISO week `source` came in, as a statement resting on it carries it. */
export const weekOf = (source: Source | undefined): string =>
  isoWeekOf(source?.date ?? "");

/** `held` as `brain.read` serves it: each statement with the marker the floor allows, and how far each piece of work and team is known. */
export const servedBrain = (held: HeldWorkspace): Workspace => {
  const known = knownOf(held);
  const sources = new Map(held.sources.map((source) => [source.id, source]));
  return {
    ...held,
    statements: held.statements.map(
      ({ sourceId, teamIds, ...statement }): Statement => {
        const source = sources.get(sourceId);
        return {
          ...statement,
          restsOn: restsOnOf(source),
          week: weekOf(source),
          ...(known.tied.has(statement.id)
            ? { sourceId, teamIds }
            : { teamIds: [] }),
        };
      }
    ),
    known: {
      work: Object.fromEntries(known.work),
      teams: Object.fromEntries(known.teams),
    },
  };
};
