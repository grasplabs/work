import { chatHistoryPage } from "@grasp-os/shared/chat";
import type { ChatMessage, ChatUpdate } from "@grasp-os/shared/chat";
import { chatIdSchema } from "@grasp-os/shared/ids";
import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import type { ChatSession } from "../src/chat-session.ts";
import { personalWorkspaceId } from "../src/chats-rpc.ts";
import { chatSession, workspace } from "../src/durable-objects.ts";
import { model, says, storedInChat } from "./agent-chat.ts";
import type { StoredMessage } from "./agent-chat.ts";
import { mockIdp } from "./idp.ts";
import { fakeProvider } from "./model-provider.ts";
import { outcome, signedInApi } from "./sign-in.ts";
import { startedChat } from "./started-chats.ts";

// A long chat read newest page first (`ChatsApi.watch` from the start,
// then `ChatsApi.history` a page at a time), as T3 Code opens a thread on
// its newest turns and loads earlier ones on request. The ways it can
// fail come first: a page skips or repeats a message, starts in the
// middle of an answer, or misses one stored while it was read; a watch
// taken up again sends the whole chat again; the New line lies in a page
// the person never got; someone reads a chat that isn't theirs.

const idp = mockIdp();

/** A member signed in on a connection of their own. */
const person = async () => await signedInApi(idp, "user");
type Person = Awaited<ReturnType<typeof person>>;

/** The object that holds `someone`'s chats. */
const objectOf = ({ userId }: { userId: string }) =>
  workspace(env, personalWorkspaceId(userId));

/** What an answer kept without a model call keeps of one (scripts/seed/chats.ts). */
const noModel = {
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

/**
 * Keeps `turns` questions in `someone`'s chat, each answered after
 * `steps` steps (a code step and its result), as its objects store them
 * (`storedInChat`): a long chat with nothing to ask a model for.
 */
const kept = async (
  someone: Person,
  chatId: string,
  turns: number,
  { steps = 0, from = 1 }: { steps?: number; from?: number } = {}
) => {
  const messages: StoredMessage[] = [];
  for (let turn = from; turn < from + turns; turn += 1) {
    messages.push({
      role: "user",
      content: [{ type: "text", text: `Question ${turn}` }],
      timestamp: Date.now(),
    });
    for (let step = 0; step < steps; step += 1) {
      const callId = `call-${turn}-${step}`;
      messages.push(
        {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: callId,
              name: "code",
              arguments: { code: "1" },
            },
          ],
          ...noModel,
          stopReason: "toolUse",
          timestamp: Date.now(),
        },
        {
          role: "toolResult",
          toolCallId: callId,
          toolName: "code",
          content: [{ type: "text", text: "1" }],
          isError: false,
          timestamp: Date.now(),
        }
      );
    }
    messages.push({
      role: "assistant",
      content: [{ type: "text", text: `Answer ${turn}` }],
      ...noModel,
      timestamp: Date.now(),
    });
  }
  return await storedInChat(
    objectOf(someone),
    chatId,
    someone.userId,
    messages.map((message) => ({ message }))
  );
};

/** Puts the chat's object to sleep, as the runtime does once nothing calls it. */
const asleep = async (object: ReturnType<typeof chatSession>) => {
  try {
    await evictDurableObject(object);
  } catch (error) {
    // Asleep already.
    if (!String(error).includes("not currently running")) {
      throw error;
    }
  }
};

/**
 * The rows of pi's log (its `pi_` tables) the chat's object's storage
 * hands back while `read` runs in it.
 */
const piRowsOf = async (
  object: ReturnType<typeof chatSession>,
  read: (instance: ChatSession) => Promise<unknown>
): Promise<number> =>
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
    return rows;
  });

/** Follows `chatId` from `after`, keeping each update. */
const follow = async (
  chats: Person["api"]["chats"],
  chatId: string,
  after: number | null = null
) => {
  const updates: ChatUpdate[] = [];
  const subscription = await chats.watch(chatId, after, (update) => {
    updates.push(update);
  });
  await vi.waitFor(() => {
    expect(updates).not.toHaveLength(0);
  });
  return {
    updates,
    messages: (): ChatMessage[] => updates.flatMap(({ messages }) => messages),
    /** Ends the follow, as a page closed. */
    stop: (): void => {
      subscription[Symbol.dispose]();
    },
  };
};

