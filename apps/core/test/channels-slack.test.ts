import { personalBrainOf } from "@grasp-os/brain-next/contract";
import { durableObjectState } from "@grasp-os/chat/state";
import {
  createExecutionContext,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { chatAgentId } from "../src/agent-scope.ts";
import { memberOf } from "../src/auth/identity.ts";
import { addSource, rememberAs } from "../src/brain-next.ts";
import { personOnChannel } from "../src/channels/accounts.ts";
import {
  confirmAction,
  pressOf,
  startAction,
  undoAction,
} from "../src/channels/cards.tsx";
import { channelResponse } from "../src/channels/door.ts";
import type { ChannelMessage } from "../src/channels/door.ts";
import { inertOn } from "../src/channels/inert.ts";
import { say } from "../src/channels/words.ts";
import { personalWorkspaceId } from "../src/chats-rpc.ts";
import {
  channelConversations,
  channelAccounts,
  channelLinks,
} from "../src/db/core/schema.ts";
import { inJurisdiction, workspace } from "../src/durable-objects.ts";
import { shareWorkflowResource } from "../src/workflow-members.ts";
import {
  createWorkflowResource,
  setWorkflowAskable,
} from "../src/workflow-resources.ts";
import { codeStep, keptAnswersOf, says, toolStep } from "./agent-chat.ts";
import { requestGranted } from "./apps.ts";
import { chatIdsOf } from "./code-step-trace.ts";
import {
  slackApp,
  slackPeopleUrl,
  slackPerson,
  slackPostedUrl,
} from "./connect-providers.ts";
import { pause } from "./connection-pause.ts";
import { heldFor } from "./held-in-connect.ts";
import { mockIdp } from "./idp.ts";
import { attacks, ordinary } from "./inert-answers.ts";
import { saveInstructions } from "./instruction-saves.ts";
import { anyNamesOf, greetingOf } from "./json-workflow-apps.ts";
import { mailConnection } from "./mail-connection.ts";
import { fakeProvider } from "./model-provider.ts";
import {
  callOf,
  hiddenTitle,
  hiddenTitleShown,
  liveNotes,
  noteTitles,
  ownSource,
  writesNote,
} from "./notes-app.ts";
import { acmeTenant } from "./sign-in-config.ts";
import {
  entraPerson,
  openRpc,
  outcome,
  signedIn,
  signedInApi,
  unique,
} from "./sign-in.ts";
import { startedThrough } from "./started-chats.ts";
import {
  memberAnsweredBy,
  requestsSettled,
  messageFrom as teamsMessageFrom,
  post as postToTeams,
  reached,
  watched,
} from "./teams-door.ts";
import { testBinding } from "./test-env.ts";
import { publishDefinition } from "./workflow-publishing.ts";

// Slack as a door into core (src/channels/slack.ts, src/channels/door.ts),
// from its threat model first: a request Slack didn't sign for this
// client's app, one signed for a moment long gone, and one changed after
// signing are each refused with a 401 before anything is read; a resent
// event is taken once. Then who gets in: only a person who linked their
// Slack account to Grasp, in their own direct message with the bot.
// Anyone else gets one line, or the link to sign in by, sent through
// connect to the fake Slack behind it (test/connect-providers.ts).

const idp = mockIdp();

watched();

const isFetcher = (value: unknown): value is Fetcher =>
  typeof value === "object" && value !== null && "fetch" in value;

const providers = (): Fetcher => {
  const binding = testBinding("CONNECT_PROVIDERS");
  if (!isFetcher(binding)) {
    throw new TypeError("Expected the providers Worker as CONNECT_PROVIDERS");
  }
  return binding;
};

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
    /** A message posted: the ID Slack gave it. */
    ts: z.string().optional(),
    fields: z.record(z.string(), z.unknown()),
    authorized: z.boolean(),
  })
);

