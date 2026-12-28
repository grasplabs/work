import { isAppNamed, plainName } from "@grasp-os/shared/app-names";
import type {
  CatalogGroup,
  CatalogRegion,
} from "@grasp-os/shared/connect-names";
import type { ListedConnection } from "@grasp-os/shared/connections";
import { catalogSourceSchema } from "@grasp-os/shared/connector-catalog";
import type {
  CatalogAuth,
  CatalogHost,
  CatalogLogin,
  CatalogSource,
  OfferedCatalog,
} from "@grasp-os/shared/connector-catalog";
import { urlConnectorIdSchema } from "@grasp-os/shared/connectors";
import type {
  ConnectionWorkflow,
  ConnectionWorkflows,
} from "@grasp-os/shared/workflows";

import { matchedDescriptionOf } from "./descriptions.ts";
import { logoOf } from "./saved-logos.ts";

// Integrations, as the prototype lists them (`routes/integrations`): every
// app Grasp can work in, one per catalog entry, each with the connections
// made to it. A connection whose entry the catalog no longer lists to this
// person (no longer offered) is still one, under
// its provider's ID, so nothing connected goes missing from the page.

type Entry = OfferedCatalog["entries"][number];

/** One app Grasp can work in, and what is connected to it. */
export interface Integration {
  /** The built-in that takes new connections to this server. */
  supersededBy?: string;
  /** `source:id`, as the address names it. */
  key: string;
  source: CatalogSource;
  /** A native provider (`microsoft`), or a connector's ID. */
  id: string;
  name: string;
  /** The connector's searchable tags, in the catalog wire format. */
  categories: string[];
  /** Which of Grasp's kinds of app it is; `Other` where the catalog doesn't list it. */
  group: CatalogGroup;
  /** Whose sign-in app connecting it takes; unknown where the catalog doesn't list it. */
  auth: CatalogAuth | undefined;
  /** The host of its sign-in page, as the catalog sends it (`CatalogEntry.signInHost`). */
  signInHost?: string;
  /** Its logo's address (`logoOf`), or `null`: the product's own mark or its first letter stands in. */
  logo: string | null;
  /** How many tools it has; unknown where the catalog doesn't list it, or doesn't count them (a connector's). */
  toolCount: number | undefined;
  /** Whether people are offered it; an entry the catalog doesn't list counts as not. */
  offered: boolean;
  /** Set on a native suite's entry, as the catalog marks it (`CatalogEntry.suite`). */
  suite?: true;
  /**
   * The products a connector of the release reaches, by their own names
   * (`CatalogEntry.products`): Outlook, OneDrive and SharePoint for
   * Microsoft 365. A search for one finds its suite.
   */
  products?: string[];
  /** The one region of its vendor whose accounts it takes (`CatalogEntry.region`). */
  region?: CatalogRegion;
  /**
   * For a server inside the company's own network, the one address it is
   * reached at through the company network: only admins connect it, shared.
   */
  companyNetwork?: string;
  /**
   * For a built-in that signs in with the client the company registered
   * at its vendor (`CatalogEntry.companyClient`): "needed" while it has
   * none, when only an admin connects it, entering that client; "entered"
   * once it has one, which an admin can enter again in its place.
   */
  companyClient?: "needed" | "entered";
  /**
   * For a native app that signs in with a login, its fields by name and
   * the one that names the account (`CatalogEntry.login`).
   */
  login?: CatalogLogin;
  /**
   * For a native app whose connector declares host templates, each of
   * them (`CatalogEntry.hosts`), given a host as it is connected.
   */
  hosts?: CatalogHost[];
  /**
   * Set where only admins connect it, shared (`CatalogEntry.sharedOnly`):
   * a native app that signs in with a login, or at a whole host.
   */
  sharedOnly?: true;
  /** Whether the catalog lists it to this person. */
  listed: boolean;
  /** Its connections this person can see, newest first. */
  connections: ListedConnection[];
}

/** Where an integration stands, for the person looking at it. */
type IntegrationState =
  | "needs_reauth"
  | "shared"
  | "personal"
  | "not_connected";

/** An integration's key in the address: `native:microsoft`. */
export const integrationKey = (source: CatalogSource, id: string): string =>
  `${source}:${id}`;

/** The integration a key in the address names, or none for one that names nothing. */
export const parseIntegrationKey = (
  key: string
): { source: CatalogSource; id: string } | undefined => {
  const [source, id, ...rest] = key.split(":");
  const parsed = catalogSourceSchema.safeParse(source);
  if (!parsed.success || id === undefined || id === "" || rest.length > 0) {
    return undefined;
  }
  return { source: parsed.data, id };
};

