import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import type { Message } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import type {
  EntryId,
  ToolExecutionApi,
  ToolRegistration,
} from "@earendil-works/pi-durable";
import { openDurableObjectSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/cloudflare";
import type { Schema, Static } from "@earendil-works/pi-schema";
import type { ChatHeldStep } from "@grasp-os/shared/chat-held";
import type { PendingAction } from "@grasp-os/shared/held-actions";
import {
  chatIdSchema,
  chatKeyOf,
  workspaceIdSchema,
} from "@grasp-os/shared/ids";
import type { ChatId, WorkspaceId } from "@grasp-os/shared/ids";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, vi } from "vite-plus/test";
import { z } from "zod";

import type { ChannelConversation } from "../src/channels/conversation.ts";
import { resultRunId } from "../src/chat/assistant/agent.ts";
import { BuildApi } from "../src/chat/assistant/builds.ts";
import { ConnectorBuildApi } from "../src/chat/assistant/connector-build.ts";
import type { AgentConversation } from "../src/chat/assistant/conversation.ts";
import { isMessage } from "../src/chat/assistant/messages.ts";
import type { AgentScope } from "../src/chat/assistant/scope.ts";
import { chatAgentId } from "../src/chat/assistant/scope.ts";
import { WorkflowBuildApi } from "../src/chat/assistant/workflow-build.ts";
import { questionKind, ShownDoc } from "../src/chat/entries.ts";
import type { TurnStop } from "../src/chat/harness.ts";
import type { ShownBody } from "../src/chat/messages.ts";
import { personalWorkspaceId } from "../src/chat/rpc.ts";
import type { ChatSession } from "../src/chat/session.ts";
import { messageIdOf, withheldCopy } from "../src/chat/transcript.ts";
import { turnStopError } from "../src/chat/turn.ts";
import type { AskedQuestion } from "../src/chat/turn.ts";
import { declinePendingAction } from "../src/connections/held-actions/pending-actions.ts";
import { memberOf } from "../src/connections/person.ts";
import {
  channelConversation,
  chatSession,
  conversation,
  workspace,
} from "../src/platform/durable-objects.ts";
import {
  channelWorkspaceId,
  isChannelWorkspace,
  personOfWorkspace,
} from "../src/platform/personal-workspace.ts";
import { actionsIn, stepIn, waitsOf } from "./chat-follow.ts";
import type { Frame } from "./chat-follow.ts";
import { chatIn } from "./contexts.ts";
import { objectIn } from "./loaded-object.ts";
import { fakeProvider, testModel } from "./model-provider.ts";
import type { Answer, FakeProvider, ProviderReply } from "./model-provider.ts";
import { withMembershipReads } from "./object-db.ts";

// A chat's agent, as the tests drive it: the Workspace object's loop, the
// code it runs in isolates of their own, the model gateway and connect, all
// real. The outside system is the model provider behind connect: a fake
// answers with scripted replies, in the provider's own wire format
// (test/model-provider.ts).

export const model = testModel;

/**
 * Calls one of the chat's tools as pi's tool task does, outside a turn:
 * with the call's ID and a context, all of pi's API the chat's tools read.
 */
export const callTool = async <P extends Schema, D extends JsonValue>(
  tool: ToolRegistration<P, D>,
  callId: string,
  args: Static<P>
) => {
  const api: Pick<ToolExecutionApi<D>, "callId"> = { callId };
  return await tool.execute(
    args,
    // SAFETY: the chat's tools read only `callId` of pi's API (src/agent*.ts).
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    api as ToolExecutionApi<D>,
    BACKGROUND_CONTEXT
  );
};

/** What a code step's script says it does, as the chat shows it. */
export const stepDescription = "Looking it up";

/**
 * The model runs the script `code` (pi's code mode), `times` times at
 * once, each starting with the line that says what it does.
 */
export const codeStep = (code: string, times = 1): Answer => ({
  text: "",
  toolCalls: Array.from({ length: times }, () => ({
    id: `call_${crypto.randomUUID()}`,
    name: "codemode",
    arguments: { code: `// ${stepDescription}\n${code}` },
  })),
  inputTokens: 200,
  outputTokens: 40,
});

/** The model calls its tool `name` (`writeFile`, say) with `input`. */
export const toolStep = (
  name: string,
  input: Record<string, unknown>
): Answer => ({
  text: "",
  toolCalls: [{ id: `call_${crypto.randomUUID()}`, name, arguments: input }],
  inputTokens: 200,
  outputTokens: 40,
});

/** The model answers. */
export const says = (text: string): Answer => ({
  text,
  inputTokens: 200,
  outputTokens: 20,
});

/**
 * `answer`, its stream stopped after its text's first `at` characters until
 * released: the model still answering, for as long as a test needs.
 */
export const pausedReply = (answer: Answer, at: number) => {
  const release = Promise.withResolvers<boolean>();
  const reached = Promise.withResolvers<null>();
  const reply: Answer = {
    ...answer,
    pause: {
      at,
      until: release.promise,
      reached: () => {
        reached.resolve(null);
      },
    },
  };
  return {
    reply,
    /** Settles once its request is answered up to the pause, and held there. */
    reached: reached.promise,
    release: () => {
      release.resolve(true);
    },
  };
};

/**
 * Connect, as a chat's object reaches it, with `before` awaited before
 * each call of its `method`, which may throw in the call's place.
 */
export const connectBefore = (
  method: string,
  before: () => Promise<void>
): Env["CONNECT"] =>
  new Proxy(env.CONNECT, {
    get: (target, name): unknown => {
      const value: unknown = Reflect.get(target, name);
      return name === method && typeof value === "function"
        ? async (...args: unknown[]): Promise<unknown> => {
            await before();
            return await Reflect.apply(value, target, args);
          }
        : value;
    },
  });

