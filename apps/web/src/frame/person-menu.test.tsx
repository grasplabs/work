// @vitest-environment happy-dom
import type { Organization } from "@grasp-os/shared/organization";
import type { Identity } from "@grasp-os/shared/rpc";
import { SidebarProvider } from "@grasp-os/ui/components/sidebar";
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
import { describe, expect, it } from "vite-plus/test";

import { tabOn } from "../test-core.ts";
import { initials, PersonMenu } from "./person-menu.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// A person's avatar letters, as the prototype's (`lib/format.ts`): the
// parts of their name written with a capital, the first two of them.

describe("a person's avatar letters", () => {
  it("takes the first letters of a first and last name", () => {
    expect(initials("Eva Bakker")).toBe("EB");
  });

  it("passes over a particle written in small letters", () => {
    expect(initials("Sanne de Wit")).toBe("SW");
    expect(initials("Jan van der Berg")).toBe("JB");
  });

  it("keeps the first two parts of a name written all in small letters", () => {
    expect(initials("ada lovelace")).toBe("AL");
  });

  it("gives one letter for one name, and none for no name", () => {
    expect(initials("  Ada ")).toBe("A");
    expect(initials("")).toBe("");
  });
});

// The person at the sidebar's foot, against a fake core that counts how
// often it is asked for the organization: the name read before the frame
// showed shows under the person's from the first render, and core is
// asked nothing for it again.

const identity: Identity = {
  userId: "user-1",
  email: "sanne@acme.test",
  name: "Sanne de Wit",
  role: "admin",
  teams: [],
  staff: false,
  expiresAt: "2026-11-01T09:00:00.000Z",
};

describe("the person at the sidebar's foot", () => {
  it("names their organization under their name from the first render, asking core nothing for it", async () => {
    let asked = 0;
    const core = tabOn({
      organization: {
        get: async (): Promise<Organization> => {
          asked += 1;
          return await Promise.withResolvers<never>().promise;
        },
      },
    });
    const router = createRouter({
      routeTree: createRootRoute({
        // At the sidebar's foot, as the frame places it.
        component: () => (
          <SidebarProvider>
            <PersonMenu
              core={core}
              identity={identity}
              organization="Noordkade Finance"
            />
          </SidebarProvider>
        ),
      }),
      history: createMemoryHistory(),
    });
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    // The page's matches, then its first render alone, nothing after it.
    await router.load();
    act(() => {
      root.render(
        <I18nProvider i18n={i18n}>
          <RouterProvider router={router} />
        </I18nProvider>
      );
    });
    const shown =
      host.querySelector('[data-slot="organization-name"]')?.textContent ?? "";
    act(() => {
      root.unmount();
    });
    host.remove();

    expect({ shown, asked }).toStrictEqual({
      shown: "Noordkade Finance",
      asked: 0,
    });
  });
});
