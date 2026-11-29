/**
 * Stephen's ground-truth tests (Anouk and Mark).
 *
 *   node scripts/stephen-ground-truth/run.ts scenario <anouk|mark>          the ElevenLabs simulation test to paste in, as Markdown
 *   node scripts/stephen-ground-truth/run.ts grade <anouk|mark> <run.json>...  grades exported runs, per fact and per layer
 *
 * A run file is an ElevenLabs conversation or test result as JSON (an
 * array of turns, or an object with `transcript` or
 * `simulated_conversation`), or a transcript copied as text (.txt). Optional next to it: `<run>.saved.txt` (what
 * Grasp saved after approval) and `<run>.shared.txt` (the shared map), for
 * the extraction and sharing layers.
 */
import { existsSync, readFileSync } from "node:fs";

import { cases, inSummary } from "./cases.ts";
import type { GroundCase } from "./cases.ts";
import {
  gradeCaptureBySignals,
  gradeReadback,
  gradeReadbackCall,
  gradeSaved,
  gradeSummaryCoverage,
  tally,
} from "./grade.ts";
import type { Check, Turn } from "./grade.ts";
import { scenarioOf, successOf } from "./scenario.ts";

interface RawTurn {
  role?: string;
  message?: string | null;
  tool_calls?: { tool_name?: string; params_as_json?: string }[] | null;
}

const params = (json: string | undefined): Record<string, unknown> => {
  try {
    return JSON.parse(json ?? "{}") as Record<string, unknown>;
  } catch {
    return {};
  }
};

/** Turns from an ElevenLabs export, with Stephen's text and tool calls of one turn together. */
export const turnsOf = (raw: unknown): Turn[] => {
  const list = (
    Array.isArray(raw)
      ? raw
      : ((raw as { transcript?: unknown; simulated_conversation?: unknown })
          .transcript ??
        (raw as { simulated_conversation?: unknown }).simulated_conversation ??
        [])
  ) as RawTurn[];
  const turns: Turn[] = [];
  for (const t of list) {
    const role = t.role === "agent" ? "stephen" : "person";
    const tools = (t.tool_calls ?? []).map((c) => ({
      name: c.tool_name ?? "",
      params: params(c.params_as_json),
    }));
    const text = (t.message ?? "").trim();
    const last = turns.at(-1);
    if (last !== undefined && last.role === role) {
      last.text = [last.text, text].filter(Boolean).join(" ");
      last.tools.push(...tools);
    } else turns.push({ role, text, tools });
  }
  return turns;
};

/**
 * Turns from a transcript copied as text: one line per turn, "Agent:" or
 * "Stephen:" for him, anything else with a colon for the person. A line
 * of his that names a tool ("part", "readback", "end_call") counts as
 * that tool call.
 */
export const turnsOfText = (text: string): Turn[] => {
  const raw: RawTurn[] = [];
  for (const line of text.split(/\r?\n/u)) {
    const m = /^\s*([^:]{1,40}):\s*(.*)$/u.exec(line);
    if (m === null) {
      const last = raw.at(-1);
      if (last !== undefined && line.trim() !== "") last.message = `${last.message ?? ""} ${line.trim()}`;
      continue;
    }
    const who = m[1]!.trim().toLowerCase();
    const said = m[2]!;
    const agent = /agent|stephen|^ai$/u.test(who);
    const tool = /tool/u.test(who);
    if (tool || (agent && /\b(part|end_call|stop_for_now|not_the_person)\b/u.test(said) && said.length < 80)) {
      const name = /end_call|stop_for_now|not_the_person/u.exec(said)?.[0] ?? "part";
      const part = /week|anchor|story|steps|exceptions|numbers|result|you|readback/u.exec(said)?.[0];
      raw.push({ role: "agent", message: "", tool_calls: [{ tool_name: name, params_as_json: JSON.stringify(part ? { name: part } : {}) }] });
    } else raw.push({ role: agent ? "agent" : "user", message: said });
  }
  return turnsOf(raw);
};

const caseOf = (id: string | undefined): GroundCase => {
  const c = cases.find((x) => x.id === id);
  if (c === undefined) throw new Error(`Unknown case "${id}": anouk or mark.`);
  return c;
};

const read = (file: string): string | undefined =>
  existsSync(file) ? readFileSync(file, "utf-8") : undefined;

export const gradeRun = (c: GroundCase, file: string): Check[] => {
  const body = readFileSync(file, "utf-8");
  const turns = file.endsWith(".json") ? turnsOf(JSON.parse(body)) : turnsOfText(body);
  const base = file.replace(/\.(json|txt)$/u, "");
  const captured = gradeCaptureBySignals(c, turns);
  return [
    ...captured,
    ...gradeSummaryCoverage(c, turns, inSummary, captured),
    ...gradeReadbackCall(turns),
    ...gradeReadback(c, turns),
    ...gradeSaved(c, read(`${base}.saved.txt`), read(`${base}.shared.txt`)),
  ];
};

const report = (c: GroundCase, runs: Check[][]): string => {
  const rows = tally(runs);
  const lines = [
    `# Ground truth: ${c.variables.first_name} (${runs.length} runs)`,
    "",
    "| layer | fact | passed | hard fails |",
    "|---|---|---|---|",
    ...rows.map(
      (r) =>
        `| ${r.layer} | ${r.fact} | ${r.passed} of ${r.runs} | ${r.hardFails || ""} |`
    ),
    "",
    "A fact that fails every run is a prompt or product gap; one that fails some runs is model variance.",
    "",
    "## Failures",
  ];
  runs.forEach((run, i) => {
    for (const f of run.filter((x) => x.verdict === "fail")) {
      lines.push(`- run ${i + 1}, ${f.layer}${f.hard ? " (hard)" : ""}: ${f.fact ?? f.id}: ${f.why}`);
    }
  });
  return lines.join("\n");
};

const [command, id, ...files] = process.argv.slice(2);
if (command === "scenario") {
  const c = caseOf(id);
  console.log(
    [
      `# ElevenLabs simulation test: ${c.variables.first_name}`,
      "",
      "## Scenario (simulated user)",
      "",
      scenarioOf(c),
      "",
      "## Success condition",
      "",
      successOf(c),
      "",
      "## Dynamic variables",
      "",
      ...Object.entries(c.variables).map(([k, v]) => `- ${k}: ${v || "(empty)"}`),
      "",
      "Max turns: 50. Mock the client tools part, end_call, stop_for_now and not_the_person.",
    ].join("\n")
  );
} else if (command === "grade") {
  const c = caseOf(id);
  if (files.length === 0) throw new Error("Give one or more run files.");
  const runs = files.map((f) => gradeRun(c, f));
  console.log(report(c, runs));
  process.exitCode = runs.some((r) => r.some((x) => x.verdict === "fail" && x.hard)) ? 1 : 0;
} else {
  console.error("Usage: run.ts scenario <anouk|mark> | run.ts grade <anouk|mark> <run.json>...");
  process.exitCode = 2;
}
