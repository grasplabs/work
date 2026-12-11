import type { Atlas, AtlasRegion, RegionId } from "./brain-atlas.ts";
import { isWaiting, TEAM_FOLDER } from "./brain-atlas.ts";
import type { OpenQuestion } from "./brain-counts.ts";
import { inside, outlinePolygon, toEdge } from "./brain-outline.ts";
import type { Point } from "./brain-outline.ts";
import type { Note } from "./brain.ts";

// Where each mark of the still drawing stands (brain-drawing.tsx): one mark
// for each note a region holds, and an amber diamond for each question
// still open there. Pure and deterministic: a region's cells are a fixed
// grid inside its outline, its notes and questions go into them in one
// order that depends only on what they are (never on the order core sends
// them or on the screen), and no two marks share a cell, so none overlap.
//
// The order keeps what belongs together side by side: in a lobe each team
// and then its work, in front the vision and then its goals, at the stem
// the sources each way of collecting brought; a question in the cell after
// the note it is about. Within each, a stable hash of the id orders them.

/** What a mark stands for, which its shape says; its state is said by fill alone. */
type MarkKind = "vision" | "goal" | "team" | "work" | "source";

export interface PlacedMark {
  noteId: string;
  kind: MarkKind;
  /** Known or still waiting, from the note's own state (`isWaiting`); a source has none. */
  state?: "known" | "waiting";
  x: number;
  y: number;
}

interface PlacedQuestion {
  id: string;
  /** The note it opens: the question itself, or the vision for the board's own. */
  noteId: string;
  x: number;
  y: number;
}

export interface RegionMarks {
  region: RegionId;
  /** The distance between neighbouring cells, which sets how large a mark is. */
  pitch: number;
  marks: PlacedMark[];
  questions: PlacedQuestion[];
  /** How many notes and questions the region holds, and how many of them are drawn: fewer only past the room it has (`LEAST`). */
  total: number;
  drawn: number;
}

/** The widest spacing a region is drawn at, in the drawing's units: a few notes spread over their region rather than huddle. */
const WIDEST = 64;
/** The finest spacing at which a mark is still a mark you can see. */
const LEAST = 5.5;
/** From one spacing to the next, a tenth finer: the widest at which all a region holds fits is taken, so its marks fill it evenly, and a note added moves the others only when it crosses a step. */
const STEP = 0.9;
const PITCHES: readonly number[] = [
  ...Array.from(
    { length: Math.floor(Math.log(LEAST / WIDEST) / Math.log(STEP)) + 1 },
    (_, at) => WIDEST * STEP ** at
  ),
  LEAST,
];

/** A stable number for an id (32-bit FNV-1a): the same id is the same number in every browser, whatever else changes. */
const stableKey = (id: string): number => {
  let hash = 0x81_1c_9d_c5;
  for (let at = 0; at < id.length; at += 1) {
    // oxlint-disable-next-line no-bitwise -- FNV-1a
    hash = Math.imul(hash ^ (id.codePointAt(at) ?? 0), 0x01_00_01_93);
  }
  // oxlint-disable-next-line no-bitwise -- unsigned
  return hash >>> 0;
};

/** Notes in the order of their stable keys, ties by id. */
const byKey = <T extends { id: string }>(items: readonly T[]): T[] =>
  items.toSorted(
    (a, b) => stableKey(a.id) - stableKey(b.id) || a.id.localeCompare(b.id)
  );

/** How far in from its region's edge a cell is at least, in the drawing's units: more than the largest mark reaches. */
const MARGIN = 9;

const cellsFor = new Map<string, Point[]>();

/**
 * A region's cells at `pitch`: the points of a hexagonal grid inside its outline, centred on it,
 * each far enough from the edge that its mark stays inside the gap around its region. Row by row,
 * top to bottom, left to right. Kept once made.
 */
