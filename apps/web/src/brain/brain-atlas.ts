import type { TeamGroup, Workspace } from "@grasp-os/shared/brain";
import { msg, t } from "@lingui/core/macro";

import { formatList } from "../format.ts";
import { openQuestionsOf, TOOLS } from "./brain-counts.ts";
import type { OpenQuestion } from "./brain-counts.ts";
import { brainLinks } from "./brain-links.ts";
import type { BrainLink } from "./brain-links.ts";
import type { Brain, Note } from "./brain.ts";

/**
 * The brain as an atlas, as the prototype has it (`lib/brain-atlas.ts`): the company in the
 * brain's six regions. Its groups of teams, as the company names them, fill the four lobes, each
 * team with the work it does. The board, with the vision and its goals, is the frontal lobe, which
 * plans. And the brainstem with its spine is what came in: every conversation, document and
 * connection, through which everything the brain knows arrived. Systems, applications and
 * questions have no region of their own: a question sits beside the team or work it is about.
 *
 * Everything here is a fact derived from the records, as in the rest of the brain: what each region
 * holds, what is still waiting (a note whose own state says "not yet"), and what is still open (a
 * question someone can answer). Nothing is ranked or scored; lists keep the company's order.
 */

export type RegionId =
  | "frontal"
  | "parietal"
  | "temporal"
  | "occipital"
  | "cerebellum"
  | "stem";

/** The regions in the order the brain's dots draw them: front to back and top to bottom, as the brain is seen from its side. */
export const REGION_IDS: RegionId[] = [
  "frontal",
  "parietal",
  "temporal",
  "occipital",
  "cerebellum",
  "stem",
];

/** The lobes that hold the company's groups of teams, in the order the groups fill them. */
export const LOBES: RegionId[] = [
  "parietal",
  "occipital",
  "cerebellum",
  "temporal",
];

/** A team's work sits with the team, in a folder of the region named after it: the folder's path starts with this. */
export const TEAM_FOLDER = "@team";

interface Region {
  id: RegionId;
  /** Its name: the company's own for a group of teams, the board in front, what came in at the stem. */
  name: string;
  /** What it holds, in one line: the teams in it, or what the front and the stem are for. */
  does: string;
}

export interface AtlasRegion extends Region {
  /** What it shows: in a lobe, each team and its work in the team's own folder (`TEAM_FOLDER`). */
  notes: Note[];
  /** The group of teams it holds; none in front and at the stem. */
  group?: TeamGroup;
  /** Where it stands in the company's order: the board first, its groups of teams as it orders them, what came in last. */
  order: number;
  /** Notes whose own state says "not yet" (`isWaiting`): seen but never named, invited but not interviewed. */
  waiting: string[];
  /** The questions still open that are counted here (brain-counts.ts). */
  open: OpenQuestion[];
  /** How many links run from this region to each other one. */
  links: Partial<Record<RegionId, number>>;
}

/** One end-to-end line of a link (`BrainLink`): from its piece of work to a team it joins, or from team to team when the work has no team. */
export interface Nerve {
  a: string;
  b: string;
  link: BrainLink;
}

export interface Atlas {
  regions: AtlasRegion[];
  /** The links drawn as nerves, confirmed or proposed, each as the lines it runs along. */
  nerves: Nerve[];
  /** Every question still open, once, each in the one place it is counted (brain-counts.ts). */
  open: OpenQuestion[];
  /** The tools, which belong to no region and have no state: their notes, and the questions about tools alone. */
  tools: { notes: Note[]; open: OpenQuestion[] };
  /** Each note's region; the company has none, as it is the whole brain, and neither have tools and gaps, which sit beside the work. */
  home: Map<string, RegionId>;
}

/** What the front and the stem are called, and what the groups beyond the lobes share. */
const boardName = msg`Board`;
const stemName = msg({
  message: "What came in",
  context: "the brainstem: every conversation, document and connection",
});

/** The id of the region the teams in no group share, and the groups beyond the lobes. */
export const OTHER_TEAMS = "group-other";

/**
 * The company's groups of teams, one for each lobe, in its order. The teams in none share the
 * last lobe as "Other teams", and so do the groups the four lobes have no room for.
 */
export const groupsOf = (ws: Workspace): TeamGroup[] => {
  const known = new Set(ws.teams.map((team) => team.id));
  const kept = ws.teamGroups
    .map((group) => ({
      ...group,
      teamIds: group.teamIds.filter((id) => known.has(id)),
    }))
    .filter((group) => group.teamIds.length > 0);
  const placed = new Set(kept.flatMap((group) => group.teamIds));
  const waiting = ws.teams
    .filter((team) => !placed.has(team.id))
    .map((team) => team.id);
  const room =
    waiting.length === 0 && kept.length <= LOBES.length
      ? LOBES.length
      : LOBES.length - 1;
  const rest = [
    ...kept.slice(room).flatMap((group) => group.teamIds),
    ...waiting,
  ];
  return rest.length === 0
    ? kept.slice(0, room)
    : [
        ...kept.slice(0, room),
        {
          id: OTHER_TEAMS,
          name: t`Other teams`,
          teamIds: rest,
        },
      ];
};

/** The team a piece of work belongs to: its workflow's main team, else the first team that told of it. */
export const teamOfWork = (ws: Workspace, note: Note): string | undefined => {
  const candidate = ws.candidates.find((each) => each.id === note.id);
  const workflow =
    candidate?.workflowId === undefined
      ? undefined
      : ws.workflows.find((each) => each.id === candidate.workflowId);
  return (
    workflow?.teamId ??
    note.links.find((id) => ws.teams.some((team) => team.id === id))
  );
};

