import type { Playbook, Rule } from "./teammates.ts";
import { closing } from "./writing.ts";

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
