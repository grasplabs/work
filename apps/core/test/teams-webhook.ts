import { decodeThreadId } from "@chat-adapter/teams";
import type { ChatRef } from "@grasp-os/shared/ids";
import { routerSecretHeader } from "@grasp-os/shared/router";
import {
  createExecutionContext,
  runDurableObjectAlarm,
  runInDurableObject,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { SignJWT, exportJWK, generateKeyPair, importJWK } from "jose";
import type { CryptoKey as JoseKey } from "jose";
import {
  beforeAll,
  beforeEach,
  expect,
  onTestFinished,
  vi,
} from "vite-plus/test";
import { z } from "zod";

import { cancelAction, confirmAction } from "../src/channels/cards.tsx";
import { teamsAdapter } from "../src/channels/teams.ts";
import { channelThreadOf } from "../src/channels/threads.ts";
import type {
  ChannelHandoff,
  ChannelPlace,
} from "../src/channels/webhook-steps.ts";
import { channelResponse } from "../src/channels/webhook.ts";
import { channelLocales, say } from "../src/channels/words.ts";
import { keepAudience } from "../src/chat/audiences.ts";
import worker from "../src/index.ts";
import { channelConversation } from "../src/platform/durable-objects.ts";
import {
  botConnectorFailOnceUrl,
  botConnectorHoldUrl,
  botConnectorMembersUrl,
  botConnectorPostedUrl,
  botConnectorThrottleUrl,
  botConnectorUninstallUrl,
  botFrameworkSharedKeyUrl,
  teamsBot,
} from "./connect-providers.ts";
import type { Idp } from "./idp.ts";
import { objectIn } from "./loaded-object.ts";
import { fakeProvider } from "./model-provider.ts";
import type { FakeProvider, ProviderReply } from "./model-provider.ts";
import { acmeTenant } from "./sign-in-config.ts";
import { signedInApi, unique } from "./sign-in.ts";
import { stopIfEnded } from "./test-attempts.ts";
import { testBinding } from "./test-env.ts";

// Teams posting to core's door (src/channels/webhook.ts) in the tests: a
// signing key Microsoft publishes, messages as Teams sends them, signed,
// posted through the Worker, and what reached the fake Bot Connector
// behind the real connect (test/bot-connector-fake.ts). Each file that
// posts calls `watched()` once, after `mockIdp()`.

const serviceUrl = "https://smba.trafficmanager.net/emea/";

/** Every request core itself sent to Microsoft while a test ran. */
export const toMicrosoft: string[] = [];

const isFetcher = (value: unknown): value is Fetcher =>
  typeof value === "object" && value !== null && "fetch" in value;

export const providers = (): Fetcher => {
  const binding = testBinding("CONNECT_PROVIDERS");
  if (!isFetcher(binding)) {
    throw new TypeError("Expected the providers Worker as CONNECT_PROVIDERS");
  }
  return binding;
};

let signingKey: { kid: string; privateKey: JoseKey };

const sharedKeySchema = z.object({
  key: z.looseObject({ kid: z.string() }),
});

/**
 * The signing key the test files share (`botFrameworkSharedKeyUrl`),
 * published once, and a watch on core's own fetch for each test, over the
 * mock IdP's.
 */
export const watched = () => {
  beforeAll(async () => {
    const { privateKey } = await generateKeyPair("RS256", {
      extractable: true,
    });
    const offered = {
      ...(await exportJWK(privateKey)),
      kid: `door-key-${unique()}`,
    };
    const response = await providers().fetch(botFrameworkSharedKeyUrl, {
      method: "POST",
      body: JSON.stringify({ key: offered }),
    });
    const { key } = sharedKeySchema.parse(await response.json());
    const imported = await importJWK(key, "RS256");
    if (!(imported instanceof CryptoKey)) {
      throw new TypeError("Expected the shared signing key as a CryptoKey");
    }
    signingKey = { kid: key.kid, privateKey: imported };
  });
  beforeEach(() => {
    toMicrosoft.length = 0;
    const signIn = vi.mocked(globalThis.fetch).getMockImplementation();
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      const { hostname } = new URL(new Request(input, init).url);
      if (
        hostname.endsWith("botframework.com") ||
        hostname.endsWith("trafficmanager.net")
      ) {
        toMicrosoft.push(hostname);
      }
      if (signIn === undefined) {
        throw new Error("Expected the mock IdP to stand in for fetch");
      }
      return await signIn(input, init);
    });
  });
};

