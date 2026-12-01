import type {
  ChatConnectionRequest,
  ChatUpdate,
  ChatWaits,
  ChatWork,
} from "@grasp-os/shared/chat";
import type { DependencyRequest } from "@grasp-os/shared/dependencies";
import { expect, onTestFinished, vi } from "vite-plus/test";
import { z } from "zod";

import type { chatSession } from "../src/durable-objects.ts";

// A page's follow of a chat, as the tests open it: a socket on the chat's
// own object (chat-session.ts `fetch`), sent the chat's updates as JSON
// frames (chat-updates.ts), closed once the test is over.

/** What a frame must carry, as far as the tests read it (`ChatUpdate`). */
const frameSchema = z.looseObject({
  messages: z.array(
    z.looseObject({
      id: z.int(),
      role: z.string(),
      callId: z.string().optional(),
    })
  ),
  replaced: z.array(z.looseObject({ id: z.int() })).optional(),
  older: z.boolean().optional(),
  seenUpTo: z.int().nullable().optional(),
  answeredBuilds: z.array(z.unknown()).optional(),
  output: z
    .strictObject({ callId: z.string(), from: z.int(), text: z.string() })
    .nullable()
    .optional(),
  running: z.boolean(),
  held: z.int(),
  worked: z
    .array(z.looseObject({ kind: z.string(), id: z.string() }))
    .optional(),
  checking: z.boolean(),
  stopped: z
    .object({
      code: z.string(),
      message: z.string(),
      details: z.object({ requestId: z.string() }).optional(),
    })
    .nullable(),
  provenance: z.object({ sources: z.array(z.string()) }).optional(),
});

/** A frame, an update as the page reads it, once it carries what it must. */
const updateSchema = z.custom<ChatUpdate>(
  (value) => frameSchema.safeParse(value).success
);
export type Frame = ChatUpdate;

/**
 * Follows the chat on `object` as `person`'s page, from `after` (none from
 * the start, opening at `seen`): what each frame carried, and how the
 * socket closed, once it did, each frame handed to `onFrame` too as it
 * comes. Answers the object's refusal instead, when it refused.
 */
export const followChat = async (
  object: ReturnType<typeof chatSession>,
  person: string,
  after: number | null = null,
  seen: number | null = null,
  onFrame: (frame: Frame) => void = () => {
    // Read from `frames` instead.
  }
) => {
  const query = new URLSearchParams({
    person,
    after: after === null ? "" : String(after),
    seen: seen === null ? "" : String(seen),
  });
  const response = await object.fetch(
    `https://chat/watch?${query.toString()}`,
    { headers: { Upgrade: "websocket" } }
  );
  const socket = response.webSocket;
  if (socket === null) {
    return { refused: response.status } as const;
  }
  socket.accept();
  const frames: Frame[] = [];
  const closed: { code: number | undefined } = { code: undefined };
  socket.addEventListener("message", ({ data }) => {
    const frame = updateSchema.parse(JSON.parse(String(data)));
    frames.push(frame);
    onFrame(frame);
  });
  socket.addEventListener("close", ({ code }) => {
    closed.code = code;
  });
  onTestFinished(() => {
    try {
      socket.close(1000, "Done");
    } catch {
      // Closed already.
    }
  });
  /** Every message the frames carried, in order. */
  const messages = (): Frame["messages"] =>
    frames.flatMap((frame) => frame.messages);
  /** Closes the socket, as a page's dropped connection does. */
  const close = (): void => {
    socket.close(1000, "Dropped");
  };
  return { frames, closed, messages, close } as const;
};

/** {@link followChat}, for a test the object must not refuse. */
export const followedChat = async (...args: Parameters<typeof followChat>) => {
  const follow = await followChat(...args);
  if ("refused" in follow) {
    throw new Error(`Refused: ${follow.refused}`);
  }
  return follow;
};

/**
 * The chat on `object` as `person`'s page opens it, from the start: the
 * messages of its follow's first update, and whether the chat has more
 * before them.
 */
export const openedChat = async (
  object: ReturnType<typeof chatSession>,
  person: string
): Promise<{ messages: Frame["messages"]; older: boolean }> => {
  const follow = await followedChat(object, person);
  const first = await vi.waitFor(
    () => {
      const [update] = follow.frames;
      expect(update).toBeDefined();
      return update;
    },
    { timeout: 10_000, interval: 20 }
  );
  follow.close();
  return { messages: first?.messages ?? [], older: first?.older ?? false };
};

/** What a page's follow of chats is handed: `chats.watch`. */
interface Watching {
  watch: (
    chatId: string,
    after: number | null,
    onUpdate: (update: ChatUpdate) => void
  ) => PromiseLike<Disposable>;
}

/**
 * The first update a page that follows chat `chatId` on `chats` is sent
 * that `holds` (by default, any); refused as its follow is.
 */
const firstUpdateOf = async (
  chats: Watching,
  chatId: string,
  holds: (update: ChatUpdate) => boolean = () => true
): Promise<ChatUpdate> => {
  const first = Promise.withResolvers<ChatUpdate>();
  const subscription = await chats.watch(chatId, null, (update) => {
    if (holds(update)) {
      first.resolve(update);
    }
  });
  try {
    return await first.promise;
  } finally {
    subscription[Symbol.dispose]();
  }
};

/**
 * A part of what waits for chat `chatId`'s person, as a page that follows
 * it on `chats` is sent it (`ChatUpdate.waits`): what was found, or thrown
 * as it was refused, by its code.
 */
const waitingOf = async <T>(
  chats: Watching,
  chatId: string,
  part: (
    waits: ChatWaits
  ) => { found: T } | { refused: { code: string; message: string } }
): Promise<T> => {
  // Sent once read, which an update may go before.
  const { waits } = await firstUpdateOf(
    chats,
    chatId,
    (update) => update.waits !== undefined
  );
  if (waits === undefined) {
    throw new Error("The follow sent nothing of what waits");
  }
  const read = part(waits);
  if ("refused" in read) {
    throw Object.assign(new Error(read.refused.message), {
      code: read.refused.code,
    });
  }
  return read.found;
};

/** The connections chat `chatId`'s agent asked for that wait (`waitingOf`). */
export const connectionRequestsOf = async (
  chats: Watching,
  chatId: string
): Promise<ChatConnectionRequest[]> =>
  await waitingOf(chats, chatId, ({ connections }) => connections);

/** The packages chat `chatId`'s agent asked for that wait (`waitingOf`). */
export const packageRequestsOf = async (
  chats: Watching,
  chatId: string
): Promise<DependencyRequest[]> =>
  await waitingOf(chats, chatId, ({ packages }) => packages);

/**
 * What chat `chatId` worked on, as a page that follows it on `chats` is
 * sent it in its first update (`ChatUpdate.worked`); refused as its
 * follow is.
 */
export const workedOf = async (
  chats: Watching,
  chatId: string
): Promise<ChatWork[]> => {
  const { worked } = await firstUpdateOf(chats, chatId);
  return worked ?? [];
};
