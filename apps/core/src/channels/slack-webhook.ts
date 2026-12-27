import { durableObjectState } from "@grasp-os/chat/state";
import { errorFields, log } from "@grasp-os/shared/log";
import { jsonOf } from "@grasp-os/shared/request-body";
import { Chat } from "chat";
import type { StateAdapter } from "chat";
import { z } from "zod";

import { inJurisdiction } from "../platform/durable-objects.ts";
import { offerChannelLink } from "./accounts.ts";
import { answerInChat } from "./answer.ts";
import { signInCard } from "./cards.tsx";
import { countSignal } from "./signals.ts";
import { SlackWords } from "./slack-words.ts";
import { slackAdapter, slackSenderOf, verifiedSlackRequest } from "./slack.ts";
import { stephenFor } from "./stephen-reach.ts";
import {
  direct,
  keepConversation,
  keepFirstQuestion,
  keptIn,
  keptKey,
  messages,
  onPresses,
  seenTtlMs,
  takenOnce,
  told,
} from "./webhook-steps.ts";
import type { ChannelHandoff, DoorLine } from "./webhook-steps.ts";
import { say } from "./words.ts";
import { writerOf } from "./writer.ts";

// Slack's side of the door (webhook.ts, which says what comes in through it
// and what stops each): events and presses, signed by Slack, from people
// known only by the Slack account they linked to Grasp.

/**
 * A press on a button in Slack, as far as the door reads one
 * (`block_actions`, form-encoded as `payload=`): who pressed, where, and
 * the interaction's own id; never what the button carries, which the
 * press's handler reads.
 */
const slackPressSchema = z.object({
  type: z.string(),
  trigger_id: z.string().min(1).max(256),
  user: z.object({ id: z.string().min(1).max(64) }),
  channel: z.object({ id: z.string().min(1).max(64) }).optional(),
});

/** A Slack direct message's channel: its id starts with `D`. */
const directMessagePattern = /^D[A-Z0-9]+$/u;

/**
 * The Chat SDK for one Slack request: each message handled by its own
 * request, as Teams' are (teams-webhook.ts `teamsResponse`).
 */
const slackChat = (env: Env, state: StateAdapter) =>
  new Chat({
    userName: "Stephen",
    adapters: { slack: slackAdapter(env) },
    state,
    logger: "silent",
    concurrency: "concurrent",
  });

/** Hands `chat` the request Slack sent, whose body the door read already. */
const handToChat = async (
  chat: ReturnType<typeof slackChat>,
  request: Request,
  body: string,
  ctx: Pick<ExecutionContext, "waitUntil">
): Promise<Response> =>
  await chat.webhooks.slack(
    new Request(request.url, {
      method: "POST",
      headers: request.headers,
      body,
    }),
    {
      waitUntil: (promise) => {
        ctx.waitUntil(promise);
      },
    }
  );

/**
 * Answers a press on a button of a card Stephen sent in Slack, signed by
 * Slack for this client's app (the caller checked): as a message is let
 * in (`slackGate`), only a linked member's, in their own direct message,
 * taken once by its interaction's id, within their rate, while Settings ›
 * Stephen lets him answer them in Slack; then the same handlers as a press
 * in Teams (`onPresses`). Anything else is acknowledged and runs nothing,
 * without a word: nobody else was ever sent a card to press.
 */
const slackPressResponse = async (
  request: Request,
  env: Env,
  body: string,
  ctx: Pick<ExecutionContext, "waitUntil">
): Promise<Response> => {
  const acknowledged = new Response(null, { status: 200 });
  const parsed = slackPressSchema.safeParse(
    jsonOf(new URLSearchParams(body).get("payload") ?? "")
  );
  if (!parsed.success || parsed.data.type !== "block_actions") {
    return acknowledged;
  }
  const { trigger_id: triggerId, user, channel } = parsed.data;
  if (channel === undefined || !directMessagePattern.test(channel.id)) {
    return acknowledged;
  }
  const state = durableObjectState(inJurisdiction(env, env.CHAT_STATE));
  const first = await state.setIfNotExists(
    `door:slack:press:${triggerId}`,
    true,
    seenTtlMs
  );
  if (!first || !messages.take(`slack:${user.id}`)) {
    return acknowledged;
  }
  const writer = await writerOf(env, "slack", user.id);
  if (writer.kind !== "member") {
    return acknowledged;
  }
  const reach = await stephenFor(env, writer.userId, "slack");
  if (!reach.reaches) {
    return acknowledged;
  }
  const chat = slackChat(env, state);
  // Slack names no language a person reads: in English, as its lines are.
  onPresses(env, chat, {
    platform: "slack",
    userId: writer.userId,
    state,
    locale: "en",
    // Only a press in their direct message gets this far.
    inDirect: true,
  });
  return await handToChat(chat, request, body, ctx);
};

