// @vitest-environment happy-dom
import { composioConsentText } from "@grasp-os/shared/connect";
import type {
  CatalogTool,
  ComposioToolRule,
  ListedConnection,
  OfferedCatalog,
} from "@grasp-os/shared/connect";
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

import { IntegrationPanel } from "./integration-panel.tsx";
import { integrationsOf } from "./integrations.ts";

// One app's panel over the Integrations page, on the library's app panel,
// against core's connections as the page reaches them over RPC, faked: an
// admin connects a Composio toolkit in the library's consent dialog, for
// everyone, consenting to its text word for word, and connecting sends the
// tools chosen (reads on, changes off, to start) and that text; members
// get nothing to connect it with; Microsoft 365 connects in the library's
// connect dialog, for everyone where an admin chooses it and otherwise
// for the person alone, saying where they'll sign in; and whoever may
// sign in to a lapsed native connection again finds it under Manage.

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
  source: "native" | "composio",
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
  description: source === "native" ? null : `${name}, in a sentence.`,
  group: "Other",
  auth: "managed",
  offered: true,
  // A native entry here is a suite's, as connect marks it.
  ...(source === "native" && { suite: true }),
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

/** What connecting a toolkit sends to core, and each disconnect before it. */
interface Sent {
  toolkit: string;
  tools: (string | ComposioToolRule)[];
  consent: string;
  returnTo?: string;
}

/** What starting a native provider's sign-in sends to core. */
interface Started {
  provider: string;
  scope: string;
  returnTo: string;
}

