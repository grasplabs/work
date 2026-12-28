// @vitest-environment happy-dom
import type {
  ChatListUpdate,
  ChatSummary,
  SubjectChatsOptions,
  ChatUpdate,
} from "@grasp-os/shared/chat";
import { catalogGroups } from "@grasp-os/shared/connect-names";
import type { Identity } from "@grasp-os/shared/rpc";
import type { ChatAbout } from "@grasp-os/shared/subject";
import { teammateErrors, teammateIdSchema } from "@grasp-os/shared/teammates";
import type { Public as Soul } from "@grasp-os/shared/teammates";
import {
  SidebarProvider,
  SidebarTrigger,
} from "@grasp-os/ui/components/sidebar";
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
  useParams,
} from "@tanstack/react-router";
import type { AnyRoute } from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { buildBrain } from "../brain/brain.ts";
import { testWorkspace } from "../brain/test-workspace.ts";
import { ChatMoreMenu } from "../chat/chat-more.tsx";
import { CoreConnection } from "../core/core-connection.ts";
import { tellDesks } from "../teammates/sync.ts";
import { coreStandIn } from "../testing/test-core.ts";
import { untilGone, untilShown } from "../testing/test-dom.ts";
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

/** A Soul, as core says who it is; `last` ends its ID. */
const soulNamed = (last: number, name: string, hue: Soul["hue"]): Soul => ({
  teammateId: teammateIdSchema.parse(
    `tm_0b5d2bd2-7b07-402d-8000-00000000000${last}`
  ),
  name,
  role: "Customer questions",
  hue,
  shape: "oval",
  variant: null,
  starter: "answers",
  ownerId: identity.userId,
  ownerName: identity.name,
  offersTimes: false,
  state: "active",
  shared: null,
});
const finn = soulNamed(1, "Finn", "leaf");
const ada = soulNamed(2, "Ada", "rose");

const withFinn: ChatSummary = {
  ...boardWeek,
  id: "chat-finn",
  title: "Late deliveries",
  about: { kind: "teammate", id: finn.teammateId },
};
/** One only their routine with Finn asked in. */
const ofRoutine: ChatSummary = { ...withFinn, id: "chat-routine" };
/** An earlier one. */
const longAgo: ChatSummary = { ...withFinn, id: "chat-old" };

/** The person's Souls as core has them, and what it was asked of them. */
const soulsOf = (
  ...souls: Soul[]
): {
  all: Map<string, Soul>;
  /** Core can't be reached for this one. */
  unreachable?: string;
  /** Core refuses this one. */
  refused?: string;
  /** What core's word on one waits for. */
  held: Map<string, Promise<boolean>>;
  /** What the way to the last chat with one waits for. */
  chatsHeld?: Promise<boolean>;
  asked: string[];
} => ({
  held: new Map(),
  all: new Map(souls.map((soul) => [soul.teammateId, soul])),
  asked: [],
});

/**
 * Core signing `who` in, listing one recent chat (never one with a Soul), saying who each of
 * `souls` is, and answering none of the sidebar's other reads: each says
 * nothing, as while core can't be read.
 */
