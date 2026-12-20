import { describe, expect, it } from "vite-plus/test";

import {
  countOutcome,
  newRecallCounts,
  recallOverviewOf,
} from "../src/recall-counts.ts";

describe("recall outcomes", () => {
  it("keeps outcomes local to each instance and snapshots independent of later calls", () => {
    const counts = newRecallCounts();
    countOutcome(counts, undefined, true, true);
    const snapshot = recallOverviewOf(counts);
    countOutcome(counts, "automatic", false, true);
    expect(snapshot).toMatchObject({
      modes: { automatic: 0, search: 1 },
      empty: 1,
      trimmed: 0,
    });
    expect(counts).toMatchObject({
      modes: { automatic: 1, search: 1 },
      empty: 1,
      trimmed: 1,
    });
    expect(newRecallCounts()).toMatchObject({
      modes: { automatic: 0, search: 0 },
      empty: 0,
      trimmed: 0,
    });
  });
});
