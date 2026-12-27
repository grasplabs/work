import { connectionCallbackPath } from "@grasp-os/shared/connections";
import type { AddBuiltConnector } from "@grasp-os/shared/connectors";
import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { catalog } from "../src/connectors/catalog.ts";
import {
  disconnect,
  finishConnection,
  startConnection,
} from "../src/credentials/oauth.ts";
import { retryRevocations } from "../src/credentials/revocations.ts";
import { accessTokenFor } from "../src/credentials/tokens.ts";
import { erasePersonal } from "../src/erasure/person-erasure.ts";
import {
  auditEvents,
  callAsIs,
  choose,
  classesNow,
  clientOrigin,
  outcome,
  someone,
} from "./connect.ts";
import { sampleNotesOrigin } from "./fixtures/sample-mcp-grasp-connector.ts";
import { sampleWikiOrigin } from "./fixtures/sample-mcp-grasp-unrevoked-connector.ts";
import { linearMcpFake } from "./linear-mcp-fake.ts";
import type { LinearMcpFake } from "./linear-mcp-fake.ts";
import {
  admin,
  answeringMetadata,
  builtConnector,
  chatAgent,
  connectLinear,
  dns,
  generatedConnector,
  linear,
  linearItself,
  mcpInternet,
  sent,
  servers,
  startLinear,
  urlConnectorId,
} from "./mcp-connectors-harness.ts";
import { appClients } from "./provider-config.ts";
import { racingDb } from "./racing-db.ts";

// A built-in serving its vendor's MCP server that signs in with Grasp's
// own app at the vendor (`registration: "grasp"`): Sample notes, its
// server connect's faithful fake. Grasp's client is the deployment's
// entry `connector:sample-notes` in `APP_OAUTH_CLIENTS`; where it has
// none, an admin enters the company's client, as for a built-in that
// takes one. The threat model comes first; each case is a way it could
// fail, or be made to:
//
// GA1  Grasp's secret at rest or in the open: written to the client's
//      database (the connector's row, a flow, an event), logged, also
//      where the vendor fails and answers with the request it was sent, or
//      sent anywhere but the vendor's token endpoint.
// GA2  A sign-in answer delivered to the wrong client: every deployment
//      signs in with the same client ID, so the vendor takes a code
//      issued for one deployment's flow from any of them. The relay sends
//      an answer only to the client whose signed state it carries (the
//      router's oauth-relay tests); a deployment that gets an answer
//      anyway holds no flow for its state, and a person who pastes
//      another's code into their own flow has no verifier for it (PKCE).
//      No code is redeemed for a flow that isn't the answer's own.
// GA3  The code sent where the vendor doesn't expect it: Grasp's app
//      names the relay's one address, which only a stage's relay, for a
//      client of that stage, is; a client the company entered, or one the
//      server registered, names the deployment's own callback, and never
//      goes through the relay. A deployment with Grasp's app but no relay
//      signs nobody in with it: its callback isn't the app's, so the
//      vendor gives no code for it.
// GA4  Grasp replacing its secret while connections exist: they renew
//      with the new one, nobody signs in again, and nothing in the
//      database changes. Grasp replacing its app with another (a new
//      client ID): the old app's tokens never go out with the new client;
//      the connector moves to the new app, and everyone signs in again.
//      A sign-in started before either finishes as a renewal does: with
//      the new secret, or not at all. So does a revoke owed at the vendor.
// GA5  No app of Grasp's at the vendor (on-prem, before the vendor
//      approved it, or an entry that doesn't parse): the connector asks
//      an admin for the company's client, no member can connect before,
//      and nothing goes through the relay.
// GA6  A silent switch: Grasp configuring its app, or a release moving the
//      server, never replaces the company's client a connector holds, and
//      the company's client takes the place of Grasp's only as an admin
//      enters it, recorded, with everyone signing in again. Grasp's app
//      removed leaves its connections with no client, never another. A
//      client the server registered gives way to Grasp's app, its secret
//      and its connections' tokens gone with it.
// GA7  Grasp's app reached by a connector that isn't the built-in: one
//      made from a URL can't declare it, pinned or not (nor can one the
//      company built: client-connectors.test.ts), so no admin's server
//      receives a code or secret meant for the vendor.
// GA8  The vendor's server, or whoever answers for it, naming another host
//      as its sign-in: an authorization server, or a token, revocation or
//      authorization endpoint, elsewhere. Grasp's secret would go to the
//      token endpoint at the next sign-in, and to the revocation endpoint
//      at a disconnect. The built-in pins its vendor's sign-in in its
//      manifest (`mcp.oauth`): metadata naming any other is refused before
//      anything is sent with Grasp's app, and a row that names any other,
//      as one written for an older pin, binds no client of Grasp's to any
//      request until a sign-in learns the pinned one again. The company's
//      client, where it takes the place of Grasp's, is held to the same pin.
// GA9  The parameters a built-in's pinned sign-in adds to its authorization
//      request (`mcp.oauth.authorizationParams`, such as an account
//      picker's) replacing one of connect's own, adding another, or going
//      where they weren't meant to. The manifest refuses a name connect
//      sets and a value that isn't short printable text (runtime's
//      define.test.ts); connect writes its own after them, each escaped,
//      and only in the authorization request, never a token, renewal or
//      revocation request; only the release's entry names them, whoever's
//      client signs in, and an entry naming none asks as before.

mcpInternet();
const audit = auditEvents();

/** Grasp's app at Sample notes' vendor, as the deployment has it in the tests. */
const grasp = appClients["connector:sample-notes"];

/** The stage's relay, and a client hosted behind it. */
const relayOrigin = "https://auth.joingrasp.app";
const hostedOrigin = "https://acme.joingrasp.app";
const relayRedirect = `${relayOrigin}/callback/connections`;

/** Connect's environment with `clients` as Grasp's apps. */
const withClients = (clients: Record<string, unknown>): Env => ({
  ...env,
  APP_OAUTH_CLIENTS: JSON.stringify(clients),
});

/** Connect's environment without Grasp's app at Sample notes' vendor. */
const withoutGrasps = (): Env => {
  const { "connector:sample-notes": _grasps, ...others } = appClients;
  return withClients(others);
};

/** A client registered at the vendor, for `redirect`. */
const registration = (
  client: { id: string; secret: string },
  redirect: string
) => ({
  clientId: client.id,
  clientSecret: client.secret,
  clientName: "Grasp",
  redirectUris: [redirect],
  grantTypes: ["authorization_code", "refresh_token"],
  responseTypes: ["code"],
  tokenEndpointAuthMethod: "client_secret_basic" as const,
  applicationType: "web",
});

/** The vendor's server at `origin`, which knows Grasp's `app`, registered for the relay. */
const vendorServer = (
  origin: string,
  app: { id: string; secret: string }
): LinearMcpFake => {
  const server = linearMcpFake(origin);
  servers.set(server.origin, async (request) => await server.handle(request));
  dns.set(new URL(server.origin).hostname, ["34.120.10.5"]);
  server.registrations.push(registration(app, relayRedirect));
  return server;
};

/** Sample notes' vendor's server. */
const notesServer = (): LinearMcpFake => vendorServer(sampleNotesOrigin, grasp);

/** Sample wiki's vendor's server. */
const wikiServer = (): LinearMcpFake =>
  vendorServer(sampleWikiOrigin, appClients["connector:sample-wiki"]);

/** The client the company registered at the vendor, for its own callback at `origin`. */
const companys = (server: LinearMcpFake, origin = clientOrigin) => {
  const client = { id: "acme-notes", secret: "acme-notes-secret" };
  server.registrations.push(
    registration(client, `${origin}${connectionCallbackPath}`)
  );
  return client;
};

type Person = ReturnType<typeof someone>;

/** Starts `person`'s sign-in in `at`, hosted behind the relay unless `direct`. */
const start = async (
  person: Person,
  {
    at = env,
    client,
    direct = false,
    provider = "sample-notes",
  }: {
    at?: Env;
    client?: { id: string; secret: string };
    direct?: boolean;
    provider?: string;
  } = {}
) =>
  await startConnection(at, {
    person,
    provider,
    scope: "personal",
    origin: direct ? clientOrigin : hostedOrigin,
    ...(direct ? {} : { callbackOrigin: relayOrigin }),
    returnTo: "/connectors",
    ...(client === undefined ? {} : { client }),
  });

/** Finishes `person`'s sign-in with the vendor's answer `answer`, in `at`. */
const finish = async (
  person: Person,
  answer: { code: string; state: string; iss?: string },
  at: Env = env
): Promise<string> => {
  const { connectionId } = await finishConnection(at, {
    ...classesNow,
    person,
    ...answer,
  });
  return connectionId;
};

/** Signs `person` in, `at` as given, and their connection's ID. */
const connect = async (
  server: LinearMcpFake,
  person: Person,
  options: Parameters<typeof start>[1] = {}
): Promise<string> => {
  const { url } = await start(person, options);
  return await finish(person, server.consent(url), options.at);
};

