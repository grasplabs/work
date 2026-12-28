// @vitest-environment happy-dom

import { setImmediate as nextTurn } from "node:timers/promises";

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
  useRouterState,
} from "@tanstack/react-router";
import type { AnyRoute } from "@tanstack/react-router";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { WorkKnowledgeTab } from "../brain/work-knowledge.tsx";
import { CoreConnection } from "../core/core-connection.ts";
import { loadFromCore } from "../core/load-from-core.tsx";
import type { Loaded } from "../core/load-from-core.tsx";
import { coreStandIn } from "../testing/test-core.ts";
import { wordsOf } from "../testing/test-words.ts";
import { InFrame } from "./in-frame.ts";
import {
  ErrorState,
  NotFound,
  NotFoundState,
  NotLoadedState,
  PageError,
  PageNotLoaded,
} from "./page-states.tsx";

// The pages that stand where a page can't, as the router shows them: an
// address no page has says so and leads to Chat, and a page that didn't
// load says why, reads the page again on Try again, and leads to Chat too.
// Only where the state is the whole page in the frame: a section's own
// error leaves the page around it, and outside the frame nobody may be
// signed in to go to Chat.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const reason = "Grasp can't be reached right now. Reference: req-1";

/** A connection to core that is up, and stays up. */
const steadyCore = {
  connected: true,
  onConnected: () => () => {
    // Nothing to stop: it never drops.
  },
};

/**
 * A section that reads itself, failed: Try again reads it once more, and
 * the read `loads` or is refused again.
 */
const Rereading = ({ loads }: { loads: boolean }) => {
  const [page, setPage] = useState<Loaded<string>>({
    state: "refused",
    message: reason,
  });
  return page.state === "ready" ? (
    <p>{page.data}</p>
  ) : (
    <NotLoadedState
      heading="h2"
      page={page}
      reread={async () => {
        await Promise.resolve();
        setPage(
          loads
            ? { state: "ready", data: "The section's words" }
            : { state: "refused", message: reason }
        );
      }}
    />
  );
};

/** The app at `path`, in the frame or not, counting the broken page's reads. */
const opened = async (path: string, inFrame = true, core?: object) => {
  const reads = { broken: 0 };
  const rootRoute = createRootRoute({ component: Outlet });
  const routeTree = rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: () => <p>Chat</p>,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/broken",
      loader: () => {
        reads.broken += 1;
      },
      component: () => (
        <PageError
          crumbs={[{ label: "Chat", to: "/" }, { label: "Broken" }]}
          reason={reason}
        />
      ),
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/reread-fails",
      component: () => <Rereading loads={false} />,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/reread-loads",
      component: () => <Rereading loads />,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/section",
      component: () => (
        <>
          <ErrorState heading="h2" reason={reason} />
          <NotFoundState heading="h2" title="Note not found" />
        </>
      ),
    }),
  ]);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
    defaultNotFoundComponent: () => <NotFound />,
    ...(core === undefined ? {} : { context: { core } }),
  });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <SidebarProvider>
          <InFrame value={inFrame}>
            <RouterProvider router={router} />
          </InFrame>
        </SidebarProvider>
      </I18nProvider>
    );
    await router.load();
  });
  return { router, reads };
};

/**
 * Lets every pending promise and render settle: a turn of the event loop,
 * which moves no clock, a faked one included.
 */
const settled = async (): Promise<void> => {
  await act(async () => {
    await nextTurn();
  });
};

/** Lets `ms` pass, and what it brings settle: a frame, a button's result. */
const waited = async (ms: number): Promise<void> => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, ms);
    await promise;
  });
};

/** The link or button whose text is `name`, if there is one. */
const control = (name: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>("a, button")].find(
    (element) => wordsOf(element) === name
  );

/** Clicks the control named `name`, then lets it settle. */
const click = async (name: string): Promise<void> => {
  const found = control(name);
  if (found === undefined) {
    throw new Error(`No control named ${name}`);
  }
  await act(async () => {
    found.click();
    await Promise.resolve();
  });
  await settled();
};

