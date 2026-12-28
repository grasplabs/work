// @vitest-environment happy-dom
import type { Identity } from "@grasp-os/shared/rpc";
import type { WaitingFeed } from "@grasp-os/shared/waiting";
import { SidebarProvider } from "@grasp-os/ui/components/sidebar";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Outlet,
  redirect,
  RouterProvider,
} from "@tanstack/react-router";
import type { AnyRoute } from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { activeChat, setActiveChat } from "./chat/active-chat.ts";
import { CoreConnection } from "./core/core-connection.ts";
import { loadFromCore } from "./core/load-from-core.tsx";
import {
  keepNoFailedPreload,
  navigation,
  readAheadFor,
  startPagesAtTheirTop,
} from "./navigation.ts";
import { Route as appsRoute } from "./routes/_shell.apps.index.tsx";
import { Route as connectMicrosoftRoute } from "./routes/_shell.connect-microsoft.tsx";
import { Route as inboxRoute } from "./routes/_shell.inbox.tsx";
import { Route as auditRoute } from "./routes/_shell.settings.audit.tsx";
import { Route as shellRoute } from "./routes/_shell.tsx";
import { Route as signInRoute } from "./routes/sign-in.tsx";
import { coreStandIn } from "./testing/test-core.ts";

// Going from page to page with the app's router settings, through the
// shell's own check of who is signed in, against core faked as the pages
// reach it over RPC: pointing at a link reads its page before the click,
// and the click then shows it without asking core again. A read that
// didn't load as its link was pointed at is read again on the click, a
// read handed on unawaited too; one still under way is the click's, and
// the page shows how it went as it does any read of its own. A page whose
// read does more than read (the Inbox marks what it shows read, Settings › Audit audits each search, Connect
// Microsoft starts a sign-in, the sign-in page forgets the last person's
// chats) asks core nothing while it is only pointed at, and does what it
// does once it is opened. Grasp's staff read nothing ahead: core audits
// every read of theirs as a page they viewed.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// The pages' own code, which each route's component brings in a file of its own
// (the router plugin's code splitting): fetched while this file loads, before
// any hook or test runs, so none of the time one is given goes to it, however
// busy the machine is.
await Promise.all(
  [appsRoute, inboxRoute, auditRoute, connectMicrosoftRoute, signInRoute].map(
    async (route) => await route.options.component?.preload?.()
  )
);

let root: Root | undefined;

const at = "2026-12-05T09:00:00.000Z";

const admin: Identity = {
  userId: "user-1",
  email: "user-1@acme.test",
  name: "Anna",
  role: "admin",
  teams: [],
  staff: false,
  expiresAt: "2026-12-31T09:00:00.000Z",
};

/** One of Grasp's staff, in a client's Grasp. */
const staff: Identity = { ...admin, userId: "staff-1", staff: true };

/** Someone from outside the company, whom Apps are shared with. */
const guest: Identity = {
  ...admin,
  userId: "guest-1",
  role: "user",
  guest: true,
};

/** An unread question in the inbox, which showing it marks read. */
const feed: WaitingFeed = {
  readAt: at,
  items: [
    {
      kind: "openQuestion",
      id: "openQuestion:note-1",
      at,
      urgent: false,
      waitsOn: { type: "person", userId: admin.userId },
      verdicts: [],
      notification: {
        id: "note-1",
        type: "gap_asked",
        gap: "gap-1",
        question: "Who signs off on travel?",
        owner: "Finance",
        at,
        read: false,
      },
    },
  ],
  itemStates: {},
  unread: [],
  unreadNotifications: 1,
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

/** Links to each page, as the sidebar's, over the page open. */
const Frame = () => (
  <>
    <nav>
      <Link to="/inbox">Inbox</Link>
      <Link to="/settings/audit">Audit trail</Link>
      <Link to="/connect-microsoft">Connect Microsoft 365</Link>
      <Link to="/apps">Apps</Link>
    </nav>
    <Outlet />
  </>
);

/** `page` at `path` under `parent`, as routeTree.gen.ts places each route. */
const placed = <Page extends { update: (options: never) => unknown }>(
  page: Page,
  path: string,
  parent: AnyRoute
): ReturnType<Page["update"]> =>
  // SAFETY: a place in the tree, as routeTree.gen.ts gives each route.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  page.update({
    id: path,
    path,
    getParentRoute: () => parent,
  } as never) as ReturnType<Page["update"]>;

