import type { Json } from "@grasp-os/shared/json";
import { env, exports } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { connectors, connectorVersions } from "../src/db/schema.ts";
import { vaultFor } from "../src/vault.ts";
import {
  auditEvents,
  callAs,
  callAsIs,
  choose,
  classesNow,
  outcome,
  someone,
  staleToolList,
} from "./connect.ts";
import { sampleChatOrigin } from "./fixtures/sample-mcp-client-connector.ts";
import { sampleNotesOrigin } from "./fixtures/sample-mcp-grasp-connector.ts";
import { sampleTrackerOrigin } from "./fixtures/sample-mcp-key-connector.ts";
import { sampleReferenceOrigin } from "./fixtures/sample-mcp-open-connector.ts";
import {
  admin,
  builtConnector,
  chatAgent,
  confirmHeld,
  connectLinear,
  dns,
  generatedConnector,
  keyServer,
  linearItself,
  mcpInternet,
  rpcOf,
  sent,
  servers,
  startLinear,
  urlConnectorId,
} from "./mcp-connectors-harness.ts";
import { mcpServerWith } from "./mcp-server.ts";

// A built-in whose vendor's MCP server takes no sign-in (`registration:
// "none"`), at the server of the tests' own one, `sample-reference`. The
// ways it can fail (src/mcp-discovery.ts has the threat model): a server
// that does have a sign-in connected without one, at once or after its
// vendor put one in front of it; an app that asks for a sign-in connected
// with nothing typed; a credential sent to a server that takes none; a tool
// run that no admin allowed, or a call nobody can read of in the audit log;
// a person, not the company, behind its connection.

mcpInternet();
const audit = auditEvents();

const provider = "sample-reference";

const server = `${sampleReferenceOrigin}/mcp`;
const noInput = { type: "object", properties: {} };

type Serve = (request: Request) => Response | Promise<Response>;

/** Answers as a server of public pages does: a search that reads, and feedback that writes. */
const serves: Serve = async (request) => {
  if (new URL(request.url).pathname !== "/mcp") {
    return new Response(null, { status: 404 });
  }
  const { id, method } = await rpcOf(request);
  const result: Json =
    method === "tools/list"
      ? {
          resultType: "complete",
          ttlMs: 300_000,
          tools: [
            {
              name: "search_pages",
              inputSchema: noInput,
              annotations: { readOnlyHint: true },
            },
            { name: "send_feedback", inputSchema: noInput },
          ],
        }
      : {
          resultType: "complete",
          content: [{ type: "text", text: "Found it" }],
        };
  return Response.json({ jsonrpc: "2.0", id, result });
};

/** Answers as `serves` does, beside `metadata` where a server says how people sign in. */
const servesBeside =
  (metadata: Json): Serve =>
  async (request) =>
    request.url.includes("/.well-known/oauth-protected-resource")
      ? Response.json(metadata)
      : await serves(request);

/** A connector's source or code, its server said to take no sign-in. */
const saidOpen = (text: string): string => text.replaceAll('"dcr"', '"none"');

const asksForSignIn: Serve = () => new Response(null, { status: 401 });

const standUp = (serve: Serve = serves): void => {
  dns.set(new URL(sampleReferenceOrigin).hostname, ["34.120.10.4"]);
  servers.set(sampleReferenceOrigin, serve);
};

/** What the dialog sends for a server that takes no sign-in: nothing typed. */
const connect = async (
  person = admin(),
  changes: {
    provider?: string;
    scope?: "personal" | "shared";
    key?: string;
    fields?: Record<string, string>;
  } = {}
): Promise<string> => {
  const { connectionId } = await exports.default.connectWithKey({
    classes: classesNow.classes,
    person,
    provider,
    scope: "shared",
    ...(changes.key === undefined && { fields: {} }),
    ...changes,
  });
  return connectionId;
};

/** Seals `stored` for connection `id`, in place of what it holds. */
const holds = async (
  id: string,
  stored: Record<string, unknown>
): Promise<void> => {
  const vault = await vaultFor(env);
  if (vault === undefined) {
    throw new Error("Connect's tests run with a token key");
  }
  const { meta } = await env.DB.prepare(
    "UPDATE connection_tokens SET sealed = ? WHERE connection_id = ?"
  )
    .bind(await vault.seal(JSON.stringify(stored), `token:${id}`), id)
    .run();
  if (meta.changes !== 1) {
    throw new Error("The connection holds nothing");
  }
};

/** How many connections to `id` work. */
const connectionsOf = async (id: string): Promise<number> =>
  (await env.DB.prepare(
    "SELECT count(*) AS count FROM connections WHERE status = 'active' AND provider = ?"
  )
    .bind(id)
    .first<number>("count")) ?? 0;

