import { describe, expect, it } from "vite-plus/test";

import { parseChatChart } from "./chat-chart-schema.ts";

const data = [
  { label: "Oct 1", value: 122 },
  { label: "Oct 2", value: 241 },
];

const months = {
  series: ["Revenue", "Expenses"],
  data: [
    { label: "Jan", values: [42_000, 31_000] },
    { label: "Feb", values: [45_500, 32_400] },
  ],
};

/** A block's chart, from what it holds. */
const parsed = (chart: unknown) => parseChatChart(JSON.stringify(chart));

describe(parseChatChart, () => {
  it("reads a chart, an area unless it says bars", () => {
    expect(parsed({ title: " Orders ", data })).toStrictEqual({
      title: "Orders",
      type: "area",
      data,
    });
    expect(
      parsed({
        title: "Orders",
        headline: "363 orders",
        type: "bar",
        unit: "orders",
        caption: "Orders doubled.",
        data,
      })
    ).toStrictEqual({
      title: "Orders",
      headline: "363 orders",
      type: "bar",
      unit: "orders",
      caption: "Orders doubled.",
      data,
    });
  });

  it("takes a line for an area, and an empty or null word as left out", () => {
    expect(
      parsed({ title: "Orders", headline: "", type: "line", unit: null, data })
    ).toMatchObject({ headline: undefined, type: "area", unit: undefined });
  });

  it.each([
    ["no JSON", "{"],
    ["no object", "[]"],
    ["no title", JSON.stringify({ data })],
    ["an unknown type", JSON.stringify({ title: "A", type: "radar", data })],
    ["one point", JSON.stringify({ title: "A", data: data.slice(1) })],
    [
      "more than 120 points",
      JSON.stringify({
        title: "A",
        data: Array.from({ length: 121 }, () => data[0]),
      }),
    ],
    [
      "a value in words",
      JSON.stringify({
        title: "A",
        data: [data[0], { label: "B", value: "2" }],
      }),
    ],
    [
      "a value past what a number holds",
      '{"title":"A","data":[{"label":"A","value":1},{"label":"B","value":1e999}]}',
    ],
  ])("finds no chart in %s", (_name, raw) => {
    expect(parseChatChart(raw)).toBeUndefined();
  });

  it.each(["donut", "pie"])("reads the parts of a whole from a %s", (type) => {
    expect(parsed({ title: "Orders", type, data })).toStrictEqual({
      title: "Orders",
      type: "donut",
      data,
    });
  });

  it.each([
    ["one below zero", [...data, { label: "Returns", value: -3 }]],
    ["nothing but zero", data.map(({ label }) => ({ label, value: 0 }))],
    [
      "more parts than it has colours",
      Array.from({ length: 7 }, (_, index) => ({
        label: `Part ${index}`,
        value: 1,
      })),
    ],
  ])("ranks what a ring can't show: %s", (_name, parts) => {
    expect(parsed({ title: "A", type: "donut", data: parts })).toMatchObject({
      type: "horizontal-bar",
      data: parts,
    });
  });

  it.each([
    [undefined, "line"],
    ["area", "line"],
    ["line", "line"],
    ["bar", "grouped-bar"],
    ["grouped-bar", "grouped-bar"],
    ["stacked-bar", "stacked-bar"],
  ])("reads several series written as %s as %s", (type, drawnAs) => {
    expect(
      parsed({
        title: "Result",
        type,
        series: months.series,
        data: months.data,
      })
    ).toStrictEqual({ title: "Result", type: drawnAs, ...months });
  });

  it.each([
    ["one name", { ...months, series: ["Revenue"] }],
    ["five names", { ...months, series: ["A", "B", "C", "D", "E"] }],
    ["one name twice", { ...months, series: ["Revenue", "Revenue"] }],
    [
      "a point that misses a value",
      { ...months, data: [months.data[0], { label: "Feb", values: [1] }] },
    ],
    [
      "a value of null",
      {
        ...months,
        data: [months.data[0], { label: "Feb", values: [1, null] }],
      },
    ],
    ["points of one value", { ...months, type: "stacked-bar", data }],
    ["a ring's type", { ...months, type: "donut" }],
  ])("finds no series in %s", (_name, chart) => {
    expect(parsed({ title: "Result", ...chart })).toBeUndefined();
  });

  it("takes as many as 120 points", () => {
    expect(
      parsed({ title: "A", data: Array.from({ length: 120 }, () => data[0]) })
        ?.data
    ).toHaveLength(120);
  });
});
