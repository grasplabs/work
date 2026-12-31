import { durableObjectState } from "@grasp-os/chat/state";
import type { DirectoryPerson } from "@grasp-os/shared/directory";
import { errorFields, log } from "@grasp-os/shared/log";
import { jsonOf } from "@grasp-os/shared/request-body";
import { Chat } from "chat";
import type { StateAdapter } from "chat";
import { z } from "zod";

import { signInConfig } from "../auth/config.ts";
import { memberFromDirectory } from "../auth/directory-members.ts";
import { audienceMaxMembers } from "../chat/audiences.ts";
import type { Audience } from "../chat/audiences.ts";
import { inJurisdiction } from "../platform/durable-objects.ts";
import { answerInChat } from "./answer.ts";
import { helpfulAction, notHelpfulAction, signInCard } from "./cards.tsx";
import { markedQuotes, teamsWords } from "./quoted-reply.ts";
import { countSignal } from "./signals.ts";
import { stephenFor } from "./stephen-reach.ts";
import { rateRequest } from "./stephen-requests.ts";
import type { ConnectedTeamsAdapter } from "./teams-adapter.ts";
import { teamsAdapter, verifiedTeamsRequest } from "./teams.ts";
import {
  direct,
  keepConversation,
  keepFirstQuestion,
  keptIn,
  keptKey,
  messages,
  onPresses,
  takenOnce,
  told,
} from "./webhook-steps.ts";
import type { ChannelPlace, DoorLine, DoorOptions } from "./webhook-steps.ts";
import { channelLocaleOf, say } from "./words.ts";
import { inDirectory, teamsMembers, writerOf } from "./writer.ts";

// Teams' side of the door (webhook.ts, which says what comes in through it
// and what stops each): who a message is from, where it was written, and
// what is handed on or said instead.

/** How often someone Grasp hasn't seen is sent the sign-in link: once a day. */
const signInEveryMs = 24 * 60 * 60 * 1000;

/** The web's sign-in page (apps/web/src/routes/sign-in.tsx). */
const signInPath = "/sign-in";

/** How long the directory's word that it holds someone is taken. */
const heldMs = 60 * 60 * 1000;

/** How long the directory's word that it doesn't is taken. */
const notHeldMs = 5 * 60 * 1000;

/**
 * A Teams activity, as far as the door reads it. Its text is read only to
 * keep the first question of one of the client's people Grasp hasn't seen
 * yet, for after their sign-in.
 */
const activitySchema = z.object({
  type: z.string(),
  text: z.string().optional(),
  id: z.string().min(1).max(256).optional(),
  serviceUrl: z.string(),
  locale: z.string().max(64).optional(),
  from: z.object({
    id: z.string().min(1).max(256),
    aadObjectId: z.string().min(1).max(256).optional(),
  }),
  conversation: z.object({
    id: z.string().min(1).max(1024),
    conversationType: z.enum(["personal", "groupChat", "channel"]),
  }),
  attachments: z.array(z.unknown()).optional(),
  // Only whether it names a meeting (`isMeeting`): any value counts.
  channelData: z.looseObject({ meeting: z.unknown().optional() }).optional(),
  entities: z
    .array(
      z.looseObject({
        type: z.string().optional(),
        mentioned: z.object({ id: z.string().optional() }).optional(),
      })
    )
    .optional(),
});
type Activity = z.infer<typeof activitySchema>;

/** Every field of an activity the door took, to send on as Teams sent it. */
const activityFieldsSchema = z.looseObject({});

/**
 * Sends one of Stephen's lines to the conversation `activity` came from:
 * for someone who should sign in, with a button to the deployment's own
 * sign-in page. The link carries nothing of theirs and binds nothing: the
 * sign-in's ID token names them, by the object id their messages carry.
 */
