/**
 * The router, as the e2e stack has it: everything the journeys send to
 * the stack's origin (the browser's requests and WebSockets, and the
 * tests' own) goes on to core with the router secret added, as the router
 * adds it (apps/router), its host unchanged. Core runs the release's code,
 * which refuses any request without the secret: letting this machine's
 * requests through without one is a local stack's alone
 * (apps/core/src/router-secret.ts), and no release holds it.
 *
 * It answers over HTTPS with HTTP/2, as Cloudflare answers a client's
 * origin, with the stack's own certificate (`originCertificate`,
 * e2e/stack.ts): over HTTP/1.1 a browser loads at most 6 files from an
 * origin at once, and a first load of the web app is about 185 of them. On
 * a stack busy building another test's App, its requests reached core
 * seconds late, queued 6 at a time, and a page missed its test's wait
 * (December 2026). Core (workerd) speaks only HTTP/1.1: the requests go
 * on to it over a connection each, all at once. WebSockets open over
 * HTTP/1.1, which this answers too: it doesn't offer them over HTTP/2
 * (RFC 8441), so browsers don't ask for that.
 *
 * Started by Playwright beside the stack (playwright.config.ts), on the
 * checkout's port for the origin (e2e/stack.ts):
 *
 *   node e2e/router-stand-in.ts
 */
import { Agent, request as forward } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createSecureServer } from "node:http2";
import type { Http2ServerRequest, Http2ServerResponse } from "node:http2";
import { connect } from "node:net";
import type { Duplex, Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";

import { routerSecretHeader } from "../packages/shared/src/router.ts";
import {
  corePort,
  coreRouterSecret,
  originCertificate,
  routedCorePort,
} from "./stack.ts";

const agent = new Agent({ keepAlive: true });

/**
 * The request's headers as HTTP/1.1 has them, with the router secret,
 * whatever it sent as one: HTTP/2's pseudo-headers (`:path` and the rest)
 * dropped, and its `:authority` the host.
 */
const routedHeaders = (request: IncomingMessage | Http2ServerRequest) => {
  const headers = Object.fromEntries(
    Object.entries(request.headers).filter(([name]) => !name.startsWith(":"))
  );
  const authority = request.headers[":authority"];
  return {
    ...headers,
    host:
      request.headers.host ??
      (typeof authority === "string" ? authority : undefined),
    [routerSecretHeader]: coreRouterSecret,
  };
};

/**
 * Headers that belong to one connection, not to the answer (RFC 9110,
 * section 7.6.1), which HTTP/2 refuses outright (RFC 9113, section
 * 8.2.2): core's connection to here keeps them.
 */
const connectionHeaders = new Set([
  "connection",
  "keep-alive",
  "proxy-connection",
  "transfer-encoding",
  "upgrade",
]);

/** Core's answer's headers, as it sent them, but its connection's. */
const answerHeaders = (answered: IncomingMessage): string[] => {
  const pairs = answered.rawHeaders.flatMap((value, index, all) =>
    index % 2 === 0 ? [[value, all[index + 1] ?? ""] as const] : []
  );
  return pairs
    .filter(([name]) => !connectionHeaders.has(name.toLowerCase()))
    .flat();
};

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

/**
 * The browser's answer, over HTTP/1.1 (`ServerResponse`) or HTTP/2
 * (`Http2ServerResponse`): what this uses, which both have.
 */
type Answer = Writable &
  Pick<ServerResponse | Http2ServerResponse, "headersSent"> & {
    writeHead: (status: number, headers?: string[]) => unknown;
  };

const answer = (
  request: IncomingMessage | Http2ServerRequest,
  response: Answer
): void => {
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
      response.writeHead(answered.statusCode ?? 502, answerHeaders(answered));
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
      response.writeHead(502);
      response.end();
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

const { key, cert } = originCertificate();
for (const address of ["127.0.0.1", "::1"]) {
  createSecureServer({ key, cert, allowHTTP1: true }, answer)
    .on("upgrade", upgrade)
    .listen(corePort, address);
}
