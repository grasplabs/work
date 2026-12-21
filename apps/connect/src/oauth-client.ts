import {
  fitsTemplate,
  originHostOf,
  scopeToken,
} from "@grasp-os/runtime/connector";
import type { AccountLookup } from "@grasp-os/runtime/connector";
import { fromBase64Url, randomToken } from "@grasp-os/shared/encoding";

import type { Outbound } from "./company-network.ts";
import type { Credential } from "./credential.ts";
import type {
  OAuthClientCredentials,
  OAuthProviderConfig,
  ProviderAccount,
} from "./providers.ts";

// Talks to a provider's token and revocation endpoints, and to an app's
// account lookup. Every request refuses redirects (a followed 307 would
// post the client secret and the code, or the token, somewhere else),
// times out, and reads at most a small answer. Errors carry the HTTP
// status and the provider's OAuth error code, never its description or
// anything it sent back: those can echo tokens, and errors end up in logs.

const timeoutMs = 10_000;
const maxResponseBytes = 64 * 1024;
/** Access tokens without an `expires_in` are taken to last an hour. */
const defaultLifetimeSeconds = 3600;
/**
 * The OAuth error codes a provider's answer is read for, and logged with:
 * those the standards define, and no other. RFC 6749 §5.2 lets an `error`
 * hold any printable text, so a provider that echoes its request could put
 * the client's secret there: anything but one of these is no code.
 */
const oauthErrorCodes: ReadonlySet<string> = new Set([
  // A token endpoint's (RFC 6749 §5.2).
  "invalid_request",
  "invalid_client",
  "invalid_grant",
  "unauthorized_client",
  "unsupported_grant_type",
  "invalid_scope",
  // An authorization endpoint's (RFC 6749 §4.1.2.1), which providers
  // answer at the token endpoint too.
  "access_denied",
  "unsupported_response_type",
  "server_error",
  "temporarily_unavailable",
  // A revocation endpoint's (RFC 7009 §2.2.1).
  "unsupported_token_type",
  // A bearer token's (RFC 6750 §3.1).
  "invalid_token",
  "insufficient_scope",
  // A device's sign-in (RFC 8628 §3.5).
  "authorization_pending",
  "slow_down",
  "expired_token",
  // The `resource` connect asks an MCP server's tokens for (RFC 8707 §2).
  "invalid_target",
  // A person to be asked again (OpenID Connect Core §3.1.2.6).
  "interaction_required",
  "login_required",
  "account_selection_required",
  "consent_required",
  "invalid_request_uri",
  "invalid_request_object",
  "request_not_supported",
  "request_uri_not_supported",
  "registration_not_supported",
]);

/** A token or revocation endpoint turned a request down, or answered badly. */
export class OAuthResponseError extends Error {
  readonly httpStatus: number;
  readonly oauthError: string | undefined;

  constructor(httpStatus: number, oauthError?: string) {
    const code =
      oauthError !== undefined && oauthErrorCodes.has(oauthError)
        ? oauthError
        : undefined;
    super(
      `The provider refused the OAuth request (HTTP ${httpStatus}${code === undefined ? "" : `, ${code}`})`
    );
    this.name = "OAuthResponseError";
    this.httpStatus = httpStatus;
    this.oauthError = code;
  }
}

/**
 * Whether a refresh failed because the grant is gone for good (revoked,
 * expired, the password changed): only then is a connection dead. A 5xx, a
 * 429, a WAF page or a network error never is (threat model CN12).
 */
export const isInvalidGrant = (error: unknown): boolean =>
  error instanceof OAuthResponseError &&
  error.oauthError === "invalid_grant" &&
  error.httpStatus < 500 &&
  error.httpStatus !== 429;

/** What a token endpoint gave. */
export interface TokenSet {
  accessToken: string;
  refreshToken?: string;
  /** Epoch milliseconds, counted from before the request. */
  expiresAt: number;
  idToken?: string;
  /**
   * The scopes the provider says it granted, joined with a space; none
   * where its answer lists none or isn't a valid list (`grantedScope`).
   */
  scope?: string;
  /**
   * Set where its answer has a `scope` that isn't a valid list (RFC 6749
   * §3.3: scope tokens, one space between each): an empty string, a space
   * at either end or doubled, a token outside the grammar, or no string.
   * `scope` is then none, but the answer did say something of its grant,
   * which a provider held to its entry's scopes can't read
   * (`grantedAsAsked`). Never set where the answer has no `scope`.
   */
  scopeUnreadable?: true;
  /**
   * Each host template's host, as the token response names it where the
   * provider's `hostsFrom` points; none unless every one fits its template.
   */
  hosts?: Readonly<Record<string, string>>;
}

