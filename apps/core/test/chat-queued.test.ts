import type { StorageWrite } from "@earendil-works/pi-durable";
import { applyPartial } from "@grasp-os/shared/chat";
import type {
  ChatMessage,
  ChatPartial,
  ChatUpdate,
} from "@grasp-os/shared/chat";
import { chatIdSchema } from "@grasp-os/shared/ids";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { AgentConversation } from "../src/agent-conversation.ts";
import { chatAgentId } from "../src/agent-scope.ts";
import { ChatCodeRuns } from "../src/chat-code-runs.ts";
import { piTablePrefix } from "../src/chat-entries.ts";
import { personalWorkspaceId } from "../src/chats-rpc.ts";
import { chatSession, workspace } from "../src/durable-objects.ts";
import {
  chatObjectOf,
  chatOf,
  conversationIn,
  model,
  pausedReply,
  queueIn,
  says,
  transcript,
  transcriptIn,
} from "./agent-chat.ts";
import { withMembershipReads } from "./agent-code-runs.ts";
import { allEvents } from "./audit-events.ts";
import { withHostedHarness } from "./chat-harness-host.ts";
import type { HostGates } from "./chat-harness-host.ts";
import { mockIdp } from "./idp.ts";
import { fakeProvider, fakeProviderFor } from "./model-provider.ts";
import { turnRecordsOf } from "./model-usage.ts";
import { signedInApi, signedInWithRole } from "./sign-in.ts";
import { startedChat } from "./started-chats.ts";

// A question sent while the chat's agent works on another is queued into
// that turn (chat-harness.ts `queueQuestion`), in pi's own queue, as Claude Code,
// Codex and T3 Code take a message mid-turn. The ways it can fail: a
// question refused, lost or answered twice (an eviction with it queued, a
// call sent again); answered out of order; a watcher (another tab) not
// seeing it queued; Stop answering it anyway; Send now leaving it queued.

const idp = mockIdp();

const slow = { timeout: 60_000 };

type Person = Awaited<ReturnType<typeof signedInApi>>;

/**
 * Whether `message` is the recall before a question (turn-recall.ts): a
 * step every turn shows, which these tests leave aside.
 */
const ofRecall = (message: ChatMessage): boolean =>
  (message.role === "result" && message.callId.startsWith("recall_")) ||
  (message.role === "assistant" &&
    message.text === "" &&
    message.tools.length > 0 &&
    message.tools.every(({ callId }) => callId.startsWith("recall_")));

/** Follows a chat as a tab does, keeping every update. */
const follow = async (person: Person, chatId: string) => {
  const updates: ChatUpdate[] = [];
  // Put together as the page does.
  let partial: ChatPartial | null = null;
  // Who waits for an update that makes `test` true (`until`).
  const waiting = new Set<{ test: () => boolean; told: () => void }>();
  await person.api.chats.watch(chatId, null, (update) => {
    updates.push(update);
    partial = applyPartial(partial, update.partial);
    for (const waiter of waiting) {
      if (waiter.test()) {
        waiting.delete(waiter);
        waiter.told();
      }
    }
  });
  const last = () => updates.at(-1);
  return {
    /** Once what the tab was pushed makes `test` true: now, or at the push that does. */
    until: async (test: () => boolean): Promise<void> => {
      if (test()) {
        return;
      }
      const pushed = Promise.withResolvers<null>();
      waiting.add({
        test,
        told: () => {
          pushed.resolve(null);
        },
      });
      await pushed.promise;
    },
    /** What the person reads: each question and answer, by role and text. */
    shown: () =>
      updates
        .flatMap(({ messages }) => messages)
        .filter((message) => !ofRecall(message))
        .flatMap((message) =>
          message.role === "user" || message.role === "assistant"
            ? [{ role: message.role, text: message.text }]
            : []
        ),
    /** The questions it shows queued now, by their words. */
    queued: () => (last()?.queued ?? []).map(({ text }) => text),
    /** The keys of the questions it shows, in order. */
    ids: () => ({
      asked: updates
        .flatMap(({ messages }) => messages)
        .flatMap((message) => (message.role === "user" ? [message.key] : [])),
    }),
    running: () => last()?.running ?? false,
    /** How its last turn ended short, and whether the chat keeps what a stop handed back. */
    ended: () => ({
      stopped: last()?.stopped ?? null,
      handedBack: last()?.handedBack === true,
    }),
    /** The answer being written, as far as it got. */
    writing: () => partial?.text,
  };
};
type Follower = Awaited<ReturnType<typeof follow>>;

/** The questions a follower shows, by their words. */
const asked = (follower: Follower): string[] =>
  follower.shown().flatMap(({ role, text }) => (role === "user" ? [text] : []));

/** Waits until the follower's chat has ended its turn with an answer. */
const settled = async (follower: Follower) => {
  await vi.waitFor(
    () => {
      expect(follower.running()).toBeFalsy();
      expect(follower.shown().at(-1)?.role).toBe("assistant");
    },
    { timeout: 20_000 }
  );
};

/** How many answers of `personId`'s chat `chatId` were noted for their Brain. */
const notedFor = async (personId: string, chatId: string): Promise<number> => {
  const logged = await allEvents();
  return logged.filter(
    ({ action, target }) =>
      action === "chat.turn_noted" &&
      target?.id.startsWith(`${personId}/${chatId}`) === true
  ).length;
};

/** Whether `batches` keep where a stop dropped questions (chat-harness.ts `droppedKind`). */
const keepsDropped = (batches: readonly (readonly StorageWrite[])[]): boolean =>
  batches.some((writes) =>
    writes.some(
      (write) => write.type === "entry" && write.value.kind === "grasp.dropped"
    )
  );

/** Whether `batches` settle a turn, keeping what its Brain is owed (chat-harness.ts `CaptureDoc`). */
const settles = (batches: readonly (readonly StorageWrite[])[]): boolean =>
  batches.some((writes) =>
    writes.some(
      (write) =>
        write.type === "document.create" &&
        write.record.kind === "grasp.capture" &&
        // A turn's own, not that of an answer a question queued into it
        // followed (`ChatHarness.#keep`).
        write.record.key?.includes(":") === false
    )
  );

/** Whether `batches` keep a stop of its person's (chat-harness.ts `stoppedKind`). */
const keepsStop = (batches: readonly (readonly StorageWrite[])[]): boolean =>
  batches.some((writes) =>
    writes.some(
      (write) => write.type === "entry" && write.value.kind === "grasp.stopped"
    )
  );

/** The chat's turn records `batches` store whole (chat-harness.ts `TurnDoc`). */
const turnsIn = (batches: readonly (readonly StorageWrite[])[]) =>
  batches.flatMap((writes) =>
    writes.flatMap((write) =>
      write.type === "document.change" &&
      write.content.kind === "base" &&
      typeof write.content.value.phase === "string"
        ? [write.content.value]
        : []
    )
  );

/** Whether `batches` keep the turn's Stop, before its queue is ended. */
const stopKept = (batches: readonly (readonly StorageWrite[])[]): boolean =>
  turnsIn(batches).some(
    ({ phase, queueEnded }) => phase === "stopping" && queueEnded === false
  );

/** Whether `batches` settle the turn (chat-harness.ts `TurnDoc`). */
const endsTurn = (batches: readonly (readonly StorageWrite[])[]): boolean =>
  turnsIn(batches).some(({ phase }) => phase === "ended");

/** Whether `batches` ask pi's run to stop (`Conversation.abort`). */
const runStopped = (batches: readonly (readonly StorageWrite[])[]): boolean =>
  batches.some((writes) =>
    writes.some(
      (write) =>
        write.type === "task" &&
        JSON.stringify(write.value).includes('"abortRequested":true')
    )
  );