/** What core says of an App it doesn't have. */
const noSuchApp = (): Error =>
  Object.assign(new Error("No such App"), { code: "app.not_found" });

/**
 * The app's pages under a frame of links to them, from an empty start
 * page, for `who` signed in, over the tab's connection to a fake core:
 * every call the pages make, by name, in order, from the start page on;
 * each of `failing` refused once, as an App core doesn't have; each of
 * `held` answered only once let go (`letGo`). `expire` ends the session
 * under the page, as one that ran out meanwhile.
 */
const shown = async ({
  who = admin,
  failing = [],
  held = [],
  from = "/",
}: {
  who?: Identity;
  failing?: string[];
  held?: string[];
  from?: string;
} = {}) => {
  const asked: string[] = [];
  const toFail = new Set(failing);
  const gates = new Map(
    held.map((name) => [name, Promise.withResolvers<boolean>()])
  );
  const answers: Record<string, () => unknown> = {
    "apps.overview": () => [],
    "waiting.list": () => feed,
    "notifications.markRead": () => null,
    "onboarding.behind": () => true,
    "workflows.activity": () => null,
    "connections.start": () => ({ url: "https://microsoft.test/sign-in" }),
  };
  // Who is signed in, and each call of a page, noted; one the test
  // doesn't answer is refused.
  const session = new Proxy(
    {},
    {
      get: (_, part) =>
        part === "whoami"
          ? async () => {
              asked.push("whoami");
              return await Promise.resolve(who);
            }
          : new Proxy(
              {},
              {
                get: (__, method) => async () => {
                  const name = `${String(part)}.${String(method)}`;
                  asked.push(name);
                  await gates.get(name)?.promise;
                  const answer = answers[name];
                  if (toFail.delete(name)) {
                    throw noSuchApp();
                  }
                  if (answer === undefined) {
                    throw new Error("Not in this test");
                  }
                  return answer();
                },
              }
            ),
    }
  );
  const core = new CoreConnection({
    onSessionEnded: () => {
      // The session ends in no test here but as the shell finds it.
    },
    connect: () =>
      coreStandIn({ authenticate: async () => await Promise.resolve(session) })
        .api,
    watchPage: () => {
      // The page never comes back to the tab in these tests.
    },
  });
  let expired = false;
  const top = createRootRoute({ component: Frame });
  const check = shellRoute.options.beforeLoad;
  const shell = createRoute({
    getParentRoute: () => top,
    id: "_shell",
    // The shell's own check of who is signed in, on the way to each page;
    // and to sign in again once the session ran out, as it sends them.
    beforeLoad: async ({ context, location }) => {
      if (expired) {
        // oxlint-disable-next-line typescript/only-throw-error -- the router redirects on a thrown redirect
        throw redirect({ to: "/sign-in", search: { returnTo: location.href } });
      }
      // SAFETY: what the shell's check reads of its options: the router's
      // context, and where the person is going.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
      await check?.({ context, location } as never);
      // Who it found signed in, for the pages' own checks.
      return { identity: who };
    },
  });
  const start = createRoute({ getParentRoute: () => shell, path: "/" });
  // A page whose loader hands its read on unawaited, as the Connectors' does.
  const runs = createRoute({
    getParentRoute: () => shell,
    path: "/workflows/runs",
    loader: () => ({
      summary: loadFromCore(
        core,
        async (reached) => await reached.workflows.activity()
      ),
    }),
    component: () => <p>Runs</p>,
  });
  // One whose loader hands on its read through a helper of its own, as
  // the Runs page's log once did: a promise `loadFromCore` never saw.
  const readLog = async () =>
    await loadFromCore(core, async (reached) => await reached.workflows.runs());
  const log = createRoute({
    getParentRoute: () => shell,
    path: "/log",
    loader: () => ({ log: { read: readLog() } }),
    // It scrolls in a box of its own, as Home does.
    component: () => <p data-scrolls-page>Log</p>,
  });
  const pages = [
    placed(appsRoute, "/apps/", shell),
    placed(inboxRoute, "/inbox", shell),
    placed(auditRoute, "/settings/audit", shell),
    placed(connectMicrosoftRoute, "/connect-microsoft", shell),
  ];
  // Where a guest goes, outside the shell.
  const guests = ["/guest", "/apps/$app/full/$"].map((path) =>
    createRoute({
      getParentRoute: () => top,
      path,
      component: () => <p>For a guest</p>,
    })
  );
  const inApp = createRoute({
    getParentRoute: () => shell,
    path: "/apps/$app/pages/$",
  });
  const signIn = placed(signInRoute, "/sign-in", top);
  const router = createRouter({
    routeTree: top.addChildren([
      shell.addChildren([start, runs, log, inApp, ...pages]),
      signIn,
      ...guests,
    ]),
    history: createMemoryHistory({ initialEntries: [from] }),
    // As the app's router has them (app-routes.tsx).
    context: {
      core,
      readAhead: (identity: Identity) => {
        readAheadFor(router, identity);
      },
    },
    ...navigation(),
  });
  keepNoFailedPreload(router);
  startPagesAtTheirTop(router, "body");
  // The pages' code first, as the app asks for it at once (app-routes.tsx):
  // pointing at a link then starts its read without waiting for its code.
  await Promise.all(
    [...pages, signIn].map(async (page) => {
      await router.loadRouteChunk(page);
    })
  );
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <SidebarProvider>
          <RouterProvider router={router} />
        </SidebarProvider>
      </I18nProvider>
    );
    await router.load();
  });
  await settled();
  // From the start page on: what the shell asked on the way in is behind.
  asked.length = 0;
  return {
    asked,
    router,
    expire: () => {
      expired = true;
    },
    letGo: (name: string) => {
      gates.get(name)?.resolve(true);
    },
  };
};

