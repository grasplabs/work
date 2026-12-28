import { z } from "zod";

import type { AgentsApi } from "./agents.ts";
import type { SharedSyncPlaces } from "./brain-sync.ts";
import type { CompanyToolClass } from "./company-tool-classes.ts";
import type {
  SharedMailboxSetting,
  ConnectionAudienceSetting,
  ConnectionAudience,
} from "./connection-audience.ts";
import type {
  ConnectionScope,
  ListedConnection,
  AppRequestInput,
  AppRequest,
  RevocationToDo,
  InstalledAccounts,
} from "./connections.ts";
import type {
  OfferedCatalog,
  CatalogSource,
  CatalogTool,
} from "./connector-catalog.ts";
import type {
  ConnectorTools,
  ConnectionToolChoices,
  ToolChoice,
} from "./connector-tools.ts";
import type {
  AddConnector,
  SuggestionState,
  ServerCheck,
  ServerSearch,
} from "./connectors.ts";
import { defineErrorFamily } from "./errors.ts";
import type { StephenReachApi } from "./stephen-reach.ts";
import type { ToolClassSetting, ToolClassAudience } from "./tool-classes.ts";

/**
 * A signed-in person's connections, over `/rpc`. Starting one returns the
 * provider URL to send the browser to; the provider sends it back to
 * core's callback, which returns it to `returnTo` (a path on this origin)
 * with `connection=<id>` once it finished, or to the Integrations page with
 * `connectionError=<code>` when it didn't. Reconnecting a connection that
 * needs it (`needs_reauth`) is starting one for its provider and scope:
 * finished with the account it holds, it is that connection again.
 */
