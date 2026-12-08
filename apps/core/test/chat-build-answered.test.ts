import type { ChatPlan, ChatUpdate } from "@grasp-os/shared/chat";
import { chatIdSchema } from "@grasp-os/shared/ids";
import { runDurableObjectAlarm } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { personalWorkspaceId } from "../src/chats-rpc.ts";
import { chatSession } from "../src/durable-objects.ts";
import {
  activeTurnIn,
  model,
  pausedReply,
  personalChatsOf,
  restartObject,
  says,
  testRunOpening,
  toolStep,
} from "./agent-chat.ts";
import { mockIdp } from "./idp.ts";
import type { ProviderReply } from "./model-provider.ts";
import { signedInApi } from "./sign-in.ts";
import { startedChat } from "./started-chats.ts";

// Whether Grasp answered the Build it that made an App or a workflow, as
// the chat's own object keeps it with what the chat worked on
// (chat-work.ts `made`, `answer`) and pushes it to its pages
// (`ChatWork.built`): the one fact a new App's or workflow's page reads
// to say it isn't ready yet. A latch: "unanswered" as Build it makes it,
// "answered" once a turn ends with an answer after it, however the turn
// ended, a restart's resumed turn included; never back; carried as the
// row moves when the agent writes the draft. The model provider is the
// one outside system, faked.

const idp = mockIdp();

type Person = Awaited<ReturnType<typeof signedInApi>>;

const deskPlan = {
  parts: [{ kind: "app", name: "Desk", does: "A list of open questions." }],
  who: "Just me",
} as const satisfies ChatPlan;

/** The model refuses the request: the turn ends failed, cut off. */
const refused = { status: 400, errorType: "invalid_request_error" } as const;

/** The chat as a page that opens it is first sent it. */
const openedAs = async (
  person: Person,
  chatId: string
): Promise<ChatUpdate> => {
  const first = Promise.withResolvers<ChatUpdate>();
  const subscription = await person.api.chats.watch(chatId, null, (update) => {
    first.resolve(update);
  });
  try {
    return await first.promise;
  } finally {
    subscription[Symbol.dispose]();
  }
};

/** What Build it made, and whether Grasp answered it, as the page is sent it. */
const builtOf = async (person: Person, chatId: string) => {
  const { worked } = await openedAs(person, chatId);
  return (worked ?? []).map(({ kind, callId, built }) => ({
    kind,
    callId,
    built,
  }));
};

/** Waits for the agent's turn in `chatId` to end. */
const idle = async (person: Person, chatId: string): Promise<void> => {
  await vi.waitFor(
    async () => {
      const { running } = await person.api.chats.summary(chatId);
      expect(running).toBeFalsy();
    },
    { timeout: 20_000 }
  );
};

/**
 * A builder's chat whose agent proposed the desk's plan, answered from
 * then on by `replies`: Build it pressed, its turn under way.
 */
const builtChat = async (...replies: ProviderReply[]) => {
  const builder = await signedInApi(idp, "builder");
  const chats = await personalChatsOf(
    builder.userId,
    toolStep("proposePlan", deskPlan),
    ...replies
  );
  const chat = await startedChat(builder, "Something new");
  await builder.api.chats.send(chat.id, {
    text: "A desk for open questions.",
    model,
  });
  await idle(builder, chat.id);
  const { messages } = await openedAs(builder, chat.id);
  const planned = messages.findLast(
    (message) => message.role === "assistant" && message.planned !== undefined
  );
  if (planned?.role !== "assistant" || planned.planned === undefined) {
    throw new Error("The agent proposed no plan.");
  }
  const plan = planned.planned.callId;
  const made = await builder.api.chats.build(chat.id, {
    plan,
    text: "Build it",
    model,
  });
  const object = () =>
    chatSession(env, {
      workspaceId: personalWorkspaceId(builder.userId),
      chatId: chatIdSchema.parse(chat.id),
    });
  return { builder, chat, plan, made, object, provider: chats.provider };
};

