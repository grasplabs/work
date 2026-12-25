import { hkdfBytes } from "@grasp-os/shared/client-secrets";
import { fromBase64Url } from "@grasp-os/shared/encoding";
import { readAtMost } from "@grasp-os/shared/http";
import {
  entraEndpoints,
  googleEndpoints,
  microsoftOrigin,
} from "@grasp-os/shared/identity-providers";
import type { IdentityProviderEndpoints } from "@grasp-os/shared/identity-providers";
import { log } from "@grasp-os/shared/log";
import { clientDomain } from "@grasp-os/shared/names";
import type { Stage } from "@grasp-os/shared/names";
import { oauthRelayOrigin } from "@grasp-os/shared/oauth-relay";
import { newClientIdSchema } from "@grasp-os/shared/router";
import { accountPickerPrompt } from "@grasp-os/shared/sign-in";
import {
  brokerAuthorizationEndpoint,
  brokerCallbackUri,
  brokerClientSecret,
  brokerIssuer,
  brokerJwksEndpoint,
  brokerRedirectUri,
  brokerTokenEndpoint,
  providerPattern,
  relaySigningKeySetSchema,
} from "@grasp-os/shared/sign-in-broker";
import type { BrokerUpstream } from "@grasp-os/shared/sign-in-broker";
import { EncryptJWT, SignJWT, importJWK, jwtDecrypt } from "jose";
import type { JWK, JWTPayload } from "jose";
import * as oauth from "oauth4webapi";
import { z } from "zod";

import { expiringCache } from "./expiring-cache.ts";
import { relayHeaders, relayPage } from "./relay-pages.ts";

// The sign-in broker (@grasp-os/shared/sign-in-broker) on the relay host.
// How it could fail, and what holds it:
// - A code redeemed by another client than the one it was issued to: the
//   code names its client, redirect URI and PKCE challenge, sealed with a
//   key only the router has, and the token endpoint authenticates the
//   client by the secret derived from its router secret.
// - A code sent anywhere but its client's own callback: the redirect URI
//   must be `https://<label>.<hosted domain>/api/auth/sso/callback/<id>`
//   for a client in the map, so a flow for one client never lands at
//   another.
// - An IdP's code caught and replayed: the IdP sends a code for the
//   broker's redirect URI to the broker alone, which redeems it only with
//   the verifier and nonce of the flow the browser's own cookie seals, and
//   with the IdP's secret, which only the router holds. A callback without
//   that cookie goes nowhere. A code caught on any other redirect URI (the
//   relay's own path forwards its codes to deployments) fails at the IdP,
//   which binds each code to its redirect URI.
// - Forged identities: ID tokens are signed with the router's own key
//   (`RELAY_SIGNING_KEY`), carry only the claims the IdP verified, and
//   name the IdP, and for Entra the tenant, in their issuer.
// - A client's authorization request as a way to change the broker's own
//   at the IdP: only its state and login hint pass through, as printable
//   text, and its `prompt` only as the IdP's account picker
//   (`accountPickerPrompt`), which the deployment's sign-in page asks for
//   after a refused sign-in. Any other prompt, `none` above all, which
//   would sign in without the IdP's page, starts nothing.
// - Leaks: codes and flows are encrypted, so no claim rides a URL in the
//   clear; nothing of a code, a claim or a secret is logged.
//
// Codes are stateless: sealed, a minute long, bound to their client, its
// redirect URI and its PKCE challenge, and not kept to refuse a second
// redemption. What keeps anyone else from redeeming one in its minute is
// the client secret and the PKCE verifier together, which only that
// client's own deployment has; that deployment could redeem it twice,
// and gains nothing it didn't have.

/** One of Grasp's OAuth apps, as the IdP registered it. */
export interface UpstreamApp {
  clientId: string;
  /** Read only for the code exchange, the one call that needs it. */
  clientSecret: () => Promise<string>;
}

