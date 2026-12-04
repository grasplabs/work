/**
 * What every build is held to, wherever the builder runs (in its
 * container on Cloudflare, as a process on-prem): the same numbers in
 * both, so a build that passes in one passes in the other.
 *
 * None of them is a ceiling on what a package may be: no size, file
 * count or depth. Each protects a resource of the platform: the time and
 * memory of the instance, its disk, the turns organizations share, and
 * the memory of core, which takes each answer whole.
 */

/** The builder's limits: `builderLimits` in use, smaller ones in its tests. */
export interface BuilderLimits {
  /** One build's wall time from its turn, fetching and unpacking its packages included: the instance is one build's at a time. */
  buildMs: number;
  /** One process's resident memory, killed past it: the instance's 2 GiB, less the server's. */
  rssBytes: number;
  /**
   * All of one answer's modules together: core takes the answer whole, in
   * a Worker of 128 MB (combo, 298 packages, comes to about 3 MB).
   */
  outputBytes: number;
  /** One module of an answer: what core keeps of one (core's packages/build.ts `maxModuleBytes`). */
  moduleBytes: number;
  /** One lock's types object: what core's type check is handed whole. */
  typesBytes: number;
  /**
   * One request's body, which the server holds while it waits its turn:
   * with `waiting`, what the queue may hold of the server's memory. A
   * lock of 298 versions is about 100 KB.
   */
  requestBytes: number;
  /** Builds waiting behind the one running, and of those, one organization's. */
  waiting: number;
  waitingPerOrganization: number;
  /**
   * How long a build waits for its turn before it is answered busy, to be
   * asked again: past one whole build, as the turn goes round the
   * organizations waiting.
   */
  waitMs: number;
  /** Packages fetched and unpacked at once. */
  fetchesAtOnce: number;
  /**
   * The share of the disk's free bytes and inodes, as its turn starts,
   * that one build may fill: whatever it leaves while it is deleted in the
   * background, the next organization's build finds the rest. After a
   * build, the store's packages are cleared when less than this share of
   * the room the builder had as it started is still free.
   */
  diskShare: number;
}

export const builderLimits: BuilderLimits = {
  buildMs: 60_000,
  rssBytes: 1536 * 1024 * 1024,
  outputBytes: 32 * 1024 * 1024,
  moduleBytes: 8 * 1024 * 1024,
  typesBytes: 32 * 1024 * 1024,
  requestBytes: 4 * 1024 * 1024,
  waiting: 32,
  waitingPerOrganization: 2,
  waitMs: 90_000,
  fetchesAtOnce: 8,
  diskShare: 0.5,
};

/** What a build is for: a page, or an App's server (and its tests). */
export type BuildTarget = "browser" | "worker";

/**
 * The `exports` conditions each target resolves with, beside `import` or
 * `require`, which Rolldown adds by how each is imported: a page's and a
 * Worker's, as core builds the App code itself.
 */
export const conditionsOf: Record<BuildTarget, string[]> = {
  browser: ["browser", "module", "default"],
  worker: ["workerd", "worker", "browser", "module", "default"],
};
