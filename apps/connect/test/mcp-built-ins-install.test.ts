import { installStatePrefix } from "@grasp-os/shared/connections";
import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  installationsDeadlineMs,
  isInstalled,
} from "../src/credentials/installations.ts";
import { finishConnection, startConnection } from "../src/credentials/oauth.ts";
import { appClient } from "../src/credentials/providers.ts";
import { graspClientOf } from "../src/mcp/server-providers.ts";
import { auditEvents, classesNow, outcome, someone } from "./connect.ts";
import { sampleNotesOrigin } from "./fixtures/sample-mcp-grasp-connector.ts";
import { sampleWikiOrigin } from "./fixtures/sample-mcp-grasp-unrevoked-connector.ts";
import { linearMcpFake } from "./linear-mcp-fake.ts";
import type { LinearMcpFake } from "./linear-mcp-fake.ts";
import { dns, mcpInternet, sent, servers } from "./mcp-connectors-harness.ts";
import { appClients } from "./provider-config.ts";

// Installing Grasp's app at a vendor as part of connecting
// (credentials/installations.ts, credentials/oauth.ts `installLeg` and
// `finishInstall`): a built-in signed in to with Grasp's own app whose manifest
// says where the vendor counts the app's installations a person can reach
// (`mcp.installations`). Right after the sign-in, connect counts them with the
// new token; where there are none and the deployment's store names the app's
// install page, the person goes there and comes back through the relay with a
// state of connect's, and connect counts again. Sample notes is the built-in,
// its server connect's faithful fake with a count added. The threat model
// comes first; each case is a way it could fail, or be made to:
//
// IN1  A forged return: someone opens the way back with values of their
//      own (an installation's ID, a setup action) to have Grasp think the
//      app is installed, or to finish another's connection. Nothing but
//      the state is taken (core passes the state alone), and only a new
//      count with the connection's own token says whether it is
//      installed.
// IN2  A state replayed: a second time, by another person, or for a
//      connection that is no longer the one it was made for. The state is
//      single-use, expires with the flow it is kept as, is the person's
//      who signed in, and names its connection sealed: spent, expired,
//      tampered with, another's, or for a connection gone, it is refused,
//      audited, and nothing changes. A sign-in's state is never taken as a
//      way back, nor a way back's as a sign-in, which would redeem a code.
// IN3  An open redirect through the address the person returns to: the
//      way back returns only to where the sign-in started (the flow's
//      `returnTo`, which core holds to its own origin), never to anything
//      the return carries.
// IN4  The person's token sent where the release doesn't pin: the count is
//      a GET to the one URL the built-in's manifest names, on its issuer's
//      host or a name under it (runtime's mcp-manifest.ts, define.test.ts),
//      following no redirect, and nothing of its answer is kept but the
//      count.
// IN5  A connector that isn't the release's declaring a count: a URL-made
//      one can't (the manifest refuses it), nor one the company built
//      (which serves no MCP server: connectors/client-connectors.ts). What is
//      counted is read from the release's entry, never a row, so no admin's
//      server receives a token for a count.
// IN6  The install page from anywhere but the deployment's store, or a
//      store address that leads elsewhere: the address is the store's
//      `install` for Grasp's app, with connect's state alone added, and
//      nothing goes there without it. It is held to an OAuth endpoint's
//      rules (https on a DNS name, canonical, no credentials, port, query
//      or fragment) and to the host of the sign-in the release pins or a
//      name under it; an entry that fails either is refused whole, and no
//      other app's entry takes one.
// IN7  Connecting held up or undone by the vendor's second API, or by what
//      happens on its install page: the connection is kept before anything
//      is counted, a count that fails, isn't a whole number of zero or
//      more, is too long or doesn't answer within one deadline for headers
//      and body leaves the sign-in to end as before, and the way back never
//      changes the connection.
// IN9  A way back raced or outlived: two returns with one state at once
//      finish once; a way back is kept only while the connector's row is
//      the one the sign-in finished with, and only where there is a relay
//      to come back through; whoever returns must still be allowed to
//      manage the connection.
// IN8  A change for anyone else: a connector that counts nothing, one
//      signed in to with the company's client, or an app that is already
//      installed, finishes exactly as before, with no second leg.

