import { connectErrors } from "@grasp-os/shared/connect";
import {
  errorPayloadSchema,
  internalErrors,
  requestErrors,
} from "@grasp-os/shared/errors";
import { modelErrors } from "@grasp-os/shared/models";
import { rpcArgumentDepth } from "@grasp-os/shared/pages";
import { routerSecretHeader } from "@grasp-os/shared/router";
import type { CoreApi } from "@grasp-os/shared/rpc";
import { boundedRpcTarget } from "@grasp-os/shared/rpc-target";
import { newWebSocketRpcSession } from "capnweb";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { serveRpc, toClientError } from "../src/rpc.ts";
import {
  browserMessageSize,
  coreRpcAccounting,
  isolateRpcHeld,
  signedOutRpcAccounting,
} from "../src/rpc/rpc-target.ts";
import { mockIdp } from "./idp.ts";
import { closeWhenTestEnds } from "./open-sockets.ts";
import { clientOrigin } from "./sign-in-config.ts";
import { signedInWithRole } from "./sign-in.ts";

const idp = mockIdp();

/** Half what a connection that isn't signed in may send at once: what it pushes, piece by piece. */
const piece = "a".repeat(signedOutRpcAccounting.maxMessageBytes / 2);

const anyNumber: unknown = expect.any(Number);

const openRpc = async (headers: HeadersInit) =>
  await exports.default.fetch("https://core/rpc", { headers });

/** Signed out, as an unauthenticated client reaches `CoreRpc`. */
const signedOut: HeadersInit = {
  Upgrade: "websocket",
  Origin: clientOrigin,
  [routerSecretHeader]: env.ROUTER_SECRET,
};

/**
 * A raw connection to `/rpc` that speaks Cap'n Web's messages by hand, as a
 * page someone changed can: `push` sends an expression and gives the export
 * ID it gets (1, 2, ... in order), `pull` asks what one settled as, and
 * `closed` resolves when core ends the session.
 */
const rawRpc = async (headers: HeadersInit) => {
  const response = await openRpc(headers);
  const socket = response.webSocket;
  if (!socket) {
    throw new Error(`Expected a WebSocket, got ${response.status}`);
  }
  const closed = Promise.withResolvers<{ code: number; reason: string }>();
  const settled = new Map<number, (value: unknown) => void>();
  socket.addEventListener("close", (event) => {
    closed.resolve({ code: event.code, reason: event.reason });
  });
  socket.addEventListener("message", (event) => {
    const message: unknown = JSON.parse(String(event.data));
    if (
      Array.isArray(message) &&
      message[0] === "resolve" &&
      typeof message[1] === "number"
    ) {
      settled.get(message[1])?.(message[2]);
    }
  });
  socket.accept();
  // Closed when the test ends, so what it held leaves the isolate's total.
  closeWhenTestEnds(socket);
  let pushed = 0;
  const send = (message: unknown): void => {
    try {
      socket.send(JSON.stringify(message));
    } catch {
      // The session has closed: nothing more to send over it.
    }
  };
  return {
    socket,
    closed: closed.promise,
    push: (expression: unknown): number => {
      send(["push", expression]);
      pushed += 1;
      return pushed;
    },
    pull: async (id: number): Promise<unknown> => {
      const answer = Promise.withResolvers<unknown>();
      settled.set(id, answer.resolve);
      send(["pull", id]);
      return await answer.promise;
    },
    send,
  };
};

/** The reference-expansion probe from GRA-424: a chain of `count` pushes. */
const sendExpansionProbe = (
  connection: Awaited<ReturnType<typeof rawRpc>>,
  count: number
): void => {
  connection.push("x");
  for (let level = 1; level <= count; level += 1) {
    connection.push([
      [
        ["pipeline", level],
        ["pipeline", level],
      ],
    ]);
  }
};

