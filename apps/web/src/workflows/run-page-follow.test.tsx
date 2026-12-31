// @vitest-environment happy-dom
import { versionErrors } from "@grasp-os/shared/app-releases";
import type { DecisionView } from "@grasp-os/shared/decisions";
import {
  runIdSchema,
  workflowIdSchema,
  workflowResourceIdSchema,
} from "@grasp-os/shared/ids";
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
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { CoreConnection } from "../core/core-connection.ts";
import { coreStandIn } from "../testing/test-core.ts";
import { untilShown } from "../testing/test-dom.ts";
import { RunPage } from "./run-page.tsx";
import { pageOf } from "./test-waiting.ts";

// A run's page follows its run while it goes on: it reads the run again
// each time core tells it the run changed, so a step's wait for its AI
// provider, begun or ended, shows and goes though the run's status stays
// running, and its end shows once it comes. Core's `workflowResources`
// (`run`, `watchRun`, `runTrace`) is the boundary, faked: the test tells
// the page, as the run's object does, and waits for the read it makes. A
// connection that drops is the tab's own (`CoreConnection`) to a stand-in
// core whose socket breaks.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const running: WorkflowResourceRun = {
  id: "run-1",
  workflowId: "workflow-1",
  version: 1,
  manifestHash: "manifest",
  buildHash: "build",
  principal: "ada",
  source: "person",
  status: "running",
  createdAt: "2026-10-31T09:00:00.000Z",
  endedAt: null,
};

const wait = {
  since: "2026-10-31T09:00:30.000Z",
  provider: "anthropic",
  trouble: "refused",
} as const;

/** A decision run `run` of the workflow asks of the reader. */
const asks = (run: string, description: string): DecisionView => ({
  id: `decision-${description}`,
  workflowResource: {
    id: workflowResourceIdSchema.parse("workflow-1"),
    name: "invoices",
  },
  workflow: workflowIdSchema.parse("workflow-1"),
  run: runIdSchema.parse(run),
  description,
  status: "open",
  expiresAt: "2026-11-20T09:00:00.000Z",
  revision: "revision-asked",
});

/** Decision `id` once Max approved it. */
const answeredAs = (id: string): DecisionView => ({
  ...asks("run-1", id),
  id,
  status: "approved",
  decided: {
    by: { userId: "max", name: "Max" },
    at: "2026-11-01T09:00:00.000Z",
  },
});

/** A file the run finished, and whether listing its files fails. */
const file = {
  id: "file-1",
  name: "Report.pdf",
  type: "application/pdf",
  size: 2048,
  finishedAt: "2026-10-31T09:00:30.000Z",
};
let failingFiles = false;

/** What core says of the run now, and of its read numbered `call` if given. */
let now: WorkflowResourceRun = running;
const nowAt = new Map<number, WorkflowResourceRun>();

/** The answers its workflow's runs wait for from the reader. */
let waiting: DecisionView[] = [];

/** The page's callback for the run's tellings, once it follows the run. */
let tell = Promise.withResolvers<(told: WorkflowRunTold) => void>();

/** Whether core can't check now what an answered decision asked. */
let unchecked = false;

/** How many times the page followed the run, and let go of its follow. */
let follows = 0;
let released = Promise.withResolvers<true>();
let releases = 0;

/**
 * How many reads of the run the page began; how many of the run, and of
 * its steps, had ended, and who waits for how many to have; and a read
 * held on its way until the test lets it go.
 */
let reads = 0;
const ends = { run: 0, steps: 0 };
const readers = new Set<{
  of: keyof typeof ends;
  count: number;
  resolve: () => void;
}>();
let gate: PromiseWithResolvers<true> | undefined;

/** How many reads of its steps the page began; one held until let go. */
let stepsBegun = 0;
let stepsGate: PromiseWithResolvers<true> | undefined;

/** One read of `of` ended: whoever waited for it is let go. */
const endOne = (of: keyof typeof ends): void => {
  ends[of] += 1;
  for (const reader of readers) {
    if (reader.of === of && ends[of] >= reader.count) {
      readers.delete(reader);
      reader.resolve();
    }
  }
};

/**
 * How many of the next reads fail; what refuses its steps, if anything;
 * and how many of the next reads of its steps the socket breaks under.
 */
