import {
  runIdSchema,
  workflowIdSchema,
  workflowResourceIdSchema,
} from "@grasp-os/shared/ids";
import type { Identity } from "@grasp-os/shared/rpc";
import type {
  WaitingApi,
  WaitingFeed,
  WaitingItem,
} from "@grasp-os/shared/waiting";
import { i18n } from "@lingui/core";
import {
  afterEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vite-plus/test";

import type { CoreConnection } from "../core/core-connection.ts";
import { timeoutMs } from "../core/core.ts";
import { withSessionOn } from "../testing/test-core.ts";
import { readWaiting, readWaitingFeed } from "./read-waiting.ts";

// What waits for the person, read for Home, which marks the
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
  itemStates: {},
  unread: [],
  unreadNotifications: 1,
};

/** Decision `id`, waiting on the person, as core's feed lists it. */
const decisionItem = (id: string): WaitingItem => ({
  kind: "decision",
  id: `decision:${id}`,
  at: null,
  urgent: true,
  waitsOn: { type: "person", userId: "user-1" },
  verdicts: [],
  decision: {
    id,
    workflowResource: {
      id: workflowResourceIdSchema.parse("wr-1"),
      name: "invoices",
    },
    workflow: workflowIdSchema.parse("invoices"),
    run: runIdSchema.parse("run-1"),
    description: "Pay Globex?",
    status: "open",
    expiresAt: at,
    revision: "revision-1",
  },
});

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
  const read = await readWaiting(core, identity);
  const [part] = read.state === "ready" ? read.data.notRead : [];
  return part?.state === "refused" ? part.message : null;
};

/** What the feed comes to with two more pages of decisions, the last of which core can't give when `failing`. */
const readOf = async (failing: boolean) => {
  const cursors: string[] = [];
  const session = {
    waiting: {
      list: async () =>
        await Promise.resolve({
          ...feed,
          items: [decisionItem("1"), ...feed.items],
          nextDecisions: "after-1",
        }),
      decisions: async (cursor: string) => {
        cursors.push(cursor);
        if (failing && cursor === "after-2") {
          throw new Error("Grasp can't be reached");
        }
        return await Promise.resolve(
          cursor === "after-1"
            ? { items: [decisionItem("2")], next: "after-2" }
            : { items: [decisionItem("3")], next: null }
        );
      },
    },
  };
  // SAFETY: `readWaitingFeed` reaches only the feed and its decisions.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- see SAFETY
  const core = { withSession: withSessionOn(session) } as unknown as Pick<
    CoreConnection,
    "withSession"
  >;
  const read = await readWaitingFeed(core, identity);
  return {
    cursors,
    items: read.state === "ready" ? read.data.items.map(({ id }) => id) : [],
    unread: read.state === "ready" ? read.data.unread : [],
  };
};

describe("what waits, read for Home", () => {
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
      ({ state: read } = await readWaiting(core, identity));
    })();
    await vi.advanceTimersByTimeAsync(timeoutMs + 1000);

    expect({ read, marks }).toStrictEqual({ read: "ready", marks: 1 });
  });

  it("lists the decisions past core's first page with the rest, a page at a time, and says so when a page couldn't be read", async () => {
    expect({
      whole: await readOf(false),
      failed: await readOf(true),
    }).toStrictEqual({
      whole: {
        cursors: ["after-1", "after-2"],
        items: [
          "decision:1",
          "decision:2",
          "decision:3",
          "openQuestion:note-1",
        ],
        unread: [],
      },
      failed: {
        cursors: ["after-1", "after-2"],
        items: ["decision:1", "decision:2", "openQuestion:note-1"],
        unread: [{ part: "decisions", code: "internal.unexpected" }],
      },
    });
  });

  it("tells core the language the page is in", async () => {
    const list = vi.fn<WaitingApi["list"]>(
      async () => await Promise.resolve({ ...feed, items: [] })
    );
    // SAFETY: `readWaiting` reaches only the feed, which lists nothing.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- see SAFETY
    const core = {
      withSession: withSessionOn({ waiting: { list } }),
    } as unknown as Pick<CoreConnection, "withSession">;
    const { locale } = i18n;
    onTestFinished(() => {
      i18n.activate(locale);
    });
    i18n.loadAndActivate({ locale: "nl", messages: {} });
    await readWaiting(core, identity);

    expect(list.mock.calls).toStrictEqual([["nl"]]);
  });

  it("says a part it couldn't read in its own words, or a known code's", async () => {
    expect([
      await said("internal.unexpected"),
      await said("request.forbidden"),
    ]).toStrictEqual([
      "Part of Home couldn't be loaded, so some items may be missing. Reload the page to try again.",
      "You don't have access to this.",
    ]);
  });
});
