import { describe, expect, it } from "vite-plus/test";

import { recall, remember } from "../src/recent-cache.ts";

describe("a cache of the most recently used", () => {
  it("drops what was used least recently, never what was just asked for", () => {
    const cache = new Map<string, number>();
    remember(cache, 2, "busy", 1);
    remember(cache, 2, "quiet", 2);

    const busy = recall(cache, "busy");
    remember(cache, 2, "new", 3);

    expect({ busy, kept: [...cache] }).toStrictEqual({
      busy: 1,
      kept: [
        ["busy", 1],
        ["new", 3],
      ],
    });
  });
});
