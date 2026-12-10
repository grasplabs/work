// @vitest-environment happy-dom
import type { RunActivity } from "@grasp-os/shared/workflows";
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

import type { OverviewRow } from "./overview.ts";
import { WorkflowRows } from "./workflow-rows.tsx";

// The Workflows page: the week's runs from core's activity, then the
// workflows as Damsko Items in three sections, each row one link to its
// workflow with what it asks of the reader as a Badge inside it.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const row = (name: string, change: Partial<OverviewRow>): OverviewRow => ({
  id: `wf-${name.toLowerCase()}`,
  name,
  phase: "running",
  paused: false,
  blocked: null,
  triggers: null,
  role: null,
  process: null,
  owner: "Ada Lovelace",
  runs: 12,
  version: 3,
  waiting: 0,
  failed: 0,
  lastRun: "2026-11-20T09:00:00.000Z",
  ...change,
});

const day = (date: string, completed: number, failed = 0) => ({
  day: date,
  completed,
  failed,
  waiting: 0,
  other: 0,
  withPerson: 0,
});

const sampleActivity: RunActivity = {
  from: "2026-12-01",
  to: "2026-12-07",
  days: [
    day("2026-12-01", 7),
    day("2026-12-02", 9),
    day("2026-12-03", 6, 1),
    day("2026-12-04", 12),
    day("2026-12-05", 2, 1),
    day("2026-12-06", 4),
    day("2026-12-07", 10, 1),
  ],
  runs: { total: 53, withPerson: 0, withoutPerson: 53 },
  decisions: { approved: 0, rejected: 0, timedOut: 0, open: 0 },
  workflows: [],
};

const rows = [
  row("Complaints", { phase: "needsYou", failed: 2 }),
  row("Refunds", { phase: "needsYou", waiting: 1, role: "user", runs: 3 }),
  row("Archive", {
    triggers: [
      { kind: "webhook", name: null, nextAt: null, blocked: "waiting" },
      { kind: "email", name: "archive", nextAt: null, blocked: null },
      { kind: "email", name: "returns", nextAt: null, blocked: null },
    ],
  }),
  row("Expenses", {
    phase: "building",
    paused: true,
    owner: "Grace Hopper",
    triggers: [],
  }),
  row("Intake", {
    phase: "needsYou",
    blocked: { kind: "email", why: "waiting" },
    triggers: [{ kind: "email", name: null, nextAt: null, blocked: "waiting" }],
  }),
  row("Billing", {
    phase: "building",
    owner: null,
    runs: null,
    version: null,
    lastRun: null,
  }),
];

let root: Root | undefined;

const shown = async ({
  admin = false,
  activity = sampleActivity,
  list = rows,
}: {
  admin?: boolean;
  activity?: RunActivity | null;
  list?: readonly OverviewRow[];
} = {}) => {
  const rootRoute = createRootRoute();
  const index = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => (
      <WorkflowRows activity={activity} admin={admin} builds rows={list} />
    ),
  });
  const page = createRoute({
    getParentRoute: () => rootRoute,
    path: "/workflows/$workflow",
    component: () => "A workflow's page",
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([index, page]),
    history: createMemoryHistory(),
  });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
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

/** A workflow's link: its title, stretched over its row. */
const linkOf = (id: string): HTMLAnchorElement => {
  const link = document.querySelector<HTMLAnchorElement>(
    `a[data-workflow-row="${id}"]`
  );
  if (link === null) {
    throw new TypeError(`No row for ${id}`);
  }
  return link;
};

/** A workflow's whole row: its mark, its words and its end. */
const rowText = (id: string): string =>
  linkOf(id).closest('[data-slot="item"]')?.textContent ?? "";

/** The section headed `title`. */
const sectionOf = (title: string): HTMLElement | null =>
  [...document.querySelectorAll<HTMLElement>("section[aria-labelledby]")].find(
    (section) =>
      document.querySelector(
        `[id="${section.getAttribute("aria-labelledby") ?? ""}"]`
      )?.textContent === title
  ) ?? null;

