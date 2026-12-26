import { execFileSync } from "node:child_process";

import { parseModelRef, smallModelFor } from "./src/models/catalog.ts";
import { realProviderTakes, unreachableModel } from "./test/real-providers.ts";
import { coreProject } from "./vite.config.ts";

// vp run brain:eval:background compares the eval default (or BRAIN_MODEL)
// and its provider's Automatic choice on identical synthetic examples.
// Both must be priced, with a cheaper choice from the same maker.
// Live pairs are Mistral, Anthropic and OpenRouter's OpenAI models.
// Direct OpenAI is scripted only. The gateway clamps extraction's low
// and chat's default medium to supported levels (both high on Mistral
// Small Latest). The comparison keeps each call’s production effort.
// Scripted by default, even with other eval credentials in the shell.
// Only BRAIN_BACKGROUND_LIVE=1 with BRAIN_MODEL_KEY and a shared
// BRAIN_MODEL_BUDGET_USD sends requests. Set a hard cap on the key too:
// the last request can cross the budget.
const live = process.env.BRAIN_BACKGROUND_LIVE === "1";
const model = process.env.BRAIN_MODEL ?? "mistral/mistral-large-latest";
const candidate = smallModelFor(model);
for (const name of [model, candidate]) {
  const ref = parseModelRef(name);
  if (live && !realProviderTakes(name)) {
    throw new Error(unreachableModel(name));
  }
  if (
    ref === undefined ||
    !(ref.catalog.cost.input > 0 && ref.catalog.cost.output > 0)
  ) {
    throw new Error(`The gateway needs a priced model, got ${name}`);
  }
}
if (model === candidate) {
  throw new Error(`Automatic has no cheaper alternative to ${model}`);
}
const git = (...args: string[]) =>
  execFileSync("git", args, {
    cwd: import.meta.dirname,
    encoding: "utf-8",
  }).trim();
const budgetUsd = Number(process.env.BRAIN_MODEL_BUDGET_USD);
const key = process.env.BRAIN_MODEL_KEY ?? "";
const dirty = git("status", "--porcelain") !== "";
if (
  live &&
  (key === "" || !Number.isFinite(budgetUsd) || budgetUsd <= 0 || dirty)
) {
  throw new Error(
    "A live run needs a clean commit, BRAIN_MODEL_KEY and a positive finite BRAIN_MODEL_BUDGET_USD"
  );
}

/**
 * A paired comparison's project, under these guards: the background
 * checkers here, the readers in vite.brain-eval-reader.config.ts.
 */
export const comparisonProject = (name: string, include: string) =>
  coreProject(
    {
      name,
      include: [include],
      testTimeout: 2 * 60 * 60 * 1000,
      retry: 0,
    },
    {
      bindings: {
        BRAIN_BACKGROUND: {
          model,
          candidate,
          sha: git("rev-parse", "HEAD"),
          dirty,
          ...(live ? { budgetUsd } : {}),
        },
        ...(live ? { BRAIN_MODEL_KEY: key } : {}),
      },
    }
  );

export default comparisonProject(
  "@grasp-os/core:brain-eval-background",
  "test/brain-background-eval.test.ts"
);
