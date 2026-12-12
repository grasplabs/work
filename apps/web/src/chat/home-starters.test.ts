import type { Opportunity } from "@grasp-os/shared/opportunities";
import { i18n } from "@lingui/core";
import { describe, expect, it } from "vite-plus/test";

import { homeStartersOf, pickTopOpportunity } from "./home-starters.ts";
import type { HomeFacts, HomeStarter } from "./home-starters.ts";

// What Chat's start offers someone who has never chatted: up to four
// starting points, chosen from what Grasp knows of them, each filling the
// box with a question or leading to its page.

i18n.loadAndActivate({ locale: "en", messages: {} });

/** A team's routine as an admin reads it. */
const routine = (
  key: string,
  change: Partial<Opportunity> = {}
): Opportunity => ({
  routine: key,
  evidence: `evidence-${key}`,
  name: `handling ${key}`,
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
  ...change,
});

/** Someone of whom nothing is known yet, who doesn't build. */
const nothing: HomeFacts = {
  brainNotes: 0,
  brainTeams: 0,
  topOpportunity: undefined,
  hasMail: false,
  canBuild: false,
  appCount: 0,
};

/** Each starter as the person meets it: its words, and what it does. */
const said = (starters: readonly HomeStarter[]) =>
  starters.map((starter) => ({
    title: i18n._(starter.title),
    description: i18n._(starter.description),
    does:
      starter.kind === "prompt"
        ? { asks: i18n._(starter.prompt) }
        : {
            opens: starter.to,
            ...(starter.to === "/" ? { search: starter.search } : {}),
          },
  }));

describe("the routine that takes the most time", () => {
  it("is the largest still open: none put aside, none an App covers, unknown hours last", () => {
    expect(
      pickTopOpportunity([
        routine("unknown"),
        routine("small", { hoursPerWeek: 2 }),
        routine("aside", { hoursPerWeek: 40, dismissed: true }),
        routine("covered", {
          hoursPerWeek: 30,
          covers: { app: "app-1", name: "Desk" },
        }),
        routine("large", { hoursPerWeek: 12 }),
      ])?.routine
    ).toBe("large");
  });

  it("is none when every routine is put aside or covered", () => {
    expect(
      pickTopOpportunity([routine("aside", { dismissed: true })])
    ).toBeUndefined();
  });
});

describe("a first time's starting points", () => {
  it("offers who is new and doesn't build their mail to connect and the Brain to look round", () => {
    expect(said(homeStartersOf(nothing))).toStrictEqual([
      {
        title: "Connect your mail",
        description: "So Grasp can brief you on meetings and draft replies.",
        does: { opens: "/connectors" },
      },
      {
        title: "Explore the Brain",
        description: "Browse what Grasp knows about your company and teams.",
        does: { opens: "/brain" },
      },
    ]);
  });

  it("leads with what the Brain learned and the routine that costs the most, then today and making something", () => {
    const starters = homeStartersOf({
      brainNotes: 14,
      brainTeams: 3,
      topOpportunity: routine("quotes", { form: "app", hoursPerWeek: 7.6 }),
      hasMail: true,
      canBuild: true,
      appCount: 0,
    });
    expect(said(starters)).toStrictEqual([
      {
        title: "What Grasp knows about us",
        description: "A summary of what Grasp learned across 3 teams.",
        does: {
          asks: "Summarise what you know about our company, team by team, and where you still have questions.",
        },
      },
      {
        title: "Where we lose the most time",
        description: "Handling quotes, about 8 hours a week.",
        does: { opens: "/", search: { make: "app", opportunity: "quotes" } },
      },
      {
        title: "Brief me on today",
        description:
          "What needs a reply first, and which meetings to prepare for.",
        does: {
          asks: "Go through my inbox and calendar for today: what needs a reply first, and which meetings should I prepare for?",
        },
      },
      {
        title: "Build your first App",
        description:
          "Turn what your team tracks in spreadsheets into a shared tool.",
        does: { opens: "/", search: { make: "app" } },
      },
    ]);
  });

  it("asks how to spend less time on a routine no App or workflow is for, and offers a workflow to who has Apps", () => {
    const starters = homeStartersOf({
      brainNotes: 2,
      brainTeams: 1,
      topOpportunity: routine("onboarding", { form: "change" }),
      hasMail: false,
      canBuild: true,
      appCount: 4,
    });
    expect(
      said(starters).map(({ description, does }) => ({ description, does }))
    ).toStrictEqual([
      {
        description: "A summary of what Grasp learned about your company.",
        does: {
          asks: "Summarise what you know about our company, team by team, and where you still have questions.",
        },
      },
      {
        description: "Handling onboarding. Found in how your company works.",
        does: {
          asks: 'How could we spend less time on "Handling onboarding"? Show me where the time goes and what Grasp could take over.',
        },
      },
      {
        description: "So Grasp can brief you on meetings and draft replies.",
        does: { opens: "/connectors" },
      },
      {
        description:
          "Start a workflow on a schedule or when something arrives.",
        does: { opens: "/", search: { make: "workflow" } },
      },
    ]);
  });
});
