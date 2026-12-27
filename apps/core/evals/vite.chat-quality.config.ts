import { coreProject } from "../vite.config.ts";
import { budgetOf, checkoutOf, keyOf } from "./guards.ts";

// Real provider keys stay in the test isolate. The judge is Anthropic's,
// with a key of its own.
const budgetUsd = budgetOf("CHAT_MODEL_BUDGET_USD");
const modelKey = keyOf("CHAT_MODEL_KEY");
const judgeKey = keyOf("CHAT_JUDGE_KEY");
const k = Number(process.env.CHAT_MODEL_K ?? 3);
if (!Number.isSafeInteger(k) || k < 1) {
  throw new Error("CHAT_MODEL_K takes a positive whole number (default 3)");
}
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
      CHAT_MODEL_KEY: modelKey,
      CHAT_JUDGE_KEY: judgeKey,
      CHAT_QUALITY: {
        model: process.env.CHAT_MODEL ?? "mistral/mistral-large-latest",
        k,
        budgetUsd,
        holdout: process.env.CHAT_MODEL_HOLDOUT === "1",
        cases: (process.env.CHAT_MODEL_CASES ?? "")
          .split(",")
          .map((id) => id.trim())
          .filter(Boolean),
        ...checkoutOf({ untracked: true }),
      },
    },
  }
);