/**
 * A token Microsoft signed for the client's bot; with `claims` changed, or
 * signed with `key` instead (one Microsoft never published, under the
 * published key's id).
 */
export const signed = async ({
  claims = {},
  key,
}: {
  claims?: Record<string, unknown>;
  key?: JoseKey;
} = {}): Promise<string> => {
  const now = Math.floor(Date.now() / 1000);
  return await new SignJWT({
    iss: "https://api.botframework.com",
    aud: teamsBot.id,
    serviceurl: serviceUrl,
    nbf: now - 60,
    exp: now + 3600,
    ...claims,
  })
    .setProtectedHeader({ alg: "RS256", kid: signingKey.kid })
    .sign(key ?? signingKey.privateKey);
};

/** Someone writing on Teams: their object id, and their private chat. */
export const teamsPerson = (aadObjectId: string = crypto.randomUUID()) => ({
  aadObjectId,
  userId: `29:${unique()}`,
  conversation: `a:${unique()}`,
});
export type TeamsPerson = ReturnType<typeof teamsPerson>;

/** A message `person` sent the bot, as Teams posts one. */
export const messageFrom = (
  person: TeamsPerson,
  changes: Record<string, unknown> = {}
) => ({
  type: "message",
  id: `1729${unique()}`,
  timestamp: new Date().toISOString(),
  channelId: "msteams",
  serviceUrl,
  locale: "en-US",
  from: { id: person.userId, aadObjectId: person.aadObjectId },
  recipient: { id: `28:${teamsBot.id}`, name: "Stephen" },
  conversation: {
    id: person.conversation,
    conversationType: "personal",
    tenantId: acmeTenant,
  },
  channelData: { tenant: { id: acmeTenant } },
  text: "What's on my calendar today?",
  ...changes,
});

/** A new group chat's conversation id, as Teams names one. */
export const newGroup = (): string => `19:${unique()}@thread.v2`;

/** A message `person` sent in `conversation`, @mentioning Stephen. */
export const mentionIn = (
  person: TeamsPerson,
  conversation: string,
  text: string,
  conversationType: "groupChat" | "channel" = "groupChat"
) =>
  messageFrom(person, {
    text: `<at>Stephen</at> ${text}`,
    conversation: { id: conversation, conversationType, tenantId: acmeTenant },
    entities: [
      {
        type: "mention",
        text: "<at>Stephen</at>",
        mentioned: { id: `28:${teamsBot.id}`, name: "Stephen" },
      },
    ],
  });

/** Puts each of `people` on `conversation`'s roster, as Teams has them. */
export const onGroupRoster = async (
  conversation: string,
  people: { person: TeamsPerson; userRole?: string; tenantId?: string }[]
): Promise<void> => {
  await providers().fetch(botConnectorMembersUrl, {
    method: "POST",
    body: JSON.stringify({
      members: Object.fromEntries(
        people.map(({ person, userRole = "user", tenantId = acmeTenant }) => [
          `${conversation} ${person.userId}`,
          {
            id: person.userId,
            aadObjectId: person.aadObjectId,
            userRole,
            tenantId,
          },
        ])
      ),
    }),
  });
};

/** A direct message, as the door names one. */
const direct: ChannelPlace = { kind: "direct" };

const reachedSchema = z.object({
  posted: z.array(
    z.object({
      conversation: z.string(),
      activity: z
        .object({ type: z.string(), text: z.string().optional() })
        .loose(),
      id: z.string().optional(),
      editOf: z.string().optional(),
    })
  ),
  asked: z.array(z.string()),
  refused: z.array(
    z.object({
      conversation: z.string(),
      holding: z.string(),
      status: z.number(),
    })
  ),
  held: z.array(z.object({ conversation: z.string(), holding: z.string() })),
});

