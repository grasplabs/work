/**
 * What every build is held to, wherever the builder runs (in its
 * container on Cloudflare, as a process on-prem): the same numbers in
 * both, so a build that passes in one passes in the other.
 */
export const builderLimits = {
  /** One build's wall time, fetching and unpacking its packages included: combo, 298 packages, takes 12–15 s cold. */
  buildMs: 60_000,
  /** One Rolldown process's resident memory, killed past it: the heaviest graph measured peaks at about 1 GB on one vCPU. */
  rssBytes: 1536 * 1024 * 1024,
  /** All of one build's files together: combo's come to about 6 MB. */
  outputBytes: 32 * 1024 * 1024,
  /** One file of a build, as core keeps it (core's packages/build.ts `maxModuleBytes`). */
  moduleBytes: 8 * 1024 * 1024,
  /** One request's body: a lock and what the App imports of it. */
  requestBytes: 4 * 1024 * 1024,
  /** Builds waiting behind the one running, and of those, one owner's (an App's). */
  waiting: 32,
  waitingPerOwner: 2,
  /** How long a build waits for its turn before it is answered busy, to be asked again. */
  waitMs: 30_000,
  /** Packages fetched and unpacked at once. */
  fetchesAtOnce: 8,
} as const;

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
