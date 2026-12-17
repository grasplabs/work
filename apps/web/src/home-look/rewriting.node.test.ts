import { describe, expect, it } from "vite-plus/test";

import { items } from "./fixtures.ts";
import { rewrite } from "./rewriting.ts";
import type { Tone } from "./rewriting.ts";

const drafts = items.flatMap((item) => {
  if (item.kind === "teammate") {
    return item.actions.flatMap(({ id, change }) =>
      change.kind === "mail"
        ? [[`${item.name}, ${id}`, change.text] as const]
        : []
    );
  }
  return (item.kind === "bundle" ? item.drafts : [item]).flatMap(
    ({ from, angles }) =>
      angles.map(({ label, draft }) => [`${from}, ${label}`, draft] as const)
  );
});

/** What a person commits to by sending it: each time, amount, number and page. */
const facts = (text: string): string[] =>
  (text.match(/€?\d+(?:[.,:-]\d+)*%?/gu) ?? []).toSorted();

const said = (words: string, ask: Parameters<typeof rewrite>[1]): string => {
  const rewritten = rewrite(words, ask);
  return "words" in rewritten ? rewritten.words : words;
};

describe("a rewrite", () => {
  it.each(drafts)("shortens without losing a fact: %s", (_, draft) => {
    for (const before of [
      undefined,
      "longer",
      "casual",
      "formal",
      "warmer",
      "direct",
    ] as const) {
      const from = before === undefined ? draft : said(draft, { tone: before });
      const shorter = said(from, { tone: "shorter" });
      expect(shorter.length).toBeLessThanOrEqual(from.length);
      expect(facts(shorter)).toStrictEqual(facts(from));
    }
  });

  it.each(drafts)("lengthens without making up a fact: %s", (_, draft) => {
    const longer = said(draft, { instruction: "longer" });
    expect(longer.length).toBeGreaterThan(draft.length);
    expect(facts(longer)).toStrictEqual(facts(draft));
    const back = said(longer, { tone: "shorter" });
    expect(back.length).toBeLessThanOrEqual(draft.length);
  });

  it("asks for a whole sentence before it makes one longer", () => {
    expect(
      rewrite("the order form", { instruction: "longer" })
    ).not.toHaveProperty("words");
  });

  it("never cuts a refusal or a condition", () => {
    for (const words of [
      "Thank you for arranging this, but let's not go ahead.",
      "We can start on Monday, unless the permit is late.",
    ]) {
      expect(said(words, { tone: "shorter" })).toMatch(
        /not go ahead|unless the permit is late/u
      );
    }
  });

  it.each<[string, Tone]>([
    ["less formal", "casual"],
    ["make it shorter", "shorter"],
    ["less wordy", "shorter"],
    ["longer", "longer"],
    ["add more detail", "longer"],
    ["less detailed", "shorter"],
  ])("takes %j as a tone", (instruction, tone) => {
    const [first] = drafts;
    const draft = first?.[1] ?? "";
    expect(rewrite(draft, { instruction })).toStrictEqual(
      rewrite(draft, { tone })
    );
  });

  it("changes one thing to another as asked, and nothing else", () => {
    expect(
      rewrite("See you at 10:00 on Monday.", {
        instruction: "change Monday to Tuesday",
      })
    ).toStrictEqual({ words: "See you at 10:00 on Tuesday." });
  });

  it.each([
    "translate to French",
    "shorter but mention the discount",
    "change Friday to Tuesday",
  ])("says so when it can't do %j", (instruction) => {
    const answer = rewrite("See you at 10:00 on Monday.", { instruction });
    expect(answer).not.toHaveProperty("words");
    expect(answer).toHaveProperty("why");
  });
});
