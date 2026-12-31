// @vitest-environment happy-dom
import { appPicturePath } from "@grasp-os/shared/apps";
import type { App, AppOverview, AppReach } from "@grasp-os/shared/apps";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { Identity } from "@grasp-os/shared/rpc";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  useRouterState,
} from "@tanstack/react-router";
import type { AnyRouter } from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { navigation, readAheadFor } from "../navigation.ts";
import { Route } from "../routes/_shell.apps.index.tsx";
import { scrolledByHand } from "../testing/scrolled-by-hand.ts";
import { AppsOverview } from "./apps-overview.tsx";

// The Apps page as people read it, from the Apps core lists
// (`apps.overview`), faked at the RPC boundary: each App one tile that
// opens the App, pinned Apps first and then the newest; its picture or its
// mark; its menu's acts, each a link, an act, or out of reach; the Apps in
// four views by how core says the person reaches each, read in one call; a
// search over their names and a filter by where an App stands; a grid or a
// list, kept; many Apps a part at a time; and with nothing to show, the same
// page saying so in a line.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** An App made at `createdAt`, live with pages or not yet, archived or not, with a picture or none, reached as `reach`. */
const overview = (
  name: string,
  createdAt: string,
  pages: boolean,
  {
    archived = false,
    role = "builder",
    owner = "user-1",
    picture = null,
    process = null,
    reach = "mine",
  }: {
    archived?: boolean;
    process?: App["process"];
    role?: "user" | "builder";
    owner?: string;
    picture?: string | null;
    reach?: AppReach;
  } = {}
): AppOverview => ({
  app: {
    id: appIdSchema.parse(crypto.randomUUID()),
    name,
    description: "",
    owner,
    responsible: owner,
    audience: null,
    process,
    blueprint: null,
    currentVersion: pages ? 1 : null,
    liveLabel: pages ? "26.11.1" : null,
    archived,
    link: null,
    createdAt,
    role,
  },
  contents: {
    version: pages ? 1 : null,
    pages,
  },
  picture,
  reach,
});

const viewerOf = (
  role: Identity["role"]
): Pick<Identity, "role" | "userId"> => ({
  role,
  userId: "user-1",
});

const isListed = (data: unknown): data is AppOverview[] => Array.isArray(data);

/** Lets every pending promise and render settle, the page's reload too. */
const settled = async (): Promise<void> => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, 10);
    await promise;
  });
};

/**
 * The Apps page for someone with `role`, listing `listed` as core keeps
 * them; what core was asked.
 */
const shown = async (
  listed: AppOverview[],
  role: Identity["role"] = "builder"
): Promise<string[]> => {
  const calls: string[] = [];
  let apps = listed;
  const session = {
    apps: {
      delete: async (id: string): Promise<void> => {
        calls.push(`remove ${id}`);
        apps = apps.filter((each) => each.app.id !== id);
        await Promise.resolve();
      },
    },
  };
  const core = {
    withSession: async <T,>(
      action: (given: typeof session) => Promise<T>
    ): Promise<T> => await action(session),
  };
  const rootRoute = createRootRoute({
    loader: async () => await Promise.resolve(apps),
  });
  const Page = () => {
    const loaded: unknown = useRouterState<AnyRouter>({
      select: ({ matches }) => matches.at(0)?.loaderData,
    });
    return isListed(loaded) ? (
      <AppsOverview listed={loaded} viewer={viewerOf(role)} />
    ) : null;
  };
  rootRoute.update({ component: Page });
  // The App a tile opens: what its page reads, as core is asked for it.
  const appRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "apps/$app",
    loader: ({ params }) => {
      calls.push(`read ${params.app}`);
    },
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([appRoute]),
    history: createMemoryHistory(),
    context: { core },
    // The app's own: a touched tile's App is read (navigation.ts), once
    // the shell knows a member is signed in.
    ...navigation(),
  });
  readAheadFor(router, { staff: false });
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
  await settled();
  return calls;
};

