import { aiGrantHeader } from "@grasp-os/shared/ai-providers";
import type {
  AiProviderKey,
  AiProviderKeyCheck,
  AiProviderRoutes,
} from "@grasp-os/shared/ai-providers";
import type { WebhookOutcome } from "@grasp-os/shared/app-webhooks";
import type { OutboxedAuditEvent } from "@grasp-os/shared/audit";
import {
  capabilityErrors,
  verifyCapability,
} from "@grasp-os/shared/capability";
import type {
  CapabilityClaims,
  WebOpenRequest,
  WebSearchRequest,
} from "@grasp-os/shared/capability";
import type { ChannelSigningKeys } from "@grasp-os/shared/channel-keys";
import {
  clientConnectorIdSchema,
  confirmActionSchema,
  connectCallSchema,
  connectErrors,
  connectionErrors,
  declineActionSchema,
  heldOutcomeRequestSchema,
  markTaken,
} from "@grasp-os/shared/connect";
import type {
  BrainDeltaResult,
  BrainSourcesHeld,
  BrainSyncState,
  ActionShape,
  Catalog,
  CatalogLogo,
  CatalogTool,
  ConnectionTool,
  ConnectorContract,
  NativeOperation,
  OfferedAction,
  ConnectApi,
  ConnectCall,
  ProposedConnectorVersion,
  ConnectionAccess,
  ConnectionOwner,
  ConnectorTools,
  ServerCheck,
  ServerSearch,
  SuggestedServer,
  SuggestionState,
  ConnectionToolChoices,
  StandingToolChoice,
  PersonalAccount,
  ConnectionPerson,
  ConnectionSummary,
  OrganizationConnection,
  ConnectResult,
  Disconnect,
  RequireClassRights,
  DisconnectPersonal,
  RevocationByHand,
  RevocationsByHand,
  ErasePersonal,
  FinishConnection,
  FinishInstall,
  FlowFinished,
  FlowReturn,
  InstallReturn,
  HeldCall,
  HeldIn,
  HeldOutcome,
  OutboxedConnectorEvent,
  ConnectionEvent,
  PendingAction,
  StartConnection,
  Connected,
  ConnectWithKey,
  ToolClass,
  UnknownOutcome,
  UnknownOutcomeListing,
} from "@grasp-os/shared/connect";
import type {
  DirectoryConnection,
  DirectoryDeletedRead,
  DirectoryGroupRead,
  DirectoryGroupSearch,
  DirectoryLookup,
  DirectoryRead,
} from "@grasp-os/shared/directory";
import type {
  PlaceFile,
  PlaceItemsRead,
  PlacesConnection,
  PlacesRead,
} from "@grasp-os/shared/document-places";
import { isExpectedError } from "@grasp-os/shared/errors";
import type { ErrorPayload } from "@grasp-os/shared/errors";
import type { HrConnection, HrRead } from "@grasp-os/shared/hr";
import { errorFields, log, withoutQueryValues } from "@grasp-os/shared/log";
import type {
  NpmAdvisories,
  NpmMalwareReports,
  NpmMetadata,
} from "@grasp-os/shared/packages";
import type {
  PersonalConnectionPage,
  SyncPlaceChoices,
  SyncPlaces,
} from "@grasp-os/shared/sync";
import type {
  ClockRegistration,
  ClockTaskState,
} from "@grasp-os/workerflow/clock";
import { WorkerEntrypoint } from "cloudflare:workers";

