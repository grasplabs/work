import { describe, expect, it } from "vite-plus/test";

import { labNoticeFor } from "../src/interview-lab.ts";

describe("Research consent", () => {
  it("keeps every earlier notice distinct from the current one and guided role review", () => {
    const role = { factGuides: [{ topic: "workflow" as const }] };
    expect({
      optional: [
        labNoticeFor(undefined, "optional"),
        labNoticeFor(role, "optional"),
      ],
      recorded: [
        labNoticeFor(undefined, "recorded"),
        labNoticeFor(role, "recorded"),
      ],
      previousBenchmarked: [
        labNoticeFor(undefined, "previousBenchmarked"),
        labNoticeFor(role, "previousBenchmarked"),
      ],
      usVoice: [
        labNoticeFor(undefined, "usVoice"),
        labNoticeFor(role, "usVoice"),
      ],
      optionalTraining: [
        labNoticeFor(undefined, "optionalTraining"),
        labNoticeFor(role, "optionalTraining"),
      ],
      separateAudioDeletion: [
        labNoticeFor(undefined, "separateAudioDeletion"),
        labNoticeFor(role, "separateAudioDeletion"),
      ],
      benchmarked: [
        labNoticeFor(undefined, "benchmarked"),
        labNoticeFor(role, "benchmarked"),
      ],
    }).toStrictEqual({
      optional: [6, 7],
      recorded: [8, 9],
      previousBenchmarked: [10, 11],
      usVoice: [12, 13],
      optionalTraining: [14, 15],
      separateAudioDeletion: [16, 17],
      benchmarked: [18, 19],
    });
  });
});
