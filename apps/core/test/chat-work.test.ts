import { chatIdSchema } from "@grasp-os/shared/ids";
import type { ChatSubject } from "@grasp-os/shared/subject";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { chatWorkKept } from "../src/chat-work.ts";
import { chatSession } from "../src/platform/durable-objects.ts";
import { chatOf, testRunOpening } from "./agent-chat.ts";
import { followedChat, workedOf } from "./chat-follow.ts";
import { mockIdp } from "./idp.ts";
import { outcome, signedInApi } from "./sign-in.ts";

// What a chat worked on, kept in the chat's own object (chat-work.ts): as
// a write of its agent's takes its turn and code step there
// (`ChatSession.codeRunOf`), and as Build it makes something
// (`partMade`). How its readers use it: agent-builds.test.ts (the turn's
// check, and a turn the person stopped), drafts.test.ts (the chat's page, and a
// subject removed since).

const idp = mockIdp();

/** Signing people in takes a while on CI. */
const slow = { timeout: 60_000 };

/** A part of a plan, as Build it says it made it. */
const part = { name: "Desk", callId: "plan", makes: false };

const app = (id: string): ChatSubject => ({ kind: "app", id });

/** A builder's chat, and code runs of its turns as its agent's code opens them. */
const chatFor = async () => {
  const person = await signedInApi(idp, "builder");
  const made = await chatOf(person.userId);
  const ref = {
    workspaceId: made.id,
    chatId: chatIdSchema.parse(made.chat.id),
  };
  const object = () => chatSession(env, ref);
  /** A code run of turn `turnId`, in code step `callId`. */
  const runIn = async (turnId: string, callId: string) =>
    await object().openCodeRun(person.userId, turnId, {
      ...testRunOpening,
      toolCallId: callId,
    });
  /**
   * Run `runId` writes `subject`'s draft, as an agent's write goes: what
   * its checkpoint names first (`codeRunOf`), then the write lands
   * (`draftWritten`) and takes its turn and step.
   */
  const writes = async (runId: string, subject: ChatSubject) => {
    const run = await object().codeRunOf(person.userId, runId, subject);
    await object().draftWritten(person.userId, runId, subject);
    return run;
  };
  const worked = async () => {
    const { frames } = await followedChat(object(), person.userId);
    await expect.poll(() => frames.length).toBeGreaterThan(0);
    const work = frames.findLast((frame) => frame.worked)?.worked ?? [];
    return work.map(({ kind, id, callId }) => ({ kind, id, callId }));
  };
  const ofTurn = async (turnId: string) =>
    await object().turnWorked(person.userId, turnId);
  return { person, made, ref, object, runIn, writes, worked, ofTurn };
};