export type WorkspaceStub = ReturnType<typeof workspace>;

/**
 * Chat `chatId`'s own object (chat/session.ts), of the workspace `stub` is
 * the object of: where its turns' state lives, its code runs, what they
 * read, its held writes and its follow.
 */
/**
 * The bindings of conversations' objects as they were before `callsInto`
 * noted calls through them: what this file's own reads use, so a test's
 * reads are never taken for calls the object's work made.
 */
let unnoted: Partial<Pick<Env, "CHAT_SESSIONS" | "CHANNEL_CONVERSATIONS">> = {};

/** The test's env, its conversations' bindings unnoted (`unnoted`). */
const testEnv = (): Env => ({ ...env, ...unnoted });

export const chatObjectOf = (stub: WorkspaceStub, chatId: string) =>
  chatSession(testEnv(), {
    workspaceId: workspaceIdSchema.parse(stub.id.name),
    chatId: chatIdSchema.parse(chatId),
  });

/**
 * The object of `stub`'s person's conversation `chatId`: their chat app
 * conversation's, when one of theirs has that ID (channels/threads.ts),
 * else their chat's in Grasp.
 */
const objectOf = async (stub: WorkspaceStub, chatId: string) => {
  const personId = personOfWorkspace(stub.id.name) ?? "";
  const channel = await env.DB.prepare(
    "SELECT 1 FROM channel_threads WHERE user_id = ? AND chat_id = ?"
  )
    .bind(personId, chatId)
    .first();
  return channel === null
    ? chatObjectOf(stub, chatId)
    : channelConversation(testEnv(), {
        workspaceId: channelWorkspaceId(personId),
        chatId: chatIdSchema.parse(chatId),
      });
};

/**
 * The conversation a conversation's object composes
 * (chat/assistant/conversation.ts).
 */
export const conversationIn = (instance: object): AgentConversation =>
  // SAFETY: both conversation objects compose theirs as `conversation`.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  (objectIn(instance) as { conversation: AgentConversation }).conversation;

/**
 * The code step of the chat on `object` that waits on `personId`'s
 * decision, if one does, as the object holds it (`ChatWaits.step`).
 */
export const heldStepIn = async (
  object: DurableObjectStub<ChatSession>,
  personId: string
): Promise<ChatHeldStep | null> =>
  await runInDurableObject(
    object,
    async (instance) => await conversationIn(instance).heldStep(personId)
  );

/**
 * Declines each of `ids` as their person `personId` does in the Inbox
 * (connections/held-actions/pending-actions.ts `declinePendingAction`): connect
 * drops them, and tells the chat each was held in.
 */
export const declinedByPerson = async (
  personId: string,
  ids: readonly string[]
): Promise<void> => {
  const member = await memberOf(env, personId);
  if (member === null) {
    throw new Error(`${personId} is no member`);
  }
  for (const id of ids) {
    // oxlint-disable-next-line no-await-in-loop -- one after another, as pressed
    await declinePendingAction(env, member.identity, id);
  }
};

/**
 * The turn the chat on `object` runs, as its own object holds it
 * (`AgentConversation.activeTurn`): opening pi for it, as a call does.
 */
export const activeTurnIn = async (
  object: DurableObjectStub<ChatSession>
): Promise<string | undefined> =>
  await runInDurableObject(
    object,
    async (instance) => await conversationIn(instance).activeTurn()
  );

/**
 * Queues `question` into turn `turnId` of the chat on `object`, as a
 * question sent while it runs is (`AgentConversation.queueQuestion`).
 */
export const queueIn = async (
  object: DurableObjectStub<ChatSession>,
  turnId: string,
  question: Parameters<AgentConversation["queueQuestion"]>[1]
): Promise<boolean> =>
  await runInDurableObject(
    object,
    async (instance) =>
      await conversationIn(instance).queueQuestion(turnId, question)
  );

/**
 * The transcript of the conversation whose object is `object`, oldest
 * first, as it shows it from pi's log (chat/transcript.ts): what its
 * person reads of it, each result of a run an erasure took shown withheld.
 */
export const transcriptIn = async (
  object:
    | DurableObjectStub<ChatSession>
    | DurableObjectStub<ChannelConversation>
): Promise<ShownBody[]> =>
  await runInDurableObject(object, async (instance) => {
    const kept = conversationIn(instance);
    const { transcript: shown } = kept;
    if (shown.facts === undefined) {
      return [];
    }
    // What an erasure took as the chat counted it: not what no check has
    // cleared yet in this object's life, which a page shows withheld
    // only until one does (`shownWithheld`).
    const withheld = kept.erasedRuns();
    const read = await shown.between();
    return read.map(({ shown: { message } }) => {
      const run =
        message.role === "unanswered" ? undefined : resultRunId(message);
      return run !== undefined && withheld.has(run)
        ? withheldCopy(message)
        : message;
    });
  });

/** The chat's transcript (`transcriptIn`), by its person's workspace and its ID. */
export const transcript = async (
  stub: WorkspaceStub,
  chatId: string
): Promise<ShownBody[]> => await transcriptIn(await objectOf(stub, chatId));

/** How a question a test asked ended (`askIn`), as its turn's record has it. */
export interface Asked {
  outcome: string;
  /** The answer, when it answered; what it said so far, when its step waits. */
  answer: string;
  /** Why it failed: the gateway's code, as its turn's record keeps it. */
  error?: string;
  /** What the chat's answers rest on: every source its runs read. */
  provenance: { sources: string[] };
}

/** What stops a turn short of an answer, as its record names it (`TurnStop`). */
const stops = new Set<string>([
  "history_revoked",
  "history_unchecked",
  "person_inactive",
  "unreadable",
  "overdue",
  "spent",
  "lost",
  "held_unheard",
] satisfies TurnStop[]);

