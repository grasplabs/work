import { chatHistoryPage } from "@grasp-os/shared/chat";
import { chatIdSchema } from "@grasp-os/shared/ids";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { ChatTranscript } from "../src/chat-transcript.ts";
import { personalWorkspaceId } from "../src/chats-rpc.ts";
import { chatSession } from "../src/durable-objects.ts";
import {
  chatOf,
  conversationIn,
  refusingCallsOf,
  says,
  setObjectEnv,
  storedInChat,
  transcriptIn,
} from "./agent-chat.ts";
import { mockIdp } from "./idp.ts";
import { outcome, signedInWithRole } from "./sign-in.ts";

// A chat's transcript as its person reads it, from pi's log in the chat's
// own object (chat-transcript.ts), read a page at a time; and what the
// chat is, which that object asks its person's object once
// (`Workspace.chatFacts`).

const idp = mockIdp();

type Chat = Awaited<ReturnType<typeof chatOf>>;

/** The chat's own object. */
const objectOf = ({ id, chat }: Chat): ReturnType<typeof chatSession> =>
  chatSession(env, { workspaceId: id, chatId: chatIdSchema.parse(chat.id) });

/** The roles of the messages the chat's object shows, oldest first. */
const rowsOf = async (chat: Chat) => {
  const shown = await transcriptIn(objectOf(chat));
  return shown.map((message) => ({
    // As the page shows a step's result.
    role: message.role === "toolResult" ? "result" : message.role,
  }));
};

describe("a chat's transcript in its own object", () => {
  it("holds every message its turns finished, once and in order", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const chat = await chatOf(userId, says("One."), says("Two."));
    await chat.ask("First?");
    await chat.ask("Second?");

    const { messages, older } = await objectOf(chat).firstPage(userId, null);
    const rows = await rowsOf(chat);
    expect({
      roles: messages.map(({ role }) => role),
      texts: messages.flatMap((message) =>
        message.role !== "result" && "text" in message && message.text !== ""
          ? [message.text]
          : []
      ),
      older,
    }).toStrictEqual({
      roles: rows.map(({ role }) => role),
      texts: ["First?", "One.", "Second?", "Two."],
      older: false,
    });
  });

  it("is read a page at a time from the newest, each page from a question on", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const chat = await chatOf(userId);
    // Long: questions and answers.
    const turns = chatHistoryPage;
    await storedInChat(
      chat.stub,
      chat.chat.id,
      userId,
      Array.from({ length: turns }, (_, turn) => [
        {
          message: {
            role: "user",
            content: `Question ${turn}?`,
            timestamp: 0,
          },
        },
        {
          message: {
            role: "assistant",
            content: [{ type: "text", text: `Answer ${turn}.` }],
            api: "anthropic-messages",
            provider: "grasp",
            model: "test",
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
            stopReason: "stop",
            timestamp: 0,
          },
        },
      ]).flat()
    );

    const newest = await objectOf(chat).firstPage(userId, null);
    const [first] = newest.messages;
    const before = await objectOf(chat).history(userId, first?.id);
    const all = [...before.messages, ...newest.messages];
    expect({
      newest: newest.messages.length,
      startsWithQuestion: first?.role,
      older: newest.older,
      earlier: before.messages.length,
      earlierOlder: before.older,
      every: all.length,
    }).toStrictEqual({
      newest: chatHistoryPage,
      startsWithQuestion: "user",
      older: true,
      earlier: chatHistoryPage,
      earlierOlder: false,
      every: turns * 2,
    });
  });
});

