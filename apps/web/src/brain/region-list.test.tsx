// @vitest-environment happy-dom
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
import { afterEach, describe, expect, it } from "vite-plus/test";

import { atlasOf } from "./brain-atlas.ts";
import { countRows } from "./brain-counts.ts";
import type { Place } from "./brain-counts.ts";
import { buildBrain } from "./brain.ts";
import { RegionList } from "./region-list.tsx";
import { testWorkspace } from "./test-workspace.ts";

// The list beside the brain, as a person uses it without a pointer: each
// region a link in the page's order, and following one goes into it.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const ws = testWorkspace();
const rows = countRows(atlasOf(ws, buildBrain(ws)));

/** The brain's page with its list, at `/brain`; and the list of tools. What each row lights is kept in `lit`. */
const shown = async (lit: (Place | undefined)[]) => {
  const rootRoute = createRootRoute({ component: Outlet });
  const brain = createRoute({
    getParentRoute: () => rootRoute,
    path: "/brain",
    validateSearch: (search: Record<string, unknown>) =>
      typeof search.region === "string" ? { region: search.region } : {},
    component: () => (
      <RegionList
        lit={undefined}
        onLight={(place) => {
          lit.push(place);
        }}
        rows={rows}
        title="Test company"
      />
    ),
  });
  const section = createRoute({
    getParentRoute: () => rootRoute,
    path: "/brain/sections/$sectionId",
    component: () => null,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([brain, section]),
    history: createMemoryHistory({ initialEntries: ["/brain"] }),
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

/** The way into each row, in the order the keys reach them: links, none taken out of the order. */
const rowLinks = (): HTMLAnchorElement[] =>
  [
    ...document.querySelectorAll<HTMLAnchorElement>("a[data-row-target]"),
  ].filter((link) => link.tabIndex >= 0);

const click = async (link: HTMLAnchorElement | undefined) => {
  await act(async () => {
    link?.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 })
    );
    await Promise.resolve();
  });
};

describe("the list beside the brain", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("reaches every region and the tools by the keys, in order, each named for a screen reader", async () => {
    await shown([]);
    const links = rowLinks();
    expect({
      names: links.map((link) => link.textContent),
      to: links.map((link) => link.getAttribute("href")),
      table: document.querySelector("table")?.getAttribute("aria-label"),
      heads: [...document.querySelectorAll("thead th")]
        .map((head) => head.textContent)
        .slice(1),
    }).toStrictEqual({
      names: rows.map((row) => row.name),
      to: [
        "/brain?region=frontal",
        "/brain?region=parietal",
        "/brain?region=occipital",
        "/brain?region=cerebellum",
        "/brain?region=stem",
        "/brain/sections/tools",
      ],
      table: "The brain's regions, counted",
      heads: ["Known", "Still waiting", "Still open"],
    });
  });

  it("goes into the region a row names when it is chosen, and lights that region while the row has the keys' focus", async () => {
    const lit: (Place | undefined)[] = [];
    const router = await shown(lit);
    const back = rowLinks().find((link) => link.textContent === "Back office");
    act(() => {
      back?.focus();
      back?.blur();
    });
    await click(back);
    expect({
      lit,
      at: router.state.location.pathname,
      region: router.state.location.search.region,
    }).toStrictEqual({
      lit: ["occipital", undefined],
      at: "/brain",
      region: "occipital",
    });
  });
});
