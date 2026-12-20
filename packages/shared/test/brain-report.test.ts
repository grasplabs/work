import { describe, expect, it } from "vite-plus/test";

import { brainReportSchema } from "../src/brain-report.ts";

/** The steps' part of the report, as the admin reads it. */
const { stepsFailed } = brainReportSchema.shape;

const failed = { at: "2026-11-12T09:55:00.000Z", reason: "failed" } as const;

describe("the steps of a Brain report", () => {
  it("refuses the steps a core on an older release reports, which lack a step this release has", () => {
    expect(
      stepsFailed.safeParse({
        ledger: null,
        erase: null,
        sweep: null,
        repack: null,
        reindex: null,
        embedding: failed,
      }).success
    ).toBeFalsy();
  });

  it("reads the steps a core on a newer release reports, and leaves out a step this release doesn't know", () => {
    expect(
      stepsFailed.safeParse({
        ledger: null,
        erase: null,
        sweep: null,
        repack: null,
        reindex: null,
        quotes: null,
        later: failed,
        embedding: failed,
      })
    ).toStrictEqual({
      success: true,
      data: {
        ledger: null,
        erase: null,
        sweep: null,
        repack: null,
        reindex: null,
        quotes: null,
        embedding: failed,
      },
    });
  });
});

describe("Brain diagnostics", () => {
  const { recall, extraction } = brainReportSchema.shape;
  const counts = {
    since: failed.at,
    full: 2,
    diffed: 1,
    copied: 0,
    skippedEmpty: 3,
    batched: 1,
  };
  const method = { recalls: 1, failed: 0 };
  const result = {
    since: failed.at,
    modes: { automatic: 1, search: 0 },
    empty: 0,
    trimmed: 1,
    ways: { words: method, exact: method, entities: method, meaning: method },
    withoutMeaning: { timed_out: 0, failed: 0, refused: 0, unusable: 0 },
  };

  it("accepts only fixed counters and a start time", () => {
    expect(extraction.parse(counts)).toStrictEqual(counts);
    expect(recall.parse(result)).toStrictEqual(result);
    for (const extra of [
      { source: "private" },
      { copied: -1 },
      { diffed: 0.5 },
      { full: undefined },
    ]) {
      expect(extraction.safeParse({ ...counts, ...extra }).success).toBeFalsy();
    }
    for (const extra of [
      { question: "private" },
      { empty: -1 },
      { trimmed: 0.5 },
      { modes: { ...result.modes, reader: "private" } },
      { ways: { ...result.ways, words: { ...method, term: "private" } } },
    ]) {
      expect(recall.safeParse({ ...result, ...extra }).success).toBeFalsy();
    }
  });
});
