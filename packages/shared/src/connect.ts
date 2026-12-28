import { z } from "zod";

import type { AiProviderConnectApi } from "./ai-providers.ts";
import type { WebhookPost, WebhookOutcome } from "./app-webhooks.ts";
import type { OutboxedAuditEvent, OutboxRejected } from "./audit.ts";
import type {
  BrainSources,
  BrainSourcesHeld,
  BrainDeltaRequest,
  BrainDeltaResult,
  BrainSyncState,
} from "./brain-sync.ts";
import type { WebSearchRequest, WebOpenRequest } from "./capability.ts";
import type { ChannelApi } from "./channel-requests.ts";
import type { ConnectionPerson } from "./connection-person.ts";
import type {
  StartConnection,
  FinishConnection,
  FlowFinished,
  FinishInstall,
  InstallReturn,
  InstalledAccountsRequest,
  InstalledAccounts,
  StartInstall,
  SealChatSecret,
  SealedChatSecret,
  ConnectWithKey,
  Connected,
  WithdrawStartedReads,
  ConnectionSummary,
  OrganizationConnection,
  ConnectionAccess,
  ConnectionOwner,
  PersonalAccount,
  Disconnect,
  DisconnectPersonal,
  ErasePersonal,
  FlowReturn,
} from "./connections.ts";
import { attachmentBytesSchema } from "./connector-attachments.ts";
import type {
  CatalogLogo,
  CatalogRequest,
  Catalog,
  CatalogToolsRequest,
  CatalogTool,
  CatalogLogoRequest,
} from "./connector-catalog.ts";
import type {
  ConnectorContractRequest,
  ConnectorContract,
  ConnectorContractsRequest,
  ConnectionToolsRequest,
  ConnectionTool,
  OfferedAction,
  ActionShapeRequest,
  ActionShape,
  NativeOperationRequest,
  NativeOperation,
} from "./connector-contracts.ts";
import type {
  SyncEventSources,
  ConnectionEvent,
  OutboxedConnectorEvent,
  ConnectorEventsAck,
} from "./connector-events.ts";
import type {
  ConnectorToolsRequest,
  ConnectorTools,
  BlockConnectorTools,
  StandingToolChoice,
  ConnectionToolChoicesRequest,
  ConnectionToolChoices,
  SetToolChoices,
  AllowReadTools,
  SuiteToolsRequest,
  BlockSuiteTools,
} from "./connector-tools.ts";
import type {
  CheckServer,
  ServerCheck,
  FindServer,
  ServerSearch,
  ConnectorRequest,
  ConnectorSuggestion,
  SuggestionState,
  SuggestedServer,
  ProposeConnectorVersion,
  ProposedConnectorVersion,
  ApproveConnectorVersion,
  WithdrawConnectorVersion,
} from "./connectors.ts";
import { defineErrorFamily, isExpectedError } from "./errors.ts";
import type { CodedError } from "./errors.ts";
import type {
  HeldIn,
  PendingAction,
  HeldRequest,
  HeldCallRequest,
  HeldCall,
  HeldOutcomeRequest,
  HeldOutcome,
  EndedRuns,
  BindingDropRequest,
  ConfirmAction,
  DeclineAction,
  UnwaitedRequest,
  DeclineChatActions,
  RefuseConfirmation,
} from "./held-actions.ts";
import { connectionIdSchema, identifierSchema } from "./ids.ts";
import type { PackageRegistryApi } from "./packages.ts";
import { permissionActionSchema } from "./permissions.ts";
import type { ToolClass, RequireClassRights } from "./tool-classes.ts";
import type {
  UnknownOutcomeCursor,
  UnknownOutcome,
  UnknownOutcomeListing,
  UnknownOutcomeRequest,
  ResolveOutcome,
  RefuseResolution,
} from "./unknown-outcomes.ts";

/**
 * One call from core to connect, over the service binding: an action on a
 * connection, with the capability core made for exactly this call.
 */
export const connectCallSchema = z.strictObject({
  /** Checked on its own, so a call without one is refused for that. */
  capability: z.unknown().optional(),
  connectionId: connectionIdSchema,
  resource: identifierSchema.optional(),
  action: permissionActionSchema,
  input: z.json(),
  /**
   * Required for a workflow run's side effects: a repeat returns the
   * stored result. A side effect a person is there for (from chat, or from
   * a person using an App) needs none: connect makes one as it holds it.
   */
  idempotencyKey: identifierSchema.optional(),
  /**
   * The stamp core recorded for a workflow run's mail (core's
   * workflows/mail-stamps.ts), never in the input App code writes: connect
   * gives it to a native connector's side effect (`stampMetaKey`), whose
   * mail carries it as a header, so the copy a watched mailbox receives
   * names the run that sent it. Kept with a held action, so it goes out
   * with it once its person confirms.
   */
  stamp: z
    .string()
    .regex(/^[0-9a-f]{32}$/u)
    .optional(),
  /**
   * The bytes of the files the input attaches, by SHA-256 (GRA-887): core
   * resolves a workflow's files and sends them here, beside an input that
   * names each by digest only. Connect checks them against the input's
   * digests, hands them to the connector's tool, and keeps none: a held
   * action stores the digests, and its bytes are sent again with the
   * confirmation (`confirmActionSchema`). Never in App or agent code's
   * hands: only core's workflow host sets it.
   */
  attachments: attachmentBytesSchema.optional(),
  /**
   * Of the web addresses `input` names (the runtime's `webAddressesIn`),
   * those the chat's person typed in the chat, as core finds them: on a
   * call of a chat's agent whose input names any, empty when they typed
   * none. Connect holds a read of a remote server that names any other for
   * the person, as a visit (calls/call.ts `visitsOf`).
   */
  typedAddresses: z.array(z.string().min(1)).optional(),
});

