import {
  entraEndpoints,
  microsoftOrigin,
} from "@grasp-os/shared/identity-providers";
import { authRelayHost, clientDomain } from "@grasp-os/shared/names";
import { deriveRouterSecret } from "@grasp-os/shared/router";
import {
  brokerAuthorizationEndpoint,
  brokerCallbackUri,
  brokerClientSecret,
  brokerIssuer,
  brokerJwksEndpoint,
  brokerRedirectUri,
  brokerTokenEndpoint,
} from "@grasp-os/shared/sign-in-broker";
import type {
  BrokerUpstream,
  RelaySigningKeySet,
} from "@grasp-os/shared/sign-in-broker";
import { env } from "cloudflare:workers";
import { createLocalJWKSet, decodeProtectedHeader, jwtVerify } from "jose";
import type { JSONWebKeySet } from "jose";
import {
  calculatePKCECodeChallenge,
  generateRandomCodeVerifier,
} from "oauth4webapi";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { z } from "zod";

import { rotate } from "../../../scripts/deploy/relay-signing-key-lib.ts";
import { createIdp } from "../../core/test/fake-idp.ts";
import type { Claims } from "../../core/test/fake-idp.ts";
import worker from "../src/index.ts";
import {
  mapHost,
  routerKeyAdmin,
  secretAdmin,
  testRouterKey,
} from "./fixtures.ts";

// The sign-in broker on the relay host (src/sign-in-broker.ts), against
// the stand-in for Google and Entra (apps/core/test/fake-idp.ts), which
// binds each code to its client, redirect URI and PKCE challenge as they
// do. How it could fail, and the tests that hold it:
// - The attack it exists for: a deployment that catches a code for
//   someone hands it to another deployment, which redeems it with its own
//   verifier, the challenge copied into the flow. A code redeems only for
//   the client it was issued to.
// - A flow sent to another deployment's callback: refused before anyone
//   reaches the IdP.
// - An IdP's code caught and replayed: redeemed only in the browser whose
//   cookie seals its flow; elsewhere it is never redeemed at all.
// - Forged or borrowed identities: a token from another Entra tenant, or
//   without the broker's nonce, signs nobody in; the ID token carries the
//   IdP's verified claims alone, for one audience, from an issuer that
//   names the IdP and tenant.
// - Stale or tampered codes and flows, wrong client secrets, old secret
//   generations: refused.
// - Rotating the signing key: what an older key sealed still redeems
//   while it is in the set, and not once it is dropped.
// - Floods: the browser's endpoints within the sign-in limit, the
//   deployments' own calls outside it.

const relay = `https://${authRelayHost("production")}`;
const originOf = (label: string): string =>
  `https://${label}.${clientDomain("production")}`;
const callbackOf = (label: string, provider = "google"): string =>
  brokerRedirectUri(originOf(label), provider);

const acmeTenant = "11111111-1111-4111-8111-111111111111";
const otherTenant = "33333333-3333-4333-8333-333333333333";
const google: BrokerUpstream = { kind: "google" };
const entra: BrokerUpstream = { kind: "microsoft", tenantId: acmeTenant };

/** Grasp's apps, as the router's config names them, with the stand-in's secrets. */
const apps = {
  google: { id: env.GOOGLE_CLIENT_ID, secret: "google-app-secret" },
  entra: { id: env.ENTRA_CLIENT_ID, secret: "entra-app-secret" },
};
const idp = createIdp(
  undefined,
  new Map([
    [apps.google.id, apps.google.secret],
    [apps.entra.id, apps.entra.secret],
  ])
);

const anyNumber: unknown = expect.any(Number);

/** Every call the router made outside, by URL. */
const outbound: string[] = [];

/** A limiter that lets everything through, so tests don't share a budget. */
const unlimited: RateLimit = {
  limit: async () => await Promise.resolve({ success: true }),
};

