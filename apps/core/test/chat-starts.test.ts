import { actorOf } from "@grasp-os/shared/audit";
import type {
  ChatListUpdate,
  ChatMessage,
  ChatStart,
  ChatUpdate,
} from "@grasp-os/shared/chat";
import { chatIdSchema } from "@grasp-os/shared/ids";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { chatStoredBytesMax } from "../src/agent-conversation.ts";
import { personalWorkspaceId } from "../src/chats-rpc.ts";
import { chatSession, workspace } from "../src/durable-objects.ts";
import { model, pausedReply, says } from "./agent-chat.ts";
import { mockIdp } from "./idp.ts";
import { fakeProvider } from "./model-provider.ts";
import { openRpc, outcome, signedInApi } from "./sign-in.ts";
import { startedChat } from "./started-chats.ts";
import { teamsConversationOf } from "./teams-door.ts";

// A chat the page names itself, which the question that starts it makes
// (`ChatQuestion.start`), as T3 Code and the AI SDK's chat template name
// a new thread in the browser. The ways it can fail come first: a start
// takes over a chat already there (the person's own, or a deleted one),
// touches or shows another person's chat with the same ID, says whether
// an ID is anyone's, makes a chat twice (a retry, two tabs at once, a
// restart in between), makes one past the person's most, or a read of the
// new chat on the same connection finds none yet; or a chat started to keep
// to the company's Brain is there without that, when the connection broke
// as it was made, or takes it on or loses it by a repeat.

const idp = mockIdp();

/** A member signed in on a connection of their own. */
const person = async () => await signedInApi(idp, "user");
type Person = Awaited<ReturnType<typeof person>>;

/** Another connection of `someone`'s, as a second tab opens one. */
const tabOf = async (someone: Person) => {
  const { core } = await openRpc(someone.session);
  return await core.authenticate().chats;
};

/** The object that holds `someone`'s chats. */
const objectOf = ({ userId }: { userId: string }) =>
  workspace(env, personalWorkspaceId(userId));

/** `someone`'s chat `chatId` by its ref. */
const refOf = (someone: Person, chatId: string) => ({
  workspaceId: personalWorkspaceId(someone.userId),
  chatId: chatIdSchema.parse(chatId),
});

/** A start, as a page makes one, its key the question's. */
const startOf = (title: string, key = crypto.randomUUID()): ChatStart => ({
  key,
  title,
});

/** The question that starts a chat with `start`. */
const startingWith = (start: ChatStart, text = "Where are we?") => ({
  key: start.key,
  text,
  model,
  start,
});

/** Follows a chat, keeping its messages as they come. */
const follow = async (chats: Person["api"]["chats"], chatId: string) => {
  const updates: ChatUpdate[] = [];
  await chats.watch(chatId, null, (update) => {
    updates.push(update);
  });
  return {
    updates,
    messages: (): ChatMessage[] => updates.flatMap(({ messages }) => messages),
  };
};

/** What the person reads: each question's and answer's words. */
const said = (messages: readonly ChatMessage[]) =>
  messages.flatMap((message) =>
    (message.role === "user" || message.role === "assistant") &&
    message.text !== ""
      ? [{ role: message.role, text: message.text }]
      : []
  );

/** The titles of the person's chats in their list, in order of title. */
const titlesOf = async (chats: Person["api"]["chats"]): Promise<string[]> => {
  const listed = await chats.list();
  return listed.map(({ title }) => title).toSorted();
};

/** Waits until `check` holds. */
const until = async (check: () => void | Promise<void>) => {
  await vi.waitFor(check, { timeout: 10_000 });
};

