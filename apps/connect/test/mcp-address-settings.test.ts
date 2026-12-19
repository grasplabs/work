import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import {
  callAs,
  classesNow,
  outcome,
  someone,
  auditEvents,
} from "./connect.ts";
import {
  sampleLedgerAddress,
  sampleLedgerOrigin,
} from "./fixtures/sample-mcp-settings-connector.ts";
import {
  sampleAlmanacAddress,
  sampleAlmanacOrigin,
} from "./fixtures/sample-mcp-settings-key-connector.ts";
import { linearMcpFake } from "./linear-mcp-fake.ts";
import type { LinearMcpFake } from "./linear-mcp-fake.ts";
import {
  admin,
  builtConnector,
  chatAgent,
  connectLinear,
  dns,
  linearItself,
  mcpInternet,
  refusalOf,
  sent,
  servers,
  startLinear,
  urlConnectorId,
} from "./mcp-connectors-harness.ts";
import { mcpServerWith } from "./mcp-server.ts";

// A built-in whose release fixes settings in its server's address
// (`defineConnector`'s `mcp.query`, runtime's `mcpServerAddress`), such as
// a read-only mode a vendor's server is safe in alone. Connect sends every
// request to that server to its URL with exactly those settings, and signs
// in for the server at that address. Threat model: who could try to
// change the address, and what none of them may achieve.
// - A company's admin: adds the same server from its URL with other
//   settings or none, to reach it outside its mode. An address with a
//   query is refused, and the server is the built-in's, so its URL alone
//   is refused as held. Nothing an admin enters is kept as a setting.
// - A person: connects, reconnects or has a token refreshed, to get a
//   request out without the settings. Every request a connection makes
//   goes to the row's address, which only the release's manifest writes.
// - A model, through a tool's input: names a setting, a query or a
//   second value in an argument. Input goes in the request's body alone.
// - The vendor's server, through its answers: redirects to its address
//   without the settings or with others, hands out a session, or names
//   in its metadata a resource without them, so that a token for the
//   unrestricted server is asked for. No redirect is followed, a session
//   changes no address, and metadata naming another resource than the
//   address, query included, is refused (RFC 9728 §3.3).
// - A release: changes the settings while connections made at the old
//   address stand. No request goes to a row's address once the manifest
//   names another, until the row moves, which asks everyone to connect
//   again and drops every token of the old address.
// - An entry's author, through odd values: a value that ends the pair,
//   adds another, repeats a name in another case, leaves the query or
//   names a parameter signing in uses. Refused by the manifest's schema
//   (runtime's define.test.ts), so no address's host or path can change.
// None of them may drop a setting, add one, send a second value for a
// name, change the host or path, or get a setting dropped on one kind of
// request. An entry without settings sends to its URL as it always has.

mcpInternet();
const audit = auditEvents();

const ledgerUrl = `${sampleLedgerOrigin}/mcp`;

/** The built-in's server at its own origin, its resource the address with `query`. */
const ledgerServer = (query = new URL(sampleLedgerAddress).search) => {
  const server = linearMcpFake(sampleLedgerOrigin, query);
  servers.set(server.origin, async (request) => await server.handle(request));
  dns.set(new URL(server.origin).hostname, ["34.120.10.5"]);
  return server;
};

/** The URLs of every request that went to `origin`'s MCP endpoint, as sent. */
const endpointUrls = (origin: string, from = 0): string[] =>
  sent
    .slice(from)
    .map(({ url }) => new URL(url))
    .filter((url) => url.origin === origin && url.pathname === "/mcp")
    .map(({ href }) => href);

/** The MCP methods of every POST to `origin`'s MCP endpoint, in order. */
const endpointMethods = (origin: string, from = 0): string[] =>
  sent
    .slice(from)
    .filter(({ url }) => {
      const { origin: at, pathname } = new URL(url);
      return at === origin && pathname === "/mcp";
    })
    .map(({ headers }) => headers["mcp-method"] ?? "");

/** Anna connected to the Sample ledger, and a read through her connection. */
const ledgerConnection = async (server: LinearMcpFake) => {
  const anna = someone();
  const connectionId = await connectLinear(
    "sample-ledger",
    anna,
    "personal",
    server
  );
  const read = async (input: Record<string, string> = {}) =>
    await callAs(chatAgent(anna), {
      connectionId,
      action: "list_issues",
      input,
    });
  return { anna, connectionId, read };
};

/** The Sample ledger's row: its address and the resource it signs in for. */
const ledgerRow = async () =>
  await env.DB.prepare(
    "SELECT url, server, resource FROM connectors WHERE id = 'sample-ledger'"
  ).first<{ url: string; server: string; resource: string | null }>();

