import type { BrainConnectedSource } from "@grasp-os/shared/brain-sources";
import { companyToolClasses } from "@grasp-os/shared/company-tool-classes";
import type { CompanyToolClass } from "@grasp-os/shared/company-tool-classes";
import type { ConnectionAudienceSetting } from "@grasp-os/shared/connection-audience";
import type {
  InstalledAccounts,
  ListedConnection,
  RevocationToDo,
} from "@grasp-os/shared/connections";
import type { OfferedCatalog } from "@grasp-os/shared/connector-catalog";
import type {
  ConnectionToolChoice,
  ConnectionToolChoices,
  ConnectorTools,
  ConnectorToolView,
  ToolListState,
  ToolChoice,
} from "@grasp-os/shared/connector-tools";
import type { Identity } from "@grasp-os/shared/rpc";
import { defaultToolClassAudiences } from "@grasp-os/shared/tool-classes";
import type {
  ToolClassAudience,
  ToolClassSetting,
} from "@grasp-os/shared/tool-classes";
// @vitest-environment happy-dom
import { SidebarProvider } from "@grasp-os/ui/components/sidebar";
import { toast, Toaster } from "@grasp-os/ui/components/toast";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { Route } from "../routes/_shell.connectors.$integration.tsx";
import { Route as ListRoute } from "../routes/_shell.connectors.index.tsx";

// The Integrations pages as the browser comes back to them from a
// sign-in, through their routes, against core faked: they never disconnect
// anything by themselves. Back with the new connection beside a stopped one, back from a
// sign-in refused or cancelled, or opened from a crafted link, nothing is
// disconnected; the success toast says "again" where a stopped connection
// stands beside the new one, read from what the page lists; and the
// stopped row says it can be disconnected now, to an admin alone, whose
// press opens the Disconnect question, which says what goes with it. A
// connector made from a URL says where its sign-in page is. Its tools'
// choices are each connection's, in the page's "What Grasp may do" card
// (GRA-2383): picked in the card's head, chosen by group or by tool,
// every read allowed in one press, and, for its admin, blocked over every
// connection from the head's entry set apart. Each page sends its reads
// at once, and Recommended reads of the Brain only its tools and teams.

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

// The pages' own code, which each route's component brings in a file of its own
// (the router plugin's code splitting): fetched while this file loads, before
// any hook or test runs, so none of the time one is given goes to it, however
// busy the machine is.
await Promise.all([
  Route.options.component?.preload?.(),
  ListRoute.options.component?.preload?.(),
]);

/** HubSpot, which only an admin connects, for the whole company. */
const entry: OfferedCatalog["entries"][number] = {
  source: "connector",
  id: "hubspot",
  name: "HubSpot",
  categories: ["CRM"],
  toolCount: 1,
  logo: null,
  group: "Other",
  auth: "managed",
  offered: true,
  sharedOnly: true,
};

/** Microsoft 365, Grasp's own connector: an admin signs in again to its shared mailboxes. */
const microsoft: OfferedCatalog["entries"][number] = {
  source: "native",
  id: "microsoft",
  suite: true,
  name: "Microsoft 365",
  products: ["Outlook", "OneDrive", "SharePoint"],
  categories: ["Productivity"],
  toolCount: 0,
  logo: null,
  group: "Other",
  auth: "managed",
  offered: true,
};

/** Google Workspace, whose permissions are the same set as Microsoft 365's. */
const google: OfferedCatalog["entries"][number] = {
  ...microsoft,
  id: "google",
  name: "Google Workspace",
  products: ["Gmail", "Google Drive"],
};

/** A catalog of the two. */
const suites = async (): Promise<OfferedCatalog> =>
  await Promise.resolve({ entries: [microsoft, google] });

/** What Grasp may ask the suites for, as core keeps it, and why it refuses a change. */
const permissionAsks: {
  given: Map<CompanyToolClass, ToolClassAudience>;
  sets: [CompanyToolClass, ToolClassAudience][];
  refusal: Error | undefined;
} = { given: new Map(), sets: [], refusal: undefined };

/** A built-in serving its vendor's own MCP server: a connector, under its release's ID. */
const canva: OfferedCatalog["entries"][number] = {
  source: "connector",
  id: "canva",
  name: "Canva",
  categories: [],
  toolCount: null,
  logo: null,
  group: "Design and media",
  auth: "managed",
  offered: true,
};

/** A connector made from a URL whose server signs people in at its own host. */
const linear: OfferedCatalog["entries"][number] = {
  source: "connector",
  id: "mcp_0123456789abcdef0123456789abcdef",
  name: "Linear",
  categories: [],
  toolCount: null,
  logo: null,
  group: "Other",
  auth: "managed",
  offered: true,
  signInHost: "mcp.linear.app",
};

/** What core was asked of a connector's tools: each block it made, and how often they were read. */
const toolAsks: {
  blocks: { connector: string; tool: string; blocked: boolean }[];
  /** How many changes of blocks core was asked to make: each press one. */
  calls: number;
  reads: number;
  /** What a read of the tools waits for before it answers: nothing unless a test holds it. */
  held: Promise<unknown>;
  /** What a block waits for before core answers it: nothing unless a test holds it. */
  blocking: Promise<unknown>;
  /** Why core refuses a block, when a test has it refuse. */
  refusal: Error | undefined;
  /** Core can't be reached: a change gives up before anything is sent. */
  unreachable: boolean;
  /** What the lists read hold in place of Linear's tools, when a test sets it. */
  listed: ConnectorToolView[] | undefined;
  /** Whether a list holds them: one is read unless a test says otherwise. */
  lists: ConnectorTools["lists"];
} = {
  listed: undefined,
  lists: "read",
  blocks: [],
  calls: 0,
  reads: 0,
  held: Promise.resolve(),
  blocking: Promise.resolve(),
  refusal: undefined,
  unreachable: false,
};

/** The lists a page had core load, and what loading one comes to. */
const listLoads: {
  /** The connection of each, or the connector for the block view. */
  asked: string[];
  /** What loading waits for: nothing unless a test holds it. */
  held: Promise<unknown>;
  /**
   * How it leaves the list: as it was, as a try too soon does, unless a
   * test says, or as a test says for the nth load of `of`.
   */
  leaves:
    | ToolListState
    | ((of: string, nth: number) => ToolListState)
    | undefined;
} = { asked: [], held: Promise.resolve(), leaves: undefined };

/** Loads the list of `of`, which stood as `was`: how it stands then. */
const listLoaded = async (
  of: string,
  was: ToolListState
): Promise<ToolListState> => {
  listLoads.asked.push(of);
  await listLoads.held;
  const { leaves } = listLoads;
  return typeof leaves === "function"
    ? leaves(of, listLoads.asked.filter((each) => each === of).length)
    : (leaves ?? was);
};

const blockedNow = (tool: string, before: boolean): boolean =>
  toolAsks.blocks.findLast((block) => block.tool === tool)?.blocked ?? before;

/** Linear's tools as connect lists them, blocked as last asked: one no list holds now, blocked already. */
const linearTools = (): ConnectorToolView[] => [
  {
    name: "create_issue",
    description: "Creates an issue in a team.",
    class: "change-company",
    blocked: blockedNow("create_issue", false),
  },
  {
    name: "list_issues",
    description: "Lists the issues of a team.",
    class: "read-company",
    blocked: blockedNow("list_issues", false),
  },
  {
    name: "delete_team",
    description: null,
    class: null,
    blocked: blockedNow("delete_team", true),
  },
];

/** The tools the catalog lists for Linear, in its order; none unless a test sets it. */
const catalogOrder: { linear?: string[] } = {};

/** What core was asked of a connection's tool choices, and the choices it holds. */
const choiceAsks: {
  sets: {
    connectionId: string;
    choices: { tool: string; choice: ToolChoice }[];
  }[];
  allows: string[];
  reads: string[];
  choices: Map<string, ToolChoice>;
  /** A connection's own choices, by its ID, where a test sets them apart from `choices`. */
  apart: Map<string, Map<string, ToolChoice>>;
  /** The connection's tools, where a test holds it to some: every one by default. */
  only: string[] | undefined;
  audiences: ConnectionAudienceSetting[];
  /** What a change of choices waits for before core answers it: nothing unless a test holds it. */
  saving: Promise<unknown>;
  /** What a read of the choices waits for on its way back: nothing unless a test holds it. */
  held: Promise<unknown>;
  /** How the connection's list stands: read unless a test says not. */
  list: ToolListState;
  /** How many tools its list holds that Grasp never runs. */
  never: number;
  /** Its list holds none Grasp runs, so none is shown. */
  none: boolean;
} = {
  list: "read",
  never: 0,
  none: false,
  sets: [],
  allows: [],
  reads: [],
  choices: new Map(),
  apart: new Map(),
  only: undefined,
  audiences: [],
  saving: Promise.resolve(),
  held: Promise.resolve(),
};

/**
 * A Linear connection's tools, as connect has them: one an admin blocked,
 * and one whose permission core found off; each blocked as last asked.
 */
const chosenTools = (
  choices: Map<string, ToolChoice> = choiceAsks.choices
): ConnectionToolChoice[] =>
  [
    {
      name: "create_issue",
      description: "Creates an issue in a team.",
      readOnly: false,
      class: "change-own" as const,
      blocked: false,
    },
    {
      name: "list_issues",
      description: "Lists the issues of a team.",
      readOnly: true,
      class: "read-own" as const,
      blocked: false,
    },
    {
      name: "list_teams",
      description: "Lists the teams.",
      readOnly: true,
      class: "read-own" as const,
      blocked: true,
    },
    {
      name: "get_issue",
      description: "Reads one issue.",
      readOnly: true,
      class: "read-company" as const,
      blocked: false,
      classOff: "read-company" as const,
    },
  ]
    .filter(({ name }) => choiceAsks.only?.includes(name) ?? true)
    .map((tool) => ({
      ...tool,
      blocked: blockedNow(tool.name, tool.blocked),
      choice: choices.get(tool.name) ?? null,
    }));

/** Ada's own connection to Linear. */
const ownLinear: ListedConnection = {
  id: "c-linear",
  source: "connector",
  provider: linear.id,
  name: "Linear",
  scope: "personal",
  status: "active",
  ownerUserId: "u1",
  connectedBy: "u1",
  connectedByName: "Ada",
  accountName: "ada@example.com",
  createdAt: "2026-10-01T00:00:00.000Z",
};

/** HubSpot's shared connection that stopped working, naming no account. */
const stopped: ListedConnection = {
  id: "c-stopped",
  source: "connector",
  provider: "hubspot",
  name: "hubspot",
  scope: "shared",
  status: "needs_reauth",
  ownerUserId: null,
  connectedBy: "u1",
  connectedByName: "Ada",
  accountName: null,
  createdAt: "2026-10-01T00:00:00.000Z",
};

/** The one the admin just made beside it, which works. */
const made: ListedConnection = {
  ...stopped,
  id: "c-new",
  status: "active",
  createdAt: "2026-11-23T00:00:00.000Z",
};

/**
 * HubSpot at an address of the company's own: a stopped connection of it
 * can't be signed in to again, so another takes its place.
 */
const atOwnAddress: OfferedCatalog["entries"][number] = {
  ...entry,
  source: "native",
  auth: "key",
  hosts: [{ template: "{company}.hubspot.test", under: "hubspot.test" }],
};
const stoppedThere: ListedConnection = { ...stopped, source: "native" };
const madeThere: ListedConnection = { ...made, source: "native" };

