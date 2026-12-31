import { describe, expect, it } from "vite-plus/test";

import { brainPagePartSchema } from "../src/brain-sync.ts";

/** A part of a page of the Brain's, its stream and `more` among `fields`. */
const part = (fields: Record<string, unknown>) => ({
  sequence: 4,
  part: 1,
  parts: 1,
  records: [],
  deleted: [],
  complete: false,
  source: "0b9e3a52-4c4f-4d3a-9a51-6f1f3c0f2b11",
  ...fields,
});

describe("a part of a page of the Brain's", () => {
  it("says which stream it was read from and whether more of it follow, a listing's end with no records too", () => {
    expect(
      [
        part({ stream: "listing", more: false }),
        part({ stream: "listing", more: false, complete: true }),
        part({
          stream: "changes",
          more: true,
          records: [{ id: "n1", title: "Note" }],
        }),
        part({ stream: "deletions", more: false, deleted: ["n2"] }),
      ].map((each) => brainPagePartSchema.safeParse(each).success)
    ).toStrictEqual([true, true, true, true]);
  });

  it("refuses a part that leaves out its stream, whether more follow, whether it ends a complete listing or its source, or names a stream core isn't told", () => {
    expect(
      [
        part({ more: false }),
        part({ stream: "listing" }),
        part({ stream: "relist", more: false }),
        part({ stream: "listing", more: "no" }),
        part({ stream: "listing", more: false, source: undefined }),
        part({ stream: "listing", more: false, source: "a source" }),
        part({ stream: "listing", more: false, complete: undefined }),
      ].map((each) => brainPagePartSchema.safeParse(each).success)
    ).toStrictEqual([false, false, false, false, false, false, false]);
  });
});
