import type { ConnectionPerson } from "@grasp-os/shared/connect";
import { exports } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { callTimeoutMs } from "../src/mcp.ts";
import { callAs, callAsIs, connectWith, outcome, someone } from "./connect.ts";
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
import { retryable } from "./tool-calls.ts";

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

/**
 * A request the server was sent: its JSON-RPC method, the version its
 * header names, and whether it was 2026-07-28's.
 */
interface Asked {
  method: string;
  version: string | null;
  modern: boolean;
}

/** A DELETE the server was sent, ending a session: what it carried. */
interface Ended {
  url: string;
  session: string | null;
  version: string | null;
  keyed: boolean;
}

/** The server, and what a test reads of it and changes. */
interface OlderServer {
  url: string;
  /** Every request it was sent, in order, but the DELETEs ending sessions. */
  asked: Asked[];
  /**
   * Whether each older `initialize` it answers gives a session of its own
   * (`Mcp-Session-Id`), as a server that keeps sessions does.
   */
  sessions: boolean;
  /** The sessions it gave, in order. */
  issued: string[];
  /** The DELETEs ending a session it was sent, in order. */
  ended: Ended[];
  /**
   * How it answers a DELETE ending a session: with a status (a body
   * connect lets go of), or by dropping the connection.
   */
  ending: { status: number; headers?: Record<string, string> } | "drop";
  /**
   * Settles once `count` DELETEs were done with: their answer let go of
   * by connect, or their connection dropped.
   */
  endedBy: (count: number) => Promise<void>;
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
  let done = 0;
  const waiting: { count: number; resolve: (settled: true) => void }[] = [];
  /** One more DELETE done with: settles whoever waited for as many. */
  const doneWith = (): void => {
    done += 1;
    for (const each of waiting.filter(({ count }) => count <= done)) {
      each.resolve(true);
    }
  };
  const server: OlderServer = {
    url,
    asked: [],
    sessions: false,
    issued: [],
    ended: [],
    ending: { status: 200 },
    endedBy: async (count) => {
      if (done >= count) {
        return;
      }
      const { promise, resolve } = Promise.withResolvers<true>();
      waiting.push({ count, resolve });
      await promise;
    },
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
    const version = request.headers.get("mcp-protocol-version");
    if (request.method === "DELETE") {
      server.ended.push({
        url: request.url,
        session: request.headers.get("mcp-session-id"),
        version,
        keyed: request.headers.get("x-api-key") === key,
      });
      if (server.ending === "drop") {
        doneWith();
        throw new TypeError("Network connection lost.");
      }
      return new Response(new ReadableStream({ cancel: doneWith }), {
        status: server.ending.status,
        headers: server.ending.headers,
      });
    }
    const asked = {
      method: messageSchema.parse(await request.clone().json()).method,
      version,
      modern: version === "2026-07-28",
    };
    server.asked.push(asked);
    if (request.headers.get("x-api-key") !== key) {
      return new Response(null, { status: 401 });
    }
    const answer =
      (await server.first?.(request, asked)) ?? (await older.answer(request));
    if (!server.sessions || asked.modern || asked.method !== "initialize") {
      return answer;
    }
    const session = `session-${server.issued.length + 1}`;
    server.issued.push(session);
    const headers = new Headers(answer.headers);
    headers.set("mcp-session-id", session);
    return new Response(answer.body, { status: answer.status, headers });
  });
  return server;
};

/**
 * Adds the server at `url` as a connector and connects each of `people`
 * with its key, to connections of `scope`: their connections, in order.
 */
const connected = async (
  url: string,
  people: readonly ConnectionPerson[],
  scope: "personal" | "shared" = "personal"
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
      scope,
      key,
    });
    ids.push(connectionId);
  }
  return ids;
};

/**
 * Sets connect's clock to a fixed morning: what `later` moves on past the
 * longest a kept tool list stays fresh, an hour, so the next call reads
 * the list again.
 */
const clock = (): { later: () => void } => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-06-01T08:00:00.000Z"));
  return {
    later: () => {
      vi.setSystemTime(Date.now() + 60 * 60 * 1000 + 1000);
    },
  };
};

