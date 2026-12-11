// @vitest-environment happy-dom
import { SidebarProvider } from "@grasp-os/ui/components/sidebar";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  redirect,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { Route as brainRoute } from "../routes/_shell.brain.tsx";
import { untilShown } from "../test-dom.ts";
import { buildBrain } from "./brain.ts";
import { testWorkspace } from "./test-workspace.ts";

// The Brain's bar names the page shown (current-page.ts): it changes in
// the same frame as the page beneath it, its skeleton included, never
// ahead of it; and leaving the Brain for a page that reads first leaves
// the bar as it is until that page's skeleton replaces the Brain.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// The layout's own code, which its route's component brings in a file of its
// own (the router plugin's code splitting): fetched while this file loads,
// before any hook or test runs, so none of the time one is given goes to it,
// however busy the machine is.
await brainRoute.options.component?.preload?.();

let root: Root | undefined;

/** Whether `selector` matches in the document now. */
const shownNow = (selector: string): boolean =>
  document.querySelector(selector) !== null;

/**
 * The bar's crumbs, as read; none when no bar shows (React hides a page
 * left while the next one's skeleton shows: `display: none`).
 */
const bar = (): string | null => {
  const shown = [...document.querySelectorAll("header nav")].find(
    (nav) => nav.closest('[style*="display: none"]') === null
  );
  return shown?.textContent ?? null;
};

/**
 * The Brain, on `start`, beside the app's pages: Sources and Memories,
 * pages of its own that show at once; Opportunities and an App, which read
 * before they show until their gate opens, each with its skeleton
 * (`data-skeleton`); Skills, a link that leads on to Sources; a section
 * whose read fails.
 */
const brainOn = async (start: string) => {
  const gates = {
    opportunities: Promise.withResolvers<boolean>(),
    app: Promise.withResolvers<boolean>(),
  };
  const workspace = testWorkspace();
  const top = createRootRoute({
    component: () => (
      <SidebarProvider>
        <Outlet />
      </SidebarProvider>
    ),
  });
  // The shell's part: an admin signed in, in the page's context.
  const shell = createRoute({
    getParentRoute: () => top,
    id: "_shell",
    beforeLoad: () => ({ identity: { userId: "me", role: "admin" } }),
  });
  const brainAt = {
    path: "brain",
    getParentRoute: () => shell,
    // The brain as its layout reads it.
    loader: () => ({
      state: "ready" as const,
      data: { workspace, brain: buildBrain(workspace), syncs: [] },
    }),
  };
  // SAFETY: a place in the tree, as routeTree.gen.ts gives each route.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const placed = brainAt as Parameters<typeof brainRoute.update>[0];
  const brain = brainRoute.update(placed);
  const page = (path: string, name: string) =>
    createRoute({
      getParentRoute: () => brain,
      path,
      component: () => <p data-page={name}>{name}</p>,
    });
  const opportunities = createRoute({
    getParentRoute: () => brain,
    path: "opportunities",
    loader: async () => await gates.opportunities.promise,
    pendingComponent: () => <p data-skeleton="Opportunities">Loading</p>,
    component: () => <p data-page="Opportunities">Opportunities</p>,
  });
  const skills = createRoute({
    getParentRoute: () => brain,
    path: "skills",
    beforeLoad: () => {
      // oxlint-disable-next-line typescript/only-throw-error -- the router redirects on a thrown redirect
      throw redirect({ to: "/brain/sources" });
    },
  });
  const section = createRoute({
    getParentRoute: () => brain,
    path: "sections/$sectionId",
    loader: () => {
      throw new Error("The section couldn't be read");
    },
    errorComponent: () => <p data-failed="Section">Not loaded</p>,
    component: () => <p data-page="Section">Section</p>,
  });
  const app = createRoute({
    getParentRoute: () => shell,
    path: "apps/$app",
    loader: async () => await gates.app.promise,
    pendingComponent: () => <p data-skeleton="App">Loading</p>,
    component: () => <p data-page="App">App</p>,
  });
  const router = createRouter({
    routeTree: top.addChildren([
      shell.addChildren([
        brain.addChildren([
          page("sources", "Sources"),
          page("memories", "Memories"),
          opportunities,
          skills,
          section,
        ]),
        app,
      ]),
    ]),
    history: createMemoryHistory({ initialEntries: [start] }),
    context: { core: {} },
    // A page's skeleton as soon as a task has passed, never in between.
    defaultPendingMs: 0,
    defaultPendingMinMs: 0,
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
  /** Goes to `to`, its params `params`: what ends once its page shows. */
  const go = async (
    to: string,
    params?: Record<string, string>
  ): Promise<void> => {
    let went: Promise<void> = Promise.resolve();
    act(() => {
      went = router.navigate({ to, params });
    });
    await went;
  };
  return { gates, go };
};

describe("the Brain's bar", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("names a page of the Brain that reads first exactly when its skeleton shows, not before", async () => {
    const { gates, go } = await brainOn("/brain/sources");
    const opened = go("/brain/opportunities");
    // Asked for, but Sources still shows: its bar with it.
    const asked = { bar: bar(), sources: shownNow('[data-page="Sources"]') };
    await untilShown('[data-skeleton="Opportunities"]');
    const skeleton = bar();
    gates.opportunities.resolve(true);
    await act(async () => {
      await opened;
    });

    expect({ asked, skeleton, shown: bar() }).toStrictEqual({
      asked: { bar: "Brain/Sources", sources: true },
      skeleton: "Brain/Opportunities",
      shown: "Brain/Opportunities",
    });
  });

  it("keeps its bar while the Brain shows, leaving it for a page that reads first, until that page's skeleton shows", async () => {
    const { gates, go } = await brainOn("/brain/sources");
    const left = go("/apps/$app", { app: "invoices" });
    const asked = { bar: bar(), sources: shownNow('[data-page="Sources"]') };
    await untilShown('[data-skeleton="App"]');
    const skeleton = bar();
    gates.app.resolve(true);
    await act(async () => {
      await left;
    });

    expect({ asked, skeleton }).toStrictEqual({
      asked: { bar: "Brain/Sources", sources: true },
      skeleton: null,
    });
  });

  it("names the page it ends on: after a link that leads on, a page that failed, and two pages asked for in a row", async () => {
    const { go } = await brainOn("/brain/memories");
    await go("/brain/skills");
    await untilShown('[data-page="Sources"]');
    const ledOn = bar();
    await go("/brain/sections/$sectionId", { sectionId: "teams" });
    await untilShown('[data-failed="Section"]');
    const failed = bar();
    // Opportunities, then Sources before Opportunities came.
    const first = go("/brain/opportunities");
    await act(async () => {
      await go("/brain/sources");
    });
    // The first, overtaken, ends as well; on Sources.
    await act(async () => {
      await first;
    });
    await untilShown('[data-page="Sources"]');

    expect({ ledOn, failed, twoInARow: bar() }).toStrictEqual({
      ledOn: "Brain/Sources",
      failed: "Brain/Teams",
      twoInARow: "Brain/Sources",
    });
  });
});
