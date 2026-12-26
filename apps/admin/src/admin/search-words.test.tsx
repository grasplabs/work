import { describe, expect, it } from "vite-plus/test";

import { matches } from "./search-words.ts";

describe("what a search finds", () => {
  it("finds each word anywhere, in any order, whatever the case or accents", () => {
    const person = ["Renée José Smit", undefined, "Sales"];

    expect(
      ["", "  ", "renee", "JOSÉ", "sales smit", "smit legal"].map((query) =>
        matches(query, person)
      )
    ).toStrictEqual([true, true, true, true, true, false]);
  });
});
