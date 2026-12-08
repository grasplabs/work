import type {
  ChatMessage,
  ChatPlan,
  ChatUpdate,
  ChatWork,
} from "@grasp-os/shared/chat";
import type { PendingAction } from "@grasp-os/shared/connect";
import { chatIdSchema } from "@grasp-os/shared/ids";
import { runDurableObjectAlarm } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { chatAgentId } from "../src/agent-scope.ts";
import { personalWorkspaceId } from "../src/chats-rpc.ts";
import { chatSession } from "../src/durable-objects.ts";
import {
  activeTurnIn,
  codeStep,
  model,
  pausedReply,
  personalChatsOf,
  restartObject,
  says,
  testRunOpening,
  toolStep,
  waitingOne,
} from "./agent-chat.ts";
import { requestGranted } from "./apps.ts";
import { stepIn } from "./chat-follow.ts";
import { mockIdp } from "./idp.ts";
import { mailConnection } from "./mail-connection.ts";
import type { ProviderReply } from "./model-provider.ts";
import type { Answer } from "./provider-streams.ts";
import { signedInApi } from "./sign-in.ts";
import { startedChat } from "./started-chats.ts";

// Whether Grasp answered the Build it that made an App or a workflow, as
// the chat's own object keeps it with what the chat worked on
// (chat-work.ts `made`, `ended`) and pushes it to its pages
// (`ChatWork.built`): the one fact a new App's or workflow's page reads
// to say it isn't ready yet. A latch: "unanswered" as Build it makes it,
// "answered" as a turn ends with Grasp's answer, a restart's resumed turn
// included; never by a step Grasp called, nor while its run waits on its
// person; never back; carried as the row moves when the agent writes the
// draft. A page that watches across the turn's end never reads it over
// before it reads how it ended. The model provider and the mail app are
// the outside systems, faked.

const idp = mockIdp();

type Person = Awaited<ReturnType<typeof signedInApi>>;

const deskPlan = {
  parts: [{ kind: "app", name: "Desk", does: "A list of open questions." }],
  who: "Just me",
} as const satisfies ChatPlan;

/** The model refuses the request: the turn ends failed, cut off. */
const refused = { status: 400, errorType: "invalid_request_error" } as const;

/** The model says a few words and runs a code step: no answer yet. */
const looksFirst = (): Answer => ({
  ...codeStep("return 1;"),
  text: "Looking.",
});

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

/** What a page reads of the chat after one update. */
interface Seen {
  running: boolean;
  /** Its run waits on the person's decision on a change. */
  waits: boolean;
  cutOff: boolean;
  stopped: boolean;
  built: ChatWork["built"];
}

/**
 * Every update a page watching `chatId` from now on is sent, as it reads
 * the chat after each, until the test ends.
 */
const watching = async (person: Person, chatId: string): Promise<Seen[]> => {
  const seen: Seen[] = [];
  let built: ChatWork["built"];
  let waits = false;
  const subscription = await person.api.chats.watch(chatId, null, (update) => {
    if (update.worked !== undefined) {
      built = update.worked.find((work) => work.built !== undefined)?.built;
    }
    if (update.waits !== undefined) {
      waits =
        stepIn(update.waits)?.calls.some(({ state }) => state === "waiting") ===
        true;
    }
    seen.push({
      running: update.running,
      waits,
      cutOff: update.cutOff,
      stopped: update.stopped !== null,
      built,
    });
  });
  onTestFinished(() => {
    subscription[Symbol.dispose]();
  });
  return seen;
};

/** Until the page watching (`seen`) reads the turn over. */
const over = async (seen: readonly Seen[]): Promise<void> => {
  await vi.waitFor(
    () => {
      const last = seen.at(-1);
      expect(last?.running === false && !last.waits).toBeTruthy();
    },
    { timeout: 20_000 }
  );
};

/**
 * Each way a page watching read the turn over (`over`), from the Build
 * it's turn under way: whether Grasp answered, and whether it says the
 * turn stopped short (stopped or cut off). Each once.
 */
