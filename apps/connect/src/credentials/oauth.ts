import {
  areItsFields,
  fitsTemplate,
  typedHostOf,
  hostTemplateOf,
} from "@grasp-os/runtime/connector";
import type { McpManifest } from "@grasp-os/runtime/connector";
import type { AuditDetailValue } from "@grasp-os/shared/audit";
import type { CompanyToolClass } from "@grasp-os/shared/company-tool-classes";
import { connectErrors, anyTenant } from "@grasp-os/shared/connect";
import { connectionPersonSchema } from "@grasp-os/shared/connection-person";
import type { ConnectionPerson } from "@grasp-os/shared/connection-person";
import {
  connectionCallbackPath,
  connectWithKeySchema,
  isChatApiKey,
  disconnectPersonalSchema,
  disconnectSchema,
  finishConnectionSchema,
  finishInstallSchema,
  flowReturnSchema,
  installedAccountsRequestSchema,
  installStatePrefix,
  isInstallState,
  oauthFlowLifetimeMs,
  startConnectionSchema,
  startInstallSchema,
} from "@grasp-os/shared/connections";
import type {
  Connected,
  ConnectionScope,
  ConnectionSummary,
  ConsentAsked,
  FinishConnection,
  FlowFinished,
  InstalledAccounts,
  InstallReturn,
  OrganizationConnection,
} from "@grasp-os/shared/connections";
import { connectionErrors } from "@grasp-os/shared/connections-api";
import { clientConnectorIdSchema } from "@grasp-os/shared/connectors";
import {
  directoryErrors,
  directoryProviderSchema,
} from "@grasp-os/shared/directory";
import { randomToken, sha256Hex, toBase64Url } from "@grasp-os/shared/encoding";
import { errorFields, log } from "@grasp-os/shared/log";
import {
  connectionsRelayPath,
  relayRedirectUri,
  relayedClientOf,
} from "@grasp-os/shared/oauth-relay";
import { isAdmin, roleErrors } from "@grasp-os/shared/roles";
import { and, desc, eq, isNull, lt, lte, ne, or, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { recordEventIf, recordEventsIf, recordEventWith } from "../audit.ts";
import type { GuardedChange } from "../audit.ts";
import {
  dropPendingActions,
  reachedName,
  shownConnection,
} from "../calls/pending.ts";
import { readsAllowedAtFirst } from "../calls/tool-choices.ts";
import { accountAddressesOf } from "../connectors/account-addresses.ts";
import type { AccountAddresses } from "../connectors/account-addresses.ts";
import { suiteRecord } from "../connectors/bundled-connectors.ts";
import {
  auditRefusal,
  connectionEvent,
} from "../connectors/connection-audit.ts";
import { pastAddressesAfter } from "../connectors/connections.ts";
import type { Connection } from "../connectors/connections.ts";
import { manifestFor } from "../connectors/connector-lookup.ts";
import {
  aiProviderKeys,
  brainListedPlaces,
  brainListings,
  clientConnectors,
  connections,
  connectors,
  connectionTokens,
  connectionToolChoices,
  connectionTools,
  oauthFlows,
  pendingActions,
  tokenRevocations,
} from "../db/schema.ts";
import { readDirectory } from "../directory/directory.ts";
import { erasureBegan, ownerErased } from "../erasure/erased-people.ts";
import { signedInSources } from "../events/event-polling.ts";
import {
  atItsAddress,
  builtIn,
  connectorRow,
  graspClientOf,
  holdsServer,
  offAddress,
  shownStatus,
  isConnectorId,
  offeredNow,
  prepareBuiltIn,
  providerConfigFor,
  supersededBy,
  serverStands,
} from "../mcp/server-providers.ts";
import type { EnteredBy, EnteredClient } from "../mcp/server-providers.ts";
import {
  companyAddressOf,
  companyRoute,
  outbound,
} from "../network/company-network.ts";
import type { Outbound } from "../network/company-network.ts";
import { redeemChatSecret } from "./chat-secrets.ts";
import {
  installAddress,
  isInstalled,
  readInstalledAccounts,
} from "./installations.ts";
import {
  exchangeCode,
  maxAccountField,
  OAuthResponseError,
} from "./oauth-client.ts";
import type { TokenSet } from "./oauth-client.ts";
import { giveUpOwed, giveUpUnreadable, oweRevoke } from "./owed-revokes.ts";
import { holdsClassRights, rightsFor } from "./provider-rights.ts";
import { atHosts, grantedAsAsked, renewedAsGranted } from "./providers.ts";
import type {
  ApiKeyProviderConfig,
  ConnectorServer,
  FieldsProviderConfig,
  LoginProviderConfig,
  OAuthClientCredentials,
  OAuthProviderConfig,
  ProviderAccount,
  ProviderConfig,
} from "./providers.ts";
import { revokeAtProvider } from "./revocations.ts";
import type { RevocationServer, RevokeOutcome } from "./revocations.ts";
import {
  accessTokenFor,
  apiKeyExpiresAt,
  discardMint,
  firstTokens,
  grantedScopesOf,
} from "./tokens.ts";
import { vaultFor } from "./vault.ts";
import type { Vault } from "./vault.ts";

// Connecting an account: the OAuth 2.0 authorization code flow with PKCE,
// for every provider in src/credentials/providers.ts, the suites and the apps
// alike; or, for an app that takes one, an API key the person gives
// (`connectWithKey`), checked with the app and then kept as tokens are.
//
// A person starts it from their browser, signed in to core, and the
// provider sends the browser back to core's callback on the same origin,
// straight or, for a Grasp-hosted client in relay mode, through the OAuth
// relay (@grasp-os/shared/oauth-relay), where their session cookie comes
// along (`SameSite=Lax` goes with a
// top-level navigation). Core says who the person is on both requests, and
// a flow only finishes for the person who started it. So a flow can't be
// finished in anyone else's name: an attacker who gets a victim to finish
// the attacker's flow (or to open a callback URL carrying the attacker's
// code) is refused, because the victim's session isn't the flow's person,
// and nothing is exchanged (threat model CN4). The `state` is 256 random
// bits, single-use and valid for ten minutes; only its hash is stored. The
// PKCE verifier never leaves connect, so the code alone, which core sees on
// the callback, is useless (CN3).
//
// Connecting again is the same flow. A connection whose grant ran out
// (`needs_reauth`) keeps its account, and a flow that comes back with that
// account, finished by someone who could have connected it as it is, gives
// it its new tokens: the same connection, so every permission on it stands.
// Nothing names the connection to reconnect: the account the provider
// vouches for does, so signing in to another account never reaches it.

/**
 * Whether `account` is the person's own: the account they sign in with at
 * that provider (its Entra object ID or Google subject), or, where they
 * sign in elsewhere, the one with their verified email. A personal
 * connection is used only in its owner's own context (R5), so it must hold
 * their own account, not a colleague's or a shared mailbox's.
 */
const isOwnAccount = (
  person: ConnectionPerson,
  provider: string,
  account: ProviderAccount
): boolean => {
  // An MCP server's sign-in names no account connect can check
  // (mcp/server-providers.ts): what the person signs in to there is theirs
  // to choose, as at any website, and no reader list counts it.
  if (isConnectorId(provider)) {
    return true;
  }
  const signIns = person.accounts.filter((each) => each.provider === provider);
  if (signIns.length > 0) {
    return signIns.some(({ subject }) => subject === account.id);
  }
  return account.email?.toLowerCase() === person.email.toLowerCase();
};

type ConnectionRow = typeof connections.$inferSelect;
type FlowRow = typeof oauthFlows.$inferSelect;

/**
 * Who a connection is for: the person, for their own connection; the
 * company, for a shared one.
 */
const ownerOf = (
  flow: Pick<FlowRow, "scope">,
  person: ConnectionPerson
): string => (flow.scope === "shared" ? "company" : `person:${person.userId}`);

/** The live connection that already holds `accountId`, if any. */
const connectionHolding = async (
  env: Env,
  provider: string,
  accountId: string
): Promise<ConnectionRow | undefined> =>
  await drizzle(env.DB)
    .select()
    .from(connections)
    .where(
      and(
        eq(connections.provider, provider),
        eq(connections.accountId, accountId),
        ne(connections.status, "disconnected")
      )
    )
    .get();

/**
 * An MCP account is its owner, so we know before sign-in whether there
 * is a connection to renew. A key can also replace a working key.
 */
const requireConnectable = async (
  env: Env,
  provider: ProviderConfig,
  scope: ConnectionScope,
  person: ConnectionPerson
): Promise<void> => {
  const replacement = supersededBy(provider.connector);
  if (replacement === undefined) {
    return;
  }
  const held = await connectionHolding(
    env,
    provider.id,
    ownerOf({ scope }, person)
  );
  if (
    held === undefined ||
    (provider.kind === "oauth" && held.status !== "needs_reauth")
  ) {
    await auditRefusal(
      env,
      person,
      "connection.connect",
      {
        provider: provider.id,
        scope,
        outcome: "refused",
        reason: "connection.connector_exists",
      },
      held?.id
    );
    throw connectionErrors.create("connection.connector_exists", replacement);
  }
};

/**
 * Whether finishing `flow` as `person` reconnects `held`, the connection
 * holding the account the flow came back with: only one whose grant ran
 * out, of the scope the flow asked for, and, if personal, the person's own.
 * A shared one is any admin's to reconnect, as it is to disconnect; the
 * caller checked the role.
 */
const reconnects = (
  held: ConnectionRow,
  flow: Target,
  person: ConnectionPerson
): boolean =>
  held.status === "needs_reauth" &&
  held.scope === flow.scope &&
  (held.scope === "shared" || held.ownerUserId === person.userId);

/**
 * Whether finishing `flow` renews `held` in place: the organization's
 * directory connection, still active, of the account the flow came back
 * with (GRA-2171), which the provider vouched for in the flow's own
 * tenant before this (`keepTokens`, `connection.wrong_account`). Connecting the directory
 * again with the account it has is how an admin mends a read, and how a
 * connection made before a scope was asked for (`Group.ReadBasic.All`)
 * gains it; it keeps its ID, so nothing that names it changes. Any other
 * connection of an account already held stays refused. The caller checked
 * the role (an admin's, for a shared one) and the grant.
 */
const renewsInPlace = (
  held: ConnectionRow,
  flow: Pick<Target, "scope">,
  provider: ProviderConfig
): boolean =>
  held.status === "active" &&
  held.scope === "shared" &&
  flow.scope === "shared" &&
  provider.kind === "oauth" &&
  directoryProviderSchema.safeParse(provider.id).success;

/**
 * Only admins connect or disconnect what the organization shares; anyone
 * of the company their own, but never Grasp's staff, who act as admins
 * and have no personal presence in the company: a connection of theirs
 * would bring their own accounts in, and nobody would ever take it away.
 */
const mayManage = (person: ConnectionPerson, scope: ConnectionScope): boolean =>
  scope === "personal" ? !person.staff : isAdmin(person.role);

/**
 * Whether `person` may start a connection of `scope`, with the client
 * they `entered` for a built-in: a company's client is for its admins
 * alone to enter.
 */
const mayStart = (
  person: ConnectionPerson,
  scope: ConnectionScope,
  entered: EnteredClient | undefined
): boolean =>
  mayManage(person, scope) && (entered === undefined || isAdmin(person.role));

/** The client `person` entered, if they entered one, with them. */
const enteredBy = (
  person: ConnectionPerson,
  client: EnteredClient | undefined
): EnteredBy | undefined =>
  client === undefined ? undefined : { person, client };

interface Ready {
  provider: OAuthProviderConfig;
  client: OAuthClientCredentials;
  vault: Vault;
}

/** The OAuth provider, with its client and the vault, or refused while unset. */
const ready = async (env: Env, providerId: string): Promise<Ready> => {
  const provider = await providerConfigFor(env, providerId);
  const client = provider?.kind === "oauth" ? provider.client(env) : undefined;
  const vault = await vaultFor(env);
  if (
    provider?.kind !== "oauth" ||
    client === undefined ||
    vault === undefined
  ) {
    throw connectionErrors.create(
      (provider?.kind === "oauth" ? provider.offPin : undefined) ??
        "connection.provider_unavailable"
    );
  }
  return { provider, client, vault };
};

const pkceChallenge = async (verifier: string): Promise<string> =>
  toBase64Url(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))
    )
  );

const flowContext = (stateHash: string): string => `flow:${stateHash}`;

