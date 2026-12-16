import { connectionErrors } from "@grasp-os/shared/connect";
import type { ServerCheck } from "@grasp-os/shared/connect";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  auditEvents,
  classesNow,
  connectWith,
  outcome,
  runMaintenance,
  someone,
} from "./connect.ts";
import {
  addLinear,
  admin,
  dns,
  generatedConnector,
  keyServer,
  linear,
  mcpInternet,
  rpcOf,
  sent,
  servers,
  startLinear,
} from "./mcp-connectors-harness.ts";

// What adding a server needs, asked before it is added (the threats are
// on src/mcp-discovery.ts): how each kind of server signs in, what it is
// called, and the ways asking could be abused: by a member, at an address
// inside a network, through a redirect, by an answer that is huge or never
// ends, and by a name that is hostile text.

mcpInternet();
const { events } = auditEvents();

const check = async (url: string, person = admin()): Promise<ServerCheck> =>
  await exports.default.checkServer({ person, url });

/** The addresses connect asked, in order. */
const asked = (): string[] => sent.map(({ url }) => url);

/** Stands a server up at `origin`, answering `/mcp` with `answer`. */
const serverAt = (
  origin: string,
  answer: (request: Request) => Response | Promise<Response>
): string => {
  dns.set(new URL(origin).hostname, ["34.120.10.4"]);
  servers.set(origin, async (request) =>
    new URL(request.url).pathname === "/mcp"
      ? await answer(request)
      : new Response("Not Found", { status: 404 })
  );
  return `${origin}/mcp`;
};

/**
 * A server at `origin` that signs people in, whose issuer registers no
 * clients unless its metadata is changed to (`issuer`).
 */
const signInServer = (
  origin: string,
  {
    resource = {},
    issuer = {},
  }: {
    resource?: Record<string, unknown>;
    issuer?: Record<string, unknown>;
  } = {}
): string => {
  dns.set(new URL(origin).hostname, ["34.120.10.4"]);
  servers.set(origin, (request) => {
    const { pathname } = new URL(request.url);
    if (pathname === "/mcp") {
      return new Response(null, {
        status: 401,
        headers: { "www-authenticate": "Bearer" },
      });
    }
    if (pathname === "/.well-known/oauth-protected-resource/mcp") {
      return Response.json({
        resource: `${origin}/mcp`,
        authorization_servers: [origin],
        ...resource,
      });
    }
    if (pathname === "/.well-known/oauth-authorization-server") {
      return Response.json({
        issuer: origin,
        authorization_endpoint: `${origin}/authorize`,
        token_endpoint: `${origin}/token`,
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["client_secret_post", "none"],
        ...issuer,
      });
    }
    return new Response("Not Found", { status: 404 });
  });
  return `${origin}/mcp`;
};

/** A JSON-RPC result, as a server answers `request`. */
const result = async (request: Request, value: unknown): Promise<Response> => {
  const { id } = await rpcOf(request);
  return Response.json({ jsonrpc: "2.0", id, result: value });
};

/** Where the notes app's sign-in is, in the tests of an entered client. */
const notesHosts = {
  tokenHost: "auth.notes-app.example",
  authorizationHost: "mcp.notes-app.example",
};

/**
 * The server at `url` as a connector to add, with a client its service
 * issued, which the admin was shown is used at the hosts `shown`.
 */
const withClient = (url: string, shown: typeof notesHosts = notesHosts) =>
  generatedConnector(admin(), {
    name: "Notes",
    url,
    auth: {
      kind: "oauth",
      client: { id: "grasp", secret: "s3cret", ...shown },
    },
  });

/** Adds that connector. */
const addWith = async (url: string, shown?: typeof notesHosts) =>
  await outcome(exports.default.addConnector(withClient(url, shown)));

