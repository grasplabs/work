import { connectErrors, installStatePrefix } from "@grasp-os/shared/connect";
import {
  readRelayRequest,
  relayStateValid,
  relayTarget,
} from "@grasp-os/shared/oauth-relay";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { vendorServers } from "../../../packages/connectors/testing.ts";
import type { Consent } from "../../connect/test/linear-mcp-fake.ts";
import { requestGranted } from "./apps.ts";
import { consentCode, tokensFor } from "./connect-providers.ts";
import { mockIdp } from "./idp.ts";
import {
  linearConsentUrl,
  sampleNotesInstallationsUrl,
  sampleNotesInstallPage,
} from "./linear-service.ts";
import { logoDevDomain, logoDevPng, noLogoDomain } from "./logo-dev-fake.ts";
import { addedConnector, appConnection } from "./mail-connection.ts";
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
import { connectDb, testBinding } from "./test-env.ts";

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
const logoStatusOf = async (id: string, session: string) => {
  const response = await routed(`/api/catalog/logos/connector/${id}`, {
    headers: { cookie: session },
  });
  return {
    status: response.status,
    cache: response.headers.get("cache-control"),
  };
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

  it("takes a way back from installing an app at its vendor only where connect holds it for the person, whatever else it carries", async () => {
    const anna = await person();
    // The vendor's return, as anyone can type it: an installation's ID
    // and a state of the form a way back has, which no flow holds.
    const response = await backFromProvider(anna.session, {
      installation_id: "1",
      setup_action: "install",
      state: `${installStatePrefix}${"A".repeat(43)}`,
    });
    expect({
      status: response.status,
      location: response.headers.get("location"),
      connections: await anna.connections.list(),
    }).toStrictEqual({
      status: 303,
      location: `${clientOrigin}/connectors?connectionError=connection.flow_invalid`,
      connections: [],
    });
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
    ).resolves.toBe("connect.not_owner");
    await expect(
      anna.connections.disconnect(connection?.id ?? "")
    ).resolves.toStrictEqual({ revoked: false });
    await expect(anna.connections.list()).resolves.toStrictEqual([]);
  });
});

const isFetcher = (value: unknown): value is Fetcher =>
  typeof value === "object" && value !== null && "fetch" in value;

/** The outside systems connect reaches, as tests drive them. */
const installations = (): Fetcher => {
  const fetcher = testBinding("CONNECT_PROVIDERS");
  if (!isFetcher(fetcher)) {
    throw new TypeError("Expected the providers Worker as CONNECT_PROVIDERS");
  }
  return fetcher;
};