/**
 * The products behind Grasp's own connectors that the catalog doesn't
 * list, because an admin connects them while setting up (the directory,
 * HR and documents): product names, so not translated.
 */
const unlistedNames: Readonly<Record<string, string>> = {
  "microsoft-directory": "Microsoft Entra ID",
  "google-directory": "Google Directory",
  "hibob-hr": "HiBob",
  "microsoft-documents": "SharePoint and OneDrive",
  "google-documents": "Google Drive",
};

const byNewest = (one: ListedConnection, other: ListedConnection): number =>
  other.createdAt.localeCompare(one.createdAt);

/**
 * Every integration: the catalog's entries in its order (native first),
 * then any connection's provider it doesn't list. Disconnected connections
 * are left out: they reach nothing.
 */
export const integrationsOf = (
  entries: readonly Entry[],
  connections: readonly ListedConnection[],
  detailKey?: string
): Integration[] => {
  const live = connections.filter(
    (connection) => connection.status !== "disconnected"
  );
  const of = (source: CatalogSource, id: string): ListedConnection[] =>
    live
      .filter(
        (connection) =>
          connection.source === source && connection.provider === id
      )
      .toSorted(byNewest);
  const listed: Integration[] = entries.map((entry) => ({
    key: integrationKey(entry.source, entry.id),
    source: entry.source,
    id: entry.id,
    name: entry.name,
    categories: entry.categories,
    group: entry.group,
    auth: entry.auth,
    ...(entry.signInHost === undefined ? {} : { signInHost: entry.signInHost }),
    logo: logoOf(entry.id, entry.logo),
    toolCount: entry.toolCount ?? undefined,
    offered: entry.offered,
    ...(entry.supersededBy !== undefined && {
      supersededBy: entry.supersededBy,
    }),
    ...(entry.suite === true && { suite: true }),
    ...(entry.products === undefined || entry.products.length === 0
      ? {}
      : { products: entry.products }),
    ...(entry.region === undefined ? {} : { region: entry.region }),
    ...(entry.companyNetwork === undefined
      ? {}
      : { companyNetwork: entry.companyNetwork }),
    ...(entry.companyClient === undefined
      ? {}
      : { companyClient: entry.companyClient }),
    ...(entry.login === undefined ? {} : { login: entry.login }),
    ...(entry.hosts === undefined ? {} : { hosts: entry.hosts }),
    ...(entry.sharedOnly === true && { sharedOnly: true }),
    listed: true,
    connections: of(entry.source, entry.id),
  }));
  const keys = new Set(listed.map(({ key }) => key));
  const unlisted = new Map<string, Integration>();
  for (const connection of live) {
    const key = integrationKey(connection.source, connection.provider);
    if (!keys.has(key) && !unlisted.has(key)) {
      unlisted.set(key, {
        key,
        source: connection.source,
        id: connection.provider,
        // The product we know it as, else connect's name for it.
        name:
          (connection.source === "native" &&
          Object.hasOwn(unlistedNames, connection.provider)
            ? unlistedNames[connection.provider]
            : undefined) ?? connection.name,
        categories: [],
        group: "Other",
        auth: undefined,
        logo: logoOf(connection.provider, null),
        toolCount: undefined,
        offered: false,
        listed: false,
        connections: of(connection.source, connection.provider),
      });
    }
  }
  // An admin can still open the old connector directly to remove it,
  // even when none of its accounts are visible to them.
  return [...listed, ...unlisted.values()].filter(
    (each) =>
      each.supersededBy === undefined ||
      each.connections.length > 0 ||
      each.key === detailKey
  );
};

/**
 * Where `integration` stands: needing someone to sign in again wins, then
 * connected for everyone, then for this person alone.
 */
export const stateOf = ({ connections }: Integration): IntegrationState => {
  if (connections.some(({ status }) => status === "needs_reauth")) {
    return "needs_reauth";
  }
  if (connections.some(({ scope }) => scope === "shared")) {
    return "shared";
  }
  return connections.length > 0 ? "personal" : "not_connected";
};

/**
 * Whether anyone may connect it for themselves, where it is offered: a
 * native suite or an app that takes a key, or a connector made from a URL,
 * unless only an admin connects it for everyone (inside the company's
 * network, a login or host app, or waiting for the company's own client).
 * As `canConnect` decides it for a member.
 */
export const connectsPersonally = (integration: Integration): boolean =>
  integration.supersededBy === undefined &&
  integration.companyNetwork === undefined &&
  integration.sharedOnly !== true &&
  integration.companyClient !== "needed" &&
  (integration.source === "native"
    ? integration.suite === true || integration.auth === "key"
    : integration.source === "connector");