/** The first `maxResponseBytes` of the body; more than that is refused. */
export const readCapped = async (response: Response): Promise<string> => {
  const reader = response.body?.getReader();
  const decoder = new TextDecoder();
  const parts: string[] = [];
  let size = 0;
  try {
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- a stream is read in order
      const chunk = await reader?.read();
      if (chunk === undefined || chunk.done) {
        break;
      }
      const bytes: unknown = chunk.value;
      if (!(bytes instanceof Uint8Array)) {
        throw new OAuthResponseError(response.status);
      }
      size += bytes.byteLength;
      if (size > maxResponseBytes) {
        throw new OAuthResponseError(response.status);
      }
      parts.push(decoder.decode(bytes, { stream: true }));
    }
  } finally {
    await reader?.cancel();
  }
  parts.push(decoder.decode());
  return parts.join("");
};

const jsonObject = (text: string): Record<string, unknown> => {
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      return Object.fromEntries(Object.entries(value));
    }
  } catch {
    // Not JSON: an error page, or nothing.
  }
  return {};
};

/** Form-encodes `value`, as HTTP Basic's parts are for OAuth. */
const formEncoded = (value: string): string =>
  new URLSearchParams({ value }).toString().slice("value=".length);

/**
 * The client's credentials as RFC 6749 §2.3.1 has them: in the form, or
 * as HTTP Basic, each part form-encoded first.
 */
const clientAuth = (
  client: OAuthClientCredentials,
  authentication: OAuthProviderConfig["clientAuthentication"]
): { headers: Record<string, string>; fields: Record<string, string> } => {
  if (authentication === "none") {
    return { headers: {}, fields: { client_id: client.id } };
  }
  if (authentication === "client_secret_post") {
    return {
      headers: {},
      fields: { client_id: client.id, client_secret: client.secret },
    };
  }
  return {
    headers: {
      Authorization: `Basic ${btoa(`${formEncoded(client.id)}:${formEncoded(client.secret)}`)}`,
    },
    fields: {},
  };
};

/**
 * Posts a form with the client's credentials; the JSON answer. One of
 * `invalidGrantErrors`, the provider's own codes for a refresh token that
 * is gone, is `invalid_grant` from here on: its own code is neither kept
 * nor logged. A standard code always stays what it is.
 */
const post = async (
  url: string,
  provider: Pick<OAuthProviderConfig, "clientAuthentication">,
  client: OAuthClientCredentials,
  fields: Record<string, string>,
  invalidGrantErrors: readonly string[] = []
): Promise<Record<string, unknown>> => {
  const auth = clientAuth(client, provider.clientAuthentication);
  const response = await fetch(url, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
      ...auth.headers,
    },
    body: new URLSearchParams({ ...fields, ...auth.fields }),
    redirect: "manual",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel();
    throw new OAuthResponseError(response.status);
  }
  const body = jsonObject(await readCapped(response));
  const error = typeof body.error === "string" ? body.error : undefined;
  if (!response.ok || error !== undefined) {
    throw new OAuthResponseError(
      response.status,
      error !== undefined &&
        !oauthErrorCodes.has(error) &&
        invalidGrantErrors.includes(error)
        ? "invalid_grant"
        : error
    );
  }
  return body;
};

const lifetimeSeconds = (value: unknown): number => {
  const seconds = typeof value === "string" ? Number(value) : value;
  return typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0
    ? seconds
    : defaultLifetimeSeconds;
};

/**
 * The scopes a token answer lists (RFC 6749 §5.1), as §3.3 writes them:
 * scope tokens, each after the last and a space, or the separator
 * `provider` joins its own with. Joined with a space, they are read one
 * way, by every check and as stored. An answer that isn't such a list,
 * an empty one too, is as absent: refused at consent where the grant must
 * be listed, and a renewal's keeps the earlier grant. Only a provider
 * breaking the RFC sends one, and it still enforces the token's own grant.
 */
