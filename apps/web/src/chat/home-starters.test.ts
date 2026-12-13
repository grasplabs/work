import { i18n } from "@lingui/core";
import { describe, expect, it } from "vite-plus/test";

import { homeStartersOf } from "./home-starters.ts";
import type { HomeFacts, HomeStarter } from "./home-starters.ts";

// What Chat's start offers someone who has never chatted: up to four
// starting points, chosen from what Grasp knows of them, each filling the
// box with a question or leading to its page.

i18n.loadAndActivate({ locale: "en", messages: {} });

/** Someone of whom nothing is known yet, who doesn't build. */
const nothing: HomeFacts = {
  brainNotes: 0,
  brainTeams: 0,
  admin: false,
  mail: "offered",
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

  it("leads with what the Brain learned and the admin's opportunities, then today and making something", () => {
    const starters = homeStartersOf({
      brainNotes: 14,
      brainTeams: 3,
      admin: true,
      mail: "active",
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
        description: "What Grasp could automate, largest first.",
        does: { opens: "/brain/opportunities" },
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

  it("offers a workflow to a builder with Apps and no available mail account", () => {
    const starters = homeStartersOf({
      ...nothing,
      mail: "unavailable",
      canBuild: true,
      appCount: 4,
    });
    expect(said(starters)).toStrictEqual([
      {
        title: "Automate a routine",
        description:
          "Start a workflow on a schedule or when something arrives.",
        does: { opens: "/", search: { make: "workflow" } },
      },
    ]);
  });
});
