import { setImmediate as nextTurn } from "node:timers/promises";

import { agentErrors } from "@grasp-os/shared/agent";
import type {
  ChatMessage,
  ChatUpdate,
  ChatWaiting,
  ChatWork,
} from "@grasp-os/shared/chat";
import { internalErrors } from "@grasp-os/shared/errors";
import { newMessagePortRpcSession, RpcTarget } from "capnweb";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { deadline, unlessAborted } from "../core/core.ts";
import { applyUpdate, emptyView, followChat } from "./follow-chat.ts";
import type { ChatView } from "./follow-chat.ts";

// How the chat page puts a chat together from the updates core streams:
// pure logic, so tested on its own. And following a chat across a dropped
// connection, on a stand-in for the tab's connection that keeps its
// contract (a call waits for the connection as long as its signal allows,
// a few seconds unless given) and a real Cap'n Web stub for the watch,
// which breaks as the socket under it does.

const at = "2026-09-29T00:00:00.000Z";

const question = (id: number, text: string): ChatMessage => ({
  id,
  role: "user",
  text,
  at,
});

const answer = (id: number): ChatMessage => ({
  id,
  role: "assistant",
  text: "Done",
  code: [],
  tools: [],
  end: "done",
  at,
});

const update = (changes: Partial<ChatUpdate> = {}): ChatUpdate => ({
  messages: [],
  partial: null,
  running: false,
  stopped: null,
  cutOff: false,
  checking: false,
  waiting: null,
  ...changes,
});

/** What the chat worked on, written at `updatedAt`. */
const work = (updatedAt: string): ChatWork => ({
  kind: "app",
  id: "app-desk",
  updatedAt,
  callId: "call-1",
});

/** A search of the web that waits for its yes, as core sends it. */
const search = (id: string): ChatWaiting => ({
  kind: "webSearch",
  item: { id, queries: ["opening hours"], freshness: "week" },
});

/** A start of a workflow that waits for its yes, as core sends it. */
const start = (id: string): ChatWaiting => ({
  kind: "start",
  item: {
    id,
    workflow: "wf_invoices",
    workflowName: "Invoices",
    args: {},
    argsHash: "a1",
    chatId: "chat-1",
    requestedAt: at,
    expiresAt: at,
  },
});