/**
 * What the Bot Connector was sent in `conversation`: every activity, in
 * order, and the text of its messages (`lines`); and what it was asked of
 * the conversation's roster.
 */
export const reached = async (conversation: string) => {
  const response = await providers().fetch(botConnectorPostedUrl);
  const { posted, asked, refused, held } = reachedSchema.parse(
    await response.json()
  );
  const activities = posted
    .filter((each) => each.conversation === conversation)
    .map(({ activity }) => activity);
  return {
    activities,
    /** Each post with its id, and each edit with the id it replaced. */
    sent: posted.filter((each) => each.conversation === conversation),
    lines: activities
      .filter(({ type }) => type === "message")
      .map(({ text }) => text),
    asked: asked.filter((key) => key.startsWith(`${conversation} `)),
    /** What Teams failed of the posts there (`failsOnce`, `throttles`), by what each held. */
    refused: refused
      .filter((each) => each.conversation === conversation)
      .map(({ holding }) => holding),
    /** The posts there Teams holds back now (`holdsBack`), by what each holds. */
    held: held
      .filter((each) => each.conversation === conversation)
      .map(({ holding }) => holding),
  };
};

/** Removes the bot from `person`'s chat, as uninstalling its app does. */
export const uninstalledFor = async (person: TeamsPerson): Promise<void> => {
  await providers().fetch(botConnectorUninstallUrl, {
    method: "POST",
    body: JSON.stringify({ conversation: person.conversation }),
  });
};

/**
 * Teams fails, once, the next post in `conversation` holding `holding`:
 * with 502, as it throttles (429), or refusing what it says (400).
 */
export const failsOnce = async (
  conversation: string,
  holding: string,
  status: 400 | 429 | 502 = 502
): Promise<void> => {
  await providers().fetch(botConnectorFailOnceUrl, {
    method: "POST",
    body: JSON.stringify({ conversation, holding, status }),
  });
};

/**
 * Teams throttles (429) every post in `conversation` holding `holding`
 * until `letGo` is called, or the test ends. Core never learns Teams' `retryAfter` (the Chat
 * SDK's Teams adapter reads none off Microsoft's SDK): it tries a
 * throttled post again after its own pause, a second or two at first, on
 * the real clock (channels/conversation.ts `#later`). A post throttled once
 * (`failsOnce`) may be posted by the time a test looks; one throttled so
 * still waits.
 */
export const throttles = async (conversation: string, holding: string) => {
  const body = JSON.stringify({ conversation, holding });
  await providers().fetch(botConnectorThrottleUrl, { method: "POST", body });
  const letGo = async () => {
    await providers().fetch(botConnectorThrottleUrl, {
      method: "DELETE",
      body,
    });
  };
  // Not left throttling for the tests after a failed one.
  onTestFinished(letGo);
  return { letGo };
};

/** Until Teams refused a post in `conversation` holding `holding` (`failsOnce`, `throttles`). */
export const refusedIn = async (conversation: string, holding: string) => {
  await vi.waitFor(
    async () => {
      const { refused } = await reached(conversation);
      expect(refused).toContain(holding);
    },
    { timeout: 20_000, interval: 50 }
  );
};

/**
 * Until `kept` passes and the conversation `object` holds no turn: its
 * last turn over there, whatever Teams has been sent.
 */
export const turnOverIn = async (
  object: DurableObjectStub,
  kept: () => Promise<void>
) => {
  await vi.waitFor(
    async () => {
      await kept();
      const live = await runInDurableObject(object, (instance: object) => {
        const conversation: unknown = Reflect.get(
          objectIn(instance),
          "conversation"
        );
        return typeof conversation === "object" && conversation !== null
          ? Reflect.get(conversation, "live") !== undefined
          : true;
      });
      expect(live).toBeFalsy();
    },
    { timeout: 20_000, interval: 50 }
  );
};

/**
 * Teams holds back the next post or edit in `conversation` holding
 * `holding`, as a slow Teams does, until `letGo` is called.
 */