/** A shared Microsoft mailbox, `account`, as `status` says. */
const mailbox = (
  account: string,
  status: ListedConnection["status"]
): ListedConnection => ({
  id: `c-${account}`,
  source: "native",
  provider: "microsoft",
  suite: true,
  name: "Microsoft 365",
  scope: "shared",
  status,
  ownerUserId: null,
  connectedBy: "u1",
  connectedByName: "Ada",
  accountName: account,
  createdAt: "2026-10-01T00:00:00.000Z",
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

/** Goes to `href` in the page drawn last, as a link does. */
let goTo: ((href: string) => Promise<void>) | undefined;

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

/** Anything else a page reads: refused, as an older core would. */
const notHere = async (): Promise<never> => {
  await Promise.resolve();
  throw new Error("Not in this test");
};

/**
 * Everything the pages asked of core, in the order it went out, each with
 * how many answers core had given before it: none, for what a page sends
 * at once.
 */
const coreAsks: {
  sent: { asked: string; afterAnswers: number }[];
  answers: number;
  listFails: boolean;
} = { sent: [], answers: 0, listFails: false };

/** What the pages asked of core at once, and what only after core had answered something. */
const sendings = () => ({
  atOnce: coreAsks.sent
    .filter(({ afterAnswers }) => afterAnswers === 0)
    .map(({ asked }) => asked)
    .toSorted(),
  later: coreAsks.sent
    .filter(({ afterAnswers }) => afterAnswers > 0)
    .map(({ asked }) => asked)
    .toSorted(),
});

/**
 * The Brain's tools and teams, as core gives them: the company's
 * documents name HubSpot, in the Sales team's.
 */
/** What the Brain keeps of the shared connections the person may read, as core says it. */
const brainKept: { sources: BrainConnectedSource[] } = { sources: [] };

const brainTools = {
  tools: [{ name: "HubSpot", teamIds: ["t-sales"] }],
  teams: [{ id: "t-sales", name: "Sales" }],
};

/**
 * Where Grasp's app at a connection's vendor is installed, as core answers
 * each read in turn (the last again once they run out): a refusal as an
 * Error. Every read's connection, and every start to the install page.
 */
const installAsks: {
  answers: (InstalledAccounts | null | Error)[];
  reads: string[];
  starts: unknown[];
} = { answers: [null], reads: [], starts: [] };

/**
 * A faked core whose session answers what the pages read, from
 * `connections`, and records every disconnect asked of it.
 */
const coreOf = (
  connections: ListedConnection[],
  disconnected: string[],
  catalog: () => Promise<OfferedCatalog> = async () =>
    await Promise.resolve({
      entries: [entry, microsoft, linear],
    })
) => {
  const known = {
    connections: {
      catalog,
      // One revoke the provider still refuses, for the admins to remove by hand.
      revocationsByHand: async (): Promise<RevocationToDo[]> =>
        await Promise.resolve([
          {
            id: "r1",
            connectionId: "c-old",
            provider: "google",
            scope: "shared",
            state: "stuck",
            owedFor: "disconnected",
            since: "2026-11-20T08:00:00.000Z",
            attempts: 9,
            givenUpAt: null,
            reason: "expired",
            accountName: "mailbox@acme.test",
            ownerUserId: null,
            ownerName: null,
            ownerIsMember: false,
            revokeByHand: "https://myaccount.google.com/connections",
          },
        ]),
      list: async (): Promise<ListedConnection[]> => {
        if (coreAsks.listFails) {
          throw new Error("Could not load connections");
        }
        return await Promise.resolve([...connections]);
      },
      catalogTools: async (_source: string, id: string) =>
        await Promise.resolve(
          id === linear.id && catalogOrder.linear !== undefined
            ? catalogOrder.linear.map((name) => ({
                name,
                description: null,
                inputs: [],
                readOnly: true,
              }))
            : [
                {
                  name: "HUBSPOT_LIST_CONTACTS",
                  description: null,
                  inputs: [],
                  readOnly: true,
                },
              ]
        ),
      toolClasses: async (): Promise<ToolClassSetting[]> =>
        await Promise.resolve(
          companyToolClasses.map((toolClass) => ({
            toolClass,
            audience:
              permissionAsks.given.get(toolClass) ??
              defaultToolClassAudiences[toolClass],
            changedBy: null,
            changedAt: null,
          }))
        ),
      setToolClass: async (
        toolClass: CompanyToolClass,
        audience: ToolClassAudience
      ): Promise<void> => {
        await Promise.resolve();
        if (permissionAsks.refusal !== undefined) {
          throw permissionAsks.refusal;
        }
        permissionAsks.sets.push([toolClass, audience]);
        permissionAsks.given.set(toolClass, audience);
      },
      audiences: async () => await Promise.resolve(choiceAsks.audiences),
      connectorTools: async (
        connector: string,
        load?: boolean
      ): Promise<ConnectorTools> => {
        if (load === true && toolAsks.lists !== "unconnected") {
          toolAsks.lists = await listLoaded(connector, toolAsks.lists);
        }
        toolAsks.reads += 1;
        await toolAsks.held;
        return {
          lists: toolAsks.lists,
          tools: toolAsks.listed ?? linearTools(),
        };
      },
      blockConnectorTools: async (request: {
        connector: string;
        changes: { tool: string; blocked: boolean }[];
      }): Promise<void> => {
        await toolAsks.blocking;
        if (toolAsks.refusal !== undefined) {
          throw toolAsks.refusal;
        }
        toolAsks.calls += 1;
        toolAsks.blocks.push(
          ...request.changes.map((change) => ({
            connector: request.connector,
            ...change,
          }))
        );
      },
      connectionToolChoices: async (
        connectionId: string,
        load?: boolean
      ): Promise<ConnectionToolChoices> => {
        if (load === true) {
          choiceAsks.list = await listLoaded(connectionId, choiceAsks.list);
        } else {
          choiceAsks.reads.push(connectionId);
        }
        // What core holds when asked; held on its way back.
        const tools =
          choiceAsks.list === "read" && !choiceAsks.none
            ? chosenTools(choiceAsks.apart.get(connectionId))
            : [];
        await choiceAsks.held;
        return { list: choiceAsks.list, never: choiceAsks.never, tools };
      },
      setToolChoices: async (request: {
        connectionId: string;
        choices: { tool: string; choice: ToolChoice }[];
      }): Promise<void> => {
        await choiceAsks.saving;
        choiceAsks.sets.push(request);
        for (const { tool, choice } of request.choices) {
          choiceAsks.choices.set(tool, choice);
        }
      },
      allowReadTools: async (
        connectionId: string
      ): Promise<{ allowed: number }> => {
        await choiceAsks.saving;
        choiceAsks.allows.push(connectionId);
        const reads = chosenTools().filter(
          ({ readOnly, blocked, classOff, choice }) =>
            readOnly && !blocked && classOff === undefined && choice === null
        );
        for (const { name } of reads) {
          choiceAsks.choices.set(name, "read");
        }
        return { allowed: reads.length };
      },
      disconnect: async (id: string): Promise<{ revoked: boolean }> => {
        disconnected.push(id);
        return await Promise.resolve({ revoked: true });
      },
      installedAccounts: async (
        connectionId: string
      ): Promise<InstalledAccounts | null> => {
        installAsks.reads.push(connectionId);
        const answer =
          installAsks.answers.length > 1
            ? installAsks.answers.shift()
            : installAsks.answers[0];
        await Promise.resolve();
        if (answer instanceof Error) {
          throw answer;
        }
        return answer ?? null;
      },
      startInstall: async (request: unknown): Promise<{ url: string }> => {
        installAsks.starts.push(request);
        return await Promise.resolve({
          url: "https://vendor.test/apps/grasp/installations/new?state=s",
        });
      },
    },
    organization: {
      teams: async () =>
        await Promise.resolve([{ id: "t-sales", name: "Sales" }]),
    },
    workflows: { byConnection: async () => await Promise.resolve([]) },
    permissions: { list: async () => await Promise.resolve([]) },
    apps: { list: async () => await Promise.resolve([]) },
    brain: { tools: async () => await Promise.resolve(brainTools) },
    brainSources: {
      connections: async () => await Promise.resolve(brainKept.sources),
    },
  };
  // What the test gives, else refused; each ask noted as it goes out.
  const session = new Proxy(known, {
    get: (target, name) => {
      const part: unknown = Reflect.get(target, name);
      return new Proxy(typeof part === "object" && part !== null ? part : {}, {
        get: (methods, method) => {
          const given: unknown = Reflect.get(methods, method);
          return async (...args: unknown[]): Promise<unknown> => {
            coreAsks.sent.push({
              asked: `${String(name)}.${String(method)}`,
              afterAnswers: coreAsks.answers,
            });
            try {
              return typeof given === "function"
                ? await Reflect.apply(given, methods, args)
                : await notHere();
            } finally {
              coreAsks.answers += 1;
            }
          };
        },
      });
    },
  });
  return {
    withSession: async <T,>(
      action: (given: typeof session) => Promise<T>
    ): Promise<T> => {
      if (toolAsks.unreachable) {
        // As core's connection gives up waiting: `action` never runs.
        await Promise.resolve();
        throw new Error(
          "Grasp can't be reached right now. Try again in a moment."
        );
      }
      return await action(session);
    },
  };
};

/**
 * The app's page at `address`, as `identity` sees it, with `connections`
 * listed: every disconnect asked of core, so far.
 */
const shown = async (
  address: string,
  connections: ListedConnection[],
  identity: Identity = person(),
  catalog?: () => Promise<OfferedCatalog>
): Promise<string[]> => {
  const disconnected: string[] = [];
  const top = createRootRoute();
  // The shell's part: who is signed in, in the page's context.
  const shell = createRoute({
    getParentRoute: () => top,
    id: "_shell",
    beforeLoad: () => ({ identity }),
  });
  // Each page under the shell, as the generated route tree places it.
  const pageAt = {
    id: "/connectors/$integration",
    path: "/connectors/$integration",
    getParentRoute: () => shell,
  };
  const listAt = {
    id: "/connectors/",
    path: "/connectors/",
    getParentRoute: () => shell,
  };
  // SAFETY: a place in the tree, as routeTree.gen.ts gives each route.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const page = Route.update(pageAt as Parameters<typeof Route.update>[0]);
  const list = ListRoute.update(
    // SAFETY: a place in the tree, as routeTree.gen.ts gives each route.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    listAt as Parameters<typeof ListRoute.update>[0]
  );
  const router = createRouter({
    routeTree: top.addChildren([shell.addChildren([page, list])]),
    history: createMemoryHistory({ initialEntries: [address] }),
    context: { core: coreOf(connections, disconnected, catalog) },
  });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        {/* The frame's, around every page: the page's header opens it. */}
        <SidebarProvider>
          <RouterProvider router={router} />
        </SidebarProvider>
        {/* The frame's too: where the page says a connection is made. */}
        <Toaster />
      </I18nProvider>
    );
    await router.load();
  });
  await settled();
  goTo = async (href) => {
    await act(async () => {
      await router.navigate({ href });
    });
    await settled();
  };
  return disconnected;
};

/** The part of the page that lists the access to remove by hand, if it shows. */
const byHand = (): Element | undefined =>
  document.querySelector('[aria-label="Access to remove by hand"]') ??
  [...document.querySelectorAll("section")].find((each) =>
    each.textContent.startsWith("Access to remove by hand")
  );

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

/** The button whose words are `text`. */
const button = (text: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>("button")].find(
    (each) => each.textContent.trim() === text
  );

/** The page's account rows' words. */
const rows = (): string[] =>
  [...document.querySelectorAll('[data-slot="app-account"]')].map(
    (each) => each.textContent
  );

/** Under how many shared connections the page says opening it gives its one read. */
const readsGiven = (): number =>
  document.body.textContent.split(
    "Everyone you open it to can use its 1 tool that only reads."
  ).length - 1;

const notice =
  "A connection that works has taken its place, so this one can be disconnected now.";

/** What the toast in front says first: a flow's success, say. */
const toastTitle = (): string | undefined =>
  document.querySelector(
    '[data-slot="toast"]:not([inert]) [data-slot="toast-title"]'
  )?.textContent ?? undefined;

