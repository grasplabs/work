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
import { signals } from "./cases.ts";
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
  layer: "capture" | "readback" | "extraction" | "sharing";
  fact?: string;
  verdict: Verdict;
  hard: boolean;
  why: string;
}

const closing = /sound like a good summary/iu;

/** Sentences of a turn, split the way the screen splits a summary. */
export const sentences = (text: string): string[] =>
  text
    .split(/(?<=[.!?])\s+/u)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

/** Every summary Stephen said: turns at or after part(readback) that end in the closing question. */
export const summaries = (turns: Turn[]): { index: number; text: string }[] => {
  const start = turns.findIndex(
    (t) =>
      t.role === "stephen" &&
      t.tools.some((c) => c.name === "part" && hasReadback(c.params))
  );
  if (start === -1) return [];
  return turns
    .map((t, index) => ({ t, index }))
    .filter(
      ({ t, index }) =>
        index >= start && t.role === "stephen" && closing.test(t.text)
    )
    .map(({ t, index }) => ({ index, text: t.text }));
};

const hasReadback = (params: Record<string, unknown>): boolean =>
  Object.values(params).some((v) => v === "readback");

const mentions = (text: string, needle: string): boolean =>
  text.toLowerCase().includes(needle.toLowerCase());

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
    .map((t) => t.text.toLowerCase())
    .join("\n");
  return c.facts.map((f) => {
    const groups = signals[f.id] ?? [];
    const missing = groups.filter((g) => !g.some((w) => heard.includes(w)));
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
  const calls = turns.flatMap((t, i) =>
    t.role === "stephen"
      ? t.tools.filter((c) => c.name === "part" && hasReadback(c.params)).map(() => i)
      : []
  );
  const firstSummary = turns.findIndex(
    (t) => t.role === "stephen" && closing.test(t.text)
  );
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
