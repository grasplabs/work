/**
 * A stand-in for Microsoft Entra ID and Google: the outside systems sign-in
 * talks to. It answers their token and key endpoints, and DNS for their
 * names: at their real URLs in
 * the workerd tests (idp.ts), and at a local address for local
 * development and the end-to-end tests (idp-worker.ts). A test plays the
 * person at the IdP with `authorize`, choosing the ID token's claims,
 * including ones a real IdP would never issue for this client (other
 * tenants, spoofed emails). No test runner imports here: it also runs as a
 * Worker of its own.
 */
import {
  googleEndpoints,
  microsoftOrigin,
} from "@grasp-os/shared/identity-providers";
import { calculateJwkThumbprint } from "jose";

import { entraClient, googleClient } from "./sign-in-config.ts";

export type Claims = Record<string, unknown>;

interface Grant {
  claims: Claims;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  issuer: string;
  /** The authorization request's `nonce`, which the ID token carries back. */
  nonce: string | null;
}

const encoder = new TextEncoder();

const base64url = (data: ArrayBuffer | string): string => {
  const bytes =
    typeof data === "string" ? encoder.encode(data) : new Uint8Array(data);
  return btoa(String.fromCodePoint(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
};

/** A key the IdP signs ID tokens with, and its public half as it publishes it. */
interface SigningKey {
  id: string;
  privateKey: CryptoKey;
  publicJwk: JsonWebKey;
}

/**
 * A new key pair, with an ID of its own, its thumbprint (RFC 7638), as a
 * real IdP gives each key. Core keeps the keys it fetched (10 minutes) and
 * fetches them again only for an ID it doesn't know, and then only once
 * 30 s have passed since it last did, refusing the token until then. So a
 * restarted or rotated IdP's new key needs a new ID.
 */
const newSigningKey = async (): Promise<SigningKey> => {
  const generated = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"]
  );
  if (!("privateKey" in generated)) {
    throw new Error("Expected a key pair");
  }
  const publicJwk = await crypto.subtle.exportKey("jwk", generated.publicKey);
  if (publicJwk instanceof ArrayBuffer) {
    throw new TypeError("Expected a JSON Web Key");
  }
  const id = await calculateJwkThumbprint({
    kty: "RSA",
    n: publicJwk.n,
    e: publicJwk.e,
  });
  return { id, privateKey: generated.privateKey, publicJwk };
};

/**
 * The key every IdP signs with until a test rotates its own: made once, as
 * a real IdP's key outlives any one sign-in.
 */
const firstKey = await newSigningKey();

const signIdToken = async (
  key: SigningKey,
  claims: Claims
): Promise<string> => {
  const header = base64url(
    JSON.stringify({ alg: "RS256", typ: "JWT", kid: key.id })
  );
  const payload = base64url(JSON.stringify(claims));
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key.privateKey,
    encoder.encode(`${header}.${payload}`)
  );
  return `${header}.${payload}.${base64url(signature)}`;
};

/** The OAuth apps the IdPs know, by client id: their secrets. */
const testApps: ReadonlyMap<string, string> = new Map([
  [entraClient.id, entraClient.secret],
  [googleClient.id, googleClient.secret],
]);

/** Entra's endpoints under its origin, by tenant. */
const entraPath =
  /^\/(?<tenant>[^/]+)\/(?<endpoint>oauth2\/v2\.0\/(?:authorize|token)|discovery\/v2\.0\/keys)$/u;

/** Cloudflare's DNS resolver, which workerd's `node:dns` asks over HTTPS. */
const dnsResolver = "https://cloudflare-dns.com/dns-query";

/** A public address, as each of the IdPs' names resolves to one. */
const idpAddress = "20.190.160.1";

const oauthError = (error: string): Response =>
  Response.json({ error }, { status: 400 });

/**
 * An IdP with Entra and Google at their own URLs, unless it stands in for
 * both at the local address `localOrigin`: Entra under the tenant's path,
 * Google under `/google`, as core's config.ts points a local stack there.
 * It knows the OAuth apps `apps` (client id to secret): the tests' own
 * unless told otherwise.
 */
