import { describe, expect, it } from "vite-plus/test";

import { freshnessOf, isoWeekOf } from "../src/work-knowledge.ts";

// A sentence's week, as the Knowledge tab dates it instead of a day: the
// ISO week, whose Thursday decides the year it counts in.

describe(isoWeekOf, () => {
  it("dates a day by its ISO week", () => {
    expect(isoWeekOf("2026-10-14")).toBe("2026-W42");
    expect(isoWeekOf("2026-10-14T23:59:00Z")).toBe("2026-W42");
  });

  it("counts the days around new year in the year their Thursday is in", () => {
    // Thursday 1 January 2026 begins week 1; Monday 29 December 2025 is in it.
    expect(isoWeekOf("2025-12-29")).toBe("2026-W01");
    // Friday 1 January 2027 is in the last week of 2026.
    expect(isoWeekOf("2027-01-01")).toBe("2026-W53");
  });
});

// Whether what a piece of work rests on is old: decided by the newest
// week alone, once all of it ended more than 180 days ago, so it never
// tells a day the week doesn't.

describe(freshnessOf, () => {
  // Week 2026-W25 runs Monday 15 to Sunday 21 June 2026; 180 days after
  // it ends is 19 December 2026.
  const oldFrom = Date.parse("2026-12-19T00:00:00Z");

  it("counts a week old once its last day is more than 180 days ago, whichever of its days it names", () => {
    expect({
      monday: freshnessOf(["2026-06-15"], oldFrom - 1),
      sunday: freshnessOf(["2026-06-21"], oldFrom - 1),
      mondayAfter: freshnessOf(["2026-06-15"], oldFrom),
      sundayAfter: freshnessOf(["2026-06-21T23:59:59Z"], oldFrom),
    }).toStrictEqual({
      monday: "recent",
      sunday: "recent",
      mondayAfter: "old",
      sundayAfter: "old",
    });
  });

  it("goes by the newest week across the turn of a year, and knows no day it isn't told", () => {
    // Monday 29 December 2025 is in week 2026-W01, through Sunday 4 January
    // 2026; 180 days after that ends is 4 July 2026.
    const firstWeekOld = Date.parse("2026-07-04T00:00:00Z");
    expect({
      before: freshnessOf(["2025-12-29"], firstWeekOld - 1),
      after: freshnessOf(["2025-12-29"], firstWeekOld),
      newerToo: freshnessOf(["2025-12-29", "2026-06-30"], firstWeekOld),
      unknownBeside: freshnessOf([undefined, "2025-12-29"], firstWeekOld),
      none: freshnessOf([undefined, ""], firstWeekOld),
    }).toStrictEqual({
      before: "recent",
      after: "old",
      newerToo: "recent",
      unknownBeside: "old",
      none: "unknown",
    });
  });
});
