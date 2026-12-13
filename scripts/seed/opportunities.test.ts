import { describe, expect, it } from "vite-plus/test";

import { drawingOf, opportunities } from "./opportunities.ts";

describe("seeded opportunities", () => {
  it("builds workflowVersion drawings that parse with the Brain record schema", () => {
    const types = opportunities.map(
      (seed) => drawingOf(seed, "2026-12-13").type
    );

    expect(new Set(types)).toStrictEqual(new Set(["workflowVersion"]));
  });
});
