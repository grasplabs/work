// @vitest-environment happy-dom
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
import { act, useState } from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { ChatBar } from "../chat/chat-bar.tsx";
import { FloatingSidebarTrigger } from "./app-frame.tsx";
import {
  HeaderPresenceProvider,
  useOwnSidebarTrigger,
} from "./header-presence.tsx";
import { PageCrumbs } from "./page-crumbs.tsx";
import { PagePanel, PageWithPanel } from "./page-panel.tsx";
import { SiteHeader } from "./site-header.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const renderRoute = async (
  body: ReactNode,
  {
    entry = "/",
    sidebarOpen = true,
    force = false,
    covered = false,
  }: {
    entry?: string;
    sidebarOpen?: boolean;
    force?: boolean;
    covered?: boolean;
  } = {}
) => {
  const Shell = () => (
    <I18nProvider i18n={i18n}>
      <HeaderPresenceProvider>
        <SidebarProvider defaultOpen={sidebarOpen}>
          <FloatingSidebarTrigger covered={covered} force={force} />
          {body}
          <Outlet />
        </SidebarProvider>
      </HeaderPresenceProvider>
    </I18nProvider>
  );
  const rootRoute = createRootRoute({ component: Shell });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => null,
  });
  const agentsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/agents",
    component: Outlet,
  });
  const agentChildRoute = createRoute({
    getParentRoute: () => agentsRoute,
    path: "/$agent",
    component: () => <p>Agent detail</p>,
  });
  const appsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/apps",
    component: Outlet,
  });
  const appRoute = createRoute({
    getParentRoute: () => appsRoute,
    path: "/$app",
    component: Outlet,
  });
  const appSettingsRoute = createRoute({
    getParentRoute: () => appRoute,
    path: "/settings",
    component: () => <p>App settings</p>,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      indexRoute,
      agentsRoute.addChildren([agentChildRoute]),
      appsRoute.addChildren([appRoute.addChildren([appSettingsRoute])]),
    ]),
    history: createMemoryHistory({ initialEntries: [entry] }),
  });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(<RouterProvider router={router} />);
    await router.load();
  });
  await act(async () => {
    await Promise.resolve();
  });
};

/** A ResizeObserver that is never told: the card keeps the width it was drawn at. */
class Unwatched {
  watching = false;
  observe() {
    this.watching = true;
  }
  disconnect() {
    this.watching = false;
  }
}

/** A workflow's page: its own bar, and its runs open in the card in its place. */
const WorkflowWithRuns = () => {
  const [runs, setRuns] = useState(true);
  return (
    <PageWithPanel>
      <SiteHeader back={{ label: "Apps", to: "/apps" }} title="Invoices" />
      <PagePanel byRequest label="Runs" onOpenChange={setRuns} open={runs}>
        <aside aria-label="Runs">Recent runs</aside>
      </PagePanel>
    </PageWithPanel>
  );
};

/** The sidebar buttons a person can reach: not on a page out of reach. */
const reachedTriggers = () =>
  [
    ...document.querySelectorAll<HTMLButtonElement>(
      '[data-slot="sidebar-trigger"]'
    ),
  ].filter((each) => each.closest("[inert]") === null);

const OwnTriggerRegistrant = () => {
  useOwnSidebarTrigger();
  return null;
};

const ToggleableHeader = () => {
  const [withBar, setWithBar] = useState(true);
  const [withExtraRegistrant, setWithExtraRegistrant] = useState(true);
  return (
    <>
      <button
        data-testid="toggle-bar"
        onClick={() => {
          setWithBar((value) => !value);
        }}
        type="button"
      >
        Toggle bar
      </button>
      <button
        data-testid="toggle-extra"
        onClick={() => {
          setWithExtraRegistrant((value) => !value);
        }}
        type="button"
      >
        Toggle extra
      </button>
      {withBar ? (
        <SiteHeader back={{ label: "Apps", to: "/apps" }} title="Invoices" />
      ) : null}
      {withExtraRegistrant ? <OwnTriggerRegistrant /> : null}
    </>
  );
};