mcpInternet();
const audit = auditEvents();

/** Grasp's app at Sample notes' vendor, as the deployment has it in the tests. */
const grasp = appClients["connector:sample-notes"];

/** The stage's relay, and a client hosted behind it. */
const relayOrigin = "https://auth.joingrasp.app";
const hostedOrigin = "https://acme.joingrasp.app";
const relayRedirect = `${relayOrigin}/callback/connections`;

/** A made-up page at Sample notes' vendor where Grasp's app is installed. */
const installPage = `${sampleNotesOrigin}/apps/grasp-sample/installations/new`;

/** Where Sample notes' manifest says its vendor counts installations. */
const countUrl = `${sampleNotesOrigin}/user/installations`;

/** Connect's environment with Grasp's app at Sample notes' vendor naming `install`. */
const withInstall = (install: unknown = installPage): Env => ({
  ...env,
  APP_OAUTH_CLIENTS: JSON.stringify({
    ...appClients,
    "connector:sample-notes": { ...grasp, install },
    "connector:sample-wiki": {
      ...appClients["connector:sample-wiki"],
      install: `${sampleWikiOrigin}/apps/grasp-sample/installations/new`,
    },
  }),
});

/** How the vendor answers a count: a number of installations, or a response of its own. */
type Count = number | (() => Response | Promise<Response>);

/**
 * The vendor's server at `origin`, which knows Grasp's `app`, registered for
 * the relay and a deployment's own callback, counting `count()`
 * installations of the app at `/user/installations`.
 */
const vendorServer = (
  origin: string,
  app: { id: string; secret: string },
  count: () => Count
): LinearMcpFake => {
  const server = linearMcpFake(origin);
  servers.set(server.origin, async (request) => {
    if (new URL(request.url).pathname !== "/user/installations") {
      return await server.handle(request);
    }
    const now = count();
    return typeof now === "number"
      ? Response.json({
          total_count: now,
          installations: Array.from({ length: now }, (_, at) => ({ id: at })),
        })
      : await now();
  });
  dns.set(new URL(server.origin).hostname, ["34.120.10.5"]);
  server.registrations.push({
    clientId: app.id,
    clientSecret: app.secret,
    clientName: "Grasp",
    redirectUris: [relayRedirect, `${hostedOrigin}/api/connections/callback`],
    grantTypes: ["authorization_code", "refresh_token"],
    responseTypes: ["code"],
    tokenEndpointAuthMethod: "client_secret_basic",
    applicationType: "web",
  });
  return server;
};

/** Sample notes' vendor, counting what `vendor.count` says when asked. */
const notesVendor = (first: Count = 0) => {
  const vendor = { count: first };
  const server = vendorServer(sampleNotesOrigin, grasp, () => vendor.count);
  return { server, vendor };
};

type Person = ReturnType<typeof someone>;

/**
 * Signs `person` in to `provider` through the relay, in `at`, or straight
 * back to the deployment where `relayed` is false: what finishing gave.
 */
const signIn = async (
  server: LinearMcpFake,
  person: Person,
  at: Env = withInstall(),
  {
    provider = "sample-notes",
    scope = "personal",
    relayed = true,
  }: {
    provider?: string;
    scope?: "personal" | "shared";
    relayed?: boolean;
  } = {}
) => {
  const { url } = await startConnection(at, {
    person,
    provider,
    scope,
    origin: hostedOrigin,
    ...(relayed ? { callbackOrigin: relayOrigin } : {}),
    returnTo: "/connectors/connector:sample-notes",
  });
  return await finishConnection(at, {
    ...classesNow,
    person,
    ...server.consent(url),
  });
};

