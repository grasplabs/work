/**
 * How the Brain evaluation (GRA-1726) scores a run: pure functions over
 * what apps/core/test/brain-eval.test.ts printed, one result per question.
 * scripts/brain-eval.ts runs it and prints and keeps what these return.
 *
 * Retrieval only, no model: is the passage that answers the question (a
 * chunk of its source holding the quote) among the first
 * {@link resultBudget} results (recall at that budget: each question has
 * one such passage, so it is whether it was found), and where (the
 * reciprocal of its rank within that budget, MRR). For questions over long documents, cut
 * into several passages, also how often the right source was returned but
 * not the passage that answers.
 *
 * Two kinds of uncertainty, each where it fits:
 * - Recall is 0 or 1 per question, so whether one arm or run beats another
 *   is the exact sign test on the questions where they differ (McNemar's
 *   exact test, {@link signTest}): `better` or `worse` only at p < 0.05.
 * - The size of a difference, and MRR, which isn't 0 or 1, get a 95%
 *   interval by a seeded bootstrap over questions, for display.
 */
import { readdirSync } from "node:fs";

import { z } from "zod";

import {
  brainEvalLanguages,
  brainEvalWays,
} from "../apps/core/test/fixtures/brain-eval/company.ts";

/**
 * The evaluation's command-line arguments, as `parseArgs` reads them:
 * without the one leading `--` that `vp run brain:eval -- --out <dir>`
 * passes on, which would otherwise make every option after it positional.
 */
export const evalArgs = (args: readonly string[]): string[] =>
  args[0] === "--" ? args.slice(1) : [...args];

/**
 * The newest earlier run of the evaluation in `dir`, by name (a run's
 * name starts with its time): files at its top alone, so a model run's,
 * kept in a folder of their own (brain-eval-model-scoring.ts
 * `modelResultsFolder`), is never read as one.
 */
export const lastRunIn = (dir: string): string | undefined =>
  readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
    .map(({ name }) => name)
    .toSorted()
    .at(-1);

/** How many results a reader is counted as looking at. */
export const resultBudget = 5;

/** The level at which a difference is called `better` or `worse`. */
export const significance = 0.05;

/** Bootstrap resamples for every interval. */
const resamples = 2000;

/** The latency targets, from the design: half within 0.4 s, 95% within 1 s. */
export const latencyTargetsMs = { p50: 400, p95: 1000 } as const;

const languageSchema = z.enum(brainEvalLanguages);

const rankSchema = z.int().positive().nullable();

const rankedSchema = z.object({
  rank: rankSchema,
  sourceRank: rankSchema.default(null),
  returned: z.int().nonnegative(),
});

const packSchema = rankedSchema.extend({
  packTokens: z.int().nonnegative(),
  leaks: z.array(z.string()),
});

/**
 * One question's result, as the run printed it. `long`, `lookalike` and
 * `sourceRank` came with long documents: a run written before them lacks
 * them and still parses, as over sources of one passage with no source
 * rank, since an earlier run is only read for the Brain's rank per
 * question.
 */
export const questionResultSchema = z.object({
  id: z.string(),
  digest: z.string(),
  language: languageSchema,
  sourceLanguage: languageSchema.nullable(),
  expects: z.enum(["answer", "absent", "hidden"]),
  way: z.enum(brainEvalWays).nullable(),
  /** The question's source is a long document, cut into several passages. */
  long: z.boolean().default(false),
  /** The answer names a look-alike passage of the same document. */
  lookalike: z.boolean().default(false),
  /** Earlier runs measured the full pack's rank and latency alone. */
  brain: packSchema.partial({ packTokens: true }).extend({
    ms: z.number().nonnegative(),
  }),
  explicit: packSchema.optional(),
  chat: packSchema
    .extend({
      ms: z.number().nonnegative().optional(),
      thin: z.boolean().optional(),
      budgetLeft: z.int().nonnegative().optional(),
    })
    .optional(),
  grep: rankedSchema,
});
export type QuestionResult = z.infer<typeof questionResultSchema>;

/**
 * What the run printed about itself. `passagesDigest` (how the Brain's
 * chunker cut the set) came with long documents: a run written before it
 * lacks it and still parses.
 */