const isStop = (code: string | null): code is TurnStop =>
  code !== null && stops.has(code);

/**
 * The records of chat `chatId`'s turns in workspace `workspaceId`
 * (chat/turn-records.ts).
 */
const turnRecordsOf = async (workspaceId: string, chatId: string) => {
  const { results } = await env.DB.prepare(
    "SELECT id, outcome, code FROM chat_turns WHERE workspace_id = ? AND chat_id = ?"
  )
    .bind(workspaceId, chatId)
    .all<{ id: string; outcome: string; code: string | null }>();
  return results;
};

/** The words of the last answer in `messages`. */
const lastAnswerIn = (messages: readonly ShownBody[]): string => {
  const last = messages.findLast(({ role }) => role === "assistant");
  return last?.role === "assistant"
    ? last.content
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("")
    : "";
};

/**
 * Asks `question` in chat `chatId` of `stub`'s person, as their page sends
 * it (`Workspace.send`), and waits for its turn to end, or for its run to
 * wait on their decision on a change its step held (`waiting`, what it
 * said before), its record written only once it goes on and ends: how it
 * ended, from its turn's record, with the answer the transcript holds. Refused as `send` refuses one that can't start; a
 * turn its guard stopped throws what stopped it, as the page shows it. A
 * turn its guard refused as it was set up keeps no record: with `page`, the
 * chat's follow opened before, it throws what the page was shown instead.
 */
export const askIn = async (
  stub: WorkspaceStub,
  chatId: string,
  question: AskedQuestion,
  page?: { frames: readonly Frame[] },
  timeout = 30_000
): Promise<Asked> => {
  const workspaceId = stub.id.name ?? "";
  const personId = personOfWorkspace(workspaceId) ?? "";
  const earlier = await turnRecordsOf(workspaceId, chatId);
  const before = new Set(earlier.map(({ id }) => id));
  const shownBefore = page?.frames.length ?? 0;
  await stub.send(chatId, personId, question);
  const ended = await vi.waitFor(
    async () => {
      const records = await turnRecordsOf(workspaceId, chatId);
      const record = records.find(({ id }) => !before.has(id));
      if (record !== undefined) {
        return record;
      }
      const { stopped } =
        page?.frames
          .slice(shownBefore)
          .findLast((frame) => frame.stopped !== null) ?? {};
      if (typeof stopped === "string") {
        return { stopped };
      }
      // A stub of its own each time: one that saw the object restart is
      // broken for good.
      // A step whose change still waits: a decided one shows until the
      // next question, and the turn that read it went on.
      const held = await heldStepIn(chatObjectOf(stub, chatId), personId);
      if (
        held?.calls.some(
          ({ state }) => state === "waiting" || state === "sending"
        ) === true
      ) {
        return "waiting" as const;
      }
      throw new Error("The turn is still under way");
    },
    { timeout, interval: 20 }
  );
  const said = lastAnswerIn(await transcript(stub, chatId));
  const provenance = {
    sources: await runInDurableObject(
      chatObjectOf(stub, chatId),
      (_instance, state) =>
        state.storage.sql
          .exec<{ source_id: string }>("SELECT source_id FROM sources")
          .toArray()
          .map((row) => row.source_id)
    ),
  };
  if (ended === "waiting") {
    return { outcome: "waiting", answer: said, provenance };
  }
  if ("stopped" in ended) {
    const stop = [...stops]
      .filter(isStop)
      .find((each) => turnStopError(each).message === ended.stopped);
    throw stop === undefined ? new Error(ended.stopped) : turnStopError(stop);
  }
  if (isStop(ended.code)) {
    throw turnStopError(ended.code);
  }
  return {
    outcome: ended.outcome,
    answer: ended.outcome === "answered" ? said : "",
    ...(ended.code === null ? {} : { error: ended.code }),
    provenance,
  };
};

/**
 * A new chat of `personId`'s in their own workspace (`id`), answered by
 * `replies`, with the platform's assistant (`chatAgentId`), the subject its
 * permissions are granted to.
 */
export const chatOf = async (personId: string, ...replies: ProviderReply[]) => {
  const id = personalWorkspaceId(personId);
  const stub = workspace(env, id);
  const agent = { type: "agent" as const, agentId: chatAgentId };
  const chat = await chatIn(stub, "Questions", personId);
  const provider = await fakeProvider(...replies);
  const ask = async (text: string) =>
    await askIn(stub, chat.id, { text, model });
  return { id, stub, chat, personId, provider, ask, agent };
};

/**
 * `personId`'s own Workspace object, the one their session's chats are in
 * (`personalWorkspaceId`), answered by `replies` in all its chats, with the
 * platform's assistant: `newChat` makes each chat.
 */
export const personalChatsOf = async (
  personId: string,
  ...replies: ProviderReply[]
) => {
  const id = personalWorkspaceId(personId);
  const stub = workspace(env, id);
  const provider = await fakeProvider(...replies);
  const agent = { type: "agent" as const, agentId: chatAgentId };
  const newChat = async () => {
    const chat = await chatIn(stub, "Questions", personId);
    const ask = async (text: string) =>
      await askIn(stub, chat.id, { text, model });
    return { chat, ask };
  };
  return { id, stub, provider, agent, newChat };
};

/** What reads and decides a chat's held calls: its person's session. */
interface HeldDecider {
  api: {
    chats: Parameters<typeof waitsOf>[0] & {
      decide: (
        chatId: string,
        decisions: { id: string; decision: "decline" }[]
      ) => Promise<unknown>;
    };
  };
}

/**
 * The code step of chat `chatId` once it waits on `count` held calls, as
 * its person's page is sent it (`ChatWaits.step`), with what connect
 * holds of those calls, in the step's order.
 */