/** A request to the router, as a browser or a deployment sends it. */
const send = async (
  url: string,
  init: {
    method?: string;
    headers?: Record<string, string>;
    body?: URLSearchParams;
  } = {},
  overrides: Partial<Env> = {}
): Promise<Response> =>
  await worker.fetch(new Request(url, { redirect: "manual", ...init }), {
    ...env,
    AUTH_RATE_LIMIT: unlimited,
    ...overrides,
  });

/** The cookies a response sets and keeps, as a `Cookie` header. */
const cookiesOf = (response: Response): string =>
  response.headers
    .getSetCookie()
    .filter((cookie) => !cookie.includes("Max-Age=0"))
    .map((cookie) => cookie.split(";")[0] ?? "")
    .join("; ");

const locationOf = (response: Response): URL | null => {
  const location = response.headers.get("location");
  return location === null ? null : new URL(location);
};

/** A deployment's sign-in start, as its OpenID client (Better Auth's SSO plugin) makes it. */
const startAt = async (
  label: string,
  {
    upstream = google,
    provider = upstream.kind === "google" ? "google" : "microsoft",
    redirectUri = callbackOf(label, provider),
    challengeOf,
    extra = {},
  }: {
    upstream?: BrokerUpstream;
    provider?: string;
    redirectUri?: string;
    /** Another flow's PKCE challenge, copied in. */
    challengeOf?: string;
    extra?: Record<string, string>;
  } = {}
) => {
  const verifier = generateRandomCodeVerifier();
  const state = `${label}-own-state`;
  const challenge = challengeOf ?? (await calculatePKCECodeChallenge(verifier));
  const url = new URL(
    brokerAuthorizationEndpoint(brokerIssuer(relay, upstream))
  );
  for (const [name, value] of Object.entries({
    client_id: label,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "openid email profile",
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    ...extra,
  })) {
    url.searchParams.set(name, value);
  }
  return { url, verifier, state, challenge, redirectUri };
};

/**
 * The browser: starts at the broker, signs in at the IdP as `claims`, and
 * comes back to the broker with the cookies it has (its own by default).
 */
const throughIdp = async (
  start: URL,
  claims: Claims,
  cookie?: (own: string) => string
) => {
  const started = await send(start.href);
  const atIdp = locationOf(started);
  if (atIdp === null) {
    throw new Error(`The broker didn't start: ${started.status}`);
  }
  const own = cookiesOf(started);
  const returned = idp.authorize(atIdp, claims);
  const back = await send(returned.href, {
    headers: { cookie: cookie === undefined ? own : cookie(own) },
  });
  return { started, atIdp, own, returned, back, onward: locationOf(back) };
};

/** Deployment `label`'s client secret at the broker, at `generation` of its router secret. */
const clientSecretOf = async (label: string, generation = 1) =>
  await brokerClientSecret(
    await deriveRouterSecret(testRouterKey, label, generation)
  );

interface RedeemOptions {
  verifier: string;
  redirectUri?: string;
  secret?: string;
  grantType?: string;
}

/** A deployment redeeming a code, as its OpenID client does (`client_secret_post`). */
const redeem = async (
  label: string,
  code: string,
  {
    verifier,
    redirectUri = callbackOf(label),
    secret,
    grantType = "authorization_code",
  }: RedeemOptions
) =>
  await send(brokerTokenEndpoint(relay), {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: grantType,
      code,
      redirect_uri: redirectUri,
      code_verifier: verifier,
      client_id: label,
      client_secret: secret ?? (await clientSecretOf(label)),
    }),
  });

const tokenSchema = z.object({ id_token: z.string() });
const errorSchema = z.object({ error: z.string() });

/** What a token request answered: its status and OAuth error, if any. */
const refusalOf = async (response: Response) => ({
  status: response.status,
  error: errorSchema.safeParse(await response.json()).data?.error,
});