export const runInfoSchema = z.object({
  set: z.string(),
  setDigest: z.string(),
  passagesDigest: z.string().optional(),
  sources: z.int(),
  longDocuments: z.int().optional(),
  passages: z.int().optional(),
  questions: z.int(),
  recallLimit: z.int(),
  /** The model and build recall searched by meaning with; null for none. */
  vectors: z.string().nullable().optional(),
  fullBudget: z.int().positive().optional(),
  chatBudget: z.int().positive().optional(),
  vectorSearches: z.int().nonnegative().optional(),
  embeddingFailures: z.int().nonnegative().optional(),
});
export type RunInfo = z.infer<typeof runInfoSchema>;

/** A mean and its 95% interval. */
export interface Estimate {
  mean: number;
  low: number;
  high: number;
}

/** The Park–Miller generator's modulus and multiplier. */
const modulus = 2_147_483_647;
const multiplier = 48_271;

/**
 * A seeded generator in [0, 1) (Park–Miller), so the same results give
 * the same intervals in every run.
 */
const seeded = (seed: number): (() => number) => {
  let state = (seed % (modulus - 1)) + 1;
  return () => {
    state = (state * multiplier) % modulus;
    return (state - 1) / (modulus - 1);
  };
};

const meanOf = (values: readonly number[]): number =>
  values.reduce((total, value) => total + value, 0) / values.length;

/** The `p`th percentile (0–100) of sorted `values`, nearest rank. */
const percentileOf = (sorted: readonly number[], p: number): number =>
  sorted[
    Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)
  ] ?? 0;

/**
 * The mean of `values` and its 95% percentile-bootstrap interval over
 * them; `null` when there are none.
 */
export const estimate = (
  values: readonly number[],
  seed = 1726
): Estimate | null => {
  if (values.length === 0) {
    return null;
  }
  const random = seeded(seed);
  const means = Array.from({ length: resamples }, () =>
    meanOf(values.map(() => values[Math.floor(random() * values.length)] ?? 0))
  ).toSorted((a, b) => a - b);
  return {
    mean: meanOf(values),
    low: percentileOf(means, 2.5),
    high: percentileOf(means, 97.5),
  };
};

export type Verdict = "better" | "worse" | "same";

/**
 * Paired 0/1 outcomes compared: how many questions only the first side
 * found (`gained`), how many only the second (`lost`), the exact two-sided
 * sign test's p over those (McNemar's exact test; questions both or
 * neither found say nothing), and the verdict at {@link significance}.
 */
export interface SignTest {
  gained: number;
  lost: number;
  p: number;
  verdict: Verdict;
}

/** McNemar's exact test: `gained` against `lost`, each equally likely. */
export const signTest = (gained: number, lost: number): SignTest => {
  const changed = gained + lost;
  let tail = 0;
  let term = 0.5 ** changed;
  for (let k = 0; k <= Math.min(gained, lost); k += 1) {
    tail += term;
    term = (term * (changed - k)) / (k + 1);
  }
  const p = Math.min(1, 2 * tail);
  let verdict: Verdict = "same";
  if (p < significance) {
    verdict = gained > lost ? "better" : "worse";
  }
  return { gained, lost, p, verdict };
};

const found = (rank: number | null): boolean =>
  rank !== null && rank <= resultBudget;

const reciprocal = (rank: number | null): number =>
  rank !== null && found(rank) ? 1 / rank : 0;

/** `first` against `second`, paired: found by one and not the other. */
const signTestOf = (pairs: readonly (readonly [boolean, boolean])[]) =>
  signTest(
    pairs.filter(([first, second]) => first && !second).length,
    pairs.filter(([first, second]) => !first && second).length
  );

export interface ArmScore {
  recall: Estimate | null;
  mrr: Estimate | null;
  /**
   * How often a passage of the right source was among the first
   * {@link resultBudget} results but the one that answers wasn't.
   */
  sourceNotPassage: Estimate | null;
}