/** What the broker works with. */
export interface SignInBroker {
  stage: Stage;
  /**
   * The router secrets the deployment with hostname label `label` may
   * sign in with, or null when the map has none (unknown, or
   * offboarded). Throws when they can't be read.
   */
  routerSecretsOf: (label: string) => Promise<readonly string[] | null>;
  /** Grasp's Google app. */
  google: UpstreamApp;
  /** Grasp's multi-tenant Entra app. */
  entra: UpstreamApp;
  /** The signing keys, as `RELAY_SIGNING_KEY` holds them (`relaySigningKeySetSchema`). */
  signingKeys: () => Promise<string>;
}

/** A request the broker answers, by its path. */
export type BrokerEndpoint =
  | { kind: "authorize"; upstream: BrokerUpstream }
  | { kind: "callback" }
  | { kind: "token" }
  | { kind: "jwks" };

/** An Entra tenant id, lowercase, as Entra's issuer names it. */
const tenantPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/** The path of `url`, an absolute URL one of the shared builders made. */
const pathOf = (url: string): string => new URL(url).pathname;

/** The broker endpoint `url` asks for, if any, by the shared builders' paths. */
export const brokerEndpointOf = (url: URL): BrokerEndpoint | undefined => {
  const { origin, pathname } = url;
  if (pathname === pathOf(brokerCallbackUri(origin))) {
    return { kind: "callback" };
  }
  if (pathname === pathOf(brokerTokenEndpoint(origin))) {
    return { kind: "token" };
  }
  if (pathname === pathOf(brokerJwksEndpoint(origin))) {
    return { kind: "jwks" };
  }
  const google: BrokerUpstream = { kind: "google" };
  if (
    pathname ===
    pathOf(brokerAuthorizationEndpoint(brokerIssuer(origin, google)))
  ) {
    return { kind: "authorize", upstream: google };
  }
  // Entra's path with the tenant marked, split around it.
  const marker = "00000000-0000-0000-0000-000000000000";
  const [before = "", after = ""] = pathOf(
    brokerAuthorizationEndpoint(
      brokerIssuer(origin, { kind: "microsoft", tenantId: marker })
    )
  ).split(marker);
  const tenantId =
    pathname.startsWith(before) && pathname.endsWith(after)
      ? pathname.slice(before.length, pathname.length - after.length)
      : "";
  return tenantPattern.test(tenantId)
    ? { kind: "authorize", upstream: { kind: "microsoft", tenantId } }
    : undefined;
};

/** How long a flow at the IdP may take: as long as Better Auth's own state lives. */
const flowLifetimeS = 10 * 60;

/** How long a client has to redeem the broker's code. */
const codeLifetimeS = 60;

/** How long an ID token the broker signs is valid: it is checked once, on arrival. */
const idTokenLifetimeS = 5 * 60;

/** The longest token request the broker reads. */
const maxTokenRequestBytes = 8192;

/** The longest state or login hint a client may pass through: Better Auth's state is 32. */
const maxPassedLength = 256;

/** A state or login hint as a client may pass it: printable ASCII. */
const passedPattern = /^[!-~]+$/u;

/** An S256 PKCE challenge: SHA-256, as unpadded base64url. */
const challengePattern = /^[A-Za-z0-9_-]{43}$/u;

/** A PKCE verifier (RFC 7636 §4.1). */
const verifierPattern = /^[A-Za-z0-9._~-]{43,128}$/u;

/** The broker's own state at the IdP: 32 random bytes as base64url. */
const upstreamStatePattern = /^[A-Za-z0-9_-]{43}$/u;

/** An OAuth error code an IdP sends back, passed on as it is. */
const errorCodePattern = /^[a-z_]{1,64}$/u;

/**
 * The claims of an IdP's ID token a deployment gets, as that IdP verified
 * them, by IdP: who the person is, and the facts core checks for that IdP
 * alone. Google's `email_verified` and `hd`; Entra's `tid`, `oid` and
 * `acct`, never `email_verified`, which Entra doesn't vouch for. The
 * IdPs' own protocol claims stay with the broker.
 */
