import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { cancelAction } from "../src/channels/cards.tsx";
import { withRecallClock } from "./recall-clock.ts";
import { requestsSettled } from "./teams-door.ts";
import { stopIfEnded } from "./test-attempts.ts";

// What a test cut off at its timeout leaves going, as these two tests
// stage it in order: the first starts work it doesn't wait for, as a
// timed-out test doesn't, and the next lets that work go on.
const goOn = Promise.withResolvers<null>();
let lateEntry: Promise<null> = Promise.resolve(null);
let polling: Promise<void> = Promise.resolve();
let leftGoing: Promise<void> = Promise.resolve();

describe("work a test left going", () => {
  it("starts work its test doesn't wait for, which may ask while its test runs", async () => {
    await env.DB.prepare(
      "INSERT INTO stephen_requests (id, day, place, person_id, kind, outcome, tools, missing) VALUES ('teams:waiting', '2026-10-01', 'teams', 'person-ann', 'changed', 'stopped', '[]', '[]')"
    ).run();
    const checkingCard = Promise.withResolvers<null>();
    polling = requestsSettled(["teams:waiting"], async () => {
      checkingCard.resolve(null);
      await goOn.promise;
      return [cancelAction];
    });
    polling.catch(() => null);
    await checkingCard.promise;
    const sendAgain = async () =>
      await withRecallClock(async () => await checkingCard.promise);
    const startLater = async () => {
      await goOn.promise;
      return await sendAgain();
    };
    lateEntry = startLater();
    lateEntry.catch(() => null);
    leftGoing = withRecallClock(async () => {
      expect(vi.isFakeTimers()).toBeFalsy();
      using _recall = env.TEST_RECALL_CLOCK?.();
      await goOn.promise;
    });
    expect(vi.isFakeTimers()).toBeTruthy();
    // Read by the next test: no rejection of it goes unheard meanwhile.
    leftGoing.catch(() => null);
    // Its own test, still running, may ask.
    expect(stopIfEnded).not.toThrow();
    await expect(sendAgain()).rejects.toThrow("overlapping recall clocks");
  });

  it("stops at its next ask of shared state once the test that started it ended", async () => {
    // The old clock must be gone even while the turn is pending. When
    // it finally settles, it must leave this test's clock alone.
    const leaked = vi.isFakeTimers();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    try {
      goOn.resolve(null);
      const ended = "The test this work belongs to has ended";
      await expect.soft(leftGoing).rejects.toThrow(ended);
      await expect.soft(polling).rejects.toThrow(ended);
      await expect.soft(lateEntry).rejects.toThrow(ended);
      expect({ leaked, laterClock: vi.isFakeTimers() }).toStrictEqual({
        leaked: false,
        laterClock: true,
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
