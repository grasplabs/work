import { describe, expect, it } from "vite-plus/test";

import type { InterviewFact } from "../src/interview-links.ts";
import { readBackParts } from "../src/interview-story.ts";

// The order what was written down is summed up in (src/interview-story.ts):
// pure logic, so tested on its own. Ported with the rules from the
// prototype (grasplabs/prototype, packages/grasp: the read-back in
// src/lib/interview-turn.test.ts).

const fact = (
  id: string,
  tag: InterviewFact["tag"],
  more: Partial<InterviewFact> = {}
): InterviewFact => ({ id, tag, text: id, record: id, ...more });

const ids = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, index) => `${prefix}${index + 1}`);

const idsOf = (parts: ReturnType<typeof readBackParts>) =>
  parts.map((part) => part.facts.map(({ id }) => id));

describe("the read-back", () => {
  it("is one summary, in the order of the interview: their week, the steps, what goes differently, the numbers, then AI", () => {
    const parts = readBackParts([
      ...ids("n", 4).map((id) => fact(id, "number")),
      fact("a", "ai"),
      ...ids("s", 5).map((id) => fact(id, "step")),
      ...ids("e", 4).map((id) => fact(id, "exception")),
      fact("t", "task"),
    ]);
    expect({
      groups: parts.map(({ group }) => group),
      ids: idsOf(parts),
    }).toStrictEqual({
      groups: ["together"],
      ids: [["t", ...ids("s", 5), ...ids("e", 4), ...ids("n", 4), "a"]],
    });
  });

  it("is never split, however much was written down", () => {
    const parts = readBackParts(
      Array.from({ length: 30 }, (_, index) => fact(`s${index}`, "step"))
    );
    expect({
      count: parts.length,
      group: parts[0]?.group,
      lines: parts[0]?.facts.length,
    }).toStrictEqual({ count: 1, group: "steps", lines: 30 });
  });

  it("reads a wish with their recurring work, and with what they said about AI when they named none", () => {
    const tagsOf = (tags: InterviewFact["tag"][]) =>
      readBackParts([
        fact("s", "step"),
        ...tags.map((tag, index) => fact(`f${index}`, tag)),
      ])[0]?.facts.map(({ tag }) => tag);
    expect({
      own: tagsOf(["ai", "wish", "task"]),
      lead: tagsOf(["wish", "ai"]),
    }).toStrictEqual({
      own: ["wish", "task", "step", "ai"],
      lead: ["step", "wish", "ai"],
    });
  });

  it("reads what the person added while reading back after the rest", () => {
    const parts = readBackParts([
      fact("j", "step", { pin: 0 }),
      ...["a", "b"].map((id) => fact(id, "step")),
      fact("f", "number"),
    ]);
    expect(idsOf(parts)).toStrictEqual([["a", "b", "f", "j"]]);
  });

  it("has nothing to read when nothing was written down", () => {
    expect(readBackParts([])).toStrictEqual([]);
  });

  it("does not read again what was agreed to before: back to add something, only what is new", () => {
    const parts = readBackParts([
      fact("a", "step", { agreed: true }),
      fact("b", "number", { agreed: true }),
      fact("c", "step"),
    ]);
    expect(idsOf(parts)).toStrictEqual([["c"]]);
  });
});