/** `count` Apps, the newest first: "App 001" first. */
const many = (count: number): AppOverview[] =>
  Array.from({ length: count }, (_, at) =>
    overview(
      `App ${String(at + 1).padStart(3, "0")}`,
      new Date(Date.UTC(2026, 9, 1) - at * 60_000).toISOString(),
      true
    )
  );

/** Leaves the page and comes back to it, as on a next visit. */
const again = async (
  listed: AppOverview[],
  role: Identity["role"] = "builder"
): Promise<void> => {
  act(() => {
    root?.unmount();
  });
  document.body.replaceChildren();
  await shown(listed, role);
};

/** Every app in the view shown: its tile or row. */
const places = (): Element[] => [
  ...document.querySelectorAll('[role="tabpanel"] article'),
];

/** The Apps as drawn: how many, the last one, and the place among them all its list item says. */
const drawnApps = () => {
  const last = places().at(-1);
  const item = last?.closest("li");
  return {
    drawn: places().length,
    last: last?.querySelector("a")?.textContent,
    place: ["aria-posinset", "aria-setsize"].map(
      (name) => item?.getAttribute(name) ?? null
    ),
    onArticle: ["aria-posinset", "aria-setsize"].some(
      (name) => last?.hasAttribute(name) === true
    ),
    listRole: last?.closest("ul")?.getAttribute("role") ?? null,
  };
};

/** Each App shown: its name, where it leads. */
const tiles = () =>
  places().map((place) => ({
    name: place.querySelector("a")?.textContent,
    href: place.querySelector("a")?.getAttribute("href"),
  }));

const names = () => tiles().map(({ name }) => name);

/** What the view shown says in place of Apps. */
const line = () =>
  document.querySelector('[role="tabpanel"] p')?.textContent ?? null;

/** The views: what each says, and whether it is the one shown. */
const views = () =>
  [...document.querySelectorAll<HTMLElement>('[role="tab"]')].map((tab) => ({
    says: tab.textContent.trim(),
    shown: tab.getAttribute("aria-selected") === "true",
  }));

/** Presses `element`, as a person does. */
const press = async (element: Element | null | undefined): Promise<void> => {
  if (!(element instanceof HTMLElement)) {
    throw new TypeError("Nothing to press");
  }
  await act(async () => {
    element.click();
    await Promise.resolve();
  });
  await settled();
};

