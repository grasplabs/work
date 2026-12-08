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
import { act, Suspense } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { loadedAhead } from "./loaded-ahead.tsx";
import { keepNoFailedPreload, navigation, readAheadFor } from "./navigation.ts";
import { RouteError } from "./route-error.tsx";
import { untilShown } from "./test-dom.ts";

// A page whose code is a file of its own, loaded ahead by its route's
// loader as the App's workspace is (apps/app-workspace-load.ts), under the
// app's router settings (app-routes.tsx): links read ahead as they are
// pointed at, no failed read ahead kept, a page's error with Try again.
// Its code failing to come as the link is pointed at is never kept for
// the click, which loads it again; failing as the page opens, the page
// says it didn't load, and Try again loads it.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** Lets every pending promise and render settle. */
const settled = async (): Promise<void> => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, 0);
    await promise;
  });
};

/** Stops noting what the page is drawn in, as the test ends. */
let onTaken: (() => void) | undefined;

/** The page the code draws, once it came. */
const Page = () => <h1 data-page="">The page</h1>;

/** The page's loading view, as a page under the shell has its own. */
const Loading = () => <p data-loading="">Loading</p>;

/**
 * A start page with a link to the page, its code failing to come
 * `failing` times before it does: how often it was asked for, and when
 * it first failed.
 */
const shown = async (failing: number) => {
  const code = { failing, asked: 0, failed: Promise.withResolvers<boolean>() };
  const { Component, ahead } = loadedAhead(async () => {
    code.asked += 1;
    await Promise.resolve();
    if (code.failing > 0) {
      code.failing -= 1;
      code.failed.resolve(true);
      throw new Error("The page's code didn't come.");
    }
    return Page;
  });
  const top = createRootRoute({ component: Outlet });
  const start = createRoute({
    getParentRoute: () => top,
    path: "/",
    component: () => <Link to="/brain">The page</Link>,
  });
  const page = createRoute({
    getParentRoute: () => top,
    // Any of the app's addresses, as links are checked against them.
    path: "/brain",
    loader: async () => {
      await ahead();
    },
    pendingComponent: Loading,
    component: () => (
      <Suspense fallback={<Loading />}>
        <Component />
      </Suspense>
    ),
  });
  const router = createRouter({
    routeTree: top.addChildren([start, page]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
    // As the app's router has them (app-routes.tsx).
    ...navigation(),
    defaultErrorComponent: RouteError,
  });
  readAheadFor(router, { staff: false });
  keepNoFailedPreload(router);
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
  await settled();
  const link = host.querySelector("a");
  if (link === null) {
    throw new TypeError("No link to the page");
  }
  // Each state the page is drawn in from here on: its loading view, or
  // else its heading.
  const drawn: string[] = [];
  const observer = new MutationObserver(() => {
    const state =
      host.querySelector("[data-loading]") === null
        ? (host.querySelector("h1")?.textContent ?? "nothing")
        : "loading";
    if (drawn.at(-1) !== state) {
      drawn.push(state);
    }
  });
  observer.observe(host, { childList: true, subtree: true });
  onTaken = () => {
    observer.disconnect();
  };
  return { code, host, link, drawn };
};

describe(loadedAhead, () => {
  beforeEach(() => {
    // Core, which takes a page's error reports.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => await Promise.resolve(new Response(null)))
    );
  });

  afterEach(() => {
    onTaken?.();
    onTaken = undefined;
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  });

  it("loads the code again on the click after it failed to come as the link was pointed at, and shows the page at once", async () => {
    const { code, link, drawn } = await shown(1);
    act(() => {
      link.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    // The read ahead's code didn't come; what follows of it, settled.
    await act(async () => {
      await code.failed.promise;
    });
    await settled();
    act(() => {
      link.click();
    });
    await untilShown("h1");
    await settled();

    expect({ drawn, asked: code.asked }).toStrictEqual({
      drawn: ["The page"],
      asked: 2,
    });
  });

  it("says the page didn't load when its code failed to come as it opened, and Try again loads it", async () => {
    const { code, host, link, drawn } = await shown(1);
    act(() => {
      link.click();
    });
    await untilShown("h1");
    await settled();
    const tryAgain = [...host.querySelectorAll("button")].find((button) =>
      button.textContent.includes("Try again")
    );
    act(() => {
      tryAgain?.click();
    });
    await untilShown("[data-page]");
    await settled();

    expect({ drawn, asked: code.asked }).toStrictEqual({
      // The page's loading view while Try again reads it again.
      drawn: ["This page didn't load", "loading", "The page"],
      asked: 2,
    });
  });
});
