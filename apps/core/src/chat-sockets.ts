import type { ChatMessage, ChatUpdate } from "@grasp-os/shared/chat";
import { z } from "zod";

import {
  acceptWatcher,
  closeWatcher,
  makeRoom,
  personWatcherSchema,
  sendFrame,
  watchEnds,
  watchersOf,
  setWatcherState,
} from "./socket-watchers.ts";

// The pages that follow a chat, as its own object (chat-session.ts) knows
// them: core's Worker holds a socket to it for each (upstream.ts), which
// hibernates with it (socket-watchers.ts), so a chat open in a tab with
// nothing happening costs nothing. Its person is named by the Worker,
// from the session of the connection that follows, and the chat must be
// theirs, as the object checks before it accepts (`ChatSession.fetch`);
// whatever ends their session closes the connection (identity-changes.ts),
// and the Worker closes every socket it held for it.
//
// What the page is sent goes by position: each socket carries the last
// message it was sent (`after`), so a woken object sends each one what
// the chat shows after it, from pi's log (chat-transcript.ts), never from
// memory, and a socket the Worker opens again from where the page got to
// is sent nothing twice and nothing missed. When that is more than one
// frame, it is sent the newest window in place of what it had, which the
// page reads back from as its person scrolls (chat-session.ts `#flush`).
// Each update is the whole of what the page shows besides the messages
// (chat-updates.ts `ChatUpdates`): what the answer being written gained,
// the step's output, the calls of its code, whether it runs, what waits,
// its provenance.

/**
 * Most of one person's pages that follow the chat at once: past it their
 * oldest is let go of (`watchEnds.displaced`). One connection follows at
 * most this many chats; a person's tabs share the rest.
 */
const watchersPerPerson = 20;

/** A follower's state, as its socket carries it through hibernation. */
const followerSchema = personWatcherSchema.extend({
  /** The last message it was sent; 0 for none. */
  after: z.int().nonnegative(),
});

/**
 * How far a frame of `messages` went: the newest of them, or `after`, the
 * last message it went through, shown or not, when that is later.
 */
const lastOf = (messages: readonly ChatMessage[], after: number): number =>
  Math.max(after, ...messages.map(({ id }) => id));

/**
 * Accepts a socket of `personId`'s, whose chat it is, and sends it its
 * first update, `first`, which went through the message with ID `after`
 * (or the last it carries): how far it got is kept with it. The caller
 * flushes again should the chat show more since it read `first`
 * (chat-session.ts `fetch`). The socket, and the upgrade's answer.
 */
export const acceptChatWatcher = (
  ctx: DurableObjectState,
  personId: string,
  after: number,
  first: ChatUpdate
): { socket: WebSocket; response: Response } => {
  makeRoom(watchersOf(ctx, followerSchema), personId, watchersPerPerson);
  const accepted = acceptWatcher(ctx, {
    personId,
    after: lastOf(first.messages, after),
  });
  sendFrame(accepted.socket, first);
  return accepted;
};

/**
 * Sends each follower `updates` holds its next update (with the messages
 * shown after the last it was sent, and the last message it went
 * through), and keeps how far it got with it.
 */
export const pushChatUpdates = (
  ctx: DurableObjectState,
  updates: ReadonlyMap<WebSocket, { update: ChatUpdate; through: number }>
): void => {
  for (const { socket, state } of watchersOf(ctx, followerSchema)) {
    const next = updates.get(socket);
    if (next === undefined) {
      continue;
    }
    sendFrame(socket, next.update);
    setWatcherState(socket, {
      ...state,
      after: lastOf(next.update.messages, next.through),
    });
  }
};

/** The sockets that follow the chat now, each with the last message it was sent. */
export const chatFollowersAt = (
  ctx: DurableObjectState
): { socket: WebSocket; after: number }[] =>
  watchersOf(ctx, followerSchema).map(({ socket, state }) => ({
    socket,
    after: state.after,
  }));

/** The sockets that follow the chat now. */
export const chatFollowers = (ctx: DurableObjectState): WebSocket[] =>
  watchersOf(ctx, followerSchema).map(({ socket }) => socket);

/** Ends every follow of the chat: it is gone (deleted, or its person erased). */
export const endChatWatches = (ctx: DurableObjectState): void => {
  for (const socket of ctx.getWebSockets()) {
    closeWatcher(socket, watchEnds.gone, "Gone");
  }
};
