/**
 * What every build is held to, wherever the builder runs (in its
 * container on Cloudflare, as a process on-prem): the same numbers in
 * both, so a build that passes in one passes in the other.
 */
import { packageLimits, registryLimits } from "@grasp-os/shared/packages";

/** The builder's limits: `builderLimits` in use, smaller ones in its tests. */
export interface BuilderLimits {
  /** One build's wall time from its turn, fetching and unpacking its packages included: combo, 298 packages, takes 12–15 s cold. */
  buildMs: number;
  /** One process's resident memory, killed past it: the heaviest graph measured peaks at about 1 GB on one vCPU. */
  rssBytes: number;
  /** All of one build's files together: combo's come to about 6 MB. */
  outputBytes: number;
  /** One file of a build, as core keeps it (core's packages/build.ts `maxModuleBytes`). */
  moduleBytes: number;
  /** One lock's types object: what one check is handed, with room for the package.json files. */
  typesBytes: number;
  /** One request's body: a lock and what an App imports of it. */
  requestBytes: number;
  /** One tarball, as the registry serves it. */
  tarballBytes: number;
  /** One version unpacked: its files' bytes, and how many files and folders there are. */
  unpackedBytes: number;
  unpackedFiles: number;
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
   * The free disk below which the store's packages are cleared after a
   * build, to be fetched again: the container's 4 GB disk holds about
   * sixteen of the largest versions.
   */
  diskFreeBytes: number;
}

export const builderLimits: BuilderLimits = {
  buildMs: 60_000,
  rssBytes: 1536 * 1024 * 1024,
  outputBytes: 32 * 1024 * 1024,
  moduleBytes: 8 * 1024 * 1024,
  typesBytes: 32 * 1024 * 1024,
  requestBytes: 4 * 1024 * 1024,
  tarballBytes: registryLimits.archiveBytes,
  unpackedBytes: packageLimits.unpackedBytes,
  // @mui/icons-material 7.3.2, the most files of any real package
  // measured, unpacks to 64,653 files (9.6.0: 43,010), in a few hundred
  // folders.
  unpackedFiles: 100_000,
  waiting: 32,
  waitingPerOrganization: 2,
  waitMs: 90_000,
  fetchesAtOnce: 8,
  diskFreeBytes: 1024 * 1024 * 1024,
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