const passedClaims: Readonly<
  Record<BrokerUpstream["kind"], readonly string[]>
> = {
  google: ["sub", "email", "email_verified", "name", "picture", "hd"],
  microsoft: ["sub", "email", "name", "tid", "oid", "acct"],
};

/** What a key seals: a flow at the IdP (in a cookie), or a code. */
type SealPurpose = "flow" | "code";

/** One key of the set, ready to use. */
interface BrokerKey {
  kid: string;
  /** Its public half, as the JWKS publishes it. */
  publicJwk: JWK;
  /** What it seals with, one key per purpose. */
  seals: Record<SealPurpose, Uint8Array<ArrayBuffer>>;
}

interface KeySet {
  keys: [BrokerKey, ...BrokerKey[]];
  /** The first key's private half, which signs. */
  signer: CryptoKey;
}

/**
 * The key `d` (a private key's scalar) seals `purpose` with (`hkdfBytes`).
 * Each purpose gets a key of its own, so a flow never opens as a code.
 */
const sealKeyOf = async (
  d: string,
  purpose: SealPurpose
): Promise<Uint8Array<ArrayBuffer>> =>
  await hkdfBytes(fromBase64Url(d), `grasp-os sign-in broker ${purpose}`);

/** The key set `raw` holds; throws for one that doesn't parse. */
const parseKeySet = async (raw: string): Promise<KeySet> => {
  const { keys } = relaySigningKeySetSchema.parse(JSON.parse(raw));
  const ready = await Promise.all(
    keys.map(async ({ kty, crv, alg, kid, x, y, d }): Promise<BrokerKey> => ({
      kid,
      publicJwk: { kty, crv, alg, kid, x, y, use: "sig" },
      seals: {
        flow: await sealKeyOf(d, "flow"),
        code: await sealKeyOf(d, "code"),
      },
    }))
  );
  const [first, ...rest] = ready;
  const [signing] = keys;
  if (first === undefined || signing === undefined) {
    throw new Error("No signing key");
  }
  const signer = await importJWK(signing, "ES256");
  if (!(signer instanceof CryptoKey)) {
    throw new TypeError("Not a signing key");
  }
  return { keys: [first, ...rest], signer };
};

/**
 * The key set this isolate read last, by the value it read: the keys
 * themselves, never a parse in flight, which belongs to the request that
 * started it. Two first requests at once may each parse the same value.
 */
let cachedKeys: { raw: string; keys: KeySet } | undefined;

const keySetOf = async (broker: SignInBroker): Promise<KeySet> => {
  const raw = await broker.signingKeys();
  if (cachedKeys?.raw === raw) {
    return cachedKeys.keys;
  }
  const keys = await parseKeySet(raw);
  cachedKeys = { raw, keys };
  return keys;
};

const seconds = (ms: number): number => Math.floor(ms / 1000);

/** `payload` sealed for `purpose` with the signing key, for `lifetimeS` from `now`. */
const seal = async (
  keys: KeySet,
  purpose: SealPurpose,
  payload: JWTPayload,
  now: number,
  lifetimeS: number
): Promise<string> => {
  const [current] = keys.keys;
  return await new EncryptJWT(payload)
    .setProtectedHeader({ alg: "dir", enc: "A256GCM", kid: current.kid })
    .setIssuedAt(seconds(now))
    .setExpirationTime(seconds(now) + lifetimeS)
    .encrypt(current.seals[purpose]);
};

/** What `sealed` holds, if a key of the set sealed it for `purpose` and it hasn't run out at `now`. */
const unseal = async (
  keys: KeySet,
  purpose: SealPurpose,
  sealed: string,
  now: number
): Promise<JWTPayload | null> => {
  try {
    const { payload } = await jwtDecrypt(
      sealed,
      (header) => {
        const key = keys.keys.find(({ kid }) => kid === header.kid);
        if (key === undefined) {
          throw new Error("Sealed with a key the set doesn't have");
        }
        return key.seals[purpose];
      },
      {
        currentDate: new Date(now),
        keyManagementAlgorithms: ["dir"],
        contentEncryptionAlgorithms: ["A256GCM"],
        requiredClaims: ["exp"],
      }
    );
    return payload;
  } catch {
    return null;
  }
};

const upstreamSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("google") }),
  z.object({ kind: z.literal("microsoft"), tenantId: z.string() }),
]);

/** A flow at the IdP, sealed in the browser's cookie on the relay host. */
const flowSchema = z.object({
  client: z.string(),
  redirectUri: z.string(),
  state: z.string(),
  challenge: z.string(),
  upstream: upstreamSchema,
  upstreamState: z.string(),
  verifier: z.string(),
  upstreamNonce: z.string(),
});
type Flow = z.infer<typeof flowSchema>;

/** A code the broker issued. */
const codeSchema = z.object({
  client: z.string(),
  redirectUri: z.string(),
  challenge: z.string(),
  issuer: z.string(),
  claims: z.record(z.string(), z.unknown()),
});

/**
 * The cookie a flow at the IdP rides in: one per browser, as Better
 * Auth's own state cookie is, so a new start replaces the flow before
 * and nobody can pile flows up in someone's browser.
 */
const flowCookieName = "__Host-relay-flow";

const flowCookie = (value: string, maxAgeS: number): string =>
  `${flowCookieName}=${value}; Max-Age=${maxAgeS}; Path=/; Secure; HttpOnly; SameSite=Lax`;

/** Cookie `name`'s value in `request`, if it sends exactly one. */
export const cookieOf = (
  request: Request,
  name: string
): string | undefined => {
  const values = (request.headers.get("cookie") ?? "")
    .split(";")
    .map((pair) => pair.trim())
    .filter((pair) => pair.startsWith(`${name}=`))
    .map((pair) => pair.slice(name.length + 1));
  return values.length === 1 ? values[0] : undefined;
};

/** The IdP's endpoints for `upstream`. */
const endpointsOf = (upstream: BrokerUpstream): IdentityProviderEndpoints =>
  upstream.kind === "google"
    ? googleEndpoints()
    : entraEndpoints(microsoftOrigin, upstream.tenantId);

/**
 * The IdPs as oauth4webapi takes them, one object per issuer: the library
 * keeps an IdP's keys with its object, for five minutes, so a sign-in
 * doesn't fetch them again. Bounded, since any tenant id can be asked
 * for: past the cap the oldest goes.
 */
const authorizationServers = expiringCache<oauth.AuthorizationServer>(
  100,
  60 * 60 * 1000
);

/** The IdP as oauth4webapi takes it. */
const authorizationServerOf = (
  upstream: BrokerUpstream
): oauth.AuthorizationServer => {
  const endpoints = endpointsOf(upstream);
  const now = Date.now();
  const cached = authorizationServers.get(endpoints.issuer, now);
  if (cached !== undefined) {
    return cached.value;
  }
  const as: oauth.AuthorizationServer = {
    issuer: endpoints.issuer,
    authorization_endpoint: endpoints.authorizationEndpoint,
    token_endpoint: endpoints.tokenEndpoint,
    jwks_uri: endpoints.jwksEndpoint,
  };
  authorizationServers.set(endpoints.issuer, as, now);
  return as;
};

const appOf = (broker: SignInBroker, upstream: BrokerUpstream): UpstreamApp =>
  upstream.kind === "google" ? broker.google : broker.entra;

/** `name`'s value in `params` when it is there exactly once. */
const oneOf = (params: URLSearchParams, name: string): string | undefined => {
  const values = params.getAll(name);
  return values.length === 1 ? values[0] : undefined;
};

/**
 * `name`'s value in `params`: null when absent, undefined when sent more
 * than once or not as a client may pass it (`passedPattern`).
 */
