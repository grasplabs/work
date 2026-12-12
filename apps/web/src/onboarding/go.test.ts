import { flowPresets, flowScreens } from "@grasp-os/shared/onboarding-flow";
import type { OnboardingFlow } from "@grasp-os/shared/onboarding-flow";
import { describe, expect, it } from "vite-plus/test";

import { tabOn } from "../test-core.ts";
import { pastLastScreen, waitsForGo } from "./go.ts";

// Where the setup leaves someone who finished a flow that opens only on
// Grasp's go (go.ts): waiting, as core says now, never Grasp's staff, and
// never over a screen asked for by name.

const onGo: OnboardingFlow = { ...flowPresets.setup, opens: "go" };
const path = flowScreens(onGo);

/** The tab's connection to a core that answers whether the onboarding is behind them with `behind`. */
const answering = (behind: () => Promise<boolean>) => {
  const asked = { times: 0 };
  const core = tabOn({
    onboarding: {
      behind: async () => {
        asked.times += 1;
        return await behind();
      },
    },
  });
  return { core, asked };
};

describe("past the last screen of a flow that opens on Grasp's go", () => {
  it.each([
    { core: "says the go was given", behind: true, to: "in" },
    { core: "says it wasn't", behind: false, to: "wait" },
  ])("goes $to where core, asked again now, $core", async ({ behind, to }) => {
    const { core, asked } = answering(
      async () => await Promise.resolve(behind)
    );
    await expect(
      pastLastScreen(core, { onGo: true, staff: false })
    ).resolves.toBe(to);
    expect(asked.times).toBe(1);
  });

  it("waits where asking core fails", async () => {
    const { core } = answering(
      async () =>
        await Promise.reject(new Error("The onboarding is out of reach."))
    );
    await expect(
      pastLastScreen(core, { onGo: true, staff: false })
    ).resolves.toBe("wait");
  });

  it.each([
    { who: "Grasp's staff", onGo: true, staff: true },
    {
      who: "an admin whose flow opens as they finish",
      onGo: false,
      staff: false,
    },
  ])("lets $who in without asking", async ({ onGo: go, staff }) => {
    const { core, asked } = answering(async () => await Promise.resolve(false));
    await expect(pastLastScreen(core, { onGo: go, staff })).resolves.toBe("in");
    expect(asked.times).toBe(0);
  });
});

describe("the setup showing the wait for Grasp's go", () => {
  const finished = {
    flow: onGo,
    place: { done: path },
    behind: false,
    staff: false,
  };

  it.each([
    {
      what: "every screen finished",
      data: finished,
      now: false,
      asked: false,
      waits: true,
    },
    {
      what: "the last screen passed in this visit",
      data: { ...finished, place: { done: [] } },
      now: true,
      asked: false,
      waits: true,
    },
    {
      what: "a screen asked for by name",
      data: finished,
      now: false,
      asked: true,
      waits: false,
    },
    {
      what: "a screen asked for by name once they finished in this visit",
      data: finished,
      now: true,
      asked: true,
      waits: false,
    },
    {
      what: "Grasp's staff",
      data: { ...finished, staff: true },
      now: true,
      asked: false,
      waits: false,
    },
    {
      what: "the go given",
      data: { ...finished, behind: true },
      now: true,
      asked: false,
      waits: false,
    },
    {
      what: "a screen still to finish",
      data: { ...finished, place: { done: path.slice(0, -1) } },
      now: false,
      asked: false,
      waits: false,
    },
    {
      what: "a flow that opens as they finish",
      data: { ...finished, flow: flowPresets.setup },
      now: true,
      asked: false,
      waits: false,
    },
  ])("for $what: $waits", ({ data, now, asked, waits }) => {
    expect(waitsForGo(data, path, { finishedNow: now, asked })).toBe(waits);
  });
});
