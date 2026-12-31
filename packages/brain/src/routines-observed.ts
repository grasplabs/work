import type {
  ObservedRoutinesRequest,
  ObservedRoutine,
  ObservedRoutineStep,
  ObservedVariant,
} from "./contract.ts";
import { eventHourMs, routinesSeen } from "./events.ts";

// The only reader of events. A common pair on either side of a step says
// nothing about who completed both. Keep actual starts through each split.
// Neither people, items, times nor counts leave this read.
//
// It walks 90 days of a company's activity, and the store answers no one
// else meanwhile. So an answer stands for an hour, what an event's time is
// kept to: new activity shows by then, and a deleted event at once
// (`routinesSeen`).

const defaultMinPeople = 5;
const taskGapHours = 4;
const maxSequenceSteps = 12;
const maxBranches = 4;
const maxExpansions = 512;
const maxTeamRoutines = 32;

// Bound the shared Worker's working set independently of retention. Allow
// 15 MiB of columns per team and bound the dictionary of variable-size names.
// If a team won't fit, omit it instead of drawing conclusions from a subset.
const maxActions = 1024 * 1024;
const maxKinds = 4096;

interface Action extends Record<string, SqlStorageValue> {
  team: string;
  who: string;
  system: string;
  step: string;
  writes: number;
  item: string | null;
  at: number;
}

interface Kind {
  system: string;
  step: string;
  key: string;
}

const column = (bytes: number) =>
  new ArrayBuffer(0, { maxByteLength: maxActions * bytes });

const columns = () => ({
  kind: new Uint16Array(column(2)),
  person: new Uint32Array(column(4)),
  episode: new Uint32Array(column(4)),
  hour: new Uint32Array(column(4)),
  writes: new Uint8Array(column(1)),
});

interface Team {
  team: string;
  kinds: Kind[];
  data: ReturnType<typeof columns>;
  size: number;
}

// The index puts each person's rows together. Keep only the last tag and
// current item. Neither is needed once we have marked episode boundaries.
class TeamEvents implements Team {
  readonly team: string;
  readonly data: ReturnType<typeof columns>;
  readonly kinds: Kind[] = [];
  size = 0;
  overflow = false;
  readonly #ids = new Map<string, number>();
  #who: string | undefined;
  #item: string | null = null;
  #person = 0;
  #episode = 0;

  constructor(team: string, data: ReturnType<typeof columns>) {
    this.team = team;
    this.data = data;
  }

  #kindOf({ system, step }: Action): number {
    const key = JSON.stringify([system, step]);
    const known = this.#ids.get(key);
    if (known !== undefined) {
      return known;
    }
    const id = this.kinds.length;
    this.#ids.set(key, id);
    this.kinds.push({ system, step, key });
    return id;
  }

  append(action: Action): void {
    if (this.overflow) {
      return;
    }
    const id = this.#kindOf(action);
    const { data, size } = this;
    const { who, item, writes } = action;
    const hour = action.at / eventHourMs;
    const last = size - 1;
    const boundary =
      who !== this.#who ||
      hour - (data.hour[last] ?? 0) > taskGapHours ||
      (this.#item !== null && item !== null && item !== this.#item);
    if (who !== this.#who) {
      this.#who = who;
      this.#person += 1;
    }
    if (boundary) {
      this.#episode += 1;
      this.#item = null;
    }
    this.#item ??= item;
    // Consecutive pages of one call count once, at the last hour, with
    // any write. Never collapse across a task or person boundary.
    if (!boundary && data.kind[last] === id) {
      data.hour[last] = hour;
      data.writes[last] ||= writes;
      return;
    }
    if (size === maxActions || id >= maxKinds) {
      this.overflow = true;
      return;
    }
    if (size === data.kind.length) {
      const capacity = Math.min(maxActions, Math.max(256, size * 2));
      for (const values of Object.values(data)) {
        values.buffer.resize(capacity * values.BYTES_PER_ELEMENT);
      }
    }
    data.kind[size] = id;
    data.person[size] = this.#person;
    data.episode[size] = this.#episode;
    data.hour[size] = hour;
    data.writes[size] = writes;
    this.size += 1;
  }
}

