// @vitest-environment happy-dom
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

import { CoreConnection } from "../core-connection.ts";
import { AppSidebar } from "../frame/app-sidebar.tsx";
import { coreStandIn } from "../test-core.ts";
import { untilShown } from "../test-dom.ts";
import { placeOf } from "./place.ts";
import { teammateIcon } from "./teammate-icon.ts";
import type { TeammatesPort } from "./teammates.ts";
import { settle, stillPort, teammateOf } from "./test-page.tsx";

// The teammates as a level of Grasp's own sidebar: who is in it, which row
// is the page, and who is marked as waiting for the person.

let root: Root | undefined;

/** Core, which answers none of the sidebar's other reads here. */
const silent = (): CoreConnection =>
  new CoreConnection({
    onSessionEnded: () => {
      // Nobody signs out here.
    },
    connect: () =>
      coreStandIn({
        authenticate: async () => {
          await Promise.resolve();
          throw new Error("Not in this test");
        },
      }).api,
    watchPage: () => {
      // The page never comes back to the tab here.
    },
  });

const identity = {
  userId: "me",
  email: "me@acme.test",
  name: "Me",
  role: "user" as const,
  teams: [],
  staff: false,
  expiresAt: "2099-01-01T00:00:00.000Z",
};

const sidebarOn = async (start: string, port: TeammatesPort) => {
  const core = silent();
  const top = createRootRoute({
    component: () => (
      <SidebarProvider>
        <AppSidebar core={core} identity={identity} />
        <Outlet />
      </SidebarProvider>
    ),
  });
  const shell = createRoute({
    getParentRoute: () => top,
    id: "_shell",
    beforeLoad: () => ({ identity }),
  });
  const router = createRouter({
    routeTree: top.addChildren([
      shell.addChildren([
        createRoute({
          getParentRoute: () => shell,
          path: "agents-look",
          validateSearch: placeOf,
          loader: () => ({ port, iconOf: teammateIcon }),
          component: () => <p>The page</p>,
        }),
      ]),
    ]),
    history: createMemoryHistory({ initialEntries: [start] }),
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
    await settle();
  });
  await untilShown('nav[aria-label="Teammates"]');
};

const rows = (): HTMLAnchorElement[] => [
  ...document.querySelectorAll<HTMLAnchorElement>(
    'nav[aria-label="Teammates"] a[href^="/agents-look"]'
  ),
];

/** The rows that say one waits for the person, by their words. */
const waiting = (): string[] =>
  rows()
    .map(({ textContent }) => textContent)
    .filter((words) => words.includes("Needs your yes"));

describe("the teammates in the sidebar", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("stand with the Chief of Staff first, then the person's own, then the pages about everyone's", async () => {
    await sidebarOn("/agents-look", stillPort());
    const words = rows().map(({ textContent }) => textContent);
    const at = (name: string) => words.findIndex((each) => each.includes(name));
    const order = [
      "Stephen",
      "Inbox Triage",
      "Company",
      "Directory",
      "New teammate",
    ].map(at);
    expect({
      missing: order.includes(-1),
      inOrder: order.toSorted((a, b) => a - b),
      colleagues: at("Quotes & Follow-up"),
    }).toStrictEqual({ missing: false, inOrder: order, colleagues: -1 });
  });

  it("mark the one that is open, and lead to the others in the same mode", async () => {
    await sidebarOn("/agents-look?item=inbox-triage&mode=preview", stillPort());
    expect(
      rows()
        .filter((row) => row.getAttribute("aria-current") === "page")
        .map(({ textContent }) => textContent)
    ).toStrictEqual([expect.stringContaining("Inbox Triage")]);
    expect(
      rows()
        .find(({ textContent }) => textContent.includes("Directory"))
        ?.getAttribute("href")
    ).toBe("/agents-look?view=directory&mode=preview");
  });

  it("mark who waits for a yes, until the person decided", async () => {
    const port = stillPort();
    await sidebarOn("/agents-look", port);
    const before = waiting();
    const { desk, id } = teammateOf(port, "partner-outreach");
    await act(async () => {
      await port.pause(id);
    });
    expect({
      before: before.some((words) => words.includes("Partner Outreach")),
      after: waiting().some((words) => words.includes("Partner Outreach")),
      had: desk?.generation,
    }).toStrictEqual({ before: true, after: false, had: 1 });
  });
});
