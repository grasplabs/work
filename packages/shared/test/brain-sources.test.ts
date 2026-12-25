import { describe, expect, it } from "vite-plus/test";

import { bothEnds } from "../src/brain-sources.ts";

describe(bothEnds, () => {
  it("keeps both ends within max, also when max is small or non-positive", () => {
    const text = "abcdefghij";
    expect([
      bothEnds(text, 10),
      bothEnds(text, 5),
      bothEnds(text, 3),
      bothEnds(text, 2),
      bothEnds(text, 1),
      bothEnds(text, 0),
      bothEnds(text, -3),
    ]).toStrictEqual(["abcdefghij", "ab…ij", "a…j", "ab", "a", "", ""]);
  });
});
