// @vitest-environment happy-dom
import { workflowResourceIdSchema } from "@grasp-os/shared/ids";
import type { WorkflowSummary } from "@grasp-os/shared/workflows";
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

import { CoreTimeoutError, timeoutMs } from "../core/core.ts";
import { Route } from "../routes/_shell.workflows.index.tsx";
import { untilShown } from "../testing/test-dom.ts";

// The Workflows page: in its header the creation action for builders, the
// link to every run and an admin's link to the webhooks, whether the rows
// are being read, there or none; the loading lines while core reads, the
// rows once loaded, and the error state when the overview fails.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

await Route.options.component?.preload?.();

let root: Root | undefined;

const summary = (
  id: string,
  title: string,
  change: Partial<WorkflowSummary> = {}
): WorkflowSummary => ({
  workflowId: workflowResourceIdSchema.parse(id),
  name: id,
  title,
  version: 1,
  owner: { userId: "user-ada", name: "Ada Lovelace" },
  lastRun: null,
  waiting: 0,
  failed: 0,
  handled: 3,
  unapproved: 0,
  ...change,
});

const shown = ({
  overview = Promise.resolve<WorkflowSummary[]>([]),
  role = "builder",
}: {
  overview?: Promise<WorkflowSummary[]>;
  role?: "admin" | "builder" | "user";
} = {}) => {
  const session = {
    workflows: {
      overview: async () => await overview,
    },
    organization: { get: async () => await Promise.resolve({ inbox: null }) },
    workflowResources: {
      list: async () => await Promise.resolve([]),
    },
  };
  const core = {
    withSession: async <T,>(
      action: (current: typeof session) => Promise<T>
    ): Promise<T> => await action(session),
    connected: false,
    onConnected: () => () => {
      // Nothing to stop listening to.
    },
  };
  const top = createRootRoute({
    component: () => (
      <SidebarProvider>
        <Outlet />
      </SidebarProvider>
    ),
  });
  const shell = createRoute({
    getParentRoute: () => top,
    id: "_shell",
    beforeLoad: () => ({ identity: { userId: "me", role } }),
    component: () => <Outlet />,
  });
  // SAFETY: a place in the tree, as routeTree.gen.ts gives each route.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const placed = { path: "/workflows/", getParentRoute: () => shell } as never;
  const router = createRouter({
    routeTree: top.addChildren([
      shell.addChildren([
        Route.update(placed),
        createRoute({
          getParentRoute: () => shell,
          path: "/workflows/runs",
          component: () => <p>Runs</p>,
        }),
        createRoute({
          getParentRoute: () => shell,
          path: "/workflows/webhooks",
          component: () => <p>Webhooks</p>,
        }),
        createRoute({
          getParentRoute: () => shell,
          path: "/workflows/$workflow",
          component: () => <p>Workflow</p>,
        }),
      ]),
    ]),
    history: createMemoryHistory({ initialEntries: ["/workflows"] }),
    context: { core },
    defaultPendingMs: 0,
    defaultPendingMinMs: 0,
  });
  const host = document.createElement("div");
  document.body.append(host);
  act(() => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nProvider>
    );
  });
  let loaded: Promise<void> = Promise.resolve();
  act(() => {
    loaded = router.load();
  });
  return { router, loaded };
};

/** Where the page header's links lead, in order. */
const headerLinks = (): (string | null)[] =>
  [...document.querySelectorAll('[data-slot="page-header"] a[href]')].map(
    (link) => link.getAttribute("href")
  );

describe("Workflows page", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("shows the Workflows heading, Runs, and the loading lines while loading, and no Webhooks to a builder", async () => {
    const overview = Promise.withResolvers<WorkflowSummary[]>();
    const { loaded } = shown({ overview: overview.promise, role: "builder" });
    await untilShown('[aria-busy="true"]');

    expect({
      title: document.querySelector("h1")?.textContent,
      runs: document.querySelector('a[href="/workflows/runs"]')?.textContent,
      webhooks: document.querySelector('a[href="/workflows/webhooks"]')
        ?.textContent,
    }).toStrictEqual({
      title: "Workflows",
      runs: "Runs",
      webhooks: undefined,
    });

    await act(async () => {
      overview.resolve([]);
      await loaded;
    });
  });

  it("shows an admin Workflows, Runs, Webhooks, and each workflow's row once loaded", async () => {
    const { loaded } = shown({
      role: "admin",
      overview: Promise.resolve([summary("wf-invoices", "Invoice approval")]),
    });
    await act(async () => {
      await loaded;
    });

    expect({
      header: headerLinks(),
      create: document.querySelector('a[href="/workflows/new"]')?.textContent,
      runs: document.querySelector('a[href="/workflows/runs"]')?.textContent,
      webhooks: document.querySelector('a[href="/workflows/webhooks"]')
        ?.textContent,
      row: document
        .querySelector('a[data-workflow-row="wf-invoices"]')
        ?.getAttribute("href"),
    }).toStrictEqual({
      header: ["/workflows/runs", "/workflows/webhooks", "/workflows/new"],
      create: "New workflow",
      runs: "Runs",
      webhooks: "Webhooks",
      row: "/workflows/wf-invoices",
    });
  });

  it("keeps the workspace's links in the header without any workflows, with the way to a first one below", async () => {
    const { loaded } = shown({ role: "admin" });
    await act(async () => {
      await loaded;
    });

    expect({
      header: headerLinks(),
      create: document.querySelectorAll('a[href="/workflows/new"]').length,
    }).toStrictEqual({
      header: ["/workflows/runs", "/workflows/webhooks"],
      create: 1,
    });
  });

  it("shows the error state when the workflows overview cannot be reached", async () => {
    const failed = Promise.reject(new CoreTimeoutError(timeoutMs));
    failed.catch(() => {
      // Handled by loadFromCore in the route loader.
    });
    const { loaded } = shown({ overview: failed });
    await act(async () => {
      await loaded;
    });

    expect(document.querySelector("h1")?.textContent).toBe(
      "This page didn't load"
    );
    expect(document.body.textContent).toContain("Try again");
  });
});
