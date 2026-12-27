/**
 * The Brain evaluation (GRA-1726): how well recall finds the passage that
 * answers a question, per language, across languages, in the set written
 * in Dutch and in long documents, against plain text search over the same
 * passages, with a margin of error. Also how long each recall takes,
 * what evidence remains when limited to chat's first recall budget, and,
 * in whole chat turns, what first turns and follow-ups hand the model and
 * whether an action can still reach an outside tool afterwards.
 * Outside the checks on each change: it is in no project the root runs,
 * so neither `vp test` nor CI runs it.
 *
 *   vp run brain:eval                      run with the cached shipped model
 *   BRAIN_EVAL_MODEL=<dir> vp run brain:eval   use another local model
 *   vp run brain:eval -- --against <file>  compare with that run instead of the last
 *   vp run brain:eval -- --out <dir>       keep results there (default .brain-eval/)
 *
 * (`node scripts/evals/brain-eval.ts --out <dir>` works alike: the one `--` that
 * `vp run` passes on is dropped before the options are read.)
 *
 * It runs apps/core/evals/vite.brain-eval.config.ts: core on workerd, as in
 * the tests, with the evaluation's company
 * (apps/core/test/fixtures/brain-eval/) added through core's own `addSource`
 * and every question asked through `recallAs`. It prints a compact table and
 * writes the result, one JSON file per run, which the next run compares with:
 * per group, better or worse than last time only beyond the margin. Latency
 * is measured on this machine's workerd, not on production. Exits 1 when the
 * run failed: anything reached an asker who may not read it, the Brain
 * returned a chunk the set didn't cut, or anything else; a failed run's
 * result is not kept, so it never becomes the baseline.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import { z } from "zod";

import {
  comparable,
  compareRuns,
  evalArgs,
  lastRunIn,
  latencyTargetsMs,
  packUsageOf,
  questionResultSchema,
  report,
  resultBudget,
  runInfoSchema,
  summarize,
  turnResultSchema,
  turnsOf,
  turnsReport,
} from "./brain-eval-scoring.ts";

const root = path.join(import.meta.dirname, "../..");

const { values: options } = parseArgs({
  args: evalArgs(process.argv.slice(2)),
  options: {
    out: { type: "string", default: path.join(root, ".brain-eval") },
    against: { type: "string" },
  },
});

const git = (...args: string[]): string =>
  execFileSync("git", args, { cwd: root, encoding: "utf-8" }).trim();

const runFileSchema = z.object({
  identity: z.object({
    run: runInfoSchema,
    resultBudget: z.int(),
    target: z.string(),
    sha: z.string(),
    dirty: z.boolean(),
    at: z.string(),
  }),
  results: z.array(questionResultSchema),
});
type RunFile = z.infer<typeof runFileSchema>;

/** The run's output: workerd's log lines with Vitest's. */
const runInWorkerd = (): { ok: boolean; output: string } => {
  const run = spawnSync(
    path.join(root, "node_modules/.bin/vp"),
    [
      "-C",
      "apps/core",
      "test",
      "-c",
      "evals/vite.brain-eval.config.ts",
      "--maxWorkers=1",
    ],
    { cwd: root, encoding: "utf-8", maxBuffer: 64 * 1024 * 1024 }
  );
  return { ok: run.status === 0, output: `${run.stdout}${run.stderr}` };
};

const linesAfter = (output: string, marker: string): unknown[] =>
  output.split("\n").flatMap((line): unknown[] => {
    const at = line.indexOf(`${marker} `);
    if (at === -1) {
      return [];
    }
    const json: unknown = JSON.parse(line.slice(at + marker.length + 1));
    return [json];
  });

/** A chunk the Brain returned that the set didn't cut, as the run printed it. */
const uncutSchema = z.object({
  id: z.string(),
  source: z.string(),
  start: z.string(),
});

/** The last lines of the run's output. */
const tailOf = (output: string): string =>
  output.split("\n").slice(-60).join("\n");

const { ok, output } = runInWorkerd();
// The permissive schemas above also read earlier runs for comparison.
const currentRun = runInfoSchema.required();
const currentResult = questionResultSchema.extend({
  brain: questionResultSchema.shape.brain.required(),
  explicit: questionResultSchema.shape.explicit.unwrap(),
  chat: questionResultSchema.shape.chat.unwrap().required(),
});
const [info] = linesAfter(output, "BRAIN_EVAL_RUN").map((line) =>
  currentRun.parse(line)
);
const results = linesAfter(output, "BRAIN_EVAL_RESULT").map((line) =>
  currentResult.parse(line)
);
// Only the shipped model runs the scripted connector turns.
const [tools] = linesAfter(output, "BRAIN_EVAL_TOOLS").map((line) =>
  z
    .object({ cases: z.array(z.string()), failed: z.array(z.string()) })
    .parse(line)
);
const turns = linesAfter(output, "BRAIN_EVAL_TURN").map((line) =>
  turnResultSchema.parse(line)
);
const uncut = linesAfter(output, "BRAIN_EVAL_UNCUT").map((line) =>
  uncutSchema.parse(line)
);
if (info === undefined || results.length !== info.questions) {
  process.stderr.write(`${tailOf(output)}\n`);
  process.stderr.write(
    "The Brain evaluation did not finish: see its output above.\n"
  );
  process.exit(1);
}