const coreListing = (
  who: Identity,
  souls: ReturnType<typeof soulsOf>
): CoreConnection => {
  const teammates = {
    get: async ({ teammateId }: { teammateId: string }) => {
      souls.asked.push(teammateId);
      await souls.held.get(teammateId);
      if (teammateId === souls.unreachable) {
        throw new Error("Grasp can't be reached right now.");
      }
      if (teammateId === souls.refused) {
        throw teammateErrors.create("teammate.forbidden");
      }
      const soul = souls.all.get(teammateId);
      if (soul === undefined) {
        throw teammateErrors.create("teammate.not_found");
      }
      return soul;
    },
  };
  const chats = {
    listForSubject: async (
      about: ChatAbout,
      { asked = false }: SubjectChatsOptions = {}
    ) => {
      await souls.chatsHeld;
      // Its routine asked last, in a chat of its own.
      return about.id === finn.teammateId
        ? [...(asked ? [] : [ofRoutine]), withFinn]
        : [];
    },
    watch: async (
      chatId: string,
      _after: number | null,
      onUpdate: (update: ChatUpdate) => void
    ) => {
      onUpdate({
        messages: [],
        partial: null,
        running: false,
        stopped: null,
        cutOff: false,
        checking: false,
        waiting: null,
        worked: [],
        binding: {
          about: chatId === boardWeek.id ? null : withFinn.about,
          mode: "default",
          plan: null,
        },
      });
      return await Promise.resolve({
        release: async () => {
          await Promise.resolve();
        },
        [Symbol.dispose]: () => {
          // Nothing to let go of.
        },
      });
    },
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
                    return async () => await Promise.resolve(who);
                  }
                  if (part === "chats") {
                    return chats;
                  }
                  if (part === "teammates") {
                    return teammates;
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

/** The button that says `words`. */
const saying = (words: string): Element | undefined =>
  [...document.querySelectorAll("button")].find(
    (each) => each.textContent === words
  );

const click = async (found: Element | undefined): Promise<void> => {
  if (!(found instanceof HTMLElement)) {
    throw new TypeError("Nothing to press");
  }
  await act(async () => {
    found.click();
    await Promise.resolve();
  });
};

/** A chat's page: over one with Finn, its menu. */
const AChat = () => {
  const { chatId } = useParams({ strict: false });
  const chat = [withFinn, longAgo].find(({ id }) => id === chatId);
  return (
    <div data-page="A chat">
      {chat === undefined ? null : (
        <ChatMoreMenu chat={chat} soul={finn} sourceNames={new Map()} />
      )}
    </div>
  );
};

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
 * a chat; Souls; Apps and Workflows, which read before they show until their
 * gate opens, each with its skeleton (`data-skeleton`); Home, whose read
 * fails; an old address that leads on to Workflows; the Brain, with
 * Sources and Opportunities (which reads first); Connectors, its kinds in
 * the address (`?group=`), which reads first; Settings, with Profile and
 * Teams. A chat with Finn has its menu, as over it.
 */
const sidebarOn = async (
  start: string,
  { who = identity, souls = soulsOf(), phone = false } = {}
) => {
  const gates = {
    apps: Promise.withResolvers<boolean>(),
    workflows: Promise.withResolvers<boolean>(),
    opportunities: Promise.withResolvers<boolean>(),
    connectors: Promise.withResolvers<boolean>(),
  };
  const core = coreListing(who, souls);
  const workspace = testWorkspace();
  const top = createRootRoute({
    component: () => (
      <SidebarProvider>
        <AppSidebar core={core} identity={who} />
        <SidebarTrigger />
        <Outlet />
      </SidebarProvider>
    ),
  });
  // The shell's part: who is signed in, in the page's context.
  const shell = createRoute({
    getParentRoute: () => top,
    id: "_shell",
    beforeLoad: () => ({ identity: who }),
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
  // An App its reader builds, as their pages read them.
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
        createRoute({
          getParentRoute: () => shell,
          path: "chats/$chatId",
          component: AChat,
        }),
        page(shell, "teammates", "Souls"),
        slow(shell, "apps", "Apps", gates.apps.promise),
        slow(shell, "workflows", "Workflows", gates.workflows.promise),
        createRoute({
          getParentRoute: () => shell,
          path: "inbox/broken",
          loader: () => {
            throw new Error("Home couldn't be read");
          },
          errorComponent: () => <p data-failed="Home">Not loaded</p>,
          component: () => <p>Home</p>,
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
          page(brain, "$noteId", "A note"),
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
  // On a phone the sidebar is a sheet, opened by its button.
  if (phone) {
    await click(await untilShown('[data-slot="sidebar-trigger"]'));
  }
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
  return { gates, go, back, at: () => router.state.location.pathname };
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
    // An old address leads on to Workflows; Home fails to load.
    await act(async () => {
      await go("/home");
    });
    const ledOn = marked();
    await act(async () => {
      await go("/inbox/broken");
    });
    await untilShown('[data-failed="Home"]');
    const failed = marked();
    // Back, to the page before.
    await act(async () => {
      await back();
    });

    expect({ second, afterTwo, ledOn, failed, back: marked() }).toStrictEqual({
      second: { active: ["Workflows"], current: ["Workflows"] },
      afterTwo: { active: ["Workflows"], current: ["Workflows"] },
      ledOn: { active: ["Workflows"], current: ["Workflows"] },
      failed: { active: ["Home"], current: ["Home"] },
      back: { active: ["Workflows"], current: ["Workflows"] },
    });
  });

  it("say one page is the current one, never two: on Chat, a Settings section, the Brain, its part and page, a kind of Connectors, an App (its code, Apps)", async () => {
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
    // A note's own page, and an address that is no note's, though a row of the tree has that key.
    await act(async () => {
      await go("/brain/team-service");
    });
    const note = currentRows();
    await act(async () => {
      await go("/brain/tools");
    });
    const noNote = currentRows();
    await act(async () => {
      await go("/apps/invoices", { view: "code" });
    });
    await untilShown('[data-page="An App"]');
    const appCode = currentRows();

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
      note,
      noNote,
      appCode,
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
      note: ["Customer service"],
      noNote: [],
      appCode: ["Apps"],
    });
  });

  it("open the Brain's spaces to organize them, close, and open them again", async () => {
    await sidebarOn("/brain");
    const open = async () => {
      await click(saying("Organize"));
      const dialog = await untilShown('[role="dialog"]');
      return dialog.textContent;
    };
    const first = await open();
    await click(saying("Cancel"));
    await untilGone('[role="dialog"]');
    const again = await open();

    expect(first).toContain("Organize Brain spaces");
    expect(again).toBe(first);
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

  it("mark the next row from an App as a page outside them is opened, not once it shows", async () => {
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

    expect({
      inApp,
      clickedFromApp,
      leavingApp,
    }).toStrictEqual({
      inApp: { active: ["Apps"], current: ["Apps"] },
      clickedFromApp: { active: ["Workflows"], current: ["Workflows"] },
      leavingApp: { active: ["Workflows"], current: ["Workflows"] },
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

  it("keep the main list on Souls, on a Soul's own page and its chat too, with the one Souls row the current one", async () => {
    const { go } = await sidebarOn("/teammates");
    const item = "tm_0b5d2bd2-7b07-402d-8000-000000000001";
    const searches: Record<string, string>[] = [
      {},
      { view: "company" },
      { item },
      { item, ask: "true" },
    ];
    const seen = [];
    for (const search of searches) {
      // oxlint-disable-next-line no-await-in-loop -- one page after the other, as a person goes
      await act(async () => {
        await go("/teammates", search);
      });
      seen.push({
        main: onMainList(),
        rows: reachable('nav[aria-label="Main"] a[href^="/teammates"]').map(
          heard
        ),
        current: currentRows(),
      });
    }
    const there = { main: true, rows: ["Souls"], current: ["Souls"] };
    expect(seen).toStrictEqual([there, there, there, there]);
  });

  it("keeps Workflows current across a builder’s studio views and a reader’s canvas", async () => {
    const { go } = await sidebarOn("/workflows/built");
    await untilShown('[data-page="A workflow"]');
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
      canvas,
      runs,
      triggers,
      used: currentRows(),
    }).toStrictEqual({
      canvas: ["Workflows"],
      runs: ["Workflows"],
      triggers: ["Workflows"],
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

/** The pinned Souls in the sidebar, by the words a screen reader hears, each with its head. */
const pinnedRows = () =>
  reachable('nav[aria-label="Main"] button:has([data-soul])').map((row) => [
    heard(row),
    row.querySelector<HTMLElement>("[data-soul]")?.dataset.soul,
  ]);

/** How many pinned Souls' rows stand quiet, until core has said who they are: said to be loading, and not the page. */
const quietRows = () =>
  reachable(
    'nav[aria-label="Main"] button:disabled[aria-busy="true"][aria-label="Loading"]:not([aria-current])'
  ).length;

/** The names of the sidebar's groups. */
const groupNames = () => named('[data-slot="sidebar-group-label"]');

/** Chooses `label` in the open chat's menu. */
const chooseInMenu = async (label: string): Promise<void> => {
  await click(await untilShown('button[aria-label="More for this chat"]'));
  await untilShown('[role="menuitem"]');
  await click(
    [...document.querySelectorAll('[role="menuitem"]')].find(
      (item) => heard(item) === label
    )
  );
};

/** What is said to a screen reader now. */
const said = () =>
  [...document.querySelectorAll("[aria-live]")].map(heard).join(" ");

const pinsOf = (userId: string) => `grasp.soul.pins:${userId}`;
const keepPins = (userId: string, ...souls: Soul[]) => {
  localStorage.setItem(
    pinsOf(userId),
    JSON.stringify(souls.map(({ teammateId }) => teammateId))
  );
};

/** One row marked as the page, by both marks. */
const alone = (row: string) => ({ active: [row], current: [row] });

/** The pinned Souls once the page is told that Souls changed. */
const told = async () => {
  await act(async () => {
    await tellDesks();
  });
  return pinnedRows();
};

describe("the Souls pinned to the sidebar", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    localStorage.clear();
  });

  it("are pinned and unpinned from a Soul's chat, open that chat, and are the one current row on it and on the Soul's page", async () => {
    const souls = soulsOf(finn, ada);
    const { go, at } = await sidebarOn(`/chats/${withFinn.id}`, {
      souls,
    });
    const before = {
      asked: [...souls.asked],
      groups: groupNames(),
      marked: marked(),
    };
    await chooseInMenu("Pin to sidebar");
    await vi.waitFor(() => {
      expect(pinnedRows()).toStrictEqual([["Finn", "oval-leaf"]]);
    });
    await vi.waitFor(() => {
      expect(said()).toContain("Pinned Finn");
    });
    const inChat = { groups: groupNames(), marked: marked() };
    const seen = [];
    for (const [to, search] of [
      ["/teammates", { item: finn.teammateId }],
      ["/teammates", { item: ada.teammateId }],
      ["/teammates", {}],
      ["/chats/chat-old", {}],
      [`/chats/${boardWeek.id}`, {}],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one page after the other, as a person goes
      await act(async () => {
        await go(to, search);
      });
      seen.push(marked());
    }
    await click(reachable('nav[aria-label="Main"] button:has([data-soul])')[0]);
    await untilShown('button[aria-label="More for this chat"]');
    const opened = { at: at(), marked: marked() };
    await chooseInMenu("Unpin from sidebar");

    expect({
      before,
      inChat,
      seen,
      opened,
      after: {
        pinned: pinnedRows(),
        groups: groupNames(),
        marked: marked(),
      },
    }).toStrictEqual({
      before: {
        asked: [],
        groups: ["Workspace", "Chats"],
        marked: { active: [], current: [] },
      },
      inChat: {
        groups: ["Workspace", "Pinned", "Chats"],
        marked: alone("Finn"),
      },
      seen: [
        alone("Finn"),
        alone("Souls"),
        alone("Souls"),
        alone("Finn"),
        alone("This week for the board"),
      ],
      opened: { at: `/chats/${withFinn.id}`, marked: alone("Finn") },
      after: {
        pinned: [],
        groups: ["Workspace", "Chats"],
        marked: { active: [], current: [] },
      },
    });
    await vi.waitFor(() => {
      expect(said()).toContain("Unpinned Finn");
    });
  });

  it("show each as core has it now, the newest pin first: under its new name and colour, as it was while core can't say, and gone for good once it is deleted", async () => {
    keepPins("me", ada, finn);
    const souls = soulsOf(finn, ada);
    const comes = Promise.withResolvers<boolean>();
    souls.held.set(finn.teammateId, comes.promise);
    await sidebarOn("/", { souls });
    await vi.waitFor(() => {
      expect(pinnedRows()).toStrictEqual([["Ada", "oval-rose"]]);
    });
    // Finn's is slow: its row stands already, and Ada's doesn't wait for it.
    const meanwhile = { quiet: quietRows(), asked: [...souls.asked] };
    comes.resolve(true);
    await vi.waitFor(() => {
      expect(pinnedRows()).toStrictEqual([
        ["Ada", "oval-rose"],
        ["Finn", "oval-leaf"],
      ]);
    });
    souls.all.set(finn.teammateId, { ...finn, name: "Bea", hue: "rose" });
    const renamed = await told();
    souls.unreachable = finn.teammateId;
    const unreachable = await told();
    souls.all.delete(ada.teammateId);
    const deleted = await told();

    expect({
      meanwhile,
      renamed,
      unreachable,
      deleted,
      kept: localStorage.getItem(pinsOf("me")),
    }).toStrictEqual({
      meanwhile: { quiet: 1, asked: [ada.teammateId, finn.teammateId] },
      renamed: [
        ["Ada", "oval-rose"],
        ["Bea", "oval-rose"],
      ],
      unreachable: [
        ["Ada", "oval-rose"],
        ["Bea", "oval-rose"],
      ],
      deleted: [["Bea", "oval-rose"]],
      kept: JSON.stringify([finn.teammateId]),
    });
  });

  it("are each person's own in one browser, the last one's forgotten as another signs in, and quiet while core can't say who they are", async () => {
    keepPins("me", finn);
    keepPins("you", ada, finn);
    const souls = soulsOf(finn, ada);
    souls.unreachable = finn.teammateId;
    await sidebarOn(`/teammates?item=${finn.teammateId}`, {
      who: { ...identity, userId: "you" },
      souls,
    });
    await vi.waitFor(() => {
      expect(pinnedRows()).toStrictEqual([["Ada", "oval-rose"]]);
    });

    expect({
      quiet: quietRows(),
      // On the page of the one core can't name, Souls stands for it.
      marked: marked(),
      me: localStorage.getItem(pinsOf("me")),
      you: localStorage.getItem(pinsOf("you")),
    }).toStrictEqual({
      quiet: 1,
      marked: alone("Souls"),
      me: null,
      you: JSON.stringify([ada.teammateId, finn.teammateId]),
    });
  });

  it("ask again only for what core couldn't say: not for one refused, whose row goes, nor for what is no Soul's ID, whose pin goes", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const souls = soulsOf(finn, ada);
      souls.unreachable = finn.teammateId;
      souls.refused = ada.teammateId;
      const pins = [ada.teammateId, "nobody", finn.teammateId];
      localStorage.setItem(pinsOf("me"), JSON.stringify(pins));
      await sidebarOn("/", { souls });
      await vi.waitFor(() => {
        expect({ asked: souls.asked, quiet: quietRows() }).toStrictEqual({
          asked: [ada.teammateId, finn.teammateId],
          quiet: 1,
        });
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000);
      });

      expect({
        asked: souls.asked,
        rows: pinnedRows(),
        quiet: quietRows(),
        kept: localStorage.getItem(pinsOf("me")),
      }).toStrictEqual({
        asked: [ada.teammateId, finn.teammateId, finn.teammateId],
        rows: [],
        quiet: 1,
        kept: JSON.stringify([ada.teammateId, finn.teammateId]),
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("go for good when two are deleted at once, and one refused, unpinned and pinned again stands quiet while core can't say", async () => {
    keepPins("me", ada, finn);
    const souls = soulsOf();
    await sidebarOn(`/chats/${withFinn.id}`, { souls });
    await vi.waitFor(() => {
      expect(localStorage.getItem(pinsOf("me"))).toBe("[]");
    });
    const deleted = { rows: pinnedRows(), quiet: quietRows() };
    souls.refused = finn.teammateId;
    await chooseInMenu("Pin to sidebar");
    await vi.waitFor(() => {
      expect(souls.asked).toHaveLength(3);
      expect(groupNames()).not.toContain("Pinned");
    });
    await chooseInMenu("Unpin from sidebar");
    souls.unreachable = finn.teammateId;
    await chooseInMenu("Pin to sidebar");

    expect({ deleted, quiet: quietRows() }).toStrictEqual({
      deleted: { rows: [], quiet: 0 },
      quiet: 1,
    });
  });

  it("close a phone's sheet on the press, before core has said which chat it is", async () => {
    const ownMedia = window.matchMedia.bind(window);
    window.matchMedia = (query) =>
      Object.defineProperty(ownMedia(query), "matches", {
        value: query.includes("width <"),
      });
    try {
      keepPins("me", finn);
      const souls = soulsOf(finn);
      const found = Promise.withResolvers<boolean>();
      souls.chatsHeld = found.promise;
      const { at } = await sidebarOn("/", { souls, phone: true });
      await click(
        await untilShown('nav[aria-label="Main"] button:has([data-soul])')
      );
      await untilGone('nav[aria-label="Main"]');
      const before = at();
      found.resolve(true);
      await untilShown('button[aria-label="More for this chat"]');

      expect({ before, after: at() }).toStrictEqual({
        before: "/",
        after: `/chats/${withFinn.id}`,
      });
    } finally {
      window.matchMedia = ownMedia;
    }
  });
});