const heading = (): string | undefined =>
  document.querySelector("h1")?.textContent ?? undefined;

describe("where a page can't stand", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  describe("the not-found page", () => {
    it("says the page isn't here and why, and goes to Chat", async () => {
      const { router } = await opened("/no-such-page");
      expect(heading()).toBe("This page is not here");
      expect(document.body.textContent).toContain(
        "The address may be wrong, or the page was moved or removed."
      );

      await click("Go to Chat");
      expect(router.state.location.pathname).toBe("/");
      expect(document.body.textContent).toContain("Chat");
      expect(heading()).toBeUndefined();
    });

    it("offers no way to Chat outside the frame", async () => {
      await opened("/no-such-page", false);
      expect(heading()).toBe("This page is not here");
      expect(control("Go to Chat")).toBeUndefined();
    });
  });

  describe("the error page", () => {
    it("says why with the request ID, and reads the page again on Try again", async () => {
      const { router, reads } = await opened("/broken");
      expect(heading()).toBe("This page didn't load");
      // The sentence is said as it appears; the reference stands apart, to copy.
      expect({
        said: document.querySelector('[role="alert"]')?.textContent,
        reference: document.body.textContent?.includes("req-1"),
      }).toStrictEqual({
        said: "Grasp can't be reached right now.",
        reference: true,
      });
      expect(reads.broken).toBe(1);

      await click("Try again");
      expect({
        reads: reads.broken,
        path: router.state.location.pathname,
      }).toStrictEqual({
        reads: 2,
        path: "/broken",
      });
      await click("Chat");
      expect(router.state.location.pathname).toBe("/");
    });

    it("says whether Grasp can be reached, as the tab's connection finds it, as it changes", async () => {
      const watchers = new Set<() => void>();
      const core = {
        reach: "unreachable",
        watchReach: (changed: () => void) => {
          watchers.add(changed);
          return () => {
            watchers.delete(changed);
          };
        },
      };
      await opened("/broken", true, core);
      const before = document.body.textContent ?? "";
      act(() => {
        core.reach = "reachable";
        for (const changed of watchers) {
          changed();
        }
      });

      expect({
        before: before.includes("No answer from Grasp yet"),
        after: document.body.textContent?.includes("Grasp can be reached"),
      }).toStrictEqual({ before: true, after: true });
    });

    it("goes to Chat", async () => {
      const { router } = await opened("/broken");
      await click("Go to Chat");
      expect(router.state.location.pathname).toBe("/");
    });
  });

  describe("a section's own states", () => {
    it("keep Try again but leave the way on to the page around them", async () => {
      await opened("/section");
      expect(control("Try again")).toBeDefined();
      expect(control("Go to Chat")).toBeUndefined();
    });

    it("says Not loaded when a section read again fails again, and never Loaded", async () => {
      await opened("/reread-fails", true, steadyCore);
      const shown = new Set<string>();
      const watch = new MutationObserver(() => {
        for (const button of document.querySelectorAll("button")) {
          shown.add(wordsOf(button));
        }
      });
      watch.observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
        characterData: true,
      });
      await click("Try again");
      await waited(100);
      watch.disconnect();
      expect({
        now: control("Not loaded") !== undefined,
        saidLoaded: shown.has("Loaded"),
      }).toStrictEqual({ now: true, saidLoaded: false });
    });

    it("draws the section once a read again loads it", async () => {
      await opened("/reread-loads", true, steadyCore);
      await click("Try again");
      await waited(100);
      expect({
        words: document.body.textContent?.includes("The section's words"),
        tryAgain: control("Try again"),
      }).toStrictEqual({ words: true, tryAgain: undefined });
    });
  });
});

// A page whose read found Grasp out of reach: it reads again by itself
// once a connection to core answers, and says it can't be reached only
// while none does. Core stands in as the tab's connections, each scripted:
// the first two drop under the page's read, as a socket does (one drop
// alone the read gets past, read again on the next: core/core-connection.ts),
// and the next ones answer, or fail, as the test says. The pause before
// each attempt is a timer of up to a second or two, full jitter, so it
// can run out at any moment, even at once: here it is faked and never
// runs out, and the page coming back online cuts it short, so the test,
// not a clock, says when the tab tries again.