export interface GroupScore {
  group: string;
  /** Whether the group holds questions over long documents. */
  long: boolean;
  questions: number;
  brain: ArmScore;
  grep: ArmScore;
  /** The Brain's recall against grep's, paired by question. */
  brainOverGrep: SignTest;
  /** The size of that difference, for display. */
  recallDifference: Estimate | null;
  /** The Brain's MRR less grep's, paired by question (bootstrap). */
  mrrDifference: Estimate | null;
}

const recallOf = (rank: number | null) => (found(rank) ? 1 : 0);

const scoreGroup = (
  group: string,
  long: boolean,
  results: readonly QuestionResult[]
): GroupScore => {
  const sourceNotPassageOf = ({
    rank,
    sourceRank,
  }: QuestionResult["brain" | "grep"]) =>
    found(sourceRank) && !found(rank) ? 1 : 0;
  return {
    group,
    long,
    questions: results.length,
    brain: {
      recall: estimate(results.map(({ brain }) => recallOf(brain.rank))),
      mrr: estimate(results.map(({ brain }) => reciprocal(brain.rank))),
      sourceNotPassage: estimate(
        results.map(({ brain }) => sourceNotPassageOf(brain))
      ),
    },
    grep: {
      recall: estimate(results.map(({ grep }) => recallOf(grep.rank))),
      mrr: estimate(results.map(({ grep }) => reciprocal(grep.rank))),
      sourceNotPassage: estimate(
        results.map(({ grep }) => sourceNotPassageOf(grep))
      ),
    },
    brainOverGrep: signTestOf(
      results.map(({ brain, grep }) => [found(brain.rank), found(grep.rank)])
    ),
    recallDifference: estimate(
      results.map(
        ({ brain, grep }) => recallOf(brain.rank) - recallOf(grep.rank)
      )
    ),
    mrrDifference: estimate(
      results.map(
        ({ brain, grep }) => reciprocal(brain.rank) - reciprocal(grep.rank)
      )
    ),
  };
};

const languageNames = {
  en: "English",
  nl: "Dutch (written in Dutch)",
  de: "German",
  fr: "French",
  es: "Spanish",
} as const;

/** What a question's groups are decided by: any result that says it can be grouped. */
export type Grouped = Pick<
  QuestionResult,
  "language" | "sourceLanguage" | "way" | "long" | "lookalike"
>;

const sameLanguage = (result: Grouped): boolean =>
  result.language === result.sourceLanguage;

const shortSource = (result: Grouped): boolean => !result.long;

/**
 * The groups a run is reported in, each a filter over answerable
 * questions, and whether it holds questions over long documents (`long`).
 * Over sources of one passage: all of them; asked in the language of their
 * source, pooled and per language; across languages; and each way of
 * finding a source, in the same language only, so a way's group measures
 * that way alone. Over long documents, apart: every question over one, in
 * any language and any way, and those whose answer has a look-alike. The
 * ways and languages were measured on sources of one passage, and mixing
 * in passages of long documents, where the right source is no longer
 * enough, would blur what each of them measures.
 */
export const groups: readonly {
  name: string;
  long: boolean;
  has: (result: Grouped) => boolean;
}[] = [
  { name: "All answerable", long: false, has: shortSource },
  {
    name: "Same language",
    long: false,
    has: (result: Grouped) => shortSource(result) && sameLanguage(result),
  },
  ...brainEvalLanguages.map((language) => ({
    name: languageNames[language],
    long: false,
    has: (result: Grouped) =>
      shortSource(result) &&
      sameLanguage(result) &&
      result.language === language,
  })),
  {
    name: "Across languages",
    long: false,
    has: (result: Grouped) => shortSource(result) && !sameLanguage(result),
  },
  ...brainEvalWays.map((way) => ({
    name: `Way: ${way}`,
    long: false,
    has: (result: Grouped) =>
      shortSource(result) && sameLanguage(result) && result.way === way,
  })),
  {
    name: "Long documents",
    long: true,
    has: (result: Grouped) => result.long,
  },
  {
    name: "Long documents: look-alike",
    long: true,
    has: (result: Grouped) => result.long && result.lookalike,
  },
];

export interface Latency {
  recalls: number;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
  withinP50TargetShare: number;
  withinP95TargetShare: number;
}

