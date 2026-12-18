// @vitest-environment happy-dom
import type { Identity } from "@grasp-os/shared/rpc";
import { SidebarProvider } from "@grasp-os/ui/components/sidebar";
import { nothing } from "@grasp-os/ui/lib/utils";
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
import type { AnyRoute } from "@tanstack/react-router";
import { act } from "react";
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

import { CoreConnection } from "../core-connection.ts";
import { AppSidebar } from "../frame/app-sidebar.tsx";
import { navigation } from "../navigation.ts";
import { Route as placeRoute } from "../routes/_shell.brain-look.index.tsx";
import { Route as libraryRoute } from "../routes/_shell.brain-look.tsx";
import { coreStandIn } from "../test-core.ts";
import { synthetic500k } from "./synthetic-500k.ts";

// The library beside the product's own sidebar, on its own routes: the
// sidebar, the island, a folder's list, the search and the reader are one
// place, which the address holds and Back goes back through.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// The page's code and the island's, before any test is given its time.
await Promise.all([
  placeRoute.options.component?.preload?.(),
  import("./island-view.tsx"),
]);

const identity: Identity = {
  userId: "me",
  email: "me@acme.test",
  name: "Me",
  role: "admin",
  teams: [],
  staff: false,
  expiresAt: "2099-01-01T00:00:00.000Z",
};

let root: Root | undefined;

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

/** A core that signs the reader in and refuses the sidebar's other reads. */
const core = () =>
  new CoreConnection({
    onSessionEnded: nothing,
    connect: () =>
      coreStandIn({
        authenticate: async () => {
          await Promise.resolve();
          throw new Error("Not in this test");
        },
      }).api,
    watchPage: nothing,
  });

const open = async (address: string) => {
  const connection = core();
  const top = createRootRoute({
    component: () => (
      <SidebarProvider>
        <AppSidebar core={connection} identity={identity} />
        <main>
          <Outlet />
        </main>
      </SidebarProvider>
    ),
  });
  const shell = createRoute({ getParentRoute: () => top, id: "_shell" });
  const library = placed(libraryRoute, "/brain-look", shell);
  const place = placed(placeRoute, "/", library);
  const router = createRouter({
    routeTree: top.addChildren([
      shell.addChildren([library.addChildren([place])]),
    ]),
    history: createMemoryHistory({ initialEntries: [address] }),
    context: { core: connection },
    ...navigation(),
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
    await router.load();
  });
  return router;
};

const main = (): HTMLElement => {
  const found = document.querySelector("main");
  if (found === null) {
    throw new Error("No page");
  }
  return found;
};

/** What a person can see of `selector` in the page: not the list kept behind it. */
const seen = (selector: string): HTMLElement[] =>
  [...main().querySelectorAll<HTMLElement>(selector)].filter(
    (element) => element.closest('[style*="display: none"]') === null
  );

/** Every sidebar row marked as the page, the level left behind aside. */
const marked = (): string[] =>
  [...document.querySelectorAll('[aria-current="page"]')]
    .filter((row) => row.closest("main, [inert]") === null)
    // A tree's row holds its folders' too: its own name is its link's.
    .map((row) => (row.querySelector("a") ?? row).textContent.trim());

/** The list's rows drawn now. */
const rows = () => seen("li[aria-posinset]");

const title = () => seen("h1")[0]?.textContent;

/** Presses the first link or button in `within` whose words start with `name`. */
const press = async (within: ParentNode, name: string) => {
  const target = [...within.querySelectorAll<HTMLElement>("a, button")].find(
    (each) =>
      each.textContent.trim().startsWith(name) &&
      each.closest('[style*="display: none"], [inert]') === null
  );
  if (target === undefined) {
    throw new Error(`Nothing to press says ${name}`);
  }
  await act(async () => {
    target.click();
    await vi.dynamicImportSettled();
  });
};

const sidebar = (): Element => {
  const found = document.querySelector('nav[aria-label="The Brain\'s pages"]');
  if (found === null) {
    throw new Error("No sidebar");
  }
  return found;
};