/**
 * Within an hour use insertion order. Remove the passive sync filter in the
 * first release after every deployment has stopped recording those changes
 * for a full retention window (eventsKeptMs, 90 days) and expired them.
 * @yields {Team} One team at a time, reusing the columns on the next read.
 */
const teamsOf = function* teamsOf(sql: SqlStorage): Generator<Team> {
  const rows = sql.exec<Action>(`
    SELECT team, who, system, step, writes, item, at FROM events
    WHERE item IS NULL OR writes = 1
    ORDER BY team, who, at, row`);
  const data = columns();
  let current: TeamEvents | undefined;
  for (const action of rows) {
    if (current?.team !== action.team) {
      if (current && !current.overflow) {
        yield current;
      }
      current = new TeamEvents(action.team, data);
    }
    current.append(action);
  }
  if (current && !current.overflow) {
    yield current;
  }
};

interface Sequence {
  starts: Uint32Array;
  path: Kind[];
  variants: ObservedVariant[];
}

interface Group {
  kind: Kind;
  people: number;
  lastPerson: number;
  count: number;
  starts?: Uint32Array;
}

/**
 * Split the starts stably, so both support and timings can count one
 * person at a time. Siblings hold disjoint starts. Allocate offsets only
 * for supported branches we will explore. A negative offset just tests
 * whether a frequent predecessor exists.
 */
const extensionsOf = (
  { data, kinds, size }: Team,
  { starts, path }: Sequence,
  offset: number,
  minPeople: number
) => {
  const groups = new Map<number, Group>();
  // Allow one return (read, send, read), never a second loop.
  const looped = new Set(path).size < path.length;
  const kindAt = (start: number) => {
    const index = start + offset;
    return index >= 0 &&
      index < size &&
      data.episode[start] === data.episode[index]
      ? data.kind[index]
      : undefined;
  };
  for (const start of starts) {
    const id = kindAt(start);
    if (id === undefined) {
      continue;
    }
    let group = groups.get(id);
    if (!group) {
      const kind = kinds[id];
      if (!kind || (looped && path.includes(kind))) {
        continue;
      }
      group = { kind, people: 0, lastPerson: 0, count: 0 };
      groups.set(id, group);
    }
    const person = data.person[start] ?? 0;
    if (group.lastPerson !== person) {
      group.people += 1;
      group.lastPerson = person;
    }
    group.count += 1;
  }
  const choices = [...groups.values()]
    .filter((group) => group.people >= minPeople)
    .toSorted(
      (a, b) =>
        b.people - a.people ||
        (a.kind.key < b.kind.key ? -1 : Number(a.kind.key > b.kind.key))
    )
    .slice(0, offset === 0 ? maxExpansions : maxBranches);
  if (offset >= 0 && choices.length > 0) {
    for (const choice of choices) {
      choice.starts = new Uint32Array(choice.count);
      choice.count = 0;
    }
    for (const start of starts) {
      const choice = groups.get(kindAt(start) ?? -1);
      if (choice?.starts) {
        choice.starts[choice.count] = start;
        choice.count += 1;
      }
    }
  }
  return choices;
};

// Full-path starts stay ordered by person and episode. Count each person
// once, even if a loop matches several times within a single task.
const repeatedAcrossEpisodes = (
  { data }: Team,
  { starts }: Sequence,
  minPeople: number
): boolean => {
  let repeaters = 0;
  let first = 0;
  for (const [index, start] of starts.entries()) {
    const next = starts[index + 1];
    if (next !== undefined && data.person[next] === data.person[start]) {
      continue;
    }
    const initial = starts[first];
    if (
      initial !== undefined &&
      data.episode[initial] !== data.episode[start]
    ) {
      repeaters += 1;
      if (repeaters >= minPeople) {
        return true;
      }
    }
    first = index + 1;
  }
  return false;
};

const median = (values: Float64Array): number => {
  values.sort();
  const mid = Math.floor(values.length / 2);
  const upper = values[mid] ?? 0;
  return values.length % 2 === 0 ? ((values[mid - 1] ?? 0) + upper) / 2 : upper;
};

