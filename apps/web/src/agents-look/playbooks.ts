import type { Playbook, Rule, RuleChange } from "./teammates.ts";
import { closing, ruleLine } from "./writing.ts";

// The playbooks the preview starts with, and what its reading of one needs.

const day = 24 * 60;

/** A line of a first playbook. The last line of a reply has an ID of its own (writing.ts). */
export const ruleOf = (id: string, text: string, phrase?: string): Rule => ({
  id: id === "close" ? closing : id,
  text,
  ...(phrase === undefined ? {} : { phrase }),
  since: 1,
});

export const playbookOf = (
  name: string,
  rules: readonly Rule[],
  { at, by }: { at: (minutes: number) => string; by: string }
): Playbook => ({
  name,
  version: 1,
  rules,
  history: [{ number: 1, at: at(12 * day), by, changes: [] }],
});

/** A playbook as one text, a line for each rule. */
export const playbookText = ({ rules }: Pick<Playbook, "rules">): string =>
  rules.map(ruleLine).join("\n");

const fixedWords = /^(?<text>.+?): “(?<phrase>.*)”$/u;

/**
 * What changed as a person wrote the whole playbook anew: a line whose
 * words before its colon stayed is the same line, any other is a new one.
 */
export const rewritten = (
  playbook: Playbook,
  text: string
): { rules: readonly Rule[]; changes: readonly RuleChange[] } => {
  const since = playbook.version + 1;
  const changes: RuleChange[] = [];
  const rules = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .map((line, index): Rule => {
      const same = playbook.rules.find((rule) => ruleLine(rule) === line);
      if (same !== undefined) {
        return same;
      }
      const words = fixedWords.exec(line)?.groups;
      const before = playbook.rules.find(
        (rule) => rule.phrase !== undefined && rule.text === words?.text
      );
      const after: Rule = {
        id: before?.id ?? `said-${since}-${index}`,
        text: words?.text ?? line,
        ...(words?.phrase === undefined ? {} : { phrase: words.phrase }),
        since,
      };
      changes.push({ before, after });
      return after;
    });
  return { rules, changes };
};

const counts: Readonly<Record<string, number>> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
};

/** The most sentences a line allows: "under 3 sentences" is two; undefined when it names none. */
const limitIn = (text: string): number | undefined => {
  const found =
    /(?<under>under|below|fewer than|less than)?\s*\b(?<count>\d+|one|two|three|four|five|six|seven|eight)\s+(?:short\s+)?sentences?\b/iu.exec(
      text
    )?.groups;
  if (found?.count === undefined) {
    return undefined;
  }
  const count = counts[found.count.toLowerCase()] ?? Number(found.count);
  return Math.max(1, found.under === undefined ? count : count - 1);
};

/** The most sentences a reply by this playbook has, by the line taught last. */
export const sentenceLimit = ({ rules }: Playbook): number | undefined =>
  rules
    .toSorted((a, b) => b.since - a.since)
    .map(({ text }) => limitIn(text))
    .find((limit) => limit !== undefined);