export type ConnectCall = z.infer<typeof connectCallSchema>;

/**
 * The tenant a directory's connection starts with to be connected for any
 * organization: the one the admin signs in to, which its ID token names.
 */
export const anyTenant = "any";

/** What an action returns. */
export interface ConnectResult {
  /**
   * The action's output, as JSON text: a type for any JSON value is too deep
   * for the RPC types to follow.
   */
  output: string;
  /**
   * The IDs of the resources the action read (messages, files, events), as
   * its connector names them, so callers can label what they build from the
   * output. Empty when a native connector names none; a connector's tool
   * that names none is known by its connector and tool instead
   * (`linear/list_issues`).
   */
  provenance: string[];
  /**
   * Set when core may keep `output` as a source in the Brain: a native
   * connector's as the source of the one item `provenance` names
   * (GRA-1730). Only on a read connect carried out just now (no side
   * effect, never held, never a stored answer), from a connection whose
   * provider's terms allow copies, and only when its server named the
   * items it read. Absent, nothing of the call is kept.
   */
  keep?: true;
  /**
   * Set when connect held the call for the person it acts for to confirm
   * (a side effect from chat, from a person using an App, or from a turn
   * nobody was there for): nothing was done yet, so `output` is the
   * JSON text `"null"` and `provenance` is empty. A repeat with the same
   * idempotency key finds the same held action until it is decided, and
   * the action's answer once it ran; a repeat of a call without a key
   * finds the same held action while it waits, and is held as a new one
   * once that is decided.
   */
  pending?: PendingReference;
}

/** A held action, as the call connect held returns it. */
export interface PendingReference {
  id: string;
}

/**
 * Sending an App's events to a company's webhooks (connect's
 * network/webhooks.ts).
 */
export interface WebhookApi {
  /**
   * POSTs one delivery core signed (`WebhookPost`) to its URL, checked
   * again (`webhookTargetOf`), following no redirect, within
   * `appWebhookLimits.timeoutMs`; audited, by its origin and status only.
   */
  webhookPost: (post: WebhookPost) => Promise<WebhookOutcome>;
}

export interface WebSearchHit {
  title: string;
  url: string;
  host: string;
  excerpt: string;
  publishedAt?: string;
  /** Where its site's icon is: a public https address, not fetched yet. */
  icon?: string;
}

/** One public web page, as text. */
export interface WebPageText {
  url: string;
  host: string;
  title: string;
  /** The page as Markdown, from its start: all of it, or as much as connect gives of one. */
  text: string;
  /** How many characters the whole page has. */
  length: number;
}

/**
 * What core reaches in connect, over the `CONNECT` service binding: the
 * npm registry among the rest (`PackageRegistryApi`), the chat platforms
 * (`ChannelApi`) and company webhooks (`WebhookApi`).
 */
