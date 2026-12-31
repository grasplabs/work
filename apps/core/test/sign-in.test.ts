import { authErrors } from "@grasp-os/shared/errors";
import { microsoftOrigin } from "@grasp-os/shared/identity-providers";
import { routerClientIpHeader } from "@grasp-os/shared/router";
import { createExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { z } from "zod";

import worker from "../src/index.ts";
import { neverAnswered } from "./app-files.ts";
import { createIdp } from "./fake-idp.ts";
import { mockIdp } from "./idp.ts";
import type { Claims } from "./idp.ts";
import {
  acmeTenant,
  clientOrigin,
  entraClient,
  otherTenant,
  signInConfig,
} from "./sign-in-config.ts";
import {
  auditedDuring,
  coreOrigin,
  entraPerson,
  finishSignIn,
  googlePerson,
  keepStaffOut,
  openRpc,
  routed,
  sessionCookieName,
  signedIn,
  signedInApi,
  signIn,
  staffPerson,
  startSignIn,
  whoami,
  withSignIn,
} from "./sign-in.ts";

const idp = mockIdp();

/** Whether anything about the person with this email was stored. */
const stored = async (email: unknown) => {
  const row = await env.DB.prepare(
    "SELECT count(*) AS count FROM users WHERE email = ?"
  )
    .bind(String(email).toLowerCase())
    .first<{ count: number }>();
  return (row?.count ?? 0) > 0;
};

/** The error code a refused sign-in sends the browser back to the frontend with. */
const errorOf = (location: string | null) => {
  const url = new URL(location ?? "", clientOrigin);
  return url.pathname === "/" ? url.searchParams.get("error") : null;
};

/** What became of a sign-in: the error it was sent back with, and what was kept. */
const outcome = async (providerId: string, claims: Claims) => {
  const result = await signIn(idp, providerId, claims);
  return {
    error: errorOf(result.location),
    signedIn: result.session !== undefined,
    stored: await stored(claims.email),
  };
};

/** A refusal with `error`, with nobody signed in and nothing stored. */
const refused = (error: string) => ({ error, signedIn: false, stored: false });

/** The attributes of the session cookie a response sets, except its lifetime. */
const sessionCookieAttributes = (response: Response) =>
  response.headers
    .getSetCookie()
    .find((cookie) => cookie.startsWith(`${sessionCookieName}=`))
    ?.toLowerCase()
    .split("; ")
    .slice(1)
    .filter((attribute) => !/^(?:max-age|expires)=/u.test(attribute))
    .toSorted();

describe("signing in", () => {
  it("signs in someone from the client's Entra tenant, as a user", async () => {
    const person = entraPerson(acmeTenant);
    const started = await startSignIn("microsoft");
    // The IdP sends them back to the client's hostname, not core's own.
    expect(started.authorizationUrl.searchParams.get("redirect_uri")).toBe(
      `${clientOrigin}/api/auth/sso/callback/microsoft`
    );

    const { response, location, session } = await signIn(
      idp,
      "microsoft",
      person
    );
    expect(location).toBe("/");
    // Host-only (no Domain), HTTPS-only, out of reach of scripts.
    expect(sessionCookieAttributes(response)).toStrictEqual([
      "httponly",
      "path=/",
      "samesite=lax",
      "secure",
    ]);
    await expect(whoami(session)).resolves.toMatchObject({
      email: person.email,
      name: person.name,
      role: "user",
      teams: [],
      staff: false,
    });
  });

  it("signs in someone from the client's Google Workspace", async () => {
    const person = googlePerson();
    const session = await signedIn(idp, "google", person);
    await expect(whoami(session)).resolves.toMatchObject({
      email: person.email,
      role: "user",
    });
  });

  it("makes the configured admins admins on their first sign-in", async () => {
    const person = entraPerson(acmeTenant);
    // Configured in another case than the IdP sends it.
    const session = await signedIn(idp, "microsoft", person, {
      coreEnv: withSignIn({ admins: [String(person.email).toUpperCase()] }),
    });
    await expect(whoami(session)).resolves.toMatchObject({ role: "admin" });
  });

  it("lets a company of more than a hundred people join", async () => {
    // A hundred members already, more than Better Auth lets in unless told.
    const now = Date.now();
    await env.DB.batch(
      Array.from({ length: 100 }, (_, index) => {
        const id = `hundred-${index}-${crypto.randomUUID()}`;
        return [
          env.DB.prepare(
            "INSERT INTO users (id, name, email, email_verified, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)"
          ).bind(id, `Person ${index}`, `${id}@acme.test`, now, now),
          env.DB.prepare(
            "INSERT INTO members (id, organization_id, user_id, role, created_at) VALUES (?, 'organization', ?, 'user', ?)"
          ).bind(crypto.randomUUID(), id, now),
        ];
      }).flat()
    );
    const session = await signedIn(idp, "google", googlePerson());
    await expect(whoami(session)).resolves.toMatchObject({ role: "user" });
  });

  it("never links an account at the other IdP by its email", async () => {
    const person = entraPerson(acmeTenant);
    await signedIn(idp, "microsoft", person);
    const other = await outcome(
      "google",
      googlePerson({ email: person.email })
    );
    expect(other).toMatchObject({ signedIn: false, stored: true });
    expect(other.error).not.toBeNull();
  });

  it("keeps none of the IdP's tokens", async () => {
    const person = entraPerson(acmeTenant);
    await signedIn(idp, "microsoft", person);
    await signedIn(idp, "microsoft", person);
    const account = await env.DB.prepare(
      "SELECT access_token, refresh_token, id_token FROM accounts WHERE account_id = ?"
    )
      .bind(person.sub)
      .first();
    expect(account).toStrictEqual({
      access_token: null,
      refresh_token: null,
      id_token: null,
    });
  });

  it("offers the configured IdPs, and none while sign-in isn't set up", async () => {
    const { core } = await openRpc();
    await expect(core.signInOptions()).resolves.toStrictEqual([
      { providerId: "microsoft", label: "Microsoft", staff: false },
      { providerId: "google", label: "Google", staff: false },
      { providerId: "grasp-staff", label: "Grasp staff", staff: true },
    ]);
    core[Symbol.dispose]();

    const unconfigured = { ...env, SIGN_IN: undefined };
    // Without config, the page's own origin (core's address here) is accepted.
    const off = await openRpc(undefined, {
      coreEnv: unconfigured,
      origin: coreOrigin,
    });
    await expect(off.core.signInOptions()).resolves.toStrictEqual([]);
    off.core[Symbol.dispose]();
    const start = await routed(
      "/api/auth/sign-in/sso",
      {
        method: "POST",
        headers: { origin: clientOrigin, "content-type": "application/json" },
        body: JSON.stringify({ providerId: "microsoft", callbackURL: "/" }),
      },
      unconfigured
    );
    expect(start.status).toBe(404);
  });

  it("offers nothing when its config doesn't parse, and says which var and where", async () => {
    const logged = vi.spyOn(console, "error");
    try {
      const configs = [
        `{"origin": "https://acme.test"`,
        { ...signInConfig, domains: "acme.test" },
        // No IdP of the client's own: not even staff sign in.
        { ...signInConfig, entra: undefined, google: undefined },
      ];
      const offered = await Promise.all(
        configs.map(async (config) => {
          const { core } = await openRpc(undefined, {
            coreEnv: { ...env, SIGN_IN: config },
            origin: coreOrigin,
          });
          try {
            return await core.signInOptions();
          } finally {
            core[Symbol.dispose]();
          }
        })
      );
      expect(offered).toStrictEqual([[], [], []]);
      // Once per config, however often it's read: it's parsed once.
      const invalid = logged.mock.calls
        .map(([line]: unknown[]) => line)
        .filter(
          (line) =>
            z.object({ event: z.literal("config.invalid") }).safeParse(line)
              .success
        );
      // In any order: the connections run at once.
      expect(new Set(invalid)).toStrictEqual(
        new Set([
          { event: "config.invalid", var: "SIGN_IN", paths: "<root>" },
          { event: "config.invalid", var: "SIGN_IN", paths: "domains" },
          { event: "config.invalid", var: "SIGN_IN", paths: "entra" },
        ])
      );
      expect(invalid).toHaveLength(3);
    } finally {
      logged.mockRestore();
    }
  });

  it("gives a connection without a session nothing but the public calls, whatever cookie it carries", async () => {
    const cookies = [undefined, "", "   ", "theme=dark"];
    const answered = await Promise.all(
      cookies.map(async (cookie) => {
        const { core } = await openRpc(cookie);
        const ping = await core.ping();
        const refusal = await core
          .authenticate()
          .whoami()
          .catch((error: unknown) => error);
        core[Symbol.dispose]();
        return { ping, refused: authErrors.codeOf(refusal) };
      })
    );

    expect(answered).toStrictEqual(
      cookies.map(() => ({ ping: "pong", refused: "auth.unauthenticated" }))
    );
  });

  it("reads no session for a connection without a cookie, or with a blank one", async () => {
    // Reading a session takes sign-in's secret first (auth/auth.ts
    // `authFor`): a connection that never asks for it read none.
    const asked = { secret: 0 };
    const counted = Object.defineProperty({ ...env }, "BETTER_AUTH_SECRET", {
      get: () => {
        asked.secret += 1;
        return env.BETTER_AUTH_SECRET;
      },
    });
    const opened = await Promise.all(
      [undefined, "", "   "].map(async (cookie) => {
        const { core } = await openRpc(cookie, { coreEnv: counted });
        const ping = await core.ping();
        core[Symbol.dispose]();
        return ping;
      })
    );

    expect({ opened, asked }).toStrictEqual({
      opened: ["pong", "pong", "pong"],
      asked: { secret: 0 },
    });
  });
});

/**
 * Core's env with an Entra tenant of the test's own. Core keeps the keys it
 * fetched by key endpoint for as long as its isolate lives, and the tests
 * in a worker share one, so a tenant of its own (Entra's key endpoint is
 * the tenant's) means the keys core keeps come from that test's sign-ins
 * alone.
 */
const ownTenant = (tenant: string): Env =>
  withSignIn({ entra: { tenantId: tenant, clientId: entraClient.id } });

/** An IdP of the test's own, which it can rotate, answering core's calls. */
const ownIdp = () => {
  const own = createIdp();
  vi.spyOn(globalThis, "fetch").mockImplementation(own.fetch);
  return own;
};

/** Core's clock, stopped now and moved only by the test. */
const stopClock = () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  return Date.now();
};

