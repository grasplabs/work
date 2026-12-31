import type { ModelAnswer } from "../models/models.ts";
import type { Took } from "./usage.ts";

/**
 * What a model call took, as the onboarding counts it: under the model that
 * answered, and the prompt's cached tokens apart from those read new, as
 * each has its own price.
 */
export const tookOf = (
  purpose: Took["purpose"],
  { model, usage }: Pick<ModelAnswer<unknown>, "model" | "usage">
): Took => ({
  purpose,
  model,
  tokensIn: usage.inputTokens - usage.cacheRead,
  tokensCached: usage.cacheRead,
  tokensOut: usage.outputTokens,
});
