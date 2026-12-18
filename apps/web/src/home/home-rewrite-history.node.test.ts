import { describe, expect, it } from "vite-plus/test";

import { caretAfterUndo, typed } from "./home-rewrite-history.ts";
import type { Step } from "./home-rewrite-history.ts";

describe("Reply history", () => {
  it("groups typing word by word without joining it to the preceding rewrite", () => {
    const steps: readonly Step[] = [
      {
        kind: "rewritten",
        before: "Yes",
        picked: { start: 0, end: 3 },
        placed: { start: 0, end: 2 },
      },
    ];
    const space = typed(steps, "OK", "OK ");
    const first = typed(space, "OK ", "OK b");
    const word = typed(first, "OK b", "OK by");
    const more = typed(word, "OK by", "OK by ");
    expect(more.map((step) => step.before)).toStrictEqual([
      "Yes",
      "OK",
      "OK by",
    ]);
    expect(caretAfterUndo("OK by Monday", "OK by Friday")).toBe(9);
  });
});
