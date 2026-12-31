import { z } from "zod";

import { realProvider } from "../test/brain-real-provider.ts";
import { testBinding } from "../test/test-env.ts";

// What a paired comparison on request runs with, from its config
// (vite.brain-eval-background.config.ts, vite.brain-eval-reader.config.ts):
// the two models, and with a budget the provider's own API and real key.

const { budgetUsd, sha, dirty, model, candidate } = z
  .object({
    model: z.string(),
    candidate: z.string(),
    sha: z.string(),
    dirty: z.boolean(),
    budgetUsd: z.number().positive().optional(),
  })
  .parse(testBinding("BRAIN_BACKGROUND"));

/** Whether the run pays a provider: without a budget its answers are scripted. */
export const live = budgetUsd !== undefined;

const paid = () => {
  const ask = realProvider(
    z.string().min(1).parse(testBinding("BRAIN_MODEL_KEY")),
    () => {
      // The gateway records each answer's usage.
    }
  );
  return {
    budgetUsd,
    send: async (request: Parameters<typeof ask>[0][number]) =>
      await ask([request]),
  };
};

/** The models a comparison takes and, live, its budget and provider. */
export const comparison = { model, candidate, ...(live && paid()) };

/** Prints `result` of `set` as a JSON line under `marker`. */
export const printResult = (
  marker: string,
  set: string,
  mode: string,
  result: object
): void => {
  console.log(
    `${marker} ${JSON.stringify({ sha, dirty, budgetUsd, set, mode, ...result })}`
  );
};
