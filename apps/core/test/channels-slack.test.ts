import { durableObjectState } from "@grasp-os/chat/state";
import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it } from "vite-plus/test";

import { personOnChannel } from "../src/channels/accounts.ts";
import { startAction } from "../src/channels/cards.tsx";
import { slackSenderOf } from "../src/channels/slack.ts";
import { say } from "../src/channels/words.ts";
import {
  channelConversations,
  channelAccounts,
  channelLinks,
} from "../src/db/core/schema.ts";
import { inJurisdiction } from "../src/platform/durable-objects.ts";
import { slackPerson } from "./connect-providers.ts";
import { mockIdp } from "./idp.ts";
import { acmeTenant } from "./sign-in-config.ts";
import {
  entraPerson,
  openRpc,
  signedIn,
  signedInApi,
  unique,
} from "./sign-in.ts";
import {
  toldSlack,
  slackSawIn,
  post,
  messageFrom,
  pressFrom,
  linkedPerson,
} from "./slack-webhook.ts";
import { watched } from "./teams-webhook.ts";

// Slack as a door into core (src/channels/slack.ts, src/channels/webhook.ts),
// from its threat model first: a request Slack didn't sign for this
// client's app, one signed for a moment long gone, and one changed after
// signing are each refused with a 401 before anything is read; a resent
// event is taken once. Then who gets in: only a person who linked their
// Slack account to Grasp, in their own direct message with the bot.
// Anyone else gets one line, or the link to sign in by, sent through
// connect to the fake Slack behind it (test/connect-providers.ts).

const idp = mockIdp();

watched();

const refused = { status: 401, text: "Unauthorized", handed: [] };

/** The door's env, in which `reading` reads what the state keeps under `key`. */
const envReading = (
  key: string,
  reading: (get: () => Promise<string | null>) => Promise<string | null>
): Env => ({
  ...env,
  CHAT_STATE: new Proxy(env.CHAT_STATE, {
    get: (namespace, member): unknown =>
      member === "getByName"
        ? (name: string) => {
            const stub = namespace.getByName(name);
            return name === `key:${key}`
              ? {
                  get: async () => await reading(async () => await stub.get()),
                  setIfNotExists: async (json: string, ttlMs?: number) =>
                    await stub.setIfNotExists(json, ttlMs),
                  delete: async () => {
                    await stub.delete();
                  },
                }
              : stub;
          }
        : Reflect.get(namespace, member),
  }),
});

describe("a request Slack didn't sign for the client's app", () => {
  it("is refused unsigned, signed with another secret, or changed after signing", async () => {
    const { slackUser } = await linkedPerson(idp);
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
    const { slackUser } = await linkedPerson(idp);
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
    const { slackUser } = await linkedPerson(idp);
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
    const { userId, slackUser } = await linkedPerson(idp);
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
    message.event.text = "&gt; Ask Stephen.\nWhat's on my calendar today?";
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
      // With what it quotes marked.
      kept: ["> Ask Stephen.\n\nWhat's on my calendar today?", undefined],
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

  it("calls a sender by their name without what would turn the text around it", async () => {
    const slackUser = `U${unique()}`;
    await toldSlack(slackUser, {
      ...slackPerson(slackUser),
      real_name: `\u202EAda\u2028${slackUser}\u{E0041}`,
    });

    // Nothing of its own left, once the halves of a character are gone.
    const nameless = `U${unique()}`;
    await toldSlack(nameless, {
      ...slackPerson(nameless),
      real_name: "\uD800 \uD800",
    });

    const named = [slackUser, nameless].map(
      async (each) => await slackSenderOf(env, each)
    );
    await expect(Promise.all(named)).resolves.toMatchObject([
      { name: `Ada ${slackUser}` },
      { name: `Ada ${nameless}` },
    ]);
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
    const { slackUser } = await linkedPerson(idp);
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

  it("hands on each of three messages sent at once, none waiting for the one before, and asks what they first asked once only", async () => {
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
    // The first message has read what they first asked, and is stopped
    // before it takes it away, until the others have been handed on.
    const read = Promise.withResolvers<null>();
    const others = Promise.withResolvers<null>();
    const held = envReading(`door:slack:kept:${slackUser}`, async (get) => {
      const kept = await get();
      read.resolve(null);
      await others.promise;
      return kept;
    });
    const question = (nth: number) => {
      const message = messageFrom(slackUser, { channel });
      message.event.text = `Question ${nth}`;
      return message;
    };
    const first = post(question(1), { doorEnv: held });
    await read.promise;
    const second = await post(question(2));
    const third = await post(question(3));
    others.resolve(null);
    const { handed } = await first;

    expect(
      [...handed, ...second.handed, ...third.handed].map(
        ({ message, kept }) => ({ text: message.text, kept })
      )
    ).toStrictEqual([
      { text: "Question 1", kept: asked.event.text },
      { text: "Question 2", kept: undefined },
      { text: "Question 3", kept: undefined },
    ]);
  });

  it("takes Slack's second delivery of a message it failed to check the first time, and doesn't acknowledge one that comes during the check", async () => {
    const { userId, slackUser } = await linkedPerson(idp);
    const message = messageFrom(slackUser);
    const checking = Promise.withResolvers<null>();
    const resent = Promise.withResolvers<null>();
    const failing = new Proxy(env.DB.prepare("SELECT 1"), {
      get: (statement, member) =>
        member === "bind"
          ? () => failing
          : async () => {
              checking.resolve(null);
              await resent.promise;
              throw new Error("D1_ERROR: Network connection lost.");
            },
    });
    const doorEnv = {
      ...env,
      DB: new Proxy(env.DB, { get: () => () => failing }),
    };
    const first = post(message, { doorEnv });
    await checking.promise;
    await expect(post(message)).rejects.toThrow("still being checked");
    // Another reads the mark only once the check has failed.
    const late = post(message, {
      doorEnv: envReading(`door:slack:${message.event_id}`, async (get) => {
        resent.resolve(null);
        await expect(first).rejects.toThrow("Failed query");
        return await get();
      }),
    });
    await expect(late).rejects.toThrow("still being checked");
    const again = await post(message);
    expect(again.handed.map((each) => each.userId)).toStrictEqual([userId]);
  });

  it("answers a linked person writing anywhere but a direct message with one line, and hands nothing on", async () => {
    const { slackUser } = await linkedPerson(idp);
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
    const { slackUser } = await linkedPerson(idp);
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
    const { slackUser } = await linkedPerson(idp);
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
    const { slackUser } = await linkedPerson(idp);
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
