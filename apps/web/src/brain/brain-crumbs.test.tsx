// @vitest-environment happy-dom
import type { Opportunity } from "@grasp-os/shared/opportunities";
import { SidebarProvider } from "@grasp-os/ui/components/sidebar";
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
import { afterEach, describe, expect, it } from "vite-plus/test";

import { Route as opportunitiesRoute } from "../routes/_shell.brain.opportunities.tsx";
import { Route as brainRoute } from "../routes/_shell.brain.tsx";
import { buildBrain } from "./brain.ts";
import { testWorkspace } from "./test-workspace.ts";

// The Brain's bar names the page being shown: a page of the Brain that
// reads before it shows (Opportunities) is named in the crumbs while its
// skeleton stands, never the page the person came from.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** Lets the router's timers run: a pending view shown at 0 ms. */
const nextTask = async (): Promise<void> => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, 0);
    await promise;
  });
};

/** The bar's crumbs, as read. */
const crumbs = (): string =>
  document.querySelector("header nav")?.textContent ?? "";

/** The Brain on Sources, its Opportunities answering once `listed` does. */
const onSources = async (listed: Promise<Opportunity[]>) => {
  const workspace = testWorkspace();
  const opportunities = { list: async () => await listed };
  const core = {
    withSession: async <T,>(
      action: (session: { opportunities: typeof opportunities }) => Promise<T>
    ): Promise<T> => await action({ opportunities }),
  };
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
      data: { workspace, brain: buildBrain(workspace) },
    }),
  };
  // SAFETY: a place in the tree, as routeTree.gen.ts gives each route.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const brainPlaced = brainAt as Parameters<typeof brainRoute.update>[0];
  const brain = brainRoute.update(brainPlaced);
  const sources = createRoute({
    getParentRoute: () => brain,
    path: "sources",
    component: () => <p>Sources</p>,
  });
  const opportunitiesAt = {
    path: "opportunities",
    getParentRoute: () => brain,
  };
  // SAFETY: as above.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const placed = opportunitiesAt as Parameters<
    typeof opportunitiesRoute.update
  >[0];
  const opportunitiesPage = opportunitiesRoute.update(placed);
  const router = createRouter({
    routeTree: top.addChildren([
      shell.addChildren([brain.addChildren([sources, opportunitiesPage])]),
    ]),
    history: createMemoryHistory({ initialEntries: ["/brain/sources"] }),
    context: { core },
    // Its skeleton at once while core hasn't answered.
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
  return router;
};

describe("the Brain's bar", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("names the page being opened while its skeleton stands, not the page left", async () => {
    const { promise, resolve } = Promise.withResolvers<Opportunity[]>();
    const router = await onSources(promise);
    const before = crumbs();
    let opened: Promise<void> = Promise.resolve();
    act(() => {
      opened = router.navigate({ to: "/brain/opportunities" });
    });
    await nextTask();
    const loading = {
      crumbs: crumbs(),
      busy: document.querySelector('[aria-busy="true"]') !== null,
    };
    resolve([]);
    await act(async () => {
      await opened;
    });

    expect({ before, loading, shown: crumbs() }).toStrictEqual({
      before: "Brain/Sources",
      loading: { crumbs: "Brain/Opportunities", busy: true },
      shown: "Brain/Opportunities",
    });
  });
});
