import {
  areItsFields,
  fieldsFit,
  filledHost,
  hostTemplateOf,
  openIdScopes,
  plainEndpointSchema,
  signInHeaders,
  tenantKinds,
  withTenant,
} from "@grasp-os/runtime/connector";
import type {
  AccountLookup,
  ExtraGrantName,
  IdTokenCheck,
} from "@grasp-os/runtime/connector";
import { appProviderSchema } from "@grasp-os/shared/app-provider";
import {
  directoryProviderSchema,
  directorySuiteOf,
} from "@grasp-os/shared/directory";
import {
  placesProviderSchema,
  placesSuiteOf,
} from "@grasp-os/shared/document-places";
import { hrProviderSchema } from "@grasp-os/shared/hr";
import type { HrProvider } from "@grasp-os/shared/hr";
import { isRecord } from "@grasp-os/shared/json";
import { log } from "@grasp-os/shared/log";
import { z } from "zod";

import { appRecord, suiteRecord } from "../connectors/bundled-connectors.ts";
import type { AppRecord } from "../connectors/bundled-connectors.ts";
import { hibobAccount, hibobCredential } from "../directory/hibob.ts";
import { publicOutbound } from "../network/company-network.ts";
import type { Outbound } from "../network/company-network.ts";
import { bearer, headerCredential } from "./credential.ts";
import type { Credential } from "./credential.ts";
import {
  idTokenClaims,
  lookupAccount,
  maxAccountField,
  readCapped,
} from "./oauth-client.ts";
import type { TokenSet } from "./oauth-client.ts";
import {
  classesOnByDefault,
  rightKey,
  rightsFor,
  rightsHeld,
} from "./provider-rights.ts";
import { logIn, sessionCredential } from "./session-login.ts";
import type { LoginAnswer } from "./session-login.ts";

// The providers people connect accounts from, as config records: one
// generic OAuth flow (src/credentials/oauth.ts) runs them all, and one API-key
// sign-in those that take a key.
//
// The suites and every other app are described by the provider record
// their native connector carries
// (runtime/connector's sign-in.ts), and nothing here changes for a new
// one. Its client ID and secret, for OAuth, are its entry in
// `APP_OAUTH_CLIENTS`, found by its provider's name alone, so no record
// reaches another app's secret (AP6). Its account is the one the app's own
// lookup names, or its OpenID ID token. A suite's record pins its flow to
// the organization's own tenant, from the deployment's sign-in config: the
// flow asks the provider for that tenant only where the provider can do
// so, and the account in the ID token must be in it (threat model CN5,
// AP10 to AP18). Accounts outside the organization can't be connected,
// personal ones included.
//
// The directory's and the documents' read-only admin connections are
// the extra grants a suite's record declares (`extraGrantProvider`): each
// signs in as its suite's record says, with a client of its own.

/** The client credentials of Grasp's app at a provider. */
export interface OAuthClientCredentials {
  id: string;
  secret: string;
}

/** The account a token is for, from its ID token. */
export interface ProviderAccount {
  /** Stable at the provider: the ID token's subject, or the lookup's ID. */
  id: string;
  /** For people: an email address or user principal name. */
  name: string | null;
  /**
   * Its email address, as the provider vouches for it: one its sign-in's
   * claims say is verified, or the address the organization's own tenant
   * gives it.
   */
  email: string | null;
}

/**
 * The row of a connector a provider was read from, as far as a release's
 * move or an admin's client entered again changes it
 * (mcp/server-providers.ts `prepareBuiltIn`): a token or key read with the
 * provider is that server's, and its client's, only while the row still
 * holds this. Its client is its ID, how the row got it (Grasp's app, the
 * company's, or one registered), and whether the row keeps a secret for
 * it; not the sealed secret itself, which a new vault key seals again
 * without changing the secret (mcp/server-providers.ts
 * `resealConnectorSecrets`).
 */
export interface ConnectorServer {
  id: string;
  url: string;
  auth: string;
  header: string | null;
  /** Its sign-in there, as learned, which a release's new pin moves too. */
  issuer: string | null;
  authorizationEndpoint: string | null;
  tokenEndpoint: string | null;
  revocationEndpoint: string | null;
  registration: string | null;
  clientId: string | null;
  secretKept: boolean;
}

