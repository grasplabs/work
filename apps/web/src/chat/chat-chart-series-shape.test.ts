import { describe, expect, it } from "vite-plus/test";

import { seriesOf } from "./chat-chart-series-shape.ts";
import { plotHeight } from "./chat-chart-shape.ts";

const labels = ["Jan", "Feb"];

const shapeOf = (
  type: "line" | "grouped-bar" | "stacked-bar",
  rows: number[][],
  shown: number[] = [0, 1]
) =>
  seriesOf({
    labels,
    rows,
    shown,
    type,
    width: 480,
    write: (values) => values.map(String),
  });

const scale = (shape: ReturnType<typeof shapeOf>) =>
  shape.grid.map(({ text }) => text);

/** Where a path runs up and down, from its highest point to its lowest. */
const heightsOf = (path: string): [number, number] => {
  const heights = [...path.matchAll(/(?:,|V)(?<y>[\d.]+)/gu)].map((match) =>
    Number(match.groups?.y)
  );
  return [Math.min(...heights), Math.max(...heights)];
};

describe(seriesOf, () => {
  it("measures bars from zero, and lines around their own values", () => {
    const rows = [
      [42, 31],
      [46, 33],
    ];
    expect(scale(shapeOf("grouped-bar", rows))).toStrictEqual([
      "0",
      "20",
      "40",
      "60",
    ]);
    expect(scale(shapeOf("line", rows))).toStrictEqual([
      "30",
      "35",
      "40",
      "45",
      "50",
    ]);
  });

  it("measures stacks by their sums", () => {
    expect(
      scale(
        shapeOf("stacked-bar", [
          [30, 30],
          [60, 30],
        ])
      )
    ).toStrictEqual(["0", "50", "100"]);
  });

  it("stands each part of a stack on the one before, those below zero under it", () => {
    const { bars, base = 0 } = shapeOf("stacked-bar", [
      [30, 20],
      [30, -20],
    ]);
    const [low, high, over, under] = bars.map(({ path }) => heightsOf(path));
    expect(bars.map(({ index, series }) => [index, series])).toStrictEqual([
      [0, 0],
      [0, 1],
      [1, 0],
      [1, 1],
    ]);
    expect(high?.[1]).toBeLessThanOrEqual(low?.[0] ?? 0);
    // Within the pixel the zero line is snapped to.
    expect(Math.abs((over?.[1] ?? 0) - base)).toBeLessThanOrEqual(1);
    expect(Math.abs((under?.[0] ?? 0) - base)).toBeLessThanOrEqual(1);
  });

  it("draws the series that show alone, and measures by them", () => {
    const shape = shapeOf(
      "line",
      [
        [1, 1000],
        [2, 2000],
      ],
      [0]
    );
    expect(shape.lines.map(({ series }) => series)).toStrictEqual([0]);
    expect(Number(scale(shape).at(-1))).toBeLessThan(10);
  });

  it.each([
    ["all zero", [0, 0, 0, 0]],
    ["all alike", [7, 7, 7, 7]],
    ["as good as alike", [1e15, 1e15, 1e15, 1e15 - 0.125]],
    ["as far apart as may be", [-1e15, 1e15, 0, 1]],
    ["tiny", [0.001, 0.002, 0.003, 0.004]],
  ])("keeps every point in the plot for values %s", (_name, [a, b, c, d]) => {
    const rows = [
      [a ?? 0, b ?? 0],
      [c ?? 0, d ?? 0],
    ];
    for (const type of ["line", "grouped-bar", "stacked-bar"] as const) {
      const { grid, points } = shapeOf(type, rows);
      expect(grid.length).toBeGreaterThan(1);
      expect(new Set(grid.map(({ y }) => y)).size).toBe(grid.length);
      for (const { y } of points) {
        expect(y).toBeGreaterThanOrEqual(0);
        expect(y).toBeLessThanOrEqual(plotHeight);
      }
    }
  });
});