/** The broker's keys, as a deployment fetches them. */
const brokerKeys = async (): Promise<JSONWebKeySet> => {
  const response = await send(brokerJwksEndpoint(relay));
  // SAFETY: the broker's JWKS endpoint answers a JSON Web Key Set.
  return await response.json<JSONWebKeySet>();
};

/** An ID token's claims, checked as a deployment does: the broker's keys, its own audience, the issuer it asked. */
const verified = async (
  response: Response,
  label: string,
  upstream: BrokerUpstream
) => {
  const { id_token: idToken } = tokenSchema.parse(await response.json());
  const { payload } = await jwtVerify(
    idToken,
    createLocalJWKSet(await brokerKeys()),
    { issuer: brokerIssuer(relay, upstream), audience: label }
  );
  return { payload, kid: decodeProtectedHeader(idToken).kid };
};

/** Signs `claims` in for deployment `label` end to end, up to the code the broker sends it. */
const codeFor = async (
  label: string,
  claims: Claims,
  options: Parameters<typeof startAt>[1] = {}
) => {
  const start = await startAt(label, options);
  const { onward } = await throughIdp(start.url, claims);
  const code = onward?.searchParams.get("code");
  if (code === undefined || code === null) {
    throw new Error(`No code: ${onward?.href}`);
  }
  return { ...start, code };
};

const person = {
  sub: "google-subject-1",
  email: "ada@acme.test",
  email_verified: true,
  hd: "acme.test",
  name: "Ada",
};

/** The signing keys in the store: the set, and its id there. */
let signingKeys: { set: RelaySigningKeySet; id: string } | undefined;

/** Puts `set` in the store as `RELAY_SIGNING_KEY`, in place of the one there. */
const useSigningKeys = async (set: RelaySigningKeySet): Promise<void> => {
  const admin = await secretAdmin(env.RELAY_SIGNING_KEY);
  if (signingKeys !== undefined) {
    await admin.delete(signingKeys.id);
  }
  signingKeys = { set, id: await admin.create(JSON.stringify(set)) };
};

