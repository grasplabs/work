import { isRetryableAssistantError } from "@earendil-works/pi-ai";
import { agentErrors } from "@grasp-os/shared/agent";
import { graspAi } from "@grasp-os/shared/ai-providers";
import { chatIdSchema } from "@grasp-os/shared/ids";
import type { WorkspaceId } from "@grasp-os/shared/ids";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { AgentConversation } from "../src/chat/assistant/conversation.ts";
import { chatAgentId } from "../src/chat/assistant/scope.ts";
import { analysisPurpose } from "../src/chat/assistant/turn-recall.ts";
import { ChatHarness } from "../src/chat/harness.ts";
import { personalWorkspaceId } from "../src/chat/rpc.ts";
import { questionDataOf } from "../src/chat/shown.ts";
import { personOf } from "../src/connections/person.ts";
import {
  callObject,
  chatSession,
  workspace,
} from "../src/platform/durable-objects.ts";
import { adminCommands } from "./admin-command.ts";
import {
  activeTurnIn,
  askIn,
  chatObjectOf,
  chatOf,
  codeStep,
  conversationIn,
  decidedHeld,
  decidedNotes,
  decidedTurnEnded,
  model,
  pausedReply,
  personalChatsOf,
  restartObject,
  says,
  setObjectEnv,
  transcript,
  waitingStep,
} from "./agent-chat.ts";
import { requestGranted } from "./apps.ts";
import { allEvents } from "./audit-events.ts";
import { followedChat } from "./chat-follow.ts";
import {
  platformAnthropicKey,
  platformOpenAiKey,
} from "./connect-providers.ts";
import { chatIn } from "./contexts.ts";
import settledOnPi14 from "./fixtures/pi-1.4/settled.json" with { type: "json" };
import { inboxHeld } from "./held-in-connect.ts";
import { mockIdp } from "./idp.ts";
import { objectIn } from "./loaded-object.ts";
import { appConnection } from "./mail-connection.ts";
import {
  answeringProvider,
  fakeProvider,
  fakeProviderFor,
  setAiSource,
} from "./model-provider.ts";
import { turnRecordsOf } from "./model-usage.ts";
import { outcome as codeOf, signedInApi, signedInWithRole } from "./sign-in.ts";
import { startedThrough } from "./started-chats.ts";
import { connectDb } from "./test-env.ts";

// A chat's own object (chat/session.ts), through its Workspace: pi-durable
// keeps the chat's transcript there, on the object's SQLite in tables of
// its own, compacts it through the model gateway as the chat's, and goes
// with the chat, or with its person.

const idp = mockIdp();

/** The tables `chatId`'s object holds, by name. */
const tablesOf = async (id: WorkspaceId, chatId: string): Promise<string[]> =>
  await runInDurableObject(
    chatSession(env, { workspaceId: id, chatId: chatIdSchema.parse(chatId) }),
    (_instance, state) =>
      state.storage.sql
        .exec<{ name: string }>(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_%' ESCAPE '\\' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'"
        )
        .toArray()
        .map(({ name }) => name)
  );

/** What a held call that ran answered, whatever it was. */
const anAnswer: unknown = expect.anything();

/** A model of a 32,768-token window, as pi's catalog has it. */
const smallModel = "mistral/voxtral-small-latest";

/**
 * Tells the agent of `chatId` how a connection it asked for was decided,
 * again and again, until `until` settles: decisions landing at every
 * point of what `until` does. Each told or refused.
 */
const decidingWhile = async (
  stub: ReturnType<typeof workspace>,
  chatId: string,
  personId: string,
  until: Promise<unknown>
): Promise<void> => {
  const state = { done: false };
  const ended = until.finally(() => {
    state.done = true;
  });
  const decided: Promise<unknown>[] = [];
  while (!state.done) {
    decided.push(
      stub
        .connectionDecided(chatId, personId, {
          id: crypto.randomUUID(),
          binding: "MAIL",
          decision: "denied",
        })
        .catch(() => "refused")
    );
    // oxlint-disable-next-line no-await-in-loop -- one a millisecond
    await scheduler.wait(1);
  }
  await Promise.all([ended, ...decided]);
};

/** How a turn ended, or the message of the error it was refused with. */
const outcomeOf = async (turn: Promise<{ outcome: string }>): Promise<string> =>
  await turn
    .then(({ outcome }) => outcome)
    .catch(
      (error: unknown) => z.object({ message: z.string() }).parse(error).message
    );

/**
 * `chat`'s own object, and turn `turnId`'s request as its Workspace hands
 * it over (`ChatSession.run`).
 */
const sessionOf = (
  { id, chat }: Awaited<ReturnType<typeof chatOf>>,
  personId: string
) => ({
  session: () =>
    chatSession(env, { workspaceId: id, chatId: chatIdSchema.parse(chat.id) }),
  request: (turnId: string, text: string, asked = model) => ({
    turnId,
    sentAt: Date.now(),
    scope: {
      workspaceId: id,
      agentId: chatAgentId,
      chatId: chat.id,
      personId,
      via: "web",
    },
    modelKey: { credential: "organization" as const },
    question: { text, model: asked, files: [] },
    shared: false,
    personal: true,
    context: { skills: [] },
  }),
});

/** The chat's messages as its own object keeps them: each role, and how it stopped. */
const keptOf = async (
  stub: ReturnType<typeof workspace>,
  chatId: string
): Promise<string[]> => {
  const kept = await transcript(stub, chatId);
  return kept.map((message) =>
    message.role === "assistant"
      ? `${message.role}:${message.stopReason}`
      : message.role
  );
};

/** How many attempts `callObject` makes when the first throws `error`. */
const attemptsAfter = async (error: Error): Promise<number> => {
  let attempts = 0;
  try {
    // oxlint-disable-next-line require-await -- a call that answers at once
    await callObject(async () => {
      attempts += 1;
      if (attempts === 1) {
        throw error;
      }
    });
  } catch {
    // Not retried: the attempts say so.
  }
  return attempts;
};

/** An error as workerd marks it. */
const platformError = (message: string, marks: Record<string, boolean>) =>
  Object.assign(new Error(message), marks);

