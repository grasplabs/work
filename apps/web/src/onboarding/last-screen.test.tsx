// @vitest-environment happy-dom
import type { OnboardingView } from "@grasp-os/shared/onboarding";
import { noChoices } from "@grasp-os/shared/onboarding-choices";
import { noContext } from "@grasp-os/shared/onboarding-context";
import type { SetupStepId } from "@grasp-os/shared/onboarding-flow";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useNavigate,
  useSearch,
} from "@tanstack/react-router";
import { act, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { tabOn } from "../test-core.ts";
import { useCore } from "../use-core.ts";
import { setVoiceOn } from "../voice/voice.ts";
import { CalmFrame } from "./calm-frame.tsx";
import { NotKept, useFinish } from "./last-screen.tsx";
import { PlanStory } from "./plan-story.tsx";
import type { SetupData } from "./step-parts.ts";

// Going on past the setup's last screen where the company's Grasp opens
// only on Grasp's go (last-screen.tsx), as the setup wires it
// (routes/setup.tsx): one finish at a time, and only from the screen
// that is last now; where core didn't keep it, the admin stays, told so
// with Try again, which finishes again, until they move to another screen
// or staff add one after it; a finish that comes back after they moved or
// left does nothing more; and on the plan's story, which covers the frame,
// that is said over the story, whose ways come back.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
// happy-dom loads no fonts; the story waits on the page's being ready.
Object.defineProperty(document, "fonts", {
  configurable: true,
  value: { ready: Promise.resolve() },
});

const notKept = "I couldn’t save that you’ve finished. Try again in a moment.";

/**
 * The company's flow as the setup has it loaded: its screens, which a test
 * changes as a reload of the flow would after staff changed it.
 */
const flow: { screens: SetupStepId[]; heard: Set<() => void> } = {
  screens: ["welcome", "about"],
  heard: new Set(),
};

const reloadFlow = (screens: SetupStepId[]): void => {
  act(() => {
    flow.screens = screens;
    for (const told of flow.heard) {
      told();
    }
  });
};

const hearFlow = (told: () => void) => {
  flow.heard.add(told);
  return () => {
    flow.heard.delete(told);
  };
};

const screensNow = () => flow.screens;

const view: OnboardingView = {
  roster: null,
  plan: null,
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

const data: SetupData = {
  admin: "Ada",
  company: "Acme",
  view,
  links: [],
  documents: [],
  directory: null,
  suites: [],
  sendingDomain: "mail.example.test",
  onGo: true,
  choices: noChoices,
  signIn: ["microsoft"],
  ai: null,
  identity: {
    userId: "ada",
    email: "ada@acme.test",
    name: "Ada",
    role: "admin",
    teams: [],
    staff: false,
    expiresAt: "2026-11-24T00:00:00Z",
  },
};

let root: Root | undefined;

/** Lets every pending promise and render settle. */
const settled = async (): Promise<void> => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, 0);
    await promise;
  });
};

/** The setup at `/setup?step=…`, its way on a step forward or, on the last screen, the finish. */
const Setup = () => {
  const { step: asked } = useSearch({ strict: false });
  const screens = useSyncExternalStore(hearFlow, screensNow);
  const step = screens.find((each) => each === asked) ?? "welcome";
  const navigate = useNavigate();
  const last = useFinish({
    core: useCore(),
    onGo: true,
    staff: false,
    screens,
    step,
    wait: async () => {
      await navigate({ to: "/waiting" });
    },
    goIn: async () => {
      await navigate({ to: "/" });
    },
  });
  const onward = async (): Promise<void> => {
    const next = screens[screens.indexOf(step) + 1];
    if (next === undefined) {
      await last.finish();
      return;
    }
    await navigate({ to: "/setup", search: { step: next } });
  };
  return (
    // The setup's frame, which the plan's story covers.
    <CalmFrame covered={step === "about"} userId="ada">
      <NotKept last={last} />
      {step === "about" ? (
        <PlanStory data={data} onward={onward} path={screens} />
      ) : (
        <>
          <p>On the {step} screen</p>
          <button
            onClick={() => {
              void onward();
            }}
            type="button"
          >
            Go on
          </button>
        </>
      )}
    </CalmFrame>
  );
};

/**
 * The setup at `at`, its core keeping each finish as `keeps` answers it
 * (a failure, or a promise the test settles), and saying the go wasn't
 * given: how often it was asked to keep one, and where the page is.
 */