/** The words of each question and answer, in order. */
const said = (messages: readonly ChatMessage[]): string[] =>
  messages.flatMap((message) =>
    (message.role === "user" || message.role === "assistant") &&
    message.text !== ""
      ? [message.text]
      : []
  );

/** Words enough to make an answer about 1.5 MB, short of a row's 2 MB. */
const filler = "x".repeat(1_500_000);

/** `turns` questions, each with an answer of about 1.5 MB, `Answer <n> …`. */
const largeTurns = (turns: number): StoredMessage[] =>
  Array.from({ length: turns }, (_, at) => [
    {
      role: "user",
      content: [{ type: "text", text: `Question ${at + 1}` }],
      timestamp: Date.now(),
    },
    {
      role: "assistant",
      content: [{ type: "text", text: `Answer ${at + 1} ${filler}` }],
      ...noModel,
      timestamp: Date.now(),
    },
  ]).flat();

/** Which large answers (`largeTurns`) `messages` holds, by their first words. */
const answersIn = (messages: readonly ChatMessage[]): string[] =>
  said(messages).flatMap((text) => {
    const words = /^Answer \d+/u.exec(text)?.[0];
    return words === undefined ? [] : [words];
  });

/**
 * Reads `chatId` back to its first message from `first`, a page at a
 * time, as the page does while its person scrolls up: every page, oldest
 * last.
 */
const readBack = async (
  chats: Person["api"]["chats"],
  chatId: string,
  first: readonly ChatMessage[]
) => {
  const pages: ChatMessage[][] = [];
  let before = first[0]?.id;
  for (let older = true; older && before !== undefined;) {
    // oxlint-disable-next-line no-await-in-loop -- a page at a time, as the page reads them
    const page = await chats.history(chatId, before);
    pages.push(page.messages);
    ({ older } = page);
    before = page.messages[0]?.id;
  }
  return pages;
};

/** Every turn's words from `from` to `to`. */
const turnsSaid = (from: number, to: number): string[] =>
  Array.from({ length: to - from + 1 }, (_, index) => [
    `Question ${from + index}`,
    `Answer ${from + index}`,
  ]).flat();