/**
 * `write`, refused as an attempt that is no longer valid when it failed
 * because the person it is for is being erased, or what it was read
 * with changed under it (`column` NULL then).
 */
const refusingErased = async <T>(
  write: Promise<T>,
  column: string
): Promise<T> => {
  try {
    return await write;
  } catch (error) {
    // The driver's error, or the one it wraps (drizzle names the query).
    const cause: unknown = error instanceof Error ? error.cause : undefined;
    const failed = [error, cause].some(
      (each) =>
        each instanceof Error &&
        each.message.includes("NOT NULL") &&
        each.message.includes(column)
    );
    if (failed) {
      throw connectionErrors.create("connection.flow_invalid");
    }
    throw error;
  }
};

/** The connector's server still as `server` read it, or true for a provider no connector row backs. */
const serverStill = (server: ConnectorServer | undefined): SQL =>
  server === undefined ? sql`1` : serverStands(server);

/**
 * Refuses a connect act whose provider was read from a built-in's row at
 * an address this release's entry doesn't name: another release's
 * isolate may have moved the row back to its own address since this one
 * moved it (`prepareBuiltIn`), and no sign-in is built, nor key checked,
 * for an address this release doesn't name.
 */
const requireItsAddress = (provider: Pick<ProviderConfig, "connector">) => {
  if (!atItsAddress(provider.connector)) {
    throw connectionErrors.create("connection.provider_unavailable");
  }
};

/** Starts a flow: the provider URL to send the person's browser to. */
export const startConnection = async (
  env: Env,
  request: unknown
): Promise<{ url: string; relayed: boolean }> => {
  const {
    person,
    provider: providerId,
    scope,
    origin,
    callbackOrigin,
    returnTo,
    classes,
    sharedMailbox,
    client: entered,
    ...rest
  } = connectionErrors.parse(
    "connection.invalid",
    startConnectionSchema,
    request
  );
  if (!mayStart(person, scope, entered)) {
    await auditRefusal(env, person, "connection.connect", {
      provider: providerId,
      scope,
      outcome: "refused",
      reason: "role.forbidden",
    });
    throw roleErrors.create("role.forbidden");
  }
  if (new URL(origin).origin !== origin) {
    throw connectionErrors.create("connection.provider_unavailable");
  }
  await prepareBuiltIn(env, providerId, origin, enteredBy(person, entered));
  const found = await ready(env, providerId);
  requireItsAddress(found.provider);
  // What it asks for now, where its row's recorded offer holds none of
  // its entry's scopes: read again, for this sign-in alone.
  const { client, vault } = found;
  const provider = await offeredNow(found.provider);
  await requireConnectable(env, provider, scope, person);
  // The directory's and the documents' connections read
  // for the organization: its own, never a person's.
  if (provider.sharedOnly === true && scope !== "shared") {
    throw connectionErrors.create("connection.invalid");
  }
  // A suite's flow is pinned to the organization's tenant; an app's has
  // none, so it is always "" (`isTenant`).
  const tenant = provider.pinned ? (rest.tenant ?? "").toLowerCase() : "";
  // A directory's flow for any organization signs in where the provider
  // offers them all; the one it is for comes with its tokens.
  const open = tenant === anyTenant ? provider.openTenant : undefined;
  const at = open === undefined ? tenant : open.at;
  // A client registered with this deployment's own callback (an MCP
  // server's, but Grasp's app at its vendor) never goes through a relay.
  const relay = provider.ownCallback === true ? undefined : callbackOrigin;
  if (
    !(provider.isTenant(tenant) || open !== undefined) ||
    // Only a stage's relay, for a client hosted in that same stage.
    (relay !== undefined && relayedClientOf(origin, relay) === null)
  ) {
    throw connectionErrors.create("connection.provider_unavailable");
  }

  const state = randomToken();
  const verifier = randomToken();
  const stateHash = await sha256Hex(state);
  // The flow keeps it, and its exchange names this same one (`finishConnection`).
  const redirectUri =
    relay === undefined
      ? new URL(connectionCallbackPath, origin).href
      : relayRedirectUri(relay);
  await refusingErased(
    drizzle(env.DB)
      .insert(oauthFlows)
      .values({
        stateHash,
        // NULL, which fails the insert, for someone whose erasure began: a
        // start already under way leaves no flow of theirs behind it. So
        // too where its connector's row no longer holds the server and
        // client it was read with: a move, or a client entered again,
        // deleted the flows started before it, and this one is too.
        userId: sql`(SELECT ${person.userId} WHERE NOT ${erasureBegan(person.userId)} AND ${serverStill(provider.connector)})`,
        provider: provider.id,
        scope,
        tenant,
        redirectUri,
        returnTo,
        verifier: await vault.seal(verifier, flowContext(stateHash)),
        expiresAt: new Date(Date.now() + oauthFlowLifetimeMs),
      }),
    "oauth_flows.user_id"
  );

  const url = new URL(provider.authorizationEndpoint(at));
  const params = {
    ...provider.authorizationParams(at),
    response_type: "code",
    client_id: client.id,
    redirect_uri: redirectUri,
    scope: (
      (classes === undefined
        ? undefined
        : rightsFor(provider.id, classes, sharedMailbox === true)) ??
      provider.scopes
    ).join(provider.scopeSeparator),
    state,
    code_challenge: await pkceChallenge(verifier),
    code_challenge_method: "S256",
  };
  for (const [key, value] of Object.entries(params)) {
    // A provider that names no scopes is asked for none.
    if (key !== "scope" || value !== "") {
      url.searchParams.set(key, value);
    }
  }
  return { url: url.href, relayed: relay !== undefined };
};

/**
 * How long a taken flow holds its row at most: its code exchanged, its
 * account checked and read, what it got kept. Should its finish never end
 * (the Worker stopped), an owed revoke waits no longer for it.
 */
const finishingForMs = 5 * 60 * 1000;

/**
 * Takes the flow `state` names: marked finishing before anything is
 * checked, so it is spent whatever happens next, even when it isn't this
 * person's. Its row is kept until `doneWith`, so an owed revoke of the
 * grant it may come back with waits for it (revocations.ts): the tokens a
 * consent just handed back are never revoked before they are kept.
 */
const takeFlow = async (env: Env, state: string) => {
  const stateHash = await sha256Hex(state);
  const [flow] = await drizzle(env.DB)
    .update(oauthFlows)
    .set({ finishingUntil: new Date(Date.now() + finishingForMs) })
    .where(
      and(
        eq(oauthFlows.stateHash, stateHash),
        isNull(oauthFlows.finishingUntil)
      )
    )
    .returning();
  return flow;
};

/** Deletes `flow`, taken, once its finish is done, however it went. */
const doneWith = async (env: Env, flow: FlowRow): Promise<void> => {
  await drizzle(env.DB)
    .delete(oauthFlows)
    .where(eq(oauthFlows.stateHash, flow.stateHash));
};

/**
 * Where the live flow `request` names was going back to, if the same
 * person started it: read, never taken, so finishing it is as before. A
 * flow that fails sends its person back there with why.
 */
export const flowReturn = async (
  env: Env,
  request: unknown
): Promise<string | undefined> => {
  const parsed = flowReturnSchema.safeParse(request);
  if (!parsed.success) {
    return undefined;
  }
  const { person, state } = parsed.data;
  const stateHash = await sha256Hex(state);
  const [flow] = await drizzle(env.DB)
    .select({
      userId: oauthFlows.userId,
      returnTo: oauthFlows.returnTo,
      expiresAt: oauthFlows.expiresAt,
    })
    .from(oauthFlows)
    .where(eq(oauthFlows.stateHash, stateHash));
  return flow !== undefined &&
    flow.userId === person.userId &&
    flow.expiresAt.getTime() > Date.now()
    ? flow.returnTo
    : undefined;
};

/**
 * Spends the flow `state` names, if it is one: a flow that came back but
 * can't finish (no session, a malformed request) can't be finished later
 * with the same code.
 */
export const abandonFlow = async (env: Env, state: unknown): Promise<void> => {
  const parsed = finishConnectionSchema.shape.state.safeParse(state);
  if (!parsed.success) {
    return;
  }
  const flow = await takeFlow(env, parsed.data);
  if (flow !== undefined) {
    await doneWith(env, flow);
  }
};

/**
 * Drops tokens minted for a connection that won't be made, revoking them
 * unless an active connection holds the same account: at Google, revoking
 * any token of a grant revokes all of it. One that needs connecting again
 * has no grant to lose, so what was minted for its account is revoked.
 */
const dropMint = async (
  env: Env,
  { provider, client }: Ready,
  tokens: TokenSet,
  accountId: string | undefined
): Promise<void> => {
  const held =
    accountId === undefined
      ? undefined
      : await connectionHolding(env, provider.id, accountId);
  if (held?.status !== "active") {
    await discardMint(provider, client, tokens);
  }
};

/**
 * A new connection refused for an owner whose erasure began, or for a
 * flow that no longer stands (`storeConnection`).
 */
const isUnkept = (error: unknown): boolean =>
  error instanceof Error &&
  error.message.includes("NOT NULL") &&
  error.message.includes("connections.id");

/** A second live connection to the same account (the unique index). */
const isDuplicate = (error: unknown): boolean =>
  error instanceof Error &&
  error.message.includes("UNIQUE") &&
  error.message.includes("connections");

/** What a connection keeps of its sign-in: tokens or a key, sealed. */
type Kept = Parameters<typeof firstTokens>[2];

/** The address a key was sealed with, of a connection reached through the company network. */
const companyNetworkOf = (kept: Kept): string | null =>
  "refreshToken" in kept ? null : (kept.companyNetwork ?? null);

/**
 * What a connection's event says of the company network it is reached
 * through (network/company-network.ts): its address now, and the one it had
 * before where that changed, so every change is one event with both.
 */
const companyNetworkDetail = (
  kept: Kept,
  before: string | null
): Record<string, AuditDetailValue> => {
  const after = companyNetworkOf(kept);
  return {
    ...(after !== null && { companyNetwork: after }),
    ...(before !== null &&
      before !== after && { previousCompanyNetwork: before }),
  };
};

/**
 * The address a connection counts as confirmed when it is connected: the
 * account's, as its provider's checked ID token gave it, for a provider
 * that confirms addresses at each renewal (`confirmAddress`); none for any
 * other.
 */
const confirmedAddressOf = (
  provider: ProviderConfig,
  account: ProviderAccount
): string | null =>
  provider.kind === "oauth" && provider.confirmAddress !== undefined
    ? (account.email?.toLowerCase() ?? null)
    : null;

/**
 * What a connection is connected for: its scope, and its tenant if pinned.
 * `stateHash` is the sign-in flow it came back through; `connector` the
 * connector's server a key was checked at; `liveVersion` the version of a
 * client's connector whose sign-in checked it.
 */
type Target = Pick<FlowRow, "scope" | "tenant"> & {
  stateHash?: string;
  connector?: ConnectorServer;
  liveVersion?: { connector: string; version: string };
};

/**
 * That what `target` was checked against still stands, as SQL. A move of
 * its connector's server (mcp/server-providers.ts `prepareBuiltIn`)
 * deletes its sign-in flows and changes the connector's URL or how it
 * signs in, and then what a flow's code was exchanged for, or a key
 * checked at the old server or in the old header, is kept nowhere. Nor is
 * a key a client connector's version checked once another version, or
 * none, is live: approving or withdrawing a version as the key is looked
 * up keeps nothing of it.
 */
const flowStands = ({ stateHash, connector, liveVersion }: Target): SQL =>
  sql.join(
    [
      stateHash === undefined
        ? sql`1`
        : sql`EXISTS (SELECT 1 FROM ${oauthFlows} WHERE ${oauthFlows.stateHash} = ${stateHash})`,
      serverStill(connector),
      liveVersion === undefined
        ? sql`1`
        : sql`EXISTS (SELECT 1 FROM ${clientConnectors} WHERE ${clientConnectors.id} = ${liveVersion.connector} AND ${clientConnectors.liveVersion} = ${liveVersion.version})`,
    ],
    sql` AND `
  );

/**
 * The version of a client's connector a connection's event names: the one
 * whose sign-in checked its key (`Target.liveVersion`). None for any other.
 */
const versionDetail = ({
  liveVersion,
}: Target): Record<string, AuditDetailValue> =>
  liveVersion === undefined ? {} : { connectorVersion: liveVersion.version };

/** A connection's tenant: none (`null`) for an app's (`""`). */
const tenantOf = ({ tenant }: Target): string | null =>
  tenant === "" ? null : tenant;

