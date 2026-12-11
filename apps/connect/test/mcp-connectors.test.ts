import { env, exports } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { auditEvents, callAs, callAsIs, outcome, someone } from "./connect.ts";
import {
  addLinear,
  admin,
  chatAgent,
  confirmHeld,
  connectLinear,
  generatedConnector,
  keyServer,
  linear,
  mcpInternet,
  rpcOf,
  servers,
  sent,
} from "./mcp-connectors-harness.ts";
import { retryable } from "./tool-calls.ts";

// A connector made from an MCP server's URL (GRA-1375), end to end in
// workerd against a faithful fake of Linear's server: an admin adds it by
// its URL, connect registers there, a person signs in, a read the rules
// allow runs, and a write is held until its person confirms it.

mcpInternet();
const { events } = auditEvents();

/**
 * Answers the next request of `method` to Linear's server with `answer`,
 * those before it as the server does.
 */
const onNext = (
  method: string,
  answer: (request: Request) => Response | Promise<Response>
): void => {
  linear.next = async (request) => {
    const asked = request.headers.get("mcp-method") === method;
    if (!asked) {
      onNext(method, answer);
    }
    return asked ? await answer(request) : undefined;
  };
};

/** How many `save_issue` calls reached Linear's server. */
const saves = (): number =>
  linear.calls.filter(({ name }) => name === "save_issue").length;

/** A server's answer that asks every caller to wait 30 seconds. */
const limitedFor30 = (): Response =>
  new Response("Too many requests", {
    status: 429,
    headers: { "retry-after": "30" },
  });