/** A provider people connect with the OAuth authorization code flow. */
export interface OAuthProviderConfig {
  kind: "oauth";
  id: string;
  /** The native connector that carries out the connection's actions. */
  server: string;
  /** For a connector's MCP server, the row it was read from. */
  connector?: ConnectorServer;
  /**
   * Whether the flow is pinned to the organization's tenant at the
   * provider (the suites). An app has none: its tenant is always `""`.
   */
  pinned: boolean;
  /**
   * Whether `tenant` is a tenant of this provider's kind, and none it
   * refuses (`refusedTenants`): what a pinned flow may name, and what a
   * flow for any organization may be held to.
   */
  isTenant: (tenant: string) => boolean;
  authorizationEndpoint: (tenant: string) => string;
  tokenEndpoint: (tenant: string) => string;
  /** RFC 7009 revocation; none where the provider has no such endpoint. */
  revocationEndpoint?: string;
  /**
   * The provider's own error codes for a refresh token that is gone for
   * good, as its sign-in declares them: a renewal reads each as the
   * standard's `invalid_grant`. None where it answers with that one.
   */
  invalidGrantErrors?: readonly string[];
  /**
   * Where an account's owner removes Grasp's access by hand, as its
   * sign-in declares; none where that is in the app's own settings.
   */
  revokeByHand?: string;
  /**
   * Where one grant covers every token of an account with one of Grasp's
   * OAuth clients, the group of providers that share it: revoking any
   * token of the account revokes them all: a sign-in declaring its grant
   * the account's (`grant: "account"`) is a group of its own, and so is
   * each admin connection signing in as it with a client of its own (the
   * directory's, the documents'). Unset where each token
   * is a grant of its own (RFC 7009), which revoking one token leaves the
   * rest of (src/credentials/revocations.ts).
   */
  accountWideGrant?: string;
  scopes: readonly string[];
  /**
   * Set where its catalog entry names the scopes its sign-in asks for and
   * the offer its row recorded holds none of them (mcp/server-providers.ts
   * `askedScopes`): a consent asking for none would leave the grant to
   * the authorization server, so a sign-in reads the server's offer again
   * first, and starts only with a listed scope it holds (`offeredNow`).
   * Renewing and revoking a connection's tokens go on.
   */
  noScopeOffered?: true;
  /**
   * The scopes a consent's token answer may list, compared exactly (RFC
   * 6749 §3.3), where its catalog entry names those its sign-in asks for:
   * an answer listing any other is refused (`grantedAsAsked`,
   * `connection.scopes_refused`); one listing none was granted what it
   * asked (§5.1). A renewal isn't held to it: it asks for no scope, so its
   * grant is the one consented to (§6), and one consented to under an
   * older release, or before the entry named its scopes, goes on.
   */
  grantWithin?: ReadonlySet<string>;
  /** How the scope parameter joins `scopes`. */
  scopeSeparator: string;
  /**
   * Whether a consent's token answer must list the scopes it granted:
   * every provider asked by class (a suite's, a connector's own sign-in
   * with rights), whose connection holds only what its grant lists
   * (provider-rights.ts `holdsClassRights`). Stricter than RFC 6749 §5.1,
   * which lets an answer leave `scope` out when it granted all it was asked:
   * a grant asked by class is read, never assumed.
   */
  grantListed?: boolean;
  /**
   * A prefix the provider's token answer may put on a scope, which is
   * stripped from its start as scopes are compared, as its sign-in
   * declares it (`scopePrefix`).
   */
  scopePrefix?: string;
  /**
   * Other names its token answer may give a scope, as its sign-in
   * declares them: read for the OpenID scopes (`signInScopesOf`).
   */
  scopeAliases?: Readonly<Record<string, readonly string[]>>;
  /**
   * The access a token must be granted, exactly: tokens granted more than
   * `allowed`, or less than `required`, are refused
   * (`connection.scopes_refused`). For a connection that must hold no
   * more than it asks for, as the directory's and the documents'; none
   * for the rest. A renewal (`renewedAsGranted`) must hold all its
   * connection held before, and nothing beyond `allowed`: a scope added
   * to `required` later is asked of connecting only, so a connection made
   * before it goes on with what it was granted.
   */
  granted?: {
    allowed: ReadonlySet<string>;
    required: readonly string[];
  };
  /**
   * Scopes a renewed token must hold, or its connection is marked for
   * reconnecting (`needs_reauth`), which keeps it and its permissions
   * (oauth.ts): scopes added to `scopes` after connections were made, which
   * a connection made before lacks until its person consents again. Only a
   * renewal that lists what it granted is checked.
   */
  renewalRequires?: readonly string[];
  /**
   * Only shared connections, never a person's own (the directory's, the
   * documents').
   */
  sharedOnly?: boolean;
  /** Parameters the authorization request adds to the standard ones. */
  authorizationParams: (tenant: string) => Record<string, string>;
  /**
   * A directory's connection only: how a flow started for any organization
   * (`anyTenant`) signs in, at the tenant `at` of the provider's endpoints,
   * and the organization its tokens are then for (`of`), which the account
   * check then holds them to as it holds a pinned flow's. `null` for none.
   */
  openTenant?: {
    at: string;
    of: (tokens: TokenSet) => string | null;
  };
  /**
   * Parameters every token request adds to the standard ones: an MCP
   * server's `resource` (RFC 8707), so its tokens are for it alone.
   */
  tokenParams?: Readonly<Record<string, string>>;
  /**
   * For an app whose connector has host templates, where the token
   * response names each one's host (`TokenSet.hosts`).
   */
  hostsFrom?: Readonly<Record<string, string>>;
  /**
   * The authorization server a flow's answer must come from (RFC 9207):
   * its issuer, and whether it says it puts `iss` on every answer. An
   * answer with another `iss`, or with none when it promised one, is
   * refused before its code is redeemed. Only an MCP server's sign-in.
   */
  issuer?: { id: string; inAnswers: boolean };
  /**
   * How the client authenticates at the token and revocation endpoints:
   * `none` for a public client (an MCP server's, registered without a
   * secret), which names itself and proves nothing but PKCE.
   */
  clientAuthentication: "none" | "client_secret_post" | "client_secret_basic";
  client: (env: Env) => OAuthClientCredentials | undefined;
  /**
   * Set where its connector's row is off the sign-in its manifest pins, so
   * it has no `client` to sign in, renew or revoke with, ever: what it
   * answers then, by whether an admin has to enter the company's client
   * again or the next sign-in learns the pinned one by itself.
   */
  offPin?:
    | "connection.client_reentry_required"
    | "connection.provider_unavailable";
  /**
   * Whether its client is registered with the deployment's own callback,
   * as a connector's is unless it is Grasp's app: its flows never go
   * through the OAuth relay. Grasp's apps name the relay's alone.
   */
  ownCallback?: true;
  /**
   * The account subject the tokens name, whatever else they say: to tell
   * whether a live connection holds the same grant before revoking tokens
   * that won't be kept. None for an app: only its lookup names one.
   */
  subject?: (tokens: TokenSet) => string | undefined;
  /**
   * The account the tokens are for, if they come from this provider for
   * Grasp's app and the account is in `tenant`; `null` otherwise.
   * `owner` is who the connection is for (`ownerOf`), for a provider
   * whose sign-in names no account.
   */
  account: (
    tokens: TokenSet,
    tenant: string,
    clientId: string,
    owner: string
  ) => Promise<ProviderAccount | null>;
  /**
   * For a provider whose reader lists name accounts by address (one whose
   * ID token check declares a `userinfo` endpoint), the address the
   * provider confirms, at a renewal, for the account `accountId` in
   * `tenant`, by the same rules as when it was connected; `null` when it
   * confirms none. Core counts a connection's address as proved only
   * while the last renewal confirmed it (connectors/connections.ts
   * `personalAccounts`). None where reader lists name an account by a
   * stable ID.
   */
  confirmAddress?: (
    tokens: TokenSet,
    tenant: string,
    clientId: string,
    accountId: string
  ) => Promise<string | null>;
  /**
   * The address the provider's userinfo endpoint confirms for
   * `accessToken` now, for the account `accountId` in `tenant`, by the same
   * rules; `null` when it confirms none. Set with `confirmAddress`, which
   * falls back to it where a renewal brings no ID token.
   */
  userinfo?: (
    accessToken: string,
    tenant: string,
    accountId: string
  ) => Promise<string | null>;
}