describe("a built-in whose release fixes settings in its server's address", () => {
  it("discovers, signs in, lists and calls at its address alone, every request carrying exactly its settings, and asks for tokens for the server at that address", async () => {
    const ledger = ledgerServer();
    const anna = someone();
    const started = new URL(await startLinear("sample-ledger", anna));
    const { code, state, iss } = ledger.consent(started.href);
    const { connectionId } = await exports.default.finishConnection({
      ...classesNow,
      person: anna,
      state,
      code,
      iss,
    });
    const read = await callAs(chatAgent(anna), {
      connectionId,
      action: "list_issues",
      input: {},
    });
    const metadata = sent
      .map(({ url }) => url)
      .filter((url) => url.includes("/.well-known/oauth-protected-resource"));
    const token = sent.find(({ url }) => url === `${sampleLedgerOrigin}/token`);

    expect({
      read: read.output !== undefined,
      methods: endpointMethods(sampleLedgerOrigin),
      addresses: [...new Set(endpointUrls(sampleLedgerOrigin))],
      metadata,
      authorized: started.searchParams.get("resource"),
      exchanged: new URLSearchParams(token?.body).get("resource"),
      issuedFor: [...ledger.tokens.values()].map(({ resource }) => resource),
      row: await ledgerRow(),
    }).toStrictEqual({
      read: true,
      // The probe before sign-in, the list kept at connecting, the call.
      methods: ["tools/list", "tools/list", "tools/call"],
      addresses: [sampleLedgerAddress],
      // RFC 9728 §3.1: the well-known path between its host and its path
      // and query, where its challenge names it.
      metadata: [
        `${sampleLedgerOrigin}/.well-known/oauth-protected-resource/mcp?features=docs,issues&mode=tools&read_only=true`,
      ],
      authorized: sampleLedgerAddress,
      exchanged: sampleLedgerAddress,
      issuedFor: [sampleLedgerAddress],
      row: {
        url: sampleLedgerAddress,
        // One server whatever its settings: a URL connector can't hold it.
        server: ledgerUrl,
        resource: sampleLedgerAddress,
      },
    });
  });

  it("finds its metadata where RFC 9728 puts it for its address, query included, where its challenge names none", async () => {
    const ledger = ledgerServer();
    // The probe's 401 names no metadata (RFC 9728 §5.1 makes it optional).
    ledger.next = () =>
      new Response(null, {
        status: 401,
        headers: { "www-authenticate": 'Bearer realm="OAuth"' },
      });

    const started = new URL(await startLinear("sample-ledger", someone()));

    expect({
      metadata: sent
        .map(({ url }) => url)
        .filter((url) => url.includes("/.well-known/oauth-protected-resource")),
      authorized: started.searchParams.get("resource"),
    }).toStrictEqual({
      metadata: [
        `${sampleLedgerOrigin}/.well-known/oauth-protected-resource/mcp?features=docs,issues&mode=tools&read_only=true`,
      ],
      authorized: sampleLedgerAddress,
    });
  });

  it("sends a tool's input, settings and queries in it included, in the body alone", async () => {
    const ledger = ledgerServer();
    const { read } = await ledgerConnection(ledger);
    const before = sent.length;
    ledger.calls.length = 0;

    const answered = await outcome(
      read({ query: "?read_only=false&read_only=true&mode=all#" })
    );

    expect({
      answered,
      addresses: endpointUrls(sampleLedgerOrigin, before),
      arguments: ledger.calls.map((call) => call.arguments),
    }).toStrictEqual({
      answered: "ok",
      addresses: [sampleLedgerAddress],
      arguments: [{ query: "?read_only=false&read_only=true&mode=all#" }],
    });
  });

  it.each([
    ["without its settings", ledgerUrl],
    ["with other settings", `${ledgerUrl}?read_only=false`],
    ["with a second value", `${sampleLedgerAddress}&read_only=false`],
  ])("follows no redirect of its server to its URL %s", async (_, location) => {
    const ledger = ledgerServer();
    const { read } = await ledgerConnection(ledger);
    const before = sent.length;
    ledger.next = () =>
      new Response(null, { status: 307, headers: { location } });

    const answered = await outcome(read());

    expect({
      answered,
      addresses: endpointUrls(sampleLedgerOrigin, before),
    }).toStrictEqual({
      answered: "connect.server_unavailable",
      addresses: [sampleLedgerAddress],
    });
  });

  it("refreshes its token for the server at its address, and connects again there", async () => {
    const ledger = ledgerServer();
    const { anna, connectionId, read } = await ledgerConnection(ledger);
    await env.DB.prepare(
      "UPDATE connection_tokens SET access_expires_at = 0 WHERE connection_id = ?"
    )
      .bind(connectionId)
      .run();
    const before = sent.length;

    const refreshed = await outcome(read());
    await exports.default.disconnect({ person: anna, connectionId });
    const again = await connectLinear(
      "sample-ledger",
      anna,
      "personal",
      ledger
    );
    const afterConnectingAgain = await outcome(
      callAs(chatAgent(anna), {
        connectionId: again,
        action: "list_issues",
        input: {},
      })
    );
    const tokenRequests = sent
      .slice(before)
      .filter(({ url }) => url === `${sampleLedgerOrigin}/token`)
      .map(({ body }) => new URLSearchParams(body))
      .filter((form) => form.has("grant_type"));

    expect({
      refreshed,
      afterConnectingAgain,
      grants: tokenRequests.map((form) => form.get("grant_type")),
      resources: [
        ...new Set(tokenRequests.map((form) => form.get("resource"))),
      ],
      addresses: [...new Set(endpointUrls(sampleLedgerOrigin, before))],
    }).toStrictEqual({
      refreshed: "ok",
      afterConnectingAgain: "ok",
      grants: ["refresh_token", "authorization_code"],
      resources: [sampleLedgerAddress],
      addresses: [sampleLedgerAddress],
    });
  });

  it("refuses a server whose metadata names its URL without the settings as its resource, before anything is registered or kept", async () => {
    // The vendor's server, its resource and metadata at its bare URL: it
    // would have a token asked for the server outside the settings.
    const bare = ledgerServer("");
    const before = sent.length;

    const started = await outcome(startLinear("sample-ledger", someone()));

    expect({
      started,
      probed: [...new Set(endpointUrls(sampleLedgerOrigin, before))],
      registered: bare.registrations,
      row: await ledgerRow(),
    }).toStrictEqual({
      started: "connection.sign_in_unsupported",
      probed: [sampleLedgerAddress],
      registered: [],
      row: null,
    });
  });

  it("calls nothing at an address its release no longer names, and moves the row there with everyone asked to connect again and its tokens dropped", async () => {
    const ledger = ledgerServer();
    const { connectionId, read } = await ledgerConnection(ledger);
    // As a release before the settings left the row.
    await env.DB.prepare(
      "UPDATE connectors SET url = ?1, resource = ?1 WHERE id = 'sample-ledger'"
    )
      .bind(ledgerUrl)
      .run();
    const before = sent.length;

    const stale = await outcome(read());
    const calledStale = endpointUrls(sampleLedgerOrigin, before);
    await startLinear("sample-ledger", someone());
    const events = await audit.events();
    const moved = events.filter(({ action }) => action === "connector.moved");

    expect({
      stale,
      calledStale,
      connection: await env.DB.prepare(
        "SELECT status, (SELECT count(*) FROM connection_tokens WHERE connection_id = ?1) AS tokens FROM connections WHERE id = ?1"
      )
        .bind(connectionId)
        .first(),
      row: await ledgerRow(),
      moved: moved.map(({ detail }) => [detail.from, detail.url]),
      addresses: [...new Set(endpointUrls(sampleLedgerOrigin, before))],
    }).toStrictEqual({
      stale: "connect.server_unavailable",
      calledStale: [],
      connection: { status: "needs_reauth", tokens: 0 },
      row: {
        url: sampleLedgerAddress,
        server: ledgerUrl,
        resource: sampleLedgerAddress,
      },
      moved: [[ledgerUrl, sampleLedgerAddress]],
      addresses: [sampleLedgerAddress],
    });
  });

  it.each([
    [
      "with other settings",
      `${ledgerUrl}?read_only=false`,
      "connection.invalid",
    ],
    ["without its settings", ledgerUrl, "connection.connector_exists"],
  ])(
    "can't be added again from its URL %s by a company's admin",
    async (_, url, code) => {
      ledgerServer();
      const before = sent.length;

      const added = await refusalOf(
        exports.default.addConnector(
          builtConnector(admin(), {
            name: urlConnectorId(),
            title: "Ledger, everything",
            mcp: { url, registration: "dcr" },
          })
        )
      );

      expect({
        code: added.code,
        sent: sent
          .slice(before)
          .filter(({ url: to }) => to.startsWith(sampleLedgerOrigin)),
      }).toStrictEqual({ code, sent: [] });
    }
  );
});

