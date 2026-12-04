import {
  filledHost,
  hostTemplateOf,
  openIdScopes,
  tenantKinds,
  withTenant,
} from "@grasp-os/runtime/connector";
import type { AccountLookup, IdTokenCheck } from "@grasp-os/runtime/connector";
import { appProviderSchema } from "@grasp-os/shared/connect";
import { directoryProviderSchema } from "@grasp-os/shared/directory";
import type { DirectoryProvider } from "@grasp-os/shared/directory";
import { placesProviderSchema } from "@grasp-os/shared/document-places";
import type { PlacesProvider } from "@grasp-os/shared/document-places";
import { hrProviderSchema } from "@grasp-os/shared/hr";
import type { HrProvider } from "@grasp-os/shared/hr";
import { isRecord } from "@grasp-os/shared/json";
import { log } from "@grasp-os/shared/log";
import { z } from "zod";

import { appRecord } from "./bundled-connectors.ts";
import type { AppRecord } from "./bundled-connectors.ts";
import { publicOutbound } from "./company-network.ts";
import type { Outbound } from "./company-network.ts";
import { hibobAccount, hibobCredential } from "./hibob.ts";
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
// generic OAuth flow (src/oauth.ts) runs them all, and one API-key sign-in
// those that take a key.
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
// The directory's and the documents' read-only admin connections sign in
// as their suite's record says, each with a client of its own.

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

/** Where a call's credential goes on a request, and what it says. */
export interface Credential {
  /** A lowercase header name. */
  header: string;
  value: string;
}

/** An OAuth access token, as a request carries it. */
export const bearer = (accessToken: string): Credential => ({
  header: "authorization",
  value: `Bearer ${accessToken}`,
});

/**
 * The row of a connector a provider was read from, as far as a release's
 * move changes it (connector-providers.ts `prepareBuiltIn`): a token or
 * key read with the provider is that server's only while the row still
 * holds this.
 */
