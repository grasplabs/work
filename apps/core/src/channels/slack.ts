/**
 * Slack as a door into core: the Chat SDK's Slack adapter, with every
 * request it is handed checked here, before anything of it reaches a
 * handler, as really sent by Slack for this client's app.
 *
 * Threat model, and how each is closed:
 *
 * - Anyone on the internet posting here. Every request must carry Slack's
 *   signature (`x-slack-signature`): `v0=` and the HMAC-SHA256, under the
 *   client's app's signing secret (`SLACK_SIGNING_SECRET`), of `v0:`, the
 *   request's timestamp, `:` and its body exactly as sent. One without it,
 *   or with another, is refused; the comparison is the platform's own
 *   constant-time verify.
 * - A captured request sent again. Its timestamp
 *   (`x-slack-request-timestamp`) is signed with it and must be within
 *   five minutes of core's clock; within that window the door takes each
 *   event once, by its `event_id`.
 * - Another workspace's app. Only this client's signing secret signs: a
 *   request any other Slack app was sent fails its check.
 * - Misconfiguration. Without `SLACK_SIGNING_SECRET` the door answers 404
 *   and every request would be refused: nothing falls back to accepting.
 * - The adapter's own check. The adapter is always given this verifier,
 *   which takes precedence over everything else it would check with.
 *
 * Everything the adapter sends goes out through connect, which holds the
 * bot's token: core builds the adapter with the placeholder connect swaps
 * for it (`channelCredentialPlaceholder`).
 */
import { SlackAdapter } from "@chat-adapter/slack";
import { platformNameSchema } from "@grasp-os/shared/channel-accounts";
import { channelCredentialPlaceholder } from "@grasp-os/shared/channel-requests";
import { fromHex } from "@grasp-os/shared/encoding";
import { log } from "@grasp-os/shared/log";
import type { Logger } from "chat";
import { z } from "zod";

import { SlackWords } from "./slack-words.ts";
import { connectSend, throughConnect } from "./through-connect.ts";

/** How far a request's timestamp may be from core's clock. */
const toleranceSeconds = 5 * 60;

const signaturePattern = /^v0=(?<mac>[0-9a-f]{64})$/u;
const timestampPattern = /^\d{1,12}$/u;

/** Why a Slack request was refused, as the log says it. */
type Refusal = "unconfigured" | "signature" | "timestamp" | "mac";

/** Why `request` isn't Slack's, signed for this client's app, or undefined. */
const refusalOf = async (
  env: Env,
  request: Request,
  body: string,
  now: number
): Promise<Refusal | undefined> => {
  const secret = env.SLACK_SIGNING_SECRET;
  if (secret === undefined || secret === "") {
    return "unconfigured";
  }
  const sent = signaturePattern.exec(
    request.headers.get("x-slack-signature") ?? ""
  )?.groups?.mac;
  const mac = sent === undefined ? undefined : fromHex(sent);
  if (mac === undefined) {
    return "signature";
  }
  const timestamp = request.headers.get("x-slack-request-timestamp") ?? "";
  if (
    !timestampPattern.test(timestamp) ||
    Math.abs(now / 1000 - Number(timestamp)) > toleranceSeconds
  ) {
    return "timestamp";
  }
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"]
  );
  const signed = await crypto.subtle.verify(
    "HMAC",
    key,
    mac,
    new TextEncoder().encode(`v0:${timestamp}:${body}`)
  );
  return signed ? undefined : "mac";
};

/**
 * Whether `request`, with `body` as it was sent, is Slack's, signed for
 * this client's app within the last five minutes. A refusal is logged by
 * its reason, never with anything the request carried.
 */
export const verifiedSlackRequest = async (
  env: Env,
  request: Request,
  body: string,
  now = Date.now()
): Promise<boolean> => {
  const refusal = await refusalOf(env, request, body, now);
  if (refusal !== undefined) {
    log.info("channel.refused", { platform: "slack", reason: refusal });
    return false;
  }
  return true;
};

/**
 * Chat SDK's logs stay out of core's but for what fails, as for Teams
 * (teams.ts): only the message of a warning or an error is kept.
 */
const silent = (): void => undefined;
const slackLogger: Logger = {
  child: () => slackLogger,
  debug: silent,
  info: silent,
  warn: (message) => {
    log.warn("channel.slack", { message });
  },
  error: (message) => {
    log.error("channel.slack", { message });
  },
};

type Send = ReturnType<typeof connectSend>;

/** A `users.info` answer with a profile, whatever else it holds. */
const profileAnswerSchema = z.looseObject({
  user: z.looseObject({ profile: z.looseObject({}) }),
});

/**
 * `answer` to a request to `url`, with no address in it: a `users.info`
 * answer loses its profile's `email`. The adapter keeps every profile it
 * reads in chat state for days, and hands it on with each message; only
 * the door's own read of a sender needs the address (`slackSenderOf`),
 * so the adapter never sees one, and no store needs clearing of it.
 */
const withoutAddress = async (
  url: string,
  answer: Response
): Promise<Response> => {
  if (
    new URL(url).pathname !== "/api/users.info" ||
    !answer.ok ||
    answer.headers.get("content-type")?.includes("json") !== true
  ) {
    return answer;
  }
  const body: unknown = await answer.json();
  const parsed = profileAnswerSchema.safeParse(body);
  const headers = new Headers(answer.headers);
  headers.delete("content-length");
  if (!parsed.success) {
    return Response.json(body, { status: answer.status, headers });
  }
  const { user } = parsed.data;
  const { email: _, ...profile } = user.profile;
  return Response.json(
    { ...parsed.data, user: { ...user, profile } },
    { status: answer.status, headers }
  );
};

