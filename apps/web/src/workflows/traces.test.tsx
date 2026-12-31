// @vitest-environment happy-dom
import type { DecisionView } from "@grasp-os/shared/decisions";
import {
  runIdSchema,
  workflowIdSchema,
  workflowResourceIdSchema,
} from "@grasp-os/shared/ids";
import type { WorkflowResourceRun } from "@grasp-os/shared/workflow-resources";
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

import { pageOf } from "./test-waiting.ts";
import { Traces } from "./traces.tsx";

// A workflow's Traces, for its builders. Before its first run, whether it
// was ever published says what to do first, and Back to Flow leads to
// where it is tested, published and run, starting nothing itself. Then each
// run is a row: how it stands right after when it started, which is all a
// phone shows of it at first, and the rest of it after that.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** Traces with `runs`, its published versions labelled as `labels`, at its page's address. */
const shown = async (
  labels: ReadonlyMap<number, string> | undefined,
  runs: WorkflowResourceRun[] = [],
  decisions: DecisionView[] = []
) => {
  const rootRoute = createRootRoute();
  const page = createRoute({
    getParentRoute: () => rootRoute,
    path: "/workflows/$workflow",
    component: () => (
      <Traces
        activity={{ state: "ready", data: [] }}
        decisions={{ state: "ready", data: pageOf(decisions) }}
        labels={labels}
        names={{ me: "ada", people: new Map() }}
        onPartChange={() => {
          // Runs stays.
        }}
        part="runs"
        runs={{ state: "ready", data: runs }}
        workflow="wf-invoices"
      />
    ),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([page]),
    history: createMemoryHistory({
      initialEntries: ["/workflows/wf-invoices?view=runs"],
    }),
    // Nothing is read of core: the page reads what it shows.
    context: { core: {} },
  });
  await act(async () => {
    const host = document.createElement("div");
    document.body.append(host);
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

/** What each of `cells` says. */
const textsOf = (cells: string): string[] =>
  [...document.querySelectorAll(cells)].map((cell) => cell.textContent);

/** A run that waits, by its ID. */
const paused = (id: string): WorkflowResourceRun => ({
  id,
  workflowId: "wf-invoices",
  version: 1,
  manifestHash: "manifest",
  buildHash: "build",
  principal: "ada",
  source: "person",
  status: "paused",
  createdAt: "2026-12-01T09:00:00.000Z",
  endedAt: null,
});

describe("a workflow's traces", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it.each([
    [
      "never published",
      new Map<number, string>(),
      "Live runs show here once you publish it.",
    ],
    [
      "published",
      new Map([[1, "26.12.1"]]),
      "Each run of the published workflow shows here.",
    ],
    [
      "with versions that couldn't be read",
      undefined,
      "Each run of the published workflow shows here.",
    ],
  ])("say of one %s what will show", async (_name, labels, words) => {
    await shown(labels);

    expect(document.body.textContent).toContain(
      `No live runs yet${words} Tests use sample answers and show their results in Flow.`
    );
  });

  it("say how a run stands right after when it started, and keep the rest of it", async () => {
    await shown(new Map([[1, "26.12.1"]]), [
      {
        id: "run-1",
        workflowId: "wf-invoices",
        version: 1,
        manifestHash: "manifest",
        buildHash: "build",
        principal: "ada",
        source: "person",
        status: "failed",
        createdAt: "2026-12-01T09:00:00.000Z",
        endedAt: "2026-12-02T09:00:00.000Z",
      },
    ]);

    expect({
      heads: textsOf("thead th"),
      run: textsOf("tbody tr > *"),
    }).toStrictEqual({
      heads: [
        "Started",
        "Status",
        "What started it",
        "Version",
        "Who",
        "Ended",
      ],
      run: [
        expect.stringContaining("Dec 1, 2026"),
        "Failed",
        "By hand",
        "26.12.1",
        "By you",
        expect.stringContaining("Dec 2, 2026"),
      ],
    });
  });

  it("lead from a run that waits for the reader's answer to that answer, and only from it", async () => {
    await shown(
      new Map([[1, "26.12.1"]]),
      [paused("run-1"), paused("run-2")],
      [
        {
          id: "decision-1",
          workflowResource: {
            id: workflowResourceIdSchema.parse("wf-invoices"),
            name: "invoices",
          },
          workflow: workflowIdSchema.parse("wf-invoices"),
          run: runIdSchema.parse("run-2"),
          description: "Pay Globex?",
          status: "open",
          expiresAt: "2026-12-20T09:00:00.000Z",
          revision: "revision-asked",
        },
      ]
    );

    expect(
      [...document.querySelectorAll("tbody tr")].map((row) =>
        row.querySelector('a[href^="/decisions/"]')?.getAttribute("href")
      )
    ).toStrictEqual([undefined, "/decisions/decision-1"]);
  });

  it("lead back to Flow", async () => {
    const router = await shown(new Map());
    await act(async () => {
      [...document.querySelectorAll("a")]
        .find((link) => link.textContent === "Back to Flow")
        ?.click();
      await router.load();
    });

    expect(router.state.location.href).toBe("/workflows/wf-invoices");
  });
});
