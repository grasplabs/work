import { describe, expect, it, vi } from "vite-plus/test";

import { withRecallClock } from "./teams-door.ts";
import { stopIfEnded } from "./test-attempts.ts";

// What a test cut off at its timeout leaves going, as these two tests
// stage it in order: the first starts work it doesn't wait for, as a
// timed-out test doesn't, and the next lets that work go on.
const goOn = Promise.withResolvers<null>();
let leftGoing: Promise<void> = Promise.resolve();

describe("work a test left going", () => {
  it("starts work its test doesn't wait for, which may ask while its test runs", () => {
    leftGoing = withRecallClock(async () => {
      await goOn.promise;
      stopIfEnded();
    });
    expect(vi.isFakeTimers()).toBeTruthy();
    // Read by the next test: no rejection of it goes unheard meanwhile.
    leftGoing.catch(() => null);
    // Its own test, still running, may ask.
    expect(stopIfEnded).not.toThrow();
  });

  it("stops at its next ask of shared state once the test that started it ended", async () => {
    // The old clock must be gone even while the turn is pending. When
    // it finally settles, it must leave this test's clock alone.
    const leaked = vi.isFakeTimers();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    try {
      goOn.resolve(null);
      await expect(leftGoing).rejects.toThrow(
        "The test this work belongs to has ended"
      );
      expect({ leaked, laterClock: vi.isFakeTimers() }).toStrictEqual({
        leaked: false,
        laterClock: true,
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
