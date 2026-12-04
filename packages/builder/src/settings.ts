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
   * The threads Rolldown runs in a build's process, the same on every
   * machine: its memory grows with them, so a build that fits on the
   * container's one vCPU fits everywhere, and a refusal never depends on a
   * host's cores.
   */
  buildThreads: number;
  /**
   * The JavaScript heap of a build's processes, in MiB: what V8 gives a
   * process on the container's 2 GiB, the same on a host of any memory.
   */
  buildHeapMb: number;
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
   * What one fetch may take of the disk, the same for every fetch and
   * every instance, on-prem too, so a lock's answer depends on the lock
   * alone: every byte downloaded and decompressed and every file, folder
   * and link (a block each) counted (store.ts). 1.5 GiB: more than twice
   * the largest lock measured (combo, 250 versions: about 580 MB counted;
   * the MUI icons set, 73,247 files: about 420 MB), and two fetches at
   * once fit the container's 4 GB disk (3.7 GB free).
   * A disk that can't hold one says so as the builder starts.
   */
  fetchBudgetBytes: number;
  /**
   * How long a fetch short of room waits for leftovers being deleted
   * (perhaps another organization's) to give the room back, before it
   * clears what no request uses instead.
   */
  leftoverWaitMs: number;
}

export const builderLimits: BuilderLimits = {
  buildMs: 60_000,
  rssBytes: 1280 * 1024 * 1024,
  storeRssBytes: 256 * 1024 * 1024,
  buildThreads: 1,
  buildHeapMb: 512,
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
  fetchBudgetBytes: 1536 * 1024 * 1024,
  leftoverWaitMs: 5000,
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
