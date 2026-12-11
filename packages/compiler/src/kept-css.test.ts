import { describe, expect, it } from "vite-plus/test";

import { KeptCss } from "./kept-css.ts";

describe("the CSS a compiler isolate keeps", () => {
  it("keeps the most recent builds within their count and size, and none larger than one may be", () => {
    const kept = new KeptCss({ most: 3, totalChars: 10, buildChars: 6 });
    kept.keep("a", "aaa");
    kept.keep("b", "bbb");
    kept.keep("c", "ccc");
    // Asked for again, `a` is the most recent: `b` goes first.
    expect(kept.get("a")).toBe("aaa");
    kept.keep("d", "dd");
    const afterCount = {
      b: kept.get("b"),
      size: kept.size,
    };
    // Past the size together: the least recent go until it fits.
    kept.keep("e", "eeeeee");
    const afterSize = {
      c: kept.get("c"),
      a: kept.get("a"),
      d: kept.get("d"),
      e: kept.get("e"),
      size: kept.size,
    };
    // One build past its own bound is never kept, and drops what it replaces.
    kept.keep("d", "ddddddd");

    expect({
      afterCount,
      afterSize,
      tooLarge: kept.get("d"),
      size: kept.size,
    }).toStrictEqual({
      afterCount: { b: undefined, size: { builds: 3, chars: 8 } },
      afterSize: {
        c: undefined,
        a: undefined,
        d: "dd",
        e: "eeeeee",
        size: { builds: 2, chars: 8 },
      },
      tooLarge: undefined,
      size: { builds: 1, chars: 6 },
    });
  });
});
