// Records how long each test file takes, for the split between CI's
// shards (scripts/test-runs/test-shards.ts), from the shards' test-progress
// artifacts (scripts/test-runs/stall-reporter.ts writes them), of the
// last nightly runs, which run every file, whatever else in them failed.
// Not the merge queue's:
// one whose change can't reach core leaves core's files out
// (scripts/test-runs/test-reach.ts), and they would lose their times.
//
//   gh run list --workflow ci.yml --event schedule --status completed \
//     --limit 5 --json databaseId -q '.[].databaseId' |
//     xargs -I{} gh run download {} -p 'test-progress-*' -D runs/{}
//   vp run test:durations runs/*/*/test-progress.log
//
// Several runs make it steadier: each file takes the median of the runs
// it passed in. A run where a file failed a test gives it no time: a test
// cut at its timeout, and again on its retry, is two timeouts, not the
// file's time. Rewrites scripts/test-runs/test-durations.json with the files the logs
// name and no other, so a file that is gone leaves it too: give it whole
// runs, never a part of one.
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { z } from "zod";

import { median } from "../median.ts";
import { byKey } from "./test-shards.ts";

/**
 * A project's name in a progress log: Vitest names a browser project's
 * instance after its browser, with a space, as in
 * `@grasp-os/app-kit:browser (chromium)`.
 */
const projectPattern = String.raw`(?<project>\S+(?: \([^)\s]+\))?)`;

/** A finished test in a progress log: when, how it ended, how long it took, and its file and name. */
const progressLine = new RegExp(
  String.raw`^(?<at>\S+) (?<state>\S+)(?: (?<ms>\d+)ms)? ${projectPattern} (?<file>\S+) > `,
  "u"
);

/** A finished file in a progress log: how long Vitest timed it, hooks included. */
const fileLine = new RegExp(
  String.raw`^\S+ file (?<ms>\d+)ms ${projectPattern} (?<file>\S+)$`,
  "u"
);

/**
 * Seconds per file, `<project> <file>`, as one progress log has them: from
 * the start of its first test (when it finished, less its time) to when
 * its last finished, which counts the hooks between its tests too (a
 * fresh store, a sign-in), or the sum of its tests' times, or the file's
 * own time when it has one, whichever is most. Only the file's own time
 * counts its `beforeAll` and `afterAll`: the compiler's build tests spend
 * half their time there, which the rest put at about half what they took.
 * A file that failed a test in the log is left out: what it took there is
 * no measure of what it takes.
 */
export const fileSecondsIn = (log: string): Map<string, number> => {
  const files = new Map<string, { sum: number; from: number; to: number }>();
  const fileMs = new Map<string, number>();
  const failed = new Set<string>();
  for (const line of log.split("\n")) {
    const own = fileLine.exec(line)?.groups;
    if (own !== undefined) {
      const key = `${own.project} ${own.file}`;
      fileMs.set(key, Math.max(fileMs.get(key) ?? 0, Number(own.ms)));
      continue;
    }
    const match = progressLine.exec(line);
    if (match?.groups === undefined) {
      continue;
    }
    const { at, state, ms, project, file } = match.groups;
    const key = `${project} ${file}`;
    if (state === "failed") {
      failed.add(key);
    }
    const took = Number(ms ?? 0);
    const finished = Date.parse(at ?? "");
    const seen = files.get(key) ?? {
      sum: 0,
      from: Number.POSITIVE_INFINITY,
      to: Number.NEGATIVE_INFINITY,
    };
    seen.sum += took;
    if (Number.isFinite(finished)) {
      seen.from = Math.min(seen.from, finished - took);
      seen.to = Math.max(seen.to, finished);
    }
    files.set(key, seen);
  }
  const keys = new Set(
    [...files.keys(), ...fileMs.keys()].filter((key) => !failed.has(key))
  );
  return new Map(
    [...keys].map((key) => {
      const { sum = 0, from = 0, to = 0 } = files.get(key) ?? {};
      return [
        key,
        Math.max(
          sum,
          Number.isFinite(from) ? to - from : 0,
          fileMs.get(key) ?? 0
        ) / 1000,
      ];
    })
  );
};

/** The durations as the file keeps them: seconds per `<project> <file>`. */
export const parseDurations = (json: string): Record<string, number> =>
  z.record(z.string(), z.number()).parse(JSON.parse(json));

/**
 * What each file takes by `logs`: the median of its times in them, rounded
 * to a tenth of a second.
 */
export const durationsOf = (
  logs: readonly string[]
): Record<string, number> => {
  const runs = new Map<string, number[]>();
  for (const log of logs) {
    for (const [key, seconds] of fileSecondsIn(log)) {
      runs.set(key, [...(runs.get(key) ?? []), seconds]);
    }
  }
  return Object.fromEntries(
    [...runs]
      .toSorted(([a], [b]) => byKey(a, b))
      .map(([key, seconds]) => [key, Math.round(median(seconds) * 10) / 10])
  );
};

/** The median file's time in each project, by its name, from `durations`. */
export const projectMedians = (
  durations: Readonly<Record<string, number>>
): Map<string, number> =>
  new Map(
    [
      ...Map.groupBy(Object.entries(durations), ([key]) =>
        // A project's name can hold a space; a file's path has none.
        key.slice(0, key.lastIndexOf(" "))
      ),
    ].map(([project, files]) => [
      project,
      median(files.map(([, seconds]) => seconds)),
    ])
  );

/** Where the durations are kept. */
export const durationsFile = fileURLToPath(
  new URL("test-durations.json", import.meta.url)
);

if (import.meta.main) {
  const logs = process.argv.slice(2);
  if (logs.length === 0) {
    console.error("Usage: vp run test:durations <test-progress.log>...");
    process.exitCode = 1;
  } else {
    const durations = durationsOf(
      logs.map((log) => readFileSync(log, "utf-8"))
    );
    // Through a file of its own, so an interrupted write never leaves the
    // sequencer, which reads this file, half a file.
    const written = `${durationsFile}.tmp`;
    writeFileSync(written, `${JSON.stringify(durations, null, 2)}\n`);
    renameSync(written, durationsFile);
  }
}
