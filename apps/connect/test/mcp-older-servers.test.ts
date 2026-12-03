import type { ConnectionPerson } from "@grasp-os/shared/connect";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { callAs, callAsIs, outcome, someone } from "./connect.ts";
import {
  admin,
  chatAgent,
  confirmHeld,
  generatedConnector,
  keyServer,
  mcpInternet,
  sent,
  servers,
} from "./mcp-connectors-harness.ts";
import { mcpServerWith } from "./mcp-server.ts";
import type { FakeTool } from "./mcp-server.ts";

// A connector whose server speaks only revisions of MCP older than
// 2026-07-28, which begin with a handshake (mcp.ts): connect asks in
// 2026-07-28 reading its tool list, speaks the handshake only where the
// answer says, as the specification defines it, that the server speaks
// only older ones, and keeps the version the list was read in with it. A
// call speaks that version alone. The server is the official SDK's older
// server, which answers a 2026-07-28 request with a 400 of its own. The
// ways it can fail: a server forcing the handshake to be handled more
// loosely (each check of a connection's requests holds on it: its URL
// alone, its credential there alone, no redirect, the cap, one run of a
// call); an answer that isn't a version refusal taken for one; a call
// tried again in another version than its tool was read and checked in,
// which could run it twice or otherwise than checked; a server that
// changes version between list and call sending a call nobody can tell
// the outcome of while saying nothing was done, or the other way round.

mcpInternet();

const origin = "https://mcp.older.example";
const key = "older-key";

const tools: FakeTool[] = [
  {
    name: "list_notes",
    readOnly: true,
    run: () => ({ output: { notes: [] } }),
  },
  {
    name: "create_note",
    inputs: ["title"],
    run: ({ title }) => ({ output: { created: title } }),
  },
];

/** The tools as the server lists them once it speaks 2026-07-28. */
const listedInNewest = [
  {
    name: "list_notes",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: "create_note",
    inputSchema: { type: "object", properties: { title: { type: "string" } } },
  },
];

/** A request or a notification: its method, and a request's ID and tool. */
const messageSchema = z.object({
  id: z.number().optional(),
  method: z.string(),
  params: z
    .object({
      name: z.string().optional(),
      arguments: z.record(z.string(), z.unknown()).optional(),
    })
    .optional(),
});

/** A request the server was sent: its JSON-RPC method, and whether it was 2026-07-28's. */
interface Asked {
  method: string;
  modern: boolean;
}

/** The server, and what a test reads of it and changes. */
interface OlderServer {
  url: string;
  /** Every request it was sent, in order. */
  asked: Asked[];
  /** Every tool it ran, in order, in either version. */
  ran: { tool: string }[];
  /** Answers a request in the older server's place, unless it gives undefined. */
  first:
    | ((
        request: Request,
        asked: Asked
      ) => Response | undefined | Promise<Response | undefined>)
    | undefined;
  /** How the server answers `request` once it speaks 2026-07-28. */
  speaks: (request: Request) => Promise<Response>;
}

/**
 * Stands the server up behind its key: as the SDK's older server, or, for
 * a request `first` answers, as it says (`speaks` answers as the server
 * does once it speaks 2026-07-28). Returns what it was asked and what it
 * ran.
 */
const olderServer = (): OlderServer => {
  const older = mcpServerWith(tools);
  const url = keyServer(origin, key);
  const server: OlderServer = {
    url,
    asked: [],
    ran: older.state.ran,
    first: undefined,
    speaks: async (request) => {
      const { id, method, params } = messageSchema.parse(
        await request.clone().json()
      );
      if (method === "tools/list") {
        return Response.json({
          jsonrpc: "2.0",
          id,
          result: {
            resultType: "complete",
            ttlMs: 300_000,
            tools: listedInNewest,
          },
        });
      }
      const tool = tools.find(({ name }) => name === params?.name);
      const ran = await tool?.run(params?.arguments ?? {});
      server.ran.push({ tool: params?.name ?? "" });
      return Response.json({
        jsonrpc: "2.0",
        id,
        result: {
          resultType: "complete",
          content: [{ type: "text", text: JSON.stringify(ran?.output) }],
          structuredContent: ran?.output,
        },
      });
    },
  };
  servers.set(origin, async (request) => {
    const asked = {
      method: messageSchema.parse(await request.clone().json()).method,
      modern: request.headers.get("mcp-protocol-version") === "2026-07-28",
    };
    server.asked.push(asked);
    if (request.headers.get("x-api-key") !== key) {
      return new Response(null, { status: 401 });
    }
    return (
      (await server.first?.(request, asked)) ?? (await older.answer(request))
    );
  });
  return server;
};

