// @vitest-environment happy-dom
import type {
  WorkflowResourceRun,
  WorkflowRunTold,
} from "@grasp-os/shared/workflow-resources";
import { SidebarProvider } from "@grasp-os/ui/components/sidebar";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { RunPage } from "./run-page.tsx";

// A run's page follows its run while it goes on: it reads the run again
// each time core tells it the run changed, so a step's wait for its AI
// provider, begun or ended, shows and goes though the run's status stays
// running, and its end shows once it comes. Core's `workflowResources`
// (`run`, `watchRun`) is the boundary, faked: the test tells the page, as
// the run's object does, and waits for the read it makes.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const running: WorkflowResourceRun = {
  id: "run-1",
  workflowId: "workflow-1",
  version: 1,
  manifestHash: "manifest",
  buildHash: "build",
  principal: "ada",
  status: "running",
  createdAt: "2026-10-31T09:00:00.000Z",
  endedAt: null,
};

const wait = {
  since: "2026-10-31T09:00:30.000Z",
  provider: "anthropic",
  trouble: "refused",
} as const;

/** What core says of the run now. */
let now: WorkflowResourceRun = running;

/** The page's callback for the run's tellings, once it follows the run. */
let tell = Promise.withResolvers<(told: WorkflowRunTold) => void>();

/** How many times the page read the run, and who waits for how many. */
let reads = 0;
const readers = new Set<{ count: number; resolve: () => void }>();

/** Resolves once the page read the run `count` times in all. */
const readTimes = async (count: number): Promise<void> => {
  if (reads >= count) {
    return;
  }
  const read = Promise.withResolvers<true>();
  readers.add({
    count,
    resolve: () => {
      read.resolve(true);
    },
  });
  await read.promise;
};

/** The page's hold on its follow of the run. */
const hold = {
  release: async () => {
    await Promise.resolve();
  },
  endedBy: async () => await Promise.resolve(null),
  [Symbol.dispose]: () => {
    // Nothing held.
  },
};

const session = {
  workflowResources: {
    run: async () => {
      await Promise.resolve();
      reads += 1;
      for (const reader of readers) {
        if (reads >= reader.count) {
          readers.delete(reader);
          reader.resolve();
        }
      }
      return now;
    },
    watchRun: async (
      _workflow: string,
      _id: string,
      onTold: (told: WorkflowRunTold) => void
    ) => {
      tell.resolve(onTold);
      return await Promise.resolve(hold);
    },
    get: async () => await Promise.resolve({ role: "user" }),
    runFiles: async () => await Promise.resolve(null),
  },
};

const core = {
  withSession: async <T,>(
    action: (on: typeof session) => Promise<T>
  ): Promise<T> => await action(session),
};

/** Core tells the page the run changed, now `run`, and the page reads it. */
const changed = async (run: WorkflowResourceRun): Promise<void> => {
  now = run;
  const read = reads + 1;
  const onTold = await tell.promise;
  await act(async () => {
    onTold({});
    await readTimes(read);
  });
};

const Page = () => (
  <RunPage
    admin={false}
    decision={undefined}
    name="Invoice intake"
    names={{ me: "ada", people: new Map() }}
    opened={running}
    workflow="workflow-1"
  />
);

/** The page's text, as a person reads it. */
const pageText = (): string => document.body.textContent ?? "";

let root: Root | undefined;

describe("a run's page, following its run", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    now = running;
    tell = Promise.withResolvers();
    reads = 0;
    document.body.replaceChildren();
  });

  it("says a step waits for its AI provider while core says so, no more once the wait ends, and that it is done once it ends", async () => {
    const router = createRouter({
      routeTree: createRootRoute({ component: Page }),
      history: createMemoryHistory(),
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
    const waitingLine =
      "Waiting for Anthropic, which has been refusing its key since";
    const before = pageText().includes(waitingLine);

    await changed({ ...running, aiProvider: wait });
    const waiting = pageText().includes(waitingLine);
    await changed({
      ...running,
      status: "completed",
      endedAt: "2026-10-31T09:01:00.000Z",
    });

    expect({
      before,
      waiting,
      done: pageText().includes("Done"),
      after: pageText().includes(waitingLine),
    }).toStrictEqual({
      before: false,
      waiting: true,
      done: true,
      after: false,
    });
  });
});
