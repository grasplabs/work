// @vitest-environment happy-dom
import type {
  StaffAccessSettings,
  StaffAccessView,
} from "@grasp-os/shared/org-settings";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { StaffAccessSection } from "./staff-access.tsx";

// Settings › Workspace › Grasp support access against core's org settings as
// the page reaches them over RPC (the boundary from the web app), faked:
// a change is kept, and the page's next read answers with it, so what the
// page shows after is what core holds.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

/** Core's org settings, holding `access`, and each change asked. */
const fakeSettings = (
  access: StaffAccessView,
  /** What each change waits for before core takes it. */
  answered: Promise<unknown> = Promise.resolve()
) => {
  const asked: StaffAccessSettings[] = [];
  let current = access;
  const orgSettings = {
    staffAccess: async (): Promise<StaffAccessView> => {
      await Promise.resolve();
      return current;
    },
    updateStaffAccess: async (
      settings: StaffAccessSettings
    ): Promise<StaffAccessView> => {
      asked.push(settings);
      await answered;
      current = { ...current, ...settings };
      return current;
    },
  };
  return { session: { orgSettings }, asked };
};

let root: Root | undefined;

/** The section on what `session` holds, for the company's own admin when `editable`. */
const shown = async (
  session: ReturnType<typeof fakeSettings>["session"],
  editable = true
): Promise<void> => {
  const core = {
    withSession: async <T,>(
      action: (reached: typeof session) => Promise<T>
    ): Promise<T> => await action(session),
  };
  const rootRoute = createRootRoute({
    loader: async () => await session.orgSettings.staffAccess(),
    component: () => (
      <StaffAccessSection
        access={rootRoute.useLoaderData()}
        editable={editable}
      />
    ),
  });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory(),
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
};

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

const toggle = (): HTMLElement | null =>
  document.querySelector<HTMLElement>(
    "[role='switch'][aria-label='Allow support access']"
  );

const flip = async (): Promise<void> => {
  await act(async () => {
    toggle()?.click();
    await Promise.resolve();
  });
  await settled();
};

/** Whether the switch is on, and held while it saves. */
const stands = () => ({
  on: toggle()?.getAttribute("aria-checked"),
  // Held without `disabled`, which would take the focus off it.
  held: toggle()?.matches("[aria-readonly=true]:not(:disabled)"),
});

const text = (): string => document.body.textContent ?? "";

describe("Settings › Workspace › Grasp support access", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.innerHTML = "";
  });

  it("lets the company's admin keep Grasp's staff out, says so, and leads to what staff did", async () => {
    const { session, asked } = fakeSettings({ offered: true, on: true });
    await shown(session);
    const before = text().includes(
      "Every action is recorded in your audit log."
    );

    await flip();

    const link = [...document.querySelectorAll("a")].find(
      (each) => each.textContent === "View audit log"
    );
    expect({
      before,
      asked,
      after: text().includes("Grasp's team cannot sign in"),
      checked: toggle()?.getAttribute("aria-checked"),
      link: link?.getAttribute("href"),
    }).toStrictEqual({
      before: true,
      asked: [{ on: false }],
      after: true,
      checked: "false",
      link: "/settings/audit?by=staff",
    });
  });

  it("turns at once, takes no second press while it saves, and turns back when it is refused", async () => {
    const answer = Promise.withResolvers<never>();
    const { session, asked } = fakeSettings(
      { offered: true, on: true },
      answer.promise
    );
    await shown(session);

    await flip();
    await flip();
    const saving = stands();
    await act(async () => {
      answer.reject(new Error("Could not change access."));
      await Promise.resolve();
    });
    await settled();

    expect({ asked, saving, refused: stands() }).toStrictEqual({
      asked: [{ on: false }],
      saving: { on: "false", held: true },
      refused: { on: "true", held: false },
    });
  });
});
