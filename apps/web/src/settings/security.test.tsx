// @vitest-environment happy-dom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it } from "vite-plus/test";

import { Route } from "../routes/_shell.settings.security.tsx";

// Settings › Security through its route, against core faked: a member
// links their chat accounts there; Grasp's staff, whom core refuses a
// chat account, see their devices without the Chat apps card, and the
// page asks core for no accounts of theirs.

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

/** The page for a member, or one of Grasp's staff (`staff`): the reads core was asked for. */
const shown = async ({ staff }: { staff: boolean }): Promise<string[]> => {
  const asked: string[] = [];
  const session = {
    sessions: {
      list: async () => {
        asked.push("sessions");
        return await Promise.resolve([]);
      },
    },
    channelAccounts: {
      list: async () => {
        asked.push("chat accounts");
        return await Promise.resolve([]);
      },
    },
  };
  const core = {
    withSession: async <T,>(
      action: (given: typeof session) => Promise<T>
    ): Promise<T> => await action(session),
  };
  const top = createRootRoute();
  // The shell's part: who is signed in, in the page's context.
  const shell = createRoute({
    getParentRoute: () => top,
    id: "_shell",
    beforeLoad: () => ({ identity: { userId: "me", staff } }),
  });
  const pageAt = {
    id: "/settings/security",
    path: "/settings/security",
    getParentRoute: () => shell,
  };
  // SAFETY: a place in the tree, as routeTree.gen.ts gives each route.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const page = Route.update(pageAt as Parameters<typeof Route.update>[0]);
  const router = createRouter({
    routeTree: top.addChildren([shell.addChildren([page])]),
    history: createMemoryHistory({ initialEntries: ["/settings/security"] }),
    context: { core },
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
  return asked;
};

/** The page's group titles, in order. */
const titles = (): string[] =>
  [...document.querySelectorAll("section")].flatMap((section) => {
    const title = document.querySelector(
      `[id="${section.getAttribute("aria-labelledby") ?? ""}"]`
    )?.textContent;
    return title === undefined || title === null ? [] : [title];
  });

/** Takes the page away. */
const unmounted = (): void => {
  act(() => {
    root?.unmount();
  });
  root = undefined;
  document.body.replaceChildren();
};

describe("Settings › Security", () => {
  // The page's own file loads once, before the first test's clock starts.
  beforeAll(async () => {
    await shown({ staff: false });
    unmounted();
  }, 60_000);

  afterEach(unmounted);

  it("offers a member their chat apps, and shows Grasp's staff their devices alone", async () => {
    const seen = async (staff: boolean) => {
      const asked = await shown({ staff });
      const view = { asked: asked.toSorted(), titles: titles() };
      unmounted();
      return view;
    };

    expect({
      member: await seen(false),
      staff: await seen(true),
    }).toStrictEqual({
      member: {
        asked: ["chat accounts", "sessions"],
        titles: ["Chat apps", "Devices"],
      },
      staff: { asked: ["sessions"], titles: ["Devices"] },
    });
  });
});