/**
 * A Slack request, as far as the door reads one: Slack's URL check, or an
 * event's envelope and who sent it where. Its text is read only to keep
 * the first question of someone who hasn't linked their Slack account yet,
 * for after they have, as Teams' is (`keepFirstQuestion`).
 */
const slackPayloadSchema = z.object({
  type: z.string(),
  challenge: z.string().min(1).max(256).optional(),
  event_id: z.string().min(1).max(256).optional(),
  event: z
    .object({
      type: z.string(),
      subtype: z.string().optional(),
      text: z.string().optional(),
      bot_id: z.string().optional(),
      user: z.string().min(1).max(64).optional(),
      channel: z.string().min(1).max(64),
      channel_type: z.string().optional(),
      ts: z.string().max(64),
      thread_ts: z.string().max(64).optional(),
    })
    .optional(),
});
type SlackEvent = NonNullable<z.infer<typeof slackPayloadSchema>["event"]>;

/**
 * The subtypes of Slack's message events the door takes: none, a message
 * as typed, and `file_share`, one sent with a file, whose file Stephen
 * says he can't read (answer.ts) before he answers what it says.
 */
const takenSubtypes: ReadonlySet<string | undefined> = new Set([
  undefined,
  "file_share",
]);

/**
 * The thread a Slack message is in, as the adapter names it: a direct
 * message's conversation itself, a channel's message's own thread.
 */
const slackThreadOf = (event: SlackEvent): string => {
  const threadTs =
    event.channel_type === "im"
      ? (event.thread_ts ?? "")
      : (event.thread_ts ?? event.ts);
  return `slack:${event.channel}:${threadTs}`;
};

/**
 * What the door does with a Slack message before the Chat SDK sees it, as
 * `gate` does with Teams': the line it sends and nothing more, a link for
 * someone who hasn't linked their Slack account, whose first question is
 * kept for the hour as a Teams newcomer's is, or the member it is from.
 * Slack names no language a person reads, so lines are in English.
 */
const slackGate = async (
  env: Env,
  state: StateAdapter,
  event: SlackEvent & { user: string }
): Promise<{ line?: DoorLine; link?: true; userId?: string }> => {
  if (!messages.take(`slack:${event.user}`)) {
    log.info("channel.limited", { platform: "slack" });
    return told.take(`slack:${event.user}`) ? { line: "tooFast" } : {};
  }
  // A direct message only as Slack names one, both ways it does: its
  // event's type and its conversation's id. A group DM (`mpim`) or a
  // channel is no one's alone.
  if (
    event.channel_type !== "im" ||
    !directMessagePattern.test(event.channel)
  ) {
    return { line: "privateOnly" };
  }
  const writer = await writerOf(env, "slack", event.user);
  if (writer.kind === "member") {
    // Settings › Chat apps, as for Teams: whether he answers them in Slack
    // at all, asked before anything they wrote is read.
    const reach = await stephenFor(env, writer.userId, "slack");
    return reach.reaches ? { userId: writer.userId } : { line: "notTurnedOn" };
  }
  await keepFirstQuestion(
    state,
    keptKey("slack", event.user),
    new SlackWords().toAst(event.text ?? "")
  );
  return { link: true };
};

