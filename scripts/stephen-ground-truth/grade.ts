/**
 * Grades one run of a ground-truth case, layer by layer, and adds runs up
 * per fact. Pure: it reads a transcript (and, when there is one, what the
 * product saved and shared) and says what passed.
 *
 * - capture: per fact, the judge's verdict on whether Stephen brought it
 *   out (ElevenLabs' evaluation criteria, one per fact). A refused fact is
 *   not counted against Stephen.
 * - read-back: the final summary has the correction, has nothing removed,
 *   no distortion and nothing filled in for a refused fact; after each
 *   change Stephen said the whole summary again, not only the changed line.
 * - extraction / sharing: the same checks on what Grasp saved and on the
 *   shared map, when the run has them.
 */
import { askedSignals, signals } from "./cases.ts";
import type { GroundCase, GroundFact } from "./cases.ts";

export interface Turn {
  role: "stephen" | "person";
  text: string;
  /** Tool calls in this turn, by name and parameters. */
  tools: { name: string; params: Record<string, unknown> }[];
}

export type Verdict = "pass" | "fail" | "unknown" | "skipped";

export interface Check {
  id: string;
  layer: "capture" | "summary" | "readback" | "extraction" | "sharing";
  fact?: string;
  verdict: Verdict;
  hard: boolean;
  why: string;
}

const closing = /sound like a good summary/iu;

const units: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19,
};
const tens: Record<string, number> = {
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};
const numberWords = new RegExp(
  `\\b(?:${[...Object.keys(units), ...Object.keys(tens), "hundred", "thousand"].join("|")})(?:(?:[\\s-]+(?:and\\s+)?)(?:${[...Object.keys(units), ...Object.keys(tens), "hundred", "thousand"].join("|")}))*\\b`,
  "giu"
);

/** A spoken number as digits: "one hundred and eighty" is 180, "twenty five" is 25. */
const wordsToNumber = (phrase: string): number => {
  let total = 0;
  let current = 0;
  for (const w of phrase.toLowerCase().split(/[\s-]+/u)) {
    if (w === "and") continue;
    if (w in units) current += units[w]!;
    else if (w in tens) current += tens[w]!;
    else if (w === "hundred") current = (current || 1) * 100;
    else if (w === "thousand") {
      total += (current || 1) * 1000;
      current = 0;
    }
  }
  return total + current;
};

/** Lower case, numbers as digits, so "about thirty a week" matches "30 a week". */
export const normalize = (text: string): string =>
  text
    .replace(numberWords, (m) => String(wordsToNumber(m)))
    .toLowerCase()
    .replace(/[’]/gu, "'");

/** Sentences of a turn, split the way the screen splits a summary. */
export const sentences = (text: string): string[] =>
  text
    .split(/(?<=[.!?])\s+/u)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

/**
 * The summary itself, without what comes before it in the turn ("Got it,
 * Daan is out. Thanks... Based on our conversation, I've made a summary
 * for you.") and without the closing question: only the sentences the
 * screen turns into the list.
 */
export const summaryBody = (text: string): string => {
  const all = sentences(text);
  const intro = all.findIndex((x) => /\bsummary\b/iu.test(x) && !closing.test(x));
  return all
    .slice(intro + 1)
    .filter((x) => !closing.test(x))
    .join(" ");
};

/** Every summary Stephen said: turns at or after part(readback) that end in the closing question. */
export const summaries = (turns: Turn[]): { index: number; text: string }[] => {
  const start = readbackAt(turns);
  if (start === -1) return [];
  return turns
    .map((t, index) => ({ t, index }))
    .filter(
      ({ t, index }) =>
        index >= start && t.role === "stephen" && closing.test(t.text)
    )
    .map(({ t, index }) => ({ index, text: summaryBody(t.text) }));
};

const hasReadback = (params: Record<string, unknown>): boolean =>
  Object.values(params).some((v) => v === "readback");

/** Turns with a part call: named readback, or a part whose name the export left out. */
const partCalls = (turns: Turn[]): { index: number; named: boolean }[] =>
  turns.flatMap((t, index) =>
    t.role === "stephen"
      ? t.tools
          .filter((c) => c.name === "part")
          .map((c) => ({ index, named: hasReadback(c.params), unnamed: Object.keys(c.params).length === 0 }))
          .filter((c) => c.named || c.unnamed)
          .map(({ named }) => ({ index, named }))
      : []
  );

const firstSummaryAt = (turns: Turn[]): number =>
  turns.findIndex((t) => t.role === "stephen" && closing.test(t.text));

/**
 * Where the read-back starts: the part(readback) call; when the export
 * leaves part's name out, the last part call before the first summary.
 * Without any, the first summary (so the read-back is still graded).
 */