/** The frame's link that says `text`. */
const link = (text: string): HTMLAnchorElement => {
  const found = [...document.querySelectorAll<HTMLAnchorElement>("nav a")].find(
    (each) => each.textContent === text
  );
  if (found === undefined) {
    throw new TypeError(`No link "${text}"`);
  }
  return found;
};

/** Rests the pointer on the link that says `text`, as a person does. */
const pointAt = (text: string): void => {
  act(() => {
    link(text).dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  });
};

/**
 * Rests the pointer on the link that says `text` until well past the
 * links' wait before reading ahead (the router's 50 ms), on a clock of the
 * test's own, and lets what that would start settle.
 */
const restOn = async (text: string): Promise<void> => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  pointAt(text);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
  vi.useRealTimers();
  await settled();
};

/** Clicks the link that says `text`. */
const open = async (text: string): Promise<void> => {
  await act(async () => {
    link(text).click();
    await Promise.resolve();
  });
  await settled();
};

/** The empty Apps page offers three examples and a New app link. */
const openApps = async (): Promise<void> => {
  await open("Apps");
  await vi.waitFor(() => {
    expect(document.querySelector('a[href="/apps/new"]')).toBeInstanceOf(
      HTMLAnchorElement
    );
  });
};

/** Scrolls `element` down to `to`, as a person does. */
const scrolled = (element: Element, to: number): void => {
  element.scrollTop = to;
  element.dispatchEvent(new Event("scroll"));
};

/** The box of its own that a page scrolls in. */
const box = (): Element => {
  const found = document.querySelector("[data-scrolls-page]");
  if (found === null) {
    throw new TypeError("No box of its own");
  }
  return found;
};

/** Takes the page away. */
const unmounted = (): void => {
  act(() => {
    root?.unmount();
  });
  root = undefined;
  document.body.replaceChildren();
};