export interface ConnectApi
  extends PackageRegistryApi, ChannelApi, AiProviderConnectApi, WebhookApi {
  webSearchPolicy: () => Promise<string | null>;
  webSearch: (request: WebSearchRequest) => Promise<WebSearchHit[]>;
  /** Opens the one page at `request.url`, never a link on it. */
  webOpen: (request: WebOpenRequest) => Promise<WebPageText>;
  /**
   * The icon of a page a search found, by its address as core signed it
   * (`signWebIcon`). `null` where that isn't one connect may fetch, or what
   * comes isn't an image connect serves (`catalogLogoTypes`, size-capped).
   */
  webIcon: (token: string) => Promise<CatalogLogo | null>;
  call: (call: ConnectCall) => Promise<ConnectResult>;
  /**
   * The provider URL to send the person's browser to, and whether connect
   * sent its provider back through the relay (`callbackOrigin`), whose
   * state core then relays: never for a connector served by an MCP
   * server, whose client is registered with the origin's own callback.
   */
  startConnection: (
    request: StartConnection
  ) => Promise<{ url: string; relayed: boolean }>;
  /**
   * Finishes a flow the same person started: the new connection, or the
   * one that needed connecting again (`needs_reauth`) and holds the account
   * the flow came back with, which keeps its ID and its permissions. That
   * one only for its owner, or, if shared, an admin; anyone else, or any
   * other connection holding the account, is `connection.already_connected`.
   */
  finishConnection: (request: FinishConnection) => Promise<FlowFinished>;
  /**
   * Finishes the way back from installing Grasp's app that a flow's finish
   * sent its person on (`FlowFinished.install`): spends its state, then
   * counts the app's installations again with the connection's token. The
   * connection stays as it is whatever the count says.
   */
  finishInstall: (request: FinishInstall) => Promise<InstallReturn>;
  /**
   * Where Grasp's app at the vendor of `connectionId` is installed, read
   * now with the connection's token; null where its built-in lists no
   * accounts, Grasp's app didn't sign it in, the deployment names no
   * install page, or it isn't active. Only for whoever may manage it.
   */
  installedAccounts: (
    request: InstalledAccountsRequest
  ) => Promise<InstalledAccounts | null>;
  /**
   * The install page of Grasp's app at the vendor of `connectionId`, with a
   * state that brings its person back through the relay as a flow's
   * install leg does (`FlowFinished.install`), to add or change where it is
   * installed. Only for whoever may manage it, and only where
   * `installedAccounts` reads its accounts.
   */
  startInstall: (request: StartInstall) => Promise<{ url: string }>;
  sealedChatSecret: (
    binding: Pick<SealChatSecret, "userId" | "chatId" | "callId" | "target">
  ) => Promise<SealedChatSecret | undefined>;
  sealChatSecret: (request: SealChatSecret) => Promise<SealedChatSecret>;
  /**
   * Connects an app that signs in with an API key, once the app accepted
   * the key: the new connection, or the one that needed connecting again
   * and holds the same account, as `finishConnection` has it.
   */
  connectWithKey: (request: ConnectWithKey) => Promise<Connected>;
  /**
   * Takes back, as the system, the Reads connecting started the new native
   * connection `connectionId` with for its tools of `classes`: those core
   * found changed while it connected (tool-classes.ts
   * `withdrawReadsChangedSince`), which the classes it sent no longer
   * say. Only a Read: a choice made since otherwise stays. One counted
   * `connection.tool.chosen` (`withdrawn`), none when it took back none.
   */
  withdrawStartedReads: (
    request: WithdrawStartedReads
  ) => Promise<{ withdrawn: number }>;
  /** The person's own connections and the shared ones. */
  listConnections: (person: ConnectionPerson) => Promise<ConnectionSummary[]>;
  /**
   * Every connection that isn't disconnected, for core's staff-only admin
   * snapshot: nothing in it is a token or a URL.
   */
  organizationConnections: () => Promise<OrganizationConnection[]>;
  /**
   * As `connectionOwners`, without the accounts and the tools' classes, for
   * up to `connectionAccessMax` IDs in one read.
   */
  connectionAccess: (
    connectionIds: readonly string[]
  ) => Promise<ConnectionAccess[]>;
  /**
   * Whose each of the connections `connectionIds` names is, disconnected
   * ones too: those that were ever registered, in no particular order.
   * Core checks against it that sharing an App reaches nobody who can't
   * read what the App read.
   */
  connectionOwners: (
    connectionIds: readonly string[]
  ) => Promise<ConnectionOwner[]>;
  /**
   * The classes of the tools of a connection to a connector made from a
   * URL, by the rules, from its server's tool list as it is now (read
   * again once the last read is stale): what core's class gate checks a
   * chat agent's call by. Empty for any other connection;
   * `connect.server_unavailable` when the list can't be read.
   */
  connectorToolClasses: (
    connectionId: string
  ) => Promise<Record<string, Exclude<ToolClass, "never">>>;
  /**
   * The tools each connection to a connector in `connectionIds` (at most
   * `connectionOwnersMax`) offers to ask for, by ID: those of its list as
   * connect keeps it that the rules class, answered at once. A list gone
   * stale or never read is read again after the answer, for the next ask.
   * Any other connection, an inactive one or an unknown ID is left out.
   */
  offeredConnectorTools: (
    connectionIds: readonly string[]
  ) => Promise<Record<string, string[]>>;
  /**
   * What adding the MCP server at `url` needs, for an admin, as it answers
   * now: its address checked as adding it checks it, and nothing kept but
   * the event.
   */
  checkServer: (request: CheckServer) => Promise<ServerCheck>;
  /**
   * The MCP server at one of the usual addresses under a website's domain,
   * for an admin, as it answers now: nothing kept but the event.
   */
  findServer: (request: FindServer) => Promise<ServerSearch>;
  /**
   * How many connections to a connector aren't disconnected, anyone's: for
   * an admin.
   */
  connectorAccounts: (request: ConnectorRequest) => Promise<number>;
  /**
   * Removes a connector made from a URL, for an admin, and disconnects
   * every connection to it, each as `disconnect` does; audited once. The
   * shared connections there were to it, by ID, each time it is asked:
   * nothing more happens to one already removed.
   */
  removeConnector: (request: ConnectorRequest) => Promise<{ shared: string[] }>;
  /**
   * Suggests a connector made from a URL to Grasp's catalog, or withdraws
   * that, for an admin, audited once when it changes: how it stands now.
   */
  setConnectorSuggested: (
    request: ConnectorSuggestion
  ) => Promise<SuggestionState>;
  /**
   * The servers suggested to Grasp's catalog that may still be, for core's
   * staff-only admin snapshot, oldest first: on the public internet, and
   * not served by a built-in of this release.
   */
  suggestedServers: () => Promise<SuggestedServer[]>;
  /**
   * The connector serving the MCP server at `url` (`mcpServerKey`), if any:
   * a built-in of this release, else one made from a URL; `null` when none
   * serves it or `url` is not a valid HTTP/HTTPS URL.
   */
  connectorAt: (url: string) => Promise<{ id: string; name: string } | null>;
  /**
   * A connector's tools for an admin (`ConnectorToolView`): each its
   * connections' lists hold now, by name, and each name blocked.
   */
  connectorTools: (request: ConnectorToolsRequest) => Promise<ConnectorTools>;
  /**
   * Blocks some of a connector's tools by name for every connection to it,
   * or lets them through again, for an admin, in one transaction; audited
   * once for the change, with how many it blocked and let through, never
   * for one that changes nothing.
   */
  blockConnectorTools: (request: BlockConnectorTools) => Promise<void>;
  /**
   * Keeps a version of a client connector a builder or an admin proposes,
   * numbered next among its connector's, once its code passes connect's
   * checks; audited. Nothing runs it until an admin approves it.
   */
  proposeConnectorVersion: (
    request: ProposeConnectorVersion
  ) => Promise<ProposedConnectorVersion>;
  /**
   * Approves a version that isn't live and makes it its connector's live
   * one, for an admin, while the connector is at the revision the page
   * showed; audited, with who proposed it and what it was approved from.
   */
  approveConnectorVersion: (request: ApproveConnectorVersion) => Promise<void>;
  /**
   * Withdraws a version: a proposed one by whoever proposed it or an
   * admin, an approved one by an admin, which leaves its connector with
   * no live version if it was the live one, while the connector is at the
   * revision the page showed; audited.
   */
  withdrawConnectorVersion: (
    request: WithdrawConnectorVersion
  ) => Promise<void>;
  /**
   * The choice of each tool of each connection to a connector or a native
   * suite in `connectionIds` (at most `connectionOwnersMax`), by
   * connection, then tool (GRA-2383), as it stands now
   * (`StandingToolChoice`). A tool with none is absent: refused as Never
   * is. Unknown IDs are left out.
   */
  toolChoices: (
    connectionIds: readonly string[]
  ) => Promise<Record<string, Record<string, StandingToolChoice>>>;
  /**
   * Each tool of a connection to a connector or a native suite with its
   * choice (`ConnectionToolChoice`), for whoever sets them: an admin for a
   * shared connection, its owner for a personal one.
   */
  connectionToolChoices: (
    request: ConnectionToolChoicesRequest
  ) => Promise<ConnectionToolChoices>;
  /**
   * Sets what some tools of a connection to a connector or a native suite
   * may do when the chat's agent calls them, all or none: an admin for a
   * shared connection, its owner for a personal one; audited once for a
   * change, with how many tools it changed, never for one that changes
   * nothing, and once for a refusal. Read only for a tool that only reads
   * (`connection.tool_not_read_only`) and isn't paid
   * (`connection.tool_paid`); Read or Write never for one an
   * admin blocked (`connect.tool_blocked`), nor for a suite tool whose
   * class core found off (`connection.tool_class_off`).
   */
  setToolChoices: (request: SetToolChoices) => Promise<void>;
  /**
   * Allows as Read every tool of a connection to a connector or a native
   * suite that only reads, isn't paid, nobody chose for yet and no admin
   * blocked, but `except`, for whoever sets its choices; one audited
   * change. How many it wrote.
   */
  allowReadTools: (request: AllowReadTools) => Promise<{ allowed: number }>;
  /**
   * A native suite's tools for an admin (`ConnectorToolView`), as this
   * release declares them, each with its class and whether it is blocked.
   */
  suiteTools: (request: SuiteToolsRequest) => Promise<ConnectorTools>;
  /**
   * Blocks some of a native suite's tools by name for every connection to
   * it, or lets them through again, for an admin, in one transaction: no
   * choice allows a blocked one, and every call of it is refused before
   * anything goes out. Audited once for the change, with how many it
   * blocked and let through, never for one that changes nothing.
   */
  blockSuiteTools: (request: BlockSuiteTools) => Promise<void>;
  /**
   * The suite accounts the person `userId` connected as their own,
   * disconnected ones too, as connect verified them (`PersonalAccount`):
   * what core counts them as a reader of where it copies who may read an
   * item, while connected and recently confirmed, and what their erasure
   * forgets (GRA-1761).
   */
  personalAccounts: (userId: string) => Promise<PersonalAccount[]>;
  /**
   * Reads, with each person's own token, the groups of the personal suite
   * connections whose token was minted since their last read, or whose
   * read is under way (connect's sync/reader-groups.ts), sending at most
   * `requests` requests to the providers and starting no turn once it made
   * `queries` D1 queries: core's clock asks every minute, with its shares
   * of the platform's limits. Nothing of the connections `paused` people
   * own, core's suspended members (GRA-2143). How many reads became whole.
   */
  readReaderGroups: (request: {
    requests: number;
    queries: number;
    paused: string[];
  }) => Promise<{ read: number }>;
  /**
   * Asks the connections whose grant lacks the rights of `classes`, those
   * an admin just turned on, to be connected again (`needs_reauth`), in
   * place. How many it asked.
   */
  requireClassRights: (
    request: RequireClassRights
  ) => Promise<{ reconnect: number }>;
  /**
   * Deletes the connection's tokens, revoking them at the provider where it
   * can (`revoked`); the connection takes no more calls.
   */
  disconnect: (request: Disconnect) => Promise<{ revoked: boolean }>;
  /**
   * Disconnects every personal connection of someone an admin removed from
   * the organization, as `disconnect` does each one, spends the flows they
   * still have open and deletes their personal AI key. Admins only, or core itself (`person` null); core
   * calls it only for people it removed. Returns how many it stopped.
   */
  disconnectPersonal: (
    request: DisconnectPersonal
  ) => Promise<{ disconnected: number }>;
  /**
   * Erases everything of a person's in connect, for core only, once an
   * admin erased someone they removed (GRA-903): their personal
   * connections disconnected again first, then emptied of who their
   * accounts were, with what calls through them returned and changed, and
   * their flows and held actions. Safe to ask again. Answers how many of
   * their connections it emptied.
   */
  erasePersonal: (request: ErasePersonal) => Promise<{ connections: number }>;
  /**
   * Marks a person's erasure begun and deletes their personal AI key.
   * Connect makes nothing of theirs again, a flow under way included
   * (its insert refuses them). For core only, first of all in the erasure
   * (core's organization/erasure/person-erasure.ts `identity`), before it reads their accounts.
   * `erasePersonal` marks it too. Safe to ask again.
   */
  beginErasure: (request: ErasePersonal) => Promise<void>;
  /**
   * Spends a flow that came back but can't finish (no session, say), so its
   * code can't be brought back to finish it later.
   */
  abandonFlow: (state: string) => Promise<void>;
  /**
   * Where a live flow the same person started was going back to (its
   * `returnTo`), read before finishing it: a flow that then fails still
   * returns them to the page they started from, with why. Nothing for a
   * flow that isn't theirs, isn't live, or isn't one; it is only read.
   */
  flowReturn: (request: FlowReturn) => Promise<string | undefined>;
  /**
   * The catalog: the native providers, then the connectors. With
   * `suggestions`, which core asks only for an admin on a deployment
   * Grasp's admin reads, a connector that may be suggested to Grasp's
   * catalog says whether it is and the address that sends
   * (`CatalogEntry.suggestedAt`, `address`); without it, never.
   */
  catalog: (request?: CatalogRequest) => Promise<Catalog>;
  /**
   * One catalog entry's tools, or `connect.catalog_entry_not_found` for
   * anything `catalog` doesn't list.
   */
  catalogTools: (request: CatalogToolsRequest) => Promise<CatalogTool[]>;
  /**
   * One catalog entry's logo, fetched and checked: a connector made from
   * a URL uses Logo.dev with the server's public domain. `null` when
   * the catalog lists none for it, or
   * the one fetched isn't an image connect serves (`catalogLogoTypes`,
   * size-capped) or doesn't come.
   */
  catalogLogo: (request: CatalogLogoRequest) => Promise<CatalogLogo | null>;
  /**
   * The generated contract `contract` names as the connection
   * `connectionId` serves it now, each action with the JSON Schemas of its
   * input and output. A native connection serves `<connector>.<family>@1`,
   * its connector's actions of that family, read from the release's
   * manifests: nothing is loaded and no token is read. A connection to a
   * connector serves `connector.<connector>@1`, its server's tools as it
   * lists them now. Without `connectionId`, a native contract as this
   * release describes it. `connect.contract_not_found` for
   * any other contract, or one with no actions it can serve;
   * `connect.server_unavailable` when a connector's server can't be
   * reached to read it.
   */
  connectorContract: (
    request: ConnectorContractRequest
  ) => Promise<ConnectorContract>;
  /**
   * The IDs of the generated contracts connection `connectionId` could
   * serve, by its kind alone: a native connection its connector's
   * families, a connection to a
   * connector made from a URL its connector's; none for one that is gone.
   * Nothing is loaded and no server is asked: `connectorContract` reads
   * each as it is served now.
   */
  connectorContracts: (request: ConnectorContractsRequest) => Promise<string[]>;
  /**
   * The tools a call of connection `connectionId` may name, each with its
   * description and schemas: a native connection's as its connector's
   * manifest in this release has them; a connector's, in full for
   * `actions` alone, as its server lists them now, else as connect keeps
   * them, at once (a stale list is read again after). None for any other
   * connection, or one that is gone; `connect.server_unavailable` when a
   * connector's list can't be read for `actions`.
   */
  connectionTools: (
    request: ConnectionToolsRequest
  ) => Promise<ConnectionTool[]>;
  /**
   * The actions a workflow of `person`'s could call: every action of the
   * native apps the catalog lists, as this release describes them,
   * connected or not, and those each active shared connection to a
   * connector offers, by its list as kept (a stale one is read again
   * after): never their own connection's to one, whose list is theirs. Never one an admin blocked, or one Grasp never runs. Which
   * apps core offers is core's to decide.
   */
  offeredActions: (person: ConnectionPerson) => Promise<OfferedAction[]>;
  /**
   * Whether an action of a connection only reads, the input properties it
   * takes and the connection's provider (`ActionShape`), by the rules a
   * call of it goes by. `connect.action_not_found` for one the connection
   * doesn't allow; `connect.server_unavailable` when a connector's server
   * can't be reached to list its tools.
   */
  actionShape: (request: ActionShapeRequest) => Promise<ActionShape>;
  /**
   * The native connector action of this release whose tool is
   * `request.tool` and whose generated input and output JSON Schemas are
   * exactly `request`'s, canonically compared: what lets a host catalog
   * contract describe an operation by JSON Schema, every pattern in it
   * then one a connector reviewed in this repository makes (GRA-982).
   * Read from the release's manifests alone. `connect.contract_not_found`
   * when no native action is exactly that; never a connector's tool.
   */
  nativeOperation: (
    request: NativeOperationRequest
  ) => Promise<NativeOperation>;
  /**
   * The held actions waiting for `person` that were held where `heldIn`
   * says, newest first (at most 200, of those alone): in Grasp, or in a
   * chat app's conversation (`chatApp` on the capability).
   */
  listPendingActions: (
    person: ConnectionPerson,
    heldIn: HeldIn
  ) => Promise<PendingAction[]>;
  /** One held action waiting for the person, or `null`. */
  pendingAction: (request: HeldRequest) => Promise<PendingAction | null>;
  /**
   * Which call a held action was, for the chat whose agent asked for it,
   * by the ID its call was answered with: `connect.pending_not_found` for
   * any other chat, agent or person, as for an ID there never was, and for
   * an action held under a key of its caller's.
   */
  heldCall: (request: HeldCallRequest) => Promise<HeldCall>;
  /**
   * How a held call ended, for a caller core authorised for that call as
   * it would be now: its capability is checked as any call's. Recorded as
   * a call.
   */
  heldOutcome: (request: HeldOutcomeRequest) => Promise<HeldOutcome>;
  /**
   * Drops the inputs connect keeps of the calls of unknown outcome of the
   * workflow runs `runs`, which have ended for their retention (core's
   * src/workflows/retention.ts). Dropping again drops nothing.
   */
  dropForEndedRuns: (request: EndedRuns) => Promise<void>;
  /**
   * Drops every held action an App's calls made through resource binding
   * `bindingId`, once core revoked or replaced it, or that any subject's
   * calls made under connection permission `permissionId`, once core
   * revoked it: none of them could run. Recorded as
   * `connection.action.dropped`, reason `binding.revoked` or
   * `permission.revoked`.
   */
  dropForBinding: (request: BindingDropRequest) => Promise<void>;
  /**
   * Drops one held action of `person`'s that came through a resource
   * binding core refused to confirm because the binding no longer serves
   * it. Its key stays free. Recorded, reason `binding.stale`.
   */
  dropStaleBinding: (request: HeldRequest) => Promise<void>;
  /**
   * Runs a held action its person confirmed: only with the capability core
   * signed for confirming it, and only for that person.
   */
  confirmAction: (request: ConfirmAction) => Promise<ConnectResult>;
  /** Drops a held action its person declined. */
  declineAction: (request: DeclineAction) => Promise<void>;
  /**
   * Declines a held action of the person `userId` names that nothing of
   * core's waits on any more (its turn ended, a hold core couldn't keep, a
   * press on a chat's card for a call no step holds), recorded as core's
   * own decline: whether this declined it. One already gone was decided,
   * and recorded, meanwhile: this records nothing of it. Another person's
   * is refused, and recorded as refused.
   */
  declineUnwaited: (request: UnwaitedRequest) => Promise<boolean>;
  /**
   * Declines every held action of one chat waiting for the person, each
   * recorded as `declineAction` records it, however many there are (a
   * chat being deleted): how many it declined.
   */
  declineChatActions: (request: DeclineChatActions) => Promise<number>;
  /**
   * The calls of unknown outcome that acted for `person`, newest first (at
   * most 200 a page, the next `before` the last one's cursor), those
   * connect may still recover on its own included.
   */
  listUnknownOutcomes: (
    person: ConnectionPerson,
    before?: UnknownOutcomeCursor
  ) => Promise<UnknownOutcome[]>;
  /**
   * Every person's calls of unknown outcome, newest first, paged as
   * `listUnknownOutcomes` is, as an admin sees them: for `admin`, one of
   * the organization's admins as core read them now; refused to anyone
   * else.
   */
  listAllUnknownOutcomes: (
    admin: ConnectionPerson,
    before?: UnknownOutcomeCursor
  ) => Promise<UnknownOutcomeListing[]>;
  /** One call of unknown outcome of the person's, or `null`. */
  unknownOutcome: (
    request: UnknownOutcomeRequest
  ) => Promise<UnknownOutcome | null>;
  /**
   * Resolves a call of unknown outcome its person resolved: only with the
   * capability core signed for that resolution, and only for that person.
   * Recorded as `connection.call.resolved`.
   */
  resolveOutcome: (request: ResolveOutcome) => Promise<void>;
  /** Records a resolution core refused before it reached connect. */
  refuseResolution: (request: RefuseResolution) => Promise<void>;
  /**
   * Records a confirmation core refused before it reached connect (the
   * permission is gone, the person has left, the context is invalid): the
   * held action keeps waiting.
   */
  refuseConfirmation: (request: RefuseConfirmation) => Promise<void>;
  /**
   * The oldest audit events connect recorded that core hasn't acknowledged,
   * but those `held` names by ID (those core holds within a drain: an
   * erasure it could not finish yet; none by default), in the order they
   * were stored, at most `auditOutboxTakeMax`. Taking removes nothing:
   * events core took but didn't acknowledge are taken again, so core
   * appends each at least once, and the log keeps it once.
   */
  takeAuditEvents: (held?: readonly string[]) => Promise<OutboxedAuditEvent[]>;
  /**
   * Settles taken events by ID: removes those core appended to the audit
   * log, and moves those the log can't take to `audit_outbox_rejected`,
   * with why. At most `auditOutboxTakeMax` in all; IDs already settled are
   * ignored.
   */
  ackAuditEvents: (
    appended: readonly string[],
    rejected?: readonly OutboxRejected[]
  ) => Promise<void>;
  /**
   * Listens for events where `listeners` say, and only there: starts
   * listening where it didn't, stops where no listener is left, then reads
   * what changed at the sources that are due, into the event outbox. Core
   * sends every listener each time, so a workflow removed, a version made
   * current without the trigger, or a permission revoked stops its
   * listening at the next call. A declared event's or sync's poll the
   * vendor refuses marks its connection for connecting again by the rule
   * of a refused call, weighed by `classesOn`.
   */
  syncEventSources: (request: SyncEventSources) => Promise<void>;
  /**
   * The events connection `connectionId` reports, by type: for a native
   * connection, connect's own types for its provider and those its
   * release connector declares; none for any other connection, or an
   * unknown ID. Core reads it as a connector trigger is created, and keeps
   * the event's action and description on the trigger.
   */
  connectionEvents: (connectionId: string) => Promise<ConnectionEvent[]>;
  /**
   * Whether connect would listen for event `type` on `part` of connection
   * `connectionId` (null: all of it): the connection reports the type,
   * and the type's events may come from that part, by connect's own rule
   * of what each type reads (a mailbox, a drive; for a sync, a place an
   * admin picked where its places are picked). Core asks it as a
   * trigger or an approval names a part, so neither is accepted where
   * connect would never listen.
   */
  listensOn: (
    connectionId: string,
    type: string,
    part: string | null
  ) => Promise<boolean>;
  /**
   * The connector events due for delivery to workflows, never one of the
   * Brain's pages (`takeBrainPages`): the oldest whose triggers haven't
   * started, at most `connectorEventsTakeMax`, then as many at most whose
   * routing core put off (`triggered`), each connection's oldest first.
   * Taking removes nothing: core settles them with
   * `ackConnectorEvents`.
   */
  takeConnectorEvents: () => Promise<OutboxedConnectorEvent[]>;
  /** Settles taken events; IDs already settled are ignored. */
  ackConnectorEvents: (ack: ConnectorEventsAck) => Promise<void>;
  /**
   * Reads the release syncs of Brain items core takes (`syncs`) on
   * `connections` for the Brain, and only there: starts a source of each
   * where connect's rules let it (a sync of the whole connection, or a
   * place an admin picked on a shared one), stops every other Brain source
   * in the call's ID range and polls the sources due, each once, after
   * the last range. Core names every connection and sync in that range,
   * so one it no longer names stops at this call, its pages waiting in
   * the outbox with it, as each place core names
   * as dropped does. Never a workflow's source, nor its events. Answers
   * the picks core's copy follows, and the dropped places it still reads.
   */
  syncBrainSources: (sources: BrainSources) => Promise<BrainSourcesHeld>;
  /**
   * Bounded on-demand delta poll of one person's own mail/calendar Brain
   * sources: wakes quiet sources (respecting rate limits and error backoff),
   * polls up to one page per eligible source, and returns the waiting Brain
   * pages for those connections and syncs alone.
   */
  syncBrainDelta: (request: BrainDeltaRequest) => Promise<BrainDeltaResult>;
  /**
   * Where each source of the Brain's stands, in one call
   * (`BrainSyncState`): of every connection, for the staff's view of the
   * Brain (core's brain/sync/staff-view.ts `syncForStaff`), or of `connections`
   * alone, for their owner's Home. Never a workflow's source, nor one of
   * a disconnected connection.
   */
  brainSyncStates: (
    connections?: readonly string[]
  ) => Promise<BrainSyncState[]>;
  /**
   * The oldest events of the Brain's sources' pages that are due, at most
   * `connectorEventsTakeMax`, never a workflow's. Taking removes nothing:
   * core settles them with `ackBrainPages`, and the ack of a page's last
   * event commits the page.
   */
  takeBrainPages: () => Promise<OutboxedConnectorEvent[]>;
  /**
   * Settles taken events of the Brain's; IDs settled already, or a
   * workflow's, are ignored. The Brain puts no event off, so an ack naming
   * any `triggered` or `expired` is refused.
   */
  ackBrainPages: (ack: ConnectorEventsAck) => Promise<void>;
}

