// @vitest-environment happy-dom
import type { Identity } from "@grasp-os/shared/rpc";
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
import { afterEach, describe, expect, it } from "vite-plus/test";

import { CoreConnection } from "../core-connection.ts";
import { coreStandIn } from "../test-core.ts";
import { AppSidebar } from "./app-sidebar.tsx";

// The sidebar marks the page being shown: a page that reads before it
// shows is marked while its skeleton stands, never the page left.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const identity: Identity = {
  userId: "me",
  email: "me@acme.test",
  name: "Me",
  role: "user",
  teams: [],
  staff: false,
  expiresAt: "2099-01-01T00:00:00.000Z",
};

/**
 * Core signing `identity` in and answering none of the sidebar's own
 * reads: each says nothing, as while core can't be read.
 */
const core = new CoreConnection({
  onSessionEnded: () => {
    // Nobody signs out here.
  },
  connect: () =>
    coreStandIn({
      authenticate: async () =>
        await Promise.resolve(
          new Proxy(
            {},
            {
              get: (_, part) =>
                part === "whoami"
                  ? async () => await Promise.resolve(identity)
                  : new Proxy(
                      {},
                      {
                        get: () => async () => {
                          await Promise.resolve();
                          throw new Error("Not in this test");
                        },
                      }
                    ),
            }
          )
        ),
    }).api,
  watchPage: () => {
    // The page never comes back to the tab here.
  },
});

/** Lets the router's timers run: a pending view shown at 0 ms. */
const nextTask = async (): Promise<void> => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, 0);
    await promise;
  });
};

/** The sidebar's rows marked as the page shown. */
const marked = (): string[] =>
  [...document.querySelectorAll('[data-active="true"]')].map(
    (row) => row.textContent?.trim() ?? ""
  );

describe("the sidebar", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("marks the page being opened while its skeleton stands, not the page left", async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    const top = createRootRoute({
      component: () => (
        <SidebarProvider>
          <AppSidebar core={core} identity={identity} />
          <Outlet />
        </SidebarProvider>
      ),
    });
    const chat = createRoute({
      getParentRoute: () => top,
      path: "/",
      component: () => <p>Chat</p>,
    });
    // A page that reads before it shows, until `resolve`.
    const apps = createRoute({
      getParentRoute: () => top,
      path: "/apps",
      loader: async () => await promise,
      pendingComponent: () => <p aria-busy="true">Apps loading</p>,
      component: () => <p>Apps</p>,
    });
    const router = createRouter({
      routeTree: top.addChildren([chat, apps]),
      history: createMemoryHistory({ initialEntries: ["/"] }),
      context: { core },
      defaultPendingMs: 0,
      defaultPendingMinMs: 0,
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
    const before = marked();
    let opened: Promise<void> = Promise.resolve();
    act(() => {
      opened = router.navigate({ to: "/apps" });
    });
    await nextTask();
    const loading = {
      marked: marked(),
      skeleton: document.querySelector('[aria-busy="true"]') !== null,
    };
    resolve(true);
    await act(async () => {
      await opened;
    });

    expect({ before, loading, shown: marked() }).toStrictEqual({
      before: ["Chat"],
      loading: { marked: ["Apps"], skeleton: true },
      shown: ["Apps"],
    });
  });
});