const sendLine = async (
  env: Env,
  adapter: ConnectedTeamsAdapter,
  activity: Activity,
  line: DoorLine
): Promise<void> => {
  const threadId = adapter.encodeThreadId({
    conversationId: activity.conversation.id,
    serviceUrl: activity.serviceUrl,
    conversationType: activity.conversation.conversationType,
  });
  const locale = channelLocaleOf(activity.locale);
  const origin = signInConfig(env)?.origin;
  try {
    await adapter.postMessage(
      threadId,
      (line === "signIn" || line === "signInAskAgain") && origin !== undefined
        ? signInCard({ locale, url: `${origin}${signInPath}`, line })
        : say(line, locale)
    );
  } catch (error) {
    log.warn("channel.line_failed", {
      platform: "teams",
      line,
      ...errorFields(error),
    });
  }
};

/**
 * Why a Teams sender Grasp doesn't know can't be helped: a guest in the
 * client's tenant, someone from another company, or one of the client's
 * people who is no member yet. Read from the conversation's roster; if Teams
 * can't say, they are taken for someone from outside.
 */
const unknownLine = async (
  env: Env,
  adapter: ConnectedTeamsAdapter,
  activity: Activity
): Promise<DoorLine> => {
  try {
    const member = await adapter.memberOf(
      activity.serviceUrl,
      activity.conversation.id,
      activity.from.id
    );
    if (member.userRole === "guest") {
      return "guest";
    }
    const tenant = signInConfig(env)?.entra?.tenantId;
    return member.tenantId === tenant ? "signIn" : "otherCompany";
  } catch (error) {
    log.warn("channel.member_unread", {
      platform: "teams",
      ...errorFields(error),
    });
    return "otherCompany";
  }
};

/**
 * One of the client's own people Grasp hasn't seen: the sign-in link once
 * a day, nothing in between. Their first question is kept for the hour
 * only when it was asked in their direct message, and is answered there
 * alone (`keptIn`); asked where others read it, it isn't kept, and the
 * link asks them to ask again.
 */
const newcomer = async (
  state: StateAdapter,
  adapter: ConnectedTeamsAdapter,
  activity: Activity,
  oid: string
): Promise<{ line?: DoorLine }> => {
  const inDirect = activity.conversation.conversationType === "personal";
  if (inDirect) {
    await keepFirstQuestion(
      state,
      keptKey("teams", oid),
      adapter.parseMessage(activity).formatted
    );
  }
  const offered = await state.setIfNotExists(
    `door:teams:sign-in:${oid}`,
    true,
    signInEveryMs
  );
  if (!offered) {
    return {};
  }
  return { line: inDirect ? "signIn" : "signInAskAgain" };
};

/**
 * Whether `activity` @mentions the client's bot, as Teams marks a mention:
 * by the bot's id, alone or after its `28:` prefix.
 */
const mentionsBot = (env: Env, activity: Activity): boolean =>
  (activity.entities ?? []).some(
    ({ type, mentioned }) =>
      type === "mention" &&
      mentioned?.id !== undefined &&
      env.TEAMS_BOT_ID !== undefined &&
      env.TEAMS_BOT_ID !== "" &&
      (mentioned.id === env.TEAMS_BOT_ID ||
        mentioned.id.endsWith(`:${env.TEAMS_BOT_ID}`))
  );

/**
 * Whether `activity` came from a Teams meeting's chat: its channel data
 * names the meeting, or its conversation id is a meeting's. Anonymous
 * attendees, and those who dial in, can be in a meeting's chat without
 * being on the roster Teams gives a bot, so a meeting's roster is never
 * shown complete: read as having someone Grasp can't name (GRA-1820).
 */
const isMeeting = (activity: Activity): boolean =>
  activity.channelData?.meeting !== undefined ||
  // A meeting's chat's conversation id, as Teams names one.
  activity.conversation.id.startsWith("19:meeting_");

/**
 * Who is in the group chat or channel `activity` came from, read from the
 * conversation's roster (a channel's: its team's, or a private channel's
 * own): its members Grasp knows as the organization's active people, and
 * whether anyone else is in it, a guest, another tenant's, someone Grasp
 * hasn't seen, or anyone at all when the roster can't be read or is too
 * large, or in a meeting's chat (`isMeeting`). Whoever is not named
 * narrows what the answer reads to nothing.
 */
