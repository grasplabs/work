import type { Opportunity } from "@grasp-os/shared/opportunities";
import { i18n } from "@lingui/core";
import { beforeAll, describe, expect, it } from "vite-plus/test";

import { briefOf } from "./opportunity-drafts.ts";

// What Make something's box starts with for an opportunity: its figures as
// a line, a range of cases a week said for what it runs between.

/** An opportunity sized from people's own counts, ranging as `range`. */
const ranging = (range: Opportunity["casesRange"]): Opportunity => ({
  routine: "work-1",
  evidence: "drawing-1",
  name: "answering tickets",
  team: "team-1",
  steps: [],
  casesPerWeek: 210,
  casesRange: range,
  hoursPerWeek: 20,
  basis: "described",
  seen: null,
  differs: null,
  form: "workflow",
  covers: null,
  setup: [],
  personApproves: [],
  dismissed: false,
});

/** The brief's line of cases a week. */
const casesLine = (opportunity: Opportunity): string | undefined =>
  briefOf(opportunity, "workflow", i18n)
    .split("\n")
    .find((line) => line.startsWith("Cases a week"));

describe("an opportunity's brief", () => {
  beforeAll(() => {
    i18n.loadAndActivate({ locale: "en", messages: {} });
  });

  it("says a range between people's counts as the team going by each, and an older drawing's as a quiet and a busy week", () => {
    expect({
      people: casesLine(ranging({ low: 140, high: 280, between: "people" })),
      weeks: casesLine(ranging({ low: 140, high: 280, between: "weeks" })),
      none: casesLine(ranging(null)),
    }).toStrictEqual({
      people:
        "Cases a week: about 210 (140 if everyone worked like the quietest person, 280 like the busiest).",
      weeks:
        "Cases a week: about 210 (140 in a quiet week to 280 in a busy one).",
      none: "Cases a week: 210.",
    });
  });
});