const grantedScope = (
  { scopeSeparator }: OAuthProviderConfig,
  scope: unknown
): string | undefined => {
  if (typeof scope !== "string") {
    return undefined;
  }
  const listed = scope.split(" ").flatMap((each) => each.split(scopeSeparator));
  return listed.every((each) => scopeToken.test(each))
    ? listed.join(" ")
    : undefined;
};

/**
 * An access token, or a login's session, this close to expiry is renewed
 * first (tokens.ts `isFresh`).
 */
export const expirySkewMs = 60_000;

/** Longest account ID, name or address taken from an app's lookup. */
export const maxAccountField = 256;

/** What `pointer` (RFC 6901, plain names and indexes) names in `value`. */
export const valueAt = (value: unknown, pointer: string): unknown => {
  let current = value;
  for (const name of pointer.split("/").slice(1)) {
    if (Array.isArray(current) && /^\d+$/u.test(name)) {
      current = current[Number(name)];
    } else if (
      typeof current === "object" &&
      current !== null &&
      !Array.isArray(current) &&
      Object.hasOwn(current, name)
    ) {
      current = Reflect.get(current, name);
    } else {
      return undefined;
    }
  }
  return current;
};

/** A field of the account, as text, if it is some. */
const textAt = (value: unknown, pointer: string | undefined): string | null => {
  const found = pointer === undefined ? undefined : valueAt(value, pointer);
  const text =
    typeof found === "number" && Number.isSafeInteger(found)
      ? String(found)
      : found;
  return typeof text === "string" &&
    text !== "" &&
    text.length <= maxAccountField
    ? text
    : null;
};

/** Each template's host the token response names, if every one fits it. */
const hostsNamed = (
  hostsFrom: Readonly<Record<string, string>>,
  body: Record<string, unknown>
): Record<string, string> | undefined => {
  const hosts: Record<string, string> = {};
  for (const [template, pointer] of Object.entries(hostsFrom)) {
    // Not textAt: its cap is an account field's, and an origin is
    // "https://" longer than the longest host, which fitsTemplate bounds.
    const named = valueAt(body, pointer);
    const host = typeof named === "string" ? originHostOf(named) : undefined;
    if (host === undefined || !fitsTemplate(template, host)) {
      return undefined;
    }
    hosts[template] = host;
  }
  return hosts;
};

const tokenSet = (
  provider: OAuthProviderConfig,
  body: Record<string, unknown>,
  requestedAt: number
): TokenSet => {
  const {
    access_token: accessToken,
    refresh_token: refreshToken,
    expires_in: expiresIn,
    id_token: idToken,
    scope,
  } = body;
  if (typeof accessToken !== "string" || accessToken === "") {
    throw new OAuthResponseError(200);
  }
  return {
    accessToken,
    refreshToken:
      typeof refreshToken === "string" && refreshToken !== ""
        ? refreshToken
        : undefined,
    expiresAt: requestedAt + lifetimeSeconds(expiresIn) * 1000,
    idToken: typeof idToken === "string" ? idToken : undefined,
    scope: grantedScope(provider, scope),
    ...(scope !== undefined &&
      grantedScope(provider, scope) === undefined && {
        scopeUnreadable: true,
      }),
    hosts:
      provider.hostsFrom === undefined
        ? undefined
        : hostsNamed(provider.hostsFrom, body),
  };
};

/** Redeems an authorization code, with the flow's PKCE verifier. */
export const exchangeCode = async (
  provider: OAuthProviderConfig,
  client: OAuthClientCredentials,
  tenant: string,
  {
    code,
    redirectUri,
    verifier,
  }: { code: string; redirectUri: string; verifier: string }
): Promise<TokenSet> => {
  const requestedAt = Date.now();
  return tokenSet(
    provider,
    await post(provider.tokenEndpoint(tenant), provider, client, {
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      code_verifier: verifier,
      ...provider.tokenParams,
    }),
    requestedAt
  );
};

/** The OAuth errors of a client its provider doesn't know or allow. */
const clientErrors: ReadonlySet<string | undefined> = new Set([
  "invalid_client",
  "unauthorized_client",
]);

