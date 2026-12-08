/**
 * What a build is held to, wherever the builder runs (a fresh container
 * per build on Cloudflare, a process on-prem): the same numbers in both.
 *
 * None is a size of a package: a build has the machine, as a build on a
 * person's own computer does, and what doesn't fit its disk or memory is
 * refused (`tooLargeToBuild`): on Cloudflare a fresh machine of one size,
 * so the same every time; on-prem, the host's. What is held is time, so no
 * build runs (or bills) for ever; the size of the answer, which core takes
 * whole; and Rolldown's threads and heap.
 */
import { packageAnswerBytes } from "@grasp-os/shared/packages";

/** The builder's limits: `builderLimits` in use, smaller ones in its tests. */
export interface BuilderLimits {
  /**
   * One request's wall time, fetch and build together, its process
   * killed past it (`tookTooLong`). Five
   * minutes: the largest Apps measured cold took 28 s (250 versions) and
   * 43 s (the MUI icons, 73,247 files); the heaviest lock tried (160,000
   * files) about 4 minutes on a contended machine. A build past it costs
   * at most five minutes of one container.
   */
  buildMs: number;
  /**
   * The threads Rolldown runs in a build's process: its memory grows with
   * them, so the same on every machine; the container has one vCPU.
   */
  buildThreads: number;
  /**
   * The JavaScript heap of a build's process, in MiB: half the
   * container's 2 GiB, the rest for Rolldown's own memory (the largest
   * build measured held about 0.8 GB in all) and the server's. Pinned, as
   * V8 would otherwise size it by the machine.
   */
  buildHeapMb: number;
  /**
   * What must arrive of a version as it downloads, every `progressMs`: a
   * registry that stalls or drips is cut (unavailable, asked again); no
   * total time of its own, as a large version from a slow mirror takes
   * what it takes, within `buildMs`.
   */
  progressBytes: number;
  progressMs: number;
  /** Packages fetched and unpacked at once. */
  fetchesAtOnce: number;
  /**
   * One whole answer, modules and refusals together, as JSON: what core
   * reads of one (`packageAnswerBytes`), which it takes whole, in a
   * Worker of 128 MB (250 versions came to about 3.5 MB).
   */
  outputBytes: number;
  /** One module of an answer, as JSON. */
  moduleBytes: number;
  /**
   * One lock's types object, a backstop behind what core's check is
   * handed (`checkTypesBytes`, 8 MB, which types.ts keeps to): what core
   * reads of one (`packageAnswerBytes`).
   */
  typesBytes: number;
  /** One request's body: a lock and what an App imports of it (250 versions are about 100 KB). */
  requestBytes: number;
}

export const builderLimits: BuilderLimits = {
  buildMs: 5 * 60 * 1000,
  buildThreads: 1,
  buildHeapMb: 1024,
  progressBytes: 64 * 1024,
  progressMs: 10_000,
  fetchesAtOnce: 8,
  outputBytes: packageAnswerBytes,
  moduleBytes: 8 * 1024 * 1024,
  typesBytes: packageAnswerBytes,
  requestBytes: 4 * 1024 * 1024,
};

/** The refusal of a build that didn't fit the machine: its disk or its memory. */
export const tooLargeToBuild =
  "The App's packages are too large to build. Choose fewer or smaller packages.";

/**
 * The refusal of a build past `buildMs`, which a busier moment may cause:
 * answered with `final: false`, never kept as the packages' answer.
 */
export const tookTooLong =
  "The App's packages took too long to build. Try again, and if it keeps happening, choose fewer or smaller packages.";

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
