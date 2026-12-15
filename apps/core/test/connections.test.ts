import {
  composioConsentText,
  composioKeyConsentText,
  connectErrors,
} from "@grasp-os/shared/connect";
import {
  readRelayRequest,
  relayStateValid,
  relayTarget,
} from "@grasp-os/shared/oauth-relay";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { requestGranted } from "./apps.ts";
import { allEvents } from "./audit-events.ts";
import { acmeCrmKey, hubspotLogo } from "./composio-api.ts";
import { consentCode, tokensFor } from "./connect-providers.ts";
import { mockIdp } from "./idp.ts";
import {
  logoDevDomain,
  logoDevPng,
  noLogoDomain,
  siteIconDomain,
  siteIconIco,
} from "./logo-dev-fake.ts";
import { addedConnector } from "./mail-connection.ts";
import { acmeTenant, clientOrigin, otherTenant } from "./sign-in-config.ts";
import {
  auditedDuring,
  openRpc,
  outcome,
  routed,
  signedInApi,
  signedInWithRole,
  withSignIn,
} from "./sign-in.ts";
import { connectDb } from "./test-env.ts";

// Connecting an account, through core: the person starts over `/rpc`, the
// provider (a stand-in for Entra behind the real connect) sends the browser
// back to core's callback, and core hands the rest to connect. Core never
// sees a token, and the callback attaches nothing to anyone but the person
// who started the flow, nor sends the browser anywhere but this origin.

const idp = mockIdp();

/** A signed-in person with their `connections` API. */
const person = async (role: "admin" | "user" = "user") => {
  const { session, userId, person: claims } = await signedInWithRole(idp, role);
  const { core } = await openRpc(session);
  return {
    session,
    userId,
    // Their own Microsoft account: the Entra object ID they sign in with.
    oid: String(claims.oid),
    name: String(claims.name),
    connections: core.authenticate().connections,
    members: core.authenticate().members,
  };
};

/** The provider sending `session`'s browser back to core. */
const backFromProvider = async (
  session: string | undefined,
  query: Record<string, string>,
  coreEnv: Env = env
): Promise<Response> =>
  await routed(
    `/api/connections/callback?${new URLSearchParams(query).toString()}`,
    { headers: session === undefined ? {} : { cookie: session } },
    coreEnv
  );

/** Calls `method` on connect's binding, as any code in core could. */
const askConnect = async (
  method: string,
  ...args: unknown[]
): Promise<unknown> => {
  const target: unknown = Reflect.get(env.CONNECT, method);
  if (typeof target !== "function") {
    throw new TypeError(`No method ${method}`);
  }
  return await Reflect.apply(target, env.CONNECT, args);
};

const subject = () => `oid-${crypto.randomUUID()}`;

/**
 * Takes connectors `ids`, which a test added, out of connect's database
 * again, so the catalog later tests read is as they expect.
 */
const removeConnectors = async (ids: readonly string[]): Promise<void> => {
  await connectDb().batch(
    ids.flatMap((id) => [
      connectDb().prepare("DELETE FROM connectors WHERE id = ?").bind(id),
      connectDb()
        .prepare(
          "DELETE FROM connector_versions WHERE connector = ? AND number IS NULL"
        )
        .bind(id),
    ])
  );
};

/** The status core answers `session`'s browser for connector `id`'s logo. */
const logoStatusOf = async (id: string, session: string): Promise<number> => {
  const response = await routed(`/api/catalog/logos/connector/${id}`, {
    headers: { cookie: session },
  });
  return response.status;
};

