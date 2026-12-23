// @vitest-environment happy-dom
import type { Identity } from "@grasp-os/shared/rpc";
import { SidebarProvider } from "@grasp-os/ui/components/sidebar";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import type { AnyRoute } from "@tanstack/react-router";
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

import { Route as settingsRoute } from "../routes/_shell.settings.tsx";
import { untilShown } from "../test-dom.ts";

// Settings' header names the section shown (current-page.ts): it
// changes in the same frame as the section beneath it, its skeleton
// included, never ahead of it; and leaving Settings for a page that reads
// first leaves it as it is until that page's skeleton replaces Settings.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// The layout's own code, which its route's component brings in a file of its
// own (the router plugin's code splitting): fetched while this file loads,
// before any hook or test runs, so none of the time one is given goes to it,
// however busy the machine is.
await settingsRoute.options.component?.preload?.();

let root: Root | undefined;

const admin: Identity = {
  userId: "me",
  email: "me@acme.test",
  name: "Me",
  role: "admin",
  teams: [],
  staff: false,
  expiresAt: "2099-01-01T00:00:00.000Z",
};

/** Whether `selector` matches in the document now. */
const shownNow = (selector: string): boolean =>
  document.querySelector(selector) !== null;

/**
 * The page's visible heading, as read;
 * none when no heading shows (React hides a page left while the next
 * one's skeleton shows: `display: none`).
 */
const named = (): { header: string } | null => {
  const heading = [...document.querySelectorAll("h1")].find(
    (each) => each.closest('[style*="display: none"]') === null
  );
  if (heading === undefined) {
    return null;
  }
  return {
    header: heading.textContent ?? "",
  };
};

/** A page that reads before it shows until `gate` opens, with its skeleton. */
const slow = (
  parent: AnyRoute,
  path: string,
  name: string,
  gate: Promise<boolean>
) =>
  createRoute({
    getParentRoute: () => parent,
    path,
    loader: async () => await gate,
    pendingComponent: () => <p data-skeleton={name}>Loading</p>,
    component: () => <p data-page={name}>{name}</p>,
  });

/**
 * Settings, on `start`, beside the app's pages: Profile, AI and spend and
 * Security, sections that show at once; Teams and Apps, which read before they show
 * until their gate opens, each with its skeleton (`data-skeleton`);
 * Workspace, whose read fails; Billing, which leads on to Profile.
 */
const settingsOn = async (start: string) => {
  const gates = {
    teams: Promise.withResolvers<boolean>(),
    apps: Promise.withResolvers<boolean>(),
  };
  const top = createRootRoute({
    component: () => (
      <SidebarProvider>
        <Outlet />
      </SidebarProvider>
    ),
  });
  // The shell's part: an admin signed in, in the page's context.
  const shell = createRoute({
    getParentRoute: () => top,
    id: "_shell",
    beforeLoad: () => ({ identity: admin }),
  });
  const settingsAt = { path: "settings", getParentRoute: () => shell };
  // SAFETY: a place in the tree, as routeTree.gen.ts gives each route.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const placed = settingsAt as Parameters<typeof settingsRoute.update>[0];
  const settings = settingsRoute.update(placed);
  const router = createRouter({
    routeTree: top.addChildren([
      shell.addChildren([
        settings.addChildren([
          createRoute({
            getParentRoute: () => settings,
            path: "profile",
            component: () => <p data-page="Profile">Profile</p>,
          }),
          createRoute({
            getParentRoute: () => settings,
            path: "ai-providers",
            component: () => <p data-page="AI and spend">AI and spend</p>,
          }),
          slow(settings, "teams", "Teams", gates.teams.promise),
          createRoute({
            getParentRoute: () => settings,
            path: "security",
            component: () => <p data-page="Security">Security</p>,
          }),
          createRoute({
            getParentRoute: () => settings,
            path: "workspace",
            loader: () => {
              throw new Error("The workspace couldn't be read");
            },
            errorComponent: () => <p data-failed="Workspace">Not loaded</p>,
            component: () => <p data-page="Workspace">Workspace</p>,
          }),
          createRoute({
            getParentRoute: () => settings,
            path: "billing",
            beforeLoad: () => {
              // oxlint-disable-next-line typescript/only-throw-error -- the router redirects on a thrown redirect
              throw redirect({ to: "/settings/profile" });
            },
          }),
        ]),
        slow(shell, "apps", "Apps", gates.apps.promise),
      ]),
    ]),
    history: createMemoryHistory({ initialEntries: [start] }),
    context: { core: {} },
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

describe("Settings' header", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("names the organization's AI page AI and spend, not after one of its AI sources", async () => {
    await settingsOn("/settings/ai-providers");
    await untilShown('[data-page="AI and spend"]');

    expect(named()).toStrictEqual({ header: "AI and spend" });
  });

  it("names a section that reads first exactly when its skeleton shows, not before", async () => {
    const { gates, go } = await settingsOn("/settings/profile");
    const opened = go("/settings/teams");
    // Asked for, but Profile still shows: its header with it.
    const asked = {
      named: named(),
      profile: shownNow('[data-page="Profile"]'),
    };
    await untilShown('[data-skeleton="Teams"]');
    const skeleton = named();
    gates.teams.resolve(true);
    await act(async () => {
      await opened;
    });

    expect({ asked, skeleton, shown: named() }).toStrictEqual({
      asked: {
        named: { header: "Profile" },
        profile: true,
      },
      skeleton: { header: "Teams" },
      shown: { header: "Teams" },
    });
  });

  it("stays while Settings shows, leaving it for a page that reads first, until that page's skeleton shows", async () => {
    const { gates, go } = await settingsOn("/settings/profile");
    const left = go("/apps");
    const asked = {
      named: named(),
      profile: shownNow('[data-page="Profile"]'),
    };
    await untilShown('[data-skeleton="Apps"]');
    const skeleton = named();
    gates.apps.resolve(true);
    await act(async () => {
      await left;
    });

    expect({ asked, skeleton }).toStrictEqual({
      asked: {
        named: { header: "Profile" },
        profile: true,
      },
      skeleton: null,
    });
  });

  it("names the section it ends on: after a link that leads on, a section that failed, and two asked for in a row", async () => {
    const { gates, go } = await settingsOn("/settings/security");
    await go("/settings/billing");
    await untilShown('[data-page="Profile"]');
    const ledOn = named();
    await go("/settings/workspace");
    await untilShown('[data-failed="Workspace"]');
    const failed = named();
    // Teams, then Security before Teams came.
    const first = go("/settings/teams");
    await act(async () => {
      await go("/settings/security");
    });
    gates.teams.resolve(true);
    await act(async () => {
      await first;
    });
    await untilShown('[data-page="Security"]');

    expect({ ledOn, failed, twoInARow: named() }).toStrictEqual({
      ledOn: { header: "Profile" },
      failed: { header: "Workspace" },
      twoInARow: { header: "Security" },
    });
  });
});
