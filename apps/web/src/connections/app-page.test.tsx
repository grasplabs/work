// @vitest-environment happy-dom
import type { ChatQuestion } from "@grasp-os/shared/chat";
import { connectionErrors } from "@grasp-os/shared/connect";
import type {
  CatalogTool,
  ListedConnection,
  OfferedCatalog,
} from "@grasp-os/shared/connect";
import type { Identity } from "@grasp-os/shared/rpc";
import type { ConnectorSkill } from "@grasp-os/shared/skills";
import type { ConnectionWorkflows } from "@grasp-os/shared/workflows";
import { SidebarProvider } from "@grasp-os/ui/components/sidebar";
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
import { act, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import {
  activeChat,
  forgetActiveChats,
  setActiveChat,
} from "../chat/active-chat.ts";
import { closeChat, openChat } from "../chat/chat-layout.ts";
import { ChatPage } from "../chat/chat-page.tsx";
import { useChatPanels } from "../chat/chat-panel.tsx";
import { chatPresence } from "../chat/chat-presence.ts";
import { draftFor, emptyDraft, keepDraft } from "../chat/drafts.ts";
import { GlobalChatProvider } from "../chat/global-chat.tsx";
import { formatDate } from "../format.ts";
import type { Loaded } from "../load-from-core.tsx";
import { messages as dutch } from "../locales/nl/messages.po";
import { Route } from "../routes/_shell.connectors.$integration.tsx";
import { IntegrationAppPage } from "./app-page.tsx";
import type { Integration } from "./integrations.ts";
import { integrationsOf } from "./integrations.ts";
import { usePageChoices } from "./tool-choice-reads.ts";

// An app's own page on the library's app page, against core's connections
// as the page reaches them over RPC, faked. Its overview tells (what uses
// it, its head and its Manage menu); its settings view holds its accounts,
// where each test of them reads.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// Transform the lazy conversation module before the tests. The starter
// still loads it when the skill opens, as it does in the app.
await import("../chat/thread.tsx");

let narrow = false;

// Someone who asked for less motion: nothing waits on animations the test
// DOM can't run.
Reflect.set(window, "matchMedia", (query: string) => ({
  matches: query.includes("reduce") || (narrow && query.includes("width <")),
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
  source: "connector",
  id: "hubspot",
  name: "HubSpot",
  categories: ["CRM"],
  toolCount: tools.length,
  logo: null,
  group: "Other",
  auth: "managed",
  offered: true,
};

const connection: ListedConnection = {
  id: "connection-1",
  source: "connector",
  provider: "hubspot",
  name: "hubspot",
  scope: "shared",
  status: "active",
  ownerUserId: null,
  connectedBy: "u1",
  connectedByName: "Ada",
  accountName: null,
  createdAt: "2026-10-01T00:00:00.000Z",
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
/** Each connector removed from the page, as sent to core. */
let removed: string[] = [];
/** The connectors core was asked to switch to Grasp's app. */
let switched: string[] = [];
/** Has the page drawn read its app again. */
let readPage = (): void => {
  // No page is drawn yet.
};
/** How many accounts a connector has, one answer each time the page asks. */
let accountCounts: number[] = [];
/** How many times the page asked. */
let counted = 0;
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

const DockedChat = (): ReactNode => {
  const { open, panels, placement } = useChatPanels();
  return open && placement === "docked" ? panels : null;
};

/**
 * The page for `listed`, as `identity` sees it; core answers
 * each change once `answered` settles.
 */
const shown = async (
  listed: ListedConnection | undefined,
  {
    identity = person(),
    models = ["openai/gpt-5"],
    panel = "docked",
    answered = Promise.resolve(true),
    more = [],
    app = entry,
    appNow = () => app,
    uses = { state: "ready", data: [] },
    skills = [],
    view = "settings",
  }: {
    identity?: Identity;
    models?: string[];
    panel?: "docked" | "hidden" | "standalone";
    answered?: Promise<boolean>;
    /** Its other accounts. */
    more?: ListedConnection[];
    /** The app, where it isn't HubSpot. */
    app?: OfferedCatalog["entries"][number];
    /** The app each time the page reads it, where it changes meanwhile. */
    appNow?: () => OfferedCatalog["entries"][number];
    /** Which workflows use each connection, as read. */
    uses?: Loaded<ConnectionWorkflows[]>;
    skills?: ConnectorSkill[];
    /** Which view of the page: its settings, where the tests mostly read. */
    view?: "overview" | "settings";
  } = {}
) => {
  const connections = {
    setOffered: async (...request: unknown[]): Promise<void> => {
      offers.push(request);
      await answered;
    },
    disconnect: async (id: string): Promise<void> => {
      disconnected.push(id);
      await answered;
    },
    connectorAccounts: async (): Promise<number> => {
      counted += 1;
      return await Promise.resolve(accountCounts.shift() ?? 0);
    },
    removeConnector: async (id: string): Promise<void> => {
      removed.push(id);
      await answered;
    },
    dropCompanyClient: async (id: string): Promise<void> => {
      switched.push(id);
      await answered;
    },
  };
  const sent: { id: string; question: ChatQuestion }[] = [];
  const session = {
    connections,
    chats: {
      offered: async () => await Promise.resolve({ models, efforts: {} }),
      send: async (id: string, question: ChatQuestion) => {
        sent.push({ id, question });
        if (sent.length === 1) {
          await answered;
        }
      },
      watch: async () => await Promise.withResolvers<never>().promise,
      summary: async () => await Promise.withResolvers<never>().promise,
    },
  };
  const core = {
    withSession: async <T,>(
      action: (current: typeof session) => Promise<T>
    ): Promise<T> => await action(session),
    connected: false,
    onConnected: () => () => {
      // Nothing to stop listening to.
    },
  };
  const integrationNow = () => {
    const [integration] = integrationsOf(
      [appNow()],
      listed === undefined ? more : [listed, ...more]
    );
    if (integration === undefined) {
      throw new Error("No integration");
    }
    return integration;
  };
  const Page = (): ReactNode => {
    const [integration, setIntegration] = useState(integrationNow);
    useEffect(() => {
      readPage = () => {
        setIntegration(integrationNow());
      };
    }, []);
    const pageChoices = usePageChoices("page");
    return (
      <IntegrationAppPage
        identity={identity}
        integration={integration}
        tools={{ state: "ready", data: tools }}
        blockable={undefined}
        audiences={{
          read: { state: "loading" },
          onChanged: () => {
            // The page reads no audiences here.
          },
        }}
        pageChoices={pageChoices}
        skills={{ state: "ready", data: skills }}
        uses={uses}
        view={view}
      />
    );
  };
  const rootRoute = createRootRoute();
  const shell = createRoute({
    getParentRoute: () => rootRoute,
    id: "_shell",
    beforeLoad: () => ({ identity }),
    component: () => (
      <SidebarProvider>
        {panel === "standalone" ? (
          <Outlet />
        ) : (
          <GlobalChatProvider>
            <Outlet />
            <DockedChat />
          </GlobalChatProvider>
        )}
      </SidebarProvider>
    ),
  });
  const page = createRoute({
    getParentRoute: () => shell,
    path: "/connectors/$integration",
    staticData: {
      chat: panel === "hidden" ? chatPresence.hidden : chatPresence.everywhere,
    },
    // Read again after each change, as the page's own loader is.
    loader: () => {
      readPage();
    },
    component: Page,
  });
  const chat = createRoute({
    getParentRoute: () => shell,
    path: "/chats/$chatId",
    staticData: { chat: chatPresence.hidden },
    component: () => {
      const content = (
        <ChatPage chatId={chat.useParams().chatId} title={undefined} />
      );
      return panel === "standalone" ? (
        <GlobalChatProvider>{content}</GlobalChatProvider>
      ) : (
        content
      );
    },
  });
  history = createMemoryHistory({
    initialEntries: [`/connectors/${integrationNow().key}`],
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([shell.addChildren([page, chat])]),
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

const box = () => document.querySelector<HTMLElement>('[role="textbox"]');

const openReport = async () => {
  await press(document.querySelector('[aria-label="Skills"] button'));
  return document.querySelector(
    '[role="dialog"] [data-slot="dialog-header"] button'
  );
};

/** How many buttons the page's first account row has. */
const rowOf = () =>
  document
    .querySelector<HTMLElement>('[data-slot="app-account"]')
    ?.querySelectorAll("button").length;

/** Opens the question the page's Manage menu asks before it does `label`. */
const askedTo = async (label: string): Promise<Element | null> => {
  await press(document.querySelector('[data-slot="dropdown-menu-trigger"]'));
  await press(
    [...document.querySelectorAll('[role="menuitem"]')].find(
      (item) => wordsOf(item) === label
    )
  );
  return document.querySelector('[role="alertdialog"]');
};

/** Opens the question asked before a connector is removed. */
const askedToRemove = async (): Promise<Element | null> =>
  await askedTo("Remove connector");

const buttonIn = (dialog: Element | null, label: string) =>
  [...(dialog?.querySelectorAll("button") ?? [])].find(
    (button) => wordsOf(button) === label
  );

/** Whether the Manage menu of `app`'s page offers `label`. */
const offersItem = async (
  label: string,
  listed: ListedConnection | undefined,
  app: OfferedCatalog["entries"][number],
  identity?: Identity
): Promise<boolean> => {
  await shown(listed, {
    app,
    view: "overview",
    ...(identity === undefined ? {} : { identity }),
  });
  const trigger = document.querySelector('[data-slot="dropdown-menu-trigger"]');
  if (trigger !== null) {
    await press(trigger);
  }
  const items = [...document.querySelectorAll('[role="menuitem"]')].map(
    wordsOf
  );
  act(() => {
    root?.unmount();
  });
  document.body.innerHTML = "";
  return items.includes(label);
};

/** Whether the Manage menu of an app's page offers to remove it. */
const offersRemoval = async (
  listed: ListedConnection | undefined,
  app: OfferedCatalog["entries"][number],
  identity?: Identity
): Promise<boolean> =>
  await offersItem("Remove connector", listed, app, identity);

describe("a connected app's page", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    narrow = false;
    forgetActiveChats();
    history = undefined;
    offers = [];
    disconnected = [];
    removed = [];
    switched = [];
    accountCounts = [];
    counted = 0;
    document.body.innerHTML = "";
    i18n.loadAndActivate({ locale: "en", messages: {} });
  });

  it("loads skills only for catalog entries when moving from a connector to an admin connection", async () => {
    const directory: ListedConnection = {
      ...connection,
      id: "directory",
      source: "native",
      provider: "google-directory",
      name: "Google Directory",
    };
    const asked: string[] = [];
    const session = {
      connections: {
        catalog: async () => await Promise.resolve({ entries: [entry] }),
        list: async () => await Promise.resolve([connection, directory]),
        catalogTools: async () => await Promise.resolve(tools),
        audiences: async () => await Promise.resolve([]),
      },
      skills: {
        forConnector: async (id: string) => {
          asked.push(id);
          return await Promise.resolve([]);
        },
      },
      apps: { list: async () => await Promise.resolve([]) },
      permissions: { list: async () => await Promise.resolve([]) },
      organization: { teams: async () => await Promise.resolve([]) },
      workflows: { byConnection: async () => await Promise.resolve([]) },
      brainSources: { connections: async () => await Promise.resolve([]) },
    };
    const core = {
      withSession: async <T,>(read: (given: typeof session) => Promise<T>) =>
        await read(session),
    };
    await Route.options.component?.preload?.();
    const top = createRootRoute();
    const shell = createRoute({
      getParentRoute: () => top,
      id: "_shell",
      beforeLoad: () => ({ identity: person() }),
    });
    const pageAt = {
      ...Route.options,
      id: "/connectors/$integration",
      path: "/connectors/$integration",
      getParentRoute: () => shell,
    };
    const page = Route.update(pageAt);
    const router = createRouter({
      routeTree: top.addChildren([shell.addChildren([page])]),
      history: createMemoryHistory({
        initialEntries: ["/connectors/connector:hubspot"],
      }),
      context: { core },
    });
    const host = document.createElement("div");
    document.body.append(host);
    await act(async () => {
      root = createRoot(host);
      root.render(
        <I18nProvider i18n={i18n}>
          <SidebarProvider>
            <RouterProvider router={router} />
          </SidebarProvider>
        </I18nProvider>
      );
      await router.load();
    });
    await settled();
    expect(document.querySelector("h1")?.textContent).toBe("HubSpot");
    await act(async () => {
      await router.navigate({ href: "/connectors/native:google-directory" });
    });
    await settled();
    expect({
      title: document.querySelector("h1")?.textContent,
      skills: asked,
      notices: [...document.querySelectorAll('[data-slot="alert-title"]')].map(
        wordsOf
      ),
    }).toStrictEqual({
      title: "Google Directory",
      skills: ["hubspot"],
      notices: [
        "The catalog doesn't list Google Directory, so its tools can't be shown.",
      ],
    });
  });

  it("expands the connector's skills and opens the selected instructions as Markdown", async () => {
    const names = [
      "add-contact",
      "book-call",
      "check-deals",
      "draft-note",
      "email-lead",
      "file-report",
      "group-deals",
      "handover",
    ];
    await shown(connection, {
      view: "overview",
      identity: person({ role: "user" }),
      skills: names.map((name) => ({
        name: `hubspot-${name}`,
        source: "company",
        version: 1,
        description: "Follow the sales playbook.",
        text: `---\nname: hubspot-${name}\ndescription: Follow the sales playbook.\nrequires:\n  connections: [hubspot]\n---\n## Next steps\n\nRead the **${name}** notes.`,
      })),
    });
    const section = document.querySelector('[aria-label="Skills"]');
    const rows = () => [...(section?.querySelectorAll("button") ?? [])];
    expect(rows().map(wordsOf)).toStrictEqual([
      "Add contact",
      "Book call",
      "Check deals",
      "Draft note",
      "Email lead",
      "See File report, Group deals, and 1 more",
    ]);
    await press(rows().at(-1));
    await press(rows()[5]);
    const dialog = document.querySelector('[role="dialog"]');
    expect({
      title: dialog?.querySelector("h2")?.textContent,
      heading: dialog?.querySelector("h4")?.textContent,
      instruction: dialog?.querySelector("strong")?.textContent,
      body: dialog?.querySelector('[data-slot="dialog-body"]')?.textContent,
    }).toStrictEqual({
      title: "File report",
      heading: "Next steps",
      instruction: "file-report",
      body: "Next stepsRead the file-report notes.",
    });
    expect(dialog?.textContent).toContain(
      "Hey! Want to try /hubspot-file-report? Click me."
    );
    await press(dialog?.querySelector('[data-slot="dialog-footer"] button'));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(rows()).toHaveLength(8);
  });

  const report: ConnectorSkill = {
    name: "hubspot-file-report",
    source: "company",
    version: 1,
    description: "Follow the sales playbook.",
    text: "Read the notes.",
  };

  it.each([
    { state: "unconnected", account: undefined },
    {
      state: "signed out",
      account: { ...connection, status: "needs_reauth" as const },
    },
  ])(
    "keeps instructions readable and explains how to use the skill when $state",
    async ({ account }) => {
      await shown(account, { view: "overview", skills: [report] });
      await press(document.querySelector('[aria-label="Skills"] button'));
      const dialog = document.querySelector('[role="dialog"]');
      expect(wordsOf(dialog ?? document.body)).toContain(
        "Connect HubSpot to use this skill."
      );
      expect({
        actions: dialog?.querySelectorAll('[data-slot="dialog-header"] button')
          .length,
        instructions: dialog?.querySelector('[data-slot="dialog-body"]')
          ?.textContent,
      }).toStrictEqual({
        actions: 0,
        instructions: report.text,
      });
    }
  );

  it.each([
    { state: "working", account: connection, actions: ["Try in chat"] },
    { state: "unconnected", account: undefined, actions: [] },
  ])(
    "shows the available skill actions on a phone when $state",
    async ({ account, actions }) => {
      narrow = true;
      await shown(account, { view: "overview", skills: [report] });
      await press(document.querySelector('[aria-label="Skills"] button'));
      const dialog = document.querySelector('[role="dialog"]');
      expect({
        actions: [
          ...(dialog?.querySelectorAll('[data-slot="dialog-header"] button') ??
            []),
        ].map(wordsOf),
        instructions: dialog?.querySelector('[data-slot="dialog-body"]')
          ?.textContent,
      }).toStrictEqual({ actions, instructions: report.text });
    }
  );

  it.each([
    { target: "Stephen", phone: false },
    { target: "Try in chat", phone: true },
  ])(
    "sends the skill in a fresh chat from $target and leaves the draft alone",
    async ({ phone }) => {
      narrow = phone;
      const identity = person({ role: "user" });
      const draft = {
        text: "/old-skill Summarize @Sales",
        mentions: [{ kind: "app", id: "sales", label: "Sales", trigger: "@" }],
      };
      keepDraft(identity.userId, undefined, "chat", draft);
      try {
        const sent = await shown(connection, {
          view: "overview",
          identity,
          skills: [report],
        });
        const action = await openReport();
        expect(action?.getAttribute("aria-label") ?? action?.textContent).toBe(
          phone
            ? "Try in chat"
            : "Hey! Want to try /hubspot-file-report? Click me."
        );
        await press(action);
        expect(sent).toHaveLength(1);
        const [first] = sent;
        expect(first?.question.start).toBeDefined();
        expect({
          message: first?.question.text,
          mentions: first?.question.mentions,
          at: history?.location.pathname,
          chat: activeChat(),
          dialog: document.querySelector('[role="dialog"]'),
          draft: draftFor(identity.userId, undefined, "chat"),
        }).toStrictEqual({
          message: "Use the /hubspot-file-report skill.",
          mentions: undefined,
          at: "/connectors/connector:hubspot",
          chat: first?.id,
          dialog: null,
          draft,
        });
      } finally {
        keepDraft(identity.userId, undefined, "chat", emptyDraft);
      }
    }
  );

  it("starts a skill with an active account when another needs sign-in", async () => {
    const sent = await shown(
      { ...connection, status: "needs_reauth" },
      {
        more: [{ ...connection, id: "connection-2" }],
        view: "overview",
        skills: [report],
      }
    );
    await press(await openReport());
    expect(sent.map(({ question }) => question.text)).toStrictEqual([
      "Use the /hubspot-file-report skill.",
    ]);
  });

  it.each(["hidden", "standalone"] as const)(
    "opens the chat page before the skill send resolves without a panel (%s)",
    async (panel) => {
      const answer = Promise.withResolvers<boolean>();
      const sent = await shown(connection, {
        view: "overview",
        skills: [report],
        panel,
        answered: answer.promise,
      });
      await press(await openReport());
      const path = history?.location.pathname;
      const question = document.querySelector("article")?.textContent;
      await act(async () => {
        answer.resolve(true);
        await answer.promise;
      });
      expect(path).toBe(`/chats/${sent[0]?.id}`);
      expect(question).toContain("Use the /hubspot-file-report skill.");
    }
  );

  it("docks a fresh skill chat before core answers and retries a refused question there", async () => {
    setActiveChat("previous", "chat");
    openChat("floating");
    closeChat();
    const answer = Promise.withResolvers<boolean>();
    const sent = await shown(connection, {
      view: "overview",
      skills: [report],
      answered: answer.promise,
    });
    const action = await openReport();
    if (!(action instanceof HTMLElement)) {
      throw new TypeError("Missing skill action");
    }
    await act(async () => {
      action.click();
      action.click();
      await Promise.resolve();
    });
    // Neither the send nor the chat watch has answered.
    const [first] = sent;
    const prompt = "Use the /hubspot-file-report skill.";
    const meanwhile = {
      attempts: sent.length,
      chat: activeChat(),
      at: history?.location.pathname,
      dialog: document.querySelector('[role="dialog"]') !== null,
      question: document.querySelector("article")?.textContent.includes(prompt),
      thinking: document
        .querySelector('section[aria-busy="true"] button')
        ?.textContent.includes("Thinking"),
      draft: box()?.textContent,
    };
    await act(async () => {
      answer.reject(new Error("Chat could not start."));
      await answer.promise.catch(() => {});
    });
    await settled();
    expect(first?.id).not.toBe("previous");
    expect(meanwhile).toStrictEqual({
      attempts: 1,
      chat: first?.id,
      at: "/connectors/connector:hubspot",
      dialog: false,
      question: true,
      thinking: true,
      draft: "",
    });
    expect({
      at: history?.location.pathname,
      error: document.querySelector('[data-slot="prompt-input-note"]')
        ?.textContent,
      draft: box()?.textContent,
    }).toStrictEqual({
      at: "/connectors/connector:hubspot",
      error: "Chat could not start.",
      draft: prompt,
    });
    await act(async () => {
      box()?.closest("form")?.requestSubmit();
      await Promise.resolve();
    });
    await settled();
    expect(sent).toStrictEqual([first, first]);
    expect(box()?.textContent).toBe("");
  });

  it("keeps the preview open when there is no model to start a chat", async () => {
    const sent = await shown(connection, {
      view: "overview",
      skills: [report],
      models: [],
    });
    const action = await openReport();
    await press(action);
    expect({
      disabled: action?.getAttribute("aria-disabled"),
      preview: document.querySelector(
        '[role="dialog"] [data-slot="dialog-body"]'
      )?.textContent,
      sent,
    }).toStrictEqual({ disabled: "true", preview: report.text, sent: [] });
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
      },
      {
        app: {
          ...entry,
          source: "connector",
          id: "notion",
          name: "Notion",
          categories: ["Documents", "Wiki"],
          toolCount: null,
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

  it("offers signing in again in the head's Manage menu and on the account's row, and disconnecting on the row alone", async () => {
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
      menu: ["Sign in again", "Connect another account"],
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

  it("offers an admin alone to switch a connector from the company's client to Grasp's app, where it can, and does so once they confirm that everyone signs in again", async () => {
    const notes: OfferedCatalog["entries"][number] = {
      ...entry,
      source: "connector",
      id: "sample-notes",
      name: "Sample notes",
      companyClient: "entered",
      graspAppReady: true,
    };
    const { graspAppReady: _ready, ...notReady } = notes;
    const member = person({ role: "user" });
    const ours: ListedConnection = {
      ...connection,
      source: "connector",
      provider: notes.id,
      name: notes.name,
    };
    const label = "Switch to Grasp's app";
    const offered = {
      unconnected: await offersItem(label, undefined, notes),
      hidden: await offersItem(label, undefined, { ...notes, offered: false }),
      notReady: await offersItem(label, ours, notReady),
      member: await offersItem(
        label,
        { ...ours, scope: "personal", ownerUserId: "u1" },
        notes,
        member
      ),
    };
    const { promise, reject } = Promise.withResolvers<boolean>();
    await shown(ours, { app: notes, view: "overview", answered: promise });
    const failing = await askedTo(label);
    const asked = {
      title: failing?.querySelector("h2")?.textContent,
      said: failing?.textContent.includes(
        "Everyone connected to Sample notes has to sign in again"
      ),
      switched: [...switched],
    };
    await press(buttonIn(failing, label));
    reject(new Error("Core went away"));
    await settled();
    const failed = {
      open: failing?.isConnected,
      said: failing?.querySelector('[role="alert"]') !== null,
    };
    act(() => {
      root?.unmount();
    });
    document.body.innerHTML = "";
    switched = [];
    await shown(ours, { app: notes, view: "overview" });
    const at = history?.location.pathname;
    await press(buttonIn(await askedTo(label), label));
    await settled();

    expect({
      offered,
      asked,
      failed,
      switched,
      closed: document.querySelector('[role="alertdialog"]') === null,
      stayed: history?.location.pathname === at,
    }).toStrictEqual({
      offered: {
        unconnected: true,
        hidden: true,
        notReady: false,
        member: false,
      },
      asked: {
        title: "Switch Sample notes to Grasp's app?",
        said: true,
        switched: [],
      },
      failed: { open: true, said: true },
      switched: ["sample-notes"],
      closed: true,
      stayed: true,
    });
  });

  it("says why a switch to Grasp's app another admin's change overtook wasn't made, until it is closed, though the page offers it no more", async () => {
    const notes: OfferedCatalog["entries"][number] = {
      ...entry,
      source: "connector",
      id: "sample-notes",
      name: "Sample notes",
      companyClient: "entered",
      graspAppReady: true,
    };
    const { graspAppReady: _ready, companyClient: _client, ...after } = notes;
    const { promise, reject } = Promise.withResolvers<boolean>();
    let now: OfferedCatalog["entries"][number] = notes;
    await shown(undefined, {
      appNow: () => now,
      view: "overview",
      answered: promise,
    });
    const asked = await askedTo("Switch to Grasp's app");
    await press(buttonIn(asked, "Switch to Grasp's app"));
    now = after;
    reject(connectionErrors.create("connection.grasp_app_unavailable"));
    await settled();
    const failed = {
      open: asked?.isConnected,
      said: asked
        ?.querySelector('[role="alert"]')
        ?.textContent.includes("can't switch to Grasp's app as it is now"),
      offered:
        document.querySelector('[data-slot="dropdown-menu-trigger"]') !== null,
    };
    await press(buttonIn(asked, "Close"));
    const closed = document.querySelector('[role="alertdialog"]') === null;
    // Offered again later, say once an admin entered a client anew.
    now = notes;
    act(() => {
      readPage();
    });
    await settled();

    expect({
      failed,
      closed,
      later: {
        offered:
          document.querySelector('[data-slot="dropdown-menu-trigger"]') !==
          null,
        reopened: document.querySelector('[role="alertdialog"]') !== null,
      },
    }).toStrictEqual({
      failed: { open: true, said: true, offered: false },
      closed: true,
      later: { offered: true, reopened: false },
    });
  });

  it("offers an admin alone to remove a connector made from a URL, connected or not, never a built-in", async () => {
    const byUrl: OfferedCatalog["entries"][number] = {
      ...entry,
      id: "mcp_0123456789abcdef0123456789abcdef",
      name: "Planner",
    };
    const member = person({ role: "user" });
    const ours = { ...connection, provider: byUrl.id, name: byUrl.name };
    expect({
      connected: await offersRemoval(ours, byUrl),
      unconnected: await offersRemoval(undefined, byUrl),
      hidden: await offersRemoval(undefined, { ...byUrl, offered: false }),
      member: await offersRemoval(
        { ...ours, scope: "personal", ownerUserId: "u1" },
        byUrl,
        member
      ),
      builtIn: await offersRemoval(connection, entry),
    }).toStrictEqual({
      connected: true,
      unconnected: true,
      hidden: true,
      member: false,
      builtIn: false,
    });
  });

  it("asks how many accounts go with a connector each time its removal is asked about, and goes back to the list once it is removed", async () => {
    const id = "mcp_0123456789abcdef0123456789abcdef";
    accountCounts = [3, 4];
    await shown(undefined, {
      app: { ...entry, id, name: "Planner" },
      view: "overview",
    });
    const before = counted;
    const first = await askedToRemove();
    await press(buttonIn(first, "Close"));
    const second = await askedToRemove();
    const asked = {
      before,
      title: second?.querySelector("h2")?.textContent,
      count: second?.textContent.includes(
        "the 4 accounts connected to it are disconnected"
      ),
      removed: [...removed],
    };
    await press(buttonIn(second, "Remove connector"));

    expect({
      asked,
      removed,
      at: history?.location.pathname,
    }).toStrictEqual({
      asked: {
        before: 0,
        title: "Remove the Planner connector?",
        count: true,
        removed: [],
      },
      removed: [id],
      at: "/connectors",
    });
  });

  it("stays with the reason when a connector couldn't be removed, to try again, and forgets it once closed", async () => {
    const id = "mcp_0123456789abcdef0123456789abcdef";
    const { promise, reject } = Promise.withResolvers<boolean>();
    await shown(undefined, {
      app: { ...entry, id, name: "Planner" },
      view: "overview",
      answered: promise,
    });
    const at = history?.location.pathname;
    const first = await askedToRemove();
    await press(buttonIn(first, "Remove connector"));
    reject(new Error("Core went away"));
    await settled();
    const failed = {
      open: first?.isConnected,
      said: first?.querySelector('[role="alert"]') !== null,
      stayed: history?.location.pathname === at,
    };
    await press(buttonIn(first, "Close"));
    const second = await askedToRemove();

    expect({
      failed,
      saidAnew: second?.querySelector('[role="alert"]') !== null,
    }).toStrictEqual({
      failed: { open: true, said: true, stayed: true },
      saidAnew: false,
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
      said: "Team accessAllow team members to connect their own HubSpot account.",
      hidden: "false",
      offers: [["connector", "hubspot", false]],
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
      subtitle: "Built-in·Other",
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
      // Only an admin connects it, so a member has nothing to manage.
      app: { ...entry, sharedOnly: true },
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
      subtitle: "Built-in·Other",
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

  it.each([
    [
      "signed out, to whoever may sign in to it again",
      "personal",
      person(),
      "sales@acme.test is signed out.",
    ],
    [
      "stopped, to a member where it is the company's",
      "shared",
      person({ role: "user" }),
      "sales@acme.test stopped working.",
    ],
  ] as const)(
    "says in the subtitle which account needs attention, %s, and omits the green Connected pill",
    async (_how, scope, identity, said) => {
      const lapsed: ListedConnection = {
        id: "connection-1",
        source: "native",
        provider: "microsoft",
        suite: true,
        name: "Microsoft 365",
        scope,
        status: "needs_reauth",
        ownerUserId: scope === "personal" ? "u1" : null,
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
        identity,
      });
      const header = document.querySelector("header");

      expect({
        subtitle: header?.querySelector("p")?.textContent,
        action: header?.querySelector('[data-slot="connected-action"]'),
        status: header?.querySelector('[data-slot="connected-status"]'),
      }).toStrictEqual({
        // The word its row in the settings says.
        subtitle: `Built-in·Other·${said}`,
        action: null,
        status: null,
      });
    }
  );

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
      const pageChoices = usePageChoices("page");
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
          pageChoices={pageChoices}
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
