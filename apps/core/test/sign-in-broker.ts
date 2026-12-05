/**
 * The router's sign-in broker (apps/router/src/sign-in-broker.ts), its own
 * code, standing on the production relay host for the workerd tests of a
 * Grasp-hosted core: core's outbound calls to the relay host reach it,
 * and its calls to Google and Entra reach the stand-in IdP (fake-idp.ts),
 * which knows Grasp's apps by the tests' ids and secrets. A test plays the
 * browser between them with `throughBroker`, and decides which router
 * secrets each organization may sign in with, as the router's map would
 * give them.
 */
import { authRelayHost, clientDomain } from "@grasp-os/shared/names";
import { oauthRelayOrigin } from "@grasp-os/shared/oauth-relay";
import type { RelaySigningKeySet } from "@grasp-os/shared/sign-in-broker";
import { afterEach, beforeEach, vi } from "vite-plus/test";

import { rotate } from "../../../scripts/relay-signing-key-lib.ts";
import {
  answerBroker,
  brokerEndpointOf,
} from "../../router/src/sign-in-broker.ts";
import type { SignInBroker } from "../../router/src/sign-in-broker.ts";
import type { Claims, Idp } from "./fake-idp.ts";
import { entraClient, googleClient } from "./sign-in-config.ts";
import { withSignIn } from "./sign-in.ts";

/** The production relay host, where the broker answers. */
export const relayOrigin = oauthRelayOrigin("production");

/** A Grasp-hosted organization's own address, by its hostname label. */
export const hostedOrigin = (label: string): string =>
  `https://${label}.${clientDomain("production")}`;

/**
 * The broker's signing keys: made once, as the router's outlive any one
 * sign-in, and core keeps the keys it fetched for ten minutes.
 */
const signingKeys: RelaySigningKeySet = await rotate("new");

/** Cloudflare's DNS resolver, which workerd's `node:dns` asks over HTTPS. */
const dnsResolver = "https://cloudflare-dns.com/dns-query";

/** A public address, as the relay host resolves to one. */
const relayAddress = "104.18.0.1";

const locationOf = (response: Response): URL => {
  const location = response.headers.get("location");
  if (location === null) {
    throw new Error(`The broker sent the browser nowhere: ${response.status}`);
  }
  return new URL(location);
};

/** The cookies a response sets and keeps, as a `Cookie` header. */
const cookiesOf = (response: Response): string =>
  response.headers
    .getSetCookie()
    .filter((cookie) => !cookie.includes("Max-Age=0"))
    .map((cookie) => cookie.split(";")[0] ?? "")
    .join("; ");

/**
 * The broker, answering core's and the browser's calls to the relay host,
 * for each test in the file that calls this, with `idp` answering the
 * calls it makes to Google and Entra. `routerSecrets` is the router's map
 * as the broker reads it: the router secrets each organization may sign
 * in with, by label; a test changes it to move the map on. `outbound`
 * holds the URL of every call core and the broker made in the test.
 */
export const mockBroker = (idp: Idp) => {
  const routerSecrets = new Map<string, readonly string[]>();
  const outbound: URL[] = [];
  const broker: SignInBroker = {
    stage: "production",
    routerSecretsOf: async (label) =>
      await Promise.resolve(routerSecrets.get(label) ?? null),
    google: {
      clientId: googleClient.id,
      clientSecret: async () => await Promise.resolve(googleClient.secret),
    },
    entra: {
      clientId: entraClient.id,
      clientSecret: async () => await Promise.resolve(entraClient.secret),
    },
    signingKeys: async () => await Promise.resolve(JSON.stringify(signingKeys)),
  };

  /** The broker's answer to `request`; not found for any other path. */
  const answer = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const endpoint = brokerEndpointOf(url);
    return endpoint === undefined
      ? new Response(null, { status: 404 })
      : await answerBroker(broker, request, url, endpoint);
  };

  const fetch = async (
    input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    outbound.push(url);
    if (url.origin === relayOrigin) {
      return await answer(request);
    }
    if (
      `${url.origin}${url.pathname}` === dnsResolver &&
      url.searchParams.get("name") === authRelayHost("production")
    ) {
      const name = authRelayHost("production");
      return Response.json({
        Status: 0,
        Answer:
          url.searchParams.get("type") === "A"
            ? [{ name, type: 1, TTL: 60, data: relayAddress }]
            : [],
      });
    }
    return await idp.fetch(request);
  };

  beforeEach(() => {
    routerSecrets.clear();
    outbound.length = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(fetch);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  return {
    routerSecrets,
    outbound,
    /**
     * The browser: from core's start at the broker (`authorizationUrl`),
     * on to the IdP to sign in as `claims`, back to the broker with the
     * flow's cookie, and on to the callback the broker sends it to, which
     * it returns.
     */
    throughBroker: async (
      authorizationUrl: URL,
      claims: Claims
    ): Promise<URL> => {
      const started = await answer(
        new Request(authorizationUrl, { redirect: "manual" })
      );
      const returned = idp.authorize(locationOf(started), claims);
      const back = await answer(
        new Request(returned, {
          redirect: "manual",
          headers: { cookie: cookiesOf(started) },
        })
      );
      return locationOf(back);
    },
  };
};

/** Core's env for the Grasp-hosted organization `label`, signing in through the broker. */
export const hostedEnv = (label: string, changes: Partial<Env> = {}): Env => ({
  ...withSignIn({ origin: hostedOrigin(label), callbackOrigin: relayOrigin }),
  ...changes,
});