/**
 * Whether the token endpoint at `url` turns `client` itself down, asked to
 * redeem a code nobody was given: a provider checks who asks before the
 * code (RFC 6749 §4.1.3), so one it knows is refused for the code alone.
 * Asked for `resource`, as redeeming a code at a connector's server is.
 * Any other answer, or none, says nothing of the client.
 */
export const refusesClient = async (
  url: string,
  authentication: OAuthProviderConfig["clientAuthentication"],
  client: OAuthClientCredentials,
  { redirectUri, resource }: { redirectUri: string; resource: string }
): Promise<boolean> => {
  try {
    await post(url, { clientAuthentication: authentication }, client, {
      grant_type: "authorization_code",
      code: randomToken(),
      redirect_uri: redirectUri,
      code_verifier: randomToken(),
      resource,
    });
    return false;
  } catch (error) {
    return (
      error instanceof OAuthResponseError && clientErrors.has(error.oauthError)
    );
  }
};

/** Redeems a refresh token. A provider that doesn't rotate sends none back. */
export const refreshTokens = async (
  provider: OAuthProviderConfig,
  client: OAuthClientCredentials,
  tenant: string,
  refreshToken: string
): Promise<TokenSet> => {
  const requestedAt = Date.now();
  return tokenSet(
    provider,
    await post(
      provider.tokenEndpoint(tenant),
      provider,
      client,
      {
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        ...provider.tokenParams,
      },
      provider.invalidGrantErrors
    ),
    requestedAt
  );
};

/**
 * Revokes a token at the provider (RFC 7009). `false` when the provider has
 * no revocation endpoint. A token the provider no longer knows counts as
 * revoked.
 */
export const revokeToken = async (
  provider: OAuthProviderConfig,
  client: OAuthClientCredentials,
  token: string
): Promise<boolean> => {
  if (provider.revocationEndpoint === undefined) {
    return false;
  }
  try {
    await post(provider.revocationEndpoint, provider, client, { token });
  } catch (error) {
    if (
      error instanceof OAuthResponseError &&
      error.oauthError === "invalid_token"
    ) {
      return true;
    }
    throw error;
  }
  return true;
};

const jwtPattern =
  /^[A-Za-z0-9_-]+\.(?<payload>[A-Za-z0-9_-]+)\.[A-Za-z0-9_-]*$/u;

/**
 * The claims of an ID token from the token endpoint, unverified. That is
 * enough here: it came straight from the provider over TLS, in answer to
 * connect's own request with its client secret (OpenID Connect Core
 * §3.1.3.7), never from the browser. `undefined` when it isn't a JWT.
 */
export const idTokenClaims = (idToken: string | undefined): unknown => {
  const payload =
    idToken === undefined
      ? undefined
      : jwtPattern.exec(idToken)?.groups?.payload;
  if (payload === undefined) {
    return undefined;
  }
  try {
    return JSON.parse(
      new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(
        fromBase64Url(payload)
      )
    );
  } catch {
    return undefined;
  }
};

/**
 * The account a token or key is for, as an app's lookup names it: one GET
 * to its lookup URL with the credential, sent the connection's way out
 * (`send`: through the company network for a connection reached through
 * it), its JSON answer read by the record's pointers. `null` when the app
 * refused the credential, or its answer names no account. Nothing it sent
 * back is logged or kept but those fields.
 */
export const lookupAccount = async (
  lookup: AccountLookup,
  credential: Credential,
  send: Outbound
): Promise<ProviderAccount | null> => {
  let response: Response;
  try {
    response = await send(
      new Request(lookup.url, {
        method: "GET",
        // In lower case, as the sign-in's are: one of its own replaces it.
        headers: { accept: "application/json", ...credential.headers },
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      })
    );
  } catch {
    return null;
  }
  if (!response.ok) {
    await response.body?.cancel();
    return null;
  }
  let body: unknown;
  try {
    body = JSON.parse(await readCapped(response));
  } catch {
    return null;
  }
  const id = textAt(body, lookup.id);
  return id === null
    ? null
    : {
        id,
        name: textAt(body, lookup.name),
        email: textAt(body, lookup.email),
      };
};