const cellsOf = (region: RegionId, pitch: number): Point[] => {
  const key = `${region}:${pitch}`;
  const kept = cellsFor.get(key);
  if (kept !== undefined) {
    return kept;
  }
  const polygon = outlinePolygon(region);
  const xs = polygon.map((point) => point.x);
  const ys = polygon.map((point) => point.y);
  const left = Math.min(...xs);
  const right = Math.max(...xs);
  const top = Math.min(...ys);
  const bottom = Math.max(...ys);
  const rise = pitch * Math.sqrt(3) * 0.5;
  // The grid centred on the region's box, so its cells sit as evenly on one side as the other.
  const across = left + ((right - left) % pitch) / 2;
  const down = top + ((bottom - top) % rise) / 2;
  const cells: Point[] = [];
  for (let row = 0, y = down; y <= bottom; row += 1, y += rise) {
    for (
      let x = across + (row % 2 === 0 ? 0 : pitch / 2);
      x <= right;
      x += pitch
    ) {
      const point = { x, y };
      if (
        inside(polygon, point) &&
        toEdge(polygon, point) >= Math.min(pitch * 0.6, MARGIN)
      ) {
        cells.push(point);
      }
    }
  }
  cellsFor.set(key, cells);
  return cells;
};

interface NoteItem {
  note: Note;
  kind: MarkKind;
}
/** A question, and the note in its region it stands beside: none for one about nothing drawn there. */
interface QuestionItem {
  question: OpenQuestion;
  beside?: string;
}
type Item = NoteItem | QuestionItem;

/** A lobe's notes: each team in the company's order, then its work. */
const lobeNotes = (region: AtlasRegion): { note: Note; kind: MarkKind }[] => {
  // The region's notes by team, read once.
  const teams = new Map<string, Note>();
  const work = new Map<string, Note[]>();
  for (const note of region.notes) {
    const [, teamId] = note.path;
    if (note.kind === "team") {
      teams.set(note.id, note);
    } else if (
      note.kind === "candidate" &&
      note.path[0] === TEAM_FOLDER &&
      teamId !== undefined
    ) {
      const its = work.get(teamId);
      if (its === undefined) {
        work.set(teamId, [note]);
      } else {
        its.push(note);
      }
    }
  }
  return (region.group?.teamIds ?? []).flatMap((teamId) => {
    const team = teams.get(teamId);
    return [
      ...(team === undefined ? [] : [{ note: team, kind: "team" as const }]),
      ...byKey(work.get(teamId) ?? []).map((note) => ({
        note,
        kind: "work" as const,
      })),
    ];
  });
};

/** The board's notes: the vision, then its goals. */
const boardNotes = (region: AtlasRegion): { note: Note; kind: MarkKind }[] => [
  ...region.notes
    .filter((note) => note.kind === "vision")
    .map((note) => ({ note, kind: "vision" as const })),
  ...byKey(region.notes.filter((note) => note.kind === "goal")).map((note) => ({
    note,
    kind: "goal" as const,
  })),
];

/** What came in: the sources, by the way of collecting that brought them. Its ways of collecting are groups, not notes of their own to mark. */
const stemNotes = (region: AtlasRegion): { note: Note; kind: MarkKind }[] => {
  const sources = region.notes.filter((note) => note.kind === "source");
  const ways = [...new Set(sources.map((note) => note.path[1] ?? ""))].toSorted(
    (a, b) => stableKey(a) - stableKey(b) || a.localeCompare(b)
  );
  return ways.flatMap((way) =>
    byKey(sources.filter((note) => (note.path[1] ?? "") === way)).map(
      (note) => ({ note, kind: "source" as const })
    )
  );
};

const notesOf = (region: AtlasRegion): { note: Note; kind: MarkKind }[] => {
  if (region.id === "frontal") {
    return boardNotes(region);
  }
  return region.id === "stem" ? stemNotes(region) : lobeNotes(region);
};