interface Keeping {
  provider: ProviderConfig;
  vault: Vault;
}

/**
 * The hosts a connection signed in with, as its events record them: one
 * member a template, `hosts.<name>` (a connector's template names are its
 * own), each a host short enough for an audit value.
 */
const hostsDetail = ({ hosts = {} }: Kept): Record<string, string> =>
  Object.fromEntries(
    Object.entries(hosts).map(([template, host]) => [
      `hosts.${hostTemplateOf(template)?.name ?? ""}`,
      host,
    ])
  );

/**
 * Stores a new connection with its tokens, the reads it starts allowed
 * and its event, all or nothing: a native one starts Read only, each of
 * its tools that only reads allowed but a suite's whose class is off for
 * everyone (`classes`: calls/tool-choices.ts `readsAllowedAtFirst`), and its
 * one `connection.connect` says how many (`readsAllowed`), counted in the
 * batch. Only here: signing in again, reconnecting, renewing in place and
 * a new key leave a connection's choices as they are.
 */
const storeConnection = async (
  env: Env,
  { provider, vault }: Keeping,
  flow: Target,
  person: ConnectionPerson,
  account: ProviderAccount,
  tokens: Kept,
  addresses: AccountAddresses | undefined,
  classes: readonly CompanyToolClass[]
): Promise<Connected> => {
  const connectionId = crypto.randomUUID();
  const now = new Date();
  const db = drizzle(env.DB);
  const stored = {
    id: connectionId,
    scope: flow.scope,
    ownerUserId: flow.scope === "personal" ? person.userId : null,
    serverKind: isConnectorId(provider.id) ? "connector" : "native",
    server: provider.server,
    provider: provider.id,
  } as const;
  const reads = await readsAllowedAtFirst(
    env,
    stored,
    classes,
    person.userId,
    now
  );
  const { written } = await recordEventWith(
    env,
    [
      db.insert(connections).values({
        ...stored,
        // NULL, which fails the batch, for a person whose erasure began, or
        // once its flow is gone: a flow of theirs still under way, or one
        // whose connector's sign-in moved, connects nothing after it.
        id: sql`(SELECT ${connectionId} WHERE ${flowStands(flow)}${
          flow.scope === "personal"
            ? sql` AND NOT ${erasureBegan(person.userId)}`
            : sql``
        })`,
        status: "active",
        companyNetwork: companyNetworkOf(tokens),
        tenant: tenantOf(flow),
        accountId: account.id,
        accountName: account.name,
        accountEmail: account.email?.toLowerCase() ?? null,
        verifiedEmail: confirmedAddressOf(provider, account),
        verifiedEmailAt:
          confirmedAddressOf(provider, account) === null ? null : new Date(),
        accountAddresses: addresses?.receives ?? null,
        accountSenders: addresses?.sends ?? null,
        connectedBy: person.userId,
        createdAt: now,
        updatedAt: now,
      }),
      db
        .insert(connectionTokens)
        .values(await firstTokens(vault, connectionId, tokens, now)),
      ...reads,
    ],
    connectionEvent(person, "connection.connect", connectionId, {
      provider: provider.id,
      scope: flow.scope,
      ...companyNetworkDetail(tokens, null),
      outcome: "ok",
      ...hostsDetail(tokens),
      ...versionDetail(flow),
    }),
    {
      from: connections,
      where: eq(connections.id, connectionId),
      ...(stored.serverKind === "native" && {
        counted: {
          readsAllowed: sql`SELECT count(*) FROM ${connectionToolChoices} WHERE ${connectionToolChoices.connectionId} = ${connectionId}`,
        },
      }),
    }
  );
  // The Reads' insert comes last, after the connection's and its tokens'.
  // As written: a block may have left every one of them out.
  const started = reads.length > 0 ? written.at(-1) : undefined;
  return {
    connectionId,
    startedReads: Array.isArray(started) && started.length > 0,
  };
};

/** What a connection signed in to again takes of the sign-in. */
const signedInAgain = (
  provider: ProviderConfig,
  flow: Target,
  account: ProviderAccount,
  addresses: AccountAddresses | undefined,
  now: Date
) => ({
  tenant: tenantOf(flow),
  accountName: account.name,
  accountEmail: account.email?.toLowerCase() ?? null,
  pastVerifiedEmails: pastAddressesAfter(confirmedAddressOf(provider, account)),
  verifiedEmail: confirmedAddressOf(provider, account),
  verifiedEmailAt: confirmedAddressOf(provider, account) === null ? null : now,
  // A lookup that failed keeps what was read before.
  ...(addresses === undefined
    ? {}
    : {
        accountAddresses: addresses.receives,
        accountSenders: addresses.sends,
      }),
  // Read again, for the account it holds now (mcp/mcp-connectors.ts).
  toolListReadAt: null,
  toolListFreshUntil: null,
  toolListProtocolVersion: null,
  toolListTriedAt: null,
  updatedAt: now,
});

/**
 * Gives `held`, whose grant ran out, the tokens of a new one and makes it
 * active again, in one write with its event. Only while it still needs
 * them: of two reconnects at once one does it, and one that a disconnect
 * got ahead of does nothing. Its ID if this call did, and `undefined` if
 * it didn't or there was none to reconnect.
 */
const reconnect = async (
  env: Env,
  { provider, vault }: Keeping,
  flow: Target,
  person: ConnectionPerson,
  held: ConnectionRow | undefined,
  account: ProviderAccount,
  tokens: Kept,
  addresses: AccountAddresses | undefined
): Promise<string | undefined> => {
  if (held === undefined) {
    return undefined;
  }
  const now = new Date();
  const db = drizzle(env.DB);
  const row = await firstTokens(vault, held.id, tokens, now);
  const stillWaiting = sql`${connections.id} = ${held.id} AND ${connections.status} = 'needs_reauth' AND NOT ${ownerErased(held.id)} AND ${flowStands(flow)}`;
  const reconnected = await recordEventIf(
    env,
    connectionEvent(person, "connection.reconnected", held.id, {
      provider: provider.id,
      scope: held.scope,
      ...companyNetworkDetail(tokens, held.companyNetwork),
      ...hostsDetail(tokens),
      outcome: "ok",
      ...versionDetail(flow),
    }),
    { from: connections, where: stillWaiting },
    [
      // Before the status changes: the same condition guards both.
      db.insert(connectionTokens).select(
        db
          .select({
            connectionId: sql<string>`${row.connectionId}`.as("connection_id"),
            sealed: sql<string>`${row.sealed}`.as("sealed"),
            accessExpiresAt: sql<Date>`${row.accessExpiresAt.getTime()}`.as(
              "access_expires_at"
            ),
            generation: sql<number>`${row.generation}`.as("generation"),
            refreshUntil: sql<null>`NULL`.as("refresh_until"),
            grantedScopes: sql<string | null>`${row.grantedScopes}`.as(
              "granted_scopes"
            ),
            updatedAt: sql<Date>`${now.getTime()}`.as("updated_at"),
            pausedUntil: sql<null>`NULL`.as("paused_until"),
          })
          .from(connections)
          .where(stillWaiting)
      ),
      // Its server's tool list was read for the account it held before.
      db
        .delete(connectionTools)
        .where(
          sql`${connectionTools.connectionId} = ${held.id} AND EXISTS (SELECT 1 FROM ${connections} WHERE ${stillWaiting})`
        ),
      // Signing in again gives failing sources a fresh start.
      signedInSources(db, held.id, stillWaiting),
      db
        .update(connections)
        .set({
          status: "active",
          ...signedInAgain(provider, flow, account, addresses, now),
          companyNetwork: companyNetworkOf(tokens),
        })
        .where(stillWaiting),
    ]
  );
  return reconnected ? held.id : undefined;
};

/**
 * Gives `held`, an active connection `renewsInPlace` names, the tokens of
 * the sign-in just made, in one write with its event, only while it is
 * still active. The tokens' generation starts at the time, past any the
 * old ones reached, so a refresh of the old ones still under way can't
 * write over them (`firstTokens`). Its ID if this call did, `undefined`
 * if it was disconnected or marked for reconnecting meanwhile.
 */
const renewInPlace = async (
  env: Env,
  { provider, vault }: Keeping,
  flow: Target,
  person: ConnectionPerson,
  held: ConnectionRow | undefined,
  account: ProviderAccount,
  tokens: Kept,
  addresses: AccountAddresses | undefined
): Promise<string | undefined> => {
  if (held === undefined || !renewsInPlace(held, flow, provider)) {
    return undefined;
  }
  const now = new Date();
  const db = drizzle(env.DB);
  const row = await firstTokens(vault, held.id, tokens, now);
  const stillActive = sql`${connections.id} = ${held.id} AND ${connections.status} = 'active' AND NOT ${ownerErased(held.id)} AND ${flowStands(flow)}`;
  const renewed = await recordEventIf(
    env,
    connectionEvent(person, "connection.reconnected", held.id, {
      provider: provider.id,
      scope: held.scope,
      ...companyNetworkDetail(tokens, held.companyNetwork),
      ...hostsDetail(tokens),
      outcome: "ok",
      ...versionDetail(flow),
    }),
    { from: connections, where: stillActive },
    [
      db
        .update(connectionTokens)
        .set({
          sealed: row.sealed,
          accessExpiresAt: row.accessExpiresAt,
          generation: row.generation,
          refreshUntil: null,
          grantedScopes: row.grantedScopes,
          updatedAt: now,
        })
        .where(
          sql`${connectionTokens.connectionId} = ${held.id} AND EXISTS (SELECT 1 FROM ${connections} WHERE ${stillActive})`
        ),
      // Its server's tool list was read for the account it held before.
      db
        .delete(connectionTools)
        .where(
          sql`${connectionTools.connectionId} = ${held.id} AND EXISTS (SELECT 1 FROM ${connections} WHERE ${stillActive})`
        ),
      // Signing in again gives failing sources a fresh start.
      signedInSources(db, held.id, stillActive),
      db
        .update(connections)
        .set({
          ...signedInAgain(provider, flow, account, addresses, now),
          companyNetwork: companyNetworkOf(tokens),
        })
        .where(stillActive),
    ]
  );
  return renewed ? held.id : undefined;
};

/**
 * Records a flow that didn't finish, naming the connection that holds the
 * account it came back with, if one does.
 */
type Refuse = (
  reason: string,
  about?: { outcome?: "refused" | "failed"; connectionId?: string }
) => Promise<void>;

type RefusalReason =
  | "connection.connector_exists"
  | "connection.consent_partial"
  | "connection.scopes_refused"
  | "connection.wrong_account"
  | "connection.not_own_account"
  | "connection.already_connected"
  | "connection.provider_refused"
  | "connection.flow_invalid";

/**
 * Why a flow that came back with an account `held` holds is refused; none
 * when it may have it: reconnected after its grant ran out (`reconnects`),
 * or renewed in place (`renewsInPlace`) with a grant that holds all it
 * held before. A narrower one is refused, and the working connection
 * keeps its tokens (`drop` revokes nothing an active one holds).
 */
const heldRefusal = async (
  env: Env,
  provider: ProviderConfig,
  flow: Target,
  person: ConnectionPerson,
  held: ConnectionRow | undefined,
  kept: Kept
): Promise<RefusalReason | undefined> => {
  if (held === undefined || reconnects(held, flow, person)) {
    return undefined;
  }
  if (!renewsInPlace(held, flow, provider)) {
    return "connection.already_connected";
  }
  const asHeld =
    provider.kind === "oauth" &&
    "accessToken" in kept &&
    renewedAsGranted(provider, kept, await grantedScopesOf(env, held.id));
  // Only the directory's connection renews in place: its grant must be
  // what it asks for, which an admin consenting for the company gives.
  return asHeld ? undefined : "connection.scopes_refused";
};

/**
 * Keeps what a sign-in got (tokens, or a key) for `account`, once it is
 * known to be an account the person may connect: their own for a personal
 * connection, and held by no other connection, unless by one the person
 * may reconnect (`reconnects`), which gets it; and, for tokens, granted
 * what `asked` needs where it is asked by class (`holdsClassRights`). The
 * connection's ID. Whatever isn't kept is dropped (`drop`).
 */