describe("the IdP's keys", () => {
  it("signs in on the keys it fetched before while the IdP's key endpoint doesn't answer", async () => {
    const tenant = "44444444-4444-4444-8444-444444444444";
    const coreEnv = ownTenant(tenant);
    await signedIn(idp, "microsoft", entraPerson(tenant), { coreEnv });
    // From here the key endpoint never answers, as when Microsoft is slow
    // or core's isolate is too busy to read the answer: a fetch of it
    // fails only once its caller gives up.
    const keys = `${microsoftOrigin}/${tenant}/discovery/v2.0/keys`;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      return url === keys
        ? await neverAnswered(init ?? {})
        : await idp.fetch(input, init);
    });
    const person = entraPerson(tenant);
    const session = await signedIn(idp, "microsoft", person, { coreEnv });
    await expect(whoami(session)).resolves.toMatchObject({
      email: person.email,
    });
  });

  it("fetches the keys again for a key the IdP rotated to, once 30 s have passed since it last did", async () => {
    const tenant = "55555555-5555-4555-8555-555555555555";
    const coreEnv = ownTenant(tenant);
    const rotating = ownIdp();
    const start = stopClock();
    await signedIn(rotating, "microsoft", entraPerson(tenant), { coreEnv });
    await rotating.rotateKey();
    vi.setSystemTime(start + 31_000);
    const person = entraPerson(tenant);
    const session = await signedIn(rotating, "microsoft", person, {
      coreEnv,
    });
    await expect(whoami(session)).resolves.toMatchObject({
      email: person.email,
    });
  });

  it("refuses a key it doesn't know within 30 s of last fetching the keys, and takes it after", async () => {
    const tenant = "66666666-6666-4666-8666-666666666666";
    const coreEnv = ownTenant(tenant);
    const rotating = ownIdp();
    const start = stopClock();
    await signedIn(rotating, "microsoft", entraPerson(tenant), { coreEnv });
    await rotating.rotateKey();
    vi.setSystemTime(start + 29_000);
    const early = await signIn(rotating, "microsoft", entraPerson(tenant), {
      coreEnv,
    });
    expect({ location: early.location, session: early.session }).toStrictEqual({
      location: "/?error=invalid_provider",
      session: undefined,
    });
    vi.setSystemTime(start + 31_000);
    await signedIn(rotating, "microsoft", entraPerson(tenant), { coreEnv });
  });

  it("stops taking a key the IdP withdrew once the keys it kept are 10 minutes old", async () => {
    const tenant = "77777777-7777-4777-8777-777777777777";
    const coreEnv = ownTenant(tenant);
    const withdrawing = ownIdp();
    const start = stopClock();
    await signedIn(withdrawing, "microsoft", entraPerson(tenant), {
      coreEnv,
    });
    withdrawing.withdrawKey();
    // Until then core signs in on the keys it kept, the withdrawn one too.
    vi.setSystemTime(start + 9 * 60_000);
    await signedIn(withdrawing, "microsoft", entraPerson(tenant), {
      coreEnv,
    });
    vi.setSystemTime(start + 10 * 60_000 + 1000);
    const late = await signIn(withdrawing, "microsoft", entraPerson(tenant), {
      coreEnv,
    });
    expect({ location: late.location, session: late.session }).toStrictEqual({
      location: "/?error=invalid_provider",
      session: undefined,
    });
  });
});

