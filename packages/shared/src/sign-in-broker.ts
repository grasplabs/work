import { toBase64Url } from "./encoding.ts";

// The sign-in broker: on each stage's relay host (@grasp-os/shared/names,
// `authRelayHost`), the router is the only client of Grasp's Google and
// Entra apps, and an OpenID provider to every Grasp-hosted deployment.
//
// Every deployment of a stage used to sign in with the same Google and
// Entra client, and exchange the code itself. A code is bound to the
// client, the redirect URI and the PKCE challenge, all three shared or
// chosen by whoever starts the flow, so one deployment could hand a code
// it caught to another, which redeemed it with its own verifier and
// signed the person in there. The broker makes each deployment a client
// of its own instead, as an identity broker does:
//
// - A deployment's client id is its hostname label, its redirect URI its
//   own SSO callback (`brokerRedirectUri`), and its client secret derived
//   from its router secret (`brokerClientSecret`), which the router
//   derives too: nothing is registered per client, and the map is the
//   list of clients.
// - The router runs the flow with Google or Entra itself, on a redirect
//   URI of its own (`brokerCallbackUri`): its own state, PKCE verifier and
//   nonce, its own code exchange with the IdP's secret, which only the
//   router holds. A deployment never sees an IdP's code.
// - It hands the deployment a code of its own, bound to that client, its
//   redirect URI and its PKCE challenge, which only that client redeems,
//   for an ID token the router signs with that client as its audience.
//
// The issuer names the IdP, and for Entra the tenant, so a deployment's
// unchanged OpenID client (Better Auth's SSO plugin) checks both by the
// token's `iss`.

/** The path every broker endpoint is under, on the relay host. */
export const brokerPath = "/oidc";

/** The IdP a sign-in goes through the broker to. */
export type BrokerUpstream =
  | { kind: "google" }
  | { kind: "microsoft"; tenantId: string };

/** A sign-in provider's id, as core's callback path names it. */
export const providerPattern = /^[a-z][a-z-]{0,31}$/u;

/** Core's sign-in callback for `provider` (Better Auth's, under core's `/api/auth`). */
export const signInCallbackPath = (provider: string): string =>
  `/api/auth/sso/callback/${provider}`;

/** The redirect URI the deployment at `origin` signs in with through `provider`. */
export const brokerRedirectUri = (origin: string, provider: string): string =>
  `${origin}${signInCallbackPath(provider)}`;

/** The broker's issuer for `upstream`, at the relay origin `relayOrigin`. */
export const brokerIssuer = (
  relayOrigin: string,
  upstream: BrokerUpstream
): string =>
  upstream.kind === "google"
    ? `${relayOrigin}${brokerPath}/google`
    : `${relayOrigin}${brokerPath}/microsoft/${upstream.tenantId}`;

/**
 * Where the IdPs send a browser back to the broker, registered with
 * Grasp's Google and Entra apps for each stage's relay host. It is the
 * broker's alone: every code an IdP issues for it is redeemed only by
 * the broker, in the browser whose flow it is. A code caught anywhere
 * else (the relay's own paths forward theirs on to deployments) was
 * issued for another redirect URI, and the IdP refuses it here.
 */
export const brokerCallbackPath = `${brokerPath}/callback`;

/** The broker's redirect URI at the IdPs, at the relay origin `relayOrigin`. */
export const brokerCallbackUri = (relayOrigin: string): string =>
  `${relayOrigin}${brokerCallbackPath}`;

/** Where a sign-in through `issuer` starts. */
export const brokerAuthorizationEndpoint = (issuer: string): string =>
  `${issuer}/authorize`;

/** Where a deployment redeems the broker's code, for every issuer. */
export const brokerTokenEndpoint = (relayOrigin: string): string =>
  `${relayOrigin}${brokerPath}/token`;

/** The keys the broker signs ID tokens with, for every issuer. */
export const brokerJwksEndpoint = (relayOrigin: string): string =>
  `${relayOrigin}${brokerPath}/jwks`;

/** What the client secret is derived for, from a deployment's router secret. */
const clientSecretPurpose = "grasp-os sign-in broker client secret";

const encoder = new TextEncoder();

/**
 * The broker's client secret of the deployment whose router secret is
 * `routerSecret`: 32 bytes of HKDF-SHA256 (no salt, its own purpose as
 * info), as base64url. The deployment derives it from its
 * `ROUTER_SECRET`, the router from the secret it derives for the
 * deployment's map entry, so it rotates with the router secret's
 * generation.
 */
export const brokerClientSecret = async (
  routerSecret: string
): Promise<string> => {
  const material = await crypto.subtle.importKey(
    "raw",
    encoder.encode(routerSecret),
    "HKDF",
    false,
    ["deriveBits"]
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new Uint8Array(),
      info: encoder.encode(clientSecretPurpose),
    },
    material,
    256
  );
  return toBase64Url(new Uint8Array(bits));
};
