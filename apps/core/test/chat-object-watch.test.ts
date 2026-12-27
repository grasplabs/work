import { waitingOf } from "@grasp-os/shared/chat";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { chatIdSchema } from "@grasp-os/shared/ids";
import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { z } from "zod";

import { withheldResult } from "../src/chat/assistant/agent.ts";
import { ChatCodeRuns } from "../src/chat/assistant/chat-code-runs.ts";
import {
  encodeBrainPin,
  brainVersionRead,
} from "../src/chat/assistant/history-access.ts";
import { maxQueuedChat } from "../src/chat/rpc.ts";
import { ChatTranscript, frameBytes } from "../src/chat/transcript.ts";
import { ChatWorkRecord } from "../src/chat/work.ts";
import { chatSession } from "../src/platform/durable-objects.ts";
import { watchEnds } from "../src/rpc/socket-watchers.ts";
import {
  askIn,
  model,
  pausedReply,
  personalChatsOf,
  says,
  setObjectEnv,
  steeredObjects,
  storedInChat,
  testRunOpening,
} from "./agent-chat.ts";
import { followChat as follow, followedChat } from "./chat-follow.ts";
import type { Frame } from "./chat-follow.ts";
import { steppedDb } from "./d1-faults.ts";
import { mockIdp } from "./idp.ts";
import { outcome, signedInWithRole } from "./sign-in.ts";

// A page's follow of a chat on the chat's own object (chat/sockets.ts):
// a socket of core's Worker's that hibernates with it, sent the chat's
// messages by position from its own transcript. Starts from the ways it
// can fail: someone else's page, a follow opened again from where the
// page got to, a chat gone under it, and one person's pages filling it.

const idp = mockIdp();

/** Whole turns take a while on CI. */
const slow = { timeout: 120_000 };

/** How long a test waits for what a socket carries, a slow machine too. */
const carried = { timeout: 10_000, interval: 50 };

/** A response of no model's that runs a code step for each of `runs`, `call-<run>` each. */
const stepsOf = (runs: readonly number[]) => ({
  message: {
    role: "assistant",
    content: runs.map((run) => ({
      type: "toolCall",
      id: `call-${run}`,
      name: "codemode",
      arguments: { code: "export default () => 1;" },
    })),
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
    stopReason: "toolUse",
    timestamp: Date.now(),
  },
});

/** The result of the code step of run `run` (`stepsOf`), saying `text`. */
const resultOf = (run: number, text: string) => ({
  message: {
    role: "toolResult",
    toolCallId: `call-${run}`,
    toolName: "codemode",
    content: [{ type: "text", text }],
    details: { runId: `run-${run}` },
    isError: false,
    timestamp: Date.now(),
  },
});

/** The change of what waits `frame` was sent at (`ChatWaits.at`); -1 for none. */
const waitsAt = (frame: Frame | undefined): number => frame?.waits?.at ?? -1;

/** What a page's frames last said the chat worked on, without when. */
const workedIn = (frames: readonly Frame[]) =>
  frames
    .findLast(({ worked }) => worked !== undefined)
    ?.worked?.map(({ kind, id, callId }) => ({ kind, id, callId }));

/** A chat of a person's of its own, asked in once, with its object. */
const askedChat = async () => {
  const { userId } = await signedInWithRole(idp, "user");
  const chats = await personalChatsOf(userId, says("Noted."));
  const { chat, ask } = await chats.newChat();
  await ask("Remember the gate code.");
  const object = chatSession(env, {
    workspaceId: chats.id,
    chatId: chatIdSchema.parse(chat.id),
  });
  return { userId, object, ask, chats, chatId: chat.id };
};

/** The last of a page's frames with what waits. */
const lastWaits = ({ frames }: { frames: readonly Frame[] }) =>
  frames.findLast(({ waits }) => waits !== undefined);

/** The connection requests `frame` says wait, by ID; none while they aren't read. */
const connectionsIn = (frame: Frame | undefined): string[] | undefined => {
  const read = frame?.waits && waitingOf(frame.waits, "connection");
  return read && "found" in read ? read.found.map(({ id }) => id) : undefined;
};

/**
 * The read of a chat's connection requests (chat/connections.ts
 * `chatRequests`).
 */
const connectionsRead = /from "permissions" where .*"chat_id".*order by/su;

/**
 * A chat with a page on it, each read of it `matches` from then on kept,
 * as the database had it, until it is let go (`release`).
 */
const slowlyReadChat = async (matches: RegExp) => {
  const { userId, object, chats, chatId } = await askedChat();
  const opened = async () => await followedChat(object, userId);
  const page = await opened();
  await vi.waitFor(() => {
    expect(lastWaits(page)).toBeDefined();
  }, carried);
  const reads: { released: boolean }[] = [];
  const restore = await setObjectEnv(object, {
    DB: steppedDb([
      [
        matches,
        async (run) => {
          const found = await run();
          const turn = { released: false };
          reads.push(turn);
          while (!turn.released) {
            // oxlint-disable-next-line no-await-in-loop -- until the test lets it go
            await scheduler.wait(10);
          }
          return found;
        },
      ],
    ]),
  });
  onTestFinished(async () => {
    for (const turn of reads) {
      turn.released = true;
    }
    await restore();
  });
  return {
    page,
    opened,
    reads,
    /** Lets the read at `index` in `reads` go, once it was made. */
    release: async (index: number) => {
      const turn = await vi.waitFor(() => {
        const made = reads[index];
        if (made === undefined) {
          throw new Error("Not read yet");
        }
        return made;
      }, carried);
      turn.released = true;
    },
    /** Tells the chat that what waits changed. */
    changed: async () => {
      await object.heldChanged(userId);
    },
    /** Asks for a connection in the chat: the request's ID. */
    ask: async () => {
      const id = crypto.randomUUID();
      await env.DB.prepare(
        "INSERT INTO permissions (id, subject_type, subject_id, object_type, object_id, actions, binding, status, requested_by, requested_at, workspace_id, chat_id, personal) VALUES (?, 'agent', 'assistant', 'connection', ?, '[\"mail.search\"]', 'MAIL', 'requested', ?, ?, ?, ?, 1)"
      )
        .bind(id, crypto.randomUUID(), userId, Date.now(), chats.id, chatId)
        .run();
      return id;
    },
    /** Declines request `id`. */
    answer: async (id: string) => {
      await env.DB.prepare(
        "UPDATE permissions SET status = 'revoked' WHERE id = ?"
      )
        .bind(id)
        .run();
    },
  };
};