let failingReads = 0;
let stepsRefusal: Error | undefined;
let failingSteps = 0;

/** Breaks the socket the page's connection is on, if it is a real one. */
let breakSocket: ((error: unknown) => void) | undefined;

/** The reader's role, as core says it. */
let role = "user";

/** Resolves once `count` of the page's reads of `of` had ended. */
const endedTimes = async (
  of: keyof typeof ends,
  count: number
): Promise<void> => {
  if (ends[of] >= count) {
    return;
  }
  const read = Promise.withResolvers<true>();
  readers.add({
    of,
    count,
    resolve: () => {
      read.resolve(true);
    },
  });
  await read.promise;
};

/** Resolves once `count` of the page's reads of the run had ended. */
const readTimes = async (count: number): Promise<void> => {
  await endedTimes("run", count);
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
      endOne("run");
      if (failingReads > 0) {
        failingReads -= 1;
        throw new Error("Grasp can't be reached");
      }
      return nowAt.get(call) ?? now;
    },
    runTrace: async (): Promise<WorkflowRunTrace> => {
      stepsBegun += 1;
      await (stepsGate?.promise ?? Promise.resolve());
      endOne("steps");
      if (stepsRefusal !== undefined) {
        throw stepsRefusal;
      }
      if (failingSteps > 0) {
        failingSteps -= 1;
        // As Cap'n Web fails a call whose socket broke: heard first, then
        // the call fails with the same error, the socket's own words.
        const closed = new Error("Peer closed WebSocket: 1006");
        breakSocket?.(closed);
        throw closed;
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
    runFiles: async () => {
      if (failingFiles) {
        throw Object.assign(new Error("The files couldn't be read."), {
          code: "internal.unexpected",
        });
      }
      return await Promise.resolve([file]);
    },
  },
  decisions: {
    waiting: async (_workflow?: string, run?: string) =>
      await Promise.resolve(pageOf(waiting.filter((each) => each.run === run))),
    get: async (id: string) =>
      await Promise.resolve({
        ...answeredAs(id),
        ...(unchecked
          ? { description: "Can't be checked now.", withheld: "unchecked" }
          : {}),
      }),
  },
};

/** Core as the page has it: a fake that never drops, unless a test says. */
const fakeCore = {
  withSession: async <T,>(
    action: (on: typeof session) => Promise<T>
  ): Promise<T> => await action(session),
};
let core: object = fakeCore;

/**
 * The tab's own connection to a stand-in core whose signed-in API is the
 * fake session, its socket broken as `breakSocket` says, and connected
 * again after the reconnect's pause (`reconnectDelay`), which the test
 * runs on its own clock; the tab stays in front.
 */
const tabConnection = (): CoreConnection =>
  new CoreConnection({
    onSessionEnded: () => {
      // Nobody signs out here.
    },
    connect: () =>
      coreStandIn({
        authenticate: async () =>
          await Promise.resolve({
            whoami: async () => await Promise.resolve({ userId: "ada" }),
            ...session,
          }),
        onRpcBroken: (onBroken) => {
          breakSocket = onBroken;
        },
      }).api,
    watchPage: () => {
      // The page never comes back here.
    },
    clock: { now: () => 0, visible: () => true },
  });