export const holdsBack = async (conversation: string, holding: string) => {
  await providers().fetch(botConnectorHoldUrl, {
    method: "POST",
    body: JSON.stringify({ conversation, holding }),
  });
  return {
    letGo: async () => {
      await providers().fetch(botConnectorHoldUrl, {
        method: "POST",
        body: JSON.stringify({ conversation }),
      });
    },
  };
};

/** Sets what Teams' roster says of `person` in their chat. */
export const onRoster = async (
  person: TeamsPerson,
  member: { userRole?: string; tenantId?: string }
): Promise<void> => {
  await providers().fetch(botConnectorMembersUrl, {
    method: "POST",
    body: JSON.stringify({
      members: {
        [`${person.conversation} ${person.userId}`]: {
          id: person.userId,
          aadObjectId: person.aadObjectId,
          ...member,
        },
      },
    }),
  });
};

/** The conversations kept for Teams' `conversation`, with whose they are. */
export const kept = async (conversation: string) => {
  const { results } = await env.DB.prepare(
    "SELECT platform, thread_id AS threadId, user_id AS userId FROM channel_conversations"
  ).all<{ platform: string; threadId: string; userId: string }>();
  return results
    .filter(
      ({ platform, threadId }) =>
        platform === "teams" &&
        decodeThreadId(threadId).conversationId === conversation
    )
    .map(({ platform, userId }) => ({ platform, userId }));
};

/**
 * A member of the client signed in once, as `role`, writing to the bot on
 * Teams, whose chats `provider` answers. The organization has one provider
 * at a time, so people in one test share it: answer them all from one.
 */
export const memberAnsweredBy = async (
  idp: Idp,
  provider: FakeProvider,
  role: "user" | "builder" | "admin" = "user"
) => {
  const signedIn = await signedInApi(idp, role);
  const { oid } = signedIn.person;
  if (typeof oid !== "string") {
    throw new TypeError("Expected an Entra object id");
  }
  return { ...signedIn, provider, teams: teamsPerson(oid) };
};

/**
 * A member whose chats `replies` answer, in order. It connects a new
 * provider, which stops the one before: a second person in the test is
 * answered by `memberAnsweredBy` with the first one's provider.
 */
export const member = async (idp: Idp, ...replies: ProviderReply[]) =>
  await memberAnsweredBy(idp, await fakeProvider(...replies));

/** Stephen's lines for a turn that ended without trying, in any language. */
const stoppedLines = channelLocales.flatMap((locale) => [
  say("busy", locale),
  say("removed", locale),
  say("changeWaiting", locale),
]);

/**
 * Until each of the messages whose requests are `requestIds`
 * (`<platform>:<message id>`) is as far as it goes without its person: its
 * request settled (channels/stephen-requests.ts, the last thing a turn does), or,
 * while its step waits, the card of what it holds (or a line that it
 * stopped) in what the platform was sent since (`shownSince`). One no
 * conversation took makes no request, and waits for nothing. Bounded by
 * the calling test's own time, which a load test sets long: many turns at
 * once take a while on a busy machine.
 */
export const requestsSettled = async (
  requestIds: readonly string[],
  shownSince: () => Promise<unknown>
): Promise<void> => {
  // vi.waitFor advances fake timers at each poll. Let workerd handle
  // polling so waiting for a channel never spends a simulated recall budget.
  const started = performance.now();
  const requests = env.DB.prepare(
    `SELECT outcome FROM stephen_requests WHERE id IN (${requestIds.map(() => "?").join(", ")})`
  ).bind(...requestIds);
  while (true) {
    stopIfEnded();
    // oxlint-disable-next-line no-await-in-loop -- check again only while still answering
    const { results } = await requests.all<{ outcome: string }>();
    stopIfEnded();
    if (results.every(({ outcome }) => outcome !== "stopped")) {
      return;
    }
    // oxlint-disable-next-line no-await-in-loop -- a held step can already have its card
    const shown = JSON.stringify(await shownSince());
    stopIfEnded();
    if (
      shown.includes(cancelAction) ||
      stoppedLines.some((line) => shown.includes(line))
    ) {
      return;
    }
    if (performance.now() - started >= 600_000) {
      throw new Error("A conversation is still answering");
    }
    // oxlint-disable-next-line no-await-in-loop -- give the conversation time to answer
    await scheduler.wait(20);
  }
};