describe("a chat followed on its own object", () => {
  it(
    "sends the chat's first page at once, then each message kept after, and from where the page got to only what came after",
    slow,
    async () => {
      const { userId, object, ask } = await askedChat();
      const watch = await follow(object, userId);
      if ("refused" in watch) {
        throw new Error(`Refused: ${watch.refused}`);
      }
      await vi.waitFor(() => {
        expect(watch.frames.length).toBeGreaterThan(0);
      }, carried);
      const [first] = watch.frames;
      const before = watch.messages().map(({ role }) => role);
      const last = watch.messages().at(-1)?.id ?? 0;

      await ask("And the depot?");
      await vi.waitFor(() => {
        expect(watch.messages().length).toBeGreaterThan(before.length + 1);
      }, carried);
      const again = await follow(object, userId, last);
      if ("refused" in again) {
        throw new Error(`Refused: ${again.refused}`);
      }
      await vi.waitFor(() => {
        expect(again.frames.length).toBeGreaterThan(0);
      }, carried);
      const ids = watch.messages().map(({ id }) => id);

      expect({
        first: { older: first?.older, seenUpTo: first?.seenUpTo },
        // The question and, last, its answer.
        before: { first: before.at(0), last: before.at(-1) },
        ordered: ids.toSorted((a, b) => a - b),
        again: again.messages().map(({ id }) => id),
      }).toStrictEqual({
        first: { older: false, seenUpTo: null },
        before: { first: "user", last: "assistant" },
        ordered: ids,
        again: ids.filter((id) => id > last),
      });
    }
  );

  it(
    "sends a page that follows again mid-answer the answer so far whole, then its message once, nothing it had again",
    slow,
    async () => {
      const { userId } = await signedInWithRole(idp, "user");
      const words = "All of it is in the depot now.";
      const answer = pausedReply(says(words), 4);
      const chats = await personalChatsOf(userId, answer.reply);
      const { chat, ask } = await chats.newChat();
      const object = chatSession(env, {
        workspaceId: chats.id,
        chatId: chatIdSchema.parse(chat.id),
      });
      const asking = ask("Where is it?");
      const page = await followedChat(object, userId);
      await vi.waitFor(() => {
        expect(
          page.frames.some(({ partial }) => (partial?.text ?? "") !== "")
        ).toBeTruthy();
      }, carried);
      // Its connection drops while the answer is written; it follows again
      // from the last message it has.
      const last = page.messages().at(-1)?.id ?? 0;
      page.close();
      const again = await followedChat(object, userId, last);
      await vi.waitFor(() => {
        expect(again.frames.length).toBeGreaterThan(0);
      }, carried);
      const [first] = again.frames;
      answer.release();
      await asking;
      await vi.waitFor(() => {
        expect(
          again
            .messages()
            .some((message) => "text" in message && message.text === words)
        ).toBeTruthy();
      }, carried);

      expect({
        first: {
          messages: first?.messages.length,
          from: first?.partial?.from,
          writing: (first?.partial?.text ?? "") !== "",
          window: first?.older,
        },
        had: again.messages().filter(({ id }) => id <= last).length,
        answered: again
          .messages()
          .filter((message) => "text" in message && message.text === words)
          .length,
      }).toStrictEqual({
        first: { messages: 0, from: 0, writing: true, window: undefined },
        had: 0,
        answered: 1,
      });
    }
  );

  it(
    "sends a page back after more than one update carries the newest window in place of what it had, the rest read back a page at a time",
    slow,
    async () => {
      const { userId, object, chats, chatId } = await askedChat();
      const page = await followedChat(object, userId);
      await vi.waitFor(() => {
        expect(page.frames.length).toBeGreaterThan(0);
      }, carried);
      const last = page.messages().at(-1)?.id ?? 0;
      page.close();
      // Said while it was away: more than one update carries.
      const said = await storedInChat(
        chats.stub,
        chatId,
        userId,
        Array.from({ length: 4 }, (_, at) => ({
          message: {
            role: "user",
            content: [
              { type: "text", text: `Filler ${at} ${"x".repeat(1_500_000)}` },
            ],
            timestamp: Date.now(),
          },
        }))
      );
      // A stub of its own: one an object restarted through stays broken.
      const reopened = chatSession(env, {
        workspaceId: chats.id,
        chatId: chatIdSchema.parse(chatId),
      });
      const again = await followedChat(reopened, userId, last);
      await vi.waitFor(() => {
        expect(again.frames.length).toBeGreaterThan(0);
      }, carried);
      const [window] = again.frames;
      const shown = (window?.messages ?? []).map(({ id }) => id);
      // What it missed before the window, as the page reads it back.
      const back = await reopened.history(userId, shown[0] ?? 1);

      expect({
        older: window?.older,
        seenUpTo: window?.seenUpTo,
        newest: shown.at(-1),
        missed: shown.every((id) => id > last),
        fits: shown.length < said.length,
        readBack: said.every(
          (id) =>
            shown.includes(id) || back.messages.some((one) => one.id === id)
        ),
      }).toStrictEqual({
        older: true,
        seenUpTo: undefined,
        newest: said.at(-1),
        missed: true,
        fits: true,
        readBack: true,
      });
    }
  );

  it(
    "sends a page back to a single message larger than one update carries that message as it is, never the newest window",
    slow,
    async () => {
      const { userId, object, chats, chatId } = await askedChat();
      const page = await followedChat(object, userId);
      await vi.waitFor(() => {
        expect(page.frames.length).toBeGreaterThan(0);
      }, carried);
      const last = page.messages().at(-1)?.id ?? 0;
      page.close();
      // Small as a row, past a frame as JSON: each character escaped.
      const [large] = await storedInChat(chats.stub, chatId, userId, [
        {
          message: {
            role: "user",
            content: [{ type: "text", text: "\u0001".repeat(800_000) }],
            timestamp: Date.now(),
          },
        },
      ]);
      const again = await followedChat(
        chatSession(env, {
          workspaceId: chats.id,
          chatId: chatIdSchema.parse(chatId),
        }),
        userId,
        last
      );
      await vi.waitFor(() => {
        expect(again.frames.length).toBeGreaterThan(0);
      }, carried);
      const [first] = again.frames;

      expect({
        window: first?.older,
        messages: first?.messages.map(({ id }) => id),
        large: JSON.stringify(first?.messages).length > frameBytes,
      }).toStrictEqual({ window: undefined, messages: [large], large: true });
    }
  );

  it(
    "sends with the messages what the chat shows besides: whether it runs, its provenance and what it worked on whole once and again only as they change, to every page and to one that follows after",
    slow,
    async () => {
      const { userId, object, ask } = await askedChat();
      const watch = await followedChat(object, userId);
      const other = await followedChat(object, userId);
      await vi.waitFor(() => {
        expect(watch.frames.length).toBeGreaterThan(0);
        expect(other.frames.length).toBeGreaterThan(0);
      }, carried);
      const [first] = watch.frames;
      await ask("And the depot?");
      const pages = [watch, other];
      /** Until every page says the chat worked on `listed`, without when. */
      const told = async (listed: unknown) => {
        await vi.waitFor(() => {
          expect(pages.map(({ frames }) => workedIn(frames))).toStrictEqual(
            pages.map(() => listed)
          );
        }, carried);
      };
      // Build it made an App: sent with nothing else changing.
      const app = { kind: "app" as const, id: crypto.randomUUID() };
      await object.partMade(userId, app, {
        name: "Desk",
        callId: "plan-1",
        makes: false,
      });
      await told([{ ...app, callId: "plan-1" }]);
      const madeAt = pages.map(({ frames }) => frames.length);
      // The agent's code sets out to write it, listed already: nothing to
      // send. Something else changes, and goes alone.
      const run = await object.openCodeRun(
        userId,
        crypto.randomUUID(),
        testRunOpening
      );
      await object.codeRunOf(userId, run, app);
      // What waits, read once each page followed, then again on the
      // change, alone.
      const lastOfEach = () =>
        pages.map(({ frames }) =>
          waitsAt(frames.findLast(({ waits }) => waits !== undefined))
        );
      const before = await vi.waitFor(() => {
        expect(lastOfEach().every((at) => at >= 0)).toBeTruthy();
        return lastOfEach();
      }, carried);
      await object.heldChanged(userId);
      await vi.waitFor(() => {
        expect(
          pages.map(
            ({ frames }, at) => waitsAt(frames.at(-1)) > (before[at] ?? 0)
          )
        ).toStrictEqual([true, true]);
      }, carried);
      const setOut = pages.map(({ frames }, at) =>
        frames.slice(madeAt[at]).filter(({ worked }) => worked !== undefined)
      );
      // Its write landed: sent once, in the step that wrote it.
      const heldAt = pages.map(({ frames }) => frames.length);
      await object.draftWritten(userId, run, app);
      await told([{ ...app, callId: testRunOpening.toolCallId }]);
      const landed = pages.map(
        ({ frames }, at) =>
          frames.slice(heldAt[at]).filter(({ worked }) => worked !== undefined)
            .length
      );
      await object.turnChecking(userId, true);
      await vi.waitFor(() => {
        expect(watch.frames.at(-1)).toMatchObject({ checking: true });
        expect(other.frames.at(-1)).toMatchObject({ checking: true });
      }, carried);
      const after = await followedChat(object, userId);
      await vi.waitFor(() => {
        expect(after.frames.length).toBeGreaterThan(0);
      }, carried);
      const made = [{ ...app, callId: testRunOpening.toolCallId }];

      expect({
        first: {
          running: first?.running,
          provenance: first?.provenance,
          worked: first?.worked,
        },
        // A turn over within one flush shows as its end alone.
        answered: watch.messages().at(-1)?.role,
        worked: [workedIn(watch.frames), workedIn(other.frames)],
        setOut: setOut.map((frames) => frames.length),
        landed,
        afterwards: workedIn(after.frames),
        // Sent again only when it changed: never in the last frame here,
        // nor the provenance after the first.
        workedLast: watch.frames.at(-1)?.worked,
        provenanceAgain: watch.frames
          .slice(1)
          .some(({ provenance }) => provenance !== undefined),
        stranger: await outcome(object.heldChanged("someone-else")),
      }).toStrictEqual({
        first: {
          running: false,
          provenance: { sources: [] },
          worked: [],
        },
        answered: "assistant",
        worked: [made, made],
        setOut: [0, 0],
        landed: [1, 1],
        afterwards: made,
        workedLast: undefined,
        provenanceAgain: false,
        stranger: "agent.chat_not_found",
      });
    }
  );

  it(
    "reads what the chat worked on and its provenance once for its followers, never again for updates that change neither",
    slow,
    async () => {
      const { userId, object } = await askedChat();
      const page = await followedChat(object, userId);
      await vi.waitFor(() => {
        expect(page.frames.length).toBeGreaterThan(0);
      }, carried);
      // Every read of either from here on, counted. Told by a count: the
      // object runs in its own context.
      const reads = { worked: 0, sources: 0 };
      // oxlint-disable-next-line typescript/unbound-method -- called with its record below
      const { list } = ChatWorkRecord.prototype;
      // oxlint-disable-next-line typescript/unbound-method -- called with its runs below
      const { sources } = ChatCodeRuns.prototype;
      const listed = vi
        .spyOn(ChatWorkRecord.prototype, "list")
        .mockImplementation(function read(this: ChatWorkRecord) {
          reads.worked += 1;
          return list.call(this);
        });
      const sourced = vi
        .spyOn(ChatCodeRuns.prototype, "sources")
        .mockImplementation(function read(this: ChatCodeRuns) {
          reads.sources += 1;
          return sources.call(this);
        });
      onTestFinished(() => {
        listed.mockRestore();
        sourced.mockRestore();
      });
      // Five updates in a row that change neither, each one waited for.
      for (const checking of [true, false, true, false, true]) {
        const from = page.frames.length;
        // oxlint-disable-next-line no-await-in-loop -- one update after the other
        await object.turnChecking(userId, checking);
        // oxlint-disable-next-line no-await-in-loop -- one update after the other
        await vi.waitFor(() => {
          expect(page.frames.slice(from).at(-1)).toMatchObject({ checking });
        }, carried);
      }

      expect(reads).toStrictEqual({ worked: 0, sources: 0 });
    }
  );

  it(
    "reads what the chat worked on from storage again for a follow that begins, as its object keeps it",
    slow,
    async () => {
      const { userId, object } = await askedChat();
      const page = await followedChat(object, userId);
      await vi.waitFor(() => {
        expect(page.frames.length).toBeGreaterThan(0);
      }, carried);
      // Kept in its storage by other than its own calls, as a test writing
      // it straight into the object's SQLite does.
      const app = crypto.randomUUID();
      await runInDurableObject(object, (_instance, state) => {
        state.storage.sql.exec(
          "INSERT INTO work (subject_kind, subject_id, turn_id, call_id, at) VALUES ('app', ?, NULL, NULL, ?)",
          app,
          Date.now()
        );
      });
      const before = workedIn(page.frames);
      const again = await followedChat(object, userId);
      await vi.waitFor(() => {
        expect(again.frames.length).toBeGreaterThan(0);
      }, carried);

      expect({
        before,
        begun: workedIn(again.frames),
      }).toStrictEqual({
        before: [],
        begun: [{ kind: "app", id: app, callId: null }],
      });
    }
  );

  it(
    "sends its followers each App write held for its person as it waits, and no more once decided",
    slow,
    async () => {
      const { userId, object, chats } = await askedChat();
      const watch = await follow(object, userId);
      if ("refused" in watch) {
        throw new Error(`Refused: ${watch.refused}`);
      }
      /** The writes the last waits sent lists, by ID. */
      const listedNow = () => {
        const waits = watch.frames.findLast((frame) => frame.waits)?.waits;
        const calls = waits && waitingOf(waits, "appWrite");
        return calls === undefined || !("found" in calls)
          ? undefined
          : calls.found.map(({ id }) => id);
      };
      await vi.waitFor(() => {
        expect(listedNow()).toStrictEqual([]);
      }, carried);
      const request = JSON.stringify({ title: "Gate code" });
      const now = Date.now();
      const held = await object.holdAppCall(
        userId,
        {
          agentId: chats.agent.agentId,
          appId: crypto.randomUUID(),
          function: "notes.create",
          kind: "mutation",
          request,
          requestHash: await sha256Hex(request),
        },
        now
      );
      await vi.waitFor(() => {
        expect(listedNow()).toStrictEqual([held.id]);
      }, carried);
      await object.decideHeldAppCall(
        { userId, staff: false },
        "web",
        held.id,
        { confirm: false },
        now
      );
      await vi.waitFor(() => {
        expect(listedNow()).toStrictEqual([]);
      }, carried);

      expect(watch.messages()).toHaveLength(
        watch.frames[0]?.messages.length ?? 0
      );
    }
  );

  it(
    "refuses anyone's page but its person's, and ends its follows once the chat is gone, refusing new ones",
    slow,
    async () => {
      const { userId, object } = await askedChat();
      const { userId: other } = await signedInWithRole(idp, "user");
      const stranger = await follow(object, other);
      const watch = await follow(object, userId);
      if ("refused" in watch) {
        throw new Error(`Refused: ${watch.refused}`);
      }
      await object.erase();
      await vi.waitFor(() => {
        expect(watch.closed.code).toBeDefined();
      }, carried);
      const after = await follow(object, userId);

      expect({ stranger, closed: watch.closed.code, after }).toStrictEqual({
        stranger: { refused: 404 },
        closed: watchEnds.gone,
        after: { refused: 404 },
      });
    }
  );

  it(
    "lets go of a person's oldest page once their pages fill it, and of none of anyone else's",
    slow,
    async () => {
      const { userId, object } = await askedChat();
      const pages = [];
      // One more than a person may hold, opened one after the other.
      for (let page = 0; page < 21; page += 1) {
        // oxlint-disable-next-line no-await-in-loop -- in order: the first is the oldest
        pages.push(await follow(object, userId));
      }
      const [oldest, next] = pages;
      if (
        oldest === undefined ||
        "refused" in oldest ||
        next === undefined ||
        "refused" in next
      ) {
        throw new Error("Refused");
      }
      await vi.waitFor(() => {
        expect(oldest.closed.code).toBeDefined();
      }, carried);

      expect({
        oldest: oldest.closed.code,
        next: next.closed.code,
      }).toStrictEqual({ oldest: watchEnds.displaced, next: undefined });
    }
  );

  it(
    "keeps serving a long chat whose every result its code read from somewhere, with a page following it, as its object wakes: a page read back, another page, its held writes, a turn",
    slow,
    async () => {
      const { userId } = await signedInWithRole(idp, "user");
      const chats = await personalChatsOf(userId, says("Noted."), says("Ok."));
      const { chat, ask } = await chats.newChat();
      await ask("Remember the gate code.");
      const object = chatSession(env, {
        workspaceId: chats.id,
        chatId: chatIdSchema.parse(chat.id),
      });
      // More distinct pins than one statement binds values. Each result
      // named a different person who is no longer a member.
      const runs = Array.from({ length: 150 }, (_, run) => run);
      await storedInChat(chats.stub, chat.id, userId, [
        stepsOf(runs),
        ...runs.map((run) => resultOf(run, `Result ${run}`)),
      ]);
      await runInDurableObject(object, (_instance, state) => {
        for (const run of runs) {
          state.storage.sql.exec(
            "INSERT INTO run_sources (run_id, source_id) VALUES (?, ?)",
            `run-${run}`,
            encodeBrainPin({ kind: "person", userId: crypto.randomUUID() })
          );
        }
      });
      const request = JSON.stringify({ title: "Gate code" });
      await object.holdAppCall(
        userId,
        {
          agentId: chats.agent.agentId,
          appId: crypto.randomUUID(),
          function: "notes.create",
          kind: "mutation",
          request,
          requestHash: await sha256Hex(request),
        },
        Date.now()
      );
      await followedChat(object, userId);
      /** What `entry` answers once the object woke again, its page still following. */
      const woken = async (entry: () => Promise<unknown>) => {
        await evictDurableObject(object);
        return await outcome(entry());
      };

      expect({
        history: await woken(async () => await object.history(userId, 1e9)),
        page: await woken(async () => await followedChat(object, userId)),
        held: await woken(
          async () => await object.heldAppCalls(userId, "web", Date.now())
        ),
        turn: await woken(
          async () =>
            await askIn(chats.stub, chatIdSchema.parse(chat.id), {
              text: "And now?",
              model,
            })
        ),
      }).toStrictEqual({ history: "ok", page: "ok", held: "ok", turn: "ok" });
    }
  );
});