describe("tenant and domain spoofing", () => {
  it("refuses a token another Entra tenant issued", async () => {
    const outsider = entraPerson(otherTenant, "acme.test", {
      iss: `https://login.microsoftonline.com/${otherTenant}/v2.0`,
    });
    await expect(outcome("microsoft", outsider)).resolves.toStrictEqual(
      refused("invalid_provider")
    );
  });

  it("refuses a token for another app", async () => {
    const person = entraPerson(acmeTenant, "acme.test", { aud: "other-app" });
    await expect(outcome("microsoft", person)).resolves.toStrictEqual(
      refused("invalid_provider")
    );
  });

  it("refuses an Entra account outside the pinned tenant, whatever its email", async () => {
    const outcomes = await Promise.all([
      outcome("microsoft", entraPerson(otherTenant)),
      outcome(
        "microsoft",
        entraPerson(acmeTenant, "acme.test", { oid: undefined })
      ),
    ]);
    expect(outcomes).toStrictEqual([
      refused("tenant_mismatch"),
      refused("tenant_mismatch"),
    ]);
  });

  it("refuses B2B guests in the tenant, and anyone it can't tell apart from one", async () => {
    const outcomes = await Promise.all([
      outcome("microsoft", entraPerson(acmeTenant, "acme.test", { acct: 1 })),
      outcome(
        "microsoft",
        entraPerson(acmeTenant, "acme.test", { acct: undefined })
      ),
    ]);
    expect(outcomes).toStrictEqual([
      refused("guest_not_allowed"),
      refused("guest_not_allowed"),
    ]);
  });

  it("refuses emails outside the client's domains, lookalikes included", async () => {
    const domains = [
      "gmail.com",
      "evil.acme.test",
      "acme.test.evil.example",
      "acme.testx",
    ];
    const outcomes = await Promise.all(
      domains.map(
        async (domain) =>
          await outcome("microsoft", entraPerson(acmeTenant, domain))
      )
    );
    expect(outcomes).toStrictEqual(
      domains.map(() => refused("domain_not_allowed"))
    );
  });

  it("refuses a Google account with a client email that isn't in the client's Workspace", async () => {
    const outcomes = await Promise.all([
      // A consumer Google account can carry any address, but has no `hd`.
      outcome("google", googlePerson({ hd: undefined })),
      outcome("google", googlePerson({ hd: "evil.example" })),
      outcome("google", googlePerson({ email_verified: false })),
    ]);
    expect(outcomes).toStrictEqual([
      refused("tenant_mismatch"),
      refused("tenant_mismatch"),
      refused("email_unverified"),
    ]);
  });

  it.each([
    [
      "Entra tenant",
      "microsoft",
      { entra: { ...signInConfig.entra, tenantId: otherTenant } },
      () => entraPerson(acmeTenant),
    ],
    [
      "Google Workspace",
      "google",
      { google: { ...signInConfig.google, hostedDomain: "globex.test" } },
      () => googlePerson(),
    ],
  ])(
    "refuses someone from the %s the config named before it changed",
    async (_case, providerId, change, person) => {
      const coreEnv = withSignIn({});
      await signedIn(idp, providerId, person(), { coreEnv });
      coreEnv.SIGN_IN = { ...signInConfig, ...change };
      const after = await signIn(idp, providerId, person(), { coreEnv });

      expect({
        error: errorOf(after.location),
        session: after.session,
      }).toStrictEqual({ error: "tenant_mismatch", session: undefined });
    }
  );

  it("checks again on every sign-in, not only the first", async () => {
    const person = entraPerson(acmeTenant);
    await signedIn(idp, "microsoft", person);
    await expect(
      outcome("microsoft", { ...person, tid: otherTenant })
    ).resolves.toStrictEqual({
      error: "tenant_mismatch",
      signedIn: false,
      stored: true,
    });
  });
});

