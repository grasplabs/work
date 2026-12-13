import type {
  BrainContestedFact,
  BrainContestedPage,
  BrainMemoryPageNext,
  BrainMemoryShown,
} from "@grasp-os/shared/brain-memories";
import type { Identity } from "@grasp-os/shared/rpc";
import type { WaitingFeed } from "@grasp-os/shared/waiting";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { CoreConnection } from "../core-connection.ts";
import { timeoutMs } from "../core.ts";
import { homeItemsOf } from "../home/home-items.ts";
import { withSessionOn } from "../test-core.ts";
import { readWaiting } from "./read-waiting.ts";

// What waits for the person, read for Home, which marks the
// notifications it lists as read: a change made as the page reads, which
// must never keep the page loading; and the facts sources disagree on,
// each on the Home of whoever settles it. Core is faked at its session.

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

/** A Brain where sources disagree on nothing. */
const noConflicts = {
  contested: async () => await Promise.resolve({ facts: [], next: null }),
};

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
    brainMemories: noConflicts,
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
      brainMemories: noConflicts,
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

/** A side of a fact, as the person may read it: `yours` when they wrote it. */
const sideOf = (
  id: string,
  more: Partial<BrainMemoryShown> = {}
): BrainMemoryShown => ({
  store: "shared",
  id,
  about: "e-1",
  attribute: "status",
  object: null,
  value: id,
  type: "fact",
  statement: `It is ${id}`,
  quote: null,
  source: { source: { producer: "upload", id: `u-${id}` }, version: 1 },
  yours: false,
  learnedAt: at,
  endedAt: null,
  confirmed: null,
  contested: true,
  validFrom: null,
  validUntil: null,
  ...more,
});

/** A fact of entity `id` in `store`, its sides `sides`. */
const factOf = (
  store: "own" | "shared",
  id: string,
  sides: BrainMemoryShown[]
): BrainContestedFact => ({
  about: {
    entity: { store, id },
    kind: "customer",
    name: id,
    unreadable: false,
    borrowed: false,
  },
  attribute: "status",
  sides: sides.map((side) => ({ ...side, store, about: id })),
  more: false,
});

/** The facts sources disagree on that core lets the person read. */
const contested: BrainContestedFact[] = [
  // Theirs alone, about themselves.
  factOf("own", "e-me", [sideOf("a"), sideOf("b")]),
  // The company's, which nobody here wrote.
  factOf("shared", "Acme", [sideOf("c"), sideOf("d")]),
  // The company's, one side of it the person's own word.
  factOf("shared", "Globex", [sideOf("e", { yours: true }), sideOf("f")]),
  // Settled already: a side confirmed.
  factOf("shared", "Initech", [
    sideOf("g", { confirmed: { at, byYou: false } }),
    sideOf("h"),
  ]),
];

/**
 * Core listing `pages` of contested facts one after another, as `contested` pages them: each
 * page's `next` names the one after it.
 */
const pagedAs =
  (pages: readonly (readonly BrainContestedFact[])[]) =>
  async (next?: BrainMemoryPageNext | null) => {
    const index =
      typeof next?.after?.page === "string" ? Number(next.after.page) : 0;
    return await Promise.resolve({
      facts: [...(pages[index] ?? [])],
      next:
        index + 1 < pages.length
          ? { store: "shared" as const, after: { page: String(index + 1) } }
          : null,
    });
  };

/** The facts of `ids`, in that order, as one page lists them. */
const page = (...ids: string[]): BrainContestedFact[] =>
  ids.flatMap((id) => contested.filter(({ about }) => about.entity.id === id));

/** The conflicts on the Home of someone of `role`, as core lists `contested` in `pages`. */
const conflictsFor = async (
  role: Identity["role"],
  listed: (
    next?: BrainMemoryPageNext | null
  ) => Promise<BrainContestedPage> = pagedAs([contested])
): Promise<string[]> => {
  const session = {
    waiting: {
      list: async () =>
        await Promise.resolve({ ...feed, items: [], unreadNotifications: 0 }),
    },
    notifications: {
      markRead: async () => {
        await Promise.resolve();
      },
    },
    brainMemories: {
      contested: listed,
      ownEntity: async () => await Promise.resolve("e-me"),
    },
  };
  // SAFETY: `readWaiting` reaches only what `session` has.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- see SAFETY
  const core = { withSession: withSessionOn(session) } as unknown as Pick<
    CoreConnection,
    "withSession"
  >;
  const who = { ...identity, role };
  const waiting = await readWaiting(core, who);
  return waiting.state === "ready"
    ? homeItemsOf(waiting.data)
        .openItems.filter(({ subject }) => subject.kind === "conflict")
        .map(({ id, title }) => `${id} ${title}`)
    : [];
};

describe("what sources disagree on, read for Home", () => {
  it("waits on the Home of whoever settles it: theirs alone always, the company's for an admin or one who wrote a side, never once settled", async () => {
    expect({
      member: await conflictsFor("user"),
      admin: await conflictsFor("admin"),
    }).toStrictEqual({
      member: [
        "conflict:shared:Globex#status Which is right about Globex?",
        "conflict:own:e-me#status Which is right about You?",
      ],
      admin: [
        "conflict:shared:Acme#status Which is right about Acme?",
        "conflict:shared:Globex#status Which is right about Globex?",
        "conflict:own:e-me#status Which is right about You?",
      ],
    });
  });

  it("finds one waiting behind a page of settled facts and others' to settle, and lists one read on two pages once", async () => {
    await expect(
      conflictsFor(
        "user",
        pagedAs([
          page("Acme", "Initech", "Acme", "Initech"),
          page("Globex", "Globex", "e-me"),
        ])
      )
    ).resolves.toStrictEqual([
      "conflict:shared:Globex#status Which is right about Globex?",
      "conflict:own:e-me#status Which is right about You?",
    ]);
  });

  it("ends at a page that names a cursor it read already, asking for it no more", async () => {
    const again = { store: "shared" as const, after: { page: "again" } };
    const asked: (BrainMemoryPageNext | null | undefined)[] = [];
    const listed = await conflictsFor("user", async (next) => {
      asked.push(next);
      return await Promise.resolve({ facts: page("Globex"), next: again });
    });

    expect({ listed, asked }).toStrictEqual({
      listed: ["conflict:shared:Globex#status Which is right about Globex?"],
      asked: [null, again],
    });
  });
});