/** The fields a sign-in asks for, by name. */
export interface TypedFields {
  fields: readonly string[];
  /** The one that names the account; every other is secret. */
  account: string;
}

/** An app people connect with an API key they give. */
export interface ApiKeyProviderConfig {
  kind: "api_key";
  id: string;
  server: string;
  typed?: never;
  /**
   * For a connector's MCP server, the row it was read from: where
   * `account` checks a key, and the header the key goes in.
   */
  connector?: ConnectorServer;
  /** The key, as a call's requests carry it. */
  credential: (key: string) => Credential;
  /**
   * The account the key is for, as the app says, asked the connection's
   * way out (`send`, network/company-network.ts); `null` if it refused it.
   * `owner` as for an OAuth provider's `account`; `hosts`, the host given
   * for each of `hostTemplates`.
   */
  account: (
    key: string,
    owner: string,
    send: Outbound,
    hosts?: Readonly<Record<string, string>>
  ) => Promise<ProviderAccount | null>;
  /**
   * Its connector's host templates (runtime's `filledHost`), each given a
   * host when a connection signs in: none unless an app's connector has.
   */
  hostTemplates?: readonly string[];
  /** Only shared connections, never a person's own (the HR platform's). */
  sharedOnly?: boolean;
  /**
   * For a client's connector, the version whose sign-in this is: its live
   * version as read (mcp/server-providers.ts `clientProviderOf`). A key
   * checked by it is kept only while that version is still live (oauth.ts
   * `flowStands`).
   */
  liveVersion?: string;
  /**
   * For a connector whose server sits inside the company's own network,
   * the one address it is reached at (network/company-network.ts): its
   * connections are shared ones, through the company network, only.
   */
  companyNetwork?: string;
}

/**
 * An app people connect with several fields they give (`auth.fields`),
 * which every request carries in its headers.
 */
export interface FieldsProviderConfig {
  kind: "fields";
  id: string;
  server: string;
  typed: TypedFields;
  /** Whether each field can go where its sign-in puts it (`fieldsFit`). */
  fits: (fields: Readonly<Record<string, string>>) => boolean;
  /** The fields, as a call's requests carry them. */
  credential: (fields: Readonly<Record<string, string>>) => Credential;
  /**
   * The account the fields name, once the app takes them, asked the
   * connection's way out (`send`) at its `hosts`; `null` if it refused.
   */
  account: (
    fields: Readonly<Record<string, string>>,
    send: Outbound,
    hosts: Readonly<Record<string, string>>
  ) => Promise<ProviderAccount | null>;
  /** As an API key's (`ApiKeyProviderConfig`). */
  hostTemplates?: readonly string[];
  /** Always: an account a field names has no address to prove whose it is. */
  sharedOnly: true;
  connector?: never;
  companyNetwork?: never;
}

/**
 * An app people connect with the fields its login asks for (a user name
 * and a password, say), which connect logs in with, and logs in with again
 * when the session runs out (session-login.ts, tokens.ts).
 */
export interface LoginProviderConfig {
  kind: "login";
  id: string;
  server: string;
  typed: TypedFields;
  /** The session, as a call's requests carry it. */
  credential: (session: string) => Credential;
  /**
   * Logs in with `fields`, sent by `send`, the login's host filled with
   * `hosts`: the session, or why there is none.
   */
  logIn: (
    fields: Readonly<Record<string, string>>,
    send: Outbound,
    hosts: Readonly<Record<string, string>>
  ) => Promise<LoginAnswer>;
  /** As an API key's (`ApiKeyProviderConfig`). */
  hostTemplates?: readonly string[];
  /** Always: a login's connection is the organization's (`appProvider`). */
  sharedOnly: true;
  connector?: never;
  companyNetwork?: never;
}

