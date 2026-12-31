import { env, exports } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { connectWithKey, startConnection } from "../src/credentials/oauth.ts";
import { connections } from "../src/db/schema.ts";
import { connectorAction } from "../src/mcp/mcp-connectors.ts";
import {
  agentFor,
  auditEvents,
  callAs,
  callAsIs,
  classesNow,
  clientOrigin,
  connectWith,
  originOf,
  outcome,
  signedAs,
  someone,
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
  confirmHeld,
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
import { everyRead, racedAtEachStep } from "./racing-db.ts";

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
//   address stand, or sign-ins started there are under way. No request
//   goes to a row's address once the manifest names another, no code is
//   exchanged for it, no tool kept there is offered, and each connection
//   is shown to be connected again. No read writes on that: isolates of
//   the release before and after may serve one database during a
//   rollout, and neither may drop the other's connections. Only someone
//   connecting moves the row, with one event and its tokens dropped.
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

/**
 * Parks the Sample ledger's connections the file's earlier tests made:
 * disconnected, with no tokens or tool choices, so a test counts its own.
 */
const parkEarlierLedgers = async (): Promise<void> => {
  const ofLedger =
    "SELECT id FROM connections WHERE server_kind = 'connector' AND server = 'sample-ledger'";
  await env.DB.batch([
    env.DB.prepare(
      `DELETE FROM connection_tokens WHERE connection_id IN (${ofLedger})`
    ),
    env.DB.prepare(
      `DELETE FROM connection_tool_choices WHERE connection_id IN (${ofLedger})`
    ),
    env.DB.prepare(
      `DELETE FROM pending_actions WHERE connection_id IN (${ofLedger})`
    ),
    env.DB.prepare(
      `UPDATE connections SET status = 'disconnected' WHERE id IN (${ofLedger})`
    ),
  ]);
};

/** Makes the Sample ledger's row look as a release before its settings left it. */
const leftBehind = async (): Promise<void> => {
  await env.DB.prepare(
    "UPDATE connectors SET url = ?1, resource = ?1 WHERE id = 'sample-ledger'"
  )
    .bind(ledgerUrl)
    .run();
};

/** Connection `id`'s status, and how many token rows it has. */
const connectionState = async (id: string) =>
  await env.DB.prepare(
    "SELECT status, (SELECT count(*) FROM connection_tokens WHERE connection_id = ?1) AS tokens FROM connections WHERE id = ?1"
  )
    .bind(id)
    .first<{ status: string; tokens: number }>();

/** The moves recorded of the Sample ledger, as from where, to where and what each counted. */
const movedEvents = async () => {
  const events = await audit.events();
  return events
    .filter(
      ({ action, detail }) =>
        action === "connector.moved" && detail.connector === "sample-ledger"
    )
    .map(({ detail }) =>
      Object.fromEntries(
        Object.entries(detail).filter(([key]) => key !== "connector")
      )
    );
};

/** Puts the Sample ledger's row at `url`, signing in for `resource`. */
const ledgerRowAt = async (
  url: string | undefined,
  resource: unknown
): Promise<void> => {
  await env.DB.prepare(
    "UPDATE connectors SET url = ?1, resource = ?2 WHERE id = 'sample-ledger'"
  )
    .bind(url, resource)
    .run();
};

/**
 * Connect, with built-in `id`'s row put back at `away` once, just before
 * the first read of a connector's row after it was moved to `here`: a
 * release that names `away`, whose isolate moves the row back to it as
 * someone connects there, while this release's connect act that moved it
 * to `here` goes on. Whether the row was put back, and the env.
 */
const movedBackOnce = (id: string, here: string, away: string) => {
  let movedBack = false;
  const racing: Env = {
    ...env,
    DB: everyRead(/^select .* from "connectors"/iu, async () => {
      if (movedBack) {
        return;
      }
      const row = await env.DB.prepare(
        "SELECT url FROM connectors WHERE id = ?"
      )
        .bind(id)
        .first<{ url: string }>();
      if (row?.url === here) {
        movedBack = true;
        await env.DB.prepare(
          "UPDATE connectors SET url = ?1, resource = ?1 WHERE id = ?2"
        )
          .bind(away, id)
          .run();
      }
    }),
  };
  return { racing, movedBack: () => movedBack };
};

/** Connection `id`'s status as stored. */
const statusOf = async (id: string) => {
  const state = await connectionState(id);
  return state?.status;
};

/** The status `listed` gives connection `id`. */
const statusIn = (
  listed: readonly { id: string; status: string }[],
  id: string
): string | undefined => listed.find((each) => each.id === id)?.status;

/** How many moves are recorded of the Sample ledger. */
const moveCount = async (): Promise<number> => {
  const moves = await movedEvents();
  return moves.length;
};

/**
 * Anna connected to the Sample ledger, with a list read, the read's tool
 * allowed, and a write held for her to confirm.
 */
const heldLedgerConnection = async (server: LinearMcpFake) => {
  const connection = await ledgerConnection(server);
  await connection.read();
  await callAs(chatAgent(connection.anna), {
    connectionId: connection.connectionId,
    action: "save_issue",
    input: { title: `Held ${crypto.randomUUID()}`, team: "Engineering" },
  });
  return connection;
};

/**
 * Everything connect keeps of connection `id` and its connector: what a
 * read must leave as it is.
 */
const storedOf = async (id: string) => {
  const rows = async (query: string) => {
    const { results } = await env.DB.prepare(query).bind(id).all();
    return results;
  };
  return {
    connection: await rows("SELECT * FROM connections WHERE id = ?1"),
    tokens: await rows(
      "SELECT * FROM connection_tokens WHERE connection_id = ?1"
    ),
    tools: await rows(
      "SELECT name FROM connection_tools WHERE connection_id = ?1 ORDER BY name"
    ),
    choices: await rows(
      "SELECT * FROM connection_tool_choices WHERE connection_id = ?1 ORDER BY tool"
    ),
    held: await rows(
      "SELECT * FROM pending_actions WHERE connection_id = ?1 ORDER BY id"
    ),
    keys: await rows(
      "SELECT * FROM idempotent_calls WHERE connection_id = ?1 ORDER BY idempotency_key"
    ),
    revokes: await rows(
      "SELECT * FROM token_revocations WHERE connection_id = ?1"
    ),
    connector: await env.DB.prepare(
      "SELECT * FROM connectors WHERE id = 'sample-ledger'"
    ).first(),
  };
};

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

  it("answers every read at an address its release no longer names with its connection to be connected again, and changes nothing stored", async () => {
    await parkEarlierLedgers();
    const ledger = ledgerServer();
    const { anna, connectionId, read } = await heldLedgerConnection(ledger);
    // As though its list had never been read: one to load is loaded only
    // at an address the release names.
    await env.DB.prepare(
      "UPDATE connections SET tool_list_read_at = NULL, tool_list_fresh_until = NULL WHERE id = ?"
    )
      .bind(connectionId)
      .run();
    await leftBehind();
    const before = sent.length;
    const kept = await storedOf(connectionId);
    const eventsBefore = await audit.events();
    const chat = chatAgent(anna);
    const [held] = await exports.default.listPendingActions(anna, "grasp");
    const keyed = {
      connectionId,
      action: "save_issue",
      idempotencyKey: held?.idempotencyKey,
    };

    const answers = {
      confirmed: await outcome(
        confirmHeld(anna, chat, { connectionId, action: "save_issue" }, held)
      ),
      heldOutcome: await outcome(
        exports.default.heldOutcome({
          ...keyed,
          capability: await signedAs(chat, {
            ...keyed,
            origin: originOf(chat),
            classesOn: classesNow.classes,
          }),
        })
      ),
      access: await exports.default.connectionAccess([connectionId]),
      shape: await outcome(
        exports.default.actionShape({ connectionId, action: "list_issues" })
      ),
      contract: await outcome(
        exports.default.connectorContract({
          contract: "connector.sample-ledger@1",
          connectionId,
        })
      ),
      call: await outcome(read()),
      workflowCall: await outcome(
        callAs(agentFor(anna.userId), {
          connectionId,
          action: "list_issues",
          input: {},
        })
      ),
      classes: await outcome(
        exports.default.connectorToolClasses(connectionId)
      ),
      described: await outcome(
        exports.default.connectionTools({
          connectionId,
          actions: ["list_issues"],
        })
      ),
      searched: await outcome(
        exports.default.connectionTools({ connectionId })
      ),
      offered: await exports.default.offeredConnectorTools([connectionId]),
      choices: await exports.default.connectionToolChoices({
        person: anna,
        connectionId,
        load: true,
      }),
      adminTools: await exports.default.connectorTools({
        person: admin(),
        connector: "sample-ledger",
        load: true,
      }),
      listed: statusIn(
        await exports.default.listConnections(anna),
        connectionId
      ),
      organization: statusIn(
        await exports.default.organizationConnections(),
        connectionId
      ),
      owners: await exports.default.connectionOwners([connectionId]),
    };
    const eventsAfter = await audit.events();
    const events = eventsAfter.slice(eventsBefore.length);

    expect({
      ...answers,
      choices: { list: answers.choices.list, tools: answers.choices.tools },
      owners: answers.owners.map(({ status, toolClasses }) => ({
        status,
        toolClasses,
      })),
      stored: await storedOf(connectionId),
      // The confirmation's refusal, and each call recorded, as every call
      // is, with how it ended: no other event.
      events: events.map(({ action, detail }) => ({
        action,
        outcome: detail.outcome,
        reason: detail.reason,
      })),
      sent: sent
        .slice(before)
        .filter(({ url }) => url.startsWith(sampleLedgerOrigin)),
    }).toStrictEqual({
      confirmed: "connect.connection_inactive",
      heldOutcome: "connect.connection_inactive",
      access: [
        {
          id: connectionId,
          ownerUserId: anna.userId,
          status: "needs_reauth",
          source: "connector",
          provider: "sample-ledger",
        },
      ],
      shape: "connect.connection_inactive",
      contract: "connect.connection_inactive",
      call: "connect.connection_inactive",
      workflowCall: "connect.connection_inactive",
      classes: "connect.connection_inactive",
      described: "connect.connection_inactive",
      searched: "connect.connection_inactive",
      offered: {},
      choices: { list: "unread", tools: [] },
      adminTools: { lists: "unconnected", tools: [] },
      listed: "needs_reauth",
      organization: "needs_reauth",
      owners: [{ status: "needs_reauth", toolClasses: {} }],
      stored: kept,
      events: [
        {
          action: "connection.action.confirm_refused",
          outcome: undefined,
          reason: "connect.connection_inactive",
        },
        ...Array.from({ length: 3 }, () => ({
          action: "connection.call",
          outcome: "refused",
          reason: "connect.connection_inactive",
        })),
      ],
      sent: [],
    });
  });

  it("drops nothing while a release before reads the row the next one moved, and its connections work again unconnected once the release names its address again", async () => {
    await parkEarlierLedgers();
    const ledger = ledgerServer();
    const { connectionId, read } = await heldLedgerConnection(ledger);
    const moved = await ledgerRow();
    const kept = await storedOf(connectionId);
    // As an isolate of the release before sees it, the row the release
    // that moved it wrote is at an address its own entry doesn't name.
    await leftBehind();
    const whileOther = {
      call: await outcome(read()),
      // Its list is fresh: kept at the other address, it is not offered.
      classes: await outcome(
        exports.default.connectorToolClasses(connectionId)
      ),
      offered: await exports.default.offeredConnectorTools([connectionId]),
    };
    const storedWhileOther = await storedOf(connectionId);
    await env.DB.prepare(
      "UPDATE connectors SET url = ?1, resource = ?2 WHERE id = 'sample-ledger'"
    )
      .bind(moved?.url, moved?.resource)
      .run();

    const again = await read();
    const offered = await exports.default.offeredConnectorTools([connectionId]);

    expect({
      whileOther,
      unchanged: { ...storedWhileOther, connector: undefined },
      again: again.output !== undefined,
      offered: offered[connectionId]?.includes("list_issues"),
      moves: await moveCount(),
      status: await statusOf(connectionId),
    }).toStrictEqual({
      whileOther: {
        call: "connect.connection_inactive",
        classes: "connect.connection_inactive",
        offered: {},
      },
      unchanged: { ...kept, connector: undefined },
      again: true,
      offered: true,
      moves: 0,
      status: "active",
    });
  });

  it("moves the row only when someone connects, with one event counting what the move drops, and connects again at its address", async () => {
    await parkEarlierLedgers();
    const ledger = ledgerServer();
    const { anna, connectionId, read } = await heldLedgerConnection(ledger);
    await leftBehind();
    await outcome(read());
    await exports.default.offeredConnectorTools([connectionId]);

    await startLinear("sample-ledger", someone());
    const afterMove = {
      connection: await connectionState(connectionId),
      row: await ledgerRow(),
      moves: await movedEvents(),
    };
    const reconnected = await connectLinear(
      "sample-ledger",
      anna,
      "personal",
      ledger
    );
    const after = sent.length;
    const readAfter = await read();

    expect({
      afterMove,
      reconnected,
      readAfter: readAfter.output !== undefined,
      addresses: [...new Set(endpointUrls(sampleLedgerOrigin, after))],
    }).toStrictEqual({
      afterMove: {
        connection: { status: "needs_reauth", tokens: 0 },
        row: {
          url: sampleLedgerAddress,
          server: ledgerUrl,
          resource: sampleLedgerAddress,
        },
        moves: [
          {
            from: ledgerUrl,
            url: sampleLedgerAddress,
            needsReauth: 1,
            tokensDropped: 1,
            revokesGivenUp: 0,
            heldDropped: 1,
            choicesCleared: 2,
          },
        ],
      },
      reconnected: connectionId,
      readAfter: true,
      addresses: [sampleLedgerAddress],
    });
  });

  it("tells someone else nothing of a personal connection whose row is at another address", async () => {
    await parkEarlierLedgers();
    const { connectionId, read } = await ledgerConnection(ledgerServer());
    await leftBehind();

    expect({
      theirs: await outcome(read()),
      someoneElses: await outcome(
        callAsIs(chatAgent(someone()), {
          connectionId,
          action: "list_issues",
          input: {},
        })
      ),
    }).toStrictEqual({
      theirs: "connect.connection_inactive",
      someoneElses: "connect.not_owner",
    });
  });

  it("sends no call whose tool was read at its address once its row is at another, and changes nothing stored", async () => {
    await parkEarlierLedgers();
    const ledger = ledgerServer();
    const { connectionId, read } = await ledgerConnection(ledger);
    await read();
    const connection = await drizzle(env.DB)
      .select()
      .from(connections)
      .where(eq(connections.id, connectionId))
      .get();
    if (connection === undefined) {
      throw new Error("Expected the connection");
    }
    // Its tool is read at its address; the row is then found at the one
    // a release before named, as a Worker of that release still running
    // beside this one would write it, before the call is sent.
    const { open } = await connectorAction(
      env,
      connection,
      "list_issues",
      "read-own",
      async () => {
        await Promise.resolve();
      }
    );
    await leftBehind();
    const kept = await storedOf(connectionId);
    const before = sent.length;

    const call = async () => {
      const server = await open();
      return await server.call("list_issues", {});
    };

    expect({
      called: await outcome(call()),
      stored: await storedOf(connectionId),
      moves: await moveCount(),
      sent: endpointUrls(sampleLedgerOrigin, before),
    }).toStrictEqual({
      called: "connect.connection_inactive",
      stored: kept,
      moves: 0,
      sent: [],
    });
  });

  it("sends no call as its row is moved at any step before the call's last look at it", async () => {
    await parkEarlierLedgers();
    const ledger = ledgerServer();
    const raced = await racedAtEachStep(async () => {
      // As this release has it, whatever the race before left.
      await ledgerRowAt(sampleLedgerAddress, sampleLedgerAddress);
      const { anna, connectionId, read } = await ledgerConnection(ledger);
      await read();
      return {
        call: async (db) =>
          await outcome(
            callAsIs(
              chatAgent(anna),
              { connectionId, action: "list_issues", input: {} },
              {},
              connectWith({ DB: db })
            )
          ),
        change: leftBehind,
        sent: () =>
          ledger.calls.filter(({ method }) => method === "tools/call").length,
      };
    });

    expect(raced.refusals).toStrictEqual([
      "connect.connection_inactive",
      "connect.server_unavailable",
    ]);
    // After the last look at the row, the tool's block and choice are read
    // once more in one batch.
    expect(raced.went).toBeLessThanOrEqual(1);
  });

  it("reads and renews no credential of a row a release moved as a call read it, and sends nothing, though the row is moved back before the call is sent", async () => {
    await parkEarlierLedgers();
    const ledger = ledgerServer();
    const { connectionId, read } = await ledgerConnection(ledger);
    await read();
    const connection = await drizzle(env.DB)
      .select()
      .from(connections)
      .where(eq(connections.id, connectionId))
      .get();
    if (connection === undefined) {
      throw new Error("Expected the connection");
    }
    const here = await ledgerRow();
    // Its token is due a renewal, which would go out with the credential.
    await env.DB.prepare(
      "UPDATE connection_tokens SET access_expires_at = 0 WHERE connection_id = ?"
    )
      .bind(connectionId)
      .run();
    // Once the call read the row at its address, a release that names
    // another moves it there (and its people connect there) before the
    // credential's own read of the row, then the row is moved back before
    // the call's last look at it: the fourth read of the row.
    let armed = false;
    let rowReads = 0;
    const racing: Env = {
      ...env,
      DB: everyRead(/^select .* (?:from|join) "connectors"/iu, async () => {
        if (!armed) {
          return;
        }
        rowReads += 1;
        if (rowReads === 2) {
          await ledgerRowAt(ledgerUrl, ledgerUrl);
        }
        if (rowReads === 4) {
          await ledgerRowAt(here?.url, here?.resource);
        }
      }),
    };
    const { open } = await connectorAction(
      racing,
      connection,
      "list_issues",
      "read-own",
      async () => {
        await Promise.resolve();
      }
    );
    const before = sent.length;
    armed = true;

    const call = async () => {
      const server = await open();
      return await server.call("list_issues", {});
    };

    expect({
      called: await outcome(call()),
      rowReads,
      sent: sent
        .slice(before)
        .map(({ url }) => new URL(url))
        .filter(({ origin }) => origin === sampleLedgerOrigin)
        .map(({ pathname }) => pathname),
    }).toStrictEqual({
      called: "connect.connection_inactive",
      rowReads: 2,
      sent: [],
    });
  });

  it("builds no sign-in for the address a release before names when its isolate moves the row back as someone connects", async () => {
    ledgerServer();
    await leftBehind();
    const anna = someone();
    const { racing, movedBack } = movedBackOnce(
      "sample-ledger",
      sampleLedgerAddress,
      ledgerUrl
    );

    const started = await outcome(
      startConnection(racing, {
        person: anna,
        provider: "sample-ledger",
        scope: "personal",
        origin: clientOrigin,
        returnTo: "/connectors",
      })
    );

    expect({
      started,
      movedBack: movedBack(),
      flows: await env.DB.prepare(
        "SELECT count(*) AS count FROM oauth_flows WHERE user_id = ?"
      )
        .bind(anna.userId)
        .first("count"),
      row: await ledgerRow(),
    }).toStrictEqual({
      started: "connection.provider_unavailable",
      movedBack: true,
      flows: 0,
      row: { url: ledgerUrl, server: ledgerUrl, resource: ledgerUrl },
    });
  });

  it("exchanges no code of a sign-in that comes back after a release changed its server's address", async () => {
    const ledger = ledgerServer();
    const anna = someone();
    const started = await startLinear("sample-ledger", anna);
    const { code, state, iss } = ledger.consent(started);
    await leftBehind();
    const before = sent.length;

    const finished = await outcome(
      exports.default.finishConnection({
        ...classesNow,
        person: anna,
        state,
        code,
        iss,
      })
    );

    expect({
      finished,
      exchanged: sent
        .slice(before)
        .filter(({ url }) => url === `${sampleLedgerOrigin}/token`),
    }).toStrictEqual({ finished: "connection.flow_invalid", exchanged: [] });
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

  it("checks no key at the address a release before names when its isolate moves the row back as someone connects", async () => {
    const almanac = almanacServer();
    const away = `${sampleAlmanacOrigin}/mcp`;
    await env.DB.prepare(
      "UPDATE connectors SET url = ?1, resource = ?1 WHERE id = 'sample-almanac'"
    )
      .bind(away)
      .run();
    const anna = someone();
    const { racing, movedBack } = movedBackOnce(
      "sample-almanac",
      sampleAlmanacAddress,
      away
    );
    const before = almanac.asked.length;

    const connected = await outcome(
      connectWithKey(racing, {
        classes: classesNow.classes,
        person: anna,
        provider: "sample-almanac",
        scope: "personal",
        key: almanacKey,
      })
    );

    expect({
      connected,
      movedBack: movedBack(),
      asked: almanac.asked.slice(before),
      connections: await env.DB.prepare(
        "SELECT count(*) AS count FROM connections WHERE owner_user_id = ? AND status != 'disconnected'"
      )
        .bind(anna.userId)
        .first("count"),
    }).toStrictEqual({
      connected: "connection.provider_unavailable",
      movedBack: true,
      asked: [],
      connections: 0,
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