describe("FloatingSidebarTrigger, HeaderPresenceProvider, and PageCrumbs", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("floats the sidebar's button over a page's panel that takes the card with the page's bar, and hands it back to the bar as the panel closes", async () => {
    // A chat docked beside a workflow on a laptop's window, the sidebar folded.
    vi.stubGlobal("ResizeObserver", Unwatched);
    vi.stubGlobal("innerWidth", 1440);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      DOMRect.fromRect({ width: 766, height: 800 })
    );
    await renderRoute(<WorkflowWithRuns />, { sidebarOpen: false });
    const inCard = reachedTriggers();
    const floating = {
      count: inCard.length,
      bar: inCard[0]?.closest('[data-slot="app-shell-header"]') !== null,
    };
    await act(async () => {
      inCard[0]?.click();
      await Promise.resolve();
    });
    const opened = inCard[0]?.getAttribute("aria-expanded");
    await act(async () => {
      document
        .querySelector<HTMLButtonElement>(
          '[data-slot="app-shell-page-in-card"] button[aria-label="Close"]'
        )
        ?.click();
      await Promise.resolve();
    });
    const all = [...document.querySelectorAll('[data-slot="sidebar-trigger"]')];
    expect({
      floating,
      opened,
      closed: {
        count: all.length,
        bar: all[0]?.closest('[data-slot="app-shell-header"]') !== null,
      },
    }).toStrictEqual({
      floating: { count: 1, bar: false },
      opened: "true",
      closed: { count: 1, bar: true },
    });
  });

  it("stands the sidebar toggle on a chat's own bar, in reach only while the sidebar is away", async () => {
    const bar = <ChatBar menu={undefined}>Late invoices</ChatBar>;
    await renderRoute(bar, { sidebarOpen: false });
    const folded = reachedTriggers();

    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    await renderRoute(bar, { sidebarOpen: true });

    expect(
      folded.map((each) => each.closest("header")?.textContent)
    ).toStrictEqual(["Late invoices"]);
    expect(reachedTriggers()).toHaveLength(0);
  });

  it("hands the sidebar toggle to the page when folded or over a phone chat", async () => {
    await renderRoute(<div>Calm page</div>, { sidebarOpen: false });
    expect(
      document.querySelectorAll('[data-slot="sidebar-trigger"]')
    ).toHaveLength(1);

    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    await renderRoute(<div>Expanded calm page</div>, { sidebarOpen: true });
    expect(
      document
        .querySelector('[data-slot="sidebar-trigger"]')
        ?.closest("[inert]")
    ).toBeTruthy();

    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    await renderRoute(<div>Phone covered sheet trigger</div>, {
      sidebarOpen: true,
      force: true,
    });
    expect(
      document.querySelectorAll('[data-slot="sidebar-trigger"]')
    ).toHaveLength(1);

    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    await renderRoute(<div>Covered full-screen desktop chat</div>, {
      sidebarOpen: false,
      covered: true,
      force: false,
    });
    expect(
      document.querySelectorAll('[data-slot="sidebar-trigger"]')
    ).toHaveLength(0);
  });

  it("suppresses FloatingSidebarTrigger while any own-trigger registrant or SiteHeader is mounted", async () => {
    await renderRoute(<ToggleableHeader />, { sidebarOpen: false });
    expect(
      document.querySelectorAll('[data-slot="sidebar-trigger"]')
    ).toHaveLength(1);
    expect(
      document.querySelector(
        '[data-slot="app-shell-header"] [data-slot="sidebar-trigger"]'
      )
    ).not.toBeNull();

    // Unmounting SiteHeader while the second registrant stays keeps the floating trigger suppressed.
    await act(async () => {
      document
        .querySelector<HTMLButtonElement>('[data-testid="toggle-bar"]')
        ?.click();
      await Promise.resolve();
    });
    expect(
      document.querySelectorAll('[data-slot="sidebar-trigger"]')
    ).toHaveLength(0);

    // Unmounting the remaining registrant restores FloatingSidebarTrigger.
    await act(async () => {
      document
        .querySelector<HTMLButtonElement>('[data-testid="toggle-extra"]')
        ?.click();
      await Promise.resolve();
    });
    expect(
      document.querySelectorAll('[data-slot="sidebar-trigger"]')
    ).toHaveLength(1);
    expect(document.querySelector('[data-slot="app-shell-header"]')).toBeNull();
  });

  it("marks no parent link with aria-current on a single-parent child route", async () => {
    await renderRoute(
      <PageCrumbs
        crumbs={[
          { label: "Agents", to: "/agents" },
          { label: "Operations folder" },
        ]}
      />,
      { entry: "/agents/helper" }
    );
    const agentLink = document.querySelector('a[href="/agents"]');
    expect({
      text: agentLink?.textContent,
      ariaCurrent: agentLink?.getAttribute("aria-current"),
      anyCurrent: document.querySelector('[aria-current="page"]') !== null,
      folderShown: document.body.textContent.includes("Operations folder"),
      mobileBack: [
        ...document.querySelectorAll('[data-mobile-back="true"]'),
      ].map((item) => item.textContent),
    }).toStrictEqual({
      text: "Agents",
      ariaCurrent: null,
      anyCurrent: false,
      folderShown: true,
      mobileBack: ["Agents"],
    });
  });

  it("picks the direct parent for mobile back on multi-level trails without aria-current", async () => {
    await renderRoute(
      <PageCrumbs
        crumbs={[
          { label: "Apps", to: "/apps" },
          { label: "PRs Shipped", to: "/apps/$app", params: { app: "app-1" } },
        ]}
      />,
      { entry: "/apps/app-1/settings" }
    );
    const parentLinks = [...document.querySelectorAll("a")].map((link) => ({
      text: link.textContent,
      href: link.getAttribute("href"),
      ariaCurrent: link.getAttribute("aria-current"),
    }));
    const appBackItems = [
      ...document.querySelectorAll('[data-mobile-back="true"]'),
    ].map((item) => item.textContent);
    expect({ parentLinks, appBackItems }).toStrictEqual({
      parentLinks: [
        { text: "Apps", href: "/apps", ariaCurrent: null },
        { text: "PRs Shipped", href: "/apps/app-1", ariaCurrent: null },
      ],
      appBackItems: ["PRs Shipped"],
    });
  });
});
