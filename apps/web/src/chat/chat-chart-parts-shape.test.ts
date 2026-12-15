import { describe, expect, it } from "vite-plus/test";

import {
  figureSize,
  partAt,
  ringOf,
  ringSide,
  sharesOf,
  trackBars,
} from "./chat-chart-parts-shape.ts";

const centre = ringSide / 2;

describe(sharesOf, () => {
  it("gives each value its share of them all", () => {
    expect(sharesOf([60, 30, 0, 10])).toStrictEqual([0.6, 0.3, 0, 0.1]);
  });

  it.each([
    ["one is below zero", [5, -1]],
    ["all are zero", [0, 0]],
  ])("gives none when %s", (_name, values) => {
    expect(sharesOf(values)).toBeUndefined();
  });
});

describe(ringOf, () => {
  it("draws each part, and nothing for a part of nothing", () => {
    const paths = ringOf([0.5, 0, 0.5]);
    expect(paths.map((path) => path !== "")).toStrictEqual([true, false, true]);
  });

  it("draws one part that is everything as two halves, as an arc can't end where it starts", () => {
    const [whole = ""] = ringOf([1, 0]);
    expect(whole.match(/M/gu)).toHaveLength(2);
    expect(whole).not.toContain("NaN");
  });
});

describe(partAt, () => {
  const shares = [0.25, 0.25, 0.5];
  const off = 80;

  it("finds the part a pointer is on, clockwise from the top", () => {
    expect([
      partAt(shares, centre + 1, centre - off),
      partAt(shares, centre + off, centre + 1),
      partAt(shares, centre - off, centre),
      partAt(shares, centre - 1, centre - off),
    ]).toStrictEqual([0, 1, 2, 2]);
  });

  it("finds none in the hole, nor off the ring", () => {
    expect([
      partAt(shares, centre, centre),
      partAt(shares, 0, 0),
    ]).toStrictEqual([null, null]);
  });
});

describe(trackBars, () => {
  it("measures each bar against the largest", () => {
    expect(trackBars([10, 5, 0])).toStrictEqual([
      { from: 0, length: 1 },
      { from: 0, length: 0.5 },
      { from: 0, length: 0 },
    ]);
  });

  it("draws a value below zero back from where zero stands", () => {
    expect(trackBars([3, -1])).toStrictEqual([
      { from: 0.25, length: 0.75 },
      { from: 0, length: 0.25 },
    ]);
  });

  it("draws no bar where all are zero", () => {
    expect(trackBars([0, 0])).toStrictEqual([
      { from: 0, length: 0 },
      { from: 0, length: 0 },
    ]);
  });
});

describe(figureSize, () => {
  it("writes a long sum smaller, so it stays inside the ring", () => {
    expect(figureSize("€184")).toBe(24);
    expect(figureSize("€184,200,000.50")).toBeLessThan(24);
  });
});