describe("connecting an account", () => {
  it("goes from the person's browser through the provider and back, and the connection is active", async () => {
    const anna = await person();
    const account = anna.oid;
    const { url } = await anna.connections.start({
      provider: "microsoft",
      scope: "personal",
      returnTo: "/connectors?tab=mine",
    });
    const authorization = new URL(url);
    const response = await backFromProvider(anna.session, {
      code: consentCode(authorization, acmeTenant, account),
      state: authorization.searchParams.get("state") ?? "",
    });
    const [connection] = await anna.connections.list();
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      `${clientOrigin}/connectors?tab=mine&connection=${connection?.id}`
    );
    expect({
      cache: response.headers.get("cache-control"),
      referrer: response.headers.get("referrer-policy"),
    }).toStrictEqual({ cache: "no-store", referrer: "no-referrer" });
    expect(connection).toMatchObject({
      provider: "microsoft",
      name: "Microsoft 365",
      scope: "personal",
      status: "active",
      ownerUserId: anna.userId,
      accountName: `${account}@acme.test`,
      connectedBy: anna.userId,
      connectedByName: anna.name,
    });
    // Only a Composio connection has tools the admin allowed.
    expect(connection).not.toHaveProperty("tools");
  });

  it("never hands core a token, nor logs the code", async () => {
    const lines: string[] = [];
    vi.spyOn(console, "info").mockImplementation((...args: unknown[]) => {
      lines.push(JSON.stringify(args));
    });
    const anna = await person();
    const account = anna.oid;
    const { url } = await anna.connections.start({
      provider: "microsoft",
      scope: "personal",
    });
    const authorization = new URL(url);
    const code = consentCode(authorization, acmeTenant, account);
    const response = await backFromProvider(anna.session, {
      code,
      state: authorization.searchParams.get("state") ?? "",
    });
    const listed = await anna.connections.list();
    const seen = JSON.stringify([
      url,
      response.headers.get("location"),
      listed,
      lines,
    ]);
    expect(
      [...tokensFor(account), code].filter((secret) => seen.includes(secret))
    ).toStrictEqual([]);
    // Nor can core ask connect for one: no RPC method returns a token.
    const connectionId = listed[0]?.id;
    const asked = await Promise.all(
      ["accessTokenFor", "revocableToken", "openTokens"].map(
        async (method) => await outcome(askConnect(method, connectionId))
      )
    );
    expect(asked.filter((result) => result === "ok")).toStrictEqual([]);
  });

  it("attaches nothing when someone else's browser comes back with the flow (login swap)", async () => {
    const anna = await person();
    const mallory = await person();
    // Mallory starts, consents with her own account, and gets Anna to open
    // the callback URL: it arrives with Anna's session on Mallory's flow.
    const { url } = await mallory.connections.start({
      provider: "microsoft",
      scope: "personal",
    });
    const authorization = new URL(url);
    const query = {
      code: consentCode(authorization, acmeTenant, mallory.oid),
      state: authorization.searchParams.get("state") ?? "",
    };
    const response = await backFromProvider(anna.session, query);
    expect(response.headers.get("location")).toBe(
      `${clientOrigin}/connectors?connectionError=connection.flow_invalid`
    );
    // The flow is spent: Mallory can't finish it either.
    const again = await backFromProvider(mallory.session, query);
    expect(again.headers.get("location")).toBe(
      `${clientOrigin}/connectors?connectionError=connection.flow_invalid`
    );
    await expect(
      Promise.all([anna.connections.list(), mallory.connections.list()])
    ).resolves.toStrictEqual([
      expect.not.arrayContaining([
        expect.objectContaining({ scope: "personal" }),
      ]),
      expect.not.arrayContaining([
        expect.objectContaining({ scope: "personal" }),
      ]),
    ]);
  });

  it("finishes nothing without a session, and spends the flow", async () => {
    const anna = await person();
    const { url } = await anna.connections.start({
      provider: "microsoft",
      scope: "personal",
    });
    const authorization = new URL(url);
    const query = {
      code: consentCode(authorization, acmeTenant, anna.oid),
      state: authorization.searchParams.get("state") ?? "",
    };
    const response = await backFromProvider(undefined, query);
    expect(response.headers.get("location")).toBe(
      `${clientOrigin}/connectors?connectionError=auth.unauthenticated`
    );
    // The same URL, brought back later with a session, finishes nothing.
    const later = await backFromProvider(anna.session, query);
    expect(later.headers.get("location")).toBe(
      `${clientOrigin}/connectors?connectionError=connection.flow_invalid`
    );
    await expect(anna.connections.list()).resolves.toStrictEqual([]);
  });

  it("refuses an account from another tenant", async () => {
    const anna = await person();
    const { url } = await anna.connections.start({
      provider: "microsoft",
      scope: "personal",
    });
    const authorization = new URL(url);
    const response = await backFromProvider(anna.session, {
      code: consentCode(authorization, otherTenant, subject()),
      state: authorization.searchParams.get("state") ?? "",
    });
    expect(response.headers.get("location")).toBe(
      `${clientOrigin}/connectors?connectionError=connection.wrong_account`
    );
  });

  it("returns a sign-in the setup started, and the provider refused, to that step with why", async () => {
    const anna = await person();
    const { url } = await anna.connections.start({
      provider: "microsoft",
      scope: "personal",
      returnTo: "/setup?step=company",
    });
    const authorization = new URL(url);
    const refused = await backFromProvider(anna.session, {
      error: "access_denied",
      state: authorization.searchParams.get("state") ?? "",
    });
    expect(refused.headers.get("location")).toBe(
      `${clientOrigin}/setup?step=company&connectionError=connection.provider_refused`
    );
  });

  it("returns a failed sign-in to where it started only for the person who started it", async () => {
    const anna = await person();
    const mallory = await person();
    const { url } = await mallory.connections.start({
      provider: "microsoft",
      scope: "personal",
      returnTo: "/setup?step=sources",
    });
    const authorization = new URL(url);
    const swapped = await backFromProvider(anna.session, {
      error: "access_denied",
      state: authorization.searchParams.get("state") ?? "",
    });
    expect(swapped.headers.get("location")).toBe(
      `${clientOrigin}/connectors?connectionError=connection.flow_invalid`
    );
  });

  it("returns a failed sign-in started elsewhere to the Integrations page", async () => {
    const anna = await person();
    const { url } = await anna.connections.start({
      provider: "microsoft",
      scope: "personal",
      returnTo: "/connectors/microsoft",
    });
    const authorization = new URL(url);
    const refused = await backFromProvider(anna.session, {
      error: "access_denied",
      state: authorization.searchParams.get("state") ?? "",
    });
    expect(refused.headers.get("location")).toBe(
      `${clientOrigin}/connectors?connectionError=connection.provider_refused`
    );
  });

  it("sends the browser back only to a path on this origin", async () => {
    const anna = await person();
    const elsewhere = [
      "//evil.test/integrations",
      "/.//evil.test",
      "/\\evil.test",
      "/\t/evil.test",
      "https://evil.test/",
      "mailto:someone@evil.test",
      "/connectors#fragment",
      `/${"a".repeat(600)}`,
    ];
    const refused = await Promise.all(
      elsewhere.map(
        async (returnTo) =>
          await outcome(
            anna.connections.start({
              provider: "microsoft",
              scope: "personal",
              returnTo,
            })
          )
      )
    );
    expect(refused).toStrictEqual(elsewhere.map(() => "connection.invalid"));
  });

  it("refuses someone else's account as a personal connection", async () => {
    const anna = await person();
    const { url } = await anna.connections.start({
      provider: "microsoft",
      scope: "personal",
    });
    const authorization = new URL(url);
    const response = await backFromProvider(anna.session, {
      code: consentCode(authorization, acmeTenant, subject()),
      state: authorization.searchParams.get("state") ?? "",
    });
    expect(response.headers.get("location")).toBe(
      `${clientOrigin}/connectors?connectionError=connection.not_own_account`
    );
  });

  it("is refused for a suite whose connector the catalog doesn't list, as for a connector it doesn't", async () => {
    const { session } = await signedInWithRole(idp, "user");
    // Connect as a release would be whose suite's connector the catalog
    // leaves out: it lists no tools of any entry.
    const unlisted: Env = {
      ...env,
      CONNECT: new Proxy(env.CONNECT, {
        get: (target, name): unknown => {
          if (name === "catalogTools") {
            return async (): Promise<never> => {
              await Promise.resolve();
              throw connectErrors.create("connect.catalog_entry_not_found");
            };
          }
          const value: unknown = Reflect.get(target, name);
          // An RPC stub's method, called on the stub: never its `bind`,
          // which the stub would take for a method of connect's.
          return typeof value === "function"
            ? (...args: unknown[]): unknown =>
                Reflect.apply(value, target, args)
            : value;
        },
      }),
    };
    const { core } = await openRpc(session, { coreEnv: unlisted });
    const { connections } = core.authenticate();
    await expect(
      Promise.all([
        outcome(
          connections.start({ provider: "microsoft", scope: "personal" })
        ),
        outcome(connections.start({ provider: "linear", scope: "personal" })),
      ])
    ).resolves.toStrictEqual(["connection.invalid", "connection.invalid"]);
  });

  it("of a shared account is for admins only", async () => {
    const [user, admin] = await Promise.all([person(), person("admin")]);
    const started = await Promise.all(
      [user, admin].map(
        async ({ connections }) =>
          await outcome(
            connections.start({ provider: "microsoft", scope: "shared" })
          )
      )
    );
    expect(started).toStrictEqual(["role.forbidden", "ok"]);
  });

  it("can be undone: disconnecting stops the connection", async () => {
    const anna = await person();
    const { url } = await anna.connections.start({
      provider: "microsoft",
      scope: "personal",
    });
    const authorization = new URL(url);
    await backFromProvider(anna.session, {
      code: consentCode(authorization, acmeTenant, anna.oid),
      state: authorization.searchParams.get("state") ?? "",
    });
    const [connection] = await anna.connections.list();
    const bob = await person();
    await expect(
      outcome(bob.connections.disconnect(connection?.id ?? ""))
    ).resolves.toBe("connect.connection_not_found");
    await expect(
      anna.connections.disconnect(connection?.id ?? "")
    ).resolves.toStrictEqual({ revoked: false });
    await expect(anna.connections.list()).resolves.toStrictEqual([]);
  });
});

