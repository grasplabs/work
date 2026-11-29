import { agentErrors } from "@grasp-os/shared/agent";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { chatIdSchema } from "@grasp-os/shared/ids";
import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { withheldResult } from "../src/agent.ts";
import { chatSession } from "../src/durable-objects.ts";
import { watchEnds } from "../src/socket-watchers.ts";
import {
  model,
  pausedReply,
  personalChatsOf,
  says,
  setObjectEnv,
  steeredObjects,
  toolStep,
} from "./agent-chat.ts";
import { followChat as follow, followedChat } from "./chat-follow.ts";
import { mockIdp } from "./idp.ts";
import { outcome, signedInWithRole } from "./sign-in.ts";

// A page's follow of a chat on the chat's own object (chat-sockets.ts):
// a socket of core's Worker's that hibernates with it, sent the chat's
// messages by position from its own transcript. Starts from the ways it
// can fail: someone else's page, a follow opened again from where the
// page got to, a chat gone under it, and one person's pages filling it.

const idp = mockIdp();

/** Whole turns take a while on CI. */
const slow = { timeout: 120_000 };

/** How long a test waits for what a socket carries, a slow machine too. */
const carried = { timeout: 10_000, interval: 50 };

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
    "sends with the messages what the chat shows besides: whether it runs, its provenance once, and the counts a page reads again on",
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
      await ask("And the depot?");
      await object.heldChanged(userId);
      await object.draftWritten(userId);
      await object.turnChecking(userId, true);
      await vi.waitFor(() => {
        expect(watch.frames.at(-1)).toMatchObject({
          running: false,
          held: 1,
          worked: 1,
          checking: true,
        });
      }, carried);

      expect({
        first: {
          running: first?.running,
          provenance: first?.provenance,
          answeredBuilds: first?.answeredBuilds,
        },
        // A turn over within one flush shows as its end alone.
        answered: watch.messages().at(-1)?.role,
        // Sent again only when it changed: never after the first here.
        provenanceAgain: watch.frames
          .slice(1)
          .some(({ provenance }) => provenance !== undefined),
        stranger: await outcome(object.heldChanged("someone-else")),
      }).toStrictEqual({
        first: {
          running: false,
          provenance: { sources: [] },
          answeredBuilds: [],
        },
        answered: "assistant",
        provenanceAgain: false,
        stranger: "agent.chat_not_found",
      });
    }
  );

  it(
    "tells its followers each App write held for its person and each decided, to read what waits again",
    slow,
    async () => {
      const { userId, object, chats } = await askedChat();
      const watch = await follow(object, userId);
      if ("refused" in watch) {
        throw new Error(`Refused: ${watch.refused}`);
      }
      await vi.waitFor(() => {
        expect(watch.frames.length).toBeGreaterThan(0);
      }, carried);
      const heldNow = () => watch.frames.at(-1)?.held;
      const before = heldNow() ?? 0;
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
        expect(heldNow()).toBe(before + 1);
      }, carried);
      await object.decideHeldAppCall(
        userId,
        "web",
        held.id,
        { confirm: false },
        now
      );
      await vi.waitFor(() => {
        expect(heldNow()).toBe(before + 2);
      }, carried);

      expect({
        held: heldNow(),
        messages: watch.messages().length,
      }).toStrictEqual({
        held: before + 2,
        messages: watch.frames[0]?.messages.length,
      });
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
      // More results that read a source than one statement binds values.
      await runInDurableObject(object, (_instance, state) => {
        for (let run = 0; run < 150; run += 1) {
          const runId = `run-${run}`;
          state.storage.sql.exec(
            "INSERT INTO messages (role, message, created_at) VALUES ('toolResult', ?, ?)",
            JSON.stringify({
              role: "toolResult",
              toolCallId: `call-${run}`,
              toolName: "executeCode",
              content: [{ type: "text", text: `Result ${run}` }],
              details: { runId },
              isError: false,
              timestamp: Date.now(),
            }),
            Date.now()
          );
          state.storage.sql.exec(
            "INSERT INTO run_sources (run_id, source_id) VALUES (?, ?)",
            runId,
            `upload:${crypto.randomUUID()}`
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
            await chats.stub.ask(chatIdSchema.parse(chat.id), {
              text: "And now?",
              model,
            })
        ),
      }).toStrictEqual({ history: "ok", page: "ok", held: "ok", turn: "ok" });
    }
  );

  it(
    "sends a page again what it showed withheld only as it reads as it goes out: a check that fails meanwhile withholds what is left",
    slow,
    async () => {
      const { userId, object } = await askedChat();
      // More results than one update carries, each from a run that read
      // a source, as large as a row keeps.
      const marker = `unmasked${crypto.randomUUID().replaceAll("-", "")}`;
      const ids = await runInDurableObject(object, (_instance, state) =>
        Array.from({ length: 12 }, (_, run) => {
          const runId = `run-${run}`;
          state.storage.sql.exec(
            "INSERT INTO run_sources (run_id, source_id) VALUES (?, ?)",
            runId,
            `brain-version:${JSON.stringify(["upload", crypto.randomUUID(), 1])}`
          );
          return state.storage.sql
            .exec<{ id: number }>(
              "INSERT INTO messages (role, message, created_at) VALUES ('toolResult', ?, ?) RETURNING id",
              JSON.stringify({
                role: "toolResult",
                toolCallId: `call-${run}`,
                toolName: "executeCode",
                content: [
                  { type: "text", text: `${marker} ${"x".repeat(1_800_000)}` },
                ],
                details: { runId },
                isError: false,
                timestamp: Date.now(),
              }),
              Date.now()
            )
            .one().id;
        })
      );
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
        // A check that goes through: what was shown withheld goes again.
        brain.away = false;
        await object.history(userId, 1e9);
        // One that fails while that is still going out.
        brain.away = true;
        await object.history(userId, 1e9);
        const from = page.frames.length;
        console.error(
          "DIAG",
          JSON.stringify(
            page.frames.map((f) =>
              f.messages.map((m) => [
                m.id,
                m.role,
                "text" in m ? m.text.slice(0, 12) : "",
              ])
            )
          ),
          from
        );
        const later = await vi.waitFor(() => {
          const sent = page.frames
            .slice(from)
            .flatMap(({ messages }) => messages)
            .filter(({ role }) => role === "result");
          expect(sent.length).toBeGreaterThan(0);
          return sent;
        }, carried);

        expect({
          unmasked: later.filter(
            (message) => "text" in message && message.text.includes(marker)
          ).length,
          withheld: later.every(
            (message) => "text" in message && message.text === withheldResult
          ),
        }).toStrictEqual({ unmasked: 0, withheld: true });
      } finally {
        await restore();
      }
    }
  );

  it(
    "keeps a next turn's answer streaming in while the turn before still hands its asker a memory it saved",
    slow,
    async () => {
      const { userId } = await signedInWithRole(idp, "user");
      const second = pausedReply(says("Second answer, still streaming."), 6);
      const statement = "Depot opens at nine";
      const chats = await personalChatsOf(
        userId,
        toolStep("remember", {
          about: { kind: "customer", name: "Depot" },
          type: "fact",
          statement,
          quote: statement,
        }),
        says(JSON.stringify({ theirs: true })),
        says("Noted."),
        second.reply
      );
      const { chat } = await chats.newChat();
      const object = chatSession(env, {
        workspaceId: chats.id,
        chatId: chatIdSchema.parse(chat.id),
      });
      // The asker's object takes the memory slowly: by flags, as workerd
      // won't let one request wait on another's promise.
      const notice = { held: true, reached: false };
      const restore = await setObjectEnv(object, {
        WORKSPACES: steeredObjects(env.WORKSPACES, {
          memorySaved:
            (own) =>
            async (...args) => {
              notice.reached = true;
              while (notice.held) {
                // oxlint-disable-next-line no-await-in-loop -- until the test says
                await scheduler.wait(20);
              }
              return await own(...args);
            },
        }),
      });
      try {
        const page = await followedChat(object, userId);
        const ask = async (text: string) =>
          await object.ask(
            userId,
            { title: "Questions", make: null },
            { text, model },
            { unattended: false, turnId: crypto.randomUUID(), remembers: true }
          );
        const first = ask(`${statement} from now on, just so you know.`);
        await vi.waitFor(() => {
          expect(notice.reached).toBeTruthy();
        }, carried);
        // The next turn, asked as soon as the first one frees the chat, its
        // answer streaming in as the first still waits on its notice.
        const next: { asked?: Promise<unknown>; busy: boolean } = {
          busy: false,
        };
        await vi.waitFor(() => {
          if (next.asked === undefined || next.busy) {
            next.busy = false;
            next.asked = ask("And now?").catch((error: unknown) => {
              if (agentErrors.codeOf(error) !== "agent.busy") {
                throw error;
              }
              next.busy = true;
            });
          }
          expect(
            page.frames.some(({ partial }) => partial !== null)
          ).toBeTruthy();
        }, carried);
        notice.held = false;
        await first;
        // Whatever the page is sent next shows the answer still coming.
        await object.heldChanged(userId);
        const after = await vi.waitFor(() => {
          const frame = page.frames.findLast(({ held }) => held > 0);
          expect(frame).toBeDefined();
          return frame;
        }, carried);
        second.release();
        await next.asked;

        expect({ streaming: after?.partial !== null }).toStrictEqual({
          streaming: true,
        });
      } finally {
        notice.held = false;
        second.release();
        await restore();
      }
    }
  );
});
