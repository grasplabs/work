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
  /**
   * One build's wall time from its turn, bundling alone: its packages are
   * all in the store before its turn starts, and the instance is one
   * build's at a time.
   */
  buildMs: number;
  /**
   * A build's process's resident memory, killed past it: the instance's
   * 2 GiB, less the server's and two fetches' (largest measured: 804 MB).
   */
  rssBytes: number;
  /**
   * A fetch's process's resident memory: it streams every version, so
   * what it holds doesn't grow with a package (measured: under 200 MB).
   */
  storeRssBytes: number;
  /** Fetches at once, beside the build: at most one an organization. */
  fetchSlots: number;
  /**
   * What must arrive of a version as it downloads, every `progressMs`: a
   * registry that stalls or drips is cut; no total time, so a large
   * version from a slow mirror takes what it takes.
   */
  progressBytes: number;
  progressMs: number;
  /**
   * All of one answer's modules together: core takes the answer whole, in
   * a Worker of 128 MB (combo, 298 packages, comes to about 3 MB).
   */
  outputBytes: number;
  /** One module of an answer: what core keeps of one (core's packages/build.ts `maxModuleBytes`). */
  moduleBytes: number;
  /**
   * One lock's types object, a backstop behind what core's check is handed
   * (`packageLimits.checkTypesBytes`, 8 MB, which types.ts keeps to).
   */
  typesBytes: number;
  /**
   * One request's body, which the server holds while it waits its turn:
   * with `waiting`, what the queue may hold of the server's memory. A
   * lock of 298 versions is about 100 KB.
   */
  requestBytes: number;
  /** Requests in the builder at once (fetching, waiting or building), and of those, one organization's. */
  requests: number;
  requestsPerOrganization: number;
  /**
   * How long a request waits for a fetch's place or a build's turn before
   * it is answered busy, to be asked again: past one whole build, as the
   * turn goes round the organizations waiting.
   */
  waitMs: number;
  /** Packages fetched and unpacked at once. */
  fetchesAtOnce: number;
  /**
   * The share of the disk's free bytes and inodes, as a fetch starts, that
   * it may fill: what it leaves while it is deleted in the background, the
   * next organization's finds the rest. A fetch that writes it all is
   * refused, whatever else the disk holds.
   */
  diskShare: number;
  /**
   * The share of the room the builder started with (its disk's free
   * bytes) kept free: before a fetch, where less is free, the least
   * recently used packages no request uses are cleared until it is.
   */
  diskKeepFree: number;
}

export const builderLimits: BuilderLimits = {
  buildMs: 60_000,
  rssBytes: 1280 * 1024 * 1024,
  storeRssBytes: 256 * 1024 * 1024,
  fetchSlots: 2,
  progressBytes: 64 * 1024,
  progressMs: 10_000,
  outputBytes: 32 * 1024 * 1024,
  moduleBytes: 8 * 1024 * 1024,
  typesBytes: 32 * 1024 * 1024,
  requestBytes: 4 * 1024 * 1024,
  requests: 32,
  requestsPerOrganization: 2,
  waitMs: 90_000,
  fetchesAtOnce: 8,
  diskShare: 0.5,
  diskKeepFree: 0.5,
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
