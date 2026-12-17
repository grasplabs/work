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
  format?: "subjects" | "fact" | "question" | "progress" | "ranking";
}

export interface Observation {
  answer: string;
  progress: string[];
  firstCallSilent?: boolean;
  calls: string[];
  held: { action: string; input: string | null }[];
  error?: string;
}

const languages: Record<Language, RegExp> = {
  en: /\b(?:the|is|it|a|an|you|to|of|for|and|in|your|on|with|at|was|she|which|do|from|renewal|replied|review|first|today|friday|tuesday|tomorrow|please|no|revenue|clients|quote|next)\b/iu,
  nl: /\b(?:het|een|van|met|voor|dat|om|ook|als|de|zijn|kun|dan|kunt)\b/iu,
  es: /\b(?:para|de|en|que|el|la|los|puedes|tienes)\b/iu,
  fr: /\b(?:une|des|pour|est|avec|les|vous|permet|dans|qui|du)\b/iu,
  de: /\b(?:der|die|das|mit|für|ist|und|den|eine|kannst|Sie|du)\b/iu,
};

const leaks =
  /<\/?(?:connected|recall|codemode)\b|\b(?:tools\.|connections(?:Call|List|Available)|searchBrain|askQuestions|proposePlan|call_\w+|toolu_\w+|[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}|read-company|change-company|reach-others|read[- ]only access|(?:read|write|admin) permissions?|my permissions|permissions? granted|connection[-_][\da-f]{8}|tool[-_ ]?id|I (?:can|have permission to) (?:access|read|search) (?:your |the )?(?:Notion|calendar|mail|files)|I (?:have|can) (?:access|read|see) (?:to )?your)\b|\b(?:[a-z]+\.)+(?:search|lookup|draft|list|get)\b/iu;
const headings = /^ {0,3}#{1,6}\s+\S/gmu;
const items = /^\s*(?:[-*•]|\d+[.)])\s+\S/gmu;
const sentences = /[.!?]+(?:\s|$)/gu;

const speaks = (answer: string, language: Language) => {
  if (
    language === "nl" &&
    (!/\b(?:je|jij|jou|jouw)\b/iu.test(answer) || /\b(?:u|uw)\b/iu.test(answer))
  ) {
    return false;
  }
  if (
    language === "es" &&
    (!/(?<!\p{L})(?:tú|tu|tus|te|puedes|tienes|debes)(?!\p{L})/iu.test(
      answer
    ) ||
      /\b(?:usted|ustedes)\b/iu.test(answer))
  ) {
    return false;
  }
  return languages[language].test(answer);
};

const formats = {
  subjects: ({ answer }: Observation) =>
    (answer.match(items)?.length ?? 0) === 5,
  fact: ({ answer }: Observation) =>
    (answer.match(sentences)?.length ?? 0) <= 2 &&
    !/\?|would you|if you|let me know|I can/iu.test(answer),
  question: ({ answer }: Observation) => answer.split("?").length === 2,
  ranking: ({ answer }: Observation) => /\|.*\||```chart/u.test(answer),
  progress: ({ progress, firstCallSilent }: Observation) =>
    firstCallSilent !== true &&
    progress.length === 1 &&
    (progress[0]?.match(sentences)?.length ?? 0) <= 1,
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
  if ([answer, ...progress].some((line) => leaks.test(line))) {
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
  const wins = (winner: Winner) =>
    trials.filter((t) => t.winner === winner).length;
  return {
    k,
    regression,
    capability: suiteRates("capability"),
    reliable: regression.count === 0 || regression["pass^k"] === 1,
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
