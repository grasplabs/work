import { flowPresets, flowScreens } from "@grasp-os/shared/onboarding-flow";
import type {
  OnboardingFlow,
  SetupStepId,
} from "@grasp-os/shared/onboarding-flow";
import { describe, expect, it } from "vite-plus/test";

import { tabOn } from "../testing/test-core.ts";
import { pastLastScreen, skipsToEnd, waitsForGo } from "./go.ts";

// Where the setup leaves someone who finished a flow that opens only on
// Grasp's go (go.ts): waiting, as core says now, only once core kept the
// finish, never Grasp's staff, and never over a screen asked for by name.

const onGo: OnboardingFlow = { ...flowPresets.setup, opens: "go" };
const path = flowScreens(onGo);

/**
 * The tab's connection to a core that keeps a finish or fails it
 * (`kept`), and answers whether the onboarding is behind them with
 * `behind`: what it was told, and how often it was asked.
 */
const answering = (
  behind: () => Promise<boolean>,
  kept: () => Promise<void> = async () => {
    await Promise.resolve();
  }
) => {
  const asked: { times: number; finished: string[][] } = {
    times: 0,
    finished: [],
  };
  const core = tabOn({
    onboarding: {
      finishSteps: async (screens: string[]) => {
        asked.finished.push(screens);
        await kept();
        return { done: screens };
      },
      behind: async () => {
        asked.times += 1;
        return await behind();
      },
    },
  });
  return { core, asked };
};

const outOfReach = async (): Promise<never> =>
  await Promise.reject(new Error("The onboarding is out of reach."));

describe("past the last screen of a flow that opens on Grasp's go", () => {
  it.each([
    { core: "says the go was given", behind: true, to: "in" },
    { core: "says it wasn't", behind: false, to: "wait" },
  ])(
    "goes $to once core kept the finish, where core, asked again now, $core",
    async ({ behind, to }) => {
      const { core, asked } = answering(
        async () => await Promise.resolve(behind)
      );
      await expect(
        pastLastScreen(core, { onGo: true, staff: false, screens: path })
      ).resolves.toBe(to);
      expect(asked).toStrictEqual({ times: 1, finished: [path] });
    }
  );

  it("waits where asking core whether the go was given fails", async () => {
    const { core } = answering(outOfReach);
    await expect(
      pastLastScreen(core, { onGo: true, staff: false, screens: path })
    ).resolves.toBe("wait");
  });

  it("stays to try again, asking nothing more, where core didn't keep the finish", async () => {
    const { core, asked } = answering(
      async () => await Promise.resolve(false),
      outOfReach
    );
    await expect(
      pastLastScreen(core, { onGo: true, staff: false, screens: path })
    ).resolves.toBe("not_kept");
    expect(asked.times).toBe(0);
  });

  it.each([
    { who: "Grasp's staff", onGo: true, staff: true },
    {
      who: "an admin whose flow opens as they finish",
      onGo: false,
      staff: false,
    },
  ])(
    "lets $who in without asking, whether or not core kept the finish",
    async ({ onGo: go, staff }) => {
      const kept = answering(async () => await Promise.resolve(false));
      const lost = answering(
        async () => await Promise.resolve(false),
        outOfReach
      );
      const past = await Promise.all(
        [kept, lost].map(
          async ({ core }) =>
            await pastLastScreen(core, { onGo: go, staff, screens: path })
        )
      );
      expect({
        past,
        asked: [kept.asked.times, lost.asked.times],
        told: kept.asked.finished,
      }).toStrictEqual({ past: ["in", "in"], asked: [0, 0], told: [path] });
    }
  );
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

describe("the way straight to the end of a finished setup", () => {
  const finished = {
    flow: onGo,
    place: { done: [...path] },
    behind: false,
    staff: false,
  };
  const opensAsFinished = { ...finished, flow: flowPresets.setup };
  const last: SetupStepId = path.at(-1) ?? "about";
  const cases: {
    what: string;
    data: typeof finished;
    on: SetupStepId;
    landing: SetupStepId;
    now: boolean;
    skips: boolean;
  }[] = [
    {
      what: "an earlier screen, finished",
      data: finished,
      on: "welcome",
      landing: last,
      now: false,
      skips: true,
    },
    {
      what: "an earlier screen, finished in this visit",
      data: { ...finished, place: { done: [] } },
      on: "welcome",
      landing: last,
      now: true,
      skips: true,
    },
    {
      what: "an earlier screen, still to finish",
      data: { ...finished, place: { done: path.slice(0, -1) } },
      on: "welcome",
      landing: last,
      now: false,
      skips: false,
    },
    {
      what: "the last screen, with the wait for Grasp's go after it",
      data: finished,
      on: last,
      landing: last,
      now: false,
      skips: true,
    },
    {
      what: "the last screen for Grasp's staff",
      data: { ...finished, staff: true },
      on: last,
      landing: last,
      now: false,
      skips: false,
    },
    {
      what: "the last screen once the go was given",
      data: { ...finished, behind: true },
      on: last,
      landing: last,
      now: false,
      skips: false,
    },
    {
      what: "the last screen of a flow that opens as they finish",
      data: opensAsFinished,
      on: last,
      landing: last,
      now: false,
      skips: false,
    },
    {
      what: "an earlier screen of a flow that opens as they finish",
      data: opensAsFinished,
      on: "welcome",
      landing: last,
      now: false,
      skips: true,
    },
    {
      what: "the AI step the setup holds them on while no model answers, in a flow that opens as they finish",
      data: opensAsFinished,
      on: "ai",
      landing: "ai",
      now: false,
      skips: false,
    },
    {
      what: "a screen before the AI step the setup holds them on",
      data: opensAsFinished,
      on: "welcome",
      landing: "ai",
      now: false,
      skips: true,
    },
  ];

  it.each(cases)("from $what: $skips", ({ data, on, landing, now, skips }) => {
    expect(skipsToEnd(data, path, { on, landing, finishedNow: now })).toBe(
      skips
    );
  });
});
