import type { WorkflowVersionRecord } from "@grasp-os/shared/brain-records";
import type { Opportunity } from "@grasp-os/shared/opportunities";
import { opportunityDeckSchema } from "@grasp-os/shared/opportunity-deck";
import { eurosPerYear, mapHours } from "@grasp-os/shared/opportunity-map";
import { describe, expect, it } from "vite-plus/test";

import {
  processOf,
  reportOf,
  shownOf,
} from "../src/onboarding/opportunity-deck.ts";
import type { Drawn } from "../src/onboarding/opportunity-deck.ts";

// A piece of work as the deck draws it (src/onboarding/opportunity-deck.ts
// `processOf`), from a drawing at the most the Brain's own record holds
// (@grasp-os/shared/brain-records): the deck keeps it whole, never fails
// on it.

const long = (length: number, word = "drawn"): string =>
  `${word} `.repeat(length).slice(0, length).trim().padEnd(length, "x");

/** A drawing at every bound the Brain's record allows. */
const drawing: WorkflowVersionRecord = {
  type: "workflowVersion",
  id: "drawing-1",
  workflowId: "workflow-1",
  sourceId: "source-1",
  date: "2026-01-05",
  state: "complete",
  starts: long(300),
  steps: Array.from({ length: 30 }, (_, at) => ({
    text: long(300, `step${at}`),
    who: long(80),
    tool: long(80),
    minutes: null,
    documented: false,
  })),
  waits: [...Array.from({ length: 9 }, () => long(300)), ""],
  differently: [
    ...Array.from({ length: 9 }, (_, at) => ({
      when: long(300),
      does: long(300),
      outOfTen: 1,
      after: at,
    })),
    { when: "", does: "", outOfTen: null, after: 0 },
  ],
  decides: "",
  own: long(300),
  ai: "",
  right: "",
  ask: "",
  next: "",
  term: null,
  differs: null,
  volumes: [],
  takes: null,
  wrong: null,
  open: [],
};

const opportunity = {
  routine: "workflow-1",
  evidence: "drawing-1",
  name: long(160),
  team: "team-1",
  steps: [],
  casesPerWeek: null,
  hoursPerWeek: null,
  basis: "described",
  seen: null,
  differs: null,
  form: "workflow",
  covers: null,
  setup: [],
  personApproves: [],
  dismissed: false,
} satisfies Opportunity;

describe("a piece of work on the deck", () => {
  it("is kept whole at the most a drawing holds: 30 steps, 10 waits and 10 cases off the path, at their longest", () => {
    const process = processOf(
      {
        id: "opportunity:workflow-1",
        title: opportunity.name,
        team: null,
        opportunity,
        drawing,
      },
      undefined,
      new Map()
    );
    const deck = {
      company: "Acme",
      locale: "en",
      date: "5 January 2026",
      talked: 1,
      asked: 1,
      total: { hours: 0, euros: 0 },
      drawnOf: 1,
      headline: "Tickets take the week.",
      themes: [],
      report: [],
      summary: [],
      processes: [process],
      roadmap: [],
      footnote: "Euros a year.",
      at: "2026-01-05T09:00:00.000Z",
    };
    const parsed = opportunityDeckSchema.safeParse(deck);
    expect({
      parsed: parsed.success
        ? true
        : parsed.error.issues.map(({ path }) => path.join(".")),
      steps: process.steps.length,
      waits: process.waits.length,
      exceptions: process.exceptions.length,
    }).toStrictEqual({ parsed: true, steps: 30, waits: 9, exceptions: 9 });
  });
});

/** `count` pieces of work drawn, the first taking `count` hours a week and each next one an hour less. */
const drawnOf = (count: number): Drawn[] =>
  Array.from({ length: count }, (_, at) => ({
    id: `opportunity:workflow-${at}`,
    title: `Work ${at + 1}`,
    team: null,
    opportunity: {
      ...opportunity,
      routine: `workflow-${at}`,
      hoursPerWeek: count - at,
    },
    drawing,
  }));

describe("which pieces of work the deck draws", () => {
  it.each([21, 40])(
    "draws the twenty largest of %i, says how many there are, and totals every one",
    (count) => {
      const shown = shownOf(drawnOf(count));
      const hours = (count * (count + 1)) / 2;
      expect({
        drawn: shown.drawn.map(({ title }) => title),
        of: shown.of,
        total: shown.total,
      }).toStrictEqual({
        drawn: Array.from({ length: 20 }, (_, at) => `Work ${at + 1}`),
        of: count,
        total: { hours: mapHours(hours), euros: eurosPerYear(hours) },
      });
    }
  );
});

describe("the map's slides as the deck shows them", () => {
  it("leaves out a quote that names someone on the staff list or a team under five, and keeps one that names no one", () => {
    const report = reportOf(
      [
        {
          kind: "asked",
          title: "Leadership wants the week back.",
          points: [{ text: "Tickets take the week.", sources: ["coverage"] }],
          quotes: [
            { text: "Lea Lind loses her week to tickets", from: "kickoff" },
            { text: "IT can't keep up", from: "kickoff" },
            { text: "We want that time back", from: "kickoff" },
          ],
        },
      ],
      { names: ["Lea Lind"], smallTeams: ["IT"] }
    );
    expect(report).toStrictEqual([
      {
        kind: "asked",
        title: "Leadership wants the week back.",
        points: ["Tickets take the week."],
        quotes: ["We want that time back"],
      },
    ]);
  });
});
