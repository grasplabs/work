/**
 * How staff's open pages hear that something changed, so they read it
 * again (src/admin/live.tsx) and never poll: one object, `AdminLive`,
 * holds every open page's WebSocket, hibernating between notices, and
 * tells each the topic of a change, nothing more: `org:<clientId>` for
 * one organization, `platform` for the rest. No data goes over the
 * socket, so a page reads what changed as it reads anything, through its
 * server functions, past the Access check.
 *
 * A notice is sent after the write it is of (src/db/act.ts), never from
 * inside its batch, and never waited on: a notice that fails changes
 * nothing, and the page reads again when its socket opens again.
 */
import "@tanstack/react-start/server-only";
import { DurableObject, env, waitUntil } from "cloudflare:workers";

/** Where a page opens its socket. */
export const livePath = "/live";

/**
 * How long a socket is kept: past it, the next notice closes it and its
 * page opens it again through Access, which refuses staff whose access
 * ended meanwhile.
 */
const keptMs = 60 * 60 * 1000;

export class AdminLive extends DurableObject<Env> {
  /** Takes a page's socket, held while the object hibernates. */
  override fetch(): Response {
    const { 0: page, 1: held } = new WebSocketPair();
    this.ctx.acceptWebSocket(held);
    held.serializeAttachment(Date.now() + keptMs);
    return new Response(null, { status: 101, webSocket: page });
  }

  /** Tells every open page `topic`. */
  notify(topic: string): void {
    for (const socket of this.ctx.getWebSockets()) {
      try {
        if (Number(socket.deserializeAttachment()) < Date.now()) {
          socket.close(1000, "Open it again");
        } else {
          socket.send(topic);
        }
      } catch {
        // A socket closing as this runs: its page reads again on reopening.
      }
    }
  }

  /** A page says nothing over its socket: one that does is closed. */
  // oxlint-disable-next-line class-methods-use-this -- the runtime's hook
  override webSocketMessage(socket: WebSocket): void {
    socket.close(1008, "Pages only listen");
  }
}

/** The one object every page's socket is held in, in the EU unless turned off. */
const liveObject = (): DurableObjectStub<AdminLive> => {
  const namespace =
    env.DURABLE_OBJECT_JURISDICTION === "none"
      ? env.ADMIN_LIVE
      : env.ADMIN_LIVE.jurisdiction("eu");
  return namespace.get(namespace.idFromName("live"));
};

/**
 * Tells every open page that what organization `clientId` shows changed,
 * or, without one, the platform: not waited on, and never failing.
 */
export const notifyChange = (clientId?: string | null): void => {
  const topic =
    clientId === undefined || clientId === null
      ? "platform"
      : `org:${clientId}`;
  waitUntil(
    (async () => {
      try {
        await liveObject().notify(topic);
      } catch {
        // Told nothing: its pages read again when their sockets reopen.
      }
    })()
  );
};

/**
 * A page's socket, past the Access check (src/server.ts): only a
 * WebSocket upgrade from the admin's own origin, as a page opens it, so
 * no other site can open one on staff's behalf.
 */
export const liveSocket = async (request: Request): Promise<Response> => {
  if (
    request.headers.get("upgrade") !== "websocket" ||
    request.headers.get("origin") !== new URL(request.url).origin
  ) {
    return new Response("Forbidden", { status: 403 });
  }
  return await liveObject().fetch(request);
};