/** Reuse the gap buffer: each person's median replaces their run of gaps. */
const stepOf = (
  { data }: Team,
  { starts, path }: Sequence,
  { system, step }: Kind,
  offset: number,
  gaps: Float64Array,
  minPeople: number
): ObservedRoutineStep => {
  let writers = 0;
  let people = 0;
  let first = 0;
  let wrote = false;
  for (const [index, start] of starts.entries()) {
    const at = start + offset;
    wrote ||= data.writes[at] === 1;
    if (offset > 0) {
      gaps[index] = (data.hour[at] ?? 0) - (data.hour[at - 1] ?? 0);
    }
    const next = starts[index + 1];
    if (next === undefined || data.person[next] !== data.person[start]) {
      if (wrote) {
        writers += 1;
      }
      if (offset > 0) {
        gaps[people] = median(gaps.subarray(first, index + 1));
      }
      people += 1;
      first = index + 1;
      wrote = false;
    }
  }
  const writes = writers >= minPeople;
  return {
    system,
    step,
    writes,
    hoursAfter: offset === 0 ? null : median(gaps.subarray(0, people)),
    possibleCrossSystemEffect:
      writes && offset > 0 && path[offset - 1]?.system !== system,
  };
};

/**
 * Grow supported prefixes depth first. Any supported predecessor suppresses
 * a suffix to avoid sliding windows of a longer task. If maxBranches prunes
 * the longer path, we can therefore omit both.
 */
const routinesOf = (team: Team, minPeople: number): ObservedRoutine[] => {
  const routines: ObservedRoutine[] = [];
  const endings = new Set<string>();
  const starts = new Uint32Array(team.size);
  for (let index = 0; index < team.size; index += 1) {
    starts[index] = index;
  }
  const pending: Sequence[] = [
    {
      starts,
      path: [],
      variants: [],
    },
  ];
  const gaps = new Float64Array(team.size);
  let expanded = 0;
  while (expanded < maxExpansions && routines.length < maxTeamRoutines) {
    const sequence = pending.pop();
    if (!sequence) {
      break;
    }
    expanded += 1;
    const { path, variants } = sequence;
    const { length } = path;
    const next =
      length === maxSequenceSteps
        ? []
        : extensionsOf(team, sequence, length, minPeople);
    for (const choice of next.toReversed()) {
      if (choice.starts) {
        const alternatives =
          length === 0
            ? []
            : next.flatMap(({ kind }) =>
                kind === choice.kind
                  ? []
                  : [
                      {
                        after: length - 1,
                        system: kind.system,
                        step: kind.step,
                      },
                    ]
              );
        pending.push({
          starts: choice.starts,
          path: [...path, choice.kind],
          variants: [...variants, ...alternatives],
        });
      }
    }
    if (
      length < 2 ||
      next.length > 0 ||
      extensionsOf(team, sequence, -1, minPeople).length > 0
    ) {
      continue;
    }
    // Sibling endings already appear as variants of the strongest one.
    const prefix = JSON.stringify(path.slice(0, -1).map((kind) => kind.key));
    if (!endings.has(prefix)) {
      endings.add(prefix);
      routines.push({
        team: team.team,
        repeated: repeatedAcrossEpisodes(team, sequence, minPeople),
        steps: path.map((kind, offset) =>
          stepOf(team, sequence, kind, offset, gaps, minPeople)
        ),
        variants,
      });
    }
  }
  return routines;
};

export const observedRoutines = (
  sql: SqlStorage,
  { minPeople = defaultMinPeople }: ObservedRoutinesRequest,
  now: number
): ObservedRoutine[] => {
  const last = routinesSeen.get(sql);
  if (last?.minPeople === minPeople && now - last.at < eventHourMs) {
    return last.routines;
  }
  const routines: ObservedRoutine[] = [];
  for (const team of teamsOf(sql)) {
    routines.push(...routinesOf(team, minPeople));
  }
  routinesSeen.set(sql, { minPeople, at: now, routines });
  return routines;
};