describe("signing in again after a refused sign-in", () => {
  // How it could fail: the account picker the sign-in page asks for after
  // a refusal (`prompt=select_account`) as a way to ask the IdP for
  // anything else, a silent sign-in (`prompt=none`) above all; a first
  // sign-in that gains a page at the IdP; a token with no email address
  // told apart by words anyone could send, or a refusal that tells more
  // than what the person's own token lacked.

  it.each([
    ["Entra", "microsoft", () => entraPerson(acmeTenant)],
    ["Google", "google", () => googlePerson()],
  ])(
    "asks %s for its account picker on the sign-in after a refused one alone, and signs in through it",
    async (_case, providerId, person) => {
      const claims = person();
      const first = await startSignIn(providerId);
      const again = await startSignIn(providerId, { pickAccount: true });
      const session = await signedIn(idp, providerId, claims, {
        pickAccount: true,
      });

      expect([
        first.authorizationUrl.searchParams.getAll("prompt"),
        again.authorizationUrl.searchParams.getAll("prompt"),
      ]).toStrictEqual([[], ["select_account"]]);
      await expect(whoami(session)).resolves.toMatchObject({
        email: claims.email,
      });
    }
  );

  it.each([
    ["a silent sign-in", { prompt: "none" }],
    ["a sign-in again at the IdP", { prompt: "login" }],
    ["consent", { prompt: "consent" }],
    ["the account picker and more", { prompt: "select_account login" }],
    [
      "another parameter beside the account picker",
      { prompt: "select_account", domain_hint: "acme.test" },
    ],
    ["another parameter alone", { domain_hint: "acme.test" }],
    ["scopes of its own", undefined, ["openid", "email", "offline_access"]],
  ])(
    "starts no sign-in that asks the IdP for %s",
    async (_case, additionalParams, scopes?: string[]) => {
      const response = await routed("/api/auth/sign-in/sso", {
        method: "POST",
        headers: { origin: clientOrigin, "content-type": "application/json" },
        body: JSON.stringify({
          providerId: "microsoft",
          callbackURL: "/",
          additionalParams,
          scopes,
        }),
      });
      const body = z
        .looseObject({ url: z.string().optional() })
        .parse(await response.json());

      expect({ status: response.status, url: body.url }).toStrictEqual({
        status: 400,
        url: undefined,
      });
    }
  );

  it.each([
    [
      "Entra",
      "microsoft",
      () => entraPerson(acmeTenant, "acme.test", { email: undefined }),
    ],
    ["Google", "google", () => googlePerson({ email: undefined })],
  ])(
    "tells someone whose %s token has no email address so, with nobody signed in and nothing stored",
    async (_case, providerId, person) => {
      const claims = person();
      const result = await signIn(idp, providerId, claims);
      const account = await env.DB.prepare(
        "SELECT count(*) AS count FROM accounts WHERE account_id = ?"
      )
        .bind(claims.sub)
        .first<{ count: number }>();

      expect({
        location: result.location,
        session: result.session,
        accounts: account?.count,
      }).toStrictEqual({
        location: "/?error=email_missing",
        session: undefined,
        accounts: 0,
      });
    }
  );

  it("passes the IdP's own refusal on as its code, whatever words come with it", async () => {
    const started = await startSignIn("microsoft");
    const callback = new URL(
      started.authorizationUrl.searchParams.get("redirect_uri") ?? ""
    );
    callback.searchParams.set("error", "invalid_provider");
    callback.searchParams.set("error_description", "missing_user_info");
    callback.searchParams.set(
      "state",
      started.authorizationUrl.searchParams.get("state") ?? ""
    );
    const response = await finishSignIn(callback, { cookie: started.cookie });

    expect(response.headers.get("location")).toBe("/?error=invalid_provider");
  });
});

