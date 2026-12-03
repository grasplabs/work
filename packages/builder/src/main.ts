/**
 * The builder as a program: an HTTP server on `PORT` (8080, the port the
 * gateway's Durable Object reaches it on in its container) serving
 * server.ts, its packages in `STORE_DIR`, fetched from `PACKAGES_URL`
 * (in the container, the gateway's package store behind the one outbound
 * route it has), each build's own folder in `WORK_DIR`. Where it runs as
 * root (the builder's image), its processes run as `BUILDER_STORE_USER`
 * and `BUILDER_BUILD_USER` (`uid:gid`): the store's, which alone writes
 * the store, and the build's, which reads it. Refuses to start where a
 * `node_modules` above the store could reach into a build; clears what a
 * stopped run left half-made.
 */
import { existsSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";

import type { ChildUser } from "./run.ts";
import { builderServer } from "./server.ts";
import { builderLimits } from "./settings.ts";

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

/** The user `name`'s variable names (`uid:gid`), if it names one. */
const userOf = (name: string): ChildUser | undefined => {
  const [uid, gid] = (process.env[name] ?? "").split(":").map(Number);
  return uid === undefined ||
    gid === undefined ||
    Number.isNaN(uid) ||
    Number.isNaN(gid)
    ? undefined
    : { uid, gid };
};

const workDir = path.resolve(process.env.WORK_DIR ?? os.tmpdir());
rmSync(path.join(storeDir, "work"), { recursive: true, force: true });
for (const name of readdirSync(workDir)) {
  if (name.startsWith("build-")) {
    rmSync(path.join(workDir, name), { recursive: true, force: true });
  }
}

const handle = builderServer({
  storeDir,
  packagesUrl: required("PACKAGES_URL"),
  workDir,
  limits: builderLimits,
  storeUser: userOf("BUILDER_STORE_USER"),
  buildUser: userOf("BUILDER_BUILD_USER"),
});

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
