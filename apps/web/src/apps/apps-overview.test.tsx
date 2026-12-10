// @vitest-environment happy-dom
import { appPicturePath } from "@grasp-os/shared/apps";
import type { App, AppOverview, AppReach } from "@grasp-os/shared/apps";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { Opportunity } from "@grasp-os/shared/opportunities";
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
import { afterEach, describe, expect, it } from "vite-plus/test";

import { navigation, readAheadFor } from "../navigation.ts";
import { Route } from "../routes/_shell.apps.index.tsx";
import { AppsOverview } from "./apps-overview.tsx";

// The Apps page as people read it, from the Apps core lists
// (`apps.overview`), faked at the RPC boundary: each App one card that
// opens the App, the newest first, with where it stands; its window runs
// no App; its menu opens
// it, leads to its settings and lets its builders archive and restore it;
// the Apps in three tabs by how core says the person reaches each, their
// own, shared with them by name and the company's, read in one call; a search over their names; Build new app for who builds.
// With none, who builds starts from the largest routine the Brain found,
// or from ideas, each opening Make something with it.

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
    reach = "mine",
  }: {
    archived?: boolean;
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
    process: null,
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

interface Listed {
  apps: AppOverview[];
  findings: Opportunity[];
}

const isListed = (data: unknown): data is Listed =>
  typeof data === "object" && data !== null && "apps" in data;

/** A routine the Brain found to make an App of. */
const finding = (
  routine: string,
  change: Partial<Opportunity> = {}
): Opportunity => ({
  routine,
  evidence: `evidence-${routine}`,
  name: routine,
  team: "team-1",
  steps: [],
  casesPerWeek: null,
  hoursPerWeek: null,
  basis: "described",
  seen: null,
  differs: null,
  form: "app",
  covers: null,
  setup: [],
  personApproves: [],
  dismissed: false,
  ...change,
});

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
  role: Identity["role"] = "builder",
  routines: Opportunity[] = []
): Promise<string[]> => {
  const calls: string[] = [];
  let apps = listed;
  let findings = routines;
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
    opportunities: {
      dismiss: async ({ routine }: { routine: string }): Promise<void> => {
        calls.push(`dismiss ${routine}`);
        findings = findings.filter((each) => each.routine !== routine);
        await Promise.resolve();
      },
    },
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
    loader: async () => await Promise.resolve({ apps, findings }),
  });
  const Page = () => {
    const loaded: unknown = useRouterState<AnyRouter>({
      select: ({ matches }) => matches.at(0)?.loaderData,
    });
    return isListed(loaded) ? (
      <AppsOverview
        findings={loaded.findings}
        listed={loaded.apps}
        viewer={viewerOf(role)}
      />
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

/** What describes the card's link last: where its App stands. */
const statusOf = (place: Element): string | undefined => {
  const ids =
    place.querySelector("a")?.getAttribute("aria-describedby")?.split(" ") ??
    [];
  const last = ids.at(-1);
  return last === undefined
    ? undefined
    : (document.querySelector(`#${last}`)?.textContent ?? undefined);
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

/** Each card's name, where it leads and the status it shows. */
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

/** The window of `name`: the frame's first part, under its drawn ground. */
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
    'input[aria-label="Search the Apps"]'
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

/** Where each link that says `label` leads. */
const links = (label: string): (string | null)[] =>
  [...document.querySelectorAll("a")]
    .filter((link) => link.textContent === label)
    .map((link) => link.getAttribute("href"));

/** Where each idea to start from leads. */
const ideas = (): (string | null)[] =>
  [...document.querySelectorAll('[aria-label="Starting ideas"] a')].map(
    (link) => link.getAttribute("href")
  );

/** Puts the routine shown aside. */
const notNow = async (): Promise<void> => {
  const button = [...document.querySelectorAll("button")].find(
    (each) =>
      each.textContent === "Not now" ||
      each.getAttribute("aria-label") === "Not now"
  );
  if (button === undefined) {
    throw new Error("No Not now");
  }
  await act(async () => {
    button.click();
    await Promise.resolve();
  });
  await settled();
};

const makeLink = (): string | null | undefined =>
  [...document.querySelectorAll("a")]
    .find((link) => link.textContent === "Build new app")
    ?.getAttribute("href");

describe(AppsOverview, () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("lists each App once, the newest first, with where it stands, each opening the App", async () => {
    const invoices = overview("Invoices", "2026-10-01T08:00:00.000Z", true);
    const holidays = overview("Holidays", "2026-10-20T08:00:00.000Z", false);
    const old = overview("Old desk", "2026-09-01T08:00:00.000Z", true, {
      archived: true,
    });
    await shown([invoices, old, holidays]);

    expect({ cards: cards(), makeLink: makeLink() }).toStrictEqual({
      cards: [
        {
          name: "Holidays",
          href: `/apps/${holidays.app.id}`,
          status: "Only you see this",
        },
        {
          name: "Invoices",
          href: `/apps/${invoices.app.id}`,
          status: "Your team uses it",
        },
        { name: "Old desk", href: `/apps/${old.app.id}`, status: "Archived" },
      ],
      makeLink: "/?make=app",
    });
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
          status: "Your team uses it",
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
      { context: { core, identity: { role: "admin" } } } as never
    );

    // With Apps listed, the Brain's routines aren't read, not even for an admin.
    expect({ calls, loaded }).toStrictEqual({
      calls: [{ call: "apps.overview", round: 1 }],
      loaded: { state: "ready", data: { listed, findings: [] } },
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

  it("offers Build new app to who builds alone, also before there is any App, with ideas that each open Make something with it", async () => {
    await shown([], "builder");
    const builder = {
      makeLinks: links("Build new app"),
      heading: document.querySelector("h2")?.textContent,
      ideas: ideas(),
    };
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    await shown([], "user");

    const user = {
      makeLinks: links("Build new app"),
      said: document.body.textContent.includes("No Apps yet"),
      ideas: ideas(),
    };

    expect({ builder, user }).toStrictEqual({
      builder: {
        makeLinks: ["/?make=app"],
        heading: "Build your first App",
        ideas: [
          "/?make=app&idea=invoice-approvals",
          "/?make=app&idea=quote-tracker",
          "/?make=app&idea=new-hires",
        ],
      },
      user: { makeLinks: [], said: true, ideas: [] },
    });
  });

  it("leads an empty page with the largest routine the Brain found, its hours and figures, to draft as an App", async () => {
    await shown([], "admin", [
      finding("answering client requests", {
        hoursPerWeek: 20.8,
        casesPerWeek: 50,
        setup: ["Exact"],
      }),
      finding("filing receipts", { hoursPerWeek: 2 }),
    ]);

    expect({
      heading: document.querySelector("h2")?.textContent,
      sentence: document.querySelector("section h2 + p")?.textContent,
      figures: [...document.querySelectorAll("section dl > div")].map(
        (figure) => figure.textContent
      ),
      draft: links("Draft an App"),
      // Build new app stays quietly beside Draft an App, not in the page header.
      makeLinks: links("Build new app"),
      headerAction: document.querySelector(
        "header a, [data-slot='page-header'] a"
      ),
      ideas: ideas(),
    }).toStrictEqual({
      heading: "Answering client requests",
      sentence: "Takes your team about 21 hours a week — draft an App for it.",
      figures: ["cases a week50", "hours a week by hand21"],
      draft: ["/?make=app&opportunity=answering+client+requests"],
      makeLinks: ["/?make=app"],
      headerAction: null,
      ideas: [
        "/?make=app&idea=invoice-approvals",
        "/?make=app&idea=quote-tracker",
        "/?make=app&idea=new-hires",
      ],
    });
  });

  it("puts a routine aside on Not now, and leads with the next, then the ideas alone", async () => {
    const calls = await shown([], "admin", [
      finding("answering client requests", { hoursPerWeek: 20 }),
      finding("filing receipts"),
    ]);

    await notNow();
    const next = document.querySelector("h2")?.textContent;
    await notNow();

    expect({
      calls,
      next,
      last: document.querySelector("h2")?.textContent,
    }).toStrictEqual({
      calls: ["dismiss answering client requests", "dismiss filing receipts"],
      next: "Filing receipts",
      last: "Build your first App",
    });
  });
});
