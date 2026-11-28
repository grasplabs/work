import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import type { Message } from "@earendil-works/pi-ai";
import type {
  ToolExecutionApi,
  ToolRegistration,
} from "@earendil-works/pi-durable";
import type { Schema, Static } from "@earendil-works/pi-schema";
import type { ChatHeldStep } from "@grasp-os/shared/chat";
import type { PendingAction } from "@grasp-os/shared/connect";
import { chatIdSchema } from "@grasp-os/shared/ids";
import type { ChatId, WorkspaceId } from "@grasp-os/shared/ids";
import { runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { expect, vi } from "vite-plus/test";
import { z } from "zod";

import type { AgentScope } from "../src/agent-scope.ts";
import { personalWorkspaceId } from "../src/chats-rpc.ts";
import { workspace } from "../src/durable-objects.ts";
import { fakeProvider, testModel } from "./model-provider.ts";
import type { Answer, FakeProvider, ProviderReply } from "./model-provider.ts";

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

/** The model calls `executeCode` with `code`, `times` times at once. */
export const codeStep = (code: string, times = 1): Answer => ({
  text: "",
  toolCalls: Array.from({ length: times }, () => ({
    id: `call_${crypto.randomUUID()}`,
    name: "executeCode",
    arguments: { code },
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

/** The model reads the full declaration of the APIs `names` (`readApi`). */
export const readApiStep = (...names: string[]): Answer => ({
  text: "",
  toolCalls: [
    {
      id: `call_${crypto.randomUUID()}`,
      name: "readApi",
      arguments: { names },
    },
  ],
  inputTokens: 200,
  outputTokens: 10,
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
  const reply: Answer = { ...answer, pause: { at, until: release.promise } };
  return {
    reply,
    release: () => {
      release.resolve(true);
    },
  };
};

export type WorkspaceStub = ReturnType<typeof workspace>;

/**
 * A new chat of `personId`'s in their own workspace (`id`), answered by
 * `replies`, with an agent of its own, the subject its permissions are
 * granted to.
 */
export const chatOf = async (personId: string, ...replies: ProviderReply[]) => {
  const id = personalWorkspaceId(personId);
  const stub = workspace(env, id);
  const agent = { type: "agent" as const, agentId: crypto.randomUUID() };
  const chat = await stub.createChat("Questions", personId, agent.agentId);
  const provider = await fakeProvider(...replies);
  const ask = async (text: string) => await stub.ask(chat.id, { text, model });
  return { id, stub, chat, personId, provider, ask, agent };
};

/**
 * `personId`'s own Workspace object, the one their session's chats are in
 * (`personalWorkspaceId`), answered by `replies` in all its chats, with an
 * agent of its own: `newChat` makes each chat.
 */
export const personalChatsOf = async (
  personId: string,
  ...replies: ProviderReply[]
) => {
  const id = personalWorkspaceId(personId);
  const stub = workspace(env, id);
  const provider = await fakeProvider(...replies);
  const agent = { type: "agent" as const, agentId: crypto.randomUUID() };
  const newChat = async () => {
    const chat = await stub.createChat("Questions", personId, agent.agentId);
    const ask = async (text: string) =>
      await stub.ask(chat.id, { text, model });
    return { chat, ask };
  };
  return { id, stub, provider, agent, newChat };
};

/** What reads and decides a chat's held calls: its person's session. */
interface HeldDecider {
  api: {
    chats: {
      heldStep: (chatId: string) => Promise<ChatHeldStep | null>;
      decide: (
        chatId: string,
        step: string,
        decisions: { id: string; decision: "decline" }[]
      ) => Promise<unknown>;
    };
    pendingActions: { list: () => Promise<PendingAction[]> };
  };
}

/**
 * The code step of chat `chatId` once it waits on `count` held calls, as
 * its person reads it (`ChatsApi.heldStep`), with those calls' held
 * actions, in the step's order.
 */
export const waitingStep = async (
  person: HeldDecider,
  chatId: string,
  count = 1
): Promise<{ step: ChatHeldStep; held: PendingAction[] }> => {
  const step = await vi.waitFor(
    async () => {
      const found = await person.api.chats.heldStep(chatId);
      expect(found?.calls.length).toBe(count);
      return found ?? { step: "", calls: [] };
    },
    { timeout: 20_000, interval: 50 }
  );
  const listed = await person.api.pendingActions.list();
  return {
    step,
    held: step.calls.flatMap(
      ({ id }) => listed.find((action) => action.id === id) ?? []
    ),
  };
};

/** A chat as the tests ask in it (`chatOf`). */
interface AskedChat {
  /** Its Workspace's ID. */
  id: WorkspaceId;
  stub: WorkspaceStub;
  chat: { id: string };
}

/**
 * The last words of chat `chat`'s agent once its Workspace no longer shows
 * its turn running (`running:<chat>`, workspace.ts `turnRunning`): what a
 * turn that went on after its step waited ended in, with nobody's call
 * waiting on it.
 */
export const turnEnded = async (chat: AskedChat): Promise<string> => {
  // A stub of its own each time: one to an object that restarted stays
  // broken.
  await vi.waitFor(
    async () => {
      const running = await runInDurableObject(
        workspace(env, chat.id),
        (_instance, state) => state.storage.kv.get(`running:${chat.chat.id}`)
      );
      expect(running).toBeUndefined();
    },
    { timeout: 20_000, interval: 50 }
  );
  const messages = await runInDurableObject(
    workspace(env, chat.id),
    (instance) => instance.messages(chat.chat.id)
  );
  const last = messages.findLast(({ role }) => role === "assistant");
  return last?.role === "assistant"
    ? last.content
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("")
    : "";
};

/**
 * Asks `text` in `chat` (`chatOf`) and, should its code step wait on the
 * calls it held, declines them all as its person and waits for the turn
 * to go on to its end: what a test of what a step returned needs, as its
 * result exists only then. How the ask answered.
 */
export const askSettled = async (
  chat: AskedChat & {
    personId: string;
    ask: (text: string) => Promise<{ outcome: string }>;
  },
  text: string
): Promise<{ outcome: string }> => {
  const asked = await chat.ask(text);
  if (asked.outcome !== "waiting") {
    return asked;
  }
  const stub = workspace(env, chat.id);
  const step = await vi.waitFor(
    async () => {
      const found = await stub.heldStep(chat.chat.id, chat.personId);
      expect(found).not.toBeNull();
      return found ?? { step: "", calls: [] };
    },
    { timeout: 20_000, interval: 50 }
  );
  await stub.decideHeld(
    chat.chat.id,
    chat.personId,
    step.step,
    step.calls.map(({ id }) => ({ id, decision: "decline" }))
  );
  await turnEnded(chat);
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
  chat: AskedChat,
  asking: Promise<{ outcome: string }>,
  decide: (waiting: {
    step: ChatHeldStep;
    held: PendingAction[];
  }) => Promise<unknown>,
  count = 1
): Promise<string> => {
  const asked = await asking;
  expect(asked.outcome).toBe("waiting");
  await decide(await waitingStep(person, chat.chat.id, count));
  return await turnEnded(chat);
};

/**
 * Asks `text` in `chat`, whose turn's code step holds `count` calls for
 * `person`, and declines them all once it waits on them: what a test of
 * the hold alone needs, so the turn ends with nothing sent.
 */
export const askDeclining = async (
  person: HeldDecider,
  chat: AskedChat & { ask: (text: string) => Promise<{ outcome: string }> },
  text: string,
  count = 1
): Promise<void> => {
  await askHolding(
    person,
    chat,
    chat.ask(text),
    async ({ step, held }) =>
      await person.api.chats.decide(
        chat.chat.id,
        step.step,
        held.map(({ id }) => ({ id, decision: "decline" as const }))
      ),
    count
  );
};

/** The chat's transcript, as the object keeps it. */
export const transcript = async (
  stub: WorkspaceStub,
  chatId: string
): Promise<Message[]> =>
  await runInDurableObject(stub, (instance) => instance.messages(chatId));

/**
 * The agent's words each of `personId`'s chats in their own Workspace
 * keeps, chat by chat, oldest first.
 */
export const keptAnswersOf = async (personId: string): Promise<string[][]> => {
  const stub = workspace(env, personalWorkspaceId(personId));
  const chatIds = await runInDurableObject(stub, (_instance, state) =>
    state.storage.sql
      .exec<{ id: string }>(
        "SELECT id FROM chats WHERE person_id = ? ORDER BY created_at",
        personId
      )
      .toArray()
      .map(({ id }) => id)
  );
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

/** How the notice of a turn's check begins (agent-builds.ts, `turnCheck`). */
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
 * (agent-builds.ts, `turnCheck`): the drafts that failed, one entry for
 * each check that found something, as the last request to the model
 * carried them. A notice is the turn's own, never one of the chat's
 * messages, so the request is where it shows.
 */
export const turnChecks = (provider: FakeProvider): unknown[] =>
  stringsIn(provider.requests.at(-1)?.body)
    .filter((text) => text.startsWith(turnCheckStart))
    .map((text): unknown => JSON.parse(text.slice(text.indexOf("\n") + 1)));

/** What the code steps of the chat returned, or threw, as the model read it. */
export const codeResults = async (stub: WorkspaceStub, chatId: string) => {
  const messages = await transcript(stub, chatId);
  return messages.flatMap((message) =>
    message.role === "toolResult" && message.toolName === "executeCode"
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

/** A result as the model reads it, by field (code-mode.ts `describeRun`). */
const resultSchema = z.strictObject({
  readFrom: z.array(z.string()).optional(),
  logs: z.array(z.string()).optional(),
  returned: z.unknown().optional(),
  status: z.string().optional(),
  error: z.string().optional(),
  held: z.array(z.unknown()).optional(),
  cut: z.literal(true).optional(),
});

/** What the model read of a code step or a tool call, by field. */
export const readResult = (text: string | undefined) =>
  resultSchema.parse(JSON.parse(text ?? "{}"));

/** What a code step or a tool call returned, as the model read it. */
export const returnedOf = (text: string | undefined): unknown =>
  readResult(text).returned;

/**
 * The text the model reads of a code step or a tool call that ended as
 * `status` with `error`, after logging `logs`, and read nothing from
 * outside.
 */
export const failedText = (
  status: string,
  error: string,
  logs: readonly string[] = []
): string =>
  JSON.stringify({ ...(logs.length === 0 ? {} : { logs }), status, error });

/**
 * A result's text as the model read it, without what it says it was read
 * from (`readFrom`): for tests of what a run returned, not of its sources.
 */
export const withoutReadFrom = (text: string): string => {
  const { readFrom: _readFrom, ...rest } = readResult(text);
  return JSON.stringify(rest);
};

/**
 * As `withoutReadFrom`, for a step whose held calls `askSettled` declined:
 * without their answers either, once each says so.
 */
export const settledResult = (text: string): string => {
  const { readFrom: _readFrom, held = [], ...rest } = readResult(text);
  const declined: unknown = expect.objectContaining({
    notRun: "the person declined it",
  });
  expect(held).toStrictEqual(held.map(() => declined));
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
 * runs as a step of its own (turn-recall.ts names its calls `recall_…`).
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
 * `executeCode` runs, never the recall before a question every turn runs.
 */
export const codeStatuses = async (stub: WorkspaceStub, chatId: string) => {
  const messages = await transcript(stub, chatId);
  return messages.flatMap((message) => {
    if (message.role !== "toolResult" || message.toolName !== "executeCode") {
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
    const objectEnv: unknown = Reflect.get(instance, "env");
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
      const objectEnv: unknown = Reflect.get(instance, "env");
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

/** What a test's own code run records of its module. */
export const testRunOpening = {
  toolCallId: "call_test",
  sourceHash: "0".repeat(64),
  sourceChars: 0,
};

/**
 * Opens a code run of the chat for a test that writes a draft as the
 * chat's code would: the run every draft write is admitted against. In
 * turn `turnId`, a turn of its own by default, so each such write keeps
 * a version of its own.
 */
export const openTestRun = async (
  stub: WorkspaceStub,
  chatId: ChatId,
  turnId: string = crypto.randomUUID()
): Promise<string> => await stub.openCodeRun(chatId, turnId, testRunOpening);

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
    runId: await openTestRun(chat.stub, chatId),
  };
  return {
    build: exports.BuildApi({ props: scope }),
    workflowBuild: exports.WorkflowBuildApi({ props: scope }),
  };
};
