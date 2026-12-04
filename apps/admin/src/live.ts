/**
 * Where staff's open pages hear what changed (src/admin/live.tsx): their
 * sockets are held by the deployer's `AdminLive` (its src/live.ts),
 * beside the pipeline whose writes most notices are of. The admin passes
 * a page's socket on to it through its binding, past the Access check
 * (src/server.ts), with the Access token on the page's request, which the
 * deployer verifies again; and tells it of the admin's own writes
 * (src/db/act.ts).
 */
import "@tanstack/react-start/server-only";
import { env, waitUntil } from "cloudflare:workers";

import { deployer } from "./deployer.ts";

/** Where a page opens its socket. */
export const livePath = "/live";

/**
 * Tells every open page that what organization `clientId` shows changed,
 * or, without one, the platform: not waited on, and never failing.
 */
export const notifyChange = (clientId?: string | null): void => {
  waitUntil(
    (async () => {
      try {
        await deployer(env).notify(clientId ?? null);
      } catch {
        // Told nothing: its pages read again when their sockets reopen.
      }
    })()
  );
};

/**
 * A page's socket, past the Access check: only a WebSocket upgrade from
 * the admin's own origin, as a page opens it, so no other site can open
 * one on staff's behalf; passed on to the deployer, which holds it.
 */
export const liveSocket = async (request: Request): Promise<Response> => {
  if (
    request.headers.get("upgrade") !== "websocket" ||
    request.headers.get("origin") !== new URL(request.url).origin
  ) {
    return new Response("Forbidden", { status: 403 });
  }
  return await env.DEPLOYER.fetch(request);
};
