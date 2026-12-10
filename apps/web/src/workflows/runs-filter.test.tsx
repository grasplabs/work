// @vitest-environment happy-dom
import { runIdSchema, workflowResourceIdSchema } from "@grasp-os/shared/ids";
import type {
  ListedRun,
  RunFilter,
  RunsPage,
} from "@grasp-os/shared/workflows";
import { SidebarProvider } from "@grasp-os/ui/components/sidebar";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { Route } from "../routes/_shell.workflows.runs.tsx";

// Workflows › Runs through its route, against core's workflows faked at
// the session: the status chosen in the filter goes into the address, the
// runs are read again for it, and a filter nothing matches says so. Core
// filters the runs (apps/core/test/workflow-overview.test.ts); what the
// address may hold is page-search.test.ts.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// The page's own code, which its route's component brings in a file of its own
// (the router plugin's code splitting): fetched while this file loads, before
// any hook or test runs, so none of the time one is given goes to it, however
// busy the machine is.
await Route.options.component?.preload?.();

let root: Root | undefined;

const running: ListedRun = {
  id: runIdSchema.parse("run-1"),
  workflowId: workflowResourceIdSchema.parse("invoices"),
  name: "invoices",
  version: 1,
  startedBy: { type: "person", userId: "me" },
  status: "running",
  createdAt: "2026-12-05T09:00:00.000Z",
  endedAt: null,
};

/** The page at `/workflows/runs`: each filter the runs were read for, and where it is. */
const shown = async () => {
  const reads: RunFilter[] = [];
  const session = {
    members: { list: async () => await Promise.resolve([]) },
    workflowResources: { list: async () => await Promise.resolve([]) },
    workflows: {
      overview: async () => await Promise.resolve([]),
      activity: async () => await Promise.resolve(null),
      today: async () =>
        await Promise.resolve({
          from: "2026-12-05T00:00:00.000Z",
          now: "2026-12-05T10:00:00.000Z",
          timeZone: "UTC",
          lanes: [],
          cutOff: 0,
          unseen: 0,
        }),
      // Only the running run, under no filter or its own status.
      runs: async (filter: RunFilter): Promise<RunsPage> => {
        reads.push(filter);
        await Promise.resolve();
        return {
          runs:
            filter.status === undefined || filter.status === "running"
              ? [running]
              : [],
          more: false,
        };
      },
    },
  };
  const core = {
    withSession: async <T,>(
      action: (given: typeof session) => Promise<T>
    ): Promise<T> => await action(session),
  };
  const top = createRootRoute();
  const shell = createRoute({
    getParentRoute: () => top,
    id: "_shell",
    beforeLoad: () => ({ identity: { userId: "me", role: "builder" } }),
  });
  const pageAt = {
    id: "/workflows/runs",
    path: "/workflows/runs",
    getParentRoute: () => shell,
  };
  // SAFETY: a place in the tree, as routeTree.gen.ts gives each route.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const page = Route.update(pageAt as Parameters<typeof Route.update>[0]);
  const router = createRouter({
    routeTree: top.addChildren([shell.addChildren([page])]),
    history: createMemoryHistory({ initialEntries: ["/workflows/runs"] }),
    context: { core },
  });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <SidebarProvider>
          <RouterProvider router={router} />
        </SidebarProvider>
      </I18nProvider>
    );
    await router.load();
  });
  return { reads, address: () => router.state.location.href };
};

/** Lets what was started settle: each read answers on a turn of its own. */
const turns = async (count: number): Promise<void> => {
  for (let turn = 0; turn < count; turn += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one turn after another
    await act(async () => {
      await Promise.resolve();
    });
  }
};

const press = async (element: Element | null | undefined): Promise<void> => {
  await act(async () => {
    if (element instanceof HTMLElement) {
      element.click();
    }
    await Promise.resolve();
  });
};

describe("Workflows › Runs, filtered by status", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("puts the status chosen in the address, reads the runs again for it, and says when none match", async () => {
    const { reads, address } = await shown();
    await turns(10);
    const before = {
      running: document.body.textContent.includes("No runs match"),
      address: address(),
    };
    await press(document.querySelector('button[aria-label="Status"]'));
    await press(
      [...document.querySelectorAll('[role="option"]')].find(
        (each) => each.textContent.trim() === "Failed"
      )
    );
    await turns(10);

    expect({
      before,
      address: address(),
      reads,
      none: document.body.textContent.includes("No runs match these filters."),
    }).toStrictEqual({
      before: { running: false, address: "/workflows/runs" },
      address: "/workflows/runs?status=failed",
      reads: [{}, { status: "failed" }],
      none: true,
    });
  });
});