/** Whether `batches` withdraw the question `ids[index]` queued into the turn, unanswered. */
const withdrawn =
  (index: number) =>
  (
    batches: readonly (readonly StorageWrite[])[],
    ids: readonly string[]
  ): boolean =>
    batches.some((writes) =>
      writes.some(
        (write) =>
          write.type === "submission" &&
          write.value.requestId?.endsWith(`:${ids[index] ?? ""}`) === true &&
          write.value.status === "unanswered"
      )
    );

/** Whether `batches` end the question that started turn `turnId` unanswered, as pi ends a stopped run. */
const answeredNot = (
  batches: readonly (readonly StorageWrite[])[],
  turnId: string
): boolean =>
  batches.some((writes) =>
    writes.some(
      (write) =>
        write.type === "submission" &&
        write.value.requestId === turnId &&
        write.value.status === "unanswered"
    )
  );

/** How many lines for dropped questions, and stops of its person's, the chat keeps. */
const entriesIn = (sql: SqlStorage) => {
  const count = (kind: string) =>
    sql
      .exec<{ kept: number }>(
        `SELECT count(*) AS kept FROM ${piTablePrefix}entries WHERE json_extract(record, '$.kind') = ?`,
        kind
      )
      .one().kept;
  return { lines: count("grasp.dropped"), stops: count("grasp.stopped") };
};

/** Whether `batches` place what pi holds queued, as Send now's continue does. */
const continues = (batches: readonly (readonly StorageWrite[])[]): boolean =>
  batches.some((writes) =>
    writes.some(
      (write) => write.type === "submission" && write.value.type === "continue"
    )
  );

/**
 * What chat `chatId` said, as a chat app's delivery reads it a pass after
 * the other (`AgentConversation.said`): each pass's answers, whether its
 * last question went unanswered, and whether a stop dropped questions
 * there, whose line it ends with.
 */
const passesOf = async (
  stub: Awaited<ReturnType<typeof chatOf>>["stub"],
  chatId: string
) =>
  await runInDurableObject(chatObjectOf(stub, chatId), async (instance) => {
    const conversation = conversationIn(instance);
    const last = await conversation.transcript.lastId();
    const passes: {
      answers: string[];
      unanswered: boolean;
      dropped: boolean;
    }[] = [];
    let after = 0;
    while (after < last) {
      // oxlint-disable-next-line no-await-in-loop -- a pass after the other
      const said = await conversation.said(after, last, true);
      passes.push({
        answers: said.answers.map(({ text }) => text),
        unanswered: said.unanswered,
        dropped: said.dropped,
      });
      if (said.through <= after) {
        break;
      }
      after = said.through;
    }
    return passes;
  });

/** Restarts `stub`'s object, as an eviction or a deploy does, mid-call. */
const restart = async (
  stub: ReturnType<typeof chatSession> | ReturnType<typeof workspace>
): Promise<void> => {
  await runInDurableObject(stub, (_instance, state) => {
    state.abort("Restarted by the test");
  }).catch(() => {
    // Aborting fails the call that aborted: that is the restart.
  });
};

/** The chat's messages as its own object keeps them: each role, and how it stopped. */
const keptOf = async (
  stub: Awaited<ReturnType<typeof chatOf>>["stub"],
  chatId: string
): Promise<string[]> => {
  const kept = await transcript(stub, chatId);
  return kept.map((message) =>
    message.role === "assistant"
      ? `${message.role}:${message.stopReason}`
      : message.role
  );
};

