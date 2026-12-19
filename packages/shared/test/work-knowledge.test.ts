import { describe, expect, it } from "vite-plus/test";

import { freshnessOf, isoWeekOf, weekOfDay } from "../src/work-knowledge.ts";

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

  it("counts a week old once its last day is more than 180 days ago, whichever of its days dated it", () => {
    expect({
      monday: weekOfDay("2026-06-15"),
      sunday: weekOfDay("2026-06-21T23:59:59Z"),
      before: freshnessOf(["2026-W25"], oldFrom - 1),
      after: freshnessOf(["2026-W25"], oldFrom),
    }).toStrictEqual({
      monday: "2026-W25",
      sunday: "2026-W25",
      before: "recent",
      after: "old",
    });
  });

  it("goes by the newest week across the turn of a year, and knows no week it isn't told", () => {
    // Week 2026-W01 runs Monday 29 December 2025 through Sunday 4 January
    // 2026; 180 days after that ends is 4 July 2026. 2026-W53 ends on
    // Sunday 3 January 2027.
    const firstWeekOld = Date.parse("2026-07-04T00:00:00Z");
    expect({
      before: freshnessOf(["2026-W01"], firstWeekOld - 1),
      after: freshnessOf(["2026-W01"], firstWeekOld),
      newerToo: freshnessOf(["2026-W01", "2026-W27"], firstWeekOld),
      unknownBeside: freshnessOf([undefined, "2026-W01"], firstWeekOld),
      lastWeek: freshnessOf(
        ["2026-W53"],
        Date.parse("2027-01-04T00:00:00Z") + 180 * 86_400_000
      ),
      none: freshnessOf([undefined, weekOfDay(""), "2026-06-15"], firstWeekOld),
      // 2025 has 52 weeks: never read as 2026-W01.
      noSuchWeek: freshnessOf(["2025-W53"], firstWeekOld),
    }).toStrictEqual({
      before: "recent",
      after: "old",
      newerToo: "recent",
      unknownBeside: "old",
      lastWeek: "old",
      none: "unknown",
      noSuchWeek: "unknown",
    });
  });
});
