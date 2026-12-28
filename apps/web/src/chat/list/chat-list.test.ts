import { setImmediate as nextTurn } from "node:timers/promises";

import { agentErrors } from "@grasp-os/shared/agent";
import { chatListPage } from "@grasp-os/shared/chat";
import type { ChatListUpdate, ChatSummary } from "@grasp-os/shared/chat";
import { authErrors, internalErrors } from "@grasp-os/shared/errors";
import { newMessagePortRpcSession, RpcStub, RpcTarget } from "capnweb";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { deadline, unlessAborted } from "../../core/core.ts";
import { follow } from "../follow-chat.ts";
import { applyListUpdate, applyPage } from "./chat-list.ts";
import type { ChatList } from "./chat-list.ts";

// The person's list as the tab puts it together from what core pushes:
// pure logic, so tested on its own. And following it across a dropped
// connection, on a stand-in for the tab's connection that keeps its
// contract (a call waits for the connection as long as its signal allows,
// a few seconds unless given) and a real Cap'n Web stub for the watch,
// which breaks as the socket under it does.

const chat = (id: string, lastAt: string): ChatSummary => ({
  id,
  title: `Chat ${id}`,
  createdAt: "2026-11-26T08:00:00.000Z",
  lastAt,
  running: false,
  waiting: false,
  unread: false,
  make: null,
  madeAgentId: null,
  archived: false,
  about: null,
  planMode: false,
});

const empty: ChatList = {
  chats: [],
  archived: 0,
  loaded: false,
  more: false,
  loadingMore: false,
  past: new Map(),
  gone: new Set(),
  searchComplete: true,
};

/** The names of the chats past its pages. */
const pastTitles = ({ past }: ChatList) =>
  [...past.values()].map(({ title }) => title);

const ids = (list: ChatList) => list.chats.map(({ id }) => id);

/** The person's chat `id-<n>`, active n minutes before noon, so it stands nth. */
const nth = (n: number): ChatSummary =>
  chat(
    `id-${String(n).padStart(3, "0")}`,
    new Date(Date.UTC(2026, 10, 26, 12) - n * 60_000).toISOString()
  );

/** The person's first `count` chats, the newest first (`nth`). */
const many = (count: number): ChatSummary[] =>
  Array.from({ length: count }, (_, n) => nth(n));

/** The first page of `chats`, as core sends it when the list is followed. */
const firstOf = (chats: ChatSummary[], archived = 0): ChatListUpdate => ({
  kind: "first",
  chats: chats.slice(0, chatListPage),
  archived,
  searchComplete: true,
});

const changes = (
  chats: ChatSummary[],
  removed: string[] = []
): ChatListUpdate => ({
  kind: "changed",
  chats,
  removed,
  archived: 0,
  searchComplete: true,
});