describe("the memory a session spends expanding references", () => {
  it("ends the probe signed out, and other sessions keep working", async () => {
    const probe = await rawRpc(signedOut);
    sendExpansionProbe(probe, 16);
    // The reference to the last push, as a call argument, is what the
    // unbounded session would deep-copy before the method runs.
    probe.push(["pipeline", 0, ["ping"], [["pipeline", 17]]]);

    const end = await probe.closed;
    expect(end.code).toBe(3000);
    expect(end.reason).toContain("expand");

    // The isolate survived: a fresh session still answers.
    const other = await rawRpc(signedOut);
    const pong = await other.pull(other.push(["pipeline", 0, ["ping"], []]));
    expect(pong).toBe("pong");
    other.socket.close();
  });

  it("ends the chain of pushes with no call at all", async () => {
    const probe = await rawRpc(signedOut);
    sendExpansionProbe(probe, 16);

    const end = await probe.closed;
    expect(end.code).toBe(3000);
  });

  it("passes a large but legal value", async () => {
    const { session } = await signedInWithRole(idp, "user");
    const connection = await rawRpc({ ...signedOut, cookie: session });
    // A megabyte of flat data from a signed-in page, far under one message's
    // budget: pushed, then a call that still answers proves the session
    // stayed open.
    connection.push("a".repeat(1024 * 1024));
    const pong = await connection.pull(
      connection.push(["pipeline", 0, ["ping"], []])
    );
    expect(pong).toBe("pong");
    connection.socket.close();
  });

  it("can't be fooled by releasing an export with a zero count", async () => {
    const probe = await rawRpc(signedOut);
    // Build one costly export, then release it with count 0: Cap'n Web keeps
    // it alive, so the session must not treat it as freed. The release is a
    // shape Cap'n Web wouldn't accept, so the session ends.
    probe.send(["push", "x"]);
    probe.send([
      "push",
      [
        [
          ["pipeline", 1],
          ["pipeline", 1],
        ],
      ],
    ]);
    probe.send(["release", 2, 0]);

    const end = await probe.closed;
    expect(end.code).toBe(3000);
  });

  it("ends a message that would parse into millions of tiny nodes", async () => {
    const flood = await rawRpc(signedOut);
    // A single message of nothing but tiny inline nodes: refused from its
    // text before it is parsed, so the parse can't exhaust the isolate.
    flood.push([[Array.from({ length: 400_000 }, () => 0)]]);

    const end = await flood.closed;
    expect(end.code).toBe(3000);

    const other = await rawRpc(signedOut);
    const pong = await other.pull(other.push(["pipeline", 0, ["ping"], []]));
    expect(pong).toBe("pong");
    other.socket.close();
  });

  it("ends a bomb grown from a value the peer would answer itself", async () => {
    const probe = await rawRpc(signedOut);
    // Export 1 holds a stub the peer gave us, and export 2 is a call through
    // it: the peer answers that call with a value of any size, so a copy of
    // export 2 is refused, and the doubling chain built on it can't grow.
    probe.send(["push", ["export", 100]]);
    probe.send(["push", ["pipeline", 1, ["get"], []]]);
    probe.send([
      "push",
      [
        [
          ["pipeline", 2],
          ["pipeline", 2],
        ],
      ],
    ]);

    const end = await probe.closed;
    expect(end.code).toBe(3000);
  });

  it("keeps a session open that passes its own callback and uses the answer", async () => {
    const connection = await rawRpc(signedOut);
    // A call whose argument is the page's own stub, as `watch(callback)` is.
    // The answer is ours, so the page may pull it, call through it and pass
    // it on without the session ending. (`ping` takes no callback; the call
    // is refused as a value calls don't take, and the session goes on.)
    connection.send(["push", ["pipeline", 0, ["ping"], [["export", -1]]]]);
    connection.send(["push", ["pipeline", 0, ["ping"], [["pipeline", 1]]]]);
    connection.send(["push", ["pipeline", 0, ["ping"], []]]);
    const pong = await connection.pull(3);
    expect(pong).toBe("pong");
    connection.socket.close();
  });

  it("ends a session that opens a stream or a pipe", async () => {
    // A browser streams to core only into a stream core gave it, or to pass
    // core one of its own; nothing core serves does either, and a pipe
    // nobody reads keeps buffering. Both end the session.
    const ends = await Promise.all(
      [["stream", "x"], ["pipe"]].map(async (opening) => {
        const connection = await rawRpc(signedOut);
        connection.send(opening);
        const { code } = await connection.closed;
        return code;
      })
    );
    expect(ends).toStrictEqual([3000, 3000]);
  });

  it("ends a session whose unreleased pushes hold too much, and others go on", async () => {
    const { session } = await signedInWithRole(idp, "user");
    const hoarder = await rawRpc({ ...signedOut, cookie: session });
    // 13 MiB strings, never released: Cap'n Web keeps each until released,
    // so a few would hold more than an isolate has. The third is refused.
    const large = "a".repeat(13 * 1024 * 1024);
    for (let i = 0; i < 4; i += 1) {
      hoarder.send(["push", large]);
    }
    const end = await hoarder.closed;
    expect(end.code).toBe(3000);
    expect(end.reason).toContain("expand");

    const other = await rawRpc(signedOut);
    const pong = await other.pull(other.push(["pipeline", 0, ["ping"], []]));
    expect(pong).toBe("pong");
    other.socket.close();
  });

  it("holds a connection that isn't signed in to a little, each message and all it holds", async () => {
    // Nothing a signed-out connection may do needs more than a few bytes.
    const tooLong = await rawRpc(signedOut);
    tooLong.send(["push", "a".repeat(signedOutRpcAccounting.maxMessageBytes)]);
    const hoarder = await rawRpc(signedOut);
    for (
      let held = 0;
      held <= signedOutRpcAccounting.maxSessionBytes;
      held += piece.length
    ) {
      hoarder.send(["push", piece]);
    }
    // Signed in, the same message is taken.
    const { session } = await signedInWithRole(idp, "user");
    const member = await rawRpc({ ...signedOut, cookie: session });
    member.push("a".repeat(signedOutRpcAccounting.maxMessageBytes));
    const [tooLongEnd, hoarderEnd] = await Promise.all([
      tooLong.closed,
      hoarder.closed,
    ]);
    expect({
      tooLong: tooLongEnd.code,
      hoarder: hoarderEnd.code,
      member: await member.pull(member.push(["pipeline", 0, ["ping"], []])),
    }).toStrictEqual({ tooLong: 3000, hoarder: 3000, member: "pong" });
    member.socket.close();
  });

  it("ends a connection that keeps values alive by referring to them and releasing the original", async () => {
    const connection = await rawRpc(signedOut);
    // Push a value, refer to it from a new export, release the original,
    // again and again: each reference keeps its value alive, so it is
    // charged what it keeps, and the connection's budget runs out.
    let id = 0;
    const rounds = (2 * signedOutRpcAccounting.maxSessionBytes) / piece.length;
    for (let round = 0; round < rounds; round += 1) {
      connection.send(["push", `${piece}${round}`]);
      id += 1;
      const original = id;
      connection.send(["push", ["pipeline", original]]);
      id += 1;
      connection.send(["release", original, 1]);
    }
    const end = await connection.closed;
    expect(end.code).toBe(3000);
  });

  it("ends the connection that takes the isolate past what all may hold, and no other", async () => {
    // Each connection holds just under what one that isn't signed in may,
    // in pieces it may send: within its own budget, but together past the
    // isolate's.
    const pieces = signedOutRpcAccounting.maxSessionBytes / piece.length - 1;
    const most = Math.ceil(isolateRpcHeld.limit / (pieces * piece.length)) + 2;
    /** Pushes the connection's share; each piece's export id is 1 up to `pieces`. */
    const pushShare = (connection: Awaited<ReturnType<typeof rawRpc>>) => {
      for (let each = 0; each < pieces; each += 1) {
        connection.push(piece);
      }
    };
    const heldBefore = isolateRpcHeld.held;
    const holding: Awaited<ReturnType<typeof rawRpc>>[] = [];
    let crossed: Awaited<ReturnType<typeof rawRpc>> | undefined;
    for (let count = 0; count < most && crossed === undefined; count += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one connection at a time, so the one that crosses is known
      const connection = await rawRpc(signedOut);
      pushShare(connection);
      // oxlint-disable-next-line no-await-in-loop -- see above
      const settled = await Promise.race([
        connection.pull(connection.push(["pipeline", 0, ["ping"], []])),
        connection.closed.then(() => "ended"),
      ]);
      if (settled === "ended") {
        crossed = connection;
      } else {
        holding.push(connection);
      }
    }
    expect(crossed).toBeDefined();
    expect(holding.length).toBeGreaterThan(1);

    // The connections before it, and a fresh one, still answer.
    const answers = await Promise.all(
      [holding[0], holding.at(-1)].map(async (connection) =>
        connection === undefined
          ? "missing"
          : await connection.pull(
              connection.push(["pipeline", 0, ["ping"], []])
            )
      )
    );
    expect(answers).toStrictEqual(["pong", "pong"]);

    // Releases let go of the isolate's total: a new connection may hold its
    // share where the one that crossed could not.
    for (let id = 1; id <= pieces; id += 1) {
      holding[0]?.send(["release", id, 1]);
      holding[1]?.send(["release", id, 1]);
    }
    const next = await rawRpc(signedOut);
    pushShare(next);
    await expect(
      next.pull(next.push(["pipeline", 0, ["ping"], []]))
    ).resolves.toBe("pong");

    // Closed connections let go of all they held: the isolate's total is
    // back where it started.
    for (const connection of [...holding, next]) {
      connection.socket.close();
    }
    await vi.waitFor(() => {
      expect(isolateRpcHeld.held).toBeLessThanOrEqual(heldBefore);
    });
  });

  it("lets a session hold one large value at a time for as long as it likes", async () => {
    const { session } = await signedInWithRole(idp, "user");
    const connection = await rawRpc({ ...signedOut, cookie: session });
    // The size of a 10 MB upload, pushed and released in turn, five times:
    // more than the session may hold at once, never all at once.
    const upload = ["bytes", "A".repeat(Math.ceil((10 * 1024 * 1024) / 3) * 4)];
    for (let id = 1; id <= 5; id += 1) {
      connection.send(["push", upload]);
      connection.send(["release", id, 1]);
    }
    connection.send(["push", ["pipeline", 0, ["ping"], []]]);
    await expect(connection.pull(6)).resolves.toBe("pong");
    connection.socket.close();
  });
});

