import type { Source, Statement, Workspace } from "@grasp-os/shared/brain";
import { describe, expect, it } from "vite-plus/test";

import { atlasOf } from "./brain-atlas.ts";
import { brainLinks } from "./brain-links.ts";
import { buildBrain } from "./brain.ts";
import { testWorkspace } from "./test-workspace.ts";
import { groundOf } from "./thinking/ground.ts";
import { labelOf } from "./witness.ts";

// Who told a handover from which side, and who said what, as the brain
// reads it (`speakerOf`): a source whose speaker's team a replaced kickoff
// dropped (`speakerTeamMissing`) speaks for the teams it still names,
// none of them its speaker's, so none is credited with what it said.

/** Two teams of their own, Zeta before Alpha in the company's order; five clerks in each. */
const teams = ["team-zeta", "team-alpha"].map((id) => ({
  id,
  name: id === "team-zeta" ? "Zeta" : "Alpha",
  sourceId: "src-directory",
  counts: [
    {
      sourceId: "src-directory",
      date: "2026-08-20",
      people: 9,
      roles: [{ name: "Clerk", people: 5 }],
    },
  ],
  stakeholders: [],
}));

/** An interview of a clerk for `teamIds`, the first its speaker's own unless `missing`. */
const interview = (id: string, teamIds: string[], missing = false): Source => ({
  id,
  kind: "interview",
  title: `Interviews ${id}`,
  date: "2026-10-12",
  who: "Clerk",
  teamIds,
  ...(missing ? { speakerTeamMissing: true as const } : {}),
});

/** A handover between Zeta and Alpha, told in `sourceId`. */
const handover = (sourceId: string): Statement => ({
  id: `st-${sourceId}`,
  kind: "handover",
  text: `Invoices go from Zeta to Alpha (${sourceId}).`,
  sourceId,
  teamIds: ["team-alpha", "team-zeta"],
  toolIds: [],
  candidateId: "cand-invoices",
});

/** The test company with these teams and `sources`, each telling the handover. */
const told = (sources: Source[]): Workspace => {
  const ws = testWorkspace();
  return {
    ...ws,
    teams: [...ws.teams, ...teams],
    sources: [...ws.sources, ...sources],
    candidates: [
      ...ws.candidates,
      { id: "cand-invoices", name: "Handing invoices over" },
    ],
    statements: [...ws.statements, ...sources.map(({ id }) => handover(id))],
  };
};

/** What the brain makes of `ws`'s handover, and of who told it. */
const readOf = (ws: Workspace) => {
  const brain = buildBrain(ws);
  const ground = groundOf(ws, brain, atlasOf(ws, brain));
  const link = brainLinks(ws).find(({ id }) =>
    id.startsWith("handover:cand-invoices:")
  );
  return {
    link: {
      teams: link?.teams,
      confirmed: link?.confirmed,
      bothSides: link?.bothSides,
    },
    labels: ws.sources
      .filter(({ id }) => id.startsWith("src-told-"))
      .map((source) => labelOf(ws, source)),
    toldBy: ground.statements
      .filter(({ id }) => id.startsWith("st-src-told-"))
      .map(({ teamId, who }) => ({ teamId, who })),
    teamsShown: ground.teams
      .filter(({ id }) => id === "team-zeta" || id === "team-alpha")
      .map(({ id }) => id),
  };
};

describe("who told a handover", () => {
  it("confirms no handover from a source whose speaker's team is gone, whose teams were sorted", () => {
    // Its speaker's team is gone: Alpha and Zeta remain, sorted.
    const ws = told([
      interview("src-told-missing", ["team-alpha", "team-zeta"], true),
      interview("src-told-zeta", ["team-zeta", "team-alpha"]),
    ]);
    expect(readOf(ws)).toStrictEqual({
      // Both teams still show, the handover between them only proposed.
      link: {
        teams: ["team-zeta", "team-alpha"],
        confirmed: false,
        bothSides: false,
      },
      labels: [undefined, "Clerk, Zeta"],
      toldBy: [{ teamId: "team-zeta", who: "Clerk" }],
      teamsShown: ["team-zeta", "team-alpha"],
    });
  });

  it("confirms a handover each team told from its own side", () => {
    const ws = told([
      interview("src-told-alpha", ["team-alpha", "team-zeta"]),
      interview("src-told-zeta", ["team-zeta", "team-alpha"]),
    ]);
    expect(readOf(ws)).toStrictEqual({
      link: {
        teams: ["team-zeta", "team-alpha"],
        confirmed: true,
        bothSides: true,
      },
      labels: ["Clerk, Alpha", "Clerk, Zeta"],
      toldBy: [
        { teamId: "team-alpha", who: "Clerk" },
        { teamId: "team-zeta", who: "Clerk" },
      ],
      teamsShown: ["team-zeta", "team-alpha"],
    });
  });
});
