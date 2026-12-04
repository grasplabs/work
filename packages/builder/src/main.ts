/**
 * The builder as a program: an HTTP server on `PORT` (8080, the port the
 * gateway's Durable Object reaches it on in its container) serving
 * server.ts, its packages in `STORE_DIR`, fetched from `PACKAGES_URL`
 * (in the container, the gateway's package store behind the one outbound
 * route it has), each build's own folder in `WORK_DIR`. Where it runs as
 * root (the builder's image), its processes run as `BUILDER_STORE_USER`
 * and `BUILDER_BUILD_USER` (`uid:gid`): the store's, which alone writes
 * the store, and the build's, which reads it; as root without both, it
 * refuses to start. Refuses to start where a `node_modules` above the
 * store could reach into a build; moves aside what a stopped run left
 * half-made, deleted in the background (discard.ts). Where the host runs
 * out of memory, its kernel kills a build's process, never the server.
 */
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";

import { discard } from "./discard.ts";
import { childUsersOf } from "./run.ts";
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

const { storeUser, buildUser } = childUsersOf(process.env, process.getuid?.());

// The server the kernel never picks when memory runs out; each build's
// process sets its own the other way (child.ts). Lowering it takes root:
// elsewhere it stays as it is.
try {
  writeFileSync("/proc/self/oom_score_adj", "-1000");
} catch {
  // Not Linux, or not root.
}

const workDir = path.resolve(process.env.WORK_DIR ?? os.tmpdir());
await discard(
  path.join(storeDir, "work"),
  path.join(storeDir, "trash"),
  storeUser
);
for (const name of readdirSync(workDir)) {
  if (name.startsWith("build-")) {
    // oxlint-disable-next-line no-await-in-loop -- one rename after another
    await discard(
      path.join(workDir, name),
      path.join(workDir, "trash"),
      buildUser
    );
  }
}

// Exits, its requests answered, where the disk stays low with nothing to
// clear: its container starts again on a fresh disk, or its supervisor
// starts it again on-prem.
/** What exits it, set once its server listens. */
const stop: { now?: () => void } = {};
const handle = builderServer({
  storeDir,
  packagesUrl: required("PACKAGES_URL"),
  workDir,
  limits: builderLimits,
  storeUser,
  buildUser,
  onExhausted: () => {
    stop.now?.();
  },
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
stop.now = () => {
  server.close(() => {
    process.exit(0);
  });
};
server.listen(Number(process.env.PORT ?? "8080"), "0.0.0.0");
