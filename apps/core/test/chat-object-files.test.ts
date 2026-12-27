import { sha256HexOfBytes } from "@grasp-os/shared/encoding";
import { chatIdSchema } from "@grasp-os/shared/ids";
import type { ChatRef } from "@grasp-os/shared/ids";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { chatStoredBytesMax } from "../src/chat/assistant/conversation.ts";
import { pendingFileMs } from "../src/chat/file-records.ts";
import {
  chatFileKey,
  putChatFile,
  readChatFile,
} from "../src/chat/file-store.ts";
import { chatSession } from "../src/platform/durable-objects.ts";
import { chatOf, conversationIn, setObjectEnv } from "./agent-chat.ts";
import { allEvents } from "./audit-events.ts";
import { mockIdp } from "./idp.ts";
import { outcome, signedInWithRole } from "./sign-in.ts";

// A chat's files in its own object: each one's record there, its bytes in
// the deployment's bucket under the chat's prefix, checked against the
// record before it is shown, and gone with the chat (chat/file-store.ts,
// chat/file-records.ts).

const idp = mockIdp();

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

/** A PNG's first bytes: what core tells a picture by. */
const png = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);

/** A member's new chat, its ref, and its own object. */
const chatFor = async () => {
  const { userId } = await signedInWithRole(idp, "user");
  const made = await chatOf(userId);
  const ref: ChatRef = {
    workspaceId: made.id,
    chatId: chatIdSchema.parse(made.chat.id),
  };
  return { ...made, userId, ref, object: chatSession(env, ref) };
};

/** `chat`'s person, as who attaches. */
const personOf = (chat: Awaited<ReturnType<typeof chatFor>>) =>
  ({ type: "person", userId: chat.userId }) as const;

/** The card of a text file `notes.txt` of `bytes`, as an attach begins it. */
const cardOf = async (bytes: Uint8Array) => ({
  name: "notes.txt",
  type: "txt" as const,
  bytes: bytes.byteLength,
  storedBytes: bytes.byteLength,
  sha256: await sha256HexOfBytes(bytes),
});

/** Attaches `bytes` as the page's attach does: record, bytes, then checked. */
const attach = async (
  chat: Awaited<ReturnType<typeof chatFor>>,
  name: string,
  type: "txt" | "png",
  bytes: Uint8Array,
  key?: string
) => {
  const sha256 = await sha256HexOfBytes(bytes);
  const begun = await chat.object.beginFile(
    chat.userId,
    {
      name,
      type,
      bytes: bytes.byteLength,
      storedBytes: bytes.byteLength,
      sha256,
    },
    key
  );
  if (begun.ready !== undefined) {
    return begun.ready;
  }
  await putChatFile(env, chat.ref, begun.id, bytes, sha256);
  return await chat.object.fileStored(chat.userId, begun.id, {
    type: "person",
    userId: chat.userId,
  });
};

/** Picture `shot` of `chat` as its page reads it: its type there, its bytes from the bucket. */
const pictureOf = async (
  chat: Awaited<ReturnType<typeof chatFor>>,
  shot: { id: string }
) => {
  const type = await chat.object.ownPicture(chat.userId, shot.id);
  const bytes = await readChatFile(env, chat.ref, shot.id);
  return type === undefined || bytes === null ? undefined : { type, bytes };
};

/** The keys under the chat's prefix in the bucket. */
const keysOf = async (ref: ChatRef): Promise<string[]> => {
  const listed = await env.FILES.list({
    prefix: chatFileKey(ref, ""),
  });
  return listed.objects.map(({ key }) => key).toSorted();
};

