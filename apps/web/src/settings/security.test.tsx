import type { OwnSession } from "@grasp-os/shared/sign-in";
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
import { afterEach, describe, expect, it } from "vite-plus/test";

import { Route } from "../routes/_shell.settings.security.tsx";

// Settings › Security through its route, against core faked: a member
// links their chat accounts there; Grasp's staff, whom core refuses a
// chat account, see their devices without the Chat apps card, and the
// page asks core for no accounts of theirs.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// The page's own code, which its route's component brings in a file of its own
// (the router plugin's code splitting): fetched while this file loads, before
// any hook or test runs, so none of the time one is given goes to it, however
// busy the machine is.
await Route.options.component?.preload?.();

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

/**
 * The page for a member, or one of Grasp's staff (`staff`), signed in on
 * `devices`: the reads core was asked for, and the sessions it ended.
 */
const shown = async ({
  staff,
  devices = [],
}: {
  staff: boolean;
  devices?: OwnSession[];
}): Promise<string[]> => {
  const asked: string[] = [];
  let kept = devices;
  const session = {
    sessions: {
      list: async () => {
        asked.push("sessions");
        return await Promise.resolve(kept);
      },
      end: async (id: string) => {
        asked.push(`end ${id}`);
        kept = kept.filter((each) => each.id !== id);
        return await Promise.resolve("ended" as const);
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

/** A browser the person is signed in on; `current` is this one. */
const device = (id: string, browser: string, current: boolean): OwnSession => ({
  id,
  device: { browser, system: "macOS", mobile: false },
  signedInAt: "2026-11-30T09:00:00.000Z",
  lastActiveAt: "2026-11-30T09:00:00.000Z",
  expiresAt: "2026-12-30T09:00:00.000Z",
  current,
});

/** The Devices card's rows, each as it reads. */
const deviceRows = (): string[] =>
  [...document.querySelectorAll('[data-slot="item"]')].map(
    (row) => row.textContent
  );

/** A button by its words, or its name where it has one. */
const buttonOf = (words: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (each) =>
      each.textContent.trim() === words ||
      (each.getAttribute("aria-label") ?? "").startsWith(words)
  );

describe("Settings › Security", () => {
  afterEach(unmounted);

  const seen = async (staff: boolean) => {
    const asked = await shown({ staff });
    const view = { asked: asked.toSorted(), titles: titles() };
    unmounted();
    return view;
  };

  it("offers a member their chat apps, and shows Grasp's staff their devices alone", async () => {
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

  it("lists the person's devices, this one marked, and signs out another only once they confirm, its row going", async () => {
    const asked = await shown({
      staff: false,
      devices: [
        device("here", "Firefox", true),
        device("there", "Chrome", false),
      ],
    });
    const listed = deviceRows();
    const signOuts = [...document.querySelectorAll("button")].filter((each) =>
      (each.getAttribute("aria-label") ?? "").startsWith("Sign out ")
    ).length;
    await act(async () => {
      buttonOf("Sign out Chrome")?.click();
      await Promise.resolve();
    });
    const confirming = {
      asks: document
        .querySelector('[role="alertdialog"]')
        ?.textContent.includes("Sign out this device?"),
      ended: asked.filter((each) => each.startsWith("end ")),
    };
    await act(async () => {
      [
        ...(document
          .querySelector('[role="alertdialog"]')
          ?.querySelectorAll("button") ?? []),
      ]
        .find((each) => each.textContent.startsWith("Sign out"))
        ?.click();
      await Promise.resolve();
    });

    expect({
      listed: listed.map((row) => row.includes("This device")),
      signOuts,
      confirming,
      ended: asked.filter((each) => each.startsWith("end ")),
      left: deviceRows().map((row) => row.includes("This device")),
    }).toStrictEqual({
      listed: [true, false],
      // This one signs out from the person menu, not here.
      signOuts: 1,
      confirming: {
        asks: true,
        ended: [],
      },
      ended: ["end there"],
      left: [true],
    });
  });
});