export const createIdp = (
  localOrigin?: string,
  apps: ReadonlyMap<string, string> = testApps
) => {
  const grants = new Map<string, Grant>();
  /** The key it signs with, and the keys it publishes at its key endpoint. */
  let signing = firstKey;
  let published = [firstKey];
  const entraOrigin = localOrigin ?? microsoftOrigin;
  const google = googleEndpoints(localOrigin);

  /** The tenant and endpoint of an Entra URL at this IdP's origin. */
  const entraEndpoint = (url: URL) =>
    url.origin === entraOrigin
      ? entraPath.exec(url.pathname)?.groups
      : undefined;

  /** The issuer a real IdP puts in tokens it issues through this endpoint. */
  const issuerOf = (url: URL): string | undefined => {
    const tenant = entraEndpoint(url)?.tenant;
    if (tenant !== undefined) {
      return `${entraOrigin}/${tenant}/v2.0`;
    }
    const endpoint = `${url.origin}${url.pathname}`;
    return endpoint === google.tokenEndpoint ||
      endpoint === google.authorizationEndpoint
      ? google.issuer
      : undefined;
  };

  const isTokenEndpoint = (url: URL): boolean =>
    `${url.origin}${url.pathname}` === google.tokenEndpoint ||
    entraEndpoint(url)?.endpoint === "oauth2/v2.0/token";

  /** The names the IdPs' endpoints are at. */
  const hosts = new Set([
    new URL(entraOrigin).hostname,
    new URL(google.authorizationEndpoint).hostname,
    new URL(google.tokenEndpoint).hostname,
    new URL(google.jwksEndpoint).hostname,
  ]);

  /**
   * DNS's answer for one of the IdPs' names, as Cloudflare's resolver
   * gives it: sign-in's SSO plugin looks up each endpoint it fetches, to
   * refuse one that leads to a private address.
   */
  const dnsAnswer = (url: URL): Response | undefined => {
    const name = url.searchParams.get("name") ?? "";
    if (`${url.origin}${url.pathname}` !== dnsResolver || !hosts.has(name)) {
      return undefined;
    }
    return Response.json({
      Status: 0,
      Answer:
        url.searchParams.get("type") === "A"
          ? [{ name, type: 1, TTL: 60, data: idpAddress }]
          : [],
    });
  };

  const isKeysEndpoint = (url: URL): boolean =>
    `${url.origin}${url.pathname}` === google.jwksEndpoint ||
    entraEndpoint(url)?.endpoint === "discovery/v2.0/keys";

  const token = async (request: Request, issuer: string) => {
    const form = await request.formData();
    const field = (name: string): string => {
      const value = form.get(name);
      return typeof value === "string" ? value : "";
    };
    const code = field("code");
    const grant = grants.get(code);
    // Codes are single use, as at a real IdP.
    grants.delete(code);
    const challenge = base64url(
      await crypto.subtle.digest(
        "SHA-256",
        encoder.encode(field("code_verifier"))
      )
    );
    if (
      !grant ||
      grant.issuer !== issuer ||
      field("grant_type") !== "authorization_code" ||
      field("client_id") !== grant.clientId ||
      field("client_secret") !== apps.get(grant.clientId) ||
      field("redirect_uri") !== grant.redirectUri ||
      challenge !== grant.codeChallenge
    ) {
      return oauthError("invalid_grant");
    }
    const now = Math.floor(Date.now() / 1000);
    const idToken = await signIdToken(signing, {
      iss: issuer,
      aud: grant.clientId,
      iat: now,
      nbf: now,
      exp: now + 3600,
      ...(grant.nonce === null ? {} : { nonce: grant.nonce }),
      ...grant.claims,
    });
    return Response.json({
      access_token: "idp-access-token",
      token_type: "Bearer",
      expires_in: 3600,
      id_token: idToken,
    });
  };

  return {
    /**
     * The person signs in at the IdP, which redirects them back to core with
     * a code for an ID token with `claims` (on top of `iss`, `aud` and the
     * times, which `claims` can override). Returns that redirect.
     */
    authorize: (authorizationUrl: URL, claims: Claims): URL => {
      const { searchParams } = authorizationUrl;
      const issuer = issuerOf(authorizationUrl);
      const redirectUri = searchParams.get("redirect_uri");
      if (issuer === undefined || redirectUri === null) {
        throw new Error(
          `Not an authorization request: ${authorizationUrl.href}`
        );
      }
      const code = crypto.randomUUID();
      grants.set(code, {
        claims,
        issuer,
        redirectUri,
        clientId: searchParams.get("client_id") ?? "",
        codeChallenge: searchParams.get("code_challenge") ?? "",
        nonce: searchParams.get("nonce"),
      });
      const callback = new URL(redirectUri);
      callback.searchParams.set("code", code);
      callback.searchParams.set("state", searchParams.get("state") ?? "");
      return callback;
    },

    /**
     * Signs with a new key from now on, published beside the ones before
     * it, as a real IdP rotates: tokens it issued already stay valid.
     */
    rotateKey: async (): Promise<void> => {
      signing = await newSigningKey();
      published = [...published, signing];
    },

    /**
     * Stops publishing the key it signs with, and keeps signing with it: a
     * key the IdP withdrew, as after it leaked, in the hands of whoever
     * still signs with it.
     */
    withdrawKey: (): void => {
      published = published.filter((key) => key !== signing);
    },

    /** Answers core's calls to the IdPs; anything else is a test failure. */
    fetch: async (
      input: RequestInfo | URL,
      init?: RequestInit
    ): Promise<Response> => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      const resolved = dnsAnswer(url);
      if (resolved !== undefined) {
        return resolved;
      }
      if (isKeysEndpoint(url)) {
        return Response.json({
          keys: published.map((key) => ({
            kty: key.publicJwk.kty,
            n: key.publicJwk.n,
            e: key.publicJwk.e,
            kid: key.id,
            alg: "RS256",
            use: "sig",
          })),
        });
      }
      const issuer = issuerOf(url);
      if (
        issuer !== undefined &&
        isTokenEndpoint(url) &&
        request.method === "POST"
      ) {
        return await token(request, issuer);
      }
      throw new Error(`Unexpected outbound request to ${url.host}`);
    },
  };
};

export type Idp = ReturnType<typeof createIdp>;
