import {
  createExecutionContext,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { confirmAction } from "../src/channels/cards.tsx";
import type { ChannelMessage } from "../src/channels/webhook-steps.ts";
import { channelResponse } from "../src/channels/webhook.ts";
import { channelAccounts } from "../src/db/core/schema.ts";
import {
  slackApp,
  slackPeopleUrl,
  slackPostedUrl,
} from "./connect-providers.ts";
import type { Idp } from "./idp.ts";
import { signedInApi, unique } from "./sign-in.ts";
import { providers, requestsSettled } from "./teams-webhook.ts";

// Signed Slack events and button presses through the real channel door.
// Separate entry, conversation and confirmation suites keep the number
// of objects whose alarms are cleared at the end of each file small.
// Each file calls mockIdp() and watched() to install its own hooks.

const hex = (bytes: ArrayBuffer): string =>
  Array.from(new Uint8Array(bytes), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");

/** Slack's signature of `body` at `timestamp`, under `secret`. */
const signature = async (
  body: string,
  timestamp: number,
  secret: string = slackApp.signingSecret
): Promise<string> => {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const mac = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`v0:${timestamp}:${body}`)
  );
  return `v0=${hex(mac)}`;
};

interface Sent {
  /**
   * How the body goes: as JSON, as Slack sends events (the default), or
   * form-encoded as `payload=`, as Slack sends a press on a button.
   */
  form?: boolean;
  /** Slack's headers, or none of them (`null`). */
  signed?: { timestamp?: number; secret?: string; body?: string } | null;
  doorEnv?: Env;
  /** Whether the door hands messages to the test (`true`) or to the agent. */
  caught?: boolean;
}

const callSchema = z.array(
  z.object({
    method: z.string(),
    fields: z.record(z.string(), z.unknown()),
    authorized: z.boolean(),
  })
);

/** Has the fake Slack answer `users.info` for `slackUser` with `user`, or with an error for `null`. */
export const toldSlack = async (slackUser: string, user: object | null) => {
  await providers().fetch(slackPeopleUrl, {
    method: "POST",
    body: JSON.stringify({ id: slackUser, user }),
  });
};

/** Every call Slack was sent. */
const slackSawAll = async () => {
  const response = await providers().fetch(slackPostedUrl);
  return callSchema.parse(await response.json());
};

/** Calls Slack received for this channel. */
export const slackSawIn = async (channel: string) => {
  const all = await slackSawAll();
  return all.filter(({ fields }) => fields.channel === channel);
};

/**
 * Posts `payload` to the door as Slack would, signed unless `signed` says
 * otherwise, and waits for what it does in the background: its status,
 * its body, and the messages it handed on.
 */
export const post = async (
  payload: unknown,
  { form = false, signed = {}, doorEnv = env, caught = true }: Sent = {}
) => {
  const body = form
    ? new URLSearchParams({ payload: JSON.stringify(payload) }).toString()
    : JSON.stringify(payload);
  const headers = new Headers({
    "content-type": form
      ? "application/x-www-form-urlencoded"
      : "application/json",
  });
  if (signed !== null) {
    const timestamp = signed.timestamp ?? Math.floor(Date.now() / 1000);
    headers.set("x-slack-request-timestamp", String(timestamp));
    headers.set(
      "x-slack-signature",
      await signature(signed.body ?? body, timestamp, signed.secret)
    );
  }
  // A message handed to its conversation, answered in its own time: what
  // its channel was sent before it, read before the door has it, as the
  // turn may post its card before the door's own work ends.
  const asked = z
    .object({ event: z.object({ ts: z.string(), channel: z.string() }) })
    .safeParse(payload).data?.event;
  const before =
    caught || asked === undefined ? undefined : await slackSawIn(asked.channel);
  const handed: ChannelMessage[] = [];
  const ctx = createExecutionContext();
  const response = await channelResponse(
    new Request("https://acme.grasp.test/api/channels/slack", {
      method: "POST",
      headers,
      body,
    }),
    doorEnv,
    "slack",
    "request-1",
    ctx,
    caught
      ? {
          handoff: async (message) => {
            handed.push(message);
            await Promise.resolve();
          },
        }
      : {}
  );
  const text = await response.text();
  await waitOnExecutionContext(ctx);
  if (asked !== undefined && before !== undefined) {
    await requestsSettled([`slack:${asked.ts}`], async () => {
      const now = await slackSawIn(asked.channel);
      return now.slice(before.length);
    });
  }
  return { status: response.status, text, handed };
};

/** A message `user` sent the bot in `channel`, as Slack posts one. */
export const messageFrom = (
  user: string,
  {
    // Upper case, as Slack's ids are.
    channel = `D${unique().toUpperCase()}`,
    channelType = "im",
    extra = {},
  }: { channel?: string; channelType?: string; extra?: object } = {}
) => ({
  type: "event_callback",
  team_id: "TACME",
  api_app_id: "ASTEPHEN",
  event_id: `Ev${unique()}`,
  event_time: Math.floor(Date.now() / 1000),
  event: {
    type: "message",
    user,
    text: "What's on my calendar today?",
    // Unique, as Slack's are: the Chat SDK takes a message once by it.
    ts: `${Math.floor(Date.now() / 1000)}.${String(
      crypto.getRandomValues(new Uint32Array(1))[0] ?? 0
    )
      .padStart(10, "0")
      .slice(0, 6)}`,
    channel,
    channel_type: channelType,
    ...extra,
  },
});

/**
 * A press by `user` on button `actionId` of a message the bot sent in
 * `channel`, carrying `value`, as Slack posts one (`block_actions`).
 */
export const pressFrom = (
  user: string,
  {
    channel = `D${unique().toUpperCase()}`,
    actionId = confirmAction,
    value,
  }: { channel?: string; actionId?: string; value: string }
) => {
  const ts = `${Math.floor(Date.now() / 1000)}.000100`;
  return {
    type: "block_actions",
    team: { id: "TACME", domain: "acme" },
    api_app_id: "ASTEPHEN",
    user: { id: user, username: "ben", name: "ben", team_id: "TACME" },
    channel: { id: channel, name: "directmessage" },
    container: {
      type: "message",
      message_ts: ts,
      channel_id: channel,
      is_ephemeral: false,
    },
    message: { type: "message", ts, user: "UBOT", text: "Card" },
    trigger_id: `trigger-${unique()}`,
    response_url: "https://hooks.slack.test/actions/T/1/x",
    actions: [
      {
        type: "button",
        block_id: "actions",
        action_id: actionId,
        value,
        action_ts: ts,
      },
    ],
  };
};

/** A Slack account linked to `userId`: its id. */
export const linkedTo = async (userId: string): Promise<string> => {
  const slackUser = `U${unique()}`;
  await drizzle(env.DB).insert(channelAccounts).values({
    id: crypto.randomUUID(),
    platform: "slack",
    platformUserId: slackUser,
    userId,
    linkedAt: new Date(),
    linkedHow: "sign_in_link",
  });
  return slackUser;
};

/** Someone with a Slack account linked to their Grasp person. */
export const linkedPerson = async (idp: Idp) => {
  const { userId, api } = await signedInApi(idp, "user");
  return { userId, slackUser: await linkedTo(userId), api };
};

/** A word no other text holds. */
export const marker = (): string => `m${unique()}`;
