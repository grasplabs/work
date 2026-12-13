import { afterEach, describe, expect, it } from "vite-plus/test";

import {
  beginResearchMetrics,
  clearResearchMetrics,
  readResearchMetrics,
} from "./research-metrics.ts";

describe("research conversation metrics", () => {
  afterEach(clearResearchMetrics);

  it("partitions active time once, including snapshots during speech", () => {
    let now = 0;
    const metrics = beginResearchMetrics(390, () => now);
    now = 300;
    metrics.listen(true);
    now = 600;
    metrics.participant(true);
    now = 700;
    const snapshot = readResearchMetrics();
    expect(readResearchMetrics()).toStrictEqual(snapshot);
    now = 800;
    metrics.interviewer(false);
    now = 1000;
    metrics.participant(false);
    now = 1100;
    metrics.participant(true);
    now = 1400;
    metrics.participant(false);
    now = 1650;
    metrics.interviewer(true);
    now = 1750;
    metrics.interviewer(true);
    metrics.pause();
    expect(readResearchMetrics()).toStrictEqual({
      device: "phone",
      participantMs: 500,
      interviewerMs: 400,
      silenceMs: 350,
      overlapMs: 200,
      interruptions: 1,
      responses: 1,
      responseMs: 250,
      connectionFailures: 0,
      microphoneFailures: 0,
    });
    expect(snapshot?.overlapMs).toBe(100);
  });

  it("keeps failures on reconnect and discards pending responses across pauses", () => {
    let now = 0;
    expect(readResearchMetrics()).toBeUndefined();
    const metrics = beginResearchMetrics(800, () => now);
    metrics.failure("microphoneFailures");
    metrics.listen(false);
    metrics.participant(true);
    now = 250;
    metrics.participant(false);
    metrics.failure("connectionFailures");
    metrics.pause();
    now = 9000;
    metrics.participant(true);
    beginResearchMetrics(1400);
    metrics.listen(false);
    metrics.interviewer(true);
    expect(readResearchMetrics()).toMatchObject({
      device: "tablet",
      participantMs: 250,
      silenceMs: 0,
      responses: 0,
      microphoneFailures: 1,
      connectionFailures: 1,
    });
    clearResearchMetrics();
    expect(readResearchMetrics()).toBeUndefined();
  });

  it("caps long sessions and excludes interviewer starts during participant speech", () => {
    let now = 0;
    const metrics = beginResearchMetrics(1400, () => now);
    metrics.listen(false);
    metrics.participant(true);
    metrics.interviewer(true);
    now = 100_000_000;
    metrics.participant(false);
    metrics.interviewer(false);
    metrics.interviewer(true);
    expect(readResearchMetrics()).toMatchObject({
      device: "desktop",
      overlapMs: 86_400_000,
      responses: 0,
      interruptions: 0,
    });
  });
});