/**
 * Adds the server at `url` as a connector and connects each of `people`
 * with its key: their connections, in order.
 */
const connected = async (
  url: string,
  ...people: ConnectionPerson[]
): Promise<string[]> => {
  const { id: provider } = await exports.default.addConnector(
    generatedConnector(admin(), {
      name: "Older notes",
      url,
      auth: { kind: "header", header: "X-Api-Key" },
    })
  );
  const ids: string[] = [];
  for (const person of people) {
    // oxlint-disable-next-line no-await-in-loop -- one person at a time
    const { connectionId } = await exports.default.connectWithKey({
      person,
      provider,
      scope: "personal",
      key,
    });
    ids.push(connectionId);
  }
  return ids;
};

/** Makes the tool list kept for `connectionId` stale: a call reads it anew. */
const stale = async (connectionId: string): Promise<void> => {
  await env.DB.prepare(
    "UPDATE connections SET tool_list_fresh_until = NULL WHERE id = ?"
  )
    .bind(connectionId)
    .run();
};

/** The version `connectionId`'s list was read in, and whether it is fresh. */
const keptList = async (
  connectionId: string
): Promise<{ speaks: string | null; fresh: boolean }> => {
  const row = await env.DB.prepare(
    "SELECT tool_list_protocol_version AS speaks, tool_list_fresh_until AS until FROM connections WHERE id = ?"
  )
    .bind(connectionId)
    .first<{ speaks: string | null; until: number | null }>();
  return {
    speaks: row?.speaks ?? null,
    fresh: (row?.until ?? 0) > Date.now(),
  };
};

const handshakes = (asked: readonly Asked[]): number =>
  asked.filter(({ method }) => method === "initialize").length;

const toolCalls = (asked: readonly Asked[]): number =>
  asked.filter(({ method }) => method === "tools/call").length;

/** A JSON-RPC error answer to request 1, with `status`. */
const refusal = (code: number, data?: unknown, status = 400): Response =>
  Response.json(
    { jsonrpc: "2.0", id: 1, error: { code, message: "Refused", data } },
    { status }
  );