describe("a question sent while the agent answers", slow, () => {
  it("is shown queued to every watcher, then answered after the answer under way, in the same turn", async () => {
    const ann = await signedInApi(idp, "user");
    const first = pausedReply(says("Paris."), 2);
    const provider = await fakeProvider(first.reply, says("Berlin."));
    const chat = await startedChat(ann, "Capitals");
    const tab = await follow(ann, chat.id);
    const otherTab = await follow(ann, chat.id);
    try {
      // Each sent with the page's key, which it knows each question by.
      const france = crypto.randomUUID();
      const germany = crypto.randomUUID();
      await ann.api.chats.send(chat.id, {
        key: france,
        text: "France?",
        model,
      });
      await vi.waitFor(
        () => {
          expect(provider.requests).toHaveLength(1);
        },
        { timeout: 10_000 }
      );
      // Taken at once, while the first answer is still being written.
      await ann.api.chats.send(chat.id, {
        key: germany,
        text: "Germany?",
        model,
      });
      await vi.waitFor(() => {
        expect([tab.queued(), otherTab.queued()]).toStrictEqual([
          ["Germany?"],
          ["Germany?"],
        ]);
      });
      first.release();
      await settled(tab);
      await settled(otherTab);
      const [record] = await turnRecordsOf(chat.id, 1);
      const inOrder = [
        { role: "user", text: "France?" },
        { role: "assistant", text: "Paris." },
        { role: "user", text: "Germany?" },
        { role: "assistant", text: "Berlin." },
      ];
      expect({
        tab: tab.shown(),
        otherTab: otherTab.shown(),
        queued: [tab.queued(), otherTab.queued()],
        // The second request reads the first answer, then the question.
        secondAsked: JSON.stringify(provider.requests[1]?.body).includes(
          "Germany?"
        ),
        requests: provider.requests.length,
        // One turn took both: its record says so.
        record: { outcome: record?.outcome, queued: record?.queued },
        // Each question kept with its own key, the queued one too.
        asked: tab.ids().asked,
      }).toStrictEqual({
        tab: inOrder,
        otherTab: inOrder,
        queued: [[], []],
        secondAsked: true,
        requests: 2,
        record: { outcome: "answered", queued: 1 },
        asked: [france, germany],
      });
      // Each question answered is noted for the person's Brain, as two
      // turns' would be.
      await vi.waitFor(
        async () => {
          await expect(notedFor(ann.userId, chat.id)).resolves.toBe(2);
        },
        { timeout: 10_000 }
      );
    } finally {
      first.release();
    }
  });

  it("keeps its own key when a question sent after it is queued first", async () => {
    const ann = await signedInApi(idp, "user");
    const first = pausedReply(says("Paris."), 2);
    const provider = await fakeProvider(
      first.reply,
      says("Madrid."),
      says("Berlin.")
    );
    const chat = await startedChat(ann, "Overtaken");
    const tab = await follow(ann, chat.id);
    // Germany's call to the chat's object is held on its way, so Spain,
    // sent after it from another tab, reaches the agent first. Told by
    // flags, never a promise: the chat's object runs in its own context.
    const germanyCall = { reached: false, held: true };
    // oxlint-disable-next-line typescript/unbound-method -- called with its object below
    const queueing = AgentConversation.prototype.queueQuestion;
    const queueQuestion = vi
      .spyOn(AgentConversation.prototype, "queueQuestion")
      .mockImplementation(async function queueQuestion(
        this: AgentConversation,
        turnId,
        question
      ) {
        if (question.text === "Germany?") {
          germanyCall.reached = true;
          while (germanyCall.held) {
            // oxlint-disable-next-line no-await-in-loop -- until let go
            await scheduler.wait(10);
          }
        }
        return await queueing.call(this, turnId, question);
      });
    try {
      const [france, germany, spain] = [
        crypto.randomUUID(),
        crypto.randomUUID(),
        crypto.randomUUID(),
      ];
      await ann.api.chats.send(chat.id, {
        key: france,
        text: "France?",
        model,
      });
      await vi.waitFor(
        () => {
          expect(provider.requests).toHaveLength(1);
        },
        { timeout: 10_000 }
      );
      const second = ann.api.chats.send(chat.id, {
        key: germany,
        text: "Germany?",
        model,
      });
      await vi.waitFor(() => {
        expect(germanyCall.reached).toBeTruthy();
      });
      await ann.api.chats.send(chat.id, { key: spain, text: "Spain?", model });
      await vi.waitFor(() => {
        expect(tab.queued()).toStrictEqual(["Spain?"]);
      });
      germanyCall.held = false;
      await second;
      await vi.waitFor(() => {
        expect(tab.queued()).toStrictEqual(["Spain?", "Germany?"]);
      });
      first.release();
      await settled(tab);
      // Read again from what the chat keeps, as a reload does.
      const reloaded = await follow(ann, chat.id);
      await vi.waitFor(() => {
        expect(asked(reloaded)).toHaveLength(3);
      });
      expect({
        tab: { asked: asked(tab), keys: tab.ids().asked },
        reloaded: { asked: asked(reloaded), keys: reloaded.ids().asked },
      }).toStrictEqual({
        tab: {
          asked: ["France?", "Spain?", "Germany?"],
          keys: [france, spain, germany],
        },
        reloaded: {
          asked: ["France?", "Spain?", "Germany?"],
          keys: [france, spain, germany],
        },
      });
    } finally {
      germanyCall.held = false;
      first.release();
      queueQuestion.mockRestore();
    }
  });

  it("is queued when it comes while the first is still being prepared, and answered after it", async () => {
    const ann = await signedInApi(idp, "user");
    const paris = pausedReply(says("Paris."), 2);
    const provider = await fakeProvider(
      says("Hello."),
      paris.reply,
      says("Berlin.")
    );
    const chat = await startedChat(ann, "Preparing");
    const tab = await follow(ann, chat.id);
    await ann.api.chats.send(chat.id, { text: "Hi?", model });
    await settled(tab);
    // The next question is held on its way to pi, at its setup's check of
    // its person (the second read of them: the press's own check is the
    // first), until the second question is being taken into it (that
    // one's check of the person, the third); and its answer until the
    // second is taken, so it can't end first. The hold is let go of from
    // the chat's object, where it waits: a promise the test settled would
    // carry the test's context into the object's.
    const taking = Promise.withResolvers<boolean>();
    const now = { preparing: false, askedMeanwhile: -1 };
    await withMembershipReads(
      chatSession(env, {
        workspaceId: personalWorkspaceId(ann.userId),
        chatId: chatIdSchema.parse(chat.id),
      }),
      async (read) => {
        if (read === 2) {
          now.preparing = true;
          await taking.promise;
        } else if (read === 3) {
          now.askedMeanwhile = provider.requests.length;
          taking.resolve(true);
        }
      },
      async () => {
        const first = ann.api.chats.send(chat.id, { text: "France?", model });
        await vi.waitFor(
          () => {
            expect(now.preparing).toBeTruthy();
          },
          { timeout: 10_000 }
        );
        await ann.api.chats.send(chat.id, { text: "Germany?", model });
        await first;
      }
    );
    paris.release();
    await vi.waitFor(() => {
      expect(tab.shown()).toHaveLength(6);
    });
    await settled(tab);
    const records = await turnRecordsOf(chat.id, 2);
    expect({
      askedMeanwhile: now.askedMeanwhile,
      shown: tab.shown(),
      records: records.map(({ queued }) => queued),
    }).toStrictEqual({
      askedMeanwhile: 1,
      shown: [
        { role: "user", text: "Hi?" },
        { role: "assistant", text: "Hello." },
        { role: "user", text: "France?" },
        { role: "assistant", text: "Paris." },
        { role: "user", text: "Germany?" },
        { role: "assistant", text: "Berlin." },
      ],
      // One turn took both.
      records: [0, 1],
    });
  });

  it.each([
    ["the person's own Stop", 1],
    ["two boxes on the chat pressing Stop at once", 2],
  ])(
    "comes back from %s of the answer being asked for once, kept by the chat for the one box that takes it",
    async (_, presses) => {
      const ann = await signedInApi(idp, "user");
      const provider = await fakeProvider({ hang: true }, says("Never."));
      const chat = await startedChat(ann, "Stopped");
      const tab = await follow(ann, chat.id);
      await ann.api.chats.send(chat.id, { text: "First?", model });
      await vi.waitFor(
        () => {
          expect(provider.requests).toHaveLength(1);
        },
        { timeout: 10_000 }
      );
      await ann.api.chats.send(chat.id, { text: "Second?", model });
      await tab.until(() => tab.queued().includes("Second?"));

      // The model's request is still on its way as the person stops: the
      // turn's own wrap-up, finding the queue as the run stops, ends it too.
      const stopped = await Promise.all(
        Array.from({ length: presses }, async () => {
          await ann.api.chats.cancel(chat.id);
        })
      );
      // The push that follows the stop says the chat keeps it.
      await tab.until(() => tab.ended().handedBack);
      await settled(tab);
      const [record] = await turnRecordsOf(chat.id, 1);
      const taken = await Promise.all([
        ann.api.chats.takeHandedBack(chat.id),
        ann.api.chats.takeHandedBack(chat.id),
      ]);
      const { messages } = await ann.api.chats.history(
        chat.id,
        Number.MAX_SAFE_INTEGER
      );
      expect({
        stopped: stopped.length,
        taken: taken.toSorted((a, b) => a.length - b.length),
        // Taken: a reload finds nothing more.
        again: await ann.api.chats.takeHandedBack(chat.id),
        // Where the stop dropped it shows nothing, as it goes nor reloaded.
        shown: tab.shown().map(({ role }) => role),
        reloaded: messages.map(({ role }) => role),
        queued: tab.queued(),
        requests: provider.requests.length,
        record: { outcome: record?.outcome, queued: record?.queued },
      }).toStrictEqual({
        stopped: presses,
        taken: [[], ["Second?"]],
        again: [],
        shown: ["user", "assistant"],
        // The question, its recall step, and the stopped answer.
        reloaded: ["user", "assistant", "result", "assistant"],
        queued: [],
        // Nothing asked after the stop, by the turn's end.
        requests: 1,
        record: { outcome: "cancelled", queued: 0 },
      });
    }
  );

  it.each([
    ["before", "stop"],
    ["after", "sendNow"],
  ] as const)(
    "comes back once from the person's Stop pressed as Send now %s it goes, never asked",
    async (_, first) => {
      const { userId } = await signedInWithRole(idp, "user");
      const chat = await chatOf(userId, { hang: true }, says("Never."));
      const question = "Just the gist.";
      const seen = await withHostedHarness(
        chatObjectOf(chat.stub, chat.chat.id),
        chat.personId,
        {},
        async (hosted) => {
          const turn = await hosted.request("Tell me all.");
          const running = hosted.harness().run(turn);
          await vi.waitFor(
            () => {
              expect(chat.provider.requests).toHaveLength(1);
            },
            { timeout: 10_000 }
          );
          await hosted.harness().queueQuestion(turn.turnId, {
            id: crypto.randomUUID(),
            text: question,
            files: [],
          });
          // Both pressed before either is answered, in the order named.
          const stop = async () => {
            await hosted.harness().abort(turn.turnId);
          };
          const sendNow = async () => {
            await hosted.harness().sendNow(turn.turnId);
          };
          await (first === "stop"
            ? Promise.all([stop(), sendNow()])
            : Promise.all([sendNow(), stop()]));
          const end = await running;
          await hosted.settled();
          return { outcome: end.outcome, dropped: hosted.dropped() };
        }
      );
      const said = await transcriptIn(chatObjectOf(chat.stub, chat.chat.id));

      expect({
        ...seen,
        asked: said.some(
          (message) =>
            message.role === "user" &&
            JSON.stringify(message.content).includes(question)
        ),
        requests: chat.provider.requests.length,
      }).toStrictEqual({
        outcome: "cancelled",
        dropped: [question],
        asked: false,
        requests: 1,
      });
    }
  );

  it("comes back once, the line for it right after the stopped answer, when the chat's object restarts as its person's Stop is kept", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const next = `Here is the gist, ${crypto.randomUUID()}.`;
    const chat = await chatOf(userId, { hang: true }, says(next));
    const question = "Just the gist.";
    const gates: HostGates = {};
    const seen = await withHostedHarness(
      chatObjectOf(chat.stub, chat.chat.id),
      chat.personId,
      gates,
      async (hosted) => {
        const turn = await hosted.request("Tell me all.");
        const running = (async () => {
          try {
            await hosted.harness().run(turn);
          } catch {
            // Cut short by the restart.
          }
        })();
        await vi.waitFor(
          () => {
            expect(chat.provider.requests).toHaveLength(1);
          },
          { timeout: 10_000 }
        );
        await hosted.harness().queueQuestion(turn.turnId, {
          id: crypto.randomUUID(),
          text: question,
          files: [],
        });
        // Its person's Stop is kept (chat-harness.ts `TurnDoc`); the object
        // restarts before it reaches pi.
        let cut = false;
        gates.stored = () => {
          if (!cut) {
            cut = true;
            throw new Error("The object restarted");
          }
        };
        try {
          await hosted.harness().abort(turn.turnId);
        } catch {
          // Cut short by the restart.
        }
        gates.stored = undefined;
        // Held as the stop, set up again, keeps where it dropped the
        // question: whatever the chat does meanwhile settles nothing.
        const keeping = Promise.withResolvers<null>();
        const kept = Promise.withResolvers<null>();
        // Let go should the test fail first, so nothing hangs.
        onTestFinished(() => {
          kept.resolve(null);
        });
        gates.committing = async (batches) => {
          if (keepsDropped(batches)) {
            keeping.resolve(null);
            await kept.promise;
          }
        };
        const reopening = hosted.reopen();
        await keeping.promise;
        await hosted.settled();
        const settledBefore = hosted.records().length;
        kept.resolve(null);
        await reopening;
        await hosted.settled();
        await running;
        // Asked after: answered after where the stop dropped it.
        await hosted.harness().run(await hosted.request("And now?"));
        await hosted.settled();
        return {
          cut,
          settledBefore,
          dropped: hosted.dropped(),
          outcomes: hosted.records().map(({ outcome }) => outcome),
        };
      }
    );

    expect({
      ...seen,
      passes: await passesOf(chat.stub, chat.chat.id),
    }).toStrictEqual({
      cut: true,
      settledBefore: 0,
      dropped: [question],
      outcomes: ["cancelled", "answered"],
      passes: [
        { answers: [""], unanswered: true, dropped: true },
        { answers: [next], unanswered: false, dropped: false },
      ],
    });
  });

  it("comes back once, the turn settling only after the line for it is kept, when its person stops it as it wraps up, a follow-up's answer under way and another queued behind it", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const chat = await chatOf(userId, says("First."), { hang: true });
    const following = "And the second part?";
    const behind = "And the third?";
    // The turn's check as it wraps up (agent-builds.ts `turnCheck`), held.
    const checking = Promise.withResolvers<null>();
    const checked = Promise.withResolvers<null>();
    // Let go should the test fail first, so nothing hangs.
    onTestFinished(() => {
      checked.resolve(null);
    });
    const events: string[] = [];
    const gates: HostGates = {
      committing: async (batches) => {
        if (keepsDropped(batches)) {
          events.push("line");
        }
        if (settles(batches)) {
          events.push("settled");
        }
        await Promise.resolve();
      },
    };
    const seen = await withHostedHarness(
      chatObjectOf(chat.stub, chat.chat.id),
      chat.personId,
      gates,
      async (hosted) => {
        const { conversation } = hosted;
        const worked = conversation.turnWorked.bind(conversation);
        conversation.turnWorked = async (...args) => {
          checking.resolve(null);
          await checked.promise;
          return await worked(...args);
        };
        onTestFinished(() => {
          Reflect.deleteProperty(conversation, "turnWorked");
        });
        const turn = await hosted.request("Tell me all.");
        const running = hosted.harness().run(turn);
        await checking.promise;
        await hosted.harness().queueQuestion(turn.turnId, {
          id: crypto.randomUUID(),
          text: following,
          files: [],
        });
        // The follow-up's own answer, asked in the turn, never ends.
        await vi.waitFor(
          () => {
            expect(chat.provider.requests).toHaveLength(2);
          },
          { timeout: 10_000 }
        );
        await hosted.harness().queueQuestion(turn.turnId, {
          id: crypto.randomUUID(),
          text: behind,
          files: [],
        });
        await hosted.harness().abort(turn.turnId);
        checked.resolve(null);
        const end = await running;
        await hosted.settled();
        return { outcome: end.outcome, dropped: hosted.dropped() };
      }
    );

    expect({
      ...seen,
      events,
      passes: await passesOf(chat.stub, chat.chat.id),
    }).toStrictEqual({
      outcome: "cancelled",
      dropped: [behind],
      events: ["line", "settled"],
      passes: [{ answers: ["First.", ""], unanswered: true, dropped: true }],
    });
  });

  it("is handed back, and never asked in the next question's turn, when the turn it was queued into is given up as lost", async () => {
    const ann = await signedInApi(idp, "user");
    const cut = pausedReply(says("Never."), 2);
    const provider = await fakeProvider(cut.reply, says("Here is the next."));
    const chat = await startedChat(ann, "Lost");
    const id = personalWorkspaceId(ann.userId);
    const session = () =>
      chatSession(env, {
        workspaceId: id,
        chatId: chatIdSchema.parse(chat.id),
      });
    try {
      await ann.api.chats.send(chat.id, { text: "Tell me all.", model });
      await vi.waitFor(
        () => {
          expect(provider.requests).toHaveLength(1);
        },
        { timeout: 10_000 }
      );
      await ann.api.chats.send(chat.id, { text: "Just the gist.", model });
      await restart(workspace(env, id));
      await restart(session());
      // Given up on as the object woke (agent-conversation.ts `#giveUp`):
      // its next open settles the turn as lost.
      await runInDurableObject(session(), (_instance, state) => {
        state.storage.kv.put("lost", true);
      });
      await runDurableObjectAlarm(session());
      const tab = await follow(ann, chat.id);
      await vi.waitFor(
        () => {
          expect(tab.ended().handedBack).toBeTruthy();
          expect(tab.running()).toBeFalsy();
        },
        { timeout: 20_000 }
      );
      const taken = await ann.api.chats.takeHandedBack(chat.id);
      await ann.api.chats.send(chat.id, { text: "What next?", model });
      await vi.waitFor(
        () => {
          expect(tab.shown().at(-1)?.text).toBe("Here is the next.");
        },
        { timeout: 20_000 }
      );
      const said = await transcriptIn(session());
      expect({
        taken,
        asked: asked(tab),
        kept: said.some(
          (message) =>
            message.role === "user" &&
            JSON.stringify(message.content).includes("Just the gist.")
        ),
        requests: provider.requests.length,
      }).toStrictEqual({
        taken: ["Just the gist."],
        asked: ["Tell me all.", "What next?"],
        kept: false,
        requests: 2,
      });
    } finally {
      cut.release();
    }
  });

  it("is taken at once on Send now, the answer being written stopped where it was", async () => {
    const ann = await signedInApi(idp, "user");
    const first = pausedReply(says("A long answer."), 6);
    const provider = await fakeProvider(first.reply, says("Short."));
    const chat = await startedChat(ann, "Now");
    const tab = await follow(ann, chat.id);
    try {
      await ann.api.chats.send(chat.id, { text: "Tell me all.", model });
      await vi.waitFor(
        () => {
          expect(provider.requests).toHaveLength(1);
        },
        { timeout: 10_000 }
      );
      await ann.api.chats.send(chat.id, { text: "Just the gist.", model });
      await vi.waitFor(() => {
        expect(tab.queued()).toStrictEqual(["Just the gist."]);
        expect(tab.writing()).toBe("A long");
      });
      await ann.api.chats.sendNow(chat.id);
      await settled(tab);
      const [record] = await turnRecordsOf(chat.id, 1);
      expect({
        shown: tab.shown(),
        queued: tab.queued(),
        requests: provider.requests.length,
        record: { outcome: record?.outcome, queued: record?.queued },
      }).toStrictEqual({
        shown: [
          { role: "user", text: "Tell me all." },
          // Stopped where it was, never finished.
          { role: "assistant", text: "A long" },
          { role: "user", text: "Just the gist." },
          { role: "assistant", text: "Short." },
        ],
        queued: [],
        requests: 2,
        record: { outcome: "answered", queued: 1 },
      });
    } finally {
      first.release();
    }
  });

  it("is answered once when the chat's object restarts with it queued, and it is sent again", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const { id, stub, chat } = await chatOf(userId);
    const cut = pausedReply(says("Never."), 0);
    const again = pausedReply(says("First."), 2);
    const provider = await fakeProviderFor(
      [model],
      cut.reply,
      again.reply,
      says("Second.")
    );
    const session = () =>
      chatSession(env, {
        workspaceId: id,
        chatId: chatIdSchema.parse(chat.id),
      });
    // As the chat's Workspace hands its turn over (`ChatSession.run`).
    const request = {
      turnId: "turn-a",
      sentAt: Date.now(),
      scope: {
        workspaceId: id,
        agentId: chatAgentId,
        chatId: chat.id,
        personId: userId,
        via: "web",
      },
      question: { text: "First?", model, files: [] },
      shared: false,
      personal: true,
      context: { skills: [] },
    };
    const queued = { id: "question-b", text: "Second?", files: [] };
    try {
      void session()
        .run(request)
        .catch(() => "cut short");
      await vi.waitFor(
        () => {
          expect(provider.requests).toHaveLength(1);
        },
        { timeout: 10_000 }
      );
      await expect(queueIn(session(), "turn-a", queued)).resolves.toBeTruthy();
      await restart(session());
      // As its Workspace asks again once its call broke: the turn, and the
      // question it queued, sent again until the turn takes it.
      const end = session().run(request);
      await vi.waitFor(
        async () => {
          await expect(
            queueIn(session(), "turn-a", queued)
          ).resolves.toBeTruthy();
        },
        { timeout: 10_000 }
      );
      again.release();
      const ended = await end;
      expect({
        outcome: ended.outcome,
        answer: ended.answer,
        requests: provider.requests.length,
        // The question, its recall's step and the first answer; then the
        // queued question once, and its answer.
        kept: await keptOf(stub, chat.id),
      }).toStrictEqual({
        outcome: "answered",
        answer: "Second.",
        requests: 3,
        kept: [
          "user",
          "assistant:toolUse",
          "toolResult",
          "assistant:stop",
          "user",
          "assistant:stop",
        ],
      });
    } finally {
      cut.release();
      again.release();
    }
  });

  it("is answered once when the chat's object restarts as Send now stops the answer, and the turn settles", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const { id, stub, chat } = await chatOf(userId);
    const cut = pausedReply(says("Never."), 3);
    const provider = await fakeProviderFor(
      [model],
      cut.reply,
      says("Answered."),
      says("Answered.")
    );
    const session = () =>
      chatSession(env, {
        workspaceId: id,
        chatId: chatIdSchema.parse(chat.id),
      });
    const request = {
      turnId: "turn-now",
      sentAt: Date.now(),
      scope: {
        workspaceId: id,
        agentId: chatAgentId,
        chatId: chat.id,
        personId: userId,
        via: "web",
      },
      question: { text: "First?", model, files: [] },
      shared: false,
      personal: true,
      context: { skills: [] },
    };
    try {
      void session()
        .run(request)
        .catch(() => "cut short");
      await vi.waitFor(
        () => {
          expect(provider.requests).toHaveLength(1);
        },
        { timeout: 10_000 }
      );
      await expect(
        queueIn(session(), "turn-now", {
          id: "question-now",
          text: "Second?",
          files: [],
        })
      ).resolves.toBeTruthy();
      // Send now, and a restart while it stops the answer and goes on.
      const sending = session()
        .sendNow("turn-now")
        .catch(() => "cut short");
      await scheduler.wait(5);
      await restart(session());
      await sending;
      const end = await session().run(request);
      const kept = await keptOf(stub, chat.id);
      expect({
        outcome: end.outcome,
        // The queued question once, answered last.
        asked: kept.filter((role) => role === "user").length,
        last: kept.at(-1),
      }).toStrictEqual({
        outcome: "answered",
        asked: 2,
        last: "assistant:stop",
      });
    } finally {
      cut.release();
    }
  });

  it("is queued into the turn the person's object left running as it restarted", async () => {
    const ann = await signedInApi(idp, "user");
    const first = pausedReply(says("Paris."), 2);
    const provider = await fakeProvider(first.reply, says("Berlin."));
    const chat = await startedChat(ann, "Left running");
    const id = personalWorkspaceId(ann.userId);
    try {
      await ann.api.chats.send(chat.id, { text: "France?", model });
      await vi.waitFor(
        () => {
          expect(provider.requests).toHaveLength(1);
        },
        { timeout: 10_000 }
      );
      // Only the person's object restarts: the chat's goes on answering,
      // and nothing here holds the turn any more.
      await restart(workspace(env, id));
      const tab = await follow(ann, chat.id);
      await tab.until(() => tab.running());

      await ann.api.chats.send(chat.id, { text: "Germany?", model });
      await tab.until(() => tab.queued().includes("Germany?"));
      first.release();
      await settled(tab);
      const [record] = await turnRecordsOf(chat.id, 1);
      expect({
        shown: tab.shown(),
        queued: tab.queued(),
        requests: provider.requests.length,
        record: { outcome: record?.outcome, queued: record?.queued },
      }).toStrictEqual({
        shown: [
          { role: "user", text: "France?" },
          { role: "assistant", text: "Paris." },
          { role: "user", text: "Germany?" },
          { role: "assistant", text: "Berlin." },
        ],
        queued: [],
        requests: 2,
        record: { outcome: "answered", queued: 1 },
      });
    } finally {
      first.release();
    }
  });

  it("is handed back to the tab when the turn it was queued into stops on a failure nobody planned, after the chat's object restarted with it queued", async () => {
    const ann = await signedInApi(idp, "user");
    const cut = pausedReply(says("Never."), 2);
    const provider = await fakeProvider(cut.reply, says("Short."));
    const chat = await startedChat(ann, "Failed");
    const id = personalWorkspaceId(ann.userId);
    // The turn's check of what the chat may read breaks as the turn is set
    // up again: not a refusal in words, an error nobody planned for. Told
    // by a flag, never a promise: the chat's object runs in its own context.
    const breaks = { armed: false };
    // oxlint-disable-next-line typescript/unbound-method -- called with its object below
    const reading = ChatCodeRuns.prototype.runSourceRows;
    const runSourceRows = vi
      .spyOn(ChatCodeRuns.prototype, "runSourceRows")
      .mockImplementation(function runSourceRows(this: ChatCodeRuns) {
        if (
          breaks.armed &&
          (new Error("A read's caller").stack ?? "").includes("guardOf")
        ) {
          throw new Error("The chat's reads broke.");
        }
        return reading.call(this);
      });
    try {
      await ann.api.chats.send(chat.id, { text: "Tell me all.", model });
      await vi.waitFor(
        () => {
          expect(provider.requests).toHaveLength(1);
        },
        { timeout: 10_000 }
      );
      await ann.api.chats.send(chat.id, { text: "Just the gist.", model });
      // Both objects restart: nobody waits on the turn any more, and the
      // chat's object takes it up again on its own.
      await restart(workspace(env, id));
      const session = chatSession(env, {
        workspaceId: id,
        chatId: chatIdSchema.parse(chat.id),
      });
      await restart(session);
      breaks.armed = true;
      // Its heartbeat wakes it, as the platform's alarm does.
      await runDurableObjectAlarm(
        chatSession(env, {
          workspaceId: id,
          chatId: chatIdSchema.parse(chat.id),
        })
      );
      const tab = await follow(ann, chat.id);
      await vi.waitFor(
        () => {
          expect(tab.ended().handedBack).toBeTruthy();
          expect(tab.running()).toBeFalsy();
        },
        { timeout: 20_000 }
      );
      const ended = tab.ended();
      // Two boxes on the chat take at once: one gets it.
      const taken = await Promise.all([
        ann.api.chats.takeHandedBack(chat.id),
        ann.api.chats.takeHandedBack(chat.id),
      ]);
      await vi.waitFor(() => {
        expect(tab.ended().handedBack).toBeFalsy();
      });

      expect({
        ended,
        taken: taken.toSorted((a, b) => a.length - b.length),
        // Taken: a reload finds nothing more.
        again: await ann.api.chats.takeHandedBack(chat.id),
        queued: tab.queued(),
        requests: provider.requests.length,
      }).toStrictEqual({
        // No reason in words to show, and what was sent meanwhile is kept
        // for the box all the same.
        ended: { stopped: null, handedBack: true },
        taken: [[], ["Just the gist."]],
        again: [],
        queued: [],
        requests: 1,
      });
    } finally {
      breaks.armed = false;
      runSourceRows.mockRestore();
      cut.release();
    }
  });

  it("is taken at once on Send now after both the person's object and the chat's restarted with it queued", async () => {
    const ann = await signedInApi(idp, "user");
    const cut = pausedReply(says("Never."), 2);
    const writing = pausedReply(says("A long answer."), 6);
    const provider = await fakeProvider(
      cut.reply,
      writing.reply,
      says("Short.")
    );
    const chat = await startedChat(ann, "Restarted");
    const id = personalWorkspaceId(ann.userId);
    try {
      await ann.api.chats.send(chat.id, { text: "Tell me all.", model });
      await vi.waitFor(
        () => {
          expect(provider.requests).toHaveLength(1);
        },
        { timeout: 10_000 }
      );
      await ann.api.chats.send(chat.id, { text: "Just the gist.", model });
      // Both objects restart: nothing waits on the turn any more, and the
      // chat's object takes it up again on its own.
      await restart(workspace(env, id));
      const session = chatSession(env, {
        workspaceId: id,
        chatId: chatIdSchema.parse(chat.id),
      });
      await restart(session);
      // Its heartbeat wakes it, as the platform's alarm does.
      await runDurableObjectAlarm(
        chatSession(env, {
          workspaceId: id,
          chatId: chatIdSchema.parse(chat.id),
        })
      );
      const tab = await follow(ann, chat.id);
      await vi.waitFor(
        () => {
          expect(provider.requests).toHaveLength(2);
          expect(tab.queued()).toStrictEqual(["Just the gist."]);
        },
        { timeout: 20_000 }
      );

      await ann.api.chats.sendNow(chat.id);
      await settled(tab);
      expect({
        last: tab.shown().slice(-2),
        queued: tab.queued(),
      }).toStrictEqual({
        last: [
          { role: "user", text: "Just the gist." },
          { role: "assistant", text: "Short." },
        ],
        queued: [],
      });
    } finally {
      cut.release();
      writing.release();
    }
  });
});

