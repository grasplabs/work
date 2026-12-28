import { agentErrors } from "@grasp-os/shared/agent";
import { internalErrors } from "@grasp-os/shared/errors";
import { roleErrors } from "@grasp-os/shared/roles";
import { i18n } from "@lingui/core";
import { beforeAll, describe, expect, it, vi } from "vite-plus/test";

import { coreStandIn } from "../testing/test-core.ts";
import { CoreConnection } from "./core-connection.ts";
import { timeoutMs, wait } from "./core.ts";
import { loadFromCore, notLoadedText } from "./load-from-core.tsx";

// What a page says when its read from core fails, over the tab's real
// connection to a stand-in core: a read the connection drops under is read
// again on the next; one the next drops under too is core out of reach, as
// one that never got a connection is, and never shows the socket's own
// words; what core answers stays core's reason; a thing core has none of
// for the person is missing.

/**
 * A stand-in core whose page read ends as `read` does on each connection
 * (`read` gets which, from 0). `drops` breaks that connection under the
 * read, as a shed does: heard first, then the read fails with the same
 * error, the socket's own words, as Cap'n Web fails what was on its way.
 */
const tabWhoseRead = (
  read: (connection: number) => Promise<unknown>,
  drops: (connection: number) => boolean = () => false
): CoreConnection => {
  let made = 0;
  return new CoreConnection({
    onSessionEnded: () => {
      // Nobody signs out here.
    },
    connect: () => {
      const connection = made;
      made += 1;
      let broken: ((error: unknown) => void) | undefined;
      const session = {
        whoami: async () => await Promise.resolve({ userId: "one" }),
        chats: {
          list: async () => {
            if (drops(connection)) {
              await Promise.resolve();
              const closed = new Error("Peer closed WebSocket: 0");
              broken?.(closed);
              throw closed;
            }
            return await read(connection);
          },
        },
      };
      return coreStandIn({
        authenticate: async () => await Promise.resolve(session),
        onRpcBroken: (onBroken) => {
          broken = onBroken;
        },
      }).api;
    },
    watchPage: () => {
      // The page never comes back here.
    },
    // The tab stays in front: a reconnect waits for nothing.
    clock: { now: () => 0, visible: () => true },
  });
};

/** What the page says of a read that ends as `read` does. */
const shown = async (
  read: (connection: number) => Promise<unknown>,
  drops?: (connection: number) => boolean
) => {
  const page = await loadFromCore(
    tabWhoseRead(read, drops),
    async (session) => await session.chats.list()
  );
  return {
    state: page.state,
    text: notLoadedText(page, i18n),
    data: page.state === "ready" ? page.data : undefined,
  };
};

describe("a page's read from core", () => {
  beforeAll(() => {
    i18n.loadAndActivate({ locale: "en", messages: {} });
  });

  it("reads again on the next connection when the one it went on drops under it, and shows what it read there", async () => {
    const read = await shown(
      async (connection) => await Promise.resolve(`chats on ${connection}`),
      (connection) => connection === 0
    );

    expect(read).toStrictEqual({
      state: "ready",
      text: undefined,
      data: "chats on 1",
    });
  });

  it("says core can't be reached when the next connection drops under it too, never the socket's words", async () => {
    const dropped = await shown(
      async () => await Promise.resolve("never"),
      () => true
    );

    expect(dropped).toStrictEqual({
      state: "offline",
      text: "Grasp can't be reached right now. Try again in a moment.",
      data: undefined,
    });
  });

  it("says Grasp is taking longer than usual when a read went out and no answer came in time, and reads it again once back as for core out of reach", async () => {
    vi.useFakeTimers();
    const answer = Promise.withResolvers<string>();
    try {
      const reading = shown(async () => await answer.promise);
      await vi.advanceTimersByTimeAsync(timeoutMs);

      await expect(reading).resolves.toStrictEqual({
        // Offline, so the page reads it again by itself.
        state: "offline",
        text: "Grasp is taking longer than usual. Try again in a moment.",
        data: undefined,
      });
    } finally {
      answer.resolve("late");
      vi.useRealTimers();
    }
  });

  it("still says why when core answers with a refusal, or fails", async () => {
    const refused = await shown(async () => {
      await Promise.resolve();
      throw roleErrors.create("role.forbidden");
    });
    const failed = await shown(async () => {
      await Promise.resolve();
      throw internalErrors.create("internal.unexpected");
    });

    expect([refused.state, failed.state]).toStrictEqual(["refused", "refused"]);
    expect(refused.text).not.toContain("can't be reached");
    expect(failed.text).not.toContain("can't be reached");
  });

  it("isn't sent once the page was left before it began, and nothing fails unheard", async () => {
    const left = new AbortController();
    left.abort();
    const read = vi.fn<() => Promise<string>>().mockResolvedValue("chats");
    const page = await loadFromCore(
      tabWhoseRead(async () => await Promise.resolve("chats")),
      read,
      left.signal
    );
    // A failure nobody hears is told once the task is over, and fails this run.
    await wait(0);

    expect(page.state).toBe("offline");
    expect(read).not.toHaveBeenCalled();
  });

  it("says a chat core has none of for the person is missing, so its page is not found", async () => {
    const gone = await shown(async () => {
      await Promise.resolve();
      throw agentErrors.create("agent.chat_not_found");
    });

    expect(gone.state).toBe("missing");
  });
});