/** Waiting, from the tags the brain already writes. Not a tool's "reported": a tool has no state (core sends none), and belongs to no region. */
const WAITING_TAGS = ["not-interviewed", "never-mentioned"];

/** Whether a note's own state says "not yet", else it is known: the one place the Brain's pages read a note's state from. */
export const isWaiting = (note: Note): boolean =>
  note.kind !== "gap" && WAITING_TAGS.some((tag) => note.tags.includes(tag));

/** The notes among `notes` still waiting, by id. */
const waitingIn = (notes: Note[]): string[] =>
  notes.filter((note) => isWaiting(note)).map((note) => note.id);

/** The region a note lives in, and the team whose folder it sits in when it is in a lobe. */
const placeOf = (
  ws: Workspace,
  note: Note,
  lobeOfTeam: ReadonlyMap<string, RegionId>
): { region?: RegionId; team?: string } => {
  if (note.kind === "vision" || note.kind === "goal") {
    return { region: "frontal" };
  }
  if (note.kind === "source" || note.kind === "channel") {
    return { region: "stem" };
  }
  let team: string | undefined;
  if (note.kind === "team") {
    team = note.id;
  } else if (note.kind === "candidate") {
    team = teamOfWork(ws, note);
  }
  const lobe = team === undefined ? undefined : lobeOfTeam.get(team);
  return lobe === undefined ? {} : { region: lobe, team };
};

/** What a region is called, and what it holds in a line. */
const nameOf = (
  id: RegionId,
  group: TeamGroup | undefined,
  ws: Workspace
): Region => {
  if (id === "frontal") {
    return { id, name: t(boardName), does: t`Plans and goals` };
  }
  if (id === "stem") {
    return {
      id,
      name: t(stemName),
      does: t`What was heard, written and connected`,
    };
  }
  const teams = (group?.teamIds ?? []).map(
    (team) => ws.teams.find((each) => each.id === team)?.name ?? team
  );
  return { id, name: group?.name ?? "", does: formatList(teams) };
};

export const atlasOf = (ws: Workspace, brain: Brain): Atlas => {
  const byId = new Map(brain.notes.map((note) => [note.id, note]));
  const groups = groupsOf(ws);
  const lobeOfTeam = new Map(
    groups.flatMap((group, index) => {
      const lobe = LOBES[index];
      return lobe === undefined
        ? []
        : group.teamIds.map((id) => [id, lobe] as const);
    })
  );
  // Each note's region, and the team whose folder it sits in when it is in a lobe.
  const home = new Map<string, RegionId>();
  const teamOf = new Map<string, string>();
  for (const note of brain.notes) {
    const { region, team } = placeOf(ws, note, lobeOfTeam);
    if (region === undefined) {
      continue;
    }
    home.set(note.id, region);
    if (team !== undefined) {
      teamOf.set(note.id, team);
    }
  }
  const open = openQuestionsOf(ws, byId, home, teamOf);
  const tools = brain.notes.filter((note) => note.kind === "tool");

  const regions = REGION_IDS.map((id): AtlasRegion => {
    const index = LOBES.indexOf(id);
    const group = index === -1 ? undefined : groups[index];
    // In a lobe each team is a folder of its own, its work in it: the team's note names the folder.
    const notes = brain.notes
      .filter((note) => home.get(note.id) === id)
      .map((note) => {
        const team = teamOf.get(note.id);
        return team === undefined
          ? note
          : { ...note, path: [TEAM_FOLDER, team] };
      });
    const links: Partial<Record<RegionId, number>> = {};
    for (const [from, to] of brain.edges) {
      const a = home.get(from);
      const b = home.get(to);
      if (!a || !b || a === b) {
        continue;
      }
      if (a === id) {
        links[b] = (links[b] ?? 0) + 1;
      }
      if (b === id) {
        links[a] = (links[a] ?? 0) + 1;
      }
    }
    return {
      ...nameOf(id, group, ws),
      ...(group === undefined ? {} : { group }),
      order: ["frontal", ...LOBES, "stem"].indexOf(id),
      notes,
      waiting: waitingIn(notes),
      open: open.filter((item) => item.place === id),
      links,
    };
  });
  // A link runs from its piece of work to each other team it joins: the work sits in its own team's folder already.
  const nerves = brainLinks(ws).flatMap((link): Nerve[] => {
    const own = teamOf.get(link.work);
    if (own !== undefined) {
      return link.teams
        .filter((team) => team !== own)
        .map((team) => ({ a: link.work, b: team, link }));
    }
    return link.teams.slice(1).flatMap((team, index) => {
      const from = link.teams[index];
      return from === undefined ? [] : [{ a: from, b: team, link }];
    });
  });
  return {
    regions,
    open,
    tools: {
      notes: tools,
      open: open.filter((item) => item.place === TOOLS),
    },
    home,
    nerves,
  };
};

/**
 * The way each statement runs through the brain, as the regions it passes: from the source that
 * heard it, up the spine from the stem, to the teams it is about and the work it belongs to. What
 * the brain fires when it is seen whole: every pulse is something somebody said.
 */
export const signalPaths = (ws: Workspace, atlas: Atlas): RegionId[][] => {
  const paths: RegionId[][] = [];
  for (const statement of ws.statements) {
    const stops = [
      statement.sourceId,
      ...statement.teamIds,
      statement.candidateId ?? "",
    ];
    const path: RegionId[] = [];
    for (const stop of stops) {
      const region = atlas.home.get(stop);
      if (region && path.at(-1) !== region) {
        path.push(region);
      }
    }
    if (path.length >= 2) {
      paths.push(path);
    }
  }
  return paths;
};
