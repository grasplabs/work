import {
  notPerformedMetaKey,
  outcomeUnknownMetaKey,
} from "@grasp-os/runtime/connector";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import {
  callTimeoutMs,
  closeTimeoutMs,
  McpError,
  mcpServer,
  modernMcpServer,
} from "../src/mcp/mcp.ts";

// How connect's MCP client reads what a tool's result says of the call:
// done, did nothing, or of unknown outcome, and when it stops sending;
// and when it ends an older server's session, awaited here, as connect
// never awaits it. Parsing, the client's own deadline and sessions only;
// the call path that acts on them is tested through connect
// (idempotency.test.ts, declared-events.test.ts, mcp-older-servers.test.ts).

const rpcSchema = z.object({
  id: z.union([z.string(), z.number()]).optional(),
  method: z.string(),
});

/** A server whose every tool call answers with `meta` on an error result. */
const serverAnswering = (meta: Record<string, unknown>) =>
  mcpServer("https://server.test/mcp", async (request) => {
    const { id, method } = rpcSchema.parse(await request.json());
    if (id === undefined) {
      return new Response(null, { status: 202 });
    }
    const result =
      method === "initialize"
        ? {
            protocolVersion: "2025-06-18",
            capabilities: { tools: {} },
            serverInfo: { name: "test", version: "1.0.0" },
          }
        : {
            content: [{ type: "text", text: "Unsure" }],
            isError: true,
            _meta: meta,
          };
    return Response.json({ jsonrpc: "2.0", id, result });
  });

describe("a tool's error result", () => {
  it("never says it did nothing when it also says its outcome is unknown", async () => {
    const both = await serverAnswering({
      [notPerformedMetaKey]: true,
      [outcomeUnknownMetaKey]: true,
    }).call("mail.send", {});
    const nothing = await serverAnswering({
      [notPerformedMetaKey]: true,
    }).call("mail.send", {});
    expect([both, nothing]).toMatchObject([
      { isError: true, notPerformed: false, outcomeUnknown: true },
      { isError: true, notPerformed: true, outcomeUnknown: false },
    ]);
  });
});

describe("a call's deadline", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("sends nothing more once its time is up, a write included", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const methods: string[] = [];
    const server = mcpServer("https://server.test/mcp", async (request) => {
      const { id, method } = rpcSchema.parse(await request.json());
      methods.push(method);
      if (id === undefined) {
        return new Response(null, { status: 202 });
      }
      // The answer to `initialize` comes as the call's time runs out.
      vi.setSystemTime(Date.now() + callTimeoutMs);
      return Response.json({
        jsonrpc: "2.0",
        id,
        result:
          method === "initialize"
            ? {
                protocolVersion: "2025-06-18",
                capabilities: { tools: {} },
                serverInfo: { name: "test", version: "1.0.0" },
              }
            : { content: [{ type: "text", text: "Sent" }] },
      });
    });
    const call = server.call("mail.send", {});

    await expect(call).rejects.toBeInstanceOf(McpError);
    expect(methods).toStrictEqual(["initialize"]);
  });
});

/** How an older server answers a tool call, given the request. */
type CallAnswer = (request: Request, id: number) => Promise<Response>;

/**
 * A client, speaking 2025-11-25 alone, of a server that agrees on
 * `agrees` (2025-11-25 by default) and gives `session` in
 * `Mcp-Session-Id` (none for `null`), answering a tool call as `call`
 * says and a list as `list` does, and what it was sent: each POST's
 * method and session, and each DELETE's session.
 */