describe("a chat a page starts", () => {
  it("is made by its first question, in the same call, and its page follows it at once on the same connection", async () => {
    const ann = await person();
    await fakeProvider(says("We are on track."));
    const lists: ChatListUpdate[] = [];
    await ann.api.chats.watchList((update) => {
      lists.push(update);
    });
    const chatId = crypto.randomUUID();
    const start = startOf("Where are we?");
    // As the page does: the question goes, then the chat's page reads and
    // follows it at once, before core answered the question.
    const sent = ann.api.chats.send(chatId, startingWith(start));
    const [summary, follower] = await Promise.all([
      ann.api.chats.summary(chatId),
      follow(ann.api.chats, chatId),
    ]);
    await sent;
    await until(() => {
      expect(said(follower.messages())).toStrictEqual([
        { role: "user", text: "Where are we?" },
        { role: "assistant", text: "We are on track." },
      ]);
    });
    const listed = await ann.api.chats.list();
    expect({
      summary: { id: summary.id, title: summary.title },
      listed: listed.map(({ id, title }) => ({ id, title })),
      // Never twice in the list, however its updates came.
      rows: lists.every(
        (update) => update.chats.filter(({ id }) => id === chatId).length <= 1
      ),
      key: follower
        .messages()
        .find((message) => message.role === "user" && message.key === start.key)
        ?.text,
    }).toStrictEqual({
      summary: { id: chatId, title: "Where are we?" },
      listed: [{ id: chatId, title: "Where are we?" }],
      rows: true,
      key: "Where are we?",
    });
  });

  it("is made once, its question asked once, however often the page sends it and from however many tabs at once", async () => {
    const ann = await person();
    const { reply, release } = pausedReply(says("Once."), 1);
    await fakeProvider(reply);
    const tab = await tabOf(ann);
    const chatId = crypto.randomUUID();
    const question = startingWith(startOf("Twice at once"));
    // Two tabs at once, then again once it was taken, as a page that never
    // heard the answer sends it.
    await Promise.all([
      ann.api.chats.send(chatId, question),
      tab.send(chatId, question),
    ]);
    await ann.api.chats.send(chatId, question);
    const follower = await follow(ann.api.chats, chatId);
    release();
    await until(() => {
      expect(said(follower.messages()).at(-1)?.text).toBe("Once.");
    });
    // What a repeat names isn't checked again: what Make something makes,
    // which her role doesn't build, it would refuse only for a new chat.
    await ann.api.chats.send(chatId, {
      ...question,
      start: { ...question.start, make: { kind: "app" } },
    });
    expect({
      said: said(follower.messages()),
      listed: await titlesOf(ann.api.chats),
    }).toStrictEqual({
      said: [
        { role: "user", text: "Where are we?" },
        { role: "assistant", text: "Once." },
      ],
      listed: ["Twice at once"],
    });
  });

  it("takes over no chat already there, the person's own or deleted ones included, and refuses another start of the same ID", async () => {
    const ann = await person();
    await fakeProvider(says("Noted."), says("Noted again."));
    const tab = await tabOf(ann);
    // Two tabs name the same chat with starts of their own: one makes it.
    const chatId = crypto.randomUUID();
    const outcomes = await Promise.all([
      outcome(ann.api.chats.send(chatId, startingWith(startOf("First")))),
      outcome(tab.send(chatId, startingWith(startOf("Second")))),
    ]);
    const own = await startedChat(ann, "Own");
    const deleted = await startedChat(ann, "Deleted");
    const deletedStart = startOf("Deleted again");
    await ann.api.chats.remove(deleted.id);
    expect({
      outcomes: outcomes.toSorted(),
      // Their own chat, named as new: neither asked in nor renamed.
      own: await outcome(
        ann.api.chats.send(own.id, startingWith(startOf("Taken over")))
      ),
      ownNow: await ann.api.chats.summary(own.id),
      // A deleted chat's ID stays taken, for its person too.
      deleted: await outcome(
        ann.api.chats.send(deleted.id, startingWith(deletedStart))
      ),
      // Nor is a file attached to one under a start.
      attached: await outcome(
        ann.api.chats.attachFile(
          own.id,
          { name: "notes.txt", bytes: new TextEncoder().encode("Notes") },
          crypto.randomUUID(),
          startOf("Taken over")
        )
      ),
    }).toMatchObject({
      outcomes: ["agent.chat_not_found", "ok"],
      own: "agent.chat_not_found",
      ownNow: { id: own.id, title: "Own" },
      deleted: "agent.chat_not_found",
      attached: "agent.chat_not_found",
    });
    // The start that made it named it: the other made nothing.
    const { title } = await ann.api.chats.summary(chatId);
    expect({
      title: ["First", "Second"].includes(title),
      listed: await titlesOf(ann.api.chats),
    }).toStrictEqual({ title: true, listed: [title, "Own"].toSorted() });
  });

  it.each<{ made: string; first?: true; repeat?: true }>([
    { made: "the company's Brain", first: true },
    { made: "all its person may read", repeat: true },
  ])(
    "keeps to $made from the moment it is made, whatever a repeat of its start says",
    async ({ first, repeat }) => {
      const ann = await person();
      const chatId = crypto.randomUUID();
      const { key, title } = startOf("Depots");
      const narrowed = async () =>
        await chatSession(env, refOf(ann, chatId)).nextOnDraft(
          ann.userId,
          null
        );
      // Made, and nothing after: the connection broke right then.
      await objectOf(ann).startChat(chatId, ann.userId, {
        key,
        title,
        companyBrain: first,
        by: actorOf({ userId: ann.userId, staff: false }),
      });
      const made = await narrowed();
      await ann.api.chats.attachFile(
        chatId,
        { name: "notes.txt", bytes: new TextEncoder().encode("Notes") },
        crypto.randomUUID(),
        { key, title, companyBrain: repeat }
      );

      expect({ made, repeated: await narrowed() }).toStrictEqual({
        made: first === true,
        repeated: first === true,
      });
    }
  );

  it("makes one chat for a start's key, however many IDs it is sent with at once", async () => {
    const ann = await person();
    const tab = await tabOf(ann);
    const start = startOf("One key");
    const outcomes = await Promise.all([
      outcome(
        ann.api.chats.attachFile(
          crypto.randomUUID(),
          { name: "a.txt", bytes: new TextEncoder().encode("A") },
          crypto.randomUUID(),
          start
        )
      ),
      outcome(
        tab.attachFile(
          crypto.randomUUID(),
          { name: "b.txt", bytes: new TextEncoder().encode("B") },
          crypto.randomUUID(),
          start
        )
      ),
    ]);

    expect({
      outcomes: outcomes.toSorted(),
      listed: await titlesOf(ann.api.chats),
    }).toStrictEqual({
      outcomes: ["agent.chat_not_found", "ok"],
      listed: ["One key"],
    });
  });

  it("makes the person a chat of their own under an ID another person's chat has, which neither sees nor changes, and refuses a read of one they have not as it refuses one that isn't an ID", async () => {
    const ann = await person();
    const ben = await person();
    await fakeProvider(says("Ben's answer."), says("Ann's answer."));
    const shared = crypto.randomUUID();
    await ben.api.chats.send(shared, startingWith(startOf("Ben's")));
    const benFollows = await follow(ben.api.chats, shared);
    await until(() => {
      expect(said(benFollows.messages()).at(-1)?.text).toBe("Ben's answer.");
    });
    const deleted = await startedChat(ben, "Ben's deleted");
    await ben.api.chats.remove(deleted.id);
    // A chat core named itself (a chat app's conversation, a wake-up's).
    const corenamed = await teamsConversationOf(ben.userId);
    // Ann reads none of them: each as an ID nobody has, or no ID at all.
    const reads = {
      bens: await outcome(ann.api.chats.summary(shared)),
      deleted: await outcome(ann.api.chats.summary(deleted.id)),
      corenamed: await outcome(ann.api.chats.summary(corenamed.chatId)),
      nobodys: await outcome(ann.api.chats.summary(crypto.randomUUID())),
      notAnId: await outcome(ann.api.chats.summary("not-a-uuid")),
    };
    // Ann names chats of her own under the same IDs, Ben's deleted one's
    // included: hers, in her own object.
    await ann.api.chats.send(shared, startingWith(startOf("Ann's")));
    await ann.api.chats.attachFile(
      deleted.id,
      { name: "a.txt", bytes: new TextEncoder().encode("A") },
      crypto.randomUUID(),
      startOf("Ann's second")
    );
    const annFollows = await follow(ann.api.chats, shared);
    await until(() => {
      expect(said(annFollows.messages()).at(-1)?.text).toBe("Ann's answer.");
    });

    expect({
      reads,
      notAnId: await outcome(
        ann.api.chats.send("not-a-uuid", startingWith(startOf("Odd")))
      ),
      anns: await titlesOf(ann.api.chats),
      annSays: said(annFollows.messages()),
      bens: await titlesOf(ben.api.chats),
      benSays: said(benFollows.messages()),
      bensDeleted: await outcome(ben.api.chats.summary(deleted.id)),
    }).toStrictEqual({
      reads: {
        bens: "agent.chat_not_found",
        deleted: "agent.chat_not_found",
        corenamed: "agent.chat_not_found",
        nobodys: "agent.chat_not_found",
        notAnId: "agent.chat_not_found",
      },
      notAnId: "agent.chat_not_found",
      anns: ["Ann's", "Ann's second"],
      annSays: [
        { role: "user", text: "Where are we?" },
        { role: "assistant", text: "Ann's answer." },
      ],
      bens: ["Ben's"],
      benSays: [
        { role: "user", text: "Where are we?" },
        { role: "assistant", text: "Ben's answer." },
      ],
      bensDeleted: "agent.chat_not_found",
    });
  });

  it("is made once its object restarted between making it and taking its first question", async () => {
    const ann = await person();
    await fakeProvider(says("After the restart."));
    const chatId = crypto.randomUUID();
    const start = startOf("Restarted");
    // Its first file's call makes it; then the object restarts, before the
    // question went.
    const file = await ann.api.chats.attachFile(
      chatId,
      { name: "plan.txt", bytes: new TextEncoder().encode("The plan.") },
      crypto.randomUUID(),
      start
    );
    await runInDurableObject(objectOf(ann), (_instance, state) => {
      state.abort("Restarted by the test");
    }).catch(() => {
      // Aborting fails the call that aborted: that is the restart.
    });
    await ann.api.chats.send(chatId, {
      ...startingWith(start, "What's the plan?"),
      files: [file.id],
    });
    const follower = await follow(ann.api.chats, chatId);
    await until(() => {
      expect(said(follower.messages()).at(-1)?.text).toBe("After the restart.");
    });
    expect({
      said: said(follower.messages()),
      listed: await titlesOf(ann.api.chats),
    }).toStrictEqual({
      said: [
        { role: "user", text: "What's the plan?" },
        { role: "assistant", text: "After the restart." },
      ],
      listed: ["Restarted"],
    });
  });

  it("is named by a lower-case UUID of a version, never by the nil or the max UUID, nor another spelling of one", async () => {
    const ann = await person();
    const upper = crypto.randomUUID().toUpperCase();
    const ids = [
      upper,
      "00000000-0000-0000-0000-000000000000",
      "ffffffff-ffff-ffff-ffff-ffffffffffff",
      `{${crypto.randomUUID()}}`,
    ];
    const outcomes = await Promise.all(
      ids.map(
        async (id) =>
          await outcome(ann.api.chats.send(id, startingWith(startOf("Odd"))))
      )
    );

    expect({
      outcomes,
      listed: await ann.api.chats.list(),
    }).toStrictEqual({
      outcomes: ids.map(() => "agent.chat_not_found"),
      listed: [],
    });
  });

  it("stays made when its first question is refused, and takes the same question again, sent right, in the same chat", async () => {
    const ann = await person();
    await fakeProvider(says("Now it goes."));
    const chatId = crypto.randomUUID();
    const start = startOf("Refused first");
    // A model the company doesn't offer refuses the question, not the chat.
    const refused = await outcome(
      ann.api.chats.send(chatId, {
        ...startingWith(start),
        model: "openai/not-a-model",
      })
    );
    const between = await titlesOf(ann.api.chats);
    await ann.api.chats.send(chatId, startingWith(start));
    const follower = await follow(ann.api.chats, chatId);
    await until(() => {
      expect(said(follower.messages()).at(-1)?.text).toBe("Now it goes.");
    });

    expect({
      refused,
      between,
      said: said(follower.messages()),
      listed: await titlesOf(ann.api.chats),
    }).toStrictEqual({
      refused: "model.not_allowed",
      between: ["Refused first"],
      said: [
        { role: "user", text: "Where are we?" },
        { role: "assistant", text: "Now it goes." },
      ],
      listed: ["Refused first"],
    });
  });
});