describe("a turn its person stops", slow, () => {
  it("opens to no question once the Stop comes as its own question reaches pi: one sent then is asked on its own, and nothing comes back", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const chat = await chatOf(userId, { hang: true }, says("Never."));
    const seen = await withHostedHarness(
      chatObjectOf(chat.stub, chat.chat.id),
      chat.personId,
      {},
      async (hosted) => {
        const turn = await hosted.request("Tell me all.");
        let stopping: Promise<void> | undefined;
        let joining: Promise<boolean> | undefined;
        // As its question is in pi, before anything else of the turn.
        const end = await hosted.harness().run(turn, () => {
          stopping = hosted.harness().abort(turn.turnId);
          joining = hosted.harness().queueQuestion(turn.turnId, {
            id: crypto.randomUUID(),
            text: "Just the gist.",
            files: [],
          });
        });
        await stopping;
        const joined = await joining;
        await hosted.settled();
        return {
          outcome: end.outcome,
          joined,
          dropped: hosted.dropped(),
        };
      }
    );

    expect({
      ...seen,
      kept: await keptOf(chat.stub, chat.chat.id),
    }).toStrictEqual({
      outcome: "cancelled",
      // Asked by its Workspace as a turn of its own.
      joined: false,
      dropped: [],
      // Its question, its recall step, and its stopped answer.
      kept: ["user", "assistant:toolUse", "toolResult", "assistant:aborted"],
    });
  });

  it("keeps the Stop, read back as a stopped answer, when the chat's object restarts after the stop ended the turn's queue and before the turn settled", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const next = `Here is the gist, ${crypto.randomUUID()}.`;
    const chat = await chatOf(userId, { hang: true }, says(next));
    const gates: HostGates = {};
    const seen = await withHostedHarness(
      chatObjectOf(chat.stub, chat.chat.id),
      chat.personId,
      gates,
      async (hosted) => {
        const turn = await hosted.request("Tell me all.");
        const running = (async () => {
          try {
            await hosted.harness().run(turn);
          } catch {
            // Cut short by the restart.
          }
        })();
        await vi.waitFor(
          () => {
            expect(chat.provider.requests).toHaveLength(1);
          },
          { timeout: 10_000 }
        );
        // The object restarts as the turn, its queue ended, keeps its stop.
        let cut = false;
        gates.storing = (batches) => {
          if (!cut && keepsStop(batches)) {
            cut = true;
            throw new Error("The object restarted");
          }
        };
        try {
          await hosted.harness().abort(turn.turnId);
        } catch {
          // Cut short by the restart.
        }
        await running;
        gates.storing = undefined;
        await hosted.reopen();
        await hosted.settled();
        await hosted.harness().run(await hosted.request("And now?"));
        await hosted.settled();
        return {
          cut,
          outcomes: hosted.records().map(({ outcome }) => outcome),
        };
      }
    );

    expect({
      ...seen,
      kept: await keptOf(chat.stub, chat.chat.id),
    }).toStrictEqual({
      cut: true,
      outcomes: ["cancelled", "answered"],
      kept: [
        "user",
        "assistant:toolUse",
        "toolResult",
        "assistant:aborted",
        "user",
        "assistant:toolUse",
        "toolResult",
        "assistant:stop",
      ],
    });
  });

  it("keeps the Stop of a turn set up again after its object restarted as Send now placed what was queued, the question asked in it and stopped", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const question = "Just the gist.";
    const chat = await chatOf(userId, { hang: true }, says("Never."));
    const gates: HostGates = {};
    const seen = await withHostedHarness(
      chatObjectOf(chat.stub, chat.chat.id),
      chat.personId,
      gates,
      async (hosted) => {
        const turn = await hosted.request("Tell me all.");
        const running = (async () => {
          try {
            await hosted.harness().run(turn);
          } catch {
            // Cut short by the restart.
          }
        })();
        await vi.waitFor(
          () => {
            expect(chat.provider.requests).toHaveLength(1);
          },
          { timeout: 10_000 }
        );
        await hosted.harness().queueQuestion(turn.turnId, {
          id: crypto.randomUUID(),
          text: question,
          files: [],
        });
        // Send now stops the answer; the object restarts as it places the
        // question.
        let cut = false;
        gates.storing = (batches) => {
          if (!cut && continues(batches)) {
            cut = true;
            throw new Error("The object restarted");
          }
        };
        try {
          await hosted.harness().sendNow(turn.turnId);
        } catch {
          // Cut short by the restart.
        }
        await running;
        gates.storing = undefined;
        const harness = await hosted.reopen();
        // Its person stops it as it is set up again.
        await harness.abort(turn.turnId);
        await hosted.settled();
        return {
          cut,
          outcomes: hosted.records().map(({ outcome }) => outcome),
          dropped: hosted.dropped(),
        };
      }
    );

    expect({
      ...seen,
      kept: await keptOf(chat.stub, chat.chat.id),
      requests: chat.provider.requests.length,
    }).toStrictEqual({
      cut: true,
      outcomes: ["cancelled"],
      // Placed as the turn was set up again: asked in it, and stopped.
      dropped: [],
      kept: [
        "user",
        "assistant:toolUse",
        "toolResult",
        "user",
        "assistant:aborted",
      ],
      requests: 1,
    });
  });

  it("keeps its Stop when the chat's object restarts as pi ends its stopped run, and syncs before setting the turn up again", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const next = `Here is the gist, ${crypto.randomUUID()}.`;
    const chat = await chatOf(userId, { hang: true }, says(next));
    const gates: HostGates = {};
    const seen = await withHostedHarness(
      chatObjectOf(chat.stub, chat.chat.id),
      chat.personId,
      gates,
      async (hosted) => {
        const turn = await hosted.request("Tell me all.");
        const running = hosted
          .harness()
          .run(turn)
          .catch(() => "restarted");
        await vi.waitFor(
          () => {
            expect(chat.provider.requests).toHaveLength(1);
          },
          { timeout: 10_000 }
        );
        let cut = false;
        gates.stored = (batches) => {
          if (!cut && answeredNot(batches, turn.turnId)) {
            cut = true;
            throw new Error("The object restarted");
          }
        };
        await hosted
          .harness()
          .abort(turn.turnId)
          .catch(() => "restarted");
        await running;
        await hosted.settled();
        gates.stored = undefined;
        // Opened again, the chat syncs as pi shows it, through to whether
        // it works, while its wake is still being written: before the turn
        // is set up again.
        const synced = Promise.withResolvers<null>();
        // Let go should the test fail first, so nothing hangs.
        onTestFinished(() => {
          synced.resolve(null);
        });
        gates.shown = (now) => {
          if (now.running !== undefined) {
            synced.resolve(null);
          }
        };
        gates.opened = async () => {
          await synced.promise;
        };
        await hosted.reopen();
        gates.opened = undefined;
        gates.shown = undefined;
        await hosted.settled();
        const end = await hosted
          .harness()
          .run(await hosted.request("And now?"));
        await hosted.settled();
        return {
          cut,
          dropped: hosted.dropped(),
          outcomes: hosted.records().map(({ outcome }) => outcome),
          next: end.answer,
          ...entriesIn(hosted.sql),
        };
      }
    );

    expect({
      ...seen,
      passes: await passesOf(chat.stub, chat.chat.id),
    }).toStrictEqual({
      cut: true,
      dropped: [],
      outcomes: ["cancelled", "answered"],
      next,
      lines: 0,
      stops: 1,
      passes: [
        { answers: [""], unanswered: true, dropped: false },
        { answers: [next], unanswered: false, dropped: false },
      ],
    });
  });

  it.each([
    ["as its Stop is kept", "stored", stopKept],
    ["as pi stops its run", "stored", runStopped],
    ["as the first question is withdrawn", "stored", withdrawn(0)],
    ["as the second question is withdrawn", "stored", withdrawn(1)],
    ["before the line for the questions is kept", "storing", keepsDropped],
    ["as the line for the questions is kept", "stored", keepsDropped],
    ["before it settles", "storing", settles],
  ] as const)(
    "hands back each question queued into it once, after one line and its stopped answer, and answers the next, when the chat's object restarts %s",
    async (_, gate, cutAt) => {
      const { userId } = await signedInWithRole(idp, "user");
      const next = `Here is the gist, ${crypto.randomUUID()}.`;
      const chat = await chatOf(userId, { hang: true }, says(next));
      const gates: HostGates = {};
      const seen = await withHostedHarness(
        chatObjectOf(chat.stub, chat.chat.id),
        chat.personId,
        gates,
        async (hosted) => {
          const turn = await hosted.request("Tell me all.");
          const running = hosted
            .harness()
            .run(turn)
            .catch(() => "restarted");
          await vi.waitFor(
            () => {
              expect(chat.provider.requests).toHaveLength(1);
            },
            { timeout: 10_000 }
          );
          const ids = [crypto.randomUUID(), crypto.randomUUID()];
          for (const [index, id] of ids.entries()) {
            // oxlint-disable-next-line no-await-in-loop -- in the order sent
            await hosted.harness().queueQuestion(turn.turnId, {
              id,
              text: `Question ${String(index + 1)}.`,
              files: [],
            });
          }
          let cut = false;
          gates[gate] = (batches) => {
            if (!cut && cutAt(batches, ids)) {
              cut = true;
              throw new Error("The object restarted");
            }
          };
          await hosted
            .harness()
            .abort(turn.turnId)
            .catch(() => "restarted");
          await running;
          await hosted.settled();
          gates[gate] = undefined;
          await hosted.reopen();
          await hosted.settled();
          const end = await hosted
            .harness()
            .run(await hosted.request("And now?"));
          await hosted.settled();
          return {
            cut,
            dropped: hosted.dropped(),
            outcomes: hosted.records().map(({ outcome }) => outcome),
            next: end.answer,
            active: hosted.harness().activeTurn(),
            ...entriesIn(hosted.sql),
          };
        }
      );

      expect({
        ...seen,
        passes: await passesOf(chat.stub, chat.chat.id),
        requests: chat.provider.requests.length,
      }).toStrictEqual({
        cut: true,
        dropped: ["Question 1.", "Question 2."],
        outcomes: ["cancelled", "answered"],
        next,
        active: undefined,
        lines: 1,
        stops: 1,
        passes: [
          { answers: [""], unanswered: true, dropped: true },
          { answers: [next], unanswered: false, dropped: false },
        ],
        requests: 2,
      });
    }
  );

  it("answers Send now pressed after its stop failed to end its queue at once, and hands the question back once its object opens again", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const next = `Here is the gist, ${crypto.randomUUID()}.`;
    const chat = await chatOf(userId, { hang: true }, says(next));
    const gates: HostGates = {};
    const seen = await withHostedHarness(
      chatObjectOf(chat.stub, chat.chat.id),
      chat.personId,
      gates,
      async (hosted) => {
        const turn = await hosted.request("Tell me all.");
        const running = hosted
          .harness()
          .run(turn)
          .catch(() => "restarted");
        await vi.waitFor(
          () => {
            expect(chat.provider.requests).toHaveLength(1);
          },
          { timeout: 10_000 }
        );
        await hosted.harness().queueQuestion(turn.turnId, {
          id: crypto.randomUUID(),
          text: "Just the gist.",
          files: [],
        });
        let cut = false;
        gates.storing = (batches) => {
          if (!cut && keepsDropped(batches)) {
            cut = true;
            throw new Error("The storage failed");
          }
        };
        await hosted
          .harness()
          .abort(turn.turnId)
          .catch(() => "failed");
        await running;
        // Answered at once, whether it was refused or not: never left
        // waiting on the end that failed.
        await hosted
          .harness()
          .sendNow(turn.turnId)
          .catch(() => "refused");
        await hosted.settled();
        gates.storing = undefined;
        await hosted.reopen();
        await hosted.settled();
        const end = await hosted
          .harness()
          .run(await hosted.request("And now?"));
        await hosted.settled();
        return {
          cut,
          dropped: hosted.dropped(),
          next: end.answer,
          ...entriesIn(hosted.sql),
        };
      }
    );

    expect({ ...seen, requests: chat.provider.requests.length }).toStrictEqual({
      cut: true,
      dropped: ["Just the gist."],
      next,
      lines: 1,
      stops: 1,
      requests: 2,
    });
  });

  it("ends as failed when its person stops it as its failure settles it, and the next question is answered", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const chat = await chatOf(userId, { status: 500 }, says("Next."));
    const settling = Promise.withResolvers<null>();
    const settle = Promise.withResolvers<null>();
    // Let go should the test fail first, so nothing hangs.
    onTestFinished(() => {
      settle.resolve(null);
    });
    let held = false;
    const gates: HostGates = {
      committing: async (batches) => {
        if (!held && endsTurn(batches)) {
          held = true;
          settling.resolve(null);
          await settle.promise;
        }
      },
    };
    const seen = await withHostedHarness(
      chatObjectOf(chat.stub, chat.chat.id),
      chat.personId,
      gates,
      async (hosted) => {
        const turn = await hosted.request("Tell me all.");
        const running = hosted.harness().run(turn);
        await settling.promise;
        const stopping = hosted.harness().abort(turn.turnId);
        settle.resolve(null);
        await stopping;
        const end = await running;
        await hosted.settled();
        const next = await hosted
          .harness()
          .run(await hosted.request("And now?"));
        await hosted.settled();
        return {
          outcome: end.outcome,
          next: next.answer,
          outcomes: hosted.records().map(({ outcome }) => outcome),
          ...entriesIn(hosted.sql),
        };
      }
    );

    expect(seen).toStrictEqual({
      outcome: "failed",
      next: "Next.",
      outcomes: ["failed", "answered"],
      lines: 0,
      stops: 0,
    });
  });

  it("hands back a question queued behind a turn whose run fails as the Stop is pressed, and asks nothing more", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const chat = await chatOf(userId, { hang: true });
    const seen = await withHostedHarness(
      chatObjectOf(chat.stub, chat.chat.id),
      chat.personId,
      {},
      async (hosted) => {
        const turn = await hosted.request("Tell me all.");
        const running = hosted.harness().run(turn);
        await vi.waitFor(
          () => {
            expect(chat.provider.requests).toHaveLength(1);
          },
          { timeout: 10_000 }
        );
        await hosted.harness().queueQuestion(turn.turnId, {
          id: crypto.randomUUID(),
          text: "Just the gist.",
          files: [],
        });
        await hosted.harness().abort(turn.turnId);
        const end = await running;
        await hosted.settled();
        return { outcome: end.outcome, dropped: hosted.dropped() };
      }
    );

    expect({ ...seen, requests: chat.provider.requests.length }).toStrictEqual({
      outcome: "cancelled",
      dropped: ["Just the gist."],
      requests: 1,
    });
  });

  it("goes on, a question still joining it, when a Stop names another turn", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const chat = await chatOf(userId, { hang: true });
    const seen = await withHostedHarness(
      chatObjectOf(chat.stub, chat.chat.id),
      chat.personId,
      {},
      async (hosted) => {
        const turn = await hosted.request("Tell me all.");
        const running = hosted.harness().run(turn);
        await vi.waitFor(
          () => {
            expect(chat.provider.requests).toHaveLength(1);
          },
          { timeout: 10_000 }
        );
        await hosted.harness().abort(crypto.randomUUID());
        const after = {
          turn: hosted.harness().activeTurn() === turn.turnId,
          joined: await hosted.harness().queueQuestion(turn.turnId, {
            id: crypto.randomUUID(),
            text: "Just the gist.",
            files: [],
          }),
        };
        await hosted.harness().abort(turn.turnId);
        await running;
        await hosted.settled();
        return after;
      }
    );

    expect(seen).toStrictEqual({
      turn: true,
      joined: true,
    });
  });

  it("is never stopped by a Stop that comes once it settled, nor is the question after it", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const chat = await chatOf(userId, says("Done."), says("Next."));
    const seen = await withHostedHarness(
      chatObjectOf(chat.stub, chat.chat.id),
      chat.personId,
      {},
      async (hosted) => {
        const turn = await hosted.request("Tell me all.");
        await hosted.harness().run(turn);
        await hosted.settled();
        await hosted.harness().abort(turn.turnId);
        const next = await hosted
          .harness()
          .run(await hosted.request("And now?"));
        await hosted.settled();
        return {
          next: next.outcome,
          outcomes: hosted.records().map(({ outcome }) => outcome),
          cutOff: await hosted.harness().cutOff(),
        };
      }
    );

    expect({
      ...seen,
      kept: await keptOf(chat.stub, chat.chat.id),
    }).toStrictEqual({
      next: "answered",
      outcomes: ["answered", "answered"],
      cutOff: false,
      kept: [
        "user",
        "assistant:toolUse",
        "toolResult",
        "assistant:stop",
        "user",
        "assistant:toolUse",
        "toolResult",
        "assistant:stop",
      ],
    });
  });
});

