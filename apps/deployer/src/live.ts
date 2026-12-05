/**
 * How staff's open pages hear that something changed, so they read it
 * again (the admin's src/admin/live.tsx) and never poll: one object,
 * `AdminLive`, holds every open page's WebSocket, hibernating between
 * notices, and tells each the topic of a change, nothing more:
 * `org:<clientId>` for one organization, `platform` for the rest. No
 * data goes over the socket, so a page reads what changed as it reads
 * anything, through the deployer's server functions, past its Access check.
 *
 * It lives here, beside the pipeline whose writes most notices are of.
 * The admin forwards a page's socket to it through its binding
 * (src/deployer.ts, `fetch`), with the staff member's Access token, which
 * is verified again here, and tells it of its own writes the same way
 * (`notify`). The admin binds the deployer and never the reverse, so the
 * two deploy one after the other, with no binding cycle.
 *
 * A notice is sent after the write it is of (src/db/act.ts), never from
 * inside its batch, and never waited on: a notice that fails changes
 * nothing, and the page reads again when its socket opens again.
 */
import { devStaff, staffOfToken } from "@grasp-os/shared/deployer/access-token";
import { loopbackHosts } from "@grasp-os/shared/router";
import { DurableObject, env, waitUntil } from "cloudflare:workers";

/** Where a page opens its socket. */
const livePath = "/live";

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
 * or, without one, the platform: never failing.
 */
export const tellPages = async (clientId?: string | null): Promise<void> => {
  const topic =
    clientId === undefined || clientId === null
      ? "platform"
      : `org:${clientId}`;
  try {
    await liveObject().notify(topic);
  } catch {
    // Told nothing: its pages read again when their sockets reopen.
  }
};

/** `tellPages`, not waited on: after a write of the deployer's own. */
export const notifyChange = (clientId?: string | null): void => {
  waitUntil(tellPages(clientId));
};

/**
 * A page's socket, as the admin forwards it past its own Access check and
 * origin check (its src/live.ts): only a WebSocket upgrade to `/live`
 * whose Access token, which Access put on the page's request, verifies
 * here too, for the admin's pages (never its MCP's). Anything else is
 * refused, and everything while the development identity is set for a
 * page anywhere but this machine, as the admin's gate refuses (its
 * src/access.ts).
 */
export const liveSocket = async (
  request: Request,
  accessEnv: Env
): Promise<Response> => {
  const url = new URL(request.url);
  const token = request.headers.get("cf-access-jwt-assertion") ?? "";
  if (
    (devStaff(accessEnv) !== null && !loopbackHosts.has(url.hostname)) ||
    url.pathname !== livePath ||
    request.headers.get("upgrade") !== "websocket" ||
    (await staffOfToken(token, accessEnv, ["pages"])) === null
  ) {
    return new Response("Forbidden", { status: 403 });
  }
  return await liveObject().fetch(request);
};