/** What the server was asked, in order: each older revision's request so marked. */
const trace = (asked: readonly Asked[]): string[] =>
  asked.map(({ method, modern }) => (modern ? method : `older ${method}`));

/** `asked` from now on: what the server is asked after this. */
const from = (server: OlderServer): (() => string[]) => {
  const start = server.asked.length;
  return () => trace(server.asked.slice(start));
};

/** `asked` from now on, each request with the version its header names. */
const versionsFrom = (server: OlderServer): (() => string[]) => {
  const start = server.asked.length;
  return () =>
    server.asked
      .slice(start)
      .map(({ method, version }) => `${method}: ${version ?? "none"}`);
};

const toolCalls = (asked: readonly Asked[]): number =>
  asked.filter(({ method }) => method === "tools/call").length;

/** A JSON-RPC error answer to request 1, with `status`. */
const refusal = (code: number, data?: unknown, status = 400): Response =>
  Response.json(
    { jsonrpc: "2.0", id: 1, error: { code, message: "Refused", data } },
    { status }
  );

/** How a server that speaks only 2026-07-28 refuses 2025-11-25's handshake. */
const onlyNewest = {
  unsupportedVersion: () =>
    refusal(-32_022, { supported: ["2026-07-28"], requested: "2025-11-25" }),
  unknownMethod: () => refusal(-32_601, undefined, 404),
};

/** An older server's answer to `initialize`, agreeing on `version`. */
const initializedIn = (version: string): Response =>
  Response.json({
    jsonrpc: "2.0",
    id: 1,
    result: {
      protocolVersion: version,
      capabilities: { tools: {} },
      serverInfo: { name: "Older notes", version: "1.0.0" },
    },
  });

/** The older handshake, as the server is asked it. */
const olderHandshake = ["older initialize", "older notifications/initialized"];

