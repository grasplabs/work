/**
 * Stephen's turns against the screen's and the tools' contracts, on any
 * transcript, with no model (Phase 2). Hard rules break the product;
 * soft signals are logged.
 *
 *   node scripts/stephen-ground-truth/check.ts <transcript>...   (.json or .txt, as run.ts reads them)
 *
 * Hard:
 * - a standard turn has exactly one "?", on its last sentence, and that
 *   question is at most 15 words (the read-back and the goodbye are exempt);
 * - part(readback) is called once, and before any summary;
 * - end_call, stop_for_now and not_the_person: at most one of them, only
 *   as the last thing, after a closing line without a question;
 * - in another language, the read-back intro has that language's word for
 *   "summary" and not the English one.
 * Soft:
 * - words the prompt avoids (workflow, process, automation, handoff,
 *   solution, platform), which he may still use when they mirror the person;
 * - his own name in front of a line ("Stephen: ...");
 * - two questions joined by "and"; long turns.
 */
import { readFileSync } from "node:fs";

import { sentences } from "./grade.ts";
import type { Turn } from "./grade.ts";
import { turnsOf, turnsOfText } from "./run.ts";

export interface Finding {
  rule: string;
  hard: boolean;
  turn: number;
  text: string;
}

const closing = /sound like a good summary|samenvatting|zusammenfassung|résumé|resumen/iu;
const summaryWord: Record<string, RegExp> = {
  nl: /samenvatting/iu,
  de: /zusammenfassung/iu,
  fr: /résumé/iu,
  es: /resumen/iu,
};
const jargon = /\b(workflows?|process(?:es)?|automation|automate|handoffs?|hand-offs?|solutions?|platforms?)\b/iu;
const terminalTools = new Set(["end_call", "stop_for_now", "not_the_person"]);

const words = (s: string): number => s.split(/\s+/u).filter(Boolean).length;

/** Whether a turn is the read-back (a summary with the closing question). */
const isSummary = (t: Turn): boolean =>
  t.role === "stephen" && closing.test(t.text) && sentences(t.text).length >= 5;

export const check = (turns: Turn[], language = "en"): Finding[] => {
  const out: Finding[] = [];
  const add = (rule: string, hard: boolean, turn: number, text: string) =>
    out.push({ rule, hard, turn, text: text.slice(0, 140) });
  const lastStephen = turns.map((t) => t.role).lastIndexOf("stephen");
  const terminal = turns.findIndex(
    (t) => t.role === "stephen" && t.tools.some((c) => terminalTools.has(c.name))
  );

  turns.forEach((t, i) => {
    if (t.role !== "stephen" || t.text === "") return;
    const said = t.text.replace(/^\(.*?\)\s*/u, "");
    if (/(^|\s)Stephen:/u.test(t.text)) add("own name in front of a line", false, i, said);
    if (jargon.test(said)) add(`avoided word "${jargon.exec(said)?.[0]}"`, false, i, said);
    if (words(said) > 45 && !isSummary(t)) add("long turn (over 45 words)", false, i, said);
    const goodbye = terminal !== -1 && i >= terminal - 1 && !said.includes("?");
    if (isSummary(t) || goodbye || i === lastStephen) return;
    const marks = (said.match(/\?/gu) ?? []).length;
    const all = sentences(said);
    const last = all.at(-1) ?? "";
    if (marks === 0) add("no question in the turn", true, i, said);
    else if (marks > 1) add("more than one question mark", true, i, said);
    else if (!last.endsWith("?")) add("question is not the last sentence", true, i, said);
    else if (words(last) > 15) add(`question over 15 words (${words(last)})`, true, i, last);
    if (marks === 1 && /,\s*and\s+(who|what|where|when|how|which|why|do|does|is|are)\b/iu.test(last))
      add("two questions joined by \"and\"", false, i, last);
  });

  // part(readback): once, before the first summary.
  const firstSummary = turns.findIndex(isSummary);
  const readbacks = turns.flatMap((t, i) =>
    t.tools
      .filter(
        (c) =>
          c.name === "part" &&
          (Object.values(c.params).includes("readback") || Object.keys(c.params).length === 0)
      )
      .map(() => i)
  );
  if (firstSummary !== -1) {
    if (readbacks.length === 0) add("summary without part(readback)", true, firstSummary, turns[firstSummary]!.text);
    else if (readbacks[0]! > firstSummary) add("part(readback) after the summary", true, readbacks[0]!, "");
    if (readbacks.length > 1) add(`part(readback) called ${readbacks.length} times`, true, readbacks[1]!, "");
    const intro = sentences(turns[firstSummary]!.text).slice(0, 3).join(" ");
    if (language !== "en") {
      if (!summaryWord[language]?.test(intro)) add(`no "${summaryWord[language]?.source}" in the read-back intro`, true, firstSummary, intro);
      if (/\bsummary\b/iu.test(intro)) add("English \"summary\" in the read-back intro", true, firstSummary, intro);
    }
  }

  // Terminal tools: one kind, last, after a line without a question.
  const used = turns.flatMap((t, i) => t.tools.filter((c) => terminalTools.has(c.name)).map((c) => ({ i, name: c.name })));
  if (new Set(used.map((u) => u.name)).size > 1) add(`mixed closing tools: ${[...new Set(used.map((u) => u.name))].join(", ")}`, true, used[0]!.i, "");
  for (const u of used) {
    const after = turns.slice(u.i + 1).some((t) => t.role === "stephen" && t.text !== "");
    if (after) add(`${u.name} before his last line`, true, u.i, "");
    const before = turns.slice(0, u.i + 1).reverse().find((t) => t.role === "stephen" && t.text !== "");
    if (before === undefined || before.text.includes("?")) add(`${u.name} without a goodbye first`, true, u.i, before?.text ?? "");
  }
  return out;
};

const languageOf = (file: string): string =>
  /[-_.](nl|de|fr|es)[-_.]/u.exec(file)?.[1] ?? "en";

if (process.argv[1]?.endsWith("check.ts")) {
  const files = process.argv.slice(2);
  let hard = 0;
  const totals = new Map<string, number>();
  for (const file of files) {
    const body = readFileSync(file, "utf-8");
    const turns = file.endsWith(".json") ? turnsOf(JSON.parse(body)) : turnsOfText(body);
    const found = check(turns, languageOf(file));
    console.log(`\n## ${file.split("/").at(-1)}: ${found.filter((f) => f.hard).length} hard, ${found.filter((f) => !f.hard).length} soft`);
    for (const f of found) {
      console.log(`- ${f.hard ? "HARD" : "soft"} turn ${f.turn}: ${f.rule}${f.text ? ` — "${f.text}"` : ""}`);
      totals.set(`${f.hard ? "HARD" : "soft"} ${f.rule.replace(/\(\d+\)|"[^"]*"/gu, "").trim()}`, (totals.get(`${f.hard ? "HARD" : "soft"} ${f.rule.replace(/\(\d+\)|"[^"]*"/gu, "").trim()}`) ?? 0) + 1);
      if (f.hard) hard++;
    }
  }
  console.log("\n## Totals");
  for (const [rule, n] of [...totals].sort((a, b) => b[1] - a[1])) console.log(`- ${rule}: ${n}`);
  process.exitCode = hard > 0 ? 1 : 0;
}