describe("connecting an account in relay mode", () => {
  const hostedOrigin = "https://acme.joingrasp.app";
  const relayOrigin = "https://auth.joingrasp.app";
  const relayEnv = withSignIn({
    origin: hostedOrigin,
    callbackOrigin: relayOrigin,
  });

  it("goes from the person's browser through the provider, the relay and back to this client, and the connection is active", async () => {
    const { session, person: claims } = await signedInWithRole(idp, "user");
    const { core } = await openRpc(session, {
      origin: hostedOrigin,
      coreEnv: relayEnv,
    });
    const { url } = await core.authenticate().connections.start({
      provider: "microsoft",
      scope: "personal",
      returnTo: "/connectors",
    });
    const authorization = new URL(url);
    // The provider sends the browser to the relay, with the code for the
    // flow's state; the router checks this client signed it, with the
    // secret it derives for it (core's ROUTER_SECRET), and sends it on.
    const returned = new URL(`${relayOrigin}/callback/connections`);
    returned.searchParams.set(
      "code",
      consentCode(authorization, acmeTenant, String(claims.oid))
    );
    returned.searchParams.set(
      "state",
      authorization.searchParams.get("state") ?? ""
    );
    const relayed = readRelayRequest(returned, "production");
    const signed =
      relayed !== null && (await relayStateValid(env.ROUTER_SECRET, relayed));
    const onward = new URL(
      relayed === null ? hostedOrigin : relayTarget(returned, relayed)
    );
    const response = await backFromProvider(
      session,
      Object.fromEntries(onward.searchParams),
      relayEnv
    );
    const listed = await core.authenticate().connections.list();

    expect({
      redirect: authorization.searchParams.get("redirect_uri"),
      signed,
      onward: `${onward.origin}${onward.pathname}`,
      status: response.status,
      location: response.headers.get("location"),
      connection: listed[0]?.status,
    }).toStrictEqual({
      redirect: `${relayOrigin}/callback/connections`,
      signed: true,
      onward: `${hostedOrigin}/api/connections/callback`,
      status: 303,
      location: `${hostedOrigin}/connectors?connection=${listed[0]?.id}`,
      connection: "active",
    });
  });
});