describe("a chat's list row, told by its own object", () => {
  it("names the chat's last message after one shown while the list was being told the one before", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const chat = await chatOf(userId, says("Hello."));
    await chat.ask("Hi?");
    const object = objectOf(chat);
    /** The last message its person's list names, and the chat's own. */
    const listedNow = async () => ({
      listed: await runInDurableObject(chat.stub, (_instance, state) =>
        state.storage.sql
          .exec<{ id: number | null }>(
            "SELECT last_message_id AS id FROM chats WHERE id = ?",
            chat.chat.id
          )
          .one()
      ).then(({ id }) => id),
      last: await runInDurableObject(
        object,
        async (instance) => await conversationIn(instance).transcript.lastId()
      ),
    });
    await vi.waitFor(async () => {
      const { listed, last } = await listedNow();
      expect(listed).toBe(last);
    });
    // The next telling of the list waits before it reads what was said,
    // its row's summary read; told by flags, the object runs in its own
    // context.
    const hold = { armed: true, held: false, released: false };
    // oxlint-disable-next-line typescript/unbound-method -- called with its transcript below
    const { saidAfter } = ChatTranscript.prototype;
    const spy = vi
      .spyOn(ChatTranscript.prototype, "saidAfter")
      .mockImplementation(async function held(
        this: ChatTranscript,
        ...args: Parameters<ChatTranscript["saidAfter"]>
      ) {
        if (hold.armed) {
          hold.armed = false;
          hold.held = true;
          while (!hold.released) {
            // oxlint-disable-next-line no-await-in-loop -- until the test lets it go
            await scheduler.wait(10);
          }
        }
        return await saidAfter.apply(this, args);
      });
    onTestFinished(() => {
      hold.released = true;
      spy.mockRestore();
    });
    const built = { plan: "plan-1", app: { id: "app-1", name: "Notes" } };
    await object.keepBuilt(userId, {
      text: "Build it",
      built,
      stopped: "It couldn't go on.",
    });
    await vi.waitFor(() => {
      expect(hold.held).toBeTruthy();
    });
    // Shown meanwhile, with nothing else of the chat changing.
    await object.keepBuilt(userId, {
      text: "Build it again",
      built,
      stopped: "It couldn't go on.",
    });
    hold.released = true;

    await vi.waitFor(
      async () => {
        const { listed, last } = await listedNow();
        expect(listed).toBe(last);
      },
      { timeout: 10_000, interval: 50 }
    );
  });
});

describe("a chat's list row, told again by its own object", () => {
  it("tells its person's list again from its alarm once it couldn't, with nothing else said in the chat", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const chat = await chatOf(userId, says("Hello."));
    const object = objectOf(chat);
    const listed = async () =>
      await runInDurableObject(chat.stub, (_instance, state) =>
        state.storage.sql
          .exec<{ id: number | null }>(
            "SELECT last_message_id AS id FROM chats WHERE id = ?",
            chat.chat.id
          )
          .one()
      );
    // Its person's object out of reach as the turn ends.
    const restore = await setObjectEnv(object, {
      WORKSPACES: refusingCallsOf(env.WORKSPACES, "chatChanged"),
    });
    try {
      await chat.ask("Hi?");
    } finally {
      await restore();
    }
    const untold = await listed();
    // The retry its mark keeps, made due now: the clock driven, not waited for.
    const due = await runInDurableObject(object, async (_instance, state) => {
      const mark = state.storage.kv.get<{ at: number }>("delivery:list");
      state.storage.kv.put("delivery:list", { ...mark, at: Date.now() - 1 });
      return {
        mark: mark !== undefined,
        alarm: await state.storage.getAlarm(),
      };
    });
    await runDurableObjectAlarm(object);
    const told = await runInDurableObject(object, async (instance, state) => ({
      last: await conversationIn(instance).transcript.lastId(),
      mark: state.storage.kv.get("delivery:list") ?? null,
    }));

    const after = await listed();

    expect({
      untold: untold.id,
      due: { mark: due.mark, alarm: due.alarm !== null },
      told: after.id === told.last,
      mark: told.mark,
    }).toStrictEqual({
      untold: null,
      due: { mark: true, alarm: true },
      told: true,
      mark: null,
    });
  });
});

