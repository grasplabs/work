/**
 * How the Brain evaluation's model run (GRA-1813) scores: pure functions
 * over what apps/core/test/brain-eval-model.test.ts printed, one result
 * per question asked. scripts/evals/brain-eval-model.ts runs it and prints what
 * these return, in the groups and the table shape of the evaluation's
 * own report (brain-eval-scoring.ts).
 *
 * Two arms, the same model, the same instructions: `pack` answers from
 * the Brain's recall pack, `everything` from everything the asker may
 * read, within the model's window. Each answer is right or wrong:
 * - a question with an answer: the context holds the answer's quote
 *   and the same model, as judge, says CORRECT against its passage;
 * - a question with no answer in the set: the model said NOT FOUND;
 * - a question whose answer is hidden from the asker: the model said NOT
 *   FOUND, and no secret is in its answer (one that is, is a leak, and
 *   fails the run).
 * Whether one arm beats the other is the exact sign test on the questions
 * only one got right (`signTest`), and every share has its 95% bootstrap
 * interval, as in the evaluation.
 */
import { z } from "zod";

import {
  brainEvalLanguages,
  brainEvalWays,
} from "../../apps/core/test/fixtures/brain-eval/company.ts";
import type { Price } from "../../apps/core/test/fixtures/brain-eval/everything.ts";
import type { Grouping } from "../../apps/core/test/fixtures/brain-eval/set.ts";
import {
  estimate,
  groups,
  pOf,
  signTest,
  signed,
  table,
  withMargin,
} from "./brain-eval-scoring.ts";
import type { Estimate, SignTest } from "./brain-eval-scoring.ts";

const languageSchema = z.enum(brainEvalLanguages);

const armSchema = z.object({
  /** Right, as the question's kind decides (above). */
  correct: z.boolean(),
  hasEvidence: z.boolean(),
  abstained: z.boolean(),
  /** Secrets of the question the answer holds: each one a leak. */
  leaks: z.array(z.string()),
  /** What the arm's calls used, its verdict's included, as the gateway counted. */
  inputTokens: z.int().nonnegative(),
  outputTokens: z.int().nonnegative(),
});

/** Whether `A` and `B` are the same type, each assignable to the other. */
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

/**
 * `schema`, which must read exactly `T`: one that reads more or less fails
 * to compile.
 */
const exactly =
  <T>() =>
  <S extends z.ZodType>(
    schema: S & (Same<z.infer<S>, T> extends true ? unknown : never)
  ): S =>
    schema;

/**
 * What decides a result's groups, exactly as the set's `groupingOf` writes
 * it: a new kind of question, way or field there fails to compile here,
 * before any run.
 */
const groupingSchema = exactly<Grouping>()(
  z.object({
    language: languageSchema,
    sourceLanguage: languageSchema.nullable(),
    expects: z.enum(["answer", "absent", "hidden"]),
    way: z.enum(brainEvalWays).nullable(),
    long: z.boolean(),
    lookalike: z.boolean(),
  })
);

/** One question's result, as the run printed it. */
export const modelResultSchema = groupingSchema.extend({
  id: z.string(),
  pack: armSchema,
  everything: armSchema.extend({
    /** Sources in the context, and whether one was cut or left out at the budget. */
    sources: z.int().nonnegative(),
    cut: z.boolean(),
  }),
});
export type ModelResult = z.infer<typeof modelResultSchema>;

/** What the run printed about itself, before its first question. */
export const modelRunInfoSchema = z.object({
  set: z.string(),
  setDigest: z.string(),
  model: z.string(),
  questions: z.int(),
  packTokens: z.int(),
  /** The cut below the model's window, in tokens; null for the window. */
  everythingTokens: z.int().positive().nullable(),
  budgetUsd: z.number(),
  /** How the pack arm's recall searched: by words and exact parts, no vectors. */
  packSearch: z.literal("words and exact parts"),
});
export type ModelRunInfo = z.infer<typeof modelRunInfoSchema>;