const endsSeen = (
  seen: readonly Seen[]
): { built: ChatWork["built"]; short: boolean }[] => {
  const start = seen.findIndex(
    ({ running, built }) => running && built !== undefined
  );
  const ends = new Map<string, { built: ChatWork["built"]; short: boolean }>();
  for (const { running, waits, built, cutOff, stopped } of seen.slice(start)) {
    if (!running && !waits) {
      const short = cutOff || stopped;
      ends.set(`${built ?? "none"}:${String(short)}`, { built, short });
    }
  }
  return [...ends.values()];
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
const builtChat = async (
  replies: readonly ProviderReply[],
  builder?: Person
) => {
  const person = builder ?? (await signedInApi(idp, "builder"));
  const chats = await personalChatsOf(
    person.userId,
    toolStep("proposePlan", deskPlan),
    ...replies
  );
  const chat = await startedChat(person, "Something new");
  await person.api.chats.send(chat.id, {
    text: "A desk for open questions.",
    model,
  });
  await idle(person, chat.id);
  const { messages } = await openedAs(person, chat.id);
  const planned = messages.findLast(
    (message) => message.role === "assistant" && message.planned !== undefined
  );
  if (planned?.role !== "assistant" || planned.planned === undefined) {
    throw new Error("The agent proposed no plan.");
  }
  const plan = planned.planned.callId;
  const made = await person.api.chats.build(chat.id, {
    plan,
    text: "Build it",
    model,
  });
  const object = () =>
    chatSession(env, {
      workspaceId: personalWorkspaceId(person.userId),
      chatId: chatIdSchema.parse(chat.id),
    });
  return {
    builder: person,
    chat,
    plan,
    made,
    object,
    provider: chats.provider,
  };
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

/** Whether `message` is a step of the recall a question's entry shows. */
const ofRecall = (message: ChatMessage): boolean =>
  message.role === "assistant" &&
  message.tools.length > 0 &&
  message.tools.every(({ callId }) => callId.startsWith("recall_"));

describe("whether Grasp answered a Build it", { timeout: 120_000 }, () => {
  it("is answered in the update that reads the Build it's turn over, to a page watching across its end, and to one that opens after", async () => {
    const building = pausedReply(says("It's ready to try."), 3);
    const built = await builtChat([building.reply, refused]);
    // The plan's turn and the build's, under way.
    await requested(built.provider, 2);
    const seen = await watching(built.builder, built.chat.id);
    const during = await builtOf(built.builder, built.chat.id);
    building.release();
    await over(seen);
    const ends = endsSeen(seen);
    // No page open as it ended, then one opens.
    const reopened = await builtOf(built.builder, built.chat.id);
    // A later question whose turn fails: what was answered stays answered.
    await built.builder.api.chats.send(built.chat.id, {
      text: "And a due date?",
      model,
    });
    await idle(built.builder, built.chat.id);

    expect({
      during,
      ends,
      reopened,
      after: await builtOf(built.builder, built.chat.id),
    }).toStrictEqual({
      during: [{ kind: "app", callId: built.plan, built: "unanswered" }],
      ends: [{ built: "answered", short: false }],
      reopened: [{ kind: "app", callId: built.plan, built: "answered" }],
      after: [{ kind: "app", callId: built.plan, built: "answered" }],
    });
  });

  it("stays unanswered when Grasp ran a step and then failed, read over only with how it ended, its question's recall step no answer either", async () => {
    const first = pausedReply(looksFirst(), 3);
    const built = await builtChat([first.reply, refused]);
    await requested(built.provider, 2);
    const seen = await watching(built.builder, built.chat.id);
    first.release();
    await over(seen);
    const { messages } = await openedAs(built.builder, built.chat.id);
    const asked = messages.findLastIndex(
      (message) => message.role === "user" && message.text === "Build it"
    );

    expect({
      recalled: messages.slice(asked).some(ofRecall),
      stepped: messages
        .slice(asked)
        .some((message) => message.role === "assistant" && !ofRecall(message)),
      ends: endsSeen(seen),
    }).toStrictEqual({
      recalled: true,
      stepped: true,
      ends: [{ built: "unanswered", short: true }],
    });
  });

  it("stays unanswered when its person stops Grasp after it ran a step", async () => {
    const answering = pausedReply(says("Done, try it."), 2);
    const built = await builtChat([looksFirst(), answering.reply]);
    try {
      // The step ran, and Grasp answers.
      await requested(built.provider, 3);
      const seen = await watching(built.builder, built.chat.id);
      await built.builder.api.chats.cancel(built.chat.id);
      await over(seen);

      expect({
        ends: endsSeen(seen).map(({ built: answer }) => answer),
        opened: await builtOf(built.builder, built.chat.id),
      }).toStrictEqual({
        ends: ["unanswered"],
        opened: [{ kind: "app", callId: built.plan, built: "unanswered" }],
      });
    } finally {
      answering.release();
    }
  });

  it("stays unanswered while Grasp's run waits on its person's decision on a change, and is answered once they approved and it answered", async () => {
    const builder = await signedInApi(idp, "builder");
    const mail = await mailConnection([], ["mail.send"], {
      audience: "everyone",
    });
    await requestGranted(idp, builder, {
      subject: { type: "agent", agentId: chatAgentId },
      object: { type: "connection", connectionId: mail.id },
      actions: ["mail.send"],
      binding: "MAIL",
    });
    const built = await builtChat(
      [
        codeStep(
          `return (await tools.connectionsCall({ connection: "MAIL", action: "mail.send", input: { to: "ben@acme.test", subject: "Desk" } })).pending?.id ?? null;`
        ),
        says("Sent, and the desk is ready."),
      ],
      builder
    );
    await requested(built.provider, 2);
    const seen = await watching(built.builder, built.chat.id);
    const held: PendingAction = await waitingOne(built.builder, built.chat.id);
    const parked = await vi.waitFor(
      () => {
        const waiting = seen.findLast(({ waits }) => waits);
        expect(waiting).toBeDefined();
        return waiting;
      },
      { timeout: 15_000 }
    );
    await built.builder.api.chats.decide(built.chat.id, [
      { id: held.id, decision: "approve", inputHash: held.inputHash },
    ]);
    await over(seen);

    expect({
      parked: parked && { running: parked.running, built: parked.built },
      ends: endsSeen(seen),
    }).toStrictEqual({
      parked: { running: false, built: "unanswered" },
      ends: [{ built: "answered", short: false }],
    });
  });

  it("is answered once the Build it's turn a restart cut off goes on and answers", async () => {
    const cut = pausedReply(says("Never finished."), 1);
    const built = await builtChat([
      cut.reply,
      says("It's ready to try, after all."),
    ]);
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
    const built = await builtChat([building.reply]);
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