describe("going from page to page", () => {
  afterEach(() => {
    unmounted();
    setActiveChat(undefined, "chat");
    vi.restoreAllMocks();
  });

  it("reads a page as its link is pointed at, and shows it on the click without reading again", async () => {
    const { asked } = await shown();
    expect(asked).toStrictEqual([]);
    pointAt("Apps");
    await vi.waitFor(() => {
      expect(asked).toStrictEqual(["apps.overview"]);
    });
    await openApps();
    expect(asked).toStrictEqual(["apps.overview"]);
  });

  it("starts a page at its top, and leaves it where somebody reads while it is read again", async () => {
    const { router } = await shown();
    const toTop = vi.spyOn(Element.prototype, "scrollTo");
    await act(async () => {
      await router.navigate({ to: "/settings/audit" });
    });
    await settled();
    const opened = toTop.mock.calls.length;
    await act(async () => {
      await router.invalidate({ sync: true });
    });
    await settled();
    const reread = toTop.mock.calls.length;
    await act(async () => {
      await router.navigate({ to: "/workflows/runs" });
    });
    await settled();
    expect(opened).toBe(1);
    expect(reread).toBe(opened);
    expect(toTop).toHaveBeenCalledTimes(2);
  });

  it("stands where somebody left a page when they go back to it, and moves nothing beside it", async () => {
    const { router } = await shown();
    const beside = document.querySelector("nav");
    if (beside === null) {
      throw new TypeError("No sidebar");
    }
    scrolled(document.body, 300);
    scrolled(beside, 40);
    await act(async () => {
      await router.navigate({ to: "/settings/audit" });
    });
    await settled();
    const opened = document.body.scrollTop;
    scrolled(beside, 120);
    await act(async () => {
      router.history.back();
      await router.load();
    });
    await settled();
    expect({
      opened,
      back: document.body.scrollTop,
      beside: beside.scrollTop,
    }).toStrictEqual({ opened: 0, back: 300, beside: 120 });
  });

  it("stands where somebody left a page that scrolls in a box of its own", async () => {
    const { router } = await shown();
    const opened = async (to: "/log" | "/settings/audit"): Promise<void> => {
      await act(async () => {
        await router.navigate({ href: to });
      });
      await settled();
    };
    await opened("/log");
    scrolled(box(), 300);
    await opened("/settings/audit");
    await act(async () => {
      router.history.back();
      await router.load();
    });
    await settled();
    const back = box().scrollTop;
    await opened("/settings/audit");
    await opened("/log");
    expect({ back, anew: box().scrollTop }).toStrictEqual({
      back: 300,
      anew: 0,
    });
  });

  it("reads a page again on the click when its read didn't load as its link was pointed at", async () => {
    const { asked } = await shown({ failing: ["apps.overview"] });
    pointAt("Apps");
    await vi.waitFor(() => {
      expect(asked).toStrictEqual(["apps.overview"]);
    });
    await settled();
    await openApps();
    expect(asked).toStrictEqual(["apps.overview", "apps.overview"]);
  });

  it("shows a page whose unawaited read loaded as its link was pointed at without reading again", async () => {
    const { asked, router } = await shown();
    await act(async () => {
      await router.preloadRoute({ to: "/workflows/runs" });
    });
    await settled();
    await act(async () => {
      await router.navigate({ to: "/workflows/runs" });
    });
    await settled();
    expect(asked).toStrictEqual(["workflows.activity"]);
  });

  it("reads a page's unawaited read again on the click when it didn't load as its link was pointed at", async () => {
    const { asked, router } = await shown({ failing: ["workflows.activity"] });
    await act(async () => {
      await router.preloadRoute({ to: "/workflows/runs" });
    });
    await settled();
    expect(asked).toStrictEqual(["workflows.activity"]);
    await act(async () => {
      await router.navigate({ to: "/workflows/runs" });
    });
    await settled();
    expect(asked).toStrictEqual(["workflows.activity", "workflows.activity"]);
  });

  it("reads a page's unawaited read again on the click when a helper of its own handed it on", async () => {
    const { asked, router } = await shown({ failing: ["workflows.runs"] });
    await act(async () => {
      await router.preloadRoute({ to: "/log" });
    });
    await settled();
    expect(asked).toStrictEqual(["workflows.runs"]);
    await act(async () => {
      // SAFETY: a page of this test's tree, which the app's routes don't name.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
      await router.navigate({ to: "/log" as never });
    });
    await settled();
    expect(asked).toStrictEqual(["workflows.runs", "workflows.runs"]);
  });

  it("shows the page's own state when the click comes while a read that then fails is still under way", async () => {
    const { asked, letGo } = await shown({
      failing: ["apps.overview"],
      held: ["apps.overview"],
    });
    pointAt("Apps");
    await vi.waitFor(() => {
      expect(asked).toStrictEqual(["apps.overview"]);
    });
    await open("Apps");
    act(() => {
      letGo("apps.overview");
    });
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("This page is not here");
    });
    expect({
      asked,
      routeError: document.body.textContent.includes("This page didn't load"),
    }).toStrictEqual({ asked: ["apps.overview"], routeError: false });
  });

  it("asks core nothing for a page whose read does more than read until it is opened", async () => {
    const { asked } = await shown();
    pointAt("Inbox");
    pointAt("Audit trail");
    pointAt("Connect Microsoft 365");
    // Pointed at last, so read last: by then the others' turns have come.
    pointAt("Apps");
    await vi.waitFor(() => {
      expect(asked).toContain("apps.overview");
    });
    await settled();
    expect(asked).toStrictEqual(["apps.overview"]);
    // Opened, the Inbox reads what waits, and marks what it shows read.
    await open("Inbox");
    await vi.waitFor(() => {
      expect(asked).toContain("notifications.markRead");
    });
    expect(asked).toContain("waiting.list");
  });

  it("opens the App a guest came for full page, and what is shared with them for any other page", async () => {
    const app = "/apps/00000000-0000-4000-8000-000000000001";
    const { router } = await shown({ who: guest, from: "/apps" });
    const others = router.state.location.pathname;
    await act(async () => {
      await router.navigate({ href: `${app}/pages/notes?tab=2` });
    });

    expect({ others, app: router.state.location.href }).toStrictEqual({
      others: "/guest",
      app: `${app}/full/notes?tab=2`,
    });
  });

  it.each([
    { stays: true, went: [["https://microsoft.test/sign-in"]] },
    { stays: false, went: [] },
  ])(
    "leaves for Microsoft in the page's place, only for someone still there (stays: $stays)",
    async ({ stays, went }) => {
      const replaced = vi
        .spyOn(window.location, "replace")
        .mockImplementation(() => {
          // Never leaves the test's page.
        });
      const { asked, letGo } = await shown({ held: ["connections.start"] });
      await open("Connect Microsoft 365");
      await vi.waitFor(() => {
        expect(asked).toContain("connections.start");
      });
      if (!stays) {
        await openApps();
      }
      act(() => {
        letGo("connections.start");
      });
      await settled();
      expect(replaced.mock.calls).toStrictEqual(went);
    }
  );

  it("forgets no chat and asks nothing as a link is pointed at once the session ran out", async () => {
    const asks = vi.spyOn(globalThis, "fetch");
    const { asked, expire } = await shown();
    setActiveChat("chat-1", "chat");
    expire();
    // The shell sends a link's read to sign in again, which isn't read ahead.
    await restOn("Apps");
    expect({
      asked,
      fetched: asks.mock.calls,
      chat: activeChat(),
    }).toStrictEqual({ asked: [], fetched: [], chat: "chat-1" });
  });

  it("reads nothing ahead for Grasp's staff, whose every read core audits", async () => {
    const { asked } = await shown({ who: staff });
    await restOn("Apps");
    expect(asked).toStrictEqual([]);
    // Opened, the page is read as it is for anyone.
    await openApps();
    expect(asked).toStrictEqual(["apps.overview"]);
  });
});

