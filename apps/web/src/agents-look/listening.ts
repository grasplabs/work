import { customers } from "./company-mail.ts";
import type { Customer } from "./company-mail.ts";
import { findFor, speaksOf } from "./drafting.ts";
import type { Fact } from "./knowledge.ts";
import type { Playbook, Rule, RuleChange } from "./teammates.ts";
import { closing } from "./writing.ts";

// What a person means as they write to a teammate of the preview: a rule
// from now on, a letter to a customer, a question the Brain can answer, how
// things stand, or thanks. Plain word matching, where core asks a model. Pure.

export type Meant =
  | { kind: "teach"; change: RuleChange }
  | { kind: "write"; customer: Customer }
  | { kind: "ask"; known: readonly Fact[] }
  | { kind: "status" }
  | { kind: "thanks" }
  | { kind: "unclear" };

const teaches =
  /^\s*(?:please\s+|and\s+|ok(?:ay)?,?\s+)?(?:always|never|from now on|do not|don['’]t|stop|keep|make sure|sign|end|start|open)\b/iu;

const quoted = /["“”'‘](?<words>[^"“”]+)["“”'’]/u;

/** A person's sentence as a line of a playbook: "Keep replies under 3 sentences." */
const lineOf = (text: string): string => {
  const said = text
    .trim()
    .replace(/^(?:please|and|ok(?:ay)?)[,\s]+/iu, "")
    .replace(/^from now on[,\s]+/iu, "")
    .replace(/^always\s+/iu, "")
    .replace(/[\s.!]+$/u, "");
  return `${said.charAt(0).toUpperCase()}${said.slice(1)}.`;
};

/** The line a person's sentence stands for, in place of the one it changes or as a new one. */
const changeOf = (text: string, playbook: Playbook): RuleChange => {
  const since = playbook.version + 1;
  const words = quoted.exec(text)?.groups?.words;
  const place = [
    { id: "open", text: "Open with", meant: /\b(?:open|start|begin)\b/iu },
    { id: closing, text: "End with", meant: /\b(?:end|close|sign)\b/iu },
  ].find(({ meant }) => meant.test(text));
  if (words !== undefined && place !== undefined) {
    return {
      before: playbook.rules.find(({ id }) => id === place.id),
      after: { id: place.id, text: place.text, phrase: words, since },
    };
  }
  const about = /\bsentences?\b/iu;
  const before = about.test(text)
    ? playbook.rules.find((rule) => about.test(rule.text))
    : undefined;
  const after: Rule = {
    id: before?.id ?? `said-${since}`,
    text: lineOf(text),
    since,
  };
  return { before, after };
};

export const meantBy = (text: string, playbook: Playbook): Meant => {
  if (teaches.test(text)) {
    return { kind: "teach", change: changeOf(text, playbook) };
  }
  const customer = customers.find(({ names }) => speaksOf(text, names));
  if (
    customer !== undefined &&
    speaksOf(text, [
      "follow",
      "send",
      "write",
      "email",
      "mail",
      "draft",
      "reply",
      "nudge",
      "check in",
    ])
  ) {
    return { kind: "write", customer };
  }
  const { known } = findFor(text);
  if (known.length > 0) {
    return { kind: "ask", known };
  }
  if (
    speaksOf(text, ["status", "doing", "up to", "working on", "going", "today"])
  ) {
    return { kind: "status" };
  }
  return speaksOf(text, ["thank", "great", "nice", "perfect", "love", "good"])
    ? { kind: "thanks" }
    : { kind: "unclear" };
};