describe("a chat's ChatSession", () => {
  it("keeps its own tables beside pi's, and none once erased", async () => {
    const userId = `own-tables-${crypto.randomUUID()}`;
    const { id, chat } = await chatOf(userId);
    const chatId = chat.id;
    const object = chatSession(env, {
      workspaceId: id,
      chatId: chatIdSchema.parse(chatId),
    });
    // Made as the object first serves its chat.
    await object.holdsChat();
    const before = await tablesOf(id, chatId);
    // A `keepBuilt` whose work finishes just as the chat is erased leaves
    // no `stopped` entry in the erased key-value store.
    const gate = { reached: false, released: false };
    // oxlint-disable-next-line typescript/unbound-method -- called with its object below
    const keeping = ChatHarness.prototype.keepBuilt;
    const keepBuilt = vi
      .spyOn(ChatHarness.prototype, "keepBuilt")
      .mockImplementation(async function keepBuilt(this: ChatHarness, ...args) {
        await keeping.apply(this, args);
        gate.reached = true;
        while (!gate.released) {
          // oxlint-disable-next-line no-await-in-loop -- until erased
          await scheduler.wait(10);
        }
      });
    try {
      const building = object.keepBuilt(userId, {
        text: "Build it",
        built: { plan: "call_1" },
        stopped: { code: "agent.turn_lost", message: "Stopped." },
      });
      await vi.waitFor(
        () => {
          expect(gate.reached).toBeTruthy();
        },
        { timeout: 10_000 }
      );
      await object.erase();
      gate.released = true;
      await building;
    } finally {
      keepBuilt.mockRestore();
    }
    const keysAfter = await runInDurableObject(object, (_instance, state) =>
      [...state.storage.kv.list()].map(([key]) => key)
    );
    expect({
      before: before.length > 0,
      after: await tablesOf(id, chatId),
      keysAfter,
    }).toStrictEqual({ before: true, after: [], keysAfter: ["erased"] });
  });

  it("takes one question at a time: another turn's is refused before it is taken, and the same turn's joins it", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const asking = await chatOf(userId);
    const first = pausedReply(says("First."), 1);
    const provider = await fakeProviderFor(
      [model, smallModel],
      first.reply,
      says("First.")
    );
    const { session, request } = sessionOf(asking, userId);
    const asked = outcomeOf(session().run(request("turn-a", "First?")));
    // Another turn, on another model, as the first is taken.
    const refused = await outcomeOf(
      session().run(request("turn-b", "Second?", smallModel))
    );
    await vi.waitFor(
      () => {
        expect(provider.requests).toHaveLength(1);
      },
      { timeout: 10_000 }
    );
    // The first turn asked again, as its Workspace does when a call breaks.
    const joined = outcomeOf(session().run(request("turn-a", "First?")));
    // A restart mid-answer: the turn is set up again as it was asked.
    await runInDurableObject(session(), (_instance, state) => {
      state.abort("Restarted by the test");
    }).catch(() => {
      // Aborting fails the call that aborted: that is the restart.
    });
    first.release();
    const again = await session().run(request("turn-a", "First?"));
    expect({
      refused,
      // Both calls of the first turn were the same turn's, cut short alike.
      cutShort: (await asked) === (await joined),
      again: again.answer,
      sentTo: provider.requests.map(
        ({ body }) => z.object({ model: z.string() }).parse(body).model
      ),
    }).toStrictEqual({
      refused: agentErrors.create("agent.busy").message,
      cutShort: true,
      again: "First.",
      sentTo: Array.from({ length: 2 }, () => "claude-sonnet-4-5"),
    });
  });

  it("refuses a question its turn fails on after it started but before pi has it, and its chat is not left running", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const { stub, chat, provider } = await chatOf(userId, says("Never asked."));
    // Its person removed as pi sets the turn up, past the checks before
    // it: pi has kept the turn, not yet its question.
    // oxlint-disable-next-line typescript/unbound-method -- called with its object below
    const running = AgentConversation.prototype.run;
    const run = vi
      .spyOn(AgentConversation.prototype, "run")
      .mockImplementation(async function run(this: AgentConversation, ...args) {
        await env.DB.prepare("DELETE FROM members WHERE user_id = ?")
          .bind(userId)
          .run();
        return await running.apply(this, args);
      });
    let refused: unknown;
    try {
      refused = await codeOf(
        stub.send(chat.id, userId, { text: "Hello?", model })
      );
    } finally {
      run.mockRestore();
    }

    const { running: listed } = await stub.chatSummary(chat.id, userId);
    expect({ refused, listed, asked: provider.requests.length }).toStrictEqual({
      refused: "permission.person_inactive",
      listed: false,
      asked: 0,
    });
  });

  it("takes the next question when both objects restarted before the chat's own object took the last", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const { id, stub, chat } = await chatOf(userId, says("Hi."));
    const session = () =>
      chatSession(env, {
        workspaceId: id,
        chatId: chatIdSchema.parse(chat.id),
      });
    // The chat's object takes nothing until the test says, then restarts.
    // Waited on by flags: workerd won't let one request wait on another's
    // promise.
    const hold = { reached: false, restart: false };
    const held = runInDurableObject(session(), async (_instance, state) => {
      await state.blockConcurrencyWhile(async () => {
        hold.reached = true;
        while (!hold.restart) {
          // oxlint-disable-next-line no-await-in-loop -- until the test says
          await scheduler.wait(20);
        }
        state.abort("Restarted by the test");
      });
    }).catch(() => {
      // Aborting fails the call that aborted: that is the restart.
    });
    await vi.waitFor(() => {
      expect(hold.reached).toBeTruthy();
    });
    // Sent as the page sends it; nothing asks after it.
    void stub
      .send(chat.id, userId, { text: "Hello?", model })
      .catch(() => "cut short");
    // Handed over, not taken: the Workspace restarts, then the chat's object.
    await vi.waitFor(
      async () => {
        await expect(stub.chatSummary(chat.id, userId)).resolves.toMatchObject({
          running: true,
        });
      },
      { timeout: 10_000, interval: 20 }
    );
    await scheduler.wait(200);
    await runInDurableObject(stub, (_instance, state) => {
      state.abort("Restarted by the test");
    }).catch(() => {
      // Aborting fails the call that aborted: that is the restart.
    });
    hold.restart = true;
    await held;
    await fakeProviderFor([model], says("Hi again."));
    const woken = workspace(env, id);
    await expect(
      askIn(woken, chat.id, { text: "Hello again?", model })
    ).resolves.toMatchObject({ outcome: "answered", answer: "Hi again." });
  });

  it("keeps a stopped turn's end once, however often the turn is asked again", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const asking = await chatOf(userId);
    const never = Promise.withResolvers<boolean>();
    const provider = await fakeProviderFor([model], {
      ...says("Never."),
      pause: { at: 0, until: never.promise },
    });
    const { session, request } = sessionOf(asking, userId);
    try {
      const asked = session().run(request("turn-a", "First?"));
      await vi.waitFor(
        () => {
          expect(provider.requests).toHaveLength(1);
        },
        { timeout: 10_000 }
      );
      await session().abort("turn-a");
      const first = await asked;
      // The same turn again, as its Workspace asks when the way back broke.
      const again = await session().run(request("turn-a", "First?"));
      expect({
        first: first.outcome,
        again: again.outcome,
        kept: await keptOf(asking.stub, asking.chat.id),
      }).toStrictEqual({
        first: "cancelled",
        again: "cancelled",
        // The question, the recall before it (its call and result), and the
        // stopped answer.
        kept: ["user", "assistant:toolUse", "toolResult", "assistant:aborted"],
      });
    } finally {
      never.resolve(true);
    }
  });

  it("stops only the turn a stop names: one that comes late, once the next question runs, leaves it to answer", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const asking = await chatOf(userId);
    const second = pausedReply(says("Second."), 1);
    const provider = await fakeProviderFor(
      [model],
      says("First."),
      second.reply
    );
    const { session, request } = sessionOf(asking, userId);
    await session().run(request("turn-a", "First?"));
    try {
      const asked = session().run(request("turn-b", "Second?"));
      await vi.waitFor(
        () => {
          expect(provider.requests).toHaveLength(2);
        },
        { timeout: 10_000 }
      );
      // The first turn's stop, sent again after the way back broke.
      await session().abort("turn-a");
      second.release();
      const end = await asked;
      expect(end.answer).toBe("Second.");
    } finally {
      second.release();
    }
  });

  it("keeps a turn's stop when a stop for the turn before it comes late: the stopped turn is never offered to continue", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const asking = await chatOf(userId);
    const second = pausedReply(says("Second."), 1);
    const provider = await fakeProviderFor(
      [model],
      says("First."),
      second.reply
    );
    const { session, request } = sessionOf(asking, userId);
    await session().run(request("turn-a", "First?"));
    try {
      const asked = session().run(request("turn-b", "Second?"));
      await vi.waitFor(
        () => {
          expect(provider.requests).toHaveLength(2);
        },
        { timeout: 10_000 }
      );
      await session().abort("turn-b");
      const end = await asked;
      // The first turn's stop, sent again after the way back broke.
      await session().abort("turn-a");
      const cutOff = await runInDurableObject(
        session(),
        async (instance) =>
          await conversationIn(instance).work(
            async (harness) => await harness.cutOff()
          )
      );
      expect({ outcome: end.outcome, cutOff }).toStrictEqual({
        outcome: "cancelled",
        cutOff: false,
      });
    } finally {
      second.release();
    }
  });

  it("takes nothing of a deleted chat's turn up again when the deletion comes as the chat opens after a restart", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const asking = await chatOf(userId);
    const cut = pausedReply(says("Never finished."), 1);
    const provider = await fakeProviderFor(
      [model],
      cut.reply,
      says("Never asked.")
    );
    const { session, request } = sessionOf(asking, userId);
    const asked = session()
      .run(request("turn-a", "Hi?"))
      .catch(() => "restarted");
    await vi.waitFor(
      () => {
        expect(provider.requests).toHaveLength(1);
      },
      { timeout: 10_000 }
    );
    // The open after the restart is held as it sets the turn up, until
    // the chat is marked deleted. Told by flags: the chat's object runs in
    // its own context.
    const gate = { reached: false, released: false, done: false };
    // oxlint-disable-next-line typescript/unbound-method -- called with its object below
    const settingUp = ChatHarness.prototype.setUpStored;
    const setUp = vi
      .spyOn(ChatHarness.prototype, "setUpStored")
      .mockImplementation(async function setUpStored(
        this: ChatHarness,
        ...args
      ) {
        gate.reached = true;
        while (!gate.released) {
          // oxlint-disable-next-line no-await-in-loop -- until let go
          await scheduler.wait(10);
        }
        try {
          await settingUp.apply(this, args);
        } finally {
          gate.done = true;
        }
      });
    const resume = vi.spyOn(ChatHarness.prototype, "resume");
    try {
      await restartObject(session());
      cut.release();
      await asked;
      // A read wakes the object, which opens pi for the turn under way.
      await session().holdsChat();
      await vi.waitFor(
        () => {
          expect(gate.reached).toBeTruthy();
        },
        { timeout: 10_000 }
      );
      // Its person's object marks it deleted, as deleting the chat does
      // first; its erase follows once the open is over.
      await session().markDeleting();
      gate.released = true;
      await vi.waitFor(
        () => {
          expect(gate.done).toBeTruthy();
        },
        { timeout: 10_000 }
      );
      await session().erase();
      expect({
        resumed: resume.mock.calls.length,
        requests: provider.requests.length,
      }).toStrictEqual({ resumed: 0, requests: 1 });
    } finally {
      gate.released = true;
      setUp.mockRestore();
      resume.mockRestore();
    }
  });

  it("compacts a long chat on a small window and goes on, every request the summary's included a model call of the chat's", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const { stub, chat } = await chatOf(userId);
    const provider = await fakeProviderFor(
      [model, smallModel],
      ...Array.from({ length: 12 }, () => says("Noted."))
    );
    const answers: string[] = [];
    for (let turn = 0; turn < 6; turn += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one turn after another
      const reply = await askIn(stub, chat.id, {
        text: `Turn ${turn}: ${"long words ".repeat(2600)}`,
        model: smallModel,
      });
      answers.push(reply.outcome);
    }
    const summaries = provider.requests.filter(({ body }) =>
      JSON.stringify(body).includes("context summarization assistant")
    );
    const calls = await vi.waitFor(
      async () => {
        const all = await allEvents();
        // Never the recall's analysis of a question, a call of its own.
        const events = all.filter(
          ({ action, actor, detail }) =>
            action === "model.call" &&
            actor.type === "agent" &&
            actor.onBehalfOf === userId &&
            detail.purpose !== analysisPurpose
        );
        expect(events).toHaveLength(provider.requests.length);
        return events;
      },
      { timeout: 10_000, interval: 50 }
    );
    expect({
      answers,
      compacted: summaries.length > 0,
      // The summary's spend is the chat's, as its turns' is.
      calls: [
        ...new Set(
          calls.map(
            ({ detail }) => `${String(detail.purpose)} ${String(detail.chat)}`
          )
        ),
      ],
    }).toStrictEqual({
      answers: Array.from({ length: 6 }, () => "answered"),
      compacted: true,
      calls: [`chat.turn ${chat.id}`],
    });
  });

  it("records how long a response thought, for the chat to show", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const thought = Promise.withResolvers<boolean>();
    const { stub, chat, ask } = await chatOf(userId, {
      ...says("Seven."),
      thinking: {
        text: "Count the days.",
        tokens: 10,
        pause: { until: thought.promise },
      },
    });
    // Held from when the chat shows the thought: by then its object timed
    // the thinking's start. How long the turn took to get there is no part
    // of it.
    const shown = Promise.withResolvers<number>();
    const object = chatObjectOf(stub, chat.id);
    await followedChat(object, userId, null, null, (update) => {
      if ((update.partial?.reasoning.text ?? "") !== "") {
        shown.resolve(Date.now());
      }
    });
    const reply = ask("How many days?");
    const since = await shown.promise;
    const heldMs = 1000;
    await scheduler.wait(heldMs);
    const held = Date.now() - since;
    thought.resolve(true);
    await reply;
    const [kept] = await runInDurableObject(object, (_instance, state) =>
      state.storage.sql
        .exec<{ thinking_ms: number | null }>(
          "SELECT thinking_ms FROM answers WHERE thinking_ms IS NOT NULL"
        )
        .toArray()
    );
    // At least the hold: the thinking ended only once it was let go.
    expect(kept?.thinking_ms ?? 0).toBeGreaterThanOrEqual(held);
  });

  it("keeps no alarm for an idle chat once a note reaches it, nor once an alarm finds nothing to do", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const { id, stub, chat, ask } = await chatOf(userId, says("Hi."));
    await ask("Hello?");
    await stub.connectionDecided(chat.id, userId, {
      id: crypto.randomUUID(),
      binding: "MAIL",
      decision: "denied",
    });
    const session = chatSession(env, {
      workspaceId: id,
      chatId: chatIdSchema.parse(chat.id),
    });
    const alarmOf = async () =>
      await runInDurableObject(
        session,
        async (_instance, state) => await state.storage.getAlarm()
      );
    const afterNote = await alarmOf();
    await runInDurableObject(session, async (_instance, state) => {
      await state.storage.setAlarm(Date.now());
    });
    await runDurableObjectAlarm(session);
    expect({ afterNote, afterAlarm: await alarmOf() }).toStrictEqual({
      afterNote: null,
      afterAlarm: null,
    });
  });

  it(
    "tells a chat a decision though its object holds its calls past the platform's limit and resets, and one beside it at once",
    { timeout: 120_000 },
    async () => {
      const { userId } = await signedInWithRole(idp, "user");
      const { id, stub, provider, newChat } = await personalChatsOf(
        userId,
        says("Noted."),
        says("Noted.")
      );
      const { chat: held, ask: askHeld } = await newChat();
      const { chat: beside, ask: askBeside } = await newChat();
      // Calls held past the platform's 30 s, as an object starved of CPU
      // may hold them as it opens: the platform resets the object, and
      // every call that waited fails with that reset, before it ran.
      const hold = { reached: false };
      const overran = runInDurableObject(
        chatSession(env, {
          workspaceId: id,
          chatId: chatIdSchema.parse(held.id),
        }),
        async (_instance, state) => {
          await state.blockConcurrencyWhile(async () => {
            hold.reached = true;
            await scheduler.wait(31_000);
          });
        }
      ).catch(() => "reset");
      await vi.waitFor(() => {
        expect(hold.reached).toBeTruthy();
      });
      const decide = async (chatId: string) => {
        await stub.connectionDecided(chatId, userId, {
          id: crypto.randomUUID(),
          binding: "MAIL",
          decision: "denied",
        });
      };
      const told = decide(held.id);
      // The chat beside it, in the same isolate, opens and is told meanwhile.
      // Neither touches the other: an error of one object's reaching the
      // other would fail the run as an unhandled error.
      await decide(beside.id);
      await told;
      await expect(overran).resolves.toBe("reset");
      // Each hears it with its next question.
      await askHeld("And now?");
      await askBeside("And now?");
      expect(
        provider.requests.map(({ body }) =>
          JSON.stringify(body).includes("was denied: this chat can't use it")
        )
      ).toStrictEqual([true, true]);
    }
  );

  it("takes a decision told twice, after both objects restarted, as one signal: the change runs once and the agent hears it once", async () => {
    const person = await signedInApi(idp, "user");
    const admin = await signedInApi(idp, "admin");
    const mail = await appConnection([], ["mail.send"], {
      audience: "everyone",
    });
    const sent = { to: "ben@acme.test", subject: "One" };
    const asking = await chatOf(
      person.userId,
      codeStep(
        `await tools.connectionsCall({ connection: "MAIL", action: "mail.send", input: ${JSON.stringify(sent)} });`
      ),
      says("Sent.")
    );
    await requestGranted(idp, admin, {
      subject: asking.agent,
      object: { type: "connection", connectionId: mail.id },
      actions: ["mail.send"],
      binding: "MAIL",
    });
    const { session } = sessionOf(asking, person.userId);
    const waiting = await asking.ask("Send Ben the mail.");
    const {
      held: [held],
    } = await waitingStep(person, asking.chat.id, 1);
    if (held === undefined) {
      throw new Error("Expected a held call");
    }
    // Both objects restart while the step waits, as an eviction does.
    for (const stub of [session(), workspace(env, asking.id)]) {
      // oxlint-disable-next-line no-await-in-loop -- one restart after the other
      await runInDurableObject(stub, (_instance, state) => {
        state.abort("Restarted by the test");
      }).catch(() => {
        // Aborting fails the call that aborted: that is the restart.
      });
    }
    // Confirmed outside the chat, which tells the chat once; then its
    // decider tells it again, as it does when its call broke
    // (connections/held-actions/pending-actions.ts `tellChat`). A stub of its
    // own: one to an object that restarted stays broken.
    await person.api.pendingActions.confirm(held.id, held.inputHash);
    await workspace(env, asking.id).heldDecided(
      asking.chat.id,
      person.userId,
      { id: held.id },
      "confirmed"
    );
    const answer = await decidedTurnEnded(asking);

    expect({
      outcome: waiting.outcome,
      answer,
      notes: decidedNotes(asking.provider).length,
      held: decidedHeld(asking.provider),
      sent: await mail.did(),
      waiting: await inboxHeld(person),
    }).toStrictEqual({
      outcome: "waiting",
      answer: "Sent.",
      notes: 1,
      held: [{ id: held.id, action: "mail.send", output: anAnswer }],
      sent: { calls: 1, sent: [sent] },
      waiting: [],
    });
  });

  it("ends a turn whose step pi parked after restarts cut it off, so the chat can be deleted and its person erased", async () => {
    const { userId, person: signedIn } = await signedInWithRole(idp, "user");
    const never = Promise.withResolvers<boolean>();
    const stuck = { ...says("Never."), pause: { at: 0, until: never.promise } };
    // The person's own Workspace, which their erasure erases.
    const { id, stub, provider, newChat } = await personalChatsOf(
      userId,
      stuck,
      stuck
    );
    const { chat } = await newChat();
    const session = () =>
      chatSession(env, {
        workspaceId: id,
        chatId: chatIdSchema.parse(chat.id),
      });
    // pi parks a task a restart cut off this many times without progress.
    const restore = await setObjectEnv(stub, { CHAT_RESTART_LIMIT: "1" });
    try {
      const asked = askIn(stub, chat.id, { text: "Hello?", model })
        .then(({ outcome }) => outcome)
        .catch(() => "refused");
      await vi.waitFor(
        () => {
          expect(provider.requests).toHaveLength(1);
        },
        { timeout: 10_000 }
      );
      // The model's answer is cut off mid-stream; the object wakes again.
      await runInDurableObject(session(), (_instance, state) => {
        state.abort("Cut off by the test");
      }).catch(() => {
        // Aborting fails the call that aborted: that is the restart.
      });
      await runDurableObjectAlarm(session());
      const outcome = await asked;
      const person = await personOf(env, {
        userId,
        role: "user",
        staff: false,
        email: String(signedIn.email),
      });
      await stub.deleteChat(chat.id, userId, person, {
        type: "person",
        userId,
      });
      await stub.erasePerson(userId);
      expect({ outcome, tables: await tablesOf(id, chat.id) }).toStrictEqual({
        outcome: "failed",
        tables: [],
      });
    } finally {
      never.resolve(true);
      await restore();
    }
  });

  it("ends a turn pi parked that nobody waits on any more, and tells its Workspace it stopped", async () => {
    const { userId, person: signedIn } = await signedInWithRole(idp, "user");
    const never = Promise.withResolvers<boolean>();
    const stuck = { ...says("Never."), pause: { at: 0, until: never.promise } };
    const { id, stub, provider, newChat } = await personalChatsOf(
      userId,
      stuck,
      stuck
    );
    const { chat } = await newChat();
    const session = () =>
      chatSession(env, {
        workspaceId: id,
        chatId: chatIdSchema.parse(chat.id),
      });
    const woken = workspace(env, id);
    let restore: (() => Promise<void>) | undefined;
    try {
      // Sent as the page sends it; nothing asks after it.
      void stub
        .send(chat.id, userId, { text: "Hello?", model })
        .catch(() => "settled");
      await vi.waitFor(
        () => {
          expect(provider.requests).toHaveLength(1);
        },
        { timeout: 10_000 }
      );
      // The Workspace first, so nothing asks for the turn again, then the
      // chat's object, mid-answer: only its alarm wakes it.
      await runInDurableObject(stub, (_instance, state) => {
        state.abort("Restarted by the test");
      }).catch(() => {
        // Aborting fails the call that aborted: that is the restart.
      });
      // pi parks a task a restart cut off this many times without progress.
      restore = await setObjectEnv(woken, { CHAT_RESTART_LIMIT: "1" });
      await runInDurableObject(session(), (_instance, state) => {
        state.abort("Restarted by the test");
      }).catch(() => {
        // Aborting fails the call that aborted: that is the restart.
      });
      await runDurableObjectAlarm(session());
      await vi.waitFor(
        async () => {
          await expect(
            woken.chatSummary(chat.id, userId)
          ).resolves.toMatchObject({ running: false });
        },
        { timeout: 15_000 }
      );
      const person = await personOf(env, {
        userId,
        role: "user",
        staff: false,
        email: String(signedIn.email),
      });
      await woken.deleteChat(chat.id, userId, person, {
        type: "person",
        userId,
      });
      await woken.erasePerson(userId);
      await expect(tablesOf(id, chat.id)).resolves.toStrictEqual([]);
    } finally {
      never.resolve(true);
      await restore?.();
    }
  });

  it("answers once however often its alarm fires while a turn runs", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const asking = await chatOf(userId);
    const held = pausedReply(says("Once."), 1);
    const provider = await fakeProviderFor([model], held.reply);
    const { session, request } = sessionOf(asking, userId);
    try {
      const asked = session().run(request("turn-a", "Once?"));
      await vi.waitFor(
        () => {
          expect(provider.requests).toHaveLength(1);
        },
        { timeout: 10_000 }
      );
      // Early and twice: each re-arms the heartbeat the next one runs.
      const fired = [
        await runDurableObjectAlarm(session()),
        await runDurableObjectAlarm(session()),
      ];
      held.release();
      const { answer } = await asked;
      expect({
        fired,
        answer,
        requests: provider.requests.length,
        kept: await keptOf(asking.stub, asking.chat.id),
      }).toStrictEqual({
        fired: [true, true],
        answer: "Once.",
        requests: 1,
        kept: ["user", "assistant:toolUse", "toolResult", "assistant:stop"],
      });
    } finally {
      held.release();
    }
  });

  it("opens pi again when its storage fails under a turn, and the turn answers, its caller none the wiser", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const asking = await chatOf(userId);
    const provider = await fakeProviderFor(
      [model],
      says("Never stored."),
      says("Stored.")
    );
    const { session, request } = sessionOf(asking, userId);
    // pi's tables, then a fault in them: the storage refuses the first
    // answer's entry, which fails pi as a storage error does.
    await activeTurnIn(session());
    await runInDurableObject(session(), (_instance, state) => {
      state.storage.sql.exec(
        `CREATE TRIGGER test_fault BEFORE INSERT ON pi_entries WHEN NEW.record LIKE '%Never stored.%' AND NEW.record LIKE '%"stopReason":"stop"%' BEGIN SELECT RAISE(ABORT, 'Refused by the test'); END`
      );
    });
    const end = await session().run(request("turn-a", "Stored?"));
    expect({
      outcome: end.outcome,
      answer: end.answer,
      requests: provider.requests.length,
      // Open still: the next call needs no restart.
      next: await activeTurnIn(session()),
    }).toStrictEqual({
      outcome: "answered",
      answer: "Stored.",
      requests: 2,
      next: undefined,
    });
  });

  it("opens pi again each time its storage fails under a turn, also after an open that worked", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const asking = await chatOf(userId);
    const provider = await fakeProviderFor(
      [model],
      says("Never stored."),
      says("Never stored either."),
      says("Stored.")
    );
    const { session, request } = sessionOf(asking, userId);
    await activeTurnIn(session());
    await runInDurableObject(session(), (_instance, state) => {
      state.storage.sql.exec(
        `CREATE TRIGGER test_fault BEFORE INSERT ON pi_entries WHEN NEW.record LIKE '%Never stored%' AND NEW.record LIKE '%"stopReason":"stop"%' BEGIN SELECT RAISE(ABORT, 'Refused by the test'); END`
      );
    });
    const end = await session().run(request("turn-a", "Stored?"));
    expect({
      answer: end.answer,
      requests: provider.requests.length,
    }).toStrictEqual({ answer: "Stored.", requests: 3 });
  });

  it("stops sending a turn's requests again once its storage keeps failing after opens that work, and ends the turn", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const asking = await chatOf(userId);
    const provider = await fakeProviderFor(
      [model],
      ...Array.from({ length: 10 }, () => says("Never stored."))
    );
    const { session, request } = sessionOf(asking, userId);
    await activeTurnIn(session());
    await runInDurableObject(session(), (_instance, state) => {
      state.storage.sql.exec(
        `CREATE TRIGGER test_fault BEFORE INSERT ON pi_entries WHEN NEW.record LIKE '%Never stored%' AND NEW.record LIKE '%"stopReason":"stop"%' BEGIN SELECT RAISE(ABORT, 'Refused by the test'); END`
      );
    });
    const ended = await session()
      .run(request("turn-a", "Stored?"))
      .then(
        (end) => ("stopped" in end ? end.stopped : undefined) ?? end.outcome
      )
      .catch(
        (error: unknown) =>
          z.object({ message: z.string() }).parse(error).message
      );
    // Woken by its alarm meanwhile, as nothing else calls it.
    await runDurableObjectAlarm(session());
    const sent = provider.requests.length;
    await runDurableObjectAlarm(session());
    expect({
      // Lost, or failed for restarts cutting it off: either way it ends.
      ended: [
        "lost",
        "failed",
        agentErrors.create("agent.turn_lost").message,
      ].includes(ended),
      bounded: sent <= 6,
      noMore: provider.requests.length === sent,
    }).toStrictEqual({ ended: true, bounded: true, noMore: true });
  });

  it("opens pi again when its storage fails under a turn nothing waits on, and the turn answers", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const cut = pausedReply(says("Cut."), 1);
    const { id, stub, provider, newChat } = await personalChatsOf(
      userId,
      cut.reply,
      says("Never stored."),
      says("Stored.")
    );
    const { chat } = await newChat();
    const session = () =>
      chatSession(env, {
        workspaceId: id,
        chatId: chatIdSchema.parse(chat.id),
      });
    try {
      // Sent as the page sends it; nothing asks after it.
      void stub
        .send(chat.id, userId, { text: "Stored?", model })
        .catch(() => "cut short");
      await vi.waitFor(
        () => {
          expect(provider.requests).toHaveLength(1);
        },
        { timeout: 10_000 }
      );
      // Both objects restart mid-answer, so no call waits on the turn: only
      // the chat's alarm takes it up again. Then a fault in pi's tables: the
      // storage refuses the answer the request sent again brings.
      for (const stopped of [stub, session()]) {
        // oxlint-disable-next-line no-await-in-loop -- one, then the other
        await runInDurableObject(stopped, (_instance, state) => {
          state.abort("Restarted by the test");
        }).catch(() => {
          // Aborting fails the call that aborted: that is the restart.
        });
      }
      await runInDurableObject(session(), (_instance, state) => {
        state.storage.sql.exec(
          `CREATE TRIGGER test_fault BEFORE INSERT ON pi_entries WHEN NEW.record LIKE '%Never stored.%' AND NEW.record LIKE '%"stopReason":"stop"%' BEGIN SELECT RAISE(ABORT, 'Refused by the test'); END`
        );
      });
      await runDurableObjectAlarm(session());
      // The failure arms the alarm for now, which opens pi again: no sooner
      // than the heartbeat, a minute on, without it.
      await vi.waitFor(
        () => {
          expect(provider.requests).toHaveLength(3);
        },
        { timeout: 15_000 }
      );
      const woken = workspace(env, id);
      await vi.waitFor(
        async () => {
          await expect(
            woken.chatSummary(chat.id, userId)
          ).resolves.toMatchObject({ running: false });
        },
        { timeout: 15_000 }
      );
      const kept = await keptOf(woken, chat.id);
      expect(kept.at(-1)).toBe("assistant:stop");
      // Its record, once, as the object that took it up saw it: answered,
      // its times unknown, what came after the restart counted.
      const turns = await turnRecordsOf(chat.id, 1);
      expect(
        turns.map((turn) => ({
          outcome: turn.outcome,
          resumed: turn.resumed,
          times: [turn.firstRequestMs, turn.firstTokenMs, turn.firstTextMs],
          answered: turn.outputTokens > 0,
        }))
      ).toStrictEqual([
        {
          outcome: "answered",
          resumed: true,
          times: [null, null, null],
          answered: true,
        },
      ]);
    } finally {
      cut.release();
    }
  });

  it("sends nothing more of a turn left running with no record of who pays for it, and takes the next question", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const cut = pausedReply(says("Never."), 0);
    const { id, stub, provider, newChat } = await personalChatsOf(
      userId,
      cut.reply,
      says("Answered now.")
    );
    const { chat } = await newChat();
    const session = () =>
      chatSession(env, {
        workspaceId: id,
        chatId: chatIdSchema.parse(chat.id),
      });
    try {
      // Sent as the page sends it; nothing asks after it.
      void stub
        .send(chat.id, userId, { text: "Hello?", model })
        .catch(() => "settled");
      await vi.waitFor(
        () => {
          expect(provider.requests).toHaveLength(1);
        },
        { timeout: 10_000 }
      );
      // Its record as a release that kept no payer left it.
      const recorded = await runInDurableObject(
        session(),
        (_instance, state) => {
          const { sql } = state.storage;
          const named = () =>
            sql
              .exec<{ rows: number }>(
                "SELECT count(*) AS rows FROM pi_document_revisions WHERE content LIKE '%modelKey%'"
              )
              .one().rows;
          const before = named();
          sql.exec(
            "UPDATE pi_document_revisions SET content = replace(content, ?, '')",
            String.raw`\"modelKey\":{\"credential\":\"organization\"},`
          );
          return { before: before > 0, after: named() };
        }
      );
      expect(recorded).toStrictEqual({ before: true, after: 0 });
      // The Workspace first, so nothing asks for the turn again, then the
      // chat's object.
      await restartObject(stub);
      await restartObject(session());
      await runDurableObjectAlarm(session());
      await vi.waitFor(
        async () => {
          await expect(
            workspace(env, id).chatSummary(chat.id, userId)
          ).resolves.toMatchObject({ running: false });
        },
        { timeout: 15_000 }
      );
      const resent = provider.requests.length - 1;
      const next = await askIn(workspace(env, id), chat.id, {
        text: "Again?",
        model,
      });
      expect({ resent, next: next.answer }).toStrictEqual({
        resent: 0,
        next: "Answered now.",
      });
    } finally {
      cut.release();
    }
  });

  it.each([
    {
      when: "staff revoked the organization's own keys",
      runsOn: "own",
      change: async () => {
        await adminCommands().setAiAccess("organization", false);
      },
      code: "model.no_provider",
    },
    {
      when: "the organization's provider is gone",
      runsOn: "own",
      change: async () => {
        await connectDb().prepare("DELETE FROM ai_provider_keys").run();
      },
      code: "model.no_provider",
    },
    {
      when: "the organization switched to Grasp's AI",
      runsOn: "own",
      change: async () => {
        await setAiSource("grasp");
      },
      code: "model.not_allowed",
    },
    {
      when: "Grasp's AI is past a limit staff lowered",
      runsOn: "grasp",
      change: async () => {
        await adminCommands().setGraspLimit(1);
      },
      code: "model.grasp_limit_reached",
    },
    {
      when: "staff revoked personal keys",
      runsOn: "personal",
      change: async () => {
        await adminCommands().setAiAccess("personal", false);
      },
      code: "model.personal_unavailable",
    },
  ] as const)(
    "ends a turn a restart left running with the gateway's reason once $when, sending nothing more of it",
    async ({ runsOn, change, code }) => {
      const { userId, api } = await signedInApi(idp, "user");
      const personal = `test-personal-${crypto.randomUUID()}`;
      const cut = pausedReply(says("Never."), 0);
      const replies = [cut.reply];
      const provider = await answeringProvider(() => replies.shift(), {
        models: [model],
        platformKeys: [personal, platformAnthropicKey, platformOpenAiKey],
      });
      const asked = runsOn === "grasp" ? graspAi.models[0].model : model;
      const id = personalWorkspaceId(userId);
      const chat = await chatIn(workspace(env, id), "Restarted", userId);
      const session = () =>
        chatSession(env, {
          workspaceId: id,
          chatId: chatIdSchema.parse(chat.id),
        });
      try {
        if (runsOn === "grasp") {
          await setAiSource("grasp");
        }
        if (runsOn === "personal") {
          await adminCommands().setAiAccess("personal", true);
          await api.personalAi.add({ provider: "anthropic", key: personal });
          await api.personalAi.setChoice({
            enabled: true,
            defaultModel: model,
          });
        }
        void workspace(env, id)
          .send(chat.id, userId, { text: "Hello?", model: asked })
          .catch(() => "settled");
        await vi.waitFor(
          () => {
            expect(provider.requests).toHaveLength(1);
          },
          { timeout: 10_000 }
        );
        await change();
        // The Workspace first, so nothing asks for the turn again, then
        // the chat's object.
        await restartObject(workspace(env, id));
        await restartObject(session());
        await runDurableObjectAlarm(session());
        await vi.waitFor(
          async () => {
            await expect(
              workspace(env, id).chatSummary(chat.id, userId)
            ).resolves.toMatchObject({ running: false });
          },
          { timeout: 15_000 }
        );
        const [record] = await turnRecordsOf(chat.id, 1);
        expect({
          record: { outcome: record?.outcome, code: record?.code },
          requests: provider.requests.length,
          // The chat takes a question again, refused for the same reason.
          next: await codeOf(
            workspace(env, id).send(chat.id, userId, {
              text: "Again?",
              model: asked,
            })
          ),
        }).toStrictEqual({
          record: { outcome: "failed", code },
          requests: 1,
          next: code,
        });
      } finally {
        cut.release();
        await env.DB.prepare(
          "DELETE FROM org_settings WHERE kind IN ('ai_access_organization', 'ai_access_personal', 'ai_source', 'grasp_ai_limit')"
        ).run();
      }
    }
  );

  it("tries a pi that fails to open again later and later, then gives the turn up as failed, and takes the next question once storage recovers", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const never = Promise.withResolvers<boolean>();
    const stuck = { ...says("Never."), pause: { at: 0, until: never.promise } };
    const { id, stub, provider, newChat } = await personalChatsOf(
      userId,
      stuck,
      says("Answered now.")
    );
    const { chat } = await newChat();
    const session = () =>
      chatSession(env, {
        workspaceId: id,
        chatId: chatIdSchema.parse(chat.id),
      });
    try {
      // Sent as the page sends it; nothing asks after it.
      void stub
        .send(chat.id, userId, { text: "Hello?", model })
        .catch(() => "settled");
      await vi.waitFor(
        async () => {
          expect(provider.requests).toHaveLength(1);
          await expect(
            stub.chatSummary(chat.id, userId)
          ).resolves.toMatchObject({ running: true });
        },
        { timeout: 10_000 }
      );
      // The chat's pi can't open again: its storage is of a newer pi, as
      // after a rollback. Made so before the restart, as the object that
      // wakes takes its turn up at once.
      await runInDurableObject(session(), (_instance, state) => {
        state.storage.sql.exec(
          "UPDATE pi_durable_schema SET version = version + 100"
        );
      });
      // The Workspace first, so nothing asks for the turn again, then the
      // chat's object.
      for (const stopped of [stub, session()]) {
        // oxlint-disable-next-line no-await-in-loop -- one, then the other
        await runInDurableObject(stopped, (_instance, state) => {
          state.abort("Restarted by the test");
        }).catch(() => {
          // Aborting fails the call that aborted: that is the restart.
        });
      }
      // How long after each alarm the next is, or none.
      const after: (number | null)[] = [];
      for (let alarm = 1; alarm <= 6; alarm += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one alarm after another
        await runDurableObjectAlarm(session());
        const now = Date.now();
        // oxlint-disable-next-line no-await-in-loop -- see above
        const next = await runInDurableObject(
          session(),
          async (_instance, state) => await state.storage.getAlarm()
        );
        after.push(next === null ? null : next - now);
      }
      const waits = after.filter((wait) => wait !== null);
      const { running } = await workspace(env, id).chatSummary(chat.id, userId);
      // A page reads it, given up: its open fails, and wakes nothing again.
      const opensOf = async () =>
        await runInDurableObject(session(), async (_instance, state) => ({
          alarm: await state.storage.getAlarm(),
          failedOpens: state.storage.kv.get("failedOpens"),
        }));
      const givenUp = await opensOf();
      const read = await codeOf(session().history(userId, 1e9));
      const afterRead = await opensOf();
      // Storage recovers: the turn given up on stays given up, and the
      // next question is taken, not refused as busy.
      await runInDurableObject(session(), (_instance, state) => {
        state.storage.sql.exec(
          "UPDATE pi_durable_schema SET version = version - 100"
        );
      });
      const next = await askIn(workspace(env, id), chat.id, {
        text: "Again?",
        model,
      });
      expect({
        tried: waits.length,
        longerEachTime: waits.every(
          (wait, index) => index === 0 || wait > (waits[index - 1] ?? 0)
        ),
        thenNone: after.at(-1),
        running,
        read: read === "ok" ? "read" : "refused",
        afterRead,
        next: next.answer,
        requests: provider.requests.length,
      }).toStrictEqual({
        tried: 5,
        longerEachTime: true,
        thenNone: null,
        running: false,
        read: "refused",
        afterRead: givenUp,
        next: "Answered now.",
        requests: 2,
      });
    } finally {
      never.resolve(true);
    }
  });

  it("stops waking a chat whose opens reset the object as often as it gives up after, and settles its turn as lost once a call opens it", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const never = Promise.withResolvers<boolean>();
    const stuck = { ...says("Never."), pause: { at: 0, until: never.promise } };
    const { id, stub, provider, newChat } = await personalChatsOf(
      userId,
      stuck,
      says("Answered after all.")
    );
    const { chat } = await newChat();
    const session = () =>
      chatSession(env, {
        workspaceId: id,
        chatId: chatIdSchema.parse(chat.id),
      });
    try {
      // Sent as the page sends it; nothing asks after it.
      void stub
        .send(chat.id, userId, { text: "Hello?", model })
        .catch(() => "settled");
      await vi.waitFor(
        async () => {
          expect(provider.requests).toHaveLength(1);
          await expect(
            stub.chatSummary(chat.id, userId)
          ).resolves.toMatchObject({ running: true });
        },
        { timeout: 10_000 }
      );
      // What six opens a reset cut short leave: each counted before it
      // was tried, none reaching its end. Kept before the restart: the
      // object that wakes after so many takes its turn up only by a call.
      await runInDurableObject(session(), (_instance, state) => {
        state.storage.kv.put("failedOpens", 6);
      });
      for (const stopped of [stub, session()]) {
        // oxlint-disable-next-line no-await-in-loop -- one, then the other
        await runInDurableObject(stopped, (_instance, state) => {
          state.abort("Restarted by the test");
        }).catch(() => {
          // Aborting fails the call that aborted: that is the restart.
        });
      }
      await runDurableObjectAlarm(session());
      const { running } = await workspace(env, id).chatSummary(chat.id, userId);
      const afterAlarm = {
        alarm: await runInDurableObject(
          session(),
          async (_instance, state) => await state.storage.getAlarm()
        ),
        stopped: await runInDurableObject(session(), (_instance, state) =>
          state.storage.kv.get("stopped")
        ),
        requests: provider.requests.length,
        running,
      };
      // A call still opens it: the turn given up on is settled, and the
      // next question answered.
      const active = await activeTurnIn(session());
      const next = await askIn(workspace(env, id), chat.id, {
        text: "Again?",
        model,
      });
      // Six failed opens after the answer finished must not mark it lost.
      await runInDurableObject(session(), async (_instance, state) => {
        state.storage.kv.put("failedOpens", 6);
        await state.storage.setAlarm(Date.now());
      });
      await restartObject(session());
      const idleRan = await runDurableObjectAlarm(session());
      await activeTurnIn(session());
      const follow = await followedChat(session(), userId);
      const idleStopped = await vi.waitFor(
        () => {
          const frame = follow.frames.at(-1);
          expect(frame).toBeDefined();
          return frame?.stopped;
        },
        { timeout: 10_000 }
      );
      expect({
        ...afterAlarm,
        active,
        next: next.answer,
        idleRan,
        idleStopped,
      }).toMatchObject({
        alarm: null,
        stopped: { code: "agent.turn_lost" },
        requests: 1,
        running: false,
        active: undefined,
        next: "Answered after all.",
        idleRan: true,
        idleStopped: null,
      });
    } finally {
      never.resolve(true);
    }
  });

  it("never stops a turn that keeps going, however long it runs", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const asking = await chatOf(userId);
    const steps = [6, 12, 18].map(() => Promise.withResolvers<boolean>());
    const provider = await fakeProviderFor([model], {
      ...says("Slowly but surely, the answer."),
      pause: steps.map(({ promise }, index) => ({
        at: 6 * (index + 1),
        until: promise,
      })),
    });
    const { session, request } = sessionOf(asking, userId);
    const restore = await setObjectEnv(session(), {
      CHAT_TURN_IDLE_MS: "1500",
    });
    try {
      const startedAt = Date.now();
      const asked = session().run(request("turn-a", "Slowly?"));
      await vi.waitFor(
        () => {
          expect(provider.requests).toHaveLength(1);
        },
        { timeout: 10_000 }
      );
      for (const step of steps) {
        // oxlint-disable-next-line no-await-in-loop -- a word a second
        await scheduler.wait(1000);
        step.resolve(true);
        // oxlint-disable-next-line no-await-in-loop -- the heartbeat checks
        await scheduler.wait(200);
        // oxlint-disable-next-line no-await-in-loop -- see above
        await runDurableObjectAlarm(session());
      }
      const end = await asked;
      expect({
        outcome: end.outcome,
        answer: end.answer,
        pastTheLimit: Date.now() - startedAt > 1500,
      }).toStrictEqual({
        outcome: "answered",
        answer: "Slowly but surely, the answer.",
        pastTheLimit: true,
      });
    } finally {
      for (const step of steps) {
        step.resolve(true);
      }
      await restore();
    }
  });

  it("stops a turn pi makes no progress in, as overdue", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const asking = await chatOf(userId);
    const never = Promise.withResolvers<boolean>();
    const provider = await fakeProviderFor([model], {
      ...says("Never."),
      pause: { at: 0, until: never.promise },
    });
    const { session, request } = sessionOf(asking, userId);
    const restore = await setObjectEnv(session(), { CHAT_TURN_IDLE_MS: "1" });
    try {
      const asked = session().run(request("turn-a", "Forever?"));
      await vi.waitFor(
        () => {
          expect(provider.requests).toHaveLength(1);
        },
        { timeout: 10_000 }
      );
      // The heartbeat's alarm finds it overdue.
      await runDurableObjectAlarm(session());
      await expect(asked).resolves.toMatchObject({
        outcome: "failed",
        stopped: "overdue",
      });
    } finally {
      never.resolve(true);
      await restore();
    }
    // Asking the settled turn again by its ID keeps why it stopped.
    await session().run(request("turn-a", "Forever?"));
    const afterReplay = await runInDurableObject(
      session(),
      (_instance, state) => state.storage.kv.get("stopped")
    );
    // A next question refused before pi has it leaves the prior stop reason.
    await env.DB.prepare("DELETE FROM members WHERE user_id = ?")
      .bind(userId)
      .run();
    const refused = await codeOf(session().run(request("turn-b", "Again?")));
    await restartObject(session());
    const follow = await followedChat(session(), userId);
    const afterRefusal = await vi.waitFor(
      () => {
        const frame = follow.frames.at(-1);
        expect(frame).toBeDefined();
        return frame?.stopped;
      },
      { timeout: 10_000 }
    );
    expect({
      afterReplay,
      refused,
      afterRefusal,
    }).toMatchObject({
      afterReplay: { code: "agent.turn_overdue" },
      refused: "permission.person_inactive",
      afterRefusal: { code: "agent.turn_overdue" },
    });
  });

  it("is erased with its chat, a decision told meanwhile included, and takes nothing after", async () => {
    const { userId, person: signedIn } = await signedInWithRole(idp, "user");
    const { id, stub, chat, ask } = await chatOf(userId, says("Hi."));
    await ask("Hello?");
    const before = await tablesOf(id, chat.id);
    const person = await personOf(env, {
      userId,
      role: "user",
      staff: false,
      email: String(signedIn.email),
    });
    await decidingWhile(
      stub,
      chat.id,
      userId,
      stub.deleteChat(chat.id, userId, person, { type: "person", userId })
    );
    // Whatever still reaches the chat's object once it is erased.
    const late = await chatSession(env, {
      workspaceId: id,
      chatId: chatIdSchema.parse(chat.id),
    })
      .note("The connection you asked for was granted.", crypto.randomUUID())
      .then(() => "taken")
      .catch(() => "refused");
    expect({
      before: before.some((name) => name.startsWith("pi_")),
      late,
      after: await tablesOf(id, chat.id),
    }).toStrictEqual({ before: true, late: "refused", after: [] });
  });

  it("is erased with its person, every chat's, a decision told meanwhile included", async () => {
    const { userId, api } = await signedInApi(idp, "user");
    const id = personalWorkspaceId(userId);
    const stub = workspace(env, id);
    await fakeProvider(says("One."), says("Two."));
    const chats = [
      await startedThrough(api.chats, "One"),
      await startedThrough(api.chats, "Two"),
    ];
    for (const chat of chats) {
      // oxlint-disable-next-line no-await-in-loop -- one chat after another
      await askIn(stub, chat.id, { text: "Hello?", model });
    }
    const before = await Promise.all(
      chats.map(async (chat) => {
        const tables = await tablesOf(id, chat.id);
        return tables.some((name) => name.startsWith("pi_"));
      })
    );
    const [first] = chats;
    await decidingWhile(
      stub,
      first?.id ?? "",
      userId,
      stub.erasePerson(userId)
    );
    const after = await Promise.all(
      chats.map(async (chat) => await tablesOf(id, chat.id))
    );
    expect({ before, after }).toStrictEqual({
      before: [true, true],
      after: [[], []],
    });
  });
});

