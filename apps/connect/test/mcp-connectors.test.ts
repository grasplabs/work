import { env, exports } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  auditEvents,
  callAs,
  classesNow,
  outcome,
  someone,
} from "./connect.ts";
import { madeBeforeRelease } from "./connector-before-release.ts";
import { sampleTrackerOrigin } from "./fixtures/sample-mcp-key-connector.ts";
import {
  addLinear,
  admin,
  chatAgent,
  confirmHeld,
  connectLinear,
  linear,
  linearItself,
  keyServer,
  refusalOf,
  startLinear,
  mcpInternet,
} from "./mcp-connectors-harness.ts";
import { retryable } from "./tool-calls.ts";

// A connector made from an MCP server's URL (GRA-1375), end to end in
// workerd against a faithful fake of Linear's server: an admin adds it by
// its URL, connect registers there, a person signs in, a read the rules
// allow runs, and a write is held until its person confirms it.

mcpInternet();
const { events } = auditEvents();

describe("a URL connector whose server now has a built-in", () => {
  it("finds the URL connector when a former built-in still has a sign-in at its server", async () => {
    await startLinear("linear", someone());
    await env.DB.prepare(
      "UPDATE connectors SET id = 'retired', url = ?1, server = ?1 WHERE id = 'linear'"
    )
      .bind(linear.url)
      .run();
    const connector = await addLinear();
    await expect(
      refusalOf(
        exports.default.checkServer({ person: admin(), url: linear.url })
      )
    ).resolves.toStrictEqual({
      code: "connection.connector_exists",
      details: { connector, name: "Linear" },
    });
  });

  it("lists the built-in and other servers, keeping the old account usable until disconnected", async () => {
    const anna = someone();
    const id = await connectLinear("linear", anna, "personal", linearItself);
    const old = await madeBeforeRelease(
      env.DB,
      "linear",
      id,
      linearItself.url,
      "dcr"
    );
    const other = await addLinear();
    const { entries } = await exports.default.catalog();
    expect(
      entries
        .filter(({ name }) => name === "Linear" || name === "Added by URL")
        .map(({ id: key, supersededBy }) => [key, supersededBy])
    ).toStrictEqual([
      ["linear", undefined],
      [old, "linear"],
      [other, undefined],
    ]);

    const refusal = {
      code: "connection.connector_exists",
      details: { connector: "linear", name: "Linear" },
    };
    expect({
      personal: await refusalOf(startLinear(old, someone())),
      shared: await refusalOf(startLinear(old, admin(), "shared")),
    }).toStrictEqual({ personal: refusal, shared: refusal });
    const recorded = await events();
    expect(
      recorded.filter(
        ({ action, detail }) =>
          action === "connection.connect" && detail?.provider === old
      )
    ).toMatchObject([
      {
        detail: { scope: "personal", outcome: "refused", reason: refusal.code },
      },
      { detail: { scope: "shared", outcome: "refused", reason: refusal.code } },
    ]);
    const current = await connectLinear(
      "linear",
      anna,
      "personal",
      linearItself
    );
    const read = await callAs(chatAgent(anna), {
      connectionId: id,
      action: "list_issues",
      input: {},
    });
    expect(read.output).toContain("ENG-1");
    await exports.default.disconnect({ person: anna, connectionId: id });
    const disconnected = await outcome(startLinear(old, anna));
    const listed = await exports.default.listConnections(anna);
    expect({
      disconnected,
      active: listed
        .filter(({ status }) => status === "active")
        .map(({ id: key }) => key),
    }).toStrictEqual({ disconnected: refusal.code, active: [current] });
  });

  it("renews only the original account and cannot recreate it after a disconnect during consent", async () => {
    const anna = someone();
    const id = await connectLinear("linear", anna, "personal", linearItself);
    const old = await madeBeforeRelease(
      env.DB,
      "linear",
      id,
      linearItself.url,
      "dcr"
    );
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE connections SET status = 'needs_reauth' WHERE id = ?"
      ).bind(id),
      env.DB.prepare(
        "DELETE FROM connection_tokens WHERE connection_id = ?"
      ).bind(id),
    ]);
    const pending = linearItself.consent(await startLinear(old, anna));
    await expect(
      connectLinear(old, anna, "personal", linearItself)
    ).resolves.toBe(id);
    await exports.default.disconnect({ person: anna, connectionId: id });
    await expect(
      refusalOf(
        exports.default.finishConnection({
          ...classesNow,
          person: anna,
          ...pending,
        })
      )
    ).resolves.toStrictEqual({
      code: "connection.connector_exists",
      details: { connector: "linear", name: "Linear" },
    });
  });

  it("matches trailing slashes and allows a key to be replaced only on the existing account", async () => {
    const url = keyServer(sampleTrackerOrigin, "tracker-key");
    const anna = someone();
    const connect = async (provider: string) =>
      await exports.default.connectWithKey({
        classes: classesNow.classes,
        person: anna,
        provider,
        scope: "personal",
        key: "tracker-key",
      });
    const { connectionId } = await connect("sample-tracker");
    const old = await madeBeforeRelease(
      env.DB,
      "sample-tracker",
      connectionId,
      `${url}/`,
      { header: "x-api-key" }
    );
    const { entries } = await exports.default.catalog();
    expect(
      entries
        .filter(({ id }) => id === old || id === "sample-tracker")
        .map(({ id, supersededBy }) => [id, supersededBy])
    ).toStrictEqual([
      ["sample-tracker", undefined],
      [old, "sample-tracker"],
    ]);
    await expect(connect(old)).resolves.toMatchObject({ connectionId });
    await exports.default.disconnect({ person: anna, connectionId });
    await expect(outcome(connect(old))).resolves.toBe(
      "connection.connector_exists"
    );
  });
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
    await read();
    linear.next = () =>
      new Response("Too many requests", {
        status: 429,
        headers: { "retry-after": "30" },
      });
    const limited = await read();
    const callsBefore = linear.calls.length;
    const paused = await read();
    // Its tool list, gone stale meanwhile, can't be read again until then.
    await env.DB.prepare(
      "UPDATE connections SET tool_list_fresh_until = 0 WHERE id = ?"
    )
      .bind(connectionId)
      .run();
    const contract = await retryable(
      exports.default.connectorContract({
        contract: `connector.${connector}@1`,
        connectionId,
      })
    );
    const sentWhilePaused = linear.calls.length - callsBefore;
    vi.setSystemTime(Date.now() + 30_000);
    expect({
      limited,
      paused,
      contract,
      sentWhilePaused,
      after: await read(),
    }).toStrictEqual({
      limited: { code: "connect.server_unavailable" },
      paused: { code: "connect.rate_limited", retryAfterSeconds: 30 },
      contract: { code: "connect.server_unavailable", retryAfterSeconds: 30 },
      sentWhilePaused: 0,
      after: { code: "ok" },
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