describe("a chat as the page shows it", () => {
  it.each([0, 1, 2, null])(
    "keeps the read position %s as another answer arrives",
    (seenUpTo) => {
      const first = applyUpdate(
        emptyView,
        update({
          seenUpTo,
          messages: [question(1, "One"), answer(2)],
        })
      );
      const next = applyUpdate(
        first,
        update({
          messages: [question(3, "Two"), answer(4)],
        })
      );
      expect(next.seenUpTo).toBe(seenUpTo);
    }
  );

  it("drops why the last question stopped once the next one runs", () => {
    const stopped = applyUpdate(
      emptyView,
      update({
        stopped: {
          code: "permission.person_inactive",
          message: "You're no longer a member of this organization.",
        },
      })
    );
    const next = applyUpdate(stopped, update({ running: true }));

    expect([stopped.stopped?.code, next.stopped]).toStrictEqual([
      "permission.person_inactive",
      null,
    ]);
  });

  it("adds each message once, in order, and keeps provenance until it changes", () => {
    const first = applyUpdate(
      emptyView,
      update({
        messages: [question(1, "One")],
        provenance: { sources: ["handbook"] },
      })
    );
    // A reconnect may send a message the page has already.
    const again = applyUpdate(
      first,
      update({ messages: [question(1, "One"), question(2, "Two")] })
    );

    expect({
      texts: again.messages.map(({ text }) => text),
      provenance: again.provenance,
    }).toStrictEqual({
      texts: ["One", "Two"],
      provenance: { sources: ["handbook"] },
    });
  });

  it("shows a message that reads otherwise now in place of the one it had, as an erasure replaced it, moving nothing", () => {
    const first = applyUpdate(
      emptyView,
      update({ messages: [question(1, "One"), question(2, "Two")] })
    );
    const replaced = applyUpdate(
      first,
      update({
        messages: [question(3, "Three")],
        replaced: [question(1, "Replaced")],
      })
    );
    const later = applyUpdate(
      replaced,
      update({ messages: [question(4, "Four")] })
    );

    expect(later.messages.map(({ id, text }) => [id, text])).toStrictEqual([
      [1, "Replaced"],
      [2, "Two"],
      [3, "Three"],
      [4, "Four"],
    ]);
  });

  it("knows what was said before the turn that runs, also once back after a gap", () => {
    const opened = applyUpdate(
      emptyView,
      update({ messages: [question(1, "One"), answer(2)], older: false })
    );
    const runs = (view: ChatView, changes: Partial<ChatUpdate> = {}) =>
      applyUpdate(view, update({ running: true, ...changes }));
    const goesOn = runs(opened);
    const asked = runs(opened, { messages: [question(3, "Two")] });
    const writes = runs(asked, {
      messages: [answer(4)],
      partial: {
        from: 0,
        text: "",
        code: [],
        tools: [],
        reasoning: { from: 0, text: "" },
      },
    });
    const answered = { messages: [answer(4)] };

    expect({
      goesOn: goesOn.ranAfter,
      // Its own answer came after it, whether or not a word was seen before.
      answered: runs(goesOn, answered).ranAfter,
      atOnce: runs(opened, {
        messages: [question(3, "Two"), answer(4)],
      }).ranAfter,
      writes: writes.ranAfter,
      opened: runs(emptyView, answered).ranAfter,
      back: runs({ ...goesOn, resuming: true }, answered).ranAfter,
    }).toStrictEqual({
      goesOn: 2,
      answered: 2,
      atOnce: 2,
      writes: 4,
      opened: 4,
      back: 4,
    });
  });

  it("keeps what it has of a part of what waits that core still reads, and takes the rest", () => {
    const first = applyUpdate(
      emptyView,
      update({
        waits: {
          at: 4,
          waiting: [search("s1"), start("w1")],
          more: { start: 2 },
          refused: [],
        },
      })
    );
    const meanwhile = applyUpdate(
      first,
      update({
        waits: {
          at: 5,
          waiting: [search("s2")],
          more: {},
          refused: [
            { kind: "start", stop: null },
            { kind: "packages", stop: null },
          ],
        },
      })
    );
    const read = applyUpdate(
      meanwhile,
      update({
        waits: { at: 5, waiting: [search("s2")], more: {}, refused: [] },
      })
    );

    expect(meanwhile.waits).toStrictEqual({
      at: 5,
      waiting: [search("s2"), start("w1")],
      more: { start: 2 },
      refused: [],
    });
    expect(read.waits?.waiting).toStrictEqual([search("s2")]);
  });

  it("says of a part of what waits that it isn't known until core has read it once", () => {
    const opened = applyUpdate(
      emptyView,
      update({
        waits: {
          at: 0,
          waiting: [search("s1")],
          more: {},
          refused: [{ kind: "step", stop: null }],
        },
      })
    );
    const later = applyUpdate(
      opened,
      update({
        waits: {
          at: 0,
          waiting: [],
          more: {},
          refused: [{ kind: "step", stop: null }],
        },
      })
    );

    expect(later.waits).toStrictEqual({
      at: 0,
      waiting: [],
      more: {},
      refused: [{ kind: "step", stop: null }],
    });
  });

  it("takes a window in place of every message it had, back after a long absence", () => {
    const opened = applyUpdate(
      emptyView,
      update({
        messages: [question(1, "One"), question(2, "Two")],
        older: false,
      })
    );
    // Back after more than one update carries: the newest page.
    const back = applyUpdate(
      opened,
      update({
        messages: [question(9, "Nine"), question(10, "Ten")],
        older: true,
      })
    );
    const later = applyUpdate(
      back,
      update({ messages: [question(11, "Eleven")] })
    );

    expect({
      ids: later.messages.map(({ id }) => id),
      older: later.older,
    }).toStrictEqual({
      ids: [9, 10, 11],
      older: true,
    });
  });

  it("keeps the same list of what the chat worked on while it reads the same, a follow begun again included, and takes a changed one", () => {
    const opened = applyUpdate(
      emptyView,
      update({ worked: [work("2026-12-01T09:00:00.000Z")] })
    );
    const followedAgain = applyUpdate(
      opened,
      update({ worked: [work("2026-12-01T09:00:00.000Z")] })
    );
    const quiet = applyUpdate(followedAgain, update());
    const written = applyUpdate(
      quiet,
      update({ worked: [work("2026-12-01T09:00:01.000Z")] })
    );

    expect({
      kept: followedAgain.worked === opened.worked,
      quiet: quiet.worked === opened.worked,
      changed: written.worked === opened.worked,
      now: written.worked.map(({ updatedAt }) => updatedAt),
    }).toStrictEqual({
      kept: true,
      quiet: true,
      changed: false,
      now: ["2026-12-01T09:00:01.000Z"],
    });
  });
});

