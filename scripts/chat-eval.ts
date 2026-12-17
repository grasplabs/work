import { spawnSync } from "node:child_process";

// The paid suite has its own config, never part of a default test run.
// Supply CHAT_MODEL_KEY and CHAT_JUDGE_KEY in the shell, then e.g.
// CHAT_MODEL_BUDGET_USD=5 CHAT_MODEL_CASES=apr CHAT_MODEL_K=1 vp run chat:eval
// Optional CHAT_MODEL names a gateway model. CHAT_MODEL_HOLDOUT=1 selects
// only the separate holdout set. Keep CHAT_QUALITY_* JSON lines with the run.
const run = spawnSync(
  "vp",
  [
    "-C",
    "apps/core",
    "test",
    "-c",
    "vite.chat-quality.config.ts",
    "--maxWorkers=1",
  ],
  { stdio: "inherit" }
);
if (run.error) {
  throw run.error;
}
process.exitCode = run.status ?? 1;