/** Someone signed in's `connections`. */
const userConnections = async () => {
  const { session } = await signedInWithRole(idp, "user");
  const { core } = await openRpc(session);
  return await core.authenticate().connections;
};

describe("the catalog", () => {
  it("lists Composio's toolkits next to the native providers, each toolkit described, in one of Grasp's groups, and saying whose sign-in app it takes", async () => {
    const connections = await userConnections();
    const { entries, composio } = await connections.catalog();
    expect(composio).toBe("listed");
    expect(
      entries.map(({ source, id, description, group, auth }) => ({
        entry: `${source}:${id}`,
        description,
        group,
        auth,
      }))
    ).toStrictEqual([
      // Connect's sample apps that sign in with a key or a login, among the
      // suites by how many tools each has (login-apps.test.ts,
      // server-address-apps.test.ts).
      {
        entry: "native:pipedrive",
        description: null,
        group: "Other",
        auth: "key",
      },
      {
        entry: "native:microsoft",
        description: null,
        group: "Email and calendar",
        auth: "managed",
      },
      {
        entry: "native:google",
        description: null,
        group: "Email and calendar",
        auth: "managed",
      },
      {
        entry: "native:sample-login",
        description: null,
        group: "Other",
        auth: "key",
      },
      {
        entry: "native:sample-deals",
        description: null,
        group: "Other",
        auth: "key",
      },
      {
        entry: "native:sample-key",
        description: null,
        group: "Other",
        auth: "key",
      },
      {
        entry: "native:sample-host",
        description: null,
        group: "Other",
        auth: "key",
      },
      {
        entry: "native:sample-login-host",
        description: null,
        group: "Other",
        auth: "key",
      },
      {
        entry: "connector:canva",
        description: null,
        group: "Design and media",
        auth: "managed",
      },
      {
        entry: "connector:linear",
        description: null,
        group: "Projects and tasks",
        auth: "managed",
      },
      {
        entry: "connector:notion",
        description: null,
        group: "Files and documents",
        auth: "managed",
      },
      {
        entry: "connector:sentry",
        description: null,
        group: "Developer tools",
        auth: "managed",
      },
      {
        entry: "composio:hubspot",
        description:
          "HubSpot is a CRM platform for marketing, sales and service.",
        group: "CRM",
        auth: "managed",
      },
      {
        entry: "composio:acme_erp",
        description: null,
        group: "Other",
        auth: "own",
      },
      {
        entry: "composio:acme_crm",
        description: null,
        group: "CRM",
        auth: "key",
      },
      // The toolkits of the tests' mail connections (test/composio-api.ts).
      {
        entry: "composio:mail",
        description: null,
        group: "Other",
        auth: "managed",
      },
      {
        entry: "composio:mail_own",
        description: null,
        group: "Other",
        auth: "managed",
      },
      {
        entry: "composio:crm",
        description: null,
        group: "Other",
        auth: "managed",
      },
      {
        entry: "composio:bulk",
        description: null,
        group: "Other",
        auth: "managed",
      },
      {
        entry: "composio:web",
        description: null,
        group: "Other",
        auth: "managed",
      },
    ]);
  });

  it("serves an entry's logo from the deployment's own origin, running none of its script", async () => {
    const { session } = await signedInWithRole(idp, "user");
    const { core } = await openRpc(session);
    const { entries } = await core.authenticate().connections.catalog();
    const logo = entries.find(({ id }) => id === "hubspot")?.logo ?? "";
    const response = await routed(logo, { headers: { cookie: session } });
    expect({
      logo,
      status: response.status,
      type: response.headers.get("content-type"),
      sniffing: response.headers.get("x-content-type-options"),
      body: await response.text(),
    }).toStrictEqual({
      logo: "/api/catalog/logos/composio/hubspot",
      status: 200,
      type: "image/svg+xml",
      sniffing: "nosniff",
      body: hubspotLogo,
    });
    // Opened on its own, the SVG runs nothing, with no origin of its own.
    const policy = response.headers.get("content-security-policy") ?? "";
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("sandbox");
    expect(policy).not.toContain("script-src");
  });

  it("serves a logo only to someone signed in, and none for an entry without one", async () => {
    const { session } = await signedInWithRole(idp, "user");
    const statuses = await Promise.all(
      [
        ["/api/catalog/logos/composio/hubspot", undefined],
        ["/api/catalog/logos/native/microsoft", session],
        ["/api/catalog/logos/composio/nobody", session],
        ["/api/catalog/logos/elsewhere/hubspot", session],
        ["/api/catalog/logos/composio/hub%2Fspot", session],
      ].map(async ([path = "", cookie]) => {
        const response = await routed(
          path,
          cookie === undefined ? {} : { headers: { cookie } }
        );
        return response.status;
      })
    );
    expect(statuses).toStrictEqual([401, 404, 404, 404, 404]);
  });

  it("serves a URL-made connector's logo from logo.dev, by its server's domain, to someone signed in", async () => {
    const id = await addedConnector(
      "vendor-logos",
      "Vendor",
      `https://acme-mna.mcp.${logoDevDomain}/mcp`
    );
    const { session, connections } = await person();
    const { entries } = await connections.catalog();
    const logo = entries.find((entry) => entry.id === id)?.logo ?? "";
    const signedOut = await routed(logo);
    const response = await routed(logo, { headers: { cookie: session } });
    const body = new Uint8Array(await response.arrayBuffer());
    await removeConnectors([id]);
    expect({
      logo,
      signedOut: signedOut.status,
      status: response.status,
      type: response.headers.get("content-type"),
      sniffing: response.headers.get("x-content-type-options"),
      caching: response.headers.get("cache-control"),
      readBy: response.headers.get("cross-origin-resource-policy"),
      body: btoa(String.fromCodePoint(...body)),
    }).toStrictEqual({
      logo: `/api/catalog/logos/connector/${id}`,
      signedOut: 401,
      status: 200,
      type: "image/png",
      sniffing: "nosniff",
      caching: "private, max-age=86400",
      readBy: "same-origin",
      body: logoDevPng,
    });
    const policy = response.headers.get("content-security-policy") ?? "";
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("sandbox");
  });

  it("serves the icon of its server's website where logo.dev has none", async () => {
    const id = await addedConnector(
      "site-icon",
      "Site icon",
      `https://mcp.${siteIconDomain}/mcp`
    );
    const { session } = await person();
    const response = await routed(`/api/catalog/logos/connector/${id}`, {
      headers: { cookie: session },
    });
    const body = new Uint8Array(await response.arrayBuffer());
    await removeConnectors([id]);
    expect({
      status: response.status,
      type: response.headers.get("content-type"),
      sniffing: response.headers.get("x-content-type-options"),
      body: btoa(String.fromCodePoint(...body)),
    }).toStrictEqual({
      status: 200,
      type: "image/x-icon",
      sniffing: "nosniff",
      body: siteIconIco,
    });
  });

  it("serves no logo of a connector hidden from someone, nor of one neither logo.dev nor its website has one for", async () => {
    const hidden = await addedConnector(
      "vendor-logos-hidden",
      "Hidden vendor",
      `https://mcp.${logoDevDomain}/hidden/mcp`
    );
    const unknown = await addedConnector(
      "unknown-vendor",
      "Unknown vendor",
      `https://mcp.${noLogoDomain}/mcp`
    );
    const admin = await person("admin");
    const member = await person();
    await admin.connections.setOffered("connector", hidden, false);
    const statuses = {
      hiddenToMember: await logoStatusOf(hidden, member.session),
      hiddenToAdmin: await logoStatusOf(hidden, admin.session),
      noLogo: await logoStatusOf(unknown, member.session),
    };
    await admin.connections.setOffered("connector", hidden, true);
    await removeConnectors([hidden, unknown]);
    expect(statuses).toStrictEqual({
      hiddenToMember: 404,
      hiddenToAdmin: 200,
      noLogo: 404,
    });
  });
});

