// Splits the test files between CI's shards by how long they take, so the
// shards end at about the same time (scripts/test-sequencer.ts applies it).
// Vitest's own split is by a hash of each file's path: even in file count,
// but core's heaviest files could land in one shard, which then ran close
// to its step's timeout while another had minutes to spare.

/** Orders strings by code point, the same on every runner. */
export const byKey = (a: string, b: string): number => {
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
};

/** A test file as the split sees it. */
export interface ShardFile {
  /** Unique: the project's name and the file's path in it. */
  readonly key: string;
  /** The project's name: a shard starts each of its projects' pools. */
  readonly project: string;
  /** The project's `sequence.groupOrder`: a shard runs its groups one after another. */
  readonly group: number;
  /** Whether the project runs its files one at a time (`fileParallelism: false`). */
  readonly serial: boolean;
  /** Whether the project runs its files in a browser (`browser.enabled`). */
  readonly browser: boolean;
  /** How long the file's tests take, in seconds. */
  readonly seconds: number;
}

/**
 * How many files a shard's runner works through at once, on average: with
 * `projectStartSeconds` and `coreStartSeconds`, what predicted the test
 * step of a run's 30 shards over rather than under, by 44 s on average
 * and never more than 3 s under, once each file's time counted its setup
 * and import (November 2026). Each of the runner's 6 Vitest workers shares
 * its 4 CPUs with the workerd it drives, so fewer than 6.
 */
export const concurrentFiles = 4;

/**
 * The least a file is taken to take: loading it and the reset before it,
 * which the progress logs don't time. A file of tests that each finish
 * within a millisecond is recorded as taking none.
 */
export const fileOverheadSeconds = 1;

/**
 * What starting a project's pools in a shard takes: its global setup and
 * its workers' runtimes, before its first file. A shard of one group that
 * ran small files of a dozen projects worked through only 1.25 files at a
 * time (October 2026, GRA-1094): counted, it keeps a project's files on
 * few shards.
 */
export const projectStartSeconds = 20;

/**
 * What starting one of core's projects takes instead: its global setup's
 * builds, the built-ins' install and its runtime's first load of core. In
 * six merge-queue runs a shard's first file started a median 66 s into
 * the test step when it was core's, 38 s when it was another project's
 * (November 2026). Counted as any other project's, the brain's two
 * shards were put 40 s before the first group's, and so got no third,
 * though they ended the run more often than not.
 */
export const coreStartSeconds = 50;

/** Whether `project` is one of core's, which start core's runtime. */
const startsCore = (project: string): boolean =>
  project === "@grasp-os/core" || project.startsWith("@grasp-os/core:");

const startOf = (project: string): number =>
  startsCore(project) ? coreStartSeconds : projectStartSeconds;

const costOf = (file: ShardFile): number =>
  Math.max(file.seconds, fileOverheadSeconds);

/** All of `files`' time, however it overlaps. */
const workOf = (files: readonly ShardFile[]): number =>
  files.reduce((total, file) => total + costOf(file), 0);

/**
 * A project's files in a shard, as `shardSeconds` counts them: their work
 * added up in the order they came, their longest, how many, and whether
 * the first runs its files one after another.
 */
interface ProjectTally {
  readonly work: number;
  readonly longest: number;
  readonly files: number;
  readonly serial: boolean;
}

/** A shard's projects, in the order their first files came. */
type Tallies = ReadonlyMap<string, ProjectTally>;

/**
 * `tallies` with `files` added, in their order: the same sums, to the last
 * bit, as counting the shard's files and then `files` from the start.
 */
const tallyWith = (tallies: Tallies, files: readonly ShardFile[]): Tallies => {
  const next = new Map(tallies);
  for (const file of files) {
    const cost = costOf(file);
    const tally = next.get(file.project);
    next.set(
      file.project,
      tally === undefined
        ? { work: cost, longest: cost, files: 1, serial: file.serial }
        : {
            work: tally.work + cost,
            longest: Math.max(tally.longest, cost),
            files: tally.files + 1,
            serial: tally.serial,
          }
    );
  }
  return next;
};

/** How long a shard of these projects takes (`shardSeconds`). */
const secondsOfTallies = (tallies: Tallies): number => {
  let total = 0;
  for (const [name, { work, longest, serial }] of tallies) {
    total +=
      startOf(name) +
      (serial ? work : Math.max(work / concurrentFiles, longest));
  }
  return total;
};