/** What the list shows, as in the prototype: everything, what is connected, or one kind of app. */
type IntegrationFilter =
  | { show: "all" }
  | { show: "connected" }
  | { show: "group"; group: CatalogGroup };

/** Whether `integration` is one `filter` keeps. */
export const keeps = (
  filter: IntegrationFilter,
  integration: Integration
): boolean => {
  if (filter.show === "group") {
    return integration.group === filter.group;
  }
  return filter.show === "all" || stateOf(integration) !== "not_connected";
};

/**
 * The connectors most companies look for first, in the order they are shown
 * before the rest of the alphabet, by the ids the catalog gives them: a list
 * that opens on names few know says little about what is in it.
 */
const knownFirst = [
  "microsoft",
  "google",
  "notion",
  "github",
  "linear",
  "calendly",
  "canva",
  "pipedrive",
  "clickup",
  "miro",
  "gitlab",
  "mixpanel",
  "klaviyo",
  "personio",
  "ashby",
  "apollo",
  "attio",
  "close",
  "pandadoc",
  "todoist",
  "basecamp",
  "harvest",
  "sentry",
  "pagerduty",
  "lemlist",
  "monday-com",
  "zoho-crm",
  "toggl-track",
  "moneybird",
  "lucid",
  "docsend",
  "expensify",
  "contentful",
] as const;
const knownAt = new Map<string, number>(knownFirst.map((id, at) => [id, at]));
const rankOf = ({ id }: Integration): number =>
  knownAt.get(id) ?? knownFirst.length;

/**
 * The integrations a search finds, as the prototype's `findApps`: by name
 * first, the one named exactly so (`isAppNamed`) before one that starts
 * with what was typed, and that before one that only holds it,
 * then by what they are for. Nothing typed: the well-known apps first, then
 * the rest in the catalog's order.
 */
export const find = (
  integrations: readonly Integration[],
  search?: string
): Integration[] => {
  const needle = (search ?? "").trim().toLocaleLowerCase();
  if (needle === "") {
    return integrations.toSorted((one, other) => rankOf(one) - rankOf(other));
  }
  // A product a suite reaches counts as its name: "Outlook" finds Microsoft 365.
  const byName = integrations.filter(({ name, id, products = [] }) =>
    [name, id, ...products].some((each) =>
      each.toLocaleLowerCase().includes(needle)
    )
  );
  const named = new Set(byName);
  const byUse = integrations.filter(
    (integration) =>
      !named.has(integration) &&
      [...integration.categories, matchedDescriptionOf(integration)].some(
        (text) => text.toLocaleLowerCase().includes(needle)
      )
  );
  // The app named exactly so, by its name or a product, comes first.
  const exact = (integration: Integration): number =>
    Number(isAppNamed(integration, needle));
  const starts = (integration: Integration): number =>
    Number(integration.name.toLocaleLowerCase().startsWith(needle));
  return [
    ...byName.toSorted(
      (one, other) => exact(other) - exact(one) || starts(other) - starts(one)
    ),
    ...byUse,
  ];
};

/** A connection's name: its app's, with its account's where the provider names one. */
export const connectionLabel = (
  connection: Pick<ListedConnection, "accountName">,
  integration: Pick<Integration, "name">
): string =>
  connection.accountName === null
    ? integration.name
    : `${integration.name} (${connection.accountName})`;

/**
 * Every live connection's name, by ID, as the Connectors page shows it:
 * a catalog entry's (`connectionLabel`). A connector known by nothing but
 * its ID is left unnamed.
 */
export const connectionNames = (
  entries: readonly Entry[],
  connections: readonly ListedConnection[]
): Map<string, string> =>
  new Map(
    integrationsOf(entries, connections).flatMap((integration) =>
      integration.connections.flatMap((connection): [string, string][] =>
        // A connector known by nothing but its ID (connect's name falls
        // back to it) is left unnamed: never shown by its ID.
        urlConnectorIdSchema.safeParse(integration.name).success
          ? []
          : [[connection.id, connectionLabel(connection, integration)]]
      )
    )
  );

/**
 * The catalog's apps that the company could connect and has no connection
 * to: offered to it, and not carrying the name of an app it is connected
 * to under another entry, as the prototype's `beyond` does.
 */
export const beyond = (integrations: readonly Integration[]): Integration[] => {
  const own = new Set(
    integrations
      .filter((integration) => stateOf(integration) !== "not_connected")
      .map(({ name }) => plainName(name))
  );
  return integrations.filter(
    (integration) =>
      integration.offered &&
      stateOf(integration) === "not_connected" &&
      !own.has(plainName(integration.name))
  );
};

