import { installStatePrefix } from "@grasp-os/shared/connect";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  finishConnection,
  finishInstall,
  startConnection,
} from "../src/oauth.ts";
import { auditEvents, classesNow, outcome, someone } from "./connect.ts";
import { sampleNotesOrigin } from "./fixtures/sample-mcp-grasp-connector.ts";
import { sampleWikiOrigin } from "./fixtures/sample-mcp-grasp-unrevoked-connector.ts";
import { linearMcpFake } from "./linear-mcp-fake.ts";
import type { LinearMcpFake } from "./linear-mcp-fake.ts";
import { dns, mcpInternet, sent, servers } from "./mcp-connectors-harness.ts";
import { appClients } from "./provider-config.ts";

// Installing Grasp's app at a vendor as part of connecting (installations.ts,
// oauth.ts `installLeg` and `finishInstall`): a built-in signed in to with
// Grasp's own app whose manifest says where the vendor counts the app's
// installations a person can reach (`mcp.installations`). Right after
// the sign-in, connect counts them with the new token; where there are
// none and the deployment's store names the app's install page, the
// person goes there and comes back through the relay with a state of
// connect's, and connect counts again. Sample notes is the built-in, its
// server connect's faithful fake with a count added. The threat model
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
//      host or a name under it (runtime's manifest.ts, define.test.ts),
//      following no redirect, and nothing of its answer is kept but the
//      count.
// IN5  A connector that isn't the release's declaring a count: a URL-made
//      one can't (the manifest refuses it), nor one the company built
//      (which serves no MCP server: client-connectors.ts). What is counted
//      is read from the release's entry, never a row, so no admin's server
//      receives a token for a count.
// IN6  The install page from anywhere but the deployment's store: the
//      address is the store's `install` for Grasp's app, with connect's
//      state alone added, and nothing goes there without it; a store
//      entry whose address isn't https is refused whole.
// IN7  Connecting held up or undone by the vendor's second API, or by what
//      happens on its install page: the connection is kept before anything
//      is counted, a count that fails or doesn't answer leaves the sign-in
//      to end as before, and the way back never changes the connection.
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

/** A made-up page where an owner at the vendor installs Grasp's app. */
const installPage =
  "https://vendor.example/apps/grasp-sample/installations/new";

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
      install,
    },
  }),
});

/** How the vendor answers a count: a number of installations, or a response of its own. */
type Count = number | (() => Response | Promise<Response>);

/**
 * The vendor's server at `origin`, which knows Grasp's `app`, registered for
 * the relay, counting `count()` installations of the app at `/user/installations`.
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
    redirectUris: [relayRedirect],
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

/** Signs `person` in to `provider` through the relay, in `at`: what finishing gave. */
const signIn = async (
  server: LinearMcpFake,
  person: Person,
  at: Env = withInstall(),
  provider = "sample-notes"
) => {
  const { url } = await startConnection(at, {
    person,
    provider,
    scope: "personal",
    origin: hostedOrigin,
    callbackOrigin: relayOrigin,
    returnTo: "/connectors/connector:sample-notes",
  });
  return await finishConnection(at, {
    ...classesNow,
    person,
    ...server.consent(url),
  });
};

/** The state the install page `install` brings the person back with. */
const stateOf = (install: string | undefined): string =>
  install === undefined
    ? ""
    : (new URL(install).searchParams.get("state") ?? "");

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
        keys: ["connectionId", "returnTo", "startedReads"],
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
      wiki: await signIn(wiki, someone(), withInstall(), "sample-wiki"),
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
    const back = await finishInstall(withInstall(), { person: anna, state });
    expect({
      page: `${page.origin}${page.pathname}`,
      added: [...page.searchParams.keys()],
      state: state.startsWith(installStatePrefix),
      asked: {
        url: asked?.url,
        method: asked === undefined ? undefined : "GET",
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
      asked: { url: countUrl, method: "GET", body: "", token: true },
      elsewhere: [],
      back: {
        connectionId: finished.connectionId,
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
    const back = await finishInstall(withInstall(), {
      person: anna,
      state: stateOf(finished.install),
    });
    expect({
      back,
      connection: await connectionNow(finished.connectionId),
      counted: counts().length,
    }).toStrictEqual({
      back: {
        connectionId: finished.connectionId,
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
        finishInstall(withInstall(), {
          person: anna,
          state: stateOf(finished.install),
          installation_id: "1",
          setup_action: "install",
        })
      )
    ).resolves.toBe("connection.invalid");
  });

  it("IN2: refuses a way back spent, expired, tampered with or another person's, audited, and changes nothing", async () => {
    const { server, vendor } = notesVendor(0);
    const [anna, ben, cara] = [someone(), someone(), someone()];
    const at = withInstall();
    const first = await signIn(server, anna);
    const spentState = stateOf(first.install);
    await finishInstall(at, { person: anna, state: spentState });
    const expiring = await signIn(server, ben);
    await env.DB.prepare("UPDATE oauth_flows SET expires_at = 0").run();
    const caras = await signIn(server, cara);
    const carasState = stateOf(caras.install);
    vendor.count = 1;
    const outcomes = {
      spent: await outcome(
        finishInstall(at, { person: anna, state: spentState })
      ),
      expired: await outcome(
        finishInstall(at, { person: ben, state: stateOf(expiring.install) })
      ),
      tampered: await outcome(
        finishInstall(at, {
          person: cara,
          state: `${carasState.slice(0, -1)}${carasState.endsWith("A") ? "B" : "A"}`,
        })
      ),
      anothers: await outcome(
        finishInstall(at, { person: anna, state: carasState })
      ),
      // The other person's try spent it, as it does a sign-in's.
      afterAnothers: await outcome(
        finishInstall(at, { person: cara, state: carasState })
      ),
      none: await outcome(finishInstall(at, { person: anna, state: "" })),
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
      gone: await outcome(
        finishInstall(at, { person: anna, state: stateOf(gone.install) })
      ),
      signInsState: await outcome(
        finishInstall(at, { person: anna, state: signInState })
      ),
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
    expect({
      outcomes,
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

  it("IN6: refuses Grasp's app whole where the store's install page isn't https, so nobody signs in with it", async () => {
    notesVendor(0);
    const at = withInstall(
      "http://vendor.example/apps/grasp-sample/installations/new"
    );
    await expect(
      outcome(
        startConnection(at, {
          person: someone(),
          provider: "sample-notes",
          scope: "personal",
          origin: hostedOrigin,
          callbackOrigin: relayOrigin,
          returnTo: "/connectors",
        })
      )
    ).resolves.toBe("connection.client_required");
  });
});