describe("what a chat worked on, in its own object", () => {
  it(
    "keeps each subject once, as its latest turn and step wrote it, the latest first",
    slow,
    async () => {
      const chat = await chatFor();
      // Two Apps in one turn, the second in a later step.
      const first = await chat.runIn("turn-1", "call-1");
      const firstWrite = await chat.writes(first, app("desk"));
      await chat.writes(await chat.runIn("turn-1", "call-2"), app("ledger"));
      const turnOne = await chat.ofTurn("turn-1");
      // The first App again, in the next turn.
      await chat.writes(await chat.runIn("turn-2", "call-3"), app("desk"));

      expect({
        firstWrite,
        turnOne,
        worked: await chat.worked(),
        turnOneAfter: await chat.ofTurn("turn-1"),
        turnTwo: await chat.ofTurn("turn-2"),
      }).toStrictEqual({
        // What the write's checkpoint names: the run's turn and step.
        firstWrite: { turnId: "turn-1", callId: "call-1" },
        turnOne: [app("ledger"), app("desk")],
        worked: [
          { kind: "app", id: "desk", callId: "call-3" },
          { kind: "app", id: "ledger", callId: "call-2" },
        ],
        // The chat's turns run one at a time: a turn's are those it wrote last.
        turnOneAfter: [app("ledger")],
        turnTwo: [app("desk")],
      });
    }
  );

  it(
    "counts a subject as the turn's from the moment its write sets out, before it lands and if the chat is never told it did, its place in the list moving only once it is",
    slow,
    async () => {
      const chat = await chatFor();
      await chat.writes(await chat.runIn("turn-1", "call-1"), app("desk"));
      await chat.writes(await chat.runIn("turn-1", "call-2"), app("ledger"));
      const before = await chat.worked();
      // The next turn sets out to write the desk, and the chat is never
      // told the write landed.
      await chat
        .object()
        .codeRunOf(
          chat.person.userId,
          await chat.runIn("turn-2", "call-3"),
          app("desk")
        );

      expect({
        turnTwo: await chat.ofTurn("turn-2"),
        turnOne: await chat.ofTurn("turn-1"),
        // What its pages are sent: as it was.
        listed: await chat.worked(),
        before,
      }).toStrictEqual({
        turnTwo: [app("desk")],
        turnOne: [app("ledger")],
        listed: before,
        before: [
          { kind: "app", id: "ledger", callId: "call-2" },
          { kind: "app", id: "desk", callId: "call-1" },
        ],
      });
    }
  );

  it(
    "keeps what a turn wrote through a restart of the chat's object, and what it writes after",
    slow,
    async () => {
      const chat = await chatFor();
      await chat.writes(await chat.runIn("turn-1", "call-1"), app("desk"));

      await runInDurableObject(chat.object(), (_instance, state) => {
        state.abort("Restarted by the test");
      }).catch(() => {
        // Aborting fails the call that aborted: that is the restart.
      });
      const restarted = await chat.ofTurn("turn-1");
      // The turn goes on after the restart, in a run of its own.
      await chat.writes(await chat.runIn("turn-1", "call-2"), app("ledger"));

      expect({
        restarted,
        turn: await chat.ofTurn("turn-1"),
      }).toStrictEqual({
        restarted: [app("desk")],
        turn: [app("ledger"), app("desk")],
      });
    }
  );

  it(
    "never moves a subject off a later turn for a run that closed, whose write is refused",
    slow,
    async () => {
      const chat = await chatFor();
      // A run of the turn the person stopped, still on its way to its write.
      const stopped = await chat.runIn("turn-1", "call-1");
      await chat.object().endTurnRun(chat.person.userId, stopped, "cancelled");
      // The next turn writes the App.
      await chat.writes(await chat.runIn("turn-2", "call-2"), app("desk"));
      // The stopped run's write arrives late: it is told its step, as the
      // write's own admission refuses it, and keeps nothing.
      const late = await chat.writes(stopped, app("desk"));

      expect({
        late,
        worked: await chat.worked(),
        turnOne: await chat.ofTurn("turn-1"),
        turnTwo: await chat.ofTurn("turn-2"),
      }).toStrictEqual({
        late: { turnId: "turn-1", callId: "call-1" },
        worked: [{ kind: "app", id: "desk", callId: "call-2" }],
        turnOne: [],
        turnTwo: [app("desk")],
      });
    }
  );

  it(
    "lists what Build it made before the agent writes it, as made from the plan",
    slow,
    async () => {
      const chat = await chatFor();
      await chat
        .object()
        .partMade(chat.person.userId, { kind: "workflow", id: "intake" }, part);
      // Made again, as a repeated keep does: still once.
      await chat
        .object()
        .partMade(chat.person.userId, { kind: "workflow", id: "intake" }, part);

      expect({
        worked: await chat.worked(),
        // No turn wrote it: no turn's check checks it.
        turn: await chat.ofTurn("turn-1"),
      }).toStrictEqual({
        worked: [{ kind: "workflow", id: "intake", callId: "plan" }],
        turn: [],
      });
    }
  );

  it("keeps the subjects it worked on last only", slow, async () => {
    const chat = await chatFor();
    const run = await chat.runIn("turn-1", "call-1");
    for (let at = 0; at <= chatWorkKept; at += 1) {
      // oxlint-disable-next-line no-await-in-loop -- in order, the latest last
      await chat.writes(run, app(`app-${at}`));
    }
    const worked = await chat.worked();
    const turn = await chat.ofTurn("turn-1");

    expect({
      kept: worked.length,
      latest: worked[0]?.id,
      oldest: worked.at(-1)?.id,
      turn: turn.length,
    }).toStrictEqual({
      kept: chatWorkKept,
      latest: `app-${chatWorkKept}`,
      oldest: "app-1",
      turn: chatWorkKept,
    });
  });

  it("is its person's alone, and goes with the chat", slow, async () => {
    const chat = await chatFor();
    const other = await signedInApi(idp, "builder");
    const run = await chat.runIn("turn-1", "call-1");
    await chat.writes(run, app("desk"));
    const object = chat.object();
    const refused = {
      turn: await outcome(object.turnWorked(other.userId, "turn-1")),
      write: await outcome(object.codeRunOf(other.userId, run, app("ledger"))),
      made: await outcome(object.partMade(other.userId, app("ledger"), part)),
      page: await outcome(workedOf(other.api.chats, chat.made.chat.id)),
    };
    const before = await chat.worked();

    await chat.person.api.chats.remove(chat.made.chat.id);

    expect({
      refused,
      before,
      turn: await outcome(
        chat.object().turnWorked(chat.person.userId, "turn-1")
      ),
      page: await outcome(workedOf(chat.person.api.chats, chat.made.chat.id)),
      rows: await runInDurableObject(chat.object(), (_instance, state) =>
        state.storage.sql
          .exec("SELECT name FROM sqlite_master WHERE name = 'work'")
          .toArray()
      ),
    }).toStrictEqual({
      refused: {
        turn: "agent.chat_not_found",
        write: "agent.chat_not_found",
        made: "agent.chat_not_found",
        page: "agent.chat_not_found",
      },
      before: [{ kind: "app", id: "desk", callId: "call-1" }],
      turn: "agent.chat_not_found",
      page: "agent.chat_not_found",
      rows: [],
    });
  });
});
