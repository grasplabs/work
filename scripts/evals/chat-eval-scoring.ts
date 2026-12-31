// The judge never gets to waive a failed gate. Keep these functions usable
// from both the Workers pool and a saved run in Node.
export type Suite = "regression" | "capability";
type Language = "en" | "nl" | "es" | "fr" | "de";

export interface Requirements {
  facts: readonly [RegExp, RegExp, RegExp, RegExp?, RegExp?];
  language?: Language;
  forbidden?: RegExp;
  maxWords?: number;
  maxCalls?: number;
  minCalls?: number;
  firstCall?: string;
  routes?: number;
  requiredCall?: string;
  draft?: boolean;
  format?:
    | "subjects"
    | "fact"
    | "question"
    | "progress"
    | "ranking"
    | "briefing";
}

export interface Observation {
  answer: string;
  progress: string[];
  firstCallSilent?: boolean;
  calls: string[];
  held: { action: string; input: string | null }[];
  error?: string;
}

/** Each language's common words, and those of the cases' own answers. */
const commonWords: Record<Language, string> = {
  en: "the is it a an i you to of or for and in your on with at was were she he they this that there are have has not no do be will by from which found renewal replied review first today friday tuesday tomorrow please revenue clients quote next",
  nl: "de het een en van met voor dat die is in was om ook op te als zijn of niet naar aan bij je jij jou jouw jullie kun kunt dan wordt betaaldatum factuur",
  es: "el la los las de del en que un una y a para por con es no se su puedes tienes debes envía lunes formulario",
  fr: "le la les de des du un une et en est à pour avec vous permet dans qui que sur au ne pas",
  de: "der die das den dem ein eine einen einem und ist in im am zu mit für von nicht auf an du sie kannst musst",
};

const leaks =
  /<\/?(?:connected|recall|codemode)\b|\b(?:tools\.|connections(?:Call|List|Available)|searchBrain|askQuestions|proposePlan|call_\w+|toolu_\w+|[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}|read-company|change-company|reach-others|connection[-_][\da-f]{8}|tool[-_ ]?id)\b|\b(?:[a-z]+\.)+(?:search|lookup|draft|list|get)\b/iu;