const olderServer = ({
  session,
  agrees = "2025-11-25",
  call = async (_request, id) =>
    await Promise.resolve(
      Response.json({
        jsonrpc: "2.0",
        id,
        result: { content: [{ type: "text", text: "Done" }] },
      })
    ),
  list,
  ending = async () => await Promise.resolve(new Response(null)),
}: {
  session: string | null;
  agrees?: string;
  call?: CallAnswer;
  list?: CallAnswer;
  ending?: (request: Request) => Promise<Response>;
}) => {
  const seen: {
    posts: { method: string; session: string | null }[];
    deletes: (string | null)[];
  } = { posts: [], deletes: [] };
  const server = modernMcpServer(
    "https://server.test/mcp",
    async (request) => {
      if (request.method === "DELETE") {
        seen.deletes.push(request.headers.get("mcp-session-id"));
        return await ending(request);
      }
      const { id, method } = rpcSchema.parse(await request.clone().json());
      seen.posts.push({
        method,
        session: request.headers.get("mcp-session-id"),
      });
      if (typeof id !== "number") {
        return new Response(null, { status: 202 });
      }
      if (method === "tools/call") {
        return await call(request, id);
      }
      if (method === "tools/list" && list !== undefined) {
        return await list(request, id);
      }
      return Response.json(
        {
          jsonrpc: "2.0",
          id,
          result:
            method === "initialize"
              ? {
                  protocolVersion: agrees,
                  capabilities: { tools: {} },
                  serverInfo: { name: "test", version: "1.0.0" },
                }
              : { tools: [] },
        },
        { headers: session === null ? {} : { "mcp-session-id": session } }
      );
    },
    "2025-11-25"
  );
  return { server, seen };
};