describe("the Workflows page", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.innerHTML = "";
  });

  it("says the week's runs from core's activity in three quiet lines", async () => {
    await shown();

    const week = document.querySelector('section[aria-label="Last 7 days"]');
    const words = [...(week?.querySelectorAll("p, h2") ?? [])].map(
      (line) => line.textContent
    );
    expect(words).toStrictEqual([
      "Last 7 days",
      "53 runs",
      "50 completed · 3 failed · 100% autonomous",
    ]);
    // No day readout at rest, and no live count: the area and its scrub say the days.
    expect(week?.textContent).not.toMatch(/done|live/u);
    // The chart's own table says each day (Runs, Completed, Failed), failures only where there were any.
    const table = [...(week?.querySelectorAll("table tbody tr") ?? [])].map(
      (each) => [...each.children].map((cell) => cell.textContent)
    );
    expect({
      days: table.length,
      first: table.at(0)?.slice(1, 3),
      last: table.at(-1)?.slice(1),
    }).toStrictEqual({ days: 7, first: ["7", "7"], last: ["11", "10", "1"] });
  });

  it("leaves failures out of the summary when there were none", async () => {
    await shown({
      activity: {
        ...sampleActivity,
        days: sampleActivity.days.map((each) => ({ ...each, failed: 0 })),
      },
    });

    const text =
      document.querySelector('section[aria-label="Last 7 days"]')
        ?.textContent ?? "";
    expect(text).toContain("50 completed");
    expect(text).not.toContain("failed");
    expect(text).not.toContain("live");
  });

  it("draws no week from made-up numbers where core sent no activity", async () => {
    await shown({ activity: null });

    expect(
      document.querySelector('section[aria-label="Last 7 days"]')
    ).toBeNull();
    expect(sectionOf("Live")?.textContent).toContain("Archive");
  });

  it("puts first what needs the reader, each with its ask", async () => {
    await shown({ admin: true });

    expect(sectionOf("Needs your attention")?.textContent).toContain(
      "Complaints"
    );
    expect({
      complaints: /2 failed · 12 done.*Inspect/u.test(rowText("wf-complaints")),
      refunds: /1 waiting for a decision · 3 of yours done.*Review/u.test(
        rowText("wf-refunds")
      ),
      intake: /Waiting for an admin to allow its email trigger.*Allow/u.test(
        rowText("wf-intake")
      ),
    }).toStrictEqual({ complaints: true, refunds: true, intake: true });
  });

  it("keeps section headings clean and puts status dots inside the phase filter pills", async () => {
    await shown();

    for (const title of ["Needs your attention", "Live", "Paused & drafts"]) {
      const section = sectionOf(title);
      const head = section?.querySelector("h2, h3, h4");
      expect(head?.querySelector('[aria-hidden="true"]')).toBeNull();
      // The only badges are the rows' asks: none beside the title.
      const badges = [
        ...(section?.querySelectorAll('[data-slot="badge"]') ?? []),
      ];
      expect(
        badges.filter((badge) => badge.closest('[data-slot="item"]') === null)
      ).toStrictEqual([]);
    }
    const tabs = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
    ];
    expect(
      tabs.map((tab) => tab.querySelector('[aria-hidden="true"]') !== null)
    ).toStrictEqual([false, true, true, true]);
  });

  it("says each live, paused and draft workflow in one line, with its end", async () => {
    await shown({ admin: true });

    expect(sectionOf("Live")?.textContent).toContain("Archive");
    expect(sectionOf("Paused & drafts")?.textContent).toContain("Expenses");
    expect({
      archive:
        /On each email to archive, and 1 more · Ada Lovelace12 done/u.test(
          rowText("wf-archive")
        ),
      expenses: rowText("wf-expenses").includes("Paused · Grace Hopper"),
      billing: /Not live yet.*Draft/u.test(rowText("wf-billing")),
    }).toStrictEqual({ archive: true, expenses: true, billing: true });
  });

  it("keeps every row one link, with nothing pressable inside it", async () => {
    await shown({ admin: true });

    for (const link of document.querySelectorAll("a[data-workflow-row]")) {
      expect(link.querySelector("a, button")).toBeNull();
      expect(
        link.closest('[data-slot="item"]')?.querySelector("button")
      ).toBeNull();
    }
  });

  it("shows one phase at a time from the filters", async () => {
    await shown();

    const tabs = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
    ];
    expect(tabs.map((tab) => tab.textContent)).toStrictEqual([
      "All",
      "Needs you",
      "Live",
      "Paused",
    ]);
    const running = tabs.find((tab) => tab.textContent === "Live");
    act(() => {
      running?.click();
    });

    expect(running?.getAttribute("aria-selected")).toBe("true");
    expect(sectionOf("Live")).not.toBeNull();
    expect(sectionOf("Needs your attention")).toBeNull();
    expect(sectionOf("Paused & drafts")).toBeNull();
  });

  it("shows no filters where every workflow stands in one phase", async () => {
    await shown({ list: [row("Archive", {})] });

    expect(document.querySelector('[role="tablist"]')).toBeNull();
    expect(sectionOf("Live")?.textContent).toContain("Archive");
  });

  it("opens a workflow from its row", async () => {
    const router = await shown();

    await act(async () => {
      linkOf("wf-archive").click();
      await Promise.resolve();
    });

    expect(router.state.location.pathname).toBe("/workflows/wf-archive");
    expect(document.body.textContent).toContain("A workflow's page");
  });
});
