// @vitest-environment happy-dom
import { participationNotice } from "@grasp-os/shared/interview-links";
import type {
  InterviewProgress,
  InterviewSession,
} from "@grasp-os/shared/interview-links";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { leaveInterview } from "./api.ts";
import { secondsLeft } from "./countdown.tsx";
import { holdSession, progressNow, releaseInterview } from "./kept.ts";
import { stopLoop } from "./loop.ts";
import { InterviewPage } from "./page.tsx";
import { agentSdkLoaded } from "./test-agent-sdk.ts";
import {
  askedNames,
  coreFailing,
  hashingAtOnce,
  reachFakeInterview,
} from "./test-interview.ts";
import type { Asked } from "./test-interview.ts";

// Opened again on a spoken interview under way, nothing on the page was
// pressed yet, so the browser holds sound back: Stephen's voice played to
// nobody until they paused and carried on (Ruben, 2026-12-04). It opens
// paused instead, opening no conversation, and their press to go on is
// what lets him be heard. Agreeing to take part asks core once, however
// fast the button is pressed twice.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// The English catalog, which the page loads as they pick English (i18n.ts
// `chooseLocale`), and ElevenLabs's SDK and its audio worklets, which it
// then fetches ahead (live.ts `warmAgent`): fetched while this file loads,
// before any hook or test runs or any test's clock is faked, so none of the
// time one is given goes to it, however busy the machine is.
await Promise.all([import("../locales/en/messages.po"), agentSdkLoaded()]);

let root: Root | undefined;

/** The page's clock as it opens. */
const now = Date.parse("2026-12-04T10:00:00Z");

/** An interview under way, spoken. */
const underWay: InterviewProgress = {
  person: "progress",
  told: true,
  mode: "talk",
  lines: [
    { from: "stephen", text: "What does your week look like?" },
    { from: "person", text: "Mostly tickets." },
  ],
  facts: [],
  phase: "week",
  wants: "answer",
  startedAt: now - 60_000,
  // Their last turn, half a minute before the page opened again.
  seenAt: now - 30_000,
  confirmed: 0,
  adding: false,
  addedAt: 0,
};

/** Summed up and said goodbye, but never agreed to: it broke off at the end. */
const atItsEnd: InterviewProgress = {
  ...underWay,
  facts: [
    {
      id: "f1",
      tag: "step",
      text: "You work through tickets.",
      record: "Work through tickets.",
    },
  ],
  phase: "readback",
  wants: "end",
};

const session: InterviewSession = {
  state: "open",
  name: "Oli",
  team: "Ops",
  lead: null,
  kind: "own",
  closes: "2026-12-31",
  closed: false,
  reminds: true,
  readOnly: false,
  progress: underWay,
  feedback: null,
  version: 1,
  withdrawn: false,
  removing: false,
};

/** What the page asked of core's interview, in turn. */
let asked: Asked[] = [];

/** Whether the page asked core for a conversation. */
const conversationOpened = (): boolean =>
  askedNames(asked).includes("openVoice");

const button = (name: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>("button")].find(
    (each) =>
      each.textContent === name || each.getAttribute("aria-label") === name
  );

/** Presses `name`, then moves the page's clock on past the moment the conversation waits to start. */
const press = async (name: string): Promise<void> => {
  const found = button(name);
  if (found === undefined) {
    throw new Error(`No button "${name}"`);
  }
  await act(async () => {
    found.click();
    await vi.advanceTimersByTimeAsync(1000);
  });
};

/** The page on `progress`, with the browser's activation as `hasBeenActive` says. */
const opened = async (
  progress: InterviewProgress,
  hasBeenActive: boolean
): Promise<void> => {
  // Nothing else the page asks for reaches a network.
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async () => {
      await Promise.resolve();
      throw new TypeError("Failed to fetch");
    })
  );
  ({ asked } = reachFakeInterview({
    save: async () => await Promise.resolve({ saved: true, version: 2 }),
    approve: async () =>
      await Promise.resolve({
        approved: true,
        receipt: "receipt",
        at: "2026-12-04T10:01:00Z",
      }),
    participate: async () =>
      await Promise.resolve({
        notice: participationNotice.version,
        at: "2026-12-04T10:01:00Z",
      }),
    // No conversation joins here: whether the page asked for one is what counts.
    openVoice: async () => {
      await Promise.resolve();
      throw coreFailing();
    },
  }));
  Object.defineProperty(navigator, "userActivation", {
    configurable: true,
    value: { hasBeenActive, isActive: false },
  });
  holdSession({ ...session, progress });
  const rootRoute = createRootRoute({ component: Outlet });
  const page = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => <InterviewPage session={{ ...session, progress }} />,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([page]),
    history: createMemoryHistory(),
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
    await vi.advanceTimersByTimeAsync(1000);
  });
};