/** Unmounts what a test drew, for it to draw the page anew. */
const unmounted = (): void => {
  act(() => {
    // Damsko's toasts are the app's one queue: none carried to the next test.
    toast.dismiss();
    root?.unmount();
  });
  root = undefined;
  goTo = undefined;
  document.body.innerHTML = "";
  Reflect.deleteProperty(document, "visibilityState");
  brainKept.sources = [];
  toolAsks.blocks = [];
  toolAsks.calls = 0;
  toolAsks.reads = 0;
  toolAsks.held = Promise.resolve();
  toolAsks.blocking = Promise.resolve();
  toolAsks.refusal = undefined;
  toolAsks.unreachable = false;
  toolAsks.listed = undefined;
  toolAsks.lists = "read";
  choiceAsks.list = "read";
  listLoads.asked = [];
  listLoads.held = Promise.resolve();
  listLoads.leaves = undefined;
  choiceAsks.never = 0;
  choiceAsks.none = false;
  choiceAsks.sets = [];
  choiceAsks.allows = [];
  choiceAsks.reads = [];
  choiceAsks.choices = new Map();
  choiceAsks.apart = new Map();
  choiceAsks.only = undefined;
  choiceAsks.saving = Promise.resolve();
  choiceAsks.held = Promise.resolve();
  choiceAsks.audiences = [];
  catalogOrder.linear = undefined;
  permissionAsks.given = new Map();
  permissionAsks.sets = [];
  permissionAsks.refusal = undefined;
  coreAsks.sent = [];
  coreAsks.answers = 0;
  coreAsks.listFails = false;
  installAsks.answers = [null];
  installAsks.reads = [];
  installAsks.starts = [];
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

/** The section of what Grasp may do, by its heading, under the page's Settings. */
const card = (): Element | undefined =>
  [...document.querySelectorAll("section h2")]
    .find((heading) => heading.textContent === "What Grasp may do")
    ?.closest("section") ?? undefined;

/** The section of what Grasp asks the suites for, by its heading. */
const permissionsSection = (): Element | undefined =>
  [...document.querySelectorAll("section h2")]
    .find((heading) => heading.textContent === "Permissions Grasp asks for")
    ?.closest("section") ?? undefined;

/** Its line, and which of its switches are on; nothing where it isn't shown. */
const permissions = ():
  | { line: string | undefined; on: (string | undefined)[] }
  | undefined => {
  const section = permissionsSection();
  return section === undefined
    ? undefined
    : {
        line: section.querySelector("p")?.textContent,
        on: [
          ...section.querySelectorAll('[role="switch"][aria-checked="true"]'),
        ].map(
          (each) =>
            each.closest('[data-slot="field"]')?.querySelector("label")
              ?.textContent
        ),
      };
};

/** Its switch named `name`. */
const permission = (name: string): Element | null | undefined =>
  [...(permissionsSection()?.querySelectorAll("label") ?? [])]
    .find((label) => label.textContent === name)
    ?.closest('[data-slot="field"]')
    ?.querySelector('[role="switch"]');

/** The section's title, and what its head names or picks at its end. */
const cardHead = (): string | undefined => {
  const head = card()?.querySelector('[data-slot="permissions-head"]');
  if (head === null || head === undefined) {
    return undefined;
  }
  return `${head.querySelector("h2")?.textContent ?? ""}${head.children[1]?.textContent ?? ""}`;
};

/** The facts under a connector's name, each term with what it says. */
const factsShown = (): Record<string, string | undefined> =>
  Object.fromEntries(
    [...document.querySelectorAll("dl dt")].map((term) => [
      term.textContent,
      term.nextElementSibling?.textContent,
    ])
  );

/** What a connector's page says among its facts of how Grasp may use it. */
const permissionsFact = (): string | undefined => factsShown().Permissions;

/** The quiet line under the section's title: how its tools stand, where it has one. */
const cardLine = (): string | undefined =>
  card()?.querySelector('[data-slot="permissions-head"] p')?.textContent;

/** The section's notices under its heading. */
const notes = (): string[] =>
  [...(card()?.querySelectorAll('[data-slot="alert"]') ?? [])].map((each) =>
    wordsOf(each)
  );

/** The control named `label`. */
const control = (label: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[aria-label="${label}"]`);

/** The options the Select named `label` offers, as a person opens it. */
const optionsOf = async (label: string): Promise<string[]> => {
  const select = control(label);
  await press(select);
  const list = document.querySelector(
    `[id="${select?.getAttribute("aria-controls") ?? ""}"]`
  );
  return [...(list ?? document).querySelectorAll('[role="option"]')].map(
    (each) => wordsOf(each)
  );
};

/** Picks `choice` from the Select named `label`, as a person does. */
const pick = async (label: string, choice: string): Promise<void> => {
  const found = control(label);
  await press(found);
  const list = document.querySelector(
    `[id="${found?.getAttribute("aria-controls") ?? ""}"]`
  );
  await press(
    [...(list ?? document).querySelectorAll('[role="option"]')].find((each) =>
      wordsOf(each).startsWith(choice)
    )
  );
};

/** Why Grasp leaves a tool out, as the card says it after the count. */
const why =
  "Grasp never runs a tool that deletes, shares or forwards anything, changes rules, permissions or settings, or deals with payments.";

/** What the card says of Ada's own connection, with its list as connect answers it. */
const notesWith = async (
  listed: Pick<typeof choiceAsks, "list" | "never" | "none">
): Promise<string[]> => {
  Object.assign(choiceAsks, listed);
  await shown(
    `/connectors/connector:${linear.id}?tab=settings`,
    [ownLinear],
    person({ role: "user" })
  );
  const said = notes();
  unmounted();
  return said;
};

/** What the block view says, as connect answers its lists. */
const blockNotesWith = async (
  lists: ConnectorTools["lists"],
  listed: ConnectorToolView[],
  connections: ListedConnection[]
): Promise<string[]> => {
  toolAsks.lists = lists;
  toolAsks.listed = listed;
  await shown(`/connectors/connector:${linear.id}?tab=settings`, connections);
  if (connections.length > 0) {
    await pick("Connection shown", "Block tools");
  }
  const said = notes();
  unmounted();
  return said;
};

/**
 * The section's tools, each as a reader hears it: its name, its
 * switch on or off, or why it is locked.
 */
const toolLines = (): string[] =>
  [...document.querySelectorAll('[data-slot="app-tool"]')].map((each) => {
    const toggle = each.querySelector('[role="switch"]');
    const lock = each.querySelector("button[aria-label]");
    let end = "";
    if (toggle !== null) {
      end = toggle.getAttribute("aria-checked") === "true" ? " (on)" : " (off)";
    } else if (lock !== null) {
      end = ` [${lock.getAttribute("aria-label") ?? ""}]`;
    }
    return `${wordsOf(each)}${end}`;
  });

/**
 * Each switch in the section's block view, by the tool it names: whether
 * it blocks it, and whether it is saving, failed to save or can't be pressed.
 */
const switches = (): Record<string, string> =>
  Object.fromEntries(
    [...(card()?.querySelectorAll('[role="switch"]') ?? [])].map(
      (each): [string, string] => [
        each.getAttribute("aria-label") ?? "",
        [
          each.getAttribute("aria-checked") === "true" ? "on" : "off",
          ...(each.getAttribute("aria-busy") === "true" ? ["saving"] : []),
          ...(each.getAttribute("aria-invalid") === "true" ? ["failed"] : []),
          ...(each.hasAttribute("disabled") ? ["still"] : []),
        ].join(", "),
      ]
    )
  );

/** A Linear connection of Ada's or the company's, as `change` says. */
const linearConnection = (
  change: Partial<ListedConnection> = {}
): ListedConnection => ({ ...ownLinear, ...change });

/** The company's shared Linear connection. */
const sharedLinear = linearConnection({
  id: "c-shared",
  scope: "shared",
  ownerUserId: null,
  accountName: "acme",
});

/** Linear's Settings as an admin opens them, on its shared connection or on the block view. */
const unreadShown = async (
  through: "the card" | "the block view"
): Promise<void> => {
  await shown(`/connectors/connector:${linear.id}?tab=settings`, [
    sharedLinear,
  ]);
  if (through === "the block view") {
    await pick("Connection shown", "Block tools");
  }
};

/** What the overview says of how Grasp may use the app, with its only connection's list as connect answers it. */
const factWith = async (
  listed: Pick<typeof choiceAsks, "list" | "never" | "none">
): Promise<string | undefined> => {
  Object.assign(choiceAsks, listed);
  await shown(`/connectors/connector:${linear.id}`, [sharedLinear]);
  const fact = permissionsFact();
  unmounted();
  return fact;
};

/** The section's cards, one rule each for the whole app. */
const rules = (): HTMLInputElement[] => [
  ...document.querySelectorAll<HTMLInputElement>(
    '[data-slot="postures"] input[type="radio"]'
  ),
];

const ruleName = (rule: HTMLInputElement): string =>
  rule
    .closest("label")
    ?.querySelector("span span:nth-child(2)")
    ?.textContent.trim() ?? "";

/** The rule Linear's tools stand at; none while they stand at neither. */
const ruleNow = (): string => {
  const marked = rules().find(({ checked }) => checked);
  return marked === undefined ? "none" : ruleName(marked);
};

/** Picks the rule named `name` for the whole app. */
const setRule = async (name: string): Promise<void> => {
  await press(rules().find((each) => ruleName(each) === name));
};

/** A catalog entry of `group`, HubSpot's otherwise. */
const entryOf = (
  id: string,
  name: string,
  group: OfferedCatalog["entries"][number]["group"]
): OfferedCatalog["entries"][number] => ({ ...entry, id, name, group });

/** A catalog of two chat apps, and one app each of two other kinds. */
const kindsCatalog = async (): Promise<OfferedCatalog> =>
  await Promise.resolve({
    entries: [
      entryOf("slack", "Slack", "Chat"),
      entryOf("teams", "Teams", "Chat"),
      entryOf("pipedrive", "Pipedrive", "CRM"),
      entryOf("dropbox", "Dropbox", "Files and documents"),
    ],
  });
/** The runs of connectors, by their titles
: not the access to remove by hand. */
const sections = (): string[] =>
  [...document.querySelectorAll("section ul[aria-label]")]
    .filter((each) => byHand()?.contains(each) !== true)
    .map((each) => each.getAttribute("aria-label") ?? "");

/** The apps in the run of connectors named `label`, by their names. */
const appsIn = (label: string): string[] =>
  [...document.querySelectorAll(`ul[aria-label="${label}"] li a`)].map(
    (each) => each.textContent.split(",")[0] ?? ""
  );

/** Whether the run of connectors named `label` holds each app of `names`. */
const holds = (label: string, names: readonly string[]): boolean[] =>
  // Each row's words begin with its mark's letter, then its name.
  names.map((name) => appsIn(label).some((each) => each.includes(name)));

/** The line under Linear's name and its Access fact, with `connections` listed, then gone. */
const linearSeen = async (connections: ListedConnection[]) => {
  await shown(`/connectors/connector:${linear.id}`, connections);
  const said = {
    head: document.querySelector("header p")?.textContent,
    access: factsShown().Access,
  };
  unmounted();
  return said;
};

/** What the page shows of itself, as a reader goes through it. */
const view = () => ({
  headings: [...document.querySelectorAll("h1")].map(
    (heading) => heading.textContent
  ),
  under: document.querySelector("header p")?.textContent,
  accounts: rows().length,
  tools: card() !== undefined,
  hero:
    document.querySelector('[aria-label="Ask Grasp with HubSpot"]') !== null,
});

/** The link whose words are `text`. */
const link = (text: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>("a")].find(
    (each) => each.textContent.trim() === text
  );

/** The catalog that lists `entries`. */
const catalogOf =
  (...entries: OfferedCatalog["entries"]) =>
  async (): Promise<OfferedCatalog> =>
    await Promise.resolve({ entries });

/**
 * Whether `who` (a member, unless said) reads in the page's head at
 * `address` that an admin connects the app, and how often the page says
 * it, then unmounted.
 */
const adminConnectsSaid = async (
  address: string,
  connections: ListedConnection[],
  catalog?: () => Promise<OfferedCatalog>,
  who: Identity = person({ role: "user" })
): Promise<{ head: boolean; times: number }> => {
  await shown(address, connections, who, catalog);
  const head =
    document.querySelector("h1")?.closest("header")?.textContent ?? "";
  const said = {
    head: head.includes("An admin connects this"),
    times: document.body.textContent.split("An admin connects this").length - 1,
  };
  unmounted();
  return said;
};

/** What the page says where it shows no app: its title, its line and its button. */
const empty = (): string[] =>
  [
    ...document.querySelectorAll(
      '[data-slot="empty-title"], [data-slot="empty-description"], [data-slot="empty"] button'
    ),
  ].map((each) => wordsOf(each));

const keyField = () =>
  document.querySelector<HTMLInputElement>(
    '[role="dialog"] input[type="password"]'
  );

const connectionReads = () =>
  coreAsks.sent.filter(({ asked }) => asked === "connections.list").length;

const visibility = async (state: DocumentVisibilityState): Promise<void> => {
  await act(async () => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: state,
    });
    document.dispatchEvent(new Event("visibilitychange"));
    await Promise.resolve();
  });
  await settled();
};

describe("the Connectors pages, back from a sign-in", () => {
  afterEach(unmounted);

  it("keeps a typed key across a failed tab refresh and picks up a shared account on recovery", async () => {
    const connections: ListedConnection[] = [];
    await shown(
      `/connectors/connector:${linear.id}`,
      connections,
      person({ role: "user" }),
      async () => {
        if (coreAsks.listFails) {
          throw new Error("Could not load catalog");
        }
        return await Promise.resolve({ entries: [{ ...linear, auth: "key" }] });
      }
    );
    await press(button("Connect"));
    const input = keyField();
    if (!input) {
      throw new Error("Expected an API key field");
    }
    act(() => {
      Reflect.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value"
      )?.set?.call(input, "draft-key");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await visibility("hidden");
    coreAsks.listFails = true;
    await visibility("visible");
    expect({
      reads: connectionReads(),
      title: document.querySelector("h1")?.textContent,
      value: keyField()?.value,
    }).toStrictEqual({ reads: 2, title: "Linear", value: "draft-key" });
    await visibility("hidden");
    coreAsks.listFails = false;
    connections.push({
      ...sharedLinear,
      connectedBy: "u2",
      connectedByName: "Ben",
    });
    await visibility("visible");
    expect({
      reads: connectionReads(),
      value: keyField()?.value,
    }).toStrictEqual({
      reads: 3,
      value: "draft-key",
    });
    await goTo?.(`/connectors/connector:${linear.id}?tab=settings`);
    expect({ reads: connectionReads(), rows: rows() }).toStrictEqual({
      reads: 3,
      rows: ["acmeBen, Oct 1, 2026 · For the company"],
    });
  });

  it("links admins from the built-in settings to the removable connector even without an account", async () => {
    const catalog = async (): Promise<OfferedCatalog> =>
      await Promise.resolve({
        entries: [
          { ...linear, id: "linear" },
          { ...linear, supersededBy: "linear" },
        ],
      });
    await shown(
      "/connectors/connector:linear?tab=settings",
      [],
      person(),
      catalog
    );
    const old = link("Manage the connector added by address");
    expect(decodeURIComponent(old?.getAttribute("href") ?? "")).toBe(
      `/connectors/connector:${linear.id}`
    );
    await press(old);
    await press(control("Manage"));
    expect(document.querySelector('[role="menuitem"]')?.textContent).toBe(
      "Remove connector"
    );
    unmounted();
    await shown(
      "/connectors/connector:linear?tab=settings",
      [linearConnection({ status: "needs_reauth" })],
      person({ role: "user" }),
      catalog
    );
    expect(document.body.textContent).not.toContain(
      "Manage the connector added by address"
    );
    await goTo?.(`/connectors/connector:${linear.id}?tab=settings`);
    expect(rows().join(" ")).toContain("Sign in again");
  });

  it("tells everyone on a connector added by address that a built-in took its place, leading there, asking only whoever may remove it to, and offering no new account", async () => {
    const builtIn = { ...linear, id: "linear" };
    const old = { ...linear, supersededBy: "linear" };
    const oldAt = `/connectors/connector:${linear.id}`;
    /** What the page's notices say of the built-in, and where its link goes. */
    const said = () => {
      const banner = [...document.querySelectorAll('[data-slot="alert"]')].find(
        (each) => each.textContent.includes("now in Grasp's catalog")
      );
      const to = banner?.querySelector("a")?.getAttribute("href");
      return {
        words: banner === undefined ? undefined : wordsOf(banner),
        to: to === null || to === undefined ? to : decodeURIComponent(to),
        connect: button("Connect") !== undefined,
      };
    };
    const linked = {
      to: "/connectors/connector:linear",
      connect: false,
    };

    await shown(oldAt, [], person(), catalogOf(builtIn, old));
    const admin = said();
    await goTo?.(`${oldAt}?tab=settings`);
    const adminSettings = said();
    await press(link("Open Linear"));
    const followed = {
      title: document.querySelector("h1")?.textContent,
      connect: button("Connect") !== undefined,
      notice: said().words,
    };
    unmounted();
    await shown(
      oldAt,
      [linearConnection({ status: "needs_reauth" })],
      person({ role: "user" }),
      catalogOf(builtIn, old)
    );
    const member = said();
    // Signing in again to an account it holds still works, so it stays.
    await goTo?.(`${oldAt}?tab=settings`);
    const signIn = rows().join(" ").includes("Sign in again");
    unmounted();
    await shown(
      oldAt,
      [sharedLinear],
      person({ role: "user" }),
      catalogOf({ ...builtIn, sharedOnly: true }, old)
    );
    const memberAdminConnects = said();
    unmounted();
    await shown(
      oldAt,
      [linearConnection()],
      person({ role: "user" }),
      catalogOf(old)
    );
    const hiddenFromMember = said();
    unmounted();
    // Hidden from the company too: offering it again would connect no one,
    // so the page says only where to go.
    await shown(
      oldAt,
      [],
      person(),
      catalogOf(builtIn, { ...old, offered: false })
    );
    const notOffered = [...document.querySelectorAll('[data-slot="alert"]')]
      .map((each) => wordsOf(each))
      .filter((words) => /offered|catalog/u.test(words));

    expect({
      admin,
      adminSettings,
      followed,
      member,
      signIn,
      memberAdminConnects,
      hiddenFromMember,
      notOffered,
    }).toStrictEqual({
      notOffered: [
        "Linear is now in Grasp's catalog.Connect it there, then remove this connector. Accounts connected here keep working until you remove it.Open Linear",
      ],
      admin: {
        ...linked,
        words:
          "Linear is now in Grasp's catalog.Connect it there, then remove this connector. Accounts connected here keep working until you remove it.Open Linear",
      },
      adminSettings: {
        ...linked,
        words:
          "Linear is now in Grasp's catalog.Connect it there, then remove this connector. Accounts connected here keep working until you remove it.Open Linear",
      },
      followed: { title: "Linear", connect: true, notice: undefined },
      member: {
        ...linked,
        words:
          "Linear is now in Grasp's catalog.Connect it there from now on. Accounts connected here keep working.Open Linear",
      },
      signIn: true,
      memberAdminConnects: {
        ...linked,
        words:
          "Linear is now in Grasp's catalog.New accounts are connected there from now on. Accounts connected here keep working.Open Linear",
      },
      hiddenFromMember: {
        to: undefined,
        connect: false,
        words:
          "Linear is now in Grasp's catalog.It isn't offered to your company. Accounts connected here keep working.",
      },
    });
  });

  it("reads a new shared account once on returning to the tab and stays in Settings", async () => {
    const connections: ListedConnection[] = [];
    await shown(
      `/connectors/connector:${linear.id}?tab=settings`,
      connections,
      person({ role: "user" })
    );
    await visibility("hidden");
    connections.push({
      ...sharedLinear,
      connectedBy: "u2",
      connectedByName: "Ben",
    });
    expect({ reads: connectionReads(), rows: rows() }).toStrictEqual({
      reads: 1,
      rows: [],
    });

    await visibility("visible");
    await visibility("visible");
    expect({ reads: connectionReads(), rows: rows() }).toStrictEqual({
      reads: 2,
      rows: ["acmeBen, Oct 1, 2026 · For the company"],
    });
  });

  it("keeps the accounts that loaded when the catalog didn't, saying beside them why it didn't", async () => {
    await shown(
      "/connectors",
      [mailbox("ada@example.com", "active")],
      person(),
      async () => {
        await Promise.resolve();
        // A refusal the page has no words of its own for.
        throw Object.assign(new Error("The catalog can't be read."), {
          code: "connection.catalog_unread",
        });
      }
    );
    const alerts = [...document.querySelectorAll('[role="alert"]')].map(
      (each) => each.textContent
    );

    expect({
      // The account's row, under connect's name for it, as the catalog names none.
      app: [...document.querySelectorAll("a")].some((each) =>
        each.textContent.startsWith("Microsoft 365")
      ),
      said: alerts.some((each) => each.includes("The catalog can't be read.")),
      searched: document.body.textContent.includes("No apps match"),
    }).toStrictEqual({ app: true, said: true, searched: false });
  });

  it("tells a member once in each view that an admin connects an app, in the head where it asks to be connected, else in a notice", async () => {
    // Linear, waiting for the client the company registers at its vendor.
    const waiting = catalogOf(entry, microsoft, {
      ...linear,
      companyClient: "needed",
    });
    const lapsed = { ...sharedLinear, status: "needs_reauth" as const };

    expect({
      nobodyConnected: await adminConnectsSaid(
        "/connectors/connector:hubspot",
        []
      ),
      itsSettings: await adminConnectsSaid(
        "/connectors/connector:hubspot?tab=settings",
        []
      ),
      sharedOneLapsed: await adminConnectsSaid(
        `/connectors/connector:${linear.id}`,
        [lapsed],
        waiting
      ),
      sharedOneWorks: await adminConnectsSaid(
        `/connectors/connector:${linear.id}`,
        [sharedLinear],
        waiting
      ),
      ownOneLapsed: await adminConnectsSaid(
        `/connectors/connector:${linear.id}`,
        [linearConnection({ status: "needs_reauth" })],
        waiting
      ),
    }).toStrictEqual({
      nobodyConnected: { head: true, times: 1 },
      itsSettings: { head: false, times: 1 },
      sharedOneLapsed: { head: true, times: 1 },
      sharedOneWorks: { head: false, times: 1 },
      ownOneLapsed: { head: false, times: 1 },
    });
  });

  it("never tells an admin that an admin connects an app, nor a member where no admin could", async () => {
    const admin = person();
    const waiting = catalogOf(entry, microsoft, {
      ...linear,
      companyClient: "needed",
    });
    const linearAt = `/connectors/connector:${linear.id}`;
    const lapsedShared = { ...sharedLinear, status: "needs_reauth" as const };
    const never = { head: false, times: 0 };

    expect({
      admin: [
        await adminConnectsSaid(
          "/connectors/connector:hubspot",
          [],
          undefined,
          admin
        ),
        await adminConnectsSaid(
          "/connectors/connector:hubspot?tab=settings",
          [],
          undefined,
          admin
        ),
        await adminConnectsSaid(linearAt, [lapsedShared], waiting, admin),
        await adminConnectsSaid(linearAt, [sharedLinear], waiting, admin),
      ],
      // Hidden from the company: no one can connect it.
      hidden: await adminConnectsSaid(
        "/connectors/connector:hubspot",
        [],
        catalogOf({ ...entry, offered: false }, microsoft, linear)
      ),
      // The catalog doesn't list it any more: nobody can connect it again.
      unlisted: [
        await adminConnectsSaid(
          "/connectors/connector:hubspot",
          [stopped],
          catalogOf(microsoft, linear)
        ),
        await adminConnectsSaid(
          "/connectors/connector:hubspot?tab=settings",
          [stopped],
          catalogOf(microsoft, linear)
        ),
      ],
    }).toStrictEqual({
      admin: [never, never, never, never],
      hidden: never,
      unlisted: [never, never],
    });
  });

  it("says at the top that a connected app is turned off, but in an admin's settings, where the Team access switch does", async () => {
    /** Whether the page at `address` says it to `who`. */
    const saysOff = async (
      address: string,
      who: Identity
    ): Promise<boolean> => {
      await shown(
        address,
        [sharedLinear],
        who,
        catalogOf({ ...linear, offered: false })
      );
      const said = document.body.textContent.includes(
        "This connector is turned off for your company, so no one can use it."
      );
      unmounted();
      return said;
    };
    const at = `/connectors/connector:${linear.id}`;
    const member = person({ role: "user" });

    expect({
      admin: await saysOff(at, person()),
      adminSettings: await saysOff(`${at}?tab=settings`, person()),
      member: await saysOff(at, member),
      memberSettings: await saysOff(`${at}?tab=settings`, member),
    }).toStrictEqual({
      admin: true,
      adminSettings: false,
      member: true,
      memberSettings: true,
    });
  });

  it("says on Connected that nothing is connected yet and leads to every app, apart from a search that finds nothing, which asks an admin only of a member", async () => {
    await shown("/connectors?show=connected", [], person(), kindsCatalog);
    const nothingYet = empty();
    await press(button("See all connectors"));
    const all = document
      .querySelector('[role="tab"][aria-selected="true"]')
      ?.textContent.trim();
    unmounted();
    await shown(
      "/connectors?show=connected&q=nowhere",
      [],
      person(),
      kindsCatalog
    );
    const admin = empty();
    unmounted();
    await shown(
      "/connectors?show=connected&q=nowhere",
      [],
      person({ role: "user" }),
      kindsCatalog
    );

    expect({ nothingYet, all, admin, member: empty() }).toStrictEqual({
      nothingYet: [
        "Nothing connected yet",
        "Apps connected for you or your company show here.",
        "See all connectors",
      ],
      all: "All",
      admin: [
        "No apps match your search",
        "Enter the website you use the app on, and Grasp looks for its server there.",
      ],
      member: [
        "No apps match your search",
        "Ask for the app you need, and an admin can add it.",
        "Request app",
      ],
    });
  });

  it("stands kinds of one app together under one title, and gives an admin one Add menu where anyone else asks for an app", async () => {
    await shown("/connectors", [], person(), kindsCatalog);
    const kinds = {
      sections: sections(),
      chat: appsIn("Chat").length,
      more: appsIn("More connectors").length,
    };
    const asks = button("Request app") !== undefined;
    await press(button("Add"));
    const menu = [...document.querySelectorAll('[role="menuitem"]')].map(
      (each) => wordsOf(each)
    );
    unmounted();
    await shown("/connectors", [], person({ role: "user" }), kindsCatalog);

    expect({
      kinds,
      admin: { asks, menu },
      member: {
        asks: button("Request app") !== undefined,
        adds: button("Add") !== undefined,
      },
    }).toStrictEqual({
      kinds: { sections: ["Chat", "More connectors"], chat: 2, more: 2 },
      admin: { asks: false, menu: ["Add custom MCP", "Request an app"] },
      member: { asks: true, adds: false },
    });
  });

  it("opens a kind whole, what of it is connected first, and heads what a search finds as its results", async () => {
    const slack: ListedConnection = {
      ...made,
      id: "c-slack",
      provider: "slack",
      name: "slack",
    };
    await shown("/connectors?group=Chat", [slack], person(), kindsCatalog);
    const kind = {
      sections: sections(),
      connected: holds("Connected", ["Slack", "Teams"]),
      rest: holds("Chat", ["Slack", "Teams"]),
    };
    unmounted();
    // The pills are the overview's: a kind's page shows the kind whole.
    await shown(
      "/connectors?group=Chat&show=connected",
      [],
      person(),
      kindsCatalog
    );
    const pillsLeft = {
      sections: sections(),
      nothing: document.body.textContent.includes("No apps match your search"),
    };
    unmounted();
    await shown("/connectors?q=pipe", [], person(), kindsCatalog);

    expect({ kind, pillsLeft, searched: sections() }).toStrictEqual({
      kind: {
        sections: ["Connected", "Chat"],
        connected: [true, false],
        rest: [false, true],
      },
      pillsLeft: { sections: ["Chat"], nothing: false },
      searched: ["Search results"],
    });
  });

  it("recommends the apps the company's documents name from the Brain's tools and teams alone, with every read of the list sent at once", async () => {
    await shown("/connectors", []);

    expect({
      recommended: [
        ...document.querySelectorAll('ul[aria-label="Recommended"] li'),
      ].map((tile) => wordsOf(tile)),
      sent: sendings(),
    }).toStrictEqual({
      recommended: ["HubSpotIn Sales documents"],
      // An admin's: the suites the kickoff names, and what to revoke by hand.
      sent: {
        atOnce: [
          "brain.tools",
          "connections.appRequests",
          "connections.catalog",
          "connections.list",
          "connections.revocationsByHand",
          "onboarding.view",
          "workflows.byConnection",
        ],
        later: [],
      },
    });
  });

  it("sends the reads of an admin's page of a connector or a suite at once, its tools to block with them", async () => {
    await shown(`/connectors/connector:${linear.id}?tab=settings`, [
      sharedLinear,
    ]);
    const connector = sendings().atOnce;
    unmounted();
    await shown("/connectors/native:microsoft?tab=settings", [
      mailbox("support@example.com", "active"),
    ]);

    expect({ connector, suite: sendings().atOnce }).toStrictEqual({
      connector: [
        "apps.list",
        "brainSources.connections",
        "connections.catalog",
        "connections.catalogTools",
        "connections.connectorTools",
        "connections.list",
        "permissions.list",
        "workflows.byConnection",
      ],
      suite: [
        "apps.list",
        "brainSources.connections",
        "connections.catalog",
        "connections.catalogTools",
        "connections.list",
        "connections.suiteTools",
        "connections.toolClasses",
        "permissions.list",
        "workflows.byConnection",
      ],
    });
  });

  it("disconnects nothing back from a sign-in that made a new connection beside a stopped one, and says it is connected again", async () => {
    const disconnected = await shown(
      "/connectors/native:hubspot?connection=c-new&tab=settings",
      [madeThere, stoppedThere],
      person(),
      catalogOf(atOwnAddress)
    );
    const page = {
      title: toastTitle(),
      stoppedRow: rows()
        .find((each) => each.includes("Stopped working"))
        ?.includes(notice),
    };
    unmounted();
    // Sent back to the list instead: the same.
    const listed = await shown(
      "/connectors?connection=c-new",
      [madeThere, stoppedThere],
      person(),
      catalogOf(atOwnAddress)
    );

    expect({
      disconnected,
      page,
      listed,
      listTitle: toastTitle(),
    }).toStrictEqual({
      disconnected: [],
      page: {
        title: "HubSpot is connected again",
        stoppedRow: true,
      },
      listed: [],
      listTitle: "HubSpot is connected again",
    });
  });

  it("disconnects nothing back from a sign-in refused or cancelled", async () => {
    // Refused at the provider: core sends the browser back to the list, with its code.
    const refused = await shown(
      "/connectors?connectionError=connection.provider_refused",
      [stopped]
    );
    const said = document
      .querySelector('[role="alert"]')
      ?.textContent.includes(
        "This didn't finish at the service, so nothing changed."
      );
    unmounted();
    // Cancelled: the browser comes back to the page as it left it.
    const cancelled = await shown(
      "/connectors/connector:hubspot?tab=settings",
      [stopped]
    );

    expect({
      refused,
      said,
      cancelled,
      // No connection works: nothing says the stopped one can go.
      notice: document.body.textContent.includes(notice),
    }).toStrictEqual({
      refused: [],
      said: true,
      cancelled: [],
      notice: false,
    });
  });

  it("shows an admin what core named for support under a refusal, only in its fixed form, and nobody else", async () => {
    const named =
      "/connectors?connectionError=connection.provider_refused&connectionRelease=26.11.900";
    await shown(named, [stopped]);
    const admin = document.querySelector(
      '[role="alert"] [data-release]'
    )?.textContent;
    unmounted();
    // Anyone can put anything in a link: what isn't in its form isn't shown.
    await shown(
      "/connectors?connectionError=connection.provider_refused&connectionRelease=call-support.evil.example",
      [stopped]
    );
    const said = document.querySelector('[role="alert"]')?.textContent ?? "";
    const crafted = {
      dashes: said.includes("Details for support: release –"),
      echoed: ["evil", "call-support"].some((text) => said.includes(text)),
    };
    unmounted();
    await shown(named, [stopped], person({ role: "user" }));
    const user = document.body.textContent.includes("Details for support");

    expect({ admin, crafted, user }).toStrictEqual({
      admin: "Details for support: release 26.11.900",
      crafted: { dashes: true, echoed: false },
      user: false,
    });
  });

  it("shows the company's admins the access to remove by hand on the list of connectors, and nobody else, asking core for it only for an admin", async () => {
    await shown("/connectors", []);
    const admin = {
      shown: byHand()?.textContent.includes("Still trying · 9 tries") ?? false,
      asked: coreAsks.sent.some(
        ({ asked }) => asked === "connections.revocationsByHand"
      ),
    };
    unmounted();
    await shown("/connectors", [], person({ role: "user" }));

    expect({
      admin,
      member: {
        shown: document.body.textContent.includes("Access to remove by hand"),
        asked: coreAsks.sent.some(
          ({ asked }) => asked === "connections.revocationsByHand"
        ),
      },
    }).toStrictEqual({
      admin: { shown: true, asked: true },
      member: { shown: false, asked: false },
    });
  });

  it("disconnects nothing from a crafted link naming a connection, with or without the old again", async () => {
    const named = await shown(
      "/connectors/connector:hubspot?connection=c-new&again=1&tab=settings",
      [made, stopped]
    );
    unmounted();
    // The stopped one's own ID: no success toast for a connection that doesn't work.
    const stoppedId = await shown(
      "/connectors/connector:hubspot?connection=c-stopped&tab=settings",
      [made, stopped]
    );

    expect({
      named,
      stoppedId,
      toast: toastTitle(),
    }).toStrictEqual({ named: [], stoppedId: [], toast: undefined });
  });

  it("says a stopped row can go only beside a connection that works, and only to whoever may disconnect it", async () => {
    const page = "/connectors/native:hubspot?tab=settings";
    const catalog = catalogOf(atOwnAddress);
    await shown(page, [madeThere, stoppedThere], person(), catalog);
    const admin = rows().map((each) => each.includes(notice));
    unmounted();
    await shown(page, [stoppedThere], person(), catalog);
    const alone = document.body.textContent.includes(notice);
    unmounted();
    await shown(
      page,
      [madeThere, stoppedThere],
      person({ role: "user" }),
      catalog
    );
    const member = {
      notice: document.body.textContent.includes(notice),
      action: button("Disconnect it"),
    };

    expect({ admin, alone, member }).toStrictEqual({
      // The working row says nothing; the stopped one does.
      admin: [false, true],
      alone: false,
      member: { notice: false, action: undefined },
    });
  });

  it("opens the Disconnect question from the stopped row's notice, which says what goes, and disconnects only once confirmed", async () => {
    const disconnected = await shown(
      "/connectors/native:hubspot?tab=settings",
      [madeThere, stoppedThere],
      person(),
      catalogOf(atOwnAddress)
    );
    await press(button("Disconnect it"));
    const question = document.querySelector('[role="alertdialog"]');
    const asked = {
      title: question?.querySelector("h2")?.textContent,
      says: question?.textContent.includes(
        "Everyone at your company who can use this connection loses access to it, and so do the Apps, agents and workflows that use it."
      ),
      before: [...disconnected],
    };
    await press(
      [...(question?.querySelectorAll("button") ?? [])].findLast((each) =>
        each.textContent.startsWith("Disconnect")
      )
    );

    expect({ asked, disconnected }).toStrictEqual({
      asked: {
        title: "Disconnect HubSpot?",
        says: true,
        before: [],
      },
      disconnected: ["c-stopped"],
    });
  });

  it("says nothing of a stopped mailbox beside another account's that works: it is signed in to again", async () => {
    const out = mailbox("sales@example.com", "needs_reauth");
    const working = mailbox("support@example.com", "active");
    await shown("/connectors/native:microsoft?tab=settings", [working, out]);
    const row = rows().find((each) => each.includes("sales@example.com"));

    expect({
      notice: document.body.textContent.includes(notice),
      disconnectIt: button("Disconnect it"),
      signInAgain: row?.includes("Sign in again"),
    }).toStrictEqual({
      notice: false,
      disconnectIt: undefined,
      signInAgain: true,
    });
  });

  it("says a new shared connection's reads are allowed, in the toast it ends on and under who may use it, and stands it at Read only", async () => {
    // What connecting allowed: the one read it could.
    choiceAsks.choices.set("list_issues", "read");
    const fresh = mailbox("sales@example.com", "active");
    await shown(
      `/connectors/native:microsoft?connection=${fresh.id}&tab=settings`,
      [fresh]
    );
    expect({
      toast:
        /Microsoft 365 is connected.*Its tools that only read are allowed; choose who may use it\./u.test(
          document.querySelector('[data-slot="toast"]:not([inert])')
            ?.textContent ?? ""
        ),
      audience: document.body.textContent.includes(
        "Everyone you open it to can use its 1 tool that only reads."
      ),
      nothingYet: notes().some((each) =>
        each.startsWith("Nothing here can be used in chats yet")
      ),
      rule: ruleNow(),
    }).toStrictEqual({
      toast: true,
      audience: true,
      nothingYet: false,
      rule: "Read only",
    });
  });

  it("shows a person's own connection's choices, says nothing works in chats until they allow it, and allows every read it can in one press", async () => {
    await shown(
      `/connectors/connector:${linear.id}?tab=settings`,
      [ownLinear],
      person({ role: "user" })
    );
    const before = notes();
    const head = cardHead();
    const lineBefore = cardLine();
    await press(button("Allow the 1 tool that only reads"));

    expect({
      head,
      lineBefore,
      before,
      allows: choiceAsks.allows,
      // Read again from core: allowed now, and nothing left to allow.
      line: cardLine(),
      after: notes(),
      rule: ruleNow(),
    }).toStrictEqual({
      // The account row above names the one connection: no line repeats it.
      head: "What Grasp may do",
      // With nothing on, the notice alone says so, in the controls' word.
      lineBefore: undefined,
      before: [
        "Nothing here can be used in chats yet: every tool is Off until you allow it.Allow the 1 tool that only reads",
        "Some tools aren't available yet: your company hasn't turned on the permission they need.",
      ],
      allows: ["c-linear"],
      line: "Reads run on their own; changes are off.",
      after: [
        "Some tools aren't available yet: your company hasn't turned on the permission they need.",
      ],
      // The tool whose kind is off is left out of the rule.
      rule: "Read only",
    });
  });

  it("names whose tools the card shows to a member who sees the company's account beside their own", async () => {
    await shown(
      `/connectors/connector:${linear.id}?tab=settings`,
      [ownLinear, sharedLinear],
      person({ role: "user" })
    );

    expect(cardHead()).toBe("What Grasp may doada@example.com · Only you");
  });

  it("sets a service's tools in one change, a read of a person's own connection to Read alone, and one tool from its switch", async () => {
    await shown(
      `/connectors/connector:${linear.id}?tab=settings`,
      [ownLinear],
      person({ role: "user" })
    );
    await setRule("Read & ask");
    const both = cardLine();
    await press(control("Allow List issues"));
    const changes = cardLine();
    await goTo?.(`/connectors/connector:${linear.id}`);

    // With its one read off again, nothing is said to run on its own.
    expect({ both, changes, overview: permissionsFact() }).toStrictEqual({
      both: "Reads run on their own; changes always ask in chat first.",
      changes: "Changes always ask in chat first.",
      overview: "Changes ask firstManage in Settings",
    });
    expect(choiceAsks.sets).toStrictEqual([
      // Its reads as Read, its changes as Write; the tool whose kind is off
      // isn't sent.
      {
        connectionId: "c-linear",
        choices: [
          { tool: "create_issue", choice: "write" },
          { tool: "list_issues", choice: "read" },
        ],
      },
      {
        connectionId: "c-linear",
        choices: [{ tool: "list_issues", choice: "never" }],
      },
    ]);
  });

  it("makes a choice picked while another saves once that one is made and read again, losing neither", async () => {
    await shown(
      `/connectors/connector:${linear.id}?tab=settings`,
      [ownLinear],
      person({ role: "user" })
    );
    const save = Promise.withResolvers<null>();
    const read = Promise.withResolvers<null>();
    choiceAsks.saving = save.promise;
    choiceAsks.held = read.promise;
    const sent = () => choiceAsks.sets.map(({ choices }) => choices);
    await press(control("Allow List issues"));
    await press(control("Allow Create issue"));
    // Returning to the tab during the first save keeps both pending choices.
    await visibility("hidden");
    await visibility("visible");
    const saving = { sent: sent(), rule: ruleNow() };
    await act(async () => {
      save.resolve(null);
      await save.promise;
    });
    await settled();
    const reading = { sent: sent(), rule: ruleNow() };
    await act(async () => {
      read.resolve(null);
      await read.promise;
    });
    await settled();

    expect({
      saving,
      reading,
      after: { sent: sent(), rule: ruleNow() },
    }).toStrictEqual({
      // Both shown at once; the second sent once the first is made and
      // read again.
      saving: { sent: [], rule: "Read & ask" },
      reading: {
        sent: [[{ tool: "list_issues", choice: "read" }]],
        rule: "Read & ask",
      },
      after: {
        sent: [
          [{ tool: "list_issues", choice: "read" }],
          [{ tool: "create_issue", choice: "write" }],
        ],
        rule: "Read & ask",
      },
    });
  });

  it("keeps showing the connection picked while a change made on another one is saved and read again", async () => {
    await shown(`/connectors/connector:${linear.id}?tab=settings`, [
      ownLinear,
      sharedLinear,
    ]);
    const save = Promise.withResolvers<null>();
    choiceAsks.saving = save.promise;
    await setRule("Read & ask");
    await pick("Connection shown", "acme · For the company");
    const picked = ruleNow();
    await act(async () => {
      save.resolve(null);
      await save.promise;
    });
    await settled();

    expect({
      picked,
      // The first connection's read, after its change, lands now.
      after: ruleNow(),
      sets: choiceAsks.sets.map(({ connectionId }) => connectionId),
    }).toStrictEqual({
      picked: "none",
      after: "none",
      sets: ["c-linear"],
    });
  });

  it("shows a change saved on a connection picked away from and back to while it saved, never the choices read before it landed", async () => {
    await shown(`/connectors/connector:${linear.id}?tab=settings`, [
      ownLinear,
      sharedLinear,
    ]);
    const save = Promise.withResolvers<null>();
    const early = Promise.withResolvers<null>();
    choiceAsks.saving = save.promise;
    await setRule("Read & ask");
    await pick("Connection shown", "acme · For the company");
    // Back to the first while its change saves: a read of it asked now
    // would answer what core had before the change, and slowly.
    choiceAsks.held = early.promise;
    await pick("Connection shown", "ada@example.com · Only you");
    choiceAsks.held = Promise.resolve();
    await act(async () => {
      save.resolve(null);
      await save.promise;
    });
    await settled();
    await act(async () => {
      early.resolve(null);
      await early.promise;
    });
    await settled();

    expect({
      rule: ruleNow(),
      sets: choiceAsks.sets.length,
    }).toStrictEqual({
      rule: "Read & ask",
      sets: 1,
    });
  });

  it("shows a change saved on a connection left for the list and come back to while it saved, never the choices read before it landed", async () => {
    await shown(`/connectors/connector:${linear.id}?tab=settings`, [ownLinear]);
    const save = Promise.withResolvers<null>();
    choiceAsks.saving = save.promise;
    await press(control("Allow List issues"));
    await press(control("Allow Create issue"));
    await goTo?.("/connectors/");
    await goTo?.(`/connectors/connector:${linear.id}?tab=settings`);
    const back = card() === undefined ? "no card" : "card";
    await act(async () => {
      save.resolve(null);
      await save.promise;
    });
    await settled();

    expect({
      back,
      rule: ruleNow(),
      sets: choiceAsks.sets.length,
    }).toStrictEqual({ back: "card", rule: "Read & ask", sets: 2 });
  });

  it("keeps a connection's Allow still while its own change is on its way, whatever another connection's change does", async () => {
    await shown(`/connectors/connector:${linear.id}?tab=settings`, [
      ownLinear,
      sharedLinear,
    ]);
    const allow = "Allow the 1 tool that only reads";
    const still = () => button(allow)?.hasAttribute("disabled");
    const own = Promise.withResolvers<null>();
    const shared = Promise.withResolvers<null>();
    choiceAsks.saving = own.promise;
    await press(button(allow));
    const allowing = still();
    await pick("Connection shown", "acme · For the company");
    choiceAsks.saving = shared.promise;
    await setRule("Read & ask");
    await pick("Connection shown", "ada@example.com · Only you");
    const both = still();
    // The shared connection's change is made and read again first.
    await act(async () => {
      shared.resolve(null);
      await shared.promise;
    });
    await settled();
    const sharedDone = still();
    await act(async () => {
      own.resolve(null);
      await own.promise;
    });
    await settled();

    expect({
      allowing,
      both,
      sharedDone,
      after: button(allow),
      allows: choiceAsks.allows,
    }).toStrictEqual({
      allowing: true,
      both: true,
      sharedDone: true,
      // Read again once allowed: nothing left to allow.
      after: undefined,
      allows: ["c-linear"],
    });
  });

  it("shows a suite's blocked tool and one whose permission is off with no choice, and tells only an admin where it is turned on", async () => {
    const page = "/connectors/native:microsoft?tab=settings";
    const shared = mailbox("ada@example.com", "active");
    const own: ListedConnection = {
      ...shared,
      scope: "personal",
      ownerUserId: "u1",
    };
    await shown(page, [own], person({ role: "user" }), suites);
    const lines = toolLines();
    const member = notes().at(-1);
    unmounted();
    await shown(page, [shared], person(), suites);

    const admin = notes().at(-1);
    unmounted();
    // A connection with those two alone: nothing in it can be allowed.
    choiceAsks.only = ["list_teams", "get_issue"];
    await shown(page, [own], person({ role: "user" }), suites);

    expect({
      lines,
      member,
      admin,
      nothingToAllow: notes(),
    }).toStrictEqual({
      lines: [
        "List issues (off)",
        "List teams [Blocked for your company]",
        "Get issue [Not available yet]",
        "Create issue (off)",
      ],
      member:
        "Some tools aren't available yet: your company hasn't turned on the permission they need.",
      admin:
        "Some tools aren't available yet. Turn on the permission they need below, under Permissions Grasp asks for.",
      nothingToAllow: [
        "Some tools aren't available yet: your company hasn't turned on the permission they need.",
      ],
    });
  });

  it("keeps a connection's tools, and so its groups, in the catalog's order, as they stand before it is picked", async () => {
    catalogOrder.linear = ["get_issue", "list_issues", "create_issue"];
    await shown(
      `/connectors/connector:${linear.id}?tab=settings`,
      [ownLinear],
      person({ role: "user" })
    );

    expect(toolLines()).toStrictEqual([
      "Get issue [Not available yet]",
      "List issues (off)",
      "List teams [Blocked for your company]",
      "Create issue (off)",
    ]);
  });

  it("shows a signed-out connection's tools as counts, with nothing to choose or allow until it is signed in to again", async () => {
    await shown(
      `/connectors/connector:${linear.id}?tab=settings`,
      [linearConnection({ status: "needs_reauth" })],
      person({ role: "user" })
    );

    expect({
      notes: notes(),
      selects: card()?.querySelectorAll('[role="combobox"]').length,
      allow: button("Allow the 1 tool that only reads"),
      reads: choiceAsks.reads,
    }).toStrictEqual({
      notes: [
        "Sign in to ada@example.com again to choose what Grasp may do with it.",
      ],
      selects: 0,
      allow: undefined,
      reads: [],
    });
  });

  it("says the company decides only to whoever may not choose for its account, never where an account of theirs to choose for is signed out, loading or not read", async () => {
    const page = `/connectors/connector:${linear.id}?tab=settings`;
    const member = person({ role: "user" });
    /** The section's line for \`identity\`, who has these accounts. */
    const lineOf = async (
      connections: ListedConnection[],
      identity: Identity
    ) => {
      await shown(page, connections, identity);
      const line = cardLine();
      unmounted();
      return line;
    };
    const signedOut = { status: "needs_reauth" as const };
    const lines = {
      member: await lineOf([sharedLinear], member),
      memberSignedOut: await lineOf(
        [{ ...sharedLinear, ...signedOut }],
        member
      ),
      memberOwnSignedOut: await lineOf(
        [sharedLinear, linearConnection(signedOut)],
        member
      ),
      adminSignedOut: await lineOf(
        [{ ...sharedLinear, ...signedOut }],
        person()
      ),
    };
    const read = Promise.withResolvers<null>();
    choiceAsks.held = read.promise;
    await shown(page, [sharedLinear]);
    const loading = cardLine();
    await act(async () => {
      read.reject(new Error("Not read"));
      await Promise.resolve();
    });
    await settled();

    const company = "Your company decides what Grasp may do with its account.";
    expect({
      ...lines,
      loading,
      failed: cardLine(),
      failedNotes: notes().length,
    }).toStrictEqual({
      member: company,
      memberSignedOut: company,
      memberOwnSignedOut: undefined,
      adminSignedOut: undefined,
      loading: undefined,
      failed: undefined,
      failedNotes: 1,
    });
  });

  it("says a signed-out connection at an address of the company's own waits to be connected again, as it can't be signed in to again here", async () => {
    await shown(
      "/connectors/native:books?tab=settings",
      [
        linearConnection({
          status: "needs_reauth",
          source: "native",
          provider: "books",
          name: "Books",
        }),
      ],
      person({ role: "user" }),
      async () =>
        await Promise.resolve({
          entries: [
            entry,
            microsoft,
            {
              ...linear,
              source: "native",
              id: "books",
              name: "Books",
              auth: "key",
              hosts: [
                { template: "{company}.books.example", under: "books.example" },
              ],
            },
          ],
        })
    );

    expect(notes()).toStrictEqual([
      "Once ada@example.com is connected again, choose what Grasp may do with it.",
    ]);
  });

  it("picks which of a person's connections the card shows in its head, never a shared one for a member", async () => {
    await shown(
      `/connectors/connector:${linear.id}?tab=settings`,
      [
        ownLinear,
        linearConnection({
          id: "c-old",
          status: "needs_reauth",
          accountName: "old@example.com",
        }),
        sharedLinear,
      ],
      person({ role: "user" })
    );
    const picker = await optionsOf("Connection shown");
    await pick("Connection shown", "old@example.com");

    expect({ picker, notes: notes() }).toStrictEqual({
      picker: [
        "ada@example.com · Only you",
        "old@example.com · Only youSign in again",
      ],
      notes: [
        "Sign in to old@example.com again to choose what Grasp may do with it.",
      ],
    });
  });

  it("shows a tool that now makes changes as off until its owner allows changes", async () => {
    choiceAsks.choices.set("create_issue", "read");
    await shown(
      `/connectors/connector:${linear.id}?tab=settings`,
      [ownLinear],
      person({ role: "user" })
    );

    const line = toolLines().find((each) => each.startsWith("Create issue"));
    const before = ruleNow();
    await press(control("Allow Create issue"));
    expect({
      line,
      rule: before,
      choices: choiceAsks.sets[0]?.choices,
    }).toStrictEqual({
      choices: [{ tool: "create_issue", choice: "write" }],
      line: "Create issueThis tool now makes changes. Turn it on to allow changes after confirmation. (off)",
      rule: "none",
    });
  });

  it("never gives one connection's choices as the app's: with two, its overview says each has its own, and with one, how that one stands, whichever view its Settings were left on", async () => {
    // Two mailboxes: the one listed first allows nothing, the other reads.
    choiceAsks.apart.set(
      "c-sales@example.com",
      new Map([["list_issues", "read"]])
    );
    await shown("/connectors/native:microsoft", [
      mailbox("support@example.com", "active"),
      mailbox("sales@example.com", "active"),
    ]);
    const two = permissionsFact();
    unmounted();
    choiceAsks.choices.set("list_issues", "read");
    await shown(`/connectors/connector:${linear.id}`, [sharedLinear]);
    const one = permissionsFact();
    // Its Settings left on the block view, then back to the overview.
    await goTo?.(`/connectors/connector:${linear.id}?tab=settings`);
    await pick("Connection shown", "Block tools");
    await goTo?.(`/connectors/connector:${linear.id}`);

    expect({ two, one, back: permissionsFact() }).toStrictEqual({
      two: "Chosen for each connectionManage in Settings",
      one: "Reads only, and they run on their ownManage in Settings",
      back: "Reads only, and they run on their ownManage in Settings",
    });
  });

  it("says in the overview what blocks made of the only connection's tools once they are saved, and reads its choices no more for the block view being picked", async () => {
    // A connection whose tools are those the block view lists, its reads allowed.
    choiceAsks.only = ["create_issue", "list_issues"];
    choiceAsks.choices.set("list_issues", "read");
    await shown(`/connectors/connector:${linear.id}`, [sharedLinear]);
    const before = permissionsFact();
    await goTo?.(`/connectors/connector:${linear.id}?tab=settings`);
    await pick("Connection shown", "Block tools");
    const picked = [...choiceAsks.reads];
    const pressBoth = async (): Promise<string | undefined> => {
      await press(control("Allow Create issue"));
      await press(control("Allow List issues"));
      await goTo?.(`/connectors/connector:${linear.id}`);
      const fact = permissionsFact();
      await goTo?.(`/connectors/connector:${linear.id}?tab=settings`);
      return fact;
    };
    const blocked = await pressBoth();
    // Let through again: refused by core, then done.
    toolAsks.refusal = new Error("This tool can't be blocked right now.");
    const refused = await pressBoth();
    toolAsks.refusal = undefined;
    const unblocked = await pressBoth();

    expect({ before, picked, blocked, refused, unblocked }).toStrictEqual({
      before: "Reads only, and they run on their ownManage in Settings",
      picked: ["c-shared"],
      blocked: "Blocked for your companyManage in Settings",
      refused: "Blocked for your companyManage in Settings",
      unblocked: "Reads only, and they run on their ownManage in Settings",
    });
  });

  it("says under each shared connection how many reads opening it gives, as they stand once one is turned off on it or blocked over all of them", async () => {
    choiceAsks.only = ["create_issue", "list_issues"];
    choiceAsks.apart.set("c-shared", new Map([["list_issues", "read"]]));
    choiceAsks.apart.set("c-second", new Map([["list_issues", "read"]]));
    await shown(`/connectors/connector:${linear.id}?tab=settings`, [
      sharedLinear,
      { ...sharedLinear, id: "c-second", accountName: "second@example.com" },
    ]);
    const before = readsGiven();
    await pick("Connection shown", "Block tools");
    await press(control("Allow List issues"));
    const blocked = readsGiven();
    await press(control("Allow List issues"));
    const unblocked = readsGiven();
    // Core holds it off on one of them now, as a press there leaves it.
    choiceAsks.apart.set("c-second", new Map());
    await pick("Connection shown", "second@example.com");
    await press(control("Allow Create issue"));

    expect({ before, blocked, unblocked, off: readsGiven() }).toStrictEqual({
      before: 2,
      blocked: 0,
      unblocked: 2,
      off: 1,
    });
  });

  it("tells an admin a shared connection open to nobody can't be used in chats, once something is allowed, and not once it's open to a team", async () => {
    choiceAsks.choices.set("list_issues", "read");
    await shown(`/connectors/connector:${linear.id}?tab=settings`, [
      sharedLinear,
    ]);
    const nobody = notes();
    const nobodyRow = rows();
    unmounted();
    choiceAsks.choices.set("list_issues", "read");
    choiceAsks.audiences = [
      {
        connectionId: "c-shared",
        audience: { kind: "team", teamId: "t-sales" },
        erasing: false,
        changedBy: "u1",
        changedAt: "2026-11-30T09:00:00.000Z",
      },
    ];
    await shown(`/connectors/connector:${linear.id}?tab=settings`, [
      sharedLinear,
    ]);

    expect({
      nobody: nobody.includes(
        "No one can use this connection in chats yet: it's open to nobody. Choose who may use it below, under Who may use this connection."
      ),
      team: notes().some((each) => each.startsWith("No one can use")),
      // Its row says whose it is, never who may use it.
      rows: [nobodyRow, rows()],
    }).toStrictEqual({
      nobody: true,
      team: false,
      rows: [
        ["acmeYou, Oct 1, 2026 · For the companyDisconnect"],
        ["acmeYou, Oct 1, 2026 · For the companyDisconnect"],
      ],
    });
  });

  it("tells a list still to be read apart from one read with nothing Grasp runs, saying how many it never runs and why, or that it offers none", async () => {
    // Below the count, what to allow first: only its first note is the list's.
    const some = await notesWith({ list: "read", never: 2, none: false });

    expect({
      unread: await notesWith({ list: "unread", never: 3, none: true }),
      empty: await notesWith({ list: "read", never: 0, none: true }),
      one: await notesWith({ list: "read", never: 1, none: true }),
      none: await notesWith({ list: "read", never: 8, none: true }),
      some: some[0],
    }).toStrictEqual({
      unread: ["Its tools show here once Grasp has loaded them."],
      empty: ["Linear offers no tools."],
      one: [`Grasp doesn't use the one tool Linear offers. ${why}`],
      none: [`Grasp uses none of the 8 tools Linear offers. ${why}`],
      some: `Linear offers 2 more tools that Grasp doesn't use. ${why}`,
    });
  });

  it("tells an admin in the block view whether nobody connected it, its lists aren't read yet, it offers no tools or Grasp runs none of them, of the tools it still offers", async () => {
    const neverTools = ["delete_invoice", "send_payment"].map((name) => ({
      name,
      description: null,
      class: "never" as const,
      blocked: false,
    }));
    // A name an admin blocked that its server no longer offers.
    const gone = {
      name: "archive_invoice",
      description: null,
      class: null,
      blocked: true,
    };

    expect({
      unconnected: await blockNotesWith("unconnected", [], []),
      unread: await blockNotesWith("unread", [], [sharedLinear]),
      empty: await blockNotesWith("read", [], [sharedLinear]),
      emptyButGone: await blockNotesWith("read", [gone], [sharedLinear]),
      never: await blockNotesWith("read", neverTools, [sharedLinear]),
      neverAndGone: await blockNotesWith(
        "read",
        [...neverTools, gone],
        [sharedLinear]
      ),
    }).toStrictEqual({
      unconnected: ["Its tools show here once someone connects it."],
      unread: ["Its tools show here once Grasp has loaded them."],
      empty: ["Linear offers no tools."],
      emptyButGone: ["Linear offers no tools."],
      never: [`Grasp uses none of the 2 tools Linear offers. ${why}`],
      neverAndGone: [`Grasp uses none of the 2 tools Linear offers. ${why}`],
    });
  });

  it.each(["the card", "the block view"] as const)(
    "shows a list's tools in %s once Grasp has loaded them, without the page being opened again",
    async (through) => {
      const release = Promise.withResolvers<boolean>();
      choiceAsks.list = "unread";
      toolAsks.lists = "unread";
      toolAsks.listed = [];
      listLoads.held = release.promise;
      listLoads.leaves = "read";
      await unreadShown(through);
      const waiting = { notes: notes(), lines: toolLines() };
      toolAsks.listed = undefined;
      await act(async () => {
        release.resolve(true);
        await release.promise;
      });
      await settled();

      expect({
        waiting,
        loaded: {
          waits: notes().some((each) => each.startsWith("Its tools show")),
          some: toolLines().length > 0,
        },
      }).toStrictEqual({
        waiting: {
          notes: ["Its tools show here once Grasp has loaded them."],
          lines: [],
        },
        loaded: { waits: false, some: true },
      });
    }
  );

  it.each(["the card", "the block view"] as const)(
    "says in %s that Grasp couldn't load a list and what to do, tries again when asked, says when that changed nothing, and shows the tools once it worked",
    async (through) => {
      choiceAsks.list = "unread";
      toolAsks.lists = "unread";
      toolAsks.listed = [];
      listLoads.leaves = "failed";
      await unreadShown(through);
      const failed = { notes: notes(), toast: toastTitle() };
      const loadsBefore = listLoads.asked.length;
      await press(button("Try again"));
      const again = {
        notes: notes(),
        toast: toastTitle(),
        tries: listLoads.asked.length - loadsBefore,
      };
      listLoads.leaves = "read";
      toolAsks.listed = undefined;
      await press(button("Try again"));

      const said = [
        "Grasp hasn't been able to load the tools from Linear yet. Check that Linear is working, then try again.Try again",
      ];
      expect({
        failed,
        again,
        worked: {
          says: notes().some((each) => each.startsWith("Grasp hasn't")),
          some: toolLines().length > 0,
        },
      }).toStrictEqual({
        failed: { notes: said, toast: undefined },
        again: {
          notes: said,
          toast:
            "Grasp still couldn't load the tools from Linear. It asks Linear for them once every few minutes at most, so try again later.",
          tries: 1,
        },
        worked: { says: false, some: true },
      });
    }
  );

  it("waits for a list still loading when the page is left and opened again, rather than say it couldn't be loaded", async () => {
    const release = Promise.withResolvers<boolean>();
    choiceAsks.list = "unread";
    toolAsks.lists = "unread";
    listLoads.held = release.promise;
    listLoads.leaves = "read";
    await unreadShown("the card");
    await goTo?.("/connectors");
    // Tried, as connect marks it from the start of its read.
    choiceAsks.list = "failed";
    toolAsks.lists = "failed";
    await goTo?.(`/connectors/connector:${linear.id}?tab=settings`);
    const back = notes();
    await act(async () => {
      release.resolve(true);
      await release.promise;
    });
    await settled();

    expect({
      back,
      loads: listLoads.asked,
      waits: notes().some((each) => each.startsWith("Its tools show")),
      some: toolLines().length > 0,
    }).toStrictEqual({
      back: ["Its tools show here once Grasp has loaded them."],
      loads: ["c-shared"],
      waits: false,
      some: true,
    });
  });

  it("loads a list for the block view once by itself, however often it is picked, and keeps the tools that came", async () => {
    choiceAsks.list = "unread";
    toolAsks.lists = "unread";
    listLoads.leaves = "read";
    await unreadShown("the block view");
    const lines = toolLines();
    const loads = listLoads.asked.length;
    // A load again would come to nothing.
    listLoads.leaves = "failed";
    await pick("Connection shown", "Allowed tools");
    await pick("Connection shown", "Block tools");

    expect({
      some: lines.length > 0,
      again: listLoads.asked.length - loads,
      lines: toolLines(),
      notes: notes(),
    }).toStrictEqual({ some: true, again: 0, lines, notes: [] });
  });

  it("loads a list for the block view once while the connection's own load is on its way, which reads it", async () => {
    const release = Promise.withResolvers<boolean>();
    choiceAsks.list = "unread";
    toolAsks.lists = "unread";
    listLoads.held = release.promise;
    listLoads.leaves = "read";
    await unreadShown("the card");
    await pick("Connection shown", "Block tools");
    await act(async () => {
      release.resolve(true);
      await release.promise;
    });
    await settled();

    expect({
      loads: listLoads.asked,
      notes: notes(),
      some: toolLines().length > 0,
    }).toStrictEqual({
      loads: ["c-shared", linear.id],
      notes: [],
      some: true,
    });
  });

  it("keeps the block view's tools once they came, when the connection's list is read on another try and a load again would fail", async () => {
    choiceAsks.list = "unread";
    toolAsks.lists = "unread";
    // The connection's first load fails and the block view's reads a list;
    // then the connection's works, and the block view's would fail.
    listLoads.leaves = (of, nth) =>
      (of === linear.id) === nth > 1 ? "failed" : "read";
    await unreadShown("the block view");
    toolAsks.listed = [];
    await pick("Connection shown", "Allowed tools");
    await press(button("Try again"));
    await pick("Connection shown", "Block tools");

    expect({
      blockLoads: listLoads.asked.filter((each) => each === linear.id).length,
      notes: notes(),
      some: toolLines().length > 0,
    }).toStrictEqual({ blockLoads: 1, notes: [], some: true });
  });

  it("says Grasp couldn't load a list when core refuses the load, and reads it as it stands when the page is opened again", async () => {
    choiceAsks.list = "unread";
    listLoads.leaves = () => {
      throw new Error("Grasp can't load this right now.");
    };
    await unreadShown("the card");
    const refused = notes();
    await goTo?.("/connectors");
    listLoads.leaves = undefined;
    choiceAsks.list = "read";
    await goTo?.(`/connectors/connector:${linear.id}?tab=settings`);

    expect({
      refused,
      again: notes().some(
        (each) =>
          each.startsWith("Its tools show") || each.startsWith("Grasp hasn't")
      ),
      some: toolLines().length > 0,
    }).toStrictEqual({
      refused: [
        "Grasp hasn't been able to load the tools from Linear yet. Check that Linear is working, then try again.Try again",
      ],
      again: false,
      some: true,
    });
  });

  it("shows the block view's tools once a connection's list was loaded on another try, though loading it for the view had failed", async () => {
    choiceAsks.list = "unread";
    toolAsks.lists = "unread";
    toolAsks.listed = [];
    listLoads.leaves = "failed";
    await unreadShown("the block view");
    const failed = notes().some((each) => each.startsWith("Grasp hasn't"));
    await pick("Connection shown", "Allowed tools");
    listLoads.leaves = "read";
    toolAsks.listed = undefined;
    await press(button("Try again"));
    await pick("Connection shown", "Block tools");

    expect({
      failed,
      notes: notes(),
      some: toolLines().length > 0,
    }).toStrictEqual({ failed: true, notes: [], some: true });
  });

  it("says in the overview that there is nothing to allow yet while the only connection's list isn't loaded, or holds nothing Grasp runs, as its Settings do", async () => {
    expect({
      unread: await factWith({ list: "unread", never: 0, none: true }),
      failed: await factWith({ list: "failed", never: 0, none: true }),
      empty: await factWith({ list: "read", never: 0, none: true }),
      never: await factWith({ list: "read", never: 3, none: true }),
      some: await factWith({ list: "read", never: 3, none: false }),
    }).toStrictEqual({
      unread: "Tools not loaded yetManage in Settings",
      failed: "Tools not loaded yetManage in Settings",
      empty: "No tools Grasp can useManage in Settings",
      never: "No tools Grasp can useManage in Settings",
      some: "Off · nothing is allowed yetManage in Settings",
    });
  });

  it("tells a member outside a shared connection's audience whose it is, and nothing of who may use it", async () => {
    choiceAsks.audiences = [
      {
        connectionId: "c-shared",
        audience: { kind: "team", teamId: "t-sales" },
        erasing: false,
        changedBy: "u2",
        changedAt: "2026-11-30T09:00:00.000Z",
      },
    ];
    await shown(
      `/connectors/connector:${linear.id}?tab=settings`,
      [{ ...sharedLinear, connectedBy: "u2", connectedByName: "Ben" }],
      person({ role: "user" })
    );

    expect({
      rows: rows(),
      namesTeam: document.body.textContent.includes("Sales"),
      asked: coreAsks.sent
        .map(({ asked }) => asked)
        .filter((asked) => asked === "connections.audiences"),
    }).toStrictEqual({
      rows: ["acmeBen, Oct 1, 2026 · For the company"],
      namesTeam: false,
      asked: [],
    });
  });

  it("gives an admin a block view set apart in the card's head, a switch on for each tool it allows and off for each it blocks over every connection, read again from core", async () => {
    await shown(`/connectors/connector:${linear.id}?tab=settings`, [
      sharedLinear,
    ]);
    const picker = await optionsOf("Connection shown");
    await pick("Connection shown", "Block tools");
    const before = { switches: switches(), lines: toolLines() };
    await press(control("Allow Create issue"));

    expect({
      picker,
      before,
      blocks: toolAsks.blocks,
      after: { switches: switches(), lines: toolLines() },
    }).toStrictEqual({
      picker: [
        "Allowed tools",
        "Block toolsFor every connection, a person's own too",
      ],
      before: {
        switches: {
          "Allow Create issue": "on",
          "Allow List issues": "on",
          "Allow Delete team": "off",
        },
        lines: ["List issues (on)", "Create issue (on)", "Delete team (off)"],
      },
      blocks: [{ connector: linear.id, tool: "create_issue", blocked: true }],
      after: {
        switches: {
          "Allow Create issue": "off",
          "Allow List issues": "on",
          "Allow Delete team": "off",
        },
        lines: ["List issues (on)", "Create issue (off)", "Delete team (off)"],
      },
    });
  });

  it("blocks every tool a rule turns off in one change, and lets them through again", async () => {
    await shown(`/connectors/connector:${linear.id}?tab=settings`, []);
    await setRule("Read only");
    const reads = { rule: ruleNow(), switches: switches() };
    await setRule("Read & ask");

    expect({
      reads,
      again: { rule: ruleNow(), switches: switches() },
      blocks: toolAsks.blocks.map(({ tool, blocked }) => ({ tool, blocked })),
      calls: toolAsks.calls,
    }).toStrictEqual({
      reads: {
        rule: "Read only",
        switches: {
          "Allow Create issue": "off",
          "Allow List issues": "on",
          "Allow Delete team": "off",
        },
      },
      again: {
        rule: "Read & ask",
        switches: {
          "Allow Create issue": "on",
          "Allow List issues": "on",
          "Allow Delete team": "on",
        },
      },
      blocks: [
        { tool: "create_issue", blocked: true },
        { tool: "create_issue", blocked: false },
        { tool: "delete_team", blocked: false },
      ],
      // One for each press.
      calls: 2,
    });
  });

  it("keeps an admin with no connection on the block view while its tools are read again after a switch", async () => {
    await shown(`/connectors/connector:${linear.id}?tab=settings`, []);
    await press(control("Allow List issues"));

    expect(switches()).toStrictEqual({
      "Allow Create issue": "on",
      "Allow List issues": "off",
      "Allow Delete team": "off",
    });
  });

  it("turns a block's switch at once, keeps it while core saves and the tools are read again, and lets it be pressed again meanwhile", async () => {
    await shown(`/connectors/connector:${linear.id}?tab=settings`, []);
    const block = Promise.withResolvers<null>();
    const read = Promise.withResolvers<null>();
    toolAsks.blocking = block.promise;
    toolAsks.held = read.promise;
    await press(control("Allow List issues"));
    const saving = switches();
    await act(async () => {
      block.resolve(null);
      await block.promise;
    });
    await settled();
    const reading = switches();
    await act(async () => {
      read.resolve(null);
      await read.promise;
    });
    await settled();
    const afterRead = switches();
    await press(control("Allow List issues"));

    const blocked = {
      "Allow Create issue": "on",
      "Allow List issues": "off",
      "Allow Delete team": "off",
    };
    expect({
      saving,
      reading,
      read: afterRead,
      again: switches(),
    }).toStrictEqual({
      saving: blocked,
      reading: blocked,
      read: blocked,
      again: {
        "Allow Create issue": "on",
        "Allow List issues": "on",
        "Allow Delete team": "off",
      },
    });
  });

  it("turns a block core refuses back, and blocks on the next press", async () => {
    await shown(`/connectors/connector:${linear.id}?tab=settings`, []);
    toolAsks.refusal = new Error("This tool can't be blocked right now.");
    const read = Promise.withResolvers<null>();
    toolAsks.held = read.promise;
    await press(control("Allow List issues"));
    const refused = switches();
    await act(async () => {
      read.resolve(null);
      await read.promise;
    });
    await settled();
    const refusedRead = switches();
    toolAsks.refusal = undefined;
    await press(control("Allow List issues"));

    const blocked = {
      "Allow Create issue": "on",
      "Allow List issues": "off",
      "Allow Delete team": "off",
    };
    expect({ refused, refusedRead, again: switches() }).toStrictEqual({
      // Turned back as soon as core refused it.
      refused: {
        "Allow Create issue": "on",
        "Allow List issues": "on",
        "Allow Delete team": "off",
      },
      refusedRead: {
        "Allow Create issue": "on",
        "Allow List issues": "on",
        "Allow Delete team": "off",
      },
      again: blocked,
    });
  });

  it("turns a block that never reached core back, every switch free to press, and blocks once core is back", async () => {
    await shown(`/connectors/connector:${linear.id}?tab=settings`, []);
    toolAsks.unreachable = true;
    await press(control("Allow List issues"));
    const unsent = { switches: switches(), blocks: [...toolAsks.blocks] };
    toolAsks.unreachable = false;
    await press(control("Allow List issues"));

    expect({ unsent, again: switches() }).toStrictEqual({
      unsent: {
        switches: {
          "Allow Create issue": "on",
          "Allow List issues": "on",
          "Allow Delete team": "off",
        },
        blocks: [],
      },
      again: {
        "Allow Create issue": "on",
        "Allow List issues": "off",
        "Allow Delete team": "off",
      },
    });
  });

  it("gives anyone but an admin no block view, and never asks core for its tools", async () => {
    await shown(
      `/connectors/connector:${linear.id}?tab=settings`,
      [ownLinear],
      person({ role: "user" })
    );

    expect({
      picker: control("Connection shown"),
      reads: toolAsks.reads,
    }).toStrictEqual({ picker: null, reads: 0 });
  });

  it("shows an app's overview without its settings, which Settings opens on their own, with the way back to the overview", async () => {
    await shown("/connectors/connector:hubspot?connection=c-new", [made]);
    const overview = { ...view(), toast: toastTitle() };
    await press(link("Settings"));
    const settings = view();
    await press(link("Back to HubSpot"));
    const back = view();

    expect({ overview, settings, back }).toStrictEqual({
      overview: {
        headings: ["HubSpot"],
        under: "Built-in·Other",
        accounts: 0,
        tools: false,
        hero: true,
        toast: "HubSpot is connected",
      },
      settings: {
        headings: ["HubSpot"],
        under: "Settings",
        accounts: 1,
        tools: true,
        hero: false,
      },
      back: {
        headings: ["HubSpot"],
        under: "Built-in·Other",
        accounts: 0,
        tools: false,
        hero: true,
      },
    });
  });

  it("says where a connector made from a URL signs people in, as they connect it", async () => {
    const connections: ListedConnection[] = [];
    await shown(`/connectors/connector:${linear.id}`, connections);
    await press(button("Connect"));
    await visibility("hidden");
    connections.push(sharedLinear);
    await visibility("visible");

    expect(
      document
        .querySelector('[role="dialog"]')
        ?.textContent.includes("You sign in at mcp.linear.app.")
    ).toBeTruthy();
  });

  it("says among a connector's facts how Grasp may use it, how this person is connected to it and what the Brain keeps of it, and three questions to ask of it", async () => {
    brainKept.sources = [
      {
        connectionId: "c-support@example.com",
        name: "Microsoft 365",
        account: "support@example.com",
        records: 1240,
        lastReadAt: "2026-04-02T09:00:00.000Z",
      },
      // Another connection's: not this app's.
      {
        connectionId: "c-other",
        name: "HubSpot",
        account: null,
        records: 7,
        lastReadAt: "2026-04-03T09:00:00.000Z",
      },
    ];
    await shown("/connectors/native:microsoft", [
      mailbox("support@example.com", "active"),
    ]);
    const facts = factsShown();
    const questions = [
      ...document.querySelectorAll(
        '[aria-label="Ask Grasp with Microsoft 365"] li'
      ),
    ].map((each) => wordsOf(each));

    const head = document.querySelector("header p")?.textContent;
    unmounted();
    // Its reads allowed on the connection, then a member, who isn't shown
    // the choices of the company's connection.
    choiceAsks.choices.set("list_issues", "read");
    await shown("/connectors/native:microsoft", [
      mailbox("support@example.com", "active"),
    ]);
    const reads = permissionsFact();
    unmounted();
    await shown(
      "/connectors/native:microsoft",
      [mailbox("support@example.com", "active")],
      person({ role: "user" })
    );

    expect({
      head,
      facts,
      reads,
      member: permissionsFact(),
      questions: questions.map((each) => each.slice(0, 40)),
    }).toStrictEqual({
      head: "Built-in·Other",
      // As the connection's Settings stand: nothing allowed yet.
      facts: {
        Permissions: "Off · nothing is allowed yetManage in Settings",
        Access: "Company-wide, connected by an admin",
        "Brain sync": "1,240 records · Apr 2",
      },
      reads: "Reads only, and they run on their ownManage in Settings",
      member: "Chosen for each connectionManage in Settings",
      questions: [
        "Microsoft 365Go through my Outlook inbox",
        "Microsoft 365Find the latest documents o",
        "Microsoft 365Brief me on my next meeting",
      ],
    });
  });

  it("names a connector made from a URL a custom one and a vendor's MCP server Grasp builds in a built-in, and says who a person's connections to it are for", async () => {
    await shown("/connectors/connector:canva", [], person(), async () => {
      await Promise.resolve();
      return { entries: [canva, linear] };
    });
    const builtIn = document.querySelector("header p")?.textContent;
    unmounted();
    await shown("/connectors/connector:canva", [], person(), async () => {
      await Promise.resolve();
      return { entries: [{ ...canva, region: "US" }] };
    });
    const ofRegion = document.querySelector("header p")?.textContent;
    unmounted();
    const none = await linearSeen([]);
    const own = await linearSeen([ownLinear]);
    const someoneElses = await linearSeen([
      linearConnection({ ownerUserId: "u2" }),
    ]);
    const ownAndShared = await linearSeen([ownLinear, sharedLinear]);

    expect({
      builtIn,
      ofRegion,
      none,
      own,
      someoneElses,
      ownAndShared,
    }).toStrictEqual({
      builtIn: "Built-in·Design and media",
      ofRegion: "Built-in·Design and media·US accounts only",
      none: {
        head: "Custom MCP server·Other",
        access: "Personal or company-wide",
      },
      own: {
        head: "Custom MCP server·Other",
        access: "Personal, connected by you",
      },
      someoneElses: {
        head: "Custom MCP server·Other",
        access: "Personal or company-wide",
      },
      ownAndShared: {
        head: "Custom MCP server·Other",
        access: "Personal and company-wide",
      },
    });
  });

  it("lets an admin turn what Grasp asks both suites for on or off on either's page", async () => {
    permissionAsks.given.set("read-company", { who: "everyone" });
    await shown(
      "/connectors/native:microsoft?tab=settings",
      [],
      person(),
      suites
    );
    const onMicrosoft = permissions();
    await press(permission("Read shared mail, calendars and files"));
    await press(permission("Send mail and messages to others"));
    const { sets } = permissionAsks;
    await goTo?.("/connectors/native:google?tab=settings");
    const onGoogle = permissions();
    permissionAsks.refusal = new Error("Could not change it.");
    await press(permission("Read Teams chats and meetings"));

    expect({ onMicrosoft, sets, onGoogle }).toStrictEqual({
      onMicrosoft: {
        line: "A change here counts for Google Workspace too.",
        on: [
          "Read own mail, calendar and files",
          "Read shared mail, calendars and files",
          "Change own mail, calendar and files",
        ],
      },
      sets: [
        ["read-company", { who: "nobody" }],
        ["reach-others", { who: "everyone" }],
      ],
      onGoogle: {
        line: "A change here counts for Microsoft 365 too.",
        on: [
          "Read own mail, calendar and files",
          "Change own mail, calendar and files",
          "Send mail and messages to others",
        ],
      },
    });
    // Refused: back as it was, with why.
    expect({
      on: permissions(),
      why: document.body.textContent.includes("Could not change it."),
    }).toStrictEqual({ on: onGoogle, why: true });
  });

  it("names the other suite only where the company is offered it", async () => {
    await shown(
      "/connectors/native:microsoft?tab=settings",
      [],
      person(),
      async () =>
        await Promise.resolve({
          entries: [microsoft, { ...google, offered: false }],
        })
    );

    expect({
      on: permissions()?.on,
      line: document.body.textContent.includes("A change here counts for"),
    }).toStrictEqual({
      on: [
        "Read own mail, calendar and files",
        "Change own mail, calendar and files",
      ],
      line: false,
    });
  });

  it("shows and sends someone who isn't an admin nothing of what Grasp asks the suites for", async () => {
    await shown(
      "/connectors/native:microsoft?tab=settings",
      [mailbox("ada@example.com", "active")],
      person({ role: "builder" })
    );

    expect({
      shown: permissions(),
      asked: coreAsks.sent.some(
        ({ asked }) => asked === "connections.toolClasses"
      ),
    }).toStrictEqual({ shown: undefined, asked: false });
  });
});

