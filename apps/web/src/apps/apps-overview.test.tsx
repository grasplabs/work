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
import { AppsOverview } from "./apps-overview.tsx";
import { firstAppBuildMs } from "./first-app-scene.tsx";

// The Apps page as people read it, from the Apps core lists
// (`apps.overview`), faked at the RPC boundary: each App one card that
// opens the App, the newest first, with where it stands as a pill at its
// foot; its window runs no App; its menu opens
// it, leads to its settings and lets its builders archive and restore it;
// the Apps in three tabs by how core says the person reaches each, their
// own, shared with them by name and the company's, read in one call; a
// search over their names; for who builds, New app as the gallery's first
// card, or first-run examples before there is any App.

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
  const put = (id: string, archived: boolean): App => {
    apps = apps.map((each) =>
      each.app.id === id ? { ...each, app: { ...each.app, archived } } : each
    );
    const found = apps.find((each) => each.app.id === id);
    if (found === undefined) {
      throw new Error("No such App");
    }
    return found.app;
  };
  const session = {
    apps: {
      archive: async (id: string): Promise<App> => {
        calls.push(`archive ${id}`);
        return await Promise.resolve(put(id, true));
      },
      restore: async (id: string): Promise<App> => {
        calls.push(`restore ${id}`);
        return await Promise.resolve(put(id, false));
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
  // The App a card opens: what its page reads, as core is asked for it.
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
    // The app's own: a touched card's App is read (navigation.ts), once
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

/** Every App in the tab shown: its card. */
const places = (): Element[] => [
  ...document.querySelectorAll('[role="tabpanel"] article'),
];

/** What describes the card's link last, in the card itself: where its App stands, its pill. */
const statusOf = (place: Element): string | undefined => {
  const ids =
    place.querySelector("a")?.getAttribute("aria-describedby")?.split(" ") ??
    [];
  const last = ids.at(-1);
  return last === undefined
    ? undefined
    : (place.querySelector(`[id="${last}"]`)?.textContent ?? undefined);
};

/** The tabs: what each says, and whether it is the one shown. */
const tabs = () =>
  [...document.querySelectorAll<HTMLElement>('[role="tab"]')].map((tab) => ({
    says: tab.textContent.trim(),
    shown: tab.getAttribute("aria-selected") === "true",
  }));

/** Shows the tab that says `label`. */
const showTab = async (label: string): Promise<void> => {
  const tab = [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find(
    (each) => each.textContent.trim() === label
  );
  if (tab === undefined) {
    throw new Error(`No tab ${label}`);
  }
  await act(async () => {
    tab.click();
    await Promise.resolve();
  });
};

/** Each card's name, where it leads and the status its pill shows. */
const cards = () =>
  places().map((place) => ({
    name: place.querySelector("a")?.textContent,
    href: place.querySelector("a")?.getAttribute("href"),
    status: statusOf(place),
  }));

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

/** The window of `name`: the stage's first part, over its drawn ground. */
const windowIn = (name: string): Element | null =>
  placeOf(name).querySelector("article > div > div");

/** What the window of `name` holds: the address of an App running in it, its picture, or what it says instead. */
const windowOf = (name: string) => {
  const shows = windowIn(name);
  return {
    runs: shows?.querySelector("iframe")?.getAttribute("src") ?? null,
    picture: shows?.querySelector("img")?.getAttribute("src") ?? null,
    says: shows?.querySelector("p")?.textContent ?? null,
  };
};

/** Opens the "…" of `name`, and gives its items: what each says and where it leads. */
const menuOf = async (name: string) => {
  const more = placeOf(name).querySelector<HTMLButtonElement>("button");
  await act(async () => {
    more?.click();
    await Promise.resolve();
  });
  return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
};

const said = (items: readonly HTMLElement[]) =>
  items.map((item) => ({
    says: item.textContent.trim(),
    to: item.getAttribute("href"),
  }));

/** Chooses `label` from the open menu. */
const choose = async (
  items: readonly HTMLElement[],
  label: string
): Promise<void> => {
  const item = items.find((each) => each.textContent.trim() === label);
  if (item === undefined) {
    throw new Error(`No ${label}`);
  }
  await act(async () => {
    item.click();
    await Promise.resolve();
  });
  await settled();
};

/** Presses the dialog's button `label`. */
const answer = async (label: string): Promise<void> => {
  const found = [
    ...document.querySelectorAll<HTMLButtonElement>(
      '[role="alertdialog"] button'
    ),
  ].find((each) => each.textContent.trim() === label);
  if (found === undefined) {
    throw new Error(`No answer ${label}`);
  }
  await act(async () => {
    found.click();
    await Promise.resolve();
  });
  await settled();
};

/** Types `value` into the search, as React hears a person type. */
const search = async (value: string): Promise<void> => {
  const box = document.querySelector<HTMLInputElement>(
    'input[type="search"][aria-label="Search the Apps"]'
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

/** The gallery's New app card in the tab shown: what it says and where it leads; null if none. */
const newAppCard = () => {
  const card = document.querySelector(
    '[role="tabpanel"] [data-slot="app-card-new"]'
  );
  return card === null
    ? null
    : {
        says: card.textContent,
        to: card.getAttribute("href"),
        first: card.parentElement?.firstElementChild === card,
      };
};

const foreground = () => [
  ...document.querySelectorAll<HTMLImageElement>(
    "[data-slot='first-run-hero'] img"
  ),
];

// The browser tells the hero it has entered the viewport. The test can
// choose when this happens independently of the page's router settling.
const observeHero = () => {
  const enter = vi.fn<() => void>();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      notify: ((entries: { isIntersecting: boolean }[]) => void) | undefined;
      constructor(notify: (entries: { isIntersecting: boolean }[]) => void) {
        this.notify = notify;
      }
      observe(element: Element) {
        if (element.matches("[data-slot='first-run-hero']")) {
          enter.mockImplementation(() => {
            this.notify?.([{ isIntersecting: true }]);
          });
        }
      }
      disconnect() {
        this.notify = undefined;
      }
    }
  );
  return enter;
};

describe(AppsOverview, () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    sessionStorage.removeItem("grasp.apps.builders");
  });

  it("lists each App once, the newest first, with where it stands, each opening the App", async () => {
    // Whatever process an App serves, its foot says only where it stands.
    const invoices = overview("Invoices", "2026-10-01T08:00:00.000Z", true, {
      process: "p2p",
    });
    const holidays = overview("Holidays", "2026-10-20T08:00:00.000Z", false);
    const old = overview("Old desk", "2026-09-01T08:00:00.000Z", true, {
      archived: true,
    });
    await shown([invoices, old, holidays]);

    expect(cards()).toStrictEqual([
      {
        name: "Holidays",
        href: `/apps/${holidays.app.id}`,
        status: "Draft",
      },
      {
        name: "Invoices",
        href: `/apps/${invoices.app.id}`,
        status: "Published",
      },
      { name: "Old desk", href: `/apps/${old.app.id}`, status: "Archived" },
    ]);
  });

  it("starts reading an App as its card is touched, before it is opened, and stays on the Apps", async () => {
    const invoices = overview("Invoices", "2026-10-01T08:00:00.000Z", true);
    const holidays = overview("Holidays", "2026-10-20T08:00:00.000Z", false);
    const calls = await shown([invoices, holidays]);
    const link = places()
      .find((place) => place.querySelector("a")?.textContent === "Invoices")
      ?.querySelector("a");
    if (link === undefined || link === null) {
      throw new Error("No card for Invoices");
    }
    const before = [...calls];

    await act(async () => {
      link.dispatchEvent(new Event("touchstart", { bubbles: true }));
      await Promise.resolve();
    });
    await settled();

    expect({ before, calls, cards: cards().length }).toStrictEqual({
      before: [],
      calls: [`read ${invoices.app.id}`],
      cards: 2,
    });
  });

  it("keeps every App's window quiet, running no App in it, whether it has a page to run or not", async () => {
    await shown([
      overview("Invoices", "2026-10-01T08:00:00.000Z", true),
      overview("Holidays", "2026-10-20T08:00:00.000Z", false),
      overview("Old desk", "2026-09-01T08:00:00.000Z", true, {
        archived: true,
      }),
    ]);
    expect({
      live: windowOf("Invoices"),
      draft: windowOf("Holidays"),
      archived: windowOf("Old desk"),
    }).toStrictEqual({
      live: { runs: null, picture: null, says: "No preview yet" },
      draft: { runs: null, picture: null, says: "No preview yet" },
      archived: { runs: null, picture: null, says: "No preview yet" },
    });
  });

  it("shows the picture core keeps of an App in its window, and its quiet line once that won't load", async () => {
    const invoices = overview("Invoices", "2026-10-01T08:00:00.000Z", true, {
      picture: appPicturePath("invoices", 3, "pic-1"),
    });
    await shown([
      invoices,
      overview("Holidays", "2026-10-20T08:00:00.000Z", true),
    ]);
    expect({
      pictured: windowOf("Invoices"),
      none: windowOf("Holidays"),
    }).toStrictEqual({
      pictured: {
        runs: null,
        picture: appPicturePath("invoices", 3, "pic-1"),
        says: null,
      },
      none: { runs: null, picture: null, says: "No preview yet" },
    });

    // Gone, or no longer the person's to see.
    act(() => {
      windowIn("Invoices")
        ?.querySelector("img")
        ?.dispatchEvent(new Event("error"));
    });
    expect(windowOf("Invoices")).toStrictEqual({
      runs: null,
      picture: null,
      says: "No preview yet",
    });
  });

  it("opens the App, its full page and its settings from a card's menu by links, so they open in a new tab too", async () => {
    const invoices = overview("Invoices", "2026-10-01T08:00:00.000Z", true, {
      role: "user",
    });
    await shown([invoices], "user");

    expect(said(await menuOf("Invoices"))).toStrictEqual([
      { says: "Open", to: `/apps/${invoices.app.id}` },
      { says: "Open full page", to: `/apps/${invoices.app.id}/full` },
      { says: "Settings", to: `/apps/${invoices.app.id}/settings` },
    ]);
  });

  it("archives an App from its card's menu once its builder confirms, and restores it from there", async () => {
    const invoices = overview("Invoices", "2026-10-01T08:00:00.000Z", true);
    const calls = await shown([invoices]);
    await choose(await menuOf("Invoices"), "Archive");
    const asked = {
      calls: [...calls],
      asks: document.querySelector('[role="alertdialog"] h2')?.textContent,
    };
    await answer("Archive");
    const archived = cards();
    await choose(await menuOf("Invoices"), "Restore");

    expect({ asked, archived, calls, restored: cards() }).toStrictEqual({
      asked: { calls: [], asks: "Archive Invoices?" },
      archived: [
        {
          name: "Invoices",
          href: `/apps/${invoices.app.id}`,
          status: "Archived",
        },
      ],
      calls: [`archive ${invoices.app.id}`, `restore ${invoices.app.id}`],
      restored: [
        {
          name: "Invoices",
          href: `/apps/${invoices.app.id}`,
          status: "Published",
        },
      ],
    });
  });

  it("sorts the Apps into the person's own, those shared with them by name and the company's, opening on the first that has any", async () => {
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
    const opened = { tabs: tabs(), cards: cards().map(({ name }) => name) };
    await showTab("Company apps");
    const companyCards = cards().map(({ name }) => name);
    await showTab("My apps");

    expect({
      opened,
      company: companyCards,
      mine: cards(),
      said: document.body.textContent.includes(
        "Apps you build or answer for stand here."
      ),
    }).toStrictEqual({
      opened: {
        tabs: [
          { says: "My apps", shown: false },
          { says: "Shared apps", shown: true },
          { says: "Company apps", shown: false },
        ],
        cards: ["Expenses"],
      },
      company: ["Desk"],
      mine: [],
      said: true,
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
    const found = cards().map(({ name }) => name);
    await search("payroll");

    expect({
      found,
      none: cards(),
      said: document.body.textContent.includes("No App is called “payroll”"),
    }).toStrictEqual({
      found: ["Invoice archive", "Invoices"],
      none: [],
      said: true,
    });
  });

  it("opens the New app workspace from each example and the first App action", async () => {
    const media = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query) => {
      const result = media(query);
      if (query.includes("prefers-reduced-motion")) {
        Object.defineProperty(result, "matches", { value: true });
      }
      return result;
    });
    const calls = await shown([], "builder");
    const hero = document.querySelector("[data-slot='first-run-hero']");
    expect(hero?.getAttribute("aria-hidden")).toBe("true");
    expect(foreground().map((image) => image.alt)).toStrictEqual([""]);
    const links = [...document.querySelectorAll("a")];
    expect({
      heading: document.querySelector("h1")?.textContent,
      tabs: tabs(),
      choices: links.map((link) => link.textContent),
      destinations: links.map((link) => link.getAttribute("href")),
      calls,
    }).toStrictEqual({
      heading: "Build your first App",
      tabs: [],
      choices: [
        expect.stringContaining("Track invoice approvals"),
        expect.stringContaining("Track open quotes"),
        expect.stringContaining("Onboard new hires"),
        expect.stringContaining("New app"),
      ],
      destinations: [
        "/apps/new?idea=invoice",
        "/apps/new?idea=quote",
        "/apps/new?idea=checklist",
        "/apps/new",
      ],
      calls: [],
    });
  });

  it("shows the finished illustration if a layer cannot decode", async () => {
    const enter = observeHero();
    vi.spyOn(HTMLImageElement.prototype, "decode").mockRejectedValue(
      new Error("broken image")
    );
    await shown([]);
    expect(foreground().length).toBeGreaterThan(1);
    await act(async () => {
      enter();
      await Promise.resolve();
    });
    expect(foreground()).toHaveLength(1);
  });

  it("gives up waiting for a stalled layer even if it decodes later", async () => {
    const enter = observeHero();
    const layer = Promise.withResolvers<boolean>();
    vi.spyOn(HTMLImageElement.prototype, "decode").mockImplementation(
      async () => {
        await layer.promise;
      }
    );
    await shown([]);
    vi.useFakeTimers();
    act(() => {
      enter();
      vi.advanceTimersByTime(6000);
    });
    expect(foreground()).toHaveLength(1);
    await act(async () => {
      layer.resolve(true);
      await layer.promise;
    });
    expect(foreground()).toHaveLength(1);
  });

  it("puts away the grips, socket and off track and returns to a single finished picture on the next visit", async () => {
    const enter = observeHero();
    vi.spyOn(HTMLImageElement.prototype, "decode").mockImplementation(
      async () => {
        await Promise.resolve();
      }
    );
    await shown([]);
    await act(async () => {
      enter();
      await Promise.resolve();
    });
    const layers = foreground();
    act(() => {
      for (const layer of layers) {
        layer.dispatchEvent(new Event("animationend", { bubbles: true }));
      }
    });
    expect(foreground()).toHaveLength(layers.length - 4);
    act(() => {
      root?.unmount();
    });
    await shown([]);
    expect(foreground()).toHaveLength(1);
  });

  it("counts visible time only and finishes even without an animation end event", async () => {
    const enter = observeHero();
    vi.spyOn(HTMLImageElement.prototype, "decode").mockImplementation(
      async () => {
        await Promise.resolve();
      }
    );
    const visibility = vi
      .spyOn(document, "visibilityState", "get")
      .mockReturnValue("hidden");
    await shown([]);
    vi.useFakeTimers();
    await act(async () => {
      enter();
      await Promise.resolve();
    });
    const layers = foreground().length;
    expect(sessionStorage.getItem("grasp.apps.builders")).toBeNull();
    const show = (state: DocumentVisibilityState) => {
      visibility.mockReturnValue(state);
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
    };
    show("visible");
    act(() => {
      vi.advanceTimersByTime(firstAppBuildMs / 2);
    });
    show("hidden");
    act(() => {
      vi.advanceTimersByTime(firstAppBuildMs * 2);
    });
    expect(foreground()).toHaveLength(layers);
    show("visible");
    act(() => {
      vi.advanceTimersByTime(firstAppBuildMs / 2);
    });
    expect(foreground()).toHaveLength(layers);
    act(() => {
      vi.advanceTimersToNextTimer();
    });
    expect(foreground()).toHaveLength(layers - 4);
  });

  it("tells a reader there are no Apps yet", async () => {
    await shown([], "user");

    expect(document.body.textContent).toContain("No Apps yet");
  });

  it("offers New app as the gallery's first card to who builds, on their own and the company's Apps, not while searching", async () => {
    await shown([
      overview("Invoices", "2026-10-01T08:00:00.000Z", true),
      overview("Expenses", "2026-10-02T08:00:00.000Z", true, {
        owner: "user-2",
        role: "user",
        reach: "shared",
      }),
    ]);
    const card = {
      says: "New appDescribe it and Grasp builds it.",
      to: "/apps/new",
      first: true,
    };
    const header = document.body.textContent.includes(
      "Tools your company built with Grasp, ready to open."
    );
    const mine = newAppCard();
    await showTab("Shared apps");
    const shared = newAppCard();
    await showTab("Company apps");
    const company = {
      card: newAppCard(),
      said: document.body.textContent.includes(
        "Your company has no other Apps yet."
      ),
    };
    await showTab("My apps");
    await search("invoice");
    const searching = newAppCard();

    expect({ header, mine, shared, company, searching }).toStrictEqual({
      header: true,
      mine: card,
      shared: null,
      company: { card, said: true },
      searching: null,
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

    expect({ card: newAppCard(), cards: cards().length }).toStrictEqual({
      card: null,
      cards: 1,
    });
  });
});
