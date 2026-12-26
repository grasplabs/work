import { agentErrors } from "@grasp-os/shared/agent";
import type { ChatChannel } from "@grasp-os/shared/chat";
import type { ChatRef } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import { modelErrors } from "@grasp-os/shared/models";
import type { ModelErrorCode } from "@grasp-os/shared/models";
import { permissionErrors } from "@grasp-os/shared/permissions";
import type { PostableCard } from "chat";
import { z } from "zod";

import { channelThreadOf } from "../channel-threads.ts";
import { keepAudience } from "../chat-audiences.ts";
import type { ToolCall } from "../chat-tool-events.ts";
import { channelConversation } from "../durable-objects.ts";
import { heldWritesCards } from "./cards.tsx";
import {
  offerConnectOwn,
  ownMicrosoftNeed,
  takeKeptAsk,
} from "./connect-own.ts";
import type { Conversation } from "./connect-own.ts";
import type { ChannelMessage } from "./door.ts";
import { inertView, turnHeldWrites } from "./held.ts";
import { wordsWithQuotes } from "./quoted-reply.ts";
import { sortRequest } from "./request-sorting.ts";
import { countAnswered, countSignal } from "./signals.ts";
import type { ChannelSignal } from "./signals.ts";
import { slackAdapter } from "./slack.ts";
import {
  answerDecides,
  heardRequest,
  keepCardsOf,
  settleRequest,
} from "./stephen-requests.ts";
import type { Heard } from "./stephen-requests.ts";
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
// own. The door waits only until the conversation has the message, never
// for its answer: one person's message never waits behind another
// person's answer.
//
// What the conversation posts with is here too: Stephen's lines for a turn
// refused or failed, in the language the person wrote in, never the
// gateway's words, which name models and budgets the person has no part
// in; the cards of the writes it holds (held.ts), nothing changing until
// the person presses Confirm; how a post the platform refused is taken;
// and what follows an answer.

/** Why a turn couldn't answer, as one of Stephen's lines. */
export type RefusedLine =
  | "busy"
  | "accountLimit"
  | "noAi"
  | "graspLimit"
  | "keyRefused"
  | "modelNotAllowed"
  | "aiDown"
  | "aiSlow"
  | "declined"
  | "chatFull"
  | "accessStopped"
  | "removed"
  | "heldUnheard"
  | "changeWaiting"
  | "failed";

/**
 * The line for each of the gateway's codes a turn failed or was refused
 * with that says more than that something went wrong: the rest
 * (`model.failed`, a refused request, an answer Grasp couldn't use) say
 * the turn couldn't answer.
 */
const modelLines: Partial<Readonly<Record<ModelErrorCode, RefusedLine>>> = {
  "model.rate_limited": "busy",
  "model.provider_out_of_credit": "accountLimit",
  "model.unconfigured": "noAi",
  "model.no_provider": "noAi",
  "model.grasp_limit_reached": "graspLimit",
  "model.provider_key_failed": "keyRefused",
  "model.not_allowed": "modelNotAllowed",
  "model.provider_unavailable": "aiDown",
  "model.timeout": "aiSlow",
  "model.declined": "declined",
  "model.context_too_long": "chatFull",
};

/**
 * The line for a turn that failed with the gateway's code `failure`
 * (models.ts `modelFailureOf`), other than that something went wrong.
 */
export const lineForFailure = (
  failure: ModelErrorCode
): RefusedLine | undefined => modelLines[failure];

/**
 * The line for each of the agent's codes a turn was refused or stopped
 * with that says more than that something went wrong.
 */
const agentLines: Partial<
  Readonly<Record<Parameters<typeof agentErrors.create>[0], RefusedLine>>
> = {
  "agent.busy": "busy",
  "agent.chat_full": "chatFull",
  "agent.history_revoked": "accessStopped",
  // One whose change couldn't be declined, connect out of reach.
  "agent.held_not_cancelled": "failed",
  // The run that held a change went on before it heard the decision.
  "agent.held_unheard": "heldUnheard",
  // A new message while a change waits on its card, no run going on.
  "agent.change_waiting": "changeWaiting",
};

