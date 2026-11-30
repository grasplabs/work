import { agentErrors } from "@grasp-os/shared/agent";
import type { ChatChannel } from "@grasp-os/shared/chat";
import type { ChatRef } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import { modelErrors } from "@grasp-os/shared/models";
import { permissionErrors } from "@grasp-os/shared/permissions";
import { z } from "zod";

import { channelThreadOf } from "../channel-threads.ts";
import { keepAudience } from "../chat-audiences.ts";
import { channelConversation } from "../durable-objects.ts";
import { heldWritesCards } from "./cards.tsx";
import { ownMicrosoftNeed, takeKeptAsk } from "./connect-own.ts";
import type { Conversation } from "./connect-own.ts";
import type { ChannelMessage } from "./door.ts";
import { inertView, turnHeldWrites } from "./held.ts";
import { countSignal } from "./signals.ts";
import type { ChannelSignal } from "./signals.ts";
import { slackAdapter } from "./slack.ts";
import { keepCardsOf } from "./stephen-requests.ts";
import type { TurnCheck } from "./stephen-rules.ts";
import { teamsAdapter } from "./teams.ts";
import { channelLocales, languageOf, say } from "./words.ts";
import type { ChannelLocale } from "./words.ts";

// A member's message, handed by the door (door.ts) to their own
// conversation with the organization's agent for that thread
// (channel-conversation.ts), which answers it there: the door has already
// checked who wrote, where, and that they may, so the conversation takes
// its word. Their direct message is one conversation; in a group chat or
// channel it is their own one for that thread, whose agent reads only
// what everyone in it may, and another person in the thread has their
// own. The message is kept by its conversation and the door is done: the
// Chat SDK's lock on the thread is let go at once, so one person's
// message never waits behind another person's answer.
//
// How the conversation posts back is here too: Stephen's lines for a turn
// refused or failed, in the language the person wrote in, never the
// gateway's words, which name models and budgets the person has no part
// in; and the card of the writes a turn held (held.ts), nothing changing
// until the person presses Confirm.

/** Why a turn couldn't answer, as one of Stephen's lines. */
export type RefusedLine = "busy" | "removed" | "failed";

/** The line for an error a turn was refused or failed with. */
export const lineFor = (error: unknown): RefusedLine => {
  const model = modelErrors.codeOf(error);
  if (
    model === "model.rate_limited" ||
    agentErrors.codeOf(error) === "agent.busy"
  ) {
    return "busy";
  }
  if (permissionErrors.codeOf(error) === "permission.person_inactive") {
    return "removed";
  }
  return "failed";
};

const rawSchema = z.object({ locale: z.string().max(64).optional() });

/** The language the person's app is set to, if the platform said. */
export const appLocale = (raw: unknown): ChannelLocale => {
  const language = rawSchema
    .safeParse(raw)
    .data?.locale?.split("-")[0]
    ?.toLowerCase();
  return channelLocales.find((each) => each === language) ?? "en";
};

/** How a request whose turn was refused or failed ended (stephen-requests.ts). */
export const endOfLine: Readonly<Record<RefusedLine, "stopped" | "failed">> = {
  busy: "stopped",
  removed: "stopped",
  failed: "failed",
};

/** The count a refused or failed turn's line stands for (signals.ts). */
export const signalOfLine: Readonly<Record<RefusedLine, ChannelSignal | null>> =
  {
    busy: "busy",
    failed: "failed",
    // Someone removed since the door let them in: nothing about Stephen.
    removed: null,
  };

/**
 * Posts in `thread` the writes held in `chat` since `since` (connect
 * stamps each as it holds it, by the same clock), on one card in the
 * order they run, nothing changing until the person presses Confirm
 * (held.ts), each kept with the request `requestId`, so a press on it is
 * that request's; the card warns of `check`, what the turn read.
 */
export const postHeld = async (
  env: Env,
  {
    chat,
    userId,
    platform,
    locale,
    requestId,
    check: read,
  }: {
    chat: ChatRef;
    userId: string;
    platform: string;
    locale: ChannelLocale;
    requestId: string | null;
    check: TurnCheck | null;
  },
  thread: Pick<Conversation, "post">,
  since: number
): Promise<void> => {
  const writes = await turnHeldWrites(
    env,
    { chat, userId, platform, locale },
    since
  );
  if (writes.length === 0) {
    return;
  }
  await keepCardsOf(
    env,
    requestId,
    writes.map(({ id }) => `write:${id}`)
  );
  // What the turn's code read that the card warns of: mail, which other
  // people wrote. Other reads wait for the rules that know a company's
  // records (GRA-719).
  const check = read?.read === "mail" ? ({ read: "mail" } as const) : undefined;
  const heldCards = heldWritesCards({
    locale,
    platform,
    writes: writes.map((write) => inertView(platform, write)),
    ...(check === undefined ? {} : { check }),
  });
  for (const heldCard of heldCards) {
    // oxlint-disable-next-line no-await-in-loop -- in order: the card to confirm first
    await thread.post(heldCard);
  }
};

/** The adapter that posts to `platform`'s conversations, if Grasp has one. */
const adapterFor = async (env: Env, platform: string) => {
  if (platform === "teams") {
    return await teamsAdapter(env);
  }
  return platform === "slack" ? slackAdapter(env) : undefined;
};