/** Restarts the chat's object, as an eviction or a deploy does, mid-call. */
const restart = async (
  stub: ReturnType<typeof chatSession> | ReturnType<typeof workspace>
): Promise<void> => {
  await runInDurableObject(stub, (_instance, state) => {
    state.abort("Restarted by the test");
  }).catch(() => {
    // Aborting fails the call that aborted: that is the restart.
  });
};

describe("a turn a restart cuts off", () => {
  it.each([
    ["before its first word", 0, false],
    ["after its first words, stored", 5, true],
  ])(
    "asks the model again when the cut came %s, and the chat shows the answer once",
    async (_when, at, stored) => {
      const { userId } = await signedInWithRole(idp, "user");
      const asking = await chatOf(userId);
      const cut = pausedReply(says("Zebra crossings ahead."), at);
      const provider = await fakeProviderFor(
        [model],
        cut.reply,
        says("Zebra crossings ahead.")
      );
      const { session, request } = sessionOf(asking, userId);
      /** How many of pi's records hold `text`. */
      const piHolds = async (text: string): Promise<number> =>
        await runInDurableObject(session(), (_instance, state) =>
          ["pi_document_revisions", "pi_entries"]
            .map(
              (table) =>
                state.storage.sql
                  .exec<{ count: number }>(
                    `SELECT count(*) AS count FROM ${table} WHERE ${table === "pi_entries" ? "record" : "content"} LIKE ?`,
                    `%${text}%`
                  )
                  .one().count
            )
            .reduce((sum, count) => sum + count, 0)
        );
      try {
        void session()
          .run(request("turn-a", "Answer?"))
          .catch(() => "cut short");
        await vi.waitFor(
          async () => {
            expect(provider.requests).toHaveLength(1);
            // pi stores the words streamed so far within a second.
            expect((await piHolds("Zebra")) > 0 || !stored).toBeTruthy();
          },
          { timeout: 10_000 }
        );
        await restart(session());
        // As its Workspace asks again once its call broke.
        const end = await session().run(request("turn-a", "Answer?"));
        expect({
          answer: end.answer,
          requests: provider.requests.length,
          // The words the cut answer got to, kept by pi as aborted.
          cutKept: (await piHolds('"stopReason":"aborted"')) > 0,
          kept: await keptOf(asking.stub, asking.chat.id),
        }).toStrictEqual({
          answer: "Zebra crossings ahead.",
          requests: 2,
          cutKept: stored,
          kept: ["user", "assistant:toolUse", "toolResult", "assistant:stop"],
        });
      } finally {
        cut.release();
      }
    }
  );

  it("reads its history and goes on with its turn when both start in the same moment after a restart, at every turn of the event loop between them", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const asking = await chatOf(userId);
    // Gaps of 0 to 30 microtasks: wide enough that a few more awaits on
    // either side, as code changes, leave the race inside them.
    const gaps = 31;
    // Every request held: the turn stays under way through each restart.
    const held = Array.from({ length: gaps + 2 }, () =>
      pausedReply(says("Still looking."), 0)
    );
    await fakeProviderFor([model], ...held.map(({ reply }) => reply));
    const { session, request } = sessionOf(asking, userId);
    try {
      void session()
        .run(request("turn-a", "Answer?"))
        .catch(() => "cut short");
      await vi.waitFor(
        async () => {
          await expect(activeTurnIn(session())).resolves.toBeDefined();
        },
        { timeout: 10_000 }
      );
      const read: string[] = [];
      // A page's read and its follow, which goes on with the turn, the
      // second started as many microtasks after the first as `gap` says:
      // a read that took a viewer beside pi's open in its block waited
      // with it until the block reset the object.
      for (let gap = 0; gap < gaps; gap += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one restart at a time
        await restart(session());
        // oxlint-disable-next-line no-await-in-loop -- as above
        const outcome = await runInDurableObject(
          session(),
          async (instance) => {
            const conversation: unknown = Reflect.get(
              objectIn(instance),
              "conversation"
            );
            if (!(conversation instanceof AgentConversation)) {
              throw new TypeError("No conversation in the chat's object");
            }
            const reading = instance.history(userId, Number.MAX_SAFE_INTEGER);
            for (let tick = 0; tick < gap; tick += 1) {
              // oxlint-disable-next-line no-await-in-loop -- a microtask at a time
              await Promise.resolve();
            }
            conversation.resumeUnderWay();
            return await reading.then(() => "read").catch(String);
          }
        );
        read.push(outcome);
      }
      expect(read).toStrictEqual(Array.from({ length: gaps }, () => "read"));
    } finally {
      for (const { release } of held) {
        release();
      }
    }
  });

  it("asks again at most four times in a row, then ends the turn as cut off too often", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const asking = await chatOf(userId);
    const never = Promise.withResolvers<boolean>();
    const stuck = { ...says("Never."), pause: { at: 0, until: never.promise } };
    const provider = await fakeProviderFor(
      [model],
      ...Array.from({ length: 6 }, () => stuck)
    );
    const { session, request } = sessionOf(asking, userId);
    try {
      void session()
        .run(request("turn-a", "Again?"))
        .catch(() => "cut short");
      for (let sent = 1; sent <= 5; sent += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one cut after another
        await vi.waitFor(
          async () => {
            // Woken by its alarm, as nothing calls it.
            await runDurableObjectAlarm(session());
            expect(provider.requests).toHaveLength(sent);
          },
          { timeout: 15_000 }
        );
        // oxlint-disable-next-line no-await-in-loop -- see above
        await restart(session());
      }
      const end = await session().run(request("turn-a", "Again?"));
      expect({
        outcome: end.outcome,
        error: "error" in end ? end.error : undefined,
        requests: provider.requests.length,
      }).toStrictEqual({
        outcome: "failed",
        error: "Restarts cut the turn off too often for it to go on.",
        requests: 5,
      });
    } finally {
      never.resolve(true);
    }
  });

  it.each([
    // A failure pi's own classifier wouldn't retry anyway, and two it would.
    ["fails", { status: 500 } as const, {}, false],
    [
      "sends nothing for too long",
      { hang: true } as const,
      { MODEL_STREAM_IDLE_MS: "400" },
      true,
    ],
    [
      "limits requests for longer than the call may wait",
      { status: 429, headers: { "retry-after": "3600" } } as const,
      {},
      true,
    ],
  ])(
    "sends nothing again when the provider %s: the gateway's failure is final",
    async (_case, reply, vars, retryable) => {
      const { userId } = await signedInWithRole(idp, "user");
      const asking = await chatOf(userId);
      const provider = await fakeProviderFor(
        [model],
        reply,
        says("Never sent.")
      );
      const { session, request } = sessionOf(asking, userId);
      const restore = await setObjectEnv(session(), vars);
      try {
        const end = await session().run(request("turn-a", "Fail?"));
        const failed = await transcript(asking.stub, asking.chat.id);
        const answer = z
          .object({ errorMessage: z.string() })
          .parse(failed.at(-1));
        expect({
          outcome: end.outcome,
          requests: provider.requests.length,
          // Whether pi would send it again, were its retry on.
          retryable: isRetryableAssistantError({
            role: "assistant",
            content: [],
            api: "openai-responses",
            provider: "grasp",
            model,
            usage: {
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 0,
              cost: {
                input: 0,
                output: 0,
                cacheRead: 0,
                cacheWrite: 0,
                total: 0,
              },
            },
            stopReason: "error",
            errorMessage: answer.errorMessage,
            timestamp: 0,
          }),
        }).toStrictEqual({ outcome: "failed", requests: 1, retryable });
      } finally {
        await restore();
      }
    }
  );
});

