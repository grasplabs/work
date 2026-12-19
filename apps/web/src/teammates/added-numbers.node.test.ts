import { describe, expect, it } from "vite-plus/test";

import { addedNumbers } from "./added-numbers.ts";

describe("the numbers someone put in a draft", () => {
  it.each([
    ["Valid for 30 days.", ["Valid for 14 days."], ["30"]],
    ["It costs €5,400.00 for 12.", ["12 × €450.00 = €5,400.00"], []],
    ["Call at 14:30, or at 14:30 tomorrow.", ["Call me"], ["14:30"]],
    ["No numbers at all", ["12"], []],
  ])("in %j are those that nothing it had holds", (text, known, added) => {
    expect(addedNumbers(text, known)).toStrictEqual(added);
  });
});