/**
 * How long a shard with `files` takes, roughly: its projects one after
 * another, each its start and then as long as its files run at once
 * (their work spread over the files a runner works through together, or
 * its longest file if that is longer), or, for a project that runs its
 * files one after another (`serial`), their work added up. Vitest starts a
 * project's files once the project before it in the shard has ended: in
 * CI the scripts' longest build began after the admin's last file, and
 * core's first file 40 s after the scripts' last, its runtime starting
 * only then (November 2026). A project runs its files one at a time when
 * two at once starve each other, such as the compiler's builds, each of
 * which starts Node, TypeScript and three bundles across the runner's CPUs.
 */
export const shardSeconds = (files: readonly ShardFile[]): number =>
  secondsOfTallies(tallyWith(new Map(), files));

/**
 * A project whose files, run at once, take no longer than this goes to
 * one shard whole: spread out to even the shards' times, it started its
 * pools on each of them for a few seconds of tests.
 */
export const wholeProjectSeconds = 2 * projectStartSeconds;

/**
 * A file that takes at least this long runs on a shard of its own. Its
 * time is what it took beside a shard's other files, sharing the runner's
 * CPUs with them, and alone it takes a fraction of that: the new Brain's
 * leak test took 224 to 376 s beside 174 other files of core's, and 72 s
 * on a laptop alone, 159 s on a shard alone (November 2026). Counted as
 * running at that time beside others, it set the time every shard of its
 * group was filled up to, so they all slowed to it again, and one ran
 * past its step's timeout. At 100 s, 18 files of 42 shards ran alone, a
 * minute or more of each shard unused.
 */
export const aloneSeconds = 120;

/**
 * At most how many of a project's files share a shard, by project: memory,
 * not time. Core's page tests (`@grasp-os/core:pages`) left the App
 * isolates they ran in their worker's runtime until the shard ended (one
 * runtime per worker for all its files, and local workerd never frees a
 * named isolate, workerd#8469). Thirty of them in one shard ran its runner
 * down to 0.8 GiB free on a 15.6 GiB runner and froze a 15.3 GiB one until
 * the step's timeout, workerd at 10 to 12 GiB across its 6 runtimes
 * (December 2026); shards of 72 of core's other files did not. 20 is two
 * thirds of the fewest that froze a runner. Each page file now runs in a
 * runtime of its own (vite.pages.config.ts), so a shard's memory is the
 * files it runs at once, not its count. Delete the entry, and this cap
 * with it, once CI's memory logs show page shards of that split well clear
 * of the runner's memory: without it the split gives the page tests eight
 * shards, three of them of 31 or 32 files, and the run's slowest shard
 * 409 s rather than 367 s, by test-durations.json.
 */
export const filesPerShard: ReadonlyMap<string, number> = new Map([
  ["@grasp-os/core:pages", 20],
]);

/**
 * The fewest shards `files` fit in with no project past its cap
 * (`filesPerShard`), at least one.
 */
const leastShardsOf = (files: readonly ShardFile[]): number =>
  Math.max(
    1,
    ...[...Map.groupBy(files, ({ project }) => project)].map(([project, own]) =>
      Math.ceil(own.length / (filesPerShard.get(project) ?? Infinity))
    )
  );

/**
 * Whether `shard` can take `unit` without a project in it passing its cap
 * (`filesPerShard`).
 */
const hasRoomFor = (shard: Tallies, unit: readonly ShardFile[]): boolean =>
  unit.every(({ project }) => {
    const cap = filesPerShard.get(project);
    return (
      cap === undefined ||
      (shard.get(project)?.files ?? 0) +
        unit.filter((each) => each.project === project).length <=
        cap
    );
  });

/** Whether `shard` is one file that takes `aloneSeconds` or longer, alone. */
const isAlone = (shard: readonly ShardFile[]): boolean =>
  shard.length === 1 && (shard[0]?.seconds ?? 0) >= aloneSeconds;

/**
 * How long the longest of `shards` takes, of those not a file alone
 * (`aloneSeconds`): what more shards can shorten.
 */
const sharedSecondsOf = (shards: readonly ShardFile[][]): number =>
  Math.max(0, ...shards.filter((shard) => !isAlone(shard)).map(shardSeconds));

/**
 * `files` in the units the split places: a file of `aloneSeconds` or more
 * on its own, so it can run alone, then of the rest a small project's
 * files together (`wholeProjectSeconds`) and every other file on its own.
 * Grouped first, a small project's long file went with its short ones. A
 * project with a cap (`filesPerShard`) is never whole: its files place one
 * by one, so no shard takes more of them than the cap.
 */
