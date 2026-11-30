import { decodeThreadId } from "@chat-adapter/teams";
import type { Message as PiMessage } from "@earendil-works/pi-ai";
import { chatIdSchema } from "@grasp-os/shared/ids";
import type { ChatRef } from "@grasp-os/shared/ids";
import { routerSecretHeader } from "@grasp-os/shared/router";
import {
  createExecutionContext,
  runInDurableObject,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { SignJWT, exportJWK, generateKeyPair, importJWK } from "jose";
import type { CryptoKey as JoseKey } from "jose";
import { beforeAll, beforeEach, vi } from "vite-plus/test";
import { z } from "zod";

import { isMessage } from "../src/agent-messages.ts";
import { channelThreadOf } from "../src/channel-threads.ts";
import { answerInChat } from "../src/channels/answer.ts";
import type { ChannelPlace } from "../src/channels/door.ts";
import { teamsAdapter } from "../src/channels/teams.ts";
import { channelConversation } from "../src/durable-objects.ts";
import worker from "../src/index.ts";
import { channelWorkspaceId } from "../src/personal-workspace.ts";
import {
  botConnectorFailOnceUrl,
  botConnectorMembersUrl,
  botConnectorPostedUrl,
  botConnectorUninstallUrl,
  botFrameworkSharedKeyUrl,
  teamsBot,
} from "./connect-providers.ts";
import type { Idp } from "./idp.ts";
import { fakeProvider } from "./model-provider.ts";
import type { FakeProvider, ProviderReply } from "./model-provider.ts";
import { acmeTenant } from "./sign-in-config.ts";
import { signedInApi, unique } from "./sign-in.ts";
import { testBinding } from "./test-env.ts";

// Teams posting to core's door (src/channels/door.ts) in the tests: a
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

/** A record of a message as its conversation keeps it (channel-conversation.ts). */
const turnRecordSchema = z.looseObject({
  state: z.string(),
  park: z.string().optional(),
  parked: z.array(z.string()),
});

/**
 * Whether conversation `ref` has taken each of `messageIds` it holds as
 * far as it goes without its person: its turn done, or waiting on them
 * with its card posted (and, for one queued into a turn, that turn so).
 */
const settledIn = async (
  ref: ChatRef,
  messageIds: readonly string[]
): Promise<boolean> =>
  await runInDurableObject(
    channelConversation(env, ref),
    (_instance, state) => {
      const { kv } = state.storage;
      const resting = (id: string | undefined): boolean => {
        if (id === undefined) {
          return true;
        }
        const turn = turnRecordSchema.safeParse(kv.get(`turn:${id}`));
        if (!turn.success) {
          return true;
        }
        const { state: now, park, parked } = turn.data;
        return (
          now === "done" ||
          (now === "running" && park === undefined && parked.length > 0)
        );
      };
      const current = z.string().optional().safeParse(kv.get("current")).data;
      return messageIds.every((id) => {
        const turn = turnRecordSchema.safeParse(kv.get(`turn:${id}`));
        if (!turn.success) {
          return true;
        }
        return turn.data.state === "joined" ? resting(current) : resting(id);
      });
    }
  );

/**
 * Until every chat app conversation took `messageIds` as far as it goes
 * without its person (`settledIn`): the door hands a message over and is
 * done, and its conversation answers it in its own time.
 */
export const conversationsSettled = async (
  messageIds: readonly string[]
): Promise<void> => {
  const { results } = await env.DB.prepare(
    "SELECT user_id AS userId, chat_id AS chatId FROM channel_threads"
  ).all<{ userId: string; chatId: string }>();
  const refs = results.map(({ userId, chatId }) => ({
    workspaceId: channelWorkspaceId(userId),
    chatId: chatIdSchema.parse(chatId),
  }));
  await vi.waitFor(
    async () => {
      for (const ref of refs) {
        // oxlint-disable-next-line no-await-in-loop -- one object at a time
        if (!(await settledIn(ref, messageIds))) {
          throw new Error("A conversation is still answering");
        }
      }
    },
    { timeout: 30_000, interval: 20 }
  );
};

/** A message as pi keeps it, told apart by its role. */
const piMessageSchema = z.custom<PiMessage>(
  (value) =>
    typeof value === "object" &&
    value !== null &&
    isMessage(z.object({ role: z.unknown() }).parse(value))
);

/** Conversation `ref`'s transcript, oldest first, as its object keeps it. */
export const conversationTranscript = async (
  ref: ChatRef
): Promise<PiMessage[]> =>
  await runInDurableObject(channelConversation(env, ref), (_instance, state) =>
    state.storage.sql
      .exec<{ message: string }>("SELECT message FROM messages ORDER BY id")
      .toArray()
      .map(({ message }) => piMessageSchema.parse(JSON.parse(message)))
  );

/**
 * How message `messageId`'s turn in conversation `ref` stands once settled
 * (`conversationsSettled`): `waiting` while its step waits on its person,
 * else what it was posted as, an answer or a line.
 */
const outcomeIn = async (
  ref: ChatRef,
  messageId: string
): Promise<"waiting" | "answered" | "failed"> =>
  await runInDurableObject(
    channelConversation(env, ref),
    (_instance, state) => {
      const turn = z
        .looseObject({
          state: z.string(),
          end: z.object({ kind: z.string() }).optional(),
        })
        .safeParse(state.storage.kv.get(`turn:${messageId}`));
      if (!turn.success || turn.data.state === "running") {
        return "waiting";
      }
      return turn.data.end?.kind === "answer" ? "answered" : "failed";
    }
  );

/**
 * Until conversation `ref` has no turn under way or waiting, then the
 * words of its last answer.
 */
export const conversationAnswered = async (ref: ChatRef): Promise<string> => {
  await vi.waitFor(
    async () => {
      const current = await runInDurableObject(
        channelConversation(env, ref),
        (_instance, state) => state.storage.kv.get("current")
      );
      if (current !== undefined) {
        throw new Error("Its turn is still under way");
      }
    },
    { timeout: 30_000, interval: 20 }
  );
  const transcript = await conversationTranscript(ref);
  const said = transcript.findLast(({ role }) => role === "assistant");
  return said?.role === "assistant"
    ? said.content
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("")
    : "";
};

/**
 * `personId`'s conversation in Teams' `conversation` (their direct message,
 * or at `place` a chat others share), as its first message makes it
 * (channel-threads.ts): its ref, and its object.
 */
export const teamsConversationOf = async (
  personId: string,
  place: ChannelPlace = direct,
  conversation: string = place.kind === "direct" ? `a:${unique()}` : newGroup()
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
  return {
    ref,
    chatId: ref.chatId,
    conversation,
    threadId,
    object: channelConversation(env, ref),
  };
};

/**
 * One message `personId` sent in Teams, handed over as the door hands a
 * message it verified (channels/answer.ts `answerInChat`), in their direct
 * message or, at `place`, a chat others share, and answered there by
 * their conversation for it: its ref, its thread, what its turn said
 * last, and what reached the thread from the handover itself (a line).
 * For tests whose people have no Teams account: the door's own checks
 * are channels-door.test.ts's.
 */
export const teamsTurn = async (
  personId: string,
  text: string,
  place: ChannelPlace = direct,
  conversation: string = place.kind === "direct" ? `a:${unique()}` : newGroup()
) => {
  const adapter = await teamsAdapter(env);
  const threadId = adapter.encodeThreadId({
    conversationId: conversation,
    serviceUrl,
    conversationType: place.kind === "direct" ? "personal" : "groupChat",
  });
  const messageId = `1729${unique()}`;
  const lines: string[] = [];
  await answerInChat(env)({
    platform: "teams",
    userId: personId,
    thread: {
      id: threadId,
      post: async (line: string) => {
        lines.push(line);
        await Promise.resolve();
      },
    },
    message: { id: messageId, text, raw: {} },
    place,
  });
  const ref = await channelThreadOf(env, {
    userId: personId,
    platform: "teams",
    threadId,
    direct: place.kind === "direct",
  });
  await conversationsSettled([messageId]);
  const transcript = await conversationTranscript(ref);
  const said = transcript.findLast(({ role }) => role === "assistant");
  return {
    ref,
    chatId: ref.chatId,
    conversation,
    threadId,
    lines,
    outcome: await outcomeIn(ref, messageId),
    answer:
      said?.role === "assistant"
        ? said.content
            .flatMap((part) => (part.type === "text" ? [part.text] : []))
            .join("")
        : "",
  };
};

/**
 * Posts `activity` to core as Teams would, through the router, and waits
 * for what it does in the background, and for the conversation it reached
 * to answer it as far as it goes without its person
 * (`conversationsSettled`).
 */
export const post = async (
  activity: unknown,
  {
    path = "/api/channels/teams",
    authorization,
    coreEnv = env,
  }: { path?: string; authorization?: string | null; coreEnv?: Env } = {}
): Promise<number> => {
  const headers = new Headers({ "content-type": "application/json" });
  headers.set(routerSecretHeader, env.ROUTER_SECRET);
  const bearer =
    authorization === undefined ? `Bearer ${await signed()}` : authorization;
  if (bearer !== null) {
    headers.set("authorization", bearer);
  }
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
  const id = z.object({ id: z.string() }).safeParse(activity).data?.id;
  if (id !== undefined) {
    await conversationsSettled([id, `${id}:kept`]);
  }
  return response.status;
};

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
});

/**
 * What the Bot Connector was sent in `conversation`: every activity, in
 * order, and the text of its messages (`lines`); and what it was asked of
 * the conversation's roster.
 */
export const reached = async (conversation: string) => {
  const response = await providers().fetch(botConnectorPostedUrl);
  const { posted, asked } = reachedSchema.parse(await response.json());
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
  };
};

/** Removes the bot from `person`'s chat, as uninstalling its app does. */
export const uninstalledFor = async (person: TeamsPerson): Promise<void> => {
  await providers().fetch(botConnectorUninstallUrl, {
    method: "POST",
    body: JSON.stringify({ conversation: person.conversation }),
  });
};

/** Teams fails, once, the next post in `conversation` holding `holding`. */
export const failsOnce = async (
  conversation: string,
  holding: string
): Promise<void> => {
  await providers().fetch(botConnectorFailOnceUrl, {
    method: "POST",
    body: JSON.stringify({ conversation, holding }),
  });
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
