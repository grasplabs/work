// Vitest's sequencer for this repo (vite.config.ts): shards split by how
// long each file takes (scripts/test-runs/test-shards.ts, with the times in
// scripts/test-runs/test-durations.json), and in each shard a project's untimed
// and longest files first, so none starts last and holds its group up. Vitest's own split,
// by a hash of each file's path, and its order, by file size on a runner
// without a cache, knew neither.
import { readFileSync } from "node:fs";
import path from "node:path";

import { BaseSequencer } from "vite-plus/test/node";
import type { TestSpecification } from "vite-plus/test/node";

import { median } from "../median.ts";
import {
  durationsFile,
  parseDurations,
  projectMedians,
} from "./test-durations.ts";
import { changedSince, reaches } from "./test-reach.ts";
import { byKey, splitIntoShards, startsFirst } from "./test-shards.ts";
import type { ShardFile, TimedFile } from "./test-shards.ts";

/** Seconds per file, `<project> <file>`, as the progress logs name them. */
const durations = parseDurations(readFileSync(durationsFile, "utf-8"));

/**
 * What a file nobody timed yet is taken to take: its project's median file's
 * time, as a file of core's pages takes a hundred times one of the scripts';
 * and the median project's in a project nobody timed yet.
 */
const medians = projectMedians(durations);
const unknownSeconds = median([...medians.values()]);

export const keyOf = (spec: TestSpecification): string =>
  `${spec.project.name} ${path.relative(spec.project.config.root, spec.moduleId)}`;

const secondsOf = (spec: TestSpecification): number =>
  durations[keyOf(spec)] ?? medians.get(spec.project.name) ?? unknownSeconds;

/** `spec` as the order within its project sees it. */
const timed = (spec: TestSpecification): TimedFile => ({
  key: keyOf(spec),
  seconds: durations[keyOf(spec)],
});

/** `spec` as the split between shards sees it (scripts/test-runs/test-shards.ts). */
export const shardFileOf = (spec: TestSpecification): ShardFile => ({
  key: keyOf(spec),
  project: spec.project.name,
  group: spec.project.config.sequence.groupOrder,
  // `fileParallelism: false` resolves to one worker.
  serial: spec.project.config.maxWorkers === 1,
  browser: spec.project.config.browser.enabled,
  seconds: secondsOf(spec),
});

/**
 * `files` without the projects the change under test can't reach
 * (scripts/test-runs/test-reach.ts). Only the merge queue names what the change is
 * against (`GRASP_CHANGED_SINCE`, .github/workflows/ci.yml): the nightly
 * run and one by hand run every file.
 */
const reached = (files: TestSpecification[]): TestSpecification[] => {
  const base = process.env.GRASP_CHANGED_SINCE ?? "";
  if (base === "") {
    return files;
  }
  const changed = changedSince(base);
  const kept = files.filter((spec) => reaches(changed, spec.project.name));
  if (kept.length < files.length) {
    console.log(
      `Left out ${files.length - kept.length} of ${files.length} test files: this change can't reach core (scripts/test-runs/test-reach.ts).`
    );
  }
  return kept;
};

export default class DurationSequencer extends BaseSequencer {
  override async shard(
    files: TestSpecification[]
  ): Promise<TestSpecification[]> {
    const { shard } = this.ctx.config;
    if (shard === undefined || shard === null) {
      return await super.shard(files);
    }
    // Before the split, so every shard splits the same files.
    const run = reached(files);
    const specs = new Map(run.map((spec) => [keyOf(spec), spec]));
    const split = splitIntoShards(run.map(shardFileOf), shard.count);
    return (split[shard.index - 1] ?? []).flatMap(({ key }) => {
      const spec = specs.get(key);
      return spec === undefined ? [] : [spec];
    });
  }

  // oxlint-disable-next-line class-methods-use-this -- Vitest calls it on its sequencer
  override async sort(
    files: TestSpecification[]
  ): Promise<TestSpecification[]> {
    return await Promise.resolve(
      files.toSorted(
        (a, b) =>
          a.project.config.sequence.groupOrder -
            b.project.config.sequence.groupOrder ||
          // Projects one after another, as Vitest's own order has them,
          // and as the split counts them (scripts/test-runs/test-shards.ts,
          // `shardSeconds`). Longest first across a shard's projects
          // started core's runtime beside the brain's files, and a brain
          // test that takes under a second alone took 15 s and timed out
          // (November 2026).
          byKey(a.project.name, b.project.name) ||
          startsFirst(timed(a), timed(b))
      )
    );
  }
}