const almanacKey = "almanac-key";

/** A JSON-RPC message's method, a notification's too. */
const methodSchema = z.object({ method: z.string() });

/**
 * The almanac's server: the official SDK's, which speaks only revisions
 * older than 2026-07-28, behind its key, giving each handshake a session
 * of its own. Every request it was sent, and a wait for `count` sessions
 * ended.
 */
const almanacServer = () => {
  const older = mcpServerWith([
    { name: "list_notes", readOnly: true, run: () => ({ output: {} }) },
  ]);
  const asked: { what: string; url: string }[] = [];
  let issued = 0;
  let ended = 0;
  const waiting: { count: number; resolve: () => void }[] = [];
  dns.set(new URL(sampleAlmanacOrigin).hostname, ["34.120.10.6"]);
  servers.set(sampleAlmanacOrigin, async (request) => {
    if (request.method === "DELETE") {
      asked.push({ what: "DELETE", url: request.url });
      ended += 1;
      for (const each of waiting.filter(({ count }) => count <= ended)) {
        each.resolve();
      }
      return new Response(null, { status: 200 });
    }
    const { method } = methodSchema.parse(await request.clone().json());
    const modern = request.headers.get("mcp-protocol-version") === "2026-07-28";
    asked.push({ what: modern ? method : `older ${method}`, url: request.url });
    if (request.headers.get("x-api-key") !== almanacKey) {
      return new Response(null, { status: 401 });
    }
    const answer = await older.answer(request);
    if (modern || method !== "initialize") {
      return answer;
    }
    issued += 1;
    const headers = new Headers(answer.headers);
    headers.set("mcp-session-id", `session-${issued}`);
    return new Response(answer.body, { status: answer.status, headers });
  });
  return {
    asked,
    issued: () => issued,
    endedBy: async (count: number): Promise<void> => {
      if (ended >= count) {
        return;
      }
      const { promise, resolve } = Promise.withResolvers<true>();
      waiting.push({
        count,
        resolve: () => {
          resolve(true);
        },
      });
      await promise;
    },
  };
};

