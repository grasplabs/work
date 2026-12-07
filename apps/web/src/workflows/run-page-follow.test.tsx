// @vitest-environment happy-dom
import { roleErrors } from "@grasp-os/shared/roles";
import type { WorkflowRunTrace } from "@grasp-os/shared/workflow-diagrams";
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

import { droppedUnder } from "../test-core.ts";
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
let releases = 0;

/**
 * How many reads of the run the page began, and who waits for how many
 * to have ended; and a read held on its way until the test lets it go.
 */
let reads = 0;
let readsEnded = 0;
const readers = new Set<{ count: number; resolve: () => void }>();
let gate: PromiseWithResolvers<true> | undefined;

/**
 * How many of the next reads fail; whether its steps are refused; and how
 * many of the next reads of its steps fail as a dropped connection does.
 */
let failingReads = 0;
let stepsRefused = false;
let failingSteps = 0;

/** The reader's role, as core says it. */
let role = "user";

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
    releases += 1;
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
      if (failingReads > 0) {
        failingReads -= 1;
        throw new Error("Grasp can't be reached");
      }
      return nowAt.get(call) ?? now;
    },
    runTrace: async (): Promise<WorkflowRunTrace> => {
      await Promise.resolve();
      if (stepsRefused) {
        throw roleErrors.create("role.forbidden");
      }
      if (failingSteps > 0) {
        failingSteps -= 1;
        // As the tab's connection rejects a call whose socket dropped.
        throw droppedUnder();
      }
      // Its details gone: what shows of its steps is only that.
      return {
        runId: now.id,
        version: 1,
        status: now.status,
        diagram: { tasks: [] },
        tasks: [],
        steps: [],
        truncated: false,
        detailsRemoved: true,
      };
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
    get: async () => await Promise.resolve({ role }),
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

/** The page's button that says `name`, if it shows one. */
const buttonNamed = (name: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (button) => button.textContent?.trim() === name
  );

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
    releases = 0;
    reads = 0;
    readsEnded = 0;
    readers.clear();
    failingReads = 0;
    stepsRefused = false;
    failingSteps = 0;
    role = "user";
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

  it("lets go of its follow as it closes, and reads nothing told after", async () => {
    await opened(running);
    // Told once and read: by then its follow is held.
    await changed(running);
    const onTold = await tell.promise;
    const before = { releases, reads };

    act(() => {
      root?.unmount();
    });
    root = undefined;
    const closed = { releases, reads };
    // A telling already on its way as it closed.
    onTold({});

    expect({ before, closed, after: { releases, reads } }).toStrictEqual({
      before: { releases: 0, reads: 2 },
      closed: { releases: 1, reads: 2 },
      after: { releases: 1, reads: 2 },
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

  it("says a read after a telling failed, and reads the run again as the person tries again", async () => {
    await opened(running);
    failingReads = 1;

    await changed(ended);
    const failed = {
      done: pageText().includes("Done"),
      tryAgain: buttonNamed("Try again") !== undefined,
    };
    await act(async () => {
      buttonNamed("Try again")?.click();
      await readTimes(3);
    });

    expect({
      failed,
      tried: {
        done: pageText().includes("Done"),
        tryAgain: buttonNamed("Try again") !== undefined,
      },
    }).toStrictEqual({
      failed: { done: false, tryAgain: true },
      tried: { done: true, tryAgain: false },
    });
  });

  it("shows the run's end though its steps are refused, and says so where they show", async () => {
    role = "builder";
    stepsRefused = true;
    await opened(running);
    // Its steps opened: read with the run from now on, on its follow,
    // opened anew.
    tell = Promise.withResolvers();
    await act(async () => {
      buttonNamed("Open its steps")?.click();
      await readTimes(2);
    });

    await changed(ended);

    expect({
      done: pageText().includes("Done"),
      refused: pageText().includes("You don't have permission to do this."),
    }).toStrictEqual({ done: true, refused: true });
  });

  it("says a read of the run with its steps failed for anything but a refusal, and reads both again as the person tries again", async () => {
    role = "builder";
    await opened(running);
    tell = Promise.withResolvers();
    await act(async () => {
      buttonNamed("Open its steps")?.click();
      await readTimes(2);
    });
    failingSteps = 1;

    // The run ended, but its steps couldn't be read with it.
    await changed(ended);
    const failed = {
      done: pageText().includes("Done"),
      tryAgain: buttonNamed("Try again") !== undefined,
      socketWords: pageText().includes("Peer closed"),
    };
    await act(async () => {
      buttonNamed("Try again")?.click();
      await readTimes(4);
    });

    expect({
      failed,
      tried: {
        done: pageText().includes("Done"),
        tryAgain: buttonNamed("Try again") !== undefined,
        steps: pageText().includes("The details of this run were removed"),
      },
    }).toStrictEqual({
      failed: { done: false, tryAgain: true, socketWords: false },
      tried: { done: true, tryAgain: false, steps: true },
    });
  });
});