/**
 * Holds the next call of `method` of the chat's transcript once `armed`
 * (`ChatTranscript`), before it reads (`before`) or after (`after`), until
 * `released`. Told by flags, never a promise: the chat's object runs in its
 * own context.
 */
const holdingTranscript = (
  method: "window" | "frameAfter",
  when: "before" | "after"
) => {
  const flags = { armed: false, held: false, released: false };
  const wait = async (): Promise<void> => {
    flags.armed = false;
    flags.held = true;
    while (!flags.released) {
      // oxlint-disable-next-line no-await-in-loop -- until the test lets it go
      await scheduler.wait(10);
    }
  };
  /** `read`, held as `when` says once armed. */
  const around = <A extends unknown[], R>(
    read: (this: ChatTranscript, ...args: A) => Promise<R>
  ) =>
    async function held(this: ChatTranscript, ...args: A): Promise<R> {
      if (flags.armed && when === "before") {
        await wait();
      }
      const result = await read.apply(this, args);
      if (flags.armed && when === "after") {
        await wait();
      }
      return result;
    };
  // The methods as they are, read before either is spied on.
  const { prototype } = ChatTranscript;
  // oxlint-disable-next-line typescript/unbound-method -- called with its transcript
  const { window: windowRead, frameAfter } = prototype;
  const spy =
    method === "window"
      ? vi.spyOn(prototype, "window").mockImplementation(around(windowRead))
      : vi
          .spyOn(prototype, "frameAfter")
          .mockImplementation(around(frameAfter));
  onTestFinished(() => {
    flags.released = true;
    spy.mockRestore();
  });
  return flags;
};