/** What starting someone's sign-in to Sample notes in `at` comes to. */
const startIn = async (at: Env) =>
  await outcome(
    startConnection(at, {
      person: someone(),
      provider: "sample-notes",
      scope: "personal",
      origin: hostedOrigin,
      callbackOrigin: relayOrigin,
      returnTo: "/connectors",
    })
  );

/** The state the install page `install` brings the person back with. */
const stateOf = (install: string | undefined): string =>
  install === undefined
    ? ""
    : (new URL(install).searchParams.get("state") ?? "");

/** Finishes `person`'s way back with `state`, as core does, through connect's entry. */
const finishInstall = async (person: Person, state: string, extra = {}) =>
  await exports.default.finishInstall({ person, state, ...extra });

/** The requests that left connect to count installations. */
const counts = () => sent.filter(({ url }) => url.endsWith("/installations"));

/** Connection `id`'s status, and how many token rows it has. */
const connectionNow = async (id: string) =>
  await env.DB.prepare(
    "SELECT status, (SELECT count(*) FROM connection_tokens WHERE connection_id = ?1) AS tokens FROM connections WHERE id = ?1"
  )
    .bind(id)
    .first<{ status: string; tokens: number }>();

/** How many flows connect keeps under way. */
const flowsNow = async () =>
  await env.DB.prepare(
    "SELECT count(*) AS flows FROM oauth_flows"
  ).first<number>("flows");

/** How many ways back were refused as no live flow of the person's, audited. */
const refusals = async () => {
  const events = await audit.events();
  return events.filter(
    ({ action, detail }) =>
      action === "connection.connect" &&
      detail.reason === "connection.flow_invalid"
  ).length;
};

