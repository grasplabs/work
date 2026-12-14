import { describe, expect, it } from "vite-plus/test";

import { labNoticeFor } from "../src/interview-lab.ts";

describe("Research consent", () => {
  it("keeps the previous recording choices distinct from mandatory recording and guided role review", () => {
    const role = { factGuides: [{ topic: "workflow" as const }] };
    expect({
      optional: [labNoticeFor(), labNoticeFor(role)],
      required: [labNoticeFor(undefined, true), labNoticeFor(role, true)],
    }).toStrictEqual({ optional: [6, 7], required: [8, 9] });
  });
});
