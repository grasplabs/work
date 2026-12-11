import type { Gap, Workspace } from "@grasp-os/shared/brain";
import { describe, expect, it } from "vite-plus/test";

import {
  atlasOf,
  groupsOf,
  OTHER_TEAMS,
  LOBES,
  signalPaths,
  TEAM_FOLDER,
} from "./brain-atlas.ts";
import type { AtlasRegion, RegionId } from "./brain-atlas.ts";
import { countRows, openAboutTool, openUnder, TOOLS } from "./brain-counts.ts";
import { buildBrain } from "./brain.ts";
import { testWorkspace } from "./test-workspace.ts";

// The prototype's tests of the atlas, on the brain's test company: the
// board in front, the company's groups of teams in the lobes, what came
// in at the stem.

/** A question still open, noticed in a conversation with customer service. */
const asked = (id: string, about: string[]): Gap => ({
  id,
  step: "notAsked",
  question: "Is it allowed?",
  owner: "Head of IT",
  sourceId: "src-service",
  about,
});

describe(atlasOf, () => {
  const ws = testWorkspace();
  const brain = buildBrain(ws);
  const atlas = atlasOf(ws, brain);
  const region = (id: RegionId): AtlasRegion => {
    const found = atlas.regions.find((each) => each.id === id);
    if (!found) {
      throw new Error(`No region ${id}`);
    }
    return found;
  };

  it("puts the board in front, each of the company's groups of teams in a lobe with its work, and what came in at the stem", () => {
    expect({
      homes: Object.fromEntries(
        [
          "vision",
          "goal-answer",
          "src-vision",
          "sources-conversations",
          "team-service",
          "email-triage",
          "team-finance",
          "team-revenue",
        ].map((id) => [id, atlas.home.get(id)])
      ),
      names: LOBES.map((id) => region(id).name),
      does: region("parietal").does,
      // A team's work sits in the team's own folder.
      teamPath: region("parietal").notes.find(
        (note) => note.id === "team-service"
      )?.path,
      // Systems and questions have no region of their own: they sit beside the work.
      unplaced: ["company", "gap-budget"].filter((id) => atlas.home.has(id)),
    }).toStrictEqual({
      homes: {
        vision: "frontal",
        "goal-answer": "frontal",
        "src-vision": "stem",
        "sources-conversations": "stem",
        "team-service": "parietal",
        "email-triage": undefined,
        "team-finance": "occipital",
        // In no region yet: with the others waiting, under "Other teams".
        "team-revenue": "cerebellum",
      },
      names: ["Front office", "Back office", "Other teams", ""],
      does: "Customer service, Mortgage advice, and Client onboarding",
      teamPath: [TEAM_FOLDER, "team-service"],
      unplaced: [],
    });
    const work = region("parietal").notes.filter(
      (note) => note.kind === "candidate"
    );
    expect(work.length).toBeGreaterThan(0);
    expect(work.every((note) => note.path[0] === TEAM_FOLDER)).toBeTruthy();
  });

  it("shows the teams in no region, and the regions the four lobes have no room for, together under Other teams", () => {
    const none = groupsOf({ ...ws, teamGroups: [] });
    const five: Workspace = {
      ...ws,
      teamGroups: ws.teams.slice(0, 5).map((team) => ({
        id: `g-${team.id}`,
        name: team.name,
        teamIds: [team.id],
      })),
    };
    const many = groupsOf(five);
    const partly: Workspace = {
      ...ws,
      teamGroups: [
        {
          id: "g",
          name: "Front office",
          teamIds: ["team-service", "team-gone"],
        },
      ],
    };
    expect({
      none: none.map(({ id, teamIds }) => ({ id, teams: teamIds.length })),
      many: many.map(({ id }) => id),
      // The fourth lobe holds every team past the third region, and those in none.
      rest: many.at(-1)?.teamIds.toSorted(),
      partly: groupsOf(partly)[0],
    }).toStrictEqual({
      none: [{ id: OTHER_TEAMS, teams: ws.teams.length }],
      many: [...five.teamGroups.slice(0, 3).map(({ id }) => id), OTHER_TEAMS],
      rest: ws.teams
        .slice(3)
        .map((team) => team.id)
        .toSorted(),
      partly: {
        id: "g",
        name: "Front office",
        teamIds: ["team-service"],
      },
    });
  });

  it("counts each question still open once, in the region of the first note it is about", () => {
    const named: Workspace = {
      ...ws,
      gaps: [
        ...ws.gaps,
        // About work in one region and a team in another: only in the first one's.
        asked("gap-two-regions", ["cand-email", "team-finance"]),
        // About a note the brain no longer holds: with what came in, as about nothing it holds.
        asked("gap-gone", ["team-gone"]),
      ],
    };
    const counted = atlasOf(named, buildBrain(named));
    const placeOf = (id: string) =>
      counted.open.filter((item) => item.id === id).map((item) => item.place);
    expect({
      // About the vision: the board's.
      budget: placeOf("gap-budget"),
      // About a team and its work: only where they are, never again where it was noticed.
      complaints: placeOf("gap-complaints-volume"),
      // About a statement: where the work it is about sits.
      forwarding: placeOf("gap-forwarding"),
      // About nothing the brain holds: with what came in, where it was noticed.
      chatgpt: placeOf("gap-chatgpt"),
      twoRegions: placeOf("gap-two-regions"),
      gone: placeOf("gap-gone"),
      answered: placeOf("gap-invoice-limit"),
    }).toStrictEqual({
      budget: ["frontal"],
      complaints: ["occipital"],
      forwarding: ["parietal"],
      chatgpt: ["stem"],
      twoRegions: ["parietal"],
      gone: ["stem"],
      answered: [],
    });
    const rows = countRows(counted);
    // Each question still open, and the board's budget, which has no answer.
    expect(rows.reduce((sum, row) => sum + row.open, 0)).toBe(
      named.gaps.filter((gap) => gap.closedAt === undefined).length + 1
    );
  });

  it("counts a question under the team whose work it is about, or under what it is about", () => {
    const named: Workspace = {
      ...ws,
      gaps: [
        ...ws.gaps,
        asked("gap-two-regions", ["cand-email", "team-finance"]),
      ],
    };
    const counted = atlasOf(named, buildBrain(named));
    expect({
      // The team whose work they are about holds them, not the work, nor the team named second:
      // the question about forwarding and the one about two regions.
      service: openUnder(counted, "team-service"),
      work: openUnder(counted, "cand-email"),
      finance: openUnder(counted, "team-finance"),
      // The question about the budget, and the board's own one about it, which has no answer.
      vision: openUnder(counted, "vision"),
    }).toStrictEqual({ service: 2, work: 0, finance: 0, vision: 2 });
  });

  it("asks each of the board's own questions while it has no answer, beside every question asked about the vision", () => {
    const boardOf = (changed: Partial<Workspace>) => {
      const board: Workspace = { ...ws, ...changed };
      return atlasOf(board, buildBrain(board))
        .open.filter((item) => item.place === "frontal")
        .map((item) => item.id)
        .toSorted();
    };
    const answer = { text: "Yes", sourceId: "src-vision", date: "2026-08-25" };
    expect({
      // The budget has no answer, who approves a tool has one: the budget is asked, and so is the
      // question about the vision, as it stands.
      asked: boardOf({}),
      none: boardOf({
        gaps: ws.gaps.filter((gap) => gap.id !== "gap-budget"),
      }),
      both: boardOf({ vision: { ...ws.vision, toolApproval: [] } }),
      answered: boardOf({ vision: { ...ws.vision, budget: [answer] } }),
    }).toStrictEqual({
      asked: ["gap-budget", "vision:budget"],
      none: ["vision:budget"],
      both: ["gap-budget", "vision:approval", "vision:budget"],
      answered: ["gap-budget"],
    });
  });

  it("counts a question about tools alone under Tools, and one that also names work in the work's region", () => {
    const withTools: Workspace = {
      ...ws,
      gaps: [
        ...ws.gaps,
        asked("gap-crm-allowed", ["tool-crm"]),
        asked("gap-crm-for-email", ["tool-crm", "cand-email"]),
        // About what someone said of a tool, not the tool itself.
        asked("gap-crm-said", ["st-crm-slow"]),
        asked("gap-crm-finance-said", ["st-crm-waits"]),
      ],
      statements: [
        ...ws.statements,
        {
          id: "st-crm-slow",
          kind: "blocker",
          text: "The CRM is slow.",
          sourceId: "src-service",
          teamIds: [],
          toolIds: ["tool-crm"],
        },
        {
          id: "st-crm-waits",
          kind: "blocker",
          text: "Finance waits on the CRM.",
          sourceId: "src-service",
          teamIds: ["team-finance"],
          toolIds: ["tool-crm"],
        },
      ],
    };
    const counted = atlasOf(withTools, buildBrain(withTools));
    const rows = Object.fromEntries(
      countRows(counted).map((row) => [row.id, row.open])
    );
    expect({
      tools: counted.tools.open.map((item) => item.id),
      toolsRow: rows[TOOLS],
      // The tool it names is marked on the list of tools; one named beside work is not.
      crm: openAboutTool(counted, "tool-crm"),
      outlook: openAboutTool(counted, "tool-outlook"),
      front: counted.open.find((item) => item.id === "gap-crm-for-email")
        ?.place,
      // One about a statement that names a tool falls where its other subjects are, else with
      // what came in: only a question that names the tool itself is the tool's.
      said: counted.open.find((item) => item.id === "gap-crm-said")?.place,
      saidByFinance: counted.open.find(
        (item) => item.id === "gap-crm-finance-said"
      )?.place,
      total: Object.values(rows).reduce((sum, open) => sum + (open ?? 0), 0),
    }).toStrictEqual({
      tools: ["gap-crm-allowed"],
      toolsRow: 1,
      crm: 1,
      outlook: 0,
      front: "parietal",
      said: "stem",
      saidByFinance: counted.home.get("team-finance"),
      total: counted.open.length,
    });
  });

  it("has no row for the tools while the teams named none", () => {
    const none: Workspace = {
      ...ws,
      tools: [],
      statements: ws.statements.map((statement) => ({
        ...statement,
        toolIds: [],
      })),
    };
    const rows = countRows(atlasOf(none, buildBrain(none)));
    expect(rows.map((row) => row.id)).toStrictEqual([
      "frontal",
      "parietal",
      "occipital",
      "cerebellum",
      "stem",
    ]);
  });

  it("counts a team not interviewed yet as still waiting, not as a question", () => {
    const notInterviewed: Workspace = {
      ...ws,
      sources: ws.sources.filter(
        (source) => source.teamIds?.includes("team-finance") !== true
      ),
    };
    const counted = atlasOf(notInterviewed, buildBrain(notInterviewed));
    const back = countRows(counted).find((row) => row.id === "occipital");
    const finance = counted.regions.find((each) => each.id === "occipital");
    expect({
      waiting: finance?.waiting.includes("team-finance"),
      asked: counted.open.some((item) =>
        item.subjects.includes("team-finance")
      ),
      backWaiting:
        back === undefined || back.id === TOOLS
          ? undefined
          : back.notes?.waiting,
    }).toStrictEqual({
      waiting: true,
      asked: false,
      backWaiting: finance?.waiting.length,
    });
  });

  it("counts as waiting only what the note itself says is not there yet", () => {
    for (const each of atlas.regions) {
      expect(
        each.waiting.every(
          (id) =>
            brain.notes
              .find((note) => note.id === id)
              ?.tags.includes("not-interviewed") === true
        )
      ).toBeTruthy();
    }
  });

  const between = (a: RegionId, b: RegionId) =>
    brain.edges.filter(
      ([from, to]) =>
        (atlas.home.get(from) === a && atlas.home.get(to) === b) ||
        (atlas.home.get(from) === b && atlas.home.get(to) === a)
    ).length;

  it("counts the links between regions from the brain's own edges", () => {
    expect(region("parietal").links.stem).toBe(between("parietal", "stem"));
    expect(region("parietal").links.occipital ?? 0).toBe(
      between("parietal", "occipital")
    );
    expect(region("parietal").links.parietal).toBeUndefined();
  });
});

describe(signalPaths, () => {
  const ws = testWorkspace();
  const atlas = atlasOf(ws, buildBrain(ws));

  it("runs each statement from the source that heard it, up the spine, to the teams and the work it is about", () => {
    const paths = signalPaths(ws, atlas);
    expect(paths.length).toBeGreaterThan(10);
    expect(
      paths.every((path) => path[0] === "stem" && path.length >= 2)
    ).toBeTruthy();
  });
});