describe("The library", () => {
  beforeEach(() => {
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      addEventListener: nothing,
      removeEventListener: nothing,
    }));
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(900);
    Reflect.set(HTMLCanvasElement.prototype, "animate", () => ({
      cancel: nothing,
    }));
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    Reflect.deleteProperty(HTMLCanvasElement.prototype, "animate");
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("keeps the sidebar, the island, the list and the reader on one place, and Back goes through them", async () => {
    const router = await open("/brain-look");
    const steps: unknown[] = [];
    const note = () => {
      steps.push([{ ...router.state.location.search }, title(), marked()]);
    };
    note();
    await press(main(), "Customers");
    expect(seen("header a").map((link) => link.textContent)).toContain("Brain");
    note();
    await press(main(), "List");
    note();
    await press(sidebar(), "Brightwater");
    note();
    await press(main(), "Decision log · Brightwater 000002");
    note();
    expect(steps).toStrictEqual([
      [{}, "Brain", []],
      [{ folder: "customers", view: "island" }, "Customers", ["Customers"]],
      [{ folder: "customers" }, "Customers", ["Customers"]],
      [{ folder: "brightwater" }, "Brightwater", ["Brightwater"]],
      [
        { doc: "document:brightwater/2" },
        "Decision log · Brightwater 000002",
        ["Brightwater"],
      ],
    ]);

    const trip = async (go: () => void) => {
      const resolved = Promise.withResolvers<boolean>();
      const stop = router.subscribe("onResolved", () => {
        stop();
        resolved.resolve(true);
      });
      await act(async () => {
        go();
        await resolved.promise;
      });
      return [{ ...router.state.location.search }, title(), marked()];
    };
    const back = async () =>
      await trip(() => {
        router.history.back();
      });
    const returned = [await back(), await back(), await back(), await back()];
    expect(returned).toStrictEqual(steps.slice(0, -1).toReversed());
    await expect(
      trip(() => {
        router.history.forward();
      })
    ).resolves.toStrictEqual(steps[1]);
  });

  it("reads a folder of 221,800 page by page and draws only the rows around the view", async () => {
    const children = vi.spyOn(synthetic500k, "children");
    await open("/brain-look?folder=gmail");
    children.mockClear();
    const pane = rows()[0]?.closest("ul")?.parentElement;
    if (!pane) {
      throw new Error("No list");
    }
    const scrollTo = async (row: number) => {
      await act(async () => {
        pane.scrollTop = row * 48;
        pane.dispatchEvent(new Event("scroll"));
        await Promise.resolve();
      });
    };
    expect(rows()[0]?.getAttribute("aria-setsize")).toBe("221800");
    await scrollTo(60);
    await scrollTo(140);
    await scrollTo(150);
    expect(children.mock.calls.map((call) => call[2])).toStrictEqual([
      expect.stringMatching(/^80:/u),
      expect.stringMatching(/^160:/u),
    ]);
    const places = rows().map((row) =>
      Number(row.getAttribute("aria-posinset"))
    );
    expect(places).toContain(151);
    expect(new Set(places).size).toBe(places.length);
    expect(places.length).toBeLessThan(45);
  });

  it("searches from the bar and opens what it finds, the address holding both", async () => {
    const router = await open("/brain-look?folder=teams");
    const field = main().querySelector<HTMLInputElement>('[type="search"]');
    if (field === null) {
      throw new Error("No search");
    }
    const type = async (value: string) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value"
        )?.set?.call(field, value);
        field.dispatchEvent(new Event("input", { bubbles: true }));
        await vi.dynamicImportSettled();
      });
    };
    // Nothing of its title says billing: Finance is found by what it is about.
    await type("billing");
    expect(router.state.location.href).toBe(
      "/brain-look?folder=teams&q=billing"
    );
    expect(title()).toBe("Results in Company");
    expect(seen("li a")[0]?.textContent).toContain("Finance");
    await type("");
    expect([router.state.location.href, title()]).toStrictEqual([
      "/brain-look?folder=teams",
      "Teams",
    ]);
    await type("portal road");
    await press(main(), "Portal Roadmap");
    expect([
      { ...router.state.location.search },
      title(),
      field.isConnected && field.value,
      marked(),
    ]).toStrictEqual([
      { doc: "entity:shared:portal/0" },
      "Portal Roadmap",
      "",
      ["Portal Roadmap"],
    ]);
  });

  it("opens a living page from its address, with numbered sources and one way to settle what differs", async () => {
    const router = await open("/brain-look?doc=entity:shared:brightwater/0");
    expect(seen("article")[0]?.textContent).toContain(
      "Living pagecomposed for you"
    );
    const sources = seen('a[aria-label^="Source "]');
    expect(
      sources.map((each) => each.getAttribute("aria-label"))
    ).toStrictEqual([
      "Source 1: Portal pilot brief",
      "Source 2: Brightwater renewal terms",
    ]);
    expect(
      seen("aside").map((each) => each.querySelector("a")?.getAttribute("href"))
    ).toStrictEqual(["/inbox"]);
    await act(async () => {
      sources[1]?.click();
      await vi.dynamicImportSettled();
    });
    expect([
      { ...router.state.location.search },
      title(),
      marked(),
    ]).toStrictEqual([
      { doc: "source:gmail:gmail/0" },
      "Brightwater renewal terms",
      ["Sources"],
    ]);
  });

  it("lists who uses a skill", async () => {
    await open("/brain-look?doc=skill:company:quotes");
    expect(
      seen("footer a").map((each) => [
        each.textContent,
        each.getAttribute("href"),
      ])
    ).toStrictEqual([
      ["Sales Follow-Up", "/agents/sales-follow-up"],
      ["Open quote reminders", "/workflows/quote-reminders"],
    ]);
  });

  it("shows the reader's own folders only as theirs, never on the island or in the company", async () => {
    await open("/brain-look?scope=personal&folder=notes&view=island");
    expect([title(), marked(), seen("canvas").length]).toStrictEqual([
      "Personal notes",
      ["Personal notes"],
      0,
    ]);
    await press(main(), "Mentoring journal");
    expect(title()).toBe("Mentoring journal");
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    await open("/brain-look?doc=document:notes/0");
    expect(main().textContent).toContain("This page isn't in the Brain");
    expect(main().textContent).not.toContain("Mentoring journal");
  });
});
