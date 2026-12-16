import { connectionErrors } from "@grasp-os/shared/connect";
import type { ServerCheck } from "@grasp-os/shared/connect";
import { exports } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { auditEvents, connectWith, outcome, someone } from "./connect.ts";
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

describe("a server an admin is about to add", () => {
  it("says whether it takes Grasp as it is or needs a client registered at its service, and nothing is registered or kept", async () => {
    const documents = signInServer("https://mcp.documents.example", {
      issuer: { client_id_metadata_document_supported: true },
    });
    const registered = signInServer("https://mcp.notes-app.example", {
      resource: { resource_name: "Notes for teams" },
    });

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
        issuerHost: new URL(linear.url).host,
      },
      documents: {
        name: "Documents",
        signIn: "registers",
        issuerHost: "mcp.documents.example",
      },
      client: {
        name: "Notes for teams",
        signIn: "client",
        issuerHost: "mcp.notes-app.example",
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
      key: { name: "Ledger", signIn: "key", issuerHost: null },
      unsafe: { name: "Unsafe", signIn: "unsupported", issuerHost: null },
      foreign: { name: "Foreign", signIn: "unsupported", issuerHost: null },
      refusing: { name: "Refusing", signIn: "unknown", issuerHost: null },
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
    const older = serverAt("https://mcp.older.example", async (request) => {
      if (request.headers.get("mcp-protocol-version") === "2026-07-28") {
        return new Response("Unsupported protocol version", { status: 400 });
      }
      const { method } = await request.clone().json<{ method: string }>();
      if (method === "notifications/initialized") {
        return new Response(null, { status: 202 });
      }
      // Nothing but its handshake is needed of it.
      return method === "initialize"
        ? await result(request, {
            protocolVersion: "2025-06-18",
            capabilities: {},
            serverInfo: { name: "Older docs", version: "1" },
          })
        : new Response("No", { status: 500 });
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
      newest: { name: "Product docs", signIn: "key", issuerHost: null },
      older: { name: "Older docs", signIn: "key", issuerHost: null },
      silent: { name: "Silent", signIn: "key", issuerHost: null },
    });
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
      issuer: { name: "Issuer", signIn: "unsupported", issuerHost: null },
      token: { name: "Token", signIn: "unsupported", issuerHost: null },
      inside: [],
    });
  });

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
      tells: { name: "Slow", signIn: "key", issuerHost: null },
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

/** Adds the server at `url` with a client its service issued. */
const addWith = async (url: string) =>
  await outcome(
    exports.default.addConnector(
      generatedConnector(admin(), {
        name: "Notes",
        url,
        auth: { kind: "oauth", client: { id: "grasp", secret: "s3cret" } },
      })
    )
  );

describe("the client an admin enters for a server", () => {
  it("is refused as the connector is added when its service doesn't know it, and the server can be added again", async () => {
    const url = signInServer("https://mcp.notes-app.example", {
      issuer: { token_endpoint: "https://auth.notes-app.example/token" },
    });
    dns.set("auth.notes-app.example", ["34.120.10.4"]);
    servers.set("https://auth.notes-app.example", () =>
      Response.json({ error: "invalid_client" }, { status: 401 })
    );
    const refused = await addWith(url);
    const { body = "" } =
      sent.find((each) => each.url.endsWith("/token")) ?? {};
    const form = new URLSearchParams(body);
    const recorded = await events();
    const connector: unknown = expect.any(String);
    // The service knows it now, and turns down only the code.
    servers.set("https://auth.notes-app.example", () =>
      Response.json({ error: "invalid_grant" }, { status: 400 })
    );

    expect({
      refused,
      client: form.get("client_id"),
      grant: form.get("grant_type"),
      resource: form.get("resource"),
      recorded: recorded.map(({ action, detail }) => ({ action, ...detail })),
      added: await addWith(url),
    }).toStrictEqual({
      refused: "connection.client_refused",
      client: "grasp",
      grant: "authorization_code",
      resource: url,
      // Its secret went out, so the log says where.
      recorded: [
        {
          action: "connector.added",
          host: "mcp.notes-app.example",
          auth: "oauth",
          connector,
          tokenHost: "auth.notes-app.example",
          outcome: "refused",
          reason: "connection.client_refused",
        },
      ],
      added: "ok",
    });
  });
});
