import { describe, expect, it } from "vite-plus/test";

import { readerEvalSet } from "../test/fixtures/brain-extraction-eval/reader.ts";
import { compareReaders, readerReport } from "./brain-reader.ts";
import { comparison, live, printResult } from "./comparison-run.ts";

// The reader comparison over the whole set, on request only:
// vite.brain-eval-reader.config.ts says how to run it.
// brain-reader.test.ts checks how it counts.

const mode = live
  ? "LIVE"
  : "SCRIPTED: labelled answers, every call's usage estimated from its wire body and answer (no cache discount, no hidden reasoning), list prices, no provider calls, no latency or time to index; no claim about any reader";

describe("the Brain reader comparison", () => {
  it(`compares ${comparison.model} with ${comparison.candidate} as the reader of every document`, async () => {
    const result = await compareReaders({ ...comparison, set: readerEvalSet });
    printResult("BRAIN_READER_RESULT", readerEvalSet.version, mode, result);
    console.log(readerReport(result, mode));
    for (const arm of [result.baseline, result.candidate]) {
      expect(arm).toMatchObject({
        status: "complete",
        checker: comparison.model,
        billingUncertain: false,
      });
    }
    // Labelled answers differ nowhere; how a model's do is the result.
    if (!live) {
      expect(result.differences).toStrictEqual([]);
    }
  });
});
