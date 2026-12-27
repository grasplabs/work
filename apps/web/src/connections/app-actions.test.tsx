// @vitest-environment happy-dom
import type { ListedConnection } from "@grasp-os/shared/connections";
import type {
  CatalogTool,
  OfferedCatalog,
} from "@grasp-os/shared/connector-catalog";
import type { Identity } from "@grasp-os/shared/rpc";
import type { ConnectionWorkflows } from "@grasp-os/shared/workflows";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { IntegrationAppPage } from "./app-page.tsx";
import { integrationsOf } from "./integrations.ts";
import { usePageChoices } from "./tool-choice-reads.ts";

// Connecting an app from its page, against core's connections as the page
// reaches them over RPC, faked: Microsoft 365 connects in the connect
// dialog, for everyone where an admin chooses it and otherwise for the
// person alone, saying where they'll sign in; and a lapsed connection
// that can't be signed in to again here keeps what Manage offers.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// Someone who asked for less motion: nothing waits on animations the test
// DOM can't run.
Reflect.set(window, "matchMedia", (query: string) => ({
  matches: query.includes("reduce"),
  media: query,
  onchange: null,
  addEventListener: () => {
    // Nothing changes during a test.
  },
  removeEventListener: () => {
    // Nothing to stop.
  },
  dispatchEvent: () => false,
}));

const tools: CatalogTool[] = [
  {
    name: "HUBSPOT_LIST_CONTACTS",
    description: null,
    inputs: [],
    readOnly: true,
  },
  {
    name: "HUBSPOT_CREATE_NOTE",
    description: null,
    inputs: [],
    readOnly: false,
  },
];

const entry = (
  source: "native" | "connector",
  id: string,
  name: string,
  more: Partial<OfferedCatalog["entries"][number]> = {}
): OfferedCatalog["entries"][number] => ({
  source,
  id,
  name,
  categories: ["CRM"],
  toolCount: tools.length,
  logo: null,
  group: "Other",
  auth: "managed",
  offered: true,
  ...more,
});

const person = (change: Partial<Identity> = {}): Identity => ({
  userId: "u1",
  email: "ada@example.com",
  name: "Ada",
  role: "admin",
  teams: [],
  staff: false,
  expiresAt: "2026-12-31T00:00:00.000Z",
  ...change,
});

let root: Root | undefined;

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

/** What starting a native provider's sign-in sends to core. */
interface Started {
  provider: string;
  scope: string;
  returnTo: string;
}

/** The overview of `id`'s page, as `identity` sees it, recording each connect sent to core. */
const opened = async (
  id: string,
  connections: ListedConnection[],
  identity: Identity = person(),
  given: {
    catalogTools?: () => Promise<CatalogTool[]>;
    /** How core answers a native sign-in's start; refused at once by default. */
    start?: (request: Started) => Promise<{ url: string }>;
    /** Which workflows use each connection. */
    uses?: ConnectionWorkflows[];
  } = {}
): Promise<Started[]> => {
  const sent: Started[] = [];
  const loadedTools = await (given.catalogTools?.() ?? Promise.resolve(tools));
  const api = {
    catalogTools:
      given.catalogTools ??
      (async (): Promise<CatalogTool[]> => await Promise.resolve(tools)),
    start: async (request: Started): Promise<{ url: string }> => {
      sent.push(request);
      return await (given.start?.(request) ??
        Promise.reject(new Error("Not now")));
    },
  };
  const core = {
    withSession: async <T,>(
      action: (session: { connections: typeof api }) => Promise<T>
    ): Promise<T> => await action({ connections: api }),
  };
  const integration = integrationsOf(
    [
      // A suite, as connect marks it, and where its sign-in page is, as
      // the catalog names it.
      entry("native", "microsoft", "Microsoft 365", {
        suite: true,
        signInHost: "login.microsoftonline.com",
      }),
      // An app at the company's own name under the vendor's, which takes
      // a key: no suite, and not signed in to again until lists show its
      // address.
      entry("native", "books", "Books", {
        auth: "key",
        hosts: [{ template: "{company}.books.test", under: "books.test" }],
      }),
      // The same, connected for the whole company alone: its account
      // lookup names no address to prove a person's own.
      entry("native", "ledgers", "Ledgers", {
        auth: "key",
        hosts: [{ template: "{company}.ledgers.test", under: "ledgers.test" }],
        sharedOnly: true,
      }),
    ],
    connections
  ).find((each) => each.id === id);
  if (integration === undefined) {
    throw new Error(`No ${id}`);
  }
  const Page = () => {
    const pageChoices = usePageChoices("page");
    return (
      <IntegrationAppPage
        audiences={{
          read: { state: "loading" },
          onChanged: () => {
            // The overview reads no audiences.
          },
        }}
        blockable={undefined}
        identity={identity}
        integration={integration}
        pageChoices={pageChoices}
        tools={{ state: "ready", data: loadedTools }}
        uses={{ state: "ready", data: given.uses ?? [] }}
        view="overview"
      />
    );
  };
  const rootRoute = createRootRoute({ component: Page });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory(),
    context: { core },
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
  await settled();
  return sent;
};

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