export type ProviderConfig =
  | OAuthProviderConfig
  | ApiKeyProviderConfig
  | FieldsProviderConfig
  | LoginProviderConfig;

/**
 * Whether `fields` are what `provider`'s sign-in asks for now: each of its
 * fields, no other, and each able to go where it puts them. Asked as they
 * are given, and again as they are read from a connection, which a release
 * before this one may have made by another sign-in.
 */
export const takesFields = (
  { typed, fits }: FieldsProviderConfig,
  fields: Readonly<Record<string, string>>
): boolean => areItsFields(typed, fields) && fits(fields);

const credentials = (
  id: string | undefined,
  secret: string | undefined
): OAuthClientCredentials | undefined =>
  id === undefined || id === "" || secret === undefined || secret === ""
    ? undefined
    : { id, secret };

/**
 * HiBob, the HR platform's read-only connection (GRA-371), for the
 * onboarding to know who leads which team. HiBob signs in a service user
 * the company's admin makes in Bob, with its ID and token: no OAuth, so no
 * app of Grasp's at HiBob, and nothing Grasp can ask it to hold no more
 * than. What keeps it to the read is connect's: it is the organization's
 * only, connected by its admin; it takes no connector calls (no connector
 * can name its provider); and the key is sent only with the one search
 * directory/hr.ts makes, for only the fields a roster needs
 * (directory/hibob.ts).
 */
const hibobHr: ApiKeyProviderConfig = {
  kind: "api_key",
  id: "hibob-hr",
  // No connector: its connection takes no calls, only core's read uses it.
  server: "hibob-hr",
  credential: hibobCredential,
  account: hibobAccount,
  sharedOnly: true,
};

/** The HR platforms' connections, by provider. */
const hrProviders: Readonly<Record<HrProvider, ApiKeyProviderConfig>> = {
  "hibob-hr": hibobHr,
};

/**
 * Grasp's OAuth apps at the apps, by provider: one Worker secret, JSON,
 * which the admin delivers. Each entry
 * is read on its own, so one that's broken leaves only its own app unset.
 */
const appClientsSchema = z.record(z.string(), z.unknown());
const appClientSchema = z.strictObject({
  id: z.string().min(1).max(512),
  secret: z.string().min(1).max(4096),
});

/**
 * Grasp's app at the vendor of a built-in (`connector:<name>`): its
 * client, and the vendor's page where the app is installed (`install`),
 * which connect sends a person's browser to right after they signed in
 * with the app, where it is installed nowhere they can reach yet
 * (installations.ts). Held to an OAuth endpoint's rules: https on a DNS
 * name, as the URL parser writes it, with no credentials, port, query or
 * fragment; and on the host of the sign-in the built-in pins, or a name
 * under it (mcp/server-providers.ts `graspClientOf`). Rollout: a connect
 * from before this field refuses an entry that has it, and leaves the app
 * unset, so it goes into a stage's store only once every client of the
 * stage runs a release that reads it.
 */
const graspAppSchema = appClientSchema.extend({
  install: plainEndpointSchema.optional(),
});
export type GraspApp = z.infer<typeof graspAppSchema>;

/**
 * Entry `provider` of `APP_OAUTH_CLIENTS`, as `schema` reads it. A map
 * that doesn't parse, or an entry that doesn't, leaves that app unset,
 * and is logged by its name, never its value. Read at each sign-in and
 * renewal, never kept: a secret Grasp replaces is the one the next
 * request sends.
 */
const clientEntry = <Entry>(
  env: Env,
  provider: string,
  schema: z.ZodType<Entry>
): Entry | undefined => {
  const raw = env.APP_OAUTH_CLIENTS;
  if (raw === undefined || raw === "") {
    return undefined;
  }
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    // Refused below, as anything else that isn't the map.
  }
  const clients = appClientsSchema.safeParse(value);
  if (!clients.success) {
    log.error("config.invalid", { var: "APP_OAUTH_CLIENTS" });
    return undefined;
  }
  if (!Object.hasOwn(clients.data, provider)) {
    return undefined;
  }
  const client = schema.safeParse(clients.data[provider]);
  if (!client.success) {
    log.error("config.invalid", { var: "APP_OAUTH_CLIENTS", provider });
    return undefined;
  }
  return client.data;
};

/** Grasp's client at the app `provider`, from `APP_OAUTH_CLIENTS`, by that name only. */
export const appClient = (
  env: Env,
  provider: string
): OAuthClientCredentials | undefined =>
  clientEntry(env, provider, appClientSchema);

/**
 * Grasp's app at a built-in's vendor, entry `key` of `APP_OAUTH_CLIENTS`,
 * read as `appClient` reads an app's: one whose `install` breaks an OAuth
 * endpoint's rules (https on a DNS name, as the URL parser writes it, with
 * no credentials, port, query or fragment) leaves it unset as any other
 * broken entry does.
 */
export const graspApp = (env: Env, key: string): GraspApp | undefined =>
  clientEntry(env, key, graspAppSchema);

/**
 * `account` as the account at the hosts a connection signed in with: one
 * with the same ID at another host is another account.
 */