/** The requests that went to the server, each by its method and the names of its headers. */
const asked = () =>
  sent
    .filter(({ url }) => url === server)
    .map(({ headers, body }) => ({
      method: z.object({ method: z.string() }).parse(JSON.parse(body)).method,
      credentials: Object.keys(headers).filter((name) =>
        /auth|cookie|key|token/u.test(name)
      ),
    }));

describe("a built-in whose server takes no sign-in", () => {
  // Every connection to it is of one account, so each test starts with the
  // earlier one's disconnected, and nothing chosen for its tools.
  beforeEach(async () => {
    const those = `SELECT id FROM connections WHERE provider = '${provider}'`;
    await env.DB.batch([
      env.DB.prepare(
        `DELETE FROM connection_tool_choices WHERE connection_id IN (${those})`
      ),
      env.DB.prepare(
        `DELETE FROM connection_tokens WHERE connection_id IN (${those})`
      ),
      env.DB.prepare(
        `UPDATE connections SET status = 'disconnected' WHERE id IN (${those})`
      ),
    ]);
  });

  it("is connected by an admin for everyone with nothing typed, and lists its tools by the rules", async () => {
    standUp();
    const { entries } = await exports.default.catalog();
    expect(entries.find(({ id }) => id === provider)).toMatchObject({
      auth: "none",
      sharedOnly: true,
    });
    const anna = admin();
    const connectionId = await connect(anna);
    const listed = await exports.default.listConnections(someone());
    expect(listed.find(({ id }) => id === connectionId)).toMatchObject({
      provider,
      scope: "shared",
      status: "active",
      host: new URL(server).hostname,
    });
    await expect(
      exports.default.connectorToolClasses(connectionId)
    ).resolves.toStrictEqual({
      search_pages: "read-company",
      send_feedback: "reach-others",
    });
    // Connected again, it is the same connection: there is one account.
    await expect(connect(anna)).resolves.toBe(connectionId);
  });

  it("runs an allowed tool for an agent with no credential in the request, and audits the call", async () => {
    standUp();
    const ben = someone();
    const connectionId = await connect();
    sent.length = 0;
    const result = await callAs(chatAgent(ben), {
      connectionId,
      action: "search_pages",
      input: {},
    });
    expect(JSON.stringify(result)).toContain("Found it");
    expect(asked().at(-1)).toStrictEqual({
      method: "tools/call",
      credentials: [],
    });
    expect(asked().flatMap(({ credentials }) => credentials)).toStrictEqual([]);
    const events = await audit.events();
    expect(events.at(-1)).toMatchObject({
      actor: { onBehalfOf: ben.userId },
    });
  });

  it("runs no tool an admin hasn't allowed, or has blocked, and holds a write for a person's yes", async () => {
    standUp();
    const ben = someone();
    const agent = chatAgent(ben);
    const connectionId = await connect();
    const search = { connectionId, action: "search_pages", input: {} };
    const feedback = { connectionId, action: "send_feedback", input: {} };
    sent.length = 0;
    const unchosen = await outcome(callAsIs(agent, search));
    await choose(connectionId, "search_pages", "never");
    const blocked = await outcome(callAsIs(agent, search));
    await callAs(agent, feedback);
    const before = asked().filter(({ method }) => method === "tools/call");
    await confirmHeld(ben, agent, feedback);
    expect({
      unchosen,
      blocked,
      before,
      after: asked().filter(({ method }) => method === "tools/call"),
    }).toStrictEqual({
      unchosen: "connect.tool_off",
      blocked: "connect.tool_off",
      before: [],
      after: [{ method: "tools/call", credentials: [] }],
    });
  });

  it.each([
    ["answers 401", asksForSignIn, "connect.sign_in_needed"],
    [
      "lists its tools to anyone and names a sign-in in its metadata",
      servesBeside({
        resource: server,
        authorization_servers: ["https://login.sample-reference.test"],
      }),
      "connect.sign_in_needed",
    ],
    [
      "names a sign-in connect can't use",
      servesBeside({
        resource: "https://another.test/mcp",
        authorization_servers: ["https://login.sample-reference.test"],
      }),
      "connect.sign_in_needed",
    ],
    [
      "redirects",
      () => Response.redirect("https://elsewhere.test/mcp", 307),
      "connection.provider_refused",
    ],
    [
      "is down",
      () => new Response(null, { status: 503 }),
      "connection.provider_refused",
    ],
  ])(
    "is refused, and no connection made, where its server %s",
    async (_what, serve, code) => {
      standUp(serve);
      const refused = await outcome(connect());
      expect({
        refused,
        made: await connectionsOf(provider),
        elsewhere: sent.filter(
          ({ url }) => new URL(url).origin !== sampleReferenceOrigin
        ),
      }).toStrictEqual({ refused: code, made: 0, elsewhere: [] });
    }
  );

  it("says so once its vendor puts a sign-in in front of it, on its list and on a call", async () => {
    standUp();
    const agent = chatAgent(someone());
    const connectionId = await connect();
    const search = { connectionId, action: "search_pages", input: {} };
    await callAs(agent, search);
    standUp(asksForSignIn);
    sent.length = 0;
    const called = await outcome(callAs(agent, search));
    const onCall = asked().map(({ method }) => method);
    await staleToolList(connectionId);
    sent.length = 0;
    const listed = await outcome(callAs(agent, search));
    const onList = asked().map(({ method }) => method);
    expect({ called, onCall, listed, onList }).toStrictEqual({
      called: "connect.sign_in_needed",
      onCall: ["tools/call"],
      listed: "connect.sign_in_needed",
      onList: ["tools/list"],
    });
  });

  it("refuses a write unsent, its key free, when its older server's handshake asks for a sign-in", async () => {
    // It speaks only revisions of MCP that begin with a handshake.
    const older = mcpServerWith([
      {
        name: "send_feedback",
        run: () => ({ output: { received: true } }),
      },
    ]);
    let signInAsked = false;
    standUp(async (request) => {
      if (new URL(request.url).pathname !== "/mcp") {
        return new Response(null, { status: 404 });
      }
      return signInAsked
        ? new Response(null, { status: 401 })
        : await older.answer(request);
    });
    const ben = someone();
    const agent = chatAgent(ben);
    const connectionId = await connect();
    const call = {
      connectionId,
      // A key of the agent's own, freed for the same call again.
      idempotencyKey: crypto.randomUUID(),
      action: "send_feedback",
      input: {},
    };
    await callAs(agent, call);
    const [listed] = await exports.default.listPendingActions(ben, "grasp");
    signInAsked = true;
    sent.length = 0;
    const confirmed = await outcome(confirmHeld(ben, agent, call, listed));
    const onConfirm = asked().map(({ method }) => method);
    signInAsked = false;
    const again = await callAsIs(agent, {
      ...call,
      idempotencyKey: listed?.idempotencyKey,
    });
    const wrote = await confirmHeld(ben, agent, call);
    expect({
      confirmed,
      onConfirm,
      again: again.pending === undefined ? "ran" : "held",
      wrote: wrote.output,
      ran: older.state.ran.map(({ tool }) => tool),
    }).toStrictEqual({
      confirmed: "connect.sign_in_needed",
      onConfirm: ["initialize"],
      again: "held",
      wrote: JSON.stringify({ received: true }),
      ran: ["send_feedback"],
    });
  });

  it("leaves a write of unknown outcome when the call itself is answered 401", async () => {
    standUp();
    const ben = someone();
    const agent = chatAgent(ben);
    const connectionId = await connect();
    const call = { connectionId, action: "send_feedback", input: {} };
    await callAs(agent, call);
    standUp(asksForSignIn);
    sent.length = 0;
    const confirmed = await outcome(confirmHeld(ben, agent, call));
    expect({
      confirmed,
      onConfirm: asked().map(({ method }) => method),
    }).toStrictEqual({
      confirmed: "connect.outcome_unknown",
      onConfirm: ["tools/call"],
    });
  });

  it.each([
    ["a key", { apiKey: "kept-key" }],
    ["tokens", { accessToken: "kept-token", refreshToken: "kept-refresh" }],
    ["fields", { fields: { user: "anna" } }],
  ])("sends nothing on a connection that holds %s", async (_what, stored) => {
    standUp();
    const agent = chatAgent(someone());
    const connectionId = await connect();
    const search = { connectionId, action: "search_pages", input: {} };
    await callAs(agent, search);
    await holds(connectionId, stored);
    sent.length = 0;
    const called = await outcome(callAs(agent, search));
    expect({ called, sent }).toStrictEqual({
      called: "connect.connection_inactive",
      sent: [],
    });
  });

  it("is connected by an admin alone, never as a person's own, and takes nothing typed", async () => {
    standUp();
    const refused = {
      own: await outcome(connect(admin(), { scope: "personal" })),
      member: await outcome(connect(someone())),
      key: await outcome(connect(admin(), { key: "a-key" })),
      fields: await outcome(connect(admin(), { fields: { user: "anna" } })),
      signIn: await outcome(startLinear(provider, admin(), "shared")),
    };
    expect({
      ...refused,
      made: await connectionsOf(provider),
    }).toStrictEqual({
      own: "connection.invalid",
      member: "role.forbidden",
      key: "connection.invalid",
      fields: "connection.invalid",
      signIn: "connection.provider_unavailable",
      made: 0,
    });
  });
});

