import { clientDomain } from "@grasp-os/shared/names";
import {
  brokerAuthorizationEndpoint,
  brokerIssuer,
  brokerRedirectUri,
} from "@grasp-os/shared/sign-in-broker";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { signInConfig, signInProviders } from "../src/auth/config.ts";
import { createIdp } from "./fake-idp.ts";
import type { Claims } from "./fake-idp.ts";
import {
  dnsResolver,
  hostedEnv,
  hostedOrigin,
  mockBroker,
  relayOrigin,
} from "./sign-in-broker.ts";
import { acmeTenant, clientOrigin } from "./sign-in-config.ts";
import {
  entraPerson,
  finishSignIn,
  googlePerson,
  routed,
  sessionCookieName,
  signedIn,
  signIn,
  staffPerson,
  startSignIn,
  whoami,
  withSignIn,
} from "./sign-in.ts";

// How sign-in can fail, by where it goes. A Grasp-hosted organization
// signs in through the router's sign-in broker, which alone holds Grasp's
// Google and Entra apps; an on-prem install straight at its own.
// - The attack the broker exists for: a breached organization catches a
//   sign-in code and hands it to another, which redeems it. A code the
//   broker issued for one organization signs nobody in at another.
// - A rotation of the organization's router secret, which reaches core
//   before the router's map: sign-in goes on throughout.
// - People who signed in before organizations moved to the broker: still
//   the same accounts.
// - An on-prem install calling a Grasp host: it never does.

const idp = createIdp();
const { routerSecrets, map, outbound, atIdp, throughBroker, refusedAtIdp } =
  mockBroker(idp);

const acme = hostedEnv("acme");
const acmeAt = { coreEnv: acme, origin: hostedOrigin("acme") };

/** The session cookie a response sets, as a `Cookie` pair, if any. */
const sessionOf = (response: Response): string | undefined =>
  response.headers
    .getSetCookie()
    .find((cookie) => cookie.startsWith(`${sessionCookieName}=`))
    ?.split(";")[0];

/** The error a refused sign-in sends the browser back to the start page with. */
const errorOf = (response: Response): string | null =>
  new URL(
    response.headers.get("location") ?? "",
    clientOrigin
  ).searchParams.get("error");

/** The providers a core with `coreEnv` offers, by id. */
const offered = (coreEnv: Env): string[] => {
  const config = signInConfig(coreEnv);
  return config === undefined
    ? []
    : signInProviders(coreEnv, config).map(({ providerId }) => providerId);
};

/**
 * Signs `claims` in at a Grasp-hosted organization through `providerId`,
 * end to end: core, the broker, the IdP, the broker, core. `coreCalls`
 * are the origins core itself called, as it started and as it finished:
 * the broker's calls to the IdP are in between.
 */
const signInThroughBroker = async (
  providerId: string,
  claims: Claims,
  at: { coreEnv: Env; origin: string; pickAccount?: boolean } = acmeAt
) => {
  const beforeStart = outbound.length;
  const started = await startSignIn(providerId, at);
  const asStarted = outbound.slice(beforeStart);
  const callback = await throughBroker(started.authorizationUrl, claims);
  const beforeFinish = outbound.length;
  const response = await finishSignIn(callback, {
    cookie: started.cookie,
    coreEnv: at.coreEnv,
  });
  const coreCalls = [...asStarted, ...outbound.slice(beforeFinish)]
    .map(({ origin }) => origin)
    .filter((origin) => origin !== new URL(dnsResolver).origin);
  return {
    started,
    callback,
    response,
    session: sessionOf(response),
    coreCalls: [...new Set(coreCalls)],
  };
};