const keepAccount = async (
  env: Env,
  setUp: Keeping,
  flow: Target,
  person: ConnectionPerson,
  account: ProviderAccount,
  kept: Kept,
  /** What a consent's grant must hold; none for a key. */
  asked: ConsentAsked | undefined,
  /**
   * The classes on for anyone, as core sent them: which reads a new
   * native connection starts allowed (`storeConnection`).
   */
  classes: readonly CompanyToolClass[],
  /** Drops what was minted for the sign-in; none for a key. */
  drop: ((accountId: string | undefined) => Promise<void>) | undefined,
  refuse: Refuse
): Promise<Connected> => {
  const { provider } = setUp;
  const held = await connectionHolding(env, provider.id, account.id);
  const replacement = supersededBy(provider.connector);
  const refusal = async (reason: RefusalReason): Promise<never> => {
    // Even an account refused here may be one an active connection holds.
    await drop?.(account.id);
    await refuse(reason, { connectionId: held?.id });
    throw connectionErrors.create(
      reason,
      reason === "connection.connector_exists" ? replacement : undefined
    );
  };
  if (
    flow.scope === "personal" &&
    !isOwnAccount(person, provider.id, account)
  ) {
    return await refusal("connection.not_own_account");
  }
  const refused = await heldRefusal(env, provider, flow, person, held, kept);
  if (refused !== undefined) {
    return await refusal(refused);
  }
  // Every right the classes on need, in any order, case or prefix, with
  // more besides: a person may leave a right unticked on Google's consent
  // screen, and an organization's policy may grant less, and such a grant
  // would fail at the provider's first call. Asked after the account is
  // known to be one they may connect: someone signed in with another
  // account is told that, not to allow more of it.
  if (
    asked !== undefined &&
    "accessToken" in kept &&
    !holdsClassRights(
      provider.id,
      kept.scope ?? null,
      asked.classes,
      asked.sharedMailbox
    )
  ) {
    return await refusal("connection.consent_partial");
  }
  // The account's own addresses, read with the token just issued where
  // its connector's sign-in declares a reader: core counts mail to and
  // from them as the account's (connectors/account-addresses.ts).
  const addresses =
    provider.kind === "oauth" && "accessToken" in kept
      ? await accountAddressesOf(env, provider, kept)
      : undefined;
  try {
    // Stored as new when there is nothing to reconnect, or no longer:
    // disconnected at the same moment, the account connects as new;
    // reconnected by another flow, it is a duplicate.
    const again =
      (await reconnect(
        env,
        setUp,
        flow,
        person,
        held,
        account,
        kept,
        addresses
      )) ??
      (await renewInPlace(
        env,
        setUp,
        flow,
        person,
        held,
        account,
        kept,
        addresses
      ));
    if (again !== undefined) {
      return { connectionId: again, startedReads: false };
    }
    if (replacement === undefined) {
      return await storeConnection(
        env,
        setUp,
        flow,
        person,
        account,
        kept,
        addresses,
        classes
      );
    }
  } catch (storeError) {
    // Their erasure began as the flow finished, or its connector's sign-in
    // moved: nothing is made of it, and the tokens minted for it are
    // dropped.
    if (isUnkept(storeError)) {
      await drop?.(account.id);
      await refuse("connection.flow_invalid", { connectionId: held?.id });
      throw connectionErrors.create("connection.flow_invalid");
    }
    // Connected at the same moment by another flow: the grant is theirs.
    if (isDuplicate(storeError)) {
      await refuse("connection.already_connected", {
        connectionId: held?.id,
      });
      throw connectionErrors.create("connection.already_connected");
    }
    await drop?.(account.id);
    throw storeError;
  }
  // A disconnect during sign-in, or a flow started before this release,
  // must not create a new account on a superseded URL connector.
  return await refusal("connection.connector_exists");
};

/**
 * Keeps the tokens a flow came back with, once they are known to be for an
 * account the person may connect: for a suite, in the organization's
 * tenant; for an app, one the app's lookup names; granted what it asks
 * where it must hold exactly that (`grantedAsAsked`); and as `keepAccount`
 * says, with `asked`. Tokens that aren't kept are dropped (`dropMint`).
 */
const keepTokens = async (
  env: Env,
  setUp: Ready,
  flow: FlowRow,
  person: ConnectionPerson,
  tokens: TokenSet,
  asked: ConsentAsked,
  refuse: Refuse
): Promise<Connected> => {
  const { provider, client } = setUp;
  const account = await provider.account(
    tokens,
    flow.tenant,
    client.id,
    ownerOf(flow, person)
  );
  const drop = async (accountId: string | undefined): Promise<void> => {
    await dropMint(env, setUp, tokens, accountId);
  };
  const refusal = async (reason: RefusalReason): Promise<never> => {
    const accountId = account?.id ?? provider.subject?.(tokens);
    // An app's tokens whose account its lookup didn't name could be a
    // grant a live connection holds (an app may issue the same refresh
    // token again, or revoke the whole grant with any one): kept from
    // revoking, they lapse. A suite's ID token always names its subject.
    if (accountId !== undefined || provider.pinned) {
      await drop(accountId);
    }
    const held =
      account === null || accountId === undefined
        ? undefined
        : await connectionHolding(env, provider.id, accountId);
    await refuse(reason, { connectionId: held?.id });
    throw connectionErrors.create(reason);
  };
  if (
    account === null ||
    (provider.hostsFrom !== undefined && tokens.hosts === undefined)
  ) {
    // A suite's account outside the tenant, an app's lookup that named
    // none, or a token response naming a host its template doesn't fit.
    return await refusal(
      provider.pinned
        ? "connection.wrong_account"
        : "connection.provider_refused"
    );
  }
  if (!grantedAsAsked(provider, tokens)) {
    return await refusal("connection.scopes_refused");
  }
  const { refreshToken } = tokens;
  if (refreshToken === undefined) {
    // Without one the connection would die within the hour.
    return await refusal("connection.provider_refused");
  }
  return await keepAccount(
    env,
    setUp,
    flow,
    person,
    account,
    {
      accessToken: tokens.accessToken,
      refreshToken,
      expiresAt: tokens.expiresAt,
      scope: tokens.scope,
      ...(tokens.hosts === undefined ? {} : { hosts: tokens.hosts }),
    },
    asked,
    asked.classes,
    drop,
    refuse
  );
};

/** What a disconnect's event says of a revoke that didn't go: owed, or given up. */
const unmadeRevoke = (
  outcome: RevokeOutcome
): Record<string, AuditDetailValue> => {
  if (outcome === "failed") {
    return { revokePending: true };
  }
  return outcome === "unreadable" ? { revokeGivenUp: "unreadable" } : {};
};

/**
 * Stops `connection`: revokes the grant where the provider can, then
 * marks it disconnected and deletes the tokens, in one write with its
 * event, then drops the actions held for it, which can no longer run. A
 * revoke the provider wouldn't take is owed: a sealed copy of the tokens
 * stays with it, for the clock to revoke with (src/credentials/revocations.ts).
 * So is one of tokens a renewal stored while the old ones were revoked, and one
 * of tokens that don't open is given up, for admins to make by hand.
 * One that can never be made, as its connector's row is off the sign-in its
 * manifest pins, is given up in that same write, with no copy kept.
 * Returns whether the provider revoked the grant, and whether this call
 * stopped it (a concurrent one may have first).
 *
 * One read while it needed connecting again had no grant to revoke, so it
 * is stopped only while it still needs that: if it was reconnected
 * meanwhile, it is read again and stopped as the active connection it is
 * now, with the new grant revoked, not only deleted. `server` is the one
 * asked for the revoke, where many are stopped in one go.
 */
export const stop = async (
  env: Env,
  person: ConnectionPerson | null,
  connection: ConnectionRow,
  detail: Record<string, AuditDetailValue> = {},
  server?: RevocationServer
): Promise<{ revoked: boolean; stopped: boolean }> => {
  const db = drizzle(env.DB);
  const [read] = await db
    .select({ generation: connectionTokens.generation })
    .from(connectionTokens)
    .where(eq(connectionTokens.connectionId, connection.id));
  const revokeOutcome = await revokeAtProvider(env, connection, server);
  const revokedGrant = revokeOutcome === "revoked";
  const offPin =
    typeof revokeOutcome === "object" ? revokeOutcome.offPin : undefined;
  const owed = revokeOutcome === "failed";
  // The tokens stored now aren't the ones read before the revoke.
  const renewed = sql`EXISTS (SELECT 1 FROM ${connectionTokens} WHERE ${connectionTokens.connectionId} = ${connection.id} AND ${connectionTokens.generation} <> ${read?.generation ?? 0})`;
  // Recorded only by the disconnect that stops it, if two run at once.
  const waiting = connection.status === "needs_reauth";
  const stillConnected = waiting
    ? sql`${connections.id} = ${connection.id} AND ${connections.status} = 'needs_reauth'`
    : sql`${connections.id} = ${connection.id} AND ${connections.status} <> 'disconnected'`;
  // Its revokes to give up, while its connector's row is the one read: once
  // that moved, its tokens are the new sign-in's, which takes them.
  const givenUp =
    offPin === undefined
      ? undefined
      : sql`${tokenRevocations.connectionId} = ${connection.id} AND ${serverStands(offPin)} AND EXISTS (SELECT 1 FROM ${connections} WHERE ${connections.id} = ${connection.id} AND ${connections.status} = 'disconnected')`;
  const holdsTokens = sql`EXISTS (SELECT 1 FROM ${connectionTokens} WHERE ${connectionTokens.connectionId} = ${connection.id})`;
  /** The disconnect's event with how its revoke `ended`, recorded while `when`. */
  const disconnectIf = (
    when: SQL,
    ended: Record<string, AuditDetailValue> = {}
  ): GuardedChange => ({
    entry: connectionEvent(person, "connection.disconnect", connection.id, {
      ...detail,
      provider: connection.provider,
      scope: connection.scope,
      outcome: "ok",
      revoked: revokedGrant,
      ...ended,
    }),
    from: connections,
    where: sql`${stillConnected} AND ${when}`,
    writes: [],
  });
  const isStopped = sql`EXISTS (SELECT 1 FROM ${connections} WHERE ${connections.id} = ${connection.id} AND ${connections.status} = 'disconnected')`;
  const writes: GuardedChange["writes"] = [
    db
      .update(connections)
      .set({
        status: "disconnected",
        // The groups its account is in: nothing counts a disconnected
        // connection's, so none are kept (sync/reader-groups.ts).
        readerGroups: null,
        readerGroupsAt: null,
        readerGroupsTriedAt: null,
        readerGroupsReading: null,
        updatedAt: new Date(),
      })
      .where(stillConnected),
    // After the status, by the call that stopped it: the revoke it owes,
    // with a copy of the tokens to revoke with, before they go.
    ...(owed || revokedGrant || givenUp !== undefined
      ? [
          oweRevoke(
            db,
            connection.id,
            "disconnected",
            revokedGrant ? sql`${isStopped} AND ${renewed}` : isStopped
          ),
        ]
      : []),
    ...(revokeOutcome === "unreadable"
      ? [giveUpUnreadable(db, connection.id, "disconnected", isStopped)]
      : []),
    ...(givenUp === undefined
      ? []
      : [
          giveUpOwed(db, givenUp, "moved"),
          db.delete(tokenRevocations).where(givenUp),
        ]),
    // After the status: only a stopped connection's tokens go, and the
    // tool list its connector's server gave it.
    db
      .delete(connectionTokens)
      .where(
        sql`${connectionTokens.connectionId} = ${connection.id} AND EXISTS (SELECT 1 FROM ${connections} WHERE ${connections.id} = ${connection.id} AND ${connections.status} = 'disconnected')`
      ),
    db
      .delete(connectionTools)
      .where(
        sql`${connectionTools.connectionId} = ${connection.id} AND EXISTS (SELECT 1 FROM ${connections} WHERE ${connections.id} = ${connection.id} AND ${connections.status} = 'disconnected')`
      ),
    // And what its tools were allowed to do: a connection made again is
    // another, chosen anew.
    db
      .delete(connectionToolChoices)
      .where(
        sql`${connectionToolChoices.connectionId} = ${connection.id} AND EXISTS (SELECT 1 FROM ${connections} WHERE ${connections.id} = ${connection.id} AND ${connections.status} = 'disconnected')`
      ),
    // And connect's listing of its account's places for the Brain (a
    // mailbox's folders), list and all: nothing reads them once it is
    // stopped, and a connection made again is listed anew.
    db
      .delete(brainListedPlaces)
      .where(
        sql`${brainListedPlaces.connectionId} = ${connection.id} AND EXISTS (SELECT 1 FROM ${connections} WHERE ${connections.id} = ${connection.id} AND ${connections.status} = 'disconnected')`
      ),
    db
      .delete(brainListings)
      .where(
        sql`${brainListings.connectionId} = ${connection.id} AND EXISTS (SELECT 1 FROM ${connections} WHERE ${connections.id} = ${connection.id} AND ${connections.status} = 'disconnected')`
      ),
  ];
  // All recorded before any write, and one at most: tokens renewed since
  // the revoke are owed theirs. While the row read off the pin stands, its
  // revokes are given up; once it moved, the tokens of a sign-in made since
  // are owed theirs, and with none nothing is.
  let changes: Parameters<typeof recordEventsIf>[1] = [
    {
      ...disconnectIf(sql`1`, unmadeRevoke(revokeOutcome)),
      writes,
    },
  ];
  if (revokedGrant) {
    changes = [
      disconnectIf(renewed, { revoked: false, revokePending: true }),
      { ...disconnectIf(sql`NOT ${renewed}`), writes },
    ];
  } else if (offPin !== undefined) {
    changes = [
      disconnectIf(serverStands(offPin), { revokeGivenUp: "moved" }),
      disconnectIf(sql`NOT ${serverStands(offPin)} AND ${holdsTokens}`, {
        revokePending: true,
      }),
      {
        ...disconnectIf(
          sql`NOT ${serverStands(offPin)} AND NOT ${holdsTokens}`
        ),
        writes,
      },
    ];
  }
  const recorded = await recordEventsIf(env, changes);
  const stopped = recorded.includes(true);
  const reconnected =
    waiting && !stopped
      ? await db
          .select()
          .from(connections)
          .where(
            and(
              eq(connections.id, connection.id),
              eq(connections.status, "active")
            )
          )
          .get()
      : undefined;
  if (reconnected !== undefined) {
    return await stop(env, person, reconnected, detail, server);
  }
  await dropPendingActions(
    env,
    eq(pendingActions.connectionId, connection.id),
    "connection.disconnected",
    person
  );
  return {
    revoked: revokedGrant && recorded[0] !== true,
    stopped,
  };
};

