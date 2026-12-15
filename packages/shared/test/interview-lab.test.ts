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
      benchmarked: [
        labNoticeFor(undefined, "benchmarked"),
        labNoticeFor(role, "benchmarked"),
      ],
    }).toStrictEqual({
      optional: [6, 7],
      recorded: [8, 9],
      benchmarked: [10, 11],
    });
  });
});
