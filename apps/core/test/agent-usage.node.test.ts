import { describe, expect, it } from "vite-plus/test";

import { monthBefore } from "../src/agent-usage.ts";

describe("monthly usage of personal agents", () => {
  it("names the month before a month, across a year's end", () => {
    expect([monthBefore("2026-11"), monthBefore("2027-01")]).toStrictEqual([
      "2026-10",
      "2026-12",
    ]);
  });
});