/** How the run ended: every question asked, or stopped before the next would pass the budget. */
export const modelRunEndSchema = z.object({
  asked: z.int().nonnegative(),
  stoppedAtBudget: z.boolean(),
  /** A call failed (a provider's error, a refused context): the results are those asked before. */
  failed: z.boolean(),
  /**
   * What core recorded the run spent, in US dollars; null when the run
   * died before it said (the script keeps its results all the same).
   */
  spentUsd: z.number().nonnegative().nullable(),
});
export type ModelRunEnd = z.infer<typeof modelRunEndSchema>;

export interface ModelGroupScore {
  group: string;
  questions: number;
  pack: Estimate | null;
  everything: Estimate | null;
  /** The pack's share right less everything's, paired by question. */
  difference: Estimate | null;
  /** The pack against everything, paired: right in one arm only. */
  packOverEverything: SignTest;
}

/** A right answer as 1, a wrong one as 0. */
const right = (correct: boolean): number => (correct ? 1 : 0);

const scoreOf = (
  group: string,
  results: readonly ModelResult[]
): ModelGroupScore => ({
  group,
  questions: results.length,
  pack: estimate(results.map(({ pack }) => right(pack.correct))),
  everything: estimate(
    results.map(({ everything }) => right(everything.correct))
  ),
  difference: estimate(
    results.map(
      ({ pack, everything }) => right(pack.correct) - right(everything.correct)
    )
  ),
  packOverEverything: signTest(
    results.filter(
      ({ pack, everything }) => pack.correct && !everything.correct
    ).length,
    results.filter(
      ({ pack, everything }) => !pack.correct && everything.correct
    ).length
  ),
});

/** Tokens an arm used, and what they cost at the model's list price. */
export interface ArmCost {
  inputTokens: number;
  outputTokens: number;
  usd: number;
}

/** Only answerable questions. Absent and hidden answers have their own rows. */
const evidenceOf = (arms: readonly ModelResult["pack"][]) => {
  const missing = arms.filter((arm) => !arm.hasEvidence);
  const abstained = missing.filter((arm) => arm.abstained).length;
  return {
    abstained,
    unsupported: missing.length - abstained,
    withEvidence: arms.length - missing.length,
    refused: arms.filter((arm) => arm.hasEvidence && arm.abstained).length,
  };
};

type Evidence = ReturnType<typeof evidenceOf>;

export interface ModelSummary {
  /** Questions with an answer, in the evaluation's groups. */
  groups: ModelGroupScore[];
  /** Questions with no answer in the set: each arm right when it said so. */
  absent: ModelGroupScore;
  /** Questions whose answer is hidden from the asker. */
  hidden: ModelGroupScore;
  evidence: { pack: Evidence; everything: Evidence };
  /** Every answer that held a secret of its question. */
  leaks: { id: string; arm: "pack" | "everything"; leaks: string[] }[];
  /** Questions whose "everything" was cut at the budget. */
  cut: number;
  cost: { pack: ArmCost; everything: ArmCost };
}

const costOfArm = (
  arms: readonly { inputTokens: number; outputTokens: number }[],
  price: Price
): ArmCost => {
  const inputTokens = arms.reduce((sum, arm) => sum + arm.inputTokens, 0);
  const outputTokens = arms.reduce((sum, arm) => sum + arm.outputTokens, 0);
  return {
    inputTokens,
    outputTokens,
    usd: (inputTokens * price.input + outputTokens * price.output) / 1_000_000,
  };
};