/** An admin's `connections`. */
const signedInAdmin = async () => {
  const { session, userId } = await signedInWithRole(idp, "admin");
  const { core } = await openRpc(session);
  return {
    session,
    userId,
    coreEnv: env,
    connections: core.authenticate().connections,
  };
};

describe("connecting a Composio toolkit", () => {
  const request = {
    toolkit: "hubspot",
    // Each tool by name, or with the admin's rule for it.
    tools: [
      { name: "HUBSPOT_LIST_CONTACTS", read: true },
      "HUBSPOT_CREATE_CONTACT",
    ],
    consent: composioConsentText,
    returnTo: "/connectors?tab=shared",
  };

  it("goes from the admin's consent through Composio and back, to one shared connection", async () => {
    const admin = await signedInAdmin();
    const { url } = await admin.connections.connectToolkit(request);
    // Composio sends the browser straight back to the callback it was
    // given, with its own query appended.
    const response = await backFromProvider(
      admin.session,
      Object.fromEntries(new URL(url).searchParams),
      admin.coreEnv
    );
    const listed = await admin.connections.list();
    const connection = listed.find(({ provider }) => provider === "hubspot");
    expect(response.headers.get("location")).toBe(
      `${clientOrigin}/connectors?tab=shared&connection=${connection?.id}`
    );
    // What the admin consented to: by them, for exactly these tools.
    expect(connection).toMatchObject({
      source: "composio",
      scope: "shared",
      connectedBy: admin.userId,
      tools: ["HUBSPOT_LIST_CONTACTS", "HUBSPOT_CREATE_CONTACT"],
    });
  });

  it("names why Composio's flow was refused and the release that refused it, for support, and nothing else", async () => {
    const admin = await signedInAdmin();
    const { url } = await admin.connections.connectToolkit(request);
    const response = await backFromProvider(
      admin.session,
      { ...Object.fromEntries(new URL(url).searchParams), status: "failed" },
      {
        ...admin.coreEnv,
        PLATFORM_CHANGE: JSON.stringify({
          by: "rollout",
          what: "release",
          release: "26.11.900",
          at: new Date().toISOString(),
        }),
      }
    );
    const location = new URL(response.headers.get("location") ?? "");
    expect({
      path: location.pathname,
      query: Object.fromEntries(
        [...location.searchParams].filter(
          ([name]) => name !== "connectionVersion"
        )
      ),
    }).toStrictEqual({
      path: "/connectors",
      query: {
        connectionError: "connection.provider_refused",
        connectionReason: "redirect_said_failed",
        connectionRelease: "26.11.900",
      },
    });
  });

  it("names nothing for support to someone not signed in, nor for a callback without a state", async () => {
    const coreEnv = {
      ...env,
      PLATFORM_CHANGE: JSON.stringify({
        by: "rollout",
        what: "release",
        release: "26.11.900",
        at: new Date().toISOString(),
      }),
    };
    const responses = await Promise.all([
      backFromProvider(undefined, { state: "s".repeat(43) }, coreEnv),
      backFromProvider(undefined, {}, coreEnv),
    ]);
    expect(
      responses.map((response) => [
        ...new URL(response.headers.get("location") ?? "").searchParams.keys(),
      ])
    ).toStrictEqual([["connectionError"], ["connectionError"]]);
  });

  it("names the release and why with a start connect refused, for the page to show", async () => {
    const { session } = await signedInWithRole(idp, "admin");
    const coreEnv = {
      ...env,
      PLATFORM_CHANGE: JSON.stringify({
        by: "rollout",
        what: "release",
        release: "26.11.900",
        at: new Date().toISOString(),
      }),
    };
    const { core } = await openRpc(session, { coreEnv });
    const refused = await core
      .authenticate()
      .connections.connectToolkit({
        ...request,
        toolkit: "acme_erp",
        tools: ["ACME_ERP_LIST_ORDERS"],
      })
      .then(() => {})
      .catch((error: unknown) => error);
    expect(refused).toMatchObject({
      code: "connection.own_auth_required",
      details: { release: "26.11.900" },
    });
  });

  it("leaves out an empty or overlong hint on Composio's redirect, and still connects", async () => {
    const admin = await signedInAdmin();
    const { url } = await admin.connections.connectToolkit(request);
    const response = await backFromProvider(
      admin.session,
      {
        ...Object.fromEntries(new URL(url).searchParams),
        status: "",
        connected_account_id: "a".repeat(10_000),
      },
      admin.coreEnv
    );
    expect(response.headers.get("location")).toMatch(
      /^[^?]+\?tab=shared&connection=[^&]+$/u
    );
  });

  it("is refused for a toolkit Composio holds no app for, connecting nothing", async () => {
    const admin = await signedInAdmin();
    await expect(
      outcome(
        admin.connections.connectToolkit({
          ...request,
          toolkit: "acme_erp",
          tools: ["ACME_ERP_LIST_ORDERS"],
        })
      )
    ).resolves.toBe("connection.own_auth_required");
    // Recorded in the deployment's one log, as connect records it.
    const events = await allEvents();
    expect(
      events.filter(
        ({ action, actor, detail }) =>
          action === "connection.connect" &&
          actor?.type === "person" &&
          actor.userId === admin.userId &&
          detail.provider === "acme_erp"
      )
    ).toMatchObject([
      {
        source: "connect",
        detail: { outcome: "refused", reason: "connection.own_auth_required" },
      },
    ]);
  });

  it("connects a toolkit that takes a key from Grasp's own form, and sends the browser back to its page here", async () => {
    const admin = await signedInAdmin();
    await expect(
      admin.connections.keyFields("acme_crm")
    ).resolves.toMatchObject([
      { name: "generic_api_key", label: "API key", secret: true },
    ]);
    const wrong = await outcome(
      admin.connections.connectToolkitWithKey({
        toolkit: "acme_crm",
        tools: ["ACME_CRM_LIST_DEALS"],
        consent: composioKeyConsentText,
        values: { generic_api_key: "not-the-key" },
        returnTo: "/connectors/composio:acme_crm",
      })
    );
    const { url } = await admin.connections.connectToolkitWithKey({
      toolkit: "acme_crm",
      tools: ["ACME_CRM_LIST_DEALS"],
      consent: composioKeyConsentText,
      values: { generic_api_key: acmeCrmKey },
      returnTo: "/connectors/composio:acme_crm",
    });
    const listed = await admin.connections.list();
    const connection = listed.find(({ provider }) => provider === "acme_crm");
    expect({ wrong, url, connection }).toMatchObject({
      wrong: "connection.key_rejected",
      url: `${clientOrigin}/connectors/composio:acme_crm?connection=${connection?.id}`,
      connection: {
        source: "composio",
        scope: "shared",
        connectedBy: admin.userId,
        tools: ["ACME_CRM_LIST_DEALS"],
      },
    });
    expect(JSON.stringify(await allEvents())).not.toContain(acmeCrmKey);
  });

  it("sends the browser back nowhere but this origin", async () => {
    const admin = await signedInAdmin();
    await expect(
      outcome(
        admin.connections.connectToolkit({
          ...request,
          returnTo: "//evil.test/integrations",
        })
      )
    ).resolves.toBe("connection.invalid");
  });
});

