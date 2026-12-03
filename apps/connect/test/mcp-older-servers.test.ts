import type { ConnectionPerson } from "@grasp-os/shared/connect";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { callAs, outcome, someone } from "./connect.ts";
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
// 2026-07-28, and speaks the handshake only where the answer says, as the
// specification defines it, that the server speaks only older ones. The
// server is the official SDK's older server, which answers a 2026-07-28
// request with a 400 of its own. The ways it can fail: a server forcing
// the handshake to be handled more loosely (each check of a connection's
// requests holds on it: its URL alone, its credential there alone, no
// redirect, the cap, one run of a call); an answer that isn't a version
// refusal taken for one; the handshake sticking once the server speaks
// 2026-07-28.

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

/** A request's or a notification's method. */
const methodSchema = z.object({ method: z.string() });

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
  /** Every tool it ran, in order. */
  ran: { tool: string }[];
  /** Answers a request in the older server's place, unless it gives undefined. */
  first:
    | ((
        request: Request,
        asked: Asked
      ) => Response | undefined | Promise<Response | undefined>)
    | undefined;
  /** How a server that speaks 2026-07-28 answers `request`. */
  speaks: (request: Request) => Promise<Response>;
}

/**
 * Stands the server up behind its key: as the SDK's older server, or, for
 * a request `first` answers, as it says (`speaks` answers as a server
 * that speaks 2026-07-28). Returns what it was asked and what it ran.
 */
const olderServer = (): OlderServer => {
  const older = mcpServerWith(tools);
  const url = keyServer(origin, key);
  const speaks = servers.get(origin);
  const server: OlderServer = {
    url,
    asked: [],
    ran: older.state.ran,
    first: undefined,
    speaks: async (request) =>
      (await speaks?.(request)) ?? new Response(null, { status: 404 }),
  };
  servers.set(origin, async (request) => {
    const asked = {
      method: methodSchema.parse(await request.clone().json()).method,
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

/** Adds the server at `url` as a connector and connects `person` with its key. */
const connected = async (
  url: string,
  person: ConnectionPerson
): Promise<string> => {
  const { id: provider } = await exports.default.addConnector(
    generatedConnector(admin(), {
      name: "Older notes",
      url,
      auth: { kind: "header", header: "X-Api-Key" },
    })
  );
  const { connectionId } = await exports.default.connectWithKey({
    person,
    provider,
    scope: "personal",
    key,
  });
  return connectionId;
};

/** Makes the tool list kept for `connectionId` stale: a call reads it anew. */
const stale = async (connectionId: string): Promise<void> => {
  await env.DB.prepare(
    "UPDATE connections SET tool_list_fresh_until = NULL WHERE id = ?"
  )
    .bind(connectionId)
    .run();
};

const handshakes = (asked: readonly Asked[]): number =>
  asked.filter(({ method }) => method === "initialize").length;

/** A JSON-RPC error answer to request 1, with `status`. */
const refusal = (code: number, data?: unknown, status = 400): Response =>
  Response.json(
    { jsonrpc: "2.0", id: 1, error: { code, message: "Refused", data } },
    { status }
  );

describe("a connector whose server speaks only older revisions", () => {
  it("is added, listed and called through the handshake, its tools classed by the rules, each call run once, every request to its URL alone with its key", async () => {
    const server = olderServer();
    const anna = someone();
    const connectionId = await connected(server.url, anna);
    const agent = chatAgent(anna);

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
      read: read.output,
      held: write.pending !== undefined,
      wrote: confirmed.output,
      ran: server.ran.map(({ tool }) => tool),
      classes,
      handshake: handshakes(server.asked) > 0,
      // Each 2026-07-28 request is answered by the older server's 400.
      tried: server.asked.some(({ modern }) => modern),
      onlyItsUrl: out.every(({ url }) => url === server.url),
      keyedEach: out.every(({ headers }) => headers["x-api-key"] === key),
      elsewhere: sent.filter(({ url }) => new URL(url).origin !== origin),
    }).toStrictEqual({
      read: JSON.stringify({ notes: [] }),
      held: true,
      wrote: JSON.stringify({ created: "Agenda" }),
      ran: ["list_notes", "create_note"],
      classes: { list_notes: "read-own", create_note: "change-own" },
      handshake: true,
      tried: true,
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
      onlyNewer: () =>
        refusal(-32_022, {
          supported: ["2027-01-01"],
          requested: "2026-07-28",
        }),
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
    const connectionId = await connected(server.url, anna);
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
    const connectionId = await connected(server.url, anna);

    const read = await callAs(chatAgent(anna), {
      connectionId,
      action: "list_notes",
      input: {},
    });

    expect({
      read: read.output,
      handshake: handshakes(server.asked) > 0,
    }).toStrictEqual({ read: JSON.stringify({ notes: [] }), handshake: true });
  });

  it("asks in 2026-07-28 first on each call, so speaks it again once its server does", async () => {
    const server = olderServer();
    let speaksIt = false;
    server.first = async (request, { modern }) =>
      modern && speaksIt ? await server.speaks(request) : undefined;
    const anna = someone();
    const connectionId = await connected(server.url, anna);
    const read = async () =>
      await callAs(chatAgent(anna), {
        connectionId,
        action: "list_notes",
        input: {},
      });
    await stale(connectionId);
    server.asked.length = 0;
    const before = await read();
    // Its list and its call each through a handshake of their own.
    const handshakesBefore = handshakes(server.asked);
    speaksIt = true;
    await stale(connectionId);
    server.asked.length = 0;
    const after = await read();

    expect({
      before: before.output,
      handshakesBefore,
      after: after.output,
      handshakesAfter: handshakes(server.asked),
    }).toStrictEqual({
      before: JSON.stringify({ notes: [] }),
      handshakesBefore: 2,
      after: JSON.stringify("[]"),
      handshakesAfter: 0,
    });
  });

  it("follows no redirect and reads no answer over the cap in the handshake", async () => {
    const server = olderServer();
    const anna = someone();
    const connectionId = await connected(server.url, anna);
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