export interface ConnectionsApi extends StephenReachApi, AgentsApi {
  /**
   * Starts signing in to a native suite, by its provider, or to a
   * connector made from a URL whose server signs in with OAuth, by its ID:
   * the provider's URL to send the browser to.
   */
  start: (request: {
    provider: string;
    scope: ConnectionScope;
    returnTo?: string;
    /**
     * An admin's client for a built-in that signs in with the company's
     * own (`CatalogEntry.companyClient`): the ID its vendor issued the
     * company, and its secret.
     */
    client?: { id: string; secret: string };
  }) => Promise<{ url: string }>;
  /**
   * Connects what signs in with what the person typed, one of them: a
   * connector whose server takes a key in a header, or a native app that
   * signs in with an API key, with the `key`; or a native app that signs
   * in with a login (`CatalogEntry.login`), with each of its `fields` by
   * name; a native app's `hosts` with either. Core passes them on to
   * connect and keeps,
   * logs and audits nothing of them. The answer is where to send the
   * browser next, the app's page by default, with the connection.
   */
  connectWithKey: (
    request: {
      /**
       * Where the catalog lists it: a native app (a key or a login's
       * fields) or a connector (a key).
       */
      source: "native" | "connector";
      provider: string;
      scope: ConnectionScope;
      /**
       * A native app's host for each of its host templates
       * (`CatalogEntry.hosts`), by template: connect checks each against
       * its template and seals it with the key or fields.
       */
      hosts?: Readonly<Record<string, string>>;
      returnTo?: string;
    } & (
      | { key: string; fields?: never }
      | { fields: Readonly<Record<string, string>>; key?: never }
    )
  ) => Promise<{ url: string }>;
  /**
   * Adds a connector by its MCP server's URL (GRA-1375): connect learns
   * how it signs in and registers there, and it is in the catalog,
   * offered, from then on. Admins only; audited.
   */
  addConnector: (request: AddConnector) => Promise<{ id: string }>;
  /**
   * How many accounts are connected through a connector, everyone's own
   * ones too, which no list shows an admin: what removing it disconnects.
   * Admins only.
   */
  connectorAccounts: (connector: string) => Promise<number>;
  /**
   * Removes a connector made from a URL, for good, and disconnects every
   * account connected through it, whoever's it is. Its server can be added
   * again, as a new connector. Admins only; audited.
   */
  removeConnector: (connector: string) => Promise<void>;
  /**
   * Suggests a connector made from a URL to Grasp's catalog, or withdraws
   * that (GRA-2641): only while suggested do its address and name reach
   * Grasp's admin. Refused for a server inside the company's network or
   * at a host with no public domain (`connection.suggestion_refused`), one
   * the catalog has a built-in for (`connection.suggestion_in_catalog`),
   * and where this deployment sends Grasp's admin nothing
   * (`connection.suggestions_unavailable`). Asking for how it stands
   * already changes nothing. Admins only; audited. How it stands now.
   */
  setSuggested: (
    connector: string,
    suggested: boolean
  ) => Promise<SuggestionState>;
  /**
   * Asks the MCP server at `url` what adding it needs (`ServerCheck`),
   * through the same checks of the address as adding it: nothing is
   * registered there or kept. Refused as adding it would be where the
   * server is in the catalog already (`connection.connector_exists`).
   * Admins only; audited.
   */
  checkServer: (url: string) => Promise<ServerCheck>;
  /**
   * Looks for the MCP server of the app whose website is `website`, at the
   * few usual addresses under its domain (`ServerSearch`): nothing is
   * registered there or kept. Refused with the connector that is on that
   * domain already (`connection.connector_exists`). Admins only; audited.
   */
  findServer: (website: string) => Promise<ServerSearch>;
  /**
   * A connector's tools as its server lists them to its connections now,
   * with their classes, and the names an admin blocked
   * (`ConnectorToolView`). Admins only.
   */
  connectorTools: (
    connector: string,
    /** Loads a list first while none was read. */
    load?: boolean
  ) => Promise<ConnectorTools>;
  /**
   * Blocks some of a connector's tools by their names, or lets them
   * through again, all or none: a blocked tool is offered to nobody and
   * refused at the call, before anything goes out. Admins only; audited
   * once.
   */
  blockConnectorTools: (request: {
    connector: string;
    changes: { tool: string; blocked: boolean }[];
  }) => Promise<void>;
  /**
   * Each tool of a connection to a connector or a native suite with what
   * it may do in chats (`ConnectionToolChoice`): an admin's for a shared
   * connection, its owner's for a personal one.
   */
  connectionToolChoices: (
    connectionId: string,
    /** Loads its list first while it wasn't read. */
    load?: boolean
  ) => Promise<ConnectionToolChoices>;
  /**
   * Sets what some tools of such a connection may do in chats, all or
   * none: Never, Read (a tool that only reads) or Write (held for its
   * person each time). An admin for a shared connection, its owner for a
   * personal one; audited once. A Google Workspace or
   * Microsoft 365 tool is allowed only while the class carrying its right
   * is on (`connection.tool_class_off`).
   */
  setToolChoices: (request: {
    connectionId: string;
    choices: { tool: string; choice: ToolChoice }[];
  }) => Promise<void>;
  /**
   * Allows as Read, in one go, every tool of such a connection that only
   * reads and nobody chose for yet: what its admin (or, for a personal
   * one, its owner) does first on a connection to a connector, which
   * starts with nothing allowed, and later on any connection for a read
   * a release added or a class turned on since connecting. A choice made,
   * Never included, stays. Audited once.
   */
  allowReadTools: (connectionId: string) => Promise<{ allowed: number }>;
  /**
   * Google Workspace's or Microsoft 365's tools (`provider`), with their
   * classes and whether an admin blocked them. Admins only.
   */
  suiteTools: (provider: string) => Promise<ConnectorTools>;
  /**
   * Blocks some of a suite's tools by their names for every connection to
   * it, or lets them through again, all or none: no choice on any
   * connection, an owner's included, allows a blocked one. Admins only;
   * audited once.
   */
  blockSuiteTools: (request: {
    provider: string;
    changes: { tool: string; blocked: boolean }[];
  }) => Promise<void>;
  list: () => Promise<ListedConnection[]>;
  disconnect: (connectionId: string) => Promise<{ revoked: boolean }>;
  /**
   * What can be connected: the native providers and the connectors.
   * Admins see every entry, each saying whether it is offered; everyone
   * else only the offered ones.
   */
  catalog: () => Promise<OfferedCatalog>;
  /**
   * Offers a catalog entry, or stops offering it (Team access on its
   * page): nobody, admins included, starts connecting an entry that isn't
   * offered (`connection.not_offered`), nor uses a connection to it, in a
   * chat, on Home, in an App or in a workflow (`connect.not_offered`); the
   * Brain reads nothing new of one. Connections already made are kept, with
   * their permissions and what the Brain has of them, so offering it again
   * is all it takes to use them again. Every entry is offered
   * until an admin says otherwise. Admins only; audited.
   */
  setOffered: (
    source: CatalogSource,
    id: string,
    offered: boolean
  ) => Promise<void>;
  /**
   * The tools of one catalog entry, as `catalog` lists it: an entry that
   * isn't offered has none but for admins (`connect.catalog_entry_not_found`,
   * as for an entry there isn't).
   */
  catalogTools: (source: CatalogSource, id: string) => Promise<CatalogTool[]>;
  /**
   * Asks for an app the catalog doesn't have, audited. An app asked for
   * already, by its name in any case, isn't asked for again: that
   * request is returned.
   */
  requestApp: (request: AppRequestInput) => Promise<AppRequest>;
  /** The apps people asked for, latest first, at most `appRequestsListed`. */
  appRequests: () => Promise<AppRequest[]>;
  /**
   * The revokes at a provider connect couldn't make (stuck, or given up),
   * for the company's admins to make by hand. Admins only, each read by
   * Grasp staff on record. At most `revocationsListed`.
   */
  revocationsByHand: () => Promise<RevocationToDo[]>;
  /** Every class the company turns on or off, and for whom. Admins only. */
  toolClasses: () => Promise<ToolClassSetting[]>;
  /**
   * Turns a class on for everyone or for some teams, or off. Admins only;
   * audited.
   */
  setToolClass: (
    toolClass: CompanyToolClass,
    audience: ToolClassAudience
  ) => Promise<void>;
  /** The shared mailboxes Stephen is pointed at, and for whom. Admins only. */
  sharedMailboxes: () => Promise<SharedMailboxSetting[]>;
  /**
   * Points Stephen at a shared mailbox for everyone or some teams, or for
   * nobody. Admins only; audited.
   */
  pointSharedMailbox: (
    mailbox: string,
    audience: ToolClassAudience
  ) => Promise<void>;
  /**
   * The shared connections an admin chose an audience for (GRA-2322), and
   * which, and those whose kept reads are being erased. Admins only.
   */
  audiences: () => Promise<ConnectionAudienceSetting[]>;
  /**
   * Chooses the audience of the shared connection `connectionId`, the one
   * group that may use it and read what came from it, in chat, through the
   * Apps that hold it and in the Brain: one team, everyone, or nobody.
   * Admins only; audited. Refused (`connection.brain_erasing`) while
   * what the Brain kept of it is being erased. `from` is the audience the
   * admin was looking at: refused (`connection.audience_changed`),
   * with nothing changed, once another is held. A change that lets anyone
   * read who couldn't before is refused (`sync.unacknowledged`) unless
   * `acknowledged` is `audience`: the admin confirmed it reads everything
   * the connection brings, whatever the source's permissions (GRA-2207).
   */
  setAudience: (
    connectionId: string,
    audience: ConnectionAudience,
    from: ConnectionAudience,
    acknowledged?: ConnectionAudience
  ) => Promise<void>;
  /**
   * Erases everything the Brain kept from the shared connection
   * `connectionId`, for good, and its audience with it (GRA-1831): what
   * agents read through it afterwards is kept again once an admin chooses
   * an audience. Admins only; audited when asked and when done. Asking again while it runs changes nothing.
   */
  eraseBrainReads: (connectionId: string) => Promise<void>;
  /**
   * The places of the shared connection `connectionId` an admin may pick
   * to sync into the Brain (its shared drives or SharePoint libraries, as
   * the connected account sees them), every one, with whether it is
   * picked; null when the connection syncs no picked places. Admins only.
   */
  syncPlaces: (connectionId: string) => Promise<SharedSyncPlaces | null>;
  /**
   * Where Grasp's app at the vendor of the connection `connectionId` is
   * installed, read now from the vendor (connect's `installedAccounts`);
   * null where the page shows nothing of it. Only for whoever may manage
   * the connection: its owner, or an admin for a shared one.
   */
  installedAccounts: (
    connectionId: string
  ) => Promise<InstalledAccounts | null>;
  /**
   * The address to send the browser to, to add or change where Grasp's
   * app at the connection's vendor is installed, coming back to
   * `returnTo` on this deployment as a connection's install leg does.
   */
  startInstall: (request: {
    connectionId: string;
    returnTo: string;
  }) => Promise<{ url: string }>;
  /**
   * Sets which places of the shared connection the sync `feed` reads: the
   * whole set, replacing the one before, from the picks the page started
   * from. Admins only; audited, refusals too.
   */
  pickSyncPlaces: (request: {
    connectionId: string;
    feed: string;
    /**
     * The picks the page started from (`SharedSyncPlaces.picks`): refused
     * (`sync.picks_changed`), with nothing changed, once another change
     * landed meanwhile.
     */
    from: string[];
    places: string[];
    /**
     * The connection's audience the admin confirmed will read
     * everything in the places picked, whatever the source's permissions
     * (GRA-2207). Needed when the save picks a place `from` doesn't hold,
     * and it must be the audience held now: else refused
     * (`sync.unacknowledged`), with nothing changed.
     */
    acknowledged?: ConnectionAudience;
  }) => Promise<void>;
}