const audienceIn = async (
  env: Env,
  adapter: ConnectedTeamsAdapter,
  activity: Activity
): Promise<Audience> => {
  const nobody = { members: [], outsiders: true };
  if (isMeeting(activity)) {
    return nobody;
  }
  // A channel thread's conversation is the channel's, with `;messageid=`.
  const [conversationId = activity.conversation.id] =
    activity.conversation.id.split(";");
  let roster: Awaited<ReturnType<ConnectedTeamsAdapter["rosterOf"]>>;
  try {
    roster = await adapter.rosterOf(
      activity.serviceUrl,
      conversationId,
      audienceMaxMembers
    );
  } catch (error) {
    log.warn("channel.roster_unread", {
      platform: "teams",
      ...errorFields(error),
    });
    return nobody;
  }
  if (roster === undefined) {
    return nobody;
  }
  const tenant = signInConfig(env)?.entra?.tenantId;
  const ours = roster.flatMap(({ aadObjectId, tenantId, userRole }) =>
    aadObjectId !== undefined && tenantId === tenant && userRole !== "guest"
      ? [aadObjectId]
      : []
  );
  const known = await teamsMembers(env, ours);
  return {
    members: [...new Set(known.values())],
    outsiders:
      roster.length === 0 ||
      roster.some(({ aadObjectId }) => !known.has(aadObjectId ?? "")),
  };
};

/**
 * Where `activity` was written, by Teams' own word for its conversation:
 * a direct message only for `personal`, the person and the bot alone;
 * a group chat or channel with who is in it now.
 */
const placeOf = async (
  env: Env,
  adapter: ConnectedTeamsAdapter,
  activity: Activity
): Promise<ChannelPlace> => {
  const { conversationType } = activity.conversation;
  if (conversationType === "personal") {
    return direct;
  }
  return {
    kind: conversationType === "groupChat" ? "group" : "channel",
    audience: await audienceIn(env, adapter, activity),
  };
};

/**
 * The person the organization's directory holds under `oid`. Its word that
 * it holds them is taken for the hour when `keepHeld` (for a member it
 * made, so their messages don't each ask it again), and that it holds
 * nobody for five minutes. While it can't be read, it holds nobody, and
 * that isn't kept.
 */
const heldInDirectory = async (
  env: Env,
  state: StateAdapter,
  oid: string,
  { keepHeld }: { keepHeld: boolean }
): Promise<DirectoryPerson | null> => {
  const key = `door:teams:directory:${oid}`;
  const said = await state.get<{ person: DirectoryPerson | null }>(key);
  if (said !== null) {
    return said.person;
  }
  const person = await inDirectory(env, oid);
  if (person === null) {
    await state.set(key, { person }, notHeldMs);
  } else if (person !== undefined && keepHeld) {
    await state.set(key, { person }, heldMs);
  }
  return person ?? null;
};

/**
 * Someone neither a sign-in nor the directory vouches for, or who signed
 * in and is no member yet: the sign-in link if Teams' roster has them as
 * one of the client's own people, otherwise the line for who they are.
 */
const notKnown = async (
  env: Env,
  state: StateAdapter,
  adapter: ConnectedTeamsAdapter,
  activity: Activity,
  oid: string
): Promise<{ line?: DoorLine }> => {
  const line = await unknownLine(env, adapter, activity);
  return line === "signIn"
    ? await newcomer(state, adapter, activity, oid)
    : { line };
};

/** The line the door sends and nothing more, or the member a message is from. */
interface LetIn {
  line?: DoorLine;
  userId?: string;
  /** Where what they asked before Grasp knew them is kept (`keptIn`). */
  keptAt?: string;
  place?: ChannelPlace;
}

