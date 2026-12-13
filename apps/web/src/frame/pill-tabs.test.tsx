// @vitest-environment happy-dom
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, useState } from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { PillTabs, PillTabsLink, PillTabsNav } from "./pill-tabs.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const mount = async (element: ReactNode): Promise<void> => {
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(element);
    await Promise.resolve();
  });
};

const PanelFocusDemo = () => {
  const [tab, setTab] = useState<"interactive" | "empty">("interactive");
  return (
    <PillTabs
      label="Sections"
      onChange={setTab}
      tabs={[
        { value: "interactive", label: "Interactive" },
        { value: "empty", label: "Empty" },
      ]}
      value={tab}
    >
      {tab === "interactive" ? (
        <button type="button">Action inside panel</button>
      ) : (
        <p>Nothing interactive here.</p>
      )}
    </PillTabs>
  );
};

describe("PillTabs and PillTabsNav", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.innerHTML = "";
  });

  it("makes the tabpanel a tab stop only when it has no focusable content", async () => {
    await mount(<PanelFocusDemo />);
    const panel = document.querySelector<HTMLElement>('[role="tabpanel"]');
    const withFocusable = panel?.getAttribute("tabindex");

    const emptyTab = [
      ...document.querySelectorAll<HTMLElement>('[role="tab"]'),
    ].find((each) => each.textContent?.includes("Empty"));
    await act(async () => {
      emptyTab?.click();
      await Promise.resolve();
    });
    const withoutFocusable = panel?.getAttribute("tabindex");

    expect({ withFocusable, withoutFocusable }).toStrictEqual({
      withFocusable: null,
      withoutFocusable: "0",
    });
  });

  it("ignores modified and already-handled arrow keys, while plain arrows switch tabs and preserve long accessible names", async () => {
    const longName =
      "quarterly_financial_reconciliation_ledger_entries_archive";
    const Demo = () => {
      const [tab, setTab] = useState<"first" | "long">("first");
      return (
        <PillTabs
          label="Tables"
          onChange={setTab}
          tabs={[
            { value: "first", label: "First", count: 3 },
            { value: "long", label: longName, count: 1420 },
          ]}
          value={tab}
        >
          <p>{tab}</p>
        </PillTabs>
      );
    };

    await mount(<Demo />);
    const tabs = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
    ];
    const [first, second] = tabs;
    first?.focus();

    await act(async () => {
      for (const init of [
        { key: "ArrowRight", altKey: true },
        { key: "ArrowRight", ctrlKey: true },
        { key: "ArrowRight", metaKey: true },
        { key: "ArrowRight", shiftKey: true },
      ]) {
        first?.dispatchEvent(
          new KeyboardEvent("keydown", {
            ...init,
            bubbles: true,
            cancelable: true,
          })
        );
      }
      await Promise.resolve();
    });
    const afterModified = first?.getAttribute("aria-selected");

    // Pre-handled event on a descendant does not move tabs.
    const prevented = new KeyboardEvent("keydown", {
      key: "ArrowRight",
      bubbles: true,
      cancelable: true,
    });
    prevented.preventDefault();
    await act(async () => {
      first?.dispatchEvent(prevented);
      await Promise.resolve();
    });
    const afterPrevented = first?.getAttribute("aria-selected");

    // Plain ArrowRight switches tabs and moves focus.
    await act(async () => {
      first?.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowRight",
          bubbles: true,
          cancelable: true,
        })
      );
      await Promise.resolve();
    });

    expect({
      afterModified,
      afterPrevented,
      selectedAfterPlainArrow: second?.getAttribute("aria-selected"),
      focusedAfterPlainArrow: document.activeElement === second,
      fullAccessibleText: second?.textContent,
    }).toStrictEqual({
      afterModified: "true",
      afterPrevented: "true",
      selectedAfterPlainArrow: "true",
      focusedAfterPlainArrow: true,
      fullAccessibleText: `${longName}1,420`,
    });
  });

  it("moves link focus on plain arrows in PillTabsNav and leaves Alt+Arrow alone", async () => {
    const rootRoute = createRootRoute({
      component: () => (
        <PillTabsNav label="Settings sections">
          <PillTabsLink current to="/apps">
            General
          </PillTabsLink>
          <PillTabsLink to="/agents">Sharing</PillTabsLink>
        </PillTabsNav>
      ),
    });
    const appsRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/apps",
      component: () => null,
    });
    const agentsRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/agents",
      component: () => null,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([appsRoute, agentsRoute]),
      history: createMemoryHistory({ initialEntries: ["/apps"] }),
    });
    await mount(<RouterProvider router={router} />);
    await act(async () => {
      await router.load();
    });

    const links = [
      ...document.querySelectorAll<HTMLAnchorElement>(
        'nav[aria-label="Settings sections"] a'
      ),
    ];
    const [general, sharing] = links;
    general?.focus();

    await act(async () => {
      general?.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowRight",
          altKey: true,
          bubbles: true,
          cancelable: true,
        })
      );
      await Promise.resolve();
    });
    const afterAltArrow = document.activeElement === general;

    await act(async () => {
      general?.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowRight",
          bubbles: true,
          cancelable: true,
        })
      );
      await Promise.resolve();
    });

    expect({
      afterAltArrow,
      afterPlainArrow: document.activeElement === sharing,
      currentLink: general?.getAttribute("aria-current"),
      otherLink: sharing?.getAttribute("aria-current"),
    }).toStrictEqual({
      afterAltArrow: true,
      afterPlainArrow: true,
      currentLink: "page",
      otherLink: null,
    });
  });
});