/**
 * `requestsSettled` for `messageIds`, handed to their conversation in
 * Teams' `conversation`, shown in its activities after the first `from`.
 */
export const settledIn = async (
  conversation: string,
  messageIds: readonly string[],
  from = 0
): Promise<void> => {
  await requestsSettled(
    messageIds.map((id) => `teams:${id}`),
    async () => {
      const { activities } = await reached(conversation);
      return activities.slice(from);
    }
  );
};

/** Every text a posted activity shows: its own, and its cards'. */
const textsOf = (value: unknown): string[] => {
  if (Array.isArray(value)) {
    return value.flatMap(textsOf);
  }
  if (typeof value !== "object" || value === null) {
    return [];
  }
  return Object.entries(value).flatMap(([key, each]) => {
    if (key !== "text" || typeof each !== "string") {
      return textsOf(each);
    }
    // An empty one (a card's activity has no text of its own) shows nothing.
    return each === "" ? [] : [each];
  });
};

/**
 * How message `messageId`'s turn in Teams' `conversation` stands once
 * settled (`settledIn`), as Teams was sent it after its first `from`
 * activities: `waiting` while its step waits on its person, else whether
 * it answered; the answer, as the cards labelled as made by AI show it
 * last (an edit replaces what it edits); and how many activities the
 * conversation had then.
 */
export const turnIn = async (
  conversation: string,
  messageId: string,
  from = 0
) => {
  const { results } = await env.DB.prepare(
    "SELECT outcome FROM stephen_requests WHERE id = ?"
  )
    .bind(`teams:${messageId}`)
    .all<{ outcome: string }>();
  const { sent } = await reached(conversation);
  const shown = sent.slice(from).flatMap((each) => {
    if (each.editOf !== undefined) {
      return [];
    }
    const last = sent.findLast(({ editOf }) => editOf === each.id);
    return [(last ?? each).activity];
  });
  const outcome = results[0]?.outcome ?? "stopped";
  const answered = ["done", "unanswered", "notPossible"].includes(outcome);
  const waitsOrFailed = JSON.stringify(shown).includes(confirmAction)
    ? ("waiting" as const)
    : ("failed" as const);
  return {
    outcome: answered ? ("answered" as const) : waitsOrFailed,
    answer: shown
      .filter((activity) =>
        JSON.stringify(activity).includes("AIGeneratedContent")
      )
      .flatMap((activity) => textsOf(activity))
      .join("\n\n"),
    posted: sent.length,
  };
};

/**
 * `personId`'s conversation in Teams' `conversation` (their direct message,
 * the one a person has with the bot, or at `place` a new chat others
 * share), as its first message makes it (channels/threads.ts): its ref, and
 * its object.
 */
export const teamsConversationOf = async (
  personId: string,
  place: ChannelPlace = direct,
  conversation: string = place.kind === "direct"
    ? `a:direct-${personId}`
    : newGroup()
) => {
  const adapter = await teamsAdapter(env);
  const threadId = adapter.encodeThreadId({
    conversationId: conversation,
    serviceUrl,
    conversationType: place.kind === "direct" ? "personal" : "groupChat",
  });
  const ref = await channelThreadOf(env, {
    userId: personId,
    platform: "teams",
    threadId,
    direct: place.kind === "direct",
  });
  if (place.kind !== "direct") {
    // Who is in it now, as the door keeps it before handing a message over.
    await keepAudience(env, ref, personId, place.audience);
  }
  return {
    ref,
    chatId: ref.chatId,
    conversation,
    threadId,
    object: channelConversation(env, ref),
  };
};

/**
 * One message `personId` sent in Teams, straight to their conversation for
 * it (`receive`, its public RPC), in their direct message or, at `place`,
 * a chat others share: for tests that need only what a turn does, whose
 * people have no Teams account (the door's own checks are
 * channels-webhook.test.ts's). Its ref, its thread, and how it went, as Teams
 * was sent it (`turnIn`).
 */
