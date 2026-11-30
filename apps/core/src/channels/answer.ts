import { agentErrors } from "@grasp-os/shared/agent";
import type { ChatSavedMemory } from "@grasp-os/shared/brain-memories";
import type { ChatChannel } from "@grasp-os/shared/chat";
import type { ChatRef } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import { modelErrors } from "@grasp-os/shared/models";
import { permissionErrors } from "@grasp-os/shared/permissions";
import { z } from "zod";

import { channelThreadOf } from "../channel-threads.ts";
import { keepAudience } from "../chat-audiences.ts";
import type { ToolCall } from "../chat-tool-events.ts";
import { channelConversation } from "../durable-objects.ts";
import { retireUnseen } from "../unseen-memories.ts";
import { draftCard, heldWritesCards } from "./cards.tsx";
import {
  offerConnectOwn,
  ownMicrosoftNeed,
  takeKeptAsk,
} from "./connect-own.ts";
import type { Conversation } from "./connect-own.ts";
import type { ChannelMessage } from "./door.ts";
import { inertView, turnHeldWrites } from "./held.ts";
import { inTeams } from "./inert.ts";
import { postRemembered } from "./remembered.ts";
import { sortRequest } from "./request-sorting.ts";
import { countAnswered, countSignal } from "./signals.ts";
import type { ChannelSignal } from "./signals.ts";
import { slackAdapter } from "./slack.ts";
import {
  answerDecides,
  heardFrom,
  heardRequest,
  keepCardsOf,
  settleRequest,
} from "./stephen-requests.ts";
import type { TurnCheck } from "./stephen-rules.ts";
import { teamsAdapter } from "./teams.ts";
import { channelLocales, languageOf, say } from "./words.ts";
import type { ChannelLocale } from "./words.ts";
import { postOffers } from "./workflow-offers.ts";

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
 * that request's; the card warns of `check`, what the turn read. The
 * writes `shown` were on cards posted already, and go on none again;
 * `took` is told the writes of each card right after the platform took it.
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
  since: number,
  {
    shown,
    took,
  }: { shown: readonly string[]; took: (writes: readonly string[]) => void }
): Promise<void> => {
  const held = await turnHeldWrites(
    env,
    { chat, userId, platform, locale },
    since
  );
  const writes = held.filter(({ id }) => !shown.includes(id));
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
  for (const { card, writes: on } of heldCards) {
    // oxlint-disable-next-line no-await-in-loop -- in order: the card to confirm first
    await thread.post(card);
    took(on);
  }
};

/** What a refused post's error says, as the Chat SDK's adapters throw it. */
const refusedSchema = z.looseObject({
  name: z.string(),
  retryAfter: z.number().optional(),
  originalError: z
    .looseObject({
      status: z.number().optional(),
      response: z.looseObject({ status: z.number() }).optional(),
    })
    .optional(),
});

/** What Slack's Web API refused a call with (`ok: false`), as its client throws it. */
const slackRefusedSchema = z.looseObject({
  code: z.literal("slack_webapi_platform_error"),
  data: z.looseObject({ error: z.string() }),
});

/** Slack's refusals that mean nobody can read the conversation any more. */
const slackGone: ReadonlySet<string> = new Set([
  "channel_not_found",
  "not_in_channel",
  "is_archived",
  "account_inactive",
  "token_revoked",
]);

/** Slack's refusals that may pass when tried again. */
const slackPassing: ReadonlySet<string> = new Set([
  "internal_error",
  "fatal_error",
  "service_unavailable",
  "request_timeout",
]);

/** How to take a post Slack refused with `code` (`refusalOf`). */
const slackRefusalOf = (
  code: string
): "gone" | "missing" | "refused" | { afterMs: undefined } => {
  if (slackGone.has(code)) {
    return "gone";
  }
  if (code === "message_not_found") {
    return "missing";
  }
  return slackPassing.has(code) ? { afterMs: undefined } : "refused";
};

