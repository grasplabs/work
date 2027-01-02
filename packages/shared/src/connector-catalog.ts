import { z } from "zod";

import { appProviderSchema } from "./app-provider.ts";
import type { CatalogGroup, CatalogRegion } from "./connect-names.ts";
import {
  connectorTitleSchema,
  connectorUrlMaxLength,
  connectorClientIdSchema,
  connectorKeyHeaderSchema,
  connectorIdSchema,
  urlConnectorIdSchema,
} from "./connectors.ts";
import { identifierSchema } from "./ids.ts";
import { isAdmin } from "./roles.ts";

// The catalog: everything an admin can connect, in one list. Native
// providers (our own connectors) and the connectors served through an MCP
// server, a vendor's built-in or one an admin made from its URL
// (GRA-1375). Connect holds the tokens of each.

/**
 * Who carries out a catalog entry's actions: our connector, or a
 * connector served through an MCP server.
 */
export const catalogSourceSchema = z.enum(["native", "connector"]);

export type CatalogSource = z.infer<typeof catalogSourceSchema>;

const connectAppSchema = z.strictObject({
  kind: z.literal("connect_app"),
  source: catalogSourceSchema,
  id: z.string().min(1).max(128),
  name: z.string().min(1).max(128),
  offered: z.boolean(),
  connected: z.boolean(),
  canConnect: z.boolean(),
  /** Its card starts the person's own sign-in itself (`signsInAtOnce`), and the chat goes on once it came back. */
  signsIn: z.literal(true).optional(),
});

/**
 * A connection or custom MCP server the chat's agent proposed to add or
 * connect (`proposeAddMcp` / `proposeConnectApp`), verified by core against
 * the catalog:
 * - `add_mcp`: an admin adding a new custom MCP server by URL — never
 *   auto-registered; only added once the admin reviews the exact URL and
 *   sign-in method and clicks Add MCP on the card (via
 *   `session.connections.addConnector`).
 * - `existing_mcp`: the MCP server URL is already in the catalog — links
 *   straight to its connector page to connect it.
 * - `connect_app`: a catalog app to connect — signs them in from the card
 *   (`signsIn`), else links straight to its connector page. Offered, except
 *   that an admin's may be one hidden from everyone else (`offered: false`),
 *   as admins see those in the catalog.
 * - `connect_one_of`: the apps any one of which does what they asked for, such
 *   as read their mail.
 */
export const chatConnectionProposalSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("add_mcp"),
    name: connectorTitleSchema,
    url: z.url({ protocol: /^https?$/u }).max(connectorUrlMaxLength),
    companyNetwork: z.boolean().optional(),
    auth: z.discriminatedUnion("kind", [
      z.strictObject({
        kind: z.literal("oauth"),
        clientId: connectorClientIdSchema.optional(),
      }),
      z.strictObject({
        kind: z.literal("header"),
        header: connectorKeyHeaderSchema,
      }),
    ]),
  }),
  z.strictObject({
    kind: z.literal("existing_mcp"),
    id: connectorIdSchema,
    name: z.string().min(1).max(128),
    url: z.url({ protocol: /^https?$/u }).max(connectorUrlMaxLength),
    offered: z.boolean(),
    connected: z.boolean(),
  }),
  connectAppSchema,
  z.strictObject({
    kind: z.literal("connect_one_of"),
    apps: z.array(connectAppSchema).min(2),
  }),
]);

export type ChatConnectionProposal = z.infer<
  typeof chatConnectionProposalSchema
>;

/**
 * A catalog entry by its source and its ID there, as something other than
 * a connection names it (an App's connectors): a native provider, or a
 * connector's ID. Checked for form only, so it stays valid while the
 * catalog doesn't list it.
 */
export const catalogEntryRefSchema = z.discriminatedUnion("source", [
  z.strictObject({ source: z.literal("native"), id: appProviderSchema }),
  z.strictObject({ source: z.literal("connector"), id: connectorIdSchema }),
]);

export type CatalogEntryRef = z.infer<typeof catalogEntryRefSchema>;