describe("the sign-in broker", () => {
  let firstKeys: RelaySigningKeySet;

  beforeAll(async () => {
    const [routerKey, googleSecret, entraSecret] = await Promise.all([
      routerKeyAdmin(),
      secretAdmin(env.GOOGLE_CLIENT_SECRET),
      secretAdmin(env.ENTRA_CLIENT_SECRET),
    ]);
    await routerKey.create(testRouterKey);
    await googleSecret.create(apps.google.secret);
    await entraSecret.create(apps.entra.secret);
    firstKeys = await rotate("new");
    await useSigningKeys(firstKeys);
    await Promise.all(
      ["acme", "globex"].map(async (label) => {
        await mapHost(`${label}.${clientDomain("production")}`, {
          clientId: label,
          script: `grasp-${label}-core`,
          generation: 1,
        });
      })
    );
  });

  beforeEach(() => {
    outbound.length = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      outbound.push(new Request(input, init).url);
      return await idp.fetch(input, init);
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    if (signingKeys?.set !== firstKeys) {
      await useSigningKeys(firstKeys);
    }
  });

  it("signs a person in through Google for the deployment that asked, with what Google verified and nothing of the flow it started", async () => {
    const start = await startAt("acme");
    const { started, atIdp, back, onward } = await throughIdp(start.url, {
      ...person,
      at_hash: "google-own",
    });
    const response = await redeem(
      "acme",
      onward?.searchParams.get("code") ?? "",
      {
        verifier: start.verifier,
      }
    );
    const { payload } = await verified(response, "acme", google);

    expect({
      atIdp: `${atIdp?.origin}${atIdp?.pathname}`,
      client: atIdp?.searchParams.get("client_id"),
      redirect: atIdp?.searchParams.get("redirect_uri"),
      // The broker's own flow at Google, never the deployment's.
      ownState: atIdp?.searchParams.get("state") === start.state,
      ownChallenge:
        atIdp?.searchParams.get("code_challenge") === start.challenge,
      nonce: atIdp?.searchParams.get("nonce") !== null,
      cookie: started.headers.getSetCookie()[0]?.split("; ").slice(1),
      cookieEnded: back.headers.getSetCookie()[0]?.includes("Max-Age=0"),
      onward: `${onward?.origin}${onward?.pathname}`,
      state: onward?.searchParams.get("state"),
    }).toStrictEqual({
      atIdp: "https://accounts.google.com/o/oauth2/v2/auth",
      client: apps.google.id,
      redirect: brokerCallbackUri(relay),
      ownState: false,
      ownChallenge: false,
      nonce: true,
      cookie: ["Max-Age=600", "Path=/", "Secure", "HttpOnly", "SameSite=Lax"],
      cookieEnded: true,
      onward: callbackOf("acme"),
      state: start.state,
    });
    expect(payload).toStrictEqual({
      ...person,
      iss: brokerIssuer(relay, google),
      aud: "acme",
      iat: anyNumber,
      exp: anyNumber,
    });
  });

  it("signs a person in through the deployment's own Entra tenant, naming the tenant in the issuer and passing on Entra's tenant and object ids, never Google's claims", async () => {
    const claims = {
      sub: "entra-subject-1",
      tid: acmeTenant,
      oid: "55555555-5555-4555-8555-555555555555",
      acct: 0,
      email: "ada@acme.test",
      name: "Ada",
    };
    const { code, verifier } = await codeFor(
      "acme",
      { ...claims, email_verified: true, hd: "acme.test" },
      { upstream: entra }
    );
    const response = await redeem("acme", code, {
      verifier,
      redirectUri: callbackOf("acme", "microsoft"),
    });

    const { payload } = await verified(response, "acme", entra);
    expect(payload).toStrictEqual({
      ...claims,
      iss: `${relay}/oidc/microsoft/${acmeTenant}`,
      aud: "acme",
      iat: anyNumber,
      exp: anyNumber,
    });
  });

  it("checks the IdP's signature with its published keys, fetched once for many sign-ins", async () => {
    const tenantId = "66666666-6666-4666-8666-666666666666";
    const upstream: BrokerUpstream = { kind: "microsoft", tenantId };
    const claims = { sub: "entra-subject-1", tid: tenantId };
    await codeFor("acme", claims, { upstream });
    await codeFor("acme", claims, { upstream });

    expect(
      outbound.filter(
        (url) => url === entraEndpoints(microsoftOrigin, tenantId).jwksEndpoint
      )
    ).toHaveLength(1);
  });

  it.each([
    ["Google", google],
    ["Entra", entra],
  ])(
    "asks %s for its account picker when the deployment asks for it, and for nothing when it doesn't",
    async (_case, upstream) => {
      const asks: Record<string, string>[] = [{}, { prompt: "select_account" }];
      const asked = await Promise.all(
        asks.map(async (extra) => {
          const { url } = await startAt("acme", { upstream, extra });
          return locationOf(await send(url.href))?.searchParams.getAll(
            "prompt"
          );
        })
      );

      expect(asked).toStrictEqual([[], ["select_account"]]);
    }
  );

  it("starts nothing for a client that sends a nonce, which its ID token couldn't bring back", async () => {
    const { url } = await startAt("acme", { extra: { nonce: "n0nce" } });
    const response = await send(url.href);

    expect([response.status, response.headers.get("location")]).toStrictEqual([
      400,
      null,
    ]);
  });

  it.each([
    [
      "another tenant than the one the deployment asked for",
      { iss: `${microsoftOrigin}/${otherTenant}/v2.0`, tid: otherTenant },
    ],
    ["the right issuer but another tenant's id", { tid: otherTenant }],
    ["another nonce than the broker's", { nonce: "someone-elses" }],
    ["another audience than Grasp's app", { aud: "another-app" }],
  ])("signs nobody in with an ID token from %s", async (_case, forged) => {
    const start = await startAt("acme", { upstream: entra });
    const { onward } = await throughIdp(start.url, {
      sub: "entra-subject-1",
      tid: acmeTenant,
      ...forged,
    });

    expect({
      error: onward?.searchParams.get("error"),
      code: onward?.searchParams.get("code"),
      state: onward?.searchParams.get("state"),
    }).toStrictEqual({
      error: "server_error",
      code: null,
      state: start.state,
    });
  });

  it("sends the IdP's refusal back to the deployment with its own state, and anything else as a server error", async () => {
    const start = await startAt("acme");
    const started = await send(start.url.href);
    const ownState = locationOf(started)?.searchParams.get("state") ?? "";
    const cookie = cookiesOf(started);
    const refused = await send(
      `${brokerCallbackUri(relay)}?error=access_denied&state=${ownState}`,
      { headers: { cookie } }
    );
    const again = await startAt("acme");
    const startedAgain = await send(again.url.href);
    const odd = await send(
      `${brokerCallbackUri(relay)}?error=Not%20a%20code&state=${locationOf(startedAgain)?.searchParams.get("state") ?? ""}`,
      { headers: { cookie: cookiesOf(startedAgain) } }
    );

    expect([
      locationOf(refused)?.search,
      locationOf(odd)?.search,
    ]).toStrictEqual([
      `?error=access_denied&state=${start.state}`,
      `?error=server_error&state=${again.state}`,
    ]);
  });

  it("never lets a deployment redeem a code another deployment's flow brought back, even with its own PKCE challenge copied into that flow", async () => {
    // The attacker starts a sign-in at acme in their own browser, and
    // keeps its verifier and state.
    const atAcme = await startAt("acme");
    // Globex, which the attacker controls, starts the victim's sign-in
    // with acme's challenge copied in: the code comes back to globex.
    const caught = await codeFor("globex", person, {
      challengeOf: atAcme.challenge,
    });
    // Acme's OpenID client redeems it with acme's own credentials and
    // verifier, as acme's callback would.
    const atAcmeRedeemed = await redeem("acme", caught.code, {
      verifier: atAcme.verifier,
    });
    // Or naming globex's callback, as the code's flow did.
    const withGlobexRedirect = await redeem("acme", caught.code, {
      verifier: atAcme.verifier,
      redirectUri: callbackOf("globex"),
    });
    // Globex itself gets a token, but only ever one for globex.
    const atGlobex = await redeem("globex", caught.code, {
      verifier: atAcme.verifier,
    });

    expect([
      await refusalOf(atAcmeRedeemed),
      await refusalOf(withGlobexRedirect),
    ]).toStrictEqual([
      { status: 400, error: "invalid_grant" },
      { status: 400, error: "invalid_grant" },
    ]);
    await expect(verified(atGlobex, "globex", google)).resolves.toMatchObject({
      payload: { aud: "globex" },
    });
  });

  it.each([
    ["another deployment's callback", callbackOf("globex")],
    [
      "another stage's host",
      brokerRedirectUri(`https://acme.${clientDomain("staging")}`, "google"),
    ],
    ["plain http", callbackOf("acme").replace("https:", "http:")],
    [
      "another port",
      Object.assign(new URL(callbackOf("acme")), { port: "8443" }).href,
    ],
    ["another path", `${originOf("acme")}/api/auth/elsewhere`],
    ["a query added", `${callbackOf("acme")}?next=${originOf("globex")}`],
    ["a fragment added", `${callbackOf("acme")}#x`],
    ["a provider id with a path in it", `${callbackOf("acme")}/../x`],
  ])(
    "sends no flow for acme to %s, nor to the IdP",
    async (_case, redirectUri) => {
      const start = await startAt("acme", { redirectUri });
      const response = await send(start.url.href);

      expect({
        status: response.status,
        location: response.headers.get("location"),
        cookies: response.headers.getSetCookie(),
      }).toStrictEqual({ status: 400, location: null, cookies: [] });
    }
  );

  it("redeems an IdP's code only in the browser whose cookie holds its flow, and never anywhere else", async () => {
    // The attacker starts a flow in their own browser and sends the
    // victim to the IdP with it: the victim's browser comes back without
    // the attacker's cookie, or with one of its own for another flow.
    const lure = await startAt("acme");
    const { url: otherUrl } = await startAt("acme");
    const other = await send(otherUrl.href);
    const withoutCookie = await throughIdp(lure.url, person, () => "");
    const withOtherCookie = await throughIdp(lure.url, person, () =>
      cookiesOf(other)
    );

    expect({
      statuses: [withoutCookie.back.status, withOtherCookie.back.status],
      onward: [withoutCookie.onward, withOtherCookie.onward],
      // Google's token endpoint was never asked.
      outbound: outbound.filter((url) => url.includes("oauth2.googleapis")),
    }).toStrictEqual({
      statuses: [400, 400],
      onward: [null, null],
      outbound: [],
    });
  });

  it("never redeems a code the IdP issued for another redirect URI, even one made with the flow's own challenge and nonce", async () => {
    // The attacker starts a flow at acme in their own browser, and sends
    // the victim to the IdP with its challenge and nonce but the relay's
    // own sign-in path, which forwards its codes on to a deployment: the
    // attacker's, which catches the victim's code there.
    const start = await startAt("acme");
    const started = await send(start.url.href);
    const atIdp = locationOf(started) ?? start.url;
    /** The code the IdP issues for `redirectUri`, brought back into the attacker's own flow. */
    const injected = async (redirectUri: string) => {
      const lure = new URL(atIdp);
      lure.searchParams.set("redirect_uri", redirectUri);
      const caught = idp.authorize(lure, person);
      const back = new URL(brokerCallbackUri(relay));
      back.searchParams.set("code", caught.searchParams.get("code") ?? "");
      back.searchParams.set("state", atIdp.searchParams.get("state") ?? "");
      const onward = locationOf(
        await send(back.href, { headers: { cookie: cookiesOf(started) } })
      );
      return {
        error: onward?.searchParams.get("error") ?? null,
        code: onward?.searchParams.has("code") ?? false,
      };
    };

    expect({
      // Only the redirect URI differs: the broker's own signs in.
      relays: await injected(`${relay}/callback/connections`),
      brokers: await injected(brokerCallbackUri(relay)),
    }).toStrictEqual({
      relays: { error: "server_error", code: false },
      brokers: { error: null, code: true },
    });
  });

  it.each([
    [
      "a client secret of another deployment",
      async () => ({ secret: await clientSecretOf("globex") }),
      { status: 401, error: "invalid_client" },
    ],
    [
      "an old generation's client secret",
      async () => ({ secret: await clientSecretOf("acme", 0) }),
      { status: 401, error: "invalid_client" },
    ],
    [
      "another PKCE verifier",
      async () => await Promise.resolve({ verifier: "v".repeat(43) }),
      { status: 400, error: "invalid_grant" },
    ],
    [
      "no PKCE verifier",
      async () => await Promise.resolve({ verifier: "" }),
      { status: 400, error: "invalid_grant" },
    ],
    [
      "another redirect URI",
      async () =>
        await Promise.resolve({ redirectUri: callbackOf("acme", "microsoft") }),
      { status: 400, error: "invalid_grant" },
    ],
    [
      "another grant",
      async () => await Promise.resolve({ grantType: "refresh_token" }),
      { status: 400, error: "unsupported_grant_type" },
    ],
  ])(
    "refuses to redeem a code with %s",
    async (_case, changes: () => Promise<Partial<RedeemOptions>>, refused) => {
      const { code, verifier } = await codeFor("acme", person);
      const response = await redeem("acme", code, {
        verifier,
        ...(await changes()),
      });

      await expect(refusalOf(response)).resolves.toStrictEqual(refused);
    }
  );

  it("redeems a code with the next generation's client secret, which a rotated core holds before the map takes it, and with none further on", async () => {
    // The map is at generation 1: the deployer gives core generation 2
    // before it raises the map, and this router reads the map late.
    const next = await codeFor("acme", person);
    const nextResponse = await redeem("acme", next.code, {
      verifier: next.verifier,
      secret: await clientSecretOf("acme", 2),
    });
    const further = await codeFor("acme", person);
    const furtherResponse = await redeem("acme", further.code, {
      verifier: further.verifier,
      secret: await clientSecretOf("acme", 3),
    });

    const { payload } = await verified(nextResponse, "acme", google);

    expect({
      next: payload.email,
      further: await refusalOf(furtherResponse),
    }).toStrictEqual({
      next: person.email,
      further: { status: 401, error: "invalid_client" },
    });
  });

  it("refuses a code past its minute, a code changed, a flow's cookie sent as a code, and a client the map doesn't have", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { code, verifier } = await codeFor("acme", person);
    const { url: otherUrl } = await startAt("acme");
    const flowCookie = cookiesOf(await send(otherUrl.href))
      .split("=")
      .slice(1)
      .join("=");
    const changed = `${code.slice(0, -2)}${code.endsWith("A") ? "BB" : "AA"}`;
    const asFlow = await redeem("acme", flowCookie, { verifier });
    const tampered = await redeem("acme", changed, { verifier });
    const unknown = await redeem("initech", code, {
      verifier,
      secret: await clientSecretOf("initech"),
    });
    vi.setSystemTime(Date.now() + 61_000);
    const late = await redeem("acme", code, { verifier });

    expect([
      await refusalOf(asFlow),
      await refusalOf(tampered),
      await refusalOf(unknown),
      await refusalOf(late),
    ]).toStrictEqual([
      { status: 400, error: "invalid_grant" },
      { status: 400, error: "invalid_grant" },
      { status: 401, error: "invalid_client" },
      { status: 400, error: "invalid_grant" },
    ]);
  });

  it("sends a browser back from the IdP past the flow's ten minutes nowhere, without asking the IdP", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const start = await startAt("acme");
    const started = await send(start.url.href);
    const returned = idp.authorize(locationOf(started) ?? start.url, person);
    vi.setSystemTime(Date.now() + 601_000);
    const back = await send(returned.href, {
      headers: { cookie: cookiesOf(started) },
    });

    expect({
      status: back.status,
      location: back.headers.get("location"),
      outbound: outbound.filter((url) => url.includes("oauth2.googleapis")),
    }).toStrictEqual({ status: 400, location: null, outbound: [] });
  });

  it.each([
    [
      "no state",
      (params: URLSearchParams) => {
        params.delete("state");
      },
    ],
    [
      "an implicit flow",
      (params: URLSearchParams) => {
        params.set("response_type", "id_token");
      },
    ],
    [
      "no openid scope",
      (params: URLSearchParams) => {
        params.set("scope", "email");
      },
    ],
    [
      "a plain PKCE challenge",
      (params: URLSearchParams) => {
        params.set("code_challenge_method", "plain");
      },
    ],
    [
      "no PKCE challenge",
      (params: URLSearchParams) => {
        params.delete("code_challenge");
      },
    ],
    [
      "two client ids",
      (params: URLSearchParams) => {
        params.append("client_id", "globex");
      },
    ],
    [
      "a silent sign-in",
      (params: URLSearchParams) => {
        params.set("prompt", "none");
      },
    ],
    [
      "a prompt other than the account picker",
      (params: URLSearchParams) => {
        params.set("prompt", "login");
      },
    ],
    [
      "the account picker and another prompt",
      (params: URLSearchParams) => {
        params.set("prompt", "select_account consent");
      },
    ],
    [
      "the account picker asked twice",
      (params: URLSearchParams) => {
        params.append("prompt", "select_account");
        params.append("prompt", "select_account");
      },
    ],
  ])("starts nothing for %s", async (_case, change) => {
    const { url } = await startAt("acme");
    change(url.searchParams);
    const response = await send(url.href);

    expect([response.status, response.headers.get("location")]).toStrictEqual([
      400,
      null,
    ]);
  });

  it("starts nothing for a deployment the map doesn't have", async () => {
    const { url } = await startAt("initech");
    const response = await send(url.href);

    expect([response.status, response.headers.get("location")]).toStrictEqual([
      404,
      null,
    ]);
  });

  it("rotates its key: an added key is published and signs nothing until promoted, what the older key sealed redeems until it is dropped", async () => {
    const [first, second, third] = await Promise.all([
      codeFor("acme", person),
      codeFor("acme", person),
      codeFor("acme", person),
    ]);
    const added = await rotate("add", firstKeys);
    await useSigningKeys(added);
    const addedKeys = await brokerKeys();
    const whileAdded = await verified(
      await redeem("acme", first.code, { verifier: first.verifier }),
      "acme",
      google
    );
    const promoted = await rotate("promote", added);
    await useSigningKeys(promoted);
    const whilePromoted = await verified(
      await redeem("acme", second.code, { verifier: second.verifier }),
      "acme",
      google
    );
    await useSigningKeys(await rotate("drop", promoted));
    const dropped = await redeem("acme", third.code, {
      verifier: third.verifier,
    });
    const [oldKey, newKey] = added.keys.map(({ kid }) => kid);

    expect({
      published: addedKeys.keys.map(({ kid }) => kid),
      signedWhileAdded: whileAdded.kid,
      signedWhilePromoted: whilePromoted.kid,
      dropped: await refusalOf(dropped),
    }).toStrictEqual({
      published: [oldKey, newKey],
      signedWhileAdded: oldKey,
      signedWhilePromoted: newKey,
      dropped: { status: 400, error: "invalid_grant" },
    });
  });

  it("keeps a flow started since in another tab when an older one comes back, and signs that one in", async () => {
    // Two tabs of one browser start: the second's flow replaces the
    // first's in the browser's one cookie.
    const tabA = await startAt("acme");
    const tabB = await startAt("acme");
    const startedA = await send(tabA.url.href);
    const startedB = await send(tabB.url.href);
    const cookie = cookiesOf(startedB);
    const backA = await send(
      idp.authorize(locationOf(startedA) ?? tabA.url, person).href,
      { headers: { cookie } }
    );
    const backB = await send(
      idp.authorize(locationOf(startedB) ?? tabB.url, person).href,
      { headers: { cookie } }
    );

    expect({
      a: [backA.status, backA.headers.getSetCookie()],
      b: locationOf(backB)?.searchParams.has("code"),
    }).toStrictEqual({ a: [400, []], b: true });
  });

  it("counts a browser's starts and returns against the sign-in limit, and never a deployment's own calls", async () => {
    const refusing: RateLimit = {
      limit: async () => await Promise.resolve({ success: false }),
    };
    const { code, verifier } = await codeFor("acme", person);
    const limited = { AUTH_RATE_LIMIT: refusing };
    const { url } = await startAt("acme");
    const start = await send(url.href, {}, limited);
    const started = await send(url.href);
    const back = await send(
      idp.authorize(locationOf(started) ?? url, person).href,
      { headers: { cookie: cookiesOf(started) } },
      limited
    );
    const token = await send(
      brokerTokenEndpoint(relay),
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri: callbackOf("acme"),
          code_verifier: verifier,
          client_id: "acme",
          client_secret: await clientSecretOf("acme"),
        }),
      },
      limited
    );
    const keys = await send(brokerJwksEndpoint(relay), {}, limited);

    expect([
      start.status,
      back.status,
      token.status,
      keys.status,
    ]).toStrictEqual([429, 429, 200, 200]);
  });
});
