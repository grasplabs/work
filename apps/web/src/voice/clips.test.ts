import { describe, expect, it } from "vite-plus/test";

import { clipsKept } from "./clips.ts";

// The lines Stephen says, fetched ahead (clips.ts). The ways it can fail,
// tried here:
//
// - More lines asked of the voice at once than it takes.
// - The line about to be said waiting behind the ones fetched ahead.
// - A line that could not be heard kept, so it is never heard.

/** Lines that come once the test lets them, and which were asked for, in turn. */
const linesAsked = () => {
  const clips = clipsKept<{ whole: boolean }>(({ whole }) => whole);
  const asked: string[] = [];
  const coming = new Map<string, PromiseWithResolvers<{ whole: boolean }>>();
  const get = async (key: string, now = false) =>
    await clips.get(
      key,
      async () => {
        asked.push(key);
        const answer = Promise.withResolvers<{ whole: boolean }>();
        coming.set(key, answer);
        return await answer.promise;
      },
      now
    );
  return {
    asked,
    hurry: clips.hurry,
    get,
    /** Line `key` comes, whole or not. */
    comes: (key: string, whole = true) => {
      coming.get(key)?.resolve({ whole });
    },
  };
};

describe("lines fetched ahead", () => {
  it("go two at a time, each once, and the next as one comes", async () => {
    const { asked, get, comes } = linesAsked();
    const first = get("one");
    const rest = [get("two"), get("three"), get("four"), get("one")];
    const atOnce = [...asked];
    comes("one");
    await first;
    // Asked just as a place comes free: the one that waited has it.
    rest.push(get("five"));
    comes("two");
    await rest[0];
    const later = [...asked];
    for (const key of ["three", "four"]) {
      comes(key);
    }
    await Promise.all(rest.slice(0, 4));

    expect({ atOnce, later, all: asked }).toStrictEqual({
      atOnce: ["one", "two"],
      later: ["one", "two", "three", "four"],
      all: ["one", "two", "three", "four", "five"],
    });
  });

  it("let the line about to be said go first, whether it waits its turn or is new", async () => {
    const { asked, get, hurry } = linesAsked();
    for (const key of ["one", "two", "three", "four", "five"]) {
      void get(key);
    }
    hurry("five");
    void get("four", true);
    void get("new", true);
    await Promise.resolve();

    expect(asked).toStrictEqual(["one", "two", "new", "five", "four"]);
  });

  it("are fetched again when they did not come whole, and only then", async () => {
    const { asked, get, comes } = linesAsked();
    const broken = get("one");
    comes("one", false);
    await broken;
    const again = get("one");
    comes("one");
    await again;
    await get("one");

    expect(asked).toStrictEqual(["one", "one"]);
  });
});