const unitsOf = (files: readonly ShardFile[]): ShardFile[][] => {
  const long = files.filter(({ seconds }) => seconds >= aloneSeconds);
  const projects = Map.groupBy(
    files.filter(({ seconds }) => seconds < aloneSeconds),
    ({ project }) => project
  );
  return [
    ...long.map((file) => [file]),
    ...[...projects].flatMap(([project, own]) =>
      !filesPerShard.has(project) &&
      workOf(own) / (own[0]?.serial === true ? 1 : concurrentFiles) <=
        wholeProjectSeconds
        ? [own]
        : own.map((file) => [file])
    ),
  ];
};

/**
 * The test files that install offline from pnpm's store, by `key`: they
 * run in the first shard, whatever the split, as CI restores the store,
 * about 9 s of a shard's setup, only there (.github/workflows/ci.yml,
 * `test`). They must be in the tests' first group, whose first shard is
 * the run's first. test-shards.test.ts checks that every test file that
 * installs offline matches.
 */
export const installsOffline = (key: string): boolean =>
  /^scripts scripts\/package-definition[\w-]*\.test\.ts$/u.test(key);

/**
 * Whether a test file runs in the first shard, whatever the split: those
 * that install offline (`installsOffline`), and those of a project run in
 * a browser, as CI installs the test shards' browser only there too.
 */
export const runsInFirstShard = ({ key, browser }: ShardFile): boolean =>
  browser || installsOffline(key);

/** A unit by its first file's key, for an order that is the same on every runner. */
const keyOfUnit = (unit: readonly ShardFile[]): string => unit[0]?.key ?? "";

/**
 * `files` by key. Every runner computes the split alone, from the files in
 * whatever order Vitest found them, which isn't the same on two runners:
 * the order a unit's or a shard's times are added in changes the sum in
 * its last bit, and with it which of two shards that tie a file goes to.
 * From the same order, every runner adds the same numbers in the same
 * order, and every tie falls the same way: by the shards' order, which
 * follows the keys. So the split is a function of the set of files and
 * their times alone. Unsorted, a plan that left a file in no shard, or in
 * two, was a matter of the order Vitest found the files in.
 */
const byFileKey = (files: readonly ShardFile[]): ShardFile[] =>
  files.toSorted((a, b) => byKey(a.key, b.key));

/**
 * `files` spread over `count` shards: the longest unit first, each into
 * the shard it lengthens least, and of shards it lengthens alike, the one
 * with the least work, then the first; never into one its project's cap
 * (`filesPerShard`) leaves no room in. `count` is at least
 * `leastShardsOf(files)`.
 */
export const spreadOver = (
  files: readonly ShardFile[],
  count: number
): ShardFile[][] => {
  const shards: ShardFile[][] = Array.from({ length: count }, () => []);
  const units = unitsOf(byFileKey(files));
  // The shards the capped projects' files need, kept from long files alone.
  const shared = leastShardsOf(files);
  const pinned = (unit: readonly ShardFile[]): boolean =>
    unit.some(runsInFirstShard);
  // Into the first shard whatever its cap (`hasRoomFor` not asked): no
  // capped project's file installs offline or runs in a browser.
  for (const unit of units.filter(pinned)) {
    shards[0]?.push(...unit);
  }
  const longestFirst = units
    .filter((unit) => !pinned(unit))
    .toSorted(
      (a, b) => workOf(b) - workOf(a) || byKey(keyOfUnit(a), keyOfUnit(b))
    );
  // Each long file to a shard of its own while enough are left for the
  // rest (`aloneSeconds`), longest first.
  const alone = new Set<number>();
  const others = longestFirst.filter((unit) => {
    const free = shards.findIndex((shard) => shard.length === 0);
    const lone = isAlone(unit) && free !== -1 && alone.size + shared < count;
    if (lone) {
      shards[free]?.push(...unit);
      alone.add(free);
    }
    return !lone;
  });
  // Each shard's projects and work so far, kept as files go in rather than
  // counted again from all its files for every unit and shard: the same
  // numbers, added in the same order.
  const tallies = shards.map((shard) => tallyWith(new Map(), shard));
  const works = shards.map(workOf);
  for (const unit of others) {
    let best = -1;
    let bestSeconds = Number.POSITIVE_INFINITY;
    let bestWork = Number.POSITIVE_INFINITY;
    let bestTallies: Tallies = new Map();
    for (const [index, shard] of tallies.entries()) {
      // A shard a long file was given alone, not one a long file happens
      // to be the first in.
      if (alone.has(index) || !hasRoomFor(shard, unit)) {
        continue;
      }
      const withUnit = tallyWith(shard, unit);
      const seconds = secondsOfTallies(withUnit);
      const work = works[index] ?? 0;
      if (
        seconds < bestSeconds ||
        (seconds === bestSeconds && work < bestWork)
      ) {
        best = index;
        bestSeconds = seconds;
        bestWork = work;
        bestTallies = withUnit;
      }
    }
    // Never so with `count` at least `leastShardsOf(files)`: long files
    // alone leave the capped projects that many shards, room for all.
    if (best === -1) {
      throw new Error(
        `${count} shards can't hold ${keyOfUnit(unit)} within its project's cap of files per shard.`
      );
    }
    shards[best]?.push(...unit);
    tallies[best] = bestTallies;
    works[best] = unit.reduce((total, file) => total + costOf(file), bestWork);
  }
  return shards;
};

