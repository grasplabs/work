// @vitest-environment happy-dom
import { firstAgentId } from "@grasp-os/shared/agents";
import type { ChatListUpdate, ChatSummary } from "@grasp-os/shared/chat";
import { catalogGroups } from "@grasp-os/shared/connect-names";
import type { Identity } from "@grasp-os/shared/rpc";
import { SidebarProvider } from "@grasp-os/ui/components/sidebar";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  redirect,
  RouterProvider,
} from "@tanstack/react-router";
import type { AnyRoute } from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { buildBrain } from "../brain/brain.ts";
import { testWorkspace } from "../brain/test-workspace.ts";
import { CoreConnection } from "../core-connection.ts";
import { coreStandIn } from "../test-core.ts";
import { untilShown } from "../test-dom.ts";
import { AppSidebar } from "./app-sidebar.tsx";

// The sidebar's rows mark the page being opened, from the click on
// (current-page.ts), as the router's own links tell a screen reader: a
// page that reads before it shows is marked while its skeleton stands,
// and the page left, a chat's row too, no longer is.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const identity: Identity = {
  userId: "me",
  email: "me@acme.test",
  name: "Me",
  role: "admin",
  teams: [],
  staff: false,
  expiresAt: "2099-01-01T00:00:00.000Z",
};

const boardWeek: ChatSummary = {
  id: "chat-board",
  title: "This week for the board",
  createdAt: "2026-12-01T09:00:00.000Z",
  lastAt: "2026-12-01T09:00:00.000Z",
  running: false,
  waiting: false,
  unread: false,
  make: null,
  madeAgentId: null,
  archived: false,
  about: null,
  planMode: false,
};

/**
 * Core signing `identity` in, listing one recent chat, and answering
 * none of the sidebar's other reads: each says nothing, as while core
 * can't be read.
 */
const coreListing = (): CoreConnection => {
  const chats = {
    watchList: async (onUpdate: (update: ChatListUpdate) => void) => {
      onUpdate({
        kind: "first",
        chats: [boardWeek],
        archived: 0,
        searchComplete: true,
      });
      return await Promise.resolve({
        release: async () => {
          await Promise.resolve();
        },
        endedBy: async () => await Promise.resolve(null),
        [Symbol.dispose]: () => {
          // Nothing to let go of.
        },
      });
    },
  };
  return new CoreConnection({
    onSessionEnded: () => {
      // Nobody signs out here.
    },
    connect: () =>
      coreStandIn({
        authenticate: async () =>
          await Promise.resolve(
            new Proxy(
              {},
              {
                get: (_, part) => {
                  if (part === "whoami") {
                    return async () => await Promise.resolve(identity);
                  }
                  if (part === "chats") {
                    return chats;
                  }
                  return new Proxy(
                    {},
                    {
                      get: () => async () => {
                        await Promise.resolve();
                        throw new Error("Not in this test");
                      },
                    }
                  );
                },
              }
            )
          ),
      }).api,
    watchPage: () => {
      // The page never comes back to the tab here.
    },
  });
};

/**
 * What `selector` finds that a person can reach: not in a level of the
 * sidebar that is out of view (`inert`, as the last level left stays).
 */
const reachable = (selector: string): Element[] =>
  [...document.querySelectorAll(selector)].filter(
    (element) => element.closest("[inert]") === null
  );

/** What a screen reader hears of `element`: its words, less those hidden from it. */
const heard = (element: Element): string => {
  const copy = element.cloneNode(true);
  if (!(copy instanceof Element)) {
    return "";
  }
  for (const hidden of copy.querySelectorAll('[aria-hidden="true"]')) {
    hidden.remove();
  }
  return copy.textContent.trim();
};

/** The rows `selector` finds, by the words a screen reader hears, each once. */
const named = (selector: string) => [
  ...new Set(reachable(selector).map(heard)),
];

