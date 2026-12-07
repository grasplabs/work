// @vitest-environment happy-dom
import { authErrors } from "@grasp-os/shared/errors";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

// A page open across a release of Grasp (newer-build.ts): the tab's
// connection hears which build core serves as it opens, and the page's
// router then goes to the next page by loading it anew, a full document
// load, where the browser stops running this page.

/** The page's own build, as a release names its entry file. */
const ownEntry = "https://grasp.example/assets/index-B3xk9aQ1.js";

/** A tab whose page runs `ownEntry`, on a core that serves `served`. */
const tab = async (served: string) => {
  // Each tab is a page of its own: what it knows starts afresh.
  vi.resetModules();
  const { runsEntry, loadAnewOnNavigation, onItsWay } =
    await import("./newer-build.ts");
  const { CoreConnection } = await import("./core-connection.ts");
  const { coreStandIn } = await import("./test-core.ts");
  runsEntry(ownEntry);
  const root = createRootRoute();
  const router = createRouter({
    routeTree: root.addChildren(
      ["/", "/a", "/b", "/c"].map((path) =>
        createRoute({ getParentRoute: () => root, path })
      )
    ),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  loadAnewOnNavigation(router.history);
  await router.load();
  // Where the browser was sent to load a page anew, as it does it.
  const loads: string[] = [];
  let loaded = Promise.withResolvers<string>();
  vi.spyOn(window.location, "assign").mockImplementation((href) => {
    loads.push(String(href));
    loaded.resolve(String(href));
    loaded = Promise.withResolvers<string>();
  });
  const core = new CoreConnection({
    onSessionEnded: () => {
      // Ended by the test as it closes the tab: nothing to load again.
    },
    connect: () =>
      coreStandIn({
        authenticate: async () =>
          await Promise.reject(authErrors.create("auth.unauthenticated")),
        frontendBuild: async () => await Promise.resolve(served),
      }).api,
  });
  return {
    router,
    loads,
    onItsWay,
    /** Opens the tab's connection, which hears the build core serves. */
    connect: async () => {
      await core.api();
    },
    /** Goes to `to` on the page, as a link does: where it ended up. */
    go: async (to: string, search?: Record<string, string>) => {
      const next = loaded.promise;
      const client = router.navigate({ to, ...(search ? { search } : {}) });
      const how = await Promise.race([
        client.then(() => "client" as const),
        next.then(() => "loaded anew" as const),
      ]);
      return { how, at: router.history.location.href };
    },
    close: () => {
      core.end("signed-out");
    },
  };
};

describe("a page open across a release of Grasp", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("loads the next page it goes to anew once core says a newer build is live, and not before", async () => {
    const page = await tab("index-Dk4m2Xq7.js");
    try {
      const before = await page.go("/a");
      await page.connect();
      const searchOnly = await page.go("/a", { tab: "notes" });
      const after = await page.go("/b");

      expect({ before, searchOnly, after, loads: page.loads }).toStrictEqual({
        before: { how: "client", at: "/a" },
        searchOnly: { how: "client", at: "/a?tab=notes" },
        after: { how: "loaded anew", at: "/a?tab=notes" },
        loads: ["/b"],
      });
    } finally {
      page.close();
    }
  });

  it("stays on the page while a question the person sent is on its way, and loads the next one anew once it arrived", async () => {
    const page = await tab("index-Dk4m2Xq7.js");
    try {
      await page.connect();
      const arrived = page.onItsWay();
      const meanwhile = await page.go("/a");
      arrived();
      const next = await page.go("/b");

      expect({ meanwhile, next, loads: page.loads }).toStrictEqual({
        meanwhile: { how: "client", at: "/a" },
        next: { how: "loaded anew", at: "/a" },
        loads: ["/b"],
      });
    } finally {
      page.close();
    }
  });

  it("goes to each page in place, as ever, while core serves the page's own build", async () => {
    const page = await tab("index-B3xk9aQ1.js");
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
