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
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import type { Loaded } from "../load-from-core.tsx";
import { messages as dutch } from "../locales/nl/messages.po";
import { IntegrationAppPage } from "./app-page.tsx";
import { integrationsOf } from "./integrations.ts";

// An app's own page on the library's app page, letting an admin change
// what Grasp may do in a shared Composio connection (GRA-993), against
// core's connections as the page reaches them over RPC, faked: a group's
// or a tool's choice sends the whole new choice of tools with what the
// page showed, a resource rule goes with it, the last tool allowed can't
// be taken away, a tool no longer offered can still be, and members read
// what Grasp may do without changing it. A change ends with the page read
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

/** The control of what Grasp may do with a group or a tool, by its name. */
const choiceOf = (name: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(
    `[aria-label="What Grasp may do: ${name}"]`
  );

/**
 * What a group stands at, as a reader hears it: its pressed segment, or Custom where none is
 * (its tools set one by one); a tool's Select, its value.
 */
const standing = (name: string): string => {
  const control = choiceOf(name);
  if (control === null) {
    return "";
  }
  if (control.getAttribute("role") !== "group") {
    return wordsOf(control);
  }
  const pressed = control.querySelector('[aria-pressed="true"]');
  return pressed === null ? "Custom" : wordsOf(pressed);
};

/** Sets what Grasp may do with the group or tool `name` to `choice`, as a person does: a group's segment, or a tool's option. */
const pick = async (name: string, choice: string): Promise<void> => {
  const control = choiceOf(name);
  if (control === null) {
    throw new TypeError(`No choice for ${name}`);
  }
  if (control.getAttribute("role") === "group") {
    await press(
      [...control.querySelectorAll("button")].find(
        (each) => wordsOf(each) === choice
      )
    );
    return;
  }
  await press(control);
  const list = document.querySelector(
    `[id="${control.getAttribute("aria-controls") ?? ""}"]`
  );
  const option = [
    ...(list ?? document).querySelectorAll('[role="option"]'),
  ].find((each) => wordsOf(each).startsWith(choice));
  await press(option);
};

/** Opens the group `name` in place, to its tools: its row's name side is its disclosure. */
const openGroup = async (name: string): Promise<void> => {
  await press(
    [...document.querySelectorAll("button[aria-expanded]")].find((each) =>
      wordsOf(each).startsWith(name)
    )
  );
};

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
    document.body.innerHTML = "";
    i18n.loadAndActivate({ locale: "en", messages: {} });
  });

  it("sends the whole new choice for a group, with what the page showed", async () => {
    const sent = await shown(connection);
    const before = standing("Notes");
    await pick("Notes", "Ask first");

    expect({ before, sent }).toStrictEqual({
      // One note tool allowed, the other not.
      before: "Custom",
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
    const before = standing("Notes");
    await pick("Notes", "Ask first");

    expect({ before, sent }).toStrictEqual({
      // The working connection's: one note tool allowed, the other not.
      before: "Custom",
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
    await openGroup("Notes");
    await pick("Create note", "Never");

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
    await openGroup("Other");
    await pick("Archived tool", "Never");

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

  it("shows a read saved of a tool Composio doesn't say only reads, or no longer offers, as Write, and sends it as one with any change", async () => {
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
    await openGroup("Notes");
    await openGroup("Other");
    const words = {
      unhinted: wordsOf(choiceOf("Create note") ?? document.body),
      retired: wordsOf(choiceOf("Archived tool") ?? document.body),
    };
    await pick("Delete note", "Write");

    expect({ words, sent }).toStrictEqual({
      words: { unhinted: "Write", retired: "Write" },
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

  it("only takes away a tool the toolkit no longer offers: another choice leaves its rule as it was", async () => {
    const retired = {
      ...connection,
      tools: ["HUBSPOT_LIST_CONTACTS", "HUBSPOT_ARCHIVED_TOOL"],
      readTools: ["HUBSPOT_LIST_CONTACTS", "HUBSPOT_ARCHIVED_TOOL"],
    };
    const sent = await shown(retired);
    await openGroup("Other");
    // Connect would refuse its rule changed: nothing is sent.
    await pick("Archived tool", "Write");

    expect(sent).toStrictEqual([]);
  });

  it("keeps the last tool allowed", async () => {
    const one = { ...connection, tools: ["HUBSPOT_LIST_CONTACTS"] };
    const sent = await shown(one);
    await openGroup("Other");
    await pick("List contacts", "Never");

    expect(sent).toStrictEqual([]);
  });

  it("shows members what Grasp may do, with nothing to change", async () => {
    await shown(connection, { identity: person({ role: "user" }) });
    const text = document.body.textContent;

    expect({
      controls: document.querySelectorAll('[role="combobox"]').length,
      says: ["Mixed", "Read"].every((word) => text.includes(word)),
    }).toStrictEqual({ controls: 0, says: true });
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
      "Doorzoek, lees en schrijf pagina's en databases in Notion."
    );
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

  it("sets every tool from a preset in one change, the one they stand at pressed, and says what they add up to", async () => {
    const sent = await shown(connection);
    const presets = document.querySelector('[aria-label="Permission presets"]');
    const shownBefore = {
      presets: [...(presets?.querySelectorAll("button") ?? [])].map(
        (each) =>
          `${wordsOf(each)}${each.getAttribute("aria-pressed") === "true" ? " (on)" : ""}`
      ),
      says: wordsOf(
        document.querySelector('[data-slot="app-presets"] p') ?? document.body
      ),
    };
    const preset = (words: string) =>
      [...(presets?.querySelectorAll("button") ?? [])].find(
        (each) => wordsOf(each) === words
      );
    await press(preset("Read only (1)"));
    await press(preset("Read + Ask to change (3)"));

    expect({
      shownBefore,
      sent: sent.map(({ tools: chosen }) => chosen),
    }).toStrictEqual({
      shownBefore: {
        // A toolkit's connection keeps one tool: nothing turns them all off.
        presets: ["Read only (1)", "Read + Ask to change (3)"],
        says: "Grasp reads automatically and always asks you to confirm before making changes.1 read · 1 ask · 1 off",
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

  it("says a group whose tools are set one by one is Custom, and sets it whole from its pill in one press", async () => {
    const sent = await shown(connection);
    const notes = choiceOf("Notes")?.closest('[data-slot="app-group"]');
    const before = {
      custom: notes?.textContent.includes("Custom"),
      segments: [...(choiceOf("Notes")?.querySelectorAll("button") ?? [])].map(
        (each) => wordsOf(each)
      ),
      reads: [...(choiceOf("Other")?.querySelectorAll("button") ?? [])].map(
        (each) => wordsOf(each)
      ),
      other: standing("Other"),
    };
    await pick("Notes", "Off");

    expect({
      before,
      sent: sent.map(({ tools: chosen }) => chosen),
    }).toStrictEqual({
      before: {
        custom: true,
        // Notes only change things: they ask first, and have no Read.
        segments: ["Off", "Ask first"],
        reads: ["Off", "Read"],
        other: "Read",
      },
      sent: [[{ name: "HUBSPOT_LIST_CONTACTS", read: true }]],
    });
  });

  it("shows an admin whether the app is offered to the team, in words of what that means, and changes it from its switch", async () => {
    await shown(connection);
    const offer = document.querySelector('[role="switch"]');
    const said = (offer?.closest("div")?.textContent ?? "").trim();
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
    const hidden = (
      document.querySelector('[role="switch"]')?.closest("div")?.textContent ??
      ""
    ).trim();

    expect({
      name,
      said,
      hidden,
      offers,
    }).toStrictEqual({
      // Only an admin connects a toolkit: members use what is shared.
      name: "Show HubSpot to your team",
      said: "Show HubSpot to your teamVisible to teamEveryone at your company can see HubSpot in Connectors and use the connections you share.",
      hidden:
        "Show HubSpot to your teamHidden from teamHidden from team members, and nobody can connect HubSpot. Connections already made keep working.",
      offers: [["composio", "hubspot", false]],
    });
  });
});