/** The buttons named `text`, by their label or their words. */
const buttons = (text: string): HTMLElement[] =>
  [...document.querySelectorAll<HTMLElement>("button, [role=menuitem]")].filter(
    (each) =>
      (each.getAttribute("aria-label") ?? each.textContent.trim()) === text
  );

/** The scope cards' radios named `title` (the card is the radio's label). */
const scopeRadios = (title: string): HTMLInputElement[] =>
  [
    ...document.querySelectorAll<HTMLInputElement>('input[type="radio"]'),
  ].filter(
    (each) =>
      document.querySelector(
        `[id="${each.getAttribute("aria-labelledby") ?? ""}"]`
      )?.textContent === title
  );

/** A dialog's action, which carries its working and failed words too. */
const dialogAction = (text: string): HTMLElement | undefined =>
  [
    ...document.querySelectorAll<HTMLElement>(
      '[data-slot="dialog-footer"] button, [data-slot="alert-dialog-footer"] button'
    ),
  ].find((each) => each.textContent.startsWith(text));

/** The open dialog titled `title`. */
const dialogOf = (title: string): Element | undefined =>
  [...document.querySelectorAll('[role="dialog"]')].find((each) =>
    each.textContent.includes(title)
  );

describe("connecting an app from its page", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.innerHTML = "";
  });

  it("starts a native sign-in once per press, and goes only where the newest start sends it", async () => {
    const assign = vi
      .spyOn(window.location, "assign")
      .mockImplementation(() => {
        // The browser stays here for the test to read.
      });
    const answers = [
      Promise.withResolvers<{ url: string }>(),
      Promise.withResolvers<{ url: string }>(),
    ];
    let calls = 0;
    const sent = await opened("microsoft", [], person(), {
      start: async () => {
        const answer = answers[calls];
        calls += 1;
        if (answer === undefined) {
          throw new Error("Started too often");
        }
        return await answer.promise;
      },
    });
    await press(buttons("Connect")[0]);
    // While core starts it, there is no Sign in to press again.
    await press(dialogAction("Sign in to Microsoft 365"));
    const once = {
      starts: sent.length,
      again: dialogAction("Sign in to Microsoft 365"),
    };
    // Closed by its corner, and opened again, for everyone this time.
    await press(buttons("Close").at(-1));
    await press(buttons("Connect")[0]);
    await press(scopeRadios("For the company")[0]);
    await press(dialogAction("Sign in to Microsoft 365"));
    // The first, just for the admin, answers last: it sends the browser nowhere.
    await act(async () => {
      answers[1]?.resolve({ url: "https://login.example.test/shared" });
      await Promise.resolve();
    });
    await settled();
    await act(async () => {
      answers[0]?.resolve({ url: "https://login.example.test/personal" });
      await Promise.resolve();
    });
    await settled();
    const went = assign.mock.calls.map(([url]) => String(url));
    assign.mockRestore();

    expect({
      once,
      scopes: sent.map((each) => ("scope" in each ? each.scope : each)),
      went,
    }).toStrictEqual({
      once: { starts: 1, again: undefined },
      scopes: ["personal", "shared"],
      went: ["https://login.example.test/shared"],
    });
  });

  it("has an admin connect Microsoft 365 for the company, saying where they'll sign in", async () => {
    const sent = await opened("microsoft", []);
    await press(buttons("Connect")[0]);
    const where = dialogOf("Connect Microsoft 365")?.textContent.includes(
      "login.microsoftonline.com"
    );
    await press(scopeRadios("For the company")[0]);
    await press(dialogAction("Sign in to Microsoft 365"));

    expect({ where, sent }).toStrictEqual({
      where: true,
      sent: [
        {
          provider: "microsoft",
          scope: "shared",
          returnTo: "/connectors/native:microsoft",
        },
      ],
    });
  });

  it("has a member connect Microsoft 365 for themselves alone, with no choice", async () => {
    const sent = await opened("microsoft", [], person({ role: "user" }));
    await press(buttons("Connect")[0]);
    const choice = scopeRadios("For the company").length;
    await press(dialogAction("Sign in to Microsoft 365"));

    expect({ choice, sent }).toStrictEqual({
      choice: 0,
      sent: [
        {
          provider: "microsoft",
          scope: "personal",
          returnTo: "/connectors/native:microsoft",
        },
      ],
    });
  });

  it("signs in again to the account whose access ran out, beside one that works, from Manage", async () => {
    const works: ListedConnection = {
      id: "c1",
      source: "native",
      provider: "microsoft",
      suite: true,
      name: "Microsoft 365",
      scope: "shared",
      status: "active",
      ownerUserId: null,
      connectedBy: "u1",
      connectedByName: "Ada",
      accountName: "ops@example.com",
      createdAt: "2026-10-01T00:00:00.000Z",
    };
    const sent = await opened("microsoft", [
      works,
      {
        ...works,
        id: "c2",
        scope: "personal",
        status: "needs_reauth",
        ownerUserId: "u1",
        accountName: "ada@example.com",
      },
    ]);
    await press(buttons("Manage")[0]);
    await press(buttons("Sign in again")[0]);
    await press(dialogAction("Sign in"));

    // The lapsed account's own sign-in: just for the person, as it was.
    expect(sent).toStrictEqual([
      {
        provider: "microsoft",
        scope: "personal",
        returnTo: "/connectors/native:microsoft?again=1",
      },
    ]);
  });

  it.each([
    [
      "an admin, of the company's",
      "books",
      "shared",
      person(),
      ["Connect another account"],
    ],
    [
      "a member, of their own",
      "books",
      "personal",
      person({ role: "user" }),
      ["Connect another account"],
    ],
    [
      "a member, of their own at an app now the company's alone",
      "ledgers",
      "personal",
      person({ role: "user" }),
      [],
    ],
  ] as const)(
    "keeps Manage (or omits it when empty) for %s lapsed connection that can't be signed in to again here, without saying an admin connects it",
    async (_who, app, scope, identity, menu) => {
      await opened(
        app,
        [
          {
            id: "b1",
            source: "native",
            provider: app,
            name: app,
            scope,
            status: "needs_reauth",
            ownerUserId: scope === "personal" ? "u1" : null,
            connectedBy: "u1",
            connectedByName: "Ada",
            accountName: "books-1",
            createdAt: "2026-10-01T00:00:00.000Z",
          },
        ],
        identity
      );
      let offered: string[] = [];
      if (buttons("Manage").length > 0) {
        await press(buttons("Manage")[0]);
        offered = [
          ...document.querySelectorAll<HTMLElement>("[role=menuitem]"),
        ].map((each) => each.textContent.trim());
      }

      expect({
        offered,
        waits: document.body.textContent.includes("An admin connects this"),
      }).toStrictEqual({
        offered: menu,
        waits: false,
      });
    }
  );
});
