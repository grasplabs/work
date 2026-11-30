import { describe, expect, it } from "vite-plus/test";

import { shownWordsOf, spokenOf } from "../src/onboarding/spoken-lines.ts";

// The accent tag a Dutch line is led by: sent to the voice, never shown.
describe("spoken lines", () => {
  it("leads a Dutch line with the Netherlands accent tag, and no other", () => {
    expect(spokenOf("Daar lees je alles terug.", "nl")).toBe(
      "[Netherlands Dutch accent] Daar lees je alles terug."
    );
    expect(spokenOf("You can read it all back.", "en")).toBe(
      "You can read it all back."
    );
  });

  it("drops the tag's words from the timed words, and only those", () => {
    const timed = ["[Netherlands", "Dutch", "accent]", "Daar", "lees"].map(
      (text, at) => ({ text, startMs: at, endMs: at })
    );
    expect(shownWordsOf(timed, "nl").map((word) => word.text)).toStrictEqual([
      "Daar",
      "lees",
    ]);
    const untagged = timed.slice(3);
    expect(shownWordsOf(untagged, "nl")).toStrictEqual(untagged);
    expect(shownWordsOf(timed, "en")).toStrictEqual(timed);
  });
});