/** Why a new directory connection's first read failed: `undefined` when it read. */
type ProbeFailure =
  | "connection.directory_unreadable"
  | "connection.directory_unchecked";

/**
 * Reads the first page of people through `connectionId`, as the daily read
 * does: whether its account can read the directory. A refusal (Google's
 * answer to an account that isn't its admin, `directory.not_admin`;
 * Entra's 401 or 403, `directory.inactive`, on tokens just issued) is
 * `connection.directory_unreadable`; anything else that failed (throttled,
 * a server error, no answer) is `connection.directory_unchecked`.
 */
const probeFailure = async (
  env: Env,
  connectionId: string
): Promise<ProbeFailure | undefined> => {
  try {
    await readDirectory(env, { connectionId, cursor: null });
    return undefined;
  } catch (error) {
    const code = directoryErrors.codeOf(error);
    return code === "directory.not_admin" || code === "directory.inactive"
      ? "connection.directory_unreadable"
      : "connection.directory_unchecked";
  }
};

/** The IDs of `provider`'s connections not disconnected, now. */
const liveConnectionIds = async (
  env: Env,
  provider: string
): Promise<Set<string>> => {
  const rows = await drizzle(env.DB)
    .select({ id: connections.id })
    .from(connections)
    .where(
      and(
        eq(connections.provider, provider),
        ne(connections.status, "disconnected")
      )
    );
  return new Set(rows.map(({ id }) => id));
};

/**
 * How a flow for any organization (`anyTenant`) signs in: its provider's
 * `openTenant`; null for a provider that has none; undefined for a flow
 * pinned to one.
 */
const openOf = (
  provider: OAuthProviderConfig,
  { tenant }: Pick<FlowRow, "tenant">
): OAuthProviderConfig["openTenant"] | null =>
  tenant === anyTenant ? (provider.openTenant ?? null) : undefined;

/**
 * RFC 9207: whether a sign-in's answer, naming `iss`, came from the issuer
 * the sign-in started at; if not, its code goes to no token endpoint (a
 * mix-up of servers).
 */
const fromItsIssuer = (
  { issuer }: Pick<OAuthProviderConfig, "issuer">,
  iss: string | undefined
): boolean =>
  issuer === undefined ||
  (iss === undefined ? !issuer.inAnswers : iss === issuer.id);

/**
 * The flow as its tokens are held to it: for any organization, the one
 * they name. None named, or not one the provider takes (`isTenant`): held
 * to "", where the account check finds no account, whatever the token's
 * claims say (`connection.wrong_account`).
 */
const heldTo = <Flow extends Pick<FlowRow, "tenant">>(
  open: OAuthProviderConfig["openTenant"],
  flow: Flow,
  tokens: TokenSet
): Flow =>
  open === undefined ? flow : { ...flow, tenant: open.of(tokens) ?? "" };

/**
 * Stops the connections of a directory made before `connectionId`, just
 * made (GRA-2171). The directory is read through one connection, and an
 * admin who connects it again with another account (an administrator's
 * instead of one that can't read it) must not leave the one it replaces
 * holding live tokens that no screen shows and nobody can disconnect.
 *
 * Only once the new one has shown it reads: an admin who signs in with an
 * account that can't (their own, not the directory's admin) would
 * otherwise stop a working directory. A new connection whose first read
 * is refused, or failed for the moment, is stopped itself (its own grant,
 * another account's than any earlier connection's, is the one revoked),
 * the earlier ones stay as they are, and the flow is refused with why.
 *
 * Only earlier ones: of two admins connecting at once, the later
 * connection stands. A stop of an earlier one that fails is logged, not
 * answered: the new connection is made, and the next one made stops what
 * this one left.
 */
const replaceEarlierDirectories = async (
  env: Env,
  person: ConnectionPerson,
  connectionId: string,
  refuse: Refuse
): Promise<void> => {
  const db = drizzle(env.DB);
  const made = await db
    .select()
    .from(connections)
    .where(eq(connections.id, connectionId))
    .get();
  if (made === undefined) {
    return;
  }
  const earlier = await db
    .select()
    .from(connections)
    .where(
      and(
        eq(connections.provider, made.provider),
        // Only the same organization's: another company's account is one more list.
        made.tenant === null
          ? isNull(connections.tenant)
          : eq(connections.tenant, made.tenant),
        ne(connections.id, connectionId),
        ne(connections.status, "disconnected"),
        lt(connections.createdAt, made.createdAt)
      )
    )
    .all();
  if (earlier.length === 0) {
    return;
  }
  const failed = await probeFailure(env, connectionId);
  if (failed !== undefined) {
    await stop(env, person, made);
    await refuse(failed, { connectionId });
    throw connectionErrors.create(failed);
  }
  for (const connection of earlier) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- one stop at a time, each with its revoke
      await stop(env, person, connection, { replacedBy: connectionId });
    } catch (error) {
      log.warn("connection.replace_failed", {
        connectionId: connection.id,
        ...errorFields(error),
      });
    }
  }
};

/** The OAuth errors of a client its provider doesn't know or allow (`signInRefusal`). */
const clientRefusals = new Set([
  "invalid_client",
  "unauthorized_client",
  "invalid_scope",
]);

/**
 * What the provider's OAuth `error` turns a sign-in down as: one a
 * built-in's vendor gives for the client the company registered (RFC 6749
 * §4.1.2.1, §5.2: a client it doesn't know or allow, or scopes the app it
 * registered lacks) says an admin enters it again; any other, Grasp's
 * app's refusal among them, that it didn't finish.
 */
const signInRefusal = async (
  env: Env,
  providerId: string,
  error: string | undefined
): Promise<"connection.client_refused" | "connection.provider_refused"> => {
  if (
    error === undefined ||
    !clientRefusals.has(error) ||
    builtIn(providerId) === undefined
  ) {
    return "connection.provider_refused";
  }
  const row = await connectorRow(env.DB, providerId);
  return row?.registration === "preregistered"
    ? "connection.client_refused"
    : "connection.provider_refused";
};

/**
 * Whether connector row `row` of built-in `id` signs in with Grasp's app
 * as the deployment holds it now (`holdsServer`): not with a client the
 * company entered, nor with an app of Grasp's replaced since, nor at a
 * sign-in the release no longer pins.
 */
const signsInWithGraspsApp = (
  env: Env,
  id: string,
  row: Parameters<typeof holdsServer>[0] | undefined
): boolean => {
  const found = builtIn(id);
  return (
    row?.registration === "grasp" &&
    found !== undefined &&
    holdsServer(row, found.mcp, graspClientOf(env, id))
  );
};

/**
 * Keeps a flow that sends `to.userId` to install Grasp's app at the vendor
 * of `connectionId`, and back: a state of its own (`installStatePrefix`),
 * for the same person, scope and page to return to as `to`, coming back
 * through `to.redirectUri`, the relay, its connection's ID sealed where a
 * sign-in's verifier is, for as long as a sign-in's flow. Only where
 * `provider`'s connector was read signing in with Grasp's app
 * (`signsInWithGraspsApp`), else `connection.provider_unavailable`. The
 * insert itself holds what allowed it, in its one statement: refused
 * (`connection.flow_invalid`) for someone whose erasure began, where the
 * connector's row no longer holds the server and client `provider` was
 * read with (`serverStill`: an admin entering the company's client
 * meanwhile), or where the connection is no longer active, of `to`'s
 * provider and scope, and, if personal, `to.userId`'s (a disconnect
 * meanwhile).
 */
const keepInstallFlow = async (
  env: Env,
  { vault, provider }: Pick<Ready, "vault" | "provider">,
  to: Pick<
    FlowRow,
    "userId" | "provider" | "scope" | "tenant" | "redirectUri" | "returnTo"
  >,
  connectionId: string
): Promise<string> => {
  if (!signsInWithGraspsApp(env, to.provider, provider.connector)) {
    throw connectionErrors.create("connection.provider_unavailable");
  }
  const state = `${installStatePrefix}${randomToken()}`;
  const stateHash = await sha256Hex(state);
  const connectionStill = sql`EXISTS (SELECT 1 FROM ${connections} WHERE ${connections.id} = ${connectionId} AND ${connections.provider} = ${to.provider} AND ${connections.scope} = ${to.scope} AND ${connections.status} = 'active' AND (${connections.scope} = 'shared' OR ${connections.ownerUserId} = ${to.userId}))`;
  await refusingErased(
    drizzle(env.DB)
      .insert(oauthFlows)
      .values({
        stateHash,
        // NULL, which fails the insert, for someone whose erasure began,
        // where the connector's row moved since, or where the connection
        // is no longer what it was when the flow was allowed.
        userId: sql`(SELECT ${to.userId} WHERE NOT ${erasureBegan(to.userId)} AND ${serverStill(provider.connector)} AND ${connectionStill})`,
        provider: to.provider,
        scope: to.scope,
        tenant: to.tenant,
        // Where the vendor sends the browser back: the relay.
        redirectUri: to.redirectUri,
        returnTo: to.returnTo,
        verifier: await vault.seal(connectionId, flowContext(stateHash)),
        expiresAt: new Date(Date.now() + oauthFlowLifetimeMs),
      }),
    "oauth_flows.user_id"
  );
  return state;
};

/**
 * Where `flow`, which just made or mended `connectionId`, sends its person
 * on to rather than back: the page where Grasp's app at its vendor is
 * installed (installations.ts), with a state of its own for the way back,
 * kept as a flow is, for the same person, scope and page to return to,
 * its connection's ID sealed where a sign-in's verifier is. Only for a
 * built-in that counts its app's installations, signed in to with Grasp's
 * app rather than a client the company entered, where the deployment
 * names the page, the flow came through the relay, which the vendor sends
 * the browser back to, and the count with `accessToken` is none: a count
 * that can't be read leaves the flow to end as any other. Kept only while
 * the connector's row still holds the server and client the flow was
 * finished with (`serverStill`): an admin entering the company's client
 * meanwhile leaves no way back for Grasp's app.
 */
const installLeg = async (
  env: Env,
  setUp: Ready,
  flow: FlowRow,
  connectionId: string,
  accessToken: string
): Promise<Pick<FlowFinished, "install">> => {
  const relayed =
    URL.parse(flow.redirectUri)?.pathname === connectionsRelayPath;
  const check = relayed ? builtIn(flow.provider)?.mcp.installations : undefined;
  const install =
    check === undefined
      ? undefined
      : graspClientOf(env, flow.provider)?.install;
  if (
    check === undefined ||
    install === undefined ||
    !signsInWithGraspsApp(env, flow.provider, setUp.provider.connector) ||
    (await isInstalled(check, accessToken, flow.provider)) !== false
  ) {
    return {};
  }
  try {
    const state = await keepInstallFlow(env, setUp, flow, connectionId);
    return { install: installAddress(install, state) };
  } catch {
    return {};
  }
};