/** The card that says where Grasp's app is installed, if the page shows one. */
const installs = (): Element | undefined =>
  [...document.querySelectorAll("section")].find((each) =>
    each.textContent.startsWith("Where Grasp's app is installed")
  );

/** Ada's own connection to Canva, a built-in, as the page lists it. */
const ownCanva: ListedConnection = {
  ...ownLinear,
  id: "c-canva",
  provider: canva.id,
  name: "Canva",
};

/** Canva's settings, with `connections` listed, as `identity` sees them. */
const canvaSettings = async (
  connections: ListedConnection[],
  identity: Identity = person()
) =>
  await shown(
    "/connectors/connector:canva?tab=settings",
    connections,
    identity,
    async () => await Promise.resolve({ entries: [canva] })
  );

describe("where Grasp's app is installed, on an app's settings", () => {
  afterEach(() => {
    unmounted();
    vi.restoreAllMocks();
  });

  it("lists each account by its name as text, its kind, its reach and a suspension, and how many more the vendor counts", async () => {
    installAsks.answers = [
      {
        read: true,
        accounts: [
          {
            name: "acme",
            kind: "organization",
            reach: "all",
            suspended: false,
          },
          {
            name: "<b>ada</b>",
            kind: "personal",
            reach: "selected",
            suspended: false,
          },
          { name: "frozen", suspended: true },
        ],
        more: 2,
      },
    ];
    await canvaSettings([ownCanva]);
    const shownCard = installs();
    expect({
      reads: installAsks.reads,
      rows: [...(shownCard?.querySelectorAll("li") ?? [])]
        .map(wordsOf)
        // The hairlines between the rows are items of the list too.
        .filter((words) => words !== ""),
      markup: shownCard?.querySelector("b") ?? null,
      more: shownCard?.textContent.includes(
        "Canva lists 2 more accounts that aren't shown here."
      ),
    }).toStrictEqual({
      reads: ["c-canva"],
      rows: [
        "acmeGrasp's app reaches everything in it.Organization",
        "<b>ada</b>Grasp's app reaches only what was selected in it.Personal account",
        "frozenSuspended at Canva. Grasp's app reaches nothing in it until it is unsuspended there.Suspended",
      ],
      markup: null,
      more: true,
    });
  });

  it("lists an account the vendor names twice twice, and only how many more there are where none it listed can be shown", async () => {
    const acme = {
      name: "acme",
      kind: "organization",
      reach: "all",
      suspended: false,
    } as const;
    installAsks.answers = [
      {
        read: true,
        accounts: [acme, acme, { ...acme, reach: "selected" }],
        more: 0,
      },
    ];
    const errors = vi.spyOn(console, "error");
    await canvaSettings([ownCanva]);
    const listed = [...(installs()?.querySelectorAll("li") ?? [])]
      .map(wordsOf)
      .filter((words) => words !== "");
    unmounted();
    installAsks.answers = [{ read: true, accounts: [], more: 3 }];
    await canvaSettings([ownCanva]);
    const shownCard = installs();
    expect({
      listed,
      keyWarnings: errors.mock.calls.filter(([message]) =>
        String(message).includes("same key")
      ).length,
      onlyMore: {
        list: shownCard?.querySelector("ul") ?? null,
        empty: shownCard?.textContent.includes(
          "Grasp's app isn't installed on any account"
        ),
        more: shownCard?.textContent.includes(
          "Canva lists 3 more accounts that aren't shown here."
        ),
      },
    }).toStrictEqual({
      listed: [
        "acmeGrasp's app reaches everything in it.Organization",
        "acmeGrasp's app reaches everything in it.Organization",
        "acmeGrasp's app reaches only what was selected in it.Organization",
      ],
      keyWarnings: 0,
      onlyMore: { list: null, empty: false, more: true },
    });
  });

  it("says when none is installed or the vendor couldn't be read, reads again on Try again, and shows nothing where core says nothing or refuses", async () => {
    installAsks.answers = [{ read: true, accounts: [], more: 0 }];
    await canvaSettings([ownCanva]);
    const none = installs()?.textContent.includes(
      "Grasp's app isn't installed on any account at Canva that this connection reaches."
    );
    unmounted();
    installAsks.answers = [
      { read: false },
      { read: true, accounts: [], more: 0 },
    ];
    await canvaSettings([ownCanva]);
    const unread = installs()?.textContent.includes(
      "Canva couldn't tell Grasp where its app is installed right now."
    );
    await press(button("Try again"));
    const readAgain = installs()?.textContent.includes(
      "Grasp's app isn't installed on any account"
    );
    unmounted();
    installAsks.answers = [null];
    await canvaSettings([ownCanva]);
    const nothing = installs();
    unmounted();
    installAsks.answers = [new Error("Refused")];
    await canvaSettings([ownCanva]);
    expect({
      none,
      unread,
      readAgain,
      nothing,
      refused: installs(),
    }).toStrictEqual({
      none: true,
      unread: true,
      readAgain: true,
      nothing: undefined,
      refused: undefined,
    });
  });

  it("asks only for connections the person manages, and sends them to the install page to come back to these settings", async () => {
    const assign = vi
      .spyOn(window.location, "assign")
      .mockImplementation(() => {
        // The browser would leave for the vendor's page.
      });
    installAsks.answers = [{ read: true, accounts: [], more: 0 }];
    const sharedCanva: ListedConnection = {
      ...ownCanva,
      id: "c-canva-shared",
      scope: "shared",
      ownerUserId: null,
    };
    // A member: their own, never the company's.
    await canvaSettings([ownCanva, sharedCanva], person({ role: "user" }));
    const asMember = [...installAsks.reads];
    await press(button("Change where it's installed"));
    expect({
      asMember,
      starts: installAsks.starts,
      went: assign.mock.calls,
    }).toStrictEqual({
      asMember: ["c-canva"],
      starts: [
        {
          connectionId: "c-canva",
          returnTo: "/connectors/connector:canva?tab=settings",
        },
      ],
      went: [["https://vendor.test/apps/grasp/installations/new?state=s"]],
    });
  });
});
