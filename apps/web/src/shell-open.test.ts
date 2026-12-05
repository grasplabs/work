// @vitest-environment happy-dom
import type { CoreApi, Identity } from "@grasp-os/shared/rpc";
import {
  createMemoryHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { RpcSession, RpcTarget } from "capnweb";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { CoreConnection } from "./core-connection.ts";
import { Route as ProjectsRoute } from "./routes/_shell.projects.index.tsx";
import { Route as ShellRoute } from "./routes/_shell.tsx";

// A tab opened on a page of the shell, cold: the tab's connection to core
// opens, the shell finds out who is signed in and whether the company's
// onboarding is behind it, and the page reads its data. Core is a real
// Cap'n Web session over a socket in memory that takes `oneWayMs` each
// way, so what the page waits for is the library's own round trips. How
// it could go wrong, each tried below: round trips one after another
// before the page's first read; who is signed in asked more than once; the
// page held until the AI providers' listing answers; the providers read
// for someone who never sees their banner; the onboarding's hold lost.

/** How long a message takes from the page to core, or back. */
const oneWayMs = 20;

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
  role: Identity["role"];
  /** Whether the onboarding is behind the company; a failure throws. */
  behind: () => boolean;
  /** How long core takes over the AI providers' listing. */
  providersMs: number;
}

/** What core was asked, and when (ms after the tab opened). */
type Asked = { call: string; at: number }[];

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
    return this;
  }

  whoami(): Identity {
    this.#note("whoami");
    return person(this.#core.role);
  }

  get onboarding(): CoreSide {
    return this.#in("onboarding");
  }

  get aiProviders(): CoreSide {
    return this.#in("aiProviders");
  }

  /** The Projects page's, as any page's read. */
  get projects(): CoreSide {
    return this.#in("projects");
  }

  behind(): boolean {
    this.#note("onboarding.behind");
    return this.#core.behind();
  }

  async list(): Promise<unknown> {
    this.#note(`${this.#namespace}.list`);
    if (this.#namespace === "projects") {
      return await Promise.resolve([]);
    }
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
}

/**
 * Opens a tab on `path` against `core`, cold, through the shell's own
 * route and the Projects page's under it: what core was asked and when,
 * when the page could show, and where the tab ended up.
 */
const openTab = async (core: Core, path = "/projects") => {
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
  });
  const root = createRootRouteWithContext<{ core: CoreConnection }>()();
  const { beforeLoad: check, loader: shellLoader } = ShellRoute.options;
  const { loader: pageLoader } = ProjectsRoute.options;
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
        path: "/projects",
        loader: async (): Promise<unknown> =>
          // SAFETY: what the page's loader reads: the tab's connection.
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
          await pageLoader({ context: { core: connection } } as never),
      }),
    ]),
    createRoute({ getParentRoute: () => root, path: "/setup" }),
    createRoute({ getParentRoute: () => root, path: "/waiting" }),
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
  await vi.advanceTimersByTimeAsync(core.providersMs + 1000);
  await loading;
  const shellData: unknown = router.state.matches.find(
    ({ routeId }) => routeId === "/_shell"
  )?.loaderData;
  return {
    asked,
    /** When the page's own read reached core, in round trips after the tab opened. */
    pageReadAfter:
      ((asked.find(({ call }) => call === "projects.list")?.at ?? Number.NaN) -
        oneWayMs) /
      (2 * oneWayMs),
    shownAt,
    at: router.state.location.pathname,
    shellData,
    whoami: asked.filter(({ call }) => call === "whoami").length,
  };
};

describe("a tab opened on a page of the shell", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("sends the page's read one round trip after it opens, asking who is signed in and the onboarding in that one", async () => {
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
      first: ["authenticate", "onboarding.behind", "whoami"],
      at: "/projects",
    });
  });

  it("shows an admin's page without waiting for the AI providers' listing, which is read beside the page's own, and a member's reads none", async () => {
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

    const providersAsked = admin.asked.find(
      ({ call }) => call === "aiProviders.list"
    )?.at;
    expect({
      // Shown as the page's read came back, one round trip after it left.
      shownAt: admin.shownAt,
      providersBesidePage:
        providersAsked ===
        admin.asked.find(({ call }) => call === "projects.list")?.at,
      providersStillOut:
        admin.shownAt !== undefined &&
        providersAsked !== undefined &&
        admin.shownAt < providersAsked + providersMs,
      handed:
        typeof admin.shellData === "object" &&
        admin.shellData !== null &&
        "providers" in admin.shellData &&
        admin.shellData.providers instanceof Promise,
      member: member.asked.some(({ call }) => call === "aiProviders.list"),
    }).toMatchObject({
      shownAt: 4 * oneWayMs,
      providersBesidePage: true,
      providersStillOut: true,
      handed: true,
      member: false,
    });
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
      "/projects",
    ]);
  });
});