/**
 * The browser's view transitions, as a browser that has them starts them:
 * each one's types noted (none, started without), its change made at
 * once. Reduced motion is on while `reduced()` says so. `types` false: a
 * browser that has view transitions but not their types (Safari 18.0).
 */
const browserTransitions = (
  reduced: () => boolean,
  types = true
): (readonly string[] | undefined)[] => {
  const started: (readonly string[] | undefined)[] = [];
  // The router asks `window.CSS`, a new one on each read in happy-dom:
  // the one this file sees, every time.
  vi.spyOn(window, "CSS", "get").mockReturnValue(CSS);
  vi.spyOn(CSS, "supports").mockImplementation(
    (condition: string) =>
      types && condition === "selector(:active-view-transition-type(a))"
  );
  vi.spyOn(window, "matchMedia").mockImplementation(
    (query: string) =>
      // SAFETY: only `matches` is read of a media query list here.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
      ({
        matches: reduced() && query === "(prefers-reduced-motion: reduce)",
      }) as MediaQueryList
  );
  Reflect.set(
    document,
    "startViewTransition",
    (
      options:
        | { update: () => Promise<void>; types?: string[] }
        | (() => Promise<void>)
    ) => {
      const update = typeof options === "function" ? options : options.update;
      started.push(typeof options === "function" ? undefined : options.types);
      const done = update();
      return { updateCallbackDone: done, ready: done, finished: done };
    }
  );
  return started;
};

