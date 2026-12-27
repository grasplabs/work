import { z } from "zod";

import {
  acceptWatcher,
  makeRoom,
  personWatcherSchema,
  sendFrame,
  watchersOf,
} from "../rpc/socket-watchers.ts";

// The pages that follow one run as it goes (its page, a test of the
// draft), held by the run's own object (run-object.ts). Each is a socket
// core's Worker opened to it (rpc/upstream.ts, workflow-resources-rpc.ts),
// which hibernates with the object (rpc/socket-watchers.ts): a run that
// waits, with pages open on it, costs nothing. After each change of the
// run, whatever made it (a step, a wait, its end, core's record of it
// caught up), each page is told that it changed, and reads it again as
// its person, under the rules every read of a run has. Threat model, and
// how each is closed:
//
// - Telling leaks the run: a telling is an empty frame. What the run did
//   reaches a page only through its reads, each checked as the person is
//   then; core checks the person may read the run before it follows, and
//   again before each telling reaches the page (workflow-resources-rpc.ts).
// - A telling missed while a socket was down (a reset, a deploy): every
//   socket is told once as it is accepted, a socket opened again too, so
//   the page reads what it missed; nothing durable is kept here.
// - A telling forged, late or twice: it only makes the page read again.
// - Nobody fills the object for the others: past `watchersPerPerson` of
//   one person's pages, their oldest stops following.

/**
 * Most pages of one person's that follow one run at once: a page past it
 * takes the place of their oldest.
 */
const watchersPerPerson = 20;

/** A telling: the run changed. It carries nothing. */
export const runToldSchema = z.strictObject({});

/** The address core opens a follower's socket at, for a page of `personId`'s. */
export const runFollowUrl = (personId: string): string =>
  `https://run/follow?${new URLSearchParams({ person: personId }).toString()}`;

/**
 * Accepts core's socket for a page of the person `request` names
 * (`runFollowUrl`) that follows the run, telling it once at once. Answers
 * the upgrade, or a 400 for a request that isn't one.
 */
export const acceptRunFollower = (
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
  makeRoom(watchersOf(ctx, personWatcherSchema), personId, watchersPerPerson);
  const { socket, response } = acceptWatcher(ctx, { personId });
  // Whatever the run did before the page followed, or while its socket
  // was down, is read once now.
  sendFrame(socket, {});
  return response;
};

/** Tells every page that follows the run that it changed. */
export const tellRunFollowers = (ctx: DurableObjectState): void => {
  for (const { socket } of watchersOf(ctx, personWatcherSchema)) {
    sendFrame(socket, {});
  }
};