/** The rows the sidebar marks as the page, by each of the two marks. */
const marked = () => ({
  active: named('[data-active="true"]'),
  current: named('[aria-current="page"]'),
});

/** The rows marked as the page by `aria-current`, each element once: one, or a screen reader hears two. */
const currentRows = (): string[] =>
  reachable('[aria-current="page"]').map(heard);

/** Whether the main list shows, Apps in it: no level of the App's own takes its place. */
const onMainList = (): boolean =>
  named('nav[aria-label="Main"] a').includes("Apps");

/** A page that shows at once. */
const page = (parent: AnyRoute, path: string, name: string) =>
  createRoute({
    getParentRoute: () => parent,
    path,
    component: () => <p data-page={name}>{name}</p>,
  });
/** A page that reads before it shows until `gate` opens, with its skeleton. */
const slow = (
  parent: AnyRoute,
  path: string,
  name: string,
  gate: Promise<boolean>
) =>
  createRoute({
    getParentRoute: () => parent,
    path,
    loader: async () => await gate,
    pendingComponent: () => <p data-skeleton={name}>Loading</p>,
    component: () => <p data-page={name}>{name}</p>,
  });
/**
 * The sidebar beside the app's pages, on `start`, as the shell has them:
 * a chat; Apps and Workflows, which read before they show until their
 * gate opens, each with its skeleton (`data-skeleton`); Agents, whose read
 * fails; an old address that leads on to Workflows; the Brain, with
 * Sources and Opportunities (which reads first); Connectors, its kinds in
 * the address (`?group=`), which reads first; Settings, with Profile and
 * Teams.
 */