export const conversationTurn = async (
  personId: string,
  text: string,
  place: ChannelPlace = direct,
  conversation?: string
) => {
  const at = await teamsConversationOf(personId, place, conversation);
  const messageId = `1729${unique()}`;
  const { activities } = await reached(at.conversation);
  const from = activities.length;
  await at.object.receive({
    personId,
    messageId,
    text,
    locale: "en",
    request: true,
  });
  await settledIn(at.conversation, [messageId], from);
  return {
    ...at,
    messageId,
    ...(await turnIn(at.conversation, messageId, from)),
  };
};

/**
 * Hands `activity`, signed as Teams would, to the door with `handoff` in
 * the place of the person's conversation, and waits for what it does in
 * the background.
 */
export const handTo = async (
  activity: unknown,
  handoff: ChannelHandoff
): Promise<void> => {
  const ctx = createExecutionContext();
  await channelResponse(
    new Request("https://acme.grasp.test/api/channels/teams", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${await signed()}`,
      },
      body: JSON.stringify(activity),
    }),
    env,
    "teams",
    "request-1",
    ctx,
    { handoff }
  );
  await waitOnExecutionContext(ctx);
};

/**
 * Posts `activity` to core as Teams would, through the router, and waits
 * for what it does in the background: the door handed it over, and the
 * conversation it reached has it. Its status, and how to wait for that
 * conversation to answer it as far as it goes without its person
 * (`settledIn`).
 */
export const handOver = async (
  activity: unknown,
  {
    path = "/api/channels/teams",
    authorization,
    coreEnv = env,
  }: { path?: string; authorization?: string | null; coreEnv?: Env } = {}
): Promise<{ status: number; settled: () => Promise<void> }> => {
  const headers = new Headers({ "content-type": "application/json" });
  headers.set(routerSecretHeader, env.ROUTER_SECRET);
  const bearer =
    authorization === undefined ? `Bearer ${await signed()}` : authorization;
  if (bearer !== null) {
    headers.set("authorization", bearer);
  }
  const handed = z
    .object({ id: z.string(), conversation: z.object({ id: z.string() }) })
    .safeParse(activity).data;
  const before =
    handed === undefined ? undefined : await reached(handed.conversation.id);
  const from = before?.activities.length ?? 0;
  const ctx = createExecutionContext();
  const response = await worker.fetch(
    new Request(`https://acme.grasp.test${path}`, {
      method: "POST",
      headers,
      body: JSON.stringify(activity),
    }),
    coreEnv,
    ctx
  );
  await waitOnExecutionContext(ctx);
  return {
    status: response.status,
    settled: async () => {
      if (handed !== undefined) {
        await settledIn(
          handed.conversation.id,
          [handed.id, `${handed.id}:kept`],
          from
        );
      }
    },
  };
};

/**
 * Posts `activity` to core as Teams would (`handOver`), and waits for the
 * conversation it reached to answer it as far as it goes without its
 * person (`settledIn`): its status.
 */
export const post = async (
  activity: unknown,
  options: Parameters<typeof handOver>[1] = {}
): Promise<number> => {
  const { status, settled } = await handOver(activity, options);
  await settled();
  return status;
};

/**
 * Runs `object`'s alarm with core's clock past any pause it waits after
 * Teams throttled a post (a minute at most, channels/conversation.ts
 * `#later`), as waiting it out would, until `done` holds; then the clock
 * is real again, as connect's is (a capability core signs ahead of it is
 * refused there).
 */
export const retriedUntil = async (
  object: DurableObjectStub,
  done: () => Promise<void>
): Promise<void> => {
  vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  // Not `vi.waitFor`, which would read the clock this moves.
  for (let tries = 1; ; tries += 1) {
    vi.setSystemTime(Date.now() + 61_000);
    // oxlint-disable-next-line no-await-in-loop -- one try after another
    await runDurableObjectAlarm(object);
    try {
      // oxlint-disable-next-line no-await-in-loop -- one try after another
      await done();
      vi.useRealTimers();
      return;
    } catch (error) {
      if (tries >= 50) {
        throw error;
      }
    }
    // oxlint-disable-next-line no-await-in-loop -- one try after another
    await scheduler.wait(200);
  }
};