const passedOf = (
  params: URLSearchParams,
  name: string
): string | null | undefined => {
  const values = params.getAll(name);
  if (values.length === 0) {
    return null;
  }
  const [value] = values;
  return values.length === 1 &&
    value !== undefined &&
    value.length <= maxPassedLength &&
    passedPattern.test(value)
    ? value
    : undefined;
};

/**
 * The `prompt` a client passes on to the IdP: null when it sends none,
 * undefined when it sends anything but the account picker, once.
 */
const promptOf = (params: URLSearchParams): string | null | undefined => {
  const values = params.getAll("prompt");
  if (values.length === 0) {
    return null;
  }
  return values.length === 1 && values[0] === accountPickerPrompt
    ? accountPickerPrompt
    : undefined;
};

/** The provider id of `redirectUri` when it is client `label`'s own SSO callback. */
const providerOfRedirect = (
  stage: Stage,
  label: string,
  redirectUri: string
): string | undefined => {
  const prefix = brokerRedirectUri(
    `https://${label}.${clientDomain(stage)}`,
    ""
  );
  const provider = redirectUri.startsWith(prefix)
    ? redirectUri.slice(prefix.length)
    : "";
  return providerPattern.test(provider) ? provider : undefined;
};

/**
 * Starts a sign-in for client `client_id` through `upstream`: checks the
 * client is in the map and `redirect_uri` is its own callback, seals the
 * flow in a cookie, and sends the browser to the IdP with the broker's
 * own state, PKCE challenge and nonce, and the client's login hint and
 * account picker (`promptOf`) if it asked for them. A request it refuses
 * gets a plain page and goes nowhere: only a checked redirect URI is ever
 * sent to.
 */
const authorize = async (
  broker: SignInBroker,
  url: URL,
  upstream: BrokerUpstream
): Promise<Response> => {
  const params = url.searchParams;
  const label = newClientIdSchema.safeParse(oneOf(params, "client_id")).data;
  const redirectUri = oneOf(params, "redirect_uri");
  if (label === undefined || redirectUri === undefined) {
    log.info("router.broker_refused", { reason: "malformed" });
    return relayPage(url, "invalid");
  }
  const host = `${label}.${clientDomain(broker.stage)}`;
  let routerSecrets: readonly string[] | null;
  try {
    routerSecrets = await broker.routerSecretsOf(label);
  } catch {
    log.error("router.route_failed", { host });
    return relayPage(url, "unavailable");
  }
  if (routerSecrets === null) {
    log.info("router.broker_refused", { host, reason: "unknown_client" });
    return relayPage(url, "unknownClient");
  }
  const state = passedOf(params, "state");
  const loginHint = passedOf(params, "login_hint");
  const prompt = promptOf(params);
  const challenge = oneOf(params, "code_challenge");
  if (
    providerOfRedirect(broker.stage, label, redirectUri) === undefined ||
    oneOf(params, "response_type") !== "code" ||
    !(oneOf(params, "scope") ?? "").split(" ").includes("openid") ||
    oneOf(params, "code_challenge_method") !== "S256" ||
    challenge === undefined ||
    !challengePattern.test(challenge) ||
    typeof state !== "string" ||
    loginHint === undefined ||
    prompt === undefined ||
    // OpenID Connect has a nonce a client sends come back in its ID
    // token; the deployments' client sends none, so one is refused rather
    // than dropped.
    params.has("nonce")
  ) {
    log.info("router.broker_refused", { host, reason: "bad_request" });
    return relayPage(url, "invalid");
  }
  const now = Date.now();
  let keys: KeySet;
  try {
    keys = await keySetOf(broker);
  } catch {
    log.error("router.broker_unconfigured", { host });
    return relayPage(url, "unavailable");
  }
  const upstreamState = oauth.generateRandomState();
  const verifier = oauth.generateRandomCodeVerifier();
  const upstreamNonce = oauth.generateRandomNonce();
  const flow: Flow = {
    client: label,
    redirectUri,
    state,
    challenge,
    upstream,
    upstreamState,
    verifier,
    upstreamNonce,
  };
  const sealed = await seal(keys, "flow", flow, now, flowLifetimeS);
  const target = new URL(endpointsOf(upstream).authorizationEndpoint);
  for (const [name, value] of Object.entries({
    client_id: appOf(broker, upstream).clientId,
    redirect_uri: brokerCallbackUri(oauthRelayOrigin(broker.stage)),
    response_type: "code",
    scope: "openid email profile",
    state: upstreamState,
    nonce: upstreamNonce,
    code_challenge: await oauth.calculatePKCECodeChallenge(verifier),
    code_challenge_method: "S256",
    ...(loginHint === null ? {} : { login_hint: loginHint }),
    ...(prompt === null ? {} : { prompt }),
  })) {
    target.searchParams.set(name, value);
  }
  const headers = relayHeaders(url);
  headers.set("location", target.href);
  headers.append("set-cookie", flowCookie(sealed, flowLifetimeS));
  return new Response(null, { status: 302, headers });
};

