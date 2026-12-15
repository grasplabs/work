// @vitest-environment happy-dom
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
import { act, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { formatDate } from "../format.ts";
import type { Loaded } from "../load-from-core.tsx";
import { messages as dutch } from "../locales/nl/messages.po";
import { IntegrationAppPage } from "./app-page.tsx";
import type { Integration } from "./integrations.ts";
import { integrationsOf } from "./integrations.ts";

// An app's own page on the library's app page, letting an admin change
// what Grasp may do in a shared Composio connection (GRA-993), against
// core's connections as the page reaches them over RPC, faked: a group's
// or a tool's choice sends the whole new choice of tools with what the
// page showed, a resource rule goes with it, the last tool allowed can't
// be taken away, a tool no longer offered can still be, and members read
// what Grasp may do without changing it: a service set from its menu, a
// tool from its switch under Fine-tune, the whole app from its postures. A change ends with the page read
// again at the address it then has. Its overview tells (what uses it, its
// head and its Manage menu); its settings view holds its accounts and what
// Grasp may do, where each test of them reads.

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
  {
    name: "HUBSPOT_DELETE_NOTE",
    description: null,
    inputs: [],
    readOnly: false,
  },
];

const entry: OfferedCatalog["entries"][number] = {
  source: "composio",
  id: "hubspot",
  name: "HubSpot",
  categories: ["CRM"],
  toolCount: tools.length,
  logo: null,
  description: "A CRM.",
  group: "Other",
  auth: "managed",
  offered: true,
};

const connection: ListedConnection = {
  id: "connection-1",
  source: "composio",
  provider: "hubspot",
  name: "hubspot",
  scope: "shared",
  status: "active",
  ownerUserId: null,
  connectedBy: "u1",
  connectedByName: "Ada",
  accountName: null,
  createdAt: "2026-10-01T00:00:00.000Z",
  tools: ["HUBSPOT_LIST_CONTACTS", "HUBSPOT_CREATE_NOTE"],
  offeredTools: ["HUBSPOT_LIST_CONTACTS", "HUBSPOT_CREATE_NOTE"],
  readTools: ["HUBSPOT_LIST_CONTACTS"],
};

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
/** Each change of whether the app is offered, as the page sends it to core. */
let offers: unknown[][] = [];
/** Each connection ID disconnected from the page, as sent to core. */
let disconnected: string[] = [];
let history: ReturnType<typeof createMemoryHistory> | undefined;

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

/** A change of tools as the page sends it to core. */
interface Sent {
  connectionId: string;
  tools: (string | ComposioToolRule)[];
  expected: (string | ComposioToolRule)[];
}

/**
 * The page for `listed` at `address`, as `identity` sees it, recording each
 * change of tools sent to core, which answers once `answered` settles.
 */
