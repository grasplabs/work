// @vitest-environment happy-dom
import type { DecisionView } from "@grasp-os/shared/decisions";
import {
  runIdSchema,
  workflowIdSchema,
  workflowResourceIdSchema,
} from "@grasp-os/shared/ids";
import type { RunFileListing } from "@grasp-os/shared/run-files";
import type { MemberRole } from "@grasp-os/shared/subject-members";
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
    decisions = {},
    initial = running,
    brainSources = {},
  }: {
    initial?: WorkflowResourceRun;
    brainSources?: Readonly<Record<string, unknown>>;
    decision?: DecisionView;
    decisions?: Readonly<Record<string, unknown>>;
  } = {}
) => {
  let current = initial;
  const stopped: { workflow: string; run: string }[] = [];
  const workflowResources = {
    run: async () => await Promise.resolve(current),
    get: async () => await Promise.resolve({ role }),
    runFiles: async () => await Promise.resolve(files),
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
        decision={decision}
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