/**
 * `files` split into `count` shards of one group each, the group's files
 * spread over its shards with `spreadOver`. A shard that held two groups
 * ran them one after another, each starting its projects' pools after the
 * last file of the one before had ended: up to two minutes of start-up
 * per group on a CI runner, for a group of one file (October 2026,
 * GRA-1094). Of one group each, a shard starts only its own, and a group
 * kept apart to run alone (vite.stephen.config.ts) has its runner to itself.
 * Each group gets one shard, or as many as its projects' caps of files
 * per shard need (`filesPerShard`), and each shard left over goes to the group
 * whose shards would end last, of those that end later than their longest
 * unit alone would: a group held up by one long file (the compiler's
 * longest build) gains nothing from more, which then go where they help.
 * The same files always split the same way, on every runner, in whatever
 * order they come (`byFileKey`).
 */
export const splitIntoShards = (
  files: readonly ShardFile[],
  count: number
): ShardFile[][] => {
  const groups = Map.groupBy(byFileKey(files), ({ group }) => group);
  const order = [...groups.keys()].toSorted((a, b) => a - b);
  if (count < order.length) {
    throw new Error(
      `${count} shards can't hold the tests' ${order.length} groups apart: run at least ${order.length}.`
    );
  }
  const misplaced = files.filter(
    (each) => runsInFirstShard(each) && each.group !== order[0]
  );
  if (misplaced.length > 0) {
    throw new Error(
      `${misplaced.map(({ key }) => key).join(", ")} must be in the tests' first group to run in the first shard.`
    );
  }
  const leastOf = new Map(
    order.map((group) => [group, leastShardsOf(groups.get(group) ?? [])])
  );
  const least = order.reduce(
    (total, group) => total + (leastOf.get(group) ?? 1),
    0
  );
  if (count < least) {
    throw new Error(
      `${count} shards can't hold each project's files within its cap per shard: run at least ${least}.`
    );
  }
  const shardsOf = new Map(
    order.map((group) => [
      group,
      spreadOver(groups.get(group) ?? [], leastOf.get(group) ?? 1),
    ])
  );
  /**
   * The soonest a group's shards can end, however many: its longest
   * unit's, of those that don't run alone.
   */
  const floorOf = new Map(
    order.map((group) => [
      group,
      sharedSecondsOf(unitsOf(groups.get(group) ?? [])),
    ])
  );
  for (let left = count - least; left > 0; left -= 1) {
    let slowest: number | undefined;
    let slowestSeconds = Number.NEGATIVE_INFINITY;
    for (const group of order) {
      const seconds = sharedSecondsOf(shardsOf.get(group) ?? []);
      const shortens = seconds > (floorOf.get(group) ?? 0);
      if (shortens && seconds > slowestSeconds) {
        slowest = group;
        slowestSeconds = seconds;
      }
    }
    if (slowest === undefined) {
      // Every group ends with its longest unit: more shards end no sooner.
      break;
    }
    shardsOf.set(
      slowest,
      spreadOver(
        groups.get(slowest) ?? [],
        (shardsOf.get(slowest)?.length ?? 0) + 1
      )
    );
  }
  const shards = order.flatMap((group) => shardsOf.get(group) ?? []);
  // A shard each for the rest, empty: Vitest runs none of its files.
  return [
    ...shards,
    ...Array.from({ length: count - shards.length }, (): ShardFile[] => []),
  ];
};

/** A file as the order within its project sees it: its time, if anyone took it. */
export interface TimedFile {
  readonly key: string;
  readonly seconds: number | undefined;
}

/**
 * Which of two files of a project starts first: one nobody timed yet, as
 * Vitest's own order has it, then the longer. A new file may be long, and
 * one that starts last holds its group up for all of its time.
 */
export const startsFirst = (a: TimedFile, b: TimedFile): number => {
  if (a.seconds === undefined || b.seconds === undefined) {
    return (
      Number(a.seconds !== undefined) - Number(b.seconds !== undefined) ||
      byKey(a.key, b.key)
    );
  }
  return b.seconds - a.seconds || byKey(a.key, b.key);
};
