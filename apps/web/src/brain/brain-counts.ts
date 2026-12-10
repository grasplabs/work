import type { Workspace } from "@grasp-os/shared/brain";
import { t } from "@lingui/core/macro";

import type { Atlas, AtlasRegion, RegionId } from "./brain-atlas.ts";
import { given } from "./brain.ts";
import type { Note } from "./brain.ts";

/**
 * What the brain still asks, counted once, and what each region holds, counted by state: the one
 * counting the map's names, the list beside the brain and the sidebar all read.
 *
 * Two different things, never mixed. Known and Still waiting are notes, counted by their own state
 * (`isWaiting` in brain-atlas.ts). Still open is questions: each one counted once, in the region of
 * the first note it is about; the board's own questions on the board; a question about tools alone
 * under Tools, which belong to no region; one about nothing the brain holds where it was noticed,
 * with what came in. A team not interviewed yet or a tool not seen in use yet is not a question: it
 * is a note still waiting.
 */

/** Where tools are counted: beside the regions, as they belong to none. */
export const TOOLS = "tools";

/** Where something is counted: a region of the brain, or the tools. */
export type Place = RegionId | typeof TOOLS;

/** A question still open, and the one place it is counted. */
export interface OpenQuestion {
  id: string;
  /** The note to go to: the gap itself, or the vision for the board's own questions. */
  noteId: string;
  /** The notes it is about, in the order it names them. */
  subjects: string[];
  /** Where it is counted. */
  place: Place;
  /** The note it is counted under in that place: the team whose work it is about, else what it is about. */
  holder?: string;
  /** What is missing, in plain words. */
  question: string;
}

/** The notes a gap is about: a statement stands for its work, its teams and its tools; a drawn workflow for its work and its team. A source is only where something was said, never a subject. */
const subjectsOf = (
  ws: Workspace,
  notes: ReadonlyMap<string, Note>,
  about: string[]
): string[] => {
  const named = about.flatMap((id): (string | undefined)[] => {
    if (notes.has(id)) {
      return [id];
    }
    const statement = ws.statements.find((each) => each.id === id);
    if (statement) {
      return [
        statement.candidateId,
        ...statement.teamIds,
        ...statement.toolIds,
      ];
    }
    const workflow = ws.workflows.find((each) => each.id === id);
    return workflow
      ? [
          ws.candidates.find((each) => each.workflowId === workflow.id)?.id,
          workflow.teamId,
        ]
      : [];
  });
  return [
    ...new Set(
      named
        .filter(given)
        .filter((id) => notes.has(id) && notes.get(id)?.kind !== "source")
    ),
  ];
};

/** One of the board's own questions: on the vision, on the board. */
const boardQuestion = (id: string, question: string): OpenQuestion => ({
  id,
  noteId: "vision",
  subjects: ["vision"],
  place: "frontal",
  holder: "vision",
  question,
});

/**
 * Every question still open, each in the one place it is counted: the region of the first note it
 * is about; Tools when it is about tools alone; what came in when it is about nothing the brain
 * holds. Then the board's own: the budget for AI and who approves a new tool, unless a question
 * already asks about the vision.
 */
export const openQuestionsOf = (
  ws: Workspace,
  notes: ReadonlyMap<string, Note>,
  home: ReadonlyMap<string, RegionId>,
  teamOf: ReadonlyMap<string, string>
): OpenQuestion[] => {
  const open = ws.gaps
    .filter((gap) => !given(gap.closedAt) && notes.has(gap.id))
    .map((gap): OpenQuestion => {
      const subjects = subjectsOf(ws, notes, gap.about);
      const placed = subjects.find((id) => home.has(id));
      let place: Place = "stem";
      if (placed !== undefined) {
        place = home.get(placed) ?? place;
      } else if (subjects.some((id) => notes.get(id)?.kind === "tool")) {
        place = TOOLS;
      }
      const holder =
        placed === undefined ? undefined : (teamOf.get(placed) ?? placed);
      return {
        id: gap.id,
        noteId: gap.id,
        subjects,
        place,
        ...(holder === undefined ? {} : { holder }),
        question: gap.question,
      };
    });
  if (
    !notes.has("vision") ||
    open.some((item) => item.subjects.includes("vision"))
  ) {
    return open;
  }
  return [
    ...open,
    ...(ws.vision.budget.length === 0
      ? [
          boardQuestion(
            "vision:budget",
            t`The monthly budget for AI is not set yet.`
          ),
        ]
      : []),
    ...(ws.vision.toolApproval.length === 0
      ? [
          boardQuestion(
            "vision:approval",
            t`Nobody is named yet to approve a new tool.`
          ),
        ]
      : []),
  ];
};

/** One row of the count: a region, or the tools. */
export interface CountRow {
  id: Place;
  name: string;
  /** What it holds, in a line. */
  does: string;
  /** Its notes by state; none for what came in, as sources have no state. */
  notes?: { known: number; waiting: number };
  /** Its questions still open. */
  open: number;
}

/** What is counted by state: neither a question nor a folder of sources. */
const counted = (note: Note): boolean =>
  note.kind !== "gap" && note.kind !== "channel";

/** Its notes by state, from the state each note has. */
const byState = (
  notes: Note[],
  waiting: string[]
): { known: number; waiting: number } => {
  const shown = notes.filter(counted);
  const still = shown.filter((note) => waiting.includes(note.id)).length;
  return { known: shown.length - still, waiting: still };
};

/** The regions the company fills, in its order (`AtlasRegion.order`): the board, its groups of teams, what came in. */
export const inCompanyOrder = (atlas: Atlas): AtlasRegion[] =>
  atlas.regions
    .filter((region) => region.name !== "")
    .toSorted((a, b) => a.order - b.order);

/** A row per region the company fills, in the company's order, then one for the tools. Their questions add up to every question still open. */
export const countRows = (atlas: Atlas): CountRow[] => [
  ...inCompanyOrder(atlas).map((region): CountRow => ({
    id: region.id,
    name: region.name,
    does: region.does,
    ...(region.id === "stem"
      ? {}
      : { notes: byState(region.notes, region.waiting) }),
    open: region.open.length,
  })),
  {
    id: TOOLS,
    name: t`Tools`,
    does: t`Named by the teams, in no region`,
    notes: byState(atlas.tools.notes, atlas.tools.waiting),
    open: atlas.tools.open.length,
  },
];

/** How many questions are still open under a note: a team's own and its work's, or what is about that note. */
export const openUnder = (atlas: Atlas, noteId: string): number =>
  atlas.open.filter((item) => item.holder === noteId).length;
