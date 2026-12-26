import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { retryAfterSecondsOf } from "../src/retry-after.ts";

describe(retryAfterSecondsOf, () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 24, 12, 0, 0) });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("reads seconds, a decimal rounded up, and each form of an HTTP date", () => {
    expect(
      [
        "0",
        " 12 ",
        "2.0",
        "12.5",
        "Thu, 24 Dec 2026 12:00:30 GMT",
        "Thursday, 24-Dec-26 12:00:30 GMT",
        "Thu Dec 24 12:00:30 2026",
        "Thu, 24 Dec 2026 11:00:00 GMT",
      ].map((header) => retryAfterSecondsOf(header))
    ).toStrictEqual([0, 12, 2, 13, 30, 30, 30, 0]);
  });

  it("reads nothing from a value that is neither", () => {
    expect(
      [
        null,
        "",
        " ",
        "-1",
        "1e3",
        "0x10",
        "Infinity",
        "soon",
        "2026-12-24",
      ].filter((header) => retryAfterSecondsOf(header) !== undefined)
    ).toStrictEqual([]);
  });
});