export const waitingStep = async (
  person: HeldDecider,
  chatId: string,
  count = 1
): Promise<{ step: ChatHeldStep; held: PendingAction[] }> => {
  const waits = await waitsOf(
    person.api.chats,
    chatId,
    // A decided step shows until the next question: one that waits.
    (now) =>
      stepIn(now)?.calls.length === count &&
      stepIn(now)?.calls.some(
        ({ state }) => state === "waiting" || state === "sending"
      ) === true
  );
  const found = stepIn(waits);
  const listed = actionsIn(waits);
  return {
    step: found ?? { step: "", calls: [] },
    held: (found?.calls ?? []).flatMap(
      ({ id }) => listed.find((action) => action.id === id) ?? []
    ),
  };
};

/** The one call the step that waits in chat `chatId` holds (`waitingStep`). */
export const waitingOne = async (
  person: HeldDecider,
  chatId: string
): Promise<PendingAction> => {
  const {
    held: [one],
  } = await waitingStep(person, chatId, 1);
  if (one === undefined) {
    throw new Error("Expected a held call");
  }
  return one;
};

/** Waits until `server` holds a call it was sent, until the test lets it go. */
export const serverHolds = async (server: {
  holding: () => Promise<boolean>;
}): Promise<void> => {
  await vi.waitFor(
    async () => {
      await expect(server.holding()).resolves.toBeTruthy();
    },
    { timeout: 20_000, interval: 20 }
  );
};

/** Restarts the object `stub`, as an eviction or a deploy does. */
export const restartObject = async (stub: DurableObjectStub): Promise<void> => {
  await runInDurableObject(stub, (_instance, state) => {
    state.abort("Restarted by the test");
  }).catch(() => {
    // Aborting fails the call that aborted: that is the restart.
  });
};

/** A chat as the tests ask in it (`chatOf`). */
interface AskedChat {
  /** Its Workspace's ID. */
  id: WorkspaceId;
  stub: WorkspaceStub;
  chat: { id: string };
}

/**
 * The last words of chat `chat`'s agent once its own object holds no turn
 * (`AgentConversation.activeTurn`), and its Workspace no longer shows one
 * running (`running:<chat>`, as the chat's object tells it, chat/workspace.ts
 * `chatChanged`): what a turn that went on after its step waited ended in,
 * with nobody's call waiting on it. The object first, as a run parked on
 * its person's decision shows as not running while its turn still goes on.
 */
export const turnEnded = async (chat: AskedChat): Promise<string> => {
  // A stub of its own each time: one to an object that restarted stays
  // broken.
  await vi.waitFor(
    async () => {
      await expect(
        activeTurnIn(chatObjectOf(chat.stub, chat.chat.id))
      ).resolves.toBeUndefined();
      const running = await runInDurableObject(
        workspace(env, chat.id),
        (_instance, state) => state.storage.kv.get(`running:${chat.chat.id}`)
      );
      expect(running).toBeUndefined();
    },
    { timeout: 20_000, interval: 50 }
  );
  const messages = await transcript(chat.stub, chat.chat.id);
  const last = messages.findLast(({ role }) => role === "assistant");
  return last?.role === "assistant"
    ? last.content
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("")
    : "";
};

/**
 * Tells `personId`'s chat `chatId` that they allowed request `id`, as
 * `chat/connections.ts` does: its agent, then that it may go on.
 */
export const toldAllowed = async (
  stub: WorkspaceStub,
  chatId: string,
  personId: string,
  id: string = crypto.randomUUID(),
  binding = "MAIL"
): Promise<void> => {
  await stub.connectionDecided(chatId, personId, {
    id,
    binding,
    decision: "granted",
  });
  await stub.goOn(chatId, personId, id);
};

/** A message as a chat's objects keep it (pi's), by its role. */
export type StoredMessage = { role: string } & Record<string, unknown>;

/**
 * The kind of pi entry a stored message of each role is (chat/shown.ts
 * `shownOf`).
 */
const kindOf: Record<string, string> = {
  user: questionKind,
  assistant: "pi.assistant",
  toolResult: "pi.tool-result",
};

/** What an answer kept without a model call keeps of one (scripts/seed/chats.ts). */
export const noModel = {
  api: "grasp",
  provider: "grasp",
  model: "grasp",
  usage: {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  },
  stopReason: "stop",
} as const;

/** A stored message (`StoredMessage`) as pi takes it: checked as far as its role. */
const messageOf = (message: StoredMessage): Message =>
  z
    .custom<Message>(
      (value) =>
        typeof value === "object" &&
        value !== null &&
        isMessage(z.object({ role: z.unknown() }).parse(value))
    )
    .parse(message);

/** `value`, a test's JSON, as pi takes JSON. */
const jsonOf = (value: object): JsonValue => z.json().parse(value);

/** Why `storedInChat` restarts a chat's object, as its abort says. */
const toStore = "Restarted to store messages";

/** Restarts the chat's object `object` (`storedInChat`): a stub that stays broken. */
const restartedToStore = async (
  object: DurableObjectStub<ChatSession>
): Promise<void> => {
  try {
    await runInDurableObject(object, (_instance, state) => {
      state.abort(toStore);
    });
  } catch (error) {
    if (!String(error).includes(toStore)) {
      throw error;
    }
  }
};

/**
 * Keeps `messages` in `personId`'s chat `chatId` of `stub`'s workspace as
 * its own object keeps them, in pi's log, each question with the Build it
 * it is (`built`) if any, as nothing a model was asked for, shown, and told
 * to its person's list. pi is written as its own commits write it, by a
 * Harness of the test's own, opened over the object's storage while the
 * object's own is closed (the object restarted first). The IDs they are
 * shown by, in order.
 */