/** Why connect refused or couldn't finish a call, other than its capability. */
export const connectErrors = defineErrorFamily({
  "connect.invalid":
    "That isn't a valid call: an action name, JSON input and options.",
  /** A mail tool's mailbox named by an alias or an ID: only an address is one. */
  "connect.mailbox_not_address":
    "Name the mailbox by its email address, such as name@company.com, and call again: an alias such as me, or an ID, isn't taken, so nothing was done.",
  /** Or it can't be used here: not offered to this chat, or not its person's. */
  "connect.connection_not_found":
    "This connection no longer exists, or it can't be used here.",
  /**
   * Its catalog entry isn't offered (`ConnectionsApi.setOffered`), whoever
   * calls: an admin turned Team access off on its page.
   */
  "connect.not_offered":
    "This connector is turned off for your company, so nothing was done. An admin can turn on Team access on its page under Connectors.",
  "connect.connection_inactive":
    "This connection stopped working and needs to be connected again.",
  "connect.not_owner":
    "This is someone's personal connection: only calls for its owner can use it.",
  "connect.action_not_found": "This connection has no such action.",
  "connect.contract_not_found":
    "This connection doesn't serve that contract: it isn't a connection of that connector, or it has no such actions to serve.",
  "connect.input_too_large": "This call's input is too large.",
  "connect.answer_too_large":
    "This call's answer is larger than connect reads: ask for less, such as a smaller page or fewer fields.",
  "connect.resource_out_of_scope":
    "This call reaches beyond the one resource it may use.",
  "connect.idempotency_key_required":
    "This action has a side effect, so it needs an idempotency key.",
  "connect.read_only":
    "This call may only read, and this action may change something, so it wasn't run.",
  "connect.idempotency_conflict":
    "This idempotency key was already used with a different input.",
  "connect.answer_not_kept":
    "A call with this idempotency key already ran, but its answer is no longer kept, so it won't run again.",
  "connect.call_in_progress":
    "A call with this idempotency key is still running. Try again shortly.",
  "connect.outcome_unknown":
    "A call with this idempotency key was interrupted after it was sent, so it may or may not have taken effect. It won't be sent again blindly: where its connector can find what it did, or can't do it twice, trying again later (after `retryAfterSeconds`, when given) recovers it; otherwise check the outside system to see whether it did.",
  "connect.resolved_done":
    "A call with this idempotency key was interrupted after it was sent, and the person it acted for said it took effect: it won't be sent again, and what it returned isn't known.",
  "connect.resolved_not_done":
    "A call with this idempotency key was interrupted after it was sent, and the person it acted for said it didn't take effect: it may be sent once more, with the same input.",
  /**
   * What the call sent is no longer kept, so nobody can read what saying
   * it didn't happen would let go out again: only that it happened can be
   * said.
   */
  "connect.outcome_not_kept":
    "What was sent is no longer kept, so you can only confirm that it happened.",
  /** It was resolved or recovered, or it isn't the caller's. */
  "connect.outcome_not_found":
    "This no longer needs your answer: it was already sorted out.",
  /**
   * The tool said it failed (`details.output` holds what it said), or
   * connect failed unexpectedly once it took the call (`markTaken`, no
   * output). It may have done part of it.
   */
  "connect.action_failed": "This action didn't work.",
  /** It was confirmed or declined, or it isn't the caller's. */
  "connect.pending_not_found":
    "This is no longer waiting for you: it was already confirmed or declined.",
  /** It waited past the end of the day it was asked on. */
  "connect.pending_expired":
    "This action expired at the end of the day, so nothing was done. Ask for it again.",
  "connect.pending_changed":
    "This action changed since you saw it, so nothing was done. Look at it again.",
  /** A file it attaches was deleted, or isn't the same. */
  "connect.files_changed":
    "The attached files changed since you saw them, so nothing was done. Look at it again.",
  /**
   * The person it acts for declined it, or it was dropped when its
   * connection or person went.
   */
  "connect.declined": "This action was declined or dropped, so it won't run.",
  "connect.connection_changed":
    "This connection now uses a different account than when this was asked, so nothing was done. Ask for it again.",
  /** Its server didn't take the call, or no longer serves the connection. */
  "connect.server_unavailable":
    "The service couldn't take this, so nothing was done. Try again later, and contact Grasp support if it keeps happening.",
  /**
   * The connection is paused: its vendor asked Grasp to slow down, or a
   * login it keeps was turned away in a way the vendor doesn't call a
   * refusal, which waits longer each time, up to an hour. Its details
   * name the wait, `retryAfterSeconds`.
   */
  "connect.rate_limited":
    "This connection is paused for a while, so nothing was sent. Try again later, or connect it again if it keeps happening.",
  /**
   * A connector's server no longer speaks the protocol version its tool
   * was read in: the call isn't tried in another, and its tool list is
   * read again, so trying again works.
   */
  "connect.server_changed":
    "The service changed how it talks to Grasp, so nothing was done. Try again.",
  /** A connector's server speaks no version of MCP that Grasp does. */
  "connect.server_unsupported":
    "This service works in a way Grasp doesn't support yet, so nothing was done. Connecting it again won't help: contact Grasp support.",
  "connect.catalog_entry_not_found": "This connector isn't available.",
  /**
   * The class of action is off: for a Microsoft 365 or Google Workspace
   * tool, off for everyone, so Grasp asks the suite for none of its
   * rights. An admin turns it on under Connectors, on Microsoft 365 or
   * Google Workspace, under Permissions Grasp asks for (core's
   * connections/tool-classes.ts tells the agent which). A turn nobody was there
   * for never sends a message to other people, whatever is on.
   */
  "connect.class_off":
    "Your company hasn't turned on the permission this action needs, so it wasn't done. An admin can turn it on under Connectors, on Microsoft 365 or Google Workspace.",
  /**
   * A tool of an app its admin didn't allow, or set to Never (each tool's
   * Never, Read or Write, on the app's page under Connectors), or one
   * Grasp doesn't know, which no admin can allow.
   */
  "connect.class_unknown":
    "This action isn't allowed in Grasp, so it wasn't done. An admin can choose which actions are allowed on the service's page under Connectors.",
  /**
   * The app now describes it as another kind than when it was checked, or
   * its choice on the connection changed while the call was on its way.
   */
  "connect.class_changed":
    "This action changed since Grasp checked it, so it wasn't done. Try again.",
  "connect.tool_blocked":
    "This action is blocked for your company, so it wasn't done.",
  /**
   * The chat's agent called a tool of a connection to a connector or a
   * native suite whose choice is Never, or that nobody chose yet
   * (GRA-2383): an admin chooses for a shared connection, its owner for a
   * personal one, on the connection's page under Connectors.
   */
  "connect.tool_off":
    "This action isn't allowed on this connection yet, so it wasn't done. Whoever manages the connection can allow it on its page under Connectors: an admin for a shared connection, its owner for a personal one.",
  /** It is set to Read, and it may change something now. */
  "connect.tool_not_read_only":
    "This action is set to Read, but it can change something, so it wasn't done. Whoever manages the connection can set it to Write on its page under Connectors.",
  /** It is set to Read, and its connector declares it paid now. */
  "connect.tool_paid":
    "Each use of this action costs your company money, and it isn't set to ask first, so it wasn't done. Whoever manages the connection can set it to Write on its page under Connectors, so that it asks each time.",
  /** Whatever is allowed. */
  "connect.never":
    "Grasp never deletes, shares, forwards, changes rules or settings, or makes payments, so this wasn't done.",
  "connect.mailbox_not_pointed":
    "This isn't your mailbox and you haven't been given access to it through Grasp, so nothing was done. An admin can give you access.",
});