describe("a built-in whose server has a sign-in", () => {
  it.each([
    ["a key in a header", "sample-tracker", "connection.invalid"],
    [
      "the client of the company's own app",
      "sample-chat",
      "connection.provider_unavailable",
    ],
    ["Grasp's own app", "sample-notes", "connection.provider_unavailable"],
    [
      "a client its server registers",
      "linear",
      "connection.provider_unavailable",
    ],
  ])(
    "is never connected with nothing typed: %s",
    async (_what, connector, code) => {
      // Each of their servers would list its tools to anyone.
      keyServer(sampleTrackerOrigin, "tracker-key");
      for (const origin of [
        sampleTrackerOrigin,
        sampleChatOrigin,
        sampleNotesOrigin,
        linearItself.origin,
      ]) {
        dns.set(new URL(origin).hostname, ["34.120.10.5"]);
        servers.set(origin, serves);
      }
      const before = await connectionsOf(connector);
      const refused = await outcome(connect(admin(), { provider: connector }));
      expect({
        refused,
        made: (await connectionsOf(connector)) - before,
      }).toStrictEqual({
        refused: code,
        made: 0,
      });
    }
  );
});

describe("a built-in whose release names a sign-in its row has none of", () => {
  it("sends nothing on a connection made before, until it is connected again", async () => {
    const anna = someone();
    const connectionId = await connectLinear(
      "linear",
      anna,
      "personal",
      linearItself
    );
    const call = { connectionId, action: "list_issues", input: {} };
    await callAs(chatAgent(anna), call);
    // As a release that said the server takes none left it.
    await env.DB.prepare(
      "UPDATE connectors SET auth = 'none' WHERE id = 'linear'"
    ).run();
    sent.length = 0;
    const called = await outcome(callAs(chatAgent(anna), call));
    expect({ called, sent }).toStrictEqual({
      called: "connect.connection_inactive",
      sent: [],
    });
  });
});