const opened = async (
  at: string,
  shown: SetupStepId[],
  keeps: (() => Promise<void>)[]
) => {
  flow.screens = shown;
  const asked: { finishes: number; screens: SetupStepId[][] } = {
    finishes: 0,
    screens: [],
  };
  const core = tabOn({
    onboarding: {
      finishSteps: async (screens: SetupStepId[]) => {
        const answer = keeps[asked.finishes];
        asked.finishes += 1;
        asked.screens.push(screens);
        await answer?.();
        return { done: screens };
      },
      behind: async () => await Promise.resolve(false),
    },
  });
  const top = createRootRoute({ component: Outlet });
  // The platform's frame, by its id, whose code the story loads ahead.
  const shell = createRoute({
    getParentRoute: () => top,
    id: "_shell",
    component: Outlet,
  });
  const router = createRouter({
    routeTree: top.addChildren([
      createRoute({
        getParentRoute: () => top,
        path: "/setup",
        validateSearch: (search: Record<string, unknown>) => ({
          step: typeof search.step === "string" ? search.step : undefined,
        }),
        component: Setup,
      }),
      createRoute({
        getParentRoute: () => top,
        path: "/waiting",
        component: () => <p>Waiting</p>,
      }),
      shell.addChildren([
        createRoute({
          getParentRoute: () => shell,
          path: "/",
          component: () => <p>The platform</p>,
        }),
      ]),
    ]),
    history: createMemoryHistory({ initialEntries: [at] }),
    context: { core },
  });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nProvider>
    );
    await router.load();
  });
  await settled();
  return {
    asked,
    at: () => router.state.location.href,
    moveTo: async (step: "about" | "ai" | "welcome") => {
      await act(async () => {
        await router.navigate({ to: "/setup", search: { step } });
      });
      await settled();
    },
    leave: async () => {
      await act(async () => {
        await router.navigate({ to: "/" });
      });
      await settled();
    },
  };
};

/** The button named `name` within `inside`. */
const button = (name: string, inside: ParentNode = document) =>
  [...inside.querySelectorAll("button")].find(
    (each) =>
      (each.getAttribute("aria-label") ?? each.textContent?.trim()) === name
  );

/** Presses the button named `name`, as the `nth` press of one double click. */
const press = async (
  name: string,
  inside: ParentNode = document,
  nth = 1
): Promise<void> => {
  const found = button(name, inside);
  if (found === undefined) {
    throw new Error(`No button "${name}"`);
  }
  await act(async () => {
    found.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true, detail: nth })
    );
    await Promise.resolve();
  });
  await settled();
};

/** The error bar's words, wherever one shows them. */
const saysNotKept = (inside: ParentNode = document) =>
  [...inside.querySelectorAll('[data-slot="top-error"]')].some(
    (bar) => !bar.hasAttribute("inert") && bar.textContent?.includes(notKept)
  );

/** The plan's story's stage, over the frame. */
const stage = (): ParentNode =>
  document.querySelector('section[data-mode="dark"]') ?? document;

const outOfReach = async (): Promise<never> =>
  await Promise.reject(new Error("The onboarding is out of reach."));

