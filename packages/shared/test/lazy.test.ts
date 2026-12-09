import { describe, expect, it } from "vite-plus/test";

import { lazyPromise } from "../src/lazy.ts";

describe("a value made once and kept", () => {
  it("is made again by the next ask once making it failed, then kept", async () => {
    let made = 0;
    const read = lazyPromise(async () => {
      made += 1;
      if (made === 1) {
        throw new Error("Storage can't be read now.");
      }
      return await Promise.resolve(`read ${made}`);
    });
    const first = await read().catch((error: unknown) =>
      error instanceof Error ? error.message : "failed"
    );

    expect({
      first,
      second: await read(),
      third: await read(),
      made,
    }).toStrictEqual({
      first: "Storage can't be read now.",
      second: "read 2",
      third: "read 2",
      made: 2,
    });
  });
});