/** Finishes `flow`, taken, as `finishConnection` says. */
const finishFlow = async (
  env: Env,
  person: ConnectionPerson,
  flow: FlowRow | undefined,
  {
    code,
    error,
    iss,
    classes,
    sharedMailbox,
  }: Pick<
    FinishConnection,
    "code" | "error" | "iss" | "classes" | "sharedMailbox"
  >
): Promise<FlowFinished> => {
  const refuse: Refuse = async (
    reason,
    {
      outcome = "refused",
      connectionId,
    }: NonNullable<Parameters<Refuse>[1]> = {}
  ) => {
    await auditRefusal(
      env,
      person,
      "connection.connect",
      {
        provider: flow?.provider ?? null,
        scope: flow?.scope ?? null,
        outcome,
        reason,
      },
      connectionId
    );
  };
  const live =
    flow !== undefined &&
    flow.expiresAt.getTime() > Date.now() &&
    flow.userId === person.userId;
  if (!live) {
    await refuse("connection.flow_invalid");
    throw connectionErrors.create("connection.flow_invalid");
  }
  // The role is read again: it may have changed since the flow started.
  if (!mayManage(person, flow.scope)) {
    await refuse("role.forbidden");
    throw roleErrors.create("role.forbidden");
  }
  if (code === undefined || error !== undefined) {
    const refused = await signInRefusal(env, flow.provider, error);
    await refuse(refused, { outcome: "failed" });
    throw connectionErrors.create(refused);
  }
  const setUp = await ready(env, flow.provider);
  // A move of its connector's sign-in since the flow was taken deletes it
  // (`flowStands`): its code then goes to no token endpoint, the new
  // server's least of all.
  const [standing] = await drizzle(env.DB)
    .select({ stateHash: oauthFlows.stateHash })
    .from(oauthFlows)
    .where(eq(oauthFlows.stateHash, flow.stateHash));
  // Nor is a code exchanged for a connector whose row is at an address
  // its release no longer names: its token would be for that address.
  if (standing === undefined || !atItsAddress(setUp.provider.connector)) {
    await refuse("connection.flow_invalid");
    throw connectionErrors.create("connection.flow_invalid");
  }
  const { provider, client, vault } = setUp;
  if (!fromItsIssuer(provider, iss)) {
    await refuse("connection.provider_refused");
    throw connectionErrors.create("connection.provider_refused");
  }

  // A flow for any organization: exchanged where it signed in, then held,
  // as a pinned flow is, to the organization its tokens name.
  const open = openOf(provider, flow);
  // A pinned flow's tenant, checked again: one the release now refuses,
  // since the flow started, redeems no code.
  if (
    open === null ||
    (open === undefined && !provider.isTenant(flow.tenant))
  ) {
    await refuse("connection.flow_invalid");
    throw connectionErrors.create("connection.flow_invalid");
  }
  let tokens: TokenSet;
  try {
    tokens = await exchangeCode(provider, client, open?.at ?? flow.tenant, {
      code,
      redirectUri: flow.redirectUri,
      verifier: await vault.open(flow.verifier, flowContext(flow.stateHash)),
    });
  } catch (exchangeError) {
    log.warn("oauth.exchange_failed", {
      provider: provider.id,
      ...errorFields(exchangeError),
    });
    const refused = await signInRefusal(
      env,
      provider.id,
      exchangeError instanceof OAuthResponseError
        ? exchangeError.oauthError
        : undefined
    );
    await refuse(refused, { outcome: "failed" });
    throw connectionErrors.create(refused);
  }

  // A directory's connections before: one this flow makes new replaces
  // the earlier ones; one it reconnects or renews in place replaces none.
  const directory = directoryProviderSchema.safeParse(provider.id).success;
  const before = directory
    ? await liveConnectionIds(env, provider.id)
    : new Set<string>();
  const { connectionId, startedReads } = await keepTokens(
    env,
    setUp,
    heldTo(open, flow, tokens),
    person,
    tokens,
    { classes, sharedMailbox },
    refuse
  );
  if (directory && !before.has(connectionId)) {
    await replaceEarlierDirectories(env, person, connectionId, refuse);
  }
  return {
    connectionId,
    returnTo: flow.returnTo,
    startedReads,
    ...(await installLeg(env, setUp, flow, connectionId, tokens.accessToken)),
  };
};

/**
 * Finishes a flow with the provider's answer, for the person who started
 * it: exchanges the code, checks the account is in the organization's
 * tenant, and stores the connection with its tokens, sealed. A connection
 * that holds the account and needs connecting again gets the tokens
 * instead, if the person may reconnect it (`keepTokens`).
 */
export const finishConnection = async (
  env: Env,
  request: unknown
): Promise<FlowFinished> => {
  const parsed = finishConnectionSchema.safeParse(request);
  if (!parsed.success) {
    const given: unknown =
      typeof request === "object" && request !== null
        ? Reflect.get(request, "state")
        : undefined;
    await abandonFlow(env, given);
    throw connectionErrors.create("connection.invalid");
  }
  const { person, state, ...answer } = parsed.data;
  const flow = await takeFlow(env, state);
  try {
    // A way back from installing redeems no code (`finishInstall`).
    if (isInstallState(state)) {
      await auditRefusal(env, person, "connection.connect", {
        provider: flow?.provider ?? null,
        scope: flow?.scope ?? null,
        outcome: "refused",
        reason: "connection.flow_invalid",
      });
      throw connectionErrors.create("connection.flow_invalid");
    }
    return await finishFlow(env, person, flow, answer);
  } finally {
    if (flow !== undefined) {
      await doneWith(env, flow);
    }
  }
};

/** `finishInstall` for `flow`, taken. */
const installReturn = async (
  env: Env,
  person: ConnectionPerson,
  flow: FlowRow | undefined
): Promise<InstallReturn> => {
  const refuse = async (
    reason: "connection.flow_invalid" | "role.forbidden"
  ): Promise<never> => {
    await auditRefusal(env, person, "connection.connect", {
      provider: flow?.provider ?? null,
      scope: flow?.scope ?? null,
      outcome: "refused",
      reason,
    });
    throw reason === "role.forbidden"
      ? roleErrors.create(reason)
      : connectionErrors.create(reason);
  };
  const vault = await vaultFor(env);
  if (
    flow === undefined ||
    vault === undefined ||
    flow.expiresAt.getTime() <= Date.now() ||
    flow.userId !== person.userId
  ) {
    return await refuse("connection.flow_invalid");
  }
  if (!mayManage(person, flow.scope)) {
    return await refuse("role.forbidden");
  }
  const connectionId = await vault.open(
    flow.verifier,
    flowContext(flow.stateHash)
  );
  const connection = await drizzle(env.DB)
    .select({
      scope: connections.scope,
      ownerUserId: connections.ownerUserId,
    })
    .from(connections)
    .where(
      and(
        eq(connections.id, connectionId),
        eq(connections.provider, flow.provider),
        ne(connections.status, "disconnected")
      )
    )
    .get();
  if (
    connection === undefined ||
    connection.scope !== flow.scope ||
    (connection.scope === "personal" &&
      connection.ownerUserId !== person.userId)
  ) {
    return await refuse("connection.flow_invalid");
  }
  // No token goes to the vendor once the connector no longer signs in
  // with Grasp's app: the connection may hold the company's client's now.
  if (
    !signsInWithGraspsApp(
      env,
      flow.provider,
      await connectorRow(env.DB, flow.provider)
    )
  ) {
    return await refuse("connection.flow_invalid");
  }
  const check = builtIn(flow.provider)?.mcp.installations;
  let installed: boolean | undefined;
  if (check !== undefined) {
    try {
      installed = await isInstalled(
        check,
        await accessTokenFor(env, connectionId),
        flow.provider
      );
    } catch {
      // No token to count with: the connection says why where it is listed.
      installed = undefined;
    }
  }
  return { connectionId, returnTo: flow.returnTo, installed };
};

/**
 * Finishes the way back from installing Grasp's app that `installLeg`
 * sent `person` on: spends the state they came back with, then, for a
 * live one of theirs, counts the app's installations again with the
 * token of the connection it was for, if that connection still works, is
 * one they may manage, and its connector still signs in with Grasp's app
 * (`signsInWithGraspsApp`). Only that count says whether it is installed:
 * nothing else the vendor put in the address is read. Any other state,
 * spent, expired or someone else's, is `connection.flow_invalid`, audited,
 * and changes nothing; the connection stays as it is whatever is counted.
 */
export const finishInstall = async (
  env: Env,
  request: unknown
): Promise<InstallReturn> => {
  const parsed = finishInstallSchema.safeParse(request);
  if (!parsed.success) {
    throw connectionErrors.create("connection.invalid");
  }
  const { person, state } = parsed.data;
  // A sign-in's state is never taken here: its flow redeems a code.
  const flow = isInstallState(state) ? await takeFlow(env, state) : undefined;
  try {
    return await installReturn(env, person, flow);
  } finally {
    if (flow !== undefined) {
      await doneWith(env, flow);
    }
  }
};

/** A connection whose page shows where Grasp's app at its vendor is installed. */
interface ShowsInstalledAccounts {
  connection: { provider: string; scope: ConnectionScope };
  check: NonNullable<McpManifest["installations"]> & {
    accounts: NonNullable<
      NonNullable<McpManifest["installations"]>["accounts"]
    >;
  };
  /** The deployment's install page for Grasp's app there. */
  install: string;
}

/**
 * The connection `connectionId`, of `person`'s to manage, where its page
 * shows which accounts Grasp's app at its vendor is installed on: it is
 * active, its built-in says how the vendor lists them
 * (`installations.accounts`), Grasp's app signed it in rather than a
 * client the company entered, and the deployment names the app's install
 * page. With what its built-in reads and that page; none where any of
 * that isn't so. Someone else's own connection, or one disconnected, is
 * `connect.connection_not_found`; a shared one for anyone but an admin
 * `role.forbidden`, as a disconnect is.
 */
const installedAccountsOf = async (
  env: Env,
  person: ConnectionPerson,
  connectionId: string
): Promise<ShowsInstalledAccounts | undefined> => {
  const connection = await drizzle(env.DB)
    .select({
      provider: connections.provider,
      scope: connections.scope,
      ownerUserId: connections.ownerUserId,
      status: connections.status,
    })
    .from(connections)
    .where(eq(connections.id, connectionId))
    .get();
  if (
    connection === undefined ||
    connection.status === "disconnected" ||
    (connection.scope === "personal" &&
      connection.ownerUserId !== person.userId)
  ) {
    throw connectErrors.create("connect.connection_not_found");
  }
  if (!mayManage(person, connection.scope)) {
    throw roleErrors.create("role.forbidden");
  }
  const check =
    connection.status === "active"
      ? builtIn(connection.provider)?.mcp.installations
      : undefined;
  const accounts = check?.accounts;
  const install =
    accounts === undefined
      ? undefined
      : graspClientOf(env, connection.provider)?.install;
  const row =
    install === undefined
      ? undefined
      : await connectorRow(env.DB, connection.provider);
  return check === undefined ||
    accounts === undefined ||
    install === undefined ||
    !signsInWithGraspsApp(env, connection.provider, row)
    ? undefined
    : { connection, check: { ...check, accounts }, install };
};

/**
 * Where Grasp's app at the vendor of `request`'s connection is installed,
 * as `ConnectApi.installedAccounts` says: read now with the connection's
 * token (installations.ts `readInstalledAccounts`), unread where its token
 * can't be had. Nothing of it is kept.
 */
export const installedAccounts = async (
  env: Env,
  request: unknown
): Promise<InstalledAccounts | null> => {
  const { person, connectionId } = connectionErrors.parse(
    "connection.invalid",
    installedAccountsRequestSchema,
    request
  );
  const found = await installedAccountsOf(env, person, connectionId);
  if (found === undefined) {
    return null;
  }
  let token: string;
  try {
    token = await accessTokenFor(env, connectionId);
  } catch {
    // No token to read with: the connection says why where it is listed.
    return { read: false };
  }
  return await readInstalledAccounts(
    found.check,
    token,
    found.connection.provider
  );
};

