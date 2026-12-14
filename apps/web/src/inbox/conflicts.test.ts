import type {
  BrainContestedFact,
  BrainContestedPage,
  BrainMemoryPageNext,
  BrainMemoryShown,
} from "@grasp-os/shared/brain-memories";
import type { Role } from "@grasp-os/shared/roles";
import { describe, expect, it } from "vite-plus/test";

import { conflictItemId, conflictsWaitingOn } from "./conflicts.ts";

// The facts sources disagree on, as Memories' To check reads them: each
// waits on whoever settles it, read page after page. Core's pages are
// faked as `contested` lists them.

const at = "2026-11-29T09:00:00.000Z";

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

/** The facts someone of `role` has to settle, as core lists `contested` in `pages`. */
const conflictsFor = async (
  role: Role,
  listed: (
    next?: BrainMemoryPageNext | null
  ) => Promise<BrainContestedPage> = pagedAs([contested])
): Promise<string[]> => {
  const waiting = await conflictsWaitingOn(
    async (next) => ({ state: "ready", data: await listed(next) }),
    { role }
  );
  return waiting.state === "ready"
    ? waiting.data.map(({ about, attribute }) =>
        conflictItemId(about.entity, attribute)
      )
    : [];
};

describe("what sources disagree on, read for Memories' To check", () => {
  it("waits on whoever settles it: theirs alone always, the company's for an admin or one who wrote a side, never once settled", async () => {
    expect({
      member: await conflictsFor("user"),
      admin: await conflictsFor("admin"),
    }).toStrictEqual({
      member: ["conflict:own:e-me#status", "conflict:shared:Globex#status"],
      admin: [
        "conflict:own:e-me#status",
        "conflict:shared:Acme#status",
        "conflict:shared:Globex#status",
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
      "conflict:shared:Globex#status",
      "conflict:own:e-me#status",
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
      listed: ["conflict:shared:Globex#status"],
      asked: [null, again],
    });
  });
});