describe("opening a spoken interview again before anything was pressed", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now });
    hashingAtOnce();
  });

  afterEach(async () => {
    await act(async () => {
      root?.unmount();
      stopLoop({ keep: false });
      await Promise.resolve();
    });
    root = undefined;
    releaseInterview();
    leaveInterview();
    asked = [];
    document.body.replaceChildren();
    Reflect.deleteProperty(navigator, "userActivation");
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("waits paused, opening no conversation, until Continue opens it", async () => {
    await opened(underWay, false);
    expect({
      continues: button("Continue") !== undefined,
      opened: conversationOpened(),
      // Not asked their language again, they can still change it.
      language:
        document.querySelector('header [data-guide="language"] button') !==
        null,
    }).toStrictEqual({ continues: true, opened: false, language: true });
    await press("Continue");
    expect(conversationOpened()).toBeTruthy();
  });

  it("counts none of the wait paused on the clock, and all that came before it", async () => {
    await opened(underWay, false);
    const leftOnOpening = secondsLeft(progressNow(), Date.now());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20 * 60_000);
    });
    await act(async () => {
      button("Continue")?.click();
      await Promise.resolve();
    });

    // About a minute of the 20 was used before: 19 left, none of the 20 waited taken or given back.
    expect({
      left: Math.round(leftOnOpening / 60),
      after: secondsLeft(progressNow(), Date.now()),
    }).toStrictEqual({ left: 19, after: leftOnOpening });
  });

  it("at its end, Continue opens the conversation at once", async () => {
    await opened(atItsEnd, false);
    expect(conversationOpened()).toBeFalsy();
    await press("Continue");
    expect({
      opened: conversationOpened(),
      pausedAgain: button("Continue") !== undefined,
    }).toStrictEqual({ opened: true, pausedAgain: false });
  });

  it("at its end, I’m done thanks them", async () => {
    await opened(atItsEnd, false);
    await press("I’m done");
    expect({
      thanked: document.body.textContent?.includes("Thank you, Oli.") ?? false,
      pausedAgain: button("Continue") !== undefined,
    }).toStrictEqual({ thanked: true, pausedAgain: false });
  });

  it("asks again for what core holds as not agreed to in a completed interview, saving nothing until I’m done, and offers to delete it", async () => {
    await opened({ ...atItsEnd, person: "completed" }, false);
    const onOpening = {
      asked: askedNames(asked),
      // "Hold to delete my interview".
      deletes:
        document.querySelector('button[aria-label$="delete my interview"]') !==
        null,
    };
    await press("I’m done");
    expect({
      onOpening,
      after: askedNames(asked),
      thanked: document.body.textContent?.includes("Thank you, Oli.") ?? false,
    }).toStrictEqual({
      onOpening: { asked: [], deletes: true },
      after: ["save", "approve"],
      thanked: true,
    });
  });

  it("asks core once to keep that they take part, though Let’s start is pressed twice at once", async () => {
    await opened(
      {
        ...underWay,
        told: false,
        startedAt: null,
        seenAt: undefined,
        lines: [],
      },
      true
    );
    // Their language first, as the page asks before anything else.
    await press("English");
    // The language comes in on its own time (its messages load), then the ask.
    await vi.waitFor(async () => {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });
      if (button("Let’s start") === undefined) {
        throw new Error("Not asked yet");
      }
    });
    await act(async () => {
      button("Let’s start")?.click();
      button("Let’s start")?.click();
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(
      askedNames(asked).filter((method) => method === "participate")
    ).toHaveLength(1);
  });
});
