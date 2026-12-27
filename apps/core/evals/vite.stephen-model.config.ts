import { coreProject } from "../vite.config.ts";
import { budgetOf, checkoutOf } from "./guards.ts";

// Stephen's eval against a real model (GRA-720), and the mails Souls are
// tried on (test/fixtures/soul-cases.ts), on request only: it costs
// money, so no project the root runs has it; it runs by hand or weekly in
// CI (.github/workflows/stephen-eval.yml, stephen-weekly.yml). The model
// is `STEPHEN_MODEL`, as the gateway names it, such as
// `anthropic/claude-sonnet-5` or `mistral/mistral-large-latest` (the
// latter while unset), the one the run's organization chooses, reached
// through core's model gateway and connect, then from the test's
// isolate to the provider's own API with the real key `STEPHEN_MODEL_KEY`
// (test/brain-real-provider.ts): Anthropic's, Mistral's or OpenRouter's.
// Never commit the key; give it in the shell. The judge asks the same
// model. Run from the repository root, with the most it may spend, in US
// dollars:
//
//   STEPHEN_MODEL=anthropic/claude-sonnet-5 STEPHEN_MODEL_KEY=… STEPHEN_MODEL_BUDGET_USD=5 \
//     vp -C apps/core test -c evals/vite.stephen-model.config.ts
//
// `STEPHEN_MODEL_CASES` takes case IDs, comma-separated, to run only
// those (`R1,X2`), and no Soul's mail. No case starts once the run spent its budget, as core
// recorded it; the provider key's own spend limit is the hard cap. The report and every model exchange go to the
// output as JSON lines (`STEPHEN_MODEL_REPORT`, `STEPHEN_MODEL_EXCHANGES`);
// keep them outside the repository.

const budgetUsd = budgetOf("STEPHEN_MODEL_BUDGET_USD");

/** The model under test, as the gateway names it. */
const named = process.env.STEPHEN_MODEL;
// CI passes an unset setting as empty.
const model =
  named === undefined || named === "" ? "mistral/mistral-large-latest" : named;

/** The provider's real key: from the shell or CI's secret, never committed. */
const key = process.env.STEPHEN_MODEL_KEY ?? "";

/** Hours a run may take before Vitest stops it. */
const maxHours = 2;

// No meaning hit of the test model reaches it: its chats hold no `brain`
// grant, so none recalls core's Brain.
export default coreProject(
  {
    name: "@grasp-os/core:stephen-model",
    include: ["test/stephen-real-model.test.ts"],
    retry: 0,
    testTimeout: maxHours * 60 * 60 * 1000,
    hookTimeout: maxHours * 60 * 60 * 1000,
  },
  {
    bindings: {
      // The month `charged` sums (test/model-usage.ts): Souls spend in it too.
      SPEND_MONTH: "2400-01",
      ...(key === "" ? {} : { STEPHEN_MODEL_KEY: key }),
      STEPHEN_MODEL: {
        model,
        budgetUsd,
        cases: (process.env.STEPHEN_MODEL_CASES ?? "")
          .split(",")
          .map((id) => id.trim())
          .filter((id) => id !== ""),
        build: {
          ...checkoutOf({ untracked: false }),
          profile:
            "workerd (Vitest pool, RUNTIME_PROFILE=workerd), the provider's own API with a real key",
        },
      },
    },
  }
);