const shown = async (
  listed: ListedConnection,
  {
    identity = person(),
    address = "/",
    answered = Promise.resolve(true),
    more = [],
    app = entry,
    uses = { state: "ready", data: [] },
    view = "settings",
  }: {
    identity?: Identity;
    address?: string;
    answered?: Promise<boolean>;
    /** Its other accounts. */
    more?: ListedConnection[];
    /** The app, where it isn't HubSpot. */
    app?: OfferedCatalog["entries"][number];
    /** Which workflows use each connection, as read. */
    uses?: Loaded<ConnectionWorkflows[]>;
    /** Which view of the page: its settings, where the tests mostly read. */
    view?: "overview" | "settings";
  } = {}
): Promise<Sent[]> => {
  const sent: Sent[] = [];
  const connections = {
    changeTools: async (request: Sent): Promise<{ tools: string[] }> => {
      sent.push(request);
      await answered;
      return { tools: [] };
    },
    setOffered: async (...request: unknown[]): Promise<void> => {
      offers.push(request);
      await answered;
    },
    disconnect: async (id: string): Promise<void> => {
      disconnected.push(id);
      await answered;
    },
  };
  const core = {
    withSession: async <T,>(
      action: (session: { connections: typeof connections }) => Promise<T>
    ): Promise<T> => await action({ connections }),
  };
  const [integration] = integrationsOf([app], [listed, ...more]);
  if (integration === undefined) {
    throw new Error("No integration");
  }
  const rootRoute = createRootRoute({
    component: () => (
      <IntegrationAppPage
        identity={identity}
        integration={integration}
        tools={{ state: "ready", data: tools }}
        blockable={undefined}
        audiences={{
          read: { state: "loading" },
          onChanged: () => {
            // A Composio connection's page reads no audiences.
          },
        }}
        uses={uses}
        view={view}
      />
    ),
  });
  history = createMemoryHistory({ initialEntries: [address] });
  const router = createRouter({
    routeTree: rootRoute,
    history,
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

/** What a reader hears of `element`: its text, leaving out what is hidden from them. */
const wordsOf = (element: Element): string => {
  const copy = element.cloneNode(true);
  if (!(copy instanceof Element)) {
    return "";
  }
  for (const hidden of copy.querySelectorAll("[aria-hidden='true']")) {
    hidden.remove();
  }
  return copy.textContent.trim();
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

/** Each service's line, as a reader hears it: its name, its state, and its menu's mode. */
const serviceLine = (name: string): string =>
  [...document.querySelectorAll('[data-slot="app-service"]')]
    .map((each) => wordsOf(each))
    .find((each) => each.startsWith(name)) ?? "";

/** The menu of what Grasp may do with the service `name`. */
const serviceMenu = (name: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(
    `[aria-label="What Grasp may do: ${name}"]`
  );

/** The modes the menu of the service `name` offers, as a person opens it, the one it stands at marked. */
const modesOf = async (name: string): Promise<string[]> => {
  await press(serviceMenu(name));
  const modes = [...document.querySelectorAll('[role="menuitemradio"]')].map(
    (each) =>
      `${wordsOf(each)}${each.getAttribute("aria-checked") === "true" ? " (on)" : ""}`
  );
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await Promise.resolve();
  });
  await settled();
  return modes;
};

/** Sets the service `name` to `choice` from its menu, as a person does. */
const pick = async (name: string, choice: string): Promise<void> => {
  await press(serviceMenu(name));
  await press(
    [...document.querySelectorAll('[role="menuitemradio"]')].find(
      (each) => wordsOf(each) === choice
    )
  );
};

/** Turns the tool `name` on or off from its switch under Fine-tune. */
const turn = async (name: string): Promise<void> => {
  await press(document.querySelector(`[aria-label="Allow ${name}"]`));
};

/** Each posture card's name, the one the tools stand at marked. */
const postures = (): string[] =>
  [
    ...document.querySelectorAll<HTMLInputElement>(
      '[data-slot="postures"] input[type="radio"]'
    ),
  ].map((each) => {
    const name = each
      .closest("label")
      ?.querySelector("span span:nth-child(2)")?.textContent;
    return `${name ?? ""}${each.checked ? " (on)" : ""}`;
  });

/** Picks the posture named `name`, as a person does. */
const posture = async (name: string): Promise<void> => {
  await press(
    [
      ...document.querySelectorAll<HTMLInputElement>(
        '[data-slot="postures"] input[type="radio"]'
      ),
    ].find(
      (each) => each.closest("label")?.textContent.startsWith(name) === true
    )
  );
};

/** Each tool under Fine-tune, as a reader hears it, and whether its switch is on. */
const toolLines = (): string[] =>
  [...document.querySelectorAll('[data-slot="app-tool"]')].map((each) => {
    const control = each.querySelector('[role="switch"]');
    const on =
      control === null
        ? ""
        : ` (${control.getAttribute("aria-checked") === "true" ? "on" : "off"})`;
    return `${wordsOf(each)}${on}`;
  });

/** How many buttons the page's first account row has. */
const rowOf = () =>
  document
    .querySelector<HTMLElement>('[data-slot="app-account"]')
    ?.querySelectorAll("button").length;

describe("changing what Grasp may do in a connected app", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    history = undefined;
    offers = [];
    disconnected = [];
    document.body.innerHTML = "";
    i18n.loadAndActivate({ locale: "en", messages: {} });
  });

  it("sends the whole new choice for a service, with what the page showed", async () => {
    const sent = await shown(connection);
    const before = serviceLine("Notes");
    await pick("Notes", "Reads & asks");

    expect({ before, sent }).toStrictEqual({
      // One note tool allowed, the other not.
      before: "NotesReads & asks · except Delete noteReads & asks · 1 off",
      sent: [
        {
          connectionId: "connection-1",
          tools: [
            { name: "HUBSPOT_LIST_CONTACTS", read: true },
            "HUBSPOT_CREATE_NOTE",
            "HUBSPOT_DELETE_NOTE",
          ],
          expected: [
            { name: "HUBSPOT_LIST_CONTACTS", read: true },
            "HUBSPOT_CREATE_NOTE",
          ],
        },
      ],
    });
  });

  it("shows the tools of the connection a change goes to, not of a stopped one a workflow uses", async () => {
    const stopped: ListedConnection = {
      ...connection,
      id: "connection-0",
      status: "needs_reauth",
      tools: ["HUBSPOT_LIST_CONTACTS"],
      offeredTools: ["HUBSPOT_LIST_CONTACTS"],
    };
    const sent = await shown(stopped, {
      more: [connection],
      uses: {
        state: "ready",
        data: [
          {
            connectionId: "connection-0",
            workflows: [{ id: "w1", name: "Follow up", title: null }],
          },
        ],
      },
    });
    const before = serviceLine("Notes");
    await pick("Notes", "Reads & asks");

    expect({ before, sent }).toStrictEqual({
      // The working connection's: one note tool allowed, the other not.
      before: "NotesReads & asks · except Delete noteReads & asks · 1 off",
      sent: [
        {
          connectionId: "connection-1",
          tools: [
            { name: "HUBSPOT_LIST_CONTACTS", read: true },
            "HUBSPOT_CREATE_NOTE",
            "HUBSPOT_DELETE_NOTE",
          ],
          expected: [
            { name: "HUBSPOT_LIST_CONTACTS", read: true },
            "HUBSPOT_CREATE_NOTE",
          ],
        },
      ],
    });
  });

  it("says which workflows use it couldn't be read, rather than show none", async () => {
    await shown(connection, {
      uses: { state: "refused", message: "Workflows can't be read now." },
      view: "overview",
    });

    const said = [...document.querySelectorAll('[role="alert"]')].map((each) =>
      each.querySelector('[data-slot="alert-description"]')
    );

    expect({
      title: said.map((each) => each?.previousElementSibling?.textContent),
      reason: said.map((each) => each?.textContent),
    }).toStrictEqual({
      title: ["Used by"],
      reason: ["Workflows can't be read now."],
    });
  });

  it("changes one tool on its own, keeping each tool's resource rule", async () => {
    const scoped = {
      ...connection,
      toolResources: {
        HUBSPOT_LIST_CONTACTS: "pipeline",
        HUBSPOT_CREATE_NOTE: "pipeline",
      },
    };
    const sent = await shown(scoped);
    await turn("Create note");

    expect(sent.map(({ tools: chosen }) => chosen)).toStrictEqual([
      [{ name: "HUBSPOT_LIST_CONTACTS", read: true, resource: "pipeline" }],
    ]);
  });

  it("lists a tool the toolkit no longer offers, which can still be taken away", async () => {
    const retired = {
      ...connection,
      tools: ["HUBSPOT_LIST_CONTACTS", "HUBSPOT_ARCHIVED_TOOL"],
    };
    const sent = await shown(retired);
    // A group of one stands with the rest under Other.
    await turn("Archived tool");

    expect(sent).toStrictEqual([
      {
        connectionId: "connection-1",
        tools: [{ name: "HUBSPOT_LIST_CONTACTS", read: true }],
        expected: [
          { name: "HUBSPOT_LIST_CONTACTS", read: true },
          "HUBSPOT_ARCHIVED_TOOL",
        ],
      },
    ]);
  });

  it("shows a read saved of a tool Composio doesn't say only reads, or no longer offers, as allowed to change after asking, and sends it as one with any change", async () => {
    const reads = {
      ...connection,
      tools: [
        "HUBSPOT_LIST_CONTACTS",
        "HUBSPOT_CREATE_NOTE",
        "HUBSPOT_ARCHIVED_TOOL",
      ],
      // Saved before connect refused a read of a tool Composio doesn't
      // tag read-only: connect runs these two as writes.
      readTools: [
        "HUBSPOT_LIST_CONTACTS",
        "HUBSPOT_CREATE_NOTE",
        "HUBSPOT_ARCHIVED_TOOL",
      ],
    };
    const sent = await shown(reads);
    const lines = toolLines();
    await turn("Delete note");

    expect({ lines, sent }).toStrictEqual({
      // Both on, as changes: neither says it was set to Read.
      lines: [
        "Create note (on)",
        "Delete note (off)",
        "List contacts (on)",
        "Archived tool (on)",
      ],
      sent: [
        {
          connectionId: "connection-1",
          tools: [
            { name: "HUBSPOT_LIST_CONTACTS", read: true },
            "HUBSPOT_CREATE_NOTE",
            // Kept as it was: connect keeps a tool no longer offered only
            // with its rule unchanged, and runs it as a write.
            { name: "HUBSPOT_ARCHIVED_TOOL", read: true },
            "HUBSPOT_DELETE_NOTE",
          ],
          expected: [
            { name: "HUBSPOT_LIST_CONTACTS", read: true },
            { name: "HUBSPOT_CREATE_NOTE", read: true },
            { name: "HUBSPOT_ARCHIVED_TOOL", read: true },
          ],
        },
      ],
    });
  });

  it("names a workflow that uses it by the name people gave it, and follows it in the app on a plain press", async () => {
    await shown(connection, {
      uses: {
        state: "ready",
        data: [
          {
            connectionId: "connection-1",
            workflows: [
              { id: "w1", name: "follow-up", title: "Follow up on leads" },
            ],
          },
        ],
      },
      view: "overview",
    });
    const usedBy = document.querySelector('[aria-label="Used by"]');
    const row = usedBy?.querySelector("button");
    const name = row === null || row === undefined ? "" : wordsOf(row);
    await press(row);

    expect({ name, at: history?.location.pathname }).toStrictEqual({
      name: "Follow up on leads Workflow",
      at: "/workflows/w1",
    });
  });

  it("keeps the last tool allowed", async () => {
    const one = { ...connection, tools: ["HUBSPOT_LIST_CONTACTS"] };
    const sent = await shown(one);
    await turn("List contacts");

    expect(sent).toStrictEqual([]);
  });

  it("shows members what Grasp may do, with nothing to change", async () => {
    await shown(connection, { identity: person({ role: "user" }) });

    expect({
      controls: document.querySelectorAll(
        '[data-slot="permissions"] [role="switch"], [data-slot="permissions"] input, [aria-label^="What Grasp may do:"]'
      ).length,
      notes: serviceLine("Notes"),
      tools: toolLines(),
    }).toStrictEqual({
      controls: 0,
      notes: "NotesReads & asks · except Delete note",
      tools: ["Create noteWrite", "Delete noteNever", "List contactsRead"],
    });
  });

  it("keeps a search changed while a change is sent, and drops only the flow's notice", async () => {
    const { promise: answered, resolve: answer } =
      Promise.withResolvers<boolean>();
    await shown(connection, {
      address: "/?q=hub&connection=connection-1",
      answered,
    });
    await pick("Notes", "Off");
    act(() => {
      history?.push("/?q=notes&show=connected&connection=connection-1");
    });
    await settled();
    answer(true);
    await settled();

    expect(history?.location.search).toBe("?q=notes&show=connected");
  });

  it("lists each account on its own row, with its own sign in again and disconnect", async () => {
    const microsoft: ListedConnection = {
      id: "connection-1",
      source: "native",
      provider: "microsoft",
      suite: true,
      name: "Microsoft 365",
      scope: "personal",
      status: "active",
      ownerUserId: "u1",
      connectedBy: "u1",
      connectedByName: "Ada",
      accountName: "sales@acme.test",
      createdAt: "2026-10-01T00:00:00.000Z",
    };
    await shown(microsoft, {
      app: {
        ...entry,
        source: "native",
        id: "microsoft",
        suite: true,
        name: "Microsoft 365",
      },
      more: [
        {
          ...microsoft,
          id: "connection-2",
          status: "needs_reauth",
          accountName: "ops@acme.test",
        },
      ],
    });
    const rows = [
      ...document.querySelectorAll<HTMLElement>('[data-slot="app-account"]'),
    ].map((row) => ({
      account: row.querySelector("[title]")?.getAttribute("title"),
      actions: [...row.querySelectorAll("button")].map(
        (button) => button.getAttribute("aria-label") ?? wordsOf(button)
      ),
    }));

    expect(rows).toStrictEqual([
      {
        account: "sales@acme.test",
        actions: ["Disconnect Microsoft 365 (sales@acme.test)"],
      },
      {
        account: "ops@acme.test",
        actions: [
          "Sign in to Microsoft 365 (ops@acme.test) again",
          "Disconnect Microsoft 365 (ops@acme.test)",
        ],
      },
    ]);
  });

  it("says on an account's row where one reached through the company network goes", async () => {
    const id = `mcp_${"0".repeat(32)}`;
    await shown(
      {
        id: "connection-1",
        source: "connector",
        provider: id,
        name: "Ledger",
        scope: "shared",
        status: "active",
        ownerUserId: null,
        connectedBy: "u1",
        connectedByName: "Ada",
        accountName: null,
        createdAt: "2026-10-01T00:00:00.000Z",
        companyNetwork: "http://10.0.0.8:8080",
      },
      {
        app: {
          ...entry,
          source: "connector",
          id,
          name: "Ledger",
          auth: "key",
          companyNetwork: "http://10.0.0.8:8080",
        },
      }
    );
    expect(
      document.querySelector('[data-slot="app-account"]')?.textContent
    ).toContain(
      "Reached through your company network at http://10.0.0.8:8080."
    );
  });

  it("heads a built-in serving its vendor's MCP server with its own mark and what it is for, in the page's language", async () => {
    i18n.loadAndActivate({ locale: "nl", messages: dutch });
    await shown(
      {
        ...connection,
        source: "connector",
        provider: "notion",
        name: "Notion",
        tools: [],
        offeredTools: [],
        readTools: [],
      },
      {
        app: {
          ...entry,
          source: "connector",
          id: "notion",
          name: "Notion",
          categories: ["Documents", "Wiki"],
          toolCount: null,
          description: null,
          group: "Files and documents",
        },
        view: "overview",
      }
    );
    const page = document.querySelector('[data-slot="app-page"]');
    // The head's mark: the hero's questions draw it again, small.
    const marks = [
      ...(page
        ?.querySelector("header")
        ?.querySelectorAll<HTMLElement>('[data-slot="brand-icon"]') ?? []),
    ].map((mark) =>
      Object.hasOwn(mark.dataset, "fallback") ? "first letter" : "drawn"
    );
    expect(marks).toStrictEqual(["drawn"]);
    expect(page === null ? "" : wordsOf(page)).toContain(
      "Pagina's, wiki's en databases doorzoeken en bijwerken"
    );
  });

  it("draws the logo core serves for a connector made from a URL in its head and each question, and its first letter where it doesn't load", async () => {
    const logo = "/api/catalog/logos/connector/mcp_granola";
    await shown(
      {
        ...connection,
        source: "connector",
        provider: "mcp_granola",
        name: "Granola",
      },
      {
        app: {
          ...entry,
          source: "connector",
          id: "mcp_granola",
          name: "Granola",
          categories: [],
          toolCount: null,
          description: null,
          logo,
        },
        view: "overview",
      }
    );
    const page = document.querySelector('[data-slot="app-page"]');
    const served = () =>
      [...(page?.querySelectorAll("img") ?? [])].map((image) =>
        image.getAttribute("src")
      );
    const letters = () =>
      page?.querySelectorAll('[data-slot="brand-icon"][data-fallback]').length;
    // The head's, and one for each of the three questions.
    expect({ served: served(), letters: letters() }).toStrictEqual({
      served: [logo, logo, logo, logo],
      letters: 0,
    });
    await act(async () => {
      for (const image of page?.querySelectorAll("img") ?? []) {
        image.dispatchEvent(new Event("error"));
      }
      await Promise.resolve();
    });
    expect({ served: served(), letters: letters() }).toStrictEqual({
      served: [],
      letters: 4,
    });
  });

  it("leaves signing in again and disconnecting to the account's row, not to the head's Manage menu", async () => {
    const lapsed: ListedConnection = {
      id: "connection-1",
      source: "native",
      provider: "microsoft",
      suite: true,
      name: "Microsoft 365",
      scope: "personal",
      status: "needs_reauth",
      ownerUserId: "u1",
      connectedBy: "u1",
      connectedByName: "Ada",
      accountName: "sales@acme.test",
      createdAt: "2026-10-01T00:00:00.000Z",
    };
    const app = {
      ...entry,
      source: "native" as const,
      id: "microsoft",
      suite: true as const,
      name: "Microsoft 365",
    };
    const labelOf = (button: HTMLElement): string =>
      button.getAttribute("aria-label") ?? wordsOf(button);
    await shown(lapsed, { app, view: "overview" });
    await press(
      [...document.querySelectorAll("button")].find(
        (button) => labelOf(button) === "Manage"
      )
    );
    const menu = [...document.querySelectorAll('[role="menuitem"]')].map(
      wordsOf
    );
    act(() => {
      root?.unmount();
    });
    document.body.innerHTML = "";
    await shown(lapsed, { app });
    const row = document.querySelector('[data-slot="app-account"]');

    expect({
      row: [...(row?.querySelectorAll("button") ?? [])].map(labelOf),
      menu,
    }).toStrictEqual({
      row: [
        "Sign in to Microsoft 365 (sales@acme.test) again",
        "Disconnect Microsoft 365 (sales@acme.test)",
      ],
      menu: ["Connect another account"],
    });
  });

  it("offers an admin to enter a built-in's company client again from its Manage menu while the organization offers it, and not once it hid it", async () => {
    const canva: OfferedCatalog["entries"][number] = {
      ...entry,
      source: "connector",
      id: "canva",
      name: "Canva",
      companyClient: "entered",
    };
    const adas: ListedConnection = {
      ...connection,
      source: "connector",
      provider: "canva",
      name: "Canva",
      scope: "personal",
      ownerUserId: "u1",
      tools: [],
      offeredTools: [],
      readTools: [],
    };
    /** The Manage menu's items, as its page draws them for `app`. */
    const menuOf = async (
      app: OfferedCatalog["entries"][number]
    ): Promise<string[]> => {
      await shown(adas, { app, view: "overview" });
      // The connection's state is the menu's trigger, where it has any.
      const trigger = document.querySelector(
        '[data-slot="dropdown-menu-trigger"]'
      );
      if (trigger !== null) {
        await press(trigger);
      }
      const menu = [...document.querySelectorAll('[role="menuitem"]')].map(
        wordsOf
      );
      act(() => {
        root?.unmount();
      });
      document.body.innerHTML = "";
      return menu;
    };

    expect({
      offered: await menuOf(canva),
      hidden: await menuOf({ ...canva, offered: false }),
    }).toStrictEqual({
      offered: ["Connect another account", "Enter the client again"],
      hidden: [],
    });
  });

  it("leaves a row's buttons to who may use them: a member none on a shared account", async () => {
    const microsoft: ListedConnection = {
      id: "connection-1",
      source: "native",
      provider: "microsoft",
      suite: true,
      name: "Microsoft 365",
      scope: "shared",
      status: "needs_reauth",
      ownerUserId: null,
      connectedBy: "u2",
      connectedByName: "Bo",
      accountName: "ops@acme.test",
      createdAt: "2026-10-01T00:00:00.000Z",
    };
    const app = {
      ...entry,
      source: "native" as const,
      id: "microsoft",
      suite: true as const,
      name: "Microsoft 365",
    };
    await shown(microsoft, { app, identity: person({ role: "user" }) });

    expect(rowOf()).toBe(0);
  });

  it("opens signing in again from the row of the account whose access ran out", async () => {
    const lapsed: ListedConnection = {
      id: "connection-1",
      source: "native",
      provider: "microsoft",
      suite: true,
      name: "Microsoft 365",
      scope: "personal",
      status: "needs_reauth",
      ownerUserId: "u1",
      connectedBy: "u1",
      connectedByName: "Ada",
      accountName: "ops@acme.test",
      createdAt: "2026-10-01T00:00:00.000Z",
    };
    await shown(lapsed, {
      app: {
        ...entry,
        source: "native",
        id: "microsoft",
        suite: true,
        name: "Microsoft 365",
      },
    });
    await press(
      document.querySelector(
        '[aria-label="Sign in to Microsoft 365 (ops@acme.test) again"]'
      )
    );

    expect(
      [...document.querySelectorAll('[role="dialog"]')].map(
        (dialog) => dialog.querySelector("h2")?.textContent
      )
    ).toStrictEqual(["Sign in to Microsoft 365 again"]);
  });

  it("sets every tool from a posture in one change, marks none while a service is set apart, and offers no Off on a toolkit's connection", async () => {
    const sent = await shown(connection);
    const before = {
      postures: postures(),
      note: document.querySelector('[data-slot="postures"] + p')?.textContent,
    };
    await posture("Read only");
    await posture("Read & ask");

    expect({
      before,
      sent: sent.map(({ tools: chosen }) => chosen),
    }).toStrictEqual({
      before: {
        // A toolkit's connection keeps one tool: nothing turns them all off.
        postures: ["Read & ask", "Read only"],
        note: "Disconnect to stop Grasp using this account.",
      },
      sent: [
        [{ name: "HUBSPOT_LIST_CONTACTS", read: true }],
        [
          { name: "HUBSPOT_LIST_CONTACTS", read: true },
          "HUBSPOT_CREATE_NOTE",
          "HUBSPOT_DELETE_NOTE",
        ],
      ],
    });
  });

  it("offers a service only the modes it can take, and sets it whole from its menu in one press", async () => {
    const sent = await shown(connection);
    const before = {
      // Notes only change things: no Reads only.
      notes: await modesOf("Notes"),
      other: await modesOf("Other"),
      line: serviceLine("Other"),
    };
    await pick("Notes", "Off");

    expect({
      before,
      sent: sent.map(({ tools: chosen }) => chosen),
    }).toStrictEqual({
      before: {
        notes: ["Reads & asks", "Off"],
        other: ["Reads only (on)", "Off"],
        line: "OtherReads on its own, never changes anythingReads only",
      },
      sent: [[{ name: "HUBSPOT_LIST_CONTACTS", read: true }]],
    });
  });

  it("shows an admin whether the app is offered to the team, in words of what that means, and changes it from its switch", async () => {
    await shown(connection);
    const offer = document.querySelector(
      '[data-slot="app-offer"] [role="switch"]'
    );
    const said = wordsOf(
      document.querySelector('[data-slot="app-offer"]') ?? document.body
    );
    await press(offer);
    const name = document.querySelector(
      `[id="${offer?.getAttribute("aria-labelledby") ?? ""}"]`
    )?.textContent;
    act(() => {
      root?.unmount();
    });
    document.body.innerHTML = "";

    await shown(connection, {
      app: { ...entry, offered: false },
    });
    const hidden = document
      .querySelector('[data-slot="app-offer"] [role="switch"]')
      ?.getAttribute("aria-checked");

    expect({
      name,
      said,
      hidden,
      offers,
    }).toStrictEqual({
      name: "Team access",
      // Only an admin connects a toolkit: members use what is shared.
      said: "Team accessShow HubSpot in Connectors for everyone at your company.",
      hidden: "false",
      offers: [["composio", "hubspot", false]],
    });
  });

  it("shows a healthy connected app's status in the head action pill instead of the subtitle, and confirms disconnect on press", async () => {
    await shown(connection, { view: "overview" });
    const header = document.querySelector("header");
    const subtitle = header?.querySelector("p")?.textContent;
    const action = header?.querySelector<HTMLButtonElement>(
      '[data-slot="connected-action"]'
    );
    await press(action);
    const alertTitle = document.querySelector(
      '[role="alertdialog"] h2'
    )?.textContent;
    const beforeConfirm = [...disconnected];
    const confirm = [
      ...document.querySelectorAll('[role="alertdialog"] button'),
    ].find((each) => wordsOf(each) === "Disconnect");
    await press(confirm);

    expect({
      subtitle,
      accessibleName: action?.getAttribute("aria-label"),
      visualLabels: action?.textContent,
      alertTitle,
      beforeConfirm,
      disconnected,
    }).toStrictEqual({
      subtitle: "Composio·Other",
      accessibleName: "Connected. Disconnect",
      visualLabels: "ConnectedDisconnect",
      alertTitle: "Disconnect HubSpot?",
      beforeConfirm: [],
      disconnected: ["connection-1"],
    });
  });

  it("shows a calm non-interactive Connected pill with no Manage button for a member who cannot disconnect a shared connection", async () => {
    await shown(connection, {
      identity: person({ role: "user" }),
      view: "overview",
    });
    const header = document.querySelector("header");
    const status = header?.querySelector('[data-slot="connected-status"]');

    expect({
      subtitle: header?.querySelector("p")?.textContent,
      tag: status?.tagName,
      text: status === null || status === undefined ? "" : wordsOf(status),
      interactive: header?.querySelector('[data-slot="connected-action"]'),
      manage: header?.querySelector('[aria-label="Manage"]'),
    }).toStrictEqual({
      subtitle: "Composio·Other",
      tag: "SPAN",
      text: "Connected",
      interactive: null,
      manage: null,
    });
  });

  it("lets a person pick which account to disconnect when pressing the head pill on a multi-account connector", async () => {
    const microsoft: ListedConnection = {
      id: "connection-1",
      source: "native",
      provider: "microsoft",
      suite: true,
      name: "Microsoft 365",
      scope: "personal",
      status: "active",
      ownerUserId: "u1",
      connectedBy: "u1",
      connectedByName: "Ada",
      accountName: "sales@acme.test",
      createdAt: "2026-10-01T00:00:00.000Z",
    };
    await shown(microsoft, {
      app: {
        ...entry,
        source: "native",
        id: "microsoft",
        suite: true,
        name: "Microsoft 365",
      },
      more: [
        {
          ...microsoft,
          id: "connection-2",
          accountName: "ops@acme.test",
        },
      ],
      view: "overview",
    });
    await press(document.querySelector('[data-slot="connected-action"]'));
    const chooserTitle =
      document.querySelector('[role="dialog"] h2')?.textContent;
    await press(
      document.querySelector(
        '[role="dialog"] [aria-label="Disconnect Microsoft 365 (ops@acme.test)"]'
      )
    );
    const alertTitle = document.querySelector(
      '[role="alertdialog"] h2'
    )?.textContent;
    const confirm = [
      ...document.querySelectorAll('[role="alertdialog"] button'),
    ].find((each) => wordsOf(each) === "Disconnect");
    await press(confirm);

    expect({ chooserTitle, alertTitle, disconnected }).toStrictEqual({
      chooserTitle: "Disconnect Microsoft 365",
      alertTitle: "Disconnect Microsoft 365 (ops@acme.test)?",
      disconnected: ["connection-2"],
    });
  });

  it("keeps attention states in the subtitle and omits the green Connected pill when an account needs attention", async () => {
    const lapsed: ListedConnection = {
      id: "connection-1",
      source: "native",
      provider: "microsoft",
      suite: true,
      name: "Microsoft 365",
      scope: "personal",
      status: "needs_reauth",
      ownerUserId: "u1",
      connectedBy: "u1",
      connectedByName: "Ada",
      accountName: "sales@acme.test",
      createdAt: "2026-10-01T00:00:00.000Z",
    };
    await shown(lapsed, {
      app: {
        ...entry,
        source: "native",
        id: "microsoft",
        suite: true,
        name: "Microsoft 365",
      },
      more: [
        {
          ...lapsed,
          id: "connection-2",
          status: "active",
          accountName: "ops@acme.test",
        },
      ],
      view: "overview",
    });
    const header = document.querySelector("header");

    expect({
      subtitle: header?.querySelector("p")?.textContent,
      action: header?.querySelector('[data-slot="connected-action"]'),
      status: header?.querySelector('[data-slot="connected-status"]'),
    }).toStrictEqual({
      subtitle: "Built-in·Other·Needs you",
      action: null,
      status: null,
    });
  });

  it("distinguishes multiple unnamed shared accounts by owner, date, company scope and short id through chooser and confirmation", async () => {
    const first: ListedConnection = {
      ...connection,
      id: "conn-000001",
      connectedBy: "u1",
      connectedByName: "Ada",
      accountName: null,
      createdAt: "2026-10-01T00:00:00.000Z",
    };
    const second: ListedConnection = {
      ...connection,
      id: "conn-000002",
      connectedBy: "u1",
      connectedByName: "Ada",
      accountName: null,
      createdAt: "2026-10-01T00:00:00.000Z",
    };
    await shown(first, { more: [second], view: "overview" });
    await press(document.querySelector('[data-slot="connected-action"]'));
    const rows = [
      ...document.querySelectorAll('[role="dialog"] [data-slot="item"]'),
    ].map((row) => ({
      text: wordsOf(row),
      button: row.querySelector("button")?.getAttribute("aria-label"),
    }));
    const on = formatDate(first.createdAt);
    await press(
      document.querySelector(
        `[role="dialog"] [aria-label="Disconnect HubSpot (You, ${on} · 000002)"]`
      )
    );
    const alertTitle = document.querySelector(
      '[role="alertdialog"] h2'
    )?.textContent;
    const confirm = [
      ...document.querySelectorAll('[role="alertdialog"] button'),
    ].find((each) => wordsOf(each) === "Disconnect");
    await press(confirm);

    expect({ rows, alertTitle, disconnected }).toStrictEqual({
      rows: [
        {
          text: `HubSpot (000001)You, ${on} · For the company · 000001Disconnect`,
          button: `Disconnect HubSpot (You, ${on} · 000001)`,
        },
        {
          text: `HubSpot (000002)You, ${on} · For the company · 000002Disconnect`,
          button: `Disconnect HubSpot (You, ${on} · 000002)`,
        },
      ],
      alertTitle: `Disconnect HubSpot (You, ${on} · 000002)?`,
      disconnected: ["conn-000002"],
    });
  });

  it("closes disconnect confirmation cleanly without substituting another account when the selected account disappears, and resets when switching integrations", async () => {
    const first: ListedConnection = {
      ...connection,
      id: "conn-1",
      accountName: "first@acme.test",
    };
    const second: ListedConnection = {
      ...connection,
      id: "conn-2",
      accountName: "second@acme.test",
    };
    const [hubspotBoth] = integrationsOf([entry], [first, second]);
    const [hubspotOne] = integrationsOf([entry], [first]);
    const [microsoftOne] = integrationsOf(
      [
        {
          ...entry,
          source: "native",
          id: "microsoft",
          suite: true,
          name: "Microsoft 365",
        },
      ],
      [
        {
          ...first,
          source: "native",
          provider: "microsoft",
          suite: true,
          name: "Microsoft 365",
        },
      ]
    );
    if (
      hubspotBoth === undefined ||
      hubspotOne === undefined ||
      microsoftOne === undefined
    ) {
      throw new Error("Missing test integration");
    }
    const listeners = new Set<(next: Integration) => void>();
    const push = async (next: Integration): Promise<void> => {
      await act(async () => {
        for (const notify of listeners) {
          notify(next);
        }
        await Promise.resolve();
      });
      await settled();
    };
    const Host = () => {
      const [current, setCurrent] = useState(hubspotBoth);
      useEffect(() => {
        listeners.add(setCurrent);
        return () => {
          listeners.delete(setCurrent);
        };
      }, []);
      return (
        <IntegrationAppPage
          audiences={{
            read: { state: "loading" },
            onChanged: () => {
              // No audiences needed here.
            },
          }}
          blockable={undefined}
          identity={person()}
          integration={current}
          tools={{ state: "ready", data: tools }}
          uses={{ state: "ready", data: [] }}
          view="overview"
        />
      );
    };
    const rootRoute = createRootRoute({ component: Host });
    history = createMemoryHistory({ initialEntries: ["/"] });
    const router = createRouter({
      routeTree: rootRoute,
      history,
      context: {
        core: {
          withSession: async <T,>(
            action: (session: {
              connections: { disconnect: (id: string) => Promise<void> };
            }) => Promise<T>
          ): Promise<T> =>
            await action({
              connections: {
                disconnect: async (id: string) => {
                  disconnected.push(id);
                  await Promise.resolve();
                },
              },
            }),
        },
      },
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

    // Pick conn-2 from the chooser to open its confirmation dialog.
    await press(document.querySelector('[data-slot="connected-action"]'));
    await press(
      document.querySelector(
        '[role="dialog"] [aria-label="Disconnect HubSpot (second@acme.test)"]'
      )
    );
    const openedForSecond = document.querySelector(
      '[role="alertdialog"] h2'
    )?.textContent;

    // conn-2 disappears while confirmation is open: closes without substituting conn-1.
    await push(hubspotOne);
    const afterRemoved = document.querySelector('[role="alertdialog"]');

    // conn-2 returns later: neither confirmation nor chooser reopens unexpectedly.
    await push(hubspotBoth);
    const afterRestored = {
      alert: document.querySelector('[role="alertdialog"]'),
      dialog: document.querySelector('[role="dialog"]'),
    };

    // Open chooser with 2 accounts, drop to 1, then restore 2: chooser stays closed.
    await press(document.querySelector('[data-slot="connected-action"]'));
    await push(hubspotOne);
    await push(hubspotBoth);
    const afterChooserFluctuation = document.querySelector('[role="dialog"]');

    // Open confirmation on HubSpot (single account, id "conn-1"), then switch to Microsoft 365 (also id "conn-1").
    await push(hubspotOne);
    await press(document.querySelector('[data-slot="connected-action"]'));
    const openedForHubSpot = document.querySelector(
      '[role="alertdialog"] h2'
    )?.textContent;
    await push(microsoftOne);
    const afterSwitch = document.querySelector('[role="alertdialog"]');

    expect({
      openedForSecond,
      afterRemoved,
      afterRestored,
      afterChooserFluctuation,
      openedForHubSpot,
      afterSwitch,
    }).toStrictEqual({
      openedForSecond: "Disconnect HubSpot (second@acme.test)?",
      afterRemoved: null,
      afterRestored: { alert: null, dialog: null },
      afterChooserFluctuation: null,
      openedForHubSpot: "Disconnect HubSpot (first@acme.test)?",
      afterSwitch: null,
    });
  });
});
