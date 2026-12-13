import { describe, expect, it } from "vite-plus/test";

import {
  miniatureOf,
  parseSkillDoc,
  serializeSkillDoc,
  skillTitleOf,
} from "./parse-skill-doc.ts";
import { isSkillName, skillSlugOf, typedSkillName } from "./skill-name.ts";

// A skill's SKILL.md as the skills page reads and writes it: its fields
// from YAML frontmatter, its instructions after it, a card's miniature of
// them, and the fields written back over the frontmatter they came from.

const text = [
  "---",
  "name: quote-a-tender",
  'description: "When a tender: comes in"',
  "requires:",
  "  connections: [microsoft]",
  "  tools:",
  "    - users.sendMail",
  "---",
  "",
  "# Quoting a *tender*",
  "",
  "Read the [brief](https://example.com) first.",
  "",
  "1. Ask for the `deadline`",
  "2. Check the margin",
  "",
  "```",
  "code is left out",
  "```",
  "",
  "- One more",
  "- And another",
].join("\n");

describe("a skill's document", () => {
  it("reads its fields from the YAML, and its instructions after it", () => {
    expect(parseSkillDoc(text)).toStrictEqual({
      name: "quote-a-tender",
      description: "When a tender: comes in",
      body: text.slice(text.indexOf("# Quoting")),
      requires: {
        connections: ["microsoft"],
        tools: ["users.sendMail"],
      },
    });
  });

  it("reads a text with no frontmatter, or one that doesn't parse, as instructions alone", () => {
    expect({
      none: parseSkillDoc("Just steps."),
      broken: parseSkillDoc("---\nname: [unclosed\n---\nSteps."),
      wrongTypes: parseSkillDoc(
        "---\nname: 3\ndescription: [a]\nrequires: yes\n---\nSteps."
      ),
    }).toStrictEqual({
      none: {
        name: "",
        description: "",
        body: "Just steps.",
        requires: { connections: [], tools: [] },
      },
      broken: {
        name: "",
        description: "",
        body: "Steps.",
        requires: { connections: [], tools: [] },
      },
      wrongTypes: {
        name: "",
        description: "",
        body: "Steps.",
        requires: { connections: [], tools: [] },
      },
    });
  });

  it("writes its fields over the frontmatter it came from, keeping what the fields don't show, the description on one line", () => {
    const written = serializeSkillDoc(
      {
        name: "quote-a-tender",
        description: "When a tender\narrives: now",
        body: "\nNew steps.\n\n",
      },
      text
    );
    expect({
      written,
      again: parseSkillDoc(written),
    }).toStrictEqual({
      written: [
        "---",
        "name: quote-a-tender",
        'description: "When a tender arrives: now"',
        "requires:",
        "  connections: [ microsoft ]",
        "  tools:",
        "    - users.sendMail",
        "---",
        "",
        "New steps.",
        "",
      ].join("\n"),
      again: {
        name: "quote-a-tender",
        description: "When a tender arrives: now",
        body: "New steps.",
        requires: { connections: ["microsoft"], tools: ["users.sendMail"] },
      },
    });
  });

  it("writes a new skill's frontmatter with its name first", () => {
    expect(
      serializeSkillDoc({ name: "plan-a-trip", description: "Plan", body: "" })
    ).toBe("---\nname: plan-a-trip\ndescription: Plan\n---\n");
  });

  it("takes a miniature of the instructions: their heading, then their first lines, a list's items as bullets", () => {
    expect(miniatureOf(parseSkillDoc(text).body)).toStrictEqual({
      heading: "Quoting a tender",
      lines: [
        { kind: "prose", text: "Read the brief first." },
        { kind: "bullet", text: "Ask for the deadline" },
        { kind: "bullet", text: "Check the margin" },
        { kind: "bullet", text: "One more" },
      ],
    });
  });

  it("takes a miniature with no heading from instructions that don't start with one", () => {
    expect(miniatureOf("Book the train.\n\n## Then\n\nPack.", 2)).toStrictEqual(
      {
        heading: null,
        lines: [
          { kind: "prose", text: "Book the train." },
          { kind: "prose", text: "Then" },
        ],
      }
    );
  });
});

describe("a skill's name", () => {
  it("is made from any words, as the format allows", () => {
    expect({
      slug: skillSlugOf("  Wöchentlicher Report: één!  "),
      nothing: skillSlugOf("!!!"),
      typed: typedSkillName("-Weekly  report "),
      valid: ["plan-a-trip", "plan--a", "-plan", "Plan", ""].map(isSkillName),
    }).toStrictEqual({
      slug: "wochentlicher-report-een",
      nothing: "",
      typed: "weekly-report-",
      valid: [true, false, false, false, false],
    });
  });

  it("reads as a title on its card, its hyphens as spaces and its first letter a capital", () => {
    expect({
      slug: skillTitleOf("chase-missing-documents"),
      digits: skillTitleOf("q3-close"),
      one: skillTitleOf("onboarding"),
    }).toStrictEqual({
      slug: "Chase missing documents",
      digits: "Q3 close",
      one: "Onboarding",
    });
  });
});
