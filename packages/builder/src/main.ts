/**
 * The builder as a program: an HTTP server on `PORT` (8080, the port the
 * gateway's Durable Object reaches it on in its container) serving
 * server.ts, each build's own folder in `WORK_DIR`, its packages fetched
 * from `PACKAGES_URL` (in the container, the gateway's package store
 * behind the one outbound route it has; on-prem, the registry or a
 * mirror). It needs no root. Refuses to start where a `node_modules` above
 * `WORK_DIR` could reach into a build; deletes what builds of a run before
 * left behind (on-prem, where it runs for good). `WORK_DIR` is the
 * builder's alone, on a volume of its own: a build too large for it is
 * refused as too large.
 */
import { existsSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { pipeline } from "node:stream/promises";

import { builderServer } from "./server.ts";
import { builderLimits } from "./settings.ts";

const required = (name: string): string => {
  const value = process.env[name];
  if (value === undefined || value === "") {
    throw new Error(`${name} is not set`);
  }
  return value;
};

const workDir = path.resolve(required("WORK_DIR"));
for (let dir = path.dirname(workDir); ; dir = path.dirname(dir)) {
  if (existsSync(path.join(dir, "node_modules"))) {
    throw new Error(
      `${dir} has a node_modules folder, which builds in ${workDir} would reach`
    );
  }
  if (dir === path.dirname(dir)) {
    break;
  }
}
for (const name of readdirSync(workDir)) {
  if (name.startsWith("build-")) {
    rmSync(path.join(workDir, name), { recursive: true, force: true });
  }
}

const handle = builderServer({
  workDir,
  packagesUrl: required("PACKAGES_URL"),
  limits: builderLimits,
});

/** The handler's answer to `incoming`, passed on as it streams: never held whole here. */
const answer = async (
  incoming: IncomingMessage,
  outgoing: ServerResponse,
  body: Buffer
): Promise<void> => {
  let response: Response;
  try {
    response = await handle(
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
  } catch {
    outgoing.writeHead(500).end();
    return;
  }
  outgoing.writeHead(
    response.status,
    Object.fromEntries(response.headers.entries())
  );
  if (response.body === null) {
    outgoing.end();
    return;
  }
  try {
    await pipeline(response.body, outgoing);
  } catch {
    // The reader went, or the answer failed part-way: the connection is
    // cut, so the reader never takes a part of it for the whole.
  }
};

const server = createServer((incoming, outgoing) => {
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
});
server.listen(Number(process.env.PORT ?? "8080"), "0.0.0.0");