/** Each env's send for the adapter: one function per env, as `connectSend` keeps. */
const adapterSends = new WeakMap<Env, Send>();

/** How the adapter sends through connect: as `connectSend`, its answers {@link withoutAddress}. */
const adapterSendOf = (env: Env): Send => {
  const kept = adapterSends.get(env);
  if (kept !== undefined) {
    return kept;
  }
  const send = connectSend(env, "slack");
  const adapterSend: Send = async (input, init) => {
    const request = new Request(input, init);
    return await withoutAddress(request.url, await send(request));
  };
  adapterSends.set(env, adapterSend);
  return adapterSend;
};

class ReadingSlackAdapter extends SlackAdapter {
  protected override readonly formatConverter = new SlackWords();
}

/**
 * Slack's adapter for this client's app, every request it is handed checked
 * by {@link verifiedSlackRequest}. Slack's Web API client sends through
 * axios, and every request it makes is handed to connect
 * ({@link throughConnect}), which sends it on with the bot's token in
 * place of the placeholder, or refuses it. Connect waits out
 * Slack's rate limits itself, so the client tries nothing again; nor does
 * the adapter stream, which Slack's streaming methods would need. It
 * never sees anyone's address ({@link withoutAddress}).
 */
export const slackAdapter = (env: Env): SlackAdapter => {
  const send = adapterSendOf(env);
  return new ReadingSlackAdapter({
    webhookVerifier: async (request, body) =>
      await verifiedSlackRequest(env, request, body),
    botToken: channelCredentialPlaceholder,
    fetch: send,
    nativeStreaming: false,
    userName: "Stephen",
    logger: slackLogger,
    webClientOptions: {
      retryConfig: { retries: 0 },
      requestInterceptor: (config) => throughConnect(config, send),
    },
  });
};

/**
 * A Slack member as `users.info` answers for them (Slack's user object),
 * as far as the door reads it: their names, their address and whether
 * Slack confirmed it, and what kind of account it is.
 */
const slackUserSchema = z.object({
  ok: z.literal(true),
  user: z.object({
    name: z.string().optional(),
    real_name: z.string().optional(),
    deleted: z.boolean().optional(),
    is_bot: z.boolean().optional(),
    is_restricted: z.boolean().optional(),
    is_ultra_restricted: z.boolean().optional(),
    is_stranger: z.boolean().optional(),
    is_external: z.boolean().optional(),
    is_email_confirmed: z.boolean().optional(),
    profile: z
      .object({
        real_name: z.string().optional(),
        display_name: z.string().optional(),
        email: z.string().optional(),
      })
      .optional(),
  }),
});

/**
 * Who a Slack sender is, as the door decides whether to send them a link:
 * one of the company's own people, with their name and the address Slack
 * confirmed for them; or why not. `notAPerson`: a bot, or a deactivated
 * account. `noAddress`: Slack gave none (the client's Slack app may not
 * read addresses). `unconfirmed`: they never confirmed it. `failed`: Slack
 * couldn't be asked.
 */
export type SlackSender =
  | { kind: "person"; name: string; email: string }
  | {
      kind:
        | "guest"
        | "otherCompany"
        | "notAPerson"
        | "noAddress"
        | "unconfirmed"
        | "failed";
    };

const nameMaxLength = 100;

/**
 * What to call them: their real name, else their display name, else their
 * handle, else their id, as one line cut to what a name may be, so a name
 * never keeps a link from being sent.
 */
const nameOf = (
  userId: string,
  user: z.infer<typeof slackUserSchema>["user"]
): string => {
  const name =
    [
      user.real_name,
      user.profile?.real_name,
      user.profile?.display_name,
      user.name,
    ]
      .map((each) =>
        (each ?? "")
          .replaceAll(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ")
          // What turns the text around it, or hides in it (`oneLineText`).
          .replaceAll(/[\p{Bidi_C}\p{Cs}\u{E0000}-\u{E007F}]/gu, "")
          .trim()
          .slice(0, nameMaxLength)
          // The half left of a character cut in two.
          .replaceAll(/\p{Cs}/gu, "")
          .trim()
      )
      .find((each) => each !== "") ?? userId;
  return platformNameSchema.parse(name);
};

/** Who Slack says `userId` is, read with `users.info` through connect, as the bot. */
export const slackSenderOf = async (
  env: Env,
  userId: string
): Promise<SlackSender> => {
  let answer: unknown;
  try {
    const response = await connectSend(env, "slack")(
      "https://slack.com/api/users.info",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${channelCredentialPlaceholder}`,
          "content-type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({ user: userId }).toString(),
      }
    );
    answer = response.ok ? await response.json() : undefined;
  } catch {
    answer = undefined;
  }
  const parsed = slackUserSchema.safeParse(answer);
  if (!parsed.success) {
    return { kind: "failed" };
  }
  const { user } = parsed.data;
  if (user.deleted === true || user.is_bot === true) {
    return { kind: "notAPerson" };
  }
  if (user.is_stranger === true || user.is_external === true) {
    return { kind: "otherCompany" };
  }
  if (user.is_restricted === true || user.is_ultra_restricted === true) {
    return { kind: "guest" };
  }
  const email = z.email().safeParse(user.profile?.email);
  if (!email.success) {
    return { kind: "noAddress" };
  }
  if (user.is_email_confirmed !== true) {
    return { kind: "unconfirmed" };
  }
  return { kind: "person", name: nameOf(userId, user), email: email.data };
};