export const atHosts = (
  account: ProviderAccount,
  hosts: Readonly<Record<string, string>>
): ProviderAccount => {
  const templates = Object.keys(hosts).toSorted();
  return templates.length === 0
    ? account
    : {
        ...account,
        id: `${account.id}@${templates.map((template) => hosts[template]).join(",")}`,
      };
};

/**
 * The account an app's lookup names, with `credential`, sent by `send`,
 * its host filled with the connection's (`hosts`) where it is a template;
 * none if it has no host that fits. An account at hosts set per
 * connection is theirs: one with the same ID at another host is another
 * account, and another connection, so a connection's hosts never change.
 */
const accountAt = async (
  lookup: AccountLookup,
  credential: Credential,
  send: Outbound,
  hosts: Readonly<Record<string, string>> = {}
): Promise<ProviderAccount | null> => {
  const url = new URL(lookup.url);
  const host = filledHost(url.hostname, hosts);
  if (host === undefined) {
    return null;
  }
  url.hostname = host;
  const found = await lookupAccount(
    { ...lookup, url: url.href },
    credential,
    send
  );
  return found === null ? null : atHosts(found, hosts);
};

/** A claim's value, when it's there: `undefined` when it isn't. */
const claimOf = (claims: Record<string, unknown>, name: string): unknown =>
  Object.hasOwn(claims, name) ? claims[name] : undefined;

/**
 * Whether `claims` hold every claim `check` names as it says: a string,
 * `{tenant}` filled and compared without case, or `true`.
 */
const claimsHold = (
  check: IdTokenCheck,
  claims: Record<string, unknown>,
  tenant: string
): boolean =>
  Object.entries(check.claims ?? {}).every(([name, wanted]) => {
    const value = claimOf(claims, name);
    return wanted === true
      ? value === true
      : typeof value === "string" &&
          value.toLowerCase() === withTenant(wanted, tenant).toLowerCase();
  });

/**
 * The account an ID token names as `check` says (`IdTokenCheck`), if it
 * comes from its issuer for the client `clientId` and holds its claims,
 * `{tenant}` filled with `tenant`; `null` otherwise. A claim it reads
 * a name or an address from that isn't text, or any of them longer than a
 * lookup's field may be (`maxAccountField`), refuses the token.
 */
const idTokenAccount = (
  check: IdTokenCheck,
  idToken: string | undefined,
  tenant: string,
  clientId: string
): ProviderAccount | null => {
  const claims = idTokenClaims(idToken);
  if (!isRecord(claims)) {
    return null;
  }
  const iss = claimOf(claims, "iss");
  const id = claimOf(claims, check.subject);
  const read = [...(check.name ?? []), ...(check.email ?? [])].map((name) =>
    claimOf(claims, name)
  );
  const firstOf = (names: readonly string[] = []): string | null => {
    const found = names
      .map((name) => claimOf(claims, name))
      .find((value) => value !== undefined);
    return typeof found === "string" ? found : null;
  };
  const issued =
    typeof iss === "string" &&
    [check.issuer]
      .flat()
      .some((issuer) => withTenant(issuer, tenant) === iss) &&
    claimOf(claims, "aud") === clientId &&
    typeof id === "string" &&
    id !== "" &&
    id.length <= maxAccountField &&
    read.every(
      (value) =>
        value === undefined ||
        (typeof value === "string" && value.length <= maxAccountField)
    );
  const holds = claimsHold(check, claims, tenant);
  // A guest signed in by another issuer names it in a claim the record
  // declares (`sameIssuer`).
  const ownIssuer = (check.sameIssuer ?? []).every((name) => {
    const value = claimOf(claims, name);
    return value === undefined || value === iss;
  });
  return issued && holds && ownIssuer
    ? { id, name: firstOf(check.name), email: firstOf(check.email) }
    : null;
};

/** How long a userinfo read may take before its address counts as unconfirmed. */
const userinfoTimeoutMs = 10_000;

/**
 * The address the OpenID userinfo endpoint `url` (OpenID Connect Core
 * §5.3) confirms for `accessToken`, as `check` reads an ID token: only for
 * the account `accountId`, with every claim `check` names as it says
 * (`{tenant}` filled with `tenant`); `null` for anything else, an error
 * included. Its answer has no issuer or audience to check: the token it
 * was sent with is what it answers for.
 */
