import { minTeamShown } from "@grasp-os/shared/onboarding";

import type {
  ObservedRoutine,
  ObservedRoutineStep,
  ObservedVariant,
} from "./contract.ts";
import { eventHourMs } from "./events.ts";

// The only reader of events. A common pair on either side of a step says
// nothing about who completed both. Keep the actual starts of each sequence
// until it is complete, including for timings, writes and alternate steps.
// Neither people, items, times nor counts leave this read. Recompute from
// scratch so erasure and expiry take effect on the next read.

const taskGapMs = 4 * eventHourMs;

interface Action extends Record<string, SqlStorageValue> {
  team: string;
  who: string;
  system: string;
  step: string;
  writes: number;
  item: string | null;
  at: number;
}

const keyOf = ({ system, step }: Action): string =>
  JSON.stringify([system, step]);

interface Start {
  episode: Action[];
  index: number;
  team: string;
}

/**
 * Calls for a person include reads (no item). A non-writing observation
 * of an item is a sync change whose actor is unknown (core's brain-sync.ts).
 * It can neither count as work nor interrupt two calls. Within an hour
 * use insertion order, never a more precise timestamp. An immediate repeat
 * starts a fresh attempt, so the same action alone never makes a routine.
 * @yields {Start[]} All possible starts in one team at a time.
 */
const teamsOf = function* teamsOf(sql: SqlStorage): Generator<Start[]> {
  const rows = sql.exec<Action>(`
    SELECT team, who, system, step, writes, item, at FROM events
    WHERE item IS NULL OR writes = 1
    ORDER BY team, who, at, row`);
  let starts: Start[] = [];
  let episode: Action[] = [];
  let item: string | null = null;
  for (const action of rows) {
    const last = episode.at(-1);
    if (last !== undefined && last.team !== action.team) {
      yield starts;
      starts = [];
    }
    if (
      last === undefined ||
      last.team !== action.team ||
      last.who !== action.who ||
      action.at - last.at > taskGapMs ||
      (item !== null && action.item !== null && item !== action.item) ||
      (last.system === action.system && last.step === action.step)
    ) {
      episode = [];
      item = null;
    }
    item ??= action.item;
    starts.push({ episode, index: episode.length, team: action.team });
    episode.push(action);
  }
  yield starts;
};

interface Sequence {
  starts: Start[];
  length: number;
  variants: ObservedVariant[];
}

/** Split by the step at offset, keeping only groups with five distinct people. */
const extensionsOf = (starts: Start[], offset: number) => {
  const groups = new Map<
    string,
    { action: Action; starts: Start[]; people: Set<string> }
  >();
  for (const start of starts) {
    const action = start.episode[start.index + offset];
    if (action !== undefined) {
      const key = keyOf(action);
      const group = groups.get(key) ?? {
        action,
        starts: [],
        people: new Set<string>(),
      };
      group.starts.push(start);
      group.people.add(action.who);
      groups.set(key, group);
    }
  }
  return [...groups].flatMap(([key, { action, people, starts: matches }]) =>
    people.size >= minTeamShown
      ? [{ key, action, people: people.size, starts: matches }]
      : []
  );
};

const median = (values: number[]): number => {
  const ordered = values.toSorted((one, other) => one - other);
  const mid = Math.floor(values.length / 2);
  const upper = ordered[mid] ?? 0;
  return values.length % 2 === 0
    ? ((ordered[mid - 1] ?? 0) + upper) / 2
    : upper;
};

/** One vote per person, even when they completed the sequence many times. */
const stepOf = (
  starts: Start[],
  { system, step }: Action,
  beforeStep: Action | undefined,
  offset: number
): ObservedRoutineStep => {
  const gaps = new Map<string, number[]>();
  const writers = new Set<string>();
  for (const { episode, index } of starts) {
    const action = episode[index + offset];
    if (action === undefined) {
      throw new Error("Missing step in a completed routine");
    }
    if (action.writes === 1) {
      writers.add(action.who);
    }
    const before = episode[index + offset - 1];
    if (offset > 0 && before !== undefined) {
      const hours = gaps.get(action.who) ?? [];
      hours.push((action.at - before.at) / eventHourMs);
      gaps.set(action.who, hours);
    }
  }
  const writes = writers.size >= minTeamShown;
  return {
    system,
    step,
    writes,
    hoursAfter: offset === 0 ? null : median([...gaps.values()].map(median)),
    possibleCrossSystemEffect:
      writes && beforeStep !== undefined && beforeStep.system !== system,
  };
};

/**
 * Grow contiguous sequences one step at a time. Any longer frequent
 * sequence must have both a frequent prefix and a frequent suffix. A
 * sequence is maximal exactly when neither end can grow by one step.
 */
const routinesOf = (starts: Start[]): ObservedRoutine[] => {
  const routines: ObservedRoutine[] = [];
  const pending: Sequence[] = extensionsOf(starts, 0)
    .toSorted((a, b) => b.key.localeCompare(a.key))
    .map(({ starts: group }) => ({
      starts: group,
      length: 1,
      variants: [],
    }));
  for (let path = pending.pop(); path !== undefined; path = pending.pop()) {
    const { length, variants } = path;
    const next = extensionsOf(path.starts, length).toSorted(
      (a, b) => b.people - a.people || a.key.localeCompare(b.key)
    );
    for (const choice of next.toReversed()) {
      const alternatives = next.flatMap(({ key, action }) =>
        key === choice.key
          ? []
          : [{ after: length - 1, system: action.system, step: action.step }]
      );
      pending.push({
        starts: choice.starts,
        length: length + 1,
        variants:
          alternatives.length === 0 ? variants : [...variants, ...alternatives],
      });
    }
    const [first] = path.starts;
    if (
      first !== undefined &&
      length >= 2 &&
      next.length === 0 &&
      extensionsOf(path.starts, -1).length === 0
    ) {
      const example = first.episode.slice(first.index, first.index + length);
      routines.push({
        team: first.team,
        steps: example.map((step, offset) =>
          stepOf(path.starts, step, example[offset - 1], offset)
        ),
        variants,
      });
    }
  }
  return routines;
};

export const observedRoutines = (sql: SqlStorage): ObservedRoutine[] => {
  const routines: ObservedRoutine[] = [];
  for (const starts of teamsOf(sql)) {
    routines.push(...routinesOf(starts));
  }
  return routines;
};