describe("a chat followed on its own object, while it reads", () => {
  it(
    "sends a page what it showed withheld as it reads as it goes out: more of it than one update carries as the newest window, which a check that fails meanwhile withholds again",
    slow,
    async () => {
      const { userId, object, chats, chatId } = await askedChat();
      // More results than one update carries, each from a run that read
      // a source, as large as a row keeps.
      const marker = `unmasked${crypto.randomUUID().replaceAll("-", "")}`;
      const runs = Array.from({ length: 12 }, (_, run) => run);
      const [, ...ids] = await storedInChat(chats.stub, chatId, userId, [
        stepsOf(runs),
        ...runs.map((run) =>
          resultOf(run, `${marker} ${"x".repeat(1_800_000)}`)
        ),
      ]);
      await runInDurableObject(object, (_instance, state) => {
        for (const run of runs) {
          state.storage.sql.exec(
            "INSERT INTO run_sources (run_id, source_id) VALUES (?, ?)",
            `run-${run}`,
            brainVersionRead(
              {
                source: { producer: "upload", id: crypto.randomUUID() },
                version: 1,
              },
              "person"
            )
          );
        }
      });
      // The object wakes, and the Brain can't say what was erased while
      // the flag says so.
      await evictDurableObject(object);
      const brain = { away: true };
      const restore = await setObjectEnv(object, {
        BRAIN_STORE: steeredObjects(env.BRAIN_STORE, {
          erasedOf:
            (own) =>
            async (...args) => {
              if (brain.away) {
                await Promise.resolve();
                throw new Error("The Brain is out of reach.");
              }
              return await own(...args);
            },
        }),
      });
      try {
        const page = await followedChat(object, userId);
        await vi.waitFor(() => {
          expect(
            page.messages().some(({ id }) => id === ids.at(-1))
          ).toBeTruthy();
        }, carried);
        const from = page.frames.length;
        // A check that goes through: what was shown withheld goes again,
        // its window read and held before it goes.
        const hold = holdingTranscript("window", "after");
        hold.armed = true;
        brain.away = false;
        await object.history(userId, 1e9);
        await vi.waitFor(() => {
          expect(hold.held).toBeTruthy();
        }, carried);
        // One that fails meanwhile.
        brain.away = true;
        await object.history(userId, 1e9);
        hold.released = true;
        const window = await vi.waitFor(() => {
          const sent = page.frames
            .slice(from)
            .find(({ older }) => older !== undefined);
          expect(sent).toBeDefined();
          return sent;
        }, carried);
        const results = (window?.messages ?? []).filter(
          ({ role }) => role === "result"
        );

        expect({
          newest: window?.messages.at(-1)?.id,
          older: window?.older,
          results: results.length > 0,
          unmasked: results.filter(
            (message) => "text" in message && message.text.includes(marker)
          ).length,
          withheld: results.every(
            (message) => "text" in message && message.text === withheldResult
          ),
          replaced: page.frames
            .slice(from)
            .some(({ replaced }) => replaced !== undefined),
        }).toStrictEqual({
          newest: ids.at(-1),
          older: true,
          results: true,
          unmasked: 0,
          withheld: true,
          replaced: false,
        });
      } finally {
        await restore();
      }
    }
  );

  it(
    "refuses a page's follow as no chat once the chat is erased while its first page is read",
    slow,
    async () => {
      const { userId, object } = await askedChat();
      const hold = holdingTranscript("window", "before");
      hold.armed = true;
      const following = follow(object, userId);
      await vi.waitFor(() => {
        expect(hold.held).toBeTruthy();
      }, carried);
      await object.erase();
      hold.released = true;

      await expect(following).resolves.toStrictEqual({ refused: 404 });
    }
  );

  it(
    "never sends a page more than its follow holds when what it was shown withheld reads again while another page's frame is read",
    slow,
    async () => {
      const { userId, chats, chatId } = await askedChat();
      // Results that read a source, large together, each small withheld.
      const runs = Array.from({ length: 6 }, (_, run) => run);
      const [, ...ids] = await storedInChat(chats.stub, chatId, userId, [
        stepsOf(runs),
        ...runs.map((run) => resultOf(run, `Result ${"x".repeat(1_500_000)}`)),
      ]);
      // A stub of its own: one an object restarted through stays broken.
      const reopened = chatSession(env, {
        workspaceId: chats.id,
        chatId: chatIdSchema.parse(chatId),
      });
      await runInDurableObject(reopened, (_instance, state) => {
        for (const run of runs) {
          state.storage.sql.exec(
            "INSERT INTO run_sources (run_id, source_id) VALUES (?, ?)",
            `run-${run}`,
            brainVersionRead(
              {
                source: { producer: "upload", id: crypto.randomUUID() },
                version: 1,
              },
              "person"
            )
          );
        }
      });
      // Two pages, the second as if it had got only to the last result but
      // one, as its socket keeps it: one read each.
      const last = ids.at(-1) ?? 0;
      const behind = ids.at(-2) ?? 0;
      const first = await followedChat(reopened, userId, last);
      const second = await followedChat(reopened, userId, last);
      await vi.waitFor(() => {
        expect(second.frames.length).toBeGreaterThan(0);
      }, carried);
      // The object wakes, not knowing either, with the Brain away: each is
      // sent every result withheld, as it can't be checked. Its socket set
      // behind once it was put away: a flush the follows had still due
      // would otherwise send it the rest, and keep it at the last again.
      await evictDurableObject(reopened);
      await runInDurableObject(reopened, (_instance, state) => {
        const [, socket] = state.getWebSockets();
        const kept = z
          .looseObject({ state: z.looseObject({}) })
          .parse(socket?.deserializeAttachment());
        socket?.serializeAttachment({
          ...kept,
          state: { ...kept.state, after: behind },
        });
      });
      const brain = { away: true };
      const restore = await setObjectEnv(reopened, {
        BRAIN_STORE: steeredObjects(env.BRAIN_STORE, {
          erasedOf:
            (own) =>
            async (...args) => {
              if (brain.away) {
                await Promise.resolve();
                throw new Error("The Brain is out of reach.");
              }
              return await own(...args);
            },
        }),
      });
      // The second page's frame waits once it is read; the first page's
      // read goes on to its end. Told by flags: the object runs in its own
      // context.
      const flags = {
        armed: false,
        held: false,
        released: false,
        firstRead: false,
      };
      // oxlint-disable-next-line typescript/unbound-method -- called with its transcript below
      const { frameAfter, only } = ChatTranscript.prototype;
      const frames = vi
        .spyOn(ChatTranscript.prototype, "frameAfter")
        .mockImplementation(async function held(
          this: ChatTranscript,
          after: number
        ) {
          const frame = await frameAfter.call(this, after);
          if (flags.armed && after === behind && !flags.released) {
            flags.held = true;
            while (!flags.released) {
              // oxlint-disable-next-line no-await-in-loop -- until the test lets it go
              await scheduler.wait(10);
            }
          }
          return frame;
        });
      const reads = vi
        .spyOn(ChatTranscript.prototype, "only")
        .mockImplementation(async function read(
          this: ChatTranscript,
          ...args: Parameters<ChatTranscript["only"]>
        ) {
          const shown = await only.apply(this, args);
          // Only the first page's: the second's waits until released.
          if (flags.armed && !flags.released && shown.length > 0) {
            flags.firstRead = true;
          }
          return shown;
        });
      onTestFinished(() => {
        flags.released = true;
        frames.mockRestore();
        reads.mockRestore();
      });
      try {
        const from = [first.frames.length, second.frames.length];
        flags.armed = true;
        // Opened with the Brain away: everything it read is withheld.
        await reopened.history(userId, 1e9);
        await reopened.heldChanged(userId);
        await vi.waitFor(() => {
          expect(flags).toMatchObject({ held: true, firstRead: true });
        }, carried);
        // The Brain is back: what was withheld reads again before either
        // update goes.
        brain.away = false;
        await reopened.history(userId, 1e9);
        flags.released = true;
        const sent = await vi.waitFor(() => {
          const since = [
            first.frames.slice(from[0]),
            second.frames.slice(from[1]),
          ];
          expect(
            since.every((each) =>
              each.some(
                ({ replaced, older }) =>
                  replaced !== undefined || older !== undefined
              )
            )
          ).toBeTruthy();
          return since;
        }, carried);

        // The page one result behind gets that result first, then the
        // window replacing what it had. Either socket can be the one behind.
        const catchUp = sent
          .map((page) => page.filter(({ messages }) => messages.length > 0))
          .find(([start]) => start?.messages[0]?.id === last);
        expect(catchUp?.map(({ more }) => more)).toStrictEqual([
          true,
          undefined,
        ]);
        expect(
          sent
            .flat()
            .filter((update) => JSON.stringify(update).length > maxQueuedChat)
        ).toHaveLength(0);
      } finally {
        await restore();
      }
    }
  );

  it(
    "sends a page the object lost track of as it woke a call of the chat's code made while its next frame is read",
    slow,
    async () => {
      const { userId, object } = await askedChat();
      const page = await followedChat(object, userId);
      await vi.waitFor(() => {
        expect(page.frames.length).toBeGreaterThan(0);
      }, carried);
      // It wakes with the page still following, knowing nothing of it, and
      // checks what an erasure took.
      await evictDurableObject(object);
      // The page's first frame since, read as the object wakes, waits once
      // it is read; a call is made then.
      const hold = holdingTranscript("frameAfter", "after");
      hold.armed = true;
      await object.history(userId, 1e9);
      const run = await object.openCodeRun(
        userId,
        crypto.randomUUID(),
        testRunOpening
      );
      await object.heldChanged(userId);
      await vi.waitFor(() => {
        expect(hold.held).toBeTruthy();
      }, carried);
      await object.recordToolCall(userId, run, {
        method: "chat.info",
        target: null,
        summary: {},
        outcome: "ok",
        reason: null,
      });
      hold.released = true;

      await vi.waitFor(() => {
        expect(
          page.frames
            .flatMap(({ tools }) => tools ?? [])
            .map(({ method }) => method)
        ).toContain("chat.info");
      }, carried);
    }
  );

  it(
    "never shows an answer ended without its message, when it ends while a page's next frame is read",
    slow,
    async () => {
      const { userId } = await signedInWithRole(idp, "user");
      const words = "All of it is in the depot now.";
      const answer = pausedReply(says(words), 4);
      const chats = await personalChatsOf(userId, answer.reply);
      const { chat, ask } = await chats.newChat();
      const object = chatSession(env, {
        workspaceId: chats.id,
        chatId: chatIdSchema.parse(chat.id),
      });
      const asking = ask("Where is it?");
      const page = await followedChat(object, userId);
      // Its answer is being written.
      await vi.waitFor(() => {
        expect(
          page.frames.some(({ partial }) => (partial?.text ?? "") !== "")
        ).toBeTruthy();
      }, carried);
      // A frame read for the page, for something else that changed, waits;
      // the answer ends meanwhile.
      const hold = holdingTranscript("frameAfter", "after");
      hold.armed = true;
      await object.heldChanged(userId);
      await vi.waitFor(() => {
        expect(hold.held).toBeTruthy();
      }, carried);
      answer.release();
      await asking;
      hold.released = true;
      await vi.waitFor(() => {
        expect(
          page
            .messages()
            .some((message) => "text" in message && message.text === words)
        ).toBeTruthy();
      }, carried);

      // Each frame as the page takes it: once the answer is being written,
      // either it is, or its message is there.
      let writing = false;
      let shown = false;
      const flickers: number[] = [];
      for (const [at, frame] of page.frames.entries()) {
        shown ||= frame.messages.some(
          (message) => "text" in message && message.text === words
        );
        if (frame.partial !== null && frame.partial.text !== "") {
          writing = true;
        }
        if (writing && frame.partial === null && !shown) {
          flickers.push(at);
        }
      }
      expect(flickers).toStrictEqual([]);
    }
  );

  it(
    "sends a page a new card while another part of what waits is slow, never one after the other",
    slow,
    async () => {
      const { page, changed, ask, reads } = await slowlyReadChat(
        /"dependency_requests"/u
      );
      const before = waitsAt(lastWaits(page));
      await changed();
      // The first time, the others wait a while for it.
      await vi.waitFor(() => {
        expect(waitsAt(lastWaits(page))).toBeGreaterThan(before);
      }, carried);

      const card = await ask();
      await changed();
      // Sooner than a slow part is waited for.
      await vi.waitFor(
        () => {
          expect(connectionsIn(lastWaits(page))).toStrictEqual([card]);
        },
        { timeout: 4500, interval: 50 }
      );
      expect(reads).toHaveLength(1);
    }
  );

  it(
    "sends a page a slow part of what waits once it is read, in a chat that goes on changing",
    slow,
    async () => {
      const { page, changed, ask, reads, release } =
        await slowlyReadChat(connectionsRead);
      const before = waitsAt(lastWaits(page));
      const card = await ask();
      await changed();
      await vi.waitFor(() => {
        expect(reads).toHaveLength(1);
      }, carried);
      await changed();
      // Slower than the others wait for it.
      await vi.waitFor(() => {
        expect(waitsAt(lastWaits(page))).toBeGreaterThan(before);
      }, carried);
      await release(0);

      // Though what waits changed since, and its next read is slow again.
      await vi.waitFor(() => {
        expect(connectionsIn(lastWaits(page))).toStrictEqual([card]);
        expect(reads).toHaveLength(2);
      }, carried);
    }
  );

  it(
    "never sends a page that opens what was read before of a part that is slow, as it may be held back since",
    slow,
    async () => {
      const { page, changed, ask, answer, reads, release, opened } =
        await slowlyReadChat(connectionsRead);
      const before = waitsAt(lastWaits(page));
      const card = await ask();
      await changed();
      // Slower than the others wait for it.
      await vi.waitFor(() => {
        expect(waitsAt(lastWaits(page))).toBeGreaterThan(before);
      }, carried);
      await release(0);
      await vi.waitFor(() => {
        expect(connectionsIn(lastWaits(page))).toStrictEqual([card]);
      }, carried);

      // Gone, and the chat isn't told: as what an erasure takes.
      await answer(card);
      const later = await opened();
      await vi.waitFor(() => {
        expect(lastWaits(later)).toBeDefined();
        expect(reads).toHaveLength(2);
      }, carried);
      const meanwhile = connectionsIn(lastWaits(later));
      await release(1);
      await vi.waitFor(() => {
        expect(connectionsIn(lastWaits(page))).toStrictEqual([]);
      }, carried);

      expect({
        meanwhile,
        ever: later.frames.flatMap((frame) => connectionsIn(frame) ?? []),
      }).toStrictEqual({ meanwhile: undefined, ever: [] });
    }
  );

  it(
    "never brings back a card answered while a slow part of what waits was read, once a page opened since",
    slow,
    async () => {
      const { page, changed, ask, answer, reads, release, opened } =
        await slowlyReadChat(connectionsRead);
      const card = await ask();
      await changed();
      await vi.waitFor(() => {
        expect(reads).toHaveLength(1);
      }, carried);
      // Read with the card in it, and answered before that read is.
      await answer(card);
      await changed();
      const later = await opened();
      await release(0);
      await release(1);

      await vi.waitFor(() => {
        expect(connectionsIn(lastWaits(later))).toStrictEqual([]);
        expect(connectionsIn(lastWaits(page))).toStrictEqual([]);
      }, carried);
      expect(
        [...page.frames, ...later.frames].flatMap(
          (frame) => connectionsIn(frame) ?? []
        )
      ).toStrictEqual([]);
    }
  );

  it(
    "sends a page the last change though the first try to send it failed, with nothing changing after",
    slow,
    async () => {
      const { userId, object } = await askedChat();
      const page = await followedChat(object, userId);
      await vi.waitFor(() => {
        expect(
          waitsAt(page.frames.findLast(({ waits }) => waits !== undefined))
        ).toBeGreaterThan(-1);
      }, carried);
      const before = waitsAt(
        page.frames.findLast(({ waits }) => waits !== undefined)
      );
      const read = vi
        .spyOn(ChatTranscript.prototype, "frameAfter")
        .mockRejectedValueOnce(new Error("Network connection lost."));
      onTestFinished(() => {
        read.mockRestore();
      });
      await object.heldChanged(userId);

      await vi.waitFor(() => {
        expect(
          waitsAt(page.frames.findLast(({ waits }) => waits !== undefined))
        ).toBeGreaterThan(before);
      }, carried);
    }
  );
});