/**
 * An error of a held action's confirmation that came after connect took the
 * action (`confirmAction`), so it no longer waits and it failed: marked in
 * its details, which cross RPC with it. A refusal before connect took it,
 * which leaves it waiting, never is. Only a confirmation that took the
 * action tells anyone it failed, so a refused one racing it can't. An
 * unexpected error goes as `connect.action_failed`, marked too, so every
 * failure after the take reaches core marked; its internals stay with
 * connect, which logs them.
 */
export const markTaken = (error: unknown): CodedError => {
  const coded = isExpectedError(error)
    ? error
    : connectErrors.create("connect.action_failed");
  coded.details = { ...coded.details, taken: true };
  return coded;
};

/** Whether `error` is one `markTaken` marked. */
export const wasTaken = (error: unknown): boolean => {
  if (typeof error !== "object" || error === null) {
    return false;
  }
  const details: unknown = Reflect.get(error, "details");
  return (
    typeof details === "object" &&
    details !== null &&
    Reflect.get(details, "taken") === true
  );
};

/** Home presses that send a teammate's approved reply, which its own page follows and settles. */
export const teammateMailPrefix = "teammate-mail:";

/** A private Home read, signed and audited as itself. It takes the same
 * permission as syncing the connected account's own Gmail inbox. */
export const homeSignatureRead = "gmail.users.me.signature.get";

export const homeReadPermission = (action: string): string =>
  action === homeSignatureRead ? "gmail.users.me.messages.list" : action;
