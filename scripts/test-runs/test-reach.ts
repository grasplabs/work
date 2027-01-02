// Leaves core's tests out of a merge queue run whose change can't reach
// them. They are three quarters of the suite's time, and a quarter of the
// 200 merges before 25 December 2026 changed only the web app, its design
// system or the journeys, which nothing core's tests load comes from.
// Each shard works it out for itself from the same diff
// (scripts/test-runs/test-sequencer.ts): a job that planned it ahead of the shards
// cost every run 45 s (.github/workflows/ci.yml).
import { execFileSync } from "node:child_process";

/**
 * The folders core's tests load nothing from. A change anywhere else, a
 * new folder included, runs everything. test-reach.test.ts fails once
 * core, or a package or app it depends on, reads a file in one of them.
 */
export const foldersCoreNeverLoads: readonly string[] = [
  "apps/web/",
  "e2e/",
  "packages/souls/",
  "packages/ui/",
];

const isCores = (project: string): boolean =>
  project === "@grasp-os/core" || project.startsWith("@grasp-os/core:");

/** Whether a change to `changed` (paths from the repo's root) can alter what `project`'s tests do. */
export const reaches = (changed: readonly string[], project: string): boolean =>
  !isCores(project) ||
  changed.some(
    (file) => !foldersCoreNeverLoads.some((folder) => file.startsWith(folder))
  );

/**
 * The files that differ between `base` and HEAD, in the repository `cwd`
 * is in. Without rename detection: with it, a file moved out of core into
 * the web app shows as the web app's alone.
 */
export const changedSince = (base: string, cwd = process.cwd()): string[] =>
  execFileSync(
    "git",
    ["diff", "--name-only", "--no-renames", "-z", base, "HEAD"],
    { cwd, encoding: "utf-8" }
  )
    .split("\0")
    .filter((file) => file !== "");
