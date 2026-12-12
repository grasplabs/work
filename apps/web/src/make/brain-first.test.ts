import type { Opportunity } from "@grasp-os/shared/opportunities";
import { describe, expect, it } from "vite-plus/test";

import { hoursOf, openFindingsOf } from "./brain-first.ts";

// What the empty Apps and Workflows pages lead with for an admin: the
// Brain's open routines proposed as what the page makes, the largest
// first as core ranks them.

const finding = (
  routine: string,
  change: Partial<Opportunity> = {}
): Opportunity => ({
  routine,
  evidence: `evidence-${routine}`,
  name: routine,
  team: "team-1",
  steps: [],
  casesPerWeek: null,
  hoursPerWeek: null,
  basis: "described",
  seen: null,
  differs: null,
  form: "app",
  covers: null,
  setup: [],
  personApproves: [],
  dismissed: false,
  ...change,
});

describe("the routines an empty page leads with", () => {
  it("keeps the open ones proposed as what the page makes, uncovered, in core's order", () => {
    const listed = [
      finding("largest", { hoursPerWeek: 20 }),
      finding("a workflow", { form: "workflow", hoursPerWeek: 12 }),
      finding("hidden", { dismissed: true, hoursPerWeek: 9 }),
      finding("covered", {
        covers: { app: "app-1", name: "Desk" },
        hoursPerWeek: 8,
      }),
      finding("nothing proposed", { form: null, hoursPerWeek: 7 }),
      finding("smaller", { hoursPerWeek: 3 }),
    ];
    expect({
      app: openFindingsOf(listed, "app").map(({ routine }) => routine),
      workflow: openFindingsOf(listed, "workflow").map(
        ({ routine }) => routine
      ),
    }).toStrictEqual({
      app: ["largest", "smaller"],
      workflow: ["a workflow"],
    });
  });

  it("says hours a week in whole hours, under a half as under an hour, and none when nobody knows", () => {
    expect([null, 0.3, 0.5, 1.4, 20.8].map(hoursOf)).toStrictEqual([
      undefined,
      "under",
      1,
      1,
      21,
    ]);
  });
});