/**
 * Sends `request`'s person to add or change where Grasp's app at the
 * vendor of their connection is installed, as `ConnectApi.startInstall`
 * says: a flow kept as a sign-in's install leg keeps it
 * (`keepInstallFlow`), through the stage's relay, which the vendor sends
 * the browser back to, and the same way back (`finishInstall`). Only for
 * a connection whose page shows its accounts (`installedAccountsOf`); a
 * refusal for the person's role is audited, as a start's is.
 */
export const startInstall = async (
  env: Env,
  request: unknown
): Promise<{ url: string }> => {
  const { person, connectionId, origin, callbackOrigin, returnTo } =
    connectionErrors.parse("connection.invalid", startInstallSchema, request);
  let found: ShowsInstalledAccounts | undefined;
  try {
    found = await installedAccountsOf(env, person, connectionId);
  } catch (error) {
    if (roleErrors.codeOf(error) === "role.forbidden") {
      await auditRefusal(
        env,
        person,
        "connection.connect",
        { outcome: "refused", reason: "role.forbidden" },
        connectionId
      );
    }
    throw error;
  }
  if (
    found === undefined ||
    new URL(origin).origin !== origin ||
    relayedClientOf(origin, callbackOrigin) === null
  ) {
    throw connectionErrors.create("connection.provider_unavailable");
  }
  const { provider, scope } = found.connection;
  const setUp = await ready(env, provider);
  requireItsAddress(setUp.provider);
  const state = await keepInstallFlow(
    env,
    setUp,
    {
      userId: person.userId,
      provider,
      scope,
      // A connector's sign-in names no tenant.
      tenant: "",
      redirectUri: relayRedirectUri(callbackOrigin),
      returnTo,
    },
    connectionId
  );
  return { url: installAddress(found.install, state) };
};

/**
 * Gives a live key or login connection that holds `account` the new key
 * or fields in `tokens`: a key the person rotated at the app, or a
 * password changed there, which its connection otherwise can't take,
 * since nothing tells connect the old one stopped working. Only one of
 * `scope` that the person may manage (their own if personal; any admin's
 * if shared, as checked before), so it keeps its ID and every permission
 * on it. In one write with its event, and only while it is still active
 * and its flow still stands (`flowStands`). Its ID if this call replaced
 * the key; none when no such connection holds the account. One that did
 * as the key was checked, but no longer as it is written (disconnected,
 * its owner's erasure begun, or its client connector's version moved), is
 * refused as `connection.flow_invalid`, audited, with nothing kept: the
 * key checked was for what is no longer there.
 */
const replaceKey = async (
  env: Env,
  { provider, vault }: { provider: TypedProviderConfig; vault: Vault },
  target: Target,
  person: ConnectionPerson,
  account: ProviderAccount,
  tokens: Kept,
  refuse: Refuse
): Promise<string | undefined> => {
  const held = await connectionHolding(env, provider.id, account.id);
  if (
    held?.status !== "active" ||
    held.scope !== target.scope ||
    (target.scope === "personal" && held.ownerUserId !== person.userId)
  ) {
    return undefined;
  }
  const now = new Date();
  const row = await firstTokens(vault, held.id, tokens, now);
  const stillActive = sql`${connections.id} = ${held.id} AND ${connections.status} = 'active' AND NOT ${ownerErased(held.id)} AND ${flowStands(target)}`;
  const db = drizzle(env.DB);
  const replaced = await recordEventIf(
    env,
    connectionEvent(person, "connection.reconnected", held.id, {
      provider: provider.id,
      scope: held.scope,
      ...companyNetworkDetail(tokens, held.companyNetwork),
      ...hostsDetail(tokens),
      outcome: "ok",
      ...versionDetail(target),
    }),
    { from: connections, where: stillActive },
    [
      db
        .update(connectionTokens)
        .set({
          sealed: row.sealed,
          accessExpiresAt: row.accessExpiresAt,
          generation: row.generation,
          refreshUntil: null,
          updatedAt: now,
          // A login's pause is connect's own backoff from logins that
          // didn't work (tokens.ts), which the one just made ends. A
          // vendor's pause of a key's account stays (`firstTokens`).
          ...(provider.kind === "login" ? { pausedUntil: null } : {}),
        })
        .where(
          sql`${connectionTokens.connectionId} = ${held.id} AND EXISTS (SELECT 1 FROM ${connections} WHERE ${stillActive})`
        ),
      // Its server's tool list was read for the account it held before.
      db
        .delete(connectionTools)
        .where(
          sql`${connectionTools.connectionId} = ${held.id} AND EXISTS (SELECT 1 FROM ${connections} WHERE ${stillActive})`
        ),
      // Signing in again gives failing sources a fresh start.
      signedInSources(db, held.id, stillActive),
      db
        .update(connections)
        .set({
          toolListReadAt: null,
          toolListFreshUntil: null,
          toolListProtocolVersion: null,
          toolListTriedAt: null,
          accountName: account.name,
          accountEmail: account.email?.toLowerCase() ?? null,
          pastVerifiedEmails: pastAddressesAfter(
            confirmedAddressOf(provider, account)
          ),
          verifiedEmail: confirmedAddressOf(provider, account),
          verifiedEmailAt:
            confirmedAddressOf(provider, account) === null ? null : new Date(),
          companyNetwork: companyNetworkOf(tokens),
          updatedAt: now,
        })
        .where(stillActive),
    ]
  );
  if (!replaced) {
    await refuse("connection.flow_invalid", { connectionId: held.id });
    throw connectionErrors.create("connection.flow_invalid");
  }
  return held.id;
};

/**
 * The address a key's connection is reached at through the company
 * network (network/company-network.ts), if it is: the one a connector made from
 * a URL names, or the one the admin gave (`asked`) for an app whose
 * connector has one host. Refused, and audited, for a person's own
 * connection, for a client's connector, which v1 keeps off the company
 * network, and where the deployment has no route there.
 */
const keyCompanyNetwork = async (
  env: Env,
  provider: TypedProviderConfig,
  scope: ConnectionScope,
  asked: string | undefined,
  refuse: Refuse
): Promise<string | undefined> => {
  const companyNetwork =
    provider.companyNetwork ??
    (asked === undefined ? undefined : companyAddressOf(asked));
  if (companyNetwork === undefined && asked === undefined) {
    return undefined;
  }
  const connector =
    provider.companyNetwork === undefined
      ? await manifestFor(env, provider.server)
      : undefined;
  const reachesOneHost =
    provider.companyNetwork !== undefined ||
    connector?.manifest.hosts.length === 1;
  if (
    companyNetwork === undefined ||
    (asked !== undefined && provider.companyNetwork !== undefined) ||
    scope !== "shared" ||
    clientConnectorIdSchema.safeParse(provider.id).success ||
    !reachesOneHost
  ) {
    await refuse("connection.invalid");
    throw connectionErrors.create("connection.invalid");
  }
  if (companyRoute(env) === undefined) {
    await refuse("connection.company_network_unavailable");
    throw connectionErrors.create("connection.company_network_unavailable");
  }
  return companyNetwork;
};

/** A provider whose sign-in the person types: a key, or fields. */
type TypedProviderConfig =
  | ApiKeyProviderConfig
  | FieldsProviderConfig
  | LoginProviderConfig;

/**
 * Whether the person gave what `provider`'s sign-in asks for: a key, or
 * each of its fields and no other, the one that names the account no
 * longer than an account's name may be.
 */
const givesWhatItAsks = (
  { typed }: TypedProviderConfig,
  key: string | undefined,
  fields: Readonly<Record<string, string>> | undefined
): boolean =>
  typed === undefined
    ? key !== undefined
    : fields !== undefined &&
      areItsFields(typed, fields) &&
      (fields[typed.account] ?? "").length <= maxAccountField;

/**
 * Signs in with what the person typed: a key, or a sign-in's fields,
 * checked by the app's own lookup; or a login's fields, logged in with, the
 * account the one its record names, at the connection's hosts. What
 * is kept, or why nothing is: the app refused it, couldn't answer, or
 * speaks no protocol version connect does.
 */
const typedSignIn = async (
  provider: TypedProviderConfig,
  { key, fields }: { key?: string; fields?: Readonly<Record<string, string>> },
  owner: string,
  send: Outbound,
  hosts: Readonly<Record<string, string>>
): Promise<
  | { account: ProviderAccount; kept: Kept }
  | {
      refused:
        | "connection.provider_refused"
        | "connection.provider_unavailable"
        | "connect.server_unsupported";
    }
> => {
  if (provider.kind === "api_key") {
    let account: ProviderAccount | null = null;
    try {
      account =
        key === undefined
          ? null
          : await provider.account(key, owner, send, hosts);
    } catch (error) {
      if (connectErrors.codeOf(error) === "connect.server_unsupported") {
        return { refused: "connect.server_unsupported" };
      }
      throw error;
    }
    return account === null || key === undefined
      ? { refused: "connection.provider_refused" }
      : { account, kept: { apiKey: key, expiresAt: apiKeyExpiresAt } };
  }
  const given = fields ?? {};
  if (provider.kind === "fields") {
    const account = await provider.account(given, send, hosts);
    return account === null
      ? { refused: "connection.provider_refused" }
      : { account, kept: { fields: given, expiresAt: apiKeyExpiresAt } };
  }
  const answer = await provider.logIn(given, send, hosts);
  if ("refused" in answer) {
    return {
      refused: answer.refused
        ? "connection.provider_refused"
        : "connection.provider_unavailable",
    };
  }
  const name = given[provider.typed.account] ?? "";
  return {
    account: atHosts({ id: name, name, email: null }, hosts),
    kept: {
      login: given,
      session: answer.session,
      expiresAt: answer.expiresAt,
    },
  };
};

/**
 * What a key's or a login's connection is connected for: its scope, the
 * connector's server a key is checked at, and the version of a client's
 * connector whose lookup checks it, which it is kept only while live
 * (`flowStands`).
 */
const keyTarget = (
  provider: TypedProviderConfig,
  scope: ConnectionScope
): Target => ({
  scope,
  tenant: "",
  ...(provider.connector === undefined
    ? {}
    : { connector: provider.connector }),
  ...(provider.kind === "api_key" && provider.liveVersion !== undefined
    ? { liveVersion: { connector: provider.id, version: provider.liveVersion } }
    : {}),
});

/** The error a typed sign-in's refusal `code` is, of its own family. */
const refusalOf = (
  code: Extract<
    Awaited<ReturnType<typeof typedSignIn>>,
    { refused: string }
  >["refused"]
): Error =>
  code === "connect.server_unsupported"
    ? connectErrors.create(code)
    : connectionErrors.create(code);

/**
 * The host given for each of `templates`, a bare host as typed
 * (`typedHostOf`), fitting its template (`fitsTemplate`, which every
 * request meets again in the egress); each is sealed with the key
 * (GRA-2350). A whole
 * host (`{host}`) makes the app shared only (`appProvider`). Refused,
 * and audited: a host for each template and no other, or the request is
 * malformed (`connection.invalid`); one that doesn't fit is the person's
 * to put right (`connection.host_invalid`).
 */
const hostsGiven = async (
  templates: readonly string[],
  given: Readonly<Record<string, string>>,
  refuse: Refuse
): Promise<Record<string, string>> => {
  if (
    Object.keys(given).length !== templates.length ||
    !templates.every((template) => Object.hasOwn(given, template))
  ) {
    await refuse("connection.invalid");
    throw connectionErrors.create("connection.invalid");
  }
  const hosts = Object.fromEntries(
    Object.entries(given).map(([template, host]) => [
      template,
      typedHostOf(host) ?? "",
    ])
  );
  if (
    !templates.every((template) =>
      fitsTemplate(template, hosts[template] ?? "")
    )
  ) {
    await refuse("connection.host_invalid");
    throw connectionErrors.create("connection.host_invalid");
  }
  return hosts;
};

const credentialsFor = async (env: Env, request: unknown) => {
  const parsed = connectionErrors.parse(
    "connection.invalid",
    connectWithKeySchema,
    request
  );
  const { credential, ...direct } = parsed;
  let input = direct;
  if (credential !== undefined) {
    if (direct.hosts !== undefined || direct.companyNetwork !== undefined) {
      throw connectionErrors.create("connection.invalid");
    }
    const values = await redeemChatSecret(env, {
      ...credential,
      userId: direct.person.userId,
      target: direct.provider,
    });
    // The scope the card showed is fixed by the signed-in flow. A
    // personal API key must never become a company connection.
    const personal = isChatApiKey(values);
    if (direct.scope !== (personal ? "personal" : "shared")) {
      throw connectionErrors.create("connection.secret_invalid");
    }
    const typed = personal ? { key: values.key } : { fields: values };
    const checked = connectWithKeySchema.safeParse({ ...direct, ...typed });
    if (!checked.success) {
      throw connectionErrors.create("connection.secret_invalid");
    }
    input = checked.data;
  }
  return input;
};

