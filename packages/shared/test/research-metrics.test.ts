import { describe, expect, it } from "vite-plus/test";

import { researchMetricsSchema } from "../src/research-metrics.ts";

const snapshot = {
  device: "phone",
  participantMs: 2000,
  interviewerMs: 500,
  silenceMs: 100,
  overlapMs: 0,
  responses: 1,
  responseMs: 100,
  interruptions: 0,
  connectionFailures: 1,
  microphoneFailures: 0,
};

describe("research conversation metrics", () => {
  it("accepts only aggregate timing, counts and a coarse device class", () => {
    expect(researchMetricsSchema.parse(snapshot)).toStrictEqual(snapshot);
    for (const invalid of [
      { device: "My phone" },
      { participantMs: -1 },
      { responseMs: 86_400_001 },
      { interruptions: 0.1 },
      { responses: 100_001 },
      { transcript: "Hello" },
      { events: [1000, 2000] },
    ]) {
      expect(
        researchMetricsSchema.safeParse({ ...snapshot, ...invalid }).success
      ).toBeFalsy();
    }
  });
});