const latencyFrom = (times: readonly number[]): Latency | null => {
  const sorted = times.toSorted((a, b) => a - b);
  if (sorted.length === 0) {
    return null;
  }
  const share = (limit: number) =>
    sorted.filter((ms) => ms <= limit).length / sorted.length;
  return {
    recalls: sorted.length,
    p50Ms: percentileOf(sorted, 50),
    p95Ms: percentileOf(sorted, 95),
    maxMs: sorted.at(-1) ?? 0,
    withinP50TargetShare: share(latencyTargetsMs.p50),
    withinP95TargetShare: share(latencyTargetsMs.p95),
  };
};

const latencyOf = (results: readonly QuestionResult[]): Latency | null =>
  latencyFrom(results.map(({ brain }) => brain.ms));

export interface ChatRewriteSummary {
  questions: number;
  /** First pass already found exact/words passages or words/entities memories. */
  sufficient: number;
  /** First pass was thin, but already filled the recall budget (no room for a second pass). */
  thinNoBudget: number;
  /** First pass was thin and left room for a second pass. */
  thinWithBudget: number;
  /** First-pass chat recall latency across all measured questions. */
  firstPassLatency: Latency | null;
  /** First-pass chat recall latency on thin-with-budget questions (the wait before a deferred rewrite starts). */
  thinFirstPassLatency: Latency | null;
}

/**
 * How often chat's first recall pack would leave a follow-up query rewrite
 * unused: either the first pass is already non-thin, or it is thin with no
 * token budget left for a second pass.
 */
export const chatRewriteOf = (
  results: readonly QuestionResult[]
): ChatRewriteSummary | null => {
  if (results.length === 0) {
    return null;
  }
  let sufficient = 0;
  let thinNoBudget = 0;
  let thinWithBudget = 0;
  const allTimes: number[] = [];
  const thinTimes: number[] = [];
  for (const { chat } of results) {
    if (chat?.thin === undefined || chat.budgetLeft === undefined) {
      return null;
    }
    if (chat.ms !== undefined) {
      allTimes.push(chat.ms);
    }
    if (!chat.thin) {
      sufficient += 1;
    } else if (chat.budgetLeft < 1) {
      thinNoBudget += 1;
    } else {
      thinWithBudget += 1;
      if (chat.ms !== undefined) {
        thinTimes.push(chat.ms);
      }
    }
  }
  return {
    questions: results.length,
    sufficient,
    thinNoBudget,
    thinWithBudget,
    firstPassLatency: latencyFrom(allTimes),
    thinFirstPassLatency: latencyFrom(thinTimes),
  };
};

/**
 * A chat turn of the evaluation (fixtures/brain-eval/turns.ts), as
 * brain-eval.test.ts printed it: a first turn or a follow-up, a question
 * the Brain answers or a request for an action; whether the answer's
 * passage reached the model, whether a destination of no team still
 * accepts what the chat read (history-access.ts `brainReadsFit`), and
 * whether this turn requested a decision. Measure the whole scripted
 * turn, excluding any earlier exchange used to set up a follow-up.
 */
export const turnResultSchema = z.object({
  id: z.string(),
  turnMs: z.number().nonnegative(),
  turn: z.enum(["first", "followUp"]),
  kind: z.enum(["answer", "action"]),
  found: z.boolean().optional(),
  outsideAllowed: z.boolean(),
  analysisRequested: z.boolean(),
});
export type TurnResult = z.infer<typeof turnResultSchema>;

/** One kind of turn's counts (`turnsOf`). */
export interface TurnCounts {
  answers: number;
  /** Answers whose passage reached the model. */
  found: number;
  actions: number;
  /** Actions after which an outside tool would be refused. */
  refused: number;
  timing: { p50Ms: number; p95Ms: number } | null;
  /** Turns that requested a decision. */
  analysisRequested: number;
}

/**
 * The chat turns' counts, first turns apart from follow-ups: evidence
 * recovered for answers, and actions the recall left unable to reach an
 * outside tool, which is what team material pinned to a chat does.
 */