const sidebarOn = async (start: string) => {
  const gates = {
    apps: Promise.withResolvers<boolean>(),
    workflows: Promise.withResolvers<boolean>(),
    opportunities: Promise.withResolvers<boolean>(),
    connectors: Promise.withResolvers<boolean>(),
  };
  const core = coreListing();
  const workspace = testWorkspace();
  const top = createRootRoute({
    component: () => (
      <SidebarProvider>
        <AppSidebar core={core} identity={identity} />
        <Outlet />
      </SidebarProvider>
    ),
  });
  // The shell's part: who is signed in, in the page's context.
  const shell = createRoute({
    getParentRoute: () => top,
    id: "_shell",
    beforeLoad: () => ({ identity }),
  });
  // The Brain as its layout reads it: its level lists its pages.
  const brain = createRoute({
    getParentRoute: () => shell,
    path: "brain",
    loader: () => ({
      state: "ready" as const,
      data: { workspace, brain: buildBrain(workspace) },
    }),
  });
  // Connectors as its overview reads it: every kind of app, none connected.
  const connectors = createRoute({
    getParentRoute: () => shell,
    path: "connectors/",
    validateSearch: (search: Record<string, unknown>) => ({
      group: catalogGroups.find((each) => each === search.group),
    }),
    loader: async () => {
      await gates.connectors.promise;
      return {
        catalog: { state: "ready" as const, data: { entries: [] } },
        connections: { state: "ready" as const, data: [] },
      };
    },
    pendingComponent: () => <p data-skeleton="Connectors">Loading</p>,
    component: () => <p data-page="Connectors">Connectors</p>,
  });
  // An App its reader builds, and a company agent, as their pages read them.
  const builtApp = createRoute({
    getParentRoute: () => shell,
    path: "apps/$app",
    validateSearch: (search: Record<string, unknown>) => ({
      view: typeof search.view === "string" ? search.view : undefined,
    }),
    loader: ({ params }) => ({
      state: "ready" as const,
      data: {
        app: {
          id: params.app,
          name: "Invoices",
          role: "builder",
          process: null,
        },
      },
    }),
    component: () => <p data-page="An App">An App</p>,
  });
  // The App's own routes, under its page (pages/app-address.ts).
  const appPages = createRoute({
    getParentRoute: () => builtApp,
    path: "pages/$",
    component: () => null,
  });
  const agent = createRoute({
    getParentRoute: () => shell,
    path: "agents/$agent",
    validateSearch: (search: Record<string, unknown>) => ({
      tab: typeof search.tab === "string" ? search.tab : undefined,
    }),
    loader: ({ params }) => ({
      state: "ready" as const,
      data: {
        agent: {
          id: params.agent,
          name: params.agent === firstAgentId ? "Stephen" : "Scout",
          ownerId: null,
          wakes: [],
          face: "orb-evergreen",
        },
      },
    }),
    component: () => <p data-page="An agent">An agent</p>,
  });
  // A workflow, as its page reads it: its reader builds `built` and
  // only uses any other.
  const workflow = createRoute({
    getParentRoute: () => shell,
    path: "workflows/$workflow",
    validateSearch: (search: Record<string, unknown>) => ({
      view: typeof search.view === "string" ? search.view : undefined,
      section: typeof search.section === "string" ? search.section : undefined,
    }),
    loader: ({ params }) => ({
      resource: {
        state: "ready" as const,
        data: {
          id: params.workflow,
          name: "invoice-approval",
          title: "Invoice approval",
          role: params.workflow === "built" ? "builder" : "user",
        },
      },
      blocked: null,
      runs: {
        state: "ready" as const,
        data: [{ id: "run-1" }, { id: "run-2" }, { id: "run-3" }],
      },
    }),
    component: () => <p data-page="A workflow">A workflow</p>,
  });
  const settings = createRoute({
    getParentRoute: () => shell,
    path: "settings",
  });
  const router = createRouter({
    routeTree: top.addChildren([
      shell.addChildren([
        page(shell, "/", "Chat"),
        page(shell, "inbox", "Home"),
        page(shell, "chats/$chatId", "A chat"),
        slow(shell, "apps", "Apps", gates.apps.promise),
        slow(shell, "workflows", "Workflows", gates.workflows.promise),
        createRoute({
          getParentRoute: () => shell,
          path: "agents",
          loader: () => {
            throw new Error("Agents couldn't be read");
          },
          errorComponent: () => <p data-failed="Agents">Not loaded</p>,
          component: () => <p>Agents</p>,
        }),
        createRoute({
          getParentRoute: () => shell,
          path: "home",
          beforeLoad: () => {
            // oxlint-disable-next-line typescript/only-throw-error -- the router redirects on a thrown redirect
            throw redirect({ to: "/workflows" });
          },
        }),
        brain.addChildren([
          createRoute({
            getParentRoute: () => brain,
            path: "/",
            validateSearch: (search: Record<string, unknown>) => ({
              space:
                typeof search.space === "string" ? search.space : undefined,
            }),
            component: () => <p data-page="The Brain">The Brain</p>,
          }),
          page(brain, "sources", "Sources"),
          slow(
            brain,
            "opportunities",
            "Opportunities",
            gates.opportunities.promise
          ),
        ]),
        connectors,
        builtApp.addChildren([appPages]),
        page(shell, "apps/$app/settings", "An App's settings"),
        workflow,
        agent,
        settings.addChildren([
          page(settings, "profile", "Profile"),
          page(settings, "teams", "Teams"),
        ]),
      ]),
    ]),
    history: createMemoryHistory({ initialEntries: [start] }),
    context: { core },
    // A page's skeleton as soon as a task has passed, never in between.
    defaultPendingMs: 0,
    defaultPendingMinMs: 0,
  });
  const host = document.createElement("div");
  document.body.append(host);
  act(() => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nProvider>
    );
  });
  // The recent chats, once core listed them.
  await untilShown(`a[href="/chats/${boardWeek.id}"]`);
  /** Goes to `to` (with `search`): what ends once its page shows. */
  const go = async (
    to: string,
    search?: Record<string, string>
  ): Promise<void> => {
    let went: Promise<void> = Promise.resolve();
    act(() => {
      went = router.navigate({ to, search });
    });
    await went;
  };
  /** Back in the browser's history: what ends once that page shows. */
  const back = async (): Promise<void> => {
    const resolved = Promise.withResolvers<boolean>();
    const stop = router.subscribe("onResolved", () => {
      stop();
      resolved.resolve(true);
    });
    act(() => {
      router.history.back();
    });
    await resolved.promise;
  };
  return { gates, go, back };
};