/** Makes every new row of `table` fail, until the test ends. */
const failing = async (table: "sessions" | "verifications") => {
  onTestFinished(async () => {
    await env.DB.exec("DROP TRIGGER IF EXISTS sign_in_down");
  });
  await env.DB.exec(
    `CREATE TRIGGER sign_in_down BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT, 'storage down'); END`
  );
};

/** The first argument of every error logged from now on. */
const errorsLogged = () => {
  const errors = vi.spyOn(console, "error").mockReturnValue();
  onTestFinished(() => {
    errors.mockRestore();
  });
  return () => errors.mock.calls.map(([line]: unknown[]) => line);
};

describe("a database that fails during a sign-in", () => {
  it("sends the person back to the sign-in page, and leaves the log to core", async () => {
    const logged = errorsLogged();
    await failing("sessions");
    const { response, location, session } = await signIn(
      idp,
      "microsoft",
      entraPerson(acmeTenant)
    );

    expect({
      status: response.status,
      error: errorOf(location),
      signedIn: session !== undefined,
      logged: logged(),
    }).toStrictEqual({
      status: 302,
      error: "internal_server_error",
      signedIn: false,
      logged: [expect.objectContaining({ event: "auth.callback_failed" })],
    });
  });

  it("answers as core does when a sign-in can't start", async () => {
    const logged = errorsLogged();
    await failing("verifications");
    const response = await routed("/api/auth/sign-in/sso", {
      method: "POST",
      headers: { origin: clientOrigin, "content-type": "application/json" },
      body: JSON.stringify({ providerId: "microsoft", callbackURL: "/" }),
    });

    expect({
      status: response.status,
      code: z.object({ code: z.string() }).parse(await response.json()).code,
      logged: logged(),
    }).toStrictEqual({
      status: 500,
      code: "internal.unexpected",
      logged: [expect.objectContaining({ event: "request", status: 500 })],
    });
  });
});