/** How each connection after the first two does: answers, or fails as core down does. */
type Attempt = "answers" | "down";

/**
 * A tab on a stand-in core, its connections after the first two doing as
 * `attempts` says. On the first two, every read drops the connection; or,
 * given `refusal`, every read on the first is refused with that code,
 * core's answer.
 */
const tabOnCore = (attempts: Attempt[], refusal?: string) => {
  const breaks: ((error: unknown) => void)[] = [];
  const reads = { apps: 0, work: 0 };
  let connections = 0;
  let back: (() => void) | undefined;
  const core = new CoreConnection({
    onSessionEnded: () => {
      // Nobody signs out here.
    },
    watchPage: (onBack) => {
      back = onBack;
    },
    connect: () => {
      connections += 1;
      const connection = connections;
      const attempt = connection <= 2 ? "answers" : attempts[connection - 3];
      /** `answer`, unless this is one of the first two connections. */
      const read = async <T,>(answer: T): Promise<T> => {
        await Promise.resolve();
        if (connection === 1 && refusal !== undefined) {
          throw Object.assign(new Error("Refused."), { code: refusal });
        }
        if (connection <= 2) {
          // The socket drops: what was on its way fails with the error
          // the break was told, without a code.
          const closed = new Error("Peer closed WebSocket: 1006");
          breaks[connection - 1]?.(closed);
          throw closed;
        }
        return answer;
      };
      const session = {
        whoami: async () => await Promise.resolve({ userId: "ada" }),
        apps: {
          list: async () => {
            reads.apps += 1;
            return await read([{ name: "Invoices" }]);
          },
        },
        brain: {
          work: async (id: string) => {
            reads.work += 1;
            return await read({
              id,
              name: "Invoicing",
              sentences: [],
              confidence: "heard",
              canAskMore: false,
              moreAsked: false,
            });
          },
        },
      };
      return coreStandIn({
        authenticate: async () => {
          await Promise.resolve();
          if (attempt !== "answers") {
            throw new Error("The socket closed.");
          }
          return session;
        },
        onRpcBroken: (onBroken: (error: unknown) => void) => {
          breaks.push(onBroken);
        },
      }).api;
    },
  });
  /** The page comes back online: the tab tries at once, then settles. */
  /** The page comes back online, as the browser tells the tab. */
  const comesBack = (): void => {
    back?.();
  };
  const online = async (): Promise<void> => {
    await act(async () => {
      comesBack();
      await Promise.resolve();
    });
    await settled();
    await settled();
  };
  /** Ends the tab's connection, as a test is done with it. */
  const close = (): void => {
    core.end("signed-out");
  };
  /** The first connection drops, with nothing on its way. */
  const drop = (): void => {
    breaks[0]?.(new Error("Peer closed WebSocket: 1006"));
  };
  return {
    core,
    reads,
    comesBack,
    online,
    drop,
    close,
    connections: () => connections,
  };
};

/** Whether `data`, a route's loader data, is what the Apps page read. */
const isRead = (data: unknown): data is Loaded<{ name: string }[]> =>
  typeof data === "object" && data !== null && "state" in data;

/**
 * `routeTree` over `core`, rendered in the frame; `meanwhile` runs while
 * its first load is under way, in the same `act`.
 */
const render = async (
  core: CoreConnection,
  routeTree: AnyRoute,
  meanwhile?: () => Promise<void>
) => {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/"] }),
    context: { core },
  });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <SidebarProvider>
          <InFrame value>
            <RouterProvider router={router} />
          </InFrame>
        </SidebarProvider>
      </I18nProvider>
    );
    const loading = router.load();
    await meanwhile?.();
    await loading;
  });
  await settled();
};

/** A page that reads for itself: a piece of work's Knowledge tab. */
const workPage = async (core: CoreConnection) => {
  const rootRoute = createRootRoute({ component: Outlet });
  await render(
    core,
    rootRoute.addChildren([
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/",
        component: () => <WorkKnowledgeTab work="invoicing" />,
      }),
    ])
  );
};

