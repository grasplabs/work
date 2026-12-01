import type { Identity } from "@grasp-os/shared/rpc";
import type { WaitingFeed } from "@grasp-os/shared/waiting";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { CoreConnection } from "../core-connection.ts";
import { timeoutMs } from "../core.ts";
import { withSessionOn } from "../test-core.ts";
import { readWaiting } from "./read-waiting.ts";

// What waits for the person, read for the inbox, which marks the
// notifications it lists as read: a change made as the page reads, which
// must never keep the page loading. Core is faked at its session.

const at = "2026-11-29T09:00:00.000Z";

const identity: Identity = {
  userId: "user-1",
  email: "user-1@acme.test",
  name: "Anna",
  role: "builder",
  teams: [],
  staff: false,
  expiresAt: "2026-12-01T09:00:00.000Z",
};

const feed: WaitingFeed = {
  readAt: at,
  items: [
    {
      kind: "openQuestion",
      id: "openQuestion:note-1",
      at,
      urgent: false,
      waitsOn: { type: "person", userId: "user-1" },
      verdicts: [],
      notification: {
        id: "note-1",
        type: "gap_asked",
        gap: "gap-1",
        question: "Who signs off on travel?",
        owner: "Finance",
        at,
        read: false,
      },
    },
  ],
  unread: [],
  unreadNotifications: 1,
};

describe("what waits, read for the inbox", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is read within its few seconds when marking what it lists read never answers", async () => {
    vi.useFakeTimers();
    let marks = 0;
    const session = {
      waiting: { list: async () => await Promise.resolve(feed) },
      notifications: {
        markRead: async (): Promise<void> => {
          marks += 1;
          // As a call on a socket the network died under: nothing comes back.
          await Promise.withResolvers<never>().promise;
        },
      },
    };
    // SAFETY: `readWaiting` reaches only what `session` has, a feed with
    // one notification to mark read.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- see SAFETY
    const core = { withSession: withSessionOn(session) } as unknown as Pick<
      CoreConnection,
      "withSession"
    >;

    let read = "still loading";
    void (async () => {
      ({
        notifications: { state: read },
      } = await readWaiting(core, identity));
    })();
    await vi.advanceTimersByTimeAsync(timeoutMs + 1000);

    expect({ read, marks }).toStrictEqual({ read: "ready", marks: 1 });
  });

  it("says a part it couldn't read in its own words, or a known code's", async () => {
    const said = async (code: string): Promise<unknown> => {
      const session = {
        waiting: {
          list: async () =>
            await Promise.resolve({
              ...feed,
              unread: [{ part: "notifications", code }],
            }),
        },
        notifications: {
          markRead: async () => {
            await Promise.resolve();
          },
        },
      };
      // SAFETY: `readWaiting` reaches only what `session` has.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- see SAFETY
      const core = { withSession: withSessionOn(session) } as unknown as Pick<
        CoreConnection,
        "withSession"
      >;
      const { notifications } = await readWaiting(core, identity);
      return notifications.state === "refused" ? notifications.message : null;
    };

    expect([
      await said("internal.unexpected"),
      await said("request.forbidden"),
    ]).toStrictEqual([
      "Part of your inbox couldn't be loaded, so some items may be missing. Reload the page to try again.",
      "You don't have access to this.",
    ]);
  });
});