export const storedInChat = async (
  stub: WorkspaceStub,
  chatId: string,
  personId: string,
  messages: readonly { message: StoredMessage; built?: object }[]
): Promise<number[]> => {
  const object = chatObjectOf(stub, chatId);
  // Its facts and tables made, pi left as it is.
  await object.files(personId);
  await restartedToStore(object);
  const now = Date.now();
  // A stub of its own: one an object restarted through stays broken.
  const ids = await runInDurableObject(
    chatObjectOf(stub, chatId),
    async (_instance, state) => {
      const harness = await Harness.open(
        await openDurableObjectSqliteStorage(state.storage, { prefix: "pi_" }),
        { models: createModels(), registry: createRegistry() },
        BACKGROUND_CONTEXT
      );
      try {
        const root = await harness.root(BACKGROUND_CONTEXT);
        return await root.commit(async (tx) => {
          const kept: number[] = [];
          const entries: EntryId[] = [];
          for (const { message, built } of messages) {
            // oxlint-disable-next-line no-await-in-loop -- in order
            const entry = await tx.appendEntry(root.id, {
              kind: kindOf[message.role] ?? message.role,
              model: [messageOf(message)],
              ...(message.role === "user"
                ? {
                    data: {
                      files: [],
                      ...(built === undefined ? {} : { built: jsonOf(built) }),
                    },
                  }
                : {}),
            });
            kept.push(messageIdOf(entry.id, 0));
            entries.push(entry.id);
          }
          // Nothing a model was asked for, nor reads: each left out of its
          // context, as pi leaves out an entry a later one edits away.
          const unasked = await tx.appendEntry(root.id, {
            kind: "test.unasked",
            edits: entries.map((target) => ({ target, action: "omit" })),
          });
          // Shown as far as they go (chat/harness.ts `ShownDoc`).
          const shown = await tx.doc(ShownDoc);
          shown.after = unasked.id;
          return kept;
        }, BACKGROUND_CONTEXT);
      } finally {
        await harness.close(BACKGROUND_CONTEXT);
      }
    }
  );
  // And again, so the object opens its own pi on what the test's wrote.
  await restartedToStore(chatObjectOf(stub, chatId));
  // Told to the list as the chat's own object tells it what it kept.
  const answers = ids.filter(
    (_id, at) => messages[at]?.message.role === "assistant"
  );
  await stub.chatChanged(
    {
      workspaceId: personalWorkspaceId(personId),
      chatId: chatIdSchema.parse(chatId),
    },
    {
      lastMessageId: ids.at(-1),
      lastAnswerId: answers.at(-1) ?? null,
      lastAt: now,
      asks: false,
      quiet: false,
    },
    []
  );
  return ids;
};

/**
 * The agent's words each of `personId`'s chats in their own Workspace
 * keeps, chat by chat, oldest first.
 */
export const keptAnswersOf = async (personId: string): Promise<string[][]> => {
  const stub = workspace(env, personalWorkspaceId(personId));
  const inGrasp = await runInDurableObject(stub, (_instance, state) =>
    state.storage.sql
      .exec<{ id: string }>(
        "SELECT id FROM chats WHERE person_id = ? ORDER BY created_at",
        personId
      )
      .toArray()
      .map(({ id }) => id)
  );
  // And their chat app conversations (channels/threads.ts), after.
  const { results } = await env.DB.prepare(
    "SELECT chat_id AS id FROM channel_threads WHERE user_id = ? ORDER BY created_at"
  )
    .bind(personId)
    .all<{ id: string }>();
  const chatIds = [...inGrasp, ...results.map(({ id }) => id)];
  const kept: string[][] = [];
  for (const chatId of chatIds) {
    // oxlint-disable-next-line no-await-in-loop -- chat by chat
    const messages = await transcript(stub, chatId);
    kept.push(
      messages.flatMap((message) =>
        message.role === "assistant"
          ? message.content.flatMap((block) =>
              block.type === "text" ? [block.text] : []
            )
          : []
      )
    );
  }
  return kept;
};

/**
 * How the notice of a turn's check begins (chat/assistant/builds.ts,
 * `turnCheck`).
 */
const turnCheckStart = "Grasp checked the drafts you wrote this turn";

/** Every string in `value`, however deep. */
const stringsIn = (value: unknown): string[] => {
  if (typeof value === "string") {
    return [value];
  }
  if (typeof value === "object" && value !== null) {
    return Object.values(value).flatMap((each: unknown) => stringsIn(each));
  }
  return [];
};

/**
 * What each turn's check of the chat's drafts found, as the model read it
 * (chat/assistant/builds.ts, `turnCheck`): the drafts that failed, one entry
 * for each check that found something, as the last request to the model
 * carried them. A notice is the turn's own, never one of the chat's
 * messages, so the request is where it shows.
 */
export const turnChecks = (provider: FakeProvider): unknown[] =>
  stringsIn(provider.requests.at(-1)?.body)
    .filter((text) => text.startsWith(turnCheckStart))
    .map((text): unknown => JSON.parse(text.slice(text.indexOf("\n") + 1)));

/**
 * What the chat's agent was told once its person decided the changes a
 * code step of the chat waited on, as the model read it: the JSON of each
 * note (`<decided>`) its requests carried, oldest first.
 */
export const decidedNotes = (provider: FakeProvider): string[] => [
  ...new Set(
    stringsIn(provider.requests.map(({ body }) => body)).flatMap((text) =>
      text.startsWith("<decided")
        ? text.split("\n").filter((line) => line.startsWith("{"))
        : []
    )
  ),
];

