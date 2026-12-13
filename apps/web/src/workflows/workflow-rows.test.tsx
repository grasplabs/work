// @vitest-environment happy-dom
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

// The Workflows page: the workflows as Damsko Items in three sections,
// each row one link to its workflow with what it asks of the reader as a
// Badge inside it.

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
  list = rows,
}: {
  admin?: boolean;
  list?: readonly OverviewRow[];
} = {}) => {
  const rootRoute = createRootRoute();
  const index = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => (
      <WorkflowRows
        admin={admin}
        aside={<a href="/workflows/runs">Every run</a>}
        rows={list}
      />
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

/** Whether the section headed `title` holds the way to every run. */
const asideIn = (title: string): boolean =>
  (sectionOf(title)?.querySelector('a[href="/workflows/runs"]') ?? null) !==
  null;

describe("the Workflows page", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.innerHTML = "";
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

  it("keeps the way to every run on the line of whichever heading shows first, and over an empty page", async () => {
    await shown();
    const first = asideIn("Needs your attention");
    act(() => {
      [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
        .find((tab) => tab.textContent === "Paused")
        ?.click();
    });
    const filtered = asideIn("Paused & drafts");
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    await shown({ list: [] });
    expect(document.body.textContent).toContain("No workflows yet");

    expect({
      first,
      filtered,
      ways: document.querySelectorAll('a[href="/workflows/runs"]').length,
    }).toStrictEqual({ first: true, filtered: true, ways: 1 });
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
