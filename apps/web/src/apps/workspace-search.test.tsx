// @vitest-environment happy-dom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { PreviewControls, usePreviewWidth } from "./preview-controls.tsx";
import {
  useWorkspaceSearch,
  validateWorkspaceSearch,
} from "./workspace-search.ts";

// What `/apps/<id>`'s workspace reads from the address (workspace-search.ts),
// and how `/apps/<id>/pages…` keeps the App's own search untouched by
// TanStack Router's parent `validateSearch` and by the workspace's own
// controls (preview width, team view).

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const mounted = async (initial: string, render: () => ReactNode) => {
  const rootRoute = createRootRoute();
  const shell = createRoute({ getParentRoute: () => rootRoute, id: "_shell" });
  const app = createRoute({
    getParentRoute: () => shell,
    path: "apps/$app",
    validateSearch: validateWorkspaceSearch,
    component: () => (
      <>
        {render()}
        <Outlet />
      </>
    ),
  });
  const pages = createRoute({
    getParentRoute: () => app,
    path: "pages/$",
    component: () => null,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      shell.addChildren([app.addChildren([pages])]),
    ]),
    history: createMemoryHistory({ initialEntries: [initial] }),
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

describe("workspace search isolation under /apps/$app/pages", () => {
  afterEach(() => {
    if (root !== undefined) {
      act(() => {
        root?.unmount();
      });
      root = undefined;
    }
    document.body.innerHTML = "";
  });

  it("preserves every App search key under /pages without stripping non-workspace values", async () => {
    let seen: unknown;
    let width: unknown;
    const initial =
      "/apps/desk/pages?view=kanban&section=billing&env=staging&version=v2&width=wide&point=top&chat=123&tab=2";
    const router = await mounted(initial, () => {
      seen = useWorkspaceSearch();
      width = usePreviewWidth();
      return null;
    });

    expect({
      href: router.state.location.href,
      seen,
      width,
    }).toStrictEqual({
      href: initial,
      seen: {},
      width: "desktop",
    });
  });

  it("ignores workspace-shaped keys under /pages and never leaks them from WidthChoice or team links", async () => {
    let seen: unknown;
    let width: unknown;
    const router = await mounted(
      "/apps/desk/pages?view=code&width=phone&tab=2",
      () => {
        seen = useWorkspaceSearch();
        width = usePreviewWidth();
        const held = useWorkspaceSearch();
        return (
          <>
            <PreviewControls
              at="/"
              onPage={() => {}}
              onReload={() => {}}
              opens={undefined}
              pages={["/"]}
              width={usePreviewWidth()}
            />
            <Link
              params={{ app: "desk" }}
              replace
              search={{ view: held.view, width: held.width, env: "live" }}
              to="/apps/$app"
            >
              See what your team sees
            </Link>
          </>
        );
      }
    );

    const teamLink = document.querySelector<HTMLAnchorElement>("a");
    expect({
      href: router.state.location.href,
      seen,
      width,
      teamHref: teamLink?.getAttribute("href"),
    }).toStrictEqual({
      href: "/apps/desk/pages?view=code&width=phone&tab=2",
      seen: {},
      width: "desktop",
      teamHref: "/apps/desk?env=live",
    });

    const widthButton = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Preview width: Desktop"]'
    );
    expect(widthButton).not.toBeNull();
    await act(async () => {
      widthButton?.click();
      await Promise.resolve();
    });
    const tablet = [
      ...document.querySelectorAll('[role="menuitemradio"]'),
    ].find((each) => each.textContent?.includes("Tablet"));
    expect(tablet).toBeInstanceOf(HTMLElement);
    await act(async () => {
      if (tablet instanceof HTMLElement) {
        tablet.click();
      }
      await router.load();
    });

    expect(router.state.location.href).toBe("/apps/desk?width=tablet");
  });

  it("reads valid workspace keys at /apps/$app and ignores invalid values there", async () => {
    let seen: unknown;
    let width: unknown;
    const router = await mounted("/apps/desk?view=code&width=phone", () => {
      seen = useWorkspaceSearch();
      width = usePreviewWidth();
      return null;
    });
    expect({
      seen,
      width,
      href: router.state.location.href,
    }).toStrictEqual({
      seen: {
        view: "code",
        section: undefined,
        chat: undefined,
        env: undefined,
        point: undefined,
        version: undefined,
        width: "phone",
      },
      width: "phone",
      href: "/apps/desk?view=code&width=phone",
    });

    await act(async () => {
      router.history.push("/apps/desk?view=kanban&chat=123");
      await router.load();
    });
    expect({ seen, width }).toStrictEqual({
      seen: {
        view: undefined,
        section: undefined,
        chat: undefined,
        env: undefined,
        point: undefined,
        version: undefined,
        width: undefined,
      },
      width: "desktop",
    });
  });
});
