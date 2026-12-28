// @vitest-environment happy-dom
import { authErrors } from "@grasp-os/shared/errors";
import type { CoreApi, Identity } from "@grasp-os/shared/rpc";
import {
  createMemoryHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { RpcSession, RpcTarget } from "capnweb";
import type { RpcStub } from "capnweb";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { CoreConnection, loadCoreStatus } from "./core/core-connection.ts";
import { Route as AppsRoute } from "./routes/_shell.apps.index.tsx";
import { Route as ShellRoute } from "./routes/_shell.tsx";
import { Route as WaitingRoute } from "./routes/waiting.tsx";

// A tab opened on a page of the shell, cold: the tab's connection to core
// opens, the shell finds out who is signed in and whether the company's
// onboarding is behind it, and the page reads its data. Core is a real
// Cap'n Web session over a socket in memory that takes `oneWayMs` each
// way, so what the page waits for is the library's own round trips. How
// it could go wrong, each tried below: round trips one after another
// before the page's first read; who is signed in asked more than once; the
// frame's own reads (the AI providers' listing, the organization's name,
// the chats' first page, the chat's models) sent after the page's rather
// than beside it, or the page shown before they answered, so they pop in
// after it; the providers read for someone who never sees their banner;
// the chats followed for the frame let go of before it shows, however
// late, or tried again for a frame that never shows; the onboarding's hold lost, or
// passed because asking again failed; a first answer of the onboarding
// that never came waited on again on every page; the onboarding asked on
// a page that doesn't need it (each call of Grasp's staff is in the
// client's audit log); a tab nobody is signed in on failing unheard.

/** How long a message takes from the page to core, or back. */
const oneWayMs = 20;

const minute = 60_000;

const person = (role: Identity["role"]): Identity => ({
  userId: "user-ann",
  email: "ann@acme.test",
  name: "Ann",
  role,
  teams: [],
  staff: false,
  expiresAt: "2099-01-01T00:00:00.000Z",
});

/** How core answers: who is signed in, the onboarding, the listing's time. */
interface Core {
  /** Who is signed in; nobody when not given. */
  role?: Identity["role"];
  /** Whether the onboarding is behind the company; a failure throws. */
  behind: () => boolean | Promise<boolean>;
  /** How long core takes over the AI providers' listing. */
  providersMs: number;
  /** Whether core refuses to follow the person's chats, at once, as on a fault of its own. */
  chatsFail?: boolean;
  /** Whether core lets go of the chats it follows as soon as it starts, before their first page. */
  chatsDropped?: boolean;
}

/** What core was asked, and when (ms after the tab opened). */
type Asked = { call: string; at: number }[];

/** Each tab's connection, ended as its test ends, which lets go of what it followed. */
const connections: CoreConnection[] = [];

/** One end of a socket in memory, each message there `oneWayMs` after it left. */
const socketEnd = () => {
  const inbox: string[] = [];
  let waiting: PromiseWithResolvers<string> | undefined;
  return {
    deliver: (message: string): void => {
      setTimeout(() => {
        if (waiting === undefined) {
          inbox.push(message);
          return;
        }
        waiting.resolve(message);
        waiting = undefined;
      }, oneWayMs);
    },
    receive: async (): Promise<string> => {
      const next = inbox.shift();
      if (next !== undefined) {
        return next;
      }
      waiting = Promise.withResolvers<string>();
      return await waiting.promise;
    },
  };
};

/** One side of a socket in memory: what it sends arrives at `theirs`. */
const sideOf = (
  mine: ReturnType<typeof socketEnd>,
  theirs: ReturnType<typeof socketEnd>
) => ({
  send: (message: string): void => {
    theirs.deliver(message);
  },
  receive: async (): Promise<string> => await mine.receive(),
  abort: (): void => {
    // Never dropped here.
  },
});

const socketPair = () => {
  const toPage = socketEnd();
  const toCore = socketEnd();
  return { page: sideOf(toPage, toCore), core: sideOf(toCore, toPage) };
};

/**
 * Core's side of one connection, as Cap'n Web serves a target's prototype
 * methods and getters: the person's session, and each namespace the shell
 * and the page reach on it (`namespace`), noting each call as it comes.
 */
class CoreSide extends RpcTarget {
  readonly #core: Core;
  readonly #note: (call: string) => void;
  readonly #namespace: string;

  constructor(core: Core, note: (call: string) => void, namespace = "") {
    super();
    this.#core = core;
    this.#note = note;
    this.#namespace = namespace;
  }

  #in(namespace: string): CoreSide {
    return new CoreSide(this.#core, this.#note, namespace);
  }

  authenticate(): this {
    this.#note("authenticate");
    if (this.#core.role === undefined) {
      throw authErrors.create("auth.unauthenticated");
    }
    return this;
  }

  whoami(): Identity {
    this.#note("whoami");
    return person(this.#core.role ?? "user");
  }

  get onboarding(): CoreSide {
    return this.#in("onboarding");
  }

  get aiProviders(): CoreSide {
    return this.#in("aiProviders");
  }

  /** The Apps page's, as any page's read. */
  get apps(): CoreSide {
    return this.#in("apps");
  }

  get organization(): CoreSide {
    return this.#in("organization");
  }

  get chats(): CoreSide {
    return this.#in("chats");
  }

  get(): unknown {
    this.#note(`${this.#namespace}.get`);
    return {
      name: "Acme",
      timeZone: "UTC",
      dataRegion: "eu",
      signInDomains: [],
      inbox: null,
      logo: null,
    };
  }

  /**
   * The person's list of chats: its first page pushed at once, and the
   * page's callback kept, as core keeps it while it follows.
   */
  watchList(onUpdate: RpcStub<(update: unknown) => unknown>): CoreSide {
    this.#note(`${this.#namespace}.watchList`);
    if (this.#core.chatsFail === true) {
      throw new Error("Core couldn't follow the chats just now.");
    }
    if (this.#core.chatsDropped === true) {
      // The page's callback not kept: let go of as the call returns.
      return this.#in("chatsHold");
    }
    const kept = onUpdate.dup();
    void kept({
      kind: "first",
      chats: [],
      archived: 0,
      searchComplete: true,
    });
    return this.#in("chatsHold");
  }

  /** The models a question may name: none, as before an AI provider. */
  offered(): unknown {
    this.#note(`${this.#namespace}.offered`);
    return { models: [], efforts: {} };
  }

  /** The hold on the list, let go of as the page stops following it. */
  release(): void {
    this.#note(`${this.#namespace}.release`);
  }

  endedBy(): null {
    this.#note(`${this.#namespace}.endedBy`);
    return null;
  }

  async behind(): Promise<boolean> {
    this.#note("onboarding.behind");
    return await this.#core.behind();
  }

  async overview(): Promise<unknown[]> {
    this.#note(`${this.#namespace}.overview`);
    return await Promise.resolve([]);
  }

  async list(): Promise<unknown> {
    this.#note(`${this.#namespace}.list`);
    const { promise, resolve } = Promise.withResolvers<null>();
    setTimeout(() => {
      resolve(null);
    }, this.#core.providersMs);
    await promise;
    return { source: "grasp", providers: [] };
  }

  ping(): string {
    this.#note("ping");
    return "pong";
  }

  signInOptions(): never[] {
    this.#note("signInOptions");
    return [];
  }

  guestSignIn(): boolean {
    this.#note("guestSignIn");
    return false;
  }

  frontendBuild(): string {
    this.#note("frontendBuild");
    return "index-B3xk9aQ1.js";
  }
}

/**
 * Opens a tab on `path` against `core`, cold, through the shell's own
 * route and the Apps page's under it, and the wait's: what core was
 * asked and when, when the page could show, and where the tab ended up;
 * and the tab's router and connection, to go on with. Its connection asks
 * whether the onboarding is behind the company as it opens unless `shell`
 * is false, as the app's does on a page outside the shell
 * (app-routes.tsx).
 */
const openTab = async (
  core: Core,
  { path = "/apps", shell: onShell = true, settleMs = 1000 } = {}
) => {
  const asked: Asked = [];
  const opened = Date.now();
  const note = (call: string): void => {
    asked.push({ call, at: Date.now() - opened });
  };
  const connection = new CoreConnection({
    onSessionEnded: () => {
      // Nobody signs out here.
    },
    connect: () => {
      const socket = socketPair();
      // oxlint-disable-next-line no-new -- the session serves core's side
      new RpcSession(socket.core, new CoreSide(core, note));
      return new RpcSession<CoreApi>(socket.page).getRemoteMain();
    },
    watchPage: () => {
      // The page never comes back here.
    },
    clock: { now: () => Date.now(), visible: () => true },
    asksOnboarding: () => onShell,
  });
  connections.push(connection);
  const root = createRootRouteWithContext<{ core: CoreConnection }>()();
  const { beforeLoad: check, loader: shellLoader } = ShellRoute.options;
  const { loader: pageLoader } = AppsRoute.options;
  const { beforeLoad: waitingCheck } = WaitingRoute.options;
  if (typeof shellLoader !== "function" || typeof pageLoader !== "function") {
    throw new TypeError("The shell and the page read with a loader.");
  }
  // The shell's own `beforeLoad` and loader, and the page's, each handed
  // what it reads of its options.
  const shell = createRoute({
    getParentRoute: () => root,
    id: "_shell",
    beforeLoad: async ({ context, location }): Promise<unknown> =>
      // SAFETY: what the shell's check reads of its options: the router's
      // context, and where the person is going.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
      await check?.({ context, location } as never),
    loader: ({ context, cause }): unknown =>
      // SAFETY: what the shell's loader reads: the context its
      // `beforeLoad` made, and why it loads.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
      shellLoader({ context, cause } as never),
  });
  const routeTree = root.addChildren([
    shell.addChildren([
      createRoute({
        getParentRoute: () => shell,
        path: "/apps",
        loader: async (): Promise<unknown> =>
          // SAFETY: what the page's loader reads: the tab's connection.
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
          await pageLoader({ context: { core: connection } } as never),
      }),
      createRoute({ getParentRoute: () => shell, path: "/" }),
    ]),
    createRoute({ getParentRoute: () => root, path: "/setup" }),
    createRoute({
      getParentRoute: () => root,
      path: "/waiting",
      beforeLoad: async (): Promise<unknown> =>
        // SAFETY: what the wait's check reads: the tab's connection.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
        await waitingCheck?.({ context: { core: connection } } as never),
    }),
  ]);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
    context: { core: connection },
  });
  let shownAt: number | undefined;
  const loading = (async () => {
    await router.load();
    shownAt = Date.now() - opened;
  })();
  await vi.advanceTimersByTimeAsync(core.providersMs + settleMs);
  await loading;
  return {
    asked,
    /** When the page's own read reached core, in round trips after the tab opened. */
    pageReadAfter:
      ((asked.find(({ call }) => call === "apps.overview")?.at ?? Number.NaN) -
        oneWayMs) /
      (2 * oneWayMs),
    shownAt,
    at: router.state.location.pathname,
    whoami: asked.filter(({ call }) => call === "whoami").length,
    router,
    connection,
  };
};

/**
 * Goes on to `to` in `tab`, or as the wait's own look again does
 * (`invalidate`) when not given: what core was asked on the way, how long
 * it took, and where the tab ended up.
 */
const goOn = async (
  tab: Awaited<ReturnType<typeof openTab>>,
  to?: "/" | "/apps"
) => {
  const from = tab.asked.length;
  const started = Date.now();
  let tookMs: number | undefined;
  const going = (async () => {
    await (to === undefined
      ? tab.router.invalidate()
      : tab.router.navigate({ to }));
    tookMs = Date.now() - started;
  })();
  await vi.advanceTimersByTimeAsync(10_000);
  await going;
  return {
    asked: tab.asked.slice(from).map(({ call }) => call),
    tookMs,
    at: tab.router.state.location.pathname,
  };
};

describe("a tab opened on a page of the shell", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    for (const connection of connections.splice(0)) {
      connection.end("signed-out");
    }
    vi.useRealTimers();
  });

  it("sends the page's read one round trip after it opens, asking who is signed in, the onboarding and the build core serves in that one", async () => {
    const opened = await openTab({
      role: "user",
      behind: () => true,
      providersMs: 0,
    });

    expect({
      pageReadAfter: opened.pageReadAfter,
      whoami: opened.whoami,
      first: opened.asked
        .filter(({ at }) => at === oneWayMs)
        .map(({ call }) => call)
        .toSorted(),
      at: opened.at,
    }).toStrictEqual({
      pageReadAfter: 1,
      whoami: 1,
      first: ["authenticate", "frontendBuild", "onboarding.behind", "whoami"],
      at: "/apps",
    });
  });

  it("reads the frame's own beside the page's, in the same round trip, and shows an admin's page once the AI providers' listing is in too, and a member's reads no listing", async () => {
    const providersMs = 500;
    const admin = await openTab({
      role: "admin",
      behind: () => true,
      providersMs,
    });
    const member = await openTab({
      role: "user",
      behind: () => true,
      providersMs,
    });

    const sentWith = (tab: typeof admin, call: string): number | undefined =>
      tab.asked.find((asked) => asked.call === call)?.at;
    const pageAt = sentWith(admin, "apps.overview");
    expect({
      beside: [
        "aiProviders.list",
        "organization.get",
        "chats.watchList",
        "chats.offered",
      ].map((call) => sentWith(admin, call) === pageAt),
      // Shown as the listing came back, one way after core answered it.
      shownAt: admin.shownAt,
      member: member.asked.some(({ call }) => call === "aiProviders.list"),
      memberShownAt: member.shownAt,
    }).toStrictEqual({
      beside: [true, true, true, true],
      shownAt: (pageAt ?? Number.NaN) + providersMs + oneWayMs,
      member: false,
      // The page, the name, the chats and the models each one round trip.
      memberShownAt: 4 * oneWayMs,
    });
  });

  it("keeps following the chats it followed for the frame until the frame shows, however late, asking core once", async () => {
    const tab = await openTab({
      role: "user",
      behind: () => true,
      providersMs: 0,
    });

    // Longer than anything the frame may wait for before it shows.
    await vi.advanceTimersByTimeAsync(minute);

    expect(
      tab.asked
        .map(({ call }) => call)
        .filter((call) => call.startsWith("chats"))
    ).toStrictEqual(["chats.watchList", "chats.offered"]);
  });

  it("shows the page as soon as core refused to follow the chats, not after a read's whole time, and asks no more for a frame that never shows", async () => {
    const tab = await openTab(
      { role: "user", behind: () => true, providersMs: 0, chatsFail: true },
      { settleMs: minute }
    );

    expect({
      // The page, the name, the chats' refusal and the models each one round trip.
      shownAt: tab.shownAt,
      followed: tab.asked.filter(({ call }) => call === "chats.watchList")
        .length,
    }).toStrictEqual({ shownAt: 4 * oneWayMs, followed: 1 });
  });

  it("shows the page as soon as core let go of the chats before their first page, not after a read's whole time, and asks no more for a frame that never shows", async () => {
    const tab = await openTab(
      { role: "user", behind: () => true, providersMs: 0, chatsDropped: true },
      { settleMs: minute }
    );

    expect({
      shownAt: tab.shownAt,
      followed: tab.asked.filter(({ call }) => call === "chats.watchList")
        .length,
    }).toStrictEqual({ shownAt: 4 * oneWayMs, followed: 1 });
  });

  it("holds an admin at the setup and a member at the wait while the onboarding isn't behind the company, and nobody when core can't say", async () => {
    const admin = await openTab({
      role: "admin",
      behind: () => false,
      providersMs: 0,
    });
    const member = await openTab({
      role: "user",
      behind: () => false,
      providersMs: 0,
    });
    const failing = await openTab({
      role: "user",
      behind: () => {
        throw new Error("The onboarding can't be read.");
      },
      providersMs: 0,
    });

    expect([admin.at, member.at, failing.at]).toStrictEqual([
      "/setup",
      "/waiting",
      "/apps",
    ]);
  });

  it("asks core afresh on the next page when the onboarding's first answer never came, waiting on it no more", async () => {
    let asks = 0;
    const tab = await openTab(
      {
        role: "user",
        behind: async () => {
          asks += 1;
          return await (asks === 1
            ? Promise.withResolvers<boolean>().promise
            : Promise.resolve(true));
        },
        providersMs: 0,
      },
      { settleMs: 6000 }
    );

    const next = await goOn(tab, "/");

    expect({ first: tab.router.state.location.pathname, next }).toMatchObject({
      // Core couldn't say in time: nobody held.
      first: "/",
      next: {
        asked: ["onboarding.behind"],
        tookMs: 2 * oneWayMs,
        at: "/",
      },
    });
  });

  it("holds an admin whose company's onboarding core said isn't behind it, when asking again fails", async () => {
    let asks = 0;
    const tab = await openTab({
      role: "admin",
      behind: () => {
        asks += 1;
        if (asks === 1) {
          return false;
        }
        throw new Error("The onboarding can't be read.");
      },
      providersMs: 0,
    });

    expect(tab.at).toBe("/setup");
  });

  it("lets an admin in from the setup, and a member in from the wait as it looks again, once the onboarding is behind the company, finished in another tab", async () => {
    let behind = false;
    const core = (role: Identity["role"]): Core => ({
      role,
      behind: () => behind,
      providersMs: 0,
    });
    const admin = await openTab(core("admin"));
    const member = await openTab(core("user"));
    const held = [admin.at, member.at];
    behind = true;

    const fromSetup = await goOn(admin, "/");
    const fromWait = await goOn(member);

    expect({ held, went: [fromSetup.at, fromWait.at] }).toStrictEqual({
      held: ["/setup", "/waiting"],
      went: ["/", "/"],
    });
  });

  it("asks nothing of the onboarding as it opens on a page outside the shell, and tells a page nobody is signed in on how people sign in, with nothing left unheard", async () => {
    const unheard: unknown[] = [];
    const hear = (reason: unknown): void => {
      unheard.push(reason);
    };
    process.on("unhandledRejection", hear);
    try {
      const outside = await openTab(
        { role: "user", behind: () => true, providersMs: 0 },
        { path: "/setup", shell: false }
      );
      const nobody = await openTab(
        { behind: () => true, providersMs: 0 },
        { path: "/setup", shell: false }
      );
      const outsideStatus = loadCoreStatus(outside.connection);
      const nobodyStatus = loadCoreStatus(nobody.connection);
      await vi.advanceTimersByTimeAsync(1000);

      expect({
        outside: await outsideStatus,
        outsideAsked: outside.asked.map(({ call }) => call).toSorted(),
        nobody: await nobodyStatus,
        nobodyAsked: nobody.asked.map(({ call }) => call).toSorted(),
        unheard,
      }).toStrictEqual({
        outside: {
          connected: true,
          signInOptions: [],
          guestSignIn: false,
          identity: person("user"),
        },
        outsideAsked: [
          "authenticate",
          "frontendBuild",
          "guestSignIn",
          "ping",
          "signInOptions",
          "whoami",
        ],
        nobody: {
          connected: true,
          signInOptions: [],
          guestSignIn: false,
          identity: undefined,
        },
        nobodyAsked: [
          "authenticate",
          "frontendBuild",
          "guestSignIn",
          "ping",
          "signInOptions",
        ],
        unheard: [],
      });
    } finally {
      process.off("unhandledRejection", hear);
    }
  });
});
