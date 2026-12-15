import { describe, expect, it } from "vite-plus/test";

import { parseChatChart } from "./chat-chart-schema.ts";

const data = [
  { label: "Oct 1", value: 122 },
  { label: "Oct 2", value: 241 },
];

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
    ["an unknown type", JSON.stringify({ title: "A", type: "pie", data })],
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

  it("takes as many as 120 points", () => {
    expect(
      parsed({ title: "A", data: Array.from({ length: 120 }, () => data[0]) })
        ?.data
    ).toHaveLength(120);
  });
});
