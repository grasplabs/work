import { describe, expect, it } from "vite-plus/test";

import type { Cite, Playbook } from "./teammates.ts";
import { closing, learned, lessonsOf, runsOf, write } from "./writing.ts";

const playbook: Playbook = {
  name: "How we answer",
  version: 3,
  rules: [
    {
      id: "open",
      text: "Open with",
      phrase: "Thanks, {first name}.",
      since: 1,
    },
    { id: closing, text: "End with", phrase: "Let me know.", since: 3 },
  ],
  history: [],
};

const paragraphs = [
  [
    { key: "open", about: "the opening", words: "" },
    { key: "price", about: "the price", words: "It costs 10 euros." },
  ],
  [{ key: closing, about: "the last line", words: "" }],
];

const replyTo = (name: string, by = playbook) =>
  write(paragraphs, by, { fills: { "first name": name }, cites: [] });

const taught = (edited: string) =>
  learned(playbook, lessonsOf(replyTo("Ann"), edited, playbook), {
    at: "2026-12-18T10:00:00Z",
    by: "Ruben",
  });

describe("what a teammate learns from an edit", () => {
  it("learns nothing from the same words with other room between them", () => {
    expect(
      lessonsOf(
        replyTo("Ann"),
        "Thanks, Ann.\nIt costs 10 euros.\n\n\nLet me know.",
        playbook
      )
    ).toStrictEqual([]);
  });

  it.each([
    {
      edit: "a line changed, the customer's name kept a name",
      to: "Good to hear from you, Ann. It costs 10 euros.\n\nLet me know.",
      next: "Good to hear from you, Bo. It costs 10 euros.\n\nLet me know.",
    },
    {
      edit: "a line of its own words changed",
      to: "Thanks, Ann. The price is 10 euros.\n\nLet me know.",
      next: "Thanks, Bo. The price is 10 euros.\n\nLet me know.",
    },
    {
      edit: "a line taken out",
      to: "Thanks, Ann. It costs 10 euros.",
      next: "Thanks, Bo. It costs 10 euros.",
    },
    {
      edit: "a line added",
      to: "Thanks, Ann. It costs 10 euros.\n\nShipping is free. Let me know.",
      next: "Thanks, Bo. It costs 10 euros.\n\nShipping is free. Let me know.",
    },
  ])("writes the next reply with $edit", ({ to, next }) => {
    const by = taught(to);
    expect(by.version).toBe(4);
    expect(replyTo("Bo", by).text).toBe(next);
  });
});

const cite = (words: string): Cite => ({
  id: words,
  kind: "brain",
  words,
  says: words,
  where: "Brain",
  from: "a page",
});

describe("what a reply rests on", () => {
  it("lights each fact where it stands, and none whose words were edited away", () => {
    const runs = runsOf("In 4 hours, for 10 euros.", [
      cite("10 euros"),
      cite("4 hours"),
      cite("8%"),
    ]);
    expect(runs.map(({ text }) => text).join("")).toBe(
      "In 4 hours, for 10 euros."
    );
    expect(runs.flatMap(({ cite: on }) => on?.words ?? [])).toStrictEqual([
      "4 hours",
      "10 euros",
    ]);
  });
});
