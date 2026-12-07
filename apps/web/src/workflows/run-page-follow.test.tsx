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

/** What core says of the run now, and of its read numbered `call` if given. */
let now: WorkflowResourceRun = running;
const nowAt = new Map<number, WorkflowResourceRun>();

/** The page's callback for the run's tellings, once it follows the run. */
let tell = Promise.withResolvers<(told: WorkflowRunTold) => void>();

/** How many times the page followed the run, and let go of its follow. */
let follows = 0;
let released = Promise.withResolvers<true>();

/**
 * How many reads of the run the page began, and who waits for how many
 * to have ended; and a read held on its way until the test lets it go.
 */
let reads = 0;
let readsEnded = 0;
const readers = new Set<{ count: number; resolve: () => void }>();
let gate: PromiseWithResolvers<true> | undefined;

/** Resolves once `count` of the page's reads of the run had ended. */
const readTimes = async (count: number): Promise<void> => {
  if (readsEnded >= count) {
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
    released.resolve(true);
    await Promise.resolve();
  },
  endedBy: async () => await Promise.resolve(null),
  [Symbol.dispose]: () => {
    // Nothing more held.
  },
};

const session = {
  workflowResources: {
    run: async () => {
      reads += 1;
      const call = reads;
      await (gate?.promise ?? Promise.resolve());
      readsEnded += 1;
      for (const reader of readers) {
        if (readsEnded >= reader.count) {
          readers.delete(reader);
          reader.resolve();
        }
      }
      return nowAt.get(call) ?? now;
    },
    watchRun: async (
      _workflow: string,
      _id: string,
      onTold: (told: WorkflowRunTold) => void
    ) => {
      follows += 1;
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
  const read = readsEnded + 1;
  const onTold = await tell.promise;
  await act(async () => {
    onTold({});
    await readTimes(read);
  });
};

const ended: WorkflowResourceRun = {
  ...running,
  status: "completed",
  endedAt: "2026-10-31T09:01:00.000Z",
};

/** The page's text, as a person reads it. */
const pageText = (): string => document.body.textContent ?? "";

let root: Root | undefined;

/** Opens the run's page on `opened`, once its first read of the run ended. */
const opened = async (run: WorkflowResourceRun): Promise<void> => {
  const Page = () => (
    <RunPage
      admin={false}
      decision={undefined}
      name="Invoice intake"
      names={{ me: "ada", people: new Map() }}
      opened={run}
      workflow="workflow-1"
    />
  );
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
  await act(async () => {
    await readTimes(1);
  });
};

const waitingLine =
  "Waiting for Anthropic, which has been refusing its key since";

describe("a run's page, following its run", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    gate?.resolve(true);
    gate = undefined;
    now = running;
    nowAt.clear();
    tell = Promise.withResolvers();
    follows = 0;
    released = Promise.withResolvers();
    reads = 0;
    readsEnded = 0;
    readers.clear();
    document.body.replaceChildren();
  });

  it("says a step waits for its AI provider while core says so, no more once the wait ends, and that it is done once it ends", async () => {
    await opened(running);
    const before = pageText().includes(waitingLine);

    await changed({ ...running, aiProvider: wait });
    const waiting = pageText().includes(waitingLine);
    await changed(ended);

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

  it("lets go of its follow once it read the run's end", async () => {
    await opened(running);

    await changed(ended);

    expect({ follows, released: await released.promise }).toStrictEqual({
      follows: 1,
      released: true,
    });
  });

  it("lets go of its follow as it closes", async () => {
    await opened(running);
    await tell.promise;

    act(() => {
      root?.unmount();
    });
    root = undefined;

    expect({ follows, released: await released.promise }).toStrictEqual({
      follows: 1,
      released: true,
    });
  });

  it("follows nothing of a run that had ended when it opened", async () => {
    now = ended;

    await opened(ended);

    expect({ reads, follows, done: pageText().includes("Done") }).toStrictEqual(
      { reads: 1, follows: 0, done: true }
    );
  });

  it("reads the run once more for all the tellings that came while a read was on its way", async () => {
    await opened(running);
    const onTold = await tell.promise;
    // The next read held on its way; its value is what the run was then,
    // and the one after says what the run is now.
    gate = Promise.withResolvers();
    nowAt.set(3, { ...running, aiProvider: wait });
    const toldDuring = await act(async () => {
      onTold({});
      onTold({});
      onTold({});
      onTold({});
      const begun = reads;
      gate?.resolve(true);
      gate = undefined;
      await readTimes(3);
      return begun;
    });

    expect({
      begun: toldDuring,
      // The read after it shown: anything it led to had begun by then.
      shown: pageText().includes(waitingLine),
      reads,
    }).toStrictEqual({ begun: 2, shown: true, reads: 3 });
  });
});
