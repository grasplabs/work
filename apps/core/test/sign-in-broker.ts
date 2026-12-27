/**
 * The router's sign-in broker (apps/router/src/sign-in-broker.ts), its own
 * code, standing on the production relay host for the workerd tests of a
 * Grasp-hosted core: core's outbound calls to the relay host reach it,
 * and its calls to Google and Entra reach the stand-in IdP (fake-idp.ts),
 * which knows Grasp's apps by the tests' ids and secrets. A test plays the
 * browser between them with `throughBroker`, and decides which router
 * secrets each organization may sign in with, as the router's map would
 * give them, and whether the map can be read at all.
 */
import { authRelayHost, clientDomain } from "@grasp-os/shared/names";
import { oauthRelayOrigin } from "@grasp-os/shared/oauth-relay";
import type { RelaySigningKeySet } from "@grasp-os/shared/sign-in-broker";
import { afterEach, beforeEach, vi } from "vite-plus/test";

import { rotate } from "../../../scripts/deploy/relay-signing-key-lib.ts";
import {
  answerBroker,
  brokerEndpointOf,
} from "../../router/src/sign-in-broker.ts";
import type { SignInBroker } from "../../router/src/sign-in-broker.ts";
import type { Claims, Idp } from "./fake-idp.ts";
import { entraClient, googleClient, signInConfig } from "./sign-in-config.ts";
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
export const dnsResolver = "https://cloudflare-dns.com/dns-query";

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
 * in with, by label; a test changes it to move the map on, or sets
 * `map.down` for a map the broker can't read. `outbound` holds the URL of
 * every call core and the broker made in the test.
 */
export const mockBroker = (idp: Idp) => {
  const routerSecrets = new Map<string, readonly string[]>();
  const map = { down: false };
  const outbound: URL[] = [];
  /** Where the broker sent the browser at the IdP, each time. */
  const atIdp: URL[] = [];
  const broker: SignInBroker = {
    stage: "production",
    routerSecretsOf: async (label) => {
      if (map.down) {
        throw new Error("The router's map can't be read");
      }
      return await Promise.resolve(routerSecrets.get(label) ?? null);
    },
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
    map.down = false;
    outbound.length = 0;
    atIdp.length = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(fetch);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /**
   * The browser: from core's start at the broker (`authorizationUrl`), on
   * to the IdP, where `answeredAt` answers its request, back to the broker
   * with the flow's cookie, and on to the callback the broker sends it
   * to, which it returns.
   */
  const viaIdp = async (
    authorizationUrl: URL,
    answeredAt: (asked: URL) => URL
  ): Promise<URL> => {
    const started = await answer(
      new Request(authorizationUrl, { redirect: "manual" })
    );
    const asked = locationOf(started);
    atIdp.push(asked);
    const back = await answer(
      new Request(answeredAt(asked), {
        redirect: "manual",
        headers: { cookie: cookiesOf(started) },
      })
    );
    return locationOf(back);
  };

  return {
    routerSecrets,
    map,
    outbound,
    atIdp,
    /** Through the broker, signing in at the IdP as `claims` (`viaIdp`). */
    throughBroker: async (authorizationUrl: URL, claims: Claims) =>
      await viaIdp(authorizationUrl, (asked) => idp.authorize(asked, claims)),
    /**
     * Through the broker, the IdP refusing with `error`, in its own words
     * too (`error_description`), as Entra and Google do (`viaIdp`).
     */
    refusedAtIdp: async (authorizationUrl: URL, error: string) =>
      await viaIdp(authorizationUrl, (asked) => {
        const back = new URL(asked.searchParams.get("redirect_uri") ?? "");
        back.searchParams.set("error", error);
        back.searchParams.set(
          "error_description",
          "AADSTS65004: User declined to consent to access the app."
        );
        back.searchParams.set("state", asked.searchParams.get("state") ?? "");
        return back;
      }),
  };
};

/**
 * Core's env for the Grasp-hosted organization `label`, signing in through
 * the broker, as the deployer sets it up: its `SIGN_IN` names no client id
 * of Grasp's Entra and Google apps, and it holds neither's secret.
 */
export const hostedEnv = (label: string, changes: Partial<Env> = {}): Env => ({
  ...withSignIn({
    origin: hostedOrigin(label),
    callbackOrigin: relayOrigin,
    entra: { tenantId: signInConfig.entra.tenantId },
    google: { hostedDomain: signInConfig.google.hostedDomain },
    staff: { hostedDomain: signInConfig.staff.hostedDomain },
  }),
  ENTRA_CLIENT_SECRET: undefined,
  GOOGLE_CLIENT_SECRET: undefined,
  ...changes,
});