/** What core keeps for a watch, until the page lets go of it. */
class Watching extends RpcTarget {
  released = false;

  release(): void {
    this.released = true;
  }
}

/** A watch's subscription as core hands it out: a stub that breaks with its connection. */
const subscription = () => {
  const { port1, port2 } = new MessageChannel();
  newMessagePortRpcSession(port1, new Watching());
  return {
    stub: newMessagePortRpcSession(port2),
    /** Breaks it, as the socket under it dropping does. */
    drop: () => {
      port1.postMessage(null);
    },
  };
};

/**
 * A stand-in for the tab's connection, there once `connected`: `watch`
 * answers each watch of a chat.
 */
const watchedOver = (
  connected: Promise<boolean>,
  watch: (
    onUpdate: ((update: ChatUpdate) => void) & Disposable
  ) => Promise<unknown>
) => ({
  withSession: async <T>(
    run: (session: {
      chats: {
        watch: (
          chatId: string,
          after: number | null,
          onUpdate: ((update: ChatUpdate) => void) & Disposable
        ) => Promise<unknown>;
      };
    }) => Promise<T>,
    signal = deadline()
  ): Promise<T> => {
    await unlessAborted(connected, signal);
    return await run({
      chats: {
        watch: async (_chatId, _after, onUpdate) => await watch(onUpdate),
      },
    });
  },
});

/** Lets the stubs' messages through, which no fake timer holds. */
const delivered = async (): Promise<void> => {
  for (let turn = 0; turn < 5; turn += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one turn after another
    await nextTurn();
  }
};

/**
 * Following a chat whose first `failing` watches fail with `failure`, the page's
 * callback let go of each time, as Cap'n Web does: how many it took, what
 * the page heard, and how many it still held once stopped.
 */
const triedThrough = async (failure: () => Error, failing = 6) => {
  const heard: ("failed" | "followed")[] = [];
  let held = 0;
  let tries = 0;
  const stop = followChat(
    // SAFETY: a stand-in for the parts of the session following a chat uses.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    watchedOver(Promise.resolve(true), async (onUpdate) => {
      tries += 1;
      if (tries <= failing) {
        onUpdate[Symbol.dispose]();
        throw failure();
      }
      onUpdate(update());
      held += 1;
      return await Promise.resolve({
        release: async () => {
          held -= 1;
          await Promise.resolve();
        },
        endedBy: async () => await Promise.resolve(null),
        [Symbol.dispose]: () => {
          // Nothing more held.
        },
      });
    }) as never,
    "chat-1",
    () => {
      heard.push("followed");
    },
    () => {
      heard.push("failed");
    }
  );
  await vi.advanceTimersByTimeAsync(120_000);
  await delivered();
  stop();
  return { tries, heard, held };
};

