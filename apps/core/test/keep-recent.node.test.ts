import { describe, expect, it } from "vite-plus/test";

import { keepRecent, readRecent } from "../src/platform/keep-recent.ts";

describe("a cache of the most recently used", () => {
  it("drops what was used least recently, never what was just asked for", () => {
    const cache = new Map<string, number>();
    keepRecent(cache, 2, "busy", 1);
    keepRecent(cache, 2, "quiet", 2);

    const busy = readRecent(cache, "busy");
    keepRecent(cache, 2, "new", 3);

    expect({ busy, kept: [...cache] }).toStrictEqual({
      busy: 1,
      kept: [
        ["busy", 1],
        ["new", 3],
      ],
    });
  });
});