describe("a long chat read newest page first", () => {
  it("opens on its newest page, from a question, and reads back a page at a time to its first message, none skipped or twice", async () => {
    const ann = await person();
    const chat = await startedChat(ann, "Long");
    await kept(ann, chat.id, 60, { steps: 1 });
    // Read as it was written, as a chat its person asks in is.
    await ann.api.chats.markRead(chat.id);
    const opened = await follow(ann.api.chats, chat.id);
    const first = opened.messages();
    const pages = await readBack(ann.api.chats, chat.id, first);
    const all = [...pages.toReversed().flat(), ...first];

    expect({
      older: opened.updates[0]?.older,
      // At most a page, give or take the rest of a turn, from a question.
      size: first.length <= chatHistoryPage + 2,
      startsAt: [first[0]?.role, ...pages.map((page) => page[0]?.role)],
      ordered: all.every(
        (message, index) =>
          index === 0 || message.id > (all[index - 1]?.id ?? 0)
      ),
      said: said(all),
    }).toStrictEqual({
      older: true,
      size: true,
      startsAt: Array.from({ length: pages.length + 1 }, () => "user"),
      ordered: true,
      said: turnsSaid(1, 60),
    });
  });

  it("is one page while it is short, with nothing older to read", async () => {
    const ann = await person();
    const chat = await startedChat(ann, "Short");
    await kept(ann, chat.id, 5);
    const opened = await follow(ann.api.chats, chat.id);
    const before = opened.messages()[0]?.id ?? 1;

    expect({
      older: opened.updates[0]?.older,
      said: said(opened.messages()),
      history: await ann.api.chats.history(chat.id, before),
    }).toStrictEqual({
      older: false,
      said: turnsSaid(1, 5),
      history: { messages: [], older: false },
    });
  });

  it("keeps what is stored while it is read back out of the pages, and follows it live", async () => {
    const ann = await person();
    await fakeProvider(says("Answer 61"));
    const chat = await startedChat(ann, "Growing");
    await kept(ann, chat.id, 60);
    // Read as it was written, as a chat its person asks in is.
    await ann.api.chats.markRead(chat.id);
    const opened = await follow(ann.api.chats, chat.id);
    const first = opened.messages();
    // Asked and answered while the person reads back.
    const asked = ann.api.chats.send(chat.id, { text: "Question 61", model });
    const pages = await readBack(ann.api.chats, chat.id, first);
    await asked;
    await vi.waitFor(() => {
      expect(said(opened.messages()).at(-1)).toBe("Answer 61");
    });

    expect(
      said([...pages.toReversed().flat(), ...opened.messages()])
    ).toStrictEqual(turnsSaid(1, 61));
  });

  it("sends only what came since when it is followed again from the last message the page had", async () => {
    const ann = await person();
    const chat = await startedChat(ann, "Resumed");
    await kept(ann, chat.id, 60);
    // Read as it was written, as a chat its person asks in is.
    await ann.api.chats.markRead(chat.id);
    const opened = await follow(ann.api.chats, chat.id);
    const last = opened.messages().at(-1)?.id ?? 0;
    await kept(ann, chat.id, 1, { from: 61 });
    const resumed = await follow(ann.api.chats, chat.id, last);

    expect({
      older: resumed.updates[0]?.older,
      said: said(resumed.messages()),
    }).toStrictEqual({ older: undefined, said: turnsSaid(61, 61) });
  });

  it("opens with everything its person hadn't seen when that goes back further than a page, from the question of the first", async () => {
    const ann = await person();
    const chat = await startedChat(ann, "Away");
    await kept(ann, chat.id, 10);
    const opened = await follow(ann.api.chats, chat.id);
    // Read up to the tenth answer, the page closed; then sixty turns came
    // while away.
    await ann.api.chats.markRead(chat.id);
    const seen = opened.messages();
    opened.stop();
    await kept(ann, chat.id, 60, { from: 11 });
    const back = await follow(ann.api.chats, chat.id);

    expect({
      first: said(seen).length,
      seenUpTo: back.updates[0]?.seenUpTo,
      lastSeen: seen.at(-1)?.id,
      older: back.updates[0]?.older,
      said: said(back.messages()),
    }).toStrictEqual({
      first: 20,
      seenUpTo: seen.at(-1)?.id,
      lastSeen: seen.at(-1)?.id,
      older: true,
      said: turnsSaid(11, 70),
    });
  });

  it("is read by its person alone, and only before a message that is one", async () => {
    const ann = await person();
    const ben = await person();
    const chat = await startedChat(ann, "Mine");
    await kept(ann, chat.id, 30);
    // Read as it was written, as a chat its person asks in is.
    await ann.api.chats.markRead(chat.id);
    const opened = await follow(ann.api.chats, chat.id);
    const before = opened.messages()[0]?.id ?? 1;

    expect({
      ben: await outcome(ben.api.chats.history(chat.id, before)),
      unknown: await outcome(
        ann.api.chats.history(crypto.randomUUID(), before)
      ),
      bounds: await Promise.all(
        [0, -1, 1.5, Number.NaN, "10"].map(
          async (bad) =>
            // @ts-expect-error -- what a page must not send
            await outcome(ann.api.chats.history(chat.id, bad))
        )
      ),
    }).toStrictEqual({
      ben: "agent.chat_not_found",
      unknown: "agent.chat_not_found",
      bounds: Array.from({ length: 5 }, () => "agent.invalid_request"),
    });
  });

  it("keeps a turn longer than a page whole on one page, from its question", async () => {
    const ann = await person();
    const chat = await startedChat(ann, "Long turn");
    await kept(ann, chat.id, 5);
    // One turn of 30 steps: 62 messages, more than a page.
    await kept(ann, chat.id, 1, { steps: 30, from: 6 });
    await kept(ann, chat.id, 2, { from: 7 });
    await ann.api.chats.markRead(chat.id);
    const opened = await follow(ann.api.chats, chat.id);
    const pages = await readBack(ann.api.chats, chat.id, opened.messages());

    expect({
      startsAt: opened.messages()[0]?.role,
      opened: said(opened.messages()),
      readBack: said(pages.toReversed().flat()),
    }).toStrictEqual({
      startsAt: "user",
      opened: turnsSaid(6, 8),
      readBack: turnsSaid(1, 5),
    });
  });

  it("opens a backlog larger than one update carries at its newest page, all of it new, the rest read back a page at a time, each message once and in order", async () => {
    const someone = await person();
    const chat = await startedChat(someone, "Long");
    // Six answers of about 1.5 MB: more than one update carries.
    await storedInChat(
      objectOf(someone),
      chat.id,
      someone.userId,
      largeTurns(6).map((message) => ({ message }))
    );

    const followed = await follow(someone.api.chats, chat.id);
    const [first] = await vi.waitFor(
      () => {
        expect(followed.updates.length).toBeGreaterThan(0);
        return followed.updates;
      },
      { timeout: 30_000, interval: 100 }
    );
    const opened = answersIn(followed.messages());
    const read = await readBack(
      someone.api.chats,
      chat.id,
      followed.messages()
    );
    const all = [...read.toReversed().flat(), ...followed.messages()];
    const ids = all.map(({ id }) => id);

    expect({
      window: { older: first?.older, unreadBefore: first?.unreadBefore },
      newest: opened.length > 0 && opened.length < 6,
      answers: answersIn(all),
      once: new Set(ids).size === ids.length,
      inOrder: ids.every((id, at) => at === 0 || id > (ids[at - 1] ?? 0)),
    }).toStrictEqual({
      window: { older: true, unreadBefore: true },
      newest: true,
      answers: [1, 2, 3, 4, 5, 6].map((n) => `Answer ${n}`),
      once: true,
      inOrder: true,
    });
  });

  it("reads back a page of large answers within what one answer may carry, the rest on the pages before it", async () => {
    const someone = await person();
    const chat = await startedChat(someone, "Long");
    // More than one answer of the object may carry (32 MiB), in turns
    // fewer than a page's.
    await storedInChat(
      objectOf(someone),
      chat.id,
      someone.userId,
      largeTurns(24).map((message) => ({ message }))
    );
    // Read to its end, so it opens on its newest page.
    await someone.api.chats.markRead(chat.id);
    const followed = await follow(someone.api.chats, chat.id);

    const read = await readBack(
      someone.api.chats,
      chat.id,
      followed.messages()
    );

    expect({
      pages: read.length > 1,
      answers: answersIn([...read.toReversed().flat(), ...followed.messages()]),
    }).toStrictEqual({
      pages: true,
      answers: Array.from({ length: 24 }, (_, at) => `Answer ${at + 1}`),
    });
  });

  it("reads nothing of another chat before a message of its, nor past the chat's last", async () => {
    const ann = await person();
    const mine = await startedChat(ann, "Mine");
    const other = await startedChat(ann, "Other");
    await kept(ann, mine.id, 3);
    // Longer: each chat numbers its own messages, so the other's last
    // names a place past all of this one's.
    await kept(ann, other.id, 4);
    const elsewhere = await follow(ann.api.chats, other.id);
    const otherLast = elsewhere.messages().at(-1)?.id ?? 1;
    const mineOpened = await follow(ann.api.chats, mine.id);
    const saidBefore = async (before: number) => {
      const page = await ann.api.chats.history(mine.id, before);
      return said(page.messages);
    };

    expect({
      // Another chat's message names a place, never what is there.
      beforeOther: await saidBefore(otherLast),
      // Past the chat's last message: its newest page, as the watch's.
      aboveAll: await saidBefore(Number.MAX_SAFE_INTEGER),
    }).toStrictEqual({
      beforeOther: said(mineOpened.messages()),
      aboveAll: said(mineOpened.messages()),
    });
  });

  it("opens a chat that slept reading no more rows of pi's log for a long chat than for a shorter one", async () => {
    /** The rows of pi's log a chat of `turns` turns reads to open, its object asleep. */
    const toOpen = async (turns: number) => {
      const ann = await person();
      const chat = await startedChat(ann, "Long");
      const ids = await kept(ann, chat.id, turns);
      const object = chatSession(env, {
        workspaceId: personalWorkspaceId(ann.userId),
        chatId: chatIdSchema.parse(chat.id),
      });
      // As its turns would have left it: its list and search told of
      // every message, which a page following it tells.
      const told = await follow(ann.api.chats, chat.id);
      await vi.waitFor(
        async () => {
          await expect(
            runInDurableObject(object, (_instance, state) =>
              state.storage.kv.get("listedThrough")
            )
          ).resolves.toBe(ids.at(-1));
        },
        { timeout: 20_000 }
      );
      told.stop();
      await asleep(object);
      return await piRowsOf(object, async (instance) => {
        const opened = await instance.fetch(
          new Request(`https://chat/watch?person=${ann.userId}&after=&seen=`, {
            headers: { Upgrade: "websocket" },
          })
        );
        opened.webSocket?.accept();
        opened.webSocket?.close(1000, "Done");
      });
    };

    const [short, page, long] = [
      await toOpen(10),
      await toOpen(80),
      await toOpen(400),
    ];
    expect({ short: short <= page, long }).toStrictEqual({
      short: true,
      long: page,
    });
  });
});
