import { setTimeout as sleep } from "node:timers/promises";

// @vitest-environment happy-dom
import type { InterviewProgress } from "@grasp-os/shared/interview-links";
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
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { OpenSession } from "./api.ts";
import { holdInterview, releaseInterview } from "./kept.ts";
import { InterviewPage } from "./page.tsx";

// Opened again on a spoken interview under way, nothing on the page was
// pressed yet, so the browser holds sound back: Stephen's voice played to
// nobody until they paused and carried on (Ruben, 2026-12-04). It opens
// paused instead, opening no conversation, and their press to go on is
// what lets him be heard.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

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
  startedAt: Date.now() - 60_000,
  confirmed: 0,
  adding: false,
  addedAt: 0,
};

const session: OpenSession = {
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

/** Where the page called core, in turn. */
const called: string[] = [];

const continueButton = (): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>("button")].find(
    (each) =>
      each.textContent === "Continue" ||
      each.getAttribute("aria-label") === "Continue"
  );

/** The page, opened with the browser's activation as `hasBeenActive` says. */
const opened = async (hasBeenActive: boolean): Promise<void> => {
  vi.stubGlobal(
    "fetch",
    vi.fn<(input: string) => Promise<Response>>(async (input) => {
      await Promise.resolve();
      called.push(input);
      return Response.json({ saved: true, version: 2 });
    })
  );
  Object.defineProperty(navigator, "userActivation", {
    configurable: true,
    value: { hasBeenActive, isActive: false },
  });
  holdInterview({
    secret: "s".repeat(43),
    kind: "own",
    version: 1,
    progress: underWay,
  });
  const rootRoute = createRootRoute({ component: Outlet });
  const page = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => <InterviewPage session={session} />,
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
  });
};

describe("opening a spoken interview again before anything was pressed", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    releaseInterview();
    called.length = 0;
    document.body.replaceChildren();
    Reflect.deleteProperty(navigator, "userActivation");
    vi.unstubAllGlobals();
  });

  it("waits paused, with Continue, and opens no conversation", async () => {
    await opened(false);
    await vi.waitFor(
      () => {
        if (continueButton() === undefined) {
          throw new Error("No Continue yet");
        }
      },
      { timeout: 2000, interval: 5 }
    );
    await act(async () => {
      await sleep(200);
    });
    expect(called.filter((url) => url.includes("/voice"))).toStrictEqual([]);
  });
});