/** The claims of `claims` from `upstream` a deployment gets (`passedClaims`). */
const passedClaimsOf = (
  upstream: BrokerUpstream,
  claims: oauth.IDToken
): Record<string, unknown> =>
  Object.fromEntries(
    passedClaims[upstream.kind].flatMap((name) => {
      const value: unknown = claims[name];
      return typeof value === "string" ||
        typeof value === "boolean" ||
        typeof value === "number"
        ? [[name, value]]
        : [];
    })
  );

/**
 * The IdP's return: opens the flow the browser's cookie seals for the
 * returned state, redeems the IdP's code with the flow's verifier, nonce
 * and Grasp's app's secret, and sends the browser on to the client's
 * callback with a code of the broker's own, or with the IdP's refusal or
 * `server_error`, and the client's own state. Without the flow's cookie,
 * the IdP's code goes nowhere.
 */
const returnFromIdp = async (
  broker: SignInBroker,
  request: Request,
  url: URL
): Promise<Response> => {
  const upstreamState = url.searchParams.get("state") ?? "";
  const sealed = upstreamStatePattern.test(upstreamState)
    ? cookieOf(request, flowCookieName)
    : undefined;
  if (sealed === undefined) {
    log.info("router.broker_refused", { reason: "no_flow" });
    return relayPage(url, "invalid");
  }
  const now = Date.now();
  let keys: KeySet;
  try {
    keys = await keySetOf(broker);
  } catch {
    log.error("router.broker_unconfigured", {});
    return relayPage(url, "unavailable");
  }
  const flow = flowSchema.safeParse(
    await unseal(keys, "flow", sealed, now)
  ).data;
  const ended = flowCookie("", 0);
  // A flow that doesn't open (run out, or changed) is cleared. One that
  // opens but is another flow's, started since in another tab, stays for
  // its own return.
  if (flow === undefined) {
    log.info("router.broker_refused", { reason: "bad_flow" });
    const page = relayPage(url, "invalid");
    page.headers.append("set-cookie", ended);
    return page;
  }
  if (flow.upstreamState !== upstreamState) {
    log.info("router.broker_refused", { reason: "other_flow" });
    return relayPage(url, "invalid");
  }
  const host = `${flow.client}.${clientDomain(broker.stage)}`;
  const back = (params: Record<string, string>): Response => {
    const target = new URL(flow.redirectUri);
    for (const [name, value] of Object.entries(params)) {
      target.searchParams.set(name, value);
    }
    target.searchParams.set("state", flow.state);
    const headers = relayHeaders(url);
    headers.set("location", target.href);
    headers.append("set-cookie", ended);
    return new Response(null, { status: 302, headers });
  };
  const as = authorizationServerOf(flow.upstream);
  try {
    const app = appOf(broker, flow.upstream);
    const client: oauth.Client = { client_id: app.clientId };
    const returned = oauth.validateAuthResponse(
      as,
      client,
      url,
      flow.upstreamState
    );
    const response = await oauth.authorizationCodeGrantRequest(
      as,
      client,
      oauth.ClientSecretPost(await app.clientSecret()),
      returned,
      brokerCallbackUri(oauthRelayOrigin(broker.stage)),
      flow.verifier
    );
    const result = await oauth.processAuthorizationCodeResponse(
      as,
      client,
      response,
      { expectedNonce: flow.upstreamNonce, requireIdToken: true }
    );
    // The ID token came straight from the IdP's token endpoint over TLS,
    // which OpenID Connect lets stand for its signature; checked against
    // the IdP's keys all the same.
    await oauth.validateApplicationLevelSignature(as, response);
    const claims = oauth.getValidatedIdTokenClaims(result);
    if (claims === undefined) {
      throw new Error("No ID token");
    }
    // The issuer already names the tenant; its own claim must agree.
    if (
      flow.upstream.kind === "microsoft" &&
      claims.tid !== flow.upstream.tenantId
    ) {
      throw new Error("Another tenant's ID token");
    }
    const code = await seal(
      keys,
      "code",
      {
        client: flow.client,
        redirectUri: flow.redirectUri,
        challenge: flow.challenge,
        issuer: brokerIssuer(oauthRelayOrigin(broker.stage), flow.upstream),
        claims: passedClaimsOf(flow.upstream, claims),
      },
      now,
      codeLifetimeS
    );
    log.info("router.broker_signed_in", { host });
    return back({ code });
  } catch (error) {
    if (error instanceof oauth.AuthorizationResponseError) {
      log.info("router.broker_refused_by_idp", { host });
      return back({
        error: errorCodePattern.test(error.error)
          ? error.error
          : "server_error",
      });
    }
    // The error's kind and code only: never a message that could carry a
    // token or a claim.
    log.warn("router.broker_exchange_failed", {
      host,
      errorName: error instanceof Error ? error.name : typeof error,
      ...(error instanceof oauth.OperationProcessingError ||
      error instanceof oauth.ResponseBodyError
        ? { code: error.code }
        : {}),
    });
    return back({ error: "server_error" });
  }
};

