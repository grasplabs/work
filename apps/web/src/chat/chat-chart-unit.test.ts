import { describe, expect, it } from "vite-plus/test";

import { addsUp, scaleWords, withUnit } from "./chat-chart-unit.ts";

// In English, the language a test starts in.

describe(withUnit, () => {
  it.each([
    ["€", "€1,200"],
    ["USD", "$1,200"],
    ["%", "1,200%"],
    ["°C", "1,200°C"],
    ["orders", "1,200\u00A0orders"],
    [undefined, "1,200"],
  ])("writes a value in %s", (unit, written) => {
    expect(withUnit(1200, unit)).toBe(written);
  });
});

describe(addsUp, () => {
  it("adds up money and counts, never rates or degrees", () => {
    expect(["€", "orders", undefined, "%", "°C"].map(addsUp)).toStrictEqual([
      true,
      true,
      true,
      false,
      false,
    ]);
  });
});

describe(scaleWords, () => {
  it("writes round values short, unless two would then read the same", () => {
    expect(scaleWords([0, 20_000, 40_000], "€")).toStrictEqual([
      "€0",
      "€20K",
      "€40K",
    ]);
    expect(scaleWords([10_001, 10_002], "orders")).toStrictEqual([
      "10,001",
      "10,002",
    ]);
  });
});
