import type { I18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import type { AgentTemplate } from "./agent-templates.ts";

// The harness every agent's instructions are written in (Ruben, 19 Nov
// 2026: "really descriptive, easy-to-follow instructions"). Five parts,
// in the order an agent needs them: its goal in one line; what it looks
// at; its steps, in order; its rules, including when to do nothing and
// when to ask; and what it delivers, where and how it starts.

/** An agent's instructions, part by part, in the person's own words. */
interface Brief {
  goal: string;
  look: string[];
  steps: string[];
  rules: string[];
  deliver: string;
}

const briefParts = ["goal", "look", "steps", "rules", "deliver"] as const;
type BriefPart = (typeof briefParts)[number];

/** Each part's heading in the instructions, in the language they are written in. */
const briefHeadings = {
  goal: msg`Goal`,
  look: msg`What to look at`,
  steps: msg`Steps`,
  rules: msg`Rules`,
  deliver: msg`What to deliver`,
} as const;

/** A starting point's brief, in the person's language. */
export const briefOf = (template: AgentTemplate, i18n: I18n): Brief => ({
  goal: i18n._(template.brief.goal),
  look: template.brief.look.map((line) => i18n._(line)),
  steps: template.brief.steps.map((line) => i18n._(line)),
  rules: template.brief.rules.map((line) => i18n._(line)),
  deliver: i18n._(template.brief.deliver),
});

/** Lines as a Markdown list. */
const bullets = (lines: readonly string[]): string =>
  lines.map((line) => `- ${line}`).join("\n");

/** Lines as a numbered Markdown list. */
const numbered = (lines: readonly string[]): string =>
  lines.map((line, at) => `${String(at + 1)}. ${line}`).join("\n");

/** The brief as the one text core keeps: Markdown, a heading a part, empty parts left out. */
export const instructionsOf = (brief: Brief, i18n: I18n): string => {
  const heading = (part: BriefPart) => `## ${i18n._(briefHeadings[part])}`;
  const parts: [BriefPart, string][] = [
    ["goal", brief.goal.trim()],
    ["look", bullets(brief.look)],
    ["steps", numbered(brief.steps)],
    ["rules", bullets(brief.rules)],
    ["deliver", brief.deliver.trim()],
  ];
  return parts
    .filter(([, body]) => body !== "")
    .map(([part, body]) => `${heading(part)}\n${body}`)
    .join("\n\n");
};
