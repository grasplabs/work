import { TRIGGER, cardOf } from "./build-graph.ts";
import type { Board, BoardCard } from "./build-graph.ts";

// A run of the board, simulated (concept/workflow-canvas only): a fixed
// script of when each card runs and each line carries the run, so a run
// looks the same every time and needs no backend. An If takes its Yes; its
// No lane is skipped. The first card set to try again fails once, then runs
// again. The canvas reads the script at a moment (`cardAt`, `lineAt`) and
// draws it in one of three looks (run-motion.tsx).

/** How long a step takes, by kind, in milliseconds: uneven, as real steps are. */
const TAKES: Record<string, number> = {
  if: 140,
  ai: 1240,
  summary: 1180,
  sort: 860,
  extract: 910,
  exact: 742,
  hubspot: 512,
  "send-mail": 406,
  files: 388,
  wait: 830,
  end: 90,
};
const TAKES_TRIGGER = 180;
const TAKES_OTHER = 612;
// How long the run takes along a line, from one card to the next.
export const TRAVEL = 520;
// Between a step failing and its next try.
const PAUSE = 520;

export interface CardRun {
  id: string;
  start: number;
  end: number;
  skipped: boolean;
  /** When it failed once, and when it began again, for a step that tries again. */
  failed?: { at: number; again: number };
}

export interface LineRun {
  id: string;
  /** The card it carries the run to. */
  to: string;
  start: number;
  end: number;
  skipped: boolean;
}

export interface RunScript {
  cards: Map<string, CardRun>;
  lines: Map<string, LineRun>;
  /** The cards in the order the run reaches them, skipped ones left out. */
  order: string[];
  end: number;
}

const takes = (card: BoardCard) =>
  card.id === TRIGGER ? TAKES_TRIGGER : (TAKES[card.offer] ?? TAKES_OTHER);

/** The run of `board`, from its trigger along its lines. */
export const scriptOf = (board: Board): RunScript => {
  const cards = new Map<string, CardRun>();
  const lines = new Map<string, LineRun>();
  let failing = true;
  const visit = (id: string, at: number, skipped: boolean) => {
    const known = cards.get(id);
    const card = cardOf(board, id);
    // A card the run reached is never taken back by a lane it skipped.
    if (
      card === undefined ||
      (known !== undefined && (skipped || !known.skipped))
    ) {
      return;
    }
    let run: CardRun = {
      id,
      start: at,
      end: skipped ? at : at + takes(card),
      skipped,
    };
    if (!skipped && failing && card.fails === "retry") {
      failing = false;
      const failedAt = at + Math.round(takes(card) * 0.6);
      const again = failedAt + PAUSE;
      run = {
        ...run,
        end: again + takes(card),
        failed: { at: failedAt, again },
      };
    }
    cards.set(id, run);
    // An If's Yes first, so the card its lanes meet at is reached as taken.
    const out = board.links
      .filter((link) => link.from === id && link.out !== "fail")
      .toSorted(
        (one, other) => Number(one.out === "no") - Number(other.out === "no")
      );
    for (const link of out) {
      const passed = skipped || link.out === "no";
      const start = run.end;
      const end = passed ? start : start + TRAVEL;
      if (!lines.has(link.id) || !passed) {
        lines.set(link.id, {
          id: link.id,
          to: link.to,
          start,
          end,
          skipped: passed,
        });
      }
      visit(link.to, end, passed);
    }
  };
  visit(TRIGGER, 0, false);
  const order = [...cards.values()]
    .filter((run) => !run.skipped)
    .toSorted((one, other) => one.start - other.start)
    .map((run) => run.id);
  const end = Math.max(0, ...[...cards.values()].map((run) => run.end));
  return { cards, lines, order, end };
};

export type CardState =
  | { kind: "waiting" }
  | { kind: "running"; again: boolean; share: number }
  | { kind: "failed" }
  | { kind: "done"; took: number }
  | { kind: "skipped" };

/** How card `id` stands at `time` into the run. */
export const cardAt = (
  script: RunScript,
  id: string,
  time: number
): CardState => {
  const run = script.cards.get(id);
  if (run === undefined || time < run.start) {
    return { kind: "waiting" };
  }
  if (run.skipped) {
    return { kind: "skipped" };
  }
  if (time >= run.end) {
    return { kind: "done", took: run.end - run.start };
  }
  if (
    run.failed !== undefined &&
    time >= run.failed.at &&
    time < run.failed.again
  ) {
    return { kind: "failed" };
  }
  const from =
    run.failed !== undefined && time >= run.failed.again
      ? run.failed.again
      : run.start;
  return {
    kind: "running",
    again: from !== run.start,
    share: (time - from) / Math.max(1, run.end - from),
  };
};

/** How far along line `id` the run is at `time`: 0 before, 1 after, and whether the run skipped it. */
export const lineAt = (
  script: RunScript,
  id: string,
  time: number
): { share: number; skipped: boolean } | null => {
  const run = script.lines.get(id);
  if (run === undefined || time < run.start) {
    return null;
  }
  return {
    share: Math.min(1, (time - run.start) / Math.max(1, run.end - run.start)),
    skipped: run.skipped,
  };
};

/** The card the run is on or heading to at `time`, for a view that follows it. */
export const focusAt = (script: RunScript, time: number): string | null => {
  let focus: LineRun | null = null;
  for (const run of script.lines.values()) {
    if (
      !run.skipped &&
      time >= run.start &&
      (focus === null || run.start > focus.start)
    ) {
      focus = run;
    }
  }
  return focus?.to ?? script.order[0] ?? null;
};

/** The strong ease-out of the interface's motion, cubic-bezier(0.23, 1, 0.32, 1), near enough. */
export const easeOut = (share: number) =>
  1 - (1 - Math.min(1, Math.max(0, share))) ** 5;
