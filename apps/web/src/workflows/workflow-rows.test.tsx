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
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { scrolledByHand } from "../testing/scrolled-by-hand.ts";
import type { OverviewRow } from "./overview.ts";
import { WorkflowRows } from "./workflow-rows.tsx";

// The Workflows page: the workflows as Damsko Items in three sections,
// each row a link to its workflow, one that needs attention with the way
// straight to what is wrong beside it.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const row = (name: string, change: Partial<OverviewRow>): OverviewRow => ({
  id: `wf-${name.toLowerCase()}`,
  name,
  phase: "running",
  paused: false,
  blocked: null,
  unapproved: 0,
  triggers: null,
  role: "builder",
  owner: "Ada Lovelace",
  runs: 12,
  version: 3,
  waiting: 0,
  failed: 0,
  lastRun: "2026-11-20T09:00:00.000Z",
  madeAt: "2026-11-02T09:00:00.000Z",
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
  row("Ledger", { phase: "needsYou", unapproved: 2, triggers: [] }),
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
    component: () => <WorkflowRows admin={admin} rows={list} />,
  });
  const page = createRoute({
    getParentRoute: () => rootRoute,
    path: "/workflows/$workflow",
    component: () => "A workflow's page",
  });
  const elsewhere = ["/workflows/runs", "/inbox"].map((path) =>
    createRoute({ getParentRoute: () => rootRoute, path })
  );
  const router = createRouter({
    routeTree: rootRoute.addChildren([index, page, ...elsewhere]),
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

/** `count` workflows of `phase`, in order: "Live 001" first. */
const many = (
  count: number,
  name: string,
  phase: OverviewRow["phase"]
): OverviewRow[] =>
  Array.from({ length: count }, (_, at) =>
    row(`${name} ${String(at + 1).padStart(3, "0")}`, { phase })
  );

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

/** Where the way beside a workflow's row leads, by its name; none for a row without one. */
const wayOf = (id: string): (string | null | undefined)[] => {
  const link = linkOf(id)
    .closest('[data-slot="item"]')
    ?.querySelector('[data-slot="item-actions"] a');
  return link === null || link === undefined
    ? []
    : [link.getAttribute("aria-label"), link.getAttribute("href")];
};

/** The section headed `title`. */
const sectionOf = (title: string): HTMLElement | null =>
  [...document.querySelectorAll<HTMLElement>("section[aria-labelledby]")].find(
    (section) =>
      document.querySelector(
        `[id="${section.getAttribute("aria-labelledby") ?? ""}"]`
      )?.textContent === title
  ) ?? null;

/** The workflows drawn in the section headed `title`: how many, the last one, and what its list is called. */
const drawnIn = (title: string) => {
  const links = [
    ...(sectionOf(title)?.querySelectorAll("a[data-workflow-row]") ?? []),
  ];
  return {
    drawn: links.length,
    last: links.at(-1)?.textContent,
    list:
      sectionOf(title)?.querySelector("ul")?.getAttribute("aria-label") ?? null,
  };
};

/** Types `value` into the search, as React hears a person type. */
const search = (value: string): void => {
  const field = document.querySelector<HTMLInputElement>(
    'input[type="search"]'
  );
  act(() => {
    if (field !== null) {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value"
      )?.set?.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    }
  });
};

describe("the Workflows page", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  it("puts first what needs attention, each saying what is wrong, with the way straight to it", async () => {
    await shown({ admin: true });

    expect(sectionOf("Needs attention")?.textContent).toContain("Complaints");
    expect({
      complaints: rowText("wf-complaints").includes("Complaints2 failed · "),
      refunds: rowText("wf-refunds").includes("1 waiting for a decision"),
      intake: rowText("wf-intake").includes(
        "Waiting for an admin to allow its email trigger"
      ),
      ledger: rowText("wf-ledger").includes(
        "Can’t run until an admin approves what it uses"
      ),
      ways: ["complaints", "refunds", "intake", "ledger", "archive"].map((id) =>
        wayOf(`wf-${id}`)
      ),
    }).toStrictEqual({
      complaints: true,
      refunds: true,
      intake: true,
      ledger: true,
      ways: [
        [
          "See failed runs: Complaints",
          "/workflows/runs?workflow=wf-complaints&status=failed",
        ],
        [
          "Review: Refunds",
          "/workflows/runs?workflow=wf-refunds&status=waiting",
        ],
        ["Allow: Intake", "/inbox"],
        ["Approve: Ledger", "/workflows/wf-ledger?view=settings&section=files"],
        [],
      ],
    });
  });

  it("leads a builder who can't allow it to what it waits for, and who only uses it nowhere they can't go", async () => {
    await shown();
    const builder = [wayOf("wf-intake"), wayOf("wf-ledger")];
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    await shown({
      list: [row("Ledger", { phase: "needsYou", unapproved: 2, role: "user" })],
    });

    expect({ builder, user: wayOf("wf-ledger") }).toStrictEqual({
      builder: [
        [
          "See what it needs: Intake",
          "/workflows/wf-intake?view=settings&section=triggers",
        ],
        [
          "See what it needs: Ledger",
          "/workflows/wf-ledger?view=settings&section=files",
        ],
      ],
      user: [],
    });
  });

  it("keeps section headings clean and puts status dots inside the phase filter pills", async () => {
    await shown();

    for (const title of ["Needs attention", "Live", "Paused & drafts"]) {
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
        /1 trigger can’t start it · On each email to archive, and 1 more · Ada Lovelace.+12 completed in 7 days$/u.test(
          rowText("wf-archive")
        ),
      expenses: rowText("wf-expenses").includes("Paused · Grace Hopper"),
      billing: /^BillingMade on Nov 2.*Draft$/u.test(rowText("wf-billing")),
      // The exact time, for drafts of one name made on one day.
      made: /November 2, 2026.+:00:00/u.test(linkOf("wf-billing").title),
    }).toStrictEqual({
      archive: true,
      expenses: true,
      billing: true,
      made: true,
    });
  });

  it("finds workflows by name or owner once there are many, across what they need, and says when none match", async () => {
    await shown();
    const few = document.querySelector('input[type="search"]');
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    await shown({
      list: [...rows, row("Payroll", { owner: "Grace Hopper" })],
    });
    const field = document.querySelector<HTMLInputElement>(
      'input[type="search"]'
    );
    const typed = (value: string): (string | undefined)[] => {
      act(() => {
        if (field !== null) {
          Object.getOwnPropertyDescriptor(
            HTMLInputElement.prototype,
            "value"
          )?.set?.call(field, value);
          field.dispatchEvent(new Event("input", { bubbles: true }));
        }
      });
      return [
        ...document.querySelectorAll<HTMLElement>("a[data-workflow-row]"),
      ].map((link) => link.dataset.workflowRow);
    };

    expect({
      few,
      name: typed("REFUND"),
      owner: typed(" hopper "),
      none: typed("nothing"),
      says: document.body.textContent.includes(
        "No workflows match your search."
      ),
    }).toStrictEqual({
      few: null,
      name: ["wf-refunds"],
      owner: ["wf-payroll", "wf-expenses"],
      none: [],
      says: true,
    });
  });

  it("shows one phase at a time from the filters", async () => {
    await shown();

    const tabs = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
    ];
    // Each with how many it holds.
    expect(
      tabs.map((tab) => tab.textContent.replace(/\d+$/u, " #"))
    ).toStrictEqual([
      "All",
      "Needs attention #",
      "Live #",
      "Paused & drafts #",
    ]);
    const running = tabs.find((tab) => tab.textContent.startsWith("Live"));
    act(() => {
      running?.click();
    });

    expect(running?.getAttribute("aria-selected")).toBe("true");
    expect(sectionOf("Live")).not.toBeNull();
    expect(sectionOf("Needs attention")).toBeNull();
    expect(sectionOf("Paused & drafts")).toBeNull();
  });

  it("says there are none yet, without filters", async () => {
    await shown({ list: [] });

    expect(document.body.textContent).toContain("No workflows yet");
    expect(document.querySelector('[role="tablist"]')).toBeNull();
  });

  it("shows no filters where every workflow stands in one phase", async () => {
    await shown({ list: [row("Archive", {})] });

    expect(document.querySelector('[role="tablist"]')).toBeNull();
    expect(sectionOf("Live")?.textContent).toContain("Archive");
  });

  it("draws many workflows of a phase a part at a time, the list saying how many there are", async () => {
    const { reachEnd } = scrolledByHand();
    await shown({
      list: [...many(120, "Live", "running"), ...many(50, "Draft", "building")],
    });
    const opened = drawnIn("Live");
    const drafts = drawnIn("Paused & drafts");
    await reachEnd();
    const further = drawnIn("Live");
    await reachEnd();

    expect({ opened, drafts, further, end: drawnIn("Live") }).toStrictEqual({
      opened: { drawn: 50, last: "Live 050", list: "120 workflows" },
      drafts: { drawn: 50, last: "Draft 050", list: null },
      further: { drawn: 100, last: "Live 100", list: "120 workflows" },
      end: { drawn: 120, last: "Live 120", list: "120 workflows" },
    });
  });

  it("finds by search a workflow that isn't drawn yet", async () => {
    scrolledByHand();
    await shown({ list: many(120, "Live", "running") });
    search("live 11");

    expect(drawnIn("Live")).toStrictEqual({
      drawn: 10,
      last: "Live 119",
      list: null,
    });
  });

  it("draws more before the keyboard reaches the last workflow drawn", async () => {
    scrolledByHand();
    await shown({ list: many(120, "Live", "running") });
    act(() => {
      linkOf("wf-live 038").focus();
    });
    const before = drawnIn("Live").drawn;
    act(() => {
      linkOf("wf-live 045").focus();
    });

    expect({
      before,
      after: drawnIn("Live").drawn,
      focus: document.activeElement?.textContent,
    }).toStrictEqual({ before: 50, after: 100, focus: "Live 045" });
  });

  it("draws as many as were drawn when the person goes back to the page, and starts over on a new visit", async () => {
    const { reachEnd } = scrolledByHand();
    const router = await shown({ list: many(180, "Live", "running") });
    await reachEnd();
    await reachEnd();
    const left = drawnIn("Live").drawn;
    await act(async () => {
      linkOf("wf-live 140").click();
      await Promise.resolve();
    });
    const away = document.querySelectorAll("a[data-workflow-row]").length;
    await act(async () => {
      router.history.back();
      await router.load();
    });
    const back = drawnIn("Live").drawn;
    await act(async () => {
      await router.navigate({ to: "/inbox" });
      await router.navigate({ to: "/" });
    });

    expect({ left, away, back, anew: drawnIn("Live").drawn }).toStrictEqual({
      left: 150,
      away: 0,
      back: 150,
      anew: 50,
    });
  });

  it("starts over from the first part on search, clearing an empty search, or a new visit while mounted", async () => {
    const { reachEnd } = scrolledByHand();
    const router = await shown({ list: many(180, "Live", "running") });
    await reachEnd();
    const scrolled = drawnIn("Live").drawn;
    search("live");
    const narrowed = drawnIn("Live").drawn;
    await reachEnd();
    search("no-such-workflow");
    search("");
    const cleared = drawnIn("Live").drawn;
    await reachEnd();
    const visitBefore = router.state.location.state.__TSR_key;
    await act(async () => {
      await router.navigate({ to: "/", hash: "fresh" });
    });
    const revisited = drawnIn("Live").drawn;

    expect({
      scrolled,
      narrowed,
      cleared,
      revisited,
      newVisit: router.state.location.state.__TSR_key !== visitBefore,
    }).toStrictEqual({
      scrolled: 100,
      narrowed: 50,
      cleared: 50,
      revisited: 50,
      newVisit: true,
    });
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
