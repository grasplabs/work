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
import { countRows, TOOLS } from "./brain-counts.ts";
import { buildBrain } from "./brain.ts";
import { testWorkspace } from "./test-workspace.ts";

// The prototype's tests of the atlas, on the brain's test company: the
// board in front, the company's groups of teams in the lobes, what came
// in at the stem.

/** A question still open, noticed in a conversation with customer service. */
const asked = (id: string, about: string[]): Gap => ({
  id,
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
    const placeOf = (id: string) =>
      atlas.open.filter((item) => item.id === id).map((item) => item.place);
    expect({
      // About the vision: the board's, and the board's own budget question is not asked twice.
      budget: placeOf("gap-budget"),
      askedTwice: placeOf("vision:budget"),
      // About a team and its work: only where they are, never again where it was noticed.
      complaints: placeOf("gap-complaints-volume"),
      // About a statement: where the work it is about sits.
      forwarding: placeOf("gap-forwarding"),
      // About nothing the brain holds: with what came in, where it was noticed.
      chatgpt: placeOf("gap-chatgpt"),
      answered: placeOf("gap-invoice-limit"),
    }).toStrictEqual({
      budget: ["frontal"],
      askedTwice: [],
      complaints: ["occipital"],
      forwarding: ["parietal"],
      chatgpt: ["stem"],
      answered: [],
    });
    const rows = countRows(atlas);
    expect(rows.reduce((sum, row) => sum + row.open, 0)).toBe(
      ws.gaps.filter((gap) => gap.closedAt === undefined).length
    );
  });

  it("counts a question about tools alone under Tools, and one that also names work in the work's region", () => {
    const withTools: Workspace = {
      ...ws,
      gaps: [
        ...ws.gaps,
        asked("gap-crm-allowed", ["tool-crm"]),
        asked("gap-crm-for-email", ["tool-crm", "cand-email"]),
      ],
    };
    const counted = atlasOf(withTools, buildBrain(withTools));
    const rows = Object.fromEntries(
      countRows(counted).map((row) => [row.id, row.open])
    );
    expect({
      tools: counted.tools.open.map((item) => item.id),
      toolsRow: rows[TOOLS],
      front: counted.open.find((item) => item.id === "gap-crm-for-email")
        ?.place,
      total: Object.values(rows).reduce((sum, open) => sum + (open ?? 0), 0),
    }).toStrictEqual({
      tools: ["gap-crm-allowed"],
      toolsRow: 1,
      front: "parietal",
      total: counted.open.length,
    });
  });

  it("counts a team not interviewed yet and a tool not seen in use yet as still waiting, not as questions", () => {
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
      tools: counted.open.some((item) =>
        item.subjects.some((id) => id.startsWith("tool-"))
      ),
      toolsWaiting: countRows(counted).find((row) => row.id === TOOLS)?.notes
        ?.waiting,
    }).toStrictEqual({
      waiting: true,
      asked: false,
      tools: false,
      toolsWaiting: ws.tools.length,
    });
    expect(back?.notes?.waiting).toBe(finance?.waiting.length);
  });

  it("counts as waiting only what the note itself says is not there yet", () => {
    for (const each of atlas.regions) {
      expect(
        each.waiting.every(
          (id) =>
            brain.notes
              .find((note) => note.id === id)
              ?.tags.some((tag) =>
                ["not-interviewed", "never-mentioned", "reported"].includes(tag)
              ) === true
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
