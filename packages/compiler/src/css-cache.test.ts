import { describe, expect, it } from "vite-plus/test";

import { CssCache } from "./css-cache.ts";

describe("the CSS cache of a compiler isolate", () => {
  it("caches the most recent builds within their count and size, and none larger than one may be", () => {
    const cache = new CssCache({
      maxEntries: 3,
      maxTotalChars: 10,
      maxEntryChars: 6,
    });
    cache.set("a", "aaa");
    cache.set("b", "bbb");
    cache.set("c", "ccc");
    // Asked for again, `a` is the most recent: `b` goes first.
    expect(cache.get("a")).toBe("aaa");
    cache.set("d", "dd");
    const afterCount = {
      b: cache.get("b"),
      size: cache.size,
    };
    // Past the size together: the least recent go until it fits.
    cache.set("e", "eeeeee");
    const afterSize = {
      c: cache.get("c"),
      a: cache.get("a"),
      d: cache.get("d"),
      e: cache.get("e"),
      size: cache.size,
    };
    // One build past its own bound is never cached, and drops what it replaces.
    cache.set("d", "ddddddd");

    expect({
      afterCount,
      afterSize,
      tooLarge: cache.get("d"),
      size: cache.size,
    }).toStrictEqual({
      afterCount: { b: undefined, size: { entries: 3, chars: 8 } },
      afterSize: {
        c: undefined,
        a: undefined,
        d: "dd",
        e: "eeeeee",
        size: { entries: 2, chars: 8 },
      },
      tooLarge: undefined,
      size: { entries: 1, chars: 6 },
    });
  });
});
