// @vitest-environment happy-dom
import type { Identity } from "@grasp-os/shared/rpc";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
} from "@tanstack/react-router";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { stylesMeta } from "../lean-pages.ts";

// A page open across a release of Grasp (newer-build.ts): the tab's
// connection hears which build core serves as it opens, and the page's
// router then goes to the next page by loading it anew, a full document
// load, where the browser stops running this page: once for each build
// live, and never while something is on its way.

// The page's modules, loaded cold once: fetched while this file loads,
// before any hook or test runs, so none of the time one is given goes to it,
// however busy the machine is. Each test's own copy, loaded afresh, finds
// them built.
await Promise.all([
  import("./newer-build.ts"),
  import("./core-connection.ts"),
  import("../navigation.ts"),
  import("../testing/test-core.ts"),
]);

/** The page's own build, as a release names its entry file. */
const ownEntry = "https://grasp.example/assets/index-B3xk9aQ1.js";
const ownBuild = "index-B3xk9aQ1.js";
const nextBuild = "index-Dk4m2Xq7.js";

/** Who is signed in on the tab. */
const person: Identity = {
  userId: "user-1",
  email: "user-1@acme.test",
  name: "user-1",
  role: "builder",
  teams: [],
  staff: false,
  expiresAt: "2026-11-01T09:00:00.000Z",
};

/**
 * A tab whose page runs `ownEntry`, on a core that serves `served`: a page
 * of its own, which knows nothing of the tab's pages before it but what
 * the tab's storage keeps. A load anew goes through (the page goes, as
 * `pagehide` says) unless `staying`: the person stays when the browser
 * asks before leaving.
 */
const tab = async (
  served: string,
  {
    staying = false,
    home,
  }: {
    staying?: boolean;
    /** Brings the code of the home page, in a file of its own. */
    home?: () => Promise<{ default: () => null }>;
  } = {}
) => {
  vi.resetModules();
  const { opensPlatform } = await import("../navigation.ts");
  const { runsEntry, loadAnewOnNavigation, loadAnewForFailedStart } =
    await import("./newer-build.ts");
  const { CoreConnection } = await import("./core-connection.ts");
  const { coreStandIn } = await import("../testing/test-core.ts");
  runsEntry(ownEntry);
  const root = createRootRoute();
  const router = createRouter({
    routeTree: root.addChildren(
      ["/", "/a", "/b", "/c"].map((path) =>
        createRoute({
          getParentRoute: () => root,
          path,
          ...(path === "/" && home !== undefined
            ? { component: lazyRouteComponent(home) }
            : {}),
        })
      )
    ),
    history: createMemoryHistory({
      initialEntries: [home === undefined ? "/" : "/a"],
    }),
  });
  loadAnewOnNavigation(router.history);
  await router.load();
  // Where the browser was sent to load a page anew, and how: in the
  // history's next entry, or in place of this one.
  const loads: string[] = [];
  const next = { loaded: Promise.withResolvers<string>() };
  const loadsBy =
    (way: "assign" | "replace" | "reload") => (href?: string | URL) => {
      loads.push(href === undefined ? way : `${way} ${String(href)}`);
      if (!staying) {
        window.dispatchEvent(new Event("pagehide"));
      }
      next.loaded.resolve(String(href ?? router.history.location.href));
      next.loaded = Promise.withResolvers<string>();
    };
  vi.spyOn(window.location, "assign").mockImplementation(loadsBy("assign"));
  vi.spyOn(window.location, "replace").mockImplementation(loadsBy("replace"));
  vi.spyOn(window.location, "reload").mockImplementation(loadsBy("reload"));
  // What core says it serves, which the test waits for as the page does.
  const build = Promise.resolve(served);
  const core = new CoreConnection({
    onSessionEnded: () => {
      // Ended by the test as it closes the tab: nothing to load again.
    },
    connect: () =>
      coreStandIn({
        authenticate: async () =>
          await Promise.resolve({
            whoami: async () => await Promise.resolve(person),
          }),
        // oxlint-disable-next-line typescript/promise-function-async -- the one answer the test awaits too
        frontendBuild: () => build,
      }).api,
  });
  /** Where navigation `move` ended up, and whether it stayed in the page. */
  const moved = async (move: () => Promise<void>) => {
    const loaded = next.loaded.promise;
    const how = await Promise.race([
      move().then(() => "client" as const),
      loaded.then(() => "loaded anew" as const),
    ]);
    return { how, at: router.history.location.href };
  };
  return {
    router,
    core,
    loads,
    /** An App's frame failed to start: whether the page loads anew for it. */
    failedStart: loadAnewForFailedStart,
    /**
     * Opens the tab's connection, and waits for core's answer of which
     * build it serves, which the page heard first: it asked first.
     */
    connect: async () => {
      await core.api();
      await build;
    },
    /** Goes to `to` on the page, as a link does. */
    go: async (
      to: string,
      {
        search,
        replace,
      }: { search?: Record<string, string>; replace?: boolean } = {}
    ) =>
      await moved(async () => {
        await router.navigate({
          to,
          ...(search === undefined ? {} : { search }),
          ...(replace === true ? { replace } : {}),
        });
      }),
    /** Goes from the setup into the platform, its home. */
    intoPlatform: async () =>
      await moved(async () => {
        await opensPlatform(router);
      }),
    /** Goes back, as the browser's Back does. */
    back: async () =>
      await moved(async () => {
        const arrived = Promise.withResolvers<true>();
        const stop = router.history.subscribe(() => {
          arrived.resolve(true);
        });
        router.history.back();
        await arrived.promise;
        stop();
      }),
    close: () => {
      core.end("signed-out");
    },
  };
};