/** One thing that can be connected. */
export interface CatalogEntry {
  /** The built-in that takes new connections to this URL connector's server. */
  supersededBy?: string;
  /**
   * For a connector made from a URL that may be suggested to Grasp's
   * catalog (`ConnectionsApi.setSuggested`): when it was, as ISO 8601, or
   * null. Only for an admin of a deployment that sends Grasp's admin
   * anything: connect sets it only when asked (`CatalogRequest`).
   */
  suggestedAt?: string | null;
  /**
   * Beside `suggestedAt` and only with it: the connector's stored address
   * exactly, the very string suggesting it sends Grasp's admin
   * (`SuggestedServer.address`), for an admin to read before they do.
   */
  address?: string;
  source: CatalogSource;
  /** A native provider (`microsoft`), or a connector's ID. */
  id: string;
  /**
   * Set on a native entry of one of the release's suites (runtime/connector's
   * `isSuite`), which anyone may connect as their own: connect sets it from
   * the suite's connector, never from the entry's source.
   */
  suite?: true;
  name: string;
  categories: string[];
  /**
   * How many tools it has; `catalogTools` lists them. `null` for a
   * connector made from a URL, whose server lists its tools only to a
   * connection.
   */
  toolCount: number | null;
  /**
   * A same-origin image for a connector added by URL, or null. Built-in
   * logos ship with the web app. Never send a provider URL to the browser.
   */
  logo: string | null;
  /**
   * The products a connector of the release reaches, as its manifest names
   * them, by their own names, which are never translated: a routine naming
   * one of them is in it. A connector made from a URL has none; its name
   * is all it is known by.
   */
  products?: string[];
  /** Which of Grasp's kinds of app it is: `Other` where it says none. */
  group: CatalogGroup;
  /** The one region of its vendor whose accounts it takes; none where it takes any. */
  region?: CatalogRegion;
  /** Whose sign-in app connecting it takes ({@link CatalogAuth}). */
  auth: CatalogAuth;
  /**
   * For a connector whose server sits inside the company's own network,
   * the one address it is reached at through the company network, as an
   * origin: only an admin connects it, as a shared connection.
   */
  companyNetwork?: string;

  /**
   * For a built-in that signs in with a client each company registers at
   * its vendor (`registration: "client"`), or with Grasp's own app where
   * the deployment has none or keeps the company's (`"grasp"`): "needed"
   * while the deployment has none for the server it names now, when an
   * admin enters it as they connect it (`ConnectionsApi.start`'s `client`)
   * and nobody else can connect it before that; "entered" once one is
   * kept, which an admin can enter again in its place. Absent where
   * Grasp's app signs everyone in.
   */
  companyClient?: "needed" | "entered";
  /**
   * For a native one, or a connector whose server signs in with OAuth,
   * the host its sign-in page is on (its authorization endpoint's), shown
   * where people connect it: any public host can draw a sign-in page.
   */
  signInHost?: string;
  /**
   * For a native app that signs in with a login (`auth.login`), or with
   * fields sent in headers as a key is (`auth.fields`), the fields
   * it asks for, by the names its connector declares, and the one of them
   * that names the account, which is shown as it is typed; every other is
   * secret. Only an admin connects it, as a shared connection, with
   * `ConnectionsApi.connectWithKey`'s `fields`.
   */
  login?: CatalogLogin;
  /**
   * For a native app whose connector declares host templates, each of
   * them, given a host as it is connected (`ConnectionsApi.connectWithKey`'s
   * `hosts`): many business systems live at a company's own address.
   */
  hosts?: CatalogHost[];
  /**
   * Set where only an admin connects it, as a shared connection: a native
   * app that signs in with a login, or whose host is a whole one
   * (`CatalogHost.under` null), which could name any server.
   */
  sharedOnly?: true;
}

/**
 * One of an app's host templates (runtime/connector's `hostTemplateOf`):
 * `template` as `hosts` names it, and the fixed name the host goes under
 * (`{company}.example.com` → `example.com`), or null for a whole host
 * (`{host}`), which only an admin gives.
 */
export interface CatalogHost {
  template: string;
  under: string | null;
}

/** A sign-in's fields, by name, and the one that names the account. */
export interface CatalogLogin {
  fields: string[];
  account: string;
}

/**
 * What connecting an entry takes. `managed`: signing in, with an app Grasp
 * holds, or one a connector's server registered, so connecting needs
 * nothing but consent; every native suite is. `key`: a connector whose
 * server takes a key in a header, which each person types as they connect
 * it, or a native app that signs in with a login, whose fields an admin
 * types (`CatalogEntry.login`), both with `ConnectionsApi.connectWithKey`.
 */
export type CatalogAuth = "managed" | "key";