/** Sets how many installations of Grasp's app Sample notes' vendor counts. */
const countInstallations = async (count: number): Promise<void> => {
  await installations().fetch(sampleNotesInstallationsUrl, {
    method: "POST",
    body: JSON.stringify({ count }),
  });
};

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

  /** A person's way through the relay back to this client, with `query`. */
  const throughRelay = async (
    session: string,
    query: Record<string, string>
  ) => {
    const atRelay = new URL(`${relayOrigin}/callback/connections`);
    for (const [name, value] of Object.entries(query)) {
      atRelay.searchParams.set(name, value);
    }
    const relayed = readRelayRequest(atRelay, "production");
    const signed =
      relayed !== null && (await relayStateValid(env.ROUTER_SECRET, relayed));
    const onward = new URL(
      relayed === null ? hostedOrigin : relayTarget(atRelay, relayed)
    );
    const response = await backFromProvider(
      session,
      Object.fromEntries(onward.searchParams),
      relayEnv
    );
    return {
      signed,
      inner: relayed?.state ?? "",
      location: response.headers.get("location") ?? "",
    };
  };
  /** Someone who signs in to Sample notes with Grasp's app, and where that ends. */
  const signsIn = async ({
    role = "user",
    scope = "personal",
  }: { role?: "user" | "admin"; scope?: "personal" | "shared" } = {}) => {
    const { session } = await signedInWithRole(idp, role);
    const { core } = await openRpc(session, {
      origin: hostedOrigin,
      coreEnv: relayEnv,
    });
    const { connections } = core.authenticate();
    const { url } = await connections.start({
      provider: "sample-notes",
      scope,
      returnTo: "/connectors",
    });
    const consented = await installations().fetch(linearConsentUrl, {
      method: "POST",
      body: JSON.stringify({ url }),
    });
    const { code, state, iss } = await consented.json<Consent>();
    const finished = await throughRelay(session, {
      code,
      state,
      ...(iss === undefined ? {} : { iss }),
    });
    const page = new URL(finished.location);
    const relayState = page.searchParams.get("state") ?? "";
    // The vendor's return to its setup address: no code, its own values,
    // and the state it was given.
    const back = async () =>
      await throughRelay(session, {
        installation_id: "1",
        setup_action: "install",
        state: relayState,
      });
    return { connections, page, back, session };
  };

  it("sends someone who can reach no installation of Grasp's app on to its install page and back through the relay, connected, saying where an owner still has to approve it", async () => {
    await connectDb()
      .prepare("DELETE FROM connectors WHERE id = 'sample-notes'")
      .run();
    await countInstallations(0);
    try {
      const ada = await signsIn();
      const ben = await signsIn();
      const adas = await ada.back();
      // An owner at the vendor installs it before Ben comes back.
      await countInstallations(1);
      const bens = await ben.back();
      const [adasConnection] = await ada.connections.list();
      const [bensConnection] = await ben.connections.list();
      const relayedState = readRelayRequest(
        new URL(
          `${relayOrigin}/callback/connections?state=${encodeURIComponent(ada.page.searchParams.get("state") ?? "")}`
        ),
        "production"
      )?.state;
      expect({
        page: `${ada.page.origin}${ada.page.pathname}`,
        inner: relayedState?.startsWith(installStatePrefix),
        adas,
        bens,
        statuses: [adasConnection?.status, bensConnection?.status],
        bensInner: bens.inner.startsWith(installStatePrefix),
      }).toStrictEqual({
        page: sampleNotesInstallPage,
        inner: true,
        adas: {
          signed: true,
          inner: relayedState,
          location: `${hostedOrigin}/connectors?connection=${adasConnection?.id}&approval=pending`,
        },
        bens: {
          signed: true,
          inner: bens.inner,
          location: `${hostedOrigin}/connectors?connection=${bensConnection?.id}`,
        },
        bensInner: true,
        statuses: ["active", "active"],
      });
    } finally {
      await countInstallations(1);
    }
  });

  it("shows whoever manages a connection alone where Grasp's app is installed, and sends them to its install page and back to the connection's page through the relay", async () => {
    await connectDb()
      .prepare("DELETE FROM connectors WHERE id = 'sample-notes'")
      .run();
    // The company's one connection to it is made here.
    await connectDb()
      .prepare(
        "UPDATE connections SET status = 'disconnected' WHERE provider = 'sample-notes' AND scope = 'shared'"
      )
      .run();
    await countInstallations(1);
    const cara = await signsIn();
    const [connection] = await cara.connections.list();
    const id = connection?.id ?? "";
    const ada = await signsIn({ role: "admin", scope: "shared" });
    const adas = await ada.connections.list();
    const sharedId =
      adas.find(
        ({ scope, status }) => scope === "shared" && status === "active"
      )?.id ?? "";
    const adminOnShared = await ada.connections.installedAccounts(sharedId);
    const { session } = await signedInWithRole(idp, "user");
    const { core } = await openRpc(session, {
      origin: hostedOrigin,
      coreEnv: relayEnv,
    });
    const someoneElse = core.authenticate().connections;
    const { url } = await cara.connections.startInstall({
      connectionId: id,
      returnTo: "/connectors/connector:sample-notes?tab=settings",
    });
    const page = new URL(url);
    const relayed = readRelayRequest(
      new URL(
        `${relayOrigin}/callback/connections?state=${encodeURIComponent(page.searchParams.get("state") ?? "")}`
      ),
      "production"
    );
    const back = await throughRelay(cara.session, {
      installation_id: "1",
      setup_action: "update",
      state: page.searchParams.get("state") ?? "",
    });
    expect({
      read: await cara.connections.installedAccounts(id),
      byAnother: await outcome(someoneElse.installedAccounts(id)),
      anothersStart: await outcome(
        someoneElse.startInstall({ connectionId: id, returnTo: "/connectors" })
      ),
      memberOnShared: await outcome(someoneElse.installedAccounts(sharedId)),
      membersStart: await outcome(
        someoneElse.startInstall({
          connectionId: sharedId,
          returnTo: "/connectors",
        })
      ),
      adminOnShared: adminOnShared?.read,
      offOrigin: await outcome(
        cara.connections.startInstall({
          connectionId: id,
          returnTo: "https://elsewhere.example/connectors",
        })
      ),
      page: `${page.origin}${page.pathname}`,
      inner: relayed?.state.startsWith(installStatePrefix),
      back: back.location,
    }).toStrictEqual({
      read: {
        read: true,
        accounts: [
          {
            name: "account-0",
            kind: "organization",
            reach: "all",
            suspended: false,
          },
        ],
        more: 0,
      },
      byAnother: "connect.connection_not_found",
      anothersStart: "connect.connection_not_found",
      memberOnShared: "role.forbidden",
      membersStart: "role.forbidden",
      adminOnShared: true,
      offOrigin: "connection.invalid",
      page: sampleNotesInstallPage,
      inner: true,
      back: `${hostedOrigin}/connectors/connector:sample-notes?tab=settings&connection=${id}`,
    });
  });

  it("signs the relay's state for a built-in that signs in with Grasp's own app, and never once it signs in with the company's client", async () => {
    // As no one connected it before, whatever an earlier try left.
    await connectDb()
      .prepare("DELETE FROM connectors WHERE id = 'sample-notes'")
      .run();
    const { session } = await signedInWithRole(idp, "admin");
    const { core } = await openRpc(session, {
      origin: hostedOrigin,
      coreEnv: relayEnv,
    });
    /** Where the sign-in `url` starts returns to, and what the relay makes of its state. */
    const askedOf = async (url: string) => {
      const asked = new URL(url).searchParams;
      const returned = new URL(asked.get("redirect_uri") ?? "");
      const atRelay = new URL(`${relayOrigin}/callback/connections`);
      atRelay.searchParams.set("state", asked.get("state") ?? "");
      const relayed = readRelayRequest(atRelay, "production");
      return {
        client: asked.get("client_id"),
        returned: `${returned.origin}${returned.pathname}`,
        signed:
          relayed !== null &&
          (await relayStateValid(env.ROUTER_SECRET, relayed)),
        onward:
          relayed === null
            ? null
            : new URL(relayTarget(atRelay, relayed)).origin,
      };
    };
    const { connections } = core.authenticate();
    const asked = {
      provider: "sample-notes",
      scope: "personal",
      returnTo: "/connectors",
    } as const;
    const grasps = await connections.start(asked);
    const companys = await connections.start({
      ...asked,
      client: { id: "acme-notes", secret: "acme-notes-secret" },
    });
    expect({
      grasps: await askedOf(grasps.url),
      companys: await askedOf(companys.url),
    }).toStrictEqual({
      grasps: {
        client: "grasp-sample-notes",
        returned: `${relayOrigin}/callback/connections`,
        signed: true,
        onward: hostedOrigin,
      },
      companys: {
        client: "acme-notes",
        returned: `${hostedOrigin}/api/connections/callback`,
        signed: false,
        onward: null,
      },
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
  it("lists the connectors next to the native providers, each in one of Grasp's groups, and saying whose sign-in it takes", async () => {
    const connections = await userConnections();
    const { entries } = await connections.catalog();
    expect(
      entries.map(({ source, id, group, auth }) => ({
        entry: `${source}:${id}`,
        group,
        auth,
      }))
    ).toStrictEqual([
      // Connect's sample apps that sign in with a key or a login, among the
      // suites by how many tools each has (login-apps.test.ts,
      // server-address-apps.test.ts).
      {
        entry: "native:sample-pipedrive",
        group: "Other",
        auth: "key",
      },
      {
        entry: "native:bouwmakers",
        group: "Finance and accounting",
        auth: "key",
      },
      {
        entry: "native:microsoft",
        group: "Email and calendar",
        auth: "managed",
      },
      {
        entry: "native:google",
        group: "Email and calendar",
        auth: "managed",
      },
      {
        entry: "native:sample-login",
        group: "Other",
        auth: "key",
      },
      {
        entry: "native:sample-deals",
        group: "Other",
        auth: "key",
      },
      {
        entry: "native:sample-key",
        group: "Other",
        auth: "key",
      },
      {
        entry: "native:sample-host",
        group: "Other",
        auth: "key",
      },
      {
        entry: "native:sample-login-host",
        group: "Other",
        auth: "key",
      },
      ...vendorServers.map(({ name, catalog, mcp }) => ({
        entry: `connector:${name}`,
        group: catalog.group,
        auth: typeof mcp.registration === "object" ? "key" : "managed",
      })),
      {
        entry: "connector:sample-lookup",
        group: "Other",
        auth: "key",
      },
      {
        // Connect's sample built-in that signs in with Grasp's own app.
        entry: "connector:sample-notes",
        group: "Files and documents",
        auth: "managed",
      },
    ]);
  });

  it("serves a logo only to someone signed in, and none for an entry without one", async () => {
    const { session } = await signedInWithRole(idp, "user");
    const statuses = await Promise.all(
      [
        [`/api/catalog/logos/connector/mcp_${"0".repeat(32)}`, undefined],
        ["/api/catalog/logos/connector/linear", session],
        ["/api/catalog/logos/native/microsoft", session],
        ["/api/catalog/logos/connector/nobody", session],
        ["/api/catalog/logos/elsewhere/linear", session],
        ["/api/catalog/logos/connector/lin%2Fear", session],
      ].map(async ([path = "", cookie]) => {
        const response = await routed(
          path,
          cookie === undefined ? {} : { headers: { cookie } }
        );
        return response.status;
      })
    );
    expect(statuses).toStrictEqual([401, 404, 404, 404, 404, 404]);
  });

  it("serves a URL-made connector's logo from Logo.dev, by its server's domain, to someone signed in", async () => {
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
      caching: "private, no-store",
      readBy: "same-origin",
      body: logoDevPng,
    });
    const policy = response.headers.get("content-security-policy") ?? "";
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("sandbox");
  });

  it("serves no logo of a connector hidden from someone, or one Logo.dev has no image for", async () => {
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
      absent: await logoStatusOf(`mcp_${"0".repeat(32)}`, member.session),
    };
    await admin.connections.setOffered("connector", hidden, true);
    await removeConnectors([hidden, unknown]);
    const missing = { status: 404, cache: "private, no-store" };
    expect(statuses).toStrictEqual({
      hiddenToMember: missing,
      hiddenToAdmin: { status: 200, cache: "private, no-store" },
      noLogo: missing,
      absent: missing,
    });
  });
});