describe("a page open across a release of Grasp", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    sessionStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    sessionStorage.clear();
  });

  it("loads the next page it goes to anew once core says another build is live, and not before", async () => {
    const page = await tab(nextBuild);
    try {
      const before = await page.go("/a");
      await page.connect();
      const searchOnly = await page.go("/a", { search: { tab: "notes" } });
      const after = await page.go("/b");

      expect({ before, searchOnly, after, loads: page.loads }).toStrictEqual({
        before: { how: "client", at: "/a" },
        searchOnly: { how: "client", at: "/a?tab=notes" },
        after: { how: "loaded anew", at: "/a?tab=notes" },
        loads: ["assign /b"],
      });
    } finally {
      page.close();
    }
  });

  it("goes from the setup into the platform without a new document while home's code is here, and loads the page after it anew", async () => {
    const page = await tab(nextBuild, {
      home: async () => await Promise.resolve({ default: () => null }),
    });
    try {
      await page.connect();
      const home = await page.intoPlatform();
      const after = await page.go("/b");

      expect({ home, after, loads: page.loads }).toStrictEqual({
        home: { how: "client", at: "/" },
        after: { how: "loaded anew", at: "/" },
        loads: ["assign /b"],
      });
    } finally {
      page.close();
    }
  });

  it("loads the platform anew from the setup when the release took the code of home away", async () => {
    const page = await tab(nextBuild, {
      home: async () =>
        await Promise.reject(
          new TypeError("Failed to fetch dynamically imported module")
        ),
    });
    try {
      await page.connect();
      const home = await page.intoPlatform();

      expect({ home, loads: page.loads }).toStrictEqual({
        home: { how: "loaded anew", at: "/a" },
        loads: ["assign /"],
      });
    } finally {
      page.close();
    }
  });

  it("loads the platform anew from the setup when the release took the whole stylesheet away", async () => {
    const meta = document.createElement("meta");
    meta.name = stylesMeta("whole");
    meta.content = "/assets/app-Xk2.css";
    document.head.append(meta);
    vi.spyOn(document.head, "append").mockImplementation((link) => {
      queueMicrotask(() => {
        if (link instanceof Element) {
          link.dispatchEvent(new Event("error"));
        }
      });
    });
    const page = await tab(nextBuild, {
      home: async () => await Promise.resolve({ default: () => null }),
    });
    try {
      await page.connect();
      const home = await page.intoPlatform();

      expect({ home, loads: page.loads }).toStrictEqual({
        home: { how: "loaded anew", at: "/a" },
        loads: ["assign /"],
      });
    } finally {
      page.close();
      meta.remove();
    }
  });

  it("loads a page that takes this one's place anew in its place, so Back never returns to what was left", async () => {
    const page = await tab(nextBuild);
    try {
      await page.connect();
      const replaced = await page.go("/b", { replace: true });

      expect({ replaced, loads: page.loads }).toStrictEqual({
        replaced: { how: "loaded anew", at: "/" },
        loads: ["replace /b"],
      });
    } finally {
      page.close();
    }
  });

  it("goes Back in place: the browser has gone there already", async () => {
    const page = await tab(nextBuild);
    try {
      await page.go("/a");
      await page.go("/b");
      await page.connect();
      const back = await page.back();

      expect({ back, loads: page.loads }).toStrictEqual({
        back: { how: "client", at: "/a" },
        loads: [],
      });
    } finally {
      page.close();
    }
  });

  it("loads anew once for each build live: the page that loaded still on the old build goes on in place, and loads anew for the next build", async () => {
    const first = await tab(nextBuild);
    let loadedFirst: unknown;
    try {
      await first.connect();
      loadedFirst = await first.go("/b");
    } finally {
      first.close();
    }
    // The load brought the old build again (an old copy of Grasp's page
    // on the way): core still serves the next one.
    const again = await tab(nextBuild);
    let stayed: unknown;
    try {
      await again.connect();
      stayed = await again.go("/c");
    } finally {
      again.close();
    }
    // A build after that one.
    const later = await tab("index-Qm7p3Wz1.js");
    try {
      await later.connect();
      const loadedLater = await later.go("/a");

      expect({
        loadedFirst,
        stayed,
        loadedLater,
        loads: [first.loads, again.loads, later.loads],
      }).toStrictEqual({
        loadedFirst: { how: "loaded anew", at: "/" },
        stayed: { how: "client", at: "/c" },
        loadedLater: { how: "loaded anew", at: "/" },
        loads: [["assign /b"], [], ["assign /a"]],
      });
    } finally {
      later.close();
    }
  });

  it("counts no load the person stayed through when the browser asked before leaving: the next navigation loads anew", async () => {
    const page = await tab(nextBuild, { staying: true });
    let stayed: unknown;
    try {
      await page.connect();
      stayed = await page.go("/b");
      const again = await page.go("/c");

      expect({ stayed, again, loads: page.loads }).toStrictEqual({
        stayed: { how: "loaded anew", at: "/" },
        again: { how: "loaded anew", at: "/" },
        loads: ["assign /b", "assign /c"],
      });
    } finally {
      page.close();
    }
  });

  it("never loads anew where the tab keeps no storage: it can't tell a second time from a first", async () => {
    const page = await tab(nextBuild);
    try {
      await page.connect();
      // As a browser with the site's storage blocked: reading it throws.
      vi.spyOn(window, "sessionStorage", "get").mockImplementation(() => {
        throw new DOMException("Blocked", "SecurityError");
      });
      const next = await page.go("/b");

      expect({ next, loads: page.loads }).toStrictEqual({
        next: { how: "client", at: "/b" },
        loads: [],
      });
    } finally {
      page.close();
    }
  });

  it("stays on the page while a call to core is on its way, a file going up say, and loads the next one anew once it settled", async () => {
    const page = await tab(nextBuild);
    try {
      await page.connect();
      const answer = Promise.withResolvers<"taken">();
      const going = page.core.withSession(async () => await answer.promise);
      const meanwhile = await page.go("/a");
      answer.resolve("taken");
      await going;
      const next = await page.go("/b");

      expect({ meanwhile, next, loads: page.loads }).toStrictEqual({
        meanwhile: { how: "client", at: "/a" },
        next: { how: "loaded anew", at: "/a" },
        loads: ["assign /b"],
      });
    } finally {
      page.close();
    }
  });

  it("loads itself anew in place where an App's frame failed to start once core says another build is live: once for that build, never while something is on its way", async () => {
    const page = await tab(nextBuild);
    try {
      /** How many loads anew the page set out on after `failedStart`. */
      const loadsAfterFailure = (): number => {
        page.failedStart();
        return page.loads.length;
      };
      const before = loadsAfterFailure();
      await page.connect();
      const answer = Promise.withResolvers<"taken">();
      const going = page.core.withSession(async () => await answer.promise);
      const meanwhile = loadsAfterFailure();
      answer.resolve("taken");
      await going;
      const failed = loadsAfterFailure();
      const again = loadsAfterFailure();
      const next = await page.go("/b");

      expect({
        before,
        meanwhile,
        failed,
        again,
        next,
        loads: page.loads,
      }).toStrictEqual({
        before: 0,
        meanwhile: 0,
        failed: 1,
        again: 1,
        next: { how: "client", at: "/b" },
        loads: ["reload"],
      });
    } finally {
      page.close();
    }
  });

  it("shows a frame's failed start as it is while core serves the page's own build", async () => {
    const page = await tab(ownBuild);
    try {
      await page.connect();
      page.failedStart();

      expect(page.loads).toStrictEqual([]);
    } finally {
      page.close();
    }
  });

  it("goes to each page in place, as ever, while core serves the page's own build", async () => {
    const page = await tab(ownBuild);
    try {
      await page.connect();
      const first = await page.go("/a");
      const second = await page.go("/b");

      expect({ first, second, loads: page.loads }).toStrictEqual({
        first: { how: "client", at: "/a" },
        second: { how: "client", at: "/b" },
        loads: [],
      });
    } finally {
      page.close();
    }
  });
});
