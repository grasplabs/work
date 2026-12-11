import { describe, expect, it } from "vite-plus/test";

import {
  leastCap,
  leastRows,
  peakOf,
  rowsOf,
  slotAt,
  spansOf,
  stackOf,
} from "./runs-dither-layout.ts";

// Where each day of the week's runs stands on the dither: as tall as its
// runs against the busiest day, its failures a cap on top one row clear
// of the rest, a few rows at least for a day with any run, and a column a
// day across the middle of its slot, in whole cells.

describe("a day's column", () => {
  it("stands as tall as its runs against the busiest day, failures on top", () => {
    expect([
      stackOf({ runs: 15, failed: 1 }, 15, 120),
      stackOf({ runs: 10, failed: 0 }, 15, 120),
      stackOf({ runs: 6, failed: 3 }, 15, 120),
    ]).toStrictEqual([
      { body: 111, gap: 1, cap: 8 },
      { body: 80, gap: 0, cap: 0 },
      { body: 23, gap: 1, cap: 24 },
    ]);
  });

  it("keeps a day with any run, and its failures, tall enough to see", () => {
    const small = stackOf({ runs: 1, failed: 0 }, 400, 120);
    const failing = stackOf({ runs: 40, failed: 1 }, 400, 120);
    expect({
      small: rowsOf(small),
      failing,
    }).toStrictEqual({
      small: leastRows,
      failing: { body: 9, gap: 1, cap: leastCap },
    });
  });

  it("is all cap where every run failed, and nothing where none ran", () => {
    expect({
      allFailed: stackOf({ runs: 4, failed: 4 }, 8, 100),
      none: stackOf({ runs: 0, failed: 0 }, 8, 100),
      emptyWeek: stackOf({ runs: 3, failed: 0 }, 0, 100),
    }).toStrictEqual({
      allFailed: { body: 0, gap: 0, cap: 50 },
      none: { body: 0, gap: 0, cap: 0 },
      emptyWeek: { body: 0, gap: 0, cap: 0 },
    });
  });

  it("never stands past its height, however it is counted", () => {
    expect(rowsOf(stackOf({ runs: 99, failed: 98 }, 50, 30))).toBe(30);
    expect(rowsOf(stackOf({ runs: 2, failed: 1 }, 2, 3))).toBe(3);
  });
});

describe("the busiest day", () => {
  it("is the first day with the most runs, and none in a week without any", () => {
    expect({
      week: peakOf([
        { runs: 3, failed: 0 },
        { runs: 9, failed: 1 },
        { runs: 9, failed: 0 },
      ]),
      quiet: peakOf([
        { runs: 0, failed: 0 },
        { runs: 0, failed: 0 },
      ]),
    }).toStrictEqual({ week: 1, quiet: undefined });
  });
});

describe("the columns across", () => {
  it("stands each day in the middle of its slot, in whole cells", () => {
    const spans = spansOf(7, 700, { share: 0.5, least: 6, most: 64 });
    expect(spans.map(({ start, end }) => [start, end])).toStrictEqual([
      [25, 75],
      [125, 175],
      [225, 275],
      [325, 375],
      [425, 475],
      [525, 575],
      [625, 675],
    ]);
  });

  it("keeps each column between its least and most widths, within its slot", () => {
    const narrow = spansOf(7, 49, { share: 0.5, least: 12, most: 64 });
    const wide = spansOf(7, 2100, { share: 0.5, least: 6, most: 64 });
    expect({
      narrow: narrow[0],
      wide: (wide[0]?.end ?? 0) - (wide[0]?.start ?? 0),
    }).toStrictEqual({ narrow: { start: 0, end: 7 }, wide: 64 });
  });
});

describe("the day under the pointer", () => {
  it("is the slot the pointer is over, and none off the chart", () => {
    expect([
      slotAt(0, 700, 7),
      slotAt(99.9, 700, 7),
      slotAt(100, 700, 7),
      slotAt(699.5, 700, 7),
      slotAt(-1, 700, 7),
      slotAt(700, 700, 7),
      slotAt(10, 0, 7),
    ]).toStrictEqual([0, 0, 1, 6, undefined, undefined, undefined]);
  });
});