/** A ChatSession's storage as Pi 1.4 wrote it (test/fixtures/pi-1.4). */
const piFixtureSchema = z.object({
  ids: z.object({
    workspaceId: z.string(),
    chatId: z.string(),
    personId: z.string(),
    agentId: z.string(),
  }),
  objects: z.array(
    z.object({
      type: z.string(),
      name: z.string(),
      sql: z.string(),
      rows: z.array(
        z.record(z.string(), z.union([z.string(), z.number(), z.null()]))
      ),
    })
  ),
});

/**
 * Puts `fixture`'s tables into `chat`'s own object, before it opens pi,
 * each ID of the chat it was taken from replaced with `chat`'s.
 */
const restoreFixture = async (
  fixture: unknown,
  { id, chat, personId }: Awaited<ReturnType<typeof chatOf>>
): Promise<void> => {
  const { ids, objects } = piFixtureSchema.parse(fixture);
  // The workspace and its agent by what names them first: a fixture may
  // have one ID for both, as a test's workspace once was its agent's.
  // (in JSON kept inside a JSON string, its quotes escaped).
  const named: Record<string, string> = {
    [String.raw`workspaceId\":\"${ids.workspaceId}`]: String.raw`workspaceId\":\"${id}`,
    [String.raw`agentId\":\"${ids.agentId}`]: String.raw`agentId\":\"${chatAgentId}`,
  };
  const now: Record<string, string> = {
    [ids.chatId]: chat.id,
    [ids.personId]: personId,
    [ids.workspaceId]: id,
    [ids.agentId]: chatAgentId,
  };
  const swapped = (value: string | number | null) => {
    if (typeof value !== "string") {
      return value;
    }
    let text = value;
    for (const [was, is] of [
      ...Object.entries(named),
      ...Object.entries(now),
    ]) {
      text = text.replaceAll(was, is);
    }
    return text;
  };
  await runInDurableObject(
    chatSession(env, { workspaceId: id, chatId: chatIdSchema.parse(chat.id) }),
    (_instance, state) => {
      for (const { sql } of objects) {
        state.storage.sql.exec(sql);
      }
      for (const { name, rows } of objects) {
        for (const row of rows) {
          const columns = Object.keys(row);
          state.storage.sql.exec(
            `INSERT INTO ${name} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
            ...columns.map((column) => swapped(row[column] ?? null))
          );
        }
      }
    }
  );
};

// Captured on Pi 1.4.0 (before the 1.6.1 upgrade) from a chat of two
// answered turns, a code step in the second, both settled.
describe("a chat Pi 1.4 wrote", () => {
  it("opens on this Pi and goes on, its model reading the chat so far", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const asking = await chatOf(userId, says("Again, on this Pi."));
    await restoreFixture(settledOnPi14, asking);
    const { answer } = await asking.ask("Still there?");
    const sent = JSON.stringify(asking.provider.requests[0]?.body);
    expect({
      answer,
      read: ["Hello from Pi 1.4.", "It is 42.", "Still there?"].map((said) =>
        sent.includes(said)
      ),
    }).toStrictEqual({
      answer: "Again, on this Pi.",
      read: [true, true, true],
    });
  });

  it("is left as Pi 1.4 wrote it by an open alone: only a turn writes this Pi's versions", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const asking = await chatOf(userId, says("Again, on this Pi."));
    await restoreFixture(settledOnPi14, asking);
    const session = chatSession(env, {
      workspaceId: asking.id,
      chatId: chatIdSchema.parse(asking.chat.id),
    });
    /** The newest version each of pi's own documents is stored at. */
    const versions = async () =>
      await runInDurableObject(session, (_instance, state) =>
        Object.fromEntries(
          state.storage.sql
            .exec<{ kind: string; version: number }>(
              `SELECT d.kind AS kind, max(r.version) AS version FROM pi_documents d JOIN pi_document_revisions r ON r.document_id = d.id WHERE d.kind LIKE '"pi.%' GROUP BY d.kind`
            )
            .toArray()
            .map(({ kind, version }) => [kind, version])
        )
      );
    const before = await versions();
    // As the Workspace asks before a question: opens pi on this version.
    await activeTurnIn(session);
    const opened = await versions();
    await asking.ask("Still there?");
    const answered = await versions();
    expect({
      opened: opened['"pi.live"'],
      unchanged: opened,
      answered: answered['"pi.live"'],
    }).toStrictEqual({ opened: 1, unchanged: before, answered: 3 });
  });

  // Its code step called the code tool by its earlier name (`executeCode`),
  // which this code doesn't read as code: the reply shows no step, its
  // result stays under that call, which a page shows only under its step
  // (web chat/thread/thread-rows.ts `rowsOf`), and every word is as it was.
  it("opens with every question and answer as written, the script it ran under the code tool's earlier name shown as no step", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const asking = await chatOf(userId);
    await restoreFixture(settledOnPi14, asking);
    const session = chatSession(env, {
      workspaceId: asking.id,
      chatId: chatIdSchema.parse(asking.chat.id),
    });
    await activeTurnIn(session);
    const follow = await followedChat(session, userId);
    const messages = await vi.waitFor(
      () => {
        const shown = follow.messages();
        expect(shown.length).toBeGreaterThan(4);
        return shown;
      },
      { timeout: 15_000, interval: 50 }
    );
    expect(
      messages.map((message) => {
        if (message.role === "assistant") {
          const { role, text, code, end } = message;
          return { role, text, code, end };
        }
        if (message.role === "result") {
          const { role, callId, failed } = message;
          return { role, callId, failed };
        }
        return { role: message.role, text: message.text };
      })
    ).toStrictEqual([
      { role: "user", text: "Hello?" },
      { role: "assistant", text: "Hello from Pi 1.4.", code: [], end: "done" },
      { role: "user", text: "What is six times seven?" },
      { role: "assistant", text: "", code: [], end: "done" },
      {
        role: "result",
        callId: "call_a07a9fbf-82b0-49ca-b0dd-4d345de011f8",
        failed: false,
      },
      { role: "assistant", text: "It is 42.", code: [], end: "done" },
    ]);
  });
});

describe("what a question's entry keeps", () => {
  it("shows its files and what it built though its recall's call is of a shape this code doesn't write", () => {
    const built = { plan: "call_plan", app: { id: "app-1", name: "Depot" } };

    expect({
      unknownRecall: questionDataOf({
        files: ["file-1", "file-2"],
        built,
        recall: { code: "await tools.brainRecall({ query })" },
      }),
      unknownBuilt: questionDataOf({
        files: ["file-1"],
        built: { plan: 7 },
        recall: {
          runId: "run-1",
          callId: "call-1",
          query: "q",
          status: "completed",
        },
      }),
      none: questionDataOf("not an object"),
    }).toStrictEqual({
      unknownRecall: { files: ["file-1", "file-2"], built },
      unknownBuilt: {
        files: ["file-1"],
        recall: {
          runId: "run-1",
          callId: "call-1",
          query: "q",
          status: "completed",
        },
      },
      none: { files: [] },
    });
  });
});

describe("a call to an object (callObject)", () => {
  // An answer handed back with its disposer on holds the call it came
  // from open once an object returns it on from a method of its own, and
  // its caller's invocation with it (packages/shared/src/rpc-answers.ts).
  it("hands an answer back as data, its own disposer called once and taken off, and everything else as it is", async () => {
    let disposed = 0;
    const answer = Object.defineProperty({ kind: "question" }, Symbol.dispose, {
      value: () => {
        disposed += 1;
      },
      configurable: true,
    });
    /** A live handle of the caller's own: its disposer is its class's. */
    class Handle {
      disposed = 0;

      [Symbol.dispose](): void {
        this.disposed += 1;
      }
    }
    const handle = new Handle();
    const response = new Response("its body");

    const handed = await callObject(async () => await Promise.resolve(answer));
    const others = {
      nothing: await callObject(async () => await Promise.resolve(null)),
      number: await callObject(async () => await Promise.resolve(7)),
      text: await callObject(async () => await Promise.resolve("seven")),
      response: await callObject(async () => await Promise.resolve(response)),
      handle: await callObject(async () => await Promise.resolve(handle)),
    };

    expect({
      handed,
      ownDisposer: Object.hasOwn(handed, Symbol.dispose),
      disposed,
      others: {
        ...others,
        response: others.response === response,
        body: await response.text(),
        handle: others.handle === handle,
      },
      handleDisposed: handle.disposed,
    }).toStrictEqual({
      handed: { kind: "question" },
      ownDisposer: false,
      disposed: 1,
      others: {
        nothing: null,
        number: 7,
        text: "seven",
        response: true,
        body: "its body",
        handle: true,
      },
      handleDisposed: 0,
    });
  });

  it("retries a call whose object reset, or reset for holding its calls too long, and nothing else the platform marks overloaded", async () => {
    const overrun =
      "A call to blockConcurrencyWhile() in a Durable Object waited for too long. The call was canceled and the Durable Object was reset.";
    expect({
      reset: await attemptsAfter(
        platformError("Durable Object reset because its code was updated.", {
          durableObjectReset: true,
        })
      ),
      overloaded: await attemptsAfter(
        platformError(
          "Durable Object is overloaded. Too many requests queued.",
          {
            overloaded: true,
          }
        )
      ),
      overrun: await attemptsAfter(
        platformError(overrun, { durableObjectReset: true, overloaded: true })
      ),
      lostConnection: await attemptsAfter(
        platformError("Network connection lost.", { retryable: true })
      ),
      otherOverloadedReset: await attemptsAfter(
        platformError(
          "Durable Object's isolate exceeded its memory limit and was reset.",
          {
            durableObjectReset: true,
            overloaded: true,
          }
        )
      ),
    }).toStrictEqual({
      reset: 2,
      overloaded: 1,
      overrun: 2,
      lostConnection: 2,
      otherOverloadedReset: 1,
    });
  });
});