/** Sends one of Stephen's lines, or a link to sign in by, to `event`'s thread. */
const sendSlackLine = async (
  env: Env,
  origin: string,
  event: SlackEvent & { user: string },
  line: DoorLine | "link"
): Promise<void> => {
  const adapter = slackAdapter(env);
  try {
    if (line === "link") {
      // A link links only for the person whose address Slack has for the
      // account (accounts.ts): no link without one, and none for a guest,
      // someone from another company or a bot.
      const sender = await slackSenderOf(env, event.user);
      if (sender.kind !== "person") {
        log.info("channel.link_refused", {
          platform: "slack",
          reason: sender.kind,
        });
        if (sender.kind !== "notAPerson") {
          await adapter.postMessage(
            slackThreadOf(event),
            say(
              sender.kind === "guest" || sender.kind === "otherCompany"
                ? sender.kind
                : "cantLinkYet",
              "en"
            )
          );
        }
        return;
      }
      const { path } = await offerChannelLink(env, {
        platform: "slack",
        platformUserId: event.user,
        name: sender.name,
        email: sender.email,
      });
      await adapter.postMessage(
        slackThreadOf(event),
        signInCard({ locale: "en", url: new URL(path, origin).href })
      );
      return;
    }
    await adapter.postMessage(slackThreadOf(event), say(line, "en"));
  } catch (error) {
    log.warn("channel.line_failed", {
      platform: "slack",
      line,
      ...errorFields(error),
    });
  }
};

/**
 * Answers a Slack request whose body the door read: 401 unless Slack
 * signed it for this client's app, the URL check's challenge, and
 * otherwise 200 at once, Slack's event handled in the background.
 */
export const slackResponse = async (
  request: Request,
  env: Env,
  body: string,
  ctx: Pick<ExecutionContext, "waitUntil">,
  handoff: ChannelHandoff | undefined
): Promise<Response> => {
  if (!(await verifiedSlackRequest(env, request, body))) {
    ctx.waitUntil(countSignal(env, "slack", "refused"));
    return new Response("Unauthorized", { status: 401 });
  }
  // A press on a button comes form-encoded, every event as JSON.
  if (
    request.headers
      .get("content-type")
      ?.startsWith("application/x-www-form-urlencoded") === true
  ) {
    return await slackPressResponse(request, env, body, ctx);
  }
  const parsed = slackPayloadSchema.safeParse(jsonOf(body));
  if (!parsed.success) {
    return new Response(null, { status: 200 });
  }
  const { type, challenge, event_id: eventId, event } = parsed.data;
  if (type === "url_verification" && challenge !== undefined) {
    return Response.json({ challenge });
  }
  // Only a person's new message, a file shared with it too: the bot's own,
  // edits and the rest are acknowledged and dropped.
  if (
    type !== "event_callback" ||
    eventId === undefined ||
    event?.type !== "message" ||
    !takenSubtypes.has(event.subtype) ||
    event.bot_id !== undefined ||
    event.user === undefined
  ) {
    return new Response(null, { status: 200 });
  }
  const from = { ...event, user: event.user };
  const state = durableObjectState(inJurisdiction(env, env.CHAT_STATE));
  const taken = await takenOnce(
    state,
    `door:slack:${eventId}`,
    async () => await slackGate(env, state, from)
  );
  const { line, link, userId } = taken ?? {};
  const { origin } = new URL(request.url);
  if (line !== undefined || link !== undefined) {
    ctx.waitUntil(sendSlackLine(env, origin, from, line ?? "link"));
  }
  if (userId === undefined) {
    return new Response(null, { status: 200 });
  }
  // As for Teams: each message by its own request, answered by the same
  // agent in the person's own chat for Slack (answer.ts).
  const chat = slackChat(env, state);
  const takeOn = handoff ?? answerInChat(env);
  chat.onDirectMessage(async (thread, message) => {
    await keepConversation(env, "slack", thread.id, userId);
    await takeOn({
      platform: "slack",
      userId,
      thread,
      message,
      // What they asked before they linked their account, answered first.
      kept: await keptIn(state, keptKey("slack", from.user), direct),
      place: direct,
    });
  });
  return await handToChat(chat, request, body, ctx);
};