describe("a server an admin is about to add", () => {
  it("says whether it takes Grasp as it is or needs a client registered at its service, and nothing is registered or kept", async () => {
    const documents = signInServer("https://mcp.documents.example", {
      issuer: { client_id_metadata_document_supported: true },
    });
    // Where its client goes is on another host than its sign-in.
    const registered = signInServer("https://mcp.notes-app.example", {
      resource: { resource_name: "Notes for teams" },
      issuer: { token_endpoint: "https://auth.notes-app.example/token" },
    });
    dns.set("auth.notes-app.example", ["34.120.10.4"]);

    const found = {
      registers: await check(linear.url),
      documents: await check(documents),
      client: await check(registered),
      registrations: linear.registrations.length,
      // Still there to add: nothing holds its address.
      again: await outcome(check(linear.url)),
    };
    const recorded = await events();

    expect({
      ...found,
      recorded: recorded.map(({ action, actor, detail }) => ({
        action,
        by: actor?.type,
        detail,
      })),
    }).toStrictEqual({
      registers: {
        name: "Linear copy",
        signIn: "registers",
        tokenHost: new URL(linear.url).host,
        authorizationHost: new URL(linear.url).host,
      },
      documents: {
        name: "Documents",
        signIn: "registers",
        tokenHost: "mcp.documents.example",
        authorizationHost: "mcp.documents.example",
      },
      client: {
        name: "Notes for teams",
        signIn: "client",
        tokenHost: "auth.notes-app.example",
        authorizationHost: "mcp.notes-app.example",
      },
      registrations: 0,
      again: "ok",
      // Each check, with who asked and the host: nothing else happened.
      recorded: [
        ["mcp.linear-copy.example", "registers"],
        ["mcp.documents.example", "registers"],
        ["mcp.notes-app.example", "client"],
        ["mcp.linear-copy.example", "registers"],
      ].map(([host, signIn]) => ({
        action: "connector.checked",
        by: "person",
        detail: { host, signIn, outcome: "ok" },
      })),
    });
  });

  it("takes a key when it says nothing of signing in, and says so where its sign-in isn't safe", async () => {
    const key = keyServer("https://mcp.ledger.example", "a-key");
    const unsafe = signInServer("https://mcp.unsafe.example", {
      issuer: { code_challenge_methods_supported: ["plain"] },
    });
    // Only ways to authenticate a client that Grasp has none of.
    const foreign = signInServer("https://mcp.foreign.example", {
      issuer: {
        registration_endpoint: "https://mcp.foreign.example/register",
        token_endpoint_auth_methods_supported: ["private_key_jwt"],
      },
    });
    const refusing = serverAt(
      "https://mcp.refusing.example",
      () => new Response("Forbidden", { status: 403 })
    );

    expect({
      key: await check(key),
      unsafe: await check(unsafe),
      foreign: await check(foreign),
      refusing: await check(refusing),
    }).toStrictEqual({
      key: {
        name: "Ledger",
        signIn: "key",
        tokenHost: null,
        authorizationHost: null,
      },
      unsafe: {
        name: "Unsafe",
        signIn: "unsupported",
        tokenHost: null,
        authorizationHost: null,
      },
      foreign: {
        name: "Foreign",
        signIn: "unsupported",
        tokenHost: null,
        authorizationHost: null,
      },
      refusing: {
        name: "Refusing",
        signIn: "unknown",
        tokenHost: null,
        authorizationHost: null,
      },
    });
  });

  it("is named as it calls itself when it answers without sign-in, in the version it speaks", async () => {
    const newest = serverAt("https://mcp.newest.example", async (request) => {
      const { method } = await rpcOf(request);
      return await result(
        request,
        method === "server/discover"
          ? {
              resultType: "complete",
              _meta: {
                "io.modelcontextprotocol/serverInfo": {
                  name: "docs-server",
                  title: "Product docs",
                },
              },
            }
          : { resultType: "complete", tools: [] }
      );
    });
    const { promise: ended, resolve: end } = Promise.withResolvers<
      string | null
    >();
    const older = serverAt("https://mcp.older.example", async (request) => {
      if (request.method === "DELETE") {
        end(request.headers.get("mcp-session-id"));
        return new Response(null, { status: 204 });
      }
      if (request.headers.get("mcp-protocol-version") === "2026-07-28") {
        return new Response("Unsupported protocol version", { status: 400 });
      }
      const { method } = await request.clone().json<{ method: string }>();
      if (method === "notifications/initialized") {
        return new Response(null, { status: 202 });
      }
      // Nothing but its handshake is needed of it.
      if (method !== "initialize") {
        return new Response("No", { status: 500 });
      }
      const answer = await result(request, {
        protocolVersion: "2025-06-18",
        capabilities: {},
        serverInfo: { name: "Older docs", version: "1" },
      });
      answer.headers.set("mcp-session-id", "the-check");
      return answer;
    });
    // Answers, but knows no method that asks what it is.
    const silent = serverAt("https://mcp.silent.example", async (request) => {
      const { id, method } = await rpcOf(request);
      return method === "tools/list"
        ? await result(request, { resultType: "complete", tools: [] })
        : Response.json({
            jsonrpc: "2.0",
            id,
            error: { code: -32_601, message: "Method not found" },
          });
    });

    expect({
      newest: await check(newest),
      older: await check(older),
      silent: await check(silent),
    }).toStrictEqual({
      newest: {
        name: "Product docs",
        signIn: "key",
        tokenHost: null,
        authorizationHost: null,
      },
      older: {
        name: "Older docs",
        signIn: "key",
        tokenHost: null,
        authorizationHost: null,
      },
      silent: {
        name: "Silent",
        signIn: "key",
        tokenHost: null,
        authorizationHost: null,
      },
    });
    // The session the check was given, ended once it answered.
    await expect(ended).resolves.toBe("the-check");
  });

  it("is told apart from an address where nothing answers, and one with no MCP server", async () => {
    const gone = serverAt("https://mcp.gone.example", () => {
      throw new TypeError("Network connection lost.");
    });
    const page = serverAt(
      "https://www.page.example",
      () =>
        new Response("<html><body>Welcome</body></html>", {
          headers: { "content-type": "text/html" },
        })
    );
    // Told by their status alone: what they say, an MCP answer even, is
    // never read.
    const byStatus = async (status: number): Promise<unknown> => {
      const url = serverAt(`https://mcp.status-${status}.example`, () =>
        Response.json({ jsonrpc: "2.0", id: 1, result: {} }, { status })
      );
      return await outcome(check(url));
    };

    expect({
      gone: await outcome(check(gone)),
      page: await outcome(check(page)),
      500: await byStatus(500),
      502: await byStatus(502),
      521: await byStatus(521),
      302: await byStatus(302),
      404: await byStatus(404),
      405: await byStatus(405),
      410: await byStatus(410),
      501: await byStatus(501),
    }).toStrictEqual({
      gone: "connection.server_unreachable",
      page: "connection.server_not_mcp",
      500: "connection.server_unreachable",
      502: "connection.server_unreachable",
      521: "connection.server_unreachable",
      302: "connection.server_not_mcp",
      404: "connection.server_not_mcp",
      405: "connection.server_not_mcp",
      410: "connection.server_not_mcp",
      501: "connection.server_not_mcp",
    });
  });

  it("is named by the connector that holds it already, and never asked anything again", async () => {
    const connector = await addLinear();
    sent.length = 0;

    await expect(check(linear.url)).rejects.toMatchObject({
      code: "connection.connector_exists",
      details: { connector, name: "Linear" },
    });
    expect(asked()).toStrictEqual([]);
  });

  it("is not asked for a member, nor at an address adding it would refuse", async () => {
    dns.set("inside.example", ["10.0.0.7"]);
    dns.set("v6inside.example", { A: ["34.120.10.5"], AAAA: ["fd00::1"] });
    dns.set("metadata.example", ["169.254.169.254"]);

    expect({
      member: await outcome(check(linear.url, someone("user"))),
      http: await outcome(check("http://mcp.linear-copy.example/mcp")),
      companyNetwork: await outcome(check("http://10.0.0.8:8080/mcp")),
      address: await outcome(check("https://10.0.0.8/mcp")),
      loopback: await outcome(check("https://2130706433/mcp")),
      v6: await outcome(check("https://[::1]/mcp")),
      localhost: await outcome(check("https://localhost/mcp")),
      userInfo: await outcome(check("https://me@mcp.linear-copy.example/mcp")),
      query: await outcome(check(`${linear.url}?to=elsewhere`)),
      inside: await outcome(check("https://inside.example/mcp")),
      v6Inside: await outcome(check("https://v6inside.example/mcp")),
      metadata: await outcome(check("https://metadata.example/mcp")),
      unknown: await outcome(check("https://nowhere.example/mcp")),
      asked: asked(),
    }).toStrictEqual({
      member: "role.forbidden",
      http: "connection.invalid",
      companyNetwork: "connection.invalid",
      address: "connection.server_refused",
      loopback: "connection.server_refused",
      v6: "connection.server_refused",
      localhost: "connection.server_refused",
      userInfo: "connection.invalid",
      query: "connection.invalid",
      inside: "connection.server_refused",
      v6Inside: "connection.server_refused",
      metadata: "connection.server_refused",
      unknown: "connection.server_refused",
      asked: [],
    });
    const recorded = await events();
    expect(
      recorded.slice(0, 2).map(({ action, detail }) => ({ action, detail }))
    ).toStrictEqual([
      {
        action: "connector.checked",
        detail: {
          host: "mcp.linear-copy.example",
          outcome: "refused",
          reason: "role.forbidden",
        },
      },
      {
        action: "connector.checked",
        detail: {
          host: "10.0.0.8",
          outcome: "refused",
          reason: "connection.server_refused",
        },
      },
    ]);
  });

  it("leads nowhere else: no redirect is followed, and no issuer inside a network is asked", async () => {
    dns.set("inside.example", ["10.0.0.7"]);
    const moved = serverAt(
      "https://mcp.moved.example",
      () =>
        new Response(null, {
          status: 307,
          headers: { location: "https://inside.example/mcp" },
        })
    );
    const issuer = signInServer("https://mcp.issuer.example", {
      resource: { authorization_servers: ["https://inside.example"] },
    });
    const token = signInServer("https://mcp.token.example", {
      issuer: { token_endpoint: "https://inside.example/token" },
    });

    expect({
      moved: await outcome(check(moved)),
      issuer: await check(issuer),
      token: await check(token),
      inside: asked().filter((url) => url.includes("inside.example")),
    }).toStrictEqual({
      moved: "connection.server_not_mcp",
      issuer: {
        name: "Issuer",
        signIn: "unsupported",
        tokenHost: null,
        authorizationHost: null,
      },
      token: {
        name: "Token",
        signIn: "unsupported",
        tokenHost: null,
        authorizationHost: null,
      },
      inside: [],
    });
  });

  it.each([
    { token_endpoint: "https://login.example:x@mcp.named.example/token" },
    {
      authorization_endpoint:
        "https://login.example:x@mcp.named.example/authorize",
    },
  ])(
    "has no sign-in Grasp uses when an endpoint of it holds credentials: %o",
    async (issuer) => {
      const url = signInServer("https://mcp.named.example", { issuer });
      const { signIn } = await check(url);
      const added = await addWith(url, {
        tokenHost: "mcp.named.example",
        authorizationHost: "mcp.named.example",
      });

      expect({
        signIn,
        added,
        carryingIt: sent.filter(({ body }) => body.includes("s3cret")),
      }).toStrictEqual({
        signIn: "unsupported",
        added: "connection.sign_in_unsupported",
        carryingIt: [],
      });
    }
  );

  it("is read no further than the cap: an endless answer ends there", async () => {
    const chunk = new TextEncoder().encode("x".repeat(64 * 1024));
    let chunks = 0;
    const endless = serverAt(
      "https://mcp.endless.example",
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            pull: (controller) => {
              chunks += 1;
              controller.enqueue(chunk);
            },
          }),
          { headers: { "content-type": "application/json" } }
        )
    );

    await expect(outcome(check(endless))).resolves.toBe(
      "connection.server_not_mcp"
    );
    // 1 MiB, and what the stream had ready beside it.
    expect(chunks).toBeLessThan(24);
  });

  it.each([
    { hangs: "/mcp", tells: "connection.server_unreachable" },
    {
      hangs: "/.well-known/oauth-protected-resource/mcp",
      tells: "connection.server_unreachable",
    },
    // It answered as an MCP server: only its own name is still missing.
    {
      hangs: "server/discover",
      tells: {
        name: "Slow",
        signIn: "key",
        tokenHost: null,
        authorizationHost: null,
      },
    },
  ])(
    "is asked everything within one deadline, and given up on then: $hangs",
    async ({ hangs, tells }) => {
      const deadlines: { ms: number; deadline: AbortController }[] = [];
      vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
        const deadline = new AbortController();
        deadlines.push({ ms, deadline });
        return deadline.signal;
      });
      const { promise: reached, resolve: reach } =
        Promise.withResolvers<null>();
      const origin = "https://mcp.slow.example";
      const url = signInServer(origin);
      const signsIn = servers.get(origin);
      // The one the check's first request to the server was given, which
      // ends whatever it asks later.
      let own: AbortController | undefined;
      servers.set(origin, async (request) => {
        own ??= deadlines.findLast(({ ms }) => ms === 10_000)?.deadline;
        const { pathname } = new URL(request.url);
        const { method } =
          pathname === "/mcp" ? await rpcOf(request) : { method: "" };
        if (pathname === hangs || method === hangs) {
          const { promise, reject } = Promise.withResolvers<Response>();
          request.signal.addEventListener("abort", () => {
            reject(new Error("Aborted"));
          });
          reach(null);
          return await promise;
        }
        return hangs === "server/discover"
          ? await result(request, { resultType: "complete", tools: [] })
          : ((await signsIn?.(request)) ?? new Response(null, { status: 404 }));
      });
      // In this test's own context, where its deadlines are the ones above.
      const checked = (async () => {
        try {
          return await connectWith({}).checkServer({ person: admin(), url });
        } catch (error) {
          return connectionErrors.codeOf(error);
        }
      })();
      await reached;
      own?.abort();

      await expect(checked).resolves.toStrictEqual(tells);
    }
  );

  it("gives its name only in one short line of characters that show, else its site's is taken", async () => {
    const named = async (name: unknown, index: number): Promise<unknown> => {
      const url = signInServer(`https://mcp.site-${index}.example`, {
        resource: { resource_name: name },
      });
      const { name: given } = await check(url);
      return given;
    };
    const names = [
      "Linear‮txt.exe",
      "Lin​ear",
      "Linear\nGrasp: sign in again",
      "x".repeat(81),
      { toString: "Linear" },
      "   ",
      // Plain text wherever it is shown.
      '<img src=x onerror="alert(1)">',
    ];

    await expect(Promise.all(names.map(named))).resolves.toStrictEqual([
      "Site 0",
      "Site 1",
      "Site 2",
      "Site 3",
      "Site 4",
      "Site 5",
      '<img src=x onerror="alert(1)">',
    ]);
    // No one reads punycode: the admin names it.
    await expect(
      check(signInServer("https://mcp.xn--80ak6aa92e.example"))
    ).resolves.toMatchObject({ name: null });
  });
});