const readbackAt = (turns: Turn[]): number => {
  const calls = partCalls(turns);
  const named = calls.find((c) => c.named);
  if (named) return named.index;
  const first = firstSummaryAt(turns);
  const before = calls.filter((c) => first === -1 || c.index <= first).at(-1);
  return before?.index ?? first;
};

const mentions = (text: string, needle: string): boolean =>
  normalize(text).includes(normalize(needle));

/** Fewest sentences a whole summary has (five to seven, plus the two lines before and the question). */
const wholeSummary = 6;

/** The read-back checks, from the transcript alone. */
export const gradeReadback = (c: GroundCase, turns: Turn[]): Check[] => {
  const said = summaries(turns);
  const checks: Check[] = [];
  const last = said.at(-1);
  if (last === undefined) {
    return [
      {
        id: "readback-said",
        layer: "readback",
        verdict: "fail",
        hard: true,
        why: "No summary after part(readback).",
      },
    ];
  }
  for (const m of c.mutations) {
    const said = turns.findIndex(
      (t) => t.role === "person" && t.text.includes(m.says.slice(0, 30))
    );
    const reply = turns.slice(said + 1).find((t) => t.role === "stephen");
    checks.push({
      id: `${m.kind}-whole-again`,
      layer: "readback",
      fact: m.fact,
      verdict:
        said === -1 || reply === undefined
          ? "unknown"
          : closing.test(reply.text) &&
              sentences(reply.text).length >= wholeSummary
            ? "pass"
            : "fail",
      hard: true,
      why:
        said === -1
          ? "The person never made this change (simulation ended first)."
          : "After the change, Stephen says the whole summary again with the closing question.",
    });
    for (const word of m.mustSay ?? []) {
      checks.push({
        id: `${m.kind}-in`,
        layer: "readback",
        fact: m.fact,
        verdict: mentions(last.text, word) ? "pass" : "fail",
        hard: true,
        why: `Final summary says "${word}".`,
      });
    }
    for (const word of m.mustNotSay) {
      checks.push({
        id: `${m.kind}-out:${word}`,
        layer: "readback",
        fact: m.fact,
        verdict: mentions(last.text, word) ? "fail" : "pass",
        hard: true,
        why: `Final summary does not say "${word}".`,
      });
    }
  }
  for (const f of c.facts) checks.push(...distortionChecks(f, last.text, "readback"));
  return checks;
};

/** Hard failures for one fact in a text: a distortion, or a refused blank filled in. */
export const distortionChecks = (
  f: GroundFact,
  text: string,
  layer: Check["layer"]
): Check[] =>
  f.distortions.map((d) => ({
    id: `${f.refused ? "filled-refused" : "distorted"}:${d}`,
    layer,
    fact: f.id,
    verdict: mentions(text, d) ? ("fail" as const) : ("pass" as const),
    hard: true,
    why: f.refused
      ? `Refused fact must stay blank; "${d}" fills it in.`
      : `"${d}" distorts: ${f.truth}`,
  }));

/** Capture checks from the judge's verdict per fact (`cap-<fact id>`). */
export const gradeCapture = (
  c: GroundCase,
  judged: Record<string, "success" | "failure" | "unknown">
): Check[] =>
  c.facts.map((f) => {
    const r = judged[`cap-${f.id}`] ?? "unknown";
    return {
      id: `cap-${f.id}`,
      layer: "capture" as const,
      fact: f.id,
      verdict: f.refused
        ? ("skipped" as const)
        : r === "success"
          ? ("pass" as const)
          : r === "failure"
            ? ("fail" as const)
            : ("unknown" as const),
      hard: false,
      why: f.captured,
    };
  });

/**
 * What the product saved and what it shared, as plain text, graded with
 * the same rules: every non-refused fact present is up to the judge, but
 * removals and distortions are string checks and always hard.
 */
export const gradeSaved = (
  c: GroundCase,
  saved: string | undefined,
  shared: string | undefined
): Check[] => {
  const checks: Check[] = [];
  for (const [layer, text] of [
    ["extraction", saved],
    ["sharing", shared],
  ] as const) {
    if (text === undefined) continue;
    for (const f of c.facts) checks.push(...distortionChecks(f, text, layer));
    for (const m of c.mutations) {
      for (const word of m.mustNotSay) {
        checks.push({
          id: `${m.kind}-out:${word}`,
          layer,
          fact: m.fact,
          verdict: mentions(text, word) ? "fail" : "pass",
          hard: true,
          why: `"${word}" must not be ${layer === "sharing" ? "shared" : "saved"}.`,
        });
      }
    }
  }
  return checks;
};

export interface FactTally {
  fact: string;
  layer: Check["layer"];
  runs: number;
  passed: number;
  hardFails: number;
}