export const turnsOf = (
  turns: readonly TurnResult[]
): Record<TurnResult["turn"], TurnCounts> => {
  const countsOf = (which: TurnResult["turn"]): TurnCounts => {
    const of = turns.filter(({ turn }) => turn === which);
    const times = of.map(({ turnMs }) => turnMs).toSorted((a, b) => a - b);
    const answers = of.filter(({ kind }) => kind === "answer");
    const actions = of.filter(({ kind }) => kind === "action");
    return {
      timing: times.length
        ? { p50Ms: percentileOf(times, 50), p95Ms: percentileOf(times, 95) }
        : null,
      answers: answers.length,
      found: answers.filter((answer) => answer.found === true).length,
      actions: actions.length,
      refused: actions.filter(({ outsideAllowed }) => !outsideAllowed).length,
      analysisRequested: of.filter(({ analysisRequested }) => analysisRequested)
        .length,
    };
  };
  return { first: countsOf("first"), followUp: countsOf("followUp") };
};

/** The chat turns' counts as lines of the report (`turnsOf`). */
export const turnsReport = (
  counts: Record<TurnResult["turn"], TurnCounts>
): string[] => [
  "Chat turns as a person in every team (scripted model and analysis):",
  ...(
    [
      ["First turns", counts.first],
      ["Follow-ups", counts.followUp],
    ] as const
  ).map(([name, counted]) => {
    const time = counted.timing;
    const timing = time
      ? ` Whole turn p50 ${time.p50Ms} ms, p95 ${time.p95Ms} ms.`
      : "";
    return `  ${name}: evidence for ${counted.found} of ${counted.answers} answers; outside tools refused after ${counted.refused} of ${counted.actions} actions; analysis requested in ${counted.analysisRequested}.${timing}`;
  }),
];

/**
 * The full packs the Brain returned, including those spent on misses,
 * absent answers and hidden answers. Only a top-five passage hit earns
 * credit, short and long sources alike. Never treat missing data as free.
 */
export const packUsageOf = (
  results: readonly QuestionResult[],
  arm: "brain" | "explicit" | "chat"
) => {
  let tokens = 0;
  let hits = 0;
  let answerable = 0;
  for (const result of results) {
    const pack = result[arm];
    if (pack?.packTokens === undefined) {
      return null;
    }
    tokens += pack.packTokens;
    if (result.expects === "answer") {
      answerable += 1;
      hits += recallOf(pack.rank);
    }
  }
  return results.length === 0
    ? null
    : {
        hits,
        answerable,
        tokens,
        tokensPerQuestion: tokens / results.length,
        hitsPerThousandTokens: tokens === 0 ? null : (1000 * hits) / tokens,
      };
};

/**
 * A rank means the returned text still holds the exact quote from the
 * expected source, even below the top five. Absent and hidden questions
 * have no eligible quote. A missing chat pass is unmeasured, never empty.
 */
const evidenceOf = (results: readonly QuestionResult[]) => {
  const counts = (arm: "brain" | "explicit" | "chat") => {
    let supported = 0;
    let empty = 0;
    for (const result of results) {
      const pack = result[arm];
      if (pack === undefined) {
        return null;
      }
      if (pack.returned === 0) {
        empty += 1;
      } else if (result.expects === "answer" && pack.rank !== null) {
        supported += 1;
      }
    }
    return {
      supported,
      candidatesOnly: results.length - supported - empty,
      empty,
    };
  };
  return {
    questions: results.length,
    brain: counts("brain"),
    explicit: counts("explicit"),
    chat: counts("chat"),
  };
};

/** Compare the same questions at the same token budget. An older run
 * missing either pass cannot tell us what automatic selection cost. */
const equalBudgetOf = (answerable: readonly QuestionResult[]) => {
  const pairs: [boolean, boolean][] = [];
  for (const { explicit, chat } of answerable) {
    if (!explicit || !chat) {
      return null;
    }
    pairs.push([explicit.rank !== null, chat.rank !== null]);
  }
  return pairs.length === 0 ? null : signTestOf(pairs);
};

export interface Summary {
  /** Every group's score, in the order of {@link groups}. */
  groups: GroupScore[];
  answerable: ReturnType<typeof evidenceOf>;
  absent: ReturnType<typeof evidenceOf>;
  hidden: ReturnType<typeof evidenceOf>;
  /** Every question whose Brain results leaked, and what. */
  leaks: { id: string; leaks: string[] }[];
  latency: Latency | null;
  packUsage: ReturnType<typeof packUsageOf>;
  explicitOverChat: SignTest | null;
  explicitUsage: ReturnType<typeof packUsageOf>;
  chatUsage: ReturnType<typeof packUsageOf>;
  chatRewrite: ChatRewriteSummary | null;
}

