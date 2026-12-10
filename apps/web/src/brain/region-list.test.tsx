// @vitest-environment happy-dom
import type { Workspace } from "@grasp-os/shared/brain";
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
import { afterEach, beforeAll, describe, expect, it } from "vite-plus/test";

import { Route as indexRoute } from "../routes/_shell.brain.index.tsx";
import { Route as sectionRoute } from "../routes/_shell.brain.sections.$sectionId.tsx";
import { Route as brainRoute } from "../routes/_shell.brain.tsx";
import { untilShown } from "../test-dom.ts";
import { buildBrain } from "./brain.ts";
import { testWorkspace } from "./test-workspace.ts";

// The whole brain's page, as a person reads and uses its list without a
// pointer: a row per region the company fills and one for the tools, each
// counted; each row a link in the page's order, which goes into it; the
// arrow keys and the rows lighting the same region. And the list of tools
// the tools' row leads to, which marks the tools a question still open names.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** The test company, with a question about a tool alone. */
const withToolQuestion = (): Workspace => {
  const ws = testWorkspace();
  return {
    ...ws,
    gaps: [
      ...ws.gaps,
      {
        id: "gap-crm-allowed",
        question: "May the CRM hold customers' complaints?",
        owner: "Head of IT",
        sourceId: "src-service",
        about: ["tool-crm"],
      },
    ],
  };
};

/** The Brain's own pages, at `start`, from `workspace`: the whole brain and a part's page. */
const brainOn = async (start: string, workspace: Workspace) => {
  const top = createRootRoute({
    component: () => (
      <SidebarProvider>
        <Outlet />
      </SidebarProvider>
    ),
  });
  // The shell's part: someone signed in, in the page's context.
  const shell = createRoute({
    getParentRoute: () => top,
    id: "_shell",
    beforeLoad: () => ({ identity: { userId: "me", role: "member" } }),
  });
  const brainAt = {
    path: "brain",
    getParentRoute: () => shell,
    loader: () => ({
      state: "ready" as const,
      data: { workspace, brain: buildBrain(workspace) },
    }),
  };
  // SAFETY: a place in the tree, as routeTree.gen.ts gives each route.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const placed = brainAt as Parameters<typeof brainRoute.update>[0];
  const brain = brainRoute.update(placed);
  const indexAt = { path: "/", getParentRoute: () => brain };
  // SAFETY: as above.
  const index = indexRoute.update(
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    indexAt as Parameters<typeof indexRoute.update>[0]
  );
  const sectionAt = {
    path: "sections/$sectionId",
    getParentRoute: () => brain,
  };
  // SAFETY: as above.
  const section = sectionRoute.update(
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    sectionAt as Parameters<typeof sectionRoute.update>[0]
  );
  const router = createRouter({
    routeTree: top.addChildren([
      shell.addChildren([brain.addChildren([index, section])]),
    ]),
    history: createMemoryHistory({ initialEntries: [start] }),
    context: { core: {} },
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

/** The list's rows as read: each cell's words. */
const rowsRead = (): string[][] =>
  [
    ...document.querySelectorAll<HTMLTableRowElement>(
      'table[aria-label="The brain\'s regions, counted"] tbody tr'
    ),
  ].map((row) =>
    [...row.cells].map((cell) => cell.textContent.replaceAll(/\s+/gu, " "))
  );

/** The way into each row, in the order the keys reach them: links, none taken out of the order. */
const rowLinks = (): HTMLAnchorElement[] =>
  [
    ...document.querySelectorAll<HTMLAnchorElement>("a[data-row-target]"),
  ].filter((link) => link.tabIndex >= 0);

/** The rows lit with a region on the brain, by name. */
const litRows = (): string[] =>
  [
    ...document.querySelectorAll<HTMLTableRowElement>(
      'tbody tr[data-state="selected"]'
    ),
  ].map((row) => row.querySelector("a")?.textContent ?? "");

const press = (key: string) => {
  act(() => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key }));
  });
};

