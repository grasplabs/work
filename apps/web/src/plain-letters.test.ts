import { describe, expect, it } from "vite-plus/test";

import { folded } from "./plain-letters.ts";

describe(folded, () => {
  it.each([
    ["Zürich", "zurich"],
    ["\uFB01nance", "finance"],
  ])("reads %s as %s", (text, plain) => {
    expect(folded(text)).toBe(plain);
  });
});