/** The note in `region` a question stands beside: the first it is about there, else the one it is counted under. */
const besideOf = (
  question: OpenQuestion,
  drawn: ReadonlySet<string>
): string | undefined =>
  question.subjects.find((id) => drawn.has(id)) ??
  (question.holder !== undefined && drawn.has(question.holder)
    ? question.holder
    : undefined);

/** The notes and questions in their order: each question after the note it is about, the rest at the end. */
const itemsOf = (region: AtlasRegion): Item[] => {
  const notes = notesOf(region);
  const ids = new Set(notes.map(({ note }) => note.id));
  const after = new Map<string, OpenQuestion[]>();
  const loose: OpenQuestion[] = [];
  for (const question of byKey(region.open)) {
    const beside = besideOf(question, ids);
    const its = beside === undefined ? undefined : after.get(beside);
    if (beside === undefined) {
      loose.push(question);
    } else if (its === undefined) {
      after.set(beside, [question]);
    } else {
      its.push(question);
    }
  }
  return [
    ...notes.flatMap((item): Item[] => [
      item,
      ...(after.get(item.note.id) ?? []).map((question) => ({
        question,
        beside: item.note.id,
      })),
    ]),
    ...loose.map((question) => ({ question })),
  ];
};

/**
 * Past the room a region has at the finest spacing, the items drawn, never more than its cells: the
 * questions first, by their stable key; then the note each of those stands beside; then the other
 * notes by their stable key, a sample that favours none, until the cells are full. In their order.
 * A region with more questions than cells draws a sample of its questions alone.
 */
const fitted = (items: Item[], room: number): Item[] => {
  if (items.length <= room) {
    return items;
  }
  const kept = new Set<Item>();
  const keep = (each: readonly Item[]) => {
    for (const item of each) {
      if (kept.size >= room) {
        return;
      }
      kept.add(item);
    }
  };
  const questions = items.filter(
    (item): item is QuestionItem => "question" in item
  );
  const notes = items.filter((item): item is NoteItem => "note" in item);
  const keyOf = (item: Item): string =>
    "question" in item ? item.question.id : item.note.id;
  const sample = <T extends Item>(each: readonly T[]): T[] =>
    each.toSorted(
      (a, b) =>
        stableKey(keyOf(a)) - stableKey(keyOf(b)) ||
        keyOf(a).localeCompare(keyOf(b))
    );
  const keptQuestions = sample(questions).slice(0, room);
  keep(keptQuestions);
  const besides = new Set(keptQuestions.map((item) => item.beside));
  keep(sample(notes.filter((item) => besides.has(item.note.id))));
  keep(sample(notes));
  return items.filter((item) => kept.has(item));
};

/** Where each note and question of `region` stands. */
export const regionMarks = (region: AtlasRegion): RegionMarks => {
  const items = itemsOf(region);
  const pitch =
    PITCHES.find((each) => cellsOf(region.id, each).length >= items.length) ??
    LEAST;
  const cells = cellsOf(region.id, pitch);
  const shown = fitted(items, cells.length);
  const marks: PlacedMark[] = [];
  const questions: PlacedQuestion[] = [];
  // Spread evenly over the region's cells, in order, so what belongs together stays side by side.
  for (const [at, item] of shown.entries()) {
    const cell = cells[Math.floor((at * cells.length) / shown.length)];
    if (cell === undefined) {
      continue;
    }
    if ("question" in item) {
      questions.push({
        id: item.question.id,
        noteId: item.question.noteId,
        ...cell,
      });
    } else {
      marks.push({
        noteId: item.note.id,
        kind: item.kind,
        ...(item.kind === "source"
          ? {}
          : { state: isWaiting(item.note) ? "waiting" : "known" }),
        ...cell,
      });
    }
  }
  return {
    region: region.id,
    pitch,
    marks,
    questions,
    total: items.length,
    drawn: shown.length,
  };
};

/** Every region's marks. */
export const brainMarks = (atlas: Atlas): RegionMarks[] =>
  atlas.regions.map((region) => regionMarks(region));