/** A token endpoint's JSON answer: never stored. */
const tokenAnswer = (body: object, status = 200): Response =>
  Response.json(body, {
    status,
    headers: { "cache-control": "no-store", pragma: "no-cache" },
  });

const tokenError = (error: string, status = 400): Response =>
  tokenAnswer({ error }, status);

/** Whether `given` is `expected`, in constant time. */
const encoder = new TextEncoder();

const sameSecret = async (
  expected: string,
  given: string
): Promise<boolean> => {
  const [a, b] = await Promise.all(
    [expected, given].map(
      async (value) =>
        await crypto.subtle.digest("SHA-256", encoder.encode(value))
    )
  );
  return (
    a !== undefined && b !== undefined && crypto.subtle.timingSafeEqual(a, b)
  );
};

/** Whether `verifier` is the one `challenge` was made from (S256). */
const pkceMatches = async (
  verifier: string | undefined,
  challenge: string
): Promise<boolean> =>
  verifier !== undefined &&
  verifierPattern.test(verifier) &&
  (await oauth.calculatePKCECodeChallenge(verifier)) === challenge;

/**
 * Redeems the broker's code for an ID token, for the client it was
 * issued to alone (`client_secret_post`), with the redirect URI and PKCE
 * verifier its flow started with: anyone else with the code lacks one or
 * the other. Not limited per address: every
 * deployment's calls come from Cloudflare's own addresses, so a limit
 * there would hold all of them back at once; a client secret is 256
 * bits, and an unknown client costs one cached map read.
 */
