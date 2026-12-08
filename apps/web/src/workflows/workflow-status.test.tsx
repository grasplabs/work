// @vitest-environment happy-dom
import type { WorkflowResource } from "@grasp-os/shared/workflow-resources";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useRouterState,
} from "@tanstack/react-router";
import type { AnyRouter } from "@tanstack/react-router";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { PauseControl, usePausing } from "./workflow-status.tsx";

// Pausing a workflow from General in its Settings, against core's
// workflowResources faked as core answers them: the seconds Undo takes it
// back in belong to the workflow's page, so they go on while its builder
// opens another section, and Undo is there again back in General; leaving
// the workflow in those seconds pauses it at once, and the list of
// workflows, read again, shows it paused.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;
let router: AnyRouter | undefined;

const settled = async (): Promise<void> => {
  await act(async () => {
    for (let turn = 0; turn < 20; turn += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one turn after another
      await Promise.resolve();
    }
  });
};

/** The workflow, live, as core reads it now. */
let stored: WorkflowResource;

/** How often core was asked to pause it. */
let pauses = 0;

const workflowResources = {
  get: async (): Promise<WorkflowResource> => await Promise.resolve(stored),
  pause: async (): Promise<WorkflowResource> => {
    await Promise.resolve();
    pauses += 1;
    stored = { ...stored, paused: true };
    return stored;
  },
  resume: async (): Promise<WorkflowResource> => {
    await Promise.resolve();
    stored = { ...stored, paused: false };
    return stored;
  },
};

const core = {
  withSession: async <T,>(
    action: (session: {
      workflowResources: typeof workflowResources;
    }) => Promise<T>
  ): Promise<T> => await action({ workflowResources }),
};

const isWorkflow = (value: unknown): value is WorkflowResource =>
  typeof value === "object" && value !== null && "paused" in value;

/** The workflow as the page open read it last. */
const useRead = (): WorkflowResource | undefined => {
  const loaded: unknown = useRouterState<AnyRouter>({
    select: ({ matches }) => matches.at(-1)?.loaderData,
  });
  return isWorkflow(loaded) ? loaded : undefined;
};

/** The list of workflows: each as core reads it. */
const WorkflowList = () => (
  <p>{useRead()?.paused === true ? "Invoices: paused" : "Invoices: running"}</p>
);

/** The workflow's page: General shows Pause, another section doesn't; the pause held by the page, as its route holds it. */
const WorkflowPage = () => {
  const searchStr = useRouterState<AnyRouter, string>({
    select: ({ location }) => location.searchStr,
  });
  const loaded = useRead() ?? stored;
  const [changed, setChanged] = useState<WorkflowResource>();
  const pausing = usePausing({
    workflow: loaded.id,
    name: "Invoices",
    onChange: setChanged,
  });
  const { paused } = changed ?? loaded;
  return new URLSearchParams(searchStr).get("section") === "general" ? (
    <PauseControl live={1} name="Invoices" paused={paused} pausing={pausing} />
  ) : (
    <p>Triggers</p>
  );
};

const opened = async (): Promise<void> => {
  const rootRoute = createRootRoute({ component: Outlet });
  const list = createRoute({
    getParentRoute: () => rootRoute,
    path: "/workflows",
    loader: async () => await workflowResources.get(),
    component: WorkflowList,
  });
  const page = createRoute({
    getParentRoute: () => rootRoute,
    path: "/workflows/$workflow",
    validateSearch: (search: Record<string, unknown>) => ({
      section: typeof search.section === "string" ? search.section : undefined,
    }),
    loader: async () => await workflowResources.get(),
    component: WorkflowPage,
  });
  const opening = createRouter({
    routeTree: rootRoute.addChildren([list, page]),
    history: createMemoryHistory({
      initialEntries: ["/workflows/wf-invoices?section=general"],
    }),
    context: { core },
  });
  router = opening;
  await act(async () => {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider router={opening} />
      </I18nProvider>
    );
    await opening.load();
  });
  await settled();
};

const button = (name: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (each) => each.textContent.trim() === name
  );

const press = async (name: string): Promise<void> => {
  await act(async () => {
    button(name)?.click();
    await Promise.resolve();
  });
  await settled();
};

/** Pause, and the yes in its question. */
const pauseIt = async (): Promise<void> => {
  await press("Pause");
  await press("Pause it");
};

const section = async (name: "general" | "triggers"): Promise<void> => {
  await act(async () => {
    await router?.navigate({
      to: "/workflows/$workflow",
      params: { workflow: "wf-invoices" },
      search: { section: name },
    });
  });
  await settled();
};

/** The countdown's words, if it shows. */
const countdown = (): string | undefined =>
  /Pauses in \d+ s/u.exec(document.body.textContent)?.[0];

describe("pausing a workflow from its settings", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    router = undefined;
    document.body.replaceChildren();
  });

  it("keeps the seconds to take it back while another section shows, and Undo takes it back in General", async () => {
    stored = {
      id: "wf-invoices",
      namespace: "acme",
      name: "invoices",
      title: "Invoices",
      owner: "ada",
      currentVersion: 1,
      role: "builder",
      process: null,
      paused: false,
      createdAt: "2026-12-01T09:00:00.000Z",
    };
    pauses = 0;
    await opened();
    await pauseIt();
    const counting = countdown();
    await section("triggers");
    const away = { pauses, triggers: document.body.textContent };
    await section("general");
    const back = countdown();
    await press("Undo");

    expect({
      counting,
      away,
      back,
      afterUndo: { pauses, pause: button("Pause") !== undefined },
    }).toStrictEqual({
      counting: "Pauses in 5 s",
      away: { pauses: 0, triggers: "Triggers" },
      back: "Pauses in 5 s",
      afterUndo: { pauses: 0, pause: true },
    });
  });

  it("pauses it at once when its builder leaves the workflow in those seconds, and the list shows it paused", async () => {
    stored = {
      id: "wf-invoices",
      namespace: "acme",
      name: "invoices",
      title: "Invoices",
      owner: "ada",
      currentVersion: 1,
      role: "builder",
      process: null,
      paused: false,
      createdAt: "2026-12-01T09:00:00.000Z",
    };
    pauses = 0;
    await opened();
    await pauseIt();
    await section("triggers");
    await act(async () => {
      await router?.navigate({ to: "/workflows" });
    });
    await settled();

    expect({ pauses, list: document.body.textContent }).toStrictEqual({
      pauses: 1,
      list: "Invoices: paused",
    });
  });
});