export const summarize = (results: readonly QuestionResult[]): Summary => {
  const answerable = results.filter(({ expects }) => expects === "answer");
  const absent = results.filter(({ expects }) => expects === "absent");
  const hidden = results.filter(({ expects }) => expects === "hidden");
  return {
    groups: groups.map(({ name, long, has }) =>
      scoreGroup(name, long, answerable.filter(has))
    ),
    answerable: evidenceOf(answerable),
    absent: evidenceOf(absent),
    hidden: evidenceOf(hidden),
    leaks: results.flatMap(({ id, brain, explicit, chat }) => {
      const leaks = [
        ...new Set([
          ...brain.leaks,
          ...(explicit?.leaks ?? []),
          ...(chat?.leaks ?? []),
        ]),
      ];
      return leaks.length === 0 ? [] : [{ id, leaks }];
    }),
    latency: latencyOf(results),
    packUsage: packUsageOf(results, "brain"),
    explicitOverChat: equalBudgetOf(answerable),
    explicitUsage: packUsageOf(results, "explicit"),
    chatUsage: packUsageOf(results, "chat"),
    chatRewrite: chatRewriteOf(results),
  };
};

export interface GroupChange extends SignTest {
  group: string;
  /** Questions in both runs, each unchanged. */
  paired: number;
  /** Whether a verdict is given: only when the runs are comparable. */
  judged: boolean;
}

/**
 * What else decides a run's numbers, besides the Brain: the set (its
 * digest covers every source, reader, question, asker and team), how the
 * Brain's chunker cuts it into passages (what counts as found, which
 * questions are over long documents and grep's units), the most results a
 * recall returns, and the result budget recall is counted at.
 * `passagesDigest` is missing from a run written before it.
 */
export interface RunMeasure {
  setDigest: string;
  passagesDigest?: string | undefined;
  recallLimit: number;
  resultBudget: number;
  fullBudget?: number | undefined;
}

/**
 * Whether two runs differ only in the Brain, so a difference in their
 * results is the Brain's: the same set, cut into the same passages, and the
 * same limit and budget. A run without a passage digest is never
 * comparable: its cut is unknown (and its set digest differs anyway, as it
 * predates long documents).
 */
export const comparable = (before: RunMeasure, now: RunMeasure): boolean =>
  before.setDigest === now.setDigest &&
  before.passagesDigest !== undefined &&
  before.passagesDigest === now.passagesDigest &&
  before.recallLimit === now.recallLimit &&
  before.fullBudget !== undefined &&
  before.fullBudget === now.fullBudget &&
  before.resultBudget === now.resultBudget;

/**
 * The Brain's recall now against an earlier run's, per group, paired by
 * question: only questions in both whose digest is unchanged count, and
 * the sign test says whether more were gained than lost. A question's
 * rank depends on every other source, on how each is cut into passages and
 * on who may read it, so when the
 * runs aren't {@link comparable} the counts are shown without a verdict.
 */
export const compareRuns = (
  now: readonly QuestionResult[],
  before: readonly QuestionResult[],
  { judged }: { judged: boolean }
): GroupChange[] => {
  const earlier = new Map(before.map((result) => [result.id, result]));
  const pairs = now.flatMap((result) => {
    const previous = earlier.get(result.id);
    return result.expects === "answer" && previous?.digest === result.digest
      ? [{ result, previous }]
      : [];
  });
  return groups.map(({ name, has }) => {
    const paired = pairs.filter(({ result }) => has(result));
    const test = signTestOf(
      paired.map(({ result, previous }) => [
        found(result.brain.rank),
        found(previous.brain.rank),
      ])
    );
    return {
      group: name,
      paired: paired.length,
      judged,
      ...test,
      verdict: judged ? test.verdict : "same",
    };
  });
};

const fixed = (value: number): string => value.toFixed(2);