// Past the person's storage's most (agent-conversation.ts
// `chatStoredBytesMax`), their search index takes no more, and new chats
// start as ever: what is said meanwhile waits, marked per chat, and is read
// from each chat again, a page at a time, once deleting chats made room
// (workspace.ts `#catchUpSearch`). The ways it can fail: a new chat
// refused; what was said lost from search for good, as a chat told it
// while its index caught up; the person never told search misses it; a
// chat that can't be read waking their object for ever, or holding up the
// rest; a message indexed twice.

/** Grows `someone`'s object's storage past its most, as a chat's own test does (chat-object-files.test.ts). */
const filled = async (someone: Person) => {
  await runInDurableObject(objectOf(someone), (_instance, state) => {
    state.storage.sql.exec("CREATE TABLE filler (bytes BLOB)");
    state.storage.sql.exec(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
       INSERT INTO filler SELECT randomblob(1048576) FROM n`,
      Math.ceil(chatStoredBytesMax / 1_048_576) + 5
    );
  });
};

/** Makes room in `someone`'s storage again, as deleting chats does. */
const roomAgain = async (someone: Person) => {
  await runInDurableObject(objectOf(someone), (_instance, state) => {
    state.storage.sql.exec("DROP TABLE filler");
  });
};

/** Asks `text` in `someone`'s chat `chatId`, once it is answered and their list and search were told. */
const askIn = async (someone: Person, chatId: string, text: string) => {
  await someone.api.chats.send(chatId, { text, model });
  await until(async () => {
    const listed = await someone.api.chats.list();
    expect(listed.find(({ id }) => id === chatId)).toMatchObject({
      running: false,
      unread: true,
    });
  });
  await someone.api.chats.markRead(chatId);
};

/** The titles of `someone`'s chats a search for `word` finds. */
const foundBy = async (someone: Person, word: string) => {
  const hits = await someone.api.chats.search(word);
  return hits.map(({ chat }) => chat.title);
};

/** Whether search covers all `someone` said, as their list says it when followed. */
const covers = async (someone: Person) => {
  const first = Promise.withResolvers<boolean>();
  const followed = await someone.api.chats.watchList((update) => {
    first.resolve(update.searchComplete);
  });
  const complete = await first.promise;
  await followed.release();
  return complete;
};

/** When `someone`'s object's alarm goes next, from now; null for none. */
const alarmIn = async (someone: Person) =>
  await runInDurableObject(objectOf(someone), async (_instance, state) => {
    const at = await state.storage.getAlarm();
    return at === null ? null : at - Date.now();
  });

/**
 * Has `someone`'s object's alarm go now, as a finished deletion has it:
 * the runtime runs it by itself, as it runs each that comes due.
 */
const alarmNow = async (someone: Person) => {
  await runInDurableObject(objectOf(someone), async (_instance, state) => {
    await state.storage.setAlarm(Date.now());
  });
};

/** How many runs in a row read nothing into `someone`'s search index, each waiting longer (`searchCatchUpTries`). */
const backOffSteps = async (someone: Person) =>
  await runInDurableObject(
    objectOf(someone),
    (_instance, state) =>
      z.int().safeParse(state.storage.kv.get("searchCatchUpTries")).data ?? 0
  );

/** Where the search index of `someone`'s chat `chatId` stops (`unindexed_after`); null when it doesn't. */
const unindexedAfter = async (someone: Person, chatId: string) =>
  await runInDurableObject(
    objectOf(someone),
    (_instance, state) =>
      state.storage.sql
        .exec<{ after: number | null }>(
          "SELECT unindexed_after AS after FROM chats WHERE id = ?",
          chatId
        )
        .one().after
  );

/** An answer a tenth of what a page of what was said holds (chat-transcript.ts `saidPageChars`), led by `word`. */
const long = (word: string) =>
  `${word} ${"and the figures for the quarter look steady ".repeat(2300)}`.slice(
    0,
    100_000
  );

describe("a person's search past their storage's most", () => {
  it("lets a new chat start, leaves what is said then out of search, which says so, and finds it once deleting chats made room, each message indexed once", async () => {
    const ann = await person();
    await fakeProvider(says("Noted."), says("Noted."), says("Noted."));
    const kept = await startedChat(ann, "Kept");
    const old = await startedChat(ann, "Old");
    await askIn(ann, kept.id, "What about apricots?");
    await filled(ann);
    // A new chat starts, and is asked in, as a chat they had is.
    const oneMore = crypto.randomUUID();
    const started = await outcome(
      ann.api.chats.attachFile(
        oneMore,
        { name: "a.txt", bytes: new TextEncoder().encode("A") },
        crypto.randomUUID(),
        startOf("One more")
      )
    );
    await askIn(ann, oneMore, "Then cherries.");
    await askIn(ann, kept.id, "And bananas?");
    const whileFull = {
      started,
      before: await foundBy(ann, "apricots"),
      meanwhile: [
        ...(await foundBy(ann, "bananas")),
        ...(await foundBy(ann, "cherries")),
      ],
      covers: await covers(ann),
    };
    // Room again, as deleting chats makes it: what was said meanwhile is
    // read from the chats again as the deletion finishes.
    await roomAgain(ann);
    await ann.api.chats.remove(old.id);
    await runDurableObjectAlarm(objectOf(ann));
    const indexed = await runInDurableObject(
      objectOf(ann),
      (_instance, state) =>
        state.storage.sql
          .exec<{ chatId: string; rows: number }>(
            "SELECT chat_id AS chatId, count(*) AS rows FROM chat_search_rows GROUP BY chat_id"
          )
          .toArray()
    );
    expect({
      whileFull,
      afterwards: {
        bananas: await foundBy(ann, "bananas"),
        cherries: await foundBy(ann, "cherries"),
        covers: await covers(ann),
      },
      // Each question and answer once: two in the chat they kept, and the
      // question and answer in the new one.
      indexed: Object.fromEntries(
        indexed.map(({ chatId, rows }) => [chatId, rows])
      ),
      listed: await titlesOf(ann.api.chats),
      alarm: await alarmIn(ann),
    }).toStrictEqual({
      whileFull: {
        started: "ok",
        before: ["Kept"],
        meanwhile: [],
        covers: false,
      },
      afterwards: { bananas: ["Kept"], cherries: ["One more"], covers: true },
      indexed: { [kept.id]: 4, [oneMore]: 2 },
      listed: ["Kept", "One more"],
      alarm: null,
    });
  });

  it("finds what a chat told while its index caught up, before the chat noted it told it", async () => {
    const ann = await person();
    await fakeProvider(says("Noted."));
    const kept = await startedChat(ann, "Kept");
    await filled(ann);
    await askIn(ann, kept.id, "And bananas?");
    await roomAgain(ann);
    // The chat told it, but hasn't noted that it did yet, as when the
    // alarm runs between its telling and its noting.
    const after = await unindexedAfter(ann, kept.id);
    await runInDurableObject(
      chatSession(env, refOf(ann, kept.id)),
      (_instance, state) => {
        state.storage.kv.put("listedThrough", after);
      }
    );

    await alarmNow(ann);

    await until(async () => {
      await expect(covers(ann)).resolves.toBeTruthy();
    });
    await expect(foundBy(ann, "bananas")).resolves.toStrictEqual(["Kept"]);
  });

  it("reads a chat's many pages again, a page a run, and leaves no alarm once it has", async () => {
    const ann = await person();
    // Eleven such answers take two pages.
    const words = Array.from({ length: 11 }, (_, at) => `term${at}x`);
    await fakeProvider(...words.map((word) => says(long(word))));
    const kept = await startedChat(ann, "Kept");
    await filled(ann);
    for (const word of words) {
      // oxlint-disable-next-line no-await-in-loop -- one turn after the other
      await askIn(ann, kept.id, `Next ${word.slice(0, 4)}?`);
    }
    await roomAgain(ann);
    const before = await unindexedAfter(ann, kept.id);

    await alarmNow(ann);

    await until(async () => {
      await expect(covers(ann)).resolves.toBeTruthy();
    });
    expect({
      first: await foundBy(ann, words[0] ?? ""),
      last: await foundBy(ann, words[10] ?? ""),
      waited: before !== null,
      alarm: await alarmIn(ann),
    }).toStrictEqual({
      first: ["Kept"],
      last: ["Kept"],
      waited: true,
      alarm: null,
    });
  });

  it("stops waiting for a chat whose own object holds it no more, search then covering all there is, and reads the others", async () => {
    const ann = await person();
    await fakeProvider(says("Noted."), says("Noted."));
    const gone = await startedChat(ann, "Gone");
    const fine = await startedChat(ann, "Fine");
    await filled(ann);
    await askIn(ann, gone.id, "About apricots?");
    await askIn(ann, fine.id, "About bananas?");
    await roomAgain(ann);
    await chatSession(env, refOf(ann, gone.id)).erase();

    await alarmNow(ann);

    await until(async () => {
      await expect(covers(ann)).resolves.toBeTruthy();
    });
    expect({
      fine: await foundBy(ann, "bananas"),
      gone: await unindexedAfter(ann, gone.id),
      alarm: await alarmIn(ann),
    }).toStrictEqual({ fine: ["Fine"], gone: null, alarm: null });
  });

  it("waits, later each time, for a chat that can't be read for now, and reads the others meanwhile", async () => {
    const ann = await person();
    await fakeProvider(says("Noted."), says("Noted."));
    const stuck = await startedChat(ann, "Stuck");
    const fine = await startedChat(ann, "Fine");
    await filled(ann);
    await askIn(ann, stuck.id, "About apricots?");
    await askIn(ann, fine.id, "About bananas?");
    await roomAgain(ann);
    // Its object can't read what its messages said, for now.
    await runInDurableObject(
      chatSession(env, refOf(ann, stuck.id)),
      (_instance, state) => {
        state.storage.sql.exec(
          "ALTER TABLE pi_entries RENAME TO pi_entries_away"
        );
      }
    );

    await alarmNow(ann);

    // The fine chat read; then a run that read nothing, which waits its
    // first step before the next.
    await until(async () => {
      await expect(foundBy(ann, "bananas")).resolves.toStrictEqual(["Fine"]);
      await expect(backOffSteps(ann)).resolves.toBeGreaterThan(0);
    });
    const left = {
      stuck: (await unindexedAfter(ann, stuck.id)) !== null,
      covers: await covers(ann),
    };
    // Put back, and no alarm left behind.
    await runInDurableObject(
      chatSession(env, refOf(ann, stuck.id)),
      (_instance, state) => {
        state.storage.sql.exec(
          "ALTER TABLE pi_entries_away RENAME TO pi_entries"
        );
      }
    );
    await runInDurableObject(objectOf(ann), async (_instance, state) => {
      await state.storage.deleteAlarm();
    });
    expect(left).toStrictEqual({ stuck: true, covers: false });
  });
});