describe("coming back from a provider", () => {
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
});

/** The catalog `connections` lists, each entry as `source:id`. */
const listed = async (connections: {
  catalog: () => Promise<{ entries: { source: string; id: string }[] }>;
}): Promise<string[]> => {
  const { entries } = await connections.catalog();
  return entries.map(({ source, id }) => `${source}:${id}`);
};

/** The entries of `list` but the connectors other tests added by URL, and `connector`. */
const builtIn = (list: readonly string[], connector: string) =>
  list.filter((entry) => !entry.includes("mcp_") || entry.includes(connector));

describe("offering catalog entries", () => {
  it("hides an entry from everyone but admins, refuses and records starting it, keeps what is connected, and offers it again", async () => {
    const admin = await person("admin");
    const anna = await person();
    // Connected before it is hidden: a connector an admin added by its URL.
    const { id: connectionId, connector } = await appConnection(
      [],
      ["mail.send"]
    );
    const connectWithKey = async () =>
      await outcome(
        admin.connections.connectWithKey({
          source: "connector",
          provider: connector,
          scope: "shared",
          key: "key-again",
          returnTo: "/connectors",
        })
      );
    const hidden = await auditedDuring(async () => {
      await admin.connections.setOffered("native", "google", false);
      await admin.connections.setOffered("connector", connector, false);
      // Hiding what is hidden changes nothing, and records nothing.
      await admin.connections.setOffered("native", "google", false);
    });
    const { entries } = await admin.connections.catalog();
    expect({
      admin: builtIn(
        entries.map(({ id, offered }) => `${id}:${offered}`),
        connector
      ).filter((entry) => !entry.startsWith(connector)),
      ours: entries.find(({ id }) => id === connector)?.offered,
      anna: builtIn(await listed(anna.connections), connector),
    }).toStrictEqual({
      admin: [
        "sample-pipedrive:true",
        "bouwmakers:true",
        "microsoft:true",
        "google:false",
        "sample-login:true",
        "sample-deals:true",
        "sample-key:true",
        "sample-host:true",
        "sample-login-host:true",
        ...vendorServers.map(({ name }) => `${name}:true`),
        "sample-lookup:true",
        "sample-notes:true",
      ],
      ours: false,
      anna: [
        "native:sample-pipedrive",
        "native:bouwmakers",
        "native:microsoft",
        "native:sample-login",
        "native:sample-deals",
        "native:sample-key",
        "native:sample-host",
        "native:sample-login-host",
        ...vendorServers.map(({ name }) => `connector:${name}`),
        "connector:sample-lookup",
        "connector:sample-notes",
      ],
    });
    const refused = await auditedDuring(async () => {
      await expect(
        outcome(
          anna.connections.start({ provider: "google", scope: "personal" })
        )
      ).resolves.toBe("connection.not_offered");
      // Admins included: hidden is hidden, until an admin offers it again.
      await expect(connectWithKey()).resolves.toBe("connection.not_offered");
    });
    // What was connected goes on: still active, and an App is still asked
    // for it and granted it.
    const builder = await signedInApi(idp, "builder");
    const { id: app } = await builder.api.apps.create({ name: "Mail" });
    const granted = await requestGranted(idp, builder, {
      subject: { type: "app", appId: app },
      object: { type: "connection", connectionId },
      actions: ["mail.send"],
      binding: "MAIL",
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
      await admin.connections.setOffered("connector", connector, true);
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
        detail: { source: "connector", provider: connector, offered: false },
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
          source: "connector",
          provider: connector,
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
        detail: { source: "connector", provider: connector, offered: true },
      },
    ]);
    const annaAfter = await listed(anna.connections);
    await removeConnectors([connector]);
    expect(builtIn(annaAfter, connector)).toStrictEqual([
      "native:sample-pipedrive",
      "native:bouwmakers",
      "native:microsoft",
      "native:google",
      "native:sample-login",
      "native:sample-deals",
      "native:sample-key",
      "native:sample-host",
      "native:sample-login-host",
      ...vendorServers.map(({ name }) => `connector:${name}`),
      "connector:sample-lookup",
      "connector:sample-notes",
      `connector:${connector}`,
    ]);
  });

  it("keeps a hidden entry's tools from everyone but admins, as for an entry there isn't", async () => {
    const admin = await person("admin");
    const anna = await person();
    const { connector } = await appConnection([], ["mail.send"]);
    await admin.connections.setOffered("native", "google", false);
    await admin.connections.setOffered("connector", connector, false);
    const hidden = await Promise.all(
      [anna, admin].flatMap(({ connections }) => [
        outcome(connections.catalogTools("native", "google")),
        outcome(connections.catalogTools("connector", connector)),
      ])
    );
    await admin.connections.setOffered("native", "google", true);
    await admin.connections.setOffered("connector", connector, true);
    const offered = [
      await outcome(anna.connections.catalogTools("native", "google")),
      await outcome(anna.connections.catalogTools("connector", connector)),
    ];
    await removeConnectors([connector]);
    expect({ hidden, offered }).toStrictEqual({
      hidden: [
        "connect.catalog_entry_not_found",
        "connect.catalog_entry_not_found",
        "ok",
        "ok",
      ],
      offered: ["ok", "ok"],
    });
  });

  it("is changed by the organization's admins only, and only for entries there can be", async () => {
    const admin = await person("admin");
    const anna = await person();
    await expect(
      Promise.all([
        outcome(anna.connections.setOffered("native", "microsoft", false)),
        outcome(admin.connections.setOffered("native", "hubspot", false)),
        outcome(admin.connections.setOffered("connector", "Not A Slug", false)),
        // SAFETY: a source no catalog has, as a client could send it.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
        outcome(admin.connections.setOffered("other" as never, "x", false)),
      ])
    ).resolves.toStrictEqual([
      "role.forbidden",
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