/**
 * Connects an app that signs in with what the person typed: an API key,
 * once the app's own lookup takes it and names its account; or a login's
 * fields, once the app answers its login with a session (`typedSignIn`).
 * Kept sealed as a connection's tokens are, under the same rules
 * (`keepAccount`), and never logged, audited or answered; what the app
 * refuses is `connection.provider_refused`, and nothing is kept.
 */
export const connectWithKey = async (
  env: Env,
  request: unknown
): Promise<Connected> => {
  const {
    person,
    provider: providerId,
    scope,
    key,
    fields,
    companyNetwork: asked,
    hosts: given = {},
    classes,
  } = await credentialsFor(env, request);
  if (!mayManage(person, scope)) {
    await auditRefusal(env, person, "connection.connect", {
      provider: providerId,
      scope,
      outcome: "refused",
      reason: "role.forbidden",
    });
    throw roleErrors.create("role.forbidden");
  }
  // A built-in that signs in at its server takes no key: nothing is
  // learned or registered for one.
  const registration = builtIn(providerId)?.mcp.registration;
  if (registration !== undefined && typeof registration !== "object") {
    throw connectionErrors.create("connection.provider_unavailable");
  }
  await prepareBuiltIn(env, providerId);
  const provider = await providerConfigFor(env, providerId);
  const vault = await vaultFor(env);
  if (
    provider === undefined ||
    provider.kind === "oauth" ||
    vault === undefined
  ) {
    throw connectionErrors.create("connection.provider_unavailable");
  }
  requireItsAddress(provider);
  const refuse: Refuse = async (
    reason,
    {
      outcome = "refused",
      connectionId,
    }: NonNullable<Parameters<Refuse>[1]> = {}
  ) => {
    await auditRefusal(
      env,
      person,
      "connection.connect",
      { provider: provider.id, scope, outcome, reason },
      connectionId
    );
  };
  // The HR platform's connection reads the whole company, and a client's
  // connector's lookup proves no person's account: the organization's,
  // never a person's own, refused before what was typed is looked at.
  if (provider.sharedOnly === true && scope !== "shared") {
    await refuse("connection.invalid");
    throw connectionErrors.create("connection.invalid");
  }
  if (!givesWhatItAsks(provider, key, fields)) {
    await refuse("connection.invalid");
    throw connectionErrors.create("connection.invalid");
  }
  // One the sign-in can't send as it was typed is the person's to put
  // right, before anything is sent.
  if (provider.kind === "fields" && !provider.fits(fields ?? {})) {
    await refuse("connection.field_invalid");
    throw connectionErrors.create("connection.field_invalid");
  }
  const templates = provider.hostTemplates ?? [];
  const hosts = await hostsGiven(templates, given, refuse);
  const companyNetwork = await keyCompanyNetwork(
    env,
    provider,
    scope,
    asked,
    refuse
  );
  await requireConnectable(env, provider, scope, person);
  const signedIn = await typedSignIn(
    provider,
    { key, fields },
    ownerOf({ scope }, person),
    outbound(env, companyNetwork),
    hosts
  );
  if (!("kept" in signedIn)) {
    await refuse(signedIn.refused, { outcome: "failed" });
    throw refusalOf(signedIn.refused);
  }
  const { account } = signedIn;
  const kept: Kept = {
    ...signedIn.kept,
    ...(companyNetwork === undefined ? {} : { companyNetwork }),
    ...(templates.length === 0 ? {} : { hosts }),
  };
  const target = keyTarget(provider, scope);
  const replaced = await replaceKey(
    env,
    { provider, vault },
    target,
    person,
    account,
    kept,
    refuse
  );
  if (replaced !== undefined) {
    return { connectionId: replaced, startedReads: false };
  }
  return await keepAccount(
    env,
    { provider, vault } satisfies {
      provider: TypedProviderConfig;
      vault: Vault;
    },
    target,
    person,
    account,
    kept,
    undefined,
    classes,
    undefined,
    refuse
  );
};

/**
 * Of `rows`, the connectors at an address the running release no longer
 * names (mcp/server-providers.ts `offAddress`): their active connections
 * are shown as to be connected again (`shownStatus`), and stay stored as
 * they are until someone does, as `isPinned` and `holdsServer` compare a
 * stored fact with the release's entry without writing on it.
 */
const offAddressOf = async (
  db: D1Database,
  rows: readonly Pick<Connection, "serverKind" | "server">[]
): Promise<Set<string>> =>
  await offAddress(
    db,
    rows.flatMap(({ serverKind, server }) =>
      serverKind === "connector" ? [server] : []
    )
  );

/**
 * The person's own connections and the shared ones, never disconnected
 * ones; an active one whose connector is at an address the release no
 * longer names as to be connected again (`offAddressOf`).
 */
export const listConnections = async (
  env: Env,
  request: unknown
): Promise<ConnectionSummary[]> => {
  const person = connectionErrors.parse(
    "connection.invalid",
    connectionPersonSchema,
    request
  );
  const listed = await drizzle(env.DB)
    .select({
      row: connections,
      connectorName: shownConnection.connectorName,
      url: connectors.url,
    })
    .from(connections)
    .leftJoin(
      connectors,
      and(
        eq(connections.serverKind, "connector"),
        eq(connections.server, connectors.id)
      )
    )
    .where(
      and(
        ne(connections.status, "disconnected"),
        or(
          eq(connections.scope, "shared"),
          eq(connections.ownerUserId, person.userId)
        )
      )
    )
    .orderBy(desc(connections.createdAt));
  const off = await offAddressOf(
    env.DB,
    listed.map(({ row }) => row)
  );
  return await Promise.all(
    listed.map(async ({ row, connectorName, url }) => ({
      id: row.id,
      source: row.serverKind,
      provider: row.provider,
      ...(row.serverKind === "native" &&
        suiteRecord(row.provider) !== undefined && { suite: true }),
      name: await reachedName(env, { ...row, connectorName }),
      ...(url === null ? {} : { host: new URL(url).hostname }),
      scope: row.scope,
      status: shownStatus(
        row.status,
        row.serverKind === "connector" && off.has(row.server)
      ),
      ownerUserId: row.ownerUserId,
      connectedBy: row.connectedBy,
      accountName: row.accountName,
      createdAt: row.createdAt.toISOString(),
      ...(row.companyNetwork !== null && {
        companyNetwork: row.companyNetwork,
      }),
    }))
  );
};

/**
 * Every connection that isn't disconnected, for core's staff-only admin
 * snapshot (`ConnectApi.organizationConnections`). What a staff member
 * may read of each, and no more: never a token or the server's URL; of a
 * personal one, not whose it is or which account, only that someone
 * connected their own. Its status as `listConnections` shows it.
 */
export const organizationConnections = async (
  env: Env
): Promise<OrganizationConnection[]> => {
  const rows = await drizzle(env.DB)
    .select()
    .from(connections)
    .where(ne(connections.status, "disconnected"))
    .orderBy(desc(connections.createdAt));
  const off = await offAddressOf(env.DB, rows);
  return rows.flatMap((row) => {
    // Filtered above; the column's type doesn't know it.
    if (row.status === "disconnected") {
      return [];
    }
    const shared = row.scope === "shared";
    return [
      {
        id: row.id,
        source: row.serverKind,
        provider: row.provider,
        scope: row.scope,
        status: shownStatus(
          row.status,
          row.serverKind === "connector" && off.has(row.server)
        ),
        connectedBy: shared ? row.connectedBy : null,
        accountName: shared ? row.accountName : null,
        createdAt: row.createdAt.toISOString(),
      },
    ];
  });
};

/**
 * Disconnects: stops the connection (see `stop`). A personal connection
 * only by its owner, a shared one only by an admin.
 */
export const disconnect = async (
  env: Env,
  request: unknown
): Promise<{ revoked: boolean }> => {
  const { person, connectionId } = connectionErrors.parse(
    "connection.invalid",
    disconnectSchema,
    request
  );
  const db = drizzle(env.DB);
  const connection = await db
    .select()
    .from(connections)
    .where(eq(connections.id, connectionId))
    .get();
  if (connection === undefined) {
    throw connectErrors.create("connect.connection_not_found");
  }
  const refused = async (reason: string): Promise<void> => {
    await auditRefusal(
      env,
      person,
      "connection.disconnect",
      { provider: connection.provider, outcome: "refused", reason },
      connectionId
    );
  };
  if (
    connection.scope === "personal" &&
    connection.ownerUserId !== person.userId
  ) {
    await refused("connect.not_owner");
    throw connectErrors.create("connect.not_owner");
  }
  if (!mayManage(person, connection.scope)) {
    await refused("role.forbidden");
    throw roleErrors.create("role.forbidden");
  }
  if (connection.status === "disconnected") {
    // Already stopped, maybe by a call that failed before it dropped the
    // held actions: dropped now.
    await dropPendingActions(
      env,
      eq(pendingActions.connectionId, connection.id),
      "connection.disconnected",
      person
    );
    return { revoked: false };
  }
  const { revoked } = await stop(env, person, connection);
  return { revoked };
};

/**
 * Disconnects every personal connection of the people `ownerUserIds`, each
 * as `disconnect` does, spends the OAuth flows they still have open, so
 * none of them finishes into a new connection, and drops their personal AI
 * key and every action held for them. For the admin who removed
 * them, or for core itself (`person` null), which retries until a call
 * completes; core calls it only for people it removed. A connection being
 * made with a key when this runs can still land; core's retry catches it.
 * Returns how many connections this call stopped.
 */
export const disconnectPersonal = async (
  env: Env,
  request: unknown
): Promise<{ disconnected: number }> => {
  const { person, ownerUserIds } = connectionErrors.parse(
    "connection.invalid",
    disconnectPersonalSchema,
    request
  );
  if (person !== null && !isAdmin(person.role)) {
    await auditRefusal(env, person, "connection.disconnect", {
      outcome: "refused",
      reason: "role.forbidden",
    });
    throw roleErrors.create("role.forbidden");
  }
  if (ownerUserIds.length === 0) {
    return { disconnected: 0 };
  }
  const db = drizzle(env.DB);
  // The IDs as one JSON parameter: D1 binds at most 100 to a statement,
  // and a full list of owners is that many on its own.
  const owners = sql`(SELECT value FROM json_each(${JSON.stringify(ownerUserIds)}))`;
  await db.batch([
    db.delete(oauthFlows).where(sql`${oauthFlows.userId} IN ${owners}`),
    db
      .delete(aiProviderKeys)
      .where(
        and(
          eq(aiProviderKeys.scope, "personal"),
          sql`${aiProviderKeys.ownerUserId} IN ${owners}`
        )
      ),
  ]);
  const owned = await db
    .select()
    .from(connections)
    .where(
      and(
        eq(connections.scope, "personal"),
        sql`${connections.ownerUserId} IN ${owners}`,
        ne(connections.status, "disconnected")
      )
    );
  let disconnected = 0;
  const failures: unknown[] = [];
  // One at a time: each revokes at its provider. One that fails leaves the
  // rest to be stopped, and fails the call after them, for a later try.
  for (const connection of owned) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- one connection at a time
      const { stopped } = await stop(env, person, connection, {
        ownerUserId: connection.ownerUserId,
      });
      disconnected += stopped ? 1 : 0;
    } catch (error) {
      log.error("connection.disconnect_failed", {
        connection: connection.id,
        ...errorFields(error),
      });
      failures.push(error);
    }
  }
  // Nobody can confirm what waits for them any more, on any connection.
  // After their connections, so this never keeps one of those live; core
  // retries the whole call until it completes.
  await dropPendingActions(
    env,
    sql`${pendingActions.onBehalfOf} IN ${owners}`,
    "person.removed",
    person
  );
  if (failures.length > 0) {
    throw failures[0];
  }
  return { disconnected };
};

/** Deletes OAuth flows nobody finished in time. The clock calls it. */
export const purgeExpiredFlows = async (env: Env): Promise<void> => {
  const now = new Date();
  await drizzle(env.DB)
    .delete(oauthFlows)
    .where(
      and(
        lte(oauthFlows.expiresAt, now),
        or(
          isNull(oauthFlows.finishingUntil),
          lte(oauthFlows.finishingUntil, now)
        )
      )
    );
};