describe("following a chat across a dropped connection", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("follows it again from its last message once core is back, however long the connection was gone", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    let connected = Promise.withResolvers<boolean>();
    connected.resolve(true);
    const watched: (number | null)[] = [];
    const subscriptions: ReturnType<typeof subscription>[] = [];
    const chats = {
      watch: async (
        _chatId: string,
        after: number | null,
        onUpdate: (update: ChatUpdate) => void
      ) => {
        watched.push(after);
        onUpdate(update({ messages: [question(watched.length, "Hi?")] }));
        const made = subscription();
        subscriptions.push(made);
        return await Promise.resolve(made.stub);
      },
    };
    const core = {
      withSession: async <T>(
        run: (session: { chats: typeof chats }) => Promise<T>,
        signal = deadline()
      ): Promise<T> => {
        await unlessAborted(connected.promise, signal);
        return await run({ chats });
      },
    };
    const failed: string[] = [];
    const stop = followChat(
      // SAFETY: a stand-in for the parts of the session following a chat uses.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
      core as never,
      "chat-1",
      () => {
        // Each update is seen in `watched`.
      },
      (reason) => {
        failed.push(reason);
      }
    );
    await delivered();

    // The socket drops, and core stays out of reach for a minute.
    connected = Promise.withResolvers<boolean>();
    subscriptions[0]?.drop();
    await delivered();
    await vi.advanceTimersByTimeAsync(60_000);
    const whileGone = [...watched];
    connected.resolve(true);
    await vi.advanceTimersByTimeAsync(0);
    await delivered();
    stop();

    expect({ whileGone, watched, failed }).toStrictEqual({
      whileGone: [null],
      watched: [null, 1],
      failed: [],
    });
  });

  it("says core can't be reached when the chat opens without it, then follows it the moment core is back", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const connected = Promise.withResolvers<boolean>();
    const heard: ("failed" | "followed")[] = [];
    const stop = followChat(
      // SAFETY: a stand-in for the parts of the session following a chat uses.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
      watchedOver(connected.promise, async (onUpdate) => {
        onUpdate(update({ messages: [question(1, "Hi?")] }));
        return await Promise.resolve(subscription().stub);
      }) as never,
      "chat-1",
      () => {
        heard.push("followed");
      },
      () => {
        heard.push("failed");
      }
    );
    await vi.advanceTimersByTimeAsync(60_000);
    const whileGone = [...heard];
    connected.resolve(true);
    await vi.advanceTimersByTimeAsync(0);
    await delivered();
    stop();

    expect({ whileGone, heard }).toStrictEqual({
      whileGone: ["failed"],
      heard: ["failed", "followed"],
    });
  });

  it("goes on trying while core fails, and gives up only on core's own refusal", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    expect({
      failing: await triedThrough(() =>
        internalErrors.create("internal.unexpected")
      ),
      // Both within its first four tries: the callbacks let go of then don't end the follow that took.
      twice: await triedThrough(
        () => internalErrors.create("internal.unexpected"),
        2
      ),
      refused: await triedThrough(() =>
        agentErrors.create("agent.chat_not_found")
      ),
    }).toStrictEqual({
      // Four tries before it says so, then one after each pause.
      failing: {
        tries: 7,
        heard: ["failed", "failed", "failed", "followed"],
        held: 0,
      },
      twice: { tries: 3, heard: ["followed"], held: 0 },
      refused: { tries: 1, heard: ["failed"], held: 0 },
    });
  });

  it("says the chat is behind once a watch ends before core answered it, though it had an update", async () => {
    const heard: ("followed" | "dropped" | "failed")[] = [];
    const stop = followChat(
      // SAFETY: a stand-in for the parts of the session following a chat uses.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
      watchedOver(Promise.resolve(true), async (onUpdate) => {
        onUpdate(update());
        onUpdate[Symbol.dispose]();
        await Promise.resolve();
        throw agentErrors.create("agent.chat_not_found");
      }) as never,
      "chat-1",
      () => {
        heard.push("followed");
      },
      () => {
        heard.push("failed");
      },
      () => {
        heard.push("dropped");
      }
    );
    await delivered();
    stop();
    expect(heard).toStrictEqual(["followed", "dropped", "failed"]);
  });
});