import { checkAiProviderKey } from "./ai-key-check.ts";
import {
  aiProviderRoutes,
  listAiProviderKeys,
  removeAiProviderKey,
  saveAiProviderKey,
  updateAiProviderKey,
} from "./ai-provider-keys.ts";
import { ackAuditEvents, auditCall, takeAuditEvents } from "./audit.ts";
import type { CallOutcome, CallRecord } from "./audit.ts";
import {
  brainSyncStates,
  syncBrainDelta,
  syncBrainSources,
} from "./brain-sources.ts";
import {
  carryOut,
  connectionFor,
  endTakenUnknown,
  heldOutcome,
  requireHeldFiles,
} from "./call.ts";
import type { CallDone, CallProgress } from "./call.ts";
import { catalog, catalogTools } from "./catalog.ts";
import { keptChange } from "./changes.ts";
import { channelSigningKeys } from "./channel-keys.ts";
import { channelFetch } from "./channels.ts";
import { sealChatSecret, sealedChatSecret } from "./chat-secrets.ts";
import { requireClassRights } from "./class-rights.ts";
import {
  approveConnectorVersion,
  proposeConnectorVersion,
  withdrawConnectorVersion,
} from "./client-connectors.ts";
import { clock } from "./clock.ts";
import {
  connectionAccess,
  connectionOwners,
  personalAccounts,
} from "./connections.ts";
import { manifestsFor } from "./connector-lookup.ts";
import { connectorAt } from "./connector-providers.ts";
import { connectorAccounts, removeConnector } from "./connector-removal.ts";
import {
  setConnectorSuggested,
  suggestedServers,
} from "./connector-suggestions.ts";
import {
  actionShape,
  connectionTools,
  connectorContract,
  connectorContracts,
  nativeOperation,
} from "./contracts.ts";
import { requireDecision } from "./decisions.ts";
import { readSyncContent, withholdSyncRecords } from "./declared-syncs.ts";
import type { SyncContents } from "./declared-syncs.ts";
import {
  readDirectoryGroup,
  searchDirectoryGroups,
} from "./directory-groups.ts";
import {
  directoryConnections,
  lookUpInDirectory,
  readDeletedDirectoryUsers,
  readDirectory,
} from "./directory.ts";
import {
  placesConnections,
  readPlaceFile,
  readPlaceItems,
  readPlaces,
} from "./document-places.ts";
import { connectionEvents, listensOn } from "./event-listening.ts";
import {
  ackBrainPages,
  ackConnectorEvents,
  takeBrainPages,
  takeConnectorEvents,
} from "./event-outbox.ts";
import { syncEventSources } from "./event-polling.ts";
import { hrConnections, readHr } from "./hr.ts";
import { keptOf } from "./idempotency.ts";
import { catalogLogo } from "./logos.ts";
import {
  addConnector,
  checkServer,
  connectorToolClasses,
  connectorTools,
  keepToolList,
  offeredConnectorTools,
} from "./mcp-connectors.ts";
import { modelFetch, modelSocket } from "./model-transport.ts";
import { npmAdvisories, npmMalwareReports, npmMetadata } from "./npm.ts";
import {
  abandonFlow,
  flowReturn,
  connectWithKey,
  disconnect,
  disconnectPersonal,
  finishConnection,
  finishInstall,
  listConnections,
  organizationConnections,
  startConnection,
} from "./oauth.ts";
import { offeredActions } from "./offered-actions.ts";
import {
  listAllUnknownOutcomes,
  listUnknownOutcomes,
  refuseResolution,
  resolveOutcome,
  unknownOutcomeFor,
} from "./outcomes.ts";
import {
  auditRefusedDecision,
  callOf,
  decidedCallOf,
  dropForBinding,
  dropForEndedRuns,
  dropForRemovedApp,
  dropStaleBinding,
  editedBy,
  heldFor,
  declineChatActions,
  declineUnwaited,
  heldCall,
  listPendingActions,
  pendingActionFor,
  refuseConfirmation,
  refuseEnded,
  take,
  takeToSend,
} from "./pending.ts";
import type { HeldAction } from "./pending.ts";
import { beginErasure, erasePersonal } from "./person-erasure.ts";
import { probeBindings } from "./probe.ts";
import { readReaderGroups } from "./reader-groups.ts";
import { revocationsByHand } from "./revocations-by-hand.ts";
import { findServer } from "./server-lookup.ts";
import {
  listPersonalConnections,
  listSyncPlaces,
  pickSyncPlaces,
  syncPlaceChoices,
} from "./sync.ts";
import { microsoftTenantOf } from "./tenant-discovery.ts";
import { requireUnpaused } from "./tokens.ts";
import {
  allowReadTools,
  blockConnectorTools,
  blockSuiteTools,
  setToolChoices,
  suiteTools,
  toolChoicesFor,
  toolChoicesView,
  withdrawStartedReads,
} from "./tool-choices.ts";
import { webIcon } from "./web-search/icon.ts";
import { openWebPage, searchWeb, webSearchPolicy } from "./web-search/index.ts";
import { webhookPost } from "./webhooks.ts";

// The egress handler of native connectors' isolates (src/connectors.ts).
export { ConnectorEgress } from "./egress.ts";
// The writes of each run of a connector that can write (src/call-writes.ts).
export { CallWrites } from "./call-writes.ts";

/**
 * The keys a capability may be made with: the current, then the previous.
 *
 * Rotating the signing key: set the old one as
 * `CAPABILITY_SIGNING_KEY_PREVIOUS` on connect, then the new one as
 * `CAPABILITY_SIGNING_KEY` on connect and core (core always signs with the
 * current key), then remove the previous one. Optional, so it isn't in
 * `secrets.required`.
 */
const signingKeys = (env: Env): string[] =>
  [env.CAPABILITY_SIGNING_KEY, env.CAPABILITY_SIGNING_KEY_PREVIOUS].filter(
    (key): key is string => typeof key === "string" && key !== ""
  );

/** How a call that threw ended, for the audit log. */
const outcomeOf = (code: string | undefined): CallOutcome => {
  switch (code) {
    case "connect.outcome_unknown": {
      return "unknown";
    }
    case "connect.action_failed":
    case "connect.answer_too_large":
    case "connect.server_unavailable":
    case undefined: {
      return "failed";
    }
    default: {
      return "refused";
    }
  }
};

/**
 * Records a call that didn't go through. If even that fails, it is logged:
 * the caller learns why its call failed, not why its event did.
 */
const auditFailure = async (env: Env, record: CallRecord): Promise<void> => {
  try {
    await auditCall(env, record);
  } catch (error) {
    log.error("audit.record_failed", errorFields(error));
  }
};

/**
 * Which version of a client's connector a call ran, or would have, and
 * why it wasn't run, for its audit event (`CallRecord`). Only a client's:
 * a release's connectors change with the release, which the log has.
 */
const versionAudited = ({
  provider,
  connectorVersion,
  versionRefused,
}: CallProgress): Pick<CallRecord, "connectorVersion" | "versionRefused"> =>
  clientConnectorIdSchema.safeParse(provider).success
    ? { connectorVersion, versionRefused }
    : {};

/** How a call that returned ended, for the audit log. */
const callOutcome = ({
  failed,
  replayed,
  pending,
  reconciled,
}: CallDone): CallOutcome => {
  if (pending !== undefined) {
    return "held";
  }
  // Recovered by finding the effect: the original's answer, not a send.
  if (reconciled === true) {
    return "reconciled";
  }
  if (replayed) {
    return "replayed";
  }
  return failed ? "failed" : "ok";
};

type StatedCall = Omit<
  ConnectCall,
  "capability" | "input" | "attachments" | "typedAddresses"
>;

/**
 * The call as the audit log states it: never its input, its files or the
 * addresses of it its person typed.
 */
const statedOf = ({
  input: _input,
  attachments: _attachments,
  typedAddresses: _typedAddresses,
  ...stated
}: Omit<ConnectCall, "capability">): StatedCall => stated;

/** An expected error's details, such as a `retryAfterSeconds`, if any. */
const detailsOf = (error: unknown): ErrorPayload["details"] =>
  isExpectedError(error) ? error.details : undefined;

/** `connect.outcome_unknown`, with `details`. */
const unknownOutcome = (details?: ErrorPayload["details"]): Error =>
  connectErrors.create("connect.outcome_unknown", details);