describe("a connector made from Linear's MCP server URL", () => {
  it("registers, signs in, reads, and holds a write until its person confirms", async () => {
    const connector = await addLinear();
    const anna = someone();
    const connectionId = await connectLinear(connector, anna);
    const agent = chatAgent(anna);

    const read = await callAs(agent, {
      connectionId,
      action: "list_issues",
      input: {},
    });
    const held = await callAs(agent, {
      connectionId,
      action: "save_issue",
      input: { title: "Fix the sign-in", team: "Engineering" },
    });
    const callsBefore = linear.calls.filter(
      ({ method }) => method === "tools/call"
    ).length;
    const confirmed = await confirmHeld(anna, agent, {
      connectionId,
      action: "save_issue",
    });
    const [owners] = await exports.default.connectionOwners([connectionId]);
    const toolCalls = linear.calls.filter(
      ({ method }) => method === "tools/call"
    );
    const [registration] = linear.registrations;
    const [token] = [...linear.tokens.values()];
    const recorded = await events();
    const added = recorded.filter(({ action }) => action === "connector.added");

    expect({
      registrations: linear.registrations.length,
      authMethod: registration?.tokenEndpointAuthMethod,
      tokenResource: token?.resource,
      read: read.output.includes("ENG-1"),
      held: held.pending === undefined ? "ran" : "held",
      sentBeforeConfirming: callsBefore,
      confirmed: confirmed.output.includes("Fix the sign-in"),
      sent: toolCalls.map(({ name }) => name),
      created: linear.workspace.issues.some(
        ({ title }) => title === "Fix the sign-in"
      ),
      classes: {
        list_issues: owners?.toolClasses?.list_issues,
        save_issue: owners?.toolClasses?.save_issue,
      },
    }).toStrictEqual({
      registrations: 1,
      authMethod: "none",
      tokenResource: linear.url,
      read: true,
      held: "held",
      sentBeforeConfirming: 1,
      confirmed: true,
      sent: ["list_issues", "save_issue"],
      created: true,
      classes: { list_issues: "read-own", save_issue: "reach-others" },
    });
    expect(added).toMatchObject([
      {
        detail: {
          host: new URL(linear.origin).host,
          auth: "oauth",
          connector,
          registration: "dynamic",
          outcome: "ok",
        },
      },
    ]);
  });

  it("is added, signed in to and read from a server that checks each request says who sends it before its token", async () => {
    linear.strict = true;
    const connector = await addLinear();
    const anna = someone();
    const connectionId = await connectLinear(connector, anna);

    const read = await callAs(chatAgent(anna), {
      connectionId,
      action: "list_issues",
      input: {},
    });

    expect(read.output).toContain("ENG-1");
  });

  it("pauses its connection for every caller when its server rate limits it, until the server's time passes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const connector = await addLinear();
    const anna = someone();
    const connectionId = await connectLinear(connector, anna);
    const agent = chatAgent(anna);
    const read = async () =>
      await retryable(
        callAs(agent, { connectionId, action: "list_issues", input: {} })
      );
    const stale = async () =>
      await env.DB.prepare(
        "UPDATE connections SET tool_list_fresh_until = 0 WHERE id = ?"
      )
        .bind(connectionId)
        .run();
    await read();
    linear.next = limitedFor30;
    const limited = await read();
    const callsBefore = linear.calls.length;
    const paused = await read();
    // Its tool list, gone stale meanwhile, can't be read again until then.
    await stale();
    const contract = await retryable(
      exports.default.connectorContract({
        contract: `connector.${connector}@1`,
        connectionId,
      })
    );
    const sentWhilePaused = linear.calls.length - callsBefore;
    vi.setSystemTime(Date.now() + 30_000);
    const after = await read();
    // A read whose list went stale, its server turning away the list's
    // read, waits out that pause as one whose call it turned away.
    await stale();
    onNext("tools/list", limitedFor30);
    const listLimited = await read();
    vi.setSystemTime(Date.now() + 30_000);
    // A write its person confirmed that meets a 429 may have run all the
    // same, should its server pass on a service's 429 after its tool
    // began: of unknown outcome, its key spent, a repeat sends nothing.
    const write = {
      connectionId,
      action: "save_issue",
      input: { title: "Fix the rate limit", team: "Engineering" },
    };
    await callAs(agent, write);
    const [listed] = await exports.default.listPendingActions(anna, "grasp");
    onNext("tools/call", limitedFor30);
    const confirmed = await outcome(confirmHeld(anna, agent, write, listed));
    vi.setSystemTime(Date.now() + 30_000);
    const savesBefore = saves();
    const repeated = await outcome(
      callAsIs(agent, { ...write, idempotencyKey: listed?.idempotencyKey })
    );

    expect({
      limited,
      paused,
      contract,
      sentWhilePaused,
      after,
      listLimited,
      confirmed,
      repeated,
      sentAgain: saves() - savesBefore,
    }).toStrictEqual({
      // The read that met the 429 waits out the same pause.
      limited: { code: "connect.rate_limited", retryAfterSeconds: 30 },
      paused: { code: "connect.rate_limited", retryAfterSeconds: 30 },
      contract: { code: "connect.server_unavailable", retryAfterSeconds: 30 },
      sentWhilePaused: 0,
      after: { code: "ok" },
      listLimited: { code: "connect.rate_limited", retryAfterSeconds: 30 },
      confirmed: "connect.outcome_unknown",
      repeated: "connect.outcome_unknown",
      sentAgain: 0,
    });
  });

  it("connects again in place once it needs signing in again, and keeps no tool list once disconnected", async () => {
    const connector = await addLinear();
    const anna = someone();
    const agent = chatAgent(anna);
    const connectionId = await connectLinear(connector, anna);
    await callAs(agent, { connectionId, action: "list_issues", input: {} });
    const twice = await outcome(connectLinear(connector, anna));
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE connections SET status = 'needs_reauth' WHERE id = ?"
      ).bind(connectionId),
      env.DB.prepare(
        "DELETE FROM connection_tokens WHERE connection_id = ?"
      ).bind(connectionId),
    ]);
    // What the account signed in to now lists, while the old list is fresh.
    linear.tools = linear.tools.filter(({ name }) => name !== "list_teams");

    const again = await connectLinear(connector, anna);
    const classes = await exports.default.connectorToolClasses(connectionId);
    const read = await callAs(agent, {
      connectionId,
      action: "list_issues",
      input: {},
    });
    await exports.default.disconnect({ person: anna, connectionId });
    const tools = await env.DB.prepare(
      "SELECT count(*) AS kept FROM connection_tools WHERE connection_id = ?"
    )
      .bind(connectionId)
      .first<{ kept: number }>();

    expect({
      twice,
      sameConnection: again === connectionId,
      listedNow: Object.hasOwn(classes, "list_teams"),
      read: read.output.includes("ENG-1"),
      toolsAfterDisconnect: tools?.kept,
    }).toStrictEqual({
      twice: "connection.already_connected",
      sameConnection: true,
      listedNow: false,
      read: true,
      toolsAfterDisconnect: 0,
    });
  });

  it("keeps no tool list that comes back after its connection was disconnected", async () => {
    const connector = await addLinear();
    const anna = someone();
    const connectionId = await connectLinear(connector, anna);
    // The list kept as Anna connected has gone stale.
    await env.DB.prepare(
      "UPDATE connections SET tool_list_fresh_until = NULL WHERE id = ?"
    )
      .bind(connectionId)
      .run();
    // The server answers at once; its answer reaches connect only after
    // the person disconnected.
    linear.next = async (request) => {
      const answered = await linear.handle(request);
      await exports.default.disconnect({ person: anna, connectionId });
      return answered;
    };

    const classes = await exports.default.connectorToolClasses(connectionId);
    const kept = await env.DB.prepare(
      "SELECT count(*) AS kept FROM connection_tools WHERE connection_id = ?"
    )
      .bind(connectionId)
      .first<{ kept: number }>();

    expect({
      readForTheCall: Object.keys(classes).length > 0,
      kept: kept?.kept,
    }).toStrictEqual({ readForTheCall: true, kept: 0 });
  });

  it("keeps none of an erased person's tool lists, once their grant is revoked", async () => {
    const connector = await addLinear();
    const anna = someone();
    const connectionId = await connectLinear(connector, anna);
    await callAs(chatAgent(anna), {
      connectionId,
      action: "list_issues",
      input: {},
    });
    const kept = async () =>
      await env.DB.prepare(
        "SELECT count(*) AS tools FROM connection_tools WHERE connection_id = ?"
      )
        .bind(connectionId)
        .first<{ tools: number }>();
    const before = await kept();

    const erased = await outcome(
      exports.default.erasePersonal({ ownerUserId: anna.userId })
    );

    expect({
      before: (before?.tools ?? 0) > 0,
      erased,
      after: await kept(),
      revoked: [...linear.tokens.values()].every(({ revoked }) => revoked),
    }).toStrictEqual({
      before: true,
      erased: "ok",
      after: { tools: 0 },
      revoked: true,
    });
  });
});