describe("a built-in whose release fixes a setting in its server's address, with a person's key", () => {
  it("checks the key, lists and calls through the older handshake, and ends each session, every request at its address", async () => {
    const almanac = almanacServer();
    const anna = someone();

    const { connectionId } = await exports.default.connectWithKey({
      classes: classesNow.classes,
      person: anna,
      provider: "sample-almanac",
      scope: "personal",
      key: almanacKey,
    });
    const read = await outcome(
      callAs(chatAgent(anna), {
        connectionId,
        action: "list_notes",
        input: {},
      })
    );
    await almanac.endedBy(almanac.issued());
    const kinds = new Set(almanac.asked.map(({ what }) => what));

    expect({
      read,
      kinds: [
        "tools/list",
        "older initialize",
        "older notifications/initialized",
        "older tools/list",
        "older tools/call",
        "DELETE",
      ].filter((kind) => !kinds.has(kind)),
      addresses: [...new Set(almanac.asked.map(({ url }) => url))],
      sessionsEnded: almanac.asked.filter(({ what }) => what === "DELETE")
        .length,
      row: await env.DB.prepare(
        "SELECT url, auth FROM connectors WHERE id = 'sample-almanac'"
      ).first(),
    }).toStrictEqual({
      read: "ok",
      // Every kind of request was sent.
      kinds: [],
      addresses: [sampleAlmanacAddress],
      sessionsEnded: almanac.issued(),
      row: { url: sampleAlmanacAddress, auth: "header" },
    });
  });
});

describe("a built-in whose release fixes no settings in its server's address", () => {
  it("sends every request to its URL exactly as written, and signs in for it", async () => {
    const anna = someone();
    const started = new URL(await startLinear("linear", anna));
    const { code, state, iss } = linearItself.consent(started.href);
    const { connectionId } = await exports.default.finishConnection({
      ...classesNow,
      person: anna,
      state,
      code,
      iss,
    });
    await callAs(chatAgent(anna), {
      connectionId,
      action: "list_issues",
      input: {},
    });

    expect({
      addresses: [...new Set(endpointUrls(linearItself.origin))],
      metadata: sent
        .map(({ url }) => url)
        .filter((url) => url.includes("/.well-known/oauth-protected-resource")),
      authorized: started.searchParams.get("resource"),
      issuedFor: [...linearItself.tokens.values()].map(
        ({ resource }) => resource
      ),
    }).toStrictEqual({
      addresses: ["https://mcp.linear.app/mcp"],
      metadata: [
        "https://mcp.linear.app/.well-known/oauth-protected-resource/mcp",
      ],
      authorized: "https://mcp.linear.app/mcp",
      issuedFor: ["https://mcp.linear.app/mcp"],
    });
  });
});