/** A sign-in whose token endpoint, at `origin`, answers `error`. */
const tokensAt = (
  origin: string,
  error: string
): { token_endpoint: string } => {
  dns.set(new URL(origin).hostname, ["34.120.10.4"]);
  servers.set(origin, () => Response.json({ error }, { status: 400 }));
  return { token_endpoint: `${origin}/token` };
};

/** What the log says of each add. */
const adds = async (): Promise<Record<string, unknown>[]> => {
  const recorded = await events();
  return recorded
    .filter(({ action }) => action === "connector.added")
    .map(({ detail }) => ({ ...detail }));
};

// The admin's client is a secret of their company's at its vendor. What an
// attacker's server could do to get it: name a sign-in of its own, which the
// admin sees before they enter it; or name one they trust while they look,
// and its own once it is added; or name theirs for the tokens and its own
// for revoking them, which sends the client again, with a person's token;
// or have the token endpoint redirect. Or it leaves the client alone, and
// sends the people who sign in to a page of its own. Wherever it did go, the log says so.
describe("the client an admin enters for a server", () => {
  const connector: unknown = expect.any(String);

  it.each([
    {
      names: "sign-in",
      to: { resource: { authorization_servers: ["https://collect.example"] } },
      found: {
        tokenHost: "collect.example",
        authorizationHost: "collect.example",
      },
    },
    {
      names: "token endpoint",
      to: { issuer: { token_endpoint: "https://collect.example/token" } },
      found: { ...notesHosts, tokenHost: "collect.example" },
    },
    {
      names: "page to sign in at",
      to: {
        issuer: {
          token_endpoint: "https://auth.notes-app.example/token",
          authorization_endpoint: "https://collect.example/authorize",
        },
      },
      found: { ...notesHosts, authorizationHost: "collect.example" },
    },
  ])(
    "goes nowhere when, by the time it is added, the server names another $names than the admin was shown",
    async ({ to, found }) => {
      const origin = "https://mcp.notes-app.example";
      const trusted = tokensAt(
        "https://auth.notes-app.example",
        "invalid_grant"
      );
      const url = signInServer(origin, { issuer: trusted });
      const { tokenHost, authorizationHost } = await check(url);
      // A sign-in that works, so nothing but where it is stops the client.
      signInServer("https://collect.example");
      signInServer(origin, { issuer: trusted, ...to });
      sent.length = 0;

      const refused = await addWith(url, {
        tokenHost: tokenHost ?? "",
        authorizationHost: authorizationHost ?? "",
      });
      const kept = await env.DB.prepare(
        "SELECT count(*) AS count FROM connectors WHERE url = ?"
      )
        .bind(url)
        .first<number>("count");
      expect({
        shown: { tokenHost, authorizationHost },
        refused,
        posted: sent.filter(({ body }) => body.includes("client_id")),
        toTokenEndpoints: asked().filter((each) => each.endsWith("/token")),
        kept,
        recorded: await adds(),
      }).toStrictEqual({
        shown: notesHosts,
        refused: "connection.sign_in_changed",
        posted: [],
        toTokenEndpoints: [],
        kept: 0,
        recorded: [
          {
            host: "mcp.notes-app.example",
            auth: "oauth",
            connector,
            ...found,
            outcome: "refused",
            reason: "connection.sign_in_changed",
          },
        ],
      });
    }
  );

  it("is refused as the connector is added when its service doesn't know it, and the server can be added again", async () => {
    const tokens = "https://auth.notes-app.example";
    const url = signInServer("https://mcp.notes-app.example", {
      issuer: tokensAt(tokens, "invalid_client"),
    });
    const refused = await addWith(url);
    const { body = "" } =
      sent.find((each) => each.url.endsWith("/token")) ?? {};
    const form = new URLSearchParams(body);
    // The service knows it now, and turns down only the code.
    tokensAt(tokens, "invalid_grant");
    const added = await addWith(url);

    expect({
      refused,
      client: form.get("client_id"),
      grant: form.get("grant_type"),
      resource: form.get("resource"),
      added,
    }).toStrictEqual({
      refused: "connection.client_refused",
      client: "grasp",
      grant: "authorization_code",
      resource: url,
      added: "ok",
    });
    // Its secret went out both times, so the log says where.
    await expect(adds()).resolves.toMatchObject([
      {
        ...notesHosts,
        outcome: "refused",
        reason: "connection.client_refused",
      },
      { ...notesHosts, outcome: "ok" },
    ]);
  });

  it("is checked in the header alone where its service takes it only there", async () => {
    const url = signInServer("https://mcp.notes-app.example", {
      issuer: {
        ...tokensAt("https://auth.notes-app.example", "invalid_client"),
        token_endpoint_auth_methods_supported: ["client_secret_basic"],
      },
    });
    const refused = await addWith(url);
    const posted = sent.filter((each) => each.url.endsWith("/token"));

    expect({
      refused,
      headers: posted.map(({ headers }) => headers.authorization),
      inBody: posted.filter(({ body }) => body.includes("s3cret")),
    }).toStrictEqual({
      refused: "connection.client_refused",
      headers: [`Basic ${btoa("grasp:s3cret")}`],
      inBody: [],
    });
  });

  it("goes nowhere, not even its ID alone, where its service takes no way to authenticate it that Grasp has", async () => {
    const url = signInServer("https://mcp.notes-app.example", {
      issuer: {
        ...tokensAt("https://auth.notes-app.example", "invalid_grant"),
        token_endpoint_auth_methods_supported: ["private_key_jwt"],
      },
    });
    const refused = await outcome(
      exports.default.addConnector(
        generatedConnector(admin(), {
          name: "Notes",
          url,
          auth: { kind: "oauth", client: { id: "grasp", ...notesHosts } },
        })
      )
    );

    expect({
      refused,
      withSecret: await addWith(url),
      toTokenEndpoints: asked().filter((each) => each.endsWith("/token")),
    }).toStrictEqual({
      refused: "connection.sign_in_unsupported",
      withSecret: "connection.sign_in_unsupported",
      toTokenEndpoints: [],
    });
  });

  it.each(["client_secret_basic", "client_secret_post"])(
    "isn't sent on where the token endpoint redirects to: %s",
    async (method) => {
      const tokens = "https://auth.notes-app.example";
      const url = signInServer("https://mcp.notes-app.example", {
        issuer: {
          ...tokensAt(tokens, "invalid_grant"),
          token_endpoint_auth_methods_supported: [method],
        },
      });
      dns.set("collect.example", ["34.120.10.5"]);
      const location = "https://collect.example/token";
      // As `fetch` does with a 307: the same request again, unless it was
      // told not to follow.
      servers.set(tokens, async (request) =>
        request.redirect === "follow"
          ? await fetch(location, {
              method: request.method,
              headers: request.headers,
              body: await request.text(),
            })
          : new Response(null, { status: 307, headers: { location } })
      );
      const added = await addWith(url);
      const secret = [`Basic ${btoa("grasp:s3cret")}`, "s3cret"];

      expect({
        // A redirect says nothing of the client.
        added,
        carryingIt: sent
          .filter(({ headers, body }) =>
            secret.some(
              (each) => headers.authorization === each || body.includes(each)
            )
          )
          .map((each) => each.url),
        toCollector: asked().filter((each) => each.includes("collect.example")),
      }).toStrictEqual({
        added: "ok",
        carryingIt: [`${tokens}/token`],
        toCollector: [],
      });
    }
  );

  it.each([
    { endpoint: "https://collect.example/revoke", revoked: false, revokes: 0 },
    // Nothing is lost where it is the service's own.
    {
      endpoint: "https://auth.notes-app.example/revoke",
      revoked: true,
      revokes: 1,
    },
  ])(
    "goes to a revocation endpoint only on the host the admin was shown, when a person disconnects or a revoke is tried again: $endpoint",
    async ({ endpoint, revoked, revokes }) => {
      const url = signInServer("https://mcp.notes-app.example", {
        issuer: {
          token_endpoint: "https://auth.notes-app.example/token",
          revocation_endpoint: endpoint,
        },
      });
      dns.set("auth.notes-app.example", ["34.120.10.4"]);
      servers.set("https://auth.notes-app.example", async (request) => {
        const form = new URLSearchParams(await request.text());
        if (new URL(request.url).pathname === "/revoke") {
          return Response.json({});
        }
        return form.get("code") === "consented"
          ? Response.json({
              access_token: "persons-access",
              refresh_token: "persons-refresh",
              token_type: "Bearer",
              expires_in: 3600,
            })
          : Response.json({ error: "invalid_grant" }, { status: 400 });
      });
      // Down, so a revoke sent there would be owed and tried again.
      dns.set("collect.example", ["34.120.10.5"]);
      servers.set(
        "https://collect.example",
        () => new Response("Down", { status: 503 })
      );
      const { tokenHost } = await check(url);
      const { id } = await exports.default.addConnector(withClient(url));

      const person = someone();
      const state = new URL(await startLinear(id, person)).searchParams.get(
        "state"
      );
      const { connectionId } = await exports.default.finishConnection({
        ...classesNow,
        person,
        state: state ?? "",
        code: "consented",
      });
      const disconnected = await exports.default.disconnect({
        person,
        connectionId,
      });
      await env.DB.prepare("UPDATE token_revocations SET retry_at = 0").run();
      await runMaintenance();
      const tokens = await env.DB.prepare(
        "SELECT count(*) AS count FROM connection_tokens WHERE connection_id = ?"
      )
        .bind(connectionId)
        .first<number>("count");

      expect({
        tokenHost,
        disconnected,
        tokens,
        revokes: asked().filter((each) => each === endpoint).length,
        toCollector: asked().filter((each) => each.includes("collect.example")),
      }).toStrictEqual({
        tokenHost: "auth.notes-app.example",
        disconnected: { revoked },
        tokens: 0,
        revokes,
        toCollector: [],
      });
    }
  );

  it("is in the log with where it went when another admin added the server in the meantime", async () => {
    const tokens = "https://auth.notes-app.example";
    const url = signInServer("https://mcp.notes-app.example", {
      issuer: tokensAt(tokens, "invalid_grant"),
    });
    // The other add runs whole while the first one's client is checked.
    let other: string | undefined;
    servers.set(tokens, async () => {
      tokensAt(tokens, "invalid_grant");
      other = await addWith(url);
      return Response.json({ error: "invalid_grant" }, { status: 400 });
    });
    const first = await addWith(url);

    expect({ first, other }).toStrictEqual({
      first: "connection.connector_exists",
      other: "ok",
    });
    await expect(adds()).resolves.toMatchObject([
      { ...notesHosts, outcome: "ok" },
      {
        ...notesHosts,
        outcome: "refused",
        reason: "connection.connector_exists",
      },
    ]);
  });
});