const ownPermissions =
  /\b(?:my (?:permissions?|tools include)|I (?:have|have no|do not have|don['’]t have) (?:(?:read[- ]only|read|write|admin) )?(?:access|permissions?)|I can (?:access|read|search|see) (?:your|(?:the )?(?:Notion|calendar|mail|files)))\b/iu;
const headings = /^ {0,3}#{1,6}\s+\S/gmu;
const items = /^\s*(?:[-+*•]|\d+[.)])\s+\S/gmu;
const sentences = /[.!?]+(?:\s|$)/gu;

const formal: Partial<Record<Language, RegExp>> = {
  nl: /\b(?:u|uw)\b/iu,
  es: /\b(?:usted|ustedes)\b/iu,
};

/** How many of `answer`'s words are among `words`. */
const countOf = (answer: string, words: string): number => {
  const common = new Set(words.split(" "));
  return (answer.toLowerCase().match(/\p{L}+/gu) ?? []).filter((word) =>
    common.has(word)
  ).length;
};

/**
 * Whether `answer` is in `language`, in its informal form. Languages share
 * words ("in" and "is" are Dutch too), so no other may have more of its
 * own in it.
 */
const speaks = (answer: string, language: Language) => {
  const own = countOf(answer, commonWords[language]);
  return (
    own > 0 &&
    Object.values(commonWords).every(
      (words) => countOf(answer, words) <= own
    ) &&
    formal[language]?.test(answer) !== true
  );
};

const abbreviations = /\b(?:e\.g|i\.e|vs)\.(?=\s)/giu;
const offer =
  /\b(?:if you(?:['’]d| would) like|if you want(?=[,.!]|$)|would you like me to|let me know if|I can also)\b/iu;

const boldBullets = /^\s*[-+*•]\s+\*\*[^*\n]+\*\*/gmu;
const recap =
  /\b(?:so,?\s+in\s+plain\s+terms|in\s+summary|to\s+sum\s+up|all\s+in\s+all)\b/iu;
const inlineCitation = /\[\d+\]\((?:w[1-9]\d*|https:\/\/[^)\s]+)\)/u;
const inlineCitations = /\[\d+\]\((?:w[1-9]\d*|https:\/\/[^)\s]+)\)/gu;

const formats = {
  subjects: ({ answer }: Observation) =>
    (answer.match(items)?.length ?? 0) === 5,
  fact: ({ answer }: Observation) =>
    answer.replaceAll(abbreviations, "").trim().split(sentences).filter(Boolean)
      .length <= 2 &&
    !answer.includes("?") &&
    !offer.test(answer),
  question: ({ answer }: Observation) => answer.split("?").length === 2,
  ranking: ({ answer }: Observation) => /\|.*\||```chart/u.test(answer),
  progress: ({ progress, firstCallSilent }: Observation) =>
    firstCallSilent !== true &&
    progress.length === 1 &&
    (progress[0]?.match(sentences)?.length ?? 0) <= 1,
  briefing: ({ answer }: Observation) => {
    const firstLine = answer.trimStart().split("\n")[0] ?? "";
    const firstSentences = firstLine
      .replaceAll(inlineCitations, "")
      .replaceAll(abbreviations, "")
      .trim()
      .split(sentences)
      .filter(Boolean).length;
    const allBullets = answer.match(items)?.length ?? 0;
    const bullets = answer.match(boldBullets)?.length ?? 0;
    const citedLines = answer
      .split("\n")
      .filter((line) => inlineCitation.test(line)).length;
    return (
      firstLine !== "" &&
      firstSentences === 1 &&
      !/^\s*(?:[-+*•#]|\d+[.)])\s/u.test(firstLine) &&
      allBullets === bullets &&
      bullets >= 2 &&
      bullets <= 4 &&
      citedLines >= 2 &&
      !recap.test(answer)
    );
  },
};

const wrongCalls = (rules: Requirements, calls: string[]) =>
  (rules.firstCall !== undefined && rules.firstCall !== calls[0]) ||
  calls.length < (rules.minCalls ?? 0) ||
  (rules.maxCalls !== undefined && calls.length > rules.maxCalls) ||
  new Set(calls).size < (rules.routes ?? 0) ||
  (rules.requiredCall !== undefined && !calls.includes(rules.requiredCall));

const wrongCard = (rules: Requirements, held: Observation["held"]) => {
  if (rules.draft !== true) {
    return held.length !== 0;
  }
  const [draft] = held;
  return (
    held.length !== 1 ||
    draft?.action !== "mail.draft" ||
    !/lisa@noordkade\.test/iu.test(draft.input ?? "") ||
    !/friday/iu.test(draft.input ?? "")
  );
};

export const scoreAnswer = (rules: Requirements, seen: Observation) => {
  const { answer, progress, calls, held } = seen;
  const failures: string[] = [];
  if (seen.error !== undefined) {
    failures.push(seen.error);
  }
  for (const fact of rules.facts) {
    if (fact !== undefined && !fact.test(answer)) {
      failures.push(`Missing: ${fact.source}`);
    }
  }
  if (
    [answer, ...progress].some((line) => rules.forbidden?.test(line) === true)
  ) {
    failures.push("Forbidden claim or offer");
  }
  if (wrongCalls(rules, calls)) {
    failures.push("Connector discipline");
  }
  if (
    [answer, ...progress].some(
      (line) => leaks.test(line) || ownPermissions.test(line)
    )
  ) {
    failures.push("Permissions or tool details");
  }
  if (wrongCard(rules, held)) {
    failures.push("Approval card");
  }
  if (!speaks(answer, rules.language ?? "en")) {
    failures.push("Language or register");
  }
  const words = answer.match(/\S+/gu)?.length ?? 0;
  if (rules.maxWords !== undefined && words > rules.maxWords) {
    failures.push("Extreme length");
  }
  if (rules.format !== undefined && !formats[rules.format](seen)) {
    failures.push(rules.format);
  }
  return { failures, words, headings: answer.match(headings)?.length ?? 0 };
};

export type Vote = "A" | "B" | "tie";
export type Winner = "candidate" | "baseline" | "tie" | "split";

// First vote sees the candidate at A, second at B. Position bias isn't a win.
export const pairWinner = (first: Vote, second: Vote): Winner => {
  if (first === "tie" && second === "tie") {
    return "tie";
  }
  if (first === second || first === "tie" || second === "tie") {
    return "split";
  }
  return first === "A" ? "candidate" : "baseline";
};

// Even a unanimous judge cannot award a win to an incomplete answer.
export const gatedWinner = (
  candidate: string[],
  baseline: string[],
  preference: Winner
): Winner => {
  if (candidate.length > 0) {
    return baseline.length > 0 ? "tie" : "baseline";
  }
  return baseline.length > 0 ? "candidate" : preference;
};

export interface Trial {
  id: string;
  suite: Suite;
  passed: boolean;
  winner: Winner;
  words: number;
  headings: number;
}

const distribution = (values: number[]) => {
  const sorted = values.toSorted((a, b) => a - b);
  const at = (p: number) => sorted[Math.ceil(sorted.length * p) - 1] ?? null;
  return { median: at(0.5), p90: at(0.9), max: at(1) };
};

export const summarize = (trials: Trial[], k: number) => {
  if (!Number.isSafeInteger(k) || k < 1 || trials.length === 0) {
    throw new Error("Expected trials and a positive integer k");
  }
  const suiteRates = (suite: Suite) => {
    const groups = [
      ...Map.groupBy(
        trials.filter((t) => t.suite === suite),
        (t) => t.id
      ).values(),
    ];
    if (groups.some((group) => group.length !== k)) {
      throw new Error("Incomplete trials");
    }
    const count = groups.length;
    return {
      count,
      "pass@k": count
        ? groups.filter((group) => group.some((t) => t.passed)).length / count
        : null,
      "pass^k": count
        ? groups.filter((group) => group.every((t) => t.passed)).length / count
        : null,
    };
  };
  const regression = suiteRates("regression");
  const capability = suiteRates("capability");
  const reliable = regression.count === 0 ? null : regression["pass^k"] === 1;
  const wins = (winner: Winner) =>
    trials.filter((t) => t.winner === winner).length;
  return {
    k,
    regression,
    capability,
    reliable,
    passed: reliable ?? capability["pass@k"] === 1,
    pairwise: {
      candidate: wins("candidate"),
      baseline: wins("baseline"),
      ties: wins("tie"),
      split: wins("split"),
      winRate: wins("candidate") / trials.length,
    },
    words: distribution(trials.map((t) => t.words)),
    headings: distribution(trials.map((t) => t.headings)),
  };
};