const token = async (
  broker: SignInBroker,
  request: Request
): Promise<Response> => {
  if (request.method !== "POST") {
    return tokenError("invalid_request", 405);
  }
  const stream: ReadableStream<Uint8Array> | null = request.body;
  const body =
    stream !== null &&
    (request.headers.get("content-type") ?? "")
      .toLowerCase()
      .startsWith("application/x-www-form-urlencoded")
      ? await readAtMost(stream, maxTokenRequestBytes).catch(() => null)
      : null;
  if (body === null || body === undefined) {
    return tokenError("invalid_request");
  }
  const form = new URLSearchParams(new TextDecoder().decode(body));
  const label = newClientIdSchema.safeParse(oneOf(form, "client_id")).data;
  const given = oneOf(form, "client_secret");
  if (label === undefined || given === undefined) {
    return tokenError("invalid_client", 401);
  }
  const host = `${label}.${clientDomain(broker.stage)}`;
  let routerSecrets: readonly string[] | null;
  try {
    routerSecrets = await broker.routerSecretsOf(label);
  } catch {
    log.error("router.route_failed", { host });
    return tokenError("temporarily_unavailable", 503);
  }
  // Compared with each, so the time taken doesn't tell which matched.
  const matches = await Promise.all(
    (routerSecrets ?? []).map(
      async (secret) =>
        await sameSecret(await brokerClientSecret(secret), given)
    )
  );
  if (!matches.includes(true)) {
    log.warn("router.broker_refused", { host, reason: "bad_client" });
    return tokenError("invalid_client", 401);
  }
  if (oneOf(form, "grant_type") !== "authorization_code") {
    return tokenError("unsupported_grant_type");
  }
  let keys: KeySet;
  try {
    keys = await keySetOf(broker);
  } catch {
    log.error("router.broker_unconfigured", { host });
    return tokenError("temporarily_unavailable", 503);
  }
  const now = Date.now();
  const sealed = oneOf(form, "code");
  const code =
    sealed === undefined
      ? undefined
      : codeSchema.safeParse(await unseal(keys, "code", sealed, now)).data;
  if (
    code === undefined ||
    code.client !== label ||
    code.redirectUri !== oneOf(form, "redirect_uri") ||
    !(await pkceMatches(oneOf(form, "code_verifier"), code.challenge))
  ) {
    log.warn("router.broker_refused", { host, reason: "bad_grant" });
    return tokenError("invalid_grant");
  }
  const [signer] = keys.keys;
  const idToken = await new SignJWT(code.claims)
    .setProtectedHeader({ alg: "ES256", kid: signer.kid, typ: "JWT" })
    .setIssuer(code.issuer)
    .setAudience(label)
    .setIssuedAt(seconds(now))
    .setExpirationTime(seconds(now) + idTokenLifetimeS)
    .sign(keys.signer);
  log.info("router.broker_token_issued", { host });
  return tokenAnswer({
    // Nothing takes it: the broker has no API. OAuth's token answer has one.
    access_token: oauth.generateRandomState(),
    token_type: "Bearer",
    expires_in: idTokenLifetimeS,
    id_token: idToken,
  });
};

/** The public halves of every key the broker signs with. */
const jwks = async (
  broker: SignInBroker,
  request: Request
): Promise<Response> => {
  if (request.method !== "GET") {
    return tokenError("invalid_request", 405);
  }
  let keys: KeySet;
  try {
    keys = await keySetOf(broker);
  } catch {
    log.error("router.broker_unconfigured", {});
    return tokenError("temporarily_unavailable", 503);
  }
  return Response.json(
    { keys: keys.keys.map(({ publicJwk }) => publicJwk) },
    { headers: { "cache-control": "public, max-age=300" } }
  );
};

/** Answers a request for broker endpoint `endpoint` (`brokerEndpointOf`). */
export const answerBroker = async (
  broker: SignInBroker,
  request: Request,
  url: URL,
  endpoint: BrokerEndpoint
): Promise<Response> => {
  switch (endpoint.kind) {
    case "authorize": {
      return await authorize(broker, url, endpoint.upstream);
    }
    case "callback": {
      return await returnFromIdp(broker, request, url);
    }
    case "token": {
      return await token(broker, request);
    }
    case "jwks": {
      return await jwks(broker, request);
    }
    default: {
      throw new Error("Unknown broker endpoint");
    }
  }
};