/**
 * How to take a post the platform refused, by the Chat SDK's error
 * (`@chat-adapter/shared`): a rate limit (`AdapterRateLimitError`) is
 * waited out, after its `retryAfter` when it names one, as is anything
 * that may pass (a network error, a 5xx); a bot no longer in the
 * conversation (`PermissionError`, Teams' 403) is `gone`, as nobody can
 * read what it would post; a message or conversation that no longer
 * exists (404, which Teams' adapter throws as a `NetworkError` holding
 * its HTTP error) is `missing`; any other 4xx is `refused` for what it
 * says. Slack's adapter throws its Web API's refusals as they come, by
 * Slack's own code: a conversation nobody can read is `gone`, a message
 * no longer there `missing`, an error on Slack's side passes, and the
 * rest is `refused` for what it says.
 */
export const refusalOf = (
  error: unknown
): "gone" | "missing" | "refused" | { afterMs: number | undefined } => {
  const slack = slackRefusedSchema.safeParse(error).data?.data.error;
  if (slack !== undefined) {
    return slackRefusalOf(slack);
  }
  const refused = refusedSchema.safeParse(error).data;
  if (refused?.name === "PermissionError") {
    return "gone";
  }
  if (refused?.name === "AdapterRateLimitError") {
    return {
      afterMs:
        refused.retryAfter === undefined
          ? undefined
          : refused.retryAfter * 1000,
    };
  }
  const status =
    refused?.originalError?.status ?? refused?.originalError?.response?.status;
  if (status === 404) {
    return "missing";
  }
  if (
    status !== undefined &&
    status >= 400 &&
    status < 500 &&
    status !== 408 &&
    status !== 429
  ) {
    return "refused";
  }
  return { afterMs: undefined };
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

/** How often typing is shown again while a turn runs. */
const typingEveryMs = 3000;

/** Shows typing in `thread` until the function it answers is called. */
export const typingIn = (
  thread: Pick<Conversation, "startTyping">
): (() => void) => {
  const show = async () => {
    try {
      await thread.startTyping();
    } catch (error) {
      log.warn("channel.typing_failed", errorFields(error));
    }
  };
  void show();
  const timer = setInterval(() => {
    void show();
  }, typingEveryMs);
  return () => {
    clearInterval(timer);
  };
};

/** The Chat SDK's own interval for streaming by edits. */
const updateEveryMs = 500;

/** The longest a refused update holds back the next one, doubling to it. */
const updateRefusedMostMs = 8000;

/**
 * Writes an answer into one card as the model writes it, in a Teams direct
 * message, as the Chat SDK can't: its stream posts Markdown, which Teams
 * renders as HTML, and keeps the message's ID in memory alone. Posted at
 * the first words, its ID handed to `card.kept` right after Teams took it,
 * then edited with the latest words at most every {@link updateEveryMs}; an
 * update Teams refuses holds the next one back, longer each time. Nothing
 * more is sent once `card.id()` says `false` (the turn ended or waits).
 */
export class CardWriter {
  #pending: string | undefined;

  #updating: Promise<void> | undefined;

  #shown = "";

  #nextAt = 0;

  #backOff = updateEveryMs;

  readonly #poster: () => ReturnType<typeof channelPoster>;

  readonly #card: {
    id: () => string | undefined | false;
    kept: (id: string) => void;
  };

  constructor(
    poster: () => ReturnType<typeof channelPoster>,
    card: { id: () => string | undefined | false; kept: (id: string) => void }
  ) {
    this.#poster = poster;
    this.#card = card;
  }

  /** Shows `text`, the answer so far, as soon as the card may change. */
  write(text: string): void {
    this.#pending = text;
    this.#updating ??= this.#update();
  }

  /** Once the last update went: the card is done, and the next starts anew. */
  async done(): Promise<void> {
    await this.#updating;
    this.#shown = "";
  }

  async #update(): Promise<void> {
    try {
      const poster = await this.#poster();
      while (this.#pending !== undefined) {
        const wait = this.#nextAt - Date.now();
        if (wait > 0) {
          // oxlint-disable-next-line no-await-in-loop -- one update at a time
          await scheduler.wait(wait);
        }
        const draft = draftCard(inTeams(this.#pending));
        this.#pending = undefined;
        const id = this.#card.id();
        if (id === false) {
          return;
        }
        if (draft.shown === this.#shown) {
          continue;
        }
        try {
          if (id === undefined) {
            // oxlint-disable-next-line no-await-in-loop -- one update at a time
            this.#card.kept(await poster.post(draft.posted));
          } else {
            // oxlint-disable-next-line no-await-in-loop -- one update at a time
            await poster.edit(id, draft.posted);
          }
          this.#shown = draft.shown;
          this.#backOff = updateEveryMs;
        } catch (error) {
          log.warn("channel.card_update_refused", errorFields(error));
          this.#backOff = Math.min(this.#backOff * 2, updateRefusedMostMs);
        }
        this.#nextAt = Date.now() + this.#backOff;
      }
    } finally {
      this.#updating = undefined;
    }
  }
}

/** `post`, best effort: what it couldn't is logged as `what`. */
export const quietly = async (
  what: string,
  post: () => Promise<unknown>
): Promise<void> => {
  try {
    await post();
  } catch (error) {
    log.warn("channel.post_failed", { what, ...errorFields(error) });
  }
};

/**
 * What follows a turn's answer, or its line, and its card, each once and
 * best effort, as before the conversation had its own object: the notices
 * of the memories it saved, each with Undo (one refused is retired, and
 * all of them where nobody can read the thread, `reached` false); when it
 * answered, its offers and, in a direct message, the offer to connect
 * their own Microsoft 365. Then how it ended is counted, and each of its
 * `requests` (stephen-requests.ts) settled with what its code did
 * (`calls`): heard, and, when it answered `answer`, sorted first.
 * `noticed` is called once each memory's notice is posted or the memory
 * retired.
 */
export const afterTurn = async (
  env: Env,
  poster: Awaited<ReturnType<typeof channelPoster>>,
  turn: {
    platform: ChatChannel;
    userId: string;
    direct: boolean;
    chat: ChatRef;
    locale: ChannelLocale;
    question: string;
    requests: readonly string[];
    saved: readonly ChatSavedMemory[];
    line: RefusedLine | undefined;
    reached: boolean;
    /** Whether how it ended is counted: not where its posts were refused. */
    counted: boolean;
    ms: number;
    calls: readonly ToolCall[];
    answer: string;
  },
  noticed: () => void
): Promise<void> => {
  const { platform, userId, locale, requests, line, calls, answer } = turn;
  await (turn.reached
    ? postRemembered(
        env,
        { platform, userId, locale, remembered: turn.saved },
        async (notice) => {
          await poster.post(notice);
        }
      )
    : retireUnseen(
        env,
        userId,
        "card_refused",
        turn.saved.map(({ memory }) => memory)
      ));
  noticed();
  const signal =
    line === undefined || !turn.counted ? null : signalOfLine[line];
  if (line === undefined) {
    const requestId = requests[0] ?? null;
    await quietly("offers", async () => {
      await postOffers(
        env,
        poster.conversation,
        { chat: turn.chat, requestId, platform },
        locale
      );
    });
    if (turn.direct) {
      const ask = { userId, platform, question: turn.question, locale };
      await quietly("connect_own", async () => {
        await offerConnectOwn(env, poster.conversation, ask);
      });
    }
    await countAnswered(env, platform, turn.ms);
  } else if (signal !== null) {
    await countSignal(env, platform, signal);
  }
  const ended = line === undefined ? "answered" : endOfLine[line];
  for (const id of requests) {
    // oxlint-disable-next-line no-await-in-loop -- few, in order
    await heardRequest(env, id, { calls });
    const sorted =
      line !== undefined || answer === ""
        ? null
        : // oxlint-disable-next-line no-await-in-loop -- few, in order
          await sortRequest(env, {
            userId,
            platform,
            message: turn.question,
            answer,
            judge: answerDecides(ended, heardFrom(calls)),
          });
    // oxlint-disable-next-line no-await-in-loop -- few, in order
    await settleRequest(env, id, { ended, calls, sorted });
  }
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
      const handed = { personId: userId, request: true };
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
