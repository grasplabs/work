import { chatHistoryPage } from "@grasp-os/shared/chat";
import { chatIdSchema } from "@grasp-os/shared/ids";
import {
  evictDurableObject,
  runDurableObjectAlarm,
  runInDurableObject,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import type { ChatSession } from "../src/chat-session.ts";
import { ChatTranscript } from "../src/chat-transcript.ts";
import { personalWorkspaceId } from "../src/chats-rpc.ts";
import { chatSession } from "../src/durable-objects.ts";
import {
  activeTurnIn,
  chatOf,
  conversationIn,
  model,
  refusingCallsOf,
  says,
  setObjectEnv,
  storedInChat,
  transcriptIn,
} from "./agent-chat.ts";
import { setObjectDb } from "./agent-code-runs.ts";
import { openedChat } from "./chat-follow.ts";
import { mockIdp } from "./idp.ts";
import { turnRecordsOf } from "./model-usage.ts";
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

    const { messages, older } = await openedChat(objectOf(chat), userId);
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

    const newest = await openedChat(objectOf(chat), userId);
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
      stopped: { code: "agent.turn_lost", message: "It couldn't go on." },
    });
    await vi.waitFor(() => {
      expect(hold.held).toBeTruthy();
    });
    // Shown meanwhile, with nothing else of the chat changing.
    await object.keepBuilt(userId, {
      text: "Build it again",
      built,
      stopped: { code: "agent.turn_lost", message: "It couldn't go on." },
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

/** Core's database, every write of a turn's record refused (`chat_turns`). */
const refusingTurnRecords = (): D1Database =>
  new Proxy(env.DB, {
    get: (target, property): unknown => {
      const value: unknown = Reflect.get(target, property);
      if (property === "prepare") {
        return (query: string) => {
          if (query.startsWith('insert into "chat_turns"')) {
            throw new Error("D1 is out of reach");
          }
          return target.prepare(query);
        };
      }
      return typeof value === "function"
        ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
        : value;
    },
  });

/**
 * A chat whose person's list and core's turn records are out of reach as
 * its first turn ends, as `refuse` says, then back: the chat's object, and
 * how its list, marks and alarm stand.
 */
const deliveredLater = async (refuse: { list: boolean; records: boolean }) => {
  const { userId } = await signedInWithRole(idp, "user");
  const chat = await chatOf(userId, says("Hello."));
  const object = objectOf(chat);
  // Read before it is swapped: the object's env is the test's.
  const real = env.DB;
  const restoreEnv = refuse.list
    ? await setObjectEnv(object, {
        WORKSPACES: refusingCallsOf(env.WORKSPACES, "chatChanged"),
      })
    : undefined;
  if (refuse.records) {
    await setObjectDb(object, refusingTurnRecords());
  }
  try {
    // Sent as a page sends it; its end read from the chat's own object, as
    // its person's object and core's database may not have it.
    await chat.stub.send(chat.chat.id, userId, { text: "Hi?", model });
    await vi.waitFor(
      async () => {
        await expect(activeTurnIn(object)).resolves.toBeUndefined();
        const kept = await runInDurableObject(object, (_instance, state) =>
          [
            ...(refuse.list ? ["delivery:list"] : []),
            ...(refuse.records ? ["delivery:audit"] : []),
          ].every((key) => state.storage.kv.get(key) !== undefined)
        );
        expect(kept).toBeTruthy();
      },
      { timeout: 20_000, interval: 50 }
    );
  } finally {
    await restoreEnv?.();
    if (refuse.records) {
      await setObjectDb(object, real);
    }
  }
  /** The chat's marks, and its alarm. */
  const standing = async () =>
    await runInDurableObject(object, async (_instance, state) => ({
      list: state.storage.kv.get<{ at: number }>("delivery:list") ?? null,
      audit: state.storage.kv.get<{ at: number }>("delivery:audit") ?? null,
      alarm: await state.storage.getAlarm(),
    }));
  /** Makes `destination`'s mark due now: the clock driven, not waited for. */
  const dueNow = async (destination: "list" | "audit") => {
    await runInDurableObject(object, (_instance, state) => {
      const mark = state.storage.kv.get<{ at: number }>(
        `delivery:${destination}`
      );
      state.storage.kv.put(`delivery:${destination}`, {
        ...mark,
        at: Date.now() - 1,
      });
    });
  };
  /** Whether the list names the chat's last message. */
  const listedLast = async () => {
    const { id } = await runInDurableObject(chat.stub, (_instance, state) =>
      state.storage.sql
        .exec<{ id: number | null }>(
          "SELECT last_message_id AS id FROM chats WHERE id = ?",
          chat.chat.id
        )
        .one()
    );
    const last = await runInDurableObject(
      object,
      async (instance) => await conversationIn(instance).transcript.lastId()
    );
    return id === last;
  };
  return { ...chat, userId, object, standing, dueNow, listedLast };
};

describe("what a chat's own object delivers again from its alarm", () => {
  it("tells its person's list again once it couldn't, with nothing else said in the chat, its alarm at the mark's time and none once idle", async () => {
    const chat = await deliveredLater({ list: true, records: false });
    const untold = await chat.listedLast();
    const failing = await chat.standing();
    await chat.dueNow("list");
    await runDurableObjectAlarm(chat.object);

    expect({
      untold,
      armed: failing.alarm !== null && failing.alarm <= (failing.list?.at ?? 0),
      told: await chat.listedLast(),
      after: await chat.standing(),
    }).toStrictEqual({
      untold: false,
      armed: true,
      told: true,
      after: { list: null, audit: null, alarm: null },
    });
  });

  it("writes a turn's record core's database refused, from its alarm", async () => {
    const chat = await deliveredLater({ list: false, records: true });
    const failing = await chat.standing();
    await chat.dueNow("audit");
    await runDurableObjectAlarm(chat.object);
    const [record] = await turnRecordsOf(chat.chat.id, 1);

    expect({
      armed:
        failing.alarm !== null && failing.alarm <= (failing.audit?.at ?? 0),
      recorded: record?.outcome,
      after: await chat.standing(),
    }).toStrictEqual({
      armed: true,
      recorded: "answered",
      after: { list: null, audit: null, alarm: null },
    });
  });

  it("wakes for the earliest of two destinations due, and still for the later", async () => {
    const chat = await deliveredLater({ list: true, records: true });
    const both = await chat.standing();
    const [earlier, later] =
      (both.list?.at ?? 0) <= (both.audit?.at ?? 0)
        ? (["list", "audit"] as const)
        : (["audit", "list"] as const);
    await chat.dueNow(earlier);
    await runDurableObjectAlarm(chat.object);
    const between = await chat.standing();
    await chat.dueNow(later);
    await runDurableObjectAlarm(chat.object);
    const [record] = await turnRecordsOf(chat.chat.id, 1);

    expect({
      first:
        both.alarm !== null &&
        both.alarm <= Math.min(both.list?.at ?? 0, both.audit?.at ?? 0),
      between: {
        earlier: between[earlier],
        later:
          between[later] !== null &&
          between.alarm !== null &&
          between.alarm <= (between[later]?.at ?? 0),
      },
      told: await chat.listedLast(),
      recorded: record?.outcome,
      after: await chat.standing(),
    }).toStrictEqual({
      first: true,
      between: { earlier: null, later: true },
      told: true,
      recorded: "answered",
      after: { list: null, audit: null, alarm: null },
    });
  });

  it("clears the list's mark once nothing is left to tell it, and wakes for it no more", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const chat = await chatOf(userId, says("Hello."));
    await chat.ask("Hi?");
    const object = objectOf(chat);
    // A mark a tell that failed left, the list told since.
    await runInDurableObject(object, async (_instance, state) => {
      const now = Date.now();
      state.storage.kv.put("delivery:list", {
        at: now - 1,
        failing: { since: now - 1000, tries: 1 },
      });
      await state.storage.setAlarm(now - 1);
    });
    await runDurableObjectAlarm(object);

    await expect(
      runInDurableObject(object, async (_instance, state) => ({
        mark: state.storage.kv.get("delivery:list") ?? null,
        alarm: await state.storage.getAlarm(),
      }))
    ).resolves.toStrictEqual({ mark: null, alarm: null });
  });

  it("keeps the list due when a tell of a later message fails while the alarm's tell is under way", async () => {
    const chat = await deliveredLater({ list: true, records: false });
    await chat.dueNow("list");
    // The alarm's tell waits once it read where the chat stands; every
    // tell after it fails as it reads. Told by flags: the object runs in
    // its own context.
    const flags = { calls: 0, held: false, released: false };
    // oxlint-disable-next-line typescript/unbound-method -- called with its transcript below
    const { listed } = ChatTranscript.prototype;
    const spy = vi
      .spyOn(ChatTranscript.prototype, "listed")
      .mockImplementation(async function held(this: ChatTranscript) {
        flags.calls += 1;
        // Every tell after the alarm's fails as it reads.
        if (flags.calls > 1) {
          throw new Error("The list's read failed");
        }
        const read = await listed.apply(this);
        if (flags.calls === 1) {
          // Read before the later message, sent after it.
          flags.held = true;
          while (!flags.released) {
            // oxlint-disable-next-line no-await-in-loop -- until the test lets it go
            await scheduler.wait(10);
          }
        }
        return read;
      });
    onTestFinished(() => {
      flags.released = true;
      spy.mockRestore();
    });
    const woken = runDurableObjectAlarm(chat.object);
    await vi.waitFor(() => {
      expect(flags.held).toBeTruthy();
    });
    // A later message, whose tell fails.
    await chat.object.keepBuilt(chat.userId, {
      text: "Build it",
      built: { plan: "plan-1", app: { id: "app-1", name: "Notes" } },
      stopped: { code: "agent.turn_lost", message: "It couldn't go on." },
    });
    flags.released = true;
    await woken;
    await vi.waitFor(() => {
      expect(flags.calls).toBeGreaterThanOrEqual(2);
    });
    const after = await chat.standing();

    // Told it, or still due to tell it: never neither.
    expect((await chat.listedLast()) || after.list !== null).toBeTruthy();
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
      await outcome(object.history(userId, Number.MAX_SAFE_INTEGER)),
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

/** Turn `at` of a chat as it is stored: a question, and its answer. */
const storedTurn = (at: number) => [
  {
    message: {
      role: "user",
      content: [{ type: "text", text: `Question ${at} about the report` }],
      timestamp: 1,
    },
  },
  {
    message: {
      role: "assistant",
      content: [{ type: "text", text: `Answer ${at}: by region.` }],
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
      timestamp: 1,
    },
  },
];

/**
 * The rows of pi's log (its `pi_` tables) the chat's object's storage
 * hands back while `read` runs in it, and whether it opened pi for it
 * (`AgentConversation.shownUpTo`, 0 while pi isn't open).
 */
const piRowsOf = async (
  object: ReturnType<typeof chatSession>,
  read: (instance: ChatSession) => Promise<unknown>
) =>
  await runInDurableObject(object, async (instance, state) => {
    const { sql } = state.storage;
    const exec = sql.exec.bind(sql);
    let rows = 0;
    const counted = <T extends Record<string, SqlStorageValue>>(
      query: string,
      ...bindings: unknown[]
    ): SqlStorageCursor<T> => {
      const cursor = exec<T>(query, ...bindings);
      if (!query.includes("pi_")) {
        return cursor;
      }
      return new Proxy(cursor, {
        get: (target, key) => {
          if (key === "next") {
            return () => {
              const next = target.next();
              rows += next.done === true ? 0 : 1;
              return next;
            };
          }
          if (key === "toArray") {
            return () => {
              const all = target.toArray();
              rows += all.length;
              return all;
            };
          }
          // pi reads its rows by `next` and `toArray` alone.
          const value: unknown = Reflect.get(target, key, target);
          return value;
        },
      });
    };
    Object.defineProperty(sql, "exec", { configurable: true, value: counted });
    try {
      await read(instance);
    } finally {
      Object.defineProperty(sql, "exec", { configurable: true, value: exec });
    }
    return { rows, opened: conversationIn(instance).shownUpTo() > 0 };
  });

/** A chat of `turns` turns stored, as its object holds them after a restart, with their messages' IDs. */
const storedChat = async (turns: number) => {
  const { userId } = await signedInWithRole(idp, "user");
  const chat = await chatOf(userId, says("Noted."));
  await chat.ask("Remember the gate code.");
  const ids = await storedInChat(
    chat.stub,
    chat.chat.id,
    userId,
    Array.from({ length: turns }, (_, at) => storedTurn(at)).flat()
  );
  return { userId, object: objectOf(chat), ids };
};

/** The IDs of messages `shown`, in order. */
const idsOf = (shown: readonly { id: number }[]): number[] =>
  shown.map(({ id }) => id);

/** Puts the chat's object to sleep, as the runtime does once nothing calls it. */
const asleep = async (object: ReturnType<typeof chatSession>) => {
  try {
    await evictDurableObject(object);
  } catch (error) {
    // Asleep already: nothing woke it since it was stored.
    if (!String(error).includes("not currently running")) {
      throw error;
    }
  }
};

describe("a chat's transcript read on an object just woken", () => {
  it("reads as many rows of pi's log for a page, the newest or an older one, and a search snippet of a long chat as of a shorter one, and never opens pi to read them", async () => {
    /** What each read of a chat of `turns` turns reads, each as its object wakes. */
    const readsOf = async (turns: number) => {
      const { userId, object, ids } = await storedChat(turns);
      const older = ids[6] ?? 0;
      const reads = {
        newest: async (instance: ChatSession) =>
          await instance.history(userId, Number.MAX_SAFE_INTEGER),
        older: async (instance: ChatSession) =>
          await instance.history(userId, older),
        snippet: async (instance: ChatSession) =>
          await instance.saidAround(older, "report"),
      };
      const read: Record<string, { rows: number; opened: boolean }> = {};
      for (const [name, each] of Object.entries(reads)) {
        // oxlint-disable-next-line no-await-in-loop -- one read at a time, each on an object just woken
        await asleep(object);
        // oxlint-disable-next-line no-await-in-loop -- one read at a time, each on an object just woken
        read[name] = await piRowsOf(object, each);
      }
      return read;
    };

    // Long enough for a whole newest page, and four times as long.
    const [shorter, longer] = [await readsOf(100), await readsOf(400)];
    expect({
      longer,
      opened: Object.values(shorter).some(({ opened }) => opened),
    }).toStrictEqual({ longer: shorter, opened: false });
  });

  it("reads a chat through pages to its end when pi opens in full between two of them, as it would undisturbed", async () => {
    const { object } = await storedChat(400);
    await asleep(object);

    const { disturbed, undisturbed } = await runInDurableObject(
      object,
      async (instance) => {
        const conversation = conversationIn(instance);
        // The whole chat, many pages, read from pi's log only for reading,
        // while a call that runs pi opens it in full.
        const reading = conversation.transcript.between();
        await conversation.turnUnderWay();
        const first = idsOf(await reading);
        return {
          disturbed: first,
          undisturbed: idsOf(await conversation.transcript.between()),
        };
      }
    );

    expect({ length: disturbed.length > 800, disturbed }).toStrictEqual({
      length: true,
      disturbed: undisturbed,
    });
  });
});