describe("the setup's last screen where Grasp opens on its go", () => {
  beforeEach(() => {
    setVoiceOn(false);
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("finishes once however often it is pressed while a finish is on its way", async () => {
    const answer = Promise.withResolvers<boolean>();
    const page = await opened(
      "/setup?step=welcome",
      ["welcome"],
      [
        async () => {
          await answer.promise;
        },
      ]
    );
    await press("Go on");
    await press("Go on");
    await press("Go on");
    const meanwhile = page.asked.finishes;
    await act(async () => {
      answer.resolve(true);
      await Promise.resolve();
    });
    await settled();

    expect({ meanwhile, at: page.at() }).toStrictEqual({
      meanwhile: 1,
      at: "/waiting",
    });
  });

  it("says a finish core didn't keep, finishes again on Try again, and leaves the words behind on another screen", async () => {
    const page = await opened(
      "/setup?step=ai",
      ["welcome", "ai"],
      [outOfReach, outOfReach]
    );
    await press("Go on");
    const failed = { said: saysNotKept(), at: page.at() };
    await press("Try again");
    const again = {
      said: saysNotKept(),
      finishes: page.asked.finishes,
      at: page.at(),
    };
    await page.moveTo("welcome");
    const elsewhere = saysNotKept();
    await page.moveTo("ai");

    expect({
      failed,
      again,
      elsewhere,
      back: saysNotKept(),
    }).toStrictEqual({
      failed: { said: true, at: "/setup?step=ai" },
      // Tried again, a finish again, failed again: still here, told so.
      again: { said: true, finishes: 2, at: "/setup?step=ai" },
      elsewhere: false,
      back: false,
    });
  });

  it("goes a step forward, finishing nothing, once staff add a screen after the one whose finish wasn't kept", async () => {
    const page = await opened("/setup?step=welcome", ["welcome"], [outOfReach]);
    await press("Go on");
    const failed = saysNotKept();
    reloadFlow(["welcome", "ai"]);
    await settled();
    const reloaded = {
      said: saysNotKept(),
      tryAgain: button("Try again")?.closest("[inert]") === null,
    };
    await press("Go on");

    expect({
      failed,
      reloaded,
      finished: page.asked.screens,
      at: page.at(),
    }).toStrictEqual({
      failed: true,
      reloaded: { said: false, tryAgain: false },
      finished: [["welcome"]],
      at: "/setup?step=ai",
    });
  });

  it("does nothing more with a finish that comes back after they moved to another screen", async () => {
    const answer = Promise.withResolvers<boolean>();
    const page = await opened(
      "/setup?step=ai",
      ["welcome", "ai"],
      [
        async () => {
          await answer.promise;
        },
      ]
    );
    await press("Go on");
    await page.moveTo("welcome");
    await act(async () => {
      answer.resolve(true);
      await Promise.resolve();
    });
    await settled();

    expect({ finishes: page.asked.finishes, at: page.at() }).toStrictEqual({
      finishes: 1,
      at: "/setup?step=welcome",
    });
  });

  it("does nothing more with a finish that comes back after they left the setup", async () => {
    const answer = Promise.withResolvers<boolean>();
    const page = await opened(
      "/setup?step=welcome",
      ["welcome"],
      [
        async () => {
          await answer.promise;
        },
      ]
    );
    await press("Go on");
    await page.leave();
    await act(async () => {
      answer.resolve(true);
      await Promise.resolve();
    });
    await settled();

    expect({ finishes: page.asked.finishes, at: page.at() }).toStrictEqual({
      finishes: 1,
      at: "/",
    });
  });

  it("tells the plan's story and stays with it when a double click lands on its Skip or its Continue", async () => {
    const page = await opened("/setup?step=about", ["welcome", "about"], []);
    // The second press of a double click on the Continue before the story.
    await press("Skip", stage(), 2);
    const told = button("Skip", stage()) !== undefined;
    await press("Skip", stage());
    await press("Continue", stage(), 2);
    const stayed = page.asked.finishes;
    await press("Continue", stage());

    expect({ told, stayed, finishes: page.asked.finishes }).toStrictEqual({
      told: true,
      stayed: 0,
      finishes: 1,
    });
  });

  it("says a finish core didn't keep over the plan's story, whose ways come back, and goes on once Try again finishes", async () => {
    const page = await opened(
      "/setup?step=about",
      ["welcome", "about"],
      [outOfReach, outOfReach]
    );
    // The story is told once in a visit: not again if a test before this one had it told.
    if (button("Skip", stage()) !== undefined) {
      await press("Skip", stage());
    }
    await press("Continue", stage());
    const failed = {
      said: saysNotKept(stage()),
      // Over the story alone: the frame under it says nothing, nor offers its Try again.
      times: [...document.querySelectorAll('[data-slot="top-error"]')].filter(
        (bar) => bar.textContent?.includes(notKept)
      ).length,
      ways: stage().querySelector("footer")?.hasAttribute("inert"),
      at: page.at(),
    };
    // Its own way on works again: a press finishes again, which fails again.
    await press("Continue", stage());
    const pressedAgain = page.asked.finishes;
    await press("Try again", stage());

    expect({
      failed,
      pressedAgain,
      finishes: page.asked.finishes,
      at: page.at(),
    }).toStrictEqual({
      failed: { said: true, times: 1, ways: false, at: "/setup?step=about" },
      pressedAgain: 2,
      finishes: 3,
      at: "/waiting",
    });
  });
});
