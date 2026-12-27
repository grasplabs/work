import { comparisonProject } from "./vite.brain-eval-background.config.ts";

// vp run brain:eval:reader compares the eval default (or BRAIN_MODEL) as
// extraction's reader and checker with its provider's cheaper Automatic
// choice as the reader, checked by the same model, on raw synthetic
// documents (test/brain-reader-eval.ts). The same guards as the background
// comparison: scripted by default; only BRAIN_BACKGROUND_LIVE=1 with
// BRAIN_MODEL_KEY, a positive BRAIN_MODEL_BUDGET_USD for both arms and a
// clean commit sends requests. Set a hard cap on the key too: the last
// request can cross the budget.
export default comparisonProject(
  "@grasp-os/core:brain-eval-reader",
  "test/brain-reader-eval.test.ts"
);