const codeOf = (error: unknown): string | undefined =>
  connectErrors.codeOf(error) ?? capabilityErrors.codeOf(error);

export { Clock } from "./clock.ts";
export { SyncIndex } from "./sync-index.ts";

/**
 * The connector layer. Every external call from agents, Apps and the
 * knowledge indexer passes through here: scoped, approved, logged.
 *
 * Only core reaches it, over its service binding; it has no route and no
 * public address. Even so a call of a connector's tool (reading how a held
 * one ended and resolving one of unknown outcome too), a model or a web
 * search isn't trusted for that: it carries a capability or grant core
 * signed for exactly that, checked first; a web source's icon is served
 * only by an address core signed. The rest (connecting,
 * disconnecting, keys, admins' settings, and what core itself reads or
 * sends: the directory, HR, documents, syncs, chat platforms, webhooks)
 * takes core's word that it may, for who asks where someone does, and for
 * their role where connect checks it; who may change the organization's AI keys
 * is core's check alone. Every tool call goes into the audit log, a refused
 * one too.
 */
export default class Connect
  extends WorkerEntrypoint<Env>
  implements ConnectApi
{
  /**
   * Connect's health, and the one model request that can't go over RPC: a
   * realtime WebSocket core's gateway decided, to the provider's own URL
   * with its grant (`modelSocket`, src/model-transport.ts).
   */
  override async fetch(request: Request): Promise<Response> {
    if (request.headers.has(aiGrantHeader)) {
      return await modelSocket(this.env, signingKeys(this.env), request);
    }
    const { pathname } = new URL(request.url);
    if (pathname === "/health") {
      return Response.json({ ok: true });
    }
    return new Response("Not found", { status: 404 });
  }

  /**
   * Arms connect's clock if nothing has: core's clock asks every minute
   * (core's src/clock.ts), the repair path that starts it on a new
   * deployment and after anything cleared its alarm. Reports it as it
   * left it, for the admin's provisioning probe (core's
   * src/provision-probe.ts).
   */
  async ensureClock(): Promise<ClockRegistration> {
    // As data, its call to the clock's object released here: handed on as
    // it is, that call's result would carry its release on to core, which
    // reads the answer and keeps nothing of it.
    using registration = await clock(this.env).ensureRegistered();
    const { armed, tasks } = registration;
    return { armed, tasks };
  }

  /** The tasks connect's clock runs, as they stand, for core's report of the ones that fail. */
  async clockTasks(): Promise<ClockTaskState[]> {
    // As data, as `ensureClock` hands on its answer.
    using tasks = await clock(this.env).tasks();
    return tasks.map((task) => ({ ...task }));
  }

  /**
   * Whether each of connect's private bindings answers a no-op, for the
   * admin's provisioning probe, which core makes (src/probe.ts).
   */
  async probeBindings(): Promise<Record<string, boolean>> {
    return await probeBindings(this.env);
  }

  /**
   * The version answering, from its version metadata; null where there is
   * none (plain workerd). Core names it to the admin's signed requests
   * alone (core's src/provision-probe.ts): in a Workers for
   * Platforms namespace, how the admin reads which version connect runs.
   */
  version(): string | null {
    return this.env.CF_VERSION_METADATA?.id ?? null;
  }

  // The audit outbox (src/audit.ts). Core's clock takes the events
  // connect recorded, appends them to the audit log, then acknowledges them,
  // with those the log can't take, which connect moves aside.

  async takeAuditEvents(held?: unknown): Promise<OutboxedAuditEvent[]> {
    return await takeAuditEvents(this.env, held);
  }

  async ackAuditEvents(appended: unknown, rejected?: unknown): Promise<void> {
    await ackAuditEvents(this.env, appended, rejected);
  }

  // Connector events (src/event-sources.ts). Core's clock sends who
  // listens where, then takes the events read, delivers them to workflows,
  // and settles them.

  async syncEventSources(request: unknown): Promise<void> {
    await syncEventSources(this.env, request);
  }

  async takeConnectorEvents(): Promise<OutboxedConnectorEvent[]> {
    return await takeConnectorEvents(this.env);
  }

  async ackConnectorEvents(ack: unknown): Promise<void> {
    await ackConnectorEvents(this.env, ack);
  }

  // The Brain's sources (src/brain-sources.ts). Core's clock names the
  // connections the Brain reads and the syncs it takes, then takes the pages read, applies them to
  // the Brain, and settles them; never a workflow's.

  async syncBrainSources(sources: unknown): Promise<BrainSourcesHeld> {
    return await syncBrainSources(this.env, sources);
  }

  async syncBrainDelta(request: unknown): Promise<BrainDeltaResult> {
    return await syncBrainDelta(this.env, request);
  }

  async brainSyncStates(connections?: unknown): Promise<BrainSyncState[]> {
    return await brainSyncStates(this.env, connections);
  }

  async takeBrainPages(): Promise<OutboxedConnectorEvent[]> {
    return await takeBrainPages(this.env);
  }

  async ackBrainPages(ack: unknown): Promise<void> {
    await ackBrainPages(this.env, ack);
  }

  async connectionEvents(connectionId: unknown): Promise<ConnectionEvent[]> {
    return await connectionEvents(this.env, connectionId);
  }

  async listensOn(
    connectionId: unknown,
    type: unknown,
    part: unknown
  ): Promise<boolean> {
    return await listensOn(this.env, connectionId, type, part);
  }

  // Connecting accounts (src/oauth.ts). Core calls these for a signed-in
  // person, whom it names; none of them returns a token.

  async startConnection(
    request: StartConnection
  ): Promise<{ url: string; relayed: boolean }> {
    return await startConnection(this.env, request);
  }

  async finishConnection(request: FinishConnection): Promise<FlowFinished> {
    const finished = await finishConnection(this.env, request);
    await keepToolList(this.env, finished.connectionId);
    return finished;
  }

  async finishInstall(request: FinishInstall): Promise<InstallReturn> {
    return await finishInstall(this.env, request);
  }

  async sealedChatSecret(binding: unknown) {
    return await sealedChatSecret(this.env, binding);
  }

  async sealChatSecret(request: unknown) {
    return await sealChatSecret(this.env, request);
  }

  async connectWithKey(request: ConnectWithKey): Promise<Connected> {
    try {
      const connected = await connectWithKey(this.env, request);
      await keepToolList(this.env, connected.connectionId);
      return connected;
    } catch (error) {
      if (request?.credential === undefined) {
        throw error;
      }
      // A provider or storage failure after redemption may include request
      // data. Only the public error code crosses the Worker boundary.
      throw connectionErrors.create(
        connectionErrors.codeOf(error) ?? "connection.secret_invalid"
      );
    }
  }

  async listConnections(
    person: ConnectionPerson
  ): Promise<ConnectionSummary[]> {
    return await listConnections(this.env, person);
  }

  async organizationConnections(): Promise<OrganizationConnection[]> {
    return await organizationConnections(this.env);
  }

  async connectionAccess(
    connectionIds: readonly string[]
  ): Promise<ConnectionAccess[]> {
    return await connectionAccess(this.env, connectionIds);
  }

  async connectionOwners(
    connectionIds: readonly string[]
  ): Promise<ConnectionOwner[]> {
    return await connectionOwners(this.env, connectionIds);
  }

  async connectorToolClasses(
    connectionId: unknown
  ): Promise<Record<string, Exclude<ToolClass, "never">>> {
    return await connectorToolClasses(this.env, connectionId);
  }

  async offeredConnectorTools(
    connectionIds: unknown
  ): Promise<Record<string, string[]>> {
    return await offeredConnectorTools(this.env, connectionIds, (work) => {
      this.ctx.waitUntil(work);
    });
  }

  async connectorAt(
    url: unknown
  ): Promise<{ id: string; name: string } | null> {
    const held =
      typeof url === "string" ? await connectorAt(this.env.DB, url) : undefined;
    return held === undefined
      ? null
      : { id: held.id, name: held.name ?? held.id };
  }

  async connectorTools(request: unknown): Promise<ConnectorTools> {
    return await connectorTools(this.env, request, (work) => {
      this.ctx.waitUntil(work);
    });
  }

  async blockConnectorTools(request: unknown): Promise<void> {
    await blockConnectorTools(this.env, request);
  }

  async toolChoices(
    connectionIds: unknown
  ): Promise<Record<string, Record<string, StandingToolChoice>>> {
    return await toolChoicesFor(this.env, connectionIds);
  }

  async connectionToolChoices(
    request: unknown
  ): Promise<ConnectionToolChoices> {
    return await toolChoicesView(this.env, request, (work) => {
      this.ctx.waitUntil(work);
    });
  }

  async setToolChoices(request: unknown): Promise<void> {
    await setToolChoices(this.env, request);
  }

  async allowReadTools(request: unknown): Promise<{ allowed: number }> {
    return await allowReadTools(this.env, request);
  }

  async withdrawStartedReads(request: unknown): Promise<{ withdrawn: number }> {
    return await withdrawStartedReads(this.env, request);
  }

  async suiteTools(request: unknown): Promise<ConnectorTools> {
    return await suiteTools(this.env, request);
  }

  async blockSuiteTools(request: unknown): Promise<void> {
    await blockSuiteTools(this.env, request);
  }

  async personalAccounts(userId: unknown): Promise<PersonalAccount[]> {
    return await personalAccounts(this.env.DB, userId);
  }

  async readReaderGroups(request: unknown): Promise<{ read: number }> {
    return { read: await readReaderGroups(this.env, request) };
  }

  async requireClassRights(
    request: RequireClassRights
  ): Promise<{ reconnect: number }> {
    return await requireClassRights(this.env, request);
  }

  async disconnect(request: Disconnect): Promise<{ revoked: boolean }> {
    return await disconnect(this.env, request);
  }

  /** The revokes at a provider connect couldn't make (src/revocations-by-hand.ts). */
  async revocationsByHand(
    request: RevocationsByHand
  ): Promise<RevocationByHand[]> {
    return await revocationsByHand(this.env, request);
  }

  async disconnectPersonal(
    request: DisconnectPersonal
  ): Promise<{ disconnected: number }> {
    return await disconnectPersonal(this.env, request);
  }

  async erasePersonal(
    request: ErasePersonal
  ): Promise<{ connections: number }> {
    return await erasePersonal(this.env, request);
  }

  async beginErasure(request: ErasePersonal): Promise<void> {
    await beginErasure(this.env, request);
  }

  async abandonFlow(state: string): Promise<void> {
    await abandonFlow(this.env, state);
  }

  async flowReturn(request: FlowReturn): Promise<string | undefined> {
    return await flowReturn(this.env, request);
  }

  // The npm registry (src/npm.ts): a package's metadata, its advisories
  // and malware reports, for core to resolve and review. Public data;
  // nothing here is a client's.

  // RPC exposes prototype methods only, so these can't be static.
  // oxlint-disable-next-line class-methods-use-this
  async npmMetadata(name: unknown): Promise<NpmMetadata> {
    return await npmMetadata(name);
  }

  // oxlint-disable-next-line class-methods-use-this
  async npmAdvisories(request: unknown): Promise<NpmAdvisories> {
    return await npmAdvisories(request);
  }

  // oxlint-disable-next-line class-methods-use-this
  async npmMalwareReports(request: unknown): Promise<NpmMalwareReports> {
    return await npmMalwareReports(request);
  }

  // A chat platform's signing keys (src/channel-keys.ts), for core to
  // check that a request from the platform really comes from it. Public
  // data; nothing here is a client's.

  // oxlint-disable-next-line class-methods-use-this
  async channelSigningKeys(platform: unknown): Promise<ChannelSigningKeys> {
    return await channelSigningKeys(platform);
  }

  // The chat platforms (src/channels.ts): core's chat adapters send every
  // request through here, and connect sends it on as the client's own bot.

  async channelFetch(platform: unknown, request: unknown): Promise<Response> {
    return await channelFetch(this.env, platform, request);
  }

  // A company's webhooks (src/webhooks.ts): core signs an App's event,
  // connect sends it to the URL, checked again.

  // An admin adds a connector by its MCP server's URL (GRA-1375): its
  // sign-in learned and connect registered there. People then connect to
  // it through `startConnection` or `connectWithKey`, naming its ID. What
  // adding one needs is asked first (`checkServer`).

  async checkServer(request: unknown): Promise<ServerCheck> {
    return await checkServer(this.env, request);
  }

  // An app that isn't in the catalog, looked for by its website
  // (src/server-lookup.ts): what is found is then added as any other.
  async findServer(request: unknown): Promise<ServerSearch> {
    return await findServer(this.env, request);
  }

  async addConnector(request: unknown): Promise<{ id: string }> {
    return await addConnector(this.env, request);
  }

  // And removes it again, with every connection to it
  // (src/connector-removal.ts).

  async connectorAccounts(request: unknown): Promise<number> {
    return await connectorAccounts(this.env, request);
  }

  async removeConnector(request: unknown): Promise<{ shared: string[] }> {
    return await removeConnector(this.env, request);
  }

  // Or suggests it to Grasp's catalog, or withdraws that
  // (src/connector-suggestions.ts): only then do its address and name
  // reach Grasp's admin, through core's staff-only snapshot.

  async setConnectorSuggested(request: unknown): Promise<SuggestionState> {
    return await setConnectorSuggested(this.env, request);
  }

  async suggestedServers(): Promise<SuggestedServer[]> {
    return await suggestedServers(this.env);
  }

  // A client's connectors (src/client-connectors.ts, GRA-2455): versions
  // core proposes from a draft, numbered here, each live only once an
  // admin approves it, and then run as a release's connector is
  // (src/connector-lookup.ts).

  async proposeConnectorVersion(
    request: unknown
  ): Promise<ProposedConnectorVersion> {
    return await proposeConnectorVersion(this.env, request);
  }

  async approveConnectorVersion(request: unknown): Promise<void> {
    await approveConnectorVersion(this.env, request);
  }

  async withdrawConnectorVersion(request: unknown): Promise<void> {
    await withdrawConnectorVersion(this.env, request);
  }

  async webhookPost(post: unknown): Promise<WebhookOutcome> {
    return await webhookPost(this.env, post);
  }

  // AI providers: organization and personal keys, sealed here and never
  // answered back (src/ai-provider-keys.ts), and every model request
  // core's gateway decided, sent on with the credential its grant names
  // (src/model-transport.ts).

  async checkAiProviderKey(
    scope: unknown,
    request: unknown
  ): Promise<AiProviderKeyCheck> {
    return await checkAiProviderKey(this.env, scope, request);
  }

  async saveAiProviderKey(
    scope: unknown,
    request: unknown,
    by: unknown,
    replaces: unknown
  ): Promise<AiProviderKey> {
    return await saveAiProviderKey(this.env, scope, request, by, replaces);
  }

  async updateAiProviderKey(
    scope: unknown,
    update: unknown,
    by: unknown
  ): Promise<AiProviderKey | null> {
    return await updateAiProviderKey(this.env, scope, update, by);
  }

  async removeAiProviderKey(
    scope: unknown,
    id: unknown,
    by: unknown,
    revision?: unknown
  ): Promise<boolean> {
    return await removeAiProviderKey(this.env, scope, id, by, revision);
  }

  async webSearchPolicy(): Promise<string | null> {
    return await webSearchPolicy(this.env);
  }

  async webSearch(request: WebSearchRequest) {
    return await searchWeb(this.env, signingKeys(this.env), request);
  }

  async webOpen(request: WebOpenRequest) {
    return await openWebPage(this.env, signingKeys(this.env), request);
  }

  async webIcon(token: unknown): Promise<CatalogLogo | null> {
    return await webIcon(this.env, signingKeys(this.env), token);
  }

  async aiProviderKeys(scope: unknown): Promise<AiProviderKey[]> {
    return await listAiProviderKeys(this.env, scope);
  }

  async aiProviderRoutes(): Promise<AiProviderRoutes> {
    return await aiProviderRoutes(this.env);
  }

  async modelFetch(
    request: unknown,
    grant: unknown,
    stop?: unknown
  ): Promise<Response> {
    return await modelFetch(
      this.env,
      signingKeys(this.env),
      request,
      grant,
      stop
    );
  }

  // The catalog (src/catalog.ts): what can be connected.

  async catalog(request?: unknown): Promise<Catalog> {
    return await catalog(this.env, request);
  }

  async catalogTools(request: unknown): Promise<CatalogTool[]> {
    return await catalogTools(this.env, request);
  }

  async catalogLogo(request: unknown): Promise<CatalogLogo | null> {
    return await catalogLogo(this.env, request);
  }

  // The directory (src/directory.ts): for the onboarding, and to know the
  // people writing to Stephen on a chat platform, in core, only.

  async directoryConnections(): Promise<DirectoryConnection[]> {
    return await directoryConnections(this.env);
  }

  async readDirectory(request: unknown): Promise<DirectoryRead> {
    return await readDirectory(this.env, request);
  }

  async readDeletedDirectoryUsers(
    request: unknown
  ): Promise<DirectoryDeletedRead> {
    return await readDeletedDirectoryUsers(this.env, request);
  }

  async lookUpInDirectory(request: unknown): Promise<DirectoryLookup> {
    return await lookUpInDirectory(this.env, request);
  }

  // The Entra tenant a domain belongs to (src/tenant-discovery.ts), for the
  // onboarding to connect another Microsoft account, in core, only. RPC
  // exposes prototype methods only, so this can't be static.
  // oxlint-disable-next-line class-methods-use-this
  async microsoftTenant(domain: unknown): Promise<string> {
    return await microsoftTenantOf(domain);
  }

  // The directory's groups (src/directory-groups.ts): for an admin to map
  // one to a team, and for the daily read to place its members.

  async searchDirectoryGroups(request: unknown): Promise<DirectoryGroupSearch> {
    return await searchDirectoryGroups(this.env, request);
  }

  async readDirectoryGroup(request: unknown): Promise<DirectoryGroupRead> {
    return await readDirectoryGroup(this.env, request);
  }

  // The HR platform (src/hr.ts): for the onboarding, in core, only.

  async hrConnections(): Promise<HrConnection[]> {
    return await hrConnections(this.env);
  }

  async readHr(request: unknown): Promise<HrRead> {
    return await readHr(this.env, request);
  }

  // Where the documents live (src/document-places.ts): for the
  // onboarding, in core, only.

  async placesConnections(): Promise<PlacesConnection[]> {
    return await placesConnections(this.env);
  }

  async readPlaces(request: unknown): Promise<PlacesRead> {
    return await readPlaces(this.env, request);
  }

  async readPlaceItems(request: unknown): Promise<PlaceItemsRead> {
    return await readPlaceItems(this.env, request);
  }

  async readPlaceFile(request: unknown): Promise<PlaceFile> {
    return await readPlaceFile(this.env, request);
  }

  // The Brain reads content by ID from its sync sources.

  async readSyncContent(request: unknown): Promise<SyncContents> {
    return await readSyncContent(this.env, request);
  }

  async withholdSyncRecords(request: unknown): Promise<void> {
    await withholdSyncRecords(this.env, request);
  }

  /**
   * The people's own connections the Brain may read, a page at a time,
   * whatever syncs their connectors have: core names them for their
   * declared syncs, and their items' readers by their accounts.
   */
  async personalConnections(request: unknown): Promise<PersonalConnectionPage> {
    return await listPersonalConnections(this.env, request);
  }

  /** The places of a connection's sync, each a source of its own. */
  async listSyncPlaces(request: unknown): Promise<SyncPlaces> {
    return await listSyncPlaces(this.env, request);
  }

  /**
   * What an admin may pick for a shared connection's sync (shared drives,
   * document libraries), a read at a time, each with whether it is picked;
   * null when the connection has no sync of picked places.
   */
  async syncPlaceChoices(request: unknown): Promise<SyncPlaceChoices | null> {
    return await syncPlaceChoices(this.env, request);
  }

  /** An admin's picks of a shared connection's places to sync. Audited. */
  async pickSyncPlaces(
    request: unknown
  ): Promise<{ places: string[]; version: number }> {
    return await pickSyncPlaces(this.env, request);
  }

  // Generated connector contracts (src/contracts.ts): what an App's
  // connector resource is bound to and checked against.

  async connectorContract(request: unknown): Promise<ConnectorContract> {
    return await connectorContract(this.env, request);
  }

  async connectorContracts(request: unknown): Promise<string[]> {
    return await connectorContracts(this.env, request);
  }

  /**
   * A connection's tools with their descriptions and schemas: what core's
   * tool search ranks for the chat's agent (`connectionTools`).
   */
  async connectionTools(request: unknown): Promise<ConnectionTool[]> {
    return await connectionTools(this.env, request, (work) => {
      this.ctx.waitUntil(work);
    });
  }

  /** What a workflow's builder may pick from (src/offered-actions.ts). */
  async offeredActions(person: ConnectionPerson): Promise<OfferedAction[]> {
    return await offeredActions(this.env, person, (work) => {
      this.ctx.waitUntil(work);
    });
  }

  /**
   * Whether an action only reads, and the input it takes, as connect goes
   * by them: what core checks a chat's write against before the call.
   */
  async actionShape(request: unknown): Promise<ActionShape> {
    return await actionShape(this.env, request);
  }

  // A native action a host catalog contract describes by JSON Schema
  // (GRA-982): confirmed from the release's manifests.

  // RPC exposes prototype methods only, so this can't be static.
  // oxlint-disable-next-line class-methods-use-this
  async nativeOperation(request: unknown): Promise<NativeOperation> {
    // Read from the manifests at once; awaited first, so what it throws
    // is a rejection, as every other method's refusal is.
    await Promise.resolve();
    return nativeOperation(request);
  }

  // Held actions (src/pending.ts). Core names the person from their
  // session; only they see and decide what waits for them.

  async listPendingActions(
    person: ConnectionPerson,
    heldIn: HeldIn
  ): Promise<PendingAction[]> {
    return await listPendingActions(this.env, person, heldIn);
  }

  async refuseConfirmation(request: unknown): Promise<void> {
    await refuseConfirmation(this.env, request);
  }

  async pendingAction(request: unknown): Promise<PendingAction | null> {
    return await pendingActionFor(this.env, request);
  }

  async heldCall(request: unknown): Promise<HeldCall> {
    return await heldCall(this.env, request);
  }

  /**
   * How a held call ended, for a caller with core's capability for that
   * call, checked as `call` checks one. Recorded as a call is, refused
   * ones too: what it hands over as a repeat's answer (`replayed`), with
   * what that read; still waiting as `held`; declined, or not ended well,
   * as refused or failed with why.
   */
  async heldOutcome(request: unknown): Promise<HeldOutcome> {
    const parsed = heldOutcomeRequestSchema.safeParse(request);
    if (!parsed.success) {
      await auditFailure(this.env, {
        outcome: "refused",
        reason: "connect.invalid",
      });
      throw connectErrors.create("connect.invalid");
    }
    const { capability, ...call } = parsed.data;
    let claims: CapabilityClaims | undefined;
    let read: Awaited<ReturnType<typeof heldOutcome>>;
    try {
      claims = await verifyCapability(signingKeys(this.env), capability, call);
      requireDecision(claims);
      read = await heldOutcome(this.env, claims);
    } catch (error) {
      const reason = codeOf(error);
      await auditFailure(this.env, {
        call,
        claims,
        outcome: outcomeOf(reason),
        reason: reason ?? "internal",
      });
      throw error;
    }
    const { outcome, pendingActionId } = read;
    const ended = { call, claims, sideEffect: true, pendingActionId };
    if (outcome.state === "done") {
      await auditCall(this.env, {
        ...ended,
        outcome: "replayed",
        replayed: true,
        provenance: outcome.result.provenance,
      });
    } else if (outcome.state === "waiting" || outcome.state === "sending") {
      await auditCall(this.env, { ...ended, outcome: "held" });
    } else {
      const reason =
        outcome.state === "declined" || outcome.state === "expired"
          ? "connect.declined"
          : outcome.reason;
      await auditCall(this.env, {
        ...ended,
        // A tool's own error is an answer, handed over as a repeat gets it.
        outcome:
          reason === "connect.action_failed" ? "replayed" : outcomeOf(reason),
        reason,
        // How it ended, read again: no send of its own.
        replayed: true,
      });
    }
    return outcome;
  }

  async dropForEndedRuns(request: unknown): Promise<void> {
    await dropForEndedRuns(this.env, request);
  }

  async dropForBinding(request: unknown): Promise<void> {
    await dropForBinding(this.env, request);
  }

  async dropForRemovedApp(request: unknown): Promise<void> {
    await dropForRemovedApp(this.env, request);
  }

  async dropStaleBinding(request: unknown): Promise<void> {
    await dropStaleBinding(this.env, request);
  }

  // Calls of unknown outcome (src/outcomes.ts). Core names the person from
  // their session; only they see and resolve what acted for them. An
  // organization's own admins list everyone's, without what was sent.

  async listUnknownOutcomes(
    person: ConnectionPerson,
    before?: string
  ): Promise<UnknownOutcome[]> {
    return await listUnknownOutcomes(this.env, person, before);
  }

  async listAllUnknownOutcomes(
    admin: ConnectionPerson,
    before?: string
  ): Promise<UnknownOutcomeListing[]> {
    return await listAllUnknownOutcomes(this.env, admin, before);
  }

  async unknownOutcome(request: unknown): Promise<UnknownOutcome | null> {
    return await unknownOutcomeFor(this.env, request);
  }

  async resolveOutcome(request: unknown): Promise<void> {
    await resolveOutcome(this.env, signingKeys(this.env), request);
  }

  async refuseResolution(request: unknown): Promise<void> {
    await refuseResolution(this.env, request);
  }

  async declineChatActions(request: unknown): Promise<number> {
    return await declineChatActions(this.env, request);
  }

  async declineUnwaited(request: unknown): Promise<boolean> {
    return await declineUnwaited(this.env, request);
  }

  async declineAction(request: unknown): Promise<void> {
    const parsed = declineActionSchema.safeParse(request);
    if (!parsed.success) {
      throw connectErrors.create("connect.invalid");
    }
    const { person, id, via } = parsed.data;
    await take(
      this.env,
      person,
      await heldFor(this.env, person, id, "decline", via),
      "decline",
      via
    );
  }

  /**
   * Runs a held action its person confirmed: the stored call, exactly, on
   * the normal path, once. Only with the capability core signed for
   * confirming this action for this person, from their session, once it
   * checked the permission and the context again; and only while the input
   * is the one they were shown. The fields they changed on its card
   * (`edits`) take their place in it first (`editedBy`), so everything
   * below checks, sends and records the input as it runs.
   *
   * What can still refuse it is checked before it is taken, so a refusal
   * leaves it waiting and is recorded as refused, not confirmed: the
   * capability, the input, and the connection (active, the person's to
   * use, the same account). The call path checks them all
   * again once it is taken, and those checks are the ones that count.
   */
  async confirmAction(request: unknown): Promise<ConnectResult> {
    const parsed = confirmActionSchema.safeParse(request);
    if (!parsed.success) {
      throw connectErrors.create("connect.invalid");
    }
    const { capability, person, id, inputHash, edits, via, attachments } =
      parsed.data;
    const waiting = await heldFor(this.env, person, id, "confirm", via);
    // Its day over: declined as expired, whatever the press carries.
    await refuseEnded(this.env, person, waiting, via);
    let held = waiting;
    let call = callOf(held);
    let claims: CapabilityClaims | undefined;
    try {
      claims = await verifyCapability(signingKeys(this.env), capability, call);
      requireDecision(claims, {
        decision: { kind: "confirm", pendingActionId: held.id },
        person,
        call: decidedCallOf(held),
      });
      if (inputHash !== held.inputHash) {
        throw connectErrors.create("connect.pending_changed");
      }
      const connection = await connectionFor(
        this.env,
        claims,
        call.connectionId,
        waiting
      );
      const manifests = manifestsFor(this.env);
      held = await editedBy(waiting, edits, manifests, connection);
      call = callOf(held);
      // The files it attaches (GRA-887): only the bytes of the digests the
      // person was shown, checked before the action is taken, so bytes
      // that differ leave it waiting. None are kept with it.
      await requireHeldFiles(manifests, connection, call, attachments);
      await requireUnpaused(this.env.DB, connection.id);
    } catch (error) {
      await auditRefusedDecision(
        this.env,
        person,
        "confirm",
        id,
        codeOf(error) ?? "internal",
        waiting,
        via
      );
      throw error;
    }
    // Taken and claimed as being sent in one write: never nowhere.
    const taken = await takeToSend(
      this.env,
      person,
      held,
      inputHash,
      keptOf(claims, call.input),
      via
    );
    try {
      return await this.#carryOutAudited(
        attachments === undefined ? call : { ...call, attachments },
        claims,
        held,
        taken
      );
    } catch (error) {
      // Taken, and failed: said so, so core tells the action's chat. What
      // went unexpectedly wrong is logged here; should it have left the
      // call being sent, its outcome is unknown from now, and said so.
      if (!isExpectedError(error)) {
        log.error("connect.confirmed_action_failed", errorFields(error));
      }
      const unknown =
        taken !== undefined &&
        (await endTakenUnknown(this.env, claims, call, held, taken).catch(
          (spendError: unknown) => {
            log.error("idempotency.spend_failed", errorFields(spendError));
            return false;
          }
        ));
      throw markTaken(unknown ? unknownOutcome() : error);
    }
  }

  async call(request: unknown): Promise<ConnectResult> {
    const parsed = connectCallSchema.safeParse(request);
    if (!parsed.success) {
      await auditFailure(this.env, {
        outcome: "refused",
        reason: "connect.invalid",
      });
      throw connectErrors.create("connect.invalid");
    }
    const { capability, ...call } = parsed.data;
    let claims: CapabilityClaims;
    try {
      claims = await verifyCapability(signingKeys(this.env), capability, call);
      // A decision's capability decides its call through `confirmAction`
      // or `resolveOutcome`, never anything here.
      requireDecision(claims);
    } catch (error) {
      const reason = codeOf(error);
      await auditFailure(this.env, {
        call: statedOf(call),
        outcome: outcomeOf(reason),
        reason: reason ?? "internal",
      });
      throw error;
    }
    if (claims.authority.mode !== "teammate") {
      return await this.#carryOutAudited(call, claims);
    }
    if (
      call.attachments !== undefined ||
      call.stamp !== undefined ||
      call.typedAddresses !== undefined
    ) {
      await auditFailure(this.env, {
        call: statedOf(call),
        claims,
        outcome: "refused",
        reason: "connect.invalid",
      });
      throw connectErrors.create("connect.invalid");
    }
    const { busyProjection } = await import("./teammate-calendar.ts");
    const result = await this.#carryOutAudited(call, claims);
    try {
      return busyProjection(call.action, result);
    } catch {
      // The provider's answer may hold what a calendar says: never in an error.
      throw connectErrors.create("connect.invalid");
    }
  }

  /**
   * Carries out a call whose capability is verified, or the held action
   * `held` its person confirmed, and records it, refused ones too.
   */
  async #carryOutAudited(
    call: Omit<ConnectCall, "capability">,
    claims: CapabilityClaims,
    held?: HeldAction,
    taken?: Date
  ): Promise<ConnectResult> {
    const stated = statedOf(call);
    let done: CallDone;
    const progress: CallProgress = {};
    try {
      done = await carryOut(this.env, claims, call, progress, held, taken);
    } catch (error) {
      let reason = codeOf(error);
      // Once the key was claimed the call may have gone out: an error that
      // is none of connect's own answers (spending or freeing the key
      // failed, say) leaves its outcome unknown, never a plain failure.
      const lost = progress.claimed === true && reason === undefined;
      if (lost) {
        log.error("connect.call_after_claim_failed", errorFields(error));
        reason = "connect.outcome_unknown";
      }
      await auditFailure(this.env, {
        call: stated,
        claims,
        // A repeat refused as its earlier call ended is of a side effect.
        sideEffect: progress.replayed === true ? true : progress.sideEffect,
        outcome: outcomeOf(reason),
        reason: reason ?? "internal",
        replayed: progress.replayed,
        recovery: progress.recovery,
        pendingActionId: held?.id,
        mailbox: progress.mailbox,
        ...versionAudited(progress),
      });
      // The runtime logs what leaves connect uncaught: never the call's input.
      throw reason === "connect.outcome_unknown"
        ? unknownOutcome(lost ? undefined : detailsOf(error))
        : withoutQueryValues(error);
    }
    // Nothing is returned, or stored for a repeat, that the audit log
    // doesn't have: a side effect's answer is stored with its events. If
    // that fails, the call happened but went unrecorded: its key is spent,
    // and it is recorded, as far as possible, with an unknown outcome.
    // What it changed is kept with its answer and events, its hash in them;
    // preparing it comes after the call went out, so its failure is one of
    // recording too.
    const record: CallRecord = {
      call: stated,
      claims,
      sideEffect: done.sideEffect,
      outcome: callOutcome(done),
      reason: done.failed ? "connect.action_failed" : undefined,
      replayed: done.replayed,
      recovery: done.recovery,
      provenance: done.result.provenance,
      provider: progress.provider,
      ...versionAudited(progress),
      pendingActionId: done.pending?.id ?? held?.id,
      mailbox: progress.mailbox,
    };
    try {
      const kept = await keptChange(this.env, claims, call, done.change);
      await auditCall(this.env, { ...record, changeHash: kept.hash }, [
        ...(done.commit === undefined ? [] : [done.commit]),
        ...kept.writes,
      ]);
    } catch (error) {
      log.error("audit.record_failed", errorFields(error));
      await done.spend?.().catch((spendError: unknown) => {
        log.error("idempotency.spend_failed", errorFields(spendError));
      });
      await auditFailure(this.env, {
        ...record,
        outcome: "unknown",
        reason: "connect.outcome_unknown",
      });
      // Sent, unrecorded: as any lost answer, a native one waits for its
      // person to resolve it.
      throw unknownOutcome();
    }
    if (done.failed) {
      throw connectErrors.create("connect.action_failed", {
        output: done.result.output,
      });
    }
    if (done.pending === undefined) {
      return done.keep === undefined
        ? done.result
        : { ...done.result, keep: done.keep };
    }
    return { ...done.result, pending: done.pending };
  }
}