/** Why connecting or disconnecting an account didn't work. */
export const connectionErrors = defineErrorFamily({
  "connection.invalid": "That isn't a valid connection request.",
  "connection.audience_changed":
    "Someone else changed who can use this connection. Reload the page, then make your change.",
  "connection.brain_erasing":
    "The Brain is still erasing what it kept from this connection. Choose who can use it once that's finished.",
  "connection.secret_invalid":
    "These credentials are unavailable. Request them again.",
  /**
   * This deployment can't connect it, or change its tools, now: no
   * sign-in, client or vault set up for it, a tenant it doesn't serve, or
   * a login its service didn't answer.
   */
  "connection.provider_unavailable":
    "Grasp can't connect or change this service right now. If it keeps happening, contact Grasp support.",
  /**
   * The flow expired, was already used, was started by someone else, or
   * was dropped as its person's erasure began.
   */
  "connection.flow_invalid":
    "This connection attempt can't be finished. Try connecting again.",
  /**
   * The provider didn't complete the connection or change: the
   * person cancelled at the provider, the answer came from another issuer,
   * the exchange failed, no refresh token came, or a key login was turned
   * away.
   */
  "connection.provider_refused":
    "This didn't finish at the service, so nothing changed. Try again.",
  "connection.wrong_account":
    "This account isn't from your company. Connect your work account.",
  "connection.refresh_failed":
    "The service didn't renew Grasp's access. Try again in a few minutes.",
  /** The directory stays connected as it was. */
  "connection.directory_unreadable":
    "This account can't read your company directory, so nothing changed. Connect it again with an admin account.",
  "connection.directory_unchecked":
    "Grasp couldn't check this account just now, so nothing changed. Try again in a moment.",
  "connection.already_connected":
    "That account is already connected here. Disconnect it first to connect it again.",
  "connection.not_own_account":
    "This isn't the account you sign in to Grasp with. Connect that one.",
  "connection.not_offered":
    "Your company doesn't offer this connection. An admin can offer it.",
  /**
   * The consent granted less than the connection needs (connect's
   * credentials/oauth.ts): for Microsoft 365, Google Workspace and a connector
   * whose sign-in lists its rights by class, less than the classes on as the
   * consent came back need. Also a consent stored while a class was turned
   * on, which then waits to be given again (core's connections/callback.ts),
   * and a connection already there, which stays as it was. Mostly a right left
   * unticked on the provider's consent screen, which the person can fix
   * by consenting again; where their company's policy at the provider
   * grants less, whoever manages it there can.
   */
  "connection.consent_partial":
    "The access given was less than Grasp needs, so it isn't connected yet. Connect again and allow all of it. If you can't, ask whoever manages that service at your company.",
  /**
   * The access granted wasn't exactly what the directory's or the
   * documents' connection asks for (providers.ts `grantedAsAsked`), or
   * less than the directory's connection held when connected again in
   * place, or the answer listed none: an admin consenting for the whole
   * company fixes it.
   */
  "connection.scopes_refused":
    "The access given didn't match what Grasp asked for, so nothing was connected. Ask your company's admin for this service to approve it, then connect again.",
  /**
   * A host given for one of an app's host templates
   * (`connectWithKeySchema.hosts`) that isn't one it stands for: not a
   * name (an IP address, a port, a path, userinfo, http), a special-use
   * name, or not under the template's fixed name.
   */
  "connection.host_invalid":
    "Grasp can't use that address. Enter only the server's name, such as erp.example.com, without https://, a port or a path. An IP address can't be used.",
  "connection.field_invalid":
    "Grasp can't use one of the values you entered. Check each for spaces before or after it, line breaks and accented letters.",
  /** Core's clock asks again until no revoke of theirs is owed. */
  "connection.erase_pending":
    "Some of their connections are still being disconnected. Grasp finishes erasing their data by itself once that's done.",
  "connection.tools_changed":
    "This connection changed while you were making your change, so nothing was saved. Reload the page to see how it is now, then try again.",
  "connection.tool_not_read_only":
    "This tool can change something, so it can't be set to Read. Set it to Write, where the person in the chat confirms each use, or to Never.",
  /** A tool its connector declares paid: it asks first (`paid`). */
  "connection.tool_paid":
    "Each use of this tool costs your company money, so it can't be set to Read. Set it to Write, where the person in the chat confirms each use, or to Never.",
  /** A read-only tool of a person's own connection set to Write. */
  "connection.tool_only_reads":
    "This tool only reads, so on your own connection it can be set to Read or Never.",
  /**
   * A Google Workspace or Microsoft 365 tool whose right belongs to a
   * class that is off for everyone: Grasp doesn't ask the provider for it.
   * Its details name the class (`toolClass`), whose switch is turned on
   * under Connectors, on Microsoft 365 or Google Workspace.
   */
  "connection.tool_class_off":
    "Your company hasn't turned on the permission this tool needs, so it can't be allowed yet. An admin can turn it on under Connectors, on Microsoft 365 or Google Workspace.",
  /**
   * Its address must be an https URL with a name, not an IP address, that
   * leads only to public internet addresses.
   */
  "connection.server_refused":
    "Grasp can't find this address on the public internet. Check it for typos, and use a web address that starts with https://, not an IP address. For a server inside your company's network, choose Private company network under Advanced options.",
  /** A server at an address that may be added gave no answer, or an outage's. */
  "connection.server_unreachable":
    "The server at this address didn't answer. Check the address, or try again in a few minutes.",
  /** Something answered at the address, but not an MCP server. */
  "connection.server_not_mcp":
    "There's no MCP server at this address. Look up the exact address in the service's documentation: it often ends in /mcp.",
  /**
   * Its sign-in doesn't follow MCP's authorization (protected-resource and
   * authorization-server metadata, PKCE with S256).
   */
  "connection.sign_in_unsupported":
    "Grasp can't connect to this server safely: its sign-in doesn't meet the security standard Grasp needs. Only the server's vendor can change that.",
  "connection.client_required":
    "That server takes only clients registered with it. Enter the client ID its vendor issued for Grasp.",
  /**
   * The company's client, entered for a built-in, can't be used where its
   * connector's row says: its release pins another sign-in. An admin enters
   * it again, and people sign in again.
   */
  "connection.client_reentry_required":
    "This connection has to be set up again before it works. Someone who manages connections has to enter your company's client ID and secret again on the connector's page.",
  /** Another admin entered a built-in's client at the same time: theirs stands. */
  "connection.client_changed":
    "Another admin entered the client for this connector at the same time, so yours wasn't saved. Reload the page to see how it is now.",
  /**
   * A built-in's vendor turned down the client the company registered
   * (`invalid_client`, `unauthorized_client`, or scopes the app it
   * registered doesn't have): an admin enters it again.
   */
  "connection.client_refused":
    "The service didn't accept the app your company registered for it. An admin can check that app at the service and enter its client ID and secret again on the connector's page.",
  /**
   * The token or authorization endpoint a server names as it is added is
   * on another host than the admin was shown: the client they entered was
   * sent nowhere.
   */
  "connection.sign_in_changed":
    "This server now names a different sign-in service, so the client ID and secret weren't sent. Check the server again, and enter them only if you trust the service it names.",
  /** Which connector holds the server is in the details (`connectorExistsSchema`). */
  "connection.connector_exists": "This MCP server is already added.",
  /** A built-in of the release, or any other not made from a URL. */
  "connection.connector_not_removable":
    "Only a connector your company added by its address can be removed. This one wasn't, so it's still here.",
  /** New connections to it kept coming while it was removed. */
  "connection.connector_in_use":
    "Someone connected an account while this connector was being removed, so it's still here. Try removing it again.",
  "connection.company_network_unavailable":
    "Grasp can't reach your company's network yet, so this can't be connected. Contact Grasp support.",
  /** Its domain isn't one a company has of its own on the public internet. */
  "connection.website_refused":
    "Grasp can't look for an app there. Enter only the domain of the app's website, such as acme.com. If you know the address of its MCP server, add it by address instead.",
  /**
   * Someone else already proposed the same code for this connector: that
   * version's number is in the details (`number`).
   */
  "connection.connector_version_exists":
    "This code is already a version of this connector, so it isn't proposed again. Look for that version among the connector's versions instead.",
  /**
   * The version asked about isn't there as the page showed it: no version
   * of that number has that code, or the connector was approved or
   * withdrawn from since the page was loaded (its revision moved on).
   */
  "connection.connector_version_stale":
    "This connector changed since the page was loaded. Look at its versions again, then decide.",
  /**
   * Client connectors run only where the runtime enforces their isolate's
   * limits (Cloudflare), not on plain workerd until GRA-2352.
   */
  "connection.client_connectors_unavailable":
    "Connectors built in Grasp can't be used in this installation yet. Contact Grasp support.",
  /**
   * A server suggested to Grasp's catalog is inside the company's network,
   * or its host has no public domain: nothing of it was sent.
   */
  "connection.suggestion_refused":
    "Only a server on the public internet can be suggested to Grasp. This one is inside your company's network or has no public web address, so nothing was sent.",
  /** A server suggested to Grasp's catalog has a built-in there already. */
  "connection.suggestion_in_catalog":
    "Grasp's catalog has this app already, so there's nothing to suggest. Connect it from the catalog instead.",
  /** The deployment sends Grasp's admin nothing (on its own premises). */
  "connection.suggestions_unavailable":
    "This installation doesn't send anything to Grasp, so servers can't be suggested to Grasp's catalog here.",
});

/**
 * The details of `connection.connector_exists` when a connector is added by
 * URL or looked for by its website, as the catalog shows the one in the way
 * already, a built-in or one made from a URL: its ID and its title, never
 * its server's URL.
 */
export const connectorExistsSchema = z.object({
  connector: z.string(),
  name: z.string().optional(),
});

export type ConnectorExists = z.infer<typeof connectorExistsSchema>;
