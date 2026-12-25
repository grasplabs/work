import { playbookParts } from "./playbook-parts.ts";
import type { Lesson } from "./teammates.ts";

// What a Soul's playbook says, compared in whole sentences.

const segments = new Intl.Segmenter("und", { granularity: "sentence" });
/** The sentences of `text`, none across two lines. */
export const sentencesOf = (text: string): string[] =>
  text
    .split(/\n+/u)
    .flatMap((line) =>
      [...segments.segment(line)].map(({ segment }) => segment.trim())
    )
    .filter((sentence) => sentence !== "");
/** The sentences of `text` as they are compared: with signs, as "5% off" isn't "€5 off". */
const lines = (text: string) =>
  `\n${sentencesOf(text)
    .map((sentence) =>
      (sentence.toLowerCase().match(/[\p{L}\p{N}]+|[\p{S}%]/gu) ?? []).join(" ")
    )
    .filter((words) => words !== "")
    .join("\n")}\n`;
/**
 * Whether `playbook` says `rule`, in whole sentences, whatever the case and
 * punctuation: "Never offer a discount" doesn't say "Offer a discount".
 */
export const holds = (playbook: string, rule: string): boolean =>
  lines(playbook).includes(lines(rule));
/**
 * Whether `playbook` is as its owner was told it would be: `rule` is in it,
 * and `replaces` gone, but for where the new words hold the old. A new rule
 * is for every reply, so what a skill or a note says of some isn't it yet.
 */
export const stands = (playbook: string, { rule, replaces }: Lesson): boolean =>
  replaces === null
    ? holds(playbookParts(playbook).rules, rule)
    : holds(playbook, rule) &&
      (holds(rule, replaces) || !holds(playbook, replaces));
