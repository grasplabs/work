import { execFileSync } from "node:child_process";

import { coreProject } from "./vite.config.ts";

// Real provider keys stay in the test isolate. As in Stephen's eval the
// budget stops new work, the provider key's own limit is the hard cap.
const budgetUsd = Number(process.env.CHAT_MODEL_BUDGET_USD);
const k = Number(process.env.CHAT_MODEL_K ?? 3);
if (
  !Number.isFinite(budgetUsd) ||
  budgetUsd <= 0 ||
  !Number.isSafeInteger(k) ||
  k < 1
) {
  throw new Error(
    "Set a positive CHAT_MODEL_BUDGET_USD and a positive integer CHAT_MODEL_K (default 3)"
  );
}
if (
  (process.env.CHAT_MODEL_KEY ?? "") === "" ||
  (process.env.CHAT_JUDGE_KEY ?? "") === ""
) {
  throw new Error(
    "Set CHAT_MODEL_KEY and CHAT_JUDGE_KEY for the independent Anthropic judge"
  );
}
const git = (...args: string[]) =>
  execFileSync("git", args, {
    cwd: import.meta.dirname,
    encoding: "utf-8",
  }).trim();
const timeout = 2 * 60 * 60 * 1000;

export default coreProject(
  {
    name: "@grasp-os/core:chat-quality",
    include: ["test/chat-quality-real-model.test.ts"],
    testTimeout: timeout,
    hookTimeout: timeout,
  },
  {
    bindings: {
      SPEND_MONTH: "2400-01",
      CHAT_MODEL_KEY: process.env.CHAT_MODEL_KEY,
      CHAT_JUDGE_KEY: process.env.CHAT_JUDGE_KEY,
      CHAT_QUALITY: {
        model: process.env.CHAT_MODEL ?? "mistral/mistral-large-latest",
        k,
        budgetUsd,
        holdout: process.env.CHAT_MODEL_HOLDOUT === "1",
        cases: (process.env.CHAT_MODEL_CASES ?? "")
          .split(",")
          .map((id) => id.trim())
          .filter(Boolean),
        sha: git("rev-parse", "HEAD"),
        dirty: git("status", "--porcelain") !== "",
      },
    },
  }
);
