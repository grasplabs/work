import { z } from "zod";

import {
  acceptWatcher,
  personWatcherSchema,
  sendFrame,
  watchersOf,
} from "../rpc/socket-watchers.ts";

// The connections that follow an App's live queries, as its own object
// (app.ts) knows them: each connection of a person's that follows a query
// of the App (apps/pages/query-subscriptions.ts) holds a socket core's Worker
// opened to the object (rpc/upstream.ts), which hibernates with it
// (rpc/socket-watchers.ts), so an App with pages open and nothing happening
// costs nothing. The object tells each, over its socket, when their role in
// the App may have dropped (a revocation: permissions/access-revocations.ts),
// when another of its versions was made current, and when its runs or their
// decisions changed (run-changes.ts); the connection looks again as its
// person, and nothing of the App goes with a telling. Threat model, and how
// each is closed:
//
// - A telling missed while a socket was down (the object reset, a deploy):
//   core opens the socket again and makes up for every kind of telling as
//   it opens (apps/pages/query-subscriptions.ts `#follow`), so nothing is
//   missed and nothing durable is needed here.
// - A telling forged, late or twice: it only makes the connection look
//   again; the person's session and role decide.
// - Pages gone without a word fill the object: a socket whose Worker is gone
//   is closed by the runtime, and each person holds at most
//   `followersPerPerson` sockets here; past it, the newcomer is refused and
//   nothing is let go of for it (letting a person's oldest go would have
//   their tabs displace each other's for ever).
// - Telling leaks data: a telling names only what kind of change it was.

/**
 * Most sockets of one person's that follow the App at once: one per open
 * tab of the App's pages, so this only bounds what a page that follows
 * over and over leaves here.
 */
const followersPerPerson = 64;

/** The tag of a follower's socket of `personId`'s. */
const personTag = (personId: string): string => `p:${personId}`;

/** What a follower is told: which kinds of change it should look at again. */
export const appToldSchema = z.object({
  revoked: z.literal(true).optional(),
  runsChanged: z.literal(true).optional(),
  versionChanged: z.literal(true).optional(),
  decisionsChanged: z.literal(true).optional(),
});

/** A telling: which kinds of change to look at again. */
export type AppTold = z.infer<typeof appToldSchema>;

/** The address core opens a follower's socket at, for a connection of `personId`'s. */
export const appFollowUrl = (personId: string): string =>
  `https://app/follow?${new URLSearchParams({ person: personId }).toString()}`;

/**
 * Accepts core's socket for a connection of the person `request` names
 * (`appFollowUrl`) that follows the App's live queries. Answers the
 * upgrade, or a 400 for a request that isn't one, or a 429 past the
 * person's bound.
 */
export const acceptAppFollower = (
  ctx: DurableObjectState,
  request: Request
): Response => {
  const url = new URL(request.url);
  const personId = url.searchParams.get("person");
  if (
    request.headers.get("Upgrade")?.toLowerCase() !== "websocket" ||
    url.pathname !== "/follow" ||
    personId === null ||
    personId === ""
  ) {
    return new Response(null, { status: 400 });
  }
  const tag = personTag(personId);
  if (ctx.getWebSockets(tag).length >= followersPerPerson) {
    return new Response(null, { status: 429 });
  }
  return acceptWatcher(ctx, { personId }, [tag], tag).response;
};

/**
 * Tells the followers of `personIds` (everyone's, when `null`) `told`.
 * Returns how many sockets it told.
 */
export const tellAppFollowers = (
  ctx: DurableObjectState,
  told: AppTold,
  personIds: readonly string[] | null
): number => {
  // Every follower carries only its person, which telling everyone needs
  // not read back.
  const sockets =
    personIds === null
      ? ctx
          .getWebSockets()
          .filter((socket) => socket.readyState === WebSocket.OPEN)
      : personIds.flatMap((personId) =>
          watchersOf(ctx, personWatcherSchema, personTag(personId)).map(
            ({ socket }) => socket
          )
        );
  for (const socket of sockets) {
    sendFrame(socket, told);
  }
  return sockets.length;
};