// A server that stops taking a connection's credential (a key revoked or
// rotated at the vendor, a grant removed there). The ways it can fail,
// which the tests start from: the connection stays "connected" while
// every call fails as the service being down; a single 401 wrecks a
// working connection beyond what connecting again undoes (its ID, and so
// its permissions, its tool choices, what the Brain kept); a token whose
// grant still stands is taken for a dead one; a 403, which refuses one
// request, is taken for a refused credential.
/** A connection's status, and whether it still holds its credential. */
const held = async (connectionId: string) =>
  await env.DB.prepare(
    "SELECT status, (SELECT count(*) FROM connection_tokens WHERE connection_id = connections.id) AS tokens FROM connections WHERE id = ?"
  )
    .bind(connectionId)
    .first<{ status: string; tokens: number }>();

/** Requests that reached Linear's token endpoint. */
const tokenRequests = (): number =>
  sent.filter(({ url }) => url === `${linear.origin}/token`).length;

describe("a connection whose server stops taking its credential", () => {
  it("with a key, waits for its person to connect it again, keeping its key, and takes a new key in place with its choices", async () => {
    const origin = "https://mcp.notes.example";
    const keys = new Set(["first-key"]);
    const url = keyServer(origin, keys);
    const serve = servers.get(origin);
    if (serve === undefined) {
      throw new Error("Expected the key server");
    }
    const bob = someone();
    const { id: provider } = await exports.default.addConnector(
      generatedConnector(admin(), {
        name: "Notes",
        url,
        auth: { kind: "header", header: "X-Api-Key" },
      })
    );
    const connectWith = async (key: string) =>
      await exports.default.connectWithKey({
        person: bob,
        provider,
        scope: "personal",
        key,
      });
    const { connectionId } = await connectWith("first-key");
    const agent = chatAgent(bob);
    const read = async () =>
      await outcome(
        callAs(agent, { connectionId, action: "list_notes", input: {} })
      );
    const before = await read();
    const chosen = await exports.default.toolChoices([connectionId]);
    // A 403 refuses the one request, not the key: nothing is marked.
    servers.set(origin, async (request) => {
      const { method } = await rpcOf(request);
      return method === "tools/call"
        ? new Response(null, { status: 403 })
        : await serve(request);
    });
    const forbidden = await read();
    const afterForbidden = await held(connectionId);
    // A tool's call answered 401 while the key works (a service behind
    // the server refusing its own credential, passed on): the key is asked
    // about once more, by a list of its tools, which takes it, and nothing
    // is marked.
    const asked: string[] = [];
    servers.set(origin, async (request) => {
      const { method } = await rpcOf(request);
      asked.push(method);
      return method === "tools/call"
        ? new Response(null, { status: 401 })
        : await serve(request);
    });
    const passedOn = await read();
    const afterPassedOn = await held(connectionId);
    servers.set(origin, serve);
    // The vendor rotates the key: the one held is refused from now on.
    keys.clear();
    keys.add("second-key");
    const refused = await read();
    const again = await read();
    const marked = await held(connectionId);
    const recordedEvents = await events();
    const recorded = recordedEvents
      .filter(({ action }) => action === "connection.needs_reauth")
      .map(({ detail }) => detail);
    // Its person gives the new key: the same connection, active again.
    const reconnected = await connectWith("second-key");
    const afterReconnect = await read();
    // A key given again while it works replaces it in place too.
    keys.add("third-key");
    const replaced = await connectWith("third-key");
    keys.delete("second-key");
    const afterReplace = await read();

    expect({
      before,
      forbidden,
      afterForbidden,
      passedOn,
      afterPassedOn,
      asked,
      refused,
      again,
      marked,
      recorded,
      reconnected: reconnected.connectionId === connectionId,
      afterReconnect,
      replaced: replaced.connectionId === connectionId,
      afterReplace,
      status: await held(connectionId),
      choices: await exports.default.toolChoices([connectionId]),
    }).toStrictEqual({
      before: "ok",
      forbidden: "connect.server_unavailable",
      afterForbidden: { status: "active", tokens: 1 },
      passedOn: "connect.server_unavailable",
      afterPassedOn: { status: "active", tokens: 1 },
      asked: ["tools/call", "tools/list"],
      refused: "connect.connection_inactive",
      again: "connect.connection_inactive",
      marked: { status: "needs_reauth", tokens: 1 },
      recorded: [{ provider, reason: "key_refused" }],
      reconnected: true,
      afterReconnect: "ok",
      replaced: true,
      afterReplace: "ok",
      status: { status: "active", tokens: 1 },
      choices: chosen,
    });
    expect(chosen[connectionId]).toStrictEqual({ list_notes: "read" });
  });

  it("with a token, refreshes it once when its server refuses it, and waits to be connected again only once its grant is gone", async () => {
    const connector = await addLinear();
    const anna = someone();
    const connectionId = await connectLinear(connector, anna);
    const agent = chatAgent(anna);
    const read = async () =>
      await outcome(
        callAs(agent, { connectionId, action: "list_issues", input: {} })
      );
    await read();
    // Its access token revoked, its grant standing: one refresh, and the
    // connection works on with the new token.
    for (const token of linear.tokens.values()) {
      token.revoked = true;
    }
    const tokensBefore = tokenRequests();
    const revokedToken = await read();
    const refreshes = tokenRequests() - tokensBefore;
    const afterRefresh = await read();
    const stillActive = await held(connectionId);
    // Its grant removed at Linear: the refresh is refused, and it waits.
    linear.revokeGrants();
    const grantGone = await read();

    expect({
      revokedToken,
      refreshes,
      afterRefresh,
      stillActive,
      grantGone,
      marked: await held(connectionId),
    }).toStrictEqual({
      revokedToken: "connect.server_unavailable",
      refreshes: 1,
      afterRefresh: "ok",
      stillActive: { status: "active", tokens: 1 },
      grantGone: "connect.connection_inactive",
      // As any grant gone: its tokens are no use, and go.
      marked: { status: "needs_reauth", tokens: 0 },
    });
  });

  it("keeps a credential given while its server's refusal of the one before was on its way", async () => {
    // Every write in the same millisecond, as a key given in place may be.
    vi.useFakeTimers({ toFake: ["Date"] });
    const origin = "https://mcp.rotated.example";
    const keys = new Set(["first-key"]);
    const url = keyServer(origin, keys);
    const serve = servers.get(origin);
    if (serve === undefined) {
      throw new Error("Expected the key server");
    }
    const bob = someone();
    const { id: provider } = await exports.default.addConnector(
      generatedConnector(admin(), {
        name: "Rotated notes",
        url,
        auth: { kind: "header", header: "X-Api-Key" },
      })
    );
    const connectWith = async (key: string) =>
      await exports.default.connectWithKey({
        person: bob,
        provider,
        scope: "personal",
        key,
      });
    const { connectionId: keyed } = await connectWith("first-key");
    const readKeyed = async () =>
      await outcome(
        callAs(chatAgent(bob), {
          connectionId: keyed,
          action: "list_notes",
          input: {},
        })
      );
    await readKeyed();
    // The vendor rotates the key, and refuses a call with the old one.
    // As connect asks it whether the old key is refused, Bob gives the
    // new one.
    keys.clear();
    keys.add("second-key");
    servers.set(origin, async (request) => {
      if (request.headers.get("x-api-key") === "first-key") {
        const { method } = await rpcOf(request);
        if (method === "tools/list") {
          await connectWith("second-key");
        }
      }
      return await serve(request);
    });
    const keyInFlight = await readKeyed();
    servers.set(origin, serve);

    // A token refused on its way back after its connection lost its grant
    // and was connected again meanwhile: nothing is refreshed or marked.
    const connector = await addLinear();
    const anna = someone();
    const tokened = await connectLinear(connector, anna);
    const readTokened = async () =>
      await outcome(
        callAs(chatAgent(anna), {
          connectionId: tokened,
          action: "list_issues",
          input: {},
        })
      );
    await readTokened();
    let tokensAtReconnect = 0;
    onNext("tools/call", async () => {
      await env.DB.batch([
        env.DB.prepare(
          "UPDATE connections SET status = 'needs_reauth' WHERE id = ?"
        ).bind(tokened),
        env.DB.prepare(
          "DELETE FROM connection_tokens WHERE connection_id = ?"
        ).bind(tokened),
      ]);
      await connectLinear(connector, anna);
      tokensAtReconnect = tokenRequests();
      return new Response(null, { status: 401 });
    });
    const tokenInFlight = await readTokened();
    const refreshes = tokenRequests() - tokensAtReconnect;
    const recorded = await events();

    expect({
      keyInFlight,
      keyed: await held(keyed),
      keyedAfter: await readKeyed(),
      tokenInFlight,
      refreshes,
      tokened: await held(tokened),
      tokenedAfter: await readTokened(),
      marked: recorded.filter(
        ({ action, target }) =>
          action === "connection.needs_reauth" &&
          (target?.id === keyed || target?.id === tokened)
      ),
    }).toStrictEqual({
      // The server's refusal of the old credential, answered as ever.
      keyInFlight: "connect.server_unavailable",
      keyed: { status: "active", tokens: 1 },
      keyedAfter: "ok",
      tokenInFlight: "connect.server_unavailable",
      refreshes: 0,
      tokened: { status: "active", tokens: 1 },
      tokenedAfter: "ok",
      marked: [],
    });
  });
});
