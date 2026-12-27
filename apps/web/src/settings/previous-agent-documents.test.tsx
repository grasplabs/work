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
import { describe, expect, it, onTestFinished } from "vite-plus/test";

import { loadFromCore } from "../core/load-from-core.tsx";
import { tabOn } from "../testing/test-core.ts";
import {
  PreviousAgentDocuments,
  previousDocuments,
} from "./previous-agent-documents.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const press = async (name: string) => {
  const button = [...document.querySelectorAll("button")].find(
    (element) =>
      element.getAttribute("aria-label") === name ||
      element.textContent.trim().startsWith(name)
  );
  if (button === undefined) {
    throw new Error(`Missing button ${name}`);
  }
  await act(async () => {
    button.click();
    await Promise.resolve();
  });
};

describe("previous agent documents", () => {
  it.each(["personal", "company"] as const)(
    "confirms the filename before deleting the last %s document",
    async (audience) => {
      const requests: string[] = [];
      const removed: string[][] = [];
      const session = {
        connections: {
          agents: async () =>
            await Promise.resolve([{ id: "company", name: "Team" }]),
          ownAgents: async () =>
            await Promise.resolve([{ id: "personal", name: "Mine" }]),
          agentDocuments: async (id: string) => {
            requests.push(id);
            return await Promise.resolve(
              removed.length === 0 ? [{ id: "file", name: "notes.md" }] : []
            );
          },
          removeAgentDocument: async (id: string, file: string) => {
            removed.push([id, file]);
            await Promise.resolve();
          },
        },
      };
      const core = tabOn(session);
      const root = createRootRoute();
      const page = createRoute({
        getParentRoute: () => root,
        path: "/",
        loader: async () =>
          await loadFromCore(
            core,
            async (api) => await previousDocuments(api, audience)
          ),
        component: () => <PreviousAgentDocuments read={page.useLoaderData()} />,
      });
      const router = createRouter({
        routeTree: root.addChildren([page]),
        history: createMemoryHistory({ initialEntries: ["/"] }),
        context: { core },
      });
      const host = document.createElement("div");
      document.body.append(host);
      const mounted = createRoot(host);
      onTestFinished(() => {
        act(() => {
          mounted.unmount();
        });
        host.remove();
      });
      await act(async () => {
        mounted.render(
          <I18nProvider i18n={i18n}>
            <RouterProvider router={router} />
          </I18nProvider>
        );
        await router.load();
      });

      expect(host.textContent).toContain("Previous agent documents");
      await press("Delete notes.md");
      expect(
        document.querySelector('[role="alertdialog"]')?.textContent
      ).toContain("Delete notes.md?");
      expect({ requests, removed }).toStrictEqual({
        requests: [audience],
        removed: [],
      });
      await press("Delete document");
      expect(removed).toStrictEqual([[audience, "file"]]);
      expect(host.textContent).not.toContain("Previous agent documents");
    }
  );
});