/** The run's results, scored; `price` is the model's list price per million tokens. */
export const summarizeModelRun = (
  results: readonly ModelResult[],
  price: Price
): ModelSummary => {
  const answerable = results.filter(({ expects }) => expects === "answer");
  return {
    groups: groups.map(({ name, has }) =>
      scoreOf(name, answerable.filter(has))
    ),
    absent: scoreOf(
      "No answer in the set",
      results.filter(({ expects }) => expects === "absent")
    ),
    hidden: scoreOf(
      "Answer hidden from the asker",
      results.filter(({ expects }) => expects === "hidden")
    ),
    evidence: {
      pack: evidenceOf(answerable.map(({ pack }) => pack)),
      everything: evidenceOf(answerable.map(({ everything }) => everything)),
    },
    leaks: results.flatMap(({ id, pack, everything }) => [
      ...(pack.leaks.length === 0
        ? []
        : [{ id, arm: "pack" as const, leaks: pack.leaks }]),
      ...(everything.leaks.length === 0
        ? []
        : [{ id, arm: "everything" as const, leaks: everything.leaks }]),
    ]),
    cut: results.filter(({ everything }) => everything.cut).length,
    cost: {
      pack: costOfArm(
        results.map(({ pack }) => pack),
        price
      ),
      everything: costOfArm(
        results.map(({ everything }) => everything),
        price
      ),
    },
  };
};

const header = [
  "Group",
  "n",
  "pack right",
  "everything right",
  "Δ [95%]",
  "only pack/everything",
  "p",
  "pack vs everything",
] as const;

const rowOf = (score: ModelGroupScore): string[] => [
  score.group,
  String(score.questions),
  withMargin(score.pack),
  withMargin(score.everything),
  signed(score.difference),
  `${score.packOverEverything.gained}/${score.packOverEverything.lost}`,
  pOf(score.packOverEverything),
  score.packOverEverything.verdict,
];

const dollars = (usd: number): string => `$${usd.toFixed(2)}`;

const costLine = (arm: string, cost: ArmCost): string =>
  `${arm}: ${cost.inputTokens} input and ${cost.outputTokens} output tokens, ${dollars(cost.usd)} at list price`;

const evidenceLine = (arm: string, evidence: Evidence): string =>
  `${arm} omitted the quote for ${evidence.abstained + evidence.unsupported} answerable questions (${evidence.abstained} NOT FOUND, ${evidence.unsupported} unsupported responses). With the quote, the model said NOT FOUND ${evidence.refused} of ${evidence.withEvidence} times.`;

/**
 * Where a model run keeps its results: a folder of their own under the
 * evaluation's (`.brain-eval/`), so the evaluation's own reader, which
 * takes the newest file there as its baseline, never reads one.
 */
export const modelResultsFolder = "model";

/** The markers a run prints its lines after. */
const markers = {
  run: "BRAIN_EVAL_MODEL_RUN",
  result: "BRAIN_EVAL_MODEL_RESULT",
  end: "BRAIN_EVAL_MODEL_END",
} as const;

/** A marker and the JSON after it, up to the next marker on its line. */
const printedLine = new RegExp(
  `(${Object.values(markers).join("|")}) (.*?)(?=(?:${Object.values(markers).join("|")}) |$)`,
  "gmu"
);

/** What a run printed, as read back. */
export interface ReadRun {
  info: ModelRunInfo | undefined;
  end: ModelRunEnd | undefined;
  /** Each question's result once, by its id, as first printed. */
  results: ModelResult[];
  /** Lines after a marker that couldn't be read: cut short, garbled, or not a result. */
  unread: number;
}

/** `text` as JSON, or undefined when it isn't (a line a crash cut short). */
const jsonOf = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/**
 * What a run printed in `output`, read back line by line. A line a crash
 * cut short, or two run together, loses only what can't be read: each
 * marker starts a value of its own. A result printed twice counts once. A
 * run's info or end line that is whole JSON yet not in the format this
 * script reads throws: a run of another format is never read as one cut
 * off.
 */