/** The catalog `connections` lists, each entry as `source:id`. */
const listed = async (connections: {
  catalog: () => Promise<{ entries: { source: string; id: string }[] }>;
}): Promise<string[]> => {
  const { entries } = await connections.catalog();
  return entries.map(({ source, id }) => `${source}:${id}`);
};

describe("offering catalog entries", () => {
  const toolkitRequest = {
    toolkit: "hubspot",
    tools: ["HUBSPOT_LIST_CONTACTS"],
    consent: composioConsentText,
  };

  it("hides an entry from everyone but admins, refuses and records starting it, keeps what is connected, and offers it again", async () => {
    const admin = await person("admin");
    const anna = await person();
    // Connected before it is hidden.
    const { url } = await admin.connections.connectToolkit(toolkitRequest);
    const back = await backFromProvider(
      admin.session,
      Object.fromEntries(new URL(url).searchParams)
    );
    const connectionId =
      new URL(
        back.headers.get("location") ?? "",
        clientOrigin
      ).searchParams.get("connection") ?? "";
    const hidden = await auditedDuring(async () => {
      await admin.connections.setOffered("native", "google", false);
      await admin.connections.setOffered("composio", "hubspot", false);
      // Hiding what is hidden changes nothing, and records nothing.
      await admin.connections.setOffered("native", "google", false);
    });
    const { entries } = await admin.connections.catalog();
    expect({
      admin: entries.map(({ id, offered }) => `${id}:${offered}`),
      anna: await listed(anna.connections),
    }).toStrictEqual({
      admin: [
        "pipedrive:true",
        "microsoft:true",
        "google:false",
        "sample-login:true",
        "sample-deals:true",
        "sample-key:true",
        "sample-host:true",
        "sample-login-host:true",
        "canva:true",
        "linear:true",
        "notion:true",
        "sentry:true",
        "hubspot:false",
        "acme_erp:true",
        "acme_crm:true",
        "mail:true",
        "mail_own:true",
        "crm:true",
        "bulk:true",
        "web:true",
      ],
      anna: [
        "native:pipedrive",
        "native:microsoft",
        "native:sample-login",
        "native:sample-deals",
        "native:sample-key",
        "native:sample-host",
        "native:sample-login-host",
        "connector:canva",
        "connector:linear",
        "connector:notion",
        "connector:sentry",
        "composio:acme_erp",
        "composio:acme_crm",
        "composio:mail",
        "composio:mail_own",
        "composio:crm",
        "composio:bulk",
        "composio:web",
      ],
    });
    const refused = await auditedDuring(async () => {
      await expect(
        outcome(
          anna.connections.start({ provider: "google", scope: "personal" })
        )
      ).resolves.toBe("connection.not_offered");
      // Admins included: hidden is hidden, until an admin offers it again.
      await expect(
        outcome(admin.connections.connectToolkit(toolkitRequest))
      ).resolves.toBe("connection.not_offered");
    });
    // What was connected goes on: still active, and an App is still asked
    // for it and granted it.
    const builder = await signedInApi(idp, "builder");
    const { id: app } = await builder.api.apps.create({ name: "CRM" });
    const granted = await requestGranted(idp, builder, {
      subject: { type: "app", appId: app },
      object: { type: "connection", connectionId },
      actions: ["HUBSPOT_LIST_CONTACTS"],
      binding: "HUBSPOT",
    });
    const [connected, asked] = await Promise.all([
      admin.connections.list(),
      builder.api.permissions.list({ type: "app", appId: app }),
    ]);
    expect({
      connection: connected.find(({ id }) => id === connectionId)?.status,
      permissions: asked.map(({ id, status }) => ({ id, status })),
    }).toStrictEqual({
      connection: "active",
      permissions: [{ id: granted, status: "active" }],
    });
    const offered = await auditedDuring(async () => {
      await admin.connections.setOffered("native", "google", true);
      await admin.connections.setOffered("composio", "hubspot", true);
    });
    const byAdmin = { type: "person", userId: admin.userId };
    expect(
      [...hidden, ...refused, ...offered].map(({ actor, action, detail }) => ({
        actor,
        action,
        detail,
      }))
    ).toStrictEqual([
      {
        actor: byAdmin,
        action: "connection.offer_changed",
        detail: { source: "native", provider: "google", offered: false },
      },
      {
        actor: byAdmin,
        action: "connection.offer_changed",
        detail: { source: "composio", provider: "hubspot", offered: false },
      },
      {
        actor: { type: "person", userId: anna.userId },
        action: "connection.connect",
        detail: {
          source: "native",
          provider: "google",
          scope: "personal",
          outcome: "refused",
          reason: "connection.not_offered",
        },
      },
      {
        actor: byAdmin,
        action: "connection.connect",
        detail: {
          source: "composio",
          provider: "hubspot",
          scope: "shared",
          outcome: "refused",
          reason: "connection.not_offered",
        },
      },
      {
        actor: byAdmin,
        action: "connection.offer_changed",
        detail: { source: "native", provider: "google", offered: true },
      },
      {
        actor: byAdmin,
        action: "connection.offer_changed",
        detail: { source: "composio", provider: "hubspot", offered: true },
      },
    ]);
    await expect(listed(anna.connections)).resolves.toStrictEqual([
      "native:pipedrive",
      "native:microsoft",
      "native:google",
      "native:sample-login",
      "native:sample-deals",
      "native:sample-key",
      "native:sample-host",
      "native:sample-login-host",
      "connector:canva",
      "connector:linear",
      "connector:notion",
      "connector:sentry",
      "composio:hubspot",
      "composio:acme_erp",
      "composio:acme_crm",
      "composio:mail",
      "composio:mail_own",
      "composio:crm",
      "composio:bulk",
      "composio:web",
    ]);
    await expect(
      outcome(admin.connections.connectToolkit(toolkitRequest))
    ).resolves.toBe("ok");
  });

  it("keeps a hidden entry's tools from everyone but admins, as for an entry there isn't", async () => {
    const admin = await person("admin");
    const anna = await person();
    await admin.connections.setOffered("native", "google", false);
    await admin.connections.setOffered("composio", "hubspot", false);
    const hidden = await Promise.all(
      [anna, admin].flatMap(({ connections }) => [
        outcome(connections.catalogTools("native", "google")),
        outcome(connections.catalogTools("composio", "hubspot")),
      ])
    );
    await admin.connections.setOffered("native", "google", true);
    await admin.connections.setOffered("composio", "hubspot", true);
    expect(hidden).toStrictEqual([
      "connect.catalog_entry_not_found",
      "connect.catalog_entry_not_found",
      "ok",
      "ok",
    ]);
    await expect(
      anna.connections.catalogTools("composio", "hubspot")
    ).resolves.toHaveLength(4);
  });

  it("is changed by the organization's admins only, and only for entries there can be", async () => {
    const admin = await person("admin");
    const anna = await person();
    await expect(
      Promise.all([
        outcome(anna.connections.setOffered("native", "microsoft", false)),
        outcome(admin.connections.setOffered("native", "hubspot", false)),
        outcome(admin.connections.setOffered("composio", "Not A Slug", false)),
        // A slug, but of no toolkit Composio lists: a typo hides nothing.
        outcome(admin.connections.setOffered("composio", "hubsopt", false)),
        // SAFETY: a source no catalog has, as a client could send it.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
        outcome(admin.connections.setOffered("other" as never, "x", false)),
      ])
    ).resolves.toStrictEqual([
      "role.forbidden",
      "connection.invalid",
      "connection.invalid",
      "connection.invalid",
      "connection.invalid",
    ]);
    const { entries } = await admin.connections.catalog();
    expect(entries.every(({ offered }) => offered)).toBeTruthy();
  });
});