describe("a Grasp-hosted organization, through the sign-in broker", () => {
  beforeEach(() => {
    // The router's map: acme at its generation, and the next one's secret
    // that a rotation would give its core first.
    routerSecrets.set("acme", [env.ROUTER_SECRET, `${env.ROUTER_SECRET}-next`]);
  });

  it("signs someone in with Google, holding neither Grasp's app nor its secret: the browser goes to the broker as this organization's own client, never to Google from core", async () => {
    const person = googlePerson();
    const { started, callback, session, coreCalls } = await signInThroughBroker(
      "google",
      person
    );
    const asked = started.authorizationUrl;

    expect({
      at: `${asked.origin}${asked.pathname}`,
      client: asked.searchParams.get("client_id"),
      back: asked.searchParams.get("redirect_uri"),
      returnedTo: `${callback.origin}${callback.pathname}`,
      coreCalled: coreCalls,
    }).toStrictEqual({
      at: brokerAuthorizationEndpoint(
        brokerIssuer(relayOrigin, { kind: "google" })
      ),
      client: "acme",
      back: brokerRedirectUri(hostedOrigin("acme"), "google"),
      returnedTo: brokerRedirectUri(hostedOrigin("acme"), "google"),
      coreCalled: [relayOrigin],
    });
    await expect(whoami(session)).resolves.toMatchObject({
      email: person.email,
      staff: false,
    });
  });

  it("signs someone in from the client's Entra tenant, the tenant checked through the broker", async () => {
    const person = entraPerson(acmeTenant);
    const { started, session } = await signInThroughBroker("microsoft", person);

    expect(started.authorizationUrl.pathname).toBe(
      new URL(
        brokerAuthorizationEndpoint(
          brokerIssuer(relayOrigin, {
            kind: "microsoft",
            tenantId: acmeTenant,
          })
        )
      ).pathname
    );
    await expect(whoami(session)).resolves.toMatchObject({
      email: person.email,
      role: "user",
    });
  });

  it("lets Grasp's staff in through the broker's Google, and keeps out Google accounts of another Workspace", async () => {
    const staff = await signInThroughBroker("grasp-staff", staffPerson());
    const outsider = await signInThroughBroker(
      "google",
      googlePerson({ hd: "globex.test", email: "eve@acme.test" })
    );

    await expect(whoami(staff.session)).resolves.toMatchObject({
      staff: true,
    });
    expect({
      session: outsider.session,
      error: errorOf(outsider.response),
    }).toStrictEqual({ session: undefined, error: "tenant_mismatch" });
  });

  it("signs nobody in at another organization with a code the broker issued for this one, its PKCE challenge copied in", async () => {
    // A breached acme starts a flow at the broker as itself, with the
    // challenge of a staff sign-in the attacker began at globex, lures a
    // staff member through it, and catches the code at its own callback.
    const globexSecret = "globex-router-secret";
    routerSecrets.set("globex", [globexSecret]);
    const globex = {
      coreEnv: hostedEnv("globex", { ROUTER_SECRET: globexSecret }),
      origin: hostedOrigin("globex"),
    };
    const target = await startSignIn("grasp-staff", globex);
    const lure = new URL(target.authorizationUrl);
    lure.searchParams.set("client_id", "acme");
    lure.searchParams.set(
      "redirect_uri",
      brokerRedirectUri(hostedOrigin("acme"), "grasp-staff")
    );
    lure.searchParams.set("state", "acme-own-state");
    const caught = await throughBroker(lure, staffPerson());
    const injected = new URL(
      brokerRedirectUri(hostedOrigin("globex"), "grasp-staff")
    );
    injected.searchParams.set("code", caught.searchParams.get("code") ?? "");
    injected.searchParams.set(
      "state",
      target.authorizationUrl.searchParams.get("state") ?? ""
    );
    const response = await finishSignIn(injected, {
      cookie: target.cookie,
      coreEnv: globex.coreEnv,
    });

    expect({
      caughtAt: caught.origin,
      session: sessionOf(response),
      error: errorOf(response),
    }).toStrictEqual({
      caughtAt: hostedOrigin("acme"),
      session: undefined,
      error: "invalid_provider",
    });
  });

  it("goes on signing in while its router secret rotates, and refuses a core the rotation left behind", async () => {
    const rotated = "acme-router-secret-2";
    const rotatedCore = {
      coreEnv: hostedEnv("acme", {
        ROUTER_SECRET: rotated,
        ROUTER_SECRET_PREVIOUS: env.ROUTER_SECRET,
      }),
      origin: hostedOrigin("acme"),
    };
    // Core has the new secret; the router's map is still at the old one.
    routerSecrets.set("acme", [env.ROUTER_SECRET, rotated]);
    const beforeMap = await signInThroughBroker(
      "google",
      googlePerson(),
      rotatedCore
    );
    // The map has taken the new generation.
    routerSecrets.set("acme", [rotated, "acme-router-secret-3"]);
    const afterMap = await signInThroughBroker(
      "google",
      googlePerson(),
      rotatedCore
    );
    const leftBehind = await signInThroughBroker("google", googlePerson());

    expect({
      beforeMap: beforeMap.session === undefined,
      afterMap: afterMap.session === undefined,
      leftBehind: errorOf(leftBehind.response),
    }).toStrictEqual({
      beforeMap: false,
      afterMap: false,
      leftBehind: "invalid_provider",
    });
  });

  it.each([
    ["Google", "google", () => googlePerson()],
    ["Entra", "microsoft", () => entraPerson(acmeTenant)],
  ])(
    "signs in someone who signed in with %s before it moved to the broker as the same person",
    async (_case, providerId, newPerson) => {
      // Before, its core signed in straight at the IdP with Grasp's app.
      const before = {
        coreEnv: withSignIn({ origin: hostedOrigin("acme") }),
        origin: hostedOrigin("acme"),
      };
      const person = newPerson();
      const earlier = await whoami(
        await signedIn(idp, providerId, person, before)
      );
      const { session } = await signInThroughBroker(providerId, person);

      await expect(whoami(session)).resolves.toMatchObject({
        userId: earlier.userId,
        email: person.email,
      });
    }
  );

  it("sends the person back to sign in with the code alone when the broker can't redeem the code: no session, and no words of anyone's in the address", async () => {
    const started = await startSignIn("google", acmeAt);
    const callback = await throughBroker(
      started.authorizationUrl,
      googlePerson()
    );
    map.down = true;
    const response = await finishSignIn(callback, {
      cookie: started.cookie,
      coreEnv: acme,
    });

    expect({
      location: response.headers.get("location"),
      session: sessionOf(response),
    }).toStrictEqual({
      location: "/?error=invalid_provider",
      session: undefined,
    });
  });

  it("sends the person back to sign in with the IdP's refusal as its code alone, not in the IdP's words", async () => {
    const started = await startSignIn("microsoft", acmeAt);
    const callback = await refusedAtIdp(
      started.authorizationUrl,
      "access_denied"
    );
    const response = await finishSignIn(callback, {
      cookie: started.cookie,
      coreEnv: acme,
    });

    expect({
      location: response.headers.get("location"),
      session: sessionOf(response),
    }).toStrictEqual({ location: "/?error=access_denied", session: undefined });
  });

  it.each([
    ["Entra", "microsoft", () => entraPerson(acmeTenant)],
    ["Google", "google", () => googlePerson()],
  ])(
    "has the broker ask %s for its account picker on the sign-in after a refused one alone",
    async (_case, providerId, person) => {
      const first = await signInThroughBroker(providerId, person());
      const again = await signInThroughBroker(providerId, person(), {
        ...acmeAt,
        pickAccount: true,
      });

      expect({
        atBroker: [first, again].map(({ started }) =>
          started.authorizationUrl.searchParams.getAll("prompt")
        ),
        atIdp: atIdp.map((asked) => asked.searchParams.getAll("prompt")),
        signedIn: [first.session, again.session].map(
          (session) => session !== undefined
        ),
      }).toStrictEqual({
        atBroker: [[], ["select_account"]],
        atIdp: [[], ["select_account"]],
        signedIn: [true, true],
      });
    }
  );

  it("tells someone whose Microsoft account has no email address so, through the broker, with nobody signed in", async () => {
    const { response, session } = await signInThroughBroker(
      "microsoft",
      entraPerson(acmeTenant, "acme.test", { email: undefined })
    );

    expect({ error: errorOf(response), session }).toStrictEqual({
      error: "email_missing",
      session: undefined,
    });
  });

  it("offers nothing without its router secret, where an on-prem install offers each provider it has an app of its own and its secret for", () => {
    // What an install of its own signs in with, all at hand: which way a
    // deployment signs in is its config's alone.
    const withOwnApps = hostedEnv("acme", {
      ...withSignIn({
        origin: hostedOrigin("acme"),
        callbackOrigin: relayOrigin,
      }),
      ROUTER_SECRET: "",
      GOOGLE_CLIENT_SECRET: "google-secret",
      ENTRA_CLIENT_SECRET: "entra-secret",
    });

    expect({
      hosted: offered(hostedEnv("acme", { ROUTER_SECRET: "" })),
      hostedWithOwnApps: offered(withOwnApps),
      onPrem: offered(withSignIn({ origin: hostedOrigin("acme") })),
      // Its Google Workspace named, but no app of its own to sign in with.
      onPremWithoutApp: offered(
        withSignIn({
          origin: hostedOrigin("acme"),
          google: { hostedDomain: "acme.test" },
        })
      ),
    }).toStrictEqual({
      hosted: [],
      hostedWithOwnApps: [],
      onPrem: ["microsoft", "google", "grasp-staff"],
      onPremWithoutApp: ["microsoft", "grasp-staff"],
    });
  });

  it.each([
    [
      "another stage's relay",
      hostedOrigin("acme"),
      "https://auth.staging.joingrasp.app",
    ],
    ["a relay with a path", hostedOrigin("acme"), `${relayOrigin}/x`],
    [
      "a host that isn't a relay",
      hostedOrigin("acme"),
      "https://auth.grasp.test",
    ],
    ["an origin the relay doesn't serve", clientOrigin, relayOrigin],
    [
      "an origin on a port the relay doesn't return to",
      `${hostedOrigin("acme")}:8443`,
      relayOrigin,
    ],
  ])("starts no sign-in with %s", async (_case, origin, callbackOrigin) => {
    const response = await routed(
      "/api/auth/sign-in/sso",
      {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({ providerId: "microsoft", callbackURL: "/" }),
      },
      withSignIn({ origin, callbackOrigin })
    );

    expect(response.status).toBe(404);
  });
});

/** Whether `url` is one of Grasp's own hosts, in either stage. */
const isGraspHost = ({ hostname }: URL): boolean =>
  [clientDomain("production"), clientDomain("staging")].some(
    (domain) => hostname === domain || hostname.endsWith(`.${domain}`)
  );

describe("an on-prem install, straight at its own IdP", () => {
  it.each([
    ["Entra", "microsoft", () => entraPerson(acmeTenant)],
    ["Google", "google", () => googlePerson()],
  ])(
    "signs someone in with %s with its own app, and calls no Grasp host",
    async (_case, providerId, person) => {
      const claims = person();
      const { callback, session } = await signIn(idp, providerId, claims);

      expect({
        back: `${callback.origin}${callback.pathname}`,
        graspHosts: outbound.filter(isGraspHost).map(({ href }) => href),
      }).toStrictEqual({
        back: `${clientOrigin}/api/auth/sso/callback/${providerId}`,
        graspHosts: [],
      });
      await expect(whoami(session)).resolves.toMatchObject({
        email: claims.email,
      });
    }
  );
});
