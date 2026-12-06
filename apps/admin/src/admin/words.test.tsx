import { describe, expect, it } from "vite-plus/test";

import { byteSize, duration, shortCount } from "./words.ts";

// Figures said short, as the admin's pages say them: rounded first, so a
// value just below a unit's boundary is said in the unit above, never as
// a thousand of the one below.

describe("figures said short", () => {
  it("says a count in K, M and B, rounded before its unit is chosen", () => {
    expect(
      [
        0, 999, 1000, 2400, 183_235, 999_950, 4_000_000, 103_700_000,
        999_950_000, -1234,
      ].map(shortCount)
    ).toStrictEqual([
      "0",
      "999",
      "1K",
      "2.4K",
      "183K",
      "1M",
      "4M",
      "104M",
      "1B",
      "-1.23K",
    ]);
  });

  it("says a size in decimal units, rounded before its unit is chosen", () => {
    expect(
      [0, 1, 820, 999_950, 912_000_000, 5_900_000_000, 999_950_000].map(
        byteSize
      )
    ).toStrictEqual([
      "0 bytes",
      "1 byte",
      "820 bytes",
      "1 MB",
      "912 MB",
      "5.9 GB",
      "1 GB",
    ]);
  });

  it("says a time in ms, s, min or h, rounded before its unit is chosen", () => {
    expect(
      [0, 0.4, 35, 999.95, 1200, 59_990, 810_000, 3_599_999, 8_640_000].map(
        duration
      )
    ).toStrictEqual([
      "0 ms",
      "0.4 ms",
      "35 ms",
      "1 s",
      "1.2 s",
      "1 min",
      "13.5 min",
      "1 h",
      "2.4 h",
    ]);
  });
});
