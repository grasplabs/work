import type { OnboardingView } from "@grasp-os/shared/onboarding";
import { noContext } from "@grasp-os/shared/onboarding-context";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { choiceOfPlan } from "./send-plan.ts";
import { aiDraft, orgDraft, planDraft } from "./setup-drafts.ts";
import type { AiReadiness } from "./setup.ts";
import { aiFrom, unsavedIn } from "./unsaved.ts";

// Whether the setup holds a change core doesn't have (unsaved.ts), read
// from the drafts the steps keep against what core has now: a change
// made against what core no longer has, or made back to what it has, or
// to a plan that can't be saved any more, holds nothing.

const today = "2026-11-23";

const roster: NonNullable<OnboardingView["roster"]> = {
  teams: [
    { id: "sales", name: "Sales", lead: "ana", does: "", off: false },
    { id: "ops", name: "Ops", lead: "bo", does: "", off: false },
  ],
  people: [
    {
      id: "ana",
      name: "Ana",
      email: "ana@acme.test",
      team: "sales",
      title: "",
      away: false,
    },
    {
      id: "bo",
      name: "Bo",
      email: "bo@acme.test",
      team: "ops",
      title: "",
      away: false,
    },
  ],
};

const plan = { start: "2026-11-24", days: 14, later: { ops: null } };

const view: OnboardingView = {
  roster,
  plan,
  progress: null,
  agreed: true,
  paused: false,
  kickoff: null,
  teamsInBrain: null,
  sponsor: null,
  context: noContext,
  waiting: 0,
  mailSends: true,
  mailDomain: "mail.example.test",
  mailHeld: null,
};

/** Ana's link out: once the first day passed, its plan is fixed. */
const anaOut = {
  person: "ana",
  name: "Ana",
  team: "Sales",
  email: "ana@acme.test",
  path: "/interview",
  fresh: false,
  mailFailed: false,
  resends: false,
};

/** Grasp's AI as core has it: whether a model answers, and on whose. */
const aiOn = (source: "grasp" | "own", ready: boolean): AiReadiness => ({
  ready,
  listing: {
    access: { organization: true, personal: false },
    source,
    grasp: {
      available: true,
      model: {
        model: "anthropic/claude-sonnet-5-5",
        name: "Claude Sonnet 5.5",
      },
      small: { model: "openai/gpt-6-luna", name: "GPT-6 Luna" },
      whereItRuns: "Anthropic, United States",
      month: { spentUsd: 0, limitUsd: 100, reached: false },
      chatsBlocked: null,
    },
    providers: [],
    offered: [],
    choice: null,
    small: { chosen: null, usable: false, automatic: null },
    platform: [],
  },
});

const setup = { view, links: [], ai: aiOn("grasp", true) };

describe("a change the setup holds unsaved", () => {
  afterEach(() => {
    // Each draft made against what no core has: none holds anything.
    orgDraft.keep("forgotten", roster);
    planDraft.keep("forgotten", choiceOfPlan(plan));
    aiDraft.keep("forgotten", "grasp");
  });

  it("is none with nothing drafted", () => {
    expect({ held: unsavedIn(setup, today) }).toStrictEqual({ held: false });
  });

  it("is leads changed and not confirmed, and none once they are as core has them", () => {
    const from = JSON.stringify(roster);
    orgDraft.keep(from, {
      ...roster,
      teams: roster.teams.map((team) => ({ ...team, lead: null })),
    });
    const changed = unsavedIn(setup, today);
    orgDraft.keep(from, roster);
    expect({ changed, back: unsavedIn(setup, today) }).toStrictEqual({
      changed: true,
      back: false,
    });
  });

  it("is a plan changed that can still be saved, never one whose first day passed with links out", () => {
    const from = JSON.stringify(plan);
    const anaFresh = { ...anaOut, fresh: true, mailFailed: true };
    planDraft.keep(from, { ...choiceOfPlan(plan), day: "2026-11-25" });
    expect({
      open: unsavedIn(setup, today),
      fixed: unsavedIn({ ...setup, links: [anaOut] }, "2026-12-01"),
      freshFixed: unsavedIn({ ...setup, links: [anaFresh] }, "2026-12-01"),
      // None reached anyone, and another day sends them again.
      missed: unsavedIn(
        { ...setup, links: [{ ...anaFresh, resends: true }] },
        "2026-12-01"
      ),
      // One reached someone: the day had its effect.
      partly: unsavedIn(
        { ...setup, links: [{ ...anaFresh, resends: true }, anaOut] },
        "2026-12-01"
      ),
      onTheDay: unsavedIn({ ...setup, links: [anaOut] }, "2026-11-24"),
    }).toStrictEqual({
      open: true,
      fixed: false,
      freshFixed: false,
      missed: true,
      partly: false,
      onTheDay: true,
    });
  });

  it("is no plan where it is as saved for the teams that take part now, a team held in it since switched off", () => {
    const off = {
      ...view,
      roster: {
        ...roster,
        teams: roster.teams.map((team) =>
          team.id === "ops" ? { ...team, off: true } : team
        ),
      },
    };
    planDraft.keep(JSON.stringify(plan), choiceOfPlan(plan));
    expect({ held: unsavedIn({ ...setup, view: off }, today) }).toStrictEqual({
      held: false,
    });
  });

  it("is a way picked for the AI other than the one in use, or any while no model answers", () => {
    const ours = aiOn("grasp", true);
    const none = aiOn("own", false);
    aiDraft.keep(aiFrom(ours), "own");
    const other = unsavedIn({ ...setup, ai: ours }, today);
    aiDraft.keep(aiFrom(ours), "grasp");
    const same = unsavedIn({ ...setup, ai: ours }, today);
    aiDraft.keep(aiFrom(none), "grasp");
    const noModel = unsavedIn({ ...setup, ai: none }, today);
    // Core has another AI since: the way picked was made against what it no longer has.
    const since = unsavedIn({ ...setup, ai: ours }, today);
    expect({ other, same, noModel, since }).toStrictEqual({
      other: true,
      same: false,
      noModel: true,
      since: false,
    });
  });
});
