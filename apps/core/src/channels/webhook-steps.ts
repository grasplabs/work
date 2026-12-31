import { TokenBuckets } from "@grasp-os/shared/token-bucket";
import type { Chat, Message, Root, StateAdapter, Thread } from "chat";
import { drizzle } from "drizzle-orm/d1";

import { memberMayAct } from "../auth/membership-sql.ts";
import type { Audience } from "../chat/audiences.ts";
import { channelConversations } from "../db/core/schema.ts";
import { insertWhere } from "../db/insert-where.ts";
import { pressCard } from "./card-press.ts";
import {
  cancelAction,
  confirmAction,
  postableLine,
  startAction,
  undoAction,
} from "./cards.tsx";
import { inertInMessage } from "./inert-text.ts";
import { wordsWithQuotes } from "./quoted-reply.ts";
import type { TeamsKeys } from "./teams.ts";
import { pressUndo } from "./undo.ts";
import { say } from "./words.ts";
import type { ChannelLocale } from "./words.ts";
import { pressOffer } from "./workflow-offers.ts";
import type { PressLine } from "./workflow-offers.ts";

// What the door does alike for every platform (webhook.ts says what comes in
// and what stops it): a message taken once and within its sender's rate, a
// newcomer's first question kept, a member's conversation kept, and a press
// on a card handled. Each platform's own gate is in its own file
// (teams-webhook.ts, slack-webhook.ts).

/** A platform the door has an adapter for. */
export type Platform = "teams" | "slack";

/** How long the door remembers a message it took, to take a resend once. */
export const seenTtlMs = 24 * 60 * 60 * 1000;

/**
 * How long the mark of a message still being checked stays: past any
 * check, so a resend is taken again soon after one that never ended (the
 * isolate stopped).
 */
const checkingTtlMs = 60 * 1000;

/**
 * Messages one person may send: ten at once, then one every three
 * seconds. Someone typing fast stays well inside it; a script doesn't.
 */
const messageRate = { burst: 10, perMinute: 20 };

/** How often a person over the limit is told so: once a minute. */
const toldRate = { burst: 1, perMinute: 1 };

/**
 * Each sender's messages and lines, per isolate: a restart starts them
 * full. The router's limit per client address bounds the rest.
 */
export const messages = new TokenBuckets(messageRate);
export const told = new TokenBuckets(toldRate);

/** How long a newcomer's first question waits for their sign-in. */
const keptMs = 60 * 60 * 1000;

/** The longest question kept: what a chat message holds, near enough. */
const maxKeptChars = 4000;

/** The longest taking a kept question holds its lock (`keptIn`). */
const takingMs = 10_000;

/**
 * Where a newcomer's first question waits, by the platform's id for them
 * (Teams' object id, Slack's user id). Read only in their direct message
 * (`keptIn`), so even one an earlier build kept from a group chat is
 * answered to them alone.
 */
export const keptKey = (platform: Platform, id: string): string =>
  `door:${platform}:kept:${id}`;

/**
 * What `take` makes of a delivery whose mark is `key`: undefined for one
 * taken before. One it fails on isn't taken: its mark goes, so the
 * platform's resend is. A resend that comes while it is still at work
 * throws, so the platform sends it once more: acknowledged, it would be
 * the last, and lost if `take` then failed.
 */
export const takenOnce = async <T>(
  state: StateAdapter,
  key: string,
  take: () => Promise<T>
): Promise<T | undefined> => {
  if (!(await state.setIfNotExists(key, "checking", checkingTtlMs))) {
    const mark = await state.get(key);
    // None: the check it came during has just failed.
    if (mark === null || mark === "checking") {
      throw new Error("This message is still being checked");
    }
    return undefined;
  }
  let taken: T;
  try {
    taken = await take();
  } catch (error) {
    await state.delete(key);
    throw error;
  }
  await state.set(key, "taken", seenTtlMs);
  return taken;
};

/** The lines the door sends: each instead of reading what was sent. */
export type DoorLine =
  | "tooFast"
  | "privateOnly"
  | "otherCompany"
  | "guest"
  | "removed"
  | "signIn"
  | "signInAskAgain"
  | "notTurnedOn";

/** Where a member asked in a chat others share, as the door hands it on. */
export interface SharedPlace {
  kind: "group" | "channel";
  /** Who is in it, as the platform's roster says now. */
  audience: Audience;
}

/**
 * Where a member asked, as the door hands it on: a direct message only
 * when the platform's own data for this message names a conversation of
 * the person and the bot alone (Teams' `personal`, Slack's `im`), which
 * can't gain a member; anything else is a chat others share. Taken from
 * each message as it comes, never kept or guessed from what came before.
 */
export type ChannelPlace = { kind: "direct" } | SharedPlace;

/** A direct message, as the platform named it. */
export const direct: ChannelPlace = { kind: "direct" };

