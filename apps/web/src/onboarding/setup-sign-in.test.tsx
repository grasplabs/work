// @vitest-environment happy-dom
import { authErrors } from "@grasp-os/shared/errors";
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

import { CoreConnection } from "../core/core-connection.ts";
import { Route as Setup } from "../routes/setup.tsx";
import { coreStandIn } from "../testing/test-core.ts";

// Opening a step of the setup while signed out: the setup's own check
// (routes/setup.tsx) sends the admin to sign in with the whole address to
// come back to, the step among it, never the setup's first page; a refused
// sign-in's error goes to the sign-in page, not back. Through the setup's
// own check, on the tab's real connection to a stand-in for core that
// finds nobody signed in.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** Lets every pending promise, render and timer at once settle. */
const settled = async (): Promise<void> => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, 0);
    await promise;
  });
};

/** A tab's connection to a stand-in core on which nobody is signed in. */
const signedOut = (): CoreConnection =>
  new CoreConnection({
    onSessionEnded: () => {
      // Nobody was signed in to begin with.
    },
    connect: () =>
      coreStandIn({
        authenticate: async () => {
          await Promise.resolve();
          throw authErrors.create("auth.unauthenticated");
        },
      }).api,
    watchPage: () => {
      // The page never comes back to the tab in these tests.
    },
  });

/** The setup, by its own check of who is signed in, at `address`, and the sign-in page: where the router ends up. */
const shown = async (address: string) => {
  const top = createRootRoute({ component: Outlet });
  const check = Setup.options.beforeLoad;
  const setup = createRoute({
    getParentRoute: () => top,
    path: "/setup",
    // The setup's own check of who is signed in, on the way to a step.
    beforeLoad: async ({ context, location }) => {
      // SAFETY: what the setup's check reads of its options: the tab's
      // connection, and where the person is going.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
      await check?.({ context, location } as never);
    },
    component: () => <p>The setup</p>,
  });
  const signIn = createRoute({
    getParentRoute: () => top,
    path: "/sign-in",
    component: () => <p>Sign in</p>,
  });
  const router = createRouter({
    routeTree: top.addChildren([setup, signIn]),
    history: createMemoryHistory({ initialEntries: [address] }),
    context: { core: signedOut() },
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
  await settled();
  return router;
};

describe("a step of the setup opened while signed out", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("sends the admin to sign in and back to that step, a refused sign-in's error going to the sign-in page and its description nowhere", async () => {
    const router = await shown(
      "/setup?step=leads&error=access_denied&error_description=AADSTS65004%3A+User+declined"
    );
    const search = new URLSearchParams(router.state.location.searchStr);
    expect({
      at: router.state.location.pathname,
      returnTo: search.get("returnTo"),
      error: search.get("error"),
      shows: document.body.textContent,
    }).toStrictEqual({
      at: "/sign-in",
      returnTo: "/setup?step=leads",
      error: "access_denied",
      shows: "Sign in",
    });
  });
});