mkdirSync(options.out, { recursive: true });
const againstPath =
  options.against ??
  (() => {
    const last = lastRunIn(options.out);
    return last === undefined ? undefined : path.join(options.out, last);
  })();
const before: RunFile | undefined =
  againstPath === undefined
    ? undefined
    : runFileSchema.parse(JSON.parse(readFileSync(againstPath, "utf-8")));

const at = new Date().toISOString();
const sha = git("rev-parse", "HEAD");
const run: RunFile = {
  identity: {
    run: info,
    resultBudget,
    target: "local: core on workerd (Vitest pool), this machine",
    sha,
    dirty: git("status", "--porcelain", "--untracked-files=no") !== "",
    at,
  },
  results,
};
const summary = summarize(results);
const file = path.join(
  options.out,
  `${at.replaceAll(":", "-")}-${sha.slice(0, 8)}.json`
);
// Failed: the run didn't finish cleanly, something reached an asker who may
// not read it, or the Brain returned a chunk the set didn't cut.
const passed = ok && summary.leaks.length === 0 && uncut.length === 0;
if (passed) {
  writeFileSync(
    file,
    `${JSON.stringify({ ...run, summary, tools, turns }, null, 2)}\n`
  );
}

const passagesLine = ` (${info.longDocuments} long documents, ${info.passages} passages)`;
const head = [
  `Brain evaluation · set ${info.set} · ${info.questions} questions over ${info.sources} sources${passagesLine} · vectors: ${info.vectors ?? "none"} · ${run.identity.target} · ${sha.slice(0, 8)}${run.identity.dirty ? " (uncommitted changes)" : ""}`,
  `R@${resultBudget}: the passage that answers the question among the first ${resultBudget} results. Both ranking metrics use this cutoff. The coverage table checks the whole returned pack. Latency targets (${latencyTargetsMs.p50} ms / ${latencyTargetsMs.p95} ms) are for production.`,
  `Each question runs three times, first at ${info.fullBudget} tokens (timed), then explicit search and automatic recall each at ${info.chatBudget} tokens. Shared-store vector searches across all passes: ${info.vectorSearches}. Question embedding failures: ${info.embeddingFailures}.`,
  ...(tools === undefined
    ? []
    : [
        `Scripted first-turn tool checks with embedded team notes: ${tools.failed.length} of ${tools.cases.length} failed.`,
      ]),
  ...(turns.length === 0 ? [] : turnsReport(turnsOf(turns))),
  before === undefined
    ? "No earlier run to compare with."
    : `Compared with ${againstPath} (set ${before.identity.run.set}, ${before.identity.sha.slice(0, 8)}).`,
  "",
];
process.stdout.write(
  `${head.join("\n")}${report(
    summary,
    before === undefined
      ? null
      : compareRuns(results, before.results, {
          judged: comparable(
            {
              setDigest: before.identity.run.setDigest,
              passagesDigest: before.identity.run.passagesDigest,
              recallLimit: before.identity.run.recallLimit,
              resultBudget: before.identity.resultBudget,
              fullBudget: before.identity.run.fullBudget,
            },
            {
              setDigest: info.setDigest,
              passagesDigest: info.passagesDigest,
              recallLimit: info.recallLimit,
              resultBudget,
              fullBudget: info.fullBudget,
            }
          ),
        }),
    before === undefined ? null : packUsageOf(before.results, "brain")
  )}\n`
);
if (uncut.length > 0) {
  process.stdout.write(
    `\n${uncut.length} results with uncut chunks: the Brain no longer cuts as the set does; ranks are not comparable.\n${uncut.map(({ id, source, start }) => `  ${id} (${source}: "${start}…")\n`).join("")}`
  );
}
if (passed) {
  process.stdout.write(`\nResult: ${file}\n`);
} else {
  if (!ok) {
    process.stderr.write(`\n${tailOf(output)}\n`);
  }
  process.stderr.write(
    "The Brain evaluation failed: see its output above. Its result is not kept, so it never becomes the baseline.\n"
  );
}
process.exit(passed ? 0 : 1);