describe("what a chat is, in its own object", () => {
  it("learns what it is from its person's object, and keeps a private read for good once set", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const chat = await chatOf(userId);
    const object = objectOf(chat);
    const entry = {
      actor: { type: "system" as const },
      action: "chat.private_read" as const,
      target: { type: "chat" as const, id: chat.chat.id },
      detail: {},
    };
    const before = await object.isPrivateRead();
    const first = await object.markPrivateRead(entry);
    const again = await object.markPrivateRead(entry);
    expect({
      state: await object.holdsChat(),
      before,
      first,
      again,
      privateRead: await object.isPrivateRead(),
    }).toStrictEqual({
      state: true,
      before: false,
      first: true,
      again: false,
      privateRead: true,
    });
  });

  it("takes what it kept in a format it doesn't read again, marked as a private read, and goes on answering", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const chat = await chatOf(userId, says("Hello."), says("Still here."));
    await chat.ask("Hi?");
    const object = objectOf(chat);
    const kept = await runInDurableObject(object, (_instance, state) => {
      const facts = state.storage.kv.get<Record<string, unknown>>("chat");
      state.storage.kv.put("chat", { ...facts, gone: "a field no more" });
      return facts;
    });
    const again = await chat.ask("Are you there?");
    expect({
      kept: kept?.privateRead,
      answer: again.answer,
      privateRead: await object.isPrivateRead(),
    }).toStrictEqual({
      kept: false,
      answer: "Still here.",
      privateRead: true,
    });
  });

  it("refuses every call while its person's object can't say what the chat is, keeping nothing, and answers once it can", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const chat = await chatOf(userId, says("Here."));
    const object = objectOf(chat);
    const restore = await setObjectEnv(object, {
      WORKSPACES: refusingCallsOf(env.WORKSPACES, "chatFacts"),
    });
    let away: string[];
    try {
      away = [
        await outcome(object.holdsChat()),
        await outcome(chat.ask("Are you there?")),
        await outcome(object.files(userId)),
      ];
    } finally {
      await restore();
    }
    const kept = await runInDurableObject(object, (_instance, state) => ({
      facts: state.storage.kv.get("chat") ?? null,
      tables: state.storage.sql
        .exec<{ name: string }>(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'answers'"
        )
        .toArray().length,
    }));
    const back = await chat.ask("Are you there now?");
    expect({
      away: away.map((refused) => refused !== "ok"),
      kept,
      back: back.answer,
      state: await object.holdsChat(),
    }).toStrictEqual({
      away: [true, true, true],
      kept: { facts: null, tables: 0 },
      back: "Here.",
      state: true,
    });
  });

  it("keeps nothing for a chat its person's object never made, refusing every call", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const object = chatSession(env, {
      workspaceId: personalWorkspaceId(userId),
      chatId: chatIdSchema.parse(crypto.randomUUID()),
    });
    const refused = [
      await outcome(object.firstPage(userId, null)),
      await outcome(object.files(userId)),
    ];
    const tables = await runInDurableObject(object, (_instance, state) =>
      state.storage.sql
        .exec<{ name: string }>(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\'"
        )
        .toArray()
        .map(({ name }) => name)
    );
    expect({ refused, tables }).toStrictEqual({
      refused: ["agent.chat_not_found", "agent.chat_not_found"],
      tables: [],
    });
  });

  // A chat its person's object no longer holds: its own object refuses it
  // as no such chat.
  it("is no chat at all to its own object once its person's object no longer holds it", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const chat = await chatOf(userId, says("Here."));
    await runInDurableObject(chat.stub, (_instance, state) => {
      state.storage.sql.exec("DELETE FROM chats WHERE id = ?", chat.chat.id);
    });
    expect({
      state: await objectOf(chat).holdsChat(),
      asked: await outcome(chat.ask("Are you there?")),
      files: await outcome(objectOf(chat).files(userId)),
    }).toStrictEqual({
      state: false,
      asked: "agent.chat_not_found",
      files: "agent.chat_not_found",
    });
  });
});
