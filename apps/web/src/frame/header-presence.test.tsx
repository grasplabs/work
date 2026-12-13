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
import { afterEach, describe, expect, it } from "vite-plus/test";

import { FloatingSidebarTrigger } from "./app-frame.tsx";
import {
  HeaderPresenceProvider,
  useOwnSidebarTrigger,
} from "./header-presence.tsx";
import { PageCrumbs } from "./page-crumbs.tsx";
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
      {withBar ? <SiteHeader crumbs={[{ label: "Workflow" }]} /> : null}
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