describe("a question sent as the turn before it settles", slow, () => {
  it("is answered after it, the turn before answered too", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const chat = await chatOf(userId, says("First."), says("Second."));
    const settling = Promise.withResolvers<null>();
    const settle = Promise.withResolvers<null>();
    // Let go should the test fail first, so nothing hangs.
    onTestFinished(() => {
      settle.resolve(null);
    });
    let held = false;
    const gates: HostGates = {
      committing: async (batches) => {
        if (!held && endsTurn(batches)) {
          held = true;
          settling.resolve(null);
          await settle.promise;
        }
      },
    };
    const seen = await withHostedHarness(
      chatObjectOf(chat.stub, chat.chat.id),
      chat.personId,
      gates,
      async (hosted) => {
        const first = hosted.harness().run(await hosted.request("One?"));
        await settling.promise;
        const second = hosted.harness().run(await hosted.request("Two?"));
        settle.resolve(null);
        const ends = await Promise.all([first, second]);
        const answers = ends.map(({ answer }) => answer);
        await hosted.settled();
        return {
          answers,
          outcomes: hosted.records().map(({ outcome }) => outcome),
        };
      }
    );

    expect(seen).toStrictEqual({
      answers: ["First.", "Second."],
      outcomes: ["answered", "answered"],
    });
  });

  it("is asked once a turn a restart left settles, not refused as busy", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const chat = await chatOf(userId, says("First."), says("Second."));
    const gates: HostGates = {};
    const seen = await withHostedHarness(
      chatObjectOf(chat.stub, chat.chat.id),
      chat.personId,
      gates,
      async (hosted) => {
        // The object restarts as the first turn settles: its runs are over,
        // and nothing waits on it.
        let cut = false;
        gates.storing = (batches) => {
          if (!cut && endsTurn(batches)) {
            cut = true;
            throw new Error("The object restarted");
          }
        };
        const first = await hosted
          .harness()
          .run(await hosted.request("One?"))
          .then(() => "ended")
          .catch(() => "restarted");
        await hosted.settled();
        gates.storing = undefined;
        // Opened again, the sync settles it; held as it does.
        const settling = Promise.withResolvers<null>();
        const settle = Promise.withResolvers<null>();
        // Let go should the test fail first, so nothing hangs.
        onTestFinished(() => {
          settle.resolve(null);
        });
        let held = false;
        gates.committing = async (batches) => {
          if (!held && endsTurn(batches)) {
            held = true;
            settling.resolve(null);
            await settle.promise;
          }
        };
        await hosted.reopen();
        await settling.promise;
        const busy = await hosted.harness().busy();
        const second = hosted.harness().run(await hosted.request("Two?"));
        settle.resolve(null);
        const end = await second;
        await hosted.settled();
        return {
          first,
          busy,
          next: end.answer,
          outcomes: hosted.records().map(({ outcome }) => outcome),
        };
      }
    );

    expect(seen).toStrictEqual({
      first: "restarted",
      busy: false,
      next: "Second.",
      outcomes: ["answered", "answered"],
    });
  });
});
