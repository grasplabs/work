import { describe, expect, it } from "vite-plus/test";

import { durationWords, ranWhen, tookMs } from "./runs-view.ts";

// What a row of Workflows › Runs says beside a run's name: when it started,
// how long ago while that is short and its date after, and how long it
// took. The clock is passed in.

const now = new Date("2026-12-12T12:00:00.000Z");

describe("when a run started", () => {
  it("is how long ago within the last day, and its date before that, with the year only where it isn't this one's", () => {
    expect([
      ranWhen("2026-12-12T11:59:40.000Z", now, "en"),
      ranWhen("2026-12-12T11:59:00.000Z", now, "en"),
      ranWhen("2026-12-12T11:55:00.000Z", now, "en"),
      ranWhen("2026-12-12T09:00:00.000Z", now, "en"),
      ranWhen("2026-12-09T11:15:00.000Z", now, "en"),
      ranWhen("2025-11-30T08:00:00.000Z", now, "en"),
    ]).toStrictEqual([
      "now",
      "1 min. ago",
      "5 min. ago",
      "3 hr. ago",
      "Dec 9",
      "Nov 30, 2025",
    ]);
  });
});

describe("how long a run took", () => {
  it("is said in its two largest units, the second left out where it is none, and in milliseconds under a second", () => {
    expect([
      durationWords(400, "en"),
      durationWords(12_000, "en"),
      durationWords(134_000, "en"),
      durationWords(3 * 3_600_000, "en"),
      durationWords(2 * 86_400_000 + 4 * 3_600_000 + 59_000, "en"),
    ]).toStrictEqual(["400ms", "12s", "2m 14s", "3h", "2d 4h"]);
  });

  it("is none while a run hasn't ended", () => {
    expect([
      tookMs({
        createdAt: "2026-12-04T23:30:00.000Z",
        endedAt: "2026-12-04T23:31:05.000Z",
      }),
      tookMs({ createdAt: "2026-12-04T23:30:00.000Z", endedAt: null }),
    ]).toStrictEqual([65_000, undefined]);
  });
});