describe("the person's list as the tab puts it together", () => {
  it("keeps what core says of a chat past its pages apart, until its page is read or it leaves", () => {
    const all = many(chatListPage + 2);
    const [older, oldest] = all.slice(chatListPage);
    if (older === undefined || oldest === undefined) {
      throw new Error("No chats past the first page");
    }
    const first = applyListUpdate(empty, firstOf(all));
    const pushed = applyListUpdate(
      first,
      changes([{ ...older, title: "Renamed" }, oldest])
    );
    const left = applyListUpdate(pushed, changes([], [oldest.id]));
    const paged = applyPage(left, [older], []);

    expect({
      pushed: pastTitles(pushed),
      held: pushed.chats.length,
      left: pastTitles(left),
      paged: pastTitles(paged),
    }).toStrictEqual({
      pushed: ["Renamed", oldest.title],
      held: chatListPage,
      left: ["Renamed"],
      paged: [],
    });
  });

  it("keeps the chats it had past the new edge when the first page comes again, never one that left the first page", () => {
    const all = many(chatListPage + 1);
    const [pushedOut] = all.slice(chatListPage);
    const had = applyListUpdate(empty, firstOf(all.slice(1)));
    const again = applyListUpdate(
      had,
      firstOf([...all.slice(0, 3), ...all.slice(4)])
    );
    const { past } = applyListUpdate(had, firstOf(all));

    expect({
      kept: [...past.keys()],
      left: [...again.past.keys()],
    }).toStrictEqual({ kept: [pushedOut?.id], left: [] });
  });

  it("takes the first page, then each change in the list's order, and drops what left it", () => {
    const first = applyListUpdate(empty, {
      kind: "first",
      chats: [
        chat("b", "2026-11-26T09:00:00.000Z"),
        chat("a", "2026-11-26T08:00:00.000Z"),
      ],
      archived: 2,
      searchComplete: true,
    });
    // Chat a asked in: first now.
    const asked = applyListUpdate(
      first,
      changes([chat("a", "2026-11-26T10:00:00.000Z")])
    );
    const dropped = applyListUpdate(asked, {
      ...changes([], ["b"]),
      archived: 3,
    });
    // Two active in the same millisecond: the higher ID first, as core lists them.
    const tied = applyListUpdate(
      dropped,
      changes([
        chat("c", "2026-11-26T11:00:00.000Z"),
        chat("d", "2026-11-26T11:00:00.000Z"),
      ])
    );
    // A watch started again: its first page replaces what was there.
    const again = applyListUpdate(tied, {
      kind: "first",
      chats: [chat("e", "2026-11-26T12:00:00.000Z")],
      archived: 3,
      searchComplete: true,
    });

    expect({
      first: [ids(first), first.more],
      asked: ids(asked),
      dropped: [ids(dropped), dropped.archived],
      tied: ids(tied),
      again: ids(again),
    }).toStrictEqual({
      first: [["b", "a"], false],
      asked: ["a", "b"],
      dropped: [["a"], 3],
      tied: ["d", "c", "a"],
      again: ["e"],
    });
  });

  it("holds every chat down to the last page read: one pushed further down waits for its page, one asked in there comes to the top and never twice", () => {
    const all = many(120);
    const first = applyListUpdate(empty, firstOf(all));
    // Chat 80, on the second page, renamed: not the tab's yet.
    const renamed = applyListUpdate(
      first,
      changes([{ ...nth(80), title: "Renamed" }])
    );
    // Chat 70 asked in: to the top, out of the pages still to come.
    const askedIn = chat("id-070", "2026-11-26T13:00:00.000Z");
    const moved = applyListUpdate(renamed, changes([askedIn]));
    // The second page, read after both, as core reads it after the edge:
    // a page in all, without the one asked in.
    const second = applyPage(
      moved,
      all.slice(chatListPage, chatListPage * 2 + 1).flatMap((each) => {
        if (each.id === "id-070") {
          return [];
        }
        return [each.id === "id-080" ? { ...each, title: "Renamed" } : each];
      }),
      []
    );
    // The last page, once the one before it couldn't be read and was tried again.
    const third = applyPage(
      { ...second, moreFailure: "Grasp can't be reached right now." },
      all.slice(chatListPage * 2 + 1),
      []
    );
    // Every chat came: one back from the archive, older than all, shows.
    const unarchived = applyListUpdate(third, changes([nth(500)]));

    expect({
      first: [first.chats.length, first.more],
      renamed: ids(renamed).includes("id-080"),
      moved: ids(moved)[0],
      second: [second.chats.length, second.more],
      third: {
        count: third.chats.length,
        once: new Set(ids(third)).size,
        more: third.more,
        renamed: third.chats.find(({ id }) => id === "id-080")?.title,
        top: ids(third)[0],
        failure: third.moreFailure,
      },
      unarchived: ids(unarchived).at(-1),
    }).toStrictEqual({
      first: [chatListPage, true],
      renamed: false,
      moved: "id-070",
      // Two pages, and the one asked in.
      second: [chatListPage * 2 + 1, true],
      third: {
        count: 120,
        once: 120,
        more: false,
        renamed: "Renamed",
        top: "id-070",
        failure: undefined,
      },
      unarchived: "id-500",
    });
  });

  it("puts a page read under every change pushed since it was asked for, so one renamed, deleted or asked in meanwhile never shows stale or twice", () => {
    const all = many(120);
    const first = applyListUpdate(empty, firstOf(all));
    // Pushed while the second page was on its way, which core read before them.
    const since = [
      changes([{ ...nth(60), title: "Renamed meanwhile" }]),
      changes([], ["id-061"]),
      changes([chat("id-062", "2026-11-26T13:00:00.000Z")]),
    ];
    let pushed = first;
    for (const update of since) {
      pushed = applyListUpdate(pushed, update);
    }
    const second = applyPage(
      pushed,
      all.slice(chatListPage, chatListPage * 2),
      since
    );

    expect({
      renamed: second.chats.find(({ id }) => id === "id-060")?.title,
      deleted: ids(second).includes("id-061"),
      askedIn: ids(second).filter((id) => id === "id-062"),
      top: ids(second)[0],
      count: second.chats.length,
    }).toStrictEqual({
      renamed: "Renamed meanwhile",
      deleted: false,
      askedIn: ["id-062"],
      top: "id-062",
      count: chatListPage * 2 - 1,
    });
  });
});

