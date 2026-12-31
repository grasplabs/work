// @vitest-environment happy-dom
import type { DecisionView } from "@grasp-os/shared/decisions";
import {
  runIdSchema,
  workflowIdSchema,
  workflowResourceIdSchema,
} from "@grasp-os/shared/ids";
import type { RunFileListing } from "@grasp-os/shared/run-files";
import type { MemberRole } from "@grasp-os/shared/subject-members";
import type {
  DiagramTask,
  TraceStep,
  WorkflowRunTrace,
} from "@grasp-os/shared/workflow-diagrams";
import type { WorkflowResourceRun } from "@grasp-os/shared/workflow-resources";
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
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { RunPage } from "./run-page.tsx";
import { pageOf } from "./test-waiting.ts";

// What a reader can do on a run's page, against core's
// workflowResources as the page reaches them over RPC, faked: a builder
// stops a run that hasn't ended, after being asked, and only that run; a
// user is offered nothing to stop; the run's finished files link to
// core's download route, and nothing is shown where core lists none.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** Lets every reply already on its way arrive. */
const settled = async (): Promise<void> => {
  for (let turn = 0; turn < 10; turn += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one turn after another
    await Promise.resolve();
  }
};

const running: WorkflowResourceRun = {
  id: "run-1",
  workflowId: "workflow-1",
  version: 2,
  manifestHash: "manifest",
  buildHash: "build",
  principal: "ada",
  source: "person",
  status: "running",
  createdAt: "2026-10-30T09:00:00.000Z",
  endedAt: null,
};

/**
 * Run `running` opened for a reader with `role`, core listing `files`,
 * waiting on `decision` that core's `decisions` answer: what core was
 * asked to stop.
 */