/** Until the provider was sent `count` requests. */
const requested = async (
  provider: { requests: readonly unknown[] },
  count: number
): Promise<void> => {
  await vi.waitFor(
    () => {
      expect(provider.requests.length).toBeGreaterThanOrEqual(count);
    },
    { timeout: 15_000 }
  );
};

describe("whether Grasp answered a Build it", { timeout: 120_000 }, () => {
  it("is unanswered while the Build it's turn runs, answered once it ends with an answer, and stays so after a turn that fails", async () => {
    const building = pausedReply(says("It's ready to try."), 3);
    const built = await builtChat(building.reply, refused);
    // The plan's turn and the build's, under way.
    await requested(built.provider, 2);
    const during = await builtOf(built.builder, built.chat.id);
    building.release();
    await idle(built.builder, built.chat.id);
    const answered = await builtOf(built.builder, built.chat.id);
    // A later question whose turn fails: what was answered stays answered.
    await built.builder.api.chats.send(built.chat.id, {
      text: "And a due date?",
      model,
    });
    await idle(built.builder, built.chat.id);

    expect({
      during,
      answered,
      after: await builtOf(built.builder, built.chat.id),
    }).toStrictEqual({
      during: [{ kind: "app", callId: built.plan, built: "unanswered" }],
      answered: [{ kind: "app", callId: built.plan, built: "answered" }],
      after: [{ kind: "app", callId: built.plan, built: "answered" }],
    });
  });

  it("stays unanswered when the Build it's turn stopped before Grasp answered, the turn cut off", async () => {
    const built = await builtChat(refused);
    await idle(built.builder, built.chat.id);
    const opened = await openedAs(built.builder, built.chat.id);

    expect({
      built: (opened.worked ?? []).map(({ built: answer }) => answer),
      cutOff: opened.cutOff,
    }).toStrictEqual({ built: ["unanswered"], cutOff: true });
  });

  it("is answered once the Build it's turn a restart cut off goes on and answers", async () => {
    const cut = pausedReply(says("Never finished."), 1);
    const built = await builtChat(
      cut.reply,
      says("It's ready to try, after all.")
    );
    try {
      await requested(built.provider, 2);
      // The chat's object restarts mid-answer: its alarm takes the turn up.
      await restartObject(built.object());
      const restarted = await builtOf(built.builder, built.chat.id);
      await runDurableObjectAlarm(built.object());
      await idle(built.builder, built.chat.id);

      expect({
        restarted,
        resumed: await builtOf(built.builder, built.chat.id),
      }).toStrictEqual({
        restarted: [{ kind: "app", callId: built.plan, built: "unanswered" }],
        resumed: [{ kind: "app", callId: built.plan, built: "answered" }],
      });
    } finally {
      cut.release();
    }
  });

  it("keeps the Build it unanswered through the agent's write of the draft, and answered after, the write's step listed", async () => {
    const building = pausedReply(says("It's ready to try."), 3);
    const built = await builtChat(building.reply);
    await requested(built.provider, 2);
    // The agent writes the App's draft in the build's turn: its row moves.
    const turnId = (await activeTurnIn(built.object())) ?? "";
    const app = { kind: "app" as const, id: built.made.app?.id ?? "" };
    const run = await built.object().openCodeRun(built.builder.userId, turnId, {
      ...testRunOpening,
      toolCallId: "call-write",
    });
    await built.object().codeRunOf(built.builder.userId, run, app);
    await built.object().draftWritten(built.builder.userId, run, app);
    const written = await builtOf(built.builder, built.chat.id);
    building.release();
    await idle(built.builder, built.chat.id);

    expect({
      written,
      answered: await builtOf(built.builder, built.chat.id),
    }).toStrictEqual({
      written: [{ kind: "app", callId: "call-write", built: "unanswered" }],
      answered: [{ kind: "app", callId: "call-write", built: "answered" }],
    });
  });
});
