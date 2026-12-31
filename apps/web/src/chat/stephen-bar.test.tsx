// @vitest-environment happy-dom
import type { Role } from "@grasp-os/shared/roles";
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

import { PageWithPanel } from "../frame/page-panel.tsx";
import { StephenBar } from "./stephen-bar.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** Core as far as the bar asks it: whether the person may make a Soul. */
const coreThat = (canCreate: boolean) => {
  const session = {
    teammates: {
      capabilities: async () => await Promise.resolve({ canCreate }),
    },
  };
  return {
    withSession: async <T,>(
      run: (reached: typeof session) => Promise<T>
    ): Promise<T> => await run(session),
  };
};

/** The bar over a chat with Stephen, for someone with `role`, who may make a Soul or not, and presses his name. */
const pressed = async (role: Role, canCreate = true) => {
  const top = createRootRoute();
  const shell = createRoute({
    getParentRoute: () => top,
    id: "_shell",
    beforeLoad: () => ({ identity: { role } }),
    component: Outlet,
  });
  const chat = createRoute({
    getParentRoute: () => shell,
    path: "/",
    component: () => (
      <I18nProvider i18n={i18n}>
        <SidebarProvider>
          <PageWithPanel>
            <StephenBar />
          </PageWithPanel>
        </SidebarProvider>
      </I18nProvider>
    ),
  });
  const router = createRouter({
    routeTree: top.addChildren([shell.addChildren([chat])]),
    context: { core: coreThat(canCreate) },
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(<RouterProvider router={router} />);
    await router.load();
  });
  await act(async () => {
    document
      .querySelector<HTMLButtonElement>('button[aria-label="About Stephen"]')
      ?.click();
    await Promise.resolve();
  });
  const panel = document.querySelector('aside[aria-label="About Stephen"]');
  return {
    says: [...(panel?.querySelectorAll("p") ?? [])]
      .map((each) => each.textContent)
      .find((text) => text.startsWith("Ask")),
    leads: [...(panel?.querySelectorAll("a") ?? [])].map((link) =>
      link.getAttribute("href")
    ),
  };
};

describe("the bar over a chat with Stephen", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
  });

  it.each([
    {
      role: "builder",
      says: "Ask Stephen anything. He looks it up, helps you write, and builds Apps and workflows with you.",
    },
    {
      role: "user",
      says: "Ask Stephen anything. He looks it up and helps you write.",
    },
  ] as const)(
    "opens on a press on his name what he does for a $role, and where he looks",
    async ({ role, says }) => {
      await expect(pressed(role)).resolves.toStrictEqual({
        says,
        leads: ["/teammates?view=new", "/brain", "/connectors"],
      });
    }
  );

  it("offers no new Soul to who may not make one", async () => {
    const { leads } = await pressed("user", false);
    expect(leads).toStrictEqual(["/brain", "/connectors"]);
  });
});
