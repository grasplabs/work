import { brainRecordSchema } from "@grasp-os/shared/brain-records";
import { describe, expect, it } from "vite-plus/test";

import { drawingOf, opportunities } from "./opportunities.ts";

describe("seeded opportunities", () => {
  it("builds workflowVersion drawings that parse with the Brain record schema", () => {
    const parsed = opportunities.map((seed) => {
      const result = brainRecordSchema.safeParse(drawingOf(seed, "2026-12-13"));
      return result.success ? result.data.type : "invalid";
    });

    expect(new Set(parsed)).toStrictEqual(new Set(["workflowVersion"]));
  });

  it("covers every proposed form along with unproposed and hidden states", () => {
    const forms = new Set(
      opportunities.map(({ proposal }) => proposal?.form ?? null)
    );

    expect({
      forms,
      hasHidden: opportunities.some(({ dismissed }) => dismissed === true),
    }).toStrictEqual({
      forms: new Set([
        "workflow",
        "app",
        "skill",
        "change",
        "connection",
        null,
      ]),
      hasHidden: true,
    });
  });
});
