import { authErrors } from "@grasp-os/shared/errors";
// @vitest-environment happy-dom
import type { ProjectSummary } from "@grasp-os/shared/projects";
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
import { afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";

import { activeChat, setActiveChat } from "./chat/active-chat.ts";
import { navigation, readAheadFor } from "./navigation.ts";
import { Route as connectMicrosoftRoute } from "./routes/_shell.connect-microsoft.tsx";
import { Route as inboxRoute } from "./routes/_shell.inbox.tsx";
import { Route as projectsRoute } from "./routes/_shell.projects.index.tsx";
import { Route as auditRoute } from "./routes/_shell.settings.audit.tsx";
import { Route as signInRoute } from "./routes/sign-in.tsx";

// Going from page to page with the app's router settings, against core
// faked as the pages reach it over RPC: pointing at a link reads its page
// before the click, and the click then shows it without asking core
// again. A page whose read does more than read (the Inbox marks what it
// shows read and audits everyone's outcomes, Settings › Audit audits each
// search, Connect Microsoft starts a sign-in, the sign-in page forgets the
// last person's chats) asks core nothing while it is only pointed at, and
// does what it does once it is opened. A read that failed as its link was
// pointed at is read again on the click; Grasp's staff read nothing
// ahead, as core audits every read of theirs as a page they viewed.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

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

const launch: ProjectSummary = {
  id: "project-1",
  name: "Spring launch",
  description: "Ship the spring range",
  icon: "folder",
  role: "builder",
  counts: { apps: 0, workflows: 0, connections: 0 },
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
      <Link to="/projects">Projects</Link>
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

/**
 * The app's pages under a frame of links to them, from an empty start
 * page, signed in as `who`, with core faked: every call the pages make,
 * by name, in order; each of `failing` refused once. `expire` ends the
 * session under the page, as one that ran out meanwhile.
 */
const shown = async ({
  who = admin,
  failing = [],
}: { who?: Identity; failing?: string[] } = {}) => {
  const asked: string[] = [];
  const toFail = new Set(failing);
  const answers: Record<string, () => unknown> = {
    "projects.list": () => [launch],
    "waiting.list": () => feed,
    "notifications.markRead": () => null,
    "unknownOutcomes.listAll": () => [],
    // Nobody signed in any more, as core says it once a session ended.
    "session.whoami": () => {
      throw authErrors.create("auth.unauthenticated");
    },
  };
  // Each call is noted; one the test doesn't answer is refused.
  const session = new Proxy(
    {},
    {
      get: (_, part) =>
        new Proxy(
          {},
          {
            get: (__, method) => async () => {
              const name = `${String(part)}.${String(method)}`;
              asked.push(name);
              await Promise.resolve();
              const answer = answers[name];
              if (answer === undefined || toFail.delete(name)) {
                throw new Error("Not in this test");
              }
              return answer();
            },
          }
        ),
    }
  );
  const core = {
    withSession: async <T,>(
      action: (given: typeof session) => Promise<T>
    ): Promise<T> => await action(session),
    // How the sign-in page asks whether core answers, and how people sign in.
    api: async () => {
      asked.push("api");
      await Promise.resolve();
      return {
        ping: async () => await Promise.resolve("pong"),
        signInOptions: async () => await Promise.resolve([]),
        guestSignIn: async () => await Promise.resolve(false),
      };
    },
    person: async () => await Promise.resolve(who),
  };
  let expired = false;
  const top = createRootRoute({ component: Frame });
  // The shell's part: who is signed in, in each page's context, and to
  // sign in again once the session ran out, as the shell sends them.
  const shell = createRoute({
    getParentRoute: () => top,
    id: "_shell",
    beforeLoad: ({ location }) => {
      if (expired) {
        // oxlint-disable-next-line typescript/only-throw-error -- the router redirects on a thrown redirect
        throw redirect({
          to: "/sign-in",
          search: { returnTo: location.href },
        });
      }
      return { identity: who };
    },
  });
  const start = createRoute({ getParentRoute: () => shell, path: "/" });
  const pages = [
    placed(projectsRoute, "/projects/", shell),
    placed(inboxRoute, "/inbox", shell),
    placed(auditRoute, "/settings/audit", shell),
    placed(connectMicrosoftRoute, "/connect-microsoft", shell),
  ];
  const signIn = placed(signInRoute, "/sign-in", top);
  const router = createRouter({
    routeTree: top.addChildren([shell.addChildren([start, ...pages]), signIn]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
    context: { core },
    ...navigation,
  });
  // The pages' code first, as the app asks for it at once (app-routes.tsx):
  // pointing at a link then starts its read without waiting for its code.
  await Promise.all(
    [...pages, signIn].map(async (page) => {
      await router.loadRouteChunk(page);
    })
  );
  // Who is signed in, as the app learns it as it starts (app-routes.tsx).
  await readAheadFor(router, core);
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
  return {
    asked,
    expire: () => {
      expired = true;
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
 * Lets the links' wait before reading ahead (the router's 50 ms) run out,
 * and what it would start settle: a timer set after theirs, for longer,
 * fires after theirs.
 */
const pastReadAhead = async (): Promise<void> => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, 100);
    await promise;
  });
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

/** Takes the page away. */
const unmounted = (): void => {
  act(() => {
    root?.unmount();
  });
  root = undefined;
  document.body.replaceChildren();
};

describe("going from page to page", () => {
  // The pages' own files load once, before the first test's clock starts.
  beforeAll(async () => {
    await shown();
    unmounted();
  }, 60_000);

  afterEach(() => {
    unmounted();
    vi.restoreAllMocks();
  });

  it("reads a page as its link is pointed at, and shows it on the click without reading again", async () => {
    const { asked } = await shown();
    expect(asked).toStrictEqual([]);
    pointAt("Projects");
    await vi.waitFor(() => {
      expect(asked).toStrictEqual(["projects.list"]);
    });
    await open("Projects");
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("Spring launch");
    });
    expect(asked).toStrictEqual(["projects.list"]);
  });

  it("reads a page again on the click when its read failed as its link was pointed at", async () => {
    const { asked } = await shown({ failing: ["projects.list"] });
    pointAt("Projects");
    await vi.waitFor(() => {
      expect(asked).toStrictEqual(["projects.list"]);
    });
    await settled();
    await open("Projects");
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("Spring launch");
    });
    expect(asked).toStrictEqual(["projects.list", "projects.list"]);
  });

  it("asks core nothing for a page whose read does more than read until it is opened", async () => {
    const { asked } = await shown();
    pointAt("Inbox");
    pointAt("Audit trail");
    pointAt("Connect Microsoft 365");
    // Pointed at last, so read last: by then the others' turns have come.
    pointAt("Projects");
    await vi.waitFor(() => {
      expect(asked).toContain("projects.list");
    });
    await settled();
    expect(asked).toStrictEqual(["projects.list"]);
    // Opened, the Inbox reads what waits, and marks what it shows read.
    await open("Inbox");
    await vi.waitFor(() => {
      expect(asked).toContain("notifications.markRead");
    });
    expect(asked).toContain("waiting.list");
    expect(asked).toContain("unknownOutcomes.listAll");
  });

  it("forgets no chat and asks nothing as a link is pointed at once the session ran out", async () => {
    const asks = vi.spyOn(globalThis, "fetch");
    const { asked, expire } = await shown();
    setActiveChat("chat-1");
    expire();
    // The shell sends a link's read to sign in again, which isn't read ahead.
    pointAt("Projects");
    await pastReadAhead();
    expect({
      asked,
      fetched: asks.mock.calls,
      chat: activeChat(),
    }).toStrictEqual({
      asked: [],
      fetched: [],
      chat: "chat-1",
    });
  });

  it("reads nothing ahead for Grasp's staff, whose every read core audits", async () => {
    const { asked } = await shown({ who: staff });
    pointAt("Projects");
    await pastReadAhead();
    expect(asked).toStrictEqual([]);
    // Opened, the page is read as it is for anyone.
    await open("Projects");
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("Spring launch");
    });
    expect(asked).toStrictEqual(["projects.list"]);
  });
});
