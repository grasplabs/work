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
 *
 * Its HTTP server (`createBuilderHttpServer`) passes each answer on as it
 * streams, and starts only when this file is the program.
 */
import { existsSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { ReadableStream as NodeReadableStream } from "node:stream/web";

import { builderServer } from "./server.ts";
import { builderLimits } from "./settings.ts";

/** A handler's answer to `incoming`, passed on as it streams: never held whole here. */
const answer = async (
  handle: (request: Request) => Promise<Response>,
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
  // No body. In Node every body is Node's own stream, which the DOM's
  // types don't say.
  if (!(response.body instanceof NodeReadableStream)) {
    outgoing.end();
    return;
  }
  try {
    // As a Node stream, which cancels the answer as soon as its reader
    // goes, not at its next part.
    await pipeline(Readable.fromWeb(response.body), outgoing);
  } catch {
    // The reader went, or the answer failed part-way: the connection is
    // cut, so the reader never takes a part of it for the whole.
  }
};

/** An HTTP server for `handle`, a request's body held to `requestBytes`, each answer passed on as it streams. */
export const createBuilderHttpServer = (
  handle: (request: Request) => Promise<Response>,
  requestBytes: number
): Server =>
  createServer((incoming, outgoing) => {
    const parts: Buffer[] = [];
    let size = 0;
    incoming.on("data", (part: Buffer) => {
      size += part.byteLength;
      if (size > requestBytes) {
        outgoing.writeHead(413).end();
        incoming.destroy();
        return;
      }
      parts.push(part);
    });
    incoming.on("end", () => {
      void answer(handle, incoming, outgoing, Buffer.concat(parts));
    });
  });

const required = (name: string): string => {
  const value = process.env[name];
  if (value === undefined || value === "") {
    throw new Error(`${name} is not set`);
  }
  return value;
};

if (import.meta.main) {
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
  createBuilderHttpServer(
    builderServer({
      workDir,
      packagesUrl: required("PACKAGES_URL"),
      limits: builderLimits,
    }),
    builderLimits.requestBytes
  ).listen(Number(process.env.PORT ?? "8080"), "0.0.0.0");
}