/** A member's message, as the door hands it on. */
export interface ChannelMessage {
  platform: Platform;
  /** The member who wrote it. */
  userId: string;
  thread: Thread;
  message: Message;
  /**
   * What they asked before Grasp knew them, kept since their first
   * message, to be answered first: once, within the hour.
   */
  kept?: string;
  /** Where they asked: their direct message, or a chat others share. */
  place: ChannelPlace;
}

/** What takes a member's message on from the door. */
export type ChannelHandoff = (accepted: ChannelMessage) => Promise<void>;

/** Options the tests set: the keys to check against, and the handoff. */
export interface DoorOptions {
  teamsKeys?: TeamsKeys;
  handoff?: ChannelHandoff;
}

/**
 * Keeps the conversation `userId` wrote in, or notes they wrote again, with
 * the language they wrote in where the door knows it (Teams). Only while
 * they are a member, checked in the write itself: a message checked before
 * they were removed, and kept after (they were erased meanwhile, say),
 * keeps nothing of theirs.
 */
export const keepConversation = async (
  env: Env,
  platform: Platform,
  threadId: string,
  userId: string,
  locale?: ChannelLocale,
  now = new Date()
): Promise<void> => {
  await insertWhere(
    drizzle(env.DB),
    channelConversations,
    {
      platform,
      threadId,
      userId,
      createdAt: now,
      lastMessageAt: now,
      locale: locale ?? null,
    },
    memberMayAct(userId)
  ).onConflictDoUpdate({
    target: [channelConversations.platform, channelConversations.threadId],
    set: { userId, locale, lastMessageAt: now },
  });
};

/**
 * Keeps `asked`, the first question of someone Grasp doesn't know yet asked
 * in their direct message, under `key` for the hour: answered first with
 * their next message once they signed in (`keptIn`). A later one within
 * the hour keeps nothing; nothing written keeps nothing.
 */
export const keepFirstQuestion = async (
  state: StateAdapter,
  key: string,
  asked: Root
): Promise<void> => {
  const question = wordsWithQuotes(asked).trim().slice(0, maxKeptChars);
  if (question !== "") {
    await state.setIfNotExists(key, question, keptMs);
  }
};

/**
 * What a member asked before Grasp knew them (kept under `key`), if it is
 * still kept: taken once, of messages at once by the first (the key's
 * lock), and only in their direct message, where it was asked. Written
 * anywhere else, it waits there for their next direct message.
 */
export const keptIn = async (
  state: StateAdapter,
  key: string,
  place: ChannelPlace | undefined
): Promise<string | undefined> => {
  if (place?.kind !== "direct") {
    return undefined;
  }
  const lock = await state.acquireLock(key, takingMs);
  if (lock === null) {
    return undefined;
  }
  try {
    const kept = await state.get<string>(key);
    if (kept === null) {
      return undefined;
    }
    await state.delete(key);
    return kept;
  } finally {
    await state.releaseLock(lock);
  }
};

/** What Stephen says of a press on Start, in `locale`. */
const pressSaid = (
  said: PressLine,
  locale: ChannelLocale,
  workflow = ""
): string => {
  switch (said) {
    case "started":
    case "startRefused":
    case "startNotNow": {
      return say(said, locale, { workflow });
    }
    case "startGone":
    case "notYours":
    case "alreadyAnswered":
    case "answersOnly": {
      return say(said, locale);
    }
    default: {
      return said satisfies never;
    }
  }
};

/**
 * What a press on a card's button does, on any platform, by the member
 * the door let in, in their own private chat: Confirm or Cancel on a card
 * of held writes (card-press.ts), Start on a card offering a workflow
 * (workflow-offers.ts), which starts it if it is theirs, or Undo on the
 * notice of a memory of theirs, taken only from their direct message
 * (`inDirect`, undo.ts).
 */
export const onPresses = (
  env: Env,
  chat: Chat,
  {
    platform,
    userId,
    state,
    locale,
    inDirect,
  }: {
    platform: Platform;
    userId: string;
    state: StateAdapter;
    locale: ChannelLocale;
    inDirect: boolean;
  }
): void => {
  chat.onAction([confirmAction, cancelAction], async (event) => {
    await pressCard(env, { platform, userId, event, state });
  });
  chat.onAction(undoAction, async (event) => {
    await pressUndo(env, { platform, userId, event, state }, inDirect);
  });
  chat.onAction(startAction, async (event) => {
    if (event.thread === null) {
      return;
    }
    const pressed = await pressOffer(env, {
      offerId: event.value ?? "",
      userId,
      platform,
      threadId: event.threadId,
      locale,
    });
    // The workflow's name, which the model may have written, inert
    // (inert-text.ts).
    const line = pressSaid(
      pressed.line,
      locale,
      inertInMessage(platform)(pressed.workflow ?? "")
    );
    await event.thread.post(postableLine(platform, line));
  });
};
