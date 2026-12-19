import type { GivenNumbers, Told } from "@grasp-os/shared/admin/org-record";
import { describe, expect, it } from "vite-plus/test";

import { fitsAWeek } from "../src/onboarding/brain-intake.ts";

// Someone's own count stands only when one person could do it in a working week, at the time
// they say one takes (src/onboarding/brain-intake.ts): a slip would size the work at hundreds of
// hours.

/** What someone told, as far as their own count and the time one takes go. */
const told = (busy: number, normal: number | null): Told => {
  const gave: GivenNumbers = {
    quiet: busy,
    busy,
    per: "week",
    takes: [null, normal, null],
  };
  return {
    start: false,
    steps: [],
    end: false,
    way: null,
    waits: [],
    differently: [],
    decides: false,
    own: false,
    ai: false,
    volume: [busy, busy],
    volumeOf: "me",
    takes: null,
    wrong: null,
    right: false,
    ask: false,
    next: false,
    example: null,
    term: false,
    out: [],
    stepMinutes: [],
    caseShares: [],
    gave,
  };
};

describe("someone's own count", () => {
  it("stands when it fits a working week, and not when it can't be done by one person", () => {
    expect({
      fits: fitsAWeek(told(40, 20), "week"),
      tooMany: fitsAWeek(told(400, 30), "week"),
      noTime: fitsAWeek(told(400, null), "week"),
    }).toStrictEqual({ fits: true, tooMany: false, noTime: true });
  });
});