/** What core keeps for a watch, until the page lets go of it. */
class Watching extends RpcTarget {
  released = false;
  readonly #endedBy: "displaced" | null;

  constructor(endedBy: "displaced" | null = null) {
    super();
    this.#endedBy = endedBy;
  }

  release(): void {
    this.released = true;
  }

  endedBy(): "displaced" | null {
    return this.#endedBy;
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

/** Lets the stubs' messages through, which no fake timer holds. */
const delivered = async (): Promise<void> => {
  for (let turn = 0; turn < 5; turn += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one turn after another
    await nextTurn();
  }
};

describe("following the person's list across a dropped connection", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("follows it again from its first page once core is back, however long the connection was gone", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    let connected = Promise.withResolvers<boolean>();
    connected.resolve(true);
    const updates: ChatListUpdate[] = [];
    const subscriptions: ReturnType<typeof subscription>[] = [];
    const chats = {
      watchList: async (onUpdate: (update: ChatListUpdate) => void) => {
        onUpdate({
          kind: "first",
          chats: [chat(`chat-${subscriptions.length}`, "2026-11-26T09:00:00Z")],
          archived: 0,
          searchComplete: true,
        });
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
    const stop = follow(
      // SAFETY: a stand-in for the parts of the connection following uses.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
      core as never,
      async (session) =>
        await session.chats.watchList((update) => {
          updates.push(update);
        }),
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
    const whileGone = updates.length;
    connected.resolve(true);
    await vi.advanceTimersByTimeAsync(0);
    await delivered();
    stop();

    expect({
      whileGone,
      lists: updates.map(({ chats: listed, kind }) => [
        ids({ ...empty, chats: listed }),
        kind,
      ]),
      failed,
    }).toStrictEqual({
      whileGone: 1,
      lists: [
        [["chat-0"], "first"],
        [["chat-1"], "first"],
      ],
      failed: [],
    });
  });
});

/**
 * Following the list on a stand-in connection whose watch fails as
 * `failures` say, in turn, then takes: how many tries it took, what the
 * page heard, and why it stopped, if it did.
 */
const followedThrough = (
  failures: (() => Error)[],
  connected: Promise<boolean> = Promise.resolve(true)
) => {
  const updates: ChatListUpdate[] = [];
  const failed: string[] = [];
  let tries = 0;
  const chats = {
    watchList: async (onUpdate: (update: ChatListUpdate) => void) => {
      const failure = failures[tries];
      tries += 1;
      if (failure !== undefined) {
        throw failure();
      }
      onUpdate({ kind: "first", chats: [], archived: 0, searchComplete: true });
      return await Promise.resolve(subscription().stub);
    },
  };
  const core = {
    withSession: async <T>(
      run: (session: { chats: typeof chats }) => Promise<T>,
      signal = deadline()
    ): Promise<T> => {
      await unlessAborted(connected, signal);
      return await run({ chats });
    },
  };
  const stop = follow(
    // SAFETY: a stand-in for the parts of the connection following uses.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    core as never,
    async (session) =>
      await session.chats.watchList((update) => {
        updates.push(update);
      }),
    (reason) => {
      failed.push(reason);
    },
    { untilSignedOut: true }
  );
  return {
    stop,
    read: () => ({ tries, heard: updates.length, failed: failed.length }),
  };
};

/** Core refusing another watch, and core mid-deploy. */
const busy = () => agentErrors.create("agent.too_many_watches");
const down = () => internalErrors.create("internal.unexpected");

describe("following the person's list whatever fails, until they sign out", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps trying while core refuses another watch, and through a deploy's failures, and follows once it takes", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const refused = followedThrough([busy, busy]);
    const deploying = followedThrough([down, down, down, down, down]);
    await vi.advanceTimersByTimeAsync(60_000);
    await delivered();
    refused.stop();
    deploying.stop();

    expect({
      refused: refused.read(),
      deploying: deploying.read(),
    }).toStrictEqual({
      refused: { tries: 3, heard: 1, failed: 0 },
      deploying: { tries: 6, heard: 1, failed: 0 },
    });
  });

  it("waits for a connection however long it takes, never past a few seconds' failure", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const connected = Promise.withResolvers<boolean>();
    const followed = followedThrough([], connected.promise);
    await vi.advanceTimersByTimeAsync(60_000);
    const whileGone = followed.read();
    connected.resolve(true);
    await vi.advanceTimersByTimeAsync(0);
    await delivered();
    followed.stop();

    expect({ whileGone, back: followed.read() }).toStrictEqual({
      whileGone: { tries: 0, heard: 0, failed: 0 },
      back: { tries: 1, heard: 1, failed: 0 },
    });
  });