/** The line for an error a turn was refused or failed with. */
export const lineFor = (error: unknown): RefusedLine => {
  const model = modelErrors.codeOf(error);
  if (model !== undefined) {
    return lineForFailure(model) ?? "failed";
  }
  const agent = agentErrors.codeOf(error);
  const agentLine = agent === undefined ? undefined : agentLines[agent];
  if (agentLine !== undefined) {
    return agentLine;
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
  accountLimit: "failed",
  noAi: "failed",
  graspLimit: "failed",
  keyRefused: "failed",
  modelNotAllowed: "failed",
  aiDown: "failed",
  aiSlow: "failed",
  declined: "failed",
  chatFull: "failed",
  accessStopped: "failed",
  removed: "stopped",
  heldUnheard: "failed",
  changeWaiting: "stopped",
  failed: "failed",
};

/** The count a refused or failed turn's line stands for (signals.ts). */
export const signalOfLine: Readonly<Record<RefusedLine, ChannelSignal | null>> =
  {
    busy: "busy",
    // Something Grasp's admin watches for as a failed turn: no answer came.
    accountLimit: "failed",
    noAi: "failed",
    graspLimit: "failed",
    keyRefused: "failed",
    modelNotAllowed: "failed",
    aiDown: "failed",
    aiSlow: "failed",
    declined: "failed",
    chatFull: "failed",
    accessStopped: "failed",
    heldUnheard: "failed",
    failed: "failed",
    // Their own card waits on them: nothing about Stephen.
    changeWaiting: null,
    // Someone removed since the door let them in: nothing about Stephen.
    removed: null,
  };

/**
 * Answers the member's message `messageId`, in `locale`, that the
 * conversation didn't take or refused with `error`: its line, its request
 * settled as the line says, and the count it stands for. The one path for
 * a message not taken.
 */
const notTaken = async (
  env: Env,
  thread: { post: (line: string) => Promise<unknown> },
  {
    platform,
    messageId,
    locale,
    error,
  }: {
    platform: ChatChannel;
    messageId: string;
    locale: ChannelLocale;
    error: unknown;
  }
): Promise<void> => {
  const line = lineFor(error);
  // A message refused while their change waits is the expected way: info.
  (line === "changeWaiting" ? log.info : log.warn)("channel.not_handed", {
    platform,
    line,
    ...errorFields(error),
  });
  const signal = signalOfLine[line];
  if (signal !== null) {
    await countSignal(env, platform, signal);
  }
  await settleRequest(env, `${platform}:${messageId}`, {
    ended: endOfLine[line],
    sorted: null,
  });
  await thread.post(say(line, locale));
};

/**
 * The cards of the writes of `chat`'s turn begun at `since` that still
 * wait and none of `shown` names (held.ts `turnHeldWrites`), in the order
 * they run, nothing changing until the person presses Confirm, each kept
 * with the request `requestId`, so a press on it is that request's; the
 * card to confirm warns of mail one of its writes was held after
 * (`mailed`, by their IDs). Each card with the writes it shows, every
 * write that still waits, and which of those are writes to an App.
 */
export const heldCards = async (
  env: Env,
  {
    chat,
    userId,
    platform,
    locale,
    requestId,
    mailed,
  }: {
    chat: ChatRef;
    userId: string;
    platform: ChatChannel;
    locale: ChannelLocale;
    requestId: string | null;
    mailed: readonly string[];
  },
  since: number,
  shown: readonly string[]
): Promise<{
  cards: { card: PostableCard; writes: string[] }[];
  waiting: string[];
  apps: string[];
}> => {
  const held = await turnHeldWrites(
    env,
    { chat, userId, platform, locale },
    since,
    shown
  );
  const writes = held.filter(({ id }) => !shown.includes(id));
  const waiting = held.map(({ id }) => id);
  const apps = held.flatMap(({ id, chatId }) =>
    chatId === undefined ? [] : [id]
  );
  if (writes.length === 0) {
    return { cards: [], waiting, apps };
  }
  await keepCardsOf(
    env,
    requestId,
    writes.map(({ id }) => `write:${id}`)
  );
  // What the code read before it held them that the card warns of: mail,
  // which other people wrote. Other reads wait for the rules that know a
  // company's records (GRA-719).
  const cards = heldWritesCards({
    locale,
    platform,
    writes: writes.map((write) => inertView(platform, write)),
    ...(writes.some(({ id }) => mailed.includes(id))
      ? { check: { read: "mail" } as const }
      : {}),
  });
  return { cards, waiting, apps };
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
): "gone" | "refused" | { afterMs: undefined } => {
  if (slackGone.has(code) || code === "message_not_found") {
    return "gone";
  }
  return slackPassing.has(code) ? { afterMs: undefined } : "refused";
};

/**
 * The HTTP statuses of a 4xx that may pass when tried again: a timeout, a
 * rate limit, and a precondition Teams failed (412), which Microsoft's
 * guidance retries with a 429.
 */
const passingStatuses: ReadonlySet<number> = new Set([408, 412, 429]);

/**
 * How to take a post the platform refused, by the Chat SDK's error
 * (`@chat-adapter/shared`): a rate limit (`AdapterRateLimitError`) is
 * waited out, after its `retryAfter` when it names one, as is anything
 * that may pass (a network error, a 5xx, a 408, 412 or 429); a bot no
 * longer in the conversation (`PermissionError`, Teams' 403), or a
 * conversation that no longer exists (404, which Teams' adapter throws as
 * a `NetworkError` holding its HTTP error), is `gone`, as nobody can read
 * what it would post; any other 4xx is `refused` for what it says.
 * Slack's adapter throws its Web API's refusals as they come, by Slack's
 * own code: a conversation nobody can read is `gone`, an error on Slack's
 * side passes, and the rest is `refused` for what it says. A failure that
 * may or may not have reached the platform (a network error) is tried
 * again: a rare post twice rather than one lost.
 */
export const refusalOf = (
  error: unknown
): "gone" | "refused" | { afterMs: number | undefined } => {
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
    return "gone";
  }
  if (
    status !== undefined &&
    status >= 400 &&
    status < 500 &&
    !passingStatuses.has(status)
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
 * a post it refused as forbidden is counted as the app uninstalled
 * (`uninstalled`: Teams answers 403 to a bot no longer in the chat, which
 * its adapter throws as a `PermissionError`). Throws what posting threw.
 */
export const channelPoster = async (
  env: Env,
  platform: ChatChannel,
  threadId: string
): Promise<Conversation> => {
  const adapter = await adapterFor(env, platform);
  if (adapter === undefined) {
    throw new Error(`No adapter posts to ${platform}`);
  }
  return {
    id: threadId,
    post: async (content) => {
      try {
        return await adapter.postMessage(threadId, content);
      } catch (error) {
        if (error instanceof Error && error.name === "PermissionError") {
          await countSignal(env, platform, "uninstalled");
        }
        throw error;
      }
    },
    startTyping: async () => {
      await adapter.startTyping(threadId);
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

/** `post`, best effort: what it couldn't is logged as `what`. */
const quietly = async (
  what: string,
  post: () => Promise<unknown>
): Promise<void> => {
  try {
    await post();
  } catch (error) {
    log.warn("channel.post_failed", { what, ...errorFields(error) });
  }
};

/** A question its conversation posted the end of (`afterAnswers`). */
export interface PostedAnswer {
  /** Its request (stephen-requests.ts), if it is one. */
  request: string | null;
  question: string;
  /** When it was asked, in ms. */
  askedAt: number;
  /** What it was answered; empty for nothing. */
  text: string;
  /** Why it got a line instead, if it did. */
  line?: RefusedLine;
}

/**
 * What follows the answers a conversation posted, each once and best
 * effort: where the platform took them (`reached`), when one answered,
 * its offers, that he only answers there when that refused something, and,
 * in a direct message, the offer to connect their own
 * Microsoft 365, and how they ended counted. Then each question's request
 * settled with what its turn's code did (`calls`): heard, and, when it
 * was answered, sorted first. `answersOnly`: whether a change was declined
 * already as he only answers there.
 */
export const afterAnswers = async (
  env: Env,
  thread: Conversation,
  {
    platform,
    userId,
    direct,
    chat,
    locale,
    answers,
    calls,
    answersOnly: declined,
    reached,
  }: {
    platform: ChatChannel;
    userId: string;
    direct: boolean;
    chat: ChatRef;
    locale: ChannelLocale;
    answers: readonly PostedAnswer[];
    calls: readonly ToolCall[];
    answersOnly: boolean;
    reached: boolean;
  }
): Promise<void> => {
  const answered = answers.filter(
    ({ text, line }) => line === undefined && text !== ""
  );
  const [first] = answered;
  const lined = answers.find(({ line }) => line !== undefined)?.line;
  if (reached && first !== undefined) {
    let answersOnly =
      declined || calls.some(({ reason }) => reason === "agent.answers_only");
    await quietly("offers", async () => {
      try {
        await postOffers(
          env,
          thread,
          { chat, userId, requestId: first.request, platform },
          locale
        );
      } catch (error) {
        if (agentErrors.codeOf(error) !== "agent.answers_only") {
          throw error;
        }
        answersOnly = true;
      }
    });
    // What they asked to have done, refused as he only answers here
    // (stephen-reach.ts `requireActs`): said in his own words, not left to
    // the model.
    if (answersOnly) {
      await quietly("answers_only", async () => {
        await thread.post(say("answersOnly", locale));
      });
    }
    const asked = answered.at(-1);
    if (direct && asked !== undefined) {
      await quietly("connect_own", async () => {
        await offerConnectOwn(env, thread, {
          userId,
          platform,
          question: asked.question,
          locale,
        });
      });
    }
  }
  if (reached && lined !== undefined) {
    const signal = signalOfLine[lined];
    if (signal !== null) {
      await countSignal(env, platform, signal);
    }
  } else if (reached && first !== undefined) {
    await countAnswered(env, platform, Date.now() - first.askedAt);
  }
  // What the turns did is added to each request once: a request answered
  // twice here (as its run waited on a change it held, and once that same
  // run heard it decided) is still settled for each answer, as the
  // strongest of them.
  const heard = new Map<string, Heard>();
  for (const { request, question, text, line } of answers) {
    if (request === null) {
      continue;
    }
    const ended = line === undefined ? "answered" : endOfLine[line];
    const record =
      heard.get(request) ??
      // oxlint-disable-next-line no-await-in-loop -- few, in order
      (await heardRequest(env, request, { calls }));
    heard.set(request, record);
    const sorted =
      line !== undefined || text === ""
        ? null
        : // oxlint-disable-next-line no-await-in-loop -- few, in order
          await sortRequest(env, {
            userId,
            platform,
            message: question,
            answer: text,
            judge: answerDecides(ended, record),
          });
    // oxlint-disable-next-line no-await-in-loop -- few, in order
    await settleRequest(env, request, { ended, sorted });
  }
};

/**
 * Hands each member's message to their own conversation for its thread
 * (channel-conversation.ts `receive`), which has it once this returns:
 * the answer is that conversation's to post. What they asked before Grasp
 * knew them, if it was kept for them, goes first, so they needn't ask it
 * again. One the conversation refused gets Stephen's line for why, and
 * one that can't be handed over the line that something went wrong,
 * never silence. A file or a picture with it isn't read: Stephen says so
 * first, then answers what the message says, if it says anything.
 */
export const answerInChat =
  (env: Env) =>
  async (
    accepted: Pick<ChannelMessage, "platform" | "userId" | "kept" | "place"> & {
      /** Where it was written: its ID, and a line posted there. */
      thread: { id: string; post: (line: string) => Promise<unknown> };
      message: Pick<
        ChannelMessage["message"],
        "id" | "formatted" | "raw" | "attachments"
      >;
    }
  ): Promise<void> => {
    const { message, thread, kept, platform, userId, place } = accepted;
    const fallback = appLocale(message.raw);
    const text = wordsWithQuotes(message.formatted).trim();
    const locale = languageOf(text, fallback);
    const withFile = message.attachments.length > 0;
    if (text === "" && kept === undefined) {
      // A file alone, or a sticker: nothing to answer but this line.
      await thread.post(say(withFile ? "filesUnread" : "textOnly", locale));
      return;
    }
    if (withFile) {
      // Best effort: what they wrote is answered whether or not the
      // platform took the line.
      try {
        await thread.post(say("filesUnread", locale));
      } catch (error) {
        log.warn("channel.post_failed", {
          what: "files_unread",
          ...errorFields(error),
        });
        await countSignal(env, platform, "send_failed");
      }
    }
    const refused = async (error: unknown, messageId: string) => {
      await notTaken(env, thread, { platform, messageId, locale, error });
    };
    let into: ReturnType<typeof channelConversation>;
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
      into = channelConversation(env, ref);
    } catch (error) {
      await refused(error, message.id);
      return;
    }
    const handed = { personId: userId, request: true };
    const asked = [
      // What they asked before Grasp knew them: a message of its own.
      ...(kept === undefined
        ? []
        : [
            {
              messageId: `${message.id}:kept`,
              text: kept,
              locale: languageOf(kept, fallback),
            },
          ]),
      // A sign-in's "👍" or a sticker after a kept question needs no line.
      ...(text === "" ? [] : [{ messageId: message.id, text, locale }]),
    ];
    for (const each of asked) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- in the order asked
        await into.receive({ ...handed, ...each });
      } catch (error) {
        // oxlint-disable-next-line no-await-in-loop -- in the order asked
        await refused(error, each.messageId);
        return;
      }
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