/** The panel of `id`, as `identity` sees it, recording each toolkit connect sent to core. */
const opened = async (
  id: string,
  connections: ListedConnection[],
  identity: Identity = person(),
  given: {
    core?: object;
    catalogTools?: () => Promise<CatalogTool[]>;
    /** How core answers a native sign-in's start; refused at once by default. */
    start?: (request: Started) => Promise<{ url: string }>;
    /** Which workflows use each connection. */
    uses?: ConnectionWorkflows[];
  } = {}
): Promise<(Sent | Started | { disconnected: string })[]> => {
  const sent: (Sent | Started | { disconnected: string })[] = [];
  const api = {
    disconnect: async (connectionId: string): Promise<{ revoked: boolean }> => {
      sent.push({ disconnected: connectionId });
      return await Promise.resolve({ revoked: true });
    },
    catalogTools:
      given.catalogTools ??
      (async (): Promise<CatalogTool[]> => await Promise.resolve(tools)),
    connectToolkit: async (request: Sent): Promise<{ url: string }> => {
      sent.push(request);
      // Refused, so the browser stays here for the test to read.
      return await Promise.reject(new Error("Not now"));
    },
    start: async (request: Started): Promise<{ url: string }> => {
      sent.push(request);
      return await (given.start?.(request) ??
        Promise.reject(new Error("Not now")));
    },
  };
  const core = given.core ?? {
    withSession: async <T,>(
      action: (session: { connections: typeof api }) => Promise<T>
    ): Promise<T> => await action({ connections: api }),
  };
  const integration = integrationsOf(
    [
      entry("composio", "hubspot", "HubSpot"),
      // Where its sign-in page is, as the catalog names it.
      entry("native", "microsoft", "Microsoft 365", {
        signInHost: "login.microsoftonline.com",
      }),
      // An app at the company's own name under the vendor's, which takes
      // a key: no suite, and not signed in to again until lists show its
      // address.
      {
        ...entry("composio", "books", "Books", {
          auth: "key",
          hosts: [{ template: "{company}.books.test", under: "books.test" }],
        }),
        source: "native",
        description: null,
      },
      // The same, connected for the whole company alone: its account
      // lookup names no address to prove a person's own.
      {
        ...entry("composio", "ledgers", "Ledgers", {
          auth: "key",
          hosts: [
            { template: "{company}.ledgers.test", under: "ledgers.test" },
          ],
          sharedOnly: true,
        }),
        source: "native",
        description: null,
      },
    ],
    connections
  ).find((each) => each.id === id);
  if (integration === undefined) {
    throw new Error(`No ${id}`);
  }
  const rootRoute = createRootRoute({
    component: () => (
      <IntegrationPanel
        from={null}
        identity={identity}
        integration={integration}
        onClose={() => {
          // The test reads the panel, not it closing.
        }}
        uses={Promise.resolve({ state: "ready", data: given.uses ?? [] })}
      />
    ),
  });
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

/** The buttons named `text`, by their label or their words, wherever they stand (the panel and its dialog are layers of their own). */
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

/**
 * A dialog's action, which carries its working and failed words too: the
 * last such button, as the dialog stands over the panel and its Connect.
 */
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

describe("an app's panel", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.innerHTML = "";
  });

  it("has an admin connect a toolkit for everyone, consenting to its text word for word", async () => {
    const sent = await opened("hubspot", []);
    await press(buttons("Connect")[0]);
    await press(buttons("Read the full consent")[0]);
    const dialog = dialogOf("Connect HubSpot");
    const shown = {
      consent: dialog?.textContent.includes(composioConsentText) ?? false,
      // Who uses a toolkit isn't asked: it is always everyone.
      choice: scopeRadios("Just for you").length,
    };
    // Every tool on, the one that changes things asking first.
    await press(document.querySelectorAll('[data-slot="radio-group-item"]')[1]);
    await press(dialogAction("Allow and sign in"));

    expect({
      shown,
      sent,
      // Refused, it stays open and says so.
      failed: dialog?.querySelector('[role="alert"]') !== null,
    }).toStrictEqual({
      shown: { consent: true, choice: 0 },
      sent: [
        {
          toolkit: "hubspot",
          tools: [
            { name: "HUBSPOT_LIST_CONTACTS", read: true },
            "HUBSPOT_CREATE_NOTE",
          ],
          consent: composioConsentText,
          returnTo: "/connectors/composio:hubspot",
        },
      ],
      failed: true,
    });
  });

  it("sets every one of a toolkit's 120 tools at once, then keeps a change made to one tool after it", async () => {
    const many: CatalogTool[] = Array.from({ length: 120 }, (_, index) => ({
      name:
        index < 60
          ? `HUBSPOT_LIST_THINGS_${index}`
          : `HUBSPOT_UPDATE_THING_${index}`,
      description: null,
      inputs: [],
      readOnly: index < 60,
    }));
    const sent = await opened("hubspot", [], person(), {
      catalogTools: async () => await Promise.resolve(many),
    });
    await press(buttons("Connect")[0]);
    // Every read at once: the dialog starts with every tool that only reads.
    // Then one change allowed on its own, choosing per tool.
    await press(document.querySelectorAll('[data-slot="radio-group-item"]')[3]);
    const one = document.querySelector(
      '[aria-label="What Grasp may do: Update thing 77"]'
    );
    await press(
      [...(one?.querySelectorAll("button") ?? [])].find(
        (each) => each.textContent.trim() === "Write"
      )
    );
    await press(dialogAction("Allow and sign in"));

    const [first] = sent;
    const chosen = first !== undefined && "tools" in first ? first.tools : [];
    expect({
      reads: chosen.filter(
        (tool) => typeof tool !== "string" && tool.read === true
      ).length,
      changes: chosen.filter((tool) => typeof tool === "string"),
    }).toStrictEqual({ reads: 60, changes: ["HUBSPOT_UPDATE_THING_77"] });
  });

  it("has an admin connect a stopped toolkit again from what it allowed, disconnecting nothing", async () => {
    const stopped: ListedConnection = {
      id: "c-hubspot",
      source: "composio",
      provider: "hubspot",
      name: "hubspot",
      scope: "shared",
      status: "needs_reauth",
      ownerUserId: null,
      connectedBy: "u1",
      connectedByName: "Ada",
      accountName: null,
      createdAt: "2026-10-01T00:00:00.000Z",
      // A tool the catalog no longer lists starts off, not as it was.
      tools: [
        "HUBSPOT_LIST_CONTACTS",
        "HUBSPOT_CREATE_NOTE",
        "HUBSPOT_DROPPED",
      ],
      readTools: ["HUBSPOT_LIST_CONTACTS"],
      toolResources: { HUBSPOT_CREATE_NOTE: "contactId" },
    };
    const sent = await opened("hubspot", [stopped]);
    await press(buttons("Connect again")[0]);
    await press(dialogAction("Allow and sign in"));

    // Only the connect: the stopped connection stays, with its consent, its
    // audience and its permissions, until someone disconnects it.
    expect(
      sent.map((each) => ("toolkit" in each ? each.tools : each))
    ).toStrictEqual([
      [
        { name: "HUBSPOT_LIST_CONTACTS", read: true },
        { name: "HUBSPOT_CREATE_NOTE", resource: "contactId" },
      ],
    ]);
  });

  it("connects a stopped toolkit again allowing no read tool the stopped connection didn't", async () => {
    const stopped: ListedConnection = {
      id: "c-hubspot",
      source: "composio",
      provider: "hubspot",
      name: "hubspot",
      scope: "shared",
      status: "needs_reauth",
      ownerUserId: null,
      connectedBy: "u1",
      connectedByName: "Ada",
      accountName: null,
      createdAt: "2026-10-01T00:00:00.000Z",
      // A tool the catalog no longer lists starts off, not as it was.
      tools: [
        "HUBSPOT_LIST_CONTACTS",
        "HUBSPOT_CREATE_NOTE",
        "HUBSPOT_DROPPED",
      ],
      readTools: ["HUBSPOT_LIST_CONTACTS"],
      toolResources: { HUBSPOT_CREATE_NOTE: "contactId" },
    };
    const sent = await opened("hubspot", [
      { ...stopped, tools: ["HUBSPOT_CREATE_NOTE"], readTools: [] },
    ]);
    await press(buttons("Connect again")[0]);
    await press(dialogAction("Allow and sign in"));

    expect(
      sent.map((each) => ("toolkit" in each ? each.tools : each))
    ).toStrictEqual([[{ name: "HUBSPOT_CREATE_NOTE", resource: "contactId" }]]);
  });

  it("has an admin connect another account to a toolkit that works under Manage", async () => {
    const stopped: ListedConnection = {
      id: "c-hubspot",
      source: "composio",
      provider: "hubspot",
      name: "hubspot",
      scope: "shared",
      status: "needs_reauth",
      ownerUserId: null,
      connectedBy: "u1",
      connectedByName: "Ada",
      accountName: null,
      createdAt: "2026-10-01T00:00:00.000Z",
      // A tool the catalog no longer lists starts off, not as it was.
      tools: [
        "HUBSPOT_LIST_CONTACTS",
        "HUBSPOT_CREATE_NOTE",
        "HUBSPOT_DROPPED",
      ],
      readTools: ["HUBSPOT_LIST_CONTACTS"],
      toolResources: { HUBSPOT_CREATE_NOTE: "contactId" },
    };
    await opened("hubspot", [{ ...stopped, status: "active" }]);
    await press(buttons("Manage")[0]);
    await press(buttons("Connect another account")[0]);

    expect(dialogOf("Connect HubSpot")).toBeDefined();
  });

  it("has an admin connect again a stopped toolkit a workflow uses, beside one that works", async () => {
    const working: ListedConnection = {
      id: "c-working",
      source: "composio",
      provider: "hubspot",
      name: "hubspot",
      scope: "shared",
      status: "active",
      ownerUserId: null,
      connectedBy: "u1",
      connectedByName: "Ada",
      accountName: "sales@example.com",
      createdAt: "2026-10-01T00:00:00.000Z",
      tools: ["HUBSPOT_LIST_CONTACTS"],
      readTools: ["HUBSPOT_LIST_CONTACTS"],
    };
    const stopped: ListedConnection = {
      ...working,
      id: "c-stopped",
      status: "needs_reauth",
      accountName: "ops@example.com",
      tools: ["HUBSPOT_CREATE_NOTE"],
      readTools: [],
    };
    const sent = await opened("hubspot", [working, stopped], person(), {
      uses: [
        {
          connectionId: "c-stopped",
          workflows: [{ id: "w1", name: "follow-up", title: null }],
        },
      ],
    });
    await press(buttons("Connect again")[0]);
    await press(dialogAction("Allow and sign in"));

    // From what the stopped one allowed; the one that works is left alone.
    expect(
      sent.map((each) => ("toolkit" in each ? each.tools : each))
    ).toStrictEqual([["HUBSPOT_CREATE_NOTE"]]);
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
    // Closed by its corner, the dialog's over the panel's, and opened again,
    // for everyone this time.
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

  it("gives members nothing to connect a toolkit with", async () => {
    await opened("hubspot", [], person({ role: "user" }));

    expect(buttons("Connect")).toHaveLength(0);
  });

  it("offers signing in again to a lapsed native connection under Manage", async () => {
    await opened("microsoft", [
      {
        id: "c1",
        source: "native",
        provider: "microsoft",
        suite: true,
        name: "Microsoft 365",
        scope: "personal",
        status: "needs_reauth",
        ownerUserId: "u1",
        connectedBy: "u1",
        connectedByName: "Ada",
        accountName: "ada@example.com",
        createdAt: "2026-10-01T00:00:00.000Z",
      },
    ]);
    await press(buttons("Manage")[0]);
    await press(buttons("Sign in again")[0]);

    expect(document.body.textContent).toContain(
      "Sign in to Microsoft 365 again"
    );
  });

  it("disconnects its one account under Manage, as the panel has no rows", async () => {
    const sent = await opened("microsoft", [
      {
        id: "c1",
        source: "native",
        provider: "microsoft",
        suite: true,
        name: "Microsoft 365",
        scope: "personal",
        status: "active",
        ownerUserId: "u1",
        connectedBy: "u1",
        connectedByName: "Ada",
        accountName: "ada@example.com",
        createdAt: "2026-10-01T00:00:00.000Z",
      },
    ]);
    await press(buttons("Manage")[0]);
    await press(buttons("Disconnect")[0]);
    await press(dialogAction("Disconnect"));

    expect(sent).toStrictEqual([{ disconnected: "c1" }]);
  });

  it.each([
    [
      "an admin, of the company's",
      "books",
      "shared",
      person(),
      ["Connect another account", "Disconnect"],
    ],
    [
      "a member, of their own",
      "books",
      "personal",
      person({ role: "user" }),
      ["Connect another account", "Disconnect"],
    ],
    [
      "a member, of their own at an app now the company's alone",
      "ledgers",
      "personal",
      person({ role: "user" }),
      ["Disconnect"],
    ],
  ] as const)(
    "keeps Manage for %s lapsed connection that can't be signed in to again here: disconnect it, or connect another where they may",
    async (_who, app, scope, identity, menu) => {
      const sent = await opened(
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
      await press(buttons("Manage")[0]);
      const offered = [
        ...document.querySelectorAll<HTMLElement>("[role=menuitem]"),
      ].map((each) => each.textContent.trim());
      await press(buttons("Disconnect")[0]);
      await press(dialogAction("Disconnect"));

      expect({
        offered,
        waits: document.body.textContent.includes("An admin connects this"),
        sent,
      }).toStrictEqual({
        offered: menu,
        waits: false,
        sent: [{ disconnected: "b1" }],
      });
    }
  );

  it("reads an app's tools again on the next open when a read failed, in the same tab", async () => {
    let reads = 0;
    const flaky = async (): Promise<CatalogTool[]> => {
      reads += 1;
      if (reads === 1) {
        throw new Error("Core can't be reached");
      }
      return await Promise.resolve(tools);
    };
    const core = {
      withSession: async <T,>(
        action: (session: { connections: object }) => Promise<T>
      ): Promise<T> => await action({ connections: { catalogTools: flaky } }),
    };
    await opened("hubspot", [], person(), { core, catalogTools: flaky });
    const first = document.body.textContent.includes("All 2 tools");
    act(() => {
      root?.unmount();
    });
    document.body.innerHTML = "";
    await opened("hubspot", [], person(), { core, catalogTools: flaky });

    expect({
      reads,
      first,
      again: document.body.textContent.includes("All 2 tools"),
    }).toStrictEqual({ reads: 2, first: false, again: true });
  });
});
