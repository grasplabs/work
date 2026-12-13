import { describe, expect, it } from "vite-plus/test";

import { drawingOf, opportunities } from "./opportunities.ts";

describe("seeded opportunities", () => {
  it("builds valid workflowVersion drawings covering every form, unproposed and hidden states", () => {
    const forms = new Set(
      opportunities.map(({ proposal }) => proposal?.form ?? null)
    );
    expect(opportunities.length).toBeGreaterThanOrEqual(8);
    expect(forms).toStrictEqual(
      new Set(["workflow", "app", "skill", "change", "connection", null])
    );
    expect(
      opportunities.some(({ dismissed }) => dismissed === true)
    ).toBeTruthy();

    for (const seed of opportunities) {
      const drawing = drawingOf(seed, "2026-12-13");
      expect(drawing.steps.length).toBeGreaterThanOrEqual(3);
      expect(drawing.volumes).toHaveLength(1);
      expect(drawing.takes).not.toBeNull();
    }
  });
});
