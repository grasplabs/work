// Records how long each e2e test takes, for the split between CI's e2e
// parts (scripts/test-runs/e2e-parts.ts), from the parts' e2e-results artifacts
// (Playwright's JSON report), of the merge queue's last passing runs, which
// run every part:
//
//   gh run list --workflow ci.yml --event merge_group --status success \
//     --limit 5 --json databaseId -q '.[].databaseId' |
//     xargs -I{} gh run download {} -p 'e2e-results-*-of-*' -D runs/{}
//   vp run e2e:durations runs/*/*/e2e-results.json
//
// A Chromium test's time is its passing attempt's: only Chromium's are split.
// Several runs make it steadier: each test takes the median of the runs it
// ran in. Rewrites scripts/test-runs/e2e-durations.json with the tests the reports
// name and no other, so a test that is gone leaves it too: give it whole
// runs, never a part of one.
import { readFileSync, renameSync, writeFileSync } from "node:fs";

import { median } from "../median.ts";
import { e2eDurationsFile, testsIn } from "./e2e-parts.ts";
import { byKey } from "./test-shards.ts";

/** The project whose tests the parts split; the others run whole. */
const splitProject = "[chromium] › ";

/**
 * Seconds per Chromium test (`testsIn`'s key) in one report: its passing
 * attempt, or its last when none passed.
 */
export const testSecondsIn = (json: string): Map<string, number> => {
  const tests = new Map<string, number>();
  for (const { key, results } of testsIn(json)) {
    if (!key.startsWith(splitProject)) {
      continue;
    }
    const counted =
      results.find(({ status }) => status === "passed") ?? results.at(-1);
    if (counted !== undefined) {
      tests.set(key, (tests.get(key) ?? 0) + counted.duration / 1000);
    }
  }
  return tests;
};

/**
 * What each test takes by `runs`, each a run's reports: the median of its
 * times, to a tenth of a second.
 */
export const durationsOf = (
  runs: readonly (readonly string[])[]
): Record<string, number> => {
  const times = new Map<string, number[]>();
  for (const reports of runs) {
    const run = new Map<string, number>();
    for (const report of reports) {
      for (const [test, seconds] of testSecondsIn(report)) {
        run.set(test, (run.get(test) ?? 0) + seconds);
      }
    }
    for (const [test, seconds] of run) {
      times.set(test, [...(times.get(test) ?? []), seconds]);
    }
  }
  return Object.fromEntries(
    [...times]
      .toSorted(([a], [b]) => byKey(a, b))
      .map(([test, seconds]) => [test, Math.round(median(seconds) * 10) / 10])
  );
};

if (import.meta.main) {
  const reports = process.argv.slice(2);
  if (reports.length === 0) {
    console.error("Usage: vp run e2e:durations <e2e-results.json>...");
    process.exitCode = 1;
  } else {
    // A run's parts each report their own tests; the directory a report
    // came from names its run (runs/<run>/<part>/e2e-results.json).
    const byRun = Map.groupBy(reports, (report) =>
      report.split("/").slice(0, -2).join("/")
    );
    const durations = durationsOf(
      [...byRun.values()].map((files) =>
        files.map((file) => readFileSync(file, "utf-8"))
      )
    );
    // Through a file of its own, so an interrupted write never leaves the
    // parts, which read this file, half a file.
    const written = `${e2eDurationsFile}.tmp`;
    writeFileSync(written, `${JSON.stringify(durations, null, 2)}\n`);
    renameSync(written, e2eDurationsFile);
  }
}
