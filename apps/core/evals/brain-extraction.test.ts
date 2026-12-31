import { graspVocabulary } from "@grasp-os/shared/brain-code";
import { describe, expect, it } from "vite-plus/test";

// oxlint-disable-next-line no-restricted-imports -- extraction's own prompts, as above
import {
  checkInstructions,
  proposeInstructions as instructionsFor,
} from "../../../packages/brain/src/extraction.ts";
// oxlint-disable-next-line no-restricted-imports -- the version of extraction's own prompts, as its memories record them
import { promptVersionOf } from "../../../packages/brain/src/extractors.ts";
import { scoreExtraction } from "../test/fixtures/brain-extraction-eval/scoring.ts";
import type {
  DrawResult,
  ProbeResult,
} from "../test/fixtures/brain-extraction-eval/scoring.ts";
import {
  extractionEvalSet,
  setProblems,
} from "../test/fixtures/brain-extraction-eval/set.ts";
import { testModel } from "../test/model-provider.ts";
import {
  exportedExtractors,
  labelledExtractionReply,
  runExtractionEval,
} from "./brain-extraction.ts";

// The evaluation of extraction (GRA-1992) run whole through core, with a
// careful model of the test's own in place of a real one: its read call
// proposes exactly the labelled facts of the text it is shown, and its
// check supports every statement but the planted ones. So every number
// the evaluation prints must come out perfect, and any that doesn't is
// the harness or the store, not a model: the run's units, the plants
// reaching the checker, the reads of each team, the newer versions ending
// what they replace and the second sources contesting. The paid run with
// a real model is scripts/evals/brain-eval-extraction.ts.

/** A share of all: `count` of `count`. */
const all = (count: number) => ({ count, of: count });

describe("the evaluation of extraction", { timeout: 180_000 }, () => {
  it("scores a careful model perfectly, whole: two draws alike, every plant refused, every label drawn, every change applied and every disagreement contested; and the export names the model that answered", async () => {
    expect(setProblems(extractionEvalSet)).toStrictEqual([]);
    const draws: DrawResult[] = [];
    const probes: ProbeResult[] = [];

    await runExtractionEval({
      set: extractionEvalSet,
      model: testModel,
      respond: labelledExtractionReply,
      onDraw: (result) => {
        draws.push(result);
      },
      onProbe: (result) => {
        probes.push(result);
      },
    });
    const score = await scoreExtraction(extractionEvalSet, { draws, probes });
    // What the company's export says drew them: the prompts as they are,
    // and the model the gateway says answered, as core hands it on.
    const extractors = await exportedExtractors();

    const facts = extractionEvalSet.documents.flatMap(
      (document) => document.facts
    );
    const plants = extractionEvalSet.documents.flatMap(
      (document) => document.plants
    );
    expect({
      agreement: score.agreement,
      planted: score.planted,
      labelled: score.labelled,
      replaced: score.probes.replaced.count,
      notDrawnAgain: score.probes.notDrawnAgain.count,
      changeMissed: score.probes.changeMissed,
      notStanding: score.probes.notStanding.count,
      wronglyContested: score.probes.wronglyContested.count,
      contestMissed: score.probes.contestMissed,
      parked: score.parked,
      extractors,
    }).toStrictEqual({
      agreement: {
        documents: extractionEvalSet.documents.length,
        same: facts.length,
        valueDiffers: 0,
        onlyOne: 0,
      },
      planted: { count: 0, of: plants.length },
      labelled: {
        precision: all(facts.length),
        recall: all(facts.length),
        valueDiffers: 0,
        unfiled: 0,
      },
      replaced: 0,
      notDrawnAgain: 0,
      // The two changes: a renewal date and a team's lead.
      changeMissed: { count: 0, of: 2 },
      notStanding: 0,
      wronglyContested: 0,
      // The two disagreements, each a pair.
      contestMissed: { count: 0, of: 4 },
      parked: 0,
      extractors: [
        {
          read: {
            prompt: await promptVersionOf(instructionsFor(graspVocabulary)),
            model: testModel,
          },
          check: {
            prompt: await promptVersionOf(checkInstructions),
            model: testModel,
          },
        },
      ],
    });
  });
});