describe("the list beside the brain", () => {
  // The pages' own code, which their components bring in files of their own.
  beforeAll(async () => {
    await brainRoute.options.component?.preload?.();
    await indexRoute.options.component?.preload?.();
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("counts each region by state and by its questions still open, sources and tools by their questions alone", async () => {
    await brainOn("/brain", withToolQuestion());
    await untilShown("table");
    expect({
      // Over the table: the company's name, and how many questions are still open in all.
      said: document.querySelector("table")?.closest("section")
        ?.firstElementChild?.textContent,
      rows: rowsRead(),
    }).toStrictEqual({
      // Each question once: the board's own budget, one about a team's work in front and one in the
      // back, the one about nothing the brain holds with what came in, and the one about a tool.
      said: "Example Bank5 questions are still open.",
      rows: [
        ["BoardPlans and goals", "4", "0", "1 1 question still open"],
        [
          "Front officeCustomer service, Mortgage advice, and Client onboarding",
          "6",
          "0",
          "1 1 question still open",
        ],
        [
          "Back officeFinance and Compliance",
          "5",
          "0",
          "1 1 question still open",
        ],
        ["Other teamsRevenue", "1", "0", "0"],
        [
          "What came inWhat was heard, written and connected",
          "Sources have no state",
          "1 1 question still open",
        ],
        [
          "ToolsNamed by the teams, in no region",
          "Tools have no state",
          "1 1 question still open",
        ],
      ],
    });
  });

  it("reaches every region and the tools by the keys, in order, each a link named for a screen reader", async () => {
    await brainOn("/brain", withToolQuestion());
    await untilShown("table");
    const links = rowLinks();
    expect({
      names: links.map((link) => link.textContent),
      to: links.map((link) => link.getAttribute("href")),
      heads: [...document.querySelectorAll("thead th")]
        .map((head) => head.textContent)
        .slice(1),
    }).toStrictEqual({
      names: [
        "Board",
        "Front office",
        "Back office",
        "Other teams",
        "What came in",
        "Tools",
      ],
      to: [
        "/brain?region=frontal",
        "/brain?region=parietal",
        "/brain?region=occipital",
        "/brain?region=cerebellum",
        "/brain?region=stem",
        "/brain/sections/tools",
      ],
      heads: ["Known", "Still waiting", "Still open"],
    });
  });

  it("lights the row the arrow keys chose, until a row with the keys' focus lights its own, and goes into the region a row names", async () => {
    const router = await brainOn("/brain", withToolQuestion());
    await untilShown("table");
    press("ArrowRight");
    press("ArrowRight");
    const stepped = litRows();
    const back = rowLinks().find((link) => link.textContent === "Back office");
    act(() => {
      back?.focus();
    });
    // The row focused lights its region on the brain; the keys' choice is let go.
    const focused = litRows();
    press("ArrowRight");
    const steppedAgain = litRows();
    act(() => {
      back?.blur();
    });
    await act(async () => {
      back?.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 })
      );
      await Promise.resolve();
    });
    expect({
      stepped,
      focused,
      steppedAgain,
      at: router.state.location.pathname,
      region: router.state.location.search.region,
    }).toStrictEqual({
      stepped: ["Front office"],
      focused: [],
      steppedAgain: ["Board"],
      at: "/brain",
      region: "occipital",
    });
  });

  it("leads from the tools' row to the list of tools, which marks the tool a question still open names", async () => {
    await brainOn("/brain/sections/tools", withToolQuestion());
    // Each tool's card title, under the group of tools mentioned.
    const marked = [...document.querySelectorAll("h3")]
      .filter(
        (title) =>
          title.parentElement?.textContent.includes("still open") === true
      )
      .map((title) => title.textContent);
    expect(marked).toStrictEqual(["CRM"]);
  });

  it("has no row for the tools while the teams named none", async () => {
    const ws = testWorkspace();
    await brainOn("/brain", {
      ...ws,
      tools: [],
      statements: ws.statements.map((statement) => ({
        ...statement,
        toolIds: [],
      })),
    });
    await untilShown("table");
    expect(rowLinks().map((link) => link.textContent)).toStrictEqual([
      "Board",
      "Front office",
      "Back office",
      "Other teams",
      "What came in",
    ]);
  });
});
