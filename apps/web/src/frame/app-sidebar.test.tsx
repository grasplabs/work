// @vitest-environment happy-dom
import type { ChatListUpdate, ChatSummary } from "@grasp-os/shared/chat";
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
  redirect,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { CoreConnection } from "../core-connection.ts";
import { coreStandIn } from "../test-core.ts";
import { untilShown } from "../test-dom.ts";
import { AppSidebar } from "./app-sidebar.tsx";

// The sidebar's rows mark the page being opened, from the click on
// (current-page.ts), as the router's own links tell a screen reader: a
// page that reads before it shows is marked while its skeleton stands,
// and the page left, a chat's row too, no longer is.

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

const boardWeek: ChatSummary = {
  id: "chat-board",
  title: "This week for the board",
  createdAt: "2026-12-01T09:00:00.000Z",
  lastAt: "2026-12-01T09:00:00.000Z",
  running: false,
  unread: false,
  make: null,
  archived: false,
};

/**
 * Core signing `identity` in, listing one recent chat, and answering
 * none of the sidebar's other reads: each says nothing, as while core
 * can't be read.
 */
const coreListing = (): CoreConnection => {
  const chats = {
    watchList: async (onUpdate: (update: ChatListUpdate) => void) => {
      onUpdate({
        kind: "first",
        chats: [boardWeek],
        archived: 0,
        searchComplete: true,
      });
      return await Promise.resolve({
        release: async () => {
          await Promise.resolve();
        },
        endedBy: async () => await Promise.resolve(null),
        [Symbol.dispose]: () => {
          // Nothing to let go of.
        },
      });
    },
  };
  return new CoreConnection({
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
                get: (_, part) => {
                  if (part === "whoami") {
                    return async () => await Promise.resolve(identity);
                  }
                  if (part === "chats") {
                    return chats;
                  }
                  return new Proxy(
                    {},
                    {
                      get: () => async () => {
                        await Promise.resolve();
                        throw new Error("Not in this test");
                      },
                    }
                  );
                },
              }
            )
          ),
      }).api,
    watchPage: () => {
      // The page never comes back to the tab here.
    },
  });
};

/** The rows `selector` finds, by their words, each once. */
const named = (selector: string) => [
  ...new Set(
    [...document.querySelectorAll(selector)].map((row) =>
      row.textContent.trim()
    )
  ),
];

/** The rows the sidebar marks as the page, by each of the two marks. */
const marked = () => ({
  active: named('[data-active="true"]'),
  current: named('[aria-current="page"]'),
});

/**
 * The sidebar beside the app's pages, on `start`: a chat, and pages that
 * read before they show until their gate opens (Apps, Workflows), each
 * with its skeleton (`data-skeleton`); Agents, a link that leads on to
 * Workflows; Connectors, whose read fails.
 */
const sidebarOn = async (start: string) => {
  const gates = {
    apps: Promise.withResolvers<boolean>(),
    workflows: Promise.withResolvers<boolean>(),
  };
  const core = coreListing();
  const top = createRootRoute({
    component: () => (
      <SidebarProvider>
        <AppSidebar core={core} identity={identity} />
        <Outlet />
      </SidebarProvider>
    ),
  });
  const page = (path: string, name: string) =>
    createRoute({
      getParentRoute: () => top,
      path,
      component: () => <p>{name}</p>,
    });
  const slow = (path: string, name: string, gate: Promise<boolean>) =>
    createRoute({
      getParentRoute: () => top,
      path,
      loader: async () => await gate,
      pendingComponent: () => <p data-skeleton={name}>Loading</p>,
      component: () => <p>{name}</p>,
    });
  const router = createRouter({
    routeTree: top.addChildren([
      page("/", "Chat"),
      page("/chats/$chatId", "A chat"),
      slow("/apps", "Apps", gates.apps.promise),
      slow("/workflows", "Workflows", gates.workflows.promise),
      createRoute({
        getParentRoute: () => top,
        path: "/agents",
        beforeLoad: () => {
          // oxlint-disable-next-line typescript/only-throw-error -- the router redirects on a thrown redirect
          throw redirect({ to: "/workflows" });
        },
      }),
      createRoute({
        getParentRoute: () => top,
        path: "/connectors",
        loader: () => {
          throw new Error("Connectors couldn't be read");
        },
        errorComponent: () => <p data-failed="connectors">Not loaded</p>,
        component: () => <p>Connectors</p>,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: [start] }),
    context: { core },
    // A page's skeleton as soon as a task has passed, never in between.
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
  // The recent chats, once core listed them.
  await untilShown(`a[href="/chats/${boardWeek.id}"]`);
  /** Goes to `to`: what ends once its page shows. */
  const go = async (to: string): Promise<void> => {
    let went: Promise<void> = Promise.resolve();
    act(() => {
      went = router.navigate({ to });
    });
    await went;
  };
  return { gates, go };
};

describe("the sidebar's rows", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("mark the page being opened, from a chat to Apps: Apps alone while its skeleton stands and once it shows", async () => {
    const { gates, go } = await sidebarOn(`/chats/${boardWeek.id}`);
    const before = marked();
    const opened = go("/apps");
    await untilShown('[data-skeleton="Apps"]');
    const loading = marked();
    gates.apps.resolve(true);
    await act(async () => {
      await opened;
    });

    expect({ before, loading, shown: marked() }).toStrictEqual({
      before: {
        active: [boardWeek.title],
        current: [boardWeek.title],
      },
      loading: { active: ["Apps"], current: ["Apps"] },
      shown: { active: ["Apps"], current: ["Apps"] },
    });
  });

  it("mark the last page asked for, after two in a row, a link that leads on, and a page that failed", async () => {
    const { gates, go } = await sidebarOn("/");
    // Apps, then Workflows before Apps came: Workflows alone.
    const toApps = go("/apps");
    const toWorkflows = go("/workflows");
    await untilShown('[data-skeleton="Workflows"]');
    const second = marked();
    gates.apps.resolve(true);
    gates.workflows.resolve(true);
    await act(async () => {
      await Promise.all([toApps, toWorkflows]);
    });
    const afterTwo = marked();
    // Agents leads on to Workflows; Connectors can't be read.
    await act(async () => {
      await go("/agents");
    });
    const ledOn = marked();
    await act(async () => {
      await go("/connectors");
    });
    await untilShown('[data-failed="connectors"]');

    expect({ second, afterTwo, ledOn, failed: marked() }).toStrictEqual({
      second: { active: ["Workflows"], current: ["Workflows"] },
      afterTwo: { active: ["Workflows"], current: ["Workflows"] },
      ledOn: { active: ["Workflows"], current: ["Workflows"] },
      failed: { active: ["Connectors"], current: ["Connectors"] },
    });
  });
});