describe("installing Grasp's app at its vendor while connecting", () => {
  beforeEach(async () => {
    // Each test counts the flows it leaves.
    await env.DB.prepare("DELETE FROM oauth_flows").run();
  });

  it("IN8: finishes as before, with no second leg, where the app is installed already", async () => {
    const { server } = notesVendor(2);
    const anna = someone();
    const finished = await signIn(server, anna);
    expect({
      // What it finished with, as a flow without a count does.
      finished: {
        keys: Object.keys(finished).toSorted(),
        returnTo: finished.returnTo,
      },
      connection: await connectionNow(finished.connectionId),
      counted: counts().map(({ url }) => url),
      flows: await flowsNow(),
    }).toStrictEqual({
      finished: {
        keys: ["connectionId", "provider", "returnTo", "startedReads"],
        returnTo: "/connectors/connector:sample-notes",
      },
      connection: { status: "active", tokens: 1 },
      counted: [countUrl],
      flows: 0,
    });
  });

  it("IN6, IN8: counts nothing and sends nobody on where the store names no install page, nor for a built-in that counts nothing", async () => {
    const { server } = notesVendor(0);
    const wiki = vendorServer(
      sampleWikiOrigin,
      appClients["connector:sample-wiki"],
      () => 0
    );
    const finished = {
      // Grasp's app with no install page in the store.
      noPage: await signIn(server, someone(), env),
      // A built-in of Grasp's app whose manifest counts nothing.
      wiki: await signIn(wiki, someone(), withInstall(), {
        provider: "sample-wiki",
      }),
    };
    expect({
      install: [finished.noPage.install, finished.wiki.install],
      counted: counts().length,
      flows: await flowsNow(),
    }).toStrictEqual({
      install: [undefined, undefined],
      counted: 0,
      flows: 0,
    });
  });

  it("IN8: counts nothing with a client the company entered in place of Grasp's app", async () => {
    const { server } = notesVendor(0);
    const company = { id: "acme-notes", secret: "acme-notes-secret" };
    server.registrations.push({
      clientId: company.id,
      clientSecret: company.secret,
      clientName: "Acme",
      redirectUris: [`${hostedOrigin}/api/connections/callback`],
      grantTypes: ["authorization_code", "refresh_token"],
      responseTypes: ["code"],
      tokenEndpointAuthMethod: "client_secret_basic",
      applicationType: "web",
    });
    const ada = someone("admin");
    const at = withInstall();
    const { url } = await startConnection(at, {
      person: ada,
      provider: "sample-notes",
      scope: "personal",
      origin: hostedOrigin,
      callbackOrigin: relayOrigin,
      returnTo: "/connectors",
      client: company,
    });
    const finished = await finishConnection(at, {
      ...classesNow,
      person: ada,
      ...server.consent(url),
    });
    expect({
      install: finished.install,
      counted: counts().length,
      connection: await connectionNow(finished.connectionId),
    }).toStrictEqual({
      install: undefined,
      counted: 0,
      connection: { status: "active", tokens: 1 },
    });
  });

  it("IN4, IN6: sends someone who can reach no installation on to the store's install page, counting with their new token at the pinned URL alone, and back connected once it is installed", async () => {
    const { server, vendor } = notesVendor(0);
    const anna = someone();
    const finished = await signIn(server, anna);
    const page = new URL(finished.install ?? "");
    const state = stateOf(finished.install);
    const [asked] = counts();
    // An owner installs it, on the vendor's page.
    vendor.count = 1;
    const back = await finishInstall(anna, state);
    expect({
      page: `${page.origin}${page.pathname}`,
      added: [...page.searchParams.keys()],
      state: state.startsWith(installStatePrefix),
      methods: counts().map(({ method }) => method),
      asked: {
        url: asked?.url,
        body: asked?.body,
        token: server.tokens.has(
          asked?.headers.authorization?.replace(/^Bearer /u, "") ?? ""
        ),
      },
      // Nothing of a client's secret, the only tokens the person's own.
      elsewhere: counts().filter(({ url }) => url !== countUrl),
      back,
      connection: await connectionNow(finished.connectionId),
      flows: await flowsNow(),
    }).toStrictEqual({
      page: installPage,
      added: ["state"],
      state: true,
      methods: ["GET", "GET"],
      asked: { url: countUrl, body: "", token: true },
      elsewhere: [],
      back: {
        connectionId: finished.connectionId,
        provider: "sample-notes",
        returnTo: "/connectors/connector:sample-notes",
        installed: true,
      },
      connection: { status: "active", tokens: 1 },
      flows: 0,
    });
  });

  it("IN1, IN7: keeps the connection, and says the app still awaits an owner, where the vendor still counts none on the way back", async () => {
    const { server } = notesVendor(0);
    const anna = someone();
    const finished = await signIn(server, anna);
    // A member who could only ask an owner, or who went back without
    // installing: the vendor still counts none, whatever the return says.
    const back = await finishInstall(anna, stateOf(finished.install));
    expect({
      back,
      connection: await connectionNow(finished.connectionId),
      counted: counts().length,
    }).toStrictEqual({
      back: {
        connectionId: finished.connectionId,
        provider: "sample-notes",
        returnTo: "/connectors/connector:sample-notes",
        installed: false,
      },
      connection: { status: "active", tokens: 1 },
      counted: 2,
    });
  });

  it("IN1: takes nothing the vendor's return carries but the state", async () => {
    const { server } = notesVendor(0);
    const anna = someone();
    const finished = await signIn(server, anna);
    await expect(
      outcome(
        finishInstall(anna, stateOf(finished.install), {
          installation_id: "1",
          setup_action: "install",
        })
      )
    ).resolves.toBe("connection.invalid");
  });

  it("IN2: refuses a way back spent, expired, tampered with or another person's, audited, and changes nothing", async () => {
    const { server, vendor } = notesVendor(0);
    const [anna, ben, cara] = [someone(), someone(), someone()];
    const first = await signIn(server, anna);
    const spentState = stateOf(first.install);
    await finishInstall(anna, spentState);
    const expiring = await signIn(server, ben);
    await env.DB.prepare("UPDATE oauth_flows SET expires_at = 0").run();
    const caras = await signIn(server, cara);
    const carasState = stateOf(caras.install);
    vendor.count = 1;
    const outcomes = {
      spent: await outcome(finishInstall(anna, spentState)),
      expired: await outcome(finishInstall(ben, stateOf(expiring.install))),
      tampered: await outcome(
        finishInstall(
          cara,
          `${carasState.slice(0, -1)}${carasState.endsWith("A") ? "B" : "A"}`
        )
      ),
      anothers: await outcome(finishInstall(anna, carasState)),
      // The other person's try spent it, as it does a sign-in's.
      afterAnothers: await outcome(finishInstall(cara, carasState)),
      none: await outcome(finishInstall(anna, "")),
    };
    expect({
      outcomes,
      connections: [
        await connectionNow(first.connectionId),
        await connectionNow(expiring.connectionId),
        await connectionNow(caras.connectionId),
      ],
      refused: await refusals(),
    }).toStrictEqual({
      outcomes: {
        spent: "connection.flow_invalid",
        expired: "connection.flow_invalid",
        tampered: "connection.flow_invalid",
        anothers: "connection.flow_invalid",
        afterAnothers: "connection.flow_invalid",
        none: "connection.invalid",
      },
      connections: [
        { status: "active", tokens: 1 },
        { status: "active", tokens: 1 },
        { status: "active", tokens: 1 },
      ],
      refused: 5,
    });
  });

  it("IN2: refuses a way back for a connection that is gone, and never takes a sign-in's state as one, nor one as a sign-in's", async () => {
    const { server } = notesVendor(0);
    const anna = someone();
    const at = withInstall();
    const gone = await signIn(server, anna);
    await env.DB.prepare(
      "UPDATE connections SET status = 'disconnected' WHERE id = ?"
    )
      .bind(gone.connectionId)
      .run();
    const { url } = await startConnection(at, {
      person: anna,
      provider: "sample-notes",
      scope: "personal",
      origin: hostedOrigin,
      callbackOrigin: relayOrigin,
      returnTo: "/connectors",
    });
    const signInState = new URL(url).searchParams.get("state") ?? "";
    const installing = await signIn(server, anna);
    const before = sent.length;
    const outcomes = {
      gone: await outcome(finishInstall(anna, stateOf(gone.install))),
      signInsState: await outcome(finishInstall(anna, signInState)),
      // A code for it, as if the vendor had sent one.
      asSignIn: await outcome(
        finishConnection(at, {
          ...classesNow,
          person: anna,
          state: stateOf(installing.install),
          code: "a-code",
        })
      ),
    };
    const events = await audit.events();
    const asSignIn = events.at(-1);
    expect({
      outcomes,
      // The refusal names the flow it spent.
      asSignIn: asSignIn?.detail,
      // Nothing exchanged or counted for any of them.
      sent: sent.slice(before).map(({ url: each }) => each),
      // The sign-in it refused as a way back is still there to finish.
      signInLeft: await env.DB.prepare(
        "SELECT count(*) AS flows FROM oauth_flows WHERE return_to = '/connectors'"
      ).first<number>("flows"),
    }).toStrictEqual({
      outcomes: {
        gone: "connection.flow_invalid",
        signInsState: "connection.flow_invalid",
        asSignIn: "connection.flow_invalid",
      },
      asSignIn: {
        provider: "sample-notes",
        scope: "personal",
        outcome: "refused",
        reason: "connection.flow_invalid",
      },
      sent: [],
      signInLeft: 1,
    });
  });

  it("IN7: finishes signing in as before where the count fails, doesn't answer, isn't a count, or redirects, and follows no redirect", async () => {
    const answers: Count[] = [
      () => new Response("unavailable", { status: 503 }),
      () => {
        throw new TypeError("Network connection lost");
      },
      () => Response.json({ installations: [] }),
      () => Response.json({ total_count: "1" }),
      () =>
        new Response("{", { headers: { "content-type": "application/json" } }),
      () => Response.redirect("https://elsewhere.example/count", 302),
    ];
    const finished = [];
    for (const answer of answers) {
      const { server } = notesVendor(answer);
      // oxlint-disable-next-line no-await-in-loop -- one vendor at a time
      const each = await signIn(server, someone());
      finished.push({
        install: each.install,
        // oxlint-disable-next-line no-await-in-loop -- one vendor at a time
        connection: await connectionNow(each.connectionId),
      });
    }
    expect({
      finished,
      redirected: sent.some(({ url }) =>
        url.startsWith("https://elsewhere.example")
      ),
      flows: await flowsNow(),
    }).toStrictEqual({
      finished: answers.map(() => ({
        install: undefined,
        connection: { status: "active", tokens: 1 },
      })),
      redirected: false,
      flows: 0,
    });
  });

  it("IN6: refuses Grasp's app whole where the store's install page breaks an OAuth endpoint's rules or leads off the pinned sign-in's host, and takes it for no other app", async () => {
    notesVendor(0);
    const path = "/apps/grasp-sample/installations/new";
    const shapes = {
      plainHttp: `http://mcp.sample-notes.test${path}`,
      credentials: `https://vendor@mcp.sample-notes.test${path}`,
      port: `https://mcp.sample-notes.test:8443${path}`,
      ipLiteral: `https://34.120.10.5${path}`,
      query: `https://mcp.sample-notes.test${path}?app=1`,
      fragment: `https://mcp.sample-notes.test${path}#install`,
      notCanonical: `https://MCP.sample-notes.test${path}`,
      anotherHost: `https://vendor.example${path}`,
      lookalike: `https://evilmcp.sample-notes.test${path}`,
      parentOfIssuer: `https://sample-notes.test${path}`,
      trailingDot: `https://mcp.sample-notes.test.${path}`,
      rawUnicode: `https://mcp.s\u00E4mple-notes.test${path}`,
      punycodeElsewhere: `https://mcp.xn--smple-notes-l8a.test${path}`,
      notText: 1,
    };
    const taken = {
      issuersHost: `https://mcp.sample-notes.test${path}`,
      underIt: `https://apps.mcp.sample-notes.test${path}`,
    };
    const refused: Record<string, unknown> = {};
    for (const [name, install] of Object.entries(shapes)) {
      const at = withInstall(install);
      refused[name] = {
        app: graspClientOf(at, "sample-notes"),
        // oxlint-disable-next-line no-await-in-loop -- one entry at a time
        start: await startIn(at),
      };
    }
    // An app's own entry, not a built-in's, takes no install page.
    const appsEntry: Env = {
      ...env,
      APP_OAUTH_CLIENTS: JSON.stringify({
        ...appClients,
        microsoft: { ...appClients.microsoft, install: taken.issuersHost },
      }),
    };
    expect({
      refused,
      taken: Object.fromEntries(
        Object.entries(taken).map(([name, install]) => [
          name,
          graspClientOf(withInstall(install), "sample-notes")?.install,
        ])
      ),
      appsEntry: appClient(appsEntry, "microsoft"),
      appsOwn: appClient(env, "microsoft")?.id,
    }).toStrictEqual({
      refused: Object.fromEntries(
        Object.keys(shapes).map((name) => [
          name,
          { app: undefined, start: "connection.client_required" },
        ])
      ),
      taken,
      appsEntry: undefined,
      appsOwn: appClients.microsoft.id,
    });
  });

  it("IN9: counts nothing and keeps no way back where the sign-in came straight back to the deployment, with no relay to return through", async () => {
    const { server } = notesVendor(0);
    const finished = await signIn(server, someone(), withInstall(), {
      relayed: false,
    });
    expect({
      install: finished.install,
      counted: counts().length,
      flows: await flowsNow(),
      connection: await connectionNow(finished.connectionId),
    }).toStrictEqual({
      install: undefined,
      counted: 0,
      flows: 0,
      connection: { status: "active", tokens: 1 },
    });
  });

  it("IN9: keeps no way back where an admin entered the company's client while the vendor counted", async () => {
    const { server } = notesVendor(async () => {
      // The row moves to a company's client as the count is under way.
      await env.DB.prepare(
        "UPDATE connectors SET registration = 'preregistered', client_id = 'acme-notes' WHERE id = 'sample-notes'"
      ).run();
      return Response.json({ total_count: 0 });
    });
    const finished = await signIn(server, someone());
    expect({
      install: finished.install,
      counted: counts().length,
      flows: await flowsNow(),
    }).toStrictEqual({ install: undefined, counted: 1, flows: 0 });
  });

  it("IN9: finishes one way back once when it comes back twice at once", async () => {
    const { server, vendor } = notesVendor(0);
    const anna = someone();
    const finished = await signIn(server, anna);
    const state = stateOf(finished.install);
    vendor.count = 1;
    const outcomes = await Promise.all([
      outcome(finishInstall(anna, state)),
      outcome(finishInstall(anna, state)),
    ]);
    expect({
      outcomes: outcomes.toSorted(),
      refused: await refusals(),
      counted: counts().length,
      connection: await connectionNow(finished.connectionId),
    }).toStrictEqual({
      outcomes: ["connection.flow_invalid", "ok"],
      refused: 1,
      // The first leg's, and the one way back's.
      counted: 2,
      connection: { status: "active", tokens: 1 },
    });
  });

  it("IN9: refuses an admin's way back for the company's connection once they are no admin, and leaves the connection", async () => {
    const { server } = notesVendor(0);
    const ada = someone("admin");
    const finished = await signIn(server, ada, withInstall(), {
      scope: "shared",
    });
    expect({
      demoted: await outcome(
        finishInstall({ ...ada, role: "user" }, stateOf(finished.install))
      ),
      // Spent: coming back again as an admin finds nothing.
      again: await outcome(finishInstall(ada, stateOf(finished.install))),
      connection: await connectionNow(finished.connectionId),
    }).toStrictEqual({
      demoted: "role.forbidden",
      again: "connection.flow_invalid",
      connection: { status: "active", tokens: 1 },
    });
  });
});

