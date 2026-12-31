/**
 * What the supervisor answers core on its socket: calls and sessions, how a
 * session ended or that it is over, the package files core stores, and
 * whether the pool is well.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Socket } from "node:net";

import { parsedAs, readBytes, refusal, send } from "./http.ts";
import type { SandboxPool } from "./pool.ts";
import { filesAsked, filesLinked, maxFileBytes } from "./store.ts";

/** The most bytes core's list of a call's package files may have. */
const maxListBytes = 1024 * 1024;

/** Relays one session; a failure of the supervisor closes it. */
export const relaySession = async (
  pool: SandboxPool,
  request: IncomingMessage,
  client: Socket,
  head: Buffer
): Promise<void> => {
  try {
    await pool.session(request, client, head);
  } catch {
    client.destroy();
  }
};

/** Answers core's requests of the package-file store: which files it lacks, a file to keep, and a session's files to link. */
const answerStore = async (
  pool: SandboxPool,
  pathname: string,
  request: IncomingMessage,
  response: ServerResponse
): Promise<boolean> => {
  if (pathname === "/files" && request.method === "POST") {
    const asked = parsedAs(filesAsked, await readBytes(request, maxListBytes));
    if (asked === undefined) {
      send(response, 400, refusal("The list of files isn't one."));
    } else {
      const missing = pool.store.missing(asked.map(({ sha256 }) => sha256));
      send(response, 200, JSON.stringify({ missing }));
    }
    return true;
  }
  const stored = /^\/files\/(?<sha256>[0-9a-f]{64})$/u.exec(pathname)?.groups
    ?.sha256;
  if (stored !== undefined && request.method === "PUT") {
    const size = Number(request.headers["content-length"]);
    if (!Number.isInteger(size) || size < 0 || size > maxFileBytes) {
      send(response, 413, refusal("The file is too large."));
      request.resume();
      return true;
    }
    const outcome = await pool.store.put(stored, size, request);
    if (outcome === "stored") {
      send(response, 200, "{}");
    } else if (outcome === "changed") {
      send(response, 422, refusal("The file isn't the bytes it was named by."));
    } else if (outcome === "full") {
      send(response, 503, refusal("The sandbox's file store is full."));
    } else {
      send(response, 503, refusal("The sandbox couldn't store the file."));
    }
    return true;
  }
  const linkTo = /^\/link\/(?<id>[^/]+)$/u.exec(pathname)?.groups?.id;
  if (linkTo !== undefined && request.method === "POST") {
    const wanted = parsedAs(
      filesLinked,
      await readBytes(request, maxListBytes)
    );
    if (wanted === undefined) {
      send(response, 400, refusal("The list of files isn't one."));
    } else {
      send(response, pool.link(linkTo, wanted), "{}");
    }
    return true;
  }
  return false;
};

/** Where core says a session is over: `/cancel/<id>` or `/end/<id>`. */
const sessionEnding = /^\/(?<how>cancel|end)\/(?<id>[^/]+)$/u;

/** Answers one request to the supervisor. */
export const answerRequest = async (
  pool: SandboxPool,
  request: IncomingMessage,
  response: ServerResponse
): Promise<void> => {
  const { pathname } = new URL(request.url ?? "/", "http://sandbox");
  if (pathname === "/health" && request.method === "GET") {
    const { health } = pool;
    send(
      response,
      health.status === "down" ? 503 : 200,
      JSON.stringify(health)
    );
    return;
  }
  const verdictOf = /^\/verdict\/(?<id>[^/]+)$/u.exec(pathname)?.groups?.id;
  if (verdictOf !== undefined && request.method === "GET") {
    const { status, body } = pool.verdictAnswer(verdictOf);
    send(response, status, JSON.stringify(body));
    return;
  }
  // Core gave up on a session (`cancel`), or is done with it (`end`).
  const ending = sessionEnding.exec(pathname)?.groups;
  if (ending?.id !== undefined && request.method === "POST") {
    const found =
      ending.how === "cancel" ? pool.cancel(ending.id) : pool.finish(ending.id);
    send(response, found ? 200 : 404, "{}");
    request.resume();
    return;
  }
  try {
    if (await answerStore(pool, pathname, request, response)) {
      return;
    }
  } catch {
    send(response, 500, refusal("The supervisor failed."));
    return;
  }
  if (pathname !== "/call" || request.method !== "POST") {
    send(response, 404, refusal("Not found."));
    request.resume();
    return;
  }
  try {
    await pool.call(request, response);
  } catch {
    send(response, 500, refusal("The supervisor failed."));
  }
};