/**
 * What posts in `platform`'s conversation `threadId` through its adapter:
 * each post answers the platform's ID for it, which an edit names; a post
 * the platform didn't take is counted (`send_failed`), and one it refused
 * as forbidden as the app was uninstalled too (`uninstalled`: Teams
 * answers 403 to a bot no longer in the chat, which its adapter throws as
 * a `PermissionError`). Throws what posting threw.
 */
export const channelPoster = async (
  env: Env,
  platform: ChatChannel,
  threadId: string
) => {
  const adapter = await adapterFor(env, platform);
  if (adapter === undefined) {
    throw new Error(`No adapter posts to ${platform}`);
  }
  const counted = async <T>(posting: () => Promise<T>): Promise<T> => {
    try {
      return await posting();
    } catch (error) {
      await countSignal(env, platform, "send_failed");
      if (error instanceof Error && error.name === "PermissionError") {
        await countSignal(env, platform, "uninstalled");
      }
      throw error;
    }
  };
  type Content = Parameters<typeof adapter.postMessage>[1];
  const post = async (content: Content): Promise<string> =>
    await counted(async () => {
      const sent = await adapter.postMessage(threadId, content);
      return sent.id;
    });
  const conversation: Conversation = {
    id: threadId,
    post,
    startTyping: async () => {
      await adapter.startTyping(threadId);
    },
  };
  return {
    conversation,
    post,
    edit: async (messageId: string, content: Content): Promise<void> => {
      await counted(async () => {
        await adapter.editMessage(threadId, messageId, content);
      });
    },
  };
};

/**
 * Hands each member's message to their own conversation for its thread
 * (channel-conversation.ts `receive`), once it is kept there: the answer,
 * or a line, is that conversation's to post. What they asked before Grasp
 * knew them, if it was kept for them, goes first, so they needn't ask it
 * again. One that can't be handed over gets the line that something went
 * wrong, never silence.
 */
export const answerInChat =
  (env: Env) =>
  async (
    accepted: Pick<ChannelMessage, "platform" | "userId" | "kept" | "place"> & {
      /** Where it was written: its ID, and a line posted there. */
      thread: { id: string; post: (line: string) => Promise<unknown> };
      message: Pick<ChannelMessage["message"], "id" | "text" | "raw">;
    }
  ): Promise<void> => {
    const { message, thread, kept, platform, userId, place } = accepted;
    const fallback = appLocale(message.raw);
    const text = message.text.trim();
    const locale = languageOf(text, fallback);
    if (text === "" && kept === undefined) {
      // A sticker or a picture alone: words only.
      await thread.post(say("textOnly", locale));
      return;
    }
    try {
      const ref = await channelThreadOf(env, {
        userId,
        platform,
        threadId: thread.id,
        direct: place.kind === "direct",
      });
      if (place.kind !== "direct") {
        // Who is in it now, which its agent reads for: kept first.
        await keepAudience(env, ref, userId, place.audience);
      }
      const into = channelConversation(env, ref);
      const handed = {
        personId: userId,
        platform,
        threadId: thread.id,
        direct: place.kind === "direct",
        request: true,
      };
      if (kept !== undefined) {
        // What they asked before Grasp knew them: a message of its own.
        await into.receive({
          ...handed,
          messageId: `${message.id}:kept`,
          text: kept,
          locale: languageOf(kept, fallback),
        });
      }
      // A sign-in's "👍" or a sticker after a kept question needs no line.
      if (text !== "") {
        await into.receive({ ...handed, messageId: message.id, text, locale });
      }
    } catch (error) {
      log.warn("channel.not_handed", { platform, ...errorFields(error) });
      await countSignal(env, platform, "failed");
      await thread.post(say("failed", locale));
    }
  };

/**
 * Once `userId` connected their own Microsoft 365 (core's callback): says
 * so in the conversation they asked in, and asks what they asked again,
 * now with it, in their direct message's conversation. Nothing, if nothing
 * they asked is still kept.
 */
export const carryOnAfterConnecting = async (
  env: Env,
  userId: string
): Promise<void> => {
  // Only once theirs works: a flow for another app carries nothing on.
  if ((await ownMicrosoftNeed(env, userId)) !== undefined) {
    return;
  }
  const kept = await takeKeptAsk(env, userId);
  if (kept?.platform !== "teams") {
    return;
  }
  try {
    const poster = await channelPoster(env, "teams", kept.threadId);
    await poster.post(say("connectedOwn", kept.locale));
    // Only ever kept from their direct message (`offerConnectOwn`).
    const ref = await channelThreadOf(env, {
      userId,
      platform: "teams",
      threadId: kept.threadId,
      direct: true,
    });
    await channelConversation(env, ref).receive({
      personId: userId,
      platform: "teams",
      threadId: kept.threadId,
      direct: true,
      // Asked again, never one of Stephen's requests of its own.
      messageId: `connected:${crypto.randomUUID()}`,
      request: false,
      text: kept.question,
      locale: kept.locale,
    });
  } catch (error) {
    log.warn("channel.carry_on_failed", errorFields(error));
  }
};