/** Who a message in Teams the door takes is from, and whether it lets them in. */
const letIn = async (
  env: Env,
  state: StateAdapter,
  adapter: ConnectedTeamsAdapter,
  activity: Activity
): Promise<LetIn> => {
  // Teams always says who wrote by their object id; without one, nobody
  // can be known.
  const sender = activity.from.aadObjectId ?? `id:${activity.from.id}`;
  if (!messages.take(`teams:${sender}`)) {
    log.info("channel.limited", { platform: "teams" });
    return told.take(`teams:${sender}`) ? { line: "tooFast" } : {};
  }
  if (activity.from.aadObjectId === undefined) {
    return { line: "otherCompany" };
  }
  const oid = activity.from.aadObjectId;
  const writer = await writerOf(env, "teams", oid);
  let userId: string;
  switch (writer.kind) {
    case "member": {
      // Known only from the directory: answered while it still holds them.
      if (
        writer.fromDirectory &&
        (await heldInDirectory(env, state, oid, { keepHeld: true })) === null
      ) {
        return await notKnown(env, state, adapter, activity, oid);
      }
      ({ userId } = writer);
      break;
    }
    case "removed": {
      return { line: "removed" };
    }
    case "unknown": {
      const person = await heldInDirectory(env, state, oid, {
        keepHeld: false,
      });
      if (person === null) {
        return await notKnown(env, state, adapter, activity, oid);
      }
      const made = await memberFromDirectory(env, oid, person);
      if (made === null) {
        return { line: "removed" };
      }
      if (made === undefined) {
        return await notKnown(env, state, adapter, activity, oid);
      }
      userId = made;
      break;
    }
    default: {
      return writer satisfies never;
    }
  }
  // Settings › Chat apps: whether he answers them here at all, asked
  // before anything they wrote is read.
  const reach = await stephenFor(env, userId, "teams");
  if (!reach.reaches) {
    return { line: "notTurnedOn" };
  }
  return {
    userId,
    keptAt: keptKey("teams", oid),
    place: await placeOf(env, adapter, activity),
  };
};

/**
 * What the door does with a message before the Chat SDK sees it: the line
 * it sends and nothing more, or the member it is from.
 */
const gate = async (
  env: Env,
  state: StateAdapter,
  adapter: ConnectedTeamsAdapter,
  activity: Activity
): Promise<LetIn> => {
  // A message without an id can't be told from its resends: dropped.
  if (activity.id === undefined) {
    return {};
  }
  // In a group chat or channel, only what is said to Stephen is his.
  if (
    activity.conversation.conversationType !== "personal" &&
    !mentionsBot(env, activity)
  ) {
    return {};
  }
  return (
    (await takenOnce(
      state,
      `door:teams:${activity.conversation.id}:${activity.id}`,
      async () => await letIn(env, state, adapter, activity)
    )) ?? {}
  );
};

/** Waits for the message's work, whose failure is logged: Teams was answered already. */
const settled = async (promise: Promise<unknown>): Promise<void> => {
  try {
    await promise;
  } catch (error) {
    log.error("channel.handle_failed", {
      platform: "teams",
      ...errorFields(error),
    });
  }
};

/**
 * Answers a Teams request whose body the door read: 401 unless Teams sent
 * it for the client's own bot, and otherwise 200 at once, what it holds
 * handled in the background.
 */