/**
 * What the turn whose run waited on its person's decision answered once
 * it went on, having heard how the decided changes went (`<decided>`),
 * and ended: past the `heard` notes its provider was sent before, then
 * once the chat's object holds no turn (`AgentConversation.activeTurn`),
 * as the run that waited goes on in the same turn.
 */
export const decidedTurnEnded = async (
  chat: AskedChat & { provider: FakeProvider },
  heard = 0
): Promise<string> => {
  await vi.waitFor(
    () => {
      expect(decidedNotes(chat.provider).length).toBeGreaterThan(heard);
    },
    { timeout: 20_000, interval: 50 }
  );
  await vi.waitFor(
    async () => {
      // A stub of its own each time: one that saw the object restart is
      // broken for good.
      const object = await objectOf(chat.stub, chat.chat.id);
      const active = await runInDurableObject(
        object,
        async (instance) => await conversationIn(instance).activeTurn()
      );
      expect(active).toBeUndefined();
    },
    { timeout: 20_000, interval: 50 }
  );
  return await turnEnded(chat);
};

/**
 * Asks `text` in `chat` (`chatOf`) and, should its code step wait on the
 * change it held, declines it as its person and waits for the turn that
 * then goes on to its end (`decidedTurnEnded`), so nothing of the chat
 * still runs. How the ask answered.
 */
export const askSettled = async (
  chat: AskedChat & {
    personId: string;
    provider: FakeProvider;
    ask: (text: string) => Promise<{ outcome: string }>;
  },
  text: string
): Promise<{ outcome: string }> => {
  const asked = await chat.ask(text);
  if (asked.outcome !== "waiting") {
    return asked;
  }
  const object = chatObjectOf(chat.stub, chat.chat.id);
  const heard = decidedNotes(chat.provider).length;
  const step = await vi.waitFor(
    async () => {
      const found = await heldStepIn(object, chat.personId);
      expect(found).not.toBeNull();
      return found ?? { step: "", calls: [] };
    },
    { timeout: 20_000, interval: 50 }
  );
  await declinedByPerson(
    chat.personId,
    step.calls.map(({ id }) => id)
  );
  await decidedTurnEnded(chat, heard);
  return asked;
};

/**
 * Runs `asking`, a question whose turn's code step holds `count` calls
 * for `person`: it answers as the step waits on them (`waiting`), then
 * `decide` decides them (`waitingStep`), and what the turn ends in once
 * it went on is what this returns (`turnEnded`).
 */
export const askHolding = async (
  person: HeldDecider,
  chat: AskedChat & { provider: FakeProvider },
  asking: Promise<{ outcome: string }>,
  decide: (waiting: {
    step: ChatHeldStep;
    held: PendingAction[];
  }) => Promise<unknown>,
  count = 1
): Promise<string> => {
  const asked = await asking;
  expect(asked.outcome).toBe("waiting");
  const heard = decidedNotes(chat.provider).length;
  await decide(await waitingStep(person, chat.chat.id, count));
  return await decidedTurnEnded(chat, heard);
};

/**
 * Asks `text` in `chat`, whose turn's code step holds `count` calls for
 * `person`, and declines them all once it waits on them: what a test of
 * the hold alone needs, so the turn ends with nothing sent.
 */
export const askDeclining = async (
  person: HeldDecider,
  chat: AskedChat & {
    provider: FakeProvider;
    ask: (text: string) => Promise<{ outcome: string }>;
  },
  text: string,
  count = 1
): Promise<void> => {
  await askHolding(
    person,
    chat,
    chat.ask(text),
    async ({ held }) =>
      await person.api.chats.decide(
        chat.chat.id,
        held.map(({ id }) => ({ id, decision: "decline" as const }))
      ),
    count
  );
};

/** What the code steps of the chat returned, or threw, as the model read it. */
export const codeResults = async (stub: WorkspaceStub, chatId: string) => {
  const messages = await transcript(stub, chatId);
  return messages.flatMap((message) =>
    message.role === "toolResult" && message.toolName === "codemode"
      ? [
          {
            isError: message.isError,
            text: message.content
              .flatMap((part) => (part.type === "text" ? [part.text] : []))
              .join(""),
          },
        ]
      : []
  );
};

/**
 * A result as the model reads it, by field (chat/assistant/run-result.ts
 * `describeRun`).
 */
const resultSchema = z.strictObject({
  readFrom: z.array(z.string()).optional(),
  returned: z.unknown().optional(),
  status: z.string().optional(),
  error: z.string().optional(),
  held: z.array(z.unknown()).optional(),
  cut: z.literal(true).optional(),
});

/** What the model read of a code step or a tool call, by field. */
export const readResult = (text: string | undefined) =>
  resultSchema.parse(JSON.parse(text ?? "{}"));

/**
 * How each held call went, as the chat's agent heard it once its person
 * decided: the first note its next turn read (`<decided>`), none before.
 */
export const decidedHeld = (provider: FakeProvider): unknown => {
  const [note] = decidedNotes(provider);
  return note === undefined ? undefined : readResult(note).held;
};

/** What a code step or a tool call returned, as the model read it. */
export const returnedOf = (text: string | undefined): unknown =>
  readResult(text).returned;

/**
 * A result's text as the model read it, without what it says it was read
 * from (`readFrom`): for tests of what a run returned, not of its sources.
 */
export const withoutReadFrom = (text: string): string => {
  const { readFrom: _readFrom, ...rest } = readResult(text);
  return JSON.stringify(rest);
};

/**
 * As `withoutReadFrom`, for a step that held a change: without the change
 * it names as waiting either, once it says so (its answer is the next
 * turn's, `decidedHeld`).
 */
export const settledResult = (text: string): string => {
  const { readFrom: _readFrom, held = [], ...rest } = readResult(text);
  const waiting: unknown = expect.objectContaining({ status: "waiting" });
  expect(held).toStrictEqual(held.map(() => waiting));
  return JSON.stringify(rest);
};