describe("login CSRF, session fixation and replay", () => {
  it("won't finish a sign-in in a browser that didn't start it", async () => {
    // An attacker signs in as themselves and sends the victim the callback.
    const started = await startSignIn("microsoft");
    const callback = idp.authorize(
      started.authorizationUrl,
      entraPerson(acmeTenant)
    );
    const noState = await finishSignIn(callback);
    expect(noState.headers.get("location")).toMatch(/error=state/u);
    expect(noState.headers.getSetCookie().join(",")).not.toContain(
      `${sessionCookieName}=`
    );

    // The victim's browser has a sign-in of its own in progress.
    const victims = await startSignIn("microsoft");
    const crossed = await finishSignIn(callback, { cookie: victims.cookie });
    expect(crossed.headers.getSetCookie().join(",")).not.toContain(
      `${sessionCookieName}=`
    );
  });

  it("won't finish the same sign-in twice", async () => {
    const first = await signIn(idp, "microsoft", entraPerson(acmeTenant));
    expect(first.session).toBeDefined();
    const replayed = await finishSignIn(first.callback, {
      cookie: first.cookie,
    });
    expect(replayed.headers.getSetCookie().join(",")).not.toContain(
      `${sessionCookieName}=`
    );
  });

  it("gives a new session on sign-in, whatever session the browser had", async () => {
    const attacker = entraPerson(acmeTenant);
    const planted = await signedIn(idp, "microsoft", attacker);
    const victim = entraPerson(acmeTenant);
    const session = await signedIn(idp, "microsoft", victim, {
      cookie: planted,
    });

    expect(session).not.toBe(planted);
    await expect(whoami(session)).resolves.toMatchObject({
      email: victim.email,
    });
    await expect(whoami(planted)).resolves.toMatchObject({
      email: attacker.email,
    });
  });

  it("treats a forged or altered session cookie as nobody", async () => {
    const session = await signedIn(idp, "microsoft", entraPerson(acmeTenant));
    const [name, value = ""] = session.split("=");
    const [token = "", signature = ""] = decodeURIComponent(value).split(".");
    const forged = [
      `${name}=${encodeURIComponent(`${token}x.${signature}`)}`,
      `${name}=${encodeURIComponent(token)}`,
      `${name}=${encodeURIComponent(`${crypto.randomUUID()}.${signature}`)}`,
      // The same token under the name Better Auth uses without the prefix.
      `better-auth.session_token=${value}`,
    ];
    for (const cookie of forged) {
      // oxlint-disable-next-line no-await-in-loop -- sequential for readable failures
      const refusal = await whoami(cookie).catch((error: unknown) => error);
      expect(authErrors.codeOf(refusal)).toBe("auth.unauthenticated");
    }
  });
});

/** The client IP kept on the session behind a session cookie, if any. */
const sessionIp = async (cookie: string) => {
  const [token = ""] = decodeURIComponent(cookie.split("=")[1] ?? "").split(
    "."
  );
  const row = await env.DB.prepare(
    "SELECT ip_address AS ip FROM sessions WHERE token = ?"
  )
    .bind(token)
    .first<{ ip: string | null }>();
  return row?.ip;
};

describe("the client's IP", () => {
  it("is taken from the router's header, not from x-forwarded-for", async () => {
    const started = await startSignIn("microsoft");
    const callback = idp.authorize(
      started.authorizationUrl,
      entraPerson(acmeTenant)
    );
    const response = await routed(`${callback.pathname}${callback.search}`, {
      headers: {
        cookie: started.cookie,
        [routerClientIpHeader]: "203.0.113.7",
        // The router's own hop, as a proxy in front of core would add it.
        "x-forwarded-for": "198.51.100.9",
      },
    });
    const session = response.headers
      .getSetCookie()
      .find((cookie) => cookie.startsWith(`${sessionCookieName}=`))
      ?.split(";")[0];

    expect(session).toBeDefined();
    await expect(sessionIp(session ?? "")).resolves.toBe("203.0.113.7");
  });

  it("can't be claimed by a request that skips the router", async () => {
    const started = await startSignIn("microsoft");
    const callback = idp.authorize(
      started.authorizationUrl,
      entraPerson(acmeTenant)
    );
    // Straight to core's own address: the client's header, no router secret.
    const direct = new Request(
      `${coreOrigin}${callback.pathname}${callback.search}`,
      {
        redirect: "manual",
        headers: { cookie: started.cookie, [routerClientIpHeader]: "10.0.0.1" },
      }
    );
    const response = await worker.fetch(direct, env, createExecutionContext());

    expect(response.status).toBe(403);
    expect(response.headers.getSetCookie().join(",")).not.toContain(
      `${sessionCookieName}=`
    );
  });
});