describe("the revokes to make by hand", () => {
  it("shows the company's admins a stuck revoke of a personal connection by its owner's name, and nobody else", async () => {
    const admin = await person("admin");
    const owner = await person();
    const connectionId = `connection-${crypto.randomUUID()}`;
    const now = Date.now();
    // As connect leaves a revoke its provider kept refusing for a day.
    await connectDb().batch([
      connectDb()
        .prepare(
          "INSERT INTO connections (id, provider, scope, owner_user_id, status, server_kind, server, account_id, account_email, created_at, updated_at) VALUES (?, 'sample-oauth', 'personal', ?, 'disconnected', 'native', 'sample-oauth', ?, ?, ?, ?)"
        )
        .bind(
          connectionId,
          owner.userId,
          `acct-${connectionId}`,
          "their@app.test",
          now,
          now
        ),
      connectDb()
        .prepare(
          "INSERT INTO token_revocations (id, connection_id, sealed, reason, attempts, retry_at, created_at) VALUES (?, ?, 'sealed', 'disconnected', 9, ?, ?)"
        )
        .bind(crypto.randomUUID(), connectionId, now + 3_600_000, now),
    ]);

    const toDo = await admin.connections.revocationsByHand();
    const theirs = toDo.filter((each) => each.connectionId === connectionId);
    const user = await outcome(owner.connections.revocationsByHand());
    // Removed, they keep their name, but are no longer here to remove it.
    await admin.members.remove(owner.userId);
    const later = await admin.connections.revocationsByHand();

    expect({
      theirs,
      address: JSON.stringify(theirs).includes("their@app.test"),
      user,
      removed: later
        .filter((each) => each.connectionId === connectionId)
        .map(({ ownerName, ownerIsMember }) => ({ ownerName, ownerIsMember })),
    }).toMatchObject({
      theirs: [
        {
          state: "stuck",
          ownerUserId: owner.userId,
          ownerName: owner.name,
          ownerIsMember: true,
          accountName: null,
        },
      ],
      address: false,
      user: "role.forbidden",
      removed: [{ ownerName: owner.name, ownerIsMember: false }],
    });
  });

  it("shows a guest's stuck revoke as no member's (GRA-2235)", async () => {
    const admin = await person("admin");
    const owner = await person();
    const connectionId = `connection-${crypto.randomUUID()}`;
    const now = Date.now();
    await connectDb().batch([
      connectDb()
        .prepare(
          "INSERT INTO connections (id, provider, scope, owner_user_id, status, server_kind, server, account_id, account_email, created_at, updated_at) VALUES (?, 'sample-oauth', 'personal', ?, 'disconnected', 'native', 'sample-oauth', ?, ?, ?, ?)"
        )
        .bind(
          connectionId,
          owner.userId,
          `acct-${connectionId}`,
          "their@app.test",
          now,
          now
        ),
      connectDb()
        .prepare(
          "INSERT INTO token_revocations (id, connection_id, sealed, reason, attempts, retry_at, created_at) VALUES (?, ?, 'sealed', 'disconnected', 9, ?, ?)"
        )
        .bind(crypto.randomUUID(), connectionId, now + 3_600_000, now),
    ]);
    // A guest's membership: nobody becomes one from a member, so set by hand.
    await env.DB.prepare("UPDATE members SET role = 'guest' WHERE user_id = ?")
      .bind(owner.userId)
      .run();

    const toDo = await admin.connections.revocationsByHand();

    expect(
      toDo
        .filter((each) => each.connectionId === connectionId)
        .map(({ ownerIsMember }) => ownerIsMember)
    ).toStrictEqual([false]);
  });
});

describe("the deployment's client metadata document", () => {
  it("names this origin's callback as a public client, for an MCP server's sign-in to read without a session", async () => {
    const response = await routed("/api/connections/client-metadata.json");

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toStrictEqual({
      client_id: `${clientOrigin}/api/connections/client-metadata.json`,
      client_name: "Grasp",
      redirect_uris: [`${clientOrigin}/api/connections/callback`],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    });
  });
});