describe("a connector whose server speaks only older revisions", () => {
  it("is added and listed through the handshake, and called in the version its list was read in alone, each call run once, every request to its URL alone with its key", async () => {
    clock();
    const server = olderServer();
    const anna = someone();
    const listing = from(server);
    const [connectionId = ""] = await connected(server.url, [anna]);
    const listed = listing();
    const agent = chatAgent(anna);
    const calls = from(server);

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
      listed,
      read: read.output,
      held: write.pending !== undefined,
      wrote: confirmed.output,
      calls: calls(),
      ran: server.ran.map(({ tool }) => tool),
      classes,
      onlyItsUrl: out.every(({ url }) => url === server.url),
      keyedEach: out.every(({ headers }) => headers["x-api-key"] === key),
      elsewhere: sent.filter(({ url }) => new URL(url).origin !== origin),
    }).toStrictEqual({
      // Asked in 2026-07-28, answered by the older server's 400: as its
      // key is checked, and as its list is kept.
      listed: [
        "tools/list",
        ...olderHandshake,
        "older tools/list",
        "tools/list",
        ...olderHandshake,
        "older tools/list",
      ],
      read: JSON.stringify({ notes: [] }),
      held: true,
      wrote: JSON.stringify({ created: "Agenda" }),
      // In the version its list was read in, the list not read again.
      calls: [
        ...olderHandshake,
        "older tools/call",
        ...olderHandshake,
        "older tools/call",
      ],
      ran: ["list_notes", "create_note"],
      classes: { list_notes: "read-own", create_note: "change-own" },
      onlyItsUrl: true,
      keyedEach: true,
      elsewhere: [],
    });
  });

  it("speaks no older revision for an answer that isn't a version refusal", async () => {
    const { later } = clock();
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
    const [connectionId = ""] = await connected(server.url, [anna]);
    const outcomes: Record<string, string> = {};
    for (const [name, refuse] of Object.entries(answers)) {
      answer = refuse;
      later();
      const asked = from(server);
      // oxlint-disable-next-line no-await-in-loop -- one answer at a time
      const ended = await outcome(
        callAs(chatAgent(anna), {
          connectionId,
          action: "list_notes",
          input: {},
        })
      );
      outcomes[name] = `${ended}: ${asked().join(", ")}`;
    }

    expect(outcomes).toStrictEqual(
      Object.fromEntries(
        Object.keys(answers).map((name) => [
          name,
          "connect.server_unavailable: tools/list",
        ])
      )
    );
  });

  it("speaks it for an unsupported-version refusal naming only older versions, and calls in it", async () => {
    clock();
    const server = olderServer();
    server.first = (_request, { modern }) =>
      modern
        ? refusal(-32_022, {
            supported: ["2025-11-25", "2025-06-18"],
            requested: "2026-07-28",
          })
        : undefined;
    const anna = someone();
    const [connectionId = ""] = await connected(server.url, [anna]);
    const asked = from(server);

    const read = await callAs(chatAgent(anna), {
      connectionId,
      action: "list_notes",
      input: {},
    });

    expect({ read: read.output, asked: asked() }).toStrictEqual({
      read: JSON.stringify({ notes: [] }),
      asked: [...olderHandshake, "older tools/call"],
    });
  });

  it("is refused plainly, sending nothing more, where its server speaks no version Grasp does", async () => {
    const { later } = clock();
    const server = olderServer();
    const anna = someone();
    const [connectionId = ""] = await connected(server.url, [anna]);
    const read = async () => {
      later();
      const asked = from(server);
      const ended = await outcome(
        callAs(chatAgent(anna), {
          connectionId,
          action: "list_notes",
          input: {},
        })
      );
      return `${ended}: ${asked().join(", ")}`;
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
        ? initializedIn("2024-11-05")
        : undefined;
    const answeredOlder = await read();

    expect({ onlyNewer, answeredOlder }).toStrictEqual({
      onlyNewer: "connect.server_unsupported: tools/list",
      answeredOlder: "connect.server_unsupported: tools/list, older initialize",
    });
  });

  it.each(Object.entries(onlyNewest))(
    "refuses a call unsent once its server speaks only 2026-07-28 (refusing its handshake with %s), its key free, and the same call goes through once its list is read in that version",
    async (_refusal, refuse) => {
      clock();
      const server = olderServer();
      let speaksNewest = false;
      server.first = async (request, { modern }) => {
        if (speaksNewest && modern) {
          return await server.speaks(request);
        }
        return speaksNewest ? refuse() : undefined;
      };
      const anna = someone();
      const [connectionId = ""] = await connected(server.url, [anna]);
      const agent = chatAgent(anna);
      const call = {
        connectionId,
        // A key of the agent's own, freed for the same call again: the one
        // connect makes for a chat keeps why its send was refused instead,
        // for the chat to read (pending.ts `keyMadeFor`).
        idempotencyKey: crypto.randomUUID(),
        action: "create_note",
        input: { title: "Agenda" },
      };
      await callAs(agent, call);
      const [listed] = await exports.default.listPendingActions(anna, "grasp");
      // Between its list and its call, its server moves to 2026-07-28.
      speaksNewest = true;
      const first = from(server);

      const confirmed = await outcome(confirmHeld(anna, agent, call, listed));
      const askedFirst = first();
      // The agent makes the same call, under the same key: a key spent
      // would answer it as unknown rather than hold it.
      const holding = from(server);
      const again = await callAsIs(agent, {
        ...call,
        idempotencyKey: listed?.idempotencyKey,
      });
      const askedHolding = holding();
      const confirming = from(server);
      const confirmedAgain = await confirmHeld(anna, agent, call);

      expect({
        confirmed,
        askedFirst,
        again: again.pending === undefined ? "ran" : "held",
        askedHolding,
        wrote: confirmedAgain.output,
        askedConfirming: confirming(),
        ran: server.ran.map(({ tool }) => tool),
      }).toStrictEqual({
        confirmed: "connect.server_changed",
        // Refused its handshake: no tool call went out.
        askedFirst: ["older initialize"],
        again: "held",
        // Its list read again, in 2026-07-28.
        askedHolding: ["tools/list"],
        wrote: JSON.stringify({ created: "Agenda" }),
        askedConfirming: ["tools/call"],
        ran: ["create_note"],
      });
    }
  );

  it("refuses a call unsent, its key free, when its server's handshake fails otherwise, and keeps its list", async () => {
    clock();
    const server = olderServer();
    let failing = false;
    server.first = (_request, { method }) =>
      failing && method === "initialize"
        ? new Response("Internal error", { status: 500 })
        : undefined;
    const anna = someone();
    const [connectionId = ""] = await connected(server.url, [anna]);
    const agent = chatAgent(anna);
    const call = {
      connectionId,
      // A key of the agent's own, freed for the same call again: the one
      // connect makes for a chat keeps why its send was refused instead,
      // for the chat to read (pending.ts `keyMadeFor`).
      idempotencyKey: crypto.randomUUID(),
      action: "create_note",
      input: { title: "Agenda" },
    };
    await callAs(agent, call);
    const [listed] = await exports.default.listPendingActions(anna, "grasp");
    failing = true;
    const first = from(server);

    const confirmed = await outcome(confirmHeld(anna, agent, call, listed));
    const askedFirst = first();
    failing = false;
    const holding = from(server);
    const again = await callAsIs(agent, {
      ...call,
      idempotencyKey: listed?.idempotencyKey,
    });
    const askedHolding = holding();
    const confirmedAgain = await confirmHeld(anna, agent, call);

    expect({
      confirmed,
      askedFirst,
      again: again.pending === undefined ? "ran" : "held",
      askedHolding,
      wrote: confirmedAgain.output,
      ran: server.ran.map(({ tool }) => tool),
    }).toStrictEqual({
      confirmed: "connect.server_unavailable",
      askedFirst: ["older initialize"],
      again: "held",
      askedHolding: [],
      wrote: JSON.stringify({ created: "Agenda" }),
      ran: ["create_note"],
    });
  });

  it.each(
    Object.entries({
      badRequest: () =>
        new Response("Bad Request: no session header", { status: 400 }),
      errorInside200: () => refusal(-32_603, undefined, 200),
    })
  )(
    "takes a handshake refused for any reason (%s) as its server no longer speaking that version, which its list read again then says",
    async (_refusal, refuse) => {
      clock();
      const server = olderServer();
      let refusing = false;
      server.first = (_request, { method, modern }) =>
        refusing && !modern && method === "initialize" ? refuse() : undefined;
      const anna = someone();
      const [connectionId = ""] = await connected(server.url, [anna]);
      const read = async () =>
        await outcome(
          callAs(chatAgent(anna), {
            connectionId,
            action: "list_notes",
            input: {},
          })
        );
      refusing = true;
      const first = from(server);
      const refused = await read();
      const askedFirst = first();
      const then = from(server);
      const readAgain = await read();

      expect({
        refused,
        askedFirst,
        readAgain,
        askedThen: then(),
        ran: server.ran,
      }).toStrictEqual({
        refused: "connect.server_changed",
        askedFirst: ["older initialize"],
        readAgain: "connect.server_unavailable",
        askedThen: ["tools/list", "older initialize"],
        ran: [],
      });
    }
  );

  it("names no version in its handshake's first request and the agreed one in each after it, and refuses a call unsent, its list read again, once its server agrees on another older version than its list was read in", async () => {
    clock();
    const server = olderServer();
    let agrees = "2025-11-25";
    server.first = (_request, { method, modern }) =>
      !modern && method === "initialize" ? initializedIn(agrees) : undefined;
    const anna = someone();
    const [connectionId = ""] = await connected(server.url, [anna]);
    const read = async () =>
      await outcome(
        callAs(chatAgent(anna), {
          connectionId,
          action: "list_notes",
          input: {},
        })
      );
    const headers = versionsFrom(server);
    const asItWas = await read();
    const named = headers();
    agrees = "2025-06-18";
    const first = from(server);
    const refused = await read();
    const askedFirst = first();
    const then = versionsFrom(server);
    const readAgain = await read();

    expect({
      asItWas,
      named,
      refused,
      askedFirst,
      readAgain,
      askedThen: then(),
    }).toStrictEqual({
      asItWas: "ok",
      named: [
        "initialize: none",
        "notifications/initialized: 2025-11-25",
        "tools/call: 2025-11-25",
      ],
      refused: "connect.server_changed",
      askedFirst: ["older initialize"],
      readAgain: "ok",
      // Its list read again, in the version the server agrees on now, and
      // called in it.
      askedThen: [
        "tools/list: 2026-07-28",
        "initialize: none",
        "notifications/initialized: 2025-06-18",
        "tools/list: 2025-06-18",
        "initialize: none",
        "notifications/initialized: 2025-06-18",
        "tools/call: 2025-06-18",
      ],
    });
  });

  it("ends a handshake that never answers at the call's deadline, the call unsent and its list kept", async () => {
    const server = olderServer();
    let hanging = false;
    const ends: (() => void)[] = [];
    /** An answer that comes only once its request is given up on. */
    const never = async (request: Request): Promise<Response> => {
      const { promise, resolve } = Promise.withResolvers<Response>();
      const end = () => {
        resolve(new Response(null, { status: 504 }));
      };
      ends.push(end);
      request.signal.addEventListener("abort", end);
      return await promise;
    };
    server.first = async (request, { method }) =>
      hanging && method === "initialize" ? await never(request) : undefined;
    const anna = someone();
    const [connectionId = ""] = await connected(server.url, [anna]);
    const read = async (
      connect: Parameters<typeof callAs>[3] = exports.default
    ) =>
      await outcome(
        callAs(
          chatAgent(anna),
          { connectionId, action: "list_notes", input: {} },
          {},
          connect
        )
      );
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    hanging = true;
    const first = from(server);
    // In this test's own context, where its fake timers run.
    const call = read(connectWith({}));
    while (first().length === 0) {
      // oxlint-disable-next-line no-await-in-loop -- waiting on the request
      await scheduler.wait(5);
    }
    vi.advanceTimersByTime(callTimeoutMs);
    const timedOut = await call;
    for (const end of ends) {
      end();
    }
    const askedFirst = first();
    hanging = false;
    vi.useRealTimers();
    const then = from(server);
    const readAgain = await read();

    expect({
      timedOut,
      askedFirst,
      readAgain,
      askedThen: then(),
    }).toStrictEqual({
      timedOut: "connect.server_unavailable",
      askedFirst: ["older initialize"],
      readAgain: "ok",
      askedThen: [...olderHandshake, "older tools/call"],
    });
  });

  it("refuses a call unsent with its server's wait when its handshake is answered 429, its key free, and the same call goes through once the wait is over", async () => {
    clock();
    const server = olderServer();
    let limiting = false;
    server.first = (_request, { method }) =>
      limiting && method === "initialize"
        ? new Response("Too Many Requests", {
            status: 429,
            headers: { "retry-after": "30" },
          })
        : undefined;
    const anna = someone();
    const [connectionId = ""] = await connected(server.url, [anna]);
    const agent = chatAgent(anna);
    const call = {
      connectionId,
      // A key of the agent's own, freed for the same call again: the one
      // connect makes for a chat keeps why its send was refused instead,
      // for the chat to read (pending.ts `keyMadeFor`).
      idempotencyKey: crypto.randomUUID(),
      action: "create_note",
      input: { title: "Agenda" },
    };
    await callAs(agent, call);
    const [listed] = await exports.default.listPendingActions(anna, "grasp");
    limiting = true;
    const first = from(server);

    const confirmed = await retryable(confirmHeld(anna, agent, call, listed));
    const askedFirst = first();
    limiting = false;
    vi.setSystemTime(Date.now() + 30_000);
    const again = await callAsIs(agent, {
      ...call,
      idempotencyKey: listed?.idempotencyKey,
    });
    const confirmedAgain = await confirmHeld(anna, agent, call);

    expect({
      confirmed,
      askedFirst,
      again: again.pending === undefined ? "ran" : "held",
      wrote: confirmedAgain.output,
      ran: server.ran.map(({ tool }) => tool),
    }).toStrictEqual({
      confirmed: { code: "connect.rate_limited", retryAfterSeconds: 30 },
      askedFirst: ["older initialize"],
      again: "held",
      wrote: JSON.stringify({ created: "Agenda" }),
      ran: ["create_note"],
    });
  });

  it("keeps why a chat's call was refused unsent when its handshake is answered 429, for the chat to read, and holds the chat's call made again for its person, which then goes through", async () => {
    clock();
    const server = olderServer();
    let limiting = false;
    server.first = (_request, { method }) =>
      limiting && method === "initialize"
        ? new Response("Too Many Requests", {
            status: 429,
            headers: { "retry-after": "30" },
          })
        : undefined;
    const anna = someone();
    const [connectionId = ""] = await connected(server.url, [anna]);
    const agent = chatAgent(anna);
    // No key of its own, as a chat's code calls: connect makes one, under
    // which the chat reads how it ended (pending.ts `keyMadeFor`).
    const call = {
      connectionId,
      action: "create_note",
      input: { title: "Agenda" },
    };
    await callAs(agent, call);
    const [listed] = await exports.default.listPendingActions(anna, "grasp");
    limiting = true;

    const confirmed = await retryable(confirmHeld(anna, agent, call, listed));
    const { state, reason } = await exports.default.heldCall({
      agentId: agent.subject.type === "agent" ? agent.subject.agentId : "",
      onBehalfOf: anna.userId,
      workspaceId: "workspace-1",
      chatId: "chat-1",
      id: listed?.id ?? "",
    });
    limiting = false;
    vi.setSystemTime(Date.now() + 30_000);
    const again = await callAsIs(agent, call);
    const [heldAgain] = await exports.default.listPendingActions(anna, "grasp");
    const confirmedAgain = await confirmHeld(anna, agent, call, heldAgain);

    expect({
      confirmed,
      read: { state, reason },
      again: again.pending === undefined ? "ran" : "held",
      heldAgain: heldAgain?.id === listed?.id ? "the same" : "a new one",
      wrote: confirmedAgain.output,
      ran: server.ran.map(({ tool }) => tool),
    }).toStrictEqual({
      confirmed: { code: "connect.rate_limited", retryAfterSeconds: 30 },
      read: { state: "failed", reason: "connect.rate_limited" },
      again: "held",
      heldAgain: "a new one",
      wrote: JSON.stringify({ created: "Agenda" }),
      ran: ["create_note"],
    });
  });

  it("is refused as a server Grasp can't speak to, not as a key it refused, when a key is added for one that speaks no version Grasp does", async () => {
    clock();
    const server = olderServer();
    server.first = (_request, { modern }) =>
      modern
        ? refusal(-32_022, {
            supported: ["2027-01-01"],
            requested: "2026-07-28",
          })
        : undefined;
    const asked = from(server);

    const connecting = await outcome(connected(server.url, [someone()]));

    expect({ connecting, asked: asked() }).toStrictEqual({
      connecting: "connect.server_unsupported",
      asked: ["tools/list"],
    });
  });

  it("keeps a list read again in the version its server speaks now before the call it changed under says so", async () => {
    const { later } = clock();
    const server = olderServer();
    let speaksNewest = false;
    let readMeanwhile = false;
    const anna = someone();
    const [connectionId = ""] = await connected(server.url, [anna]);
    server.first = async (request, { method, modern }) => {
      if (speaksNewest && modern) {
        return await server.speaks(request);
      }
      if (speaksNewest && method === "initialize" && !readMeanwhile) {
        // Before the call's refused handshake is answered, its list goes
        // stale and is read again, in 2026-07-28.
        readMeanwhile = true;
        later();
        await exports.default.connectorToolClasses(connectionId);
      }
      return speaksNewest ? onlyNewest.unsupportedVersion() : undefined;
    };
    const agent = chatAgent(anna);
    const read = async () =>
      await outcome(
        callAs(agent, { connectionId, action: "list_notes", input: {} })
      );
    speaksNewest = true;

    const refused = await read();
    const then = from(server);
    const readAgain = await read();

    expect({ refused, readAgain, askedThen: then() }).toStrictEqual({
      refused: "connect.server_changed",
      readAgain: "ok",
      // Its list as read meanwhile, still fresh: not read a third time.
      askedThen: ["tools/call"],
    });
  });

  it("never tries a call again in an older version once its server speaks only those: a side effect's outcome is unknown and its key spent, a read fails as unavailable, and its list is read again", async () => {
    clock();
    const server = olderServer();
    let speaksNewest = true;
    server.first = async (request, { modern }) =>
      speaksNewest && modern ? await server.speaks(request) : undefined;
    const anna = someone();
    const ben = someone();
    const [annas = "", bens = ""] = await connected(server.url, [anna, ben]);
    const write = {
      connectionId: annas,
      action: "create_note",
      input: { title: "Agenda" },
    };
    await callAs(chatAgent(anna), write);
    const [listed] = await exports.default.listPendingActions(anna, "grasp");
    // Between their lists and their calls, its server moves back to an
    // older revision alone.
    speaksNewest = false;
    const calls = from(server);

    const confirmed = await outcome(
      confirmHeld(anna, chatAgent(anna), write, listed)
    );
    const read = await outcome(
      callAs(chatAgent(ben), {
        connectionId: bens,
        action: "list_notes",
        input: {},
      })
    );
    const asked = calls();
    const repeating = from(server);
    const repeated = await outcome(
      callAsIs(chatAgent(anna), {
        ...write,
        idempotencyKey: listed?.idempotencyKey,
      })
    );
    const askedRepeating = repeating();
    const ran = server.ran.map(({ tool }) => tool);
    const reading = from(server);
    const readAgain = await callAs(chatAgent(ben), {
      connectionId: bens,
      action: "list_notes",
      input: {},
    });

    expect({
      confirmed,
      read,
      asked,
      repeated,
      askedRepeating,
      ran,
      readAgain: readAgain.output,
      askedReading: reading(),
    }).toStrictEqual({
      confirmed: "connect.outcome_unknown",
      // A 400 to a call sent may be anyone's refusal, a proxy's too: the
      // server couldn't be read, as ever.
      read: "connect.server_unavailable",
      // Each sent once, in 2026-07-28, and never through the handshake.
      asked: ["tools/call", "tools/call"],
      repeated: "connect.outcome_unknown",
      askedRepeating: [],
      ran: [],
      readAgain: JSON.stringify({ notes: [] }),
      // Its list read again, in the older revision, and called in it.
      askedReading: [
        "tools/list",
        ...olderHandshake,
        "older tools/list",
        ...olderHandshake,
        "older tools/call",
      ],
    });
  });

  it("treats a tool its server says only reads as the side effect its choice makes it: once its server moves back, its outcome is unknown and its key spent", async () => {
    clock();
    const server = olderServer();
    let speaksNewest = true;
    server.first = async (request, { modern }) =>
      speaksNewest && modern ? await server.speaks(request) : undefined;
    const ada = admin();
    const [connectionId = ""] = await connected(server.url, [ada], "shared");
    // Its admin sets it to Write: a change, whatever its server says.
    const chosen = await outcome(
      exports.default.setToolChoices({
        person: ada,
        connectionId,
        choices: [{ tool: "list_notes", choice: "write" }],
      })
    );
    const agent = chatAgent(ada);
    const call = { connectionId, action: "list_notes", input: {} };
    const held = await callAs(agent, call);
    const [listed] = await exports.default.listPendingActions(ada, "grasp");
    speaksNewest = false;
    const calls = from(server);

    const confirmed = await outcome(confirmHeld(ada, agent, call, listed));
    const repeated = await outcome(
      callAsIs(agent, { ...call, idempotencyKey: listed?.idempotencyKey })
    );

    expect({
      chosen,
      held: held.pending === undefined ? "ran" : "held",
      confirmed,
      repeated,
      toolCalls: toolCalls(server.asked),
      asked: calls(),
    }).toStrictEqual({
      chosen: "ok",
      held: "held",
      confirmed: "connect.outcome_unknown",
      repeated: "connect.outcome_unknown",
      toolCalls: 1,
      asked: ["tools/call"],
    });
  });

  it("follows no redirect and reads no answer over the cap in the handshake", async () => {
    const { later } = clock();
    const server = olderServer();
    const anna = someone();
    const [connectionId = ""] = await connected(server.url, [anna]);
    const read = async () => {
      later();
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

/** `ended`, in the order its sessions were given. */
const bySession = (ended: readonly Ended[]): Ended[] =>
  ended.toSorted((a, b) => (a.session ?? "").localeCompare(b.session ?? ""));

describe("the session of a connector's server that speaks only older revisions", () => {
  it("is ended once its list or call is done, by one DELETE each to its URL alone with its ID, the version agreed and its key", async () => {
    clock();
    const server = olderServer();
    server.sessions = true;
    const anna = someone();
    // Its key checked and its list kept, each in a session of its own.
    const [connectionId = ""] = await connected(server.url, [anna]);

    const read = await callAs(chatAgent(anna), {
      connectionId,
      action: "list_notes",
      input: {},
    });
    await server.endedBy(3);

    expect({
      read: read.output,
      issued: server.issued,
      ended: bySession(server.ended),
    }).toStrictEqual({
      read: JSON.stringify({ notes: [] }),
      issued: ["session-1", "session-2", "session-3"],
      ended: server.issued.map((session) => ({
        url: server.url,
        session,
        version: "2025-11-25",
        keyed: true,
      })),
    });
  });

  it("is not ended once the call's answer paused the connection", async () => {
    const { later } = clock();
    const server = olderServer();
    server.sessions = true;
    // Its first tool call alone is answered 429.
    server.first = (_request, { method, modern }) =>
      !modern && method === "tools/call" && toolCalls(server.asked) === 1
        ? new Response("Too Many Requests", {
            status: 429,
            headers: { "retry-after": "60" },
          })
        : undefined;
    const anna = someone();
    const [connectionId = ""] = await connected(server.url, [anna]);
    const read = async () =>
      await outcome(
        callAs(chatAgent(anna), {
          connectionId,
          action: "list_notes",
          input: {},
        })
      );

    const paused = await read();
    const during = await read();
    // Past the pause and the list's freshness: its list (session 4) and
    // its call (session 5) go out again, and their sessions end.
    later();
    const after = await read();
    await server.endedBy(4);

    expect({
      paused,
      during,
      after,
      issued: server.issued,
      ended: bySession(server.ended).map(({ session }) => session),
    }).toStrictEqual({
      paused: "connect.server_unavailable",
      // Paused by that answer: nothing goes out.
      during: "connect.rate_limited",
      after: "ok",
      issued: ["session-1", "session-2", "session-3", "session-4", "session-5"],
      ended: ["session-1", "session-2", "session-4", "session-5"],
    });
  });

  it.each(
    Object.entries({
      refused: { status: 405 },
      gone: { status: 404 },
      unauthorised: { status: 401 },
      failing: { status: 500 },
      askingToWait: { status: 429, headers: { "retry-after": "60" } },
      dropped: "drop" as const,
    })
  )(
    "leaves the call's answer as it is, and the connection free, when its end is %s",
    async (_ending, ending) => {
      clock();
      const server = olderServer();
      server.sessions = true;
      server.ending = ending;
      const anna = someone();
      const [connectionId = ""] = await connected(server.url, [anna]);
      const agent = chatAgent(anna);

      const read = await callAs(agent, {
        connectionId,
        action: "list_notes",
        input: {},
      });
      await server.endedBy(3);
      // Its answer to the session's end held nothing up, nor pauses it.
      const next = await outcome(
        callAs(agent, { connectionId, action: "list_notes", input: {} })
      );
      await server.endedBy(4);

      expect({
        read: read.output,
        next,
        ended: bySession(server.ended).map(({ session }) => session),
      }).toStrictEqual({
        read: JSON.stringify({ notes: [] }),
        next: "ok",
        ended: ["session-1", "session-2", "session-3", "session-4"],
      });
    }
  );

  it.each(
    Object.entries({
      refusedByItsStatus: async () =>
        await Promise.resolve(new Response("Bad Request", { status: 400 })),
      refusedInItsAnswer: async (request: Request) =>
        Response.json({
          jsonrpc: "2.0",
          id: messageSchema.parse(await request.clone().json()).id,
          error: { code: -32_603, message: "Refused" },
        }),
    })
  )("is ended when its call fails answered (%s)", async (_failure, fail) => {
    clock();
    const server = olderServer();
    server.sessions = true;
    server.first = async (request, { method, modern }) =>
      !modern && method === "tools/call" ? await fail(request) : undefined;
    const anna = someone();
    const [connectionId = ""] = await connected(server.url, [anna]);

    const read = await outcome(
      callAs(chatAgent(anna), {
        connectionId,
        action: "list_notes",
        input: {},
      })
    );
    await server.endedBy(3);

    expect({
      read,
      ended: bySession(server.ended).map(({ session }) => session),
    }).toStrictEqual({
      read: "connect.server_unavailable",
      ended: ["session-1", "session-2", "session-3"],
    });
  });
});