/**
 * One message `member` sent the bot in their Teams direct message, signed
 * and posted through the door as Teams would (`post`): its conversation's
 * ref, and how it went, as Teams was sent it (`turnIn`).
 */
export const teamsTurn = async (
  who: { userId: string; teams: TeamsPerson },
  text: string
) => {
  const message = messageFrom(who.teams, { text });
  const { activities } = await reached(who.teams.conversation);
  const from = activities.length;
  await post(message);
  const { ref } = await teamsConversationOf(
    who.userId,
    direct,
    who.teams.conversation
  );
  return {
    ref,
    chatId: ref.chatId,
    conversation: who.teams.conversation,
    messageId: message.id,
    ...(await turnIn(who.teams.conversation, message.id, from)),
  };
};

/**
 * Until the turn of `turn`, a message whose step waited, has ended: its
 * answer, as Teams was sent it after what it showed before.
 */
export const conversationAnswered = async (turn: {
  conversation: string;
  messageId: string;
  posted: number;
}): Promise<string> => {
  await vi.waitFor(
    async () => {
      const { results } = await env.DB.prepare(
        "SELECT outcome FROM stephen_requests WHERE id = ?"
      )
        .bind(`teams:${turn.messageId}`)
        .all<{ outcome: string }>();
      if (results[0]?.outcome === "stopped") {
        throw new Error("Its turn is still under way");
      }
    },
    { timeout: 30_000, interval: 20 }
  );
  const { answer } = await turnIn(
    turn.conversation,
    turn.messageId,
    turn.posted
  );
  return answer;
};

/** An object's env, as a test reaches into it. */
const envOf = (instance: object): object => {
  const objectEnv: unknown = Reflect.get(objectIn(instance), "env");
  if (typeof objectEnv !== "object" || objectEnv === null) {
    throw new TypeError("The object has no env");
  }
  return objectEnv;
};

/**
 * Teams takes none of the posts conversation `ref`'s object sends whose
 * body `holds` picks (every one, by default) until the object restarts,
 * or the test lets them through: each waits, and `at.reached` is set once
 * one does (plain memory, read here). `release` lets each through as it
 * was sent. `restart` restarts the object, as an eviction or a deploy
 * does, fails what waited, and gives connect back (the objects of a test
 * share one env): the stub to reach it by after.
 */
export const teamsHeldTillRestart = async (
  ref: ChatRef,
  holds: (body: string) => boolean = () => true
) => {
  const at = { reached: false };
  const held = Promise.withResolvers<boolean>();
  const real: unknown = await runInDurableObject(
    channelConversation(env, ref),
    (instance) => {
      const objectEnv = envOf(instance);
      const connect: unknown = Reflect.get(objectEnv, "CONNECT");
      if (typeof connect !== "object" || connect === null) {
        throw new TypeError("The object has no connect");
      }
      Reflect.set(
        objectEnv,
        "CONNECT",
        new Proxy(connect, {
          get: (target, key): unknown =>
            key === "channelFetch"
              ? async (platform: string, request: Request) => {
                  if (holds(await request.clone().text())) {
                    at.reached = true;
                    await held.promise;
                  }
                  const send: unknown = Reflect.get(target, key);
                  if (typeof send !== "function") {
                    throw new TypeError("Connect has no channelFetch");
                  }
                  const sent: unknown = await Reflect.apply(send, target, [
                    platform,
                    request,
                  ]);
                  return sent;
                }
              : Reflect.get(target, key),
        })
      );
      return connect;
    }
  );
  return {
    at,
    release: () => {
      held.resolve(true);
    },
    restart: async () => {
      try {
        await runInDurableObject(
          channelConversation(env, ref),
          (_instance, state) => {
            state.abort("Restarted by the test");
          }
        ).catch(() => {
          // Aborting fails the call that aborted: that is the restart.
        });
      } finally {
        held.reject(new Error("Restarted"));
        await runInDurableObject(channelConversation(env, ref), (instance) => {
          Reflect.set(envOf(instance), "CONNECT", real);
        });
      }
      return channelConversation(env, ref);
    },
  };
};