  it("stops once the person's session ended, and says so", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const followed = followedThrough([
      () => authErrors.create("auth.unauthenticated"),
    ]);
    await vi.advanceTimersByTimeAsync(60_000);
    followed.stop();

    expect(followed.read()).toStrictEqual({ tries: 1, heard: 0, failed: 1 });
  });
});

/**
 * Following the list on a stand-in connection whose core lets go of every
 * follow, saying why (`endedBy`): as soon as it is made, or, for a follow
 * `lasting` gives a time for (by its number, from 1), once that long has
 * passed. When each follow was made, from the start, by the faked clock.
 */
const followedLetGo = (
  endedBy: "displaced" | null,
  lasting: (made: number) => number | null = () => null
) => {
  const startedAt = Date.now();
  const madeAt: number[] = [];
  const chats = {
    watchList: async (
      onUpdate: ((update: ChatListUpdate) => void) & Partial<Disposable>
    ) => {
      madeAt.push(Date.now() - startedAt);
      // Keep the retry clock independent of when the OS delivers a port
      // message. The dropped-connection tests above use real ports.
      const made = new RpcStub(new Watching(endedBy));
      const lasts = lasting(madeAt.length);
      if (lasts === null) {
        // Core lets go of it at once, as one pushed out or gone does.
        queueMicrotask(() => {
          onUpdate[Symbol.dispose]?.();
        });
      } else {
        setTimeout(() => {
          onUpdate[Symbol.dispose]?.();
        }, lasts);
      }
      return await Promise.resolve(made);
    },
  };
  const core = {
    withSession: async <T>(
      run: (session: { chats: typeof chats }) => Promise<T>
    ): Promise<T> => await run({ chats }),
  };
  const stop = follow(
    // SAFETY: a stand-in for the parts of the connection following uses.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    core as never,
    async (session, ended) =>
      await session.chats.watchList(
        Object.assign(
          (_update: ChatListUpdate) => {
            // What the list sends is not what this test reads.
          },
          { [Symbol.dispose]: ended }
        )
      ),
    () => {
      // Never refused here.
    }
  );
  return { stop, follows: () => madeAt.length, madeAt };
};

describe("following again once core let go of a follow", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("waits longer each time a follow ends soon after it began, so no end ever makes a tight loop", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    // The jitter's draw, fixed: each pause half its ceiling.
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const letGo = followedLetGo(null);

    await vi.advanceTimersByTimeAsync(31_000);
    letGo.stop();

    // At once, then after half of 1, 2, 4, 8 and 15 seconds, and 15 again.
    expect(letGo.madeAt).toStrictEqual([
      0, 500, 1500, 3500, 7500, 15_000, 22_500, 30_000,
    ]);
  });

  it("follows again at once after a follow that lasted, then waits longer again", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    // The third follow lasts the 30 s a steady one does; every other ends at once.
    const letGo = followedLetGo(null, (made) => (made === 3 ? 30_000 : null));

    await vi.advanceTimersByTimeAsync(32_500);
    letGo.stop();

    // At once after it: a timer of no time, which the faked clock runs a
    // millisecond on. Then half of 1 s again.
    expect(letGo.madeAt).toStrictEqual([0, 500, 1500, 31_501, 32_001]);
  });

  it("follows one pushed out by the person's other follows (displaced) again only once the page comes back to the front", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    // The page, in front: what tells it to look again.
    const page = Object.assign(new EventTarget(), {
      visibilityState: "visible",
    });
    vi.stubGlobal("document", page);
    const letGo = followedLetGo("displaced");
    await vi.advanceTimersByTimeAsync(60_000);
    await delivered();
    const meanwhile = letGo.follows();

    page.dispatchEvent(new Event("visibilitychange"));
    await delivered();
    await vi.advanceTimersByTimeAsync(0);
    await delivered();
    letGo.stop();

    expect({ meanwhile, after: letGo.follows() }).toStrictEqual({
      meanwhile: 1,
      after: 2,
    });
  });
});