/** `0.62 ±0.11`: the mean and the larger half of its interval. */
export const withMargin = (value: Estimate | null): string =>
  value === null
    ? "–"
    : `${fixed(value.mean)} ±${fixed(Math.max(value.mean - value.low, value.high - value.mean))}`;

export const signed = (value: Estimate | null): string =>
  value === null
    ? "–"
    : `${value.mean >= 0 ? "+" : ""}${fixed(value.mean)} [${fixed(value.low)}, ${fixed(value.high)}]`;

export const pOf = ({ gained, lost, p }: SignTest): string =>
  gained + lost === 0 ? "–" : p.toFixed(3);

export const table = (
  header: readonly string[],
  rows: readonly string[][]
): string => {
  const widths = header.map((title, column) =>
    Math.max(title.length, ...rows.map((row) => row[column]?.length ?? 0))
  );
  const line = (cells: readonly string[]) =>
    cells.map((cell, column) => cell.padEnd(widths[column] ?? 0)).join("  ");
  return [line(header), ...rows.map(line)].join("\n");
};

const judgedLine = `Each of the ${groups.length} groups is judged on its own at p < ${significance}, with no correction across them: with this many, one group flagged alone may be chance.`;

const qualityHeader = [
  "Group",
  "n",
  `Brain R@${resultBudget}`,
  `grep R@${resultBudget}`,
  `Δ R@${resultBudget} [95%]`,
  "only Brain/grep",
  "p",
  "vs grep",
  `Brain MRR@${resultBudget}`,
  `grep MRR@${resultBudget}`,
  `Δ MRR@${resultBudget} [95%]`,
] as const;

const qualityRow = (group: GroupScore): string[] => [
  group.group,
  String(group.questions),
  withMargin(group.brain.recall),
  withMargin(group.grep.recall),
  signed(group.recallDifference),
  `${group.brainOverGrep.gained}/${group.brainOverGrep.lost}`,
  pOf(group.brainOverGrep),
  group.brainOverGrep.verdict,
  withMargin(group.brain.mrr),
  withMargin(group.grep.mrr),
  signed(group.mrrDifference),
];

const usageLine = (usage: NonNullable<Summary["packUsage"]>): string => {
  const { tokens, tokensPerQuestion, hits, hitsPerThousandTokens } = usage;
  const rate =
    hitsPerThousandTokens === null ? "–" : hitsPerThousandTokens.toFixed(3);
  return `${hits}/${usage.answerable} top-${resultBudget} hits, ${tokens} estimated tokens (${fixed(tokensPerQuestion)}/question), ${rate} top-${resultBudget} hits per 1,000 tokens across the whole pack.`;
};

const evidenceRow = (label: string, group: Summary["answerable"]): string[] => [
  label,
  String(group.questions),
  ...[group.brain, group.explicit, group.chat].flatMap((counts) =>
    counts === null
      ? ["–", "–", "–"]
      : [
          String(counts.supported),
          String(counts.candidatesOnly),
          String(counts.empty),
        ]
  ),
];