describe("Grasp staff access", () => {
  it("lets Grasp's Workspace in with Google, and logs it", async () => {
    let session = "";
    const audited = await auditedDuring(async () => {
      session = await signedIn(idp, "grasp-staff", staffPerson());
    });
    const identity = await whoami(session);

    expect(identity).toMatchObject({ staff: true, role: "admin", teams: [] });
    expect(audited).toContainEqual(
      expect.objectContaining({
        action: "staff.session.started",
        actor: { type: "staff", userId: identity.userId },
      })
    );
  });

  it("ends a staff session eight hours after it starts", async () => {
    const start = Date.parse("2026-06-01T09:00:00.000Z");
    vi.useFakeTimers({ toFake: ["Date"], now: start });
    try {
      const session = await signedIn(idp, "grasp-staff", staffPerson());
      const { expiresAt } = await whoami(session);
      expect(Date.parse(expiresAt)).toBe(start + 8 * 60 * 60 * 1000);
    } finally {
      vi.useRealTimers();
    }
  });

  it("lets in no one but Grasp's Workspace, by Google's word, whatever the address", async () => {
    const outcomes = await Promise.all([
      // A personal Google account with Grasp's address: no Workspace.
      outcome("grasp-staff", staffPerson({ hd: undefined })),
      // Another Workspace's account with Grasp's address.
      outcome("grasp-staff", staffPerson({ hd: "elsewhere.test" })),
      // Grasp's Workspace, with an address Google didn't verify.
      outcome("grasp-staff", staffPerson({ email_verified: false })),
    ]);
    expect(outcomes).toStrictEqual([
      refused("tenant_mismatch"),
      refused("tenant_mismatch"),
      refused("email_unverified"),
    ]);
  });

  it("keeps Grasp's staff out while the organization says so: signed out at once, refused with its reason, and let in again once it lets them", async () => {
    const before = await signedIn(idp, "grasp-staff", staffPerson());
    const { api: admin } = await signedInApi(idp, "admin");
    await keepStaffOut(admin);
    const out = {
      session: await whoami(before).catch(
        (error: unknown) => authErrors.codeOf(error) ?? error
      ),
      signIn: await outcome("grasp-staff", staffPerson()),
    };
    await admin.orgSettings.updateStaffAccess({ on: true });
    const back = await whoami(
      await signedIn(idp, "grasp-staff", staffPerson())
    );
    expect({ out, back: back.staff }).toStrictEqual({
      out: {
        session: "auth.unauthenticated",
        signIn: refused("staff_access_off"),
      },
      back: true,
    });
  });

  it("offers staff's way in only while the organization lets them in", async () => {
    const { api: admin } = await signedInApi(idp, "admin");
    await keepStaffOut(admin);
    const { core } = await openRpc();
    const offered = await core.signInOptions();
    core[Symbol.dispose]();
    expect(offered.map(({ providerId }) => providerId)).toStrictEqual([
      "microsoft",
      "google",
    ]);
  });

  it("won't finish a staff sign-in begun before the organization kept staff out", async () => {
    const started = await startSignIn("grasp-staff");
    const callback = idp.authorize(started.authorizationUrl, staffPerson());
    const { api: admin } = await signedInApi(idp, "admin");
    await keepStaffOut(admin);
    const finished = await finishSignIn(callback, { cookie: started.cookie });
    expect(errorOf(finished.headers.get("location"))).toBe("staff_access_off");
    expect(finished.headers.getSetCookie().join(",")).not.toContain(
      `${sessionCookieName}=`
    );
  });

  it("keeps staff and client sign-ins apart", async () => {
    const outcomes = await Promise.all([
      outcome("grasp-staff", googlePerson()),
      outcome("grasp-staff", entraPerson(acmeTenant, "grasp.test")),
      outcome("google", staffPerson()),
      outcome("microsoft", staffPerson()),
    ]);
    expect(outcomes).toStrictEqual([
      refused("tenant_mismatch"),
      refused("tenant_mismatch"),
      refused("tenant_mismatch"),
      refused("tenant_mismatch"),
    ]);
  });
});