export interface ConnectorServer {
  id: string;
  url: string;
  auth: string;
  header: string | null;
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
  /** Whether `tenant` is a tenant of this provider's kind. */
  isTenant: (tenant: string) => boolean;
  authorizationEndpoint: (tenant: string) => string;
  tokenEndpoint: (tenant: string) => string;
  /** RFC 7009 revocation; none where the provider has no such endpoint. */
  revocationEndpoint?: string;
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
   * rest of (src/revocations.ts).
   */
  accountWideGrant?: string;
  /**
   * The grant's group where it follows the client in use: an admin
   * connection that signs in with the suite's own client while it has
   * none of its own shares the suite's grant (`grantGroupOf`).
   */
  grantGroup?: (env: Env) => string;
  scopes: readonly string[];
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
   * while the last renewal confirmed it (connections.ts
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

/** An app people connect with an API key they give. */
export interface ApiKeyProviderConfig {
  kind: "api_key";
  id: string;
  server: string;
  /**
   * For a connector's MCP server, the row it was read from: where
   * `account` checks a key, and the header the key goes in.
   */
  connector?: ConnectorServer;
  /** The key, as a call's requests carry it. */
  credential: (key: string) => Credential;
  /**
   * The account the key is for, as the app says, asked the connection's
   * way out (`send`, company-network.ts); `null` if it refused it.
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
   * For a connector whose server sits inside the company's own network,
   * the one address it is reached at (company-network.ts): its
   * connections are shared ones, through the company network, only.
   */
  companyNetwork?: string;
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
  /** The fields, by name: `account` names the account, the rest are secret. */
  fields: readonly string[];
  account: string;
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
  | LoginProviderConfig;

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
 * hr.ts makes, for only the fields a roster needs (hibob.ts).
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
 * Grasp's client at the app `provider`, from `APP_OAUTH_CLIENTS`, by that
 * name only. A map that doesn't parse, or an entry that doesn't, leaves
 * that app unset, and is logged by its name, never its value.
 */
const appClient = (
  env: Env,
  provider: string
): OAuthClientCredentials | undefined => {
  const raw = env.APP_OAUTH_CLIENTS;
  if (raw === undefined || raw === "") {
    return undefined;
  }
  let value: unknown = undefined;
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
  const client = appClientSchema.safeParse(clients.data[provider]);
  if (!client.success) {
    log.error("config.invalid", { var: "APP_OAUTH_CLIENTS", provider });
    return undefined;
  }
  return client.data;
};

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
      fields: signIn.fields,
      account: signIn.account,
      credential: (session) => sessionCredential(signIn.token, session),
      logIn: async (fields, send, given) =>
        await logIn(provider, signIn, fields, send, given),
      hostTemplates: templates,
      // An account a login names has no address to prove a person's own.
      sharedOnly: true,
    };
  }
  if (signIn.kind === "api_key") {
    const credential = (key: string): Credential => ({
      header: signIn.header,
      value: `${signIn.prefix ?? ""}${key}`,
    });
    return {
      kind: "api_key",
      id: provider,
      server,
      credential,
      account: async (key, _owner, send, given) =>
        await accountAt(signIn.account, credential(key), send, given),
      hostTemplates: templates,
      ...(sharedOnly ? { sharedOnly } : {}),
    };
  }
  const { account, idToken, tenant } = signIn;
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
  return {
    kind: "oauth",
    id: provider,
    server,
    pinned: tenant !== undefined,
    isTenant: (each) =>
      tenant === undefined ? each === "" : tenantKinds[tenant].test(each),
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
          account: async (
            { idToken: token }: TokenSet,
            each: string,
            clientId: string
          ) =>
            await Promise.resolve(
              idTokenAccount(idToken, token, each, clientId)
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
 * The organization the claim `name` of `idToken` names, when it is a
 * tenant of the `kind` its provider has: what a directory's flow for any
 * organization is then held to (`openTenant`). The account check reads the
 * rest of the token as for a pinned flow.
 */
const tenantClaim = (
  idToken: string | undefined,
  name: string,
  kind: keyof typeof tenantKinds
): string | null => {
  const claims = idTokenClaims(idToken);
  const value = isRecord(claims) ? claimOf(claims, name) : undefined;
  const tenant = typeof value === "string" ? value.toLowerCase() : undefined;
  return tenant !== undefined && tenantKinds[kind].test(tenant) ? tenant : null;
};

/**
 * A suite's sign-in, as its connector declares it (`provider`'s record):
 * the directory's and the documents' connections to it sign in the same
 * way, each with a client of its own. None while the release has no such
 * connector, and then neither of them.
 */
const suiteSignIn = (provider: string): OAuthProviderConfig | undefined => {
  const record = appRecord(provider);
  const config = record === undefined ? undefined : appProvider(record);
  return config?.kind === "oauth" ? config : undefined;
};

const microsoft365 = suiteSignIn("microsoft");
const googleWorkspace = suiteSignIn("google");

/** The directory's own Google client, where the deployment has one. */
const googleDirectoryClient = (env: Env): OAuthClientCredentials | undefined =>
  credentials(
    env.GOOGLE_DIRECTORY_CLIENT_ID,
    env.GOOGLE_DIRECTORY_CLIENT_SECRET
  );

/** Google's directory, read-only: its users, and nothing of Gmail or Drive. */
const googleDirectoryScope =
  "https://www.googleapis.com/auth/admin.directory.user.readonly";

/**
 * The directory's read-only admin connection to Google's directory
 * (GRA-369), through the Admin SDK, which only a Workspace admin's account
 * reads. It has an OAuth client of its own (`GOOGLE_DIRECTORY_CLIENT_*`)
 * where the deployment was given one: Google revokes the whole grant of an
 * account and client whichever of its tokens is revoked, so disconnecting
 * it can then never disconnect the same admin's Gmail. Where it wasn't, it
 * signs in with Grasp's Google Workspace app, so the onboarding can still
 * read the directory, and shares that app's grant. Google names the sign-in scopes by their full URIs
 * in its answer.
 */
const googleDirectory: OAuthProviderConfig | undefined = googleWorkspace && {
  ...googleWorkspace,
  id: "google-directory",
  // A client of its own (below), so a grant of its own.
  accountWideGrant: "google-directory",
  server: "google-directory",
  scopes: ["openid", "email", "profile", googleDirectoryScope],
  granted: {
    allowed: new Set([
      "openid",
      "email",
      "profile",
      "https://www.googleapis.com/auth/userinfo.email",
      "https://www.googleapis.com/auth/userinfo.profile",
      googleDirectoryScope,
    ]),
    required: [googleDirectoryScope],
  },
  sharedOnly: true,
  // Another company's Workspace, for its people only: any account, whose
  // hosted domain (`hd`, never a personal account's) is the tenant. The
  // sign-in its connector declares stays held to the domain the flow names.
  authorizationParams: (tenant) =>
    tenant === ""
      ? { access_type: "offline", prompt: "select_account consent" }
      : googleWorkspace.authorizationParams(tenant),
  openTenant: {
    at: "",
    of: ({ idToken }) => tenantClaim(idToken, "hd", "domain"),
  },
  // Its own client where the deployment has one; else Grasp's Google
  // Workspace app, whose grant it then shares with the same admin's Gmail,
  // Drive and calendar: revoking either revokes both (`grantGroup`).
  client: (env) => googleDirectoryClient(env) ?? googleWorkspace.client(env),
  grantGroup: (env) =>
    googleDirectoryClient(env) === undefined ? "google" : "google-directory",
};

/** What the directory's Microsoft connection reads Graph with, and only that. */
const microsoftDirectoryScopes = [
  "openid",
  "profile",
  "email",
  "offline_access",
  "User.Read",
  // Everyone's department, job title and manager: `User.ReadBasic.All`
  // holds names and addresses only.
  "User.Read.All",
  // The groups an admin maps to teams, and their members, nested groups'
  // included (GRA-2056, directory-groups.ts): asked of every company when
  // it connects, so mapping a group never needs a second consent.
  // `GroupMember.ReadBasic.All` reads members only, not the groups
  // themselves, which a search and a group's properties need.
  "Group.ReadBasic.All",
] as const;

/**
 * The directory's read-only admin connection to Entra (GRA-369), for the
 * onboarding to know who works where. It signs in with an Entra app
 * registration of its own (`MICROSOFT_DIRECTORY_CLIENT_*`), since Entra
 * puts every scope a person ever granted an app into each token for it,
 * and a token granted anything beyond these scopes, or short of the read,
 * is refused.
 */
const microsoftDirectory: OAuthProviderConfig | undefined = microsoft365 && {
  ...microsoft365,
  id: "microsoft-directory",
  // No connector: its connection takes no calls, only core's read uses it.
  server: "microsoft-directory",
  scopes: microsoftDirectoryScopes,
  granted: {
    allowed: new Set(
      microsoftDirectoryScopes.map((scope) => scope.toLowerCase())
    ),
    required: ["User.Read.All", "Group.ReadBasic.All"],
  },
  sharedOnly: true,
  // Another company's tenant, for its people only: Entra's sign-in for
  // work accounts of any organization, the tenant the ID token's `tid`
  // names. The sign-in its connector declares, and the documents', stay
  // held to the tenant the flow names.
  openTenant: {
    at: "organizations",
    of: ({ idToken }) => tenantClaim(idToken, "tid", "guid"),
  },
  client: (env) =>
    credentials(
      env.MICROSOFT_DIRECTORY_CLIENT_ID,
      env.MICROSOFT_DIRECTORY_CLIENT_SECRET
    ),
};

/** The directory's connections, by provider. */
const directoryProviders: Readonly<
  Partial<Record<DirectoryProvider, OAuthProviderConfig>>
> = {
  "microsoft-directory": microsoftDirectory,
  "google-directory": googleDirectory,
};

/** Google Drive, read-only: its files, and nothing of Gmail or the calendar. */
const googleDocumentsScope = "https://www.googleapis.com/auth/drive.readonly";

/**
 * The documents' read-only admin connection to Google Drive (GRA-370). It
 * has an OAuth client of its own (`GOOGLE_DOCUMENTS_CLIENT_*`), for the
 * directory's reason: Google revokes the whole grant of an account and
 * client whichever of its tokens is revoked, so disconnecting it never
 * disconnects the same admin's Gmail. Google's Picker, which grants only
 * the files picked (`drive.file`), would need the token in the browser,
 * and tokens stay in connect; so the folders are listed here, read-only.
 */
const googleDocuments: OAuthProviderConfig | undefined = googleWorkspace && {
  ...googleWorkspace,
  id: "google-documents",
  // A client of its own (below), so a grant of its own.
  accountWideGrant: "google-documents",
  server: "google-documents",
  scopes: ["openid", "email", "profile", googleDocumentsScope],
  granted: {
    allowed: new Set([
      "openid",
      "email",
      "profile",
      "https://www.googleapis.com/auth/userinfo.email",
      "https://www.googleapis.com/auth/userinfo.profile",
      googleDocumentsScope,
    ]),
    required: [googleDocumentsScope],
  },
  sharedOnly: true,
  client: (env) =>
    credentials(
      env.GOOGLE_DOCUMENTS_CLIENT_ID,
      env.GOOGLE_DOCUMENTS_CLIENT_SECRET
    ),
};

/** What the documents' Microsoft connection reads with, and only that. */
const microsoftDocumentsScopes = [
  "openid",
  "profile",
  "email",
  "offline_access",
  "User.Read",
  // The files the admin can open, in OneDrive and SharePoint, read only.
  "Files.Read.All",
  // The SharePoint sites they can open, to list them as places.
  "Sites.Read.All",
] as const;

/**
 * The documents' read-only admin connection to SharePoint and OneDrive
 * (GRA-370), for the onboarding's documents step: the admin picks files
 * there instead of downloading and dropping them. As the directory's, it
 * signs in with an Entra app registration of its own
 * (`MICROSOFT_DOCUMENTS_CLIENT_*`), since Entra puts every scope a person
 * ever granted an app into each token for it; a token granted anything
 * beyond these scopes, a write among them, or short of the reads, is
 * refused. Delegated: it opens what the admin who connected it can open,
 * and nothing more.
 */
const microsoftDocuments: OAuthProviderConfig | undefined = microsoft365 && {
  ...microsoft365,
  id: "microsoft-documents",
  // No connector: its connection takes no calls, only core's reads use it.
  server: "microsoft-documents",
  scopes: microsoftDocumentsScopes,
  granted: {
    allowed: new Set(
      microsoftDocumentsScopes.map((scope) => scope.toLowerCase())
    ),
    required: ["Files.Read.All", "Sites.Read.All"],
  },
  sharedOnly: true,
  client: (env) =>
    credentials(
      env.MICROSOFT_DOCUMENTS_CLIENT_ID,
      env.MICROSOFT_DOCUMENTS_CLIENT_SECRET
    ),
};

/** The documents' connections, by provider. */
const placesProviders: Readonly<
  Partial<Record<PlacesProvider, OAuthProviderConfig>>
> = {
  "microsoft-documents": microsoftDocuments,
  "google-documents": googleDocuments,
};

/**
 * The provider `id` names: a suite, the directory's, the documents', an
 * HR platform's, or an app of this release.
 */
export const providerFor = (id: string): ProviderConfig | undefined => {
  const directory = directoryProviderSchema.safeParse(id);
  if (directory.success) {
    return directoryProviders[directory.data];
  }
  const places = placesProviderSchema.safeParse(id);
  if (places.success) {
    return placesProviders[places.data];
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
 * listed (`grantListed`): nobody can tell what it holds.
 */
export const grantedAsAsked = (
  provider: OAuthProviderConfig,
  { scope }: TokenSet
): boolean => {
  const { granted, grantListed = false } = provider;
  if (scope === undefined) {
    return granted === undefined && !grantListed;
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

/**
 * The group of providers whose tokens of one account share a grant with
 * `provider`'s (`accountWideGrant`), as the client in use on this
 * deployment decides; none where each token is a grant of its own.
 */
export const grantGroupOf = (
  env: Env,
  provider: ProviderConfig | undefined
): string | undefined =>
  provider?.kind === "oauth"
    ? (provider.grantGroup?.(env) ?? provider.accountWideGrant)
    : undefined;