export const teamsResponse = async (
  request: Request,
  env: Env,
  body: string,
  ctx: Pick<ExecutionContext, "waitUntil">,
  { teamsKeys, handoff }: DoorOptions
): Promise<Response> => {
  if (!(await verifiedTeamsRequest(env, request, body, teamsKeys))) {
    ctx.waitUntil(countSignal(env, "teams", "refused"));
    return new Response("Unauthorized", { status: 401 });
  }
  const sent = jsonOf(body);
  const parsed = activitySchema.safeParse(sent);
  // Verified, but nothing the door takes (a typing indicator has a
  // `from`; an installation update may not): acknowledged, and dropped.
  if (!parsed.success || parsed.data.type !== "message") {
    return new Response(null, { status: 200 });
  }
  // What they quote marked as such, and in a direct message without the
  // message their reply quotes (quoted-reply.ts): read so by the door and
  // every handler after it. In a group chat or channel that quote stays:
  // the only copy the turn gets of what it answers.
  const alone = parsed.data.conversation.conversationType === "personal";
  const text =
    parsed.data.text === undefined
      ? undefined
      : await markedQuotes(
          // Only there does the agent keep their words as their own.
          alone
            ? teamsWords(parsed.data.text, parsed.data.attachments ?? [])
            : parsed.data.text,
          { direct: alone }
        );
  const activity = { ...parsed.data, text };
  const theirs =
    text === parsed.data.text
      ? body
      : JSON.stringify({ ...activityFieldsSchema.parse(sent), text });
  const state = durableObjectState(inJurisdiction(env, env.CHAT_STATE));
  const adapter = await teamsAdapter(env, teamsKeys);
  const { line, userId, keptAt, place } = await gate(
    env,
    state,
    adapter,
    activity
  );
  if (line !== undefined) {
    ctx.waitUntil(sendLine(env, adapter, activity, line));
  }
  if (userId === undefined) {
    return new Response(null, { status: 200 });
  }

  // Each message is handled by its own request, as `userId`'s: queued
  // behind another in its thread, the Chat SDK would hand it to whoever's
  // request is being handled, and all but the newest that waits would be
  // dropped. One sent while a turn works joins it in the person's own
  // conversation (conversation.ts).
  const chat = new Chat({
    userName: "Stephen",
    adapters: { teams: adapter },
    state,
    logger: "silent",
    concurrency: "concurrent",
  });
  const takeOn = handoff ?? answerInChat(env);
  chat.onDirectMessage(async (thread, message) => {
    // Only what the door itself took for a direct message: never one it
    // read as a group chat or channel, whatever the SDK makes of it.
    if (place?.kind !== "direct") {
      return;
    }
    await keepConversation(
      env,
      "teams",
      thread.id,
      userId,
      channelLocaleOf(activity.locale)
    );
    await takeOn({
      platform: "teams",
      userId,
      thread,
      message,
      kept:
        keptAt === undefined ? undefined : await keptIn(state, keptAt, place),
      place,
    });
  });
  onPresses(env, chat, {
    platform: "teams",
    userId,
    state,
    locale: channelLocaleOf(activity.locale),
    inDirect: place?.kind === "direct",
  });
  // A thumb on one of his answers: kept on the request it is for, only
  // when that request is the presser's own (stephen-requests.ts).
  chat.onAction([helpfulAction, notHelpfulAction], async (event) => {
    if (event.thread === null || event.value === undefined) {
      return;
    }
    const rated = await rateRequest(env, {
      userId,
      requestId: event.value,
      rating: event.actionId === helpfulAction ? "up" : "down",
    });
    if (rated) {
      await event.thread.post(say("rated", channelLocaleOf(activity.locale)));
    }
  });
  // A group chat's or channel's: only ever one that @mentioned the bot,
  // which the door let through with who is in it.
  chat.onNewMention(async (thread, message) => {
    if (place === undefined || place.kind === "direct" || thread.isDM) {
      return;
    }
    // What they asked before Grasp knew them waits for their direct message.
    await takeOn({
      platform: "teams",
      userId,
      thread,
      message,
      place,
    });
  });
  // Answered at once: the platform gives up on a webhook long before an
  // answer is ready, and sends it again. The message is handled after,
  // as the request's background work.
  const background = (promise: Promise<unknown>): void => {
    ctx.waitUntil(settled(promise));
  };
  const handled = async (): Promise<void> => {
    await chat.webhooks.teams(
      new Request(request.url, {
        method: "POST",
        headers: request.headers,
        body: theirs,
      }),
      { waitUntil: background }
    );
  };
  background(handled());
  return new Response(null, { status: 200 });
};