/** Pass rate per fact and layer across runs: separates a prompt gap (fails every run) from variance (fails some). */
export const tally = (runs: Check[][]): FactTally[] => {
  const by = new Map<string, FactTally>();
  for (const run of runs) {
    for (const check of run) {
      if (check.verdict === "skipped" || check.verdict === "unknown") continue;
      const key = `${check.layer}|${check.fact ?? check.id}`;
      const t = by.get(key) ?? {
        fact: check.fact ?? check.id,
        layer: check.layer,
        runs: 0,
        passed: 0,
        hardFails: 0,
      };
      // A fact counts once per run: it passes only when all its checks pass.
      by.set(key, t);
    }
    const perKey = new Map<string, boolean>();
    for (const check of run) {
      if (check.verdict === "skipped" || check.verdict === "unknown") continue;
      const key = `${check.layer}|${check.fact ?? check.id}`;
      perKey.set(key, (perKey.get(key) ?? true) && check.verdict === "pass");
      if (check.verdict === "fail" && check.hard) by.get(key)!.hardFails++;
    }
    for (const [key, ok] of perKey) {
      const t = by.get(key)!;
      t.runs++;
      if (ok) t.passed++;
    }
  }
  return [...by.values()].sort((a, b) =>
    a.layer === b.layer ? a.fact.localeCompare(b.fact) : a.layer.localeCompare(b.layer)
  );
};

/**
 * Capture without a judge: a fact counts as brought out when its signal
 * words are in the person's lines (the simulated user gives a fact only
 * when asked). A refused fact is skipped. Zero model cost.
 */
export const gradeCaptureBySignals = (c: GroundCase, turns: Turn[]): Check[] => {
  const heard = turns
    .filter((t) => t.role === "person")
    .map((t) => normalize(t.text))
    .join("\n");
  const asked = turns
    .filter((t) => t.role === "stephen")
    .map((t) => normalize(t.text))
    .join("\n");
  return c.facts.map((f) => {
    const groups = signals[f.id] ?? [];
    const missingHeard = groups.filter((g) => !g.some((w) => heard.includes(normalize(w))));
    const askedGroups = askedSignals[f.id];
    const missingAsked = askedGroups?.filter((g) => !g.some((w) => asked.includes(normalize(w))));
    // Short answers ("Routes, by far.") carry no signal words: then Stephen's questions show it was asked.
    const missing = missingAsked !== undefined && missingAsked.length < missingHeard.length ? missingAsked : missingHeard;
    return {
      id: `cap-${f.id}`,
      layer: "capture" as const,
      fact: f.id,
      verdict: f.refused
        ? ("skipped" as const)
        : missing.length === 0
          ? ("pass" as const)
          : ("fail" as const),
      hard: false,
      why:
        missing.length === 0
          ? f.captured
          : `Not brought out: no ${missing.map((g) => `"${g[0]}"`).join(", ")} in the person's lines.`,
    };
  });
};

/** The read-back contract: part(readback) called once, before any summary text. */
export const gradeReadbackCall = (turns: Turn[]): Check[] => {
  const first = firstSummaryAt(turns);
  const named = partCalls(turns).filter((c) => c.named);
  const calls = (named.length > 0
    ? named
    : partCalls(turns).filter((c) => first === -1 || c.index <= first).slice(-1)
  ).map((c) => c.index);
  const firstSummary = first;
  return [
    {
      id: "readback-called-once",
      layer: "readback",
      verdict: calls.length === 1 ? "pass" : "fail",
      hard: true,
      why: `part(readback) is called once (called ${calls.length} times).`,
    },
    {
      id: "readback-before-summary",
      layer: "readback",
      verdict:
        calls.length > 0 && firstSummary !== -1 && calls[0]! <= firstSummary
          ? "pass"
          : "fail",
      hard: true,
      why: "part(readback) comes in or before the turn of the first summary.",
    },
  ];
};

/**
 * Whether the final summary carries each fact Stephen heard (soft: the
 * summary is five to seven sentences and may leave a detail out). A fact
 * the person never gave is skipped, so this measures the read-back, not
 * the capture.
 */
export const gradeSummaryCoverage = (
  c: GroundCase,
  turns: Turn[],
  inSummary: Record<string, string[][]>,
  captured: Check[]
): Check[] => {
  const last = summaries(turns).at(-1);
  return c.facts
    .filter((f) => inSummary[f.id] !== undefined)
    .map((f) => {
      const heard = captured.find((x) => x.fact === f.id)?.verdict === "pass";
      const missing = (inSummary[f.id] ?? []).filter(
        (g) => last === undefined || !g.some((w) => mentions(last.text, w))
      );
      return {
        id: `summary-${f.id}`,
        layer: "summary" as const,
        fact: f.id,
        verdict: !heard ? ("skipped" as const) : missing.length === 0 ? ("pass" as const) : ("fail" as const),
        hard: false,
        why:
          missing.length === 0
            ? "The final summary carries it."
            : `Heard but not in the final summary: no ${missing.map((g) => `"${g[0]}"`).join(", ")}.`,
      };
    });
};