/** A chat's start, the Apps page with a search of its own, and an App with its routes, under the app's router settings. */
const twoPages = async () => {
  const top = createRootRoute({ component: Outlet });
  const router = createRouter({
    routeTree: top.addChildren([
      createRoute({
        getParentRoute: () => top,
        path: "/",
        component: () => <p>Chat</p>,
      }),
      createRoute({
        getParentRoute: () => top,
        path: "/apps",
        validateSearch: (search: Record<string, unknown>) => ({
          tab: typeof search.tab === "string" ? search.tab : undefined,
        }),
        component: () => <p>Apps</p>,
      }),
      createRoute({
        getParentRoute: () => top,
        path: "/apps/$app",
        component: () => <p>An App</p>,
      }),
      createRoute({
        getParentRoute: () => top,
        path: "/apps/$app/pages/$",
        component: () => <p>A page of an App</p>,
      }),
      createRoute({
        getParentRoute: () => top,
        path: "/apps/new",
        component: () => <p>A new App</p>,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
    ...navigation(),
  });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(<RouterProvider router={router} />);
    await router.load();
  });
  await settled();
  return router;
};

describe("a page arriving", () => {
  afterEach(() => {
    unmounted();
    Reflect.deleteProperty(document, "startViewTransition");
    vi.restoreAllMocks();
  });

  it("fades the first page in on the frame, then each page it goes to, back too, but not a change of search alone, nor anything under reduced motion", async () => {
    let reduced = false;
    const started = browserTransitions(() => reduced);
    const router = await twoPages();
    await act(async () => {
      await router.navigate({ to: "/apps" });
    });
    await act(async () => {
      await router.navigate({ to: "/apps", search: { tab: "shared" } });
    });
    // Back to the Apps page without its search, then back to the chat's start.
    act(() => {
      router.history.back();
    });
    await settled();
    act(() => {
      router.history.back();
    });
    await settled();
    expect(document.body.textContent).toBe("Chat");
    expect(started).toStrictEqual([[], [], []]);

    reduced = true;
    await act(async () => {
      await router.navigate({ to: "/apps" });
    });
    await settled();
    expect(document.body.textContent).toBe("Apps");
    expect(started).toHaveLength(3);
  });

  it("opens an App from another page with no fade, its canvas gliding down itself, but fades between its own routes and out of it", async () => {
    const started = browserTransitions(() => false);
    const router = await twoPages();
    // Those started since the first page faded in.
    const first = started.length;
    const went = async (to: string) => {
      act(() => {
        router.history.push(to);
      });
      await settled();
      return started.length - first;
    };
    const fromChat = await went("/apps/desk");
    const ownRoute = await went("/apps/desk/pages/orders");
    const anotherApp = await went("/apps/ledger");
    const back = await went("/apps");
    const fromApps = await went("/apps/desk/pages/orders");
    const newApp = await went("/apps/new");

    expect({
      fromChat,
      ownRoute,
      anotherApp,
      back,
      fromApps,
      newApp,
    }).toStrictEqual({
      fromChat: 0,
      ownRoute: 1,
      anotherApp: 1,
      back: 2,
      fromApps: 2,
      newApp: 3,
    });
  });

  it("starts none in a browser that has view transitions but not their types, where none could leave out a change of search or reduced motion", async () => {
    const started = browserTransitions(() => true, false);
    const router = await twoPages();
    await act(async () => {
      await router.navigate({ to: "/apps" });
    });
    await act(async () => {
      await router.navigate({ to: "/apps", search: { tab: "shared" } });
    });
    await settled();

    expect({ shown: document.body.textContent, started }).toStrictEqual({
      shown: "Apps",
      started: [],
    });
  });
});