/** A host off the vendor's sign-in, which its metadata may name. */
const offPin = "https://auth.elsewhere.test";

/**
 * Whether `text` holds `client`'s secret in any form a client sends it in:
 * as it is, form-encoded, or in Basic authentication (RFC 6749 §2.3.1).
 */
const holdsSecret = (
  text: string,
  client: { id: string; secret: string } = grasp
): boolean =>
  [
    client.secret,
    encodeURIComponent(client.secret),
    btoa(`${client.id}:${client.secret}`),
    btoa(
      `${encodeURIComponent(client.id)}:${encodeURIComponent(client.secret)}`
    ),
  ].some((form) => text.includes(form));

/** Whether request `each` carries Grasp's secret, in a header or its body. */
const carriesSecret = (
  { headers, body }: (typeof sent)[number],
  client: { id: string; secret: string } = grasp
): boolean => holdsSecret(`${JSON.stringify(headers)}\n${body}`, client);

/** The token requests that left connect for the vendor. */
const tokenRequests = () =>
  sent.filter(({ url }) => url === `${sampleNotesOrigin}/token`);

/** What the catalog says of Sample notes' company client, in `at`. */
const companyClientIn = async (at: Env = env) => {
  const { entries } = await catalog(at);
  return entries.find(({ id }) => id === "sample-notes")?.companyClient;
};

/** Sample notes' row, as connect keeps it. */
const notesRow = async () =>
  await env.DB.prepare(
    "SELECT registration, client_id, client_secret FROM connectors WHERE id = 'sample-notes'"
  ).first<{
    registration: string;
    client_id: string;
    client_secret: string | null;
  }>();

/** How Sample notes' row got its client. */
const registrationNow = async () => {
  const row = await notesRow();
  return row?.registration;
};

/** Connection `id`'s status, and how many token rows it has. */
const stateOf = async (id: string) =>
  await env.DB.prepare(
    "SELECT status, (SELECT count(*) FROM connection_tokens WHERE connection_id = ?1) AS tokens FROM connections WHERE id = ?1"
  )
    .bind(id)
    .first<{ status: string; tokens: number }>();

/**
 * Disconnects `person`'s connection `id` while the vendor's token endpoint,
 * which revokes too, is down: its revoke is owed, and due. The sealed copy
 * of its tokens the revoke is owed with.
 */
const owedRevoke = async (
  server: LinearMcpFake,
  person: Person,
  id: string
): Promise<string> => {
  servers.set(server.origin, async (request) =>
    new URL(request.url).pathname === "/token"
      ? new Response("down", { status: 503 })
      : await server.handle(request)
  );
  await disconnect(env, { person, connectionId: id });
  servers.set(server.origin, async (request) => await server.handle(request));
  await env.DB.prepare(
    "UPDATE token_revocations SET retry_at = 0 WHERE connection_id = ?"
  )
    .bind(id)
    .run();
  const sealed = await env.DB.prepare(
    "SELECT sealed FROM token_revocations WHERE connection_id = ?"
  )
    .bind(id)
    .first<string>("sealed");
  if (sealed === null) {
    throw new Error("Expected its revoke to be owed");
  }
  return sealed;
};

/**
 * The tries made of connection `id`'s owed revoke, or null once none is
 * owed, and why it was given up, if it was.
 */
const revokeOf = async (id: string) =>
  await env.DB.prepare(
    "SELECT (SELECT attempts FROM token_revocations WHERE connection_id = ?1) AS tries, (SELECT reason FROM given_up_revocations WHERE connection_id = ?1) AS givenUp"
  )
    .bind(id)
    .first<{ tries: number | null; givenUp: string | null }>();

/** What the events of connection `id`'s disconnects say of its revoke. */
const disconnectsOf = async (id: string) => {
  const events = await audit.events();
  return events
    .filter(
      ({ action, target }) =>
        action === "connection.disconnect" && target?.id === id
    )
    .map(({ detail }) => ({
      pending: detail.revokePending,
      givenUp: detail.revokeGivenUp,
    }));
};

/** Makes connection `id`'s access token stale, so its next use renews it. */
const stale = async (id: string): Promise<void> => {
  await env.DB.prepare(
    "UPDATE connection_tokens SET access_expires_at = 0 WHERE connection_id = ?"
  )
    .bind(id)
    .run();
};

/** Every value of every table connect's database lets it read, as text. */
const everythingStored = async (): Promise<string> => {
  const { results: tables } = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'"
  ).all<{ name: string }>();
  const rows = await Promise.all(
    tables.map(async ({ name }) => {
      const { results } = await env.DB.prepare(`SELECT * FROM "${name}"`).all();
      return results;
    })
  );
  return JSON.stringify(rows);
};

/** Whether connect's database holds `text` anywhere. */
const stores = async (text: string): Promise<boolean> => {
  const stored = await everythingStored();
  return stored.includes(text);
};

/** Every log line written while `run` runs, as JSON. */
const logged = async (run: () => Promise<unknown>): Promise<string> => {
  const lines: string[] = [];
  for (const method of ["info", "warn", "error", "log", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      lines.push(JSON.stringify(args));
    });
  }
  await run();
  return lines.join("\n");
};

/** The events recorded of `action` for Sample notes, as who and what. */
const notesEvents = async (
  action: string
): Promise<Record<string, unknown>[]> => {
  const events = await audit.events();
  return events
    .filter(
      (event) =>
        event.action === action && event.detail.connector === "sample-notes"
    )
    .map(({ actor, detail }) => ({ actor: actor.type, ...detail }));
};

/**
 * Each parameter of an authorization request's `url`, by name, with every
 * value it is given: the client, the resource and any of a built-in's own
 * as they are, every other one as `*`.
 */
const askedWith = (url: string) => {
  const { searchParams } = new URL(url);
  return Object.fromEntries(
    [...new Set(searchParams.keys())].map((name) => [
      name,
      searchParams
        .getAll(name)
        .map((value) =>
          ["client_id", "prompt", "resource"].includes(name) ? value : "*"
        ),
    ])
  );
};

/** Each parameter connect writes itself, once, as `askedWith` shows it. */
const connectsOwn = {
  client_id: ["*"],
  code_challenge: ["*"],
  code_challenge_method: ["*"],
  redirect_uri: ["*"],
  resource: ["*"],
  response_type: ["*"],
  scope: ["*"],
  state: ["*"],
};

/** How many requests in `requests` carry `text` in their URL, headers or body. */
const carrying = (requests: typeof sent, text: string): number =>
  requests.filter(({ url, headers, body }) =>
    `${url}\n${JSON.stringify(headers)}\n${body}`.includes(text)
  ).length;