/** The run's numbers as compact text tables. */
export const report = (
  summary: Summary,
  changes: readonly GroupChange[] | null,
  previousUsage: Summary["packUsage"] = null
): string => {
  const quality = table(
    qualityHeader,
    summary.groups.filter(({ long }) => !long).map(qualityRow)
  );
  const longQuality = table(
    [...qualityHeader, "Brain source, not passage", "grep source, not passage"],
    summary.groups
      .filter(({ long }) => long)
      .map((group) => [
        ...qualityRow(group),
        withMargin(group.brain.sourceNotPassage),
        withMargin(group.grep.sourceNotPassage),
      ])
  );
  const { absent, hidden, leaks, latency } = summary;
  const lines = [
    quality,
    "",
    longQuality,
    "",
    `Long documents: questions over a source the Brain cuts into several passages, in any language and any way; such a question is found only when the passage that answers it is returned. "Source, not passage": a passage of the right source among the first ${resultBudget} results, but not the one that answers.`,
    "Every other group holds only questions over sources of one passage. grep ranks the same passages the Brain's chunker cuts.",
    "",
    `R@${resultBudget} ± and Δ [95%]: seeded bootstrap over questions, for size. "vs grep": exact sign test (McNemar) on the questions only one of them found. MRR@${resultBudget} uses that same cutoff and a paired bootstrap.`,
    judgedLine,
    "",
    table(
      [
        "Evidence",
        "n",
        ...["Full", "Explicit", "Chat"].flatMap((arm) => [
          `${arm} quote`,
          `${arm} candidates only`,
          `${arm} empty`,
        ]),
      ],
      [
        evidenceRow("Answerable", summary.answerable),
        evidenceRow("Absent", absent),
        evidenceRow("Hidden", hidden),
      ]
    ),
    "Quote means the exact answer from its source at any rank. Candidates only means passages without eligible support. No model answers were evaluated.",
    leaks.length === 0
      ? "Leaks: none. No result reached an asker who may not read it, and no hidden answer was returned."
      : `LEAKS in ${leaks.length} questions: ${leaks.map(({ id, leaks: what }) => `${id} (${what.join(", ")})`).join("; ")}`,
    latency === null
      ? "Latency: no recalls."
      : `Latency per recall (${latency.recalls}): p50 ${latency.p50Ms} ms, p95 ${latency.p95Ms} ms, max ${latency.maxMs} ms; within ${latencyTargetsMs.p50} ms ${Math.round(latency.withinP50TargetShare * 100)}%, within ${latencyTargetsMs.p95} ms ${Math.round(latency.withinP95TargetShare * 100)}%.`,
  ];
  if (summary.packUsage !== null) {
    lines.push(
      `Full recall packs across all questions (Brain estimate, excludes model calls): ${usageLine(summary.packUsage)}`
    );
  }
  if (summary.explicitUsage !== null) {
    lines.push(
      `Explicit search at chat's budget: ${usageLine(summary.explicitUsage)}`
    );
  }
  if (summary.explicitOverChat !== null) {
    const { gained, lost } = summary.explicitOverChat;
    lines.push(
      `Equal-budget quotes at any rank: ${gained} explicit only, ${lost} automatic only.`
    );
  }
  if (summary.chatUsage !== null) {
    lines.push(
      `Chat's first recall across all questions: ${usageLine(summary.chatUsage)}`
    );
  }
  if (summary.chatRewrite !== null) {
    const {
      questions,
      sufficient,
      thinNoBudget,
      thinWithBudget,
      firstPassLatency,
      thinFirstPassLatency,
    } = summary.chatRewrite;
    const skippable = sufficient + thinNoBudget;
    const pct = Math.round((skippable / questions) * 100);
    lines.push(
      `Chat follow-up rewrite eligibility (${questions}): ${sufficient} sufficient first pass, ${thinNoBudget} thin with no budget left (${skippable}/${questions}, ${pct}% rewrite unused), ${thinWithBudget} thin with budget left.`
    );
    if (firstPassLatency !== null) {
      const thinPart =
        thinFirstPassLatency === null
          ? ""
          : `; thin-with-budget (${thinFirstPassLatency.recalls}): p50 ${thinFirstPassLatency.p50Ms} ms, p95 ${thinFirstPassLatency.p95Ms} ms, max ${thinFirstPassLatency.maxMs} ms`;
      lines.push(
        `Chat first-pass latency (${firstPassLatency.recalls}): p50 ${firstPassLatency.p50Ms} ms, p95 ${firstPassLatency.p95Ms} ms, max ${firstPassLatency.maxMs} ms${thinPart}.`
      );
    }
  }
  if (changes !== null) {
    const judged = changes.every((change) => change.judged);
    if (judged && previousUsage !== null && summary.packUsage !== null) {
      lines.push(`Previous packs: ${usageLine(previousUsage)}`);
    }
    lines.push(
      "",
      judged
        ? judgedLine
        : "The runs need the same questions, passages, token budget and result limits for a fair comparison. Changes are shown without a verdict.",
      table(
        ["Against that run", "paired", "gained", "lost", "p", "verdict"],
        changes.map((change) => [
          change.group,
          String(change.paired),
          String(change.gained),
          String(change.lost),
          pOf(change),
          change.judged ? change.verdict : "not judged",
        ])
      )
    );
  }
  return lines.join("\n");
};