describe("the sidebar's rows", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("mark the page being opened, from a chat to Apps: Apps alone while its skeleton stands and once it shows", async () => {
    const { gates, go } = await sidebarOn(`/chats/${boardWeek.id}`);
    const before = marked();
    const opened = go("/apps");
    await untilShown('[data-skeleton="Apps"]');
    const loading = marked();
    gates.apps.resolve(true);
    await act(async () => {
      await opened;
    });

    expect({ before, loading, shown: marked() }).toStrictEqual({
      before: {
        active: [boardWeek.title],
        current: [boardWeek.title],
      },
      loading: { active: ["Apps"], current: ["Apps"] },
      shown: { active: ["Apps"], current: ["Apps"] },
    });
  });

  it("mark the last page asked for, after two in a row, a link that leads on, a page that failed, and Back", async () => {
    const { gates, go, back } = await sidebarOn("/");
    // Apps, then Workflows before Apps came: Workflows alone.
    const toApps = go("/apps");
    const toWorkflows = go("/workflows");
    await untilShown('[data-skeleton="Workflows"]');
    const second = marked();
    gates.apps.resolve(true);
    gates.workflows.resolve(true);
    await act(async () => {
      await Promise.all([toApps, toWorkflows]);
    });
    const afterTwo = marked();
    // An old address leads on to Workflows; Agents can't be read.
    await act(async () => {
      await go("/home");
    });
    const ledOn = marked();
    await act(async () => {
      await go("/agents");
    });
    await untilShown('[data-failed="Agents"]');
    const failed = marked();
    // Back, to the page before.
    await act(async () => {
      await back();
    });

    expect({ second, afterTwo, ledOn, failed, back: marked() }).toStrictEqual({
      second: { active: ["Workflows"], current: ["Workflows"] },
      afterTwo: { active: ["Workflows"], current: ["Workflows"] },
      ledOn: { active: ["Workflows"], current: ["Workflows"] },
      failed: { active: ["Agents"], current: ["Agents"] },
      back: { active: ["Workflows"], current: ["Workflows"] },
    });
  });

  it("say one page is the current one, never two: on Chat, a Settings section, the Brain, its part and page, a kind of Connectors, an App (its code, Apps), and an agent's tab", async () => {
    const { gates, go } = await sidebarOn("/");
    const chat = currentRows();
    await act(async () => {
      await go("/settings/teams");
    });
    const teams = currentRows();
    gates.opportunities.resolve(true);
    await act(async () => {
      await go("/brain/opportunities");
    });
    await untilShown('[data-page="Opportunities"]');
    const opportunities = currentRows();
    gates.connectors.resolve(true);
    await act(async () => {
      await go("/connectors", { group: "Chat" });
    });
    await untilShown('[data-page="Connectors"]');
    const kind = currentRows();
    await act(async () => {
      await go("/brain");
    });
    const brain = currentRows();
    // A part of the Brain, as its row leads there: that row is the current one.
    const [partRow] = reachable('a[href^="/brain?space="]');
    const part = new URL(
      partRow?.getAttribute("href") ?? "",
      "https://grasp.test"
    );
    await act(async () => {
      await go("/brain", Object.fromEntries(part.searchParams));
    });
    // The current row is that part's own row (opened, its pages under it),
    // named as the part. The tree remounts as it opens, so the part's link
    // is found again in the row now current.
    const partLink = `a[href="${part.pathname}${part.search}"]`;
    const currentRow = reachable('[aria-current="page"]');
    const shownPart = currentRow
      .map((row) => (row.matches(partLink) ? row : row.querySelector(partLink)))
      .find((link) => link !== null);
    const space = {
      current: currentRow.map(
        (row) => row.matches(partLink) || row.querySelector(partLink) !== null
      ),
      label:
        shownPart === undefined || shownPart === null ? "" : heard(shownPart),
    };
    // A deleted part's address, and the old map's, show the overview: the Brain's row.
    await act(async () => {
      await go("/brain", { space: "group-deleted" });
    });
    const deletedSpace = currentRows();
    await act(async () => {
      await go("/brain", { region: "parietal" });
    });
    const oldRegion = currentRows();
    // The sources' space, as a note's crumb leads there: the tree leaves it out, Sources is current.
    await act(async () => {
      await go("/brain", { space: "stem" });
    });
    const stem = currentRows();
    await act(async () => {
      await go("/apps/invoices", { view: "code" });
    });
    await untilShown('[data-page="An App"]');
    const appCode = currentRows();
    await act(async () => {
      await go("/agents/scout", { tab: "access" });
    });
    await untilShown('[data-page="An agent"]');

    expect({
      chat,
      teams,
      opportunities,
      kind,
      brain,
      space,
      deletedSpace,
      oldRegion,
      stem,
      appCode,
      agent: currentRows(),
    }).toStrictEqual({
      chat: ["Chat"],
      teams: ["Teams"],
      opportunities: ["Opportunities"],
      kind: ["Chat"],
      brain: ["Brain"],
      space: { current: [true], label: "Company4" },
      deletedSpace: ["Brain"],
      oldRegion: ["Brain"],
      stem: ["Sources"],
      appCode: ["Apps"],
      agent: ["Agents"],
    });
  });

  it("leave the Brain's and enter Connectors' rows as the page is opened, not once it shows", async () => {
    const { gates, go } = await sidebarOn("/brain/sources");
    const inBrain = marked();
    // Out of the Brain, to a page that reads first: the main list, Apps.
    const toApps = go("/apps");
    await untilShown('[data-skeleton="Apps"]');
    const leaving = marked();
    gates.apps.resolve(true);
    await act(async () => {
      await toApps;
    });
    // Into Connectors, which reads first: its overview, then a kind.
    const toConnectors = go("/connectors");
    await untilShown('[data-skeleton="Connectors"]');
    const entering = marked();
    gates.connectors.resolve(true);
    await act(async () => {
      await toConnectors;
    });
    await act(async () => {
      await go("/connectors", { group: "CRM" });
    });

    expect({ inBrain, leaving, entering, kind: marked() }).toStrictEqual({
      inBrain: { active: ["Sources"], current: ["Sources"] },
      leaving: { active: ["Apps"], current: ["Apps"] },
      // A level's title is marked for a screen reader alone.
      entering: { active: [], current: ["Connectors"] },
      kind: { active: ["CRM"], current: ["CRM"] },
    });
  });

  it("mark the next row from an App or an agent as a page outside them is opened, not once it shows", async () => {
    const { gates, go } = await sidebarOn("/apps/invoices?view=code");
    await untilShown('[data-page="An App"]');
    const inApp = marked();
    const fromApp = go("/workflows");
    // At the click, before the App's page gives way to the skeleton.
    const clickedFromApp = marked();
    await untilShown('[data-skeleton="Workflows"]');
    const leavingApp = marked();
    gates.workflows.resolve(true);
    await act(async () => {
      await fromApp;
    });
    await act(async () => {
      await go("/agents/scout", { tab: "access" });
    });
    await untilShown('[data-page="An agent"]');
    const inAgent = marked();
    const fromAgent = go("/apps");
    const clickedFromAgent = marked();
    await untilShown('[data-skeleton="Apps"]');

    expect({
      inApp,
      clickedFromApp,
      leavingApp,
      inAgent,
      clickedFromAgent,
      leavingAgent: marked(),
    }).toStrictEqual({
      inApp: { active: ["Apps"], current: ["Apps"] },
      clickedFromApp: { active: ["Workflows"], current: ["Workflows"] },
      leavingApp: { active: ["Workflows"], current: ["Workflows"] },
      inAgent: { active: ["Agents"], current: ["Agents"] },
      clickedFromAgent: { active: ["Apps"], current: ["Apps"] },
      leavingAgent: { active: ["Apps"], current: ["Apps"] },
    });
    gates.apps.resolve(true);
    await act(async () => {
      await fromAgent;
    });
  });

  it("keep the main list on an App its reader builds, on its own routes, one named settings too, and on its settings' own page, Apps the current row", async () => {
    const { go } = await sidebarOn("/apps/invoices");
    await untilShown('[data-page="An App"]');
    const onApp = { list: onMainList(), current: currentRows() };
    await act(async () => {
      await go("/apps/invoices/pages/settings");
    });
    const onRoute = { list: onMainList(), current: currentRows() };
    await act(async () => {
      await go("/apps/invoices/pages", { tab: "2" });
    });
    const onSearch = { list: onMainList(), current: currentRows() };
    await act(async () => {
      await go("/apps/invoices/settings");
    });
    await untilShown('[data-page="An App\'s settings"]');

    expect({
      onApp,
      onRoute,
      onSearch,
      onSettings: { list: onMainList(), current: currentRows() },
    }).toStrictEqual({
      onApp: { list: true, current: ["Apps"] },
      onRoute: { list: true, current: ["Apps"] },
      onSearch: { list: true, current: ["Apps"] },
      onSettings: { list: true, current: ["Apps"] },
    });
  });

  it("give a workflow's builder its own level, one row current on its canvas, Runs counted and Settings current with any of its dialogs open, and whoever only uses it the main list", async () => {
    const { go } = await sidebarOn("/workflows/built");
    await untilShown('[data-page="A workflow"]');
    const level = named('nav[aria-label="Invoice approval\'s page"] a');
    const canvas = currentRows();
    await act(async () => {
      await go("/workflows/built", { view: "runs" });
    });
    const runs = currentRows();
    await act(async () => {
      await go("/workflows/built", { view: "settings", section: "triggers" });
    });
    const triggers = currentRows();
    await act(async () => {
      await go("/workflows/used");
    });

    expect({
      level,
      canvas,
      runs,
      triggers,
      used: currentRows(),
    }).toStrictEqual({
      level: ["Runs3 runs", "Settings"],
      canvas: ["Invoice approval"],
      runs: ["Runs3 runs"],
      triggers: ["Settings"],
      used: ["Workflows"],
    });
  });

  it("start a new chat from the end of the Chats label, which is never said to be the page", async () => {
    await sidebarOn(`/chats/${boardWeek.id}`);
    const newChat = reachable('[aria-label="New chat"]').at(0);
    const way = {
      to: newChat?.getAttribute("href"),
      said: newChat?.getAttribute("aria-current") ?? null,
    };
    act(() => {
      newChat?.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 })
      );
    });
    await untilShown('[data-page="Chat"]');

    expect({
      way,
      home: marked(),
    }).toStrictEqual({
      way: { to: "/", said: null },
      home: { active: ["Chat"], current: ["Chat"] },
    });
  });

  it("lead home from Grasp's mark, which is never said to be the page", async () => {
    await sidebarOn("/settings/profile");
    const mark = reachable('a[href="/inbox"]').find(
      (link) => link.querySelector('[aria-label="Grasp"], title') !== null
    );
    const said = mark?.getAttribute("aria-current") ?? null;
    act(() => {
      mark?.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 })
      );
    });
    await untilShown('[data-page="Home"]');

    expect({ found: mark !== undefined, said, home: marked() }).toStrictEqual({
      found: true,
      said: null,
      home: { active: ["Home"], current: ["Home"] },
    });
  });
});