describe("a chat's files in its own object", () => {
  it("are recorded there, kept in the bucket under the chat, and read back as the agent and model read them", async () => {
    const chat = await chatFor();
    const notes = await attach(chat, "notes.txt", "txt", utf8("Plain words."));
    const shot = await attach(chat, "shot.png", "png", png);

    const listed = await chat.object.files(chat.userId);
    const read = await chat.object.file(chat.userId, notes.id);
    const picture = await pictureOf(chat, shot);
    // Each audited once, as its person's, with its ID, type and size.
    const audited = await vi.waitFor(
      async () => {
        const events = await allEvents();
        const attached = events.filter(
          ({ action, target }) =>
            action === "chat.file_attached" && target?.id === chat.ref.chatId
        );
        expect(attached).toHaveLength(2);
        return attached;
      },
      { timeout: 10_000 }
    );
    expect({
      audited: audited.map(({ actor, detail }) => ({
        actor,
        file: detail.file,
        type: detail.type,
      })),
      listed: listed.map(({ id, question }) => ({ id, question })),
      text: read?.text,
      picture: picture === undefined ? undefined : [...picture.bytes],
      keys: await keysOf(chat.ref),
    }).toStrictEqual({
      audited: [
        {
          actor: { type: "person", userId: chat.userId },
          file: notes.id,
          type: "txt",
        },
        {
          actor: { type: "person", userId: chat.userId },
          file: shot.id,
          type: "png",
        },
      ],
      listed: [
        { id: notes.id, question: null },
        { id: shot.id, question: null },
      ],
      text: "Plain words.",
      picture: [...png],
      keys: [
        chatFileKey(chat.ref, notes.id),
        chatFileKey(chat.ref, shot.id),
      ].toSorted(),
    });
  });

  it("answers a repeat of the page's key with the file it attached, and none twice", async () => {
    const chat = await chatFor();
    const first = await attach(
      chat,
      "notes.txt",
      "txt",
      utf8("Once."),
      "key-1"
    );
    const again = await attach(
      chat,
      "notes.txt",
      "txt",
      utf8("Once."),
      "key-1"
    );
    const listed = await chat.object.files(chat.userId);
    expect({
      same: again.id === first.id,
      listed: listed.length,
    }).toStrictEqual({
      same: true,
      listed: 1,
    });
  });

  it("refuses an attach under a key whose file is another, before or after the first is stored, and keeps the first's bytes", async () => {
    const first = utf8("The first file.");
    const other = utf8("Another file, other bytes.");
    /**
     * Attaches `other` under `key` as a second upload does once the first
     * began: refused, or stored over the same file as the page's attach
     * would (chat/rpc.ts `attachFile`).
     */
    const again = async (
      chat: Awaited<ReturnType<typeof chatFor>>,
      key: string
    ) => {
      const card = await cardOf(other);
      const begun = await outcome(
        (async () => {
          const second = await chat.object.beginFile(chat.userId, card, key);
          if (second.ready === undefined) {
            await putChatFile(env, chat.ref, second.id, other, card.sha256);
            await chat.object.fileStored(
              chat.userId,
              second.id,
              personOf(chat)
            );
          }
        })()
      );
      return begun;
    };

    // While the first is still being stored.
    const pending = await chatFor();
    const firstCard = await cardOf(first);
    const begun = await pending.object.beginFile(
      pending.userId,
      firstCard,
      "key-1"
    );
    const whilePending = await again(pending, "key-1");
    await putChatFile(env, pending.ref, begun.id, first, firstCard.sha256);
    await pending.object.fileStored(
      pending.userId,
      begun.id,
      personOf(pending)
    );
    const pendingRead = await pending.object.file(pending.userId, begun.id);

    // Once the first is stored.
    const ready = await chatFor();
    const stored = await attach(ready, "notes.txt", "txt", first, "key-1");
    const onceReady = await again(ready, "key-1");
    const readyRead = await ready.object.file(ready.userId, stored.id);

    expect({
      whilePending,
      pendingText: pendingRead?.text,
      onceReady,
      readyText: readyRead?.text,
    }).toStrictEqual({
      whilePending: "agent.invalid_request",
      pendingText: "The first file.",
      onceReady: "agent.invalid_request",
      readyText: "The first file.",
    });
  });

  it("checks the bytes of a file stored already again as it is stored again, and refuses other bytes", async () => {
    const chat = await chatFor();
    const stored = await attach(chat, "notes.txt", "txt", utf8("Checked."));
    // Other bytes under its key since.
    await env.FILES.put(chatFileKey(chat.ref, stored.id), utf8("Not these."));

    await expect(
      outcome(
        chat.object.fileStored(chat.userId, stored.id, {
          type: "person",
          userId: chat.userId,
        })
      )
    ).resolves.toBe("agent.file_not_found");
  });

  it("shows none whose bytes aren't stored as its record says, and goes on refusing it", async () => {
    const chat = await chatFor();
    const bytes = utf8("Expected.");
    const begun = await chat.object.beginFile(chat.userId, {
      name: "notes.txt",
      type: "txt",
      bytes: bytes.byteLength,
      storedBytes: bytes.byteLength,
      sha256: await sha256HexOfBytes(bytes),
    });
    // Other bytes under its key: refused by the record's check.
    await env.FILES.put(chatFileKey(chat.ref, begun.id), utf8("Not these."));
    const by = { type: "person" as const, userId: chat.userId };
    const stored = await outcome(
      chat.object.fileStored(chat.userId, begun.id, by)
    );
    expect({
      stored,
      listed: await chat.object.files(chat.userId),
    }).toStrictEqual({
      stored: "agent.file_not_found",
      listed: [],
    });
  });

  it("removes one no question carried, bytes and all, also when its bytes' delete failed once and it is removed again, audited once, and keeps one a question carried", async () => {
    const chat = await chatFor();
    const loose = await attach(chat, "loose.txt", "txt", utf8("Loose."));
    const carried = await attach(chat, "carried.txt", "txt", utf8("Carried."));
    await runInDurableObject(chat.object, (_instance, state) => {
      state.storage.sql.exec(
        "UPDATE files SET message_id = 1 WHERE id = ?",
        carried.id
      );
    });
    const by = { type: "person" as const, userId: chat.userId };
    // The bucket refuses the first delete, as an outage would.
    let refused = 0;
    const restore = await setObjectEnv(chat.object, {
      FILES: new Proxy(env.FILES, {
        get: (target, name): unknown => {
          const value: unknown = Reflect.get(target, name);
          if (name === "delete" && refused === 0) {
            return async () => {
              refused += 1;
              await Promise.resolve();
              throw new Error("The bucket is away");
            };
          }
          return typeof value === "function" ? value.bind(target) : value;
        },
      }),
    });
    let failed: string;
    let meanwhile: string[];
    try {
      failed = await outcome(chat.object.removeFile(chat.userId, loose.id, by));
      const listedMeanwhile = await chat.object.files(chat.userId);
      meanwhile = listedMeanwhile.map(({ id }) => id);
      await chat.object.removeFile(chat.userId, loose.id, by);
    } finally {
      await restore();
    }
    const kept = await outcome(
      chat.object.removeFile(chat.userId, carried.id, by)
    );
    const listed = await chat.object.files(chat.userId);
    const removedEvents = async () => {
      const events = await allEvents();
      return events.filter(
        ({ action, target }) =>
          action === "chat.file_removed" && target?.id === chat.ref.chatId
      ).length;
    };
    await vi.waitFor(
      async () => {
        await expect(removedEvents()).resolves.toBeGreaterThan(0);
      },
      { timeout: 10_000 }
    );
    expect({
      failed: failed !== "ok",
      meanwhile,
      kept,
      listed: listed.map(({ id }) => id),
      keys: await keysOf(chat.ref),
      records: await runInDurableObject(chat.object, (_instance, state) =>
        state.storage.sql
          .exec<{ id: string }>("SELECT id FROM files")
          .toArray()
          .map(({ id }) => id)
      ),
      audited: await removedEvents(),
    }).toStrictEqual({
      failed: true,
      meanwhile: [carried.id],
      kept: "agent.file_not_found",
      listed: [carried.id],
      keys: [chatFileKey(chat.ref, carried.id)],
      records: [carried.id],
      audited: 1,
    });
  });

  it("audits no attach of one removed as its bytes were being checked, and refuses it", async () => {
    const chat = await chatFor();
    const bytes = utf8("Gone.");
    const sha256 = await sha256HexOfBytes(bytes);
    const begun = await chat.object.beginFile(chat.userId, {
      name: "gone.txt",
      type: "txt",
      bytes: bytes.byteLength,
      storedBytes: bytes.byteLength,
      sha256,
    });
    await putChatFile(env, chat.ref, begun.id, bytes, sha256);
    const by = { type: "person" as const, userId: chat.userId };
    // The bucket's check of its bytes answers as they were, once the test
    // says, by flags: workerd won't let one request wait on another's
    // promise.
    const hold = { reached: false, release: false };
    const restore = await setObjectEnv(chat.object, {
      FILES: new Proxy(env.FILES, {
        get: (target, name): unknown => {
          const value: unknown = Reflect.get(target, name);
          if (name === "head") {
            return async (key: string) => {
              const head = await target.head(key);
              hold.reached = true;
              while (!hold.release) {
                // oxlint-disable-next-line no-await-in-loop -- until the test says
                await scheduler.wait(20);
              }
              return head;
            };
          }
          return typeof value === "function" ? value.bind(target) : value;
        },
      }),
    });
    let stored: string;
    try {
      const storing = outcome(
        chat.object.fileStored(chat.userId, begun.id, by)
      );
      await vi.waitFor(
        () => {
          expect(hold.reached).toBeTruthy();
        },
        { timeout: 10_000 }
      );
      await chat.object.removeFile(chat.userId, begun.id, by);
      hold.release = true;
      stored = await storing;
    } finally {
      await restore();
    }
    const audited = async () => {
      const events = await allEvents();
      return events.flatMap(({ action, target }) =>
        action.startsWith("chat.file_") && target?.id === chat.ref.chatId
          ? [action]
          : []
      );
    };
    // Delivered in order: the attach before the removal, had there been one.
    await vi.waitFor(
      async () => {
        await expect(audited()).resolves.toContain("chat.file_removed");
      },
      { timeout: 10_000 }
    );
    expect({
      stored,
      audited: await audited(),
      listed: await chat.object.files(chat.userId),
    }).toStrictEqual({
      stored: "agent.file_not_found",
      audited: ["chat.file_removed"],
      listed: [],
    });
  });

  it("refuses anyone but the chat's person", async () => {
    const chat = await chatFor();
    const { userId: other } = await signedInWithRole(idp, "user");
    const begun = await outcome(
      chat.object.beginFile(other, {
        name: "notes.txt",
        type: "txt",
        bytes: 1,
        storedBytes: 1,
        sha256: "0".repeat(64),
      })
    );
    expect(begun).toBe("agent.chat_not_found");
  });

  it("drops a file never finished a day after it began, its bytes with it, as the next one is attached", async () => {
    const chat = await chatFor();
    const bytes = utf8("Never finished.");
    const begun = await chat.object.beginFile(chat.userId, {
      name: "stuck.txt",
      type: "txt",
      bytes: bytes.byteLength,
      storedBytes: bytes.byteLength,
      sha256: await sha256HexOfBytes(bytes),
    });
    await env.FILES.put(chatFileKey(chat.ref, begun.id), bytes);
    await runInDurableObject(chat.object, (_instance, state) => {
      state.storage.sql.exec(
        "UPDATE files SET created_at = ? WHERE id = ?",
        Date.now() - pendingFileMs - 1,
        begun.id
      );
    });
    const next = await attach(chat, "next.txt", "txt", utf8("Next."));
    const left = await runInDurableObject(chat.object, (_instance, state) =>
      state.storage.sql
        .exec<{ id: string }>("SELECT id FROM files ORDER BY id")
        .toArray()
        .map(({ id }) => id)
    );
    expect({ left, keys: await keysOf(chat.ref) }).toStrictEqual({
      left: [next.id],
      keys: [chatFileKey(chat.ref, next.id)],
    });
  });

  it("go with their chat, including a file being read and bytes whose record was never kept", async () => {
    const chat = await chatFor();
    const notes = await attach(chat, "notes.txt", "txt", utf8("Going."));
    // Bytes stored by an attach whose record never was.
    await env.FILES.put(
      chatFileKey(chat.ref, crypto.randomUUID()),
      utf8("Orphan.")
    );
    // The bucket has the bytes, but the chat is gone before they arrive.
    const files = env.FILES;
    const restore = await setObjectEnv(chat.object, {
      FILES: {
        list: files.list.bind(files),
        delete: files.delete.bind(files),
        get: async (key: string) => {
          const stored = await files.get(key);
          await chatSession(env, chat.ref).erase();
          return stored;
        },
      },
    });
    try {
      await expect(
        outcome(chat.object.file(chat.userId, notes.id))
      ).resolves.toBe("agent.chat_not_found");
    } finally {
      await restore();
    }
    await expect(
      runInDurableObject(chat.object, (instance) =>
        conversationIn(instance).runs.readAttachment()
      )
    ).resolves.toBeFalsy();
    await expect(keysOf(chat.ref)).resolves.toStrictEqual([]);
  });

  it("refuses a file or a question that would grow a chat whose storage holds its most, its others kept", async () => {
    const chat = await chatFor();
    const notes = await attach(chat, "notes.txt", "txt", utf8("Kept."));
    // Its object's storage grown past its most, as a long working chat's
    // tool results could grow it.
    const { object } = chat;
    await runInDurableObject(object, (_instance, state) => {
      state.storage.sql.exec("CREATE TABLE filler (bytes BLOB)");
      state.storage.sql.exec(
        `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
         INSERT INTO filler SELECT randomblob(1048576) FROM n`,
        Math.ceil(chatStoredBytesMax / 1_048_576) + 5
      );
    });
    const listed = await object.files(chat.userId);

    expect({
      listed: listed.map(({ id }) => id),
      refused: await outcome(attach(chat, "more.txt", "txt", utf8("More."))),
      asked: await outcome(chat.ask("One more?")),
    }).toStrictEqual({
      listed: [notes.id],
      refused: "agent.chat_full",
      asked: "agent.chat_full",
    });
  });
});