/** What `spy` logged as `event` for the connection `connectionRequestId`. */
const linesOf = (
  spy: { mock: { calls: unknown[][] } },
  event: string,
  connectionRequestId: string
): Record<string, unknown>[] =>
  spy.mock.calls
    .map(([fields]) => fields)
    .filter(
      (fields): fields is Record<string, unknown> =>
        typeof fields === "object" &&
        fields !== null &&
        Reflect.get(fields, "event") === event &&
        Reflect.get(fields, "connectionRequestId") === connectionRequestId
    );

describe("Cap'n Web RPC", () => {
  it("answers ping over a WebSocket", async () => {
    const response = await openRpc({
      Upgrade: "websocket",
      // The deployment's own page, from its sign-in config.
      Origin: clientOrigin,
      [routerSecretHeader]: env.ROUTER_SECRET,
    });
    expect(response.status).toBe(101);
    const socket = response.webSocket;
    if (!socket) {
      throw new Error("Expected a WebSocket");
    }
    socket.accept();
    closeWhenTestEnds(socket);

    const core = newWebSocketRpcSession<CoreApi>(socket);
    try {
      await expect(core.ping()).resolves.toBe("pong");
    } finally {
      core[Symbol.dispose]();
    }
  });

  it("logs how a connection closed and how long it was open, without its reason", async () => {
    const logged = vi.spyOn(console, "info");
    onTestFinished(() => {
      logged.mockRestore();
    });
    const response = await openRpc(signedOut);
    const socket = response.webSocket;
    if (!socket) {
      throw new Error("Expected a WebSocket");
    }
    socket.accept();
    closeWhenTestEnds(socket);
    socket.close(4321, "the tab went away");
    const closedLine = () =>
      logged.mock.calls
        .map(([fields]: unknown[]) => fields)
        .find(
          (fields) =>
            typeof fields === "object" &&
            fields !== null &&
            Reflect.get(fields, "event") === "rpc.closed" &&
            Reflect.get(fields, "connectionRequestId") ===
              response.headers.get("x-request-id")
        );
    await vi.waitFor(() => {
      expect(closedLine()).toBeDefined();
    });
    expect(closedLine()).toStrictEqual({
      event: "rpc.closed",
      connectionRequestId: response.headers.get("x-request-id"),
      ended: "closed",
      code: 4321,
      wasClean: "true",
      ageMs: anyNumber,
    });
  });

  it.each([
    { order: "errors, then closes", closes: true },
    { order: "errors and never closes", closes: false },
  ])(
    "logs a socket that drops while a call runs as ended, once, and never as failed calls: $order",
    async ({ closes }) => {
      const failed = vi.spyOn(console, "error");
      const info = vi.spyOn(console, "info");
      onTestFinished(() => {
        failed.mockRestore();
        info.mockRestore();
      });
      // A call whose answer holds a function, as a follow's way to stop
      // does, still running when the socket drops. Bounded as core's
      // targets are, without their generated parameter names.
      const answer = Promise.withResolvers<{ stop: () => null }>();
      class Api extends boundedRpcTarget({
        depth: rpcArgumentDepth,
        size: browserMessageSize,
      }) {
        // oxlint-disable-next-line class-methods-use-this -- Cap'n Web calls prototype methods only
        async follow(): Promise<{ stop: () => null }> {
          return await answer.promise;
        }

        // oxlint-disable-next-line class-methods-use-this -- Cap'n Web calls prototype methods only
        ping(): string {
          return "pong";
        }
      }
      const { 0: client, 1: server } = new WebSocketPair();
      server.accept();
      client.accept();
      closeWhenTestEnds(client);
      serveRpc(server, new Api(), coreRpcAccounting, "dropped-socket");
      const serverClosed = Promise.withResolvers<CloseEvent>();
      server.addEventListener("close", (event) => {
        serverClosed.resolve(event);
      });
      const page = newWebSocketRpcSession<Api>(client);
      onTestFinished(() => {
        page[Symbol.dispose]();
      });
      // Asked for, as a page awaits it, so core sends its answer once it
      // has one; the session ends before it does.
      const following = page
        .follow()
        .then(() => "answered")
        .catch(() => "ended");
      // Answered after the page asked for the follow's answer: core is
      // waiting on it.
      await expect(page.ping()).resolves.toBe("pong");

      // The tab is killed: the socket errors, and may close after.
      server.dispatchEvent(new Event("error"));
      answer.resolve({ stop: () => null });
      if (closes) {
        client.close(1001, "Going away");
      }
      // The page learns its session ended once core's answer to the
      // follow has been tried.
      await expect(following).resolves.toBe("ended");
      if (closes) {
        await serverClosed.promise;
      }

      expect({
        ended: linesOf(info, "rpc.closed", "dropped-socket").map(
          (line) => line.ended
        ),
        failed: linesOf(failed, "rpc.failed", "dropped-socket"),
      }).toStrictEqual({ ended: ["failed"], failed: [] });
    }
  );

  it("asks for a WebSocket upgrade on a plain request", async () => {
    const response = await openRpc({ [routerSecretHeader]: env.ROUTER_SECRET });
    expect(response.status).toBe(426);
    expect(response.headers.get("Upgrade")).toBe("websocket");
    const error = errorPayloadSchema.parse(await response.json());
    expect(error.code).toBe("request.upgrade_required");
  });

  it("won't open a session without the router secret", async () => {
    const response = await openRpc({ Upgrade: "websocket" });
    expect(response.status).toBe(403);
    expect(response.webSocket).toBeNull();
  });
});

describe("errors sent to the client", () => {
  it("replaces an unexpected error, keeping only the request ID", () => {
    const cause = new Error("Bucket grasp-internal unreachable");
    const sent = toClientError(cause, "request-1");

    expect(internalErrors.codeOf(sent)).toBe("internal.unexpected");
    expect(sent?.message).not.toContain("grasp-internal");
    expect(sent?.stack).toBeUndefined();
    expect(sent).toMatchObject({ details: { requestId: "request-1" } });
  });

  it("sends an expected error of any family as it is", () => {
    for (const expected of [
      requestErrors.create("request.forbidden"),
      modelErrors.create("model.not_allowed"),
      connectErrors.create("connect.invalid"),
    ]) {
      expect(toClientError(expected, "request-1")).toBeUndefined();
    }
  });
});