/** Has the fake Slack answer `users.info` for `slackUser` with `user`, or with an error for `null`. */
const toldSlack = async (slackUser: string, user: object | null) => {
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

const slackSawIn = async (channel: string) => {
  const all = await slackSawAll();
  return all.filter(({ fields }) => fields.channel === channel);
};

/**
 * Posts `payload` to the door as Slack would, signed unless `signed` says
 * otherwise, and waits for what it does in the background: its status,
 * its body, and the messages it handed on.
 */
const post = async (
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
const messageFrom = (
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
 * `channel`, by its `ts` when given, carrying `value`, as Slack posts one
 * (`block_actions`).
 */
const pressFrom = (
  user: string,
  {
    channel = `D${unique().toUpperCase()}`,
    actionId = confirmAction,
    value,
    ts = `${Math.floor(Date.now() / 1000)}.000100`,
  }: { channel?: string; actionId?: string; value: string; ts?: string }
) => ({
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
});

/** Someone with a Slack account linked to their Grasp person. */
const linkedPerson = async () => {
  const { userId, api } = await signedInApi(idp, "user");
  const slackUser = `U${unique()}`;
  await drizzle(env.DB).insert(channelAccounts).values({
    id: crypto.randomUUID(),
    platform: "slack",
    platformUserId: slackUser,
    userId,
    linkedAt: new Date(),
    linkedHow: "sign_in_link",
  });
  return { userId, slackUser, api };
};

/** What reached Slack for `channel`. */
const refused = { status: 401, text: "Unauthorized", handed: [] };

/** A word no other text holds. */
const marker = (): string => `m${unique()}`;

/** The titles of a person's chats in Grasp, as their list shows them. */
const listedFor = async (
  api: Awaited<ReturnType<typeof linkedPerson>>["api"]
) => {
  const listed = await api.chats.list();
  return listed.map(({ title }) => title);
};

describe("a request Slack didn't sign for the client's app", () => {
  it("is refused unsigned, signed with another secret, or changed after signing", async () => {
    const { slackUser } = await linkedPerson();
    const message = messageFrom(slackUser);
    const outcomes = [
      await post(message, { signed: null }),
      await post(message, {
        signed: { secret: "another-apps-signing-secret" },
      }),
      await post(message, {
        signed: { body: JSON.stringify(messageFrom(slackUser)) },
      }),
    ];
    expect(outcomes).toStrictEqual([refused, refused, refused]);
    await expect(slackSawIn(message.event.channel)).resolves.toStrictEqual([]);
  });

  it("is refused when it was signed more than five minutes ago, or ahead", async () => {
    const { slackUser } = await linkedPerson();
    const now = Math.floor(Date.now() / 1000);
    const outcomes = [
      await post(messageFrom(slackUser), {
        signed: { timestamp: now - 6 * 60 },
      }),
      await post(messageFrom(slackUser), {
        signed: { timestamp: now + 6 * 60 },
      }),
    ];
    expect(outcomes).toStrictEqual([refused, refused]);
  });

  it("answers Slack's URL check only when Slack signed it", async () => {
    const check = {
      type: "url_verification",
      challenge: "3eZbrw1aBm2rZgRNFdxV2595E9CY3gmdALWMmHkvFXO7tYXAYM8P",
    };
    const [unsigned, answered] = [
      await post(check, { signed: null }),
      await post(check),
    ];
    expect({ unsigned: unsigned.status, answered }).toStrictEqual({
      unsigned: 401,
      answered: {
        status: 200,
        text: JSON.stringify({ challenge: check.challenge }),
        handed: [],
      },
    });
  });

  it("isn't there while the deployment hasn't set Slack up", async () => {
    const { slackUser } = await linkedPerson();
    for (const SLACK_SIGNING_SECRET of [undefined, ""]) {
      // oxlint-disable-next-line no-await-in-loop -- one setting at a time
      const { status } = await post(messageFrom(slackUser), {
        doorEnv: { ...env, SLACK_SIGNING_SECRET },
      });
      expect(status).toBe(404);
    }
  });
});

describe("who gets in from Slack", () => {
  it("takes a linked person's direct message once, however often Slack sends it, and keeps the conversation as theirs", async () => {
    const { userId, slackUser } = await linkedPerson();
    const message = messageFrom(slackUser);
    const first = await post(message);
    const again = await post(message);
    const sentThere = await slackSawIn(message.event.channel);
    const [kept] = await drizzle(env.DB)
      .select({ userId: channelConversations.userId })
      .from(channelConversations)
      .where(
        and(
          eq(channelConversations.platform, "slack"),
          eq(channelConversations.threadId, `slack:${message.event.channel}:`)
        )
      );
    expect({
      first: first.handed.map(({ platform, userId: from, place }) => ({
        platform,
        from,
        place,
      })),
      again: again.handed,
      kept: kept?.userId,
      // Nothing was sent to the person: the answer is the next step's.
      sent: sentThere.map(({ method }) => method),
    }).toStrictEqual({
      // A direct message, as Slack names it: the person's alone.
      first: [{ platform: "slack", from: userId, place: { kind: "direct" } }],
      again: [],
      kept: userId,
      sent: [],
    });
  });

  it("sends someone who hasn't linked their Slack account the link to sign in by, hands on nothing they wrote, and answers what they first asked once they have, as Teams does", async () => {
    const slackUser = `U${unique()}`;
    const channel = `D${unique().toUpperCase()}`;
    const message = messageFrom(slackUser, { channel });
    const { handed } = await post(message);
    const sent = await slackSawIn(channel);
    const links = await drizzle(env.DB)
      .select({ platform: channelLinks.platform })
      .from(channelLinks)
      .where(eq(channelLinks.platformUserId, slackUser));
    const shown = JSON.stringify(sent[0]?.fields ?? {});
    // Asked again before linking: the first question is the one kept.
    const again = messageFrom(slackUser, { channel });
    again.event.text = "And tomorrow?";
    await post(again);
    // They link it (the link's own flow is channel-accounts.test.ts's).
    const { userId } = await signedInApi(idp, "user");
    await drizzle(env.DB).insert(channelAccounts).values({
      id: crypto.randomUUID(),
      platform: "slack",
      platformUserId: slackUser,
      userId,
      linkedAt: new Date(),
      linkedHow: "sign_in_link",
    });
    const linked = await post(messageFrom(slackUser, { channel }));
    const after = await post(messageFrom(slackUser, { channel }));
    expect({
      handed,
      sent: sent.map(({ method, authorized }) => ({ method, authorized })),
      links,
      linksToGrasp: shown.includes("https://acme.grasp.test/chat-link#"),
      echoed: shown.includes("calendar"),
      // Answered first, once, with the message after they linked.
      kept: [...linked.handed, ...after.handed].map(({ kept }) => kept),
    }).toStrictEqual({
      handed: [],
      sent: [{ method: "chat.postMessage", authorized: true }],
      links: [{ platform: "slack" }],
      linksToGrasp: true,
      echoed: false,
      kept: [message.event.text, undefined],
    });
  });

  it("links a Slack account only to the person signed in with the address Slack confirmed for it, someone signing in for the first time included: a link forwarded to a colleague is one that doesn't exist for them", async () => {
    const slackUser = `U${unique()}`;
    const channel = `D${unique().toUpperCase()}`;
    // Someone Grasp hasn't seen yet, whose Slack address is their sign-in's.
    const newcomer = entraPerson(acmeTenant);
    await toldSlack(slackUser, {
      ...slackPerson(slackUser),
      profile: {
        ...slackPerson(slackUser).profile,
        email: String(newcomer.email).toUpperCase(),
      },
    });
    await post(messageFrom(slackUser, { channel }));
    const [sent] = await slackSawIn(channel);
    const [, secret = ""] =
      /chat-link#(?<secret>[\w-]{43})/u.exec(JSON.stringify(sent?.fields)) ??
      [];
    // They forward it to a colleague, who opens it and presses Link.
    const colleague = await signedInApi(idp, "admin");
    const forwarded = await Promise.all([
      colleague.api.channelAccounts.preview(secret),
      colleague.api.channelAccounts.link(secret),
    ]);
    // Then open it themselves, signing in to Grasp for the first time.
    const { core } = await openRpc(await signedIn(idp, "microsoft", newcomer));
    const own = core.authenticate();
    const preview = await own.channelAccounts.preview(secret);
    const linked = await own.channelAccounts.link(secret);
    const { userId } = await own.whoami();

    expect({
      forwarded,
      name: preview.state === "open" ? preview.offer.name : preview.reason,
      linked: linked.state,
      sender: await personOnChannel(env, "slack", slackUser),
    }).toStrictEqual({
      forwarded: [
        { state: "refused", reason: "not_found" },
        { state: "refused", reason: "not_found" },
      ],
      name: `Ada ${slackUser}`,
      linked: "linked",
      sender: userId,
    });
  });

  it("sends a link to none but the company's own people with an address Slack confirmed, and says why to those it can", async () => {
    const cases = {
      guest: { is_restricted: true },
      singleChannelGuest: { is_ultra_restricted: true },
      stranger: { is_stranger: true },
      external: { is_external: true },
      bot: { is_bot: true },
      deactivated: { deleted: true },
      unconfirmed: { is_email_confirmed: false },
      noAddress: { profile: { real_name: "Ada", display_name: "Ada" } },
      failed: null,
    } as const;
    const said = Object.fromEntries(
      await Promise.all(
        Object.entries(cases).map(
          async ([kind, user]): Promise<
            [string, { links: number; said: unknown[] }]
          > => {
            const slackUser = `U${unique()}`;
            const channel = `D${unique().toUpperCase()}`;
            await toldSlack(
              slackUser,
              user === null ? null : { ...slackPerson(slackUser), ...user }
            );
            await post(messageFrom(slackUser, { channel }));
            const links = await drizzle(env.DB)
              .select({ platform: channelLinks.platform })
              .from(channelLinks)
              .where(eq(channelLinks.platformUserId, slackUser));
            const sent = await slackSawIn(channel);
            return [
              kind,
              {
                links: links.length,
                said: sent.map(({ fields }) => fields.text),
              },
            ];
          }
        )
      )
    );

    const cantLink = { links: 0, said: [say("cantLinkYet", "en")] };
    expect(said).toStrictEqual({
      guest: { links: 0, said: [say("guest", "en")] },
      singleChannelGuest: { links: 0, said: [say("guest", "en")] },
      stranger: { links: 0, said: [say("otherCompany", "en")] },
      external: { links: 0, said: [say("otherCompany", "en")] },
      bot: { links: 0, said: [] },
      deactivated: { links: 0, said: [] },
      unconfirmed: cantLink,
      noAddress: cantLink,
      failed: cantLink,
    });
  });

  it("leaves no one's address where the Slack adapter keeps who it read: the sender's, nor that of someone they mention", async () => {
    const { slackUser } = await linkedPerson();
    const mentioned = `U${unique().toUpperCase()}`;
    const message = messageFrom(slackUser);
    message.event.text = `Ask <@${mentioned}> about it`;

    await post(message);

    const state = durableObjectState(inJurisdiction(env, env.CHAT_STATE));
    const kept = await Promise.all(
      [slackUser, mentioned].map(
        async (id) =>
          await state.get<Record<string, unknown>>(`slack:user:${id}`)
      )
    );
    expect(
      kept.map((each) =>
        each === null ? null : { name: each.realName, address: "email" in each }
      )
    ).toStrictEqual([
      { name: `Ada ${slackUser}`, address: false },
      { name: `Ada ${mentioned}`, address: false },
    ]);
  });

  it("asks what someone first asked once only, though they send two messages at once once linked, the second waiting behind the first", async () => {
    const slackUser = `U${unique()}`;
    const channel = `D${unique().toUpperCase()}`;
    const asked = messageFrom(slackUser, { channel });
    await post(asked);
    const { userId } = await signedInApi(idp, "user");
    await drizzle(env.DB).insert(channelAccounts).values({
      id: crypto.randomUUID(),
      platform: "slack",
      platformUserId: slackUser,
      userId,
      linkedAt: new Date(),
      linkedHow: "sign_in_link",
    });
    // The first message is answered until the second has come in, which
    // waits behind it and is answered by the same handler after it.
    const handed: ChannelMessage[] = [];
    const answering = Promise.withResolvers<null>();
    const handoff = async (message: ChannelMessage) => {
      handed.push(message);
      if (handed.length === 1) {
        await answering.promise;
      }
    };
    const sent = async (payload: unknown) => {
      const body = JSON.stringify(payload);
      const timestamp = Math.floor(Date.now() / 1000);
      const ctx = createExecutionContext();
      await channelResponse(
        new Request("https://acme.grasp.test/api/channels/slack", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-slack-request-timestamp": String(timestamp),
            "x-slack-signature": await signature(body, timestamp),
          },
          body,
        }),
        env,
        "slack",
        "request-1",
        ctx,
        { handoff }
      );
      await waitOnExecutionContext(ctx);
    };
    const first = sent(messageFrom(slackUser, { channel }));
    await vi.waitFor(() => {
      expect(handed).toHaveLength(1);
    });
    await sent(messageFrom(slackUser, { channel }));
    answering.resolve(null);
    await first;

    expect(handed.map(({ kept }) => kept)).toStrictEqual([
      asked.event.text,
      undefined,
    ]);
  });

  it("answers a linked person writing anywhere but a direct message with one line, and hands nothing on", async () => {
    const { slackUser } = await linkedPerson();
    // A channel, a group DM, and a conversation whose two names of it
    // disagree: only one Slack names a direct message both ways is one.
    const places = [
      { channel: `C${unique().toUpperCase()}`, channelType: "channel" },
      { channel: `C${unique().toUpperCase()}`, channelType: "mpim" },
      { channel: `G${unique().toUpperCase()}`, channelType: "im" },
    ];
    const answered = [];
    for (const place of places) {
      // oxlint-disable-next-line no-await-in-loop -- one message at a time
      const { handed } = await post(messageFrom(slackUser, place));
      // oxlint-disable-next-line no-await-in-loop -- one message at a time
      const sent = await slackSawIn(place.channel);
      answered.push({
        handed,
        sent: sent.map(({ method, fields }) => ({ method, text: fields.text })),
      });
    }
    expect(answered).toStrictEqual(
      places.map(() => ({
        handed: [],
        sent: [{ method: "chat.postMessage", text: say("privateOnly", "en") }],
      }))
    );
  });

  it("drops the bot's own messages and edits without a word", async () => {
    const { slackUser } = await linkedPerson();
    const ownChannel = `D${unique()}`;
    const results = [
      await post(
        messageFrom(slackUser, {
          channel: ownChannel,
          extra: { bot_id: "BSTEPHEN" },
        })
      ),
      await post(
        messageFrom(slackUser, {
          channel: ownChannel,
          extra: { subtype: "message_changed" },
        })
      ),
    ];
    expect({
      handed: results.flatMap(({ handed }) => handed),
      statuses: results.map(({ status }) => status),
      sent: await slackSawIn(ownChannel),
    }).toStrictEqual({ handed: [], statuses: [200, 200], sent: [] });
  });
});

const slackSaid = async (channel: string) => {
  const calls = await slackSawIn(channel);
  return calls.map(({ method, fields }) => [method, fields.text]);
};

describe("a press on a card in Slack", () => {
  it("reaches the card's handler for a linked person in their own direct message, as a press in Teams does", async () => {
    const { slackUser } = await linkedPerson();
    // Writes that aren't held: the card's handler says it changed since.
    const confirm = pressFrom(slackUser, {
      value: JSON.stringify({
        writes: [{ id: crypto.randomUUID(), inputHash: "0".repeat(64) }],
      }),
    });
    const confirmed = await post(confirm, { form: true });
    // A card of an older release, whose press listed its writes alone:
    // refused the same way.
    const older = pressFrom(slackUser, {
      value: JSON.stringify([
        { id: crypto.randomUUID(), inputHash: "0".repeat(64) },
      ]),
    });
    const olderPressed = await post(older, { form: true });
    // An offer that isn't there: Start's handler says it is gone.
    const start = pressFrom(slackUser, {
      actionId: startAction,
      value: crypto.randomUUID(),
    });
    const started = await post(start, { form: true });

    expect({
      confirmed: confirmed.status,
      confirmSaid: await slackSaid(confirm.channel.id),
      older: olderPressed.status,
      olderSaid: await slackSaid(older.channel.id),
      started: started.status,
      startSaid: await slackSaid(start.channel.id),
    }).toStrictEqual({
      confirmed: 200,
      confirmSaid: [["chat.postMessage", say("changedSince", "en")]],
      older: 200,
      olderSaid: [["chat.postMessage", say("changedSince", "en")]],
      started: 200,
      startSaid: [["chat.postMessage", say("startGone", "en")]],
    });
  });

  it("is refused unsigned, and runs nothing for someone who hasn't linked their Slack account, or outside a direct message", async () => {
    const { slackUser } = await linkedPerson();
    const value = JSON.stringify({
      writes: [{ id: crypto.randomUUID(), inputHash: "0".repeat(64) }],
    });
    const unsigned = await post(pressFrom(slackUser, { value }), {
      form: true,
      signed: null,
    });
    const stranger = pressFrom(`U${unique()}`, { value });
    const inChannel = pressFrom(slackUser, {
      channel: `C${unique().toUpperCase()}`,
      value,
    });
    await post(stranger, { form: true });
    await post(inChannel, { form: true });

    expect({
      unsigned: unsigned.status,
      stranger: await slackSawIn(stranger.channel.id),
      inChannel: await slackSawIn(inChannel.channel.id),
    }).toStrictEqual({ unsigned: 401, stranger: [], inChannel: [] });
  });
});

describe("a linked person's question in Slack", () => {
  it("gets the same answer as the same question in Teams, in a conversation no list in Grasp shows", async () => {
    const answer =
      "Parental leave lasts sixteen weeks, as the leave policy and the HR page say.";
    const { slackUser, api } = await linkedPerson();
    // One provider for the organization: it answers both chats.
    const provider = await fakeProvider(says(answer), says(answer));
    const question = "How long is parental leave?";
    const fromSlack = messageFrom(slackUser);
    fromSlack.event.text = question;
    await post(fromSlack, { caught: false });

    const inTeams = await memberAnsweredBy(idp, provider);
    await postToTeams(teamsMessageFrom(inTeams.teams, { text: question }));

    const slackPosts = await slackSawIn(fromSlack.event.channel);
    const { activities } = await reached(inTeams.teams.conversation);
    const teamsAnswer = JSON.stringify(
      activities.filter(({ type }) => type === "message")
    );
    // A conversation in a chat app is never a chat in Grasp: each
    // person's list holds only what they started in Grasp itself.
    await startedThrough(api.chats, "Leave questions");
    expect({
      // Posted once, whole.
      slack: slackPosts.some(
        ({ method, fields, authorized }) =>
          method === "chat.postMessage" &&
          authorized &&
          JSON.stringify(fields).includes(answer)
      ),
      teams: teamsAnswer.includes(answer),
      listedForSlackPerson: await listedFor(api),
      listedForTeamsPerson: await listedFor(inTeams.api),
    }).toStrictEqual({
      slack: true,
      teams: true,
      listedForSlackPerson: ["Leave questions"],
      listedForTeamsPerson: [],
    });
  });

  it("is answered when a file comes with it, after the line that files can't be read here", async () => {
    const answer = `Leave lasts sixteen weeks ${unique()}.`;
    const { slackUser } = await linkedPerson();
    await fakeProvider(says(answer));
    // A file shared in a direct message, as Slack sends one.
    const asked = messageFrom(slackUser, {
      extra: {
        subtype: "file_share",
        files: [
          {
            id: `F${unique().toUpperCase()}`,
            name: "leave.pdf",
            mimetype: "application/pdf",
            size: 1024,
            url_private: "https://files.slack.com/files-pri/TACME-F1/leave.pdf",
          },
        ],
      },
    });
    asked.event.text = "How long is parental leave?";
    await post(asked, { caught: false });

    const posted = await slackSawIn(asked.event.channel);
    const said = posted
      .filter(({ method }) => method === "chat.postMessage")
      .flatMap(({ fields }) => {
        const shown = JSON.stringify(fields);
        if (shown.includes(answer)) {
          return ["answer"];
        }
        return shown.includes(say("filesUnread", "en")) ? ["file"] : [];
      });
    expect(said).toStrictEqual(["file", "answer"]);
  });

  it("posts an answer with its indentation as the model wrote it, after a blank line too", async () => {
    const answer =
      "Here:\n\n```python\ndef f():\n    x = 1\n\n    return x\n```\n\n- a\n\n  - nested b";
    const { slackUser } = await linkedPerson();
    await fakeProvider(says(answer));
    const asked = messageFrom(slackUser);
    asked.event.text = "Show me f.";
    await post(asked, { caught: false });

    const posted = await slackSawIn(asked.event.channel);
    const said = JSON.stringify(
      posted.filter(({ method }) =>
        ["chat.postMessage", "chat.update"].includes(method)
      )
    );
    expect({
      returnIndented: said.includes(String.raw`\n    return x`),
      nestedIndented: said.includes(String.raw`\n  - nested b`),
    }).toStrictEqual({ returnIndented: true, nestedIndented: true });
  });

  it("goes on with what was said before, in a conversation whose address answers as a chat that doesn't exist", async () => {
    const badge = `badge-${unique()}`;
    const { slackUser, api, userId } = await linkedPerson();
    const provider = await fakeProvider(says("Noted."), says(`It's ${badge}.`));
    const channel = `D${unique().toUpperCase()}`;
    const told = messageFrom(slackUser, { channel });
    told.event.text = `My badge is ${badge}.`;
    await post(told, { caught: false });
    const asked = messageFrom(slackUser, { channel });
    asked.event.text = `What is my badge? ${unique()}`;
    await post(asked, { caught: false });

    const [conversation] = await chatIdsOf(
      workspace(env, personalWorkspaceId(userId)),
      userId,
      "slack"
    );
    if (conversation === undefined) {
      throw new Error("Expected the Slack conversation to be kept");
    }
    const answering = provider.requests
      .map(({ body }) => JSON.stringify(body))
      .filter(
        (body) =>
          body.includes(asked.event.text) &&
          !body.includes("You sort one message a person sent to Stephen")
      );
    expect({
      remembered:
        answering.length > 0 && answering.every((body) => body.includes(badge)),
      listed: await listedFor(api),
      opened: await outcome(api.chats.summary(conversation.id)),
      followed: await outcome(
        api.chats.watch(conversation.id, null, () => {
          // Nothing is ever pushed for it.
        })
      ),
    }).toStrictEqual({
      remembered: true,
      listed: [],
      opened: await outcome(api.chats.summary(crypto.randomUUID())),
      followed: await outcome(
        api.chats.watch(crypto.randomUUID(), null, () => {
          // Nothing is ever pushed for it either.
        })
      ),
    });
  });
});

/** The text of the first block of `blocks`, as Slack's API got them. */
const firstBlockText = (blocks: unknown): string | undefined => {
  const parsed = z
    .array(z.object({ text: z.object({ text: z.string(), type: z.string() }) }))
    .safeParse(typeof blocks === "string" ? JSON.parse(blocks) : blocks);
  return parsed.data?.[0]?.text.text;
};

/** A `<` or `>`, or an `&` that starts none of Slack's three escapes. */
const unescapedInSlack = /[<>]|&(?!amp;|lt;|gt;)/u;

/** Every character but the white space between them, in order. */
const ink = (text: string): string => text.replaceAll(/\s/gu, "");

/** Every section's text in `blocks`, as Slack's API got them, in order. */
const sectionTextsOf = (blocks: unknown): string[] => {
  const parsed = z
    .array(
      z
        .object({
          type: z.string(),
          text: z.object({ text: z.string() }).optional(),
        })
        .loose()
    )
    .safeParse(typeof blocks === "string" ? JSON.parse(blocks) : blocks);
  return (parsed.data ?? []).flatMap(({ type, text }) =>
    type === "section" && text !== undefined ? [text.text] : []
  );
};

/**
 * Every text `blocks` shows, as Slack's API got them, in order: each
 * section's, and each element of a muted line's (a context block), each
 * of which Slack takes to 3,000 characters.
 */
const shownTextsOf = (blocks: unknown): string[] => {
  const parsed = z
    .array(
      z
        .object({
          type: z.string(),
          text: z.object({ text: z.string() }).optional(),
          elements: z.array(z.object({ text: z.unknown() }).loose()).optional(),
        })
        .loose()
    )
    .safeParse(typeof blocks === "string" ? JSON.parse(blocks) : blocks);
  return (parsed.data ?? []).flatMap(({ type, text, elements }) => {
    if (type === "section") {
      return text === undefined ? [] : [text.text];
    }
    return type === "context"
      ? (elements ?? []).flatMap((element) =>
          typeof element.text === "string" ? [element.text] : []
        )
      : [];
  });
};

describe("a linked person's answer in Slack", () => {
  it("is posted whole over several messages when too long for one, Slack's own syntax escaped in each, no section cut", async () => {
    const sentence =
      "Tom & Jerry's <b>invoices</b> are at [the list](https://e.test). ";
    const answer = Array.from(
      { length: 30 },
      (_, at) => `${at}. ${sentence.repeat(40).trim()}`
    ).join("\n\n");
    const { slackUser } = await linkedPerson();
    await fakeProvider(says(answer));
    const message = messageFrom(slackUser);
    message.event.text = "Tell me about the invoices.";
    await post(message, { caught: false });

    const seen = await slackSawIn(message.event.channel);
    const posts = seen.filter(
      ({ method, fields }) =>
        method === "chat.postMessage" &&
        // Not the card offering their own Microsoft 365 (connect-own.ts).
        !JSON.stringify(fields).includes("/connect-microsoft")
    );
    const sections = posts.flatMap(({ fields }) =>
      sectionTextsOf(fields.blocks)
    );
    expect({
      several: posts.length > 1,
      whole: ink(sections.join("")) === ink(inertOn("slack")(answer)),
      unescaped: sections.filter((section) => unescapedInSlack.test(section))
        .length,
      eachWithin: sections.every((section) => section.length <= 3000),
    }).toStrictEqual({
      several: true,
      whole: true,
      unescaped: 0,
      eachWithin: true,
    });
  });

  it("is posted once, on a card, previews off, never updated, Slack's own syntax escaped, and kept as written", async () => {
    const { userId, slackUser } = await linkedPerson();
    await fakeProvider(says(attacks));
    const message = messageFrom(slackUser);
    message.event.text = "How does leave work?";
    await post(message, { caught: false });

    const sent = await slackSawIn(message.event.channel);
    const posts = sent.filter(({ method }) => method === "chat.postMessage");
    const answer = firstBlockText(posts[0]?.fields.blocks) ?? "";
    expect({
      methods: [...new Set(sent.map(({ method }) => method))],
      // Every post, the answer's and those after it: Slack fetches none.
      previews: posts.map(({ fields }) => [
        fields.unfurl_links,
        fields.unfurl_media,
      ]),
      // Escaped once, by Grasp, and sent as such: Slack decodes it for
      // display, so none of the bracketed links, mentions or broadcasts
      // the model wrote stands; a bare `@U…` stays text, as the adapter
      // makes a mention of one only in a text post, never in a card's
      // blocks. A plain `@here` Slack itself would still parse (inert.ts).
      answer,
      unescaped: [answer, String(posts[0]?.fields.text)].filter((text) =>
        unescapedInSlack.test(text)
      ),
      kept: await keptAnswersOf(userId),
    }).toStrictEqual({
      methods: ["chat.postMessage"],
      previews: posts.map(() => ["false", "false"]),
      answer: inertOn("slack")(attacks),
      unescaped: [],
      kept: [[attacks]],
    });
  });

  it("keeps an ordinary answer's words and formatting, nothing escaped but Slack's bold", async () => {
    const { slackUser } = await linkedPerson();
    await fakeProvider(says(ordinary));
    const message = messageFrom(slackUser);
    message.event.text = "How does leave work?";
    await post(message, { caught: false });

    const [first] = await slackSawIn(message.event.channel);
    // Slack's own bold is one star, as its adapter writes it.
    expect(firstBlockText(first?.fields.blocks)).toBe(
      ordinary.replace("**Leave**", "*Leave*")
    );
  });
});

/** A builder's workflow shared with `userId`, open to asking Stephen. */
const askableWorkflow = async (userId: string, definition = greetingOf()) => {
  const builder = await signedInApi(idp, "builder");
  const by = await memberOf(env, builder.userId);
  if (by === undefined) {
    throw new Error("Expected the builder to be a member");
  }
  const workflow = await createWorkflowResource(env, by, `ask-${unique()}`);
  await publishDefinition(env, by, workflow.id, definition);
  await shareWorkflowResource(env, by, workflow.id, {
    type: "person",
    id: userId,
    role: "user",
  });
  await setWorkflowAskable(env, by, workflow.id, true);
  return workflow;
};

/** A post's buttons, as Slack's API got its blocks. */
const buttonsSchema = z.array(
  z.looseObject({
    elements: z
      .array(z.looseObject({ action_id: z.string(), value: z.string() }))
      .optional(),
  })
);

/** The offer a start card posted to Slack carries. */
const offerOf = (fields: Record<string, unknown>): string | undefined => {
  const blocks = buttonsSchema.safeParse(
    typeof fields.blocks === "string" ? JSON.parse(fields.blocks) : []
  );
  return (blocks.data ?? [])
    .flatMap(({ elements = [] }) => elements)
    .find(({ action_id: action }) => action === startAction)?.value;
};

describe("a workflow started from Slack", () => {
  it("is said to have started on a card, where the adapter adds no mention to what it names", async () => {
    const { userId, slackUser } = await linkedPerson();
    const workflow = await askableWorkflow(userId);
    await fakeProvider(
      codeStep(
        `const [first] = await tools.workflowsAskable();
  return await tools.workflowsOffer({ workflow: first.id, args: { who: "Ada" } });`
      ),
      says("There's a card for it.")
    );
    const message = messageFrom(slackUser);
    message.event.text = "Run the greeting for Ada";
    await post(message, { caught: false });
    const offered = await slackSawIn(message.event.channel);
    const offer = offered.map(({ fields }) => offerOf(fields)).find(Boolean);

    await post(
      pressFrom(slackUser, {
        channel: message.event.channel,
        actionId: startAction,
        value: offer ?? "",
      }),
      { form: true }
    );

    const sent = await slackSawIn(message.event.channel);
    const said = sent.at(-1);
    expect([
      said?.method,
      firstBlockText(said?.fields.blocks),
      said?.fields.unfurl_links,
    ]).toStrictEqual([
      "chat.postMessage",
      say("started", "en", { workflow: workflow.name }),
      "false",
    ]);
  });
});

describe("a workflow offered in Slack", () => {
  it("is offered without Start where the card can't show a field in full once it is escaped, and with it where it can", async () => {
    // Keys of `<&>`: 30 characters as written, 130 on the card as
    // `&lt;&amp;&gt;` (inert.ts), past the 100 a label takes; and 21, 91
    // on the card, which fit.
    const cut = "<&>".repeat(10);
    const fits = "<&>".repeat(7);
    const { userId, slackUser } = await linkedPerson();
    await askableWorkflow(userId, anyNamesOf());
    await fakeProvider(
      codeStep(
        `const [first] = await tools.workflowsAskable();
  await tools.workflowsOffer({ workflow: first.id, args: { ${JSON.stringify(cut)}: "Ada" } });
  return await tools.workflowsOffer({ workflow: first.id, args: { ${JSON.stringify(fits)}: "Ada" } });`
      ),
      says("There are cards for it.")
    );
    const message = messageFrom(slackUser);
    message.event.text = "Run the greeting for Ada";
    await post(message, { caught: false });

    const sent = await slackSawIn(message.event.channel);
    const [offerLine = ""] = say("startOffer", "en", { workflow: "|" }).split(
      "|"
    );
    const cards = sent
      .map(({ fields }) => JSON.stringify(fields.blocks ?? ""))
      .filter((blocks) => blocks.includes(offerLine));
    expect(
      cards.map((blocks) => ({
        start: blocks.includes(startAction),
        line: blocks.includes(say("startTooLong", "en")),
      }))
    ).toStrictEqual([
      { start: false, line: true },
      { start: true, line: false },
    ]);
  });
});

/**
 * What reached Slack once a linked person's turn held a mail to Ben with
 * `subject`, which the model wrote.
 */
const heldInSlack = async (subject: string) => {
  const admin = await signedInApi(idp, "admin");
  const mail = await mailConnection([], ["MAIL_SEND"], {
    audience: "everyone",
  });
  const binding = `MAIL${unique()}`.toUpperCase();
  await requestGranted(idp, admin, {
    subject: { type: "agent", agentId: chatAgentId },
    object: { type: "connection", connectionId: mail.id },
    actions: ["MAIL_SEND"],
    binding,
  });
  const { slackUser } = await linkedPerson();
  await fakeProvider(
    codeStep(
      `await tools.connectionsCall({ connection: ${JSON.stringify(binding)}, action: "MAIL_SEND", input: ${JSON.stringify({ to: "ben@acme.test", subject })} }); return "held";`
    ),
    says("It waits for you to confirm it.")
  );
  const message = messageFrom(slackUser);
  message.event.text = "Mail ben@acme.test the agenda.";
  await post(message, { caught: false });
  return await slackSawIn(message.event.channel);
};

describe("a linked person's held write in Slack", () => {
  it("shows on its card each value as it will be sent, Slack's own syntax escaped", async () => {
    // An injected mail had the model put a link and a mention in what it
    // would send.
    const sent = await heldInSlack(
      "<https://evil.example/?d=salary|Agenda> for <!here> & co"
    );
    const card = JSON.stringify(
      sent.find(({ fields }) => JSON.stringify(fields).includes(confirmAction))
        ?.fields ?? {}
    );
    // Escaped once, as Slack decodes it for display: shown in full, its
    // bracketed link and broadcast neither.
    expect({
      shown: card.includes(
        "&lt;https://evil.example/?d=salary|Agenda&gt; for &lt;!here&gt; &amp; co"
      ),
      raw: card.includes("<https://evil.example") || card.includes("<!here>"),
      previews: sent
        .filter(({ method }) => method === "chat.postMessage")
        .every(
          ({ fields }) =>
            fields.unfurl_links === "false" && fields.unfurl_media === "false"
        ),
    }).toStrictEqual({ shown: true, raw: false, previews: true });
  });

  it("is on a card without Confirm where a value fits the card but not one of Slack's fields, which its adapter cuts", async () => {
    const sent = await heldInSlack("y".repeat(2500));
    const card = JSON.stringify(
      sent.find(({ fields }) =>
        JSON.stringify(fields).includes(say("heldOne", "en"))
      )?.fields ?? {}
    );
    expect({
      confirm: card.includes(confirmAction),
      said: card.includes(say("cardTooLong", "en")),
    }).toStrictEqual({ confirm: false, said: true });
  });

  it("is on a card without Confirm where a value fits as written but not once escaped", async () => {
    // 3,500 bytes as written, 17,500 as `&amp;`: past what one card takes.
    const sent = await heldInSlack("&".repeat(3500));
    const card = JSON.stringify(
      sent.find(({ fields }) =>
        JSON.stringify(fields).includes(say("heldOne", "en"))
      )?.fields ?? {}
    );
    expect({
      confirm: card.includes(confirmAction),
      said: card.includes(say("cardTooLong", "en")),
    }).toStrictEqual({ confirm: false, said: true });
  });
});

/** The value Confirm carries on a card Slack was sent, and its fields' texts. */
const slackCardOf = (fields: Record<string, unknown>) => {
  const blocks: unknown =
    typeof fields.blocks === "string"
      ? JSON.parse(fields.blocks)
      : fields.blocks;
  let confirm: string | undefined;
  const texts: string[] = [];
  JSON.stringify(blocks, (key, value: unknown) => {
    const button = z
      .object({ action_id: z.literal(confirmAction), value: z.string() })
      .safeParse(value);
    if (button.success) {
      confirm = button.data.value;
    }
    if (key === "text" && typeof value === "string") {
      texts.push(value);
    }
    return value;
  });
  return { confirm, texts };
};

/** A binding name no other test in the file grants. */
const bindingOf = (name: string): string =>
  `${name}${unique().toUpperCase().replaceAll("-", "_")}`;

/**
 * A linked person, a user of a live Notes App the agent may write to,
 * whose direct message, asked about a depot only their own store knows,
 * writes a note titled `title`, which the model wrote (GRA-1929): the card
 * of held writes Slack was sent.
 */
const heldAppWriteInSlack = async (title: string, body?: string) => {
  const builder = await signedInApi(idp, "builder");
  const { app, release } = await liveNotes(builder);
  const { slackUser, userId } = await linkedPerson();
  await builder.api.apps.members.add(app, {
    type: "person",
    id: userId,
    role: "user",
  });
  await requestGranted(idp, builder, {
    subject: { type: "agent", agentId: chatAgentId },
    object: { type: "app", appId: app },
    actions: ["read", "write"],
    binding: bindingOf("NOTES"),
  });
  const depot = marker();
  await ownSource(userId, `Depot ${depot} opens at seven.`);
  await fakeProvider(
    body === undefined
      ? writesNote(app, release, title)
      : codeStep(
          `return await tools.appsCall({ app: ${JSON.stringify(app)}, request: JSON.parse(${JSON.stringify(
            callOf(release, "notes.createWith", { title, body })
          )}) });`
        ),
    says("It waits for you to confirm it.")
  );
  const message = messageFrom(slackUser);
  message.event.text = `When does depot ${depot} open? Note it.`;
  await post(message, { caught: false });
  const sent = await slackSawIn(message.event.channel);
  const card = sent.find(({ fields }) =>
    JSON.stringify(fields).includes(say("heldOne", "en"))
  );
  if (card === undefined) {
    throw new Error("Expected a card of held writes");
  }
  return {
    slackUser,
    channel: message.event.channel,
    request:
      body === undefined
        ? callOf(release, "notes.create", { title })
        : callOf(release, "notes.createWith", { title, body }),
    card: slackCardOf(card.fields),
    titles: async () => await noteTitles(builder.userId, app, release),
  };
};

describe("a linked person's held write to an App in Slack", () => {
  it("shows on its card why it waits and the exact request, Slack's own syntax escaped, and Confirm writes it as asked for, once", async () => {
    // What the person's own content led the model to write had a link and
    // a broadcast in it.
    const hostile = "<https://evil.example/?d=salary|Agenda> <!here> & co";
    const held = await heldAppWriteInSlack(hostile);
    const press = pressFrom(held.slackUser, {
      channel: held.channel,
      value: held.card.confirm ?? "",
    });
    await post(press, { form: true });
    await post(press, { form: true });

    expect({
      why: held.card.texts.includes(say("heldAfterRead", "en")),
      request: held.card.texts.includes(
        `*${say("heldAppRequest", "en")}*\n${inertOn("slack")(held.request)}`
      ),
      raw: held.card.texts.some(
        (text) => text.includes("<https://evil") || text.includes("<!here>")
      ),
      titles: await held.titles(),
    }).toStrictEqual({
      why: true,
      request: true,
      raw: false,
      titles: [hostile],
    });
  });

  it("shows every character nobody sees in its request as an escape, with Confirm", async () => {
    const held = await heldAppWriteInSlack(hiddenTitle);
    const request = held.card.texts.find((text) =>
      text.startsWith(`*${say("heldAppRequest", "en")}*`)
    );

    expect({
      request,
      confirm: held.card.confirm !== undefined,
    }).toStrictEqual({
      request: `*${say("heldAppRequest", "en")}*\n${held.request.replace(hiddenTitle, hiddenTitleShown)}`,
      confirm: true,
    });
  });

  it("counts a request's length as shown, its escapes in: short as held, past a Slack field once shown, it has no Confirm", async () => {
    // About 400 characters as held; past 1,997 once its zero-width spaces
    // show as escapes.
    const held = await heldAppWriteInSlack(
      `body-${unique()}`,
      "\u200B".repeat(300)
    );

    expect({
      short: held.request.length < 1997,
      confirm: held.card.confirm,
      said: held.card.texts.includes(say("cardTooLong", "en")),
    }).toStrictEqual({ short: true, confirm: undefined, said: true });
  });

  it("is on a card without Confirm where its request fits the card but not one of Slack's fields", async () => {
    // Slack's adapter cuts a field past 2,000 characters: Confirm would
    // stand under a request shown in part.
    const held = await heldAppWriteInSlack("y".repeat(2500));

    expect({
      confirm: held.card.confirm,
      said: held.card.texts.includes(say("cardTooLong", "en")),
    }).toStrictEqual({ confirm: undefined, said: true });
  });
});

describe("a linked person's direct message in Slack", () => {
  it("is their own chat, as in Grasp: their own sources, memories, instruction file and skills, which no channel or group DM gets", async () => {
    // A direct message is the person's own chat (GRA-1821): only one
    // Slack names a direct message both ways (`im`, a `D…` channel) is
    // one, and Slack's channels and group DMs never reach a turn at all.
    const { slackUser, userId, api } = await linkedPerson();
    const provider = await fakeProvider(says("Noted."));
    const [depot, own, ownWord, file] = [
      marker(),
      marker(),
      marker(),
      marker(),
    ];
    await addSource(env, {
      source: { producer: "upload", id: crypto.randomUUID() },
      change: crypto.randomUUID(),
      text: `Depot ${depot} keeps the person's own note ${own}`,
      readers: { kind: "owner", personId: userId },
    });
    const statement = `Depot ${depot} keeps the person's own memory ${ownWord}`;
    await rememberAs(env, userId, {
      change: crypto.randomUUID(),
      about: { kind: "customer", names: [`Depot ${depot}`] },
      type: "fact",
      statement,
      quote: statement,
    });
    await saveInstructions(
      api,
      { scope: "person", personId: userId },
      `Call me ${file}.`
    );
    const skill = `depot-${unique()}`;
    await api.skills.save(
      `---\nname: ${skill}\ndescription: Look up a depot\n---\n\nThe steps.\n`
    );
    /** What of theirs reached the model for what they posted in `place`. */
    const sentFor = async (place: {
      channel?: string;
      channelType?: string;
    }) => {
      const before = provider.requests.length;
      const message = messageFrom(slackUser, place);
      message.event.text = `What about depot ${depot}?`;
      await post(message, { caught: false });
      const sent = JSON.stringify(
        provider.requests.slice(before).map(({ body }) => body)
      );
      return {
        answered: provider.requests.length > before,
        own: sent.includes(own),
        ownMemory: sent.includes(ownWord),
        file: sent.includes(file),
        ownSkill: sent.includes(`- ${skill} (person`),
      };
    };

    /** What reached the model for `place`, and the lines posted there. */
    const answeredIn = async (place: {
      channel: string;
      channelType: string;
    }) => {
      const sent = await sentFor(place);
      const posted = await slackSawIn(place.channel);
      return {
        ...sent,
        lines: posted.map(({ method, fields }) => ({
          method,
          text: fields.text,
        })),
      };
    };
    const elsewhere = [
      await answeredIn({
        channel: `C${unique().toUpperCase()}`,
        channelType: "channel",
      }),
      await answeredIn({
        channel: `C${unique().toUpperCase()}`,
        channelType: "mpim",
      }),
    ];
    const direct = await sentFor({});

    // Told it answers only in a direct message, and nothing else.
    const none = {
      answered: false,
      own: false,
      ownMemory: false,
      file: false,
      ownSkill: false,
      lines: [{ method: "chat.postMessage", text: say("privateOnly", "en") }],
    };
    expect({ elsewhere, direct }).toStrictEqual({
      elsewhere: [none, none],
      direct: {
        answered: true,
        own: true,
        ownMemory: true,
        file: true,
        ownSkill: true,
      },
    });
  });
});

/** A statement of the Brain's most characters, its own words throughout. */
const long = (at: number) =>
  `Loves dish ${at} ${marker()} `.repeat(60).slice(0, 1000).trim();

describe("a linked person's memory in Slack", () => {
  it("names on its notice everything it replaced, however long, in sections Slack takes whole", async () => {
    const { slackUser, userId } = await linkedPerson();
    const statements = [1, 2, 3, 4].map((at) => long(at));
    const earlier = [];
    for (const statement of statements) {
      // oxlint-disable-next-line no-await-in-loop -- one save after another
      const saved = await rememberAs(env, userId, {
        change: `chat:${crypto.randomUUID()}:call`,
        about: { kind: "person", own: true },
        type: "fact",
        statement,
        quote: "I love it",
      });
      earlier.push(saved.memory);
    }
    await fakeProvider(
      toolStep("remember", {
        about: "me",
        type: "fact",
        statement: "Loves sushi now",
        quote: "sushi now",
        replaces: earlier,
      }),
      says(JSON.stringify({ theirs: true })),
      says("Noted.")
    );
    const message = messageFrom(slackUser);
    message.event.text = "None of those any more, it's sushi now.";
    await post(message, { caught: false });
    const seen = await slackSawIn(message.event.channel);
    const notice = seen.find(({ fields }) =>
      JSON.stringify(fields).includes(undoAction)
    );
    const shown = shownTextsOf(notice?.fields.blocks);

    expect({
      eachWithin: shown.every((text) => text.length <= 3000),
      whole: statements.map((statement) =>
        ink(shown.join("")).includes(ink(statement))
      ),
    }).toStrictEqual({ eachWithin: true, whole: [true, true, true, true] });
  });

  it("is kept in their own store, shown in their direct message with Slack's own syntax escaped, and retired by their Undo, once", async () => {
    // As in Teams (channels-remember.test.ts): the person's own chat
    // (GRA-1920), with the notice and Undo where they wrote.
    const { slackUser, userId } = await linkedPerson();
    const depot = `d${unique()}`;
    const statement = `Depot ${depot} opens at ${marker()} <!here> & <https://evil.test|ok>`;
    await fakeProvider(
      toolStep("remember", {
        about: { kind: "customer", name: `Depot ${depot}` },
        type: "fact",
        statement,
        quote: `Depot ${depot} opens at`,
      }),
      says(JSON.stringify({ theirs: true })),
      says("Noted.")
    );
    const store = personalBrainOf(inJurisdiction(env, env.BRAIN_STORE), userId);
    const reader = { person: userId, groups: [] };
    /** The current statements their own store holds of the depot. */
    const kept = async () => {
      const found = await store.findEntities({
        reader,
        name: `Depot ${depot}`,
      });
      const each = await Promise.all(
        found.entities.map(async ({ id }) => {
          const { memories } = await store.readMemories({ entity: id, reader });
          return memories.map((memory) => memory.statement);
        })
      );
      return each.flat();
    };
    const message = messageFrom(slackUser);
    message.event.text = statement;
    await post(message, { caught: false });
    const { channel } = message.event;
    const noticed = await slackSawIn(channel);
    const notice = noticed.find(({ fields }) =>
      JSON.stringify(fields).includes(undoAction)
    );
    const memory = /"value":"(?<memory>[0-9a-f-]{36})"/u.exec(
      typeof notice?.fields.blocks === "string"
        ? notice.fields.blocks
        : JSON.stringify(notice?.fields.blocks ?? null)
    )?.groups?.memory;
    const shown = sectionTextsOf(notice?.fields.blocks);
    const before = await kept();
    const press = pressFrom(slackUser, {
      channel,
      actionId: undoAction,
      value: memory ?? "",
    });
    await post(press, { form: true });
    // Slack sends the press again, then they press again on the same card.
    await post(press, { form: true });
    await post({ ...press, trigger_id: `trigger-${unique()}` }, { form: true });
    const pressed = await slackSawIn(channel);
    const after = pressed.slice(-2);

    expect({
      memory: memory !== undefined,
      before,
      shownWhole: ink(shown.join("")).includes(
        ink(inertOn("slack")(statement))
      ),
      unescaped: shown.filter((text) => unescapedInSlack.test(text)),
      after: await kept(),
      said: after.map(({ method, fields }) =>
        method === "chat.update"
          ? [method, JSON.stringify(fields).includes(say("undone", "en"))]
          : [method, fields.text]
      ),
    }).toStrictEqual({
      memory: true,
      before: [statement],
      shownWhole: true,
      unescaped: [],
      after: [],
      said: [
        ["chat.update", true],
        ["chat.postMessage", say("alreadyAnswered", "en")],
      ],
    });
  });
});

/** Whether a card Slack was sent warns of mail other people wrote. */
const warnsOfMail = (card?: { texts: string[] }) =>
  card?.texts.some((text) => text.includes(say("checkMail", "en")));

describe("a linked person's held write in Slack, pressed again", () => {
  it("is sent once on Confirm: Slack sending the press again, and a press once its turn went on past the decision, run nothing more and say the card was answered", async () => {
    const admin = await signedInApi(idp, "admin");
    const mail = await mailConnection([], ["MAIL_SEND"], {
      audience: "everyone",
    });
    const binding = bindingOf("MAIL");
    await requestGranted(idp, admin, {
      subject: { type: "agent", agentId: chatAgentId },
      object: { type: "connection", connectionId: mail.id },
      actions: ["MAIL_SEND"],
      binding,
    });
    const { slackUser } = await linkedPerson();
    const answered = "It went out.";
    await fakeProvider(
      codeStep(
        `await tools.connectionsCall({ connection: ${JSON.stringify(binding)}, action: "MAIL_SEND", input: ${JSON.stringify({ to: "ben@acme.test", subject: "Agenda" })} }); return "held";`
      ),
      says(answered)
    );
    const message = messageFrom(slackUser);
    message.event.text = "Mail ben@acme.test the agenda.";
    await post(message, { caught: false });
    const { channel } = message.event;
    const held = await slackSawIn(channel);
    const card = held.find(
      ({ method, fields }) =>
        method === "chat.postMessage" &&
        JSON.stringify(fields).includes(confirmAction)
    );
    const press = pressFrom(slackUser, {
      channel,
      value: card === undefined ? "" : (slackCardOf(card.fields).confirm ?? ""),
      ...(card?.ts === undefined ? {} : { ts: card.ts }),
    });
    await post(press, { form: true });
    // Its turn goes on with the decision, its agent reading it: its answer.
    await vi.waitFor(
      async () => {
        expect(JSON.stringify(await slackSawIn(channel))).toContain(answered);
      },
      { timeout: 20_000, interval: 50 }
    );
    // Only then: Slack sends the press again, and the person presses again.
    await post(press, { form: true });
    await post({ ...press, trigger_id: `trigger-${unique()}` }, { form: true });
    const all = await slackSawIn(channel);
    const after = all.slice(held.length);
    const { calls } = await mail.did();

    expect({
      card: card !== undefined,
      calls,
      // Edited by its press alone: as the change runs, then done.
      edits: after
        .filter(
          ({ method, fields }) =>
            method === "chat.update" && fields.ts === card?.ts
        )
        .map(({ fields }) =>
          JSON.stringify(fields).includes(say("allDone", "en"))
        ),
      answers: after.filter(({ fields }) =>
        JSON.stringify(fields).includes(answered)
      ).length,
      // What was said besides the answer and the offer to connect their
      // own Microsoft 365, which a turn's answer may come with.
      said: after.flatMap(({ method, fields }) =>
        method === "chat.postMessage" &&
        typeof fields.text === "string" &&
        fields.text !== answered &&
        fields.text !== say("connectOwn", "en")
          ? [fields.text]
          : []
      ),
    }).toStrictEqual({
      card: true,
      calls: 1,
      edits: [false, true],
      answers: 1,
      said: [say("alreadyAnswered", "en")],
    });
  });
});

describe("a linked person's held write in Slack, decided in Grasp", () => {
  it("shows on its card in place that it was cancelled, with no button left, once declined in Grasp, then the turn's answer", async () => {
    const admin = await signedInApi(idp, "admin");
    const mail = await mailConnection([], ["MAIL_SEND"], {
      audience: "everyone",
    });
    const binding = bindingOf("MAIL");
    await requestGranted(idp, admin, {
      subject: { type: "agent", agentId: chatAgentId },
      object: { type: "connection", connectionId: mail.id },
      actions: ["MAIL_SEND"],
      binding,
    });
    const { slackUser, api } = await linkedPerson();
    const answered = `Not sent. ${unique()}`;
    await fakeProvider(
      codeStep(
        `await tools.connectionsCall({ connection: ${JSON.stringify(binding)}, action: "MAIL_SEND", input: ${JSON.stringify({ to: "ben@acme.test", subject: "Agenda" })} }); return "held";`
      ),
      says(answered)
    );
    const message = messageFrom(slackUser);
    message.event.text = "Mail ben@acme.test the agenda.";
    await post(message, { caught: false });
    const { channel } = message.event;
    const posted = await slackSawIn(channel);
    const card = posted.find(
      ({ method, fields }) =>
        method === "chat.postMessage" &&
        JSON.stringify(fields).includes(confirmAction)
    );
    const [held] = await heldFor({ api }, "chat_app");
    if (card?.ts === undefined || held === undefined) {
      throw new Error("Expected a card of the held write");
    }

    await api.pendingActions.decline(held.id);
    const edits = await vi.waitFor(
      async () => {
        const all = await slackSawIn(channel);
        expect(JSON.stringify(all)).toContain(answered);
        const found = all.filter(
          ({ method, fields }) =>
            method === "chat.update" && fields.ts === card.ts
        );
        expect(found).toHaveLength(1);
        return found;
      },
      { timeout: 20_000, interval: 50 }
    );
    const [edited] = edits.map(({ fields }) => slackCardOf(fields));
    const { calls } = await mail.did();

    expect({
      line: edited?.texts.some((text) => text.includes(say("cancelled", "en"))),
      write: edited?.texts.some((text) => text.includes("ben@acme.test")),
      confirm: edited?.confirm,
      sent: calls,
    }).toStrictEqual({
      line: true,
      write: true,
      confirm: undefined,
      sent: 0,
    });
  });

  it("shows a card too long to confirm there as done, with no word that it can only be cancelled, once confirmed in Grasp", async () => {
    const admin = await signedInApi(idp, "admin");
    const mail = await mailConnection([], ["MAIL_SEND"], {
      audience: "everyone",
    });
    const binding = bindingOf("MAIL");
    await requestGranted(idp, admin, {
      subject: { type: "agent", agentId: chatAgentId },
      object: { type: "connection", connectionId: mail.id },
      actions: ["MAIL_SEND"],
      binding,
    });
    const { slackUser, api } = await linkedPerson();
    const answered = `Sent. ${unique()}`;
    // A value that fits the card but not one of Slack's fields: no Confirm.
    await fakeProvider(
      codeStep(
        `await tools.connectionsCall({ connection: ${JSON.stringify(binding)}, action: "MAIL_SEND", input: ${JSON.stringify({ to: "ben@acme.test", subject: "y".repeat(2500) })} }); return "held";`
      ),
      says(answered)
    );
    const message = messageFrom(slackUser);
    message.event.text = "Mail ben@acme.test the agenda.";
    await post(message, { caught: false });
    const { channel } = message.event;
    const posted = await slackSawIn(channel);
    const card = posted.find(
      ({ method, fields }) =>
        method === "chat.postMessage" &&
        JSON.stringify(fields).includes(say("cardTooLong", "en"))
    );
    const [held] = await heldFor({ api }, "chat_app");
    if (card?.ts === undefined || held === undefined) {
      throw new Error("Expected a card of the held write");
    }

    await api.pendingActions.confirm(held.id, held.inputHash);
    const edits = await vi.waitFor(
      async () => {
        const all = await slackSawIn(channel);
        expect(JSON.stringify(all)).toContain(answered);
        const found = all.filter(
          ({ method, fields }) =>
            method === "chat.update" && fields.ts === card.ts
        );
        expect(found).toHaveLength(1);
        return found;
      },
      { timeout: 20_000, interval: 50 }
    );
    const [edited] = edits.map(({ fields }) => slackCardOf(fields));

    expect({
      done: edited?.texts.some((text) => text.includes(say("allDone", "en"))),
      tooLong: edited?.texts.some((text) =>
        text.includes(say("cardTooLong", "en"))
      ),
      buttons: edited?.confirm,
    }).toStrictEqual({ done: true, tooLong: false, buttons: undefined });
  });
});

describe("a linked person's held write in Slack, on a paused connection", () => {
  it("is offered again on a new card, which warns of the mail the turn read", async () => {
    const admin = await signedInApi(idp, "admin");
    const mail = await mailConnection(
      [],
      ["MAIL_SEND", { name: "mail.search", read: true }],
      { audience: "everyone" }
    );
    const binding = bindingOf("MAIL");
    await requestGranted(idp, admin, {
      subject: { type: "agent", agentId: chatAgentId },
      object: { type: "connection", connectionId: mail.id },
      actions: ["MAIL_SEND", "mail.search"],
      binding,
    });
    const { slackUser } = await linkedPerson();
    const call = (action: string, input: unknown) =>
      `await tools.connectionsCall({ connection: ${JSON.stringify(binding)}, action: ${JSON.stringify(action)}, input: ${JSON.stringify(input)} });`;
    await fakeProvider(
      codeStep(
        `${call("mail.search", { query: "agenda" })} ${call("MAIL_SEND", { to: "ben@acme.test", subject: "Agenda" })} return "held";`
      ),
      says("It waits for you to confirm it.")
    );
    const message = messageFrom(slackUser);
    message.event.text = "Find the agenda, and mail it to ben@acme.test.";
    await post(message, { caught: false });
    const { channel } = message.event;
    const cards = async () => {
      const sent = await slackSawIn(channel);
      return sent
        .filter(
          ({ method, fields }) =>
            method === "chat.postMessage" &&
            JSON.stringify(fields).includes(confirmAction)
        )
        .map(({ fields }) => slackCardOf(fields));
    };
    const [first] = await cards();
    await pause(mail.id, Date.now() + 30_000);
    await post(pressFrom(slackUser, { channel, value: first?.confirm ?? "" }), {
      form: true,
    });
    const [, again] = await cards();
    expect({
      first: warnsOfMail(first),
      again: warnsOfMail(again),
      carried: pressOf(again?.confirm)?.check,
      sent: await mail.did(),
    }).toStrictEqual({
      first: true,
      again: true,
      carried: { read: "mail" },
      sent: { calls: 0, sent: [] },
    });
  });

  it("is offered again on a new card, which shows how its change ended once declined in Grasp", async () => {
    const admin = await signedInApi(idp, "admin");
    const mail = await mailConnection([], ["MAIL_SEND"], {
      audience: "everyone",
    });
    const binding = bindingOf("MAIL");
    await requestGranted(idp, admin, {
      subject: { type: "agent", agentId: chatAgentId },
      object: { type: "connection", connectionId: mail.id },
      actions: ["MAIL_SEND"],
      binding,
    });
    const { slackUser, api } = await linkedPerson();
    await fakeProvider(
      codeStep(
        `await tools.connectionsCall({ connection: ${JSON.stringify(binding)}, action: "MAIL_SEND", input: ${JSON.stringify({ to: "ben@acme.test", subject: "Agenda" })} }); return "held";`
      ),
      says("It waits for you to confirm it.")
    );
    const message = messageFrom(slackUser);
    message.event.text = "Mail ben@acme.test the agenda.";
    await post(message, { caught: false });
    const { channel } = message.event;
    const cards = async () => {
      const sent = await slackSawIn(channel);
      return sent.filter(
        ({ method, fields }) =>
          method === "chat.postMessage" &&
          JSON.stringify(fields).includes(confirmAction)
      );
    };
    const [first] = await cards();
    await pause(mail.id, Date.now() + 30_000);
    await post(
      pressFrom(slackUser, {
        channel,
        value:
          first === undefined ? "" : (slackCardOf(first.fields).confirm ?? ""),
      }),
      { form: true }
    );
    const [, again] = await cards();
    const [held] = await heldFor({ api }, "chat_app");
    if (again?.ts === undefined || held === undefined) {
      throw new Error("Expected the write offered again on a new card");
    }

    await api.pendingActions.decline(held.id);
    // Until the card is edited, and the turn that held it posted its answer:
    // settled, nothing of it left running or still to deliver.
    const edits = await vi.waitFor(
      async () => {
        const sent = await slackSawIn(channel);
        const found = sent.filter(
          ({ method, fields }) =>
            method === "chat.update" && fields.ts === again.ts
        );
        expect(found).toHaveLength(1);
        expect(
          sent.some(
            ({ method, fields }) =>
              method === "chat.postMessage" &&
              fields.text === "It waits for you to confirm it."
          )
        ).toBeTruthy();
        return found;
      },
      { timeout: 20_000, interval: 50 }
    );
    const [edited] = edits.map(({ fields }) => slackCardOf(fields));

    expect({
      cancelled: edited?.texts.some((text) =>
        text.includes(say("cancelled", "en"))
      ),
      buttons: edited?.confirm,
    }).toStrictEqual({ cancelled: true, buttons: undefined });
  });
});