/** Shortest names a name may hold to count as the app being meant (the prototype's `nearestApps`). */
const shortestHeld = 4;
/** Fewest characters of a typed name worth looking for. */
const shortestSought = 3;

/**
 * The apps nearest to a name, to offer instead of a request: the one it
 * names, by its name or a product it reaches (`isAppNamed`: "Outlook" is
 * Microsoft 365), first, then those whose name or a product holds it or is
 * held by it ("Teams" is in Microsoft Teams), the shortest name first. Too
 * little typed finds nothing.
 */
export const nearestApps = (
  integrations: readonly Integration[],
  named: string,
  most = 3
): Integration[] => {
  const wanted = plainName(named);
  if (wanted.length < shortestSought) {
    return [];
  }
  const exactly = (integration: Integration): number =>
    Number(isAppNamed(integration, named));
  return integrations
    .filter(({ name, products = [] }) =>
      [name, ...products].some((each) => {
        const plain = plainName(each);
        return (
          plain.includes(wanted) ||
          (plain.length >= shortestHeld && wanted.includes(plain))
        );
      })
    )
    .toSorted(
      (one, other) =>
        exactly(other) - exactly(one) || one.name.length - other.name.length
    )
    .slice(0, most);
};

/**
 * The workflows that use any of an integration's connections, each once,
 * by name, as core lists one connection's.
 */
export const workflowsOf = (
  integration: Integration,
  uses: readonly ConnectionWorkflows[]
): ConnectionWorkflow[] => {
  const ids = new Set(integration.connections.map(({ id }) => id));
  const found = new Map<string, ConnectionWorkflow>();
  for (const { connectionId, workflows } of uses) {
    if (ids.has(connectionId)) {
      for (const workflow of workflows) {
        found.set(workflow.id, workflow);
      }
    }
  }
  return [...found.values()].toSorted((one, other) =>
    one.name.localeCompare(other.name)
  );
};

/**
 * The page's sections, by where each app stands, as the prototype's
 * (`routes/integrations/index.tsx`): what needs someone, what is connected
 * and used, what is connected though no workflow the
 * person can open uses it, and then the catalog's other apps. Each in
 * `find`'s order. The prototype's "Still to connect" (an app a workflow
 * names that nobody connected) has no counterpart: Grasp's workflows name
 * connections, never apps that aren't there.
 */
export interface IntegrationSections {
  /** One of its connections lapsed, a spare beside one that works too: it needs someone. */
  lapsed: Integration[];
  /** Connected and used by a workflow; every connected one while that isn't known. */
  connected: Integration[];
  /** Connected, and used by no workflow the person can open. */
  unused: Integration[];
  /** The catalog's apps nobody connected. */
  others: Integration[];
}

/** Whether a connection's access ran out. */
const ranOut = ({ status }: { status: string }): boolean =>
  status === "needs_reauth";

/**
 * Whether the connection the company relies on for `integration` lapsed:
 * every shared one (or, with none shared, every one the person has), or
 * one a workflow uses. A lapsed spare beside one that works isn't.
 */
export const reliedOnLapsed = (
  integration: Integration,
  uses?: readonly ConnectionWorkflows[]
): boolean => {
  const { connections } = integration;
  const shared = connections.filter(({ scope }) => scope === "shared");
  const relied = shared.length > 0 ? shared : connections;
  if (relied.length > 0 && relied.every(ranOut)) {
    return true;
  }
  const usedIds = new Set(
    (uses ?? [])
      .filter(({ workflows }) => workflows.length > 0)
      .map(({ connectionId }) => connectionId)
  );
  return connections.some(
    (connection) => ranOut(connection) && usedIds.has(connection.id)
  );
};

/**
 * The sections the filter and the search leave. Which workflows use each
 * connection is read on its own (`uses`): until it is, or if it can't be,
 * every connected app counts as used, so none is called unused wrongly.
 */
export const sectionsOf = (
  integrations: readonly Integration[],
  filter: IntegrationFilter,
  search?: string,
  uses?: readonly ConnectionWorkflows[]
): IntegrationSections => {
  const found = find(
    integrations.filter((integration) => keeps(filter, integration)),
    search
  );
  const own = found.filter((integration) => integration.connections.length > 0);
  const lapsed = own.filter(
    (integration) => stateOf(integration) === "needs_reauth"
  );
  const connected = own.filter((integration) => !lapsed.includes(integration));
  const used = (integration: Integration): boolean =>
    uses === undefined || workflowsOf(integration, uses).length > 0;
  return {
    lapsed,
    connected: connected.filter(used),
    unused: connected.filter((integration) => !used(integration)),
    others: found.filter((integration) => integration.connections.length === 0),
  };
};