describe("a built-in that signs in with Grasp's own app at its vendor", () => {
  /**
   * Forgets what the file's earlier tests kept of Sample notes: its
   * connections, their tokens and owed revokes, and its flows (its row goes before each test),
   * so a test counts its own.
   */
  beforeEach(async () => {
    const ofNotes =
      "SELECT id FROM connections WHERE server_kind = 'connector' AND server = 'sample-notes'";
    await env.DB.batch([
      env.DB.prepare(
        `DELETE FROM token_revocations WHERE connection_id IN (${ofNotes})`
      ),
      env.DB.prepare(
        `DELETE FROM given_up_revocations WHERE connection_id IN (${ofNotes})`
      ),
      env.DB.prepare(
        `DELETE FROM connection_tokens WHERE connection_id IN (${ofNotes})`
      ),
      env.DB.prepare(
        `DELETE FROM connection_tool_choices WHERE connection_id IN (${ofNotes})`
      ),
      env.DB.prepare(
        `DELETE FROM connection_tools WHERE connection_id IN (${ofNotes})`
      ),
      env.DB.prepare(`DELETE FROM connections WHERE id IN (${ofNotes})`),
      env.DB.prepare("DELETE FROM oauth_flows WHERE provider = 'sample-notes'"),
    ]);
  });

  it("GA1, GA3: connects every member at once through the relay, as Grasp's app, runs a read they allowed, and keeps nothing of its secret", async () => {
    const server = notesServer();
    const anna = someone();
    const shown = await companyClientIn();
    let started = { url: "", relayed: false };
    let connectionId = "";
    let read = "";
    const lines = await logged(async () => {
      started = await start(anna);
      // Through connect's own entry, which reads the server's tools too.
      ({ connectionId } = await exports.default.finishConnection({
        ...classesNow,
        person: anna,
        ...server.consent(started.url),
      }));
      await exports.default.allowReadTools({
        person: anna,
        connectionId,
        except: [],
      });
      const answer = await callAsIs(chatAgent(anna), {
        connectionId,
        action: "list_issues",
        input: {},
      });
      read = answer.output;
    });
    const url = new URL(started.url);
    // The token kept is one the vendor issued, to Grasp's app.
    const token = await accessTokenFor(env, connectionId);
    const [exchange] = tokenRequests();
    expect({
      read: read.includes("ENG-1"),
      calledWith: server.calls.find(({ name }) => name === "list_issues")
        ?.authorization,
      shown,
      relayed: started.relayed,
      clientId: url.searchParams.get("client_id"),
      redirect: url.searchParams.get("redirect_uri"),
      exchangedWith: exchange?.headers.authorization,
      // Registered nowhere: Grasp's app is the only client at the vendor.
      registrations: server.registrations.map(({ clientId }) => clientId),
      issuedTo: server.tokens.get(token)?.clientId,
      row: await notesRow(),
      secretStored: await stores(grasp.secret),
      secretLogged: lines.includes(grasp.secret),
      secretSentElsewhere: sent.some(
        (each) =>
          each.url !== `${sampleNotesOrigin}/token` && carriesSecret(each)
      ),
    }).toStrictEqual({
      read: true,
      calledWith: `Bearer ${token}`,
      shown: undefined,
      relayed: true,
      clientId: grasp.id,
      redirect: relayRedirect,
      exchangedWith: `Basic ${btoa(`${grasp.id}:${grasp.secret}`)}`,
      registrations: [grasp.id],
      issuedTo: grasp.id,
      row: { registration: "grasp", client_id: grasp.id, client_secret: null },
      secretStored: false,
      secretLogged: false,
      secretSentElsewhere: false,
    });
  });

  it("GA3: goes through no relay a deployment isn't behind, as one of its stage", async () => {
    notesServer();
    const anna = someone();
    const refused = await Promise.all(
      [
        "https://evil.test",
        `${relayOrigin}/x`,
        "https://auth.staging.joingrasp.app",
      ].map(
        async (callbackOrigin) =>
          await outcome(
            startConnection(env, {
              person: anna,
              provider: "sample-notes",
              scope: "personal",
              origin: hostedOrigin,
              callbackOrigin,
              returnTo: "/connectors",
            })
          )
      )
    );
    expect(refused).toStrictEqual(
      refused.map(() => "connection.provider_unavailable")
    );
  });

  it("GA3: signs nobody in with Grasp's app on a deployment with no relay, whose callback the vendor doesn't know as the app's", async () => {
    const server = notesServer();
    const anna = someone();
    const { url, relayed } = await start(anna, { direct: true });
    expect({
      relayed,
      redirect: new URL(url).searchParams.get("redirect_uri"),
      withSecret: sent.filter((each) => carriesSecret(each)),
    }).toStrictEqual({
      relayed: false,
      redirect: `${clientOrigin}${connectionCallbackPath}`,
      withSecret: [],
    });
    expect(() => server.consent(url)).toThrow("redirect_uri");
  });

  it.each([
    [
      "in a page of its own",
      (request: string) => new Response(request, { status: 500 }),
      undefined,
      grasp.secret,
    ],
    [
      "in its error's description",
      (request: string) =>
        Response.json(
          { error: "temporarily_unavailable", error_description: request },
          { status: 503 }
        ),
      "temporarily_unavailable",
      grasp.secret,
    ],
    [
      "as its error, the credentials alone",
      (_: string, authorization: string) =>
        Response.json({ error: authorization }, { status: 400 }),
      undefined,
      grasp.secret,
    ],
    [
      "as its error, the secret alone",
      () => Response.json({ error: grasp.secret }, { status: 400 }),
      undefined,
      grasp.secret,
    ],
    [
      "as its error, a secret written as a code is",
      () => Response.json({ error: "notes_client_secret" }, { status: 400 }),
      undefined,
      "notes_client_secret",
    ],
  ])(
    "GA1: logs nothing of its secret when the vendor fails a sign-in, a renewal and a revoke, answering with the request %s",
    async (_, echo, code, secret) => {
      const app = { id: grasp.id, secret };
      const at = withClients({
        ...appClients,
        "connector:sample-notes": app,
      });
      const server = vendorServer(sampleNotesOrigin, app);
      const anna = someone();
      const annas = await connect(server, anna, { at });
      await stale(annas);
      const ben = someone();
      const bens = await start(ben, { at });
      servers.set(server.origin, async (request) => {
        if (new URL(request.url).pathname !== "/token") {
          return await server.handle(request);
        }
        const authorization = request.headers.get("authorization") ?? "";
        return echo(
          `Authorization: ${authorization}\n${await request.text()}`,
          authorization
        );
      });
      const before = tokenRequests().length;
      const told: Record<string, string> = {};
      const lines = await logged(async () => {
        told.signIn = await outcome(finish(ben, server.consent(bens.url), at));
        told.renewal = await outcome(accessTokenFor(at, annas));
        told.disconnect = await outcome(
          disconnect(at, { person: anna, connectionId: annas })
        );
      });
      expect({
        told,
        echoed: tokenRequests()
          .slice(before)
          .map((each) => carriesSecret(each, app)),
        // Each failure is logged, with the vendor's code where it is one.
        failures: [
          "oauth.exchange_failed",
          "oauth.refresh_failed",
          "oauth.revoke_failed",
        ].map((event) => lines.includes(event)),
        code: code === undefined || lines.includes(code),
        secretLogged: holdsSecret(lines, app),
        secretStored: holdsSecret(await everythingStored(), app),
      }).toStrictEqual({
        told: {
          signIn: "connection.provider_refused",
          renewal: "connection.refresh_failed",
          disconnect: "ok",
        },
        echoed: [true, true, true],
        failures: [true, true, true],
        code: true,
        secretLogged: false,
        secretStored: false,
      });
    }
  );

  it("GA2: redeems no answer delivered to a deployment, or a person, whose flow it isn't", async () => {
    const server = notesServer();
    const anna = someone();
    const mallory = someone();
    const annasStart = await start(anna);
    const annas = server.consent(annasStart.url);
    // Another deployment of the same stage, which signs in with the same
    // app, never held Anna's flow: as here once it is gone.
    const malloryOwn = await start(mallory);
    await env.DB.prepare(
      "DELETE FROM oauth_flows WHERE provider = 'sample-notes' AND user_id = ?"
    )
      .bind(anna.userId)
      .run();
    const elsewhere = await outcome(finish(anna, annas));
    // Mallory's own flow, finished with Anna's code: the vendor turns it
    // down, as Mallory has no verifier for Anna's challenge.
    const pasted = await outcome(
      finish(mallory, {
        ...annas,
        state: new URL(malloryOwn.url).searchParams.get("state") ?? "",
      })
    );
    const connections = await env.DB.prepare(
      "SELECT count(*) AS made FROM connections WHERE provider = 'sample-notes' AND owner_user_id IN (?, ?)"
    )
      .bind(anna.userId, mallory.userId)
      .first<number>("made");
    expect({
      elsewhere,
      pasted,
      // Only Mallory's own flow's exchange went out, and was refused.
      exchanges: tokenRequests().length,
      issued: server.tokens.size,
      connections,
    }).toStrictEqual({
      elsewhere: "connection.flow_invalid",
      pasted: "connection.provider_refused",
      exchanges: 1,
      issued: 0,
      connections: 0,
    });
  });

  it("GA4: renews with the secret Grasp replaced it with, and nobody signs in again", async () => {
    const server = notesServer();
    const anna = someone();
    const annas = await connect(server, anna);
    const before = await notesRow();
    const rotated = { id: grasp.id, secret: "sample-notes-rotated" };
    for (const each of server.registrations) {
      each.clientSecret = rotated.secret;
    }
    const replaced = withClients({
      ...appClients,
      "connector:sample-notes": rotated,
    });
    await stale(annas);
    // The old secret is the vendor's no more: a renewal with it fails.
    const withOld = await outcome(accessTokenFor(env, annas));
    await stale(annas);
    const withNew = await outcome(accessTokenFor(replaced, annas));
    const renewal = tokenRequests().at(-1);
    expect({
      withOld,
      withNew,
      sentWith: renewal?.headers.authorization,
      annas: await stateOf(annas),
      unchanged: JSON.stringify(await notesRow()) === JSON.stringify(before),
      secretStored: await stores(rotated.secret),
    }).toStrictEqual({
      // Turned down, and the connection kept for the next renewal.
      withOld: "connection.refresh_failed",
      withNew: "ok",
      sentWith: `Basic ${btoa(`${rotated.id}:${rotated.secret}`)}`,
      annas: { status: "active", tokens: 1 },
      unchanged: true,
      secretStored: false,
    });
  });

  it("connects and renews where the vendor's answers say the token has no scopes, as for an app whose permissions are set at the vendor", async () => {
    const server = notesServer();
    const anna = someone();
    servers.set(server.origin, async (request) => {
      const answer = await server.handle(request);
      if (new URL(request.url).pathname !== "/token") {
        return answer;
      }
      const tokens: Record<string, unknown> = await answer.json();
      return Response.json({ ...tokens, scope: "" }, answer);
    });
    const annas = await connect(server, anna);
    const first = await accessTokenFor(env, annas);
    await stale(annas);
    const renewed = await accessTokenFor(env, annas);
    expect({
      issued: [first, renewed].map((token) => server.tokens.has(token)),
      another: renewed !== first,
      annas: await stateOf(annas),
    }).toStrictEqual({
      issued: [true, true],
      another: true,
      annas: { status: "active", tokens: 1 },
    });
  });

  it("asks for sign-in again once the vendor refuses a renewal with its own code for a grant that is gone, renews that connection in place, and keeps it at any other code", async () => {
    const server = wikiServer();
    answeringMetadata(
      server,
      "/.well-known/oauth-authorization-server",
      ({ revocation_endpoint: _named, ...metadata }) => metadata
    );
    const answering = servers.get(server.origin);
    const anna = someone();
    const annas = await connect(server, anna, { provider: "sample-wiki" });
    /** Renews Anna's connection, the vendor refusing with `error`. */
    const refusedWith = async (error: string, status = 200) => {
      servers.set(server.origin, () => Response.json({ error }, { status }));
      await stale(annas);
      const renewal = await outcome(accessTokenFor(env, annas));
      return { renewal, annas: await stateOf(annas) };
    };
    const kept: unknown[] = [];
    const ended: unknown[] = [];
    const lines = await logged(async () => {
      kept.push(
        await refusedWith("undeclared_code"),
        // Listed too, but a standard code says what the standard says.
        await refusedWith("invalid_client"),
        // The vendor is down or busy, whatever its code.
        await refusedWith("stale_refresh_token", 500),
        await refusedWith("stale_refresh_token", 429)
      );
      ended.push(await refusedWith("stale_refresh_token"));
    });
    const stored = await stores("stale_refresh_token");
    if (answering !== undefined) {
      servers.set(server.origin, answering);
    }
    const again = await connect(server, anna, { provider: "sample-wiki" });
    expect({
      kept,
      ended,
      logged: ["undeclared_code", "stale_refresh_token"].filter((code) =>
        lines.includes(code)
      ),
      refusalsLogged: lines.includes("oauth.refresh_failed"),
      stored,
      inPlace: again === annas,
      annas: await stateOf(annas),
      renewal: await outcome(accessTokenFor(env, annas)),
    }).toStrictEqual({
      kept: Array.from({ length: 4 }, () => ({
        renewal: "connection.refresh_failed",
        annas: { status: "active", tokens: 1 },
      })),
      ended: [
        {
          renewal: "connect.connection_inactive",
          annas: { status: "needs_reauth", tokens: 0 },
        },
      ],
      logged: [],
      refusalsLogged: true,
      stored: false,
      inPlace: true,
      annas: { status: "active", tokens: 1 },
      renewal: "ok",
    });
  });

  it("GA4: sends no token of Grasp's old app with its new one, and moves everyone to the new app as they sign in again", async () => {
    const server = notesServer();
    const anna = someone();
    const ben = someone();
    const annas = await connect(server, anna);
    const another = { id: "grasp-sample-notes-2", secret: "sample-notes-2" };
    server.registrations.push(registration(another, relayRedirect));
    const replaced = withClients({
      ...appClients,
      "connector:sample-notes": another,
    });
    await stale(annas);
    const exchangesBefore = tokenRequests().length;
    const renewed = await outcome(accessTokenFor(replaced, annas));
    const renewalsSent = tokenRequests().length - exchangesBefore;
    const bens = await connect(server, ben, { at: replaced });
    expect({
      renewed,
      renewalsSent,
      annas: await stateOf(annas),
      bens: await stateOf(bens),
      row: await notesRow(),
      moved: await notesEvents("connector.moved"),
    }).toStrictEqual({
      renewed: "connection.provider_unavailable",
      renewalsSent: 0,
      annas: { status: "needs_reauth", tokens: 0 },
      bens: { status: "active", tokens: 1 },
      row: {
        registration: "grasp",
        client_id: another.id,
        client_secret: null,
      },
      moved: [
        {
          actor: "system",
          connector: "sample-notes",
          from: `${sampleNotesOrigin}/mcp`,
          url: `${sampleNotesOrigin}/mcp`,
          needsReauth: 1,
          tokensDropped: 1,
          revokesGivenUp: 0,
          heldDropped: 0,
          choicesCleared: 0,
        },
      ],
    });
  });

  it.each([
    [
      "the sign-in its manifest pins",
      async () => {
        // As written for another sign-in than this release pins.
        await env.DB.prepare(
          "UPDATE connectors SET token_endpoint = ? WHERE id = 'sample-notes'"
        )
          .bind(`${offPin}/token`)
          .run();
        return env;
      },
    ],
    [
      "Grasp's app",
      () =>
        withClients({
          ...appClients,
          "connector:sample-notes": { id: "grasp-sample-notes-2", secret: "2" },
        }),
    ],
    ["the deployment's entry, removed,", () => withoutGrasps()],
    [
      "the deployment's entry, no client any more,",
      () =>
        withClients({
          ...appClients,
          "connector:sample-notes": "not-a-client",
        }),
    ],
  ])(
    "GA4, GA8: redeems no code for a sign-in that %s changed under, and sends it nowhere",
    async (_, change) => {
      const server = notesServer();
      const anna = someone();
      const { url } = await start(anna);
      const answer = server.consent(url);
      const after = await change();
      const before = sent.length;
      const finished = await outcome(finish(anna, answer, after));
      // Spent with it: the same answer is taken no more.
      const again = await outcome(finish(anna, answer));
      const made = await env.DB.prepare(
        "SELECT count(*) AS made FROM connections WHERE provider = 'sample-notes'"
      ).first<number>("made");
      expect({
        finished,
        again,
        sent: sent.slice(before),
        issued: server.tokens.size,
        made,
      }).toStrictEqual({
        finished: "connection.provider_unavailable",
        again: "connection.flow_invalid",
        sent: [],
        issued: 0,
        made: 0,
      });
    }
  );

  it("GA4: redeems a code with the secret Grasp replaced its app's with since the sign-in started, never the old one", async () => {
    const server = notesServer();
    const anna = someone();
    const { url } = await start(anna);
    const answer = server.consent(url);
    const rotated = { id: grasp.id, secret: "sample-notes-rotated" };
    for (const each of server.registrations) {
      each.clientSecret = rotated.secret;
    }
    const annas = await finish(
      anna,
      answer,
      withClients({ ...appClients, "connector:sample-notes": rotated })
    );
    expect({
      annas: await stateOf(annas),
      sentWith: tokenRequests().map(({ headers }) => headers.authorization),
    }).toStrictEqual({
      annas: { status: "active", tokens: 1 },
      sentWith: [`Basic ${btoa(`${rotated.id}:${rotated.secret}`)}`],
    });
  });

  it.each([
    [
      "its row names a revocation endpoint off the pin",
      async () => {
        await env.DB.prepare(
          "UPDATE connectors SET revocation_endpoint = ? WHERE id = 'sample-notes'"
        )
          .bind(`${offPin}/revoke`)
          .run();
        return { at: env };
      },
      // No try could ever make it: given up at the first.
      { revoke: { tries: null, givenUp: "moved" }, held: false },
    ],
    [
      "Grasp replaced its app with another",
      (server: LinearMcpFake) => {
        const another = { id: "grasp-sample-notes-2", secret: "notes-2" };
        server.registrations.push(registration(another, relayRedirect));
        return {
          at: withClients({
            ...appClients,
            "connector:sample-notes": another,
          }),
        };
      },
      { revoke: { tries: 1, givenUp: null }, held: true },
    ],
    [
      "Grasp's app was removed",
      (server: LinearMcpFake) => ({
        at: withoutGrasps(),
        client: companys(server),
      }),
      { revoke: { tries: 1, givenUp: null }, held: true },
    ],
  ])(
    "GA4, GA8: sends no owed revoke once %s, and gives it up, its token deleted, by the time the connector moves",
    async (_, change, tried) => {
      const server = notesServer();
      const anna = someone();
      const annas = await connect(server, anna);
      const sealed = await owedRevoke(server, anna, annas);
      const moving = await change(server);
      const before = sent.length;
      await retryRevocations(moving.at);
      const retried = {
        sent: sent.slice(before),
        revoke: await revokeOf(annas),
        held: await stores(sealed),
      };
      // The next sign-in moves the row: with Grasp's app as it is now, or
      // the company's client an admin enters.
      const { client } = { client: undefined, ...moving };
      const ada = someone("admin");
      await connect(
        server,
        ada,
        client === undefined
          ? { at: moving.at }
          : { at: moving.at, client, direct: true }
      );
      const moved = {
        revoke: await revokeOf(annas),
        held: await stores(sealed),
      };
      // Due or not, nothing is left to try.
      await retryRevocations(moving.at);
      expect({
        retried,
        moved,
        // RFC 7009's request: a token, and no grant type.
        revokes: sent
          .slice(before)
          .filter(({ body }) => new URLSearchParams(body).has("token")),
      }).toStrictEqual({
        retried: { sent: [], ...tried },
        moved: { revoke: { tries: null, givenUp: "moved" }, held: false },
        revokes: [],
      });
    }
  );

  it("GA5: asks an admin for the company's client where the deployment has no app of Grasp's, and signs everyone in through it, straight back to the deployment", async () => {
    const server = notesServer();
    const client = companys(server, hostedOrigin);
    const ada = someone("admin");
    const anna = someone();
    const without = withoutGrasps();
    const broken = withClients({
      ...appClients,
      "connector:sample-notes": "not-a-client",
    });
    const before = {
      shown: await companyClientIn(without),
      brokenShown: await companyClientIn(broken),
      member: await outcome(start(anna, { at: without })),
      admin: await outcome(start(ada, { at: without })),
      brokenMember: await outcome(start(anna, { at: broken })),
      brokenAdmin: await outcome(start(ada, { at: broken })),
    };
    // Hosted behind the relay, the company's client still names the
    // deployment's own callback, as registered at the vendor.
    const adas = await start(ada, { at: without, client });
    const adasUrl = new URL(adas.url);
    await finish(ada, server.consent(adas.url), without);
    const annas = await start(anna, { at: without });
    const annasId = await finish(anna, server.consent(annas.url), without);
    expect({
      before,
      after: await companyClientIn(without),
      adas: {
        relayed: adas.relayed,
        clientId: adasUrl.searchParams.get("client_id"),
        redirect: adasUrl.searchParams.get("redirect_uri"),
      },
      annasRelayed: annas.relayed,
      annas: await stateOf(annasId),
      row: await registrationNow(),
    }).toStrictEqual({
      before: {
        shown: "needed",
        brokenShown: "needed",
        member: "connection.client_required",
        admin: "connection.client_required",
        brokenMember: "connection.client_required",
        brokenAdmin: "connection.client_required",
      },
      after: "entered",
      adas: {
        relayed: false,
        clientId: client.id,
        redirect: `${hostedOrigin}${connectionCallbackPath}`,
      },
      annasRelayed: false,
      annas: { status: "active", tokens: 1 },
      row: "preregistered",
    });
  });

  it("GA6: keeps the company's client once Grasp's app is there, and after a release moves the server asks the admin again, never moving to Grasp's", async () => {
    const server = notesServer();
    const client = companys(server);
    const ada = someone("admin");
    const anna = someone();
    const without = withoutGrasps();
    await connect(server, ada, { at: without, client, direct: true });
    const annas = await connect(server, anna, { at: without, direct: true });
    // Grasp's app is now the deployment's.
    const bens = await start(someone(), { direct: true });
    const kept = {
      shown: await companyClientIn(),
      ben: new URL(bens.url).searchParams.get("client_id"),
      annas: await stateOf(annas),
      row: await registrationNow(),
    };
    await env.DB.prepare(
      "UPDATE connectors SET url = ?1, server = ?1 WHERE id = 'sample-notes'"
    )
      .bind("https://mcp.sample-notes-old.test/mcp")
      .run();
    const moved = {
      shown: await companyClientIn(),
      member: await outcome(start(anna, { direct: true })),
      row: await registrationNow(),
    };
    expect({ kept, moved }).toStrictEqual({
      kept: {
        shown: "entered",
        ben: client.id,
        annas: { status: "active", tokens: 1 },
        row: "preregistered",
      },
      moved: {
        shown: "needed",
        member: "connection.client_required",
        row: "preregistered",
      },
    });
  });

  it("GA6: takes the company's client in place of Grasp's only as an admin enters it, recorded, everyone signing in again", async () => {
    const server = notesServer();
    const client = companys(server);
    const ada = someone("admin");
    const anna = someone();
    const annas = await connect(server, anna);
    // A member gives no client.
    const memberGives = await outcome(start(anna, { client }));
    const switched = sent.length;
    const adas = await start(ada, { client, direct: true });
    const entered = await notesEvents("connector.client_entered");
    const annasBefore = await stateOf(annas);
    // Both sign in through the company's client, end to end.
    await finish(ada, server.consent(adas.url));
    const again = await connect(server, anna, { direct: true });
    const since = sent.slice(switched);
    expect({
      memberGives,
      annas: annasBefore,
      again: await stateOf(again),
      graspsSecretSent: since.filter((each) => carriesSecret(each)),
      companysSecretTo: [
        ...new Set(
          since
            .filter((each) => carriesSecret(each, client))
            .map(({ url }) => url)
        ),
      ],
      row: await registrationNow(),
      entered: entered.map(
        ({ actor, clientId, needsReauth, tokensDropped }) => ({
          actor,
          clientId,
          needsReauth,
          tokensDropped,
        })
      ),
    }).toStrictEqual({
      memberGives: "role.forbidden",
      annas: { status: "needs_reauth", tokens: 0 },
      again: { status: "active", tokens: 1 },
      graspsSecretSent: [],
      companysSecretTo: [`${sampleNotesOrigin}/token`],
      row: "preregistered",
      entered: [
        {
          actor: "person",
          clientId: client.id,
          needsReauth: 1,
          tokensDropped: 1,
        },
      ],
    });
  });

  it("GA6: moves a row that registered itself to Grasp's app, clearing the secret it was given and sending none of its connections' tokens with Grasp's", async () => {
    const server = notesServer();
    const client = companys(server);
    const ada = someone("admin");
    const anna = someone();
    const ben = someone();
    const without = withoutGrasps();
    await connect(server, ada, { at: without, client, direct: true });
    const annas = await connect(server, anna, { at: without, direct: true });
    const bens = await connect(server, ben, { at: without, direct: true });
    // As written while a release had the server register Grasp itself, as a
    // client with a secret.
    await env.DB.prepare(
      "UPDATE connectors SET registration = 'dynamic' WHERE id = 'sample-notes'"
    ).run();
    const sealedSecret = await env.DB.prepare(
      "SELECT client_secret FROM connectors WHERE id = 'sample-notes'"
    ).first<string>("client_secret");
    const bensSealed = await owedRevoke(server, ben, bens);
    await stale(annas);
    const before = sent.length;
    const caras = await connect(server, someone());
    const used = await outcome(accessTokenFor(env, annas));
    await retryRevocations(env);
    expect({
      sealed: sealedSecret !== null,
      row: await notesRow(),
      secretKept: await stores(sealedSecret ?? ""),
      annas: await stateOf(annas),
      used,
      bens: await revokeOf(bens),
      bensTokenKept: await stores(bensSealed),
      caras: await stateOf(caras),
      // Grasp's app sent one request: Cara's own code.
      withGrasps: sent
        .slice(before)
        .filter((each) => carriesSecret(each))
        .map(({ url, body }) => [
          url,
          new URLSearchParams(body).get("grant_type"),
        ]),
      withOwn: sent.slice(before).filter((each) => carriesSecret(each, client)),
    }).toStrictEqual({
      sealed: true,
      row: { registration: "grasp", client_id: grasp.id, client_secret: null },
      secretKept: false,
      annas: { status: "needs_reauth", tokens: 0 },
      used: "connect.connection_inactive",
      bens: { tries: null, givenUp: "moved" },
      bensTokenKept: false,
      caras: { status: "active", tokens: 1 },
      withGrasps: [[`${sampleNotesOrigin}/token`, "authorization_code"]],
      withOwn: [],
    });
  });

  it("GA6: leaves its connections with no client once Grasp's app is removed, and asks an admin for the company's", async () => {
    const server = notesServer();
    const anna = someone();
    const annas = await connect(server, anna);
    const without = withoutGrasps();
    await stale(annas);
    const exchangesBefore = tokenRequests().length;
    expect({
      renewed: await outcome(accessTokenFor(without, annas)),
      renewalsSent: tokenRequests().length - exchangesBefore,
      shown: await companyClientIn(without),
      member: await outcome(start(anna, { at: without })),
      row: await registrationNow(),
    }).toStrictEqual({
      renewed: "connection.provider_unavailable",
      renewalsSent: 0,
      shown: "needed",
      member: "connection.client_required",
      row: "grasp",
    });
  });

  it("GA6: says a refusal of Grasp's app is no admin's to answer, and a refusal of the company's client is", async () => {
    const server = notesServer();
    const ada = someone("admin");
    const anna = someone();
    // Grasp's app, with a secret its vendor turns down.
    const turnedDown = withClients({
      ...appClients,
      "connector:sample-notes": { id: grasp.id, secret: "not-grasps" },
    });
    const annas = await start(anna, { at: turnedDown });
    const graspRefused = await outcome(
      finish(anna, server.consent(annas.url), turnedDown)
    );
    // The company's client, entered with a secret its vendor turns down.
    const client = companys(server);
    const adas = await start(ada, {
      client: { id: client.id, secret: "not-acmes" },
      direct: true,
    });
    const companyRefused = await outcome(finish(ada, server.consent(adas.url)));
    expect({
      graspRefused,
      companyRefused,
      row: await registrationNow(),
    }).toStrictEqual({
      graspRefused: "connection.provider_refused",
      companyRefused: "connection.client_refused",
      row: "preregistered",
    });
  });

  it.each([
    [
      "an authorization server",
      "/.well-known/oauth-protected-resource/mcp",
      (metadata: Record<string, unknown>) => ({
        ...metadata,
        authorization_servers: [offPin],
      }),
    ],
    [
      "an authorization endpoint",
      "/.well-known/oauth-authorization-server",
      (metadata: Record<string, unknown>) => ({
        ...metadata,
        authorization_endpoint: `${offPin}/authorize`,
      }),
    ],
    [
      "a token endpoint",
      "/.well-known/oauth-authorization-server",
      (metadata: Record<string, unknown>) => ({
        ...metadata,
        token_endpoint: `${offPin}/token`,
      }),
    ],
    [
      "a revocation endpoint",
      "/.well-known/oauth-authorization-server",
      (metadata: Record<string, unknown>) => ({
        ...metadata,
        revocation_endpoint: `${offPin}/token`,
      }),
    ],
    [
      "its token endpoint with its host in capitals",
      "/.well-known/oauth-authorization-server",
      (metadata: Record<string, unknown>) => ({
        ...metadata,
        token_endpoint: "https://MCP.SAMPLE-NOTES.TEST/token",
      }),
    ],
    [
      "its token endpoint with its port",
      "/.well-known/oauth-authorization-server",
      (metadata: Record<string, unknown>) => ({
        ...metadata,
        token_endpoint: `${sampleNotesOrigin}:443/token`,
      }),
    ],
    [
      "its token endpoint with a closing slash",
      "/.well-known/oauth-authorization-server",
      (metadata: Record<string, unknown>) => ({
        ...metadata,
        token_endpoint: `${sampleNotesOrigin}/token/`,
      }),
    ],
    [
      "no revocation endpoint",
      "/.well-known/oauth-authorization-server",
      ({
        revocation_endpoint: _pinned,
        ...metadata
      }: Record<string, unknown>) => metadata,
    ],
  ])(
    "GA8: refuses metadata naming %s, off the sign-in its manifest pins as written, before anything is sent with Grasp's app",
    async (_, path, change) => {
      const server = notesServer();
      answeringMetadata(server, path, change);
      // Elsewhere is a faithful authorization server of its own, which
      // would take Grasp's app.
      const other = linearMcpFake(offPin);
      other.registrations.push(registration(grasp, relayRedirect));
      servers.set(other.origin, async (request) => await other.handle(request));
      dns.set(new URL(offPin).hostname, ["34.120.10.9"]);
      const anna = someone();
      const ada = someone("admin");
      expect({
        member: await outcome(start(anna)),
        admin: await outcome(start(ada)),
        row: await notesRow(),
        withSecret: sent.filter((each) => carriesSecret(each)),
        // Its metadata alone was read there.
        elsewhere: sent
          .filter(({ url }) => url.startsWith(offPin))
          .map(({ url }) => new URL(url).pathname)
          .filter((at) => !at.startsWith("/.well-known/")),
      }).toStrictEqual({
        member: "connection.sign_in_unsupported",
        admin: "connection.sign_in_unsupported",
        row: null,
        withSecret: [],
        elsewhere: [],
      });
    }
  );

  it("GA8: sends the company's client an admin enters in place of Grasp's nowhere while the metadata is off the pin, and to the pinned token endpoint alone once it isn't", async () => {
    const server = notesServer();
    const client = companys(server);
    const ada = someone("admin");
    const without = withoutGrasps();
    let tokensAt = offPin;
    answeringMetadata(
      server,
      "/.well-known/oauth-authorization-server",
      (metadata) => ({ ...metadata, token_endpoint: `${tokensAt}/token` })
    );
    dns.set(new URL(offPin).hostname, ["34.120.10.9"]);
    const entered = await outcome(
      start(ada, { at: without, client, direct: true })
    );
    const off = {
      entered,
      row: await notesRow(),
      withSecret: sent.filter((each) => carriesSecret(each, client)),
    };
    tokensAt = sampleNotesOrigin;
    const adas = await connect(server, ada, {
      at: without,
      client,
      direct: true,
    });
    expect({
      off,
      adas: await stateOf(adas),
      row: await registrationNow(),
      secretTo: sent
        .filter((each) => carriesSecret(each, client))
        .map(({ url }) => url),
    }).toStrictEqual({
      off: {
        entered: "connection.sign_in_unsupported",
        row: null,
        withSecret: [],
      },
      adas: { status: "active", tokens: 1 },
      row: "preregistered",
      secretTo: [`${sampleNotesOrigin}/token`],
    });
  });

  it.each(["issuer", "token_endpoint", "revocation_endpoint"])(
    "GA8: redeems, renews and revokes nothing with the company's client through a row whose %s is off the pin, owes no revoke, and asks for it again",
    async (column) => {
      const server = notesServer();
      const client = companys(server);
      const ada = someone("admin");
      const anna = someone();
      const ben = someone();
      const cara = someone();
      const at = withoutGrasps();
      await connect(server, ada, { at, client, direct: true });
      const annas = await connect(server, anna, { at, direct: true });
      await choose(annas, "list_issues", "read");
      const caras = await connect(server, cara, { at, direct: true });
      // Ben left one whose revoke was owed before.
      const earlier = await connect(server, ben, { at, direct: true });
      const sealed = await owedRevoke(server, ben, earlier);
      const bens = await start(ben, { at, direct: true });
      const answer = server.consent(bens.url);
      // As kept from metadata the manifest doesn't pin.
      await env.DB.prepare(
        `UPDATE connectors SET ${column} = ? WHERE id = 'sample-notes'`
      )
        .bind(`${offPin}/${column}`)
        .run();
      const before = sent.length;
      const redeemed = await outcome(finish(ben, answer, at));
      const called = await outcome(
        callAsIs(chatAgent(anna), {
          connectionId: annas,
          action: "list_issues",
          input: {},
        })
      );
      const fresh = await outcome(accessTokenFor(at, annas));
      await stale(annas);
      const renewed = await outcome(accessTokenFor(at, annas));
      const annasSealed = await env.DB.prepare(
        "SELECT sealed FROM connection_tokens WHERE connection_id = ?"
      )
        .bind(annas)
        .first<string>("sealed");
      const revoked = await outcome(
        disconnect(at, { person: anna, connectionId: annas })
      );
      expect({
        redeemed,
        called,
        fresh,
        renewed,
        revoked,
        erased: [
          await outcome(erasePersonal(at, { ownerUserId: cara.userId })),
          await outcome(erasePersonal(at, { ownerUserId: ben.userId })),
        ],
        sent: sent.slice(before),
        states: [await stateOf(annas), await stateOf(caras)],
        owed: await env.DB.prepare(
          "SELECT count(*) AS owed FROM token_revocations"
        ).first("owed"),
        events: await disconnectsOf(annas),
        // For the company's admins to revoke by hand.
        revokes: [
          await revokeOf(annas),
          await revokeOf(caras),
          await revokeOf(earlier),
        ],
        sealedKept: [await stores(annasSealed ?? ""), await stores(sealed)],
        shown: await companyClientIn(at),
        member: await outcome(start(someone(), { at, direct: true })),
      }).toStrictEqual({
        redeemed: "connection.client_reentry_required",
        called: "connection.client_reentry_required",
        fresh: "connection.client_reentry_required",
        renewed: "connection.client_reentry_required",
        revoked: "ok",
        erased: ["ok", "ok"],
        sent: [],
        states: [
          { status: "disconnected", tokens: 0 },
          { status: "disconnected", tokens: 0 },
        ],
        owed: 0,
        events: [{ pending: undefined, givenUp: "moved" }],
        revokes: Array.from({ length: 3 }, () => ({
          tries: null,
          givenUp: "moved",
        })),
        sealedKept: [false, false],
        shown: "needed",
        member: "connection.client_required",
      });
    }
  );

  it("GA8: owes the revoke of a sign-in made as its connection was stopped off the pin, rather than give it up, and its event says so", async () => {
    const server = notesServer();
    const client = companys(server);
    const ada = someone("admin");
    const anna = someone();
    await connect(server, ada, { client, direct: true });
    const annas = await connect(server, anna, { direct: true });
    await env.DB.prepare(
      "UPDATE connectors SET token_endpoint = ? WHERE id = 'sample-notes'"
    )
      .bind(`${offPin}/token`)
      .run();
    // Just before her disconnect lands, an admin enters the client again
    // and Anna signs in at the pinned sign-in: her tokens are its own now.
    let again: string | undefined;
    const racing: Env = {
      ...env,
      DB: racingDb(async () => {
        if (again === undefined) {
          again = "";
          await connect(server, ada, { client, direct: true });
          again = await connect(server, anna, { direct: true });
        }
      }),
    };
    await disconnect(racing, { person: anna, connectionId: annas });
    const stopped = {
      annas: await stateOf(annas),
      revoke: await revokeOf(annas),
      events: await disconnectsOf(annas),
    };
    await env.DB.prepare("UPDATE token_revocations SET retry_at = 0").run();
    await retryRevocations(env);
    expect({
      sameConnection: again === annas,
      stopped,
      revoked: [...server.tokens.values()].some(({ revoked }) => revoked),
      after: await revokeOf(annas),
    }).toStrictEqual({
      sameConnection: true,
      stopped: {
        annas: { status: "disconnected", tokens: 0 },
        revoke: { tries: 0, givenUp: null },
        events: [{ pending: true, givenUp: undefined }],
      },
      // Made, at the pinned sign-in.
      revoked: true,
      after: { tries: null, givenUp: null },
    });
  });

  it("GA8: says nothing of a revoke in the event of a connection whose row moved, its tokens gone, as it was stopped off the pin", async () => {
    const server = notesServer();
    const client = companys(server);
    const ada = someone("admin");
    const anna = someone();
    await connect(server, ada, { client, direct: true });
    const annas = await connect(server, anna, { direct: true });
    await env.DB.prepare(
      "UPDATE connectors SET token_endpoint = ? WHERE id = 'sample-notes'"
    )
      .bind(`${offPin}/token`)
      .run();
    // Just before her disconnect lands, an admin enters the client again.
    let moved = false;
    const racing: Env = {
      ...env,
      DB: racingDb(async () => {
        if (!moved) {
          moved = true;
          await connect(server, ada, { client, direct: true });
        }
      }),
    };
    await disconnect(racing, { person: anna, connectionId: annas });
    expect({
      moved,
      annas: await stateOf(annas),
      events: await disconnectsOf(annas),
    }).toStrictEqual({
      moved: true,
      annas: { status: "disconnected", tokens: 0 },
      events: [{ pending: undefined, givenUp: undefined }],
    });
  });

  it("GA8: says a row off the pin needs no client of an admin's where the next sign-in moves it to Grasp's app by itself", async () => {
    const server = notesServer();
    const anna = someone();
    const annas = await connect(server, anna);
    // As written when the server registered a client for the deployment,
    // before a release had it sign in with Grasp's app.
    await env.DB.prepare(
      "UPDATE connectors SET registration = 'dynamic', token_endpoint = ? WHERE id = 'sample-notes'"
    )
      .bind(`${offPin}/token`)
      .run();
    const used = await outcome(accessTokenFor(env, annas));
    const withNone = await outcome(accessTokenFor(withoutGrasps(), annas));
    const bens = await connect(server, someone());
    expect({
      used,
      withNone,
      bens: await stateOf(bens),
      row: await registrationNow(),
    }).toStrictEqual({
      used: "connection.provider_unavailable",
      // With no app of Grasp's, only an admin's client moves it.
      withNone: "connection.client_reentry_required",
      bens: { status: "active", tokens: 1 },
      row: "grasp",
    });
  });

  it("GA8: connects where the metadata names a revocation endpoint its manifest pins none of, and never uses it, whatever address it has", async () => {
    const wiki = appClients["connector:sample-wiki"];
    const server = vendorServer(sampleWikiOrigin, wiki);
    const anna = someone();
    const ben = someone();
    const annas = await connect(server, anna, { provider: "sample-wiki" });
    // Learned again, now naming one that resolves nowhere.
    await env.DB.prepare(
      "DELETE FROM connectors WHERE id = 'sample-wiki'"
    ).run();
    answeringMetadata(
      server,
      "/.well-known/oauth-authorization-server",
      (metadata) => ({
        ...metadata,
        revocation_endpoint: "https://nowhere.sample-wiki.test/revoke",
      })
    );
    const bens = await connect(server, ben, { provider: "sample-wiki" });
    const before = sent.length;
    const disconnected = [
      await outcome(disconnect(env, { person: anna, connectionId: annas })),
      await outcome(disconnect(env, { person: ben, connectionId: bens })),
    ];
    expect({
      disconnected,
      // Nowhere to revoke: their tokens go, and the vendor hears nothing.
      sent: sent.slice(before),
      kept: await env.DB.prepare(
        "SELECT revocation_endpoint FROM connectors WHERE id = 'sample-wiki'"
      ).first("revocation_endpoint"),
      annas: await stateOf(annas),
      bens: await stateOf(bens),
      revokes: [await revokeOf(annas), await revokeOf(bens)],
    }).toStrictEqual({
      disconnected: ["ok", "ok"],
      sent: [],
      kept: null,
      annas: { status: "disconnected", tokens: 0 },
      bens: { status: "disconnected", tokens: 0 },
      revokes: [
        { tries: null, givenUp: null },
        { tries: null, givenUp: null },
      ],
    });
  });

  it.each([
    "issuer",
    "authorization_endpoint",
    "token_endpoint",
    "revocation_endpoint",
  ])(
    "GA8: binds Grasp's app to no request of a row whose %s is off the sign-in its manifest pins, and its next sign-in learns the pinned one again",
    async (column) => {
      const server = notesServer();
      const anna = someone();
      const annas = await connect(server, anna);
      // As written for another sign-in than this release pins.
      await env.DB.prepare(
        `UPDATE connectors SET ${column} = ? WHERE id = 'sample-notes'`
      )
        .bind(`${offPin}/${column}`)
        .run();
      await stale(annas);
      const before = sent.length;
      const renewed = await outcome(accessTokenFor(env, annas));
      const renewal = sent.slice(before);
      const bens = await connect(server, someone());
      const pinned = await env.DB.prepare(
        "SELECT issuer, authorization_endpoint, token_endpoint, revocation_endpoint FROM connectors WHERE id = 'sample-notes'"
      ).first();
      expect({
        renewed,
        renewal,
        annas: await stateOf(annas),
        bens: await stateOf(bens),
        pinned,
      }).toStrictEqual({
        renewed: "connection.provider_unavailable",
        renewal: [],
        annas: { status: "needs_reauth", tokens: 0 },
        bens: { status: "active", tokens: 1 },
        pinned: {
          issuer: sampleNotesOrigin,
          authorization_endpoint: `${sampleNotesOrigin}/authorize`,
          token_endpoint: `${sampleNotesOrigin}/token`,
          revocation_endpoint: `${sampleNotesOrigin}/token`,
        },
      });
    }
  );

  it("GA8: sends nothing with Grasp's app to revoke at a revocation endpoint its row names off the pin", async () => {
    const server = notesServer();
    const anna = someone();
    const annas = await connect(server, anna);
    await env.DB.prepare(
      "UPDATE connectors SET revocation_endpoint = ? WHERE id = 'sample-notes'"
    )
      .bind(`${offPin}/revoke`)
      .run();
    const before = sent.length;
    const disconnected = await outcome(
      disconnect(env, { person: anna, connectionId: annas })
    );
    expect({
      disconnected,
      sent: sent.slice(before),
      annas: await stateOf(annas),
      revoke: await revokeOf(annas),
    }).toStrictEqual({
      disconnected: "ok",
      sent: [],
      annas: { status: "disconnected", tokens: 0 },
      revoke: { tries: null, givenUp: "moved" },
    });
  });

  it("GA8: moves a row whose pin a release changed once, when two people connect at once, and keeps the first one's sign-in", async () => {
    const server = notesServer();
    const anna = someone();
    const annas = await connect(server, anna);
    // As written under the pin of the release before: same server, same client.
    await env.DB.prepare(
      "UPDATE connectors SET token_endpoint = ? WHERE id = 'sample-notes'"
    )
      .bind(`${offPin}/token`)
      .run();
    const ben = someone();
    const cara = someone();
    let caras = { url: "", relayed: false };
    // Cara's connect moves the row as Ben's has read it and is about to.
    let raced = false;
    const racing: Env = {
      ...env,
      DB: racingDb(async () => {
        if (!raced) {
          raced = true;
          caras = await start(cara);
        }
      }),
    };
    const bens = await start(ben, { at: racing });
    const carasId = await outcome(finish(cara, server.consent(caras.url)));
    const bensId = await outcome(finish(ben, server.consent(bens.url)));
    const moved = await notesEvents("connector.moved");
    expect({
      raced,
      carasId,
      bensId,
      annas: await stateOf(annas),
      moves: moved.map(({ actor, needsReauth }) => ({ actor, needsReauth })),
    }).toStrictEqual({
      raced: true,
      carasId: "ok",
      bensId: "ok",
      annas: { status: "needs_reauth", tokens: 0 },
      moves: [{ actor: "system", needsReauth: 1 }],
    });
  });

  it("GA6: moves a row Grasp's app signed in for once the release signs its connector in another way, rather than leave it with no client", async () => {
    const anna = someone();
    await connectLinear("linear", anna, "personal", linearItself);
    const registered = await env.DB.prepare(
      "SELECT registration FROM connectors WHERE id = 'linear'"
    ).first("registration");
    // As written while a release had Linear sign in with Grasp's app.
    await env.DB.prepare(
      "UPDATE connectors SET registration = 'grasp', client_id = ?, client_secret = NULL, client_authentication = 'client_secret_basic' WHERE id = 'linear'"
    )
      .bind(grasp.id)
      .run();
    const bens = await outcome(
      connectLinear("linear", someone(), "personal", linearItself)
    );
    expect({
      bens,
      registration: await env.DB.prepare(
        "SELECT registration FROM connectors WHERE id = 'linear'"
      ).first("registration"),
    }).toStrictEqual({ bens: "ok", registration: registered });
  });

  it("GA7: is no connector an admin makes from a URL, whose sign-in pinned as a built-in's is refused before its server is asked anything", async () => {
    const own = linearMcpFake("https://mcp.own-notes.test");
    servers.set(own.origin, async (request) => await own.handle(request));
    dns.set(new URL(own.origin).hostname, ["34.120.10.6"]);
    const oauth = {
      issuer: own.origin,
      authorizationEndpoint: `${own.origin}/authorize`,
      tokenEndpoint: `${own.origin}/token`,
      revocationEndpoint: `${own.origin}/token`,
    };
    /**
     * What core sends for its server, `declared` in its code in place of
     * how it registers, and `written` in its source.
     */
    const claiming = (
      declared: string,
      written: string,
      client?: AddBuiltConnector["client"]
    ) => {
      const built = builtConnector(
        admin(),
        {
          name: urlConnectorId(),
          title: "Own notes",
          mcp: { url: own.url, registration: { header: "x-placeholder" } },
        },
        { client }
      );
      return {
        ...built,
        code: built.code.replace('{header:"x-placeholder"}', () => declared),
        source: built.source.replace(
          '{ header: "x-placeholder" }',
          () => written
        ),
      };
    };
    // Its manifest is one a built-in could have; its source, the one core
    // would generate of its fields, has no word for a pin.
    const refused = await outcome(
      exports.default.addConnector(
        claiming(`"grasp",oauth:${JSON.stringify(oauth)}`, '"grasp"')
      )
    );
    const { host } = new URL(own.origin);
    const companysRefused = await outcome(
      exports.default.addConnector(
        claiming(`"client",oauth:${JSON.stringify(oauth)}`, '"client"', {
          id: "acme-notes",
          secret: "acme-notes-secret",
          tokenHost: host,
          authorizationHost: host,
        })
      )
    );
    const asked = own.metadataRequests.length + own.calls.length;
    const kept = await env.DB.prepare(
      "SELECT count(*) AS kept FROM connectors"
    ).first<number>("kept");
    // The same connector, its server registering it, is taken.
    const registering = await outcome(
      exports.default.addConnector(claiming('"dcr"', '"dcr"'))
    );
    expect({
      refused,
      companysRefused,
      asked,
      kept,
      registering,
    }).toStrictEqual({
      refused: "connection.invalid",
      companysRefused: "connection.invalid",
      asked: 0,
      kept: 0,
      registering: "ok",
    });
  });

  it("GA9: asks the vendor with the parameters its built-in's entry names, each of connect's own once after them, whoever's client signs in, and in no other request", async () => {
    const notes = notesServer();
    const wiki = wikiServer();
    const client = companys(notes, hostedOrigin);
    const ada = someone("admin");
    const anna = someone();
    const annas = await start(anna);
    const annasId = await finish(anna, notes.consent(annas.url));
    await stale(annasId);
    const renewal = await outcome(accessTokenFor(env, annasId));
    const beforeDisconnect = sent.length;
    await disconnect(env, { person: anna, connectionId: annasId });
    // RFC 7009's request: a token, and no grant type.
    const revokes = sent
      .slice(beforeDisconnect)
      .filter(({ body }) => new URLSearchParams(body).has("token"));
    // Without Grasp's app, an admin enters the company's client.
    const without = withoutGrasps();
    const adas = await start(ada, { at: without, client });
    const adasId = await finish(ada, notes.consent(adas.url), without);
    // Sample wiki's entry names none.
    const wikis = await start(anna, { provider: "sample-wiki" });
    const wikisId = await finish(anna, wiki.consent(wikis.url));
    expect({
      grasps: askedWith(annas.url),
      renewal,
      revokes: revokes.length,
      revokesCarrying: carrying(revokes, "select_account"),
      companys: askedWith(adas.url),
      adas: await stateOf(adasId),
      wiki: askedWith(wikis.url),
      wikis: await stateOf(wikisId),
      // A token exchange, renewal or revoke sends none of them.
      sentCarrying: carrying(sent, "select_account"),
    }).toStrictEqual({
      grasps: {
        ...connectsOwn,
        client_id: [grasp.id],
        resource: [`${sampleNotesOrigin}/mcp`],
        prompt: ["select_account"],
      },
      renewal: "ok",
      revokes: 1,
      revokesCarrying: 0,
      companys: {
        ...connectsOwn,
        client_id: [client.id],
        resource: [`${sampleNotesOrigin}/mcp`],
        prompt: ["select_account"],
      },
      adas: { status: "active", tokens: 1 },
      wiki: {
        ...connectsOwn,
        client_id: [appClients["connector:sample-wiki"].id],
        resource: [`${sampleWikiOrigin}/mcp`],
      },
      wikis: { status: "active", tokens: 1 },
      sentCarrying: 0,
    });
  });

  it("GA9: asks with no parameter a stored manifest names for a connector made from a URL, whose sign-in only a release's entry could add to", async () => {
    const client = { id: "acme-linear", secret: "acme-linear-secret" };
    linear.registrations.push(
      registration(client, `${clientOrigin}${connectionCallbackPath}`)
    );
    const { host } = new URL(linear.url);
    const ada = someone("admin");
    const { id } = await exports.default.addConnector(
      generatedConnector(ada, {
        name: "Linear",
        url: linear.url,
        auth: {
          kind: "oauth",
          client: { ...client, tokenHost: host, authorizationHost: host },
        },
      })
    );
    const asked = await startLinear(id, ada);
    const row = await env.DB.prepare(
      "SELECT version, issuer, authorization_endpoint AS authorizationEndpoint, token_endpoint AS tokenEndpoint, revocation_endpoint AS revocationEndpoint FROM connectors WHERE id = ?"
    )
      .bind(id)
      .first<{
        version: string;
        issuer: string;
        authorizationEndpoint: string;
        tokenEndpoint: string;
        revocationEndpoint: string | null;
      }>();
    const kept = await env.DB.prepare(
      "SELECT manifest FROM connector_versions WHERE id = ?"
    )
      .bind(row?.version)
      .first<string>("manifest");
    const trigger = await env.DB.prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'connector_versions_unchanged'"
    ).first<string>("sql");
    /**
     * Its stored manifest, pinned at `tokenEndpoint` with an account
     * picker, past the trigger that keeps a version as it was written.
     */
    const storing = async (tokenEndpoint: string) => {
      const manifest = z
        .looseObject({ mcp: z.looseObject({}) })
        .parse(JSON.parse(kept ?? ""));
      const change = env.DB.prepare(
        "UPDATE connector_versions SET manifest = ? WHERE id = ?"
      ).bind(
        JSON.stringify({
          ...manifest,
          mcp: {
            ...manifest.mcp,
            oauth: {
              issuer: row?.issuer,
              authorizationEndpoint: row?.authorizationEndpoint,
              tokenEndpoint,
              ...(typeof row?.revocationEndpoint === "string"
                ? { revocationEndpoint: row.revocationEndpoint }
                : {}),
              authorizationParams: { prompt: "select_account" },
            },
          },
        }),
        row?.version
      );
      await env.DB.batch([
        env.DB.prepare("DROP TRIGGER connector_versions_unchanged"),
        change,
        env.DB.prepare(trigger ?? ""),
      ]);
    };
    await storing(row?.tokenEndpoint ?? "");
    const askedAfter = await startLinear(id, ada);
    // That connect reads the stored manifest: a pin off its row's token
    // endpoint stops its client.
    await storing(`${offPin}/token`);
    const offItsPin = await outcome(startLinear(id, ada));
    const resource = [new URL(asked).searchParams.get("resource")];
    expect({
      asked: askedWith(asked),
      askedAfter: askedWith(askedAfter),
      offItsPin,
    }).toStrictEqual({
      asked: { ...connectsOwn, client_id: [client.id], resource },
      askedAfter: { ...connectsOwn, client_id: [client.id], resource },
      offItsPin: "connection.client_reentry_required",
    });
  });
});
