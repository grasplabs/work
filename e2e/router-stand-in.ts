/**
 * The router, as the e2e stack has it: everything the journeys send to
 * the stack's origin (the browser's requests and WebSockets, and the
 * tests' own) goes on to core with the router secret added, as the router
 * adds it (apps/router), its host unchanged. Core runs the release's code,
 * which refuses any request without the secret: letting this machine's
 * requests through without one is a local stack's alone
 * (apps/core/src/router-secret.ts), and no release holds it.
 *
 * Started by Playwright beside the stack (playwright.config.ts), on the
 * checkout's port for the origin (e2e/stack.ts):
 *
 *   node e2e/router-stand-in.ts
 */
import { Agent, createServer, request as forward } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { connect } from "node:net";
import type { Duplex, Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";

import { routerSecretHeader } from "../packages/shared/src/router.ts";
import { corePort, coreRouterSecret, routedCorePort } from "./stack.ts";

const agent = new Agent({ keepAlive: true });

/** The request's headers with the router secret, whatever it sent as one. */
const routedHeaders = (request: IncomingMessage) => ({
  ...request.headers,
  [routerSecretHeader]: coreRouterSecret,
});

/**
 * Passes `from` on to `to`, each end and every byte; when either is gone
 * before the end, or fails, both are destroyed and `gone` runs.
 */
const relay = async (
  from: Readable,
  to: Writable,
  gone: () => void
): Promise<void> => {
  try {
    await pipeline(from, to);
  } catch {
    gone();
  }
};

const answer = (request: IncomingMessage, response: ServerResponse): void => {
  const upstream = forward(
    {
      host: "localhost",
      port: routedCorePort,
      method: request.method,
      path: request.url,
      headers: routedHeaders(request),
      agent,
    },
    (answered) => {
      response.writeHead(answered.statusCode ?? 502, answered.rawHeaders);
      // Either side gone mid-answer takes the other with it.
      void relay(answered, response, () => {
        upstream.destroy();
      });
    }
  );
  // Core unreachable, or gone mid-answer: the browser's answer ends too.
  upstream.on("error", () => {
    if (response.headersSent) {
      response.destroy();
    } else {
      response.writeHead(502).end();
    }
  });
  // The browser gone before its answer ended, core's answer begun or not:
  // the request to core goes too.
  response.on("close", () => {
    if (!response.writableFinished) {
      upstream.destroy();
    }
  });
  // An upload the browser stopped is not passed on as if it were whole.
  void relay(request, upstream, () => {
    upstream.destroy();
  });
};

/** A WebSocket's opening, and every byte after it both ways, as sent. */
const upgrade = (request: IncomingMessage, socket: Duplex, head: Buffer) => {
  const upstream = connect(routedCorePort, "localhost", () => {
    const headers = Object.entries(routedHeaders(request)).flatMap(
      ([name, value]) =>
        (Array.isArray(value) ? value : [value ?? ""]).map(
          (each) => `${name}: ${each}\r\n`
        )
    );
    upstream.write(
      `${request.method} ${request.url} HTTP/1.1\r\n${headers.join("")}\r\n`
    );
    upstream.write(head);
    // Either side gone, or failing, takes the other with it; one that
    // ends passes its end on.
    const bothGone = () => {
      socket.destroy();
      upstream.destroy();
    };
    void relay(upstream, socket, bothGone);
    void relay(socket, upstream, bothGone);
  });
  // Either side failing before core answered the connection.
  upstream.on("error", () => {
    socket.destroy();
  });
  socket.on("error", () => {
    upstream.destroy();
  });
  // The browser gone before core answered the connection.
  socket.on("close", () => {
    upstream.destroy();
  });
};

for (const address of ["127.0.0.1", "::1"]) {
  createServer(answer).on("upgrade", upgrade).listen(corePort, address);
}