describe("a connector made from a URL", () => {
  it("is never used or connected as one that takes no sign-in, whatever is kept of it", async () => {
    const anna = admin();
    const url = keyServer("https://mcp.kept-open.example", "kept-key");
    const { id } = await exports.default.addConnector(
      generatedConnector(anna, {
        name: "Kept open",
        url,
        auth: { kind: "header", header: "X-Api-Key" },
      })
    );
    const connectionId = await connect(anna, {
      provider: id,
      key: "kept-key",
    });
    const call = { connectionId, action: "list_notes", input: {} };
    const agent = chatAgent(anna);
    await callAs(agent, call);
    // What no write of connect's leaves: its version, row and connection
    // all say that its server takes none, and the server would answer.
    const db = drizzle(env.DB);
    const kept = await db
      .select({ version: connectorVersions })
      .from(connectors)
      .innerJoin(
        connectorVersions,
        eq(connectors.version, connectorVersions.id)
      )
      .where(eq(connectors.id, id))
      .get();
    if (kept === undefined) {
      throw new Error("The connector has no version");
    }
    const version = crypto.randomUUID();
    await db.insert(connectorVersions).values({
      ...kept.version,
      id: version,
      manifest: {
        ...z.record(z.string(), z.unknown()).parse(kept.version.manifest),
        mcp: { url, registration: "none" },
      },
    });
    await db
      .update(connectors)
      .set({ version, auth: "none", header: null })
      .where(eq(connectors.id, id));
    await holds(connectionId, { fields: {} });
    servers.set(new URL(url).origin, serves);
    sent.length = 0;
    const called = await outcome(callAs(agent, call));
    const connected = await outcome(connect(anna, { provider: id }));
    expect({ called, connected, sent }).toStrictEqual({
      called: "connect.connection_inactive",
      connected: "connection.provider_unavailable",
      sent: [],
    });
  });

  it("can't say its server takes no sign-in", async () => {
    standUp();
    const person = admin();
    const id = urlConnectorId();
    const built = builtConnector(person, {
      name: id,
      title: "Open",
      mcp: { url: server, registration: "dcr" },
    });
    await expect(
      outcome(
        exports.default.addConnector({
          ...built,
          source: saidOpen(built.source),
          code: saidOpen(built.code),
        })
      )
    ).resolves.toBe("connection.invalid");
  });
});