/** Core tells the page the run changed, now `run`, and the page reads it. */
const changed = async (run: WorkflowResourceRun): Promise<void> => {
  now = run;
  const read = ends.run + 1;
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

/** How many Try again buttons the page shows. */
const tryAgains = (): number =>
  [...document.querySelectorAll("button")].filter(
    (button) => button.textContent?.trim() === "Try again"
  ).length;

/** Whether the page says `sentence` where its steps show, under their heading. */
const saidInSteps = (sentence: string): boolean => {
  const text = pageText();
  return (
    text.includes(sentence) &&
    text.indexOf(sentence) > text.indexOf("Run steps")
  );
};

/** Once the run's steps, shown to its builders as the page opens, were first read. */
const stepsRead = async (): Promise<void> => {
  await act(async () => {
    await endedTimes("steps", 1);
  });
};

const unreachable = "Grasp can't be reached right now. Try again in a moment.";

let root: Root | undefined;

/** Opens the run's page on `opened`, once its first read of the run ended. */
const opened = async (run: WorkflowResourceRun): Promise<void> => {
  const Page = () => (
    <RunPage
      admin={false}
      builder={role === "builder"}
      labels={new Map()}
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

/** What the page shows of the answers its run waits for. */
const waits = () => ({
  asks: [...document.querySelectorAll("[data-item-heading]")].map(
    (heading) => heading.textContent
  ),
  answerable: buttonNamed("Approve") !== undefined,
  approved: pageText().includes("Approved by Max"),
  elsewhere: pageText().includes("It waits for someone or something"),
});

describe("a run's page, following its run", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    gate?.resolve(true);
    gate = undefined;
    stepsGate?.resolve(true);
    stepsGate = undefined;
    stepsBegun = 0;
    vi.useRealTimers();
    vi.restoreAllMocks();
    now = running;
    nowAt.clear();
    tell = Promise.withResolvers();
    follows = 0;
    unchecked = false;
    released = Promise.withResolvers();
    releases = 0;
    reads = 0;
    ends.run = 0;
    ends.steps = 0;
    readers.clear();
    failingReads = 0;
    waiting = [];
    failingFiles = false;
    stepsRefusal = undefined;
    failingSteps = 0;
    breakSocket = undefined;
    core = fakeCore;
    role = "user";
    document.body.replaceChildren();
  });

  it("says a step waits for its AI provider while core says so, no more once the wait ends, and that it is done once it ends", async () => {
    await opened(running);
    const before = pageText().includes(waitingLine);

    await changed({ ...running, aiProvider: wait });
    const during = pageText().includes(waitingLine);
    await changed(ended);

    expect({
      before,
      waiting: during,
      done: pageText().includes("Done"),
      after: pageText().includes(waitingLine),
    }).toStrictEqual({
      before: false,
      waiting: true,
      done: true,
      after: false,
    });
  });

  it("shows each answer the run comes to wait for while it is open, and once answered how it ended and what it waits for next", async () => {
    const paused: WorkflowResourceRun = { ...running, status: "paused" };
    await opened(running);
    const before = waits();
    waiting = [asks("run-2", "Another run's?"), asks("run-1", "Pay Globex?")];
    await changed(paused);
    const first = waits();
    waiting = [asks("run-1", "Tell the team?")];
    await changed(paused);
    const second = waits();
    waiting = [];
    await changed(paused);

    expect({ before, first, second, after: waits() }).toStrictEqual({
      before: {
        asks: [],
        answerable: false,
        approved: false,
        elsewhere: false,
      },
      first: {
        asks: ["Pay Globex?"],
        answerable: true,
        approved: false,
        elsewhere: false,
      },
      second: {
        asks: ["Tell the team?"],
        answerable: true,
        approved: false,
        elsewhere: false,
      },
      after: {
        asks: ["decision-Tell the team?"],
        answerable: false,
        approved: true,
        elsewhere: true,
      },
    });
  });

  it("reads an answered decision again while what it asked couldn't be checked", async () => {
    const paused: WorkflowResourceRun = { ...running, status: "paused" };
    await opened(running);
    waiting = [asks("run-1", "Pay Globex?")];
    await changed(paused);
    waiting = [];
    unchecked = true;
    await changed(paused);
    const before = waits().asks;
    unchecked = false;
    await changed(paused);

    expect({ before, after: waits().asks }).toStrictEqual({
      before: ["Can't be checked now."],
      after: ["decision-Pay Globex?"],
    });
  });

  it("says the files it wrote can't be read, and lists them as the person tries again", async () => {
    failingFiles = true;
    await opened(running);
    const failed = {
      listed: pageText().includes("Report.pdf"),
      tryAgains: tryAgains(),
    };
    failingFiles = false;
    act(() => {
      buttonNamed("Try again")?.click();
    });
    await untilShown("a[download]");

    expect({
      failed,
      tried: {
        listed: pageText().includes("Report.pdf"),
        tryAgains: tryAgains(),
      },
    }).toStrictEqual({
      failed: { listed: false, tryAgains: 1 },
      tried: { listed: true, tryAgains: 0 },
    });
  });

  it("explains when a run ends but its result cannot be checked yet", async () => {
    await opened(running);
    await changed({ ...ended, resultWithheld: "unchecked" });
    expect(pageText()).toContain(
      "Grasp couldn't check your access to this result. Reload the page in a moment."
    );
  });

  it("explains why the person it ran for cannot see the result when source access changes", async () => {
    await opened(running);
    await changed({ ...ended, resultWithheld: "refused" });

    expect(pageText()).toContain(
      "You need access to all of this workflow's sources to see the result or error."
    );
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

  it("reads the steps one at a time: what asks while one is on its way reads once more after it", async () => {
    role = "builder";
    await opened(running);
    await stepsRead();
    // The next read of its steps held on its way, while the run is told
    // three times, each read and each asking for its steps.
    stepsGate = Promise.withResolvers();
    await changed(running);
    await changed(running);
    await changed(running);
    const whileHeld = stepsBegun;
    await act(async () => {
      stepsGate?.resolve(true);
      stepsGate = undefined;
      await endedTimes("steps", 3);
    });

    expect({ whileHeld, begun: stepsBegun, reads }).toStrictEqual({
      // On opening, then the one on its way.
      whileHeld: 2,
      // And one more for all that asked meanwhile.
      begun: 3,
      reads: 4,
    });
  });

  it("shows the run's end though its steps are refused, says so where they show with no Try again, and no longer shows the steps read before", async () => {
    role = "builder";
    await opened(running);
    await stepsRead();
    const before = pageText().includes("The details of this run were removed");
    // No longer a builder of it.
    stepsRefusal = roleErrors.create("role.forbidden");

    await changed(ended);
    await act(async () => {
      await endedTimes("steps", 2);
    });

    expect({
      before,
      done: pageText().includes("Done"),
      refused: saidInSteps("You don't have permission to do this."),
      steps: pageText().includes("The details of this run were removed"),
      tryAgains: tryAgains(),
    }).toStrictEqual({
      before: true,
      done: true,
      refused: true,
      steps: false,
      tryAgains: 0,
    });
  });

  it("shows an ended run as ended and reads its steps once, follows nothing, and says where they show that they can't be read, with no Try again", async () => {
    role = "builder";
    now = ended;
    // As a failed run of a version from before a format change.
    stepsRefusal = versionErrors.create("version.outdated");
    await opened(ended);

    await stepsRead();

    expect({
      reads,
      follows,
      done: pageText().includes("Done"),
      said: saidInSteps("has to be published again after a Grasp update"),
      tryAgains: tryAgains(),
    }).toStrictEqual({
      reads: 1,
      follows: 0,
      done: true,
      said: true,
      tryAgains: 0,
    });
  });

  it("says plainly where its steps show that Grasp can't be reached when the connection dropped under their read and again on the next, keeping the steps read before, leaves the run as read, and reads them again as the person tries again", async () => {
    // The reconnect's pause (`reconnectDelay`), pinned at half its first
    // ceiling of a second, run here when the test says.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const pause = 500;
    role = "builder";
    core = tabConnection();
    await opened(running);
    await stepsRead();
    // Its socket breaks under the read of its steps, and under the one
    // more it is safe to make, on the next connection.
    failingSteps = 2;

    await changed(ended);
    await act(async () => {
      await endedTimes("steps", 2);
      await vi.advanceTimersByTimeAsync(pause);
      await endedTimes("steps", 3);
    });
    const failed = {
      done: pageText().includes("Done"),
      said: saidInSteps(unreachable),
      socketWords: pageText().includes("Peer closed"),
      steps: pageText().includes("The details of this run were removed"),
      tryAgains: tryAgains(),
    };
    await act(async () => {
      buttonNamed("Try again")?.click();
      await vi.advanceTimersByTimeAsync(pause);
      await endedTimes("steps", 4);
    });

    expect({
      failed,
      tried: {
        done: pageText().includes("Done"),
        said: pageText().includes(unreachable),
        steps: pageText().includes("The details of this run were removed"),
        tryAgains: tryAgains(),
        stepsReads: ends.steps,
      },
    }).toStrictEqual({
      failed: {
        done: true,
        said: true,
        socketWords: false,
        steps: true,
        tryAgains: 1,
      },
      // Read on opening, twice as the socket broke, once as tried again.
      tried: {
        done: true,
        said: false,
        steps: true,
        tryAgains: 0,
        stepsReads: 4,
      },
    });
  });
});
