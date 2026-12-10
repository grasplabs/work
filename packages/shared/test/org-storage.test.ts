import { describe, expect, it } from "vite-plus/test";

import {
  storageIncludedBytes,
  storageOverageOf,
  storageOverageStepBytes,
} from "../src/org-storage.ts";

// What storage past the plan's comes to: nothing within the 500 GB, then a
// whole pack of 100 GB at €200 a month for every part of one begun.

const gigabyte = 1_000_000_000;

describe("storage overage", () => {
  it("is nothing within what the plan includes", () => {
    expect([
      storageOverageOf(0),
      storageOverageOf(357 * gigabyte),
      storageOverageOf(storageIncludedBytes),
    ]).toStrictEqual([
      { overBytes: 0, packs: 0, monthlyEur: 0 },
      { overBytes: 0, packs: 0, monthlyEur: 0 },
      { overBytes: 0, packs: 0, monthlyEur: 0 },
    ]);
  });

  it("adds a whole pack for any part of one begun", () => {
    expect([
      storageOverageOf(storageIncludedBytes + 1),
      storageOverageOf(storageIncludedBytes + storageOverageStepBytes),
      storageOverageOf(650 * gigabyte),
    ]).toStrictEqual([
      { overBytes: 1, packs: 1, monthlyEur: 200 },
      { overBytes: 100 * gigabyte, packs: 1, monthlyEur: 200 },
      { overBytes: 150 * gigabyte, packs: 2, monthlyEur: 400 },
    ]);
  });
});