describe("local development's stand-in for Entra and Google", () => {
  const localOrigin = "http://localhost:8787";
  const standInOrigin = "http://localhost:8788";
  /** Core's env on a local stack pointed at a stand-in at `standIn`. */
  const localEnv = (standIn = standInOrigin): Env => ({
    ...withSignIn({ origin: localOrigin }),
    DEV_IDP_ORIGIN: standIn,
  });

  it("signs someone in on a local stack through the stand-in it's pointed at", async () => {
    const standIn = createIdp(standInOrigin);
    vi.spyOn(globalThis, "fetch").mockImplementation(standIn.fetch);
    const coreEnv = localEnv();
    const person = entraPerson(acmeTenant);
    const session = await signedIn(standIn, "microsoft", person, {
      coreEnv,
      origin: localOrigin,
    });
    const { core } = await openRpc(session, { coreEnv, origin: localOrigin });
    try {
      using signedInAs = core.authenticate();
      await expect(signedInAs.whoami()).resolves.toMatchObject({
        email: person.email,
        role: "user",
      });
    } finally {
      core[Symbol.dispose]();
    }
  });

  it("signs Grasp's staff in with Google on a local stack through the same stand-in", async () => {
    const standIn = createIdp(standInOrigin);
    vi.spyOn(globalThis, "fetch").mockImplementation(standIn.fetch);
    const coreEnv = localEnv();
    const started = await startSignIn("grasp-staff", {
      coreEnv,
      origin: localOrigin,
    });
    expect(started.authorizationUrl.origin).toBe(standInOrigin);
    const session = await signedIn(standIn, "grasp-staff", staffPerson(), {
      coreEnv,
      origin: localOrigin,
    });
    const { core } = await openRpc(session, { coreEnv, origin: localOrigin });
    try {
      using signedInAs = core.authenticate();
      await expect(signedInAs.whoami()).resolves.toMatchObject({
        staff: true,
      });
    } finally {
      core[Symbol.dispose]();
    }
  });

  it("never sends a deployment's sign-in there, whatever the var says", async () => {
    const deployed: Env = { ...env, DEV_IDP_ORIGIN: standInOrigin };
    const started = await startSignIn("microsoft", { coreEnv: deployed });
    expect(started.authorizationUrl.origin).toBe(
      "https://login.microsoftonline.com"
    );
    const staff = await startSignIn("grasp-staff", { coreEnv: deployed });
    expect(staff.authorizationUrl.origin).toBe("https://accounts.google.com");
    // Its token and keys come from Microsoft too: the IdP here answers
    // Microsoft's URLs only.
    const session = await signedIn(idp, "microsoft", entraPerson(acmeTenant), {
      coreEnv: deployed,
    });
    await expect(whoami(session, deployed)).resolves.toMatchObject({
      staff: false,
    });
  });

  it("never trusts the stand-in's origin on a deployment, whatever the var says", async () => {
    const deployed: Env = { ...env, DEV_IDP_ORIGIN: standInOrigin };
    /**
     * Better Auth's answer to a browser starting a sign-in from `origin`,
     * back to `callbackURL`. The browser has a cookie for the site, as any
     * visitor does: Better Auth checks the origin of requests with one.
     */
    const started = async (origin: string, callbackURL: string) => {
      const response = await routed(
        "/api/auth/sign-in/sso",
        {
          method: "POST",
          headers: {
            origin,
            cookie: "visited=1",
            "content-type": "application/json",
          },
          body: JSON.stringify({ providerId: "microsoft", callbackURL }),
        },
        deployed
      );
      return response.status;
    };
    // A page on the stand-in's origin can't start one...
    await expect(started(standInOrigin, "/")).resolves.toBe(403);
    // ...nor can a sign-in be sent back there.
    await expect(
      started(clientOrigin, `${standInOrigin}/landing`)
    ).resolves.toBe(403);
    // The same sign-in from the client's own page, back to it, starts.
    await expect(started(clientOrigin, "/")).resolves.toBe(200);
  });

  it("never sends a local stack's sign-in to a stand-in off this machine", async () => {
    const started = await startSignIn("microsoft", {
      coreEnv: localEnv("https://idp.attacker.test"),
      origin: localOrigin,
    });
    expect(started.authorizationUrl.origin).toBe(
      "https://login.microsoftonline.com"
    );
  });
});
