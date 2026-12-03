/**
 * The builder as a program: an HTTP server on `PORT` (8080, the port the
 * gateway's Durable Object reaches it on in its container) serving
 * server.ts, its packages in `STORE_DIR`, fetched from `PACKAGES_URL`
 * (in the container, the gateway's package store behind the one outbound
 * route it has). Refuses to start where a `node_modules` above the store
 * could reach into a build.
 */
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";

import { builderServer } from "./server.ts";
import { builderLimits } from "./settings.ts";
import { storeAt } from "./store.ts";

const required = (name: string): string => {
  const value = process.env[name];
  if (value === undefined || value === "") {
    throw new Error(`${name} is not set`);
  }
  return value;
};

const storeDir = path.resolve(required("STORE_DIR"));
for (let dir = path.dirname(storeDir); ; dir = path.dirname(dir)) {
  if (existsSync(path.join(dir, "node_modules"))) {
    throw new Error(
      `${dir} has a node_modules folder, which builds in ${storeDir} would reach`
    );
  }
  if (dir === path.dirname(dir)) {
    break;
  }
}

const handle = builderServer(storeAt(storeDir, required("PACKAGES_URL")));

/** One request, its body read whole, answered by the handler. */
const answer = async (
  incoming: IncomingMessage,
  outgoing: ServerResponse,
  body: Buffer
): Promise<void> => {
  try {
    const response = await handle(
      new Request(`http://builder${incoming.url ?? "/"}`, {
        method: incoming.method,
        headers: Object.entries(incoming.headers).flatMap(([name, value]) =>
          typeof value === "string" ? [[name, value]] : []
        ),
        body:
          incoming.method === "GET" || incoming.method === "HEAD"
            ? undefined
            : new Uint8Array(body),
      })
    );
    const bytes = new Uint8Array(await response.arrayBuffer());
    outgoing.writeHead(
      response.status,
      Object.fromEntries(response.headers.entries())
    );
    outgoing.end(bytes);
  } catch {
    outgoing.writeHead(500).end();
  }
};

createServer((incoming, outgoing) => {
  const parts: Buffer[] = [];
  let size = 0;
  incoming.on("data", (part: Buffer) => {
    size += part.byteLength;
    if (size > builderLimits.requestBytes) {
      outgoing.writeHead(413).end();
      incoming.destroy();
      return;
    }
    parts.push(part);
  });
  incoming.on("end", () => {
    void answer(incoming, outgoing, Buffer.concat(parts));
  });
}).listen(Number(process.env.PORT ?? "8080"), "0.0.0.0");