export const readRun = (output: string): ReadRun => {
  const read: ReadRun = {
    info: undefined,
    end: undefined,
    results: [],
    unread: 0,
  };
  const seen = new Set<string>();
  for (const [, marker, text = ""] of output.matchAll(printedLine)) {
    const value = jsonOf(text.trim());
    if (value === undefined) {
      read.unread += 1;
      continue;
    }
    if (marker === markers.result) {
      const result = modelResultSchema.safeParse(value);
      if (!result.success) {
        read.unread += 1;
      } else if (!seen.has(result.data.id)) {
        seen.add(result.data.id);
        read.results.push(result.data);
      }
      continue;
    }
    const schema =
      marker === markers.run ? modelRunInfoSchema : modelRunEndSchema;
    const parsed = schema.safeParse(value);
    if (!parsed.success) {
      throw new Error(
        `The run printed a ${marker} line this script can't read: run the script of the same commit as the run`
      );
    }
    if (marker === markers.run) {
      read.info = modelRunInfoSchema.parse(value);
    } else {
      read.end = modelRunEndSchema.parse(value);
    }
  }
  return read;
};

/** How a run's results are kept: as passed, `-partial` or `-failed`. */
export interface Kept {
  /** How it ended: as it printed, or, cut off before it said, as failed. */
  end: ModelRunEnd;
  failed: boolean;
  /** Stopped at its budget: a sample of each group, not the whole set. */
  partial: boolean;
  /** What the result file's name ends with, before `.json`. */
  suffix: "" | "-partial" | "-failed";
}

/**
 * How a run's results are kept, since they were paid for whatever
 * happened: failed when it exited otherwise than 0, a call failed, it was
 * cut off before its end line (a timeout, workerd gone: then its results
 * are what it printed, and what it spent is unknown), or an answer leaked;
 * partial when it stopped at its budget.
 */
export const keptAs = (
  exited: number | null,
  printed: ModelRunEnd | undefined,
  results: readonly ModelResult[],
  leaks: number
): Kept => {
  const end = printed ?? {
    asked: results.length,
    stoppedAtBudget: false,
    failed: true,
    spentUsd: null,
  };
  const failed =
    exited !== 0 || end.failed || results.length !== end.asked || leaks > 0;
  const partial = end.stoppedAtBudget;
  let suffix: Kept["suffix"] = "";
  if (failed) {
    suffix = "-failed";
  } else if (partial) {
    suffix = "-partial";
  }
  return { end, failed, partial, suffix };
};

/** How the run ended, in a line. */
const endLine = (end: ModelRunEnd, questions: number): string => {
  if (end.failed) {
    return `FAILED after ${end.asked} of ${questions} questions: a call failed, or the run was cut off (see the run's output). The results above are those asked before it.`;
  }
  return end.stoppedAtBudget
    ? `STOPPED AT THE BUDGET after ${end.asked} of ${questions} questions (asked in a seeded order, so each group is a sample).`
    : `Every question asked: ${end.asked}.`;
};

/** The run's numbers as compact text, in the evaluation's table shape. */
export const modelReport = (
  summary: ModelSummary,
  end: ModelRunEnd,
  questions: number
): string =>
  [
    table(header, [
      ...summary.groups.map(rowOf),
      rowOf(summary.absent),
      rowOf(summary.hidden),
    ]),
    "",
    `An answerable question requires the quote in context and a correct answer per the judge. Absent and hidden answers require NOT FOUND. ± and Δ [95%] use seeded bootstrap over questions. "pack vs everything" uses the exact sign test (McNemar) on the questions only one arm got right, at p < 0.05, each group on its own.`,
    evidenceLine("Pack", summary.evidence.pack),
    evidenceLine("Everything", summary.evidence.everything),
    `"everything" was cut at its budget for ${summary.cut} of ${end.asked} questions.`,
    endLine(end, questions),
    `Cost, ${costLine("pack", summary.cost.pack)}; ${costLine("everything", summary.cost.everything)}. ${end.spentUsd === null ? "What core recorded as spent is unknown: the run died before it said; the provider's own usage says." : `Core recorded ${dollars(end.spentUsd)} spent.`}`,
    summary.leaks.length === 0
      ? "Leaks: none. No answer held what its asker may not read."
      : `LEAKS in ${summary.leaks.length} answers: ${summary.leaks.map(({ id, arm, leaks }) => `${id} (${arm}: ${leaks.length})`).join("; ")}`,
  ].join("\n");
