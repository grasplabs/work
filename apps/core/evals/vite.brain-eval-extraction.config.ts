import { coreProject } from "../vite.config.ts";
import { budgetOf, keyOf } from "./guards.ts";

// The evaluation of extraction against a real model (GRA-1992), on
// request only: it costs money, so it is in no project the root runs, and
// CI never runs it. Run it with `vp run brain:eval:extraction`
// (scripts/evals/brain-eval-extraction.ts), which says first what it would send
// and about what it costs, and runs this project only with a key and a
// budget. The model is `BRAIN_MODEL`, as the gateway names it, the one the
// run's organization chooses, reached through core's model gateway and
// connect, then from the test's isolate to the provider's own API with the
// real key `BRAIN_MODEL_KEY` (test/brain-real-provider.ts). Never commit
// the key; give it in the shell. `BRAIN_MODEL_BUDGET_USD` is the most it
// may spend: required, as is the key, before anything starts.

const budgetUsd = budgetOf("BRAIN_MODEL_BUDGET_USD");
const key = keyOf("BRAIN_MODEL_KEY");

/** The model under test, as the gateway names it. */
const model = process.env.BRAIN_MODEL ?? "";
if (model === "") {
  throw new Error("A real-model run needs BRAIN_MODEL, as <provider>/<model>");
}

/** Hours a run may take before Vitest stops it. */
const maxHours = 2;

export default coreProject(
  {
    name: "@grasp-os/core:brain-eval-extraction",
    include: ["evals/brain-extraction.eval.ts"],
    fileParallelism: false,
    testTimeout: maxHours * 60 * 60 * 1000,
    hookTimeout: maxHours * 60 * 60 * 1000,
  },
  {
    bindings: {
      // The month `charged` sums (test/model-usage.ts).
      SPEND_MONTH: "2400-01",
      BRAIN_MODEL_KEY: key,
      BRAIN_EVAL_EXTRACTION_RUN: { model, budgetUsd },
    },
  }
);