/**
 * The text the model reads of a code step or a tool call that returned
 * `value` and read nothing from outside.
 */
export const returnedText = (value: unknown): string =>
  JSON.stringify({ returned: value });

/**
 * Whether a tool call is the recall before a question, which every turn
 * runs as a step of its own (chat/assistant/turn-recall.ts names its calls
 * `recall_…`).
 */
const isRecall = (toolCallId: string): boolean =>
  toolCallId.startsWith("recall_");

/**
 * What each call of the chat's tools came to, by tool, as the model read
 * it: the model's own calls (`recalls: false`, the default), or the
 * recalls before its questions alone (`recalls: true`).
 */
export const toolResults = async (
  stub: WorkspaceStub,
  chatId: string,
  { recalls = false }: { recalls?: boolean } = {}
) => {
  const messages = await transcript(stub, chatId);
  return messages.flatMap((message) =>
    message.role === "toolResult" && isRecall(message.toolCallId) === recalls
      ? [
          {
            tool: message.toolName,
            isError: message.isError,
            text: message.content
              .flatMap((part) => (part.type === "text" ? [part.text] : []))
              .join(""),
          },
        ]
      : []
  );
};

/**
 * How each code step of the chat ended, as the host recorded it: its
 * scripts' runs, never the recall before a question every turn runs.
 */
export const codeStatuses = async (stub: WorkspaceStub, chatId: string) => {
  const messages = await transcript(stub, chatId);
  return messages.flatMap((message) => {
    if (message.role !== "toolResult" || message.toolName !== "codemode") {
      return [];
    }
    const details: unknown = message.details;
    return [
      typeof details === "object" && details !== null && "status" in details
        ? details.status
        : undefined,
    ];
  });
};

/** A method of an object's stub as another object calls it. */
type Method = (...args: unknown[]) => unknown;

/**
 * Durable Object namespace `namespace` with methods of each object's stub
 * replaced, for `setObjectEnv`: `steered[name]` is given the stub's own
 * and answers what is called instead.
 */
export const steeredObjects = (
  namespace: object,
  steered: Record<string, (own: Method) => Method>
): object =>
  new Proxy(namespace, {
    get: (target, name): unknown => {
      const value: unknown = Reflect.get(target, name);
      if (typeof value !== "function") {
        return value;
      }
      if (name === "jurisdiction") {
        return (...args: unknown[]): object =>
          steeredObjects(
            // SAFETY: a namespace's `jurisdiction` answers a namespace.
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
            Reflect.apply(value, target, args) as object,
            steered
          );
      }
      if (name !== "getByName" && name !== "get") {
        return (...args: unknown[]): unknown =>
          Reflect.apply(value, target, args);
      }
      return (...args: unknown[]): object =>
        // SAFETY: a namespace's `getByName` and `get` answer an object's stub.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
        new Proxy(Reflect.apply(value, target, args) as object, {
          get: (stub, property): unknown => {
            const own: unknown = Reflect.get(stub, property);
            const steer =
              typeof property === "string" ? steered[property] : undefined;
            return steer === undefined || typeof own !== "function"
              ? own
              : steer((...called: unknown[]) =>
                  Reflect.apply(own, stub, called)
                );
          },
        });
    },
  });

/**
 * `namespace` with each of its objects' `method` refused, as an object
 * away or a release that lacks it would (`steeredObjects`).
 */
export const refusingCallsOf = (namespace: object, method: string): object =>
  steeredObjects(namespace, {
    [method]: () => async () => {
      await Promise.resolve();
      throw new Error(`${method} is away`);
    },
  });

/**
 * Sets `vars` in the object's env: a shorter code run limit (`CODE_RUN_TIMEOUT_MS`), say. The env is the
 * test Worker's own, shared by every object of the file, so the test puts
 * back what was there with the restore this returns (in a `finally`), or
 * the tests after it run under its values.
 */
export const setObjectEnv = async <O extends Rpc.DurableObjectBranded>(
  stub: DurableObjectStub<O>,
  vars: Record<string, unknown>
): Promise<() => Promise<void>> => {
  const before = await runInDurableObject(stub, (instance) => {
    const objectEnv: unknown = Reflect.get(objectIn(instance), "env");
    if (typeof objectEnv !== "object" || objectEnv === null) {
      throw new TypeError("The object has no env");
    }
    const kept: Record<string, { value: unknown } | undefined> = {};
    for (const key of Object.keys(vars)) {
      const value: unknown = Reflect.get(objectEnv, key);
      kept[key] = Object.hasOwn(objectEnv, key) ? { value } : undefined;
    }
    Object.assign(objectEnv, vars);
    return kept;
  });
  return async () => {
    await runInDurableObject(stub, (instance) => {
      const objectEnv: unknown = Reflect.get(objectIn(instance), "env");
      if (typeof objectEnv !== "object" || objectEnv === null) {
        throw new TypeError("The object has no env");
      }
      for (const [key, was] of Object.entries(before)) {
        if (was === undefined) {
          Reflect.deleteProperty(objectEnv, key);
        } else {
          Reflect.set(objectEnv, key, was.value);
        }
      }
    });
  };
};

/**
 * `namespace`, noting in `entered` each call made into the object named
 * `name` through a stub of it: the method called. A call an object makes
 * in process, never through a stub, is not one.
 */