/** An event stream of `messages`, one event each, then its end. */
const streamOf = (...messages: unknown[]): Response =>
  new Response(
    messages.map((message) => `data: ${JSON.stringify(message)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } }
  );

/** A request of the server's own, carrying the ID of connect's request `id`. */
const askedBack = (id: number) => ({
  jsonrpc: "2.0",
  id,
  method: "sampling/createMessage",
  params: {},
});

/** The answer to tool call `id`. */
const answerTo = (id: number) => ({
  jsonrpc: "2.0",
  id,
  result: { content: [{ type: "text", text: "Done" }] },
});

/** What a tool call of `server` returned, or "failed". */
const outputOf = async (
  server: ReturnType<typeof modernMcpServer>
): Promise<string> => {
  try {
    const { output } = await server.call("notes.create", {}, {});
    return output;
  } catch {
    return "failed";
  }
};

/** Settles once `signal` aborts, failing with its reason, as fetch does. */
const untilAborted = async (signal: AbortSignal): Promise<never> => {
  const { promise, reject } = Promise.withResolvers<never>();
  signal.addEventListener("abort", () => {
    reject(signal.reason);
  });
  return await promise;
};

describe("an answer sent as an event stream", () => {
  it.each([
    ["\\n", "\n"],
    ["\\r\\n", "\r\n"],
    ["\\r", "\r"],
  ])(
    "is read a byte at a time, its lines ended by %s",
    async (_shown, lineEnd) => {
      const { server } = olderServer({
        session: null,
        call: async (_request, id) => {
          const text = [askedBack(id), answerTo(id)]
            .map(
              (message) =>
                `event: message${lineEnd}data: ${JSON.stringify(message)}${lineEnd}${lineEnd}`
            )
            .join("");
          const bytes = new TextEncoder().encode(text);
          return await Promise.resolve(
            new Response(
              new ReadableStream({
                start: (controller) => {
                  for (const byte of bytes) {
                    controller.enqueue(Uint8Array.of(byte));
                  }
                  controller.close();
                },
              }),
              { headers: { "content-type": "text/event-stream" } }
            )
          );
        },
      });

      await expect(outputOf(server)).resolves.toBe(JSON.stringify("Done"));
    }
  );
});

describe("the session of a server that speaks only older revisions", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(
    Object.entries({
      answered: {
        answer: undefined,
        output: JSON.stringify("Done"),
        ended: ["session-1"],
      },
      refusedInItsAnswer: {
        answer: async (_request: Request, id: number) =>
          await Promise.resolve(
            Response.json({
              jsonrpc: "2.0",
              id,
              error: { code: -32_603, message: "Refused" },
            })
          ),
        output: "failed",
        ended: ["session-1"],
      },
      refusedByItsStatus: {
        answer: async () =>
          await Promise.resolve(new Response("Bad Request", { status: 400 })),
        output: "failed",
        ended: ["session-1"],
      },
      askedBackThenAnswered: {
        answer: async (_request: Request, id: number) =>
          await Promise.resolve(streamOf(askedBack(id), answerTo(id))),
        output: JSON.stringify("Done"),
        ended: ["session-1"],
      },
      failing: {
        answer: async () =>
          await Promise.resolve(
            new Response("Internal error", { status: 500 })
          ),
        output: "failed",
        ended: [],
      },
      failingBehindAProxy: {
        answer: async () =>
          await Promise.resolve(new Response("Bad Gateway", { status: 502 })),
        output: "failed",
        ended: [],
      },
      dropped: {
        answer: async () => {
          await Promise.resolve();
          throw new TypeError("Network connection lost.");
        },
        output: "failed",
        ended: [],
      },
      cutOff: {
        answer: async () => await Promise.resolve(streamOf()),
        output: "failed",
        ended: [],
      },
      onlyAskedBack: {
        answer: async (_request: Request, id: number) =>
          await Promise.resolve(streamOf(askedBack(id))),
        output: "failed",
        ended: [],
      },
      answeredWithNothing: {
        answer: async (_request: Request, id: number) =>
          await Promise.resolve(streamOf({ jsonrpc: "2.0", id })),
        output: "failed",
        ended: [],
      },
    })
  )(
    "is ended after a call only once the call was answered: %s",
    async (_how, { answer, output, ended }) => {
      const { server, seen } = olderServer({
        session: "session-1",
        call: answer,
      });

      const answered = await outputOf(server);
      await server.close();

      expect({ answered, deletes: seen.deletes }).toStrictEqual({
        answered: output,
        deletes: ended,
      });
    }
  );

  it("is not ended after a call that ran out of time unanswered", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const { server, seen } = olderServer({
      session: "session-1",
      call: async (request) => await untilAborted(request.signal),
    });

    const call = (async () => {
      try {
        await server.call("notes.create", {}, {});
        return "answered";
      } catch (error) {
        return error instanceof McpError ? "failed" : "thrown";
      }
    })();
    await vi.advanceTimersByTimeAsync(callTimeoutMs);
    const ended = await call;
    await server.close();

    expect({ ended, deletes: seen.deletes }).toStrictEqual({
      ended: "failed",
      deletes: [],
    });
  });

  it("is ended after a list, however the list went, a read having nothing to cut", async () => {
    const { server, seen } = olderServer({
      session: "session-1",
      list: async () => {
        await Promise.resolve();
        throw new TypeError("Network connection lost.");
      },
    });

    await expect(server.list(10)).rejects.toBeInstanceOf(McpError);
    await server.close();

    expect(seen.deletes).toStrictEqual(["session-1"]);
  });

  it.each(
    Object.entries({
      none: null,
      empty: "",
      withASpace: "session one",
      beyondAscii: "sessión",
    })
  )(
    "is taken as none, sent back nowhere and never ended, for an ID that isn't one: %s",
    async (_how, session) => {
      const { server, seen } = olderServer({ session });

      await server.call("notes.create", {}, {});
      await server.close();

      expect({
        sessions: seen.posts.map((post) => post.session),
        deletes: seen.deletes,
      }).toStrictEqual({ sessions: [null, null, null], deletes: [] });
    }
  );

  it("is ended in the version its server answered, when the client refuses that version", async () => {
    const versions: (string | null)[] = [];
    const { server, seen } = olderServer({
      session: "session-1",
      agrees: "2025-06-18",
      // A server that takes no request after `initialize` without it.
      ending: async (request) => {
        const version = request.headers.get("mcp-protocol-version");
        versions.push(version);
        return await Promise.resolve(
          new Response(null, { status: version === null ? 400 : 200 })
        );
      },
    });

    const called = await outputOf(server);
    await server.close();

    expect({ called, deletes: seen.deletes, versions }).toStrictEqual({
      called: "failed",
      deletes: ["session-1"],
      versions: ["2025-06-18"],
    });
  });

  it("gives up ending it once its server takes too long to answer", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { server, seen } = olderServer({
      session: "session-1",
      ending: async (request) => await untilAborted(request.signal),
    });
    await server.call("notes.create", {}, {});

    let closed = false;
    const closing = server.close().then(() => {
      closed = true;
    });
    await vi.advanceTimersByTimeAsync(closeTimeoutMs - 1);
    const before = closed;
    await vi.advanceTimersByTimeAsync(1);
    await closing;

    expect({ deletes: seen.deletes, before, after: closed }).toStrictEqual({
      deletes: ["session-1"],
      before: false,
      after: true,
    });
  });
});