/**
 * Where core serves catalog entries' logos, which connect fetches from
 * their provider and checks (`ConnectApi.catalogLogo`).
 */
export const catalogLogoPath = "/api/catalog/logos";

/** Only connectors added by URL have a served logo. */
export const catalogLogoUrl = (id: string): string | null =>
  urlConnectorIdSchema.safeParse(id).success
    ? `${catalogLogoPath}/connector/${id}`
    : null;

/**
 * A catalog entry's logo, as connect hands it to core: an image, of
 * `contentType`, which connect has checked is what its bytes are.
 */
export interface CatalogLogo {
  contentType: CatalogLogoType;
  bytes: Uint8Array;
}

/** The image types a catalog logo may be. */
export const catalogLogoTypes = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/x-icon",
] as const;

export type CatalogLogoType = (typeof catalogLogoTypes)[number];

/** The catalog, native entries first. */
export interface Catalog {
  entries: CatalogEntry[];
}

/** The catalog as core hands it out: each entry says whether it is offered. */
export interface OfferedCatalog extends Catalog {
  entries: (CatalogEntry & { offered: boolean })[];
}

/**
 * Whether this person can start connecting `entry`: never an entry
 * that isn't offered (core refuses admins too); a native suite's
 * (`suite`), a native app that signs in with a key or a connector for
 * anyone; a connector reached through the company network and a native app
 * that connects shared only (`sharedOnly`: a login, or a whole host) for admins
 * (connect takes only a shared connection there, which only admins make),
 * and a built-in that needs the company's client for admins, who enter it.
 */
export const canConnect = (
  entry: Pick<
    OfferedCatalog["entries"][number],
    | "source"
    | "offered"
    | "suite"
    | "companyNetwork"
    | "sharedOnly"
    | "companyClient"
    | "supersededBy"
  > & { auth?: CatalogAuth | undefined },
  person: { role: string }
): boolean => {
  if (!entry.offered || entry.supersededBy !== undefined) {
    return false;
  }
  if (
    entry.companyNetwork !== undefined ||
    entry.sharedOnly === true ||
    entry.companyClient === "needed"
  ) {
    return isAdmin(person.role);
  }
  return (
    entry.source === "connector" || entry.suite === true || entry.auth === "key"
  );
};

/**
 * Whether connecting `entry` as one's own, by who can (`canConnect`), takes
 * its sign-in alone: nothing to type first, and nothing its connect dialog
 * has to say before, as of a server Grasp hasn't reviewed, or one that takes
 * the accounts of one region. Anything else is connected on its page.
 */
export const signsInAtOnce = (
  entry: Pick<
    CatalogEntry,
    | "auth"
    | "companyClient"
    | "companyNetwork"
    | "hosts"
    | "id"
    | "login"
    | "region"
    | "sharedOnly"
  >
): boolean =>
  entry.auth === "managed" &&
  entry.companyClient !== "needed" &&
  entry.companyNetwork === undefined &&
  entry.hosts === undefined &&
  entry.login === undefined &&
  entry.region === undefined &&
  entry.sharedOnly !== true &&
  !urlConnectorIdSchema.safeParse(entry.id).success;

/** One tool of a catalog entry. */
export interface CatalogTool {
  /** The action a call names, exactly. */
  name: string;
  description: string | null;
  /** The properties its input takes, as its provider declares them. */
  inputs: string[];
  /**
   * Whether its provider declares that it only reads: a native tool's
   * manifest says so and connect goes by it.
   */
  readOnly: boolean;
  /** Each call of it spends the company's money at the vendor. */
  paid?: true;
}

/**
 * What core asks of the catalog: with `suggestions`, what suggesting each
 * connector to Grasp's catalog takes, for an admin (`ConnectApi.catalog`).
 * Asked for, never sent unasked, so a core that doesn't ask, of this
 * release or one before, never hands it on.
 */
export const catalogRequestSchema = z
  .strictObject({ suggestions: z.literal(true) })
  .optional();

export type CatalogRequest = z.input<typeof catalogRequestSchema>;

/** Lists one entry's tools. */
export const catalogToolsRequestSchema = z.strictObject({
  source: catalogSourceSchema,
  id: identifierSchema,
});

export type CatalogToolsRequest = z.input<typeof catalogToolsRequestSchema>;

export const catalogLogoRequestSchema = z.strictObject({
  id: urlConnectorIdSchema,
});

export type CatalogLogoRequest = z.input<typeof catalogLogoRequestSchema>;