const noting = (namespace: object, name: string, entered: string[]): object =>
  new Proxy(namespace, {
    get: (target, property): unknown => {
      const value: unknown = Reflect.get(target, property);
      if (typeof value !== "function") {
        return value;
      }
      return (...args: unknown[]): unknown => {
        const made: unknown = Reflect.apply(value, target, args);
        if (typeof made !== "object" || made === null) {
          return made;
        }
        if (property === "jurisdiction") {
          return noting(made, name, entered);
        }
        if (property !== "getByName" || args[0] !== name) {
          return made;
        }
        return new Proxy(made, {
          get: (stub, method): unknown => {
            const own: unknown = Reflect.get(stub, method);
            return typeof own !== "function" || typeof method !== "string"
              ? own
              : (...called: unknown[]): unknown => {
                  entered.push(method);
                  return Reflect.apply(own, stub, called);
                };
          },
        });
      };
    },
  });

/**
 * Runs `during`, and answers each call made meanwhile into conversation
 * `chatId` of workspace `workspaceId`'s own object (a chat's, or a chat
 * app conversation's) through a stub of it, by its method, in order: from
 * its Workspace or its door, and from anything else, its own turn included,
 * never this file's own reads (`unnoted`).
 */
export const callsInto = async (
  workspaceId: string,
  chatId: string,
  during: () => Promise<unknown>
): Promise<string[]> => {
  const entered: string[] = [];
  const ref = {
    workspaceId: workspaceIdSchema.parse(workspaceId),
    chatId: chatIdSchema.parse(chatId),
  };
  const binding = isChannelWorkspace(workspaceId)
    ? "CHANNEL_CONVERSATIONS"
    : "CHAT_SESSIONS";
  const before = { [binding]: env[binding] };
  const restore = await setObjectEnv(conversation(env, ref), {
    [binding]: noting(env[binding], chatKeyOf(ref), entered),
  });
  unnoted = before;
  try {
    await during();
  } finally {
    unnoted = {};
    await restore();
  }
  return entered;
};

/** Whether what a chat's object told its list (`TurnTold`) says a turn runs. */
const toldRunning = (turn: unknown): boolean =>
  typeof turn === "object" &&
  turn !== null &&
  Reflect.get(turn, "running") === true;

/**
 * Asks in `personId`'s chat `chatId` with `ask`, and restarts the chat's
 * own object once its list was told the turn runs and nothing after: what
 * a deploy just then leaves, its list told so with no turn under way. The
 * list is told in the background (chat/session.ts `#tellList`) as the
 * turn goes on, so the turn ends before pi has its question, at its
 * setup's own check of its person (`withMembershipReads`), as D1 out of
 * reach ends it; the list's tell of that end is held, and the restart
 * drops it. Settles `ask`, which the restart breaks.
 */
export const restartedAsTurnBegan = async (
  personId: string,
  chatId: string,
  ask: () => Promise<unknown>
): Promise<void> => {
  const object = chatObjectOf(
    workspace(env, personalWorkspaceId(personId)),
    chatId
  );
  // Read by the test as it waits, never resolved from the object: what
  // the object resolves goes on in the object's I/O, not the test's.
  const told = { running: false, ended: false };
  const restore = await setObjectEnv(object, {
    WORKSPACES: steeredObjects(env.WORKSPACES, {
      chatChanged:
        (own) =>
        async (...args) => {
          if (!told.running) {
            const kept = await own(...args);
            told.running = toldRunning(args[3]);
            return kept;
          }
          // Its end, and all after it, held until the restart drops them.
          told.ended ||= !toldRunning(args[3]);
          return await Promise.withResolvers<never>().promise;
        },
    }),
  });
  let asking: Promise<unknown> = Promise.resolve();
  try {
    await withMembershipReads(
      object,
      async (read) => {
        await Promise.resolve();
        // Connection discovery reads the role before the turn guard does.
        if (read === 2) {
          throw new Error("D1 is out of reach for a moment");
        }
      },
      async () => {
        asking = ask().catch(() => {
          // Refused, or broken by the restart: either way the turn is over.
        });
        await vi.waitFor(
          () => {
            expect(told).toStrictEqual({ running: true, ended: true });
          },
          { timeout: 10_000 }
        );
      }
    );
  } finally {
    await restore();
  }
  await runInDurableObject(object, (_instance, state) => {
    state.abort("Restarted by the test");
  }).catch(() => {
    // Aborting fails the call that aborted: that is the restart.
  });
  await asking;
};

/** What a test's own code run records of its module. */
export const testRunOpening = {
  toolCallId: "call_test",
  sourceHash: "0".repeat(64),
  sourceChars: 0,
};

/**
 * Opens a code run of `personId`'s chat for a test that writes a draft as
 * the chat's code would: the run every draft write is admitted against. In
 * turn `turnId`, a turn of its own by default, so each such write keeps
 * a version of its own.
 */
export const openTestRun = async (
  stub: WorkspaceStub,
  chatId: ChatId,
  personId: string,
  turnId: string = crypto.randomUUID()
): Promise<string> =>
  await chatObjectOf(stub, chatId).openCodeRun(
    personId,
    turnId,
    testRunOpening
  );

/**
 * The building APIs as the code of `chat`'s person reaches them, in a code
 * run of the chat's own, whether or not the chat's turns offer them: the
 * APIs themselves decide what their person may do, whatever the model was
 * offered or calls.
 */
export const buildingApisIn = async (
  chat: Pick<
    Awaited<ReturnType<typeof chatOf>>,
    "id" | "stub" | "chat" | "personId" | "agent"
  >
) => {
  const chatId = chatIdSchema.parse(chat.chat.id);
  const scope: AgentScope = {
    workspaceId: chat.id,
    agentId: chat.agent.agentId,
    chatId,
    personId: chat.personId,
    runId: await openTestRun(chat.stub, chatId, chat.personId),
  };
  return {
    build: new BuildApi(env, scope),
    workflowBuild: new WorkflowBuildApi(env, scope),
    connectorBuild: new ConnectorBuildApi(env, scope),
    scope,
  };
};