const opened = async (
  role: MemberRole,
  files: RunFileListing[] | null,
  {
    decision,
    decisions: answers = {},
    initial = running,
    brainSources = {},
    trace,
  }: {
    /** What core says it did, step by step. */
    trace?: Partial<WorkflowRunTrace>;
    initial?: WorkflowResourceRun;
    brainSources?: Readonly<Record<string, unknown>>;
    decision?: DecisionView;
    decisions?: Readonly<Record<string, unknown>>;
  } = {}
) => {
  let current = initial;
  const decisions = {
    waiting: async () =>
      await Promise.resolve(pageOf(decision === undefined ? [] : [decision])),
    ...answers,
  };
  const stopped: { workflow: string; run: string }[] = [];
  const workflowResources = {
    run: async () => await Promise.resolve(current),
    runFiles: async () => await Promise.resolve(files),
    runTrace: async (): Promise<WorkflowRunTrace> =>
      await Promise.resolve({
        runId: current.id,
        version: current.version,
        status: current.status,
        diagram: { tasks: [] },
        tasks: [],
        steps: [],
        truncated: false,
        detailsRemoved: false,
        ...trace,
      }),
    terminateRun: async (workflow: string, run: string) => {
      await Promise.resolve();
      stopped.push({ workflow, run });
      current = {
        ...current,
        status: "cancelled",
        endedAt: "2026-10-30T09:05:00.000Z",
      };
      return current;
    },
  };
  const core = {
    withSession: async <T,>(
      action: (session: {
        workflowResources: typeof workflowResources;
        decisions: typeof decisions;
        brainSources: typeof brainSources;
      }) => Promise<T>
    ): Promise<T> =>
      await action({ workflowResources, decisions, brainSources }),
  };
  const rootRoute = createRootRoute({ component: Outlet });
  const page = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => (
      <RunPage
        admin={false}
        builder={role === "builder"}
        // Its version by the label History gives it, as everywhere.
        labels={new Map([[2, "26.12.1"]])}
        name="Invoice intake"
        names={{ people: new Map(), me: "ada" }}
        opened={initial}
        workflow="workflow-1"
      />
    ),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([page]),
    history: createMemoryHistory(),
    context: { core },
  });
  await act(async () => {
    const host = document.createElement("div");
    document.body.append(host);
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
  // The role, the run and its files, each read once.
  await act(async () => {
    await settled();
  });
  return { stopped };
};

/**
 * A button's words, as shown: a Damsko Button that says how its press went
 * stacks its words over the words for each state, in one cell, the words
 * first; the others are what it keeps for its width.
 */
const shownWords = (each: Element): string =>
  (
    each.querySelector(
      "[data-slot=button-content] > span:first-child:not(:only-child)"
    ) ?? each
  ).textContent.trim();

/** The button whose text is `text`. */
const button = (text: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (each) => shownWords(each) === text
  );

/** Presses the button whose text is `text`, focused first as a press does, and lets what it does settle. */
const press = async (text: string): Promise<void> => {
  const pressed = button(text);
  if (pressed === undefined) {
    throw new TypeError(`No ${text} button`);
  }
  await act(async () => {
    pressed.focus();
    pressed.click();
    await settled();
  });
};

/** Lets the confirmation's delay pass on the faked clock, so Confirm can be pressed. */
const pastDelay = async (): Promise<void> => {
  await act(async () => {
    vi.advanceTimersByTime(1000);
    await settled();
  });
};

/** A step of the run's version, as its diagram has it. */
const taskOf = (
  id: string,
  label: string | null,
  kind = "call"
): DiagramTask => ({
  id,
  label,
  kind,
  pointer: `/steps/${id}`,
  detail: null,
  guarded: false,
  app: null,
  scopes: [],
});

/** What the run did at `task`, as its journal has it. */
const stepOf = (
  ordinal: number,
  task: string,
  errorCode: string | null = null
): TraceStep => ({
  ordinal,
  task,
  item: null,
  state: errorCode === null ? "reached" : "failed",
  attempts: 1,
  startedAt: "2026-10-30T09:00:00.000Z",
  endedAt: "2026-10-30T09:00:00.000Z",
  errorCode,
});

/** The run, failed with `code`. */
const failedWith = (code: string): WorkflowResourceRun => ({
  ...running,
  source: "email",
  status: "failed",
  endedAt: "2026-10-30T09:00:12.000Z",
  error: { code, message: "The task failed." },
});

/** What the page says of where it failed, and where that leads. */
const failure = () => {
  const alert = document.querySelector('[data-slot="alert"]');
  return {
    title: alert?.querySelector('[data-slot="alert-title"]')?.textContent,
    leads: [...(alert?.querySelectorAll("a") ?? [])].map((link) =>
      link.getAttribute("href")
    ),
  };
};

/** The answer the run waits for. */
const waitingOn: DecisionView = {
  id: "decision-1",
  workflowResource: {
    id: workflowResourceIdSchema.parse("wr-1"),
    name: "invoices",
  },
  workflow: workflowIdSchema.parse("workflow-1"),
  run: runIdSchema.parse("run-1"),
  description: "Pay Globex the 50,000 it asked for?",
  status: "open",
  expiresAt: "2026-11-20T09:00:00.000Z",
  revision: "revision-asked",
};

describe("a run's page", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    vi.useRealTimers();
  });

  it("checks a pending result again, saves its captured version and removes just the bookmark", async () => {
    const calls: [string, boolean | undefined][] = [];
    await opened("user", null, {
      initial: {
        ...running,
        status: "completed",
        endedAt: "2026-10-30T09:05:00.000Z",
        result: { status: "Ready" },
      },
      brainSources: {
        runBookmark: async (id: string, saved?: boolean) => {
          calls.push([id, saved]);
          return await Promise.resolve(
            calls.length === 1 ? null : { version: 2, saved: saved ?? false }
          );
        },
      },
    });
    await press("Check again");
    await press("Save privately");
    const link = document.querySelector<HTMLAnchorElement>(
      'a[href*="/brain/sources"]'
    );
    expect(link?.search).toContain("scope=saved");
    expect(link?.search).toContain("version=2");
    expect(document.body.textContent).toContain("30 days after the run ends");
    expect(document.body.textContent).toContain(
      "Unsaving removes only the bookmark"
    );
    await press("Unsave");
    expect(calls).toStrictEqual([
      ["run-1", undefined],
      ["run-1", undefined],
      ["run-1", true],
      ["run-1", false],
    ]);
  });

  it("says first at which step a run failed, by its name on the canvas, and leads its builder to the way to mend it", async () => {
    const tasks = [
      taskOf("readMail", "Read the mail"),
      taskOf("sendReply", null),
    ];
    await opened("builder", null, {
      initial: failedWith("workflow.task_failed"),
      trace: {
        diagram: { tasks },
        steps: [
          stepOf(0, "readMail"),
          stepOf(1, "sendReply", "workflow.step_failed"),
        ],
      },
    });
    const step = failure();
    const steps = [
      ...document.querySelectorAll('ol[aria-label="Steps"] li'),
    ].map((line) => line.textContent);
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    await opened("builder", null, {
      initial: failedWith("workflow.binding_unapproved"),
    });

    expect({ step, access: failure() }).toStrictEqual({
      step: {
        title: "It stopped at “Send reply”",
        leads: [
          "/workflows/workflow-1?step=sendReply",
          "/workflows/workflow-1?testRun=run-1",
        ],
      },
      access: {
        title: "It stopped before it finished",
        leads: [
          "/workflows/workflow-1?view=settings&section=files",
          "/workflows/workflow-1?testRun=run-1",
        ],
      },
    });
    expect(steps[0]).toBe("Read the mail");
    expect(steps[1]).toMatch(/^Send replyFailed · /u);
  });

  it("counts the items a step ran in from one, an outer loop's first", async () => {
    await opened("builder", null, {
      initial: failedWith("workflow.task_failed"),
      trace: {
        diagram: { tasks: [taskOf("match", "Match the invoice")] },
        steps: [
          { ...stepOf(0, "match"), item: "each.0" },
          { ...stepOf(1, "match"), item: "each.2" },
          { ...stepOf(2, "match"), item: "pages.1/rows.0" },
        ],
      },
    });

    expect(
      [...document.querySelectorAll('ol[aria-label="Steps"] li')].map(
        (line) => line.textContent
      )
    ).toStrictEqual([
      "Match the invoiceItem 1",
      "Match the invoiceItem 3",
      "Match the invoiceItem 2 › 1",
    ]);
  });

  it("never names a step whose failure the workflow handled as where it stopped, but names the step that stops it on purpose", async () => {
    const handled = {
      diagram: {
        tasks: [
          taskOf("lookUp", "Look up the order"),
          taskOf("tell", "Tell the team"),
          taskOf("giveUp", "Stop: no order", "raise"),
        ],
      },
      steps: [stepOf(0, "lookUp", "workflow.step_failed"), stepOf(1, "tell")],
    };
    await opened("builder", null, {
      initial: failedWith("expression.failed"),
      trace: handled,
    });
    const unknown = failure().title;
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    await opened("builder", null, {
      initial: failedWith("orders.missing"),
      trace: {
        ...handled,
        tasks: [{ task: "giveUp", state: "failed", attempts: 0 }],
      },
    });

    expect({ unknown, raised: failure().title }).toStrictEqual({
      unknown: "It stopped before it finished",
      raised: "It stopped at “Stop: no order”",
    });
  });

  it("draws the paths a run could take in the canvas's words, marking only the steps it ran", async () => {
    const pause = (id: string): DiagramTask => ({
      ...taskOf(id, null, "wait"),
      detail: "1 second",
    });
    const ways = (yes: string | null, reply: string, other: string) => [
      {
        kind: "then" as const,
        name: yes,
        guarded: false,
        tasks: [pause(reply)],
      },
      {
        kind: "else" as const,
        name: null,
        guarded: false,
        tasks: [pause(other)],
      },
    ];
    await opened("builder", null, {
      trace: {
        diagram: {
          tasks: [
            {
              ...taskOf("route", null, "if"),
              scopes: ways(null, "greetAda", "greetOther"),
            },
            {
              ...taskOf("sort", "Sort the mail", "if"),
              scopes: ways("Invoice", "bookIt", "fileIt"),
            },
            pause("finished"),
          ],
        },
        tasks: [
          { task: "route", state: "reached", attempts: 0 },
          { task: "greetAda", state: "reached", attempts: 1 },
          // Its step still runs: the choice that holds it isn't done.
          { task: "sort", state: "reached", attempts: 0 },
          { task: "bookIt", state: "running", attempts: 1 },
        ],
      },
    });
    await press("Show the paths it could take");
    const region = document.querySelector(
      'section[aria-label="What the run of version 26.12.1 did"]'
    );

    expect(
      [...(region?.querySelectorAll("li") ?? [])].map((step) => ({
        step: step.getAttribute("aria-label"),
        way: step.parentElement?.getAttribute("aria-label"),
        says: [...step.querySelectorAll("span")]
          .filter(
            (each) =>
              each.closest("li") === step && each.childElementCount === 0
          )
          .map((each) => each.textContent),
      }))
    ).toStrictEqual([
      {
        step: "Route",
        way: null,
        says: ["Route", "Yes or no, by a rule", "Yes", "No"],
      },
      {
        step: "Greet ada",
        way: "Yes",
        says: ["Greet ada", "Done", "Wait · 1 second"],
      },
      {
        step: "Greet other",
        way: "No",
        says: ["Greet other", "Wait · 1 second"],
      },
      {
        step: "Sort the mail",
        way: null,
        says: [
          "Sort the mail",
          "Takes the first path that matches",
          "Invoice",
          "Otherwise",
        ],
      },
      {
        step: "Book it",
        way: "Invoice",
        says: ["Book it", "Running", "Wait · 1 second"],
      },
      {
        step: "File it",
        way: "Otherwise",
        says: ["File it", "Wait · 1 second"],
      },
      {
        step: "Finished",
        way: null,
        says: ["Finished", "Wait · 1 second"],
      },
    ]);
  });

  it("shows what a run returned at once, under what started it and whose access it has", async () => {
    await opened("user", null, {
      initial: {
        ...running,
        source: "email",
        status: "completed",
        endedAt: "2026-10-30T09:00:12.000Z",
        result: { status: "Ready" },
      },
    });

    expect(document.querySelector("h1")?.textContent).toMatch(
      /^From an email · /u
    );
    expect(document.body.textContent).toContain(
      "Took 12s · Acts for you · Version 26.12.1"
    );
    expect(
      [...document.querySelectorAll("section")].find((section) =>
        section.textContent.startsWith("What it returned")
      )?.textContent
    ).toContain("Ready");
  });

  it("lets a builder stop a run that hasn't ended, after asking, and stops exactly that run", async () => {
    const { stopped } = await opened("builder", null);
    await press("Stop");
    const asked = document.body.textContent.includes("Stop this run?");
    await press("Stop the run");

    expect({
      asked,
      stopped,
      cancelled: document.body.textContent.includes("Stopped"),
      stopOffered: button("Stop") !== undefined,
    }).toStrictEqual({
      asked: true,
      stopped: [{ workflow: "workflow-1", run: "run-1" }],
      cancelled: true,
      // An ended run has nothing to stop.
      stopOffered: false,
    });
  });

  it("offers a user of the workflow nothing to stop", async () => {
    await opened("user", null);

    expect(button("Stop")).toBeUndefined();
  });

  it("links each finished file to core's download route, and shows no files where core lists none", async () => {
    await opened("user", [
      {
        id: "file-1",
        name: "Report.pdf",
        type: "application/pdf",
        size: 2048,
        finishedAt: "2026-10-30T09:01:00.000Z",
      },
    ]);
    const links = [...document.querySelectorAll("a[download]")].map((link) => ({
      name: link.getAttribute("aria-label"),
      href: link.getAttribute("href"),
    }));
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    await opened("user", null);

    expect({
      links,
      noneListed: document.body.textContent.includes("Files it wrote"),
    }).toStrictEqual({
      links: [
        {
          name: "Download Report.pdf",
          href: "/api/run-files/workflow-1/run-1/file-1/content",
        },
      ],
      noneListed: false,
    });
  });

  it("keeps focus on the heading of the answer it waits for while a confirmed approval is on its way, and once it is recorded", async () => {
    // The confirmation's delay, on the test's own clock.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { promise: through, resolve } = Promise.withResolvers<boolean>();
    await opened("builder", null, {
      decision: waitingOn,
      decisions: {
        review: async (_id: string, answer: { approved: boolean }) =>
          await Promise.resolve({
            state: "review",
            decision: waitingOn,
            response: answer,
          }),
        confirm: async () => {
          await through;
          return { confirmation: "confirmation-1" };
        },
        answer: async () =>
          await Promise.resolve({
            ...waitingOn,
            status: "approved",
            decided: {
              by: { userId: "user-1", name: "Max" },
              at: "2026-11-20T08:30:00.000Z",
            },
          }),
      },
    });
    const heading = (): boolean =>
      document.activeElement?.matches("[data-item-heading]") === true &&
      document.activeElement.textContent.includes(waitingOn.description);

    await press("Approve");
    await pastDelay();
    await press("Confirm");
    const onItsWay = heading();
    await act(async () => {
      resolve(true);
      await settled();
    });

    expect({
      onItsWay,
      recorded: heading(),
      outcome: document.body.textContent.includes("Approved by Max"),
    }).toStrictEqual({ onItsWay: true, recorded: true, outcome: true });
  });
});
