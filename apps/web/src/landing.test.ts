import {
  defaultFlow,
  flowScreens,
  onboardingBehind,
} from "@grasp-os/shared/onboarding-flow";
import { describe, expect, it } from "vite-plus/test";

import { heldWhileOnboarding } from "./landing.ts";

// Where someone signed in is held while their company's onboarding isn't
// behind it: its admins in the onboarding, or on the interviews' page
// alone; everyone else waiting.

const admin = { role: "admin" } as const;
const member = { role: "user" } as const;

describe("someone signed in while the company onboards", () => {
  it.each([
    { who: "an admin", identity: admin, path: "/", to: "/setup" },
    {
      who: "an admin on a link",
      identity: admin,
      path: "/inbox",
      to: "/setup",
    },
    {
      who: "an admin on the interviews' own page in the Brain, which they see alone",
      identity: admin,
      path: "/brain/interviews",
      to: "/onboarding/interviews",
    },
    {
      who: "an admin on the interviews' own page, its address ending in a slash",
      identity: admin,
      path: "/brain/interviews/",
      to: "/onboarding/interviews",
    },
    {
      who: "an admin on the interviews' own page, its address in capitals",
      identity: admin,
      path: "/Brain/Interviews",
      to: "/onboarding/interviews",
    },
    {
      who: "an admin on the interviews' page alone",
      identity: admin,
      path: "/onboarding/interviews",
      to: "/onboarding/interviews",
    },
    {
      who: "an admin in the rest of the Brain",
      identity: admin,
      path: "/brain",
      to: "/setup",
    },
    { who: "a member", identity: member, path: "/", to: "/waiting" },
    {
      who: "a builder on a link",
      identity: { role: "builder" } as const,
      path: "/apps",
      to: "/waiting",
    },
  ])("holds $who: $to", ({ identity, path, to }) => {
    expect(heldWhileOnboarding({ path, identity, behind: false })).toBe(to);
  });

  it.each([admin, member])(
    "lets everyone go on once the onboarding is behind the company",
    (identity) => {
      expect(
        heldWhileOnboarding({ path: "/inbox", identity, behind: true })
      ).toBeNull();
    }
  );
});

/** The default flow's steps, with those in `off` switched off. */
const flowWithout = (off: readonly string[], on = true) => ({
  ...defaultFlow,
  on,
  steps: defaultFlow.steps.map((step) => ({
    ...step,
    on: !off.includes(step.id),
  })),
});

describe("the onboarding being behind the company", () => {
  it("is so at once where the company goes through no onboarding, or one with every step off", () => {
    expect([
      onboardingBehind({ flow: flowWithout([], false), done: [], open: false }),
      onboardingBehind({
        flow: flowWithout(defaultFlow.steps.map(({ id }) => id)),
        done: [],
        open: false,
      }),
    ]).toStrictEqual([true, true]);
  });

  it("is so for everyone once the gate is open, and while it is closed only for an admin who finished every screen, though its people are interviewed", () => {
    const screens = flowScreens(defaultFlow);
    const closed = { flow: defaultFlow, open: false };
    expect({
      screens: screens.includes("listening"),
      adminHalfWay: onboardingBehind({
        ...closed,
        done: ["welcome", "ai", "company"],
        admin: true,
      }),
      adminDone: onboardingBehind({ ...closed, done: screens, admin: true }),
      member: onboardingBehind({ ...closed, done: screens }),
      open: onboardingBehind({ flow: defaultFlow, done: [], open: true }),
    }).toStrictEqual({
      screens: false,
      adminHalfWay: false,
      adminDone: true,
      member: false,
      open: true,
    });
  });

  it("is so once the gate is open where nobody is interviewed, or for an admin who finished every screen", () => {
    const flow = flowWithout(["about", "leads", "interviews"]);
    const finished = [
      "welcome",
      "ai",
      "company",
      "sources",
      "documents",
    ] as const;
    expect([
      onboardingBehind({
        flow,
        done: ["welcome", "ai", "company", "sources"],
        open: false,
        admin: true,
      }),
      onboardingBehind({
        flow,
        done: ["welcome", "ai", "company", "sources"],
        open: true,
      }),
      onboardingBehind({ flow, done: finished, open: false, admin: true }),
      onboardingBehind({ flow, done: finished, open: false }),
    ]).toStrictEqual([false, true, true, false]);
  });
});