describe("counting the installations of Grasp's app", () => {
  const check = { url: countUrl, count: "/total_count" };

  /** What the count makes of the vendor answering `answer`, with `timing`. */
  const countOf = async (
    answer: (request: Request) => Response | Promise<Response>,
    timing?: Parameters<typeof isInstalled>[3]
  ) => {
    servers.set(sampleNotesOrigin, answer);
    return await isInstalled(check, "a-token", "sample-notes", timing);
  };

  it("IN7: counts a whole number of zero or more, and nothing else", async () => {
    const counted = {
      none: await countOf(() => Response.json({ total_count: 0 })),
      some: await countOf(() => Response.json({ total_count: 3 })),
      negative: await countOf(() => Response.json({ total_count: -1 })),
      fraction: await countOf(() => Response.json({ total_count: 0.5 })),
      oversized: await countOf(() =>
        Response.json({ total_count: 1, padding: "x".repeat(1024 * 1024) })
      ),
    };
    expect(counted).toStrictEqual({
      none: false,
      some: true,
      negative: undefined,
      fraction: undefined,
      oversized: undefined,
    });
  });

  it("IN7: gives up within one deadline for the answer's headers and body together", async () => {
    // A clock that has run out by the time the headers are in.
    const times = [0];
    const late = {
      now: () => times.shift() ?? installationsDeadlineMs,
      ms: installationsDeadlineMs,
    };
    const answered = {
      bodyLate: await countOf(() => Response.json({ total_count: 1 }), late),
      // Headers that never come, given a short deadline.
      headersNever: await countOf(
        async (request) => {
          const never = Promise.withResolvers<Response>();
          // The deadline may have passed while the harness read the
          // request: an abort listener added after it would never run.
          request.signal.throwIfAborted();
          request.signal.addEventListener("abort", () => {
            never.reject(new Error("The count's deadline passed."));
          });
          return await never.promise;
        },
        { now: () => 0, ms: 1 }
      ),
    };
    expect(answered).toStrictEqual({
      bodyLate: undefined,
      headersNever: undefined,
    });
  });
});
