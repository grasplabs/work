// What a person's erasure in the shared store costs (erasure.ts
// `erasePersonShared`, people.ts `applyPerson`), held by cost as
// writer-erasure-cost.test.ts holds a writer's: the rows the store's SQL
// reads, through the store's public method. It finds what it covers by
// the person's identifiers, by entity, by the person whose word a memory
// is and by confirmer, each a seek: rows linear in what is theirs, never
// in what others said or confirmed. Every name and statement is fixed,
// and each case has a store of its own from empty storage.
import { reset, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { audience, fact, readerOf } from "./entity-helpers.ts";
import { countRowsRead } from "./rows-read.ts";

const group = "team:cost";

/** The shared store, from empty storage, its SQL's reads counted. */
const countedStore = async () => {
  await reset();
  const stub = env.BRAIN_STORE.getByName("brain");
  return { stub, rowsReadBy: await countRowsRead(stub) };
};

type Store = Awaited<ReturnType<typeof countedStore>>["stub"];

/** An add's memories in one person's word: an add takes 100, one more is the rival. */
const perAdd = 99;

/**
 * Adds `count` memories in `person`'s word, each about an entity of its
 * own, `perAdd` an add, and has `person` confirm the first of each add
 * over the one more each add holds that says otherwise of it.
 */
const saidBy = async (
  stub: Store,
  person: string,
  count: number
): Promise<void> => {
  for (let start = 0; start < count; start += perAdd) {
    const keys = Array.from(
      { length: Math.min(perAdd, count - start) },
      (_, index) => `e${index}`
    );
    // oxlint-disable-next-line no-await-in-loop -- one add at a time
    const { memories } = await stub.addMemories({
      change: `${person}-${start}`,
      access: { kind: "audience", group },
      entities: keys.map((key) => ({
        key,
        kind: "customer",
        names: [`${person} ${start} ${key}`],
      })),
      memories: [
        ...keys.map((key) => ({
          about: key,
          type: "fact" as const,
          statement: `${person} said ${start} ${key}`,
          // The first one's status, which the last says otherwise of.
          ...(key === "e0" ? { attribute: "status", value: "active" } : {}),
          speaker: { kind: "internal" as const, person },
          basis: { kind: "writer" as const, writer: "app:cost" },
        })),
        {
          about: "e0",
          type: "fact",
          statement: `${person} heard otherwise ${start}`,
          attribute: "status",
          value: "lost",
          speaker: { kind: "system" },
          basis: { kind: "writer", writer: "app:rival" },
        },
      ],
    });
    // oxlint-disable-next-line no-await-in-loop -- one confirmation at a time
    const confirmed = await stub.confirmMemory({
      memory: memories[0] ?? "",
      reader: { person, groups: [group] },
    });
    if (confirmed !== "done") {
      throw new Error("Each add's first memory is confirmed");
    }
  }
};

/** The rows erasing `person` reads, with `others` memories of other people's in the store. */
const rowsOfErasure = async (others: number): Promise<number> => {
  const { stub, rowsReadBy } = await countedStore();
  await saidBy(stub, "anna", 200);
  for (let at = 0; at < others; at += 1000) {
    // oxlint-disable-next-line no-await-in-loop -- one person at a time
    await saidBy(stub, `other${at}`, Math.min(1000, others - at));
  }
  await stub.addMemories({
    change: "her-card",
    access: { kind: "audience", group },
    entities: [
      {
        key: "anna",
        kind: "person",
        names: ["Anna Smit"],
        identifiers: [{ type: "email", value: "anna@cost.test" }],
      },
    ],
    memories: [
      {
        about: "anna",
        type: "fact",
        statement: "Anna Smit leads finance",
        speaker: { kind: "system" },
        basis: { kind: "writer", writer: "app:cost" },
      },
    ],
  });
  return await rowsReadBy(async () => {
    await stub.erasePersonShared({
      person: "anna",
      identifiers: [{ type: "email", value: "anna@cost.test" }],
      reason: "person_erased",
    });
  });
};

const eraseAnna = async (stub: Store) => {
  await stub.erasePersonShared({
    person: "anna",
    identifiers: [{ type: "email", value: "anna@cost.test" }],
    reason: "person_erased",
  });
};

const manyReaders = (prefix: string, count = 21) => ({
  kind: "readers" as const,
  groups: Array.from({ length: count }, (_, index) => `${prefix}:${index}`),
});

const addDirectory = async (stub: Store, groups: number) => {
  const access = manyReaders("directory", groups);
  const text = "Anna leads finance";
  const version = await stub.addSource({
    source: "directory",
    change: "first",
    access,
    text,
  });
  // 45 anchors with nine names and an address each give 450 rows per view.
  const keys = Array.from({ length: 45 }, (_, index) => `entry${index}`);
  const { memories } = await stub.addMemories({
    change: "directory-entries",
    access,
    entities: keys.map((key) => ({
      key,
      kind: "person",
      names: Array.from({ length: 9 }, (_, i) => `${key} name ${i}`),
      identifiers: [{ type: "email", value: "anna@cost.test" }],
    })),
    memories: keys.map((key) =>
      fact(key, `${text} (${key})`, {
        basis: { kind: "source", ...version, quote: text },
      })
    ),
  });
  return { reader: readerOf("member", "directory:0"), memories };
};

describe("a person's erasure in the shared store", () => {
  it("reads and erases 4,500 App facts about a member on one anchor", async () => {
    const { stub } = await countedStore();
    const identifier = { type: "email" as const, value: "anna@cost.test" };
    const reader = readerOf("member", group);
    const sample: string[] = [];
    for (let part = 0; part < 50; part += 1) {
      const keys = Array.from({ length: 90 }, (_, i) => `person${i}`);
      // oxlint-disable-next-line no-await-in-loop -- successive App writes about one member
      const added = await stub.addMemories({
        change: `app-${part}`,
        access: audience(group),
        entities: keys.map((key) => ({
          key,
          kind: "person",
          names: ["Anna Smit", part % 2 ? "Anna" : "Annie"],
          identifiers: [identifier],
        })),
        memories: keys.map((key) =>
          fact(key, `Report ${part} ${key}`, {}, "app:reports")
        ),
      });
      sample.push(...added.memories.slice(0, 2));
    }
    const anchors = await runInDurableObject(
      stub,
      (_instance, state) =>
        state.storage.sql
          .exec<{ total: number }>("SELECT count(*) AS total FROM entities")
          .one().total
    );
    const { entities } = await stub.findEntities({ reader, identifier });
    expect({ anchors, cards: entities.length }).toStrictEqual({
      anchors: 1,
      cards: 1,
    });
    const entity = entities[0]?.id ?? "";
    await expect(stub.readCard({ reader, entity })).resolves.not.toBeNull();
    const request = { reader, memories: sample };
    await expect(stub.readableMemories(request)).resolves.toHaveLength(
      sample.length
    );
    await eraseAnna(stub);
    await expect(stub.readableMemories(request)).resolves.toStrictEqual([]);
    await expect(stub.readCard({ reader, entity })).resolves.toBeNull();
  }, 120_000);

  it("erases a directory shared with 21 groups when each view fits the read limit", async () => {
    const { stub } = await countedStore();
    const request = await addDirectory(stub, 21);
    await expect(stub.readableMemories(request)).resolves.toHaveLength(45);
    await eraseAnna(stub);
    await expect(stub.readableMemories(request)).resolves.toStrictEqual([]);
  });

  it("rolls back when the directory exceeds the cumulative erasure budget", async () => {
    const { stub } = await countedStore();
    const request = await addDirectory(stub, 300);
    await expect(eraseAnna(stub)).rejects.toThrow(
      "Too many connected mentions"
    );
    await expect(stub.readableMemories(request)).resolves.toHaveLength(45);
  });

  it("rolls back when the memory and both source audiences require too many views", async () => {
    const { stub } = await countedStore();
    const identifier = { type: "email" as const, value: "anna@cost.test" };
    const text = "Anna leads finance";
    const version = await stub.addSource({
      source: "directory",
      change: "first",
      access: manyReaders("based"),
      text,
    });
    const { memories } = await stub.addMemories({
      change: "mention",
      access: manyReaders("company"),
      entities: [
        {
          key: "anna",
          kind: "person",
          names: ["Anna Smit"],
          identifiers: [identifier],
        },
      ],
      memories: [
        fact("anna", text, {
          basis: { kind: "source", ...version, quote: text },
        }),
      ],
    });
    await stub.addSource({
      source: version.source,
      change: "second",
      access: manyReaders("current"),
      text,
    });
    await expect(eraseAnna(stub)).rejects.toThrow(
      "Too many connected mentions"
    );
    const reader = readerOf("member", "company:0", "based:0", "current:0");
    await expect(
      stub.readableMemories({ reader, memories })
    ).resolves.toHaveLength(1);
  });

  it("erases independent cards and their name-only mentions across several identity batches", async () => {
    const { stub } = await countedStore();
    const reader = readerOf("member", group);
    const identifiers = ["anna", "annie"].map((name) => ({
      type: "email" as const,
      value: `${name}@cost.test`,
    }));
    // Each address connects 200 anchors with 20 distinct names apiece.
    // Together they exceed one walk, but either card fits on its own.
    for (const identifier of identifiers) {
      for (const part of [0, 1]) {
        const keys = Array.from({ length: 100 }, (_, i) => `entry${part}x${i}`);
        // oxlint-disable-next-line no-await-in-loop -- one directory batch at a time
        await stub.addMemories({
          change: `${identifier.value}-${part}`,
          access: audience(group),
          entities: keys.map((key) => ({
            key,
            kind: "person",
            identifiers: [identifier],
            names: Array.from(
              { length: 20 },
              (_, i) => `${identifier.value} ${key} ${i}`
            ),
          })),
          memories: keys.map((key) => fact(key, key)),
        });
      }
    }
    const names = [
      ...identifiers.map(({ value }) => `${value} entry0x0 0`),
      "Beth Smit",
    ];
    const { memories } = await stub.addMemories({
      change: "mentions",
      access: audience(group),
      entities: names.map((name, i) => ({
        key: String(i),
        kind: "person",
        names: [name],
      })),
      memories: names.map((name, i) => fact(String(i), name)),
    });
    await stub.erasePersonShared({
      person: "anna",
      identifiers,
      reason: "person_erased",
    });
    const kept = await stub.readableMemories({ reader, memories });
    expect(kept.map(({ memory }) => memory)).toStrictEqual(memories.slice(2));
  }, 120_000);

  it("rejects an oversized erasure without recording a partial result", async () => {
    const { stub } = await countedStore();
    const identifier = { type: "email" as const, value: "anna@cost.test" };
    const ids: string[] = [];
    // Each add sees its own audience. Their common group sees more
    // than 8,192 distinct names across the same person's anchors.
    for (let part = 0; part < 5; part += 1) {
      const keys = Array.from({ length: 90 }, (_, i) => `person${part}x${i}`);
      // oxlint-disable-next-line no-await-in-loop -- write each audience separately
      const added = await stub.addMemories({
        change: `mention-${part}`,
        access: { kind: "readers", groups: [group, `team:${part}`] },
        entities: keys.map((key) => ({
          key,
          kind: "person",
          identifiers: [identifier],
          names: Array.from({ length: 20 }, (_, i) => `${key} name ${i}`),
        })),
        memories: keys.map((about) => ({
          about,
          type: "fact",
          statement: about,
          speaker: { kind: "system" },
          basis: { kind: "writer", writer: "directory" },
        })),
      });
      ids.push(...added.memories);
    }
    const other = await stub.addMemories({
      change: "other",
      access: { kind: "audience", group },
      entities: [{ key: "office", kind: "customer", names: ["Office"] }],
      memories: ["anna", "beth"].map((person) => ({
        about: "office",
        type: "fact",
        statement: person,
        speaker: { kind: "internal", person },
        basis: { kind: "writer", writer: "directory" },
      })),
    });
    await expect(eraseAnna(stub)).rejects.toThrow(
      "Too many connected mentions"
    );
    // A retry must walk the same view again, never find a completed ledger entry.
    await expect(eraseAnna(stub)).rejects.toThrow(
      "Too many connected mentions"
    );
    const reader = { person: "reader", groups: [group, "team:0"] };
    const memories = await stub.readableMemories({
      reader,
      memories: other.memories,
    });
    expect(memories.map(({ memory }) => memory)).toStrictEqual(other.memories);
    const exact = await stub.readableMemories({
      reader: { person: "reader", groups: ["team:0"] },
      memories: ids,
    });
    expect(exact).toHaveLength(90);
  });

  it("reads rows linear in what is theirs, never in what others said or confirmed", async () => {
    const fewer = await rowsOfErasure(1000);
    const more = await rowsOfErasure(3000);
    expect({ grew: more - fewer }).toStrictEqual({ grew: 0 });
  }, 120_000);
});

/**
 * `count` links a restore given up keeps (`restore_cards`), each of a card
 * the store holds nothing else of here: their shape, planted.
 */
const keptLinks = async (stub: Store, count: number): Promise<void> => {
  await runInDurableObject(stub, (_instance, state) => {
    for (let at = 0; at < count; at += 1) {
      state.storage.sql.exec(
        "INSERT INTO restore_cards (subject, entity) VALUES (?, ?)",
        `subject-${at}`,
        `card-${at}`
      );
    }
  });
};

/** The rows a writer's erasure reads, its delete batch removing a memory but no card, with `links` links kept. */
const rowsOfDeletion = async (links: number): Promise<number> => {
  const { stub, rowsReadBy } = await countedStore();
  await stub.addMemories({
    change: "kept",
    access: { kind: "audience", group },
    entities: [{ key: "c", kind: "customer", names: ["Acme"] }],
    memories: [
      {
        about: "c",
        type: "fact",
        statement: "Acme renews in May",
        speaker: { kind: "system" },
        basis: { kind: "writer", writer: "app:kept" },
      },
    ],
  });
  await stub.addMemories({
    change: "erased",
    access: { kind: "audience", group },
    entities: [{ key: "c", kind: "customer", names: ["Acme"] }],
    memories: [
      {
        about: "c",
        type: "fact",
        statement: "Acme pays late",
        speaker: { kind: "system" },
        basis: { kind: "writer", writer: "app:gone" },
      },
    ],
  });
  await keptLinks(stub, links);
  return await rowsReadBy(async () => {
    await stub.eraseWriter({
      writer: "app:gone",
      reason: "deleted",
      change: "reset",
    });
  });
};

/** The rows erasing a person with no card a restore recorded reads, with `links` links kept. */
const rowsOfErasureBesideLinks = async (links: number): Promise<number> => {
  const { stub, rowsReadBy } = await countedStore();
  await saidBy(stub, "anna", 100);
  await keptLinks(stub, links);
  return await rowsReadBy(async () => {
    await stub.erasePersonShared({
      person: "anna",
      identifiers: [{ type: "email", value: "anna@cost.test" }],
      reason: "person_erased",
    });
  });
};

describe("the links a restore given up keeps", () => {
  it("cost a delete batch that removes no card nothing, however many are kept", async () => {
    const fewer = await rowsOfDeletion(10);
    const more = await rowsOfDeletion(10_000);
    expect({ grew: more - fewer }).toStrictEqual({ grew: 0 });
  }, 120_000);

  it("cost a person's erasure that takes none of their cards nothing, however many are kept", async () => {
    const fewer = await rowsOfErasureBesideLinks(10);
    const more = await rowsOfErasureBesideLinks(10_000);
    expect({ grew: more - fewer }).toStrictEqual({ grew: 0 });
  }, 120_000);
});