const Apps = () => {
  const page: unknown = useRouterState({
    select: ({ matches }) => matches.at(-1)?.loaderData,
  });
  if (!isRead(page)) {
    return null;
  }
  return page.state === "ready" ? (
    <h1>{page.data.map(({ name }) => name).join(",")}</h1>
  ) : (
    <PageNotLoaded crumbs={[{ label: "Apps" }]} page={page} />
  );
};

/**
 * The page listing Ada's Apps, read over `core`, shown with what it read;
 * `meanwhile` runs while it first loads.
 */
const appsPage = async (
  core: CoreConnection,
  meanwhile?: () => Promise<void>
) => {
  const rootRoute = createRootRoute({ component: Outlet });
  await render(
    core,
    rootRoute.addChildren([
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/",
        loader: async () =>
          await loadFromCore(
            core,
            async (session) => await session.apps.list()
          ),
        component: Apps,
      }),
    ]),
    meanwhile
  );
};

describe("a page that found Grasp out of reach", () => {
  /** What each test is done with: its tab's connection. */
  let done: (() => void) | undefined;

  beforeEach(() => {
    // The pause before each reconnect never runs out by itself.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    done?.();
    done = undefined;
    vi.useRealTimers();
  });

  it("reads again by itself once Grasp answers, and says it can't be reached only until then", async () => {
    const { core, reads, comesBack, online, close, connections } = tabOnCore([
      "down",
      "answers",
    ]);
    done = close;
    // Its read drops, and asks again on the next connection, made once the
    // reconnect's pause ends: the page coming back cuts it short.
    await appsPage(core, async () => {
      await nextTurn();
      comesBack();
    });
    const dropped = {
      heading: heading(),
      reads: reads.apps,
      reach: core.reach,
      connections: connections(),
    };
    // The next connection fails: still out of reach, and nothing is read.
    await online();
    const stillDown = {
      heading: heading(),
      reads: reads.apps,
      reach: core.reach,
      connections: connections(),
    };
    // The one after answers: the page reads again, without Try again.
    await online();
    expect({
      dropped,
      stillDown,
      back: {
        heading: heading(),
        reads: reads.apps,
        reach: core.reach,
        connections: connections(),
      },
    }).toStrictEqual({
      dropped: {
        heading: "This page didn't load",
        reads: 2,
        reach: "unreachable",
        connections: 2,
      },
      stillDown: {
        heading: "This page didn't load",
        reads: 2,
        reach: "unreachable",
        connections: 3,
      },
      back: {
        heading: "Invoices",
        reads: 3,
        reach: "reachable",
        connections: 4,
      },
    });
  });

  it("reads a part it reads itself again too, once Grasp answers, rather than the page", async () => {
    const { core, reads, online, close } = tabOnCore(["answers"]);
    done = close;
    await workPage(core);
    // Its read dropped, it waits out the reconnect's pause to read again,
    // which the page coming back cuts short; that read drops too.
    await online();
    const dropped = {
      unreachable: document.body.textContent?.includes("can't be reached"),
      reads: reads.work,
    };
    await online();
    expect({
      dropped,
      back: {
        shown: document.body.textContent?.includes(
          "Grasp knows nothing about this work in its own words yet."
        ),
        reads: reads.work,
      },
    }).toStrictEqual({
      dropped: { unreachable: true, reads: 2 },
      back: { shown: true, reads: 3 },
    });
  });

  it.each([
    ["refused", "role.forbidden"],
    ["not found", "app.not_found"],
  ])(
    "never reads a page core answered %s again as its connection comes back",
    async (_answer, code) => {
      const { core, reads, online, drop, connections, close } = tabOnCore(
        ["answers"],
        code
      );
      done = close;
      await appsPage(core);
      drop();
      await online();
      expect({ connections: connections(), reads: reads.apps }).toStrictEqual({
        connections: 2,
        reads: 1,
      });
    }
  );
});
