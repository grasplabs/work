import { describe, expect, it } from "vite-plus/test";

import { meantSpan } from "./home-words-picked.ts";

/** What is meant when this much of a text is picked by hand. */
const pick = (text: string, part: string): string | undefined => {
  const start = text.indexOf(part);
  const span = meantSpan(text, { start, end: start + part.length });
  return span && text.slice(span.start, span.end);
};

describe("the words a pick means", () => {
  it.each([
    ["We meet at 10:00 today", "0:0", "10:00"],
    ["It costs €4,800 in all", "4,8", "€4,800"],
    ["Invoice 2026-118 is paid", "118", "2026-118"],
    ["Up 8% this year", "8", "8%"],
    ["Zoë’s café is open", "af", "café"],
    ["Zoë’s café is open", "oë", "Zoë’s"],
    ["Met Ömer gesproken", "mer", "Ömer"],
    ["A well-known name", "known", "well-known"],
    ["One, two", " two", "two"],
    ["First one. Second one.", "econd on", "Second one."],
    ["First one. Second one.", "one", "one"],
  ])("in %j, %j means %j", (text, part, whole) => {
    expect(pick(text, part)).toBe(whole);
  });

  it("leaves gaps alone to be filled before expanding to punctuation", () => {
    expect(pick("[start date].", "[start date]")).toBeUndefined();
    expect(pick("[name] [date]", "[name] [date]")).toBeUndefined();
  });

  it("means nothing by spaces alone", () => {
    expect(pick("One  two", "  ")).toBeUndefined();
  });
});
