import { everythingCapOf } from "../test/fixtures/brain-eval/everything.ts";
import { coreProject } from "../vite.config.ts";
import { budgetOf, keyOf } from "./guards.ts";

// The Brain evaluation against a real model (GRA-1813), on request only:
// it costs money, so it is in no project the root runs, and CI never runs
// it. Run it with `vp run brain:eval:model` (scripts/evals/brain-eval-model.ts),
// which says first what it would do and cost, and runs this project only
// with a key and a budget. The model is `BRAIN_MODEL`, as the gateway
// names it, the one the run's organization chooses, reached through core's
// model gateway and connect, then from the test's isolate to the
// provider's own API with the real key `BRAIN_MODEL_KEY`
// (test/brain-real-provider.ts). Never commit the key; give it in the
// shell. `BRAIN_MODEL_BUDGET_USD` is the most it may spend: required, as
// is the key, before anything starts.

const budgetUsd = budgetOf("BRAIN_MODEL_BUDGET_USD");
const key = keyOf("BRAIN_MODEL_KEY");

/** The model under test, as the gateway names it. */
const named = process.env.BRAIN_MODEL;
const model =
  named === undefined || named === "" ? "mistral/mistral-large-latest" : named;

/** Tokens "everything" is cut at below the model's window; null for the window. */
const everythingTokens = everythingCapOf(
  process.env.BRAIN_EVAL_EVERYTHING_TOKENS
);

/** Hours a run may take before Vitest stops it. */
const maxHours = 4;

// No meaning hit of the test model reaches it: its pack arm recalls through
// core without the embedder (test/question-embedder.ts), by words and exact
// parts as defined.
export default coreProject(
  {
    name: "@grasp-os/core:brain-eval-model",
    include: ["evals/brain-model.eval.ts"],
    fileParallelism: false,
    testTimeout: maxHours * 60 * 60 * 1000,
    hookTimeout: maxHours * 60 * 60 * 1000,
  },
  {
    bindings: {
      // The month `charged` sums (test/model-usage.ts).
      SPEND_MONTH: "2400-01",
      BRAIN_MODEL_KEY: key,
      BRAIN_EVAL_MODEL_RUN: {
        model,
        budgetUsd,
        everythingTokens,
      },
    },
  }
);