const userinfoAddress = async (
  check: IdTokenCheck,
  url: string,
  accessToken: string,
  tenant: string,
  accountId: string
): Promise<string | null> => {
  try {
    const response = await fetch(url, {
      headers: {
        accept: "application/json",
        authorization: `Bearer ${accessToken}`,
      },
      // A redirect would take the token along.
      redirect: "manual",
      signal: AbortSignal.timeout(userinfoTimeoutMs),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return null;
    }
    const claims: unknown = JSON.parse(await readCapped(response));
    if (
      !isRecord(claims) ||
      claimOf(claims, check.subject) !== accountId ||
      !claimsHold(check, claims, tenant)
    ) {
      return null;
    }
    const email = (check.email ?? [])
      .map((name) => claimOf(claims, name))
      .find((value) => value !== undefined);
    return typeof email === "string" && email.length <= maxAccountField
      ? email.toLowerCase()
      : null;
  } catch {
    return null;
  }
};

/** An app, as its record describes it. */
export const appProvider = ({
  provider,
  server,
  signIn,
  hosts,
}: AppRecord): ProviderConfig => {
  const templates = hosts.filter((host) => hostTemplateOf(host) !== undefined);
  // A whole host is an admin's to give: on a shared connection alone.
  const sharedOnly = templates.some(
    (host) => hostTemplateOf(host)?.suffix === null
  );
  if (signIn.kind === "login") {
    return {
      kind: "login",
      id: provider,
      server,
      typed: { fields: signIn.fields, account: signIn.account },
      credential: (session) => sessionCredential(signIn.token, session),
      logIn: async (fields, send, given) =>
        await logIn(provider, signIn, fields, send, given),
      hostTemplates: templates,
      // An account a login names has no address to prove a person's own.
      sharedOnly: true,
    };
  }
  if (signIn.kind === "api_key") {
    const credential = (key: string): Credential =>
      headerCredential(signIn.header, key, signIn.prefix);
    return {
      kind: "api_key",
      id: provider,
      server,
      credential,
      account: async (key, _owner, send, given) =>
        await accountAt(signIn.account, credential(key), send, given),
      hostTemplates: templates,
      // An account whose lookup names no address can't be proved a
      // person's own (`keepAccount`): the company's alone, as a login's.
      ...(sharedOnly || signIn.account.email === undefined
        ? { sharedOnly: true }
        : {}),
    };
  }
  if (signIn.kind === "fields") {
    const { fields, check } = signIn;
    const credential = (values: Readonly<Record<string, string>>): Credential =>
      signInHeaders(signIn, values);
    return {
      kind: "fields",
      id: provider,
      server,
      typed: { fields, account: signIn.account },
      fits: (values) => fieldsFit(signIn, values),
      credential,
      account: async (values, send, given) => {
        const taken = await accountAt(
          { url: check.url, id: check.holds },
          credential(values),
          send,
          given
        );
        const name = values[signIn.account];
        return taken === null || name === undefined
          ? null
          : atHosts({ id: name, name, email: null }, given);
      },
      hostTemplates: templates,
      sharedOnly: true,
    };
  }
  const { account, idToken, tenant, refusedTenants = [] } = signIn;
  const userinfoUrl = idToken?.userinfo;
  const userinfo =
    idToken === undefined || userinfoUrl === undefined
      ? undefined
      : async (accessToken: string, each: string, accountId: string) =>
          await userinfoAddress(
            idToken,
            userinfoUrl,
            accessToken,
            each,
            accountId
          );
  const isTenant = (each: string): boolean =>
    tenant === undefined
      ? each === ""
      : tenantKinds[tenant].test(each) && !refusedTenants.includes(each);
  return {
    kind: "oauth",
    id: provider,
    server,
    pinned: tenant !== undefined,
    isTenant,
    // Only a tenant `isTenant` takes fills them (sign-in.ts).
    authorizationEndpoint: (each) =>
      withTenant(signIn.authorizationEndpoint, each),
    tokenEndpoint: (each) => withTenant(signIn.tokenEndpoint, each),
    ...(signIn.revocationEndpoint === undefined
      ? {}
      : { revocationEndpoint: signIn.revocationEndpoint }),
    ...(signIn.revokeByHand === undefined
      ? {}
      : { revokeByHand: signIn.revokeByHand }),
    ...(signIn.grant === "account" ? { accountWideGrant: provider } : {}),
    // Without rights by class, all of its scopes; with them, as a suite's,
    // those of the classes on by default (`rightsFor`).
    scopes: rightsFor(provider, classesOnByDefault) ?? signIn.scopes,
    scopeSeparator: signIn.scopeSeparator,
    grantListed: signIn.rights !== undefined,
    ...(signIn.scopePrefix === undefined
      ? {}
      : { scopePrefix: signIn.scopePrefix }),
    ...(signIn.scopeAliases === undefined
      ? {}
      : { scopeAliases: signIn.scopeAliases }),
    ...(signIn.renewalRequires === undefined
      ? {}
      : { renewalRequires: signIn.renewalRequires }),
    authorizationParams: (each) =>
      Object.fromEntries(
        Object.entries(signIn.authorizationParams).map(([name, value]) => [
          name,
          withTenant(value, each),
        ])
      ),
    clientAuthentication: signIn.clientAuthentication,
    client: (env) => appClient(env, provider),
    ...(signIn.hostsFrom === undefined ? {} : { hostsFrom: signIn.hostsFrom }),
    ...(idToken === undefined
      ? {
          // No ID token is trusted from an app with a lookup: its lookup
          // names the account, and it has no subject apart from that.
          account: async ({ accessToken, hosts: named }: TokenSet) =>
            account === undefined
              ? null
              : await accountAt(
                  account,
                  bearer(accessToken),
                  publicOutbound,
                  named
                ),
        }
      : {
          subject: ({ idToken: token }) => {
            const claims = idTokenClaims(token);
            const id = isRecord(claims)
              ? claimOf(claims, idToken.subject)
              : undefined;
            return typeof id === "string" && id !== "" ? id : undefined;
          },
          // No account is in a tenant that isn't one: not in "", which a
          // flow for any organization is held to when its token names
          // none, though a claim may say "" too; nor in a refused one.
          account: async (
            { idToken: token }: TokenSet,
            each: string,
            clientId: string
          ) =>
            await Promise.resolve(
              isTenant(each)
                ? idTokenAccount(idToken, token, each, clientId)
                : null
            ),
          ...(userinfo === undefined
            ? {}
            : {
                userinfo,
                confirmAddress: async (
                  tokens: TokenSet,
                  each: string,
                  clientId: string,
                  accountId: string
                ) => {
                  // The renewal's ID token, checked as at connecting, where
                  // the provider returns one from a refresh; else its
                  // userinfo endpoint, for the token just renewed.
                  const renewed = idTokenAccount(
                    idToken,
                    tokens.idToken,
                    each,
                    clientId
                  );
                  if (renewed !== null) {
                    return renewed.id === accountId
                      ? (renewed.email?.toLowerCase() ?? null)
                      : null;
                  }
                  return await userinfo(tokens.accessToken, each, accountId);
                },
              }),
        }),
  };
};

/**
 * The organization the claim `name` of `idToken` names, when it is one
 * a pinned flow could name (`isTenant`): what a directory's flow for any
 * organization is then held to (`openTenant`). The account check reads the
 * rest of the token as for a pinned flow.
 */
const tenantClaim = (
  idToken: string | undefined,
  name: string,
  isTenant: (tenant: string) => boolean
): string | null => {
  const claims = idTokenClaims(idToken);
  const value = isRecord(claims) ? claimOf(claims, name) : undefined;
  const tenant = typeof value === "string" ? value.toLowerCase() : undefined;
  return tenant !== undefined && isTenant(tenant) ? tenant : null;
};

/**
 * The variable of the deployment's environment that holds `part` of the
 * client of the extra grant `provider`, named after that provider's ID
 * alone (`<ID>_CLIENT_ID`, `<ID>_CLIENT_SECRET`, the ID in capitals with
 * `_` for `-`): connect resolves only the extra grants core reads
 * (`providerFor`), so a record names no variable, and none but theirs is
 * read.
 */
const grantClientPart = (
  env: Env,
  provider: string,
  part: "ID" | "SECRET"
): string | undefined => {
  const value: unknown = Reflect.get(
    env,
    `${provider.toUpperCase().replaceAll("-", "_")}_CLIENT_${part}`
  );
  return typeof value === "string" ? value : undefined;
};

/**
 * The extra grant `name` the release's suite `suite` declares
 * (runtime/connector's `extraGrants`), as the provider `id`: it signs in
 * as the suite's record says, with a client of its own
 * (`grantClientPart`), so a grant of its own; it asks for exactly its
 * scopes and keeps only a token granted no more and all it requires; it is
 * shared only; and no call ever runs on its token: its `server` is its own
 * ID, and a call runs only on a connector whose provider is the
 * connection's (connectors/connectors.ts `nativeAction`), which no connector's
 * can be, since an app's provider is never one of these reserved IDs.
 * None while the release has no such suite, or its record no such grant.
 */
const extraGrantProvider = (
  suite: string,
  name: ExtraGrantName,
  id: string
): OAuthProviderConfig | undefined => {
  const record = suiteRecord(suite);
  const signIn = record?.signIn;
  const config = record === undefined ? undefined : appProvider(record);
  if (
    signIn?.kind !== "oauth2" ||
    signIn.tenant === undefined ||
    config?.kind !== "oauth"
  ) {
    return undefined;
  }
  const grant = signIn.extraGrants?.[name];
  if (grant === undefined) {
    return undefined;
  }
  const { scopeAliases = {}, scopePrefix } = signIn;
  const { anyTenant } = grant;
  // What the suite's consent asks for at a renewal is the suite's alone.
  const { renewalRequires: _suites, accountWideGrant, ...suiteConfig } = config;
  return {
    ...suiteConfig,
    id,
    server: id,
    ...(accountWideGrant === undefined ? {} : { accountWideGrant: id }),
    scopes: grant.scopes,
    granted: {
      // Its scopes, and the other names a token answer may give them.
      allowed: new Set(
        grant.scopes
          .flatMap((scope) => [
            scope,
            ...(Object.hasOwn(scopeAliases, scope)
              ? (scopeAliases[scope] ?? [])
              : []),
          ])
          .map((each) => rightKey(each, scopePrefix))
      ),
      required: grant.requires,
    },
    sharedOnly: true,
    ...(anyTenant === undefined
      ? {}
      : {
          authorizationParams: (each: string) =>
            each === anyTenant.at && anyTenant.authorizationParams !== undefined
              ? Object.fromEntries(
                  Object.entries(anyTenant.authorizationParams).map(
                    ([param, value]) => [param, withTenant(value, each)]
                  )
                )
              : config.authorizationParams(each),
          openTenant: {
            at: anyTenant.at,
            of: ({ idToken }: TokenSet) =>
              tenantClaim(idToken, anyTenant.claim, config.isTenant),
          },
        }),
    client: (env) =>
      credentials(
        grantClientPart(env, id, "ID"),
        grantClientPart(env, id, "SECRET")
      ),
  };
};

/**
 * The provider `id` names: a suite, the directory's, the documents', an
 * HR platform's, or an app of this release.
 */
export const providerFor = (id: string): ProviderConfig | undefined => {
  const directory = directoryProviderSchema.safeParse(id);
  if (directory.success) {
    return extraGrantProvider(
      directorySuiteOf(directory.data),
      "directory",
      id
    );
  }
  const places = placesProviderSchema.safeParse(id);
  if (places.success) {
    return extraGrantProvider(placesSuiteOf(places.data), "documents", id);
  }
  const hr = hrProviderSchema.safeParse(id);
  if (hr.success) {
    return hrProviders[hr.data];
  }
  const record = appProviderSchema.safeParse(id).success
    ? appRecord(id)
    : undefined;
  return record === undefined ? undefined : appProvider(record);
};

/**
 * The scopes a token answer lists, as compared (`rightKey`): without the
 * provider's prefix (`scopePrefix`), which an answer may put on them.
 */
const scopesOf = (
  { scopePrefix }: Pick<OAuthProviderConfig, "scopePrefix">,
  scope: string
): Set<string> =>
  new Set(scope.split(" ").map((each) => rightKey(each, scopePrefix)));

/**
 * Whether a renewal's `tokens` still hold every scope `provider` requires
 * of one (`renewalRequires`), itself or through one that takes it in: a
 * consent asked by class leaves out what another right it asks takes in.
 * An answer that lists none passes: nothing says it lacks one.
 */
export const renewalHolds = (
  provider: OAuthProviderConfig,
  { scope }: TokenSet
): boolean => {
  if (scope === undefined) {
    return true;
  }
  const held = rightsHeld(provider.id, scope) ?? scopesOf(provider, scope);
  return (provider.renewalRequires ?? []).every((each) =>
    held.has(rightKey(each))
  );
};

/**
 * Whether `tokens` were granted exactly the access `provider` asks for,
 * where it must hold no more (`granted`): every scope the provider's
 * answer lists among those allowed, and every one required among them.
 * An answer that lists none is refused there, and where the grant must be
 * listed (`grantListed`): nobody can tell what it holds. Where its entry
 * names the scopes its sign-in asks for (`grantWithin`), every scope the
 * answer lists is one of them, exactly, and an answer whose `scope` isn't
 * a valid list is refused; one with no `scope` was granted what it asked
 * (RFC 6749 §5.1).
 */
export const grantedAsAsked = (
  provider: OAuthProviderConfig,
  { scope, scopeUnreadable }: TokenSet
): boolean => {
  const { granted, grantListed = false, grantWithin } = provider;
  if (scope === undefined) {
    // An answer whose scope says something nobody can read is no answer
    // of what was granted, where the entry names its scopes.
    return (
      granted === undefined &&
      !grantListed &&
      (grantWithin === undefined || scopeUnreadable !== true)
    );
  }
  if (
    grantWithin !== undefined &&
    !scope.split(" ").every((each) => grantWithin.has(each))
  ) {
    return false;
  }
  if (granted === undefined) {
    return true;
  }
  const scopes = scopesOf(provider, scope);
  return (
    [...scopes].every((each) => granted.allowed.has(each)) &&
    granted.required.every((each) => scopes.has(rightKey(each)))
  );
};

/**
 * The OpenID scopes, which `provider`'s answer may leave out, by their
 * names and the other names its sign-in declares for them
 * (`scopeAliases`), as compared (`rightKey`).
 */
const signInScopesOf = ({
  scopeAliases = {},
  scopePrefix,
}: Pick<
  OAuthProviderConfig,
  "scopeAliases" | "scopePrefix"
>): ReadonlySet<string> =>
  new Set(
    openIdScopes.flatMap((scope) =>
      [
        scope,
        ...(Object.hasOwn(scopeAliases, scope)
          ? (scopeAliases[scope] ?? [])
          : []),
      ].map((each) => rightKey(each, scopePrefix))
    )
  );

/**
 * Whether a renewal's `tokens` hold what their connection was granted,
 * where it must hold no more (`granted`): nothing beyond what is allowed,
 * and nothing less than the connection's earlier grant (`before`, its
 * token answer's scope, as kept), the OpenID scopes aside, which an
 * answer may leave out. A grant that predates a scope asked for since is
 * no change; one that lost a scope it had, or gained one unasked, is. An
 * answer that lists none is refused.
 */
export const renewedAsGranted = (
  provider: OAuthProviderConfig,
  { scope }: TokenSet,
  before: string | null
): boolean => {
  const { granted } = provider;
  if (granted === undefined) {
    return true;
  }
  // Connect keeps no connection with a restricted grant whose answer said
  // nothing of it (`grantedAsAsked`): an unknown either way is refused.
  if (scope === undefined || before === null) {
    return false;
  }
  const scopes = scopesOf(provider, scope);
  const held = [...scopesOf(provider, before)];
  const signIn = signInScopesOf(provider);
  return (
    [...scopes].every((each) => granted.allowed.has(each)) &&
    held.every((each) => signIn.has(each) || scopes.has(each))
  );
};

/**
 * Whether a grant of `scope` (a token answer's, as kept) at `provider`
 * holds `wanted`.
 */
export const grantHolds = (
  provider: OAuthProviderConfig,
  scope: string,
  wanted: string
): boolean => scopesOf(provider, scope).has(rightKey(wanted));

/**
 * The scopes `provider` asks for now that a grant of `scope` (a token
 * answer's) lacks, besides the OpenID ones: those its connector came to
 * ask for after the connection was made.
 */
export const scopesLacking = (
  provider: OAuthProviderConfig,
  scope: string
): string[] => {
  const granted = scopesOf(provider, scope);
  const signIn = signInScopesOf(provider);
  return provider.scopes.filter((each) => {
    const asked = rightKey(each);
    return !(signIn.has(asked) || granted.has(asked));
  });
};
