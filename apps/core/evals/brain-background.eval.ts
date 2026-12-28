import { describe, expect, it } from "vite-plus/test";

import { mailDocuments } from "../test/fixtures/brain-extraction-eval/mail.ts";
import { extractionEvalSet } from "../test/fixtures/brain-extraction-eval/set.ts";
import { backgroundReport, compareBackground } from "./brain-background.ts";
import { comparison, live, printResult } from "./comparison-run.ts";

// The background comparison over the whole set and the synthetic mail, on
// request only: vite.brain-eval-background.config.ts says how to run it.
// brain-background.test.ts checks how it counts.

const set = {
  ...extractionEvalSet,
  documents: [...extractionEvalSet.documents, ...mailDocuments],
  probes: [],
};

const mode = live
  ? "LIVE"
  : "SCRIPTED: fixed answers, estimated usage, no provider calls";

describe("the Brain background model comparison", () => {
  it(`compares ${comparison.model} with ${comparison.candidate} on every case`, async () => {
    const result = await compareBackground({ ...comparison, set });
    printResult("BRAIN_BACKGROUND_RESULT", set.version, mode, result);
    console.log(backgroundReport(result, mode));
    expect([result.baseline.status, result.candidate.status]).toStrictEqual([
      "complete",
      "complete",
    ]);
    // Labelled answers lose nothing; what a model loses is the result.
    if (!live) {
      expect(result.losses).toStrictEqual({
        facts: [],
        memories: [],
        searches: [],
      });
    }
  });
});