/** The control named `name`. */
const named = (name: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[aria-label="${name}"]`);

/** Shows the view that says `label`. */
const showView = async (label: string): Promise<void> => {
  await press(
    [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find(
      (each) => each.textContent.trim() === label
    )
  );
};

/** The place of the App called `name`. */
const placeOf = (name: string): Element => {
  const found = places().find(
    (place) => place.querySelector("a")?.textContent === name
  );
  if (found === undefined) {
    throw new Error(`No App ${name}`);
  }
  return found;
};

/** Opens the "…" of `name`, and gives its items. */
const menuOf = async (name: string): Promise<HTMLElement[]> => {
  await press(named(`More, ${name}`));
  return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
};

/** What each item says, where it leads, and whether it can be chosen now. */
const said = (items: readonly HTMLElement[]) =>
  items.map((item) => ({
    says: item.textContent.trim(),
    to: item.getAttribute("href"),
    open: item.getAttribute("aria-disabled") !== "true",
  }));

/** Chooses `label` from the open menu. */
const choose = async (
  items: readonly HTMLElement[],
  label: string
): Promise<void> => {
  await press(items.find((each) => each.textContent.trim() === label));
};

/** Types `value` into the search, as React hears a person type. */
const search = async (value: string): Promise<void> => {
  const box = document.querySelector<HTMLInputElement>(
    'input[aria-label="Search apps"]'
  );
  if (box === null) {
    throw new TypeError("No search");
  }
  await act(async () => {
    const prototype = Reflect.getPrototypeOf(box) ?? {};
    Reflect.getOwnPropertyDescriptor(prototype, "value")?.set?.call(box, value);
    box.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
};

/** What stands on the ground of `name`: its picture's address and whether a silhouette draws. */
const shownOn = (name: string) => {
  const ground = placeOf(name).querySelector('div[aria-hidden="true"]');
  return {
    picture: ground?.querySelector("img")?.getAttribute("src") ?? null,
    silhouette: Boolean(ground?.querySelector('svg[aria-hidden="true"]')),
  };
};

/** What each App's row or tile says. */
const rows = () => places().map((place) => place.textContent);

/** Shows only the Apps that stand as `label` says. */
const filterBy = async (label: string): Promise<void> => {
  await press(document.querySelector('[aria-label^="Filter"]'));
  await press(
    [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(
      (each) => each.textContent.trim() === label
    )
  );
};

/** New app, the header's one action: where it leads; null if none. */
const newApp = () =>
  [...document.querySelectorAll("a")]
    .find((link) => link.textContent.trim() === "New app")
    ?.getAttribute("href") ?? null;

describe(AppsOverview, () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    localStorage.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("shows each App once, the newest first, each opening the App", async () => {
    const invoices = overview("Invoices", "2026-10-01T08:00:00.000Z", true, {
      process: "p2p",
    });
    const holidays = overview("Holidays", "2026-10-20T08:00:00.000Z", false);
    const old = overview("Old desk", "2026-09-01T08:00:00.000Z", true, {
      archived: true,
    });
    await shown([invoices, old, holidays]);

    expect(tiles()).toStrictEqual([
      { name: "Holidays", href: `/apps/${holidays.app.id}` },
      { name: "Invoices", href: `/apps/${invoices.app.id}` },
      { name: "Old desk", href: `/apps/${old.app.id}` },
    ]);
  });

  it("starts reading an App as its tile is touched, before it is opened, and stays on the Apps", async () => {
    const invoices = overview("Invoices", "2026-10-01T08:00:00.000Z", true);
    const holidays = overview("Holidays", "2026-10-20T08:00:00.000Z", false);
    const calls = await shown([invoices, holidays]);
    const link = placeOf("Invoices").querySelector("a");
    const before = [...calls];

    await act(async () => {
      link?.dispatchEvent(new Event("touchstart", { bubbles: true }));
      await Promise.resolve();
    });
    await settled();

    expect({ before, calls, tiles: places().length }).toStrictEqual({
      before: [],
      calls: [`read ${invoices.app.id}`],
      tiles: 2,
    });
  });

  it("shows the picture core keeps of an App on its tile, and the silhouette of its page without one or once it won't load", async () => {
    const pictured = appPicturePath("invoices", 3, "pic-1");
    const invoices = overview("Invoices", "2026-10-01T08:00:00.000Z", true, {
      picture: pictured,
    });
    const holidays = overview("Holidays", "2026-10-20T08:00:00.000Z", true);
    await shown([invoices, holidays]);
    const before = {
      invoices: shownOn("Invoices"),
      holidays: shownOn("Holidays"),
    };

    // Gone, or no longer the person's to see.
    act(() => {
      placeOf("Invoices")
        .querySelector("img")
        ?.dispatchEvent(new Event("error"));
    });

    expect({ before, after: shownOn("Invoices") }).toStrictEqual({
      before: {
        invoices: { picture: pictured, silhouette: false },
        holidays: { picture: null, silhouette: true },
      },
      after: { picture: null, silhouette: true },
    });
  });

  it("offers a builder every act on an App they build, in order, the links opening where they lead", async () => {
    const invoices = overview("Invoices", "2026-10-01T08:00:00.000Z", true);
    const { id } = invoices.app;
    await shown([invoices]);

    expect(said(await menuOf("Invoices"))).toStrictEqual([
      { says: "Pin", to: null, open: true },
      { says: "Share", to: `/apps/${id}/settings?section=sharing`, open: true },
      { says: "Copy link", to: null, open: true },
      { says: "Open in a new tab", to: `/apps/${id}/full`, open: true },
      { says: "Edit", to: `/apps/${id}`, open: true },
      { says: "Settings", to: `/apps/${id}/settings`, open: true },
      { says: "Delete", to: null, open: false },
    ]);
  });

  it("keeps out of reach what someone who only uses an App may not do, and what a draft can't yet", async () => {
    const desk = overview("Desk", "2026-10-01T08:00:00.000Z", false, {
      owner: "user-2",
      role: "user",
      reach: "company",
    });
    await shown([desk], "user");

    expect(said(await menuOf("Desk"))).toStrictEqual([
      { says: "Pin", to: null, open: true },
      { says: "Share", to: null, open: false },
      { says: "Copy link", to: null, open: true },
      { says: "Open in a new tab", to: null, open: false },
      { says: "Edit", to: null, open: false },
      { says: "Settings", to: `/apps/${desk.app.id}/settings`, open: true },
      { says: "Delete", to: null, open: false },
    ]);
  });

  it("keeps an archived App's sharing and editing closed until it is restored, and lets its owner delete it", async () => {
    const old = overview("Old desk", "2026-09-01T08:00:00.000Z", true, {
      archived: true,
    });
    await shown([old]);

    expect(said(await menuOf("Old desk"))).toStrictEqual([
      { says: "Pin", to: null, open: true },
      { says: "Share", to: null, open: false },
      { says: "Copy link", to: null, open: true },
      { says: "Open in a new tab", to: null, open: false },
      { says: "Edit", to: null, open: false },
      { says: "Settings", to: `/apps/${old.app.id}/settings`, open: true },
      { says: "Delete", to: null, open: true },
    ]);
  });

  it("keeps each name on one line, a name too long for its tile giving its whole self as the link's title", async () => {
    const long =
      "Stock count for the warehouse in Rotterdam and the shop floor";
    // The page lays nothing out here: a link's words run past its box
    // when its name is long, and each size watch hears the sizes once, as
    // a browser's first does.
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(
      function scrollWidth(this: HTMLElement) {
        return this.textContent.length * 8;
      }
    );
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(200);
    vi.stubGlobal(
      "ResizeObserver",
      class implements ResizeObserver {
        #heard: ResizeObserverCallback;
        constructor(heard: ResizeObserverCallback) {
          this.#heard = heard;
        }
        observe() {
          queueMicrotask(() => {
            this.#heard([], this);
          });
        }
        unobserve() {
          this.#heard = () => {};
        }
        disconnect() {
          this.#heard = () => {};
        }
      }
    );
    await shown([
      overview(long, "2026-10-01T08:00:00.000Z", true),
      overview("Fleet log", "2026-10-02T08:00:00.000Z", true),
    ]);

    expect(
      places().map((place) => {
        const link = place.querySelector("a");
        return { says: link?.textContent, title: link?.getAttribute("title") };
      })
    ).toStrictEqual([
      { says: "Fleet log", title: null },
      { says: long, title: long },
    ]);
  });

  it("copies an App's address from its menu", async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>(async () => {
      await Promise.resolve();
    });
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const invoices = overview("Invoices", "2026-10-01T08:00:00.000Z", true);
    await shown([invoices]);

    await choose(await menuOf("Invoices"), "Copy link");

    expect(writeText.mock.calls).toStrictEqual([
      [`${window.location.origin}/apps/${invoices.app.id}`],
    ]);
  });

  it("deletes an archived App of the person's own once they confirm, and shows the Apps without it", async () => {
    const old = overview("Old desk", "2026-09-01T08:00:00.000Z", true, {
      archived: true,
    });
    const invoices = overview("Invoices", "2026-10-01T08:00:00.000Z", true);
    const calls = await shown([old, invoices]);

    await choose(await menuOf("Old desk"), "Delete");
    const asked = {
      calls: [...calls],
      asks: document.querySelector('[role="alertdialog"] h2')?.textContent,
    };
    await press(
      [
        ...document.querySelectorAll<HTMLButtonElement>(
          '[role="alertdialog"] button'
        ),
      ].find((each) => each.textContent.startsWith("Delete for good"))
    );

    expect({ asked, calls, names: names() }).toStrictEqual({
      asked: { calls: [], asks: "Delete Old desk?" },
      calls: [`remove ${old.app.id}`],
      names: ["Invoices"],
    });
  });

  it("puts a pinned App first, its pin showing it, keeps it there on the next visit, and puts it back once unpinned", async () => {
    const listed = [
      overview("Invoices", "2026-10-01T08:00:00.000Z", true),
      overview("Holidays", "2026-10-20T08:00:00.000Z", true),
      overview("Expenses", "2026-10-10T08:00:00.000Z", true),
    ];
    await shown(listed);
    const before = names();

    await press(named("Pin Invoices"));
    const pinned = {
      names: names(),
      pressed: named("Unpin Invoices")?.getAttribute("aria-pressed"),
    };
    await choose(await menuOf("Expenses"), "Pin");
    const both = names();
    await again(listed);
    const next = names();
    await choose(await menuOf("Expenses"), "Unpin");

    expect({ before, pinned, both, next, unpinned: names() }).toStrictEqual({
      before: ["Holidays", "Expenses", "Invoices"],
      pinned: { names: ["Invoices", "Holidays", "Expenses"], pressed: "true" },
      both: ["Expenses", "Invoices", "Holidays"],
      next: ["Expenses", "Invoices", "Holidays"],
      unpinned: ["Invoices", "Holidays", "Expenses"],
    });
  });

  it("sorts the Apps into the person's own, those shared with them, the company's and all, opening on the first that has any", async () => {
    const shared = overview("Expenses", "2026-10-01T08:00:00.000Z", true, {
      owner: "user-2",
      role: "user",
      reach: "shared",
    });
    const company = overview("Desk", "2026-10-02T08:00:00.000Z", true, {
      owner: "user-3",
      role: "user",
      reach: "company",
    });
    await shown([shared, company], "builder");
    const opened = { views: views(), names: names() };
    await showView("Company apps");
    const companyNames = names();
    await showView("All apps");
    const all = names();
    await showView("My apps");

    expect({
      opened,
      company: companyNames,
      all,
      mine: { names: names(), line: line() },
    }).toStrictEqual({
      opened: {
        views: [
          { says: "My apps", shown: false },
          { says: "Shared apps", shown: true },
          { says: "Company apps", shown: false },
          { says: "All apps", shown: false },
        ],
        names: ["Expenses"],
      },
      company: ["Desk"],
      all: ["Desk", "Expenses"],
      mine: { names: [], line: "You have no apps of your own yet." },
    });
  });

  it("reads the Apps in one call, however many are someone else's, asking nothing of each App", async () => {
    const listed = [
      overview("Invoices", "2026-10-01T08:00:00.000Z", true),
      overview("Expenses", "2026-10-02T08:00:00.000Z", true, {
        owner: "user-2",
        reach: "shared",
      }),
      overview("Desk", "2026-10-03T08:00:00.000Z", true, {
        owner: "user-3",
        reach: "company",
      }),
      overview("Holidays", "2026-10-04T08:00:00.000Z", true, {
        owner: "user-4",
        reach: "company",
      }),
    ];
    // Each call answered a task after it is sent: calls sent together
    // share a round, one sent after an answer goes in the next.
    const calls: { call: string; round: number }[] = [];
    let round = 1;
    const answered = async <T,>(call: string, value: T): Promise<T> => {
      const sentIn = round;
      calls.push({ call, round: sentIn });
      const { promise, resolve } = Promise.withResolvers<T>();
      setTimeout(() => {
        round = Math.max(round, sentIn + 1);
        resolve(value);
      }, 0);
      return await promise;
    };
    const session = {
      apps: {
        overview: async () => await answered("apps.overview", listed),
        members: {
          list: async (app: string) =>
            await answered(`apps.members.list ${app}`, []),
        },
      },
    };
    const core = {
      withSession: async <T,>(
        action: (given: typeof session) => Promise<T>
      ): Promise<T> => await action(session),
    };

    const { loader } = Route.options;
    if (typeof loader !== "function") {
      throw new TypeError("The Apps page has no loader");
    }
    const loaded: unknown = await loader(
      // SAFETY: a stand-in for the parts of the route's context the loader uses.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
      { context: { core } } as never
    );

    expect({ calls, loaded }).toStrictEqual({
      calls: [{ call: "apps.overview", round: 1 }],
      loaded: { state: "ready", data: listed },
    });
  });

  it("narrows the Apps to those whose name has what is searched, and says when none has", async () => {
    await shown([
      overview("Invoices", "2026-10-01T08:00:00.000Z", true),
      overview("Invoice archive", "2026-10-02T08:00:00.000Z", true),
      overview("Holidays", "2026-10-03T08:00:00.000Z", true),
    ]);

    await search("invoice");
    const found = names();
    await search("payroll");

    expect({ found, none: names(), line: line() }).toStrictEqual({
      found: ["Invoice archive", "Invoices"],
      none: [],
      line: "No app here is called “payroll”.",
    });
  });

  it("filters the Apps by where they stand, and says when none in the view does, or when the filter hides what is searched", async () => {
    await shown([
      overview("Invoices", "2026-10-01T08:00:00.000Z", true),
      overview("Holidays", "2026-10-02T08:00:00.000Z", false),
    ]);
    await filterBy("Draft");
    const drafts = names();
    await filterBy("Archived");
    const archived = { names: names(), line: line() };
    await search("invoice");
    const hidden = { names: names(), line: line() };
    await search("payroll");
    const nowhere = line();
    await search("");
    await filterBy("Any status");

    expect({ drafts, archived, hidden, nowhere, every: names() }).toStrictEqual(
      {
        drafts: ["Holidays"],
        archived: { names: [], line: "No app here matches this filter." },
        hidden: {
          names: [],
          line: "The filter hides apps named “invoice”: choose Any status.",
        },
        nowhere: "No app here is called “payroll”.",
        every: ["Holidays", "Invoices"],
      }
    );
  });

  it("shows the Apps as a list of rows with where each stands, and keeps that choice for the next visit", async () => {
    const listed = [
      overview("Invoices", "2026-10-01T08:00:00.000Z", true),
      overview("Holidays", "2026-10-02T08:00:00.000Z", false),
    ];
    await shown(listed);

    await press(named("List"));
    const listedRows = rows();
    await again(listed);
    const next = rows();
    await press(named("Grid"));

    expect({ listedRows, next, grid: rows() }).toStrictEqual({
      listedRows: ["HolidaysDraft", "InvoicesPublished"],
      next: ["HolidaysDraft", "InvoicesPublished"],
      grid: ["Holidays", "Invoices"],
    });
  });

  it("draws many Apps a part at a time as the reader nears their end, as tiles or a list, each saying its place among them all", async () => {
    const { reachEnd } = scrolledByHand();
    await shown(many(130));
    const opened = drawnApps();
    await reachEnd();
    const further = drawnApps();
    await press(named("List"));
    const asList = drawnApps();
    await reachEnd();

    expect({ opened, further, asList, end: drawnApps() }).toStrictEqual({
      opened: {
        drawn: 60,
        last: "App 060",
        place: ["60", "130"],
        onArticle: false,
        listRole: "list",
      },
      further: {
        drawn: 120,
        last: "App 120",
        place: ["120", "130"],
        onArticle: false,
        listRole: "list",
      },
      asList: {
        drawn: 120,
        last: "App 120",
        place: ["120", "130"],
        onArticle: false,
        listRole: "list",
      },
      end: {
        drawn: 130,
        last: "App 130",
        place: ["130", "130"],
        onArticle: false,
        listRole: "list",
      },
    });
  });

  it("draws as many Apps as fit one part whole, saying no places", async () => {
    scrolledByHand();
    await shown(many(60));

    expect(drawnApps()).toStrictEqual({
      drawn: 60,
      last: "App 060",
      place: [null, null],
      onArticle: false,
      listRole: "list",
    });
  });

  it("searches and filters every App, those not drawn yet too", async () => {
    scrolledByHand();
    const listed = many(130);
    await shown([
      ...listed,
      overview("Attic", "2026-01-01T08:00:00.000Z", false),
    ]);
    await search("app 12");
    const found = names();
    await search("");
    await filterBy("Draft");

    expect({ found, drafts: names() }).toStrictEqual({
      found: Array.from({ length: 10 }, (_, at) => `App 12${at}`),
      drafts: ["Attic"],
    });
  });

  it("deletes an App from past what is drawn, found by search, and counts one fewer", async () => {
    scrolledByHand();
    const listed = many(130);
    await shown([
      ...listed,
      overview("Attic", "2026-01-01T08:00:00.000Z", true, { archived: true }),
    ]);
    const before = drawnApps();
    await search("attic");
    await choose(await menuOf("Attic"), "Delete");
    await press(
      [
        ...document.querySelectorAll<HTMLButtonElement>(
          '[role="alertdialog"] button'
        ),
      ].find((each) => each.textContent.startsWith("Delete for good"))
    );
    const gone = names();
    await search("");

    expect({ before, gone, after: drawnApps() }).toStrictEqual({
      before: {
        drawn: 60,
        last: "App 060",
        place: ["60", "131"],
        onArticle: false,
        listRole: "list",
      },
      gone: [],
      after: {
        drawn: 60,
        last: "App 060",
        place: ["60", "130"],
        onArticle: false,
        listRole: "list",
      },
    });
  });

  it("draws more before the keyboard reaches the last App drawn", async () => {
    scrolledByHand();
    await shown(many(130));
    act(() => {
      placeOf("App 048").querySelector("a")?.focus();
    });
    const before = places().length;
    act(() => {
      placeOf("App 055").querySelector("a")?.focus();
    });

    expect({
      before,
      after: places().length,
      focus: document.activeElement?.textContent,
    }).toStrictEqual({ before: 60, after: 120, focus: "App 055" });
  });

  it("keeps the focus on the pin of an App that goes back to past what was drawn once unpinned", async () => {
    scrolledByHand();
    const listed = many(130);
    localStorage.setItem(
      "grasp.apps.pins:user-1",
      JSON.stringify([listed[99]?.app.id])
    );
    await shown(listed);
    const [first] = names();
    const pin = named("Unpin App 100");
    pin?.focus();
    await press(pin);

    expect({
      first,
      now: names().indexOf("App 100"),
      focus: document.activeElement?.getAttribute("aria-label"),
    }).toStrictEqual({ first: "App 100", now: 99, focus: "Pin App 100" });

    // A later search starts over from the first part, without the old unpin pulling it back down.
    await search("app");
    expect(places()).toHaveLength(60);
  });

  it("starts over from the first part when searching or changing filter after scrolling down", async () => {
    const { reachEnd } = scrolledByHand();
    await shown(many(130));
    await reachEnd();
    expect(places()).toHaveLength(120);

    await search("app");
    const searched = places().length;
    await search("");
    const cleared = places().length;
    await reachEnd();
    await filterBy("Published");
    const filtered = places().length;

    expect({ searched, cleared, filtered }).toStrictEqual({
      searched: 60,
      cleared: 60,
      filtered: 60,
    });
  });

  it("keeps the page for a new account, with the views, the search and New app, saying in one line there are no Apps", async () => {
    const calls = await shown([], "builder");

    expect({
      heading: document.querySelector("h1")?.textContent,
      views: views().map(({ says }) => says),
      search: named("Search apps") !== null,
      newApp: newApp(),
      line: line(),
      calls,
    }).toStrictEqual({
      heading: "Apps",
      views: ["My apps", "Shared apps", "Company apps", "All apps"],
      search: true,
      newApp: "/apps/new",
      line: "You have no apps of your own yet.",
      calls: [],
    });
  });

  it("offers New app to no one who doesn't build", async () => {
    await shown(
      [
        overview("Invoices", "2026-10-01T08:00:00.000Z", true, {
          owner: "user-2",
          role: "user",
        }),
      ],
      "user"
    );

    expect({ newApp: newApp(), tiles: places().length }).toStrictEqual({
      newApp: null,
      tiles: 1,
    });
  });
});