describe("a connector whose server speaks only older revisions", () => {
  it("is added and listed through the handshake, keeping the version it was read in, and called in that version alone, each call run once, every request to its URL alone with its key", async () => {
    const server = olderServer();
    const anna = someone();
    const [connectionId = ""] = await connected(server.url, anna);
    const agent = chatAgent(anna);
    const kept = await keptList(connectionId);
    // Each 2026-07-28 request is answered by the older server's 400.
    const listTried = server.asked.some(({ modern }) => modern);
    server.asked.length = 0;

    const read = await callAs(agent, {
      connectionId,
      action: "list_notes",
      input: {},
    });
    const write = await callAs(agent, {
      connectionId,
      action: "create_note",
      input: { title: "Agenda" },
    });
    const confirmed = await confirmHeld(anna, agent, {
      connectionId,
      action: "create_note",
    });
    const classes = await exports.default.connectorToolClasses(connectionId);
    const out = sent.filter(({ url }) => new URL(url).origin === origin);

    expect({
      kept,
      listTried,
      read: read.output,
      held: write.pending !== undefined,
      wrote: confirmed.output,
      ran: server.ran.map(({ tool }) => tool),
      classes,
      callsHandshake: handshakes(server.asked),
      callsTried: server.asked.some(({ modern }) => modern),
      onlyItsUrl: out.every(({ url }) => url === server.url),
      keyedEach: out.every(({ headers }) => headers["x-api-key"] === key),
      elsewhere: sent.filter(({ url }) => new URL(url).origin !== origin),
    }).toStrictEqual({
      kept: { speaks: "2025-11-25", fresh: true },
      listTried: true,
      read: JSON.stringify({ notes: [] }),
      held: true,
      wrote: JSON.stringify({ created: "Agenda" }),
      ran: ["list_notes", "create_note"],
      classes: { list_notes: "read-own", create_note: "change-own" },
      callsHandshake: 2,
      callsTried: false,
      onlyItsUrl: true,
      keyedEach: true,
      elsewhere: [],
    });
  });

  it("speaks no older revision for an answer that isn't a version refusal", async () => {
    const answers: Record<string, () => Response> = {
      serverError: () => new Response("Internal error", { status: 500 }),
      notFound: () => new Response("Not Found", { status: 404 }),
      headerMismatch: () => refusal(-32_020),
      missingCapability: () =>
        refusal(-32_021, { requiredCapabilities: { sampling: {} } }),
      newestSupported: () =>
        refusal(-32_022, {
          supported: ["2026-07-28", "2025-06-18"],
          requested: "2026-07-28",
        }),
      inBand: () => refusal(-32_000, undefined, 200),
    };
    const server = olderServer();
    let answer: (() => Response) | undefined;
    server.first = async (request, { modern }) =>
      modern ? (answer?.() ?? (await server.speaks(request))) : undefined;
    const anna = someone();
    const [connectionId = ""] = await connected(server.url, anna);
    const outcomes: Record<string, string> = {};
    for (const [name, refuse] of Object.entries(answers)) {
      answer = refuse;
      server.asked.length = 0;
      // oxlint-disable-next-line no-await-in-loop -- one answer at a time
      await stale(connectionId);
      // oxlint-disable-next-line no-await-in-loop -- one answer at a time
      const ended = await outcome(
        callAs(chatAgent(anna), {
          connectionId,
          action: "list_notes",
          input: {},
        })
      );
      outcomes[name] = `${ended}, ${handshakes(server.asked)} handshakes`;
    }

    expect(outcomes).toStrictEqual(
      Object.fromEntries(
        Object.keys(answers).map((name) => [
          name,
          "connect.server_unavailable, 0 handshakes",
        ])
      )
    );
  });

  it("speaks it for an unsupported-version refusal naming only older versions", async () => {
    const server = olderServer();
    server.first = (_request, { modern }) =>
      modern
        ? refusal(-32_022, {
            supported: ["2025-11-25", "2025-06-18"],
            requested: "2026-07-28",
          })
        : undefined;
    const anna = someone();
    const [connectionId = ""] = await connected(server.url, anna);

    const read = await callAs(chatAgent(anna), {
      connectionId,
      action: "list_notes",
      input: {},
    });

    expect({
      read: read.output,
      handshake: handshakes(server.asked) > 0,
      kept: await keptList(connectionId),
    }).toStrictEqual({
      read: JSON.stringify({ notes: [] }),
      handshake: true,
      kept: { speaks: "2025-11-25", fresh: true },
    });
  });

  it("is refused plainly, sending nothing more, where its server speaks no version Grasp does", async () => {
    const server = olderServer();
    const anna = someone();
    const [connectionId = ""] = await connected(server.url, anna);
    const read = async () => {
      await stale(connectionId);
      server.asked.length = 0;
      const ended = await outcome(
        callAs(chatAgent(anna), {
          connectionId,
          action: "list_notes",
          input: {},
        })
      );
      return `${ended}, ${handshakes(server.asked)} handshakes, ${toolCalls(server.asked)} calls`;
    };
    server.first = (_request, { modern }) =>
      modern
        ? refusal(-32_022, {
            supported: ["2027-01-01"],
            requested: "2026-07-28",
          })
        : undefined;
    const onlyNewer = await read();
    server.first = (_request, { method, modern }) =>
      !modern && method === "initialize"
        ? Response.json({
            jsonrpc: "2.0",
            id: 1,
            result: {
              protocolVersion: "2024-11-05",
              capabilities: { tools: {} },
              serverInfo: { name: "Older notes", version: "1.0.0" },
            },
          })
        : undefined;
    const answeredOlder = await read();

    expect({ onlyNewer, answeredOlder }).toStrictEqual({
      onlyNewer: "connect.server_unsupported, 0 handshakes, 0 calls",
      answeredOlder: "connect.server_unsupported, 1 handshakes, 0 calls",
    });
  });

  it("refuses a call unsent once its server speaks only 2026-07-28, its key free, and the same call goes through once its list is read in that version", async () => {
    const server = olderServer();
    let speaksNewest = false;
    server.first = async (request, { modern }) => {
      if (speaksNewest && modern) {
        return await server.speaks(request);
      }
      return speaksNewest
        ? refusal(-32_022, {
            supported: ["2026-07-28"],
            requested: "2025-11-25",
          })
        : undefined;
    };
    const anna = someone();
    const [connectionId = ""] = await connected(server.url, anna);
    const agent = chatAgent(anna);
    const call = {
      connectionId,
      action: "create_note",
      input: { title: "Agenda" },
    };
    await callAs(agent, call);
    const [listed] = await exports.default.listPendingActions(anna, "grasp");
    // Between its list and its call, its server moves to 2026-07-28.
    speaksNewest = true;
    server.asked.length = 0;

    const confirmed = await outcome(confirmHeld(anna, agent, call, listed));
    const asked = [...server.asked];
    const keptAfter = await keptList(connectionId);
    // The agent makes the same call, under the same key: a key spent would
    // answer it as unknown rather than hold it.
    const again = await callAsIs(agent, {
      ...call,
      idempotencyKey: listed?.idempotencyKey,
    });
    const confirmedAgain = await confirmHeld(anna, agent, call);

    expect({
      confirmed,
      askedFirst: asked.map(({ method }) => method),
      keptAfter,
      again: again.pending === undefined ? "ran" : "held",
      wrote: confirmedAgain.output,
      ran: server.ran.map(({ tool }) => tool),
      kept: await keptList(connectionId),
    }).toStrictEqual({
      confirmed: "connect.server_changed",
      askedFirst: ["initialize"],
      keptAfter: { speaks: "2025-11-25", fresh: false },
      again: "held",
      wrote: JSON.stringify({ created: "Agenda" }),
      ran: ["create_note"],
      kept: { speaks: "2026-07-28", fresh: true },
    });
  });

  it("never tries a call again in an older version once its server speaks only those: a write's outcome is unknown, a read is refused, and its list is read again", async () => {
    const server = olderServer();
    let speaksNewest = true;
    server.first = async (request, { modern }) =>
      speaksNewest && modern ? await server.speaks(request) : undefined;
    const anna = someone();
    const ben = someone();
    const [annas = "", bens = ""] = await connected(server.url, anna, ben);
    const keptBefore = await keptList(annas);
    const write = {
      connectionId: annas,
      action: "create_note",
      input: { title: "Agenda" },
    };
    await callAs(chatAgent(anna), write);
    // Between their lists and their calls, its server moves back to an
    // older revision alone.
    speaksNewest = false;
    server.asked.length = 0;

    const confirmed = await outcome(confirmHeld(anna, chatAgent(anna), write));
    const read = await outcome(
      callAs(chatAgent(ben), {
        connectionId: bens,
        action: "list_notes",
        input: {},
      })
    );
    const asked = server.asked.map(({ method, modern }) =>
      modern ? method : `older ${method}`
    );
    const ran = server.ran.map(({ tool }) => tool);
    const [annasAfter, bensAfter] = await Promise.all([
      keptList(annas),
      keptList(bens),
    ]);
    const readAgain = await callAs(chatAgent(ben), {
      connectionId: bens,
      action: "list_notes",
      input: {},
    });

    expect({
      keptBefore,
      confirmed,
      read,
      asked,
      ran,
      annasAfter,
      bensAfter,
      readAgain: readAgain.output,
      bensNow: await keptList(bens),
    }).toStrictEqual({
      keptBefore: { speaks: "2026-07-28", fresh: true },
      confirmed: "connect.outcome_unknown",
      read: "connect.server_changed",
      asked: ["tools/call", "tools/call"],
      ran: [],
      annasAfter: { speaks: "2026-07-28", fresh: false },
      bensAfter: { speaks: "2026-07-28", fresh: false },
      readAgain: JSON.stringify({ notes: [] }),
      bensNow: { speaks: "2025-11-25", fresh: true },
    });
  });

  it("follows no redirect and reads no answer over the cap in the handshake", async () => {
    const server = olderServer();
    const anna = someone();
    const [connectionId = ""] = await connected(server.url, anna);
    const read = async () => {
      await stale(connectionId);
      return await outcome(
        callAs(chatAgent(anna), {
          connectionId,
          action: "list_notes",
          input: {},
        })
      );
    };
    server.first = (_request, { method, modern }) =>
      !modern && method === "initialize"
        ? new Response(null, {
            status: 307,
            headers: { location: "https://elsewhere.example/mcp" },
          })
        : undefined;
    const redirected = await read();
    server.first = (_request, { method, modern }) =>
      !modern && method === "tools/list"
        ? Response.json({
            jsonrpc: "2.0",
            id: 2,
            result: { tools: [], padding: "x".repeat(1024 * 1024) },
          })
        : undefined;
    const tooLarge = await read();

    expect({
      redirected,
      tooLarge,
      elsewhere: sent.filter(({ url }) => new URL(url).origin !== origin),
    }).toStrictEqual({
      redirected: "connect.server_unavailable",
      tooLarge: "connect.server_unavailable",
      elsewhere: [],
    });
  });
});
