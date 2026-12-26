// A person's own store (store.ts, GRA-1762): what only one person may
// read, kept apart from everything else. Under the names the host uses:
// `brain` for the shared store, `person:<id>` for a person's own. Each
// test has a person, readers and texts of its own, so what earlier tests
// left in the shared store is hidden from it: emptying storage between
// tests (`reset`) crashed workerd here, beside the tests that swap a
// store's bucket. The threat model is on GRA-1762; each test names the
// threat it holds.
import type {
  ErasureLookup,
  ErasureStatus,
  Access,
  AskModel,
  Embedders,
  ErasedMemory,
  HandOvers,
  NewMemory,
  Reader,
} from "@grasp-os/brain/contract";
import { shippedModel } from "@grasp-os/embed/model-files";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { DurableObject, env } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { packAcross } from "../src/across.ts";
import { chunkTarget } from "../src/chunks.ts";
import {
  brainOf,
  erasedSource,
  fileGraceMs,
  onlyInOwnStore,
  personalBrainOf,
  recallBudgetMax,
  vectorModelNameOf,
} from "../src/contract.ts";
import { eraseChunksPerBatch } from "../src/erasure.ts";
import { BrainStore } from "../src/store.ts";
import { readableIds } from "./entity-helpers.ts";
import { countRowsRead } from "./rows-read.ts";
import { drawsOf } from "./seeded-draws.ts";

/** The floor of the model core ships, which its recalls by meaning carry. */
const floor = shippedModel.meaningFloor;

/** A store, as its namespace gives it. */
type Store = DurableObjectStub<BrainStore>;

/**
 * This test's person, and their own store, named as `personalBrainOf`
 * names it; or `who`'s, for a test that names a person of its own.
 */
let person = "";
const own = (who = person): Store => env.BRAIN_STORE.getByName(`person:${who}`);

/** The shared store, as the host names it. */
const shared = (): Store => env.BRAIN_STORE.getByName("brain");

const whole = { tokens: recallBudgetMax };
const readerOf = (who: string): Reader => ({ person: who, groups: [] });
const theirs = (who = person): Access => ({ kind: "owner", person: who });

/** Adds `text` to `store` as a source of its own. */
const add = async (
  store: Store,
  text: string,
  access: Access
): Promise<{ source: string; version: number }> =>
  await store.addSource({
    source: `test:${crypto.randomUUID()}`,
    change: "1",
    text,
    access,
  });

/** The SHA-256 of `text`, in hex. */
const sha256 = async (text: string): Promise<string> =>
  [
    ...new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))
    ),
  ]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");

/** The keys in the bucket under `prefix`. */
const keysUnder = async (prefix: string): Promise<string[]> => {
  const listed = await env.BRAIN_OBJECTS.list({ prefix });
  return listed.objects.map(({ key }) => key);
};

/** Where this test's person's store keeps its objects. */
const ownPrefix = async (): Promise<string> =>
  `people/${await sha256(person)}/`;

/** The store's own tables: none until it makes its schema. */
const tablesOf = async (store: Store): Promise<string[]> =>
  await runInDurableObject(store, (_instance, state) =>
    state.storage.sql
      .exec<{ name: string }>(
        `SELECT name FROM sqlite_master WHERE type = 'table'
        AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\'`
      )
      .toArray()
      .map(({ name }) => name)
  );

/** Kills the store, as a crash, a restart or a restore would. */
const kill = async (store: Store): Promise<void> => {
  try {
    await runInDurableObject(store, (_instance, state) => {
      state.abort("Killed by the test");
    });
  } catch {
    // The kill ends the call it was made in.
  }
};

/** A row of a table. */
type Row = Record<string, SqlStorageValue>;

/** Every table's schema and rows, and every index's and trigger's schema: a backup. */
interface Copy {
  tables: { name: string; created: string; virtual: boolean; rows: Row[] }[];
  others: string[];
}

/** Tables a table of the store makes itself (the word indexes' pages). */
const madeByAnother = /^(?:sqlite_|(?:chunk|memory|skill)_(?:words|stems)_)/u;

/** A copy of all `store` holds, as a backup taken now. */
const copyOf = async (store: Store): Promise<Copy> =>
  await runInDurableObject(store, (_instance, state) => {
    const { sql } = state.storage;
    const tables = sql
      .exec<{ name: string; sql: string }>(
        `SELECT name, sql FROM sqlite_master WHERE type = 'table'
        AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\'`
      )
      .toArray()
      .filter(({ name }) => !madeByAnother.test(name))
      .map(({ name, sql: created }) => {
        const virtual = created.startsWith("CREATE VIRTUAL TABLE");
        return {
          name,
          created,
          virtual,
          rows: sql
            .exec<Row>(
              virtual
                ? `SELECT rowid AS rowid, * FROM "${name}"`
                : `SELECT * FROM "${name}"`
            )
            .toArray(),
        };
      });
    const others = sql
      .exec<{ sql: string | null }>(
        "SELECT sql FROM sqlite_master WHERE type IN ('index', 'trigger') ORDER BY type"
      )
      .toArray()
      .flatMap(({ sql: created }) => (created === null ? [] : [created]));
    return { tables, others };
  });

/**
 * `copy` put back in place of all `store` holds, as a restore of its
 * storage would, the bucket untouched, and the store killed, as a restore
 * restarts it.
 */
const restore = async (store: Store, copy: Copy): Promise<void> => {
  await runInDurableObject(store, async (_instance, state) => {
    await state.storage.deleteAll();
    const { sql } = state.storage;
    state.storage.transactionSync(() => {
      // Rows go back table by table: their references hold at the end.
      sql.exec("PRAGMA defer_foreign_keys = ON");
      for (const { created } of copy.tables) {
        sql.exec(created);
      }
      for (const { name, rows } of copy.tables) {
        for (const row of rows) {
          const columns = Object.keys(row);
          sql.exec(
            `INSERT INTO "${name}" (${columns.map((column) => `"${column}"`).join(", ")})
            VALUES (${columns.map(() => "?").join(", ")})`,
            ...Object.values(row)
          );
        }
      }
      for (const created of copy.others) {
        sql.exec(created);
      }
    });
  });
  await kill(store);
};

/** R2's call `name` on the host's bucket, as the store would make it. */
const r2 = async (name: string, args: unknown[]): Promise<unknown> => {
  const bucket = env.BRAIN_OBJECTS;
  const method: unknown = Reflect.get(bucket, name);
  if (typeof method !== "function") {
    throw new TypeError(`R2 has no ${name}`);
  }
  const result: unknown = await Reflect.apply(method, bucket, args);
  return result;
};

/** R2's calls by name. */
const r2Calls = ["get", "head", "put", "delete", "list"] as const;

/** The store's bucket swapped for `to`. */
const swapBucket = async (store: Store, to: unknown): Promise<void> => {
  await runInDurableObject(store, (instance) => {
    const objectEnv: unknown = Reflect.get(instance, "env");
    if (typeof objectEnv !== "object" || objectEnv === null) {
      throw new TypeError("The store has no env");
    }
    Reflect.set(instance, "env", { ...objectEnv, BRAIN_OBJECTS: to });
  });
};

/**
 * Makes the store's bucket fail `failing` (R2's calls by name) from now
 * on, until `heal` is called.
 */
const breakBucket = async (
  store: Store,
  failing: readonly string[]
): Promise<{ heal: () => Promise<void> }> => {
  await swapBucket(
    store,
    Object.fromEntries(
      r2Calls.map((name) => [
        name,
        failing.includes(name)
          ? async () => {
              await Promise.resolve();
              throw new Error("Broken by the test");
            }
          : async (...args: unknown[]) => await r2(name, args),
      ])
    )
  );
  return {
    heal: async () => {
      await swapBucket(store, env.BRAIN_OBJECTS);
    },
  };
};

/** `bucket`, its `head` failing: a store can't read whether it was erased. */
const failingHeads = (bucket: R2Bucket): unknown =>
  Object.fromEntries(
    r2Calls.map((name) => [
      name,
      name === "head"
        ? async () => {
            await Promise.resolve();
            throw new Error("Broken by the test");
          }
        : async (...args: unknown[]) => {
            const method: unknown = Reflect.get(bucket, name);
            if (typeof method !== "function") {
              throw new TypeError(`R2 has no ${name}`);
            }
            const result: unknown = await Reflect.apply(method, bucket, args);
            return result;
          },
    ])
  );

/**
 * Holds the store's writes (or, by `held`, its reads) of versions' files
 * from now on: `reached` once one waits, which goes on when `release` is
 * called.
 */
const holdFiles = async (
  store: Store,
  held: "put" | "get" = "put"
): Promise<{ reached: Promise<"reached">; release: () => void }> => {
  const reached = Promise.withResolvers<"reached">();
  const released = Promise.withResolvers<"released">();
  await swapBucket(
    store,
    Object.fromEntries(
      r2Calls.map((name) => [
        name,
        async (...args: unknown[]) => {
          if (name === held && String(args[0]).includes("/sources/")) {
            reached.resolve("reached");
            await released.promise;
          }
          return await r2(name, args);
        },
      ])
    )
  );
  return {
    reached: reached.promise,
    release: () => {
      released.resolve("released");
    },
  };
};

/**
 * `rpc`'s outcome as a plain promise: an assertion reading an RPC call's
 * own promise would call the store again through it.
 */
const called = async <T>(rpc: Promise<T>): Promise<T> => await rpc;

/** The record of a store's erasure, as the store writes it. */
const erasureRecordSchema = z.object({ reason: z.string(), at: z.number() });

/**
 * The record of this test's person's erasure moved back past the grace an
 * add has to write its file (files.ts `fileGraceMs`), as time passing
 * would.
 */
const ageErasure = async (): Promise<void> => {
  const key = `${await ownPrefix()}erased`;
  const record = await env.BRAIN_OBJECTS.get(key);
  if (record === null) {
    throw new Error("The store has no record of its erasure");
  }
  const { reason, at } = erasureRecordSchema.parse(
    JSON.parse(await record.text())
  );
  await env.BRAIN_OBJECTS.put(
    key,
    JSON.stringify({ reason, at: at - fileGraceMs - 1 })
  );
};

/**
 * This test's person's store erased whole, as its caller erases it:
 * called again, once the grace is over, until it answers done.
 */
const eraseWhole = async (): Promise<void> => {
  await Promise.allSettled([
    called(own().erasePerson({ person, reason: "person_erased" })),
  ]);
  await ageErasure();
  await own().erasePerson({ person, reason: "person_erased" });
};

/** The reader that is this test's person, or `who`. */
const me = (who = person): Reader => readerOf(who);

/** What a store holding nothing finds: nothing, by every way. */
const nothingFound = {
  words: [],
  stopWords: [],
  terms: [],
  exact: [],
  capped: [],
  meaning: [],
  subjects: [],
  memories: { words: [], entities: [], meaning: [], rivals: [] },
};

/** When `store`'s alarm is set for, if it is. */
const alarmOf = async (store: Store): Promise<number | null> =>
  await runInDurableObject(
    store,
    async (_instance, state) => await state.storage.getAlarm()
  );

/** How many sources the split-pack test's corpus holds. */
const splitSources = 28;

/** The split-pack test's model, and its vectors' dimensions and centre. */
const splitModel = { name: "split-test", build: "1" };
const splitModelName = vectorModelNameOf(splitModel);
const splitDimensions = 8;
const splitCentre = Array.from({ length: splitDimensions }, () => 0);

/**
 * Words in more than one form, and stop words, so passages tie on what
 * they hold and part on how they hold it.
 */
const splitWords = [
  "invoice",
  "invoices",
  "budget",
  "budgets",
  "travel",
  "travelling",
  "contract",
  "contracts",
  "meeting",
  "salary",
  "laptop",
  "office",
  "the",
  "and",
];

/**
 * The split-pack test's questions: words in their forms, IDs found and
 * not, an ID only many passages hold in other forms, and a rare word with
 * stop words, which the stop words fill out.
 */
const splitQuestions = [
  "invoice budget",
  "the invoices and budgets",
  "travel salary PO-10000",
  "PO-10007 and PO-99999",
  "laptop office meeting contract",
  "Where is PO-55555?",
  "the zebra and the",
];

/**
 * Source `index`'s text: its words, an ID now and then, a rare word in
 * two, padded to a length of its own (spaced so a second version, longer
 * by 8, never takes another's), so passages never tie on what follows.
 */
const splitTextOf = (index: number, random: (n: number) => number): string => {
  const words = [
    ...Array.from(
      { length: 3 + (index % 7) },
      () => splitWords[random(splitWords.length)] ?? ""
    ),
    index % 7 === 0 ? `PO-${10_000 + index}` : "",
    index === 4 || index === 19 ? "zebra" : "",
  ]
    .filter((word) => word !== "")
    .join(" ");
  return `${words} ${"x".repeat(200 + 10 * index - words.length - 1)}`;
};

/**
 * A text of 105 passages, each holding the words of PO-55555 but not in a
 * row, so none holds it as written: candidates of the exact way, which
 * only its cap keeps from saying it isn't found. Each of a length of its
 * own: `side` 0 and 1 never share one.
 */
const longTextOf = (side: number): string =>
  Array.from({ length: 105 }, (_, index) => {
    const opening = `55555 ${side === 0 ? "quartz" : "lattice"} PO`;
    return `${opening} ${"q".repeat(700 + 2 * index + side - opening.length - 1)}`;
  }).join("\n\n");

/** The sources the split-pack test adds a second version of. */
const revised = (index: number): boolean => index % 7 === 3;

describe("a person's own store", () => {
  beforeEach(() => {
    person = `person-${crypto.randomUUID()}`;
  });

  // Threat 1: a caller asks someone's store as someone else.
  it("answers its person by the name the host gives it, and refuses to recall or find for anyone else", async () => {
    const kept = await add(own(), "Marker of their own", theirs());
    const other = readerOf(`other-${crypto.randomUUID()}`);
    const refused = /answers only the person whose it is/u;

    await expect(
      called(own().recall({ question: "Marker", reader: other, budget: whole }))
    ).rejects.toThrow(refused);
    await expect(
      called(own().find({ question: "Marker", reader: other, budget: whole }))
    ).rejects.toThrow(refused);
    await expect(
      called(
        own().find({
          question: "Marker",
          reader: { person: null, groups: ["company"] },
          companyGroups: ["company"],
          budget: whole,
        })
      )
    ).rejects.toThrow(refused);
    await expect(
      called(
        own().counterparts({
          reader: other,
          companyGroups: ["company"],
          at: new Date(),
          subjects: [],
        })
      )
    ).rejects.toThrow(refused);
    const { items } = await personalBrainOf(env.BRAIN_STORE, person).recall({
      question: "Marker",
      reader: readerOf(person),
      budget: whole,
    });
    expect(items.map(({ source }) => source)).toStrictEqual([kept.source]);
  });

  it("checks the personal reader again for a linked memory walk", async () => {
    const other = readerOf(`other-${crypto.randomUUID()}`);
    await expect(
      called(
        own().find({
          question: "Marker",
          reader: other,
          budget: whole,
          linkedMemories: true,
          links: { prefix: "shared:", ranked: [], others: [] },
        })
      )
    ).rejects.toThrow(/answers only the person whose it is/u);
  });

  // Threat 1: every other read, and an erasure, for someone else.
  // Threat 1: the listings are reads like the others.
  it("lists nothing for anyone else, and nothing while it holds nothing, before its first write or once erased whole", async () => {
    const other = readerOf(`other-${crypto.randomUUID()}`);
    const refused = /answers only the person whose it is/u;
    const listed = async () => ({
      sources: await own().listSources({ reader: me(), prefixes: ["test:"] }),
      versions: await own().listVersions({
        source: "test:listed",
        reader: me(),
      }),
    });
    const empty = {
      sources: { sources: [], more: false },
      versions: { versions: [], more: false },
    };
    const before = await listed();
    const kept = await add(own(), "Listed for its person", theirs());

    await expect(
      called(own().listSources({ reader: other, prefixes: ["test:"] }))
    ).rejects.toThrow(refused);
    await expect(
      called(own().listVersions({ source: kept.source, reader: other }))
    ).rejects.toThrow(refused);
    const theirsListed = await own().listSources({
      reader: me(),
      prefixes: ["test:"],
    });
    await eraseWhole();
    expect({
      before,
      listed: theirsListed.sources.map(({ source }) => source),
      after: await listed(),
    }).toStrictEqual({ before: empty, listed: [kept.source], after: empty });
  });

  it("refuses to read a version, current versions or vectors for anyone else, or to erase anyone else", async () => {
    const kept = await add(own(), "Marker of their own", theirs());
    const someoneElse = `other-${crypto.randomUUID()}`;
    const other = readerOf(someoneElse);
    const refused = /answers only the person whose it is/u;

    await expect(
      called(own().readVersion({ ...kept, reader: other }))
    ).rejects.toThrow(refused);
    await expect(
      called(own().readCurrent({ sources: [kept.source], reader: other }))
    ).rejects.toThrow(refused);
    await expect(
      called(
        own().searchVectors({
          model: "any@1",
          vector: [1, 0],
          reader: other,
          limit: 1,
        })
      )
    ).rejects.toThrow(refused);
    await expect(
      called(
        own().erasePerson({ person: someoneElse, reason: "person_erased" })
      )
    ).rejects.toThrow(refused);
    await expect(
      own().readVersion({ ...kept, reader: readerOf(person) })
    ).resolves.toMatchObject({ text: "Marker of their own" });
  });

  it("keeps the replay epoch private and invalidates it on removal, restart and erasure", async () => {
    const other = readerOf("another");
    const refused = /answers only the person whose it is/u;
    await expect(called(own().accessEpoch(other))).rejects.toThrow(refused);
    await expect(
      called(own().accessEpoch({ person: null, groups: [] }))
    ).rejects.toThrow(refused);
    const kept = await add(own(), "Kept", theirs());
    const before = await own().accessEpoch(me());
    await add(own(), "New source", theirs());
    await expect(own().accessEpoch(me())).resolves.toBe(before);
    await own().removeSources({ sources: [kept.source] });
    const removed = await own().accessEpoch(me());
    await kill(own());
    const restarted = await own().accessEpoch(me());
    await eraseWhole();
    expect(
      new Set([
        before,
        removed,
        restarted,
        await own().accessEpoch(me()),
        await own().accessEpoch(me()),
      ]).size
    ).toBe(5);
  });

  it("tells which versions are readable to its person alone: refused for anyone else, and for a reader that names no person", async () => {
    const kept = await add(own(), "Marker of their own", theirs());
    const refused = /answers only the person whose it is/u;

    const other = readerOf(`other-${crypto.randomUUID()}`);
    await expect(
      called(
        own().currentVersionRefs({ sources: [kept.source], reader: other })
      )
    ).rejects.toThrow(refused);
    await expect(
      called(
        own().readableVersions({
          versions: [kept],
          reader: other,
        })
      )
    ).rejects.toThrow(refused);
    // Code's recall reads as groups alone (no person): never anyone's own
    // store.
    await expect(
      called(
        own().readableVersions({
          versions: [kept],
          reader: { person: null, groups: [] },
        })
      )
    ).rejects.toThrow(refused);
    await expect(
      own().readableVersions({ versions: [kept], reader: readerOf(person) })
    ).resolves.toStrictEqual([kept]);
  });

  it("tells which memories are current and readable to its person alone: refused for anyone else, and for a reader that names no person", async () => {
    const who = `person-${crypto.randomUUID()}`;
    const {
      memories: [memory = ""],
    } = await own(who).addMemories({
      change: crypto.randomUUID(),
      access: theirs(who),
      entities: [{ key: "c", kind: "customer", names: ["Acme"] }],
      memories: [
        {
          about: "c",
          type: "fact",
          statement: "Marker of their own",
          speaker: { kind: "internal", person: who },
          basis: { kind: "writer", writer: who },
        },
      ],
    });
    const refused = /answers only the person whose it is/u;

    await expect(
      called(
        own(who).readableMemories({
          memories: [memory],
          reader: readerOf(`other-${crypto.randomUUID()}`),
        })
      )
    ).rejects.toThrow(refused);
    await expect(
      called(
        own(who).readableMemories({
          memories: [memory],
          reader: { person: null, groups: [] },
        })
      )
    ).rejects.toThrow(refused);
    await expect(
      readableIds(own(who), { memories: [memory], reader: readerOf(who) })
    ).resolves.toStrictEqual([memory]);
  });

  // Threat 1: content anyone else may read never goes in.
  // A key lives in one store: the host asks the shared one before it
  // keeps a source in a person's own.
  it("says, for the host, whether it was given a key, an erased one included, and nothing more", async () => {
    const group: Access = {
      kind: "audience",
      group: `team:${crypto.randomUUID()}`,
    };
    const kept = await add(shared(), "Kept for a team", group);
    const erased = await add(shared(), "Erased for a team", group);
    await shared().eraseSource({ source: erased.source, reason: "deleted" });

    expect({
      kept: await called(shared().keyState(kept.source)),
      erased: await called(shared().keyState(erased.source)),
      never: await called(shared().keyState(`test:${crypto.randomUUID()}`)),
    }).toStrictEqual({ kept: "held", erased: "erased", never: "free" });
  });

  it("keeps nothing anyone but its person may read", async () => {
    const refused = /keeps only what its person alone may read/u;
    const others: Access[] = [
      { kind: "owner", person: `other-${crypto.randomUUID()}` },
      { kind: "audience", group: "company" },
      { kind: "none" },
    ];
    const outcomes = await Promise.allSettled(
      others.flatMap((access) => [
        add(own(), "Not theirs alone", access),
        called(
          own().addInstructions({
            source: "instructions:test",
            change: "1",
            text: "Not theirs alone",
            access,
          })
        ),
      ])
    );
    expect(
      outcomes.map(
        (outcome) =>
          outcome.status === "rejected" && refused.test(String(outcome.reason))
      )
    ).toStrictEqual(others.flatMap(() => [true, true]));
    // Refused before anything was made.
    await expect(tablesOf(own())).resolves.toStrictEqual([]);
  });

  it("is the only store that keeps what its person alone may read: the shared one refuses a source, an instruction file and memories, in words naming no one, and keeps nothing of them", async () => {
    const source = `test:${crypto.randomUUID()}`;
    const file = `instructions:person:${person}`;
    const text = `Marker ${crypto.randomUUID()} of their own`;
    const sourceAdd = { source, change: "1", text, access: theirs() };
    const fileAdd = { ...sourceAdd, source: file };
    const memoriesAdd = {
      change: crypto.randomUUID(),
      access: theirs(),
      entities: [{ key: "c", kind: "customer" as const, names: ["Acme"] }],
      memories: [
        {
          about: "c",
          type: "fact" as const,
          statement: text,
          speaker: { kind: "internal" as const, person },
          basis: { kind: "writer" as const, writer: person },
        },
      ],
    };

    const inShared = await Promise.allSettled([
      called(shared().addSource(sourceAdd)),
      called(shared().addInstructions(fileAdd)),
      called(shared().addMemories(memoriesAdd)),
    ]);
    await own().addSource(sourceAdd);
    await own().addInstructions(fileAdd);
    await own().addMemories(memoriesAdd);
    const readsOf = async (store: Store) => {
      const current = await called(
        store.readCurrent({ sources: [source, file], reader: me() })
      );
      const { items } = await called(
        store.recall({ question: text, reader: me(), budget: whole })
      );
      return {
        current: current.map((version) => version.text),
        found: items.map((item) => item.source),
      };
    };

    expect({
      refused: inShared.map((outcome) =>
        outcome.status === "rejected" ? String(outcome.reason) : "kept"
      ),
      sharedKeys: [
        await called(shared().keyState(source)),
        await called(shared().keyState(file)),
      ],
      shared: await readsOf(shared()),
      own: await readsOf(own()),
    }).toStrictEqual({
      refused: [0, 1, 2].map(() => `Error: ${onlyInOwnStore}`),
      sharedKeys: ["free", "free"],
      shared: { current: [], found: [] },
      own: { current: [text, text], found: [source] },
    });
    expect(onlyInOwnStore).not.toContain(person);
  });

  // A shared source never becomes one person's own in the shared store:
  // the readers it was first added for stay, and its versions with them.
  it("refuses, in the shared store, a version of a shared source for one person alone, and keeps the shared one current", async () => {
    const team: Access = {
      kind: "audience",
      group: `team:${crypto.randomUUID()}`,
    };
    const teamReader: Reader = { person: null, groups: [team.group] };
    const kept = await add(shared(), "Kept for the team", team);

    const narrowed = await Promise.allSettled([
      called(
        shared().addSource({
          source: kept.source,
          change: "2",
          text: "Now theirs alone",
          access: theirs(),
        })
      ),
    ]);

    const teamReads = await called(
      shared().readCurrent({ sources: [kept.source], reader: teamReader })
    );

    expect({
      refused: narrowed.map((outcome) =>
        outcome.status === "rejected" ? String(outcome.reason) : "kept"
      ),
      team: teamReads.map(({ version, text }) => ({ version, text })),
      theirs: await called(
        shared().readCurrent({ sources: [kept.source], reader: me() })
      ),
    }).toStrictEqual({
      refused: [`Error: ${onlyInOwnStore}`],
      team: [{ version: 1, text: "Kept for the team" }],
      theirs: [],
    });
  });

  // Whether a listed source is its reader's alone follows from the store
  // that listed it: their own store's are, the shared store's never.
  it("lists its sources as its person's alone, and the shared store lists none so", async () => {
    const team: Access = {
      kind: "audience",
      group: `team:${crypto.randomUUID()}`,
    };
    const prefix = `test:${crypto.randomUUID()}:`;
    const addUnder = async (store: Store, access: Access) =>
      await store.addSource({
        source: `${prefix}${crypto.randomUUID()}`,
        change: "1",
        text: "Listed",
        access,
      });
    const theirsKept = await addUnder(own(), theirs());
    const teamKept = await addUnder(shared(), team);
    const reader: Reader = { person, groups: [team.group] };
    const listedBy = async (store: Store) => {
      const { sources } = await called(
        store.listSources({ reader, prefixes: [prefix] })
      );
      return sources.map(({ source, personal }) => ({ source, personal }));
    };

    expect({
      own: await listedBy(own()),
      shared: await listedBy(shared()),
    }).toStrictEqual({
      own: [{ source: theirsKept.source, personal: true }],
      shared: [{ source: teamKept.source, personal: false }],
    });
  });

  // Threat 1: an id not made from a name says no one's store.
  it("refuses every call when its id has no name", async () => {
    const unnamed = env.BRAIN_STORE.get(env.BRAIN_STORE.newUniqueId());
    const refused = /name doesn't say whose it is/u;
    await expect(
      called(
        unnamed.recall({
          question: "x",
          reader: readerOf(person),
          budget: whole,
        })
      )
    ).rejects.toThrow(refused);
    await expect(add(unnamed, "x", theirs())).rejects.toThrow(refused);
    await expect(called(unnamed.workOverview())).rejects.toThrow(refused);
  });

  // Threat 1: a name that is neither the shared store's nor a person's is
  // no one's, never a second shared store at the bucket's root.
  it("refuses every call to a store whose name is neither `brain` nor `person:` and an id", async () => {
    const privately = `Kept where no one guards it ${person}`;
    const forEveryone = `Kept for everyone ${person}`;
    const names = [
      `Person:${person}`,
      `person-${person}`,
      ` person:${person}`,
      "person:",
      "Brain",
      "brain ",
      `shared-${person}`,
    ];
    const outcomes = await Promise.allSettled(
      names.map(async (name) => {
        const store = env.BRAIN_STORE.getByName(name);
        await add(store, privately, theirs());
        await add(store, forEveryone, {
          kind: "audience",
          group: "company",
        });
      })
    );
    expect(
      outcomes.map(
        (outcome) =>
          outcome.status === "rejected" &&
          String(outcome.reason).includes("name doesn't say whose it is")
      )
    ).toStrictEqual(names.map(() => true));
    // Nothing reached the bucket, the shared store's part included.
    const hashes = await Promise.all([sha256(privately), sha256(forEveryone)]);
    const keys = await keysUnder("");
    expect(
      keys.filter((key) => hashes.some((hash) => key.endsWith(hash)))
    ).toStrictEqual([]);
  });

  it("answers by its name once a call without it was refused", async () => {
    const named = env.BRAIN_STORE.idFromName(`person:${person}`);
    const unnamed = env.BRAIN_STORE.get(
      env.BRAIN_STORE.idFromString(named.toString())
    );
    await expect(
      called(unnamed.recall({ question: "x", reader: me(), budget: whole }))
    ).rejects.toThrow(/name doesn't say whose it is/u);

    const kept = await add(own(), "Theirs, by name", theirs());
    await expect(
      own().readVersion({ ...kept, reader: me() })
    ).resolves.toMatchObject({ text: "Theirs, by name" });
  });

  it("answers its person, before its first write, as a store holding nothing does", async () => {
    const reader = me();
    const asked = { question: "Where is the invoice PO-12345?", budget: whole };
    // The shared store, holding nothing this reader may read.
    const expected = await brainOf(env.BRAIN_STORE).recall({
      ...asked,
      reader,
    });

    await expect(own().recall({ ...asked, reader })).resolves.toStrictEqual(
      expected
    );
    await expect(own().find({ ...asked, reader })).resolves.toStrictEqual(
      nothingFound
    );
    await expect(
      own().readVersion({ source: "x", version: 1, reader })
    ).resolves.toBeNull();
    await expect(
      own().readCurrent({ sources: ["x"], reader })
    ).resolves.toStrictEqual([]);
  });

  it("keeps nothing, in its storage or the bucket, until its first write", async () => {
    await own().recall({ question: "Anything", reader: me(), budget: whole });
    const overview = await own().workOverview();
    expect(overview.storeBytes).toBe(0);
    await expect(own().requeueWork(1)).resolves.toBe("nothing");
    await expect(tablesOf(own())).resolves.toStrictEqual([]);
    await expect(keysUnder(await ownPrefix())).resolves.toStrictEqual([]);

    await add(own(), "Their first", theirs());
    await expect(tablesOf(own())).resolves.toContain("source_versions");
  });

  // Threat 8: recall across two stores leaks nothing and loses nothing.
  // The same content twice: once for one reader, all of it in the shared
  // store (one store), its private half for a group only they are in, as
  // the shared store keeps nothing one person alone may read; once for
  // another, split between the shared store and that reader's own (two
  // stores). Recall ranks a passage by its own words, never by who may
  // read it, so the two halves rank alike. Each reader's half of the
  // shared store is hidden from the other, with more no one reads. Their
  // packs must be the same, source names aside.
  it("packs what it and the shared store find as one store holding both would", async () => {
    const random = drawsOf(1762);
    /** A reader, what they alone read here by, and their sources' prefix. */
    interface Setup {
      reader: Reader & { person: string };
      alone: Access;
      prefix: string;
    }
    const one: Setup = {
      reader: {
        person: `one-${person}`,
        groups: [`one-${person}`, `alone-one-${person}`],
      },
      alone: { kind: "audience", group: `alone-one-${person}` },
      prefix: "a",
    };
    const two: Setup = {
      reader: { person, groups: [`two-${person}`] },
      alone: theirs(),
      prefix: "b",
    };
    const nobody: Access = { kind: "audience", group: `nobody-${person}` };
    const vectors = new Map<string, number[]>();
    const vectorOf = (key: string): number[] => {
      const kept = vectors.get(key);
      if (kept !== undefined) {
        return kept;
      }
      const made = Array.from(
        { length: splitDimensions },
        () => random(2001) / 1000 - 1
      );
      vectors.set(key, made);
      return made;
    };
    const texts = Array.from({ length: splitSources }, (_, index) =>
      splitTextOf(index, random)
    );
    /** Adds the corpus for `setup`, its private half to `privately`. */
    const addAll = async (
      setup: Setup,
      privately: Store,
      change: string,
      only: (index: number) => boolean
    ) => {
      for (const [index, text] of texts.entries()) {
        if (only(index)) {
          const ownedHere = index % 2 === 0;
          const access: Access = ownedHere
            ? setup.alone
            : { kind: "audience", group: setup.reader.groups[0] ?? "" };
          const store = ownedHere ? privately : shared();
          const source = `${setup.prefix}:${String(index).padStart(2, "0")}`;
          const body = change === "1" ? text : `${text} revised`;
          // oxlint-disable-next-line no-await-in-loop -- in order, as one store would take them
          const { version } = await store.addSource({
            source,
            change,
            text: body,
            access,
          });
          // oxlint-disable-next-line no-await-in-loop -- its vector as the queue would put it
          await store.putVectors({
            model: { name: splitModelName, centre: splitCentre },
            vectors: [
              {
                chunk: { source, version, position: 0 },
                // Some share one vector: passages tied by meaning, in
                // both stores.
                vector: vectorOf(
                  index % 4 <= 1 ? "tied" : `${index}:${change}`
                ),
              },
            ],
          });
        }
      }
      // An ID many passages hold, but not as written: more than
      // `exactCandidatesMax` of them only once both halves are counted.
      await Promise.all(
        [true, false].map(async (ownedHere) => {
          const store = ownedHere ? privately : shared();
          await store.addSource({
            source: `${setup.prefix}:long-${ownedHere ? "own" : "all"}`,
            change,
            text: longTextOf(ownedHere ? 0 : 1),
            access: ownedHere
              ? setup.alone
              : { kind: "audience", group: setup.reader.groups[0] ?? "" },
          });
        })
      );
    };
    // What no reader here may read: the same words, IDs and nearness.
    for (const [index, text] of texts.slice(0, 6).entries()) {
      // oxlint-disable-next-line no-await-in-loop -- in order
      await shared().addSource({
        source: `hidden:${index}`,
        change: "1",
        text,
        access: nobody,
      });
      // oxlint-disable-next-line no-await-in-loop -- in order
      await shared().putVectors({
        model: { name: splitModelName, centre: splitCentre },
        vectors: [
          {
            chunk: { source: `hidden:${index}`, version: 1, position: 0 },
            vector: vectorOf(`hidden:${index}`),
          },
        ],
      });
    }
    // The same version has the same timestamp in either layout, including
    // ties within each batch. The second batch falls after the as-of read.
    const between = new Date("2026-03-02");
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-03-01") });
    try {
      await addAll(one, shared(), "1", () => true);
      await addAll(two, own(), "1", () => true);
      vi.setSystemTime(new Date("2026-03-03"));
      await addAll(one, shared(), "2", revised);
      await addAll(two, own(), "2", revised);
    } finally {
      vi.useRealTimers();
    }

    const requests = splitQuestions.flatMap((question) =>
      [whole, { tokens: 150 }].flatMap((budget) => [
        {
          question,
          budget,
          meaning: { model: splitModel, vector: vectorOf(question), floor },
        },
        { question, budget, asOf: between },
      ])
    );
    const packs = await Promise.all(
      requests.map(async (asking) => {
        const [single, mine, everyone] = await Promise.all([
          called(shared().recall({ ...asking, reader: one.reader })),
          called(own().find({ ...asking, reader: two.reader })),
          called(shared().find({ ...asking, reader: two.reader })),
        ]);
        const split = packAcross(asking.question, asking.budget.tokens, [
          everyone,
          mine,
        ]);
        return {
          single,
          split: {
            ...split,
            items: split.items.map((item) => ({
              ...item,
              source: item.source.replace(/^b:/u, "a:"),
            })),
          },
        };
      })
    );
    expect(packs.map(({ split }) => split)).toStrictEqual(
      packs.map(({ single }) => single)
    );
    // What each way had to merge was there to merge.
    const found = new Set(
      packs.flatMap(({ single }) => single.items.map((item) => item.found))
    );
    expect([...found].toSorted()).toStrictEqual([
      "exact",
      "meaning",
      "stop words",
      "words",
    ]);
  });

  // Threat 7: no file, count or sweep shared between a person's store and another.
  it("keeps its files under a prefix of its own, so the same text kept twice is two files", async () => {
    const text = `The same text, kept twice ${crypto.randomUUID()}`;
    await add(own(), text, theirs());
    await add(shared(), text, { kind: "audience", group: "company" });
    const hash = await sha256(text);

    await expect(
      keysUnder(`${await ownPrefix()}sources/`)
    ).resolves.toStrictEqual([`${await ownPrefix()}sources/${hash}`]);
    await expect(keysUnder(`sources/${hash}`)).resolves.toStrictEqual([
      `sources/${hash}`,
    ]);
  });

  it("erased whole, leaves the shared store's copy of the same text readable", async () => {
    const text = `The same text, kept twice ${crypto.randomUUID()}`;
    await add(own(), text, theirs());
    const everyone = await add(shared(), text, {
      kind: "audience",
      group: "company",
    });

    await eraseWhole();

    await expect(
      keysUnder(`${await ownPrefix()}sources/`)
    ).resolves.toStrictEqual([]);
    await expect(
      shared().readVersion({
        ...everyone,
        reader: { person: "anyone", groups: ["company"] },
      })
    ).resolves.toMatchObject({ text });
  });

  // Threat 6: an erased store comes back by a late add.
  it("once erased whole, answers its person as a store holding nothing does, refuses every add, a late add after a restart included, and makes nothing", async () => {
    const kept = await add(own(), "Before the erasure", theirs());
    const source = "skill:person:weekly-report";
    for (const change of ["Original", "First edit", "Second edit"]) {
      // oxlint-disable-next-line no-await-in-loop -- successive versions of the same skill
      await own().addInstructions({
        source,
        change,
        access: theirs(),
        text: `---\nname: weekly-report\ndescription: Check weekly reports before filing.\n---\n${change}\n`,
      });
    }
    const before = await own().workOverview();
    expect(before.waiting).toContainEqual(
      expect.objectContaining({ kind: "skill.propose", count: 1 })
    );
    await eraseWhole();
    const erased = /this store was erased/u;
    const reader = me();

    expect({
      found: await called(
        own().find({ question: "Before", reader, budget: whole })
      ),
      version: await called(
        own().readVersion({ source: kept.source, version: 1, reader })
      ),
      current: await called(
        own().readCurrent({ sources: [kept.source], reader })
      ),
      // It holds nothing, the key it once held included.
      holds: await called(own().keyState(kept.source)),
      skill: await called(own().keyState(source)),
      // Erasing one of its sources after it: nothing is left to erase.
      sourceErased: await called(
        own().eraseSource({ source: kept.source, reason: "deleted" })
      ).then(() => "erased"),
    }).toStrictEqual({
      found: nothingFound,
      version: null,
      current: [],
      holds: "free",
      skill: "free",
      sourceErased: "erased",
    });
    await expect(add(own(), "A late add", theirs())).rejects.toThrow(erased);
    await kill(own());
    await expect(add(own(), "A later add", theirs())).rejects.toThrow(erased);
    await expect(tablesOf(own())).resolves.toStrictEqual([]);
  });

  // Threat 5: a restore of its storage from before the erasure.
  it("once erased whole, deletes what a restore brings back before it answers", async () => {
    await add(own(), "Before the erasure", theirs());
    const backup = await copyOf(own());
    await eraseWhole();

    await restore(own(), backup);
    await expect(
      called(own().find({ question: "Before", reader: me(), budget: whole }))
    ).resolves.toStrictEqual(nothingFound);
    await expect(tablesOf(own())).resolves.toStrictEqual([]);

    // Erasing again is safe, and keeps only the record of it.
    await eraseWhole();
    await expect(keysUnder(await ownPrefix())).resolves.toStrictEqual([
      `${await ownPrefix()}erased`,
    ]);
  });

  it("deletes its vectors too, and nothing outside its prefix", async () => {
    await add(own(), "Theirs", theirs());
    const vector = `${await ownPrefix()}vectors/${encodeURIComponent(vectorModelNameOf({ name: "m", build: "1" }))}/abc`;
    await env.BRAIN_OBJECTS.put(vector, new Uint8Array([1]));
    const elsewhere = `people/${await sha256(`other-${person}`)}/sources/abc`;
    await env.BRAIN_OBJECTS.put(elsewhere, "someone else's");

    await eraseWhole();

    await expect(
      keysUnder(`${await ownPrefix()}vectors/`)
    ).resolves.toStrictEqual([]);
    await expect(keysUnder(elsewhere)).resolves.toStrictEqual([elsewhere]);
  });

  // Partial failure: nothing reads as done that wasn't.
  it("deletes nothing when the record of its erasure can't be written, and says so", async () => {
    const kept = await add(own(), "Still theirs", theirs());
    const { heal } = await breakBucket(own(), ["put"]);

    await expect(
      called(own().erasePerson({ person, reason: "person_erased" }))
    ).rejects.toThrow(/could not record the erasure/u);
    await heal();

    await expect(
      own().readVersion({ ...kept, reader: me() })
    ).resolves.toMatchObject({ text: "Still theirs" });
  });

  // A store never written has no add that could still write a file.
  it("erased whole before its first write, is erased at once, keeping only the record of it", async () => {
    await expect(
      called(own().erasePerson({ person, reason: "person_erased" }))
    ).resolves.toBeUndefined();
    await expect(keysUnder(await ownPrefix())).resolves.toStrictEqual([
      `${await ownPrefix()}erased`,
    ]);
  });

  it("answers that it is still deleting until its files are gone, and only then that it is erased", async () => {
    await add(own(), "Theirs", theirs());
    const { heal } = await breakBucket(own(), ["delete"]);

    await expect(
      called(own().erasePerson({ person, reason: "person_erased" }))
    ).rejects.toThrow(/still deleting its files/u);
    await expect(
      keysUnder(`${await ownPrefix()}sources/`)
    ).resolves.toHaveLength(1);
    // Erased already: it finds nothing meanwhile.
    await expect(
      called(own().find({ question: "Theirs", reader: me(), budget: whole }))
    ).resolves.toStrictEqual(nothingFound);
    await heal();

    await eraseWhole();
    await expect(
      keysUnder(`${await ownPrefix()}sources/`)
    ).resolves.toStrictEqual([]);
  });

  // Partial failure: an add under way as the erasure runs writes after it.
  it("is not erased while an add under way may still write a file, and is once it has ended", async () => {
    const { reached, release } = await holdFiles(own());
    const adding = Promise.allSettled([add(own(), "Late file", theirs())]);
    await reached;

    await expect(
      called(own().erasePerson({ person, reason: "person_erased" }))
    ).rejects.toThrow(/still deleting its files/u);
    release();
    const [outcome] = await adding;
    // Refused as an erased store refuses, never in the database's words.
    expect(
      outcome?.status === "rejected" ? String(outcome.reason) : "added"
    ).toBe("Error: The Brain refused it: this store was erased");

    await eraseWhole();
    await expect(keysUnder(await ownPrefix())).resolves.toStrictEqual([
      `${await ownPrefix()}erased`,
    ]);
  });

  it("answers a read that waited for a file as it was erased whole with nothing", async () => {
    const text = "---\nname: wombat\ndescription: Digs.\n---\nDig.";
    const { source, version } = await own().addInstructions({
      source: "skill:person:wombat",
      change: "1",
      text,
      access: theirs(),
    });
    // As an earlier release kept a skill: its card not read yet.
    await runInDurableObject(own(), (_instance, state) => {
      state.storage.sql.exec("UPDATE skill_cards SET title = NULL");
    });
    const reader = me();
    const { reached, release } = await holdFiles(own(), "get");
    const reading = Promise.all([
      own().readVersion({ source, version, reader }),
      own().readCurrent({ sources: [source], reader }),
      own().listSkillCards({ prefixes: ["skill:"], reader }),
    ]);
    await reached;
    await eraseWhole();
    release();

    await expect(reading).resolves.toStrictEqual([
      null,
      [],
      { skills: [], more: false },
    ]);
  });

  it("answers a read that waited for an access check as it was erased whole with nothing", async () => {
    const kept = await add(own(), "Wombat", theirs());
    const reached = Promise.withResolvers<"reached">();
    const released = Promise.withResolvers<"released">();
    await runInDurableObject(own(), (instance) => {
      Reflect.set(instance, "personalAccess", {
        prefixes: [{ prefix: "test:" }],
        withheld: async () => {
          reached.resolve("reached");
          await released.promise;
          return new Set<string>();
        },
      });
    });
    const reader = me();
    const { source } = kept;
    const repeated = async () => {
      using copies = await own().repeatedSources({
        reader: { person, groups: [] },
        prefix: "test:",
      });
      return await copies.next();
    };
    const reading = Promise.all([
      own().readVersion({ ...kept, reader }),
      own().listVersions({ source, reader }),
      own().currentVersionRefs({ sources: [source], reader }),
      own().listSources({ prefixes: ["test:"], reader }),
      own().selectSkillCards({
        task: "Dig",
        prefixes: ["test:"],
        reader,
        shipped: [],
        overrides: [],
        held: [],
      }),
      repeated(),
    ]);
    await reached.promise;
    await eraseWhole();
    released.resolve("released");

    await expect(reading).resolves.toStrictEqual([
      null,
      { versions: [], more: false },
      [],
      { sources: [], more: false },
      { skills: [], overrides: [] },
      [],
    ]);
  });

  it("gives no more of its person's repeated questions once erased whole between two pages", async () => {
    await Promise.all(
      Array.from(
        { length: 3 },
        async (_, index) =>
          await own().addSource({
            group: `test:${index}`,
            source: `test:${index}/1`,
            change: "1",
            text: "How much leave do I have left this year?",
            access: theirs(),
          })
      )
    );
    const request = { reader: { person, groups: [] }, prefix: "test:" };
    using read = await own().repeatedSources(request);
    using left = await own().repeatedSources(request);
    const before = await read.next();
    await eraseWhole();
    const after = await Promise.all([read.next(), left.next()]);

    expect({ before: before.length, after }).toStrictEqual({
      before: 3,
      after: [[], []],
    });
  });

  it("wakes itself while it has work, and sleeps once it has none", async () => {
    await add(own(), "Work for its queue", theirs());
    await expect(alarmOf(own())).resolves.not.toBeNull();

    await expect(runDurableObjectAlarm(own())).resolves.toBeTruthy();
    const overview = await own().workOverview();
    expect(overview.waiting).toStrictEqual([]);
    await expect(alarmOf(own())).resolves.toBeNull();
  });

  it("sets no alarm once erased whole", async () => {
    await add(own(), "Work for its queue", theirs());
    await eraseWhole();

    await expect(alarmOf(own())).resolves.toBeNull();
  });

  // Partial failure: a tick that can't run still wakes the store again.
  it("wakes itself again when its alarm's tick couldn't read its ledger", async () => {
    await add(own(), "Work for its queue", theirs());
    // An entry of the ledger this release can't read: the store refuses
    // every call until it can (erasure.ts `replayStep`).
    await env.BRAIN_OBJECTS.put(`${await ownPrefix()}erasures/unreadable`, "");
    await kill(own());
    const logged = vi.spyOn(console, "error");

    await expect(runDurableObjectAlarm(own())).resolves.toBeTruthy();
    // Said to staff by the error's name alone.
    expect(logged.mock.calls).toContainEqual([
      { event: "brain.own_tick_failed", errorName: "Error" },
    ]);
    logged.mockRestore();
    await expect(alarmOf(own())).resolves.not.toBeNull();
    const first = await own().accessEpoch(me());
    await expect(own().accessEpoch(me())).resolves.not.toBe(first);
    await expect(
      called(own().recall({ question: "Work", reader: me(), budget: whole }))
    ).rejects.toThrow(/can't read its erasure ledger/u);
  });

  it("wakes itself for its queue once the queue's pause is over, not before", async () => {
    await add(own(), "Before the pause", theirs());
    await expect(runDurableObjectAlarm(own())).resolves.toBeTruthy();
    const until = Date.now() + 20 * 60_000;
    // The queue's model said to wait (work.ts rule 1), as its bucket keeps it.
    await runInDurableObject(own(), async (_instance, state) => {
      state.storage.sql.exec(
        `INSERT INTO work_model_bucket (id, tokens, at, paused_until)
        VALUES (1, 0, ?1, ?2)
        ON CONFLICT (id) DO UPDATE SET paused_until = ?2`,
        Date.now(),
        until
      );
      const removed = state.storage.deleteAlarm();
      await removed;
    });

    await add(own(), "During the pause", theirs());
    await expect(alarmOf(own())).resolves.toBeGreaterThanOrEqual(until);
  });

  // The ledger of what it erased goes with it: only the record stays.
  it("erased whole after one of its sources was, keeps nothing but the record of it", async () => {
    const kept = await add(own(), "Erased first", theirs());
    await add(own(), "Erased with the store", theirs());
    await own().eraseSource({ source: kept.source, reason: "deleted" });
    await expect(
      keysUnder(`${await ownPrefix()}erasures/`)
    ).resolves.not.toStrictEqual([]);

    await eraseWhole();

    await expect(keysUnder(await ownPrefix())).resolves.toStrictEqual([
      `${await ownPrefix()}erased`,
    ]);
    await expect(
      called(own().find({ question: "Erased", reader: me(), budget: whole }))
    ).resolves.toStrictEqual(nothingFound);
  });

  // Threat 6: a first add reads the ledger before anything is made.
  it("makes nothing at its first add while it can't read its ledger", async () => {
    const { heal } = await breakBucket(own(), ["list"]);

    await expect(add(own(), "Their first", theirs())).rejects.toThrow(
      /can't read its erasure ledger/u
    );
    await expect(tablesOf(own())).resolves.toStrictEqual([]);
    await heal();
  });

  // Partial failure: an add of an instance reset meanwhile, no longer
  // seen as under way, writes its file after the erasure listed the prefix.
  it("is not erased until an add of an earlier instance can no longer write a file", async () => {
    await add(own(), "Theirs", theirs());
    const stillDeleting = /still deleting its files/u;
    await expect(
      called(own().erasePerson({ person, reason: "person_erased" }))
    ).rejects.toThrow(stillDeleting);
    await kill(own());
    const late = `${await ownPrefix()}sources/late`;
    await env.BRAIN_OBJECTS.put(late, "written late");

    await expect(
      called(own().erasePerson({ person, reason: "person_erased" }))
    ).rejects.toThrow(stillDeleting);
    await ageErasure();
    await own().erasePerson({ person, reason: "person_erased" });
    await expect(keysUnder(await ownPrefix())).resolves.toStrictEqual([
      `${await ownPrefix()}erased`,
    ]);
  });

  // Threat 5: a restored copy shows staff nothing of what it holds
  // before it has read whether it was erased.
  it("shows nothing of what a restore brought back while it can't read whether it was erased", async () => {
    await add(own(), "Queued before the erasure", theirs());
    const backup = await copyOf(own());
    await eraseWhole();
    const bucket = env.BRAIN_OBJECTS;
    Reflect.set(env, "BRAIN_OBJECTS", failingHeads(bucket));
    try {
      await restore(own(), backup);
      const overview = await own().workOverview();
      expect({
        waiting: overview.waiting,
        bytes: overview.storeBytes,
        ledger: overview.ledgerReplay,
      }).toStrictEqual({ waiting: [], bytes: 0, ledger: "unreadable" });
    } finally {
      Reflect.set(env, "BRAIN_OBJECTS", bucket);
    }
  });

  // Threat 1: an alarm on an instance reached without its name.
  it("ends an instance without its name when its alarm runs, so a call by name is answered", async () => {
    const named = env.BRAIN_STORE.idFromName(`person:${person}`);
    const unnamed = env.BRAIN_STORE.get(
      env.BRAIN_STORE.idFromString(named.toString())
    );
    await runInDurableObject(unnamed, async (_instance, state) => {
      await state.storage.setAlarm(Date.now() + 60_000);
    });
    await Promise.allSettled([called(runDurableObjectAlarm(unnamed))]);

    const kept = await add(own(), "Theirs, by name", theirs());
    await expect(
      own().readVersion({ ...kept, reader: me() })
    ).resolves.toMatchObject({ text: "Theirs, by name" });
  });

  // A question whose words name many shared namesakes: the shared store
  // sends every one, and the person's link to the last is still found.
  it("finds its own fact linked to a shared subject however many other subjects the shared store sends", async () => {
    const prefix = "test:shared-entity:";
    const linked = crypto.randomUUID();
    const {
      entities: { c: entity },
      memories: [memory],
    } = await own().addMemories({
      change: crypto.randomUUID(),
      access: theirs(),
      entities: [
        {
          key: "c",
          kind: "customer",
          names: [`Own ${crypto.randomUUID()}`],
          identifiers: [{ type: "ref", value: `${prefix}${linked}` }],
        },
      ],
      memories: [
        {
          about: "c",
          type: "fact",
          statement: "Paused",
          attribute: "status",
          value: "Paused",
          speaker: { kind: "internal", person },
          basis: { kind: "writer", writer: person },
        },
      ],
    });
    // Over 2 MB as one JSON list, more than SQLite binds as one string.
    const others = Array.from(
      { length: 60_000 },
      (_, index) =>
        `00000000-0000-4000-8000-${index.toString(16).padStart(12, "0")}`
    );
    const finding = await own().find({
      question: "Which customer?",
      reader: me(),
      budget: whole,
      links: { prefix, ranked: [], others: [...others, linked, linked] },
    });
    expect(finding.subjects).toMatchObject([
      { entity, linked, evidence: { memory } },
    ]);
    expect(finding.memories.entities).toMatchObject([
      { id: memory, linkedAbout: linked },
    ]);
  });
});

/** A model that answers nothing: no work here asks one. */
const quietAsk: AskModel = async () => {
  await Promise.resolve();
  return { kind: "answer", text: "", model: "test/model" };
};

/** The host's embedders while no model ships. */
const noModel: Embedders = {
  model: null,
  embed: async () => {
    await Promise.resolve();
    return { kind: "unavailable" };
  },
};

/**
 * No side of hand-overs: a person's own store never queues one, so a tick
 * of it is given one that hands nothing over.
 */
const noHandOvers: HandOvers = {
  handOver: async (sources) => {
    await Promise.resolve();
    return sources.map(() => ({ kind: "nothing" as const }));
  },
};

/** A tick of this test's person's store, or `who`'s, as its alarm runs one with no model. */
const tick = async (who = person): Promise<void> => {
  await own(who).work({
    ask: quietAsk,
    at: new Date(),
    embedders: noModel,
    handOvers: noHandOvers,
    contextTokens: null,
  });
};

/** Runs `change` in this test's person's store, or `who`'s, in its own storage. */
const inStore = async (
  change: (sql: SqlStorage) => void,
  who = person
): Promise<void> => {
  await runInDurableObject(own(who), (_instance, state) => {
    change(state.storage.sql);
  });
};

/** The store's alarm taken away, as once it has fired. */
const noAlarm = async (who = person): Promise<void> => {
  await runInDurableObject(own(who), async (_instance, state) => {
    await state.storage.deleteAlarm();
  });
};

/**
 * A person's store with a source kept and all its work done, as a host
 * with no model leaves it, and no alarm: the source's ref.
 */
const settled = async (
  who = person
): Promise<{ source: string; version: number }> => {
  const kept = await add(own(who), "Settled and done", theirs(who));
  await tick(who);
  await noAlarm(who);
  return kept;
};

const addSkippedPassage = (sql: SqlStorage, build: string, hash: string) => {
  sql.exec("INSERT INTO unembeddable (model, hash) VALUES (?, ?)", build, hash);
};

/** The model the store last saw is `name`, its walk over, as a tick with it leaves it. */
const sawModel = async (name: string, who = person): Promise<void> => {
  await inStore((sql) => {
    sql.exec(
      `INSERT INTO embedding_state (id, model, walked_to, walked, rebuilt)
      VALUES (1, ?1, 0, 1, 1)
      ON CONFLICT (id) DO UPDATE SET model = ?1, walked = 1, rebuilt = 1`,
      name
    );
  }, who);
};

/** Each public method of the store, its own and any it inherits, but the runtime's handlers. */
const storeMethods = (): string[] => {
  const names = new Set<string>();
  for (
    let prototype: unknown = BrainStore.prototype;
    prototype !== DurableObject.prototype &&
    typeof prototype === "object" &&
    prototype !== null;
    prototype = Object.getPrototypeOf(prototype)
  ) {
    for (const name of Object.getOwnPropertyNames(prototype)) {
      names.add(name);
    }
  }
  names.delete("constructor");
  names.delete("alarm");
  return [...names].toSorted();
};

/** A recall of this test's person, or `who`, by meaning, the question's vector by `model`. */
const byMeaningOf = (model: { name: string; build: string }, who = person) => ({
  reader: me(who),
  question: "settled",
  budget: whole,
  meaning: {
    model,
    vector: Array.from({ length: splitDimensions }, (_, at) =>
      at === 0 ? 1 : 0
    ),
    floor,
  },
});

/**
 * For each method that can leave a person's store work for a tick: a
 * settled store with no alarm made to have work by it: `who`'s, the
 * person its test names.
 */
const leavingWork: Record<string, (who: string) => Promise<void>> = {
  addMemories: async (who) => {
    await sawModel("m@1", who);
    await own(who).addMemories({
      change: crypto.randomUUID(),
      access: theirs(who),
      entities: [{ key: "c", kind: "customer", names: ["Acme"] }],
      memories: [
        {
          about: "c",
          type: "fact",
          statement: "Needs embedding",
          speaker: { kind: "internal", person: who },
          basis: { kind: "writer", writer: who },
        },
      ],
    });
  },
  addSource: async (who) => {
    await add(own(who), "A source to embed", theirs(who));
  },
  // A draft of a skill for them (skill-proposals.ts): written by the queue.
  proposeSkill: async (who) => {
    await own(who).proposeSkill({
      person: who,
      key: await sha256(crypto.randomUUID()),
      about: "A routine.",
      subject: "routine@1",
    });
  },
  // Their own export: written by the queue, a part a run.
  startOwnExport: async (who) => {
    await own(who).startOwnExport({ person: who, deployment: "test" });
  },
  // Failed: its file is noted before it is written, and nothing holds it.
  addInstructions: async (who) => {
    const { heal } = await breakBucket(own(who), ["put"]);
    await Promise.allSettled([
      called(
        own(who).addInstructions({
          source: "instructions:failed",
          change: "1",
          text: "Never written",
          access: theirs(who),
        })
      ),
    ]);
    await heal();
  },
  eraseSource: async (who) => {
    const kept = await add(own(who), "To erase", theirs(who));
    await tick(who);
    await noAlarm(who);
    await own(who).eraseSource({ source: kept.source, reason: "deleted" });
  },
  // Removing just one source leaves a partial block to repack.
  removeSources: async (who) => {
    const removed = await add(own(who), "To remove", theirs(who));
    const text = Array.from({ length: 15 }, (_, index) =>
      `Passage ${index} about the supplier and its invoice. `.repeat(18)
    ).join("\n\n");
    const kept = await add(own(who), text, theirs(who));
    const chunks = [
      { ...removed, position: 0 },
      ...Array.from({ length: 15 }, (_, position) => ({ ...kept, position })),
    ];
    await own(who).putVectors({
      model: { name: "m@1", centre: [0] },
      vectors: chunks.map((chunk) => ({ chunk, vector: [1] })),
    });
    await sawModel("m@1", who);
    await tick(who);
    await noAlarm(who);
    await own(who).removeSources({ sources: [removed.source] });
  },
  // A tick that deletes an erased version lets its file go to the sweep.
  work: async (who) => {
    const kept = await add(own(who), "Erased, then swept", theirs(who));
    await own(who).eraseSource({ source: kept.source, reason: "deleted" });
    await noAlarm(who);
    await tick(who);
  },
  reembed: async (who) => {
    await sawModel("m@1", who);
    await own(who).reembed();
  },
  requeueWork: async (who) => {
    await add(own(who), "Parked for good", theirs(who));
    let parked = 0;
    await inStore((sql) => {
      parked = sql
        .exec<{ id: number }>(
          `UPDATE work_items SET parked_at = ?1, parks = 3
          RETURNING id`,
          Date.now()
        )
        .one().id;
    }, who);
    await noAlarm(who);
    await own(who).requeueWork(parked);
  },
  rebuildWords: async (who) => {
    await own(who).rebuildWords();
  },
  // A recall by meaning naming a model the store's tick never embedded
  // for: the host's model changed, and nothing else would tell it.
  selectSkillCards: async (who) => {
    const { reader, question, meaning } = byMeaningOf(splitModel, who);
    await own(who).selectSkillCards({
      held: [],
      overrides: [],
      shipped: [],
      reader,
      task: question,
      meaning,
      prefixes: ["skill:person:"],
    });
  },
  find: async (who) => {
    await own(who).find(byMeaningOf(splitModel, who));
  },
  recall: async (who) => {
    await own(who).recall(byMeaningOf(splitModel, who));
  },
  // Vectors of a build other than the one the store saw: to remove.
  putVectors: async (who) => {
    const kept = await add(own(who), "With a vector", theirs(who));
    await tick(who);
    await sawModel("m@1", who);
    await noAlarm(who);
    await own(who).putVectors({
      model: { name: "other@1", centre: [0, 0] },
      vectors: [{ chunk: { ...kept, position: 0 }, vector: [1, 0] }],
    });
  },
};

/**
 * The methods that only read, or take work away (`erasePerson` erases it
 * all), or that a person's own store refuses (`handOver`: the shared
 * store's alone).
 */
const leavingNone = [
  // One statement on the current version's saved mark, which only a
  // listing reads: the work queue never looks at it.
  "bookmark",
  // A person's own store takes only their own readers, which its sources
  // already have: it answers with the current version, writing nothing.
  "changeReaders",
  // One statement of which version a change made, if the reader may read it.
  "changeVersion",
  "confirmMemory",
  // Cards likewise: read whole in their call (cards.ts).
  "erasePerson",
  // A person's own entity and their profile, each read in one snapshot
  // (own-entity.ts).
  "ownEntity",
  "readProfile",
  // One read of which keys and memories an erasure took.
  "erasedOf",
  // The shared store's alone: a person's own store refuses them.
  "addEvents",
  "erasePersonShared",
  "eraseWriter",
  "writerEpoch",
  "erasureStatus",
  "expireEvents",
  "retireEventTeams",
  "observedRoutines",
  "exportFile",
  "exportStatus",
  "findEntities",
  "handOver",
  "noteRecallOutcome",
  "keyState",
  "listContested",
  "listSkillCards",
  "listSources",
  // Read alone, as listSources (listing.ts).
  "listAbout",
  // One cursor over the reader's current versions, behind listSources'
  // withheld check (repeated-sources.ts).
  "repeatedSources",
  "listVersions",
  "ownExport",
  "ownExportFile",
  "readCard",
  "readCurrent",
  "currentVersionRefs",
  "readEntity",
  "readEntityNames",
  "readMemories",
  "readVersion",
  "readVersionChange",
  // One statement each of which memories and versions the reader may
  // still read.
  "readableMemories",
  "counterparts",
  "readableVersions",
  "accessEpoch",
  "repackVectors",
  "restoreStatus",
  "retireMemory",
  // A writer's own word, listed and retired in one statement each
  // (written.ts).
  "listWritten",
  "retireWritten",
  "searchVectors",
  // A person's skill proposals, listed and settled in one statement each
  // (skill-proposals.ts).
  "settleSkillProposal",
  "skillProposals",
  "startExport",
  // A person's own store refuses the company's export and every restore.
  "checkRestore",
  "startRestore",
  "workOverview",
];

/** What `store` answers when asked whether `lookup` was erased. */
const statusOf = async (
  store: Store,
  lookup: ErasureLookup
): Promise<ErasureStatus> => await store.erasureStatus(lookup);

describe("whether something was erased, asked of a person's own store", () => {
  // Staff's erasure lookup is the shared store's alone (core reads a
  // person's own erasure from its own record): their own store refuses it
  // as it refuses `handOver`, whoever it names and whatever it holds, and
  // asking never makes a store that was never written.
  beforeEach(() => {
    person = `person-${crypto.randomUUID()}`;
  });

  it("refuses, and makes nothing, while it was never written", async () => {
    const who = `person-${crypto.randomUUID()}`;
    const asked = await Promise.allSettled([
      statusOf(own(who), { source: "test:never" }),
    ]);

    expect({
      refused: asked.map((result) =>
        result.status === "rejected" ? String(result.reason) : "answered"
      ),
      tables: await tablesOf(own(who)),
      alarm: await alarmOf(own(who)),
    }).toStrictEqual({
      refused: [
        "Error: The Brain refused it: only the shared store takes this",
      ],
      tables: [],
      alarm: null,
    });
  });

  it("refuses for a source of its own it erased", async () => {
    const who = `person-${crypto.randomUUID()}`;
    const { source } = await add(own(who), "Marker of their own", theirs(who));
    await own(who).eraseSource({ source, reason: "deleted" });

    await expect(statusOf(own(who), { source })).rejects.toThrow(
      /only the shared store takes this/u
    );
  });

  it("refuses once it was erased whole, and makes nothing again", async () => {
    const { source } = await add(own(), "Marker of their own", theirs());
    await eraseWhole();

    await expect(statusOf(own(), { source })).rejects.toThrow(
      /only the shared store takes this/u
    );
    await expect(tablesOf(own())).resolves.toStrictEqual([]);
  });

  it("refuses the question when its name says no one's", async () => {
    await expect(
      statusOf(env.BRAIN_STORE.getByName(`Person:${person}`), {
        source: "test:never",
      })
    ).rejects.toThrow(/name doesn't say whose it is/u);
  });
});

describe("a person's own store's alarm", () => {
  beforeEach(() => {
    person = `person-${crypto.randomUUID()}`;
  });

  it("drops the semantic memory index on whole-store erasure", async () => {
    const model = { name: "test", build: "123" };
    await own().addMemories({
      change: "own",
      access: { kind: "owner", person },
      entities: [{ key: "c", kind: "customer", names: ["Example"] }],
      memories: [
        {
          about: "c",
          type: "fact",
          statement: "Own vacation days",
          speaker: { kind: "internal", person },
          basis: { kind: "writer", writer: person },
        },
      ],
    });
    await own().work({
      at: new Date(),
      ask: quietAsk,
      embedders: {
        model,
        embed: async ({ texts }) =>
          await Promise.resolve({
            kind: "vectors",
            model,
            results: texts.map(() => [1, 0]),
          }),
      },
      handOvers: noHandOvers,
      contextTokens: null,
    });
    const query = {
      question: "verlofbeleid",
      reader: me(),
      budget: { tokens: 1000 },
      meaning: { model, vector: [1, 0], floor: 0.9 },
    };
    const before = await own().find(query);
    expect(before.memories.meaning).toHaveLength(1);
    await eraseWhole();
    const after = await own().find(query);
    expect(after.memories.meaning).toStrictEqual([]);
    await expect(tablesOf(own())).resolves.toStrictEqual([]);
  });

  it("knows of every public method whether it can leave work", () => {
    expect(storeMethods()).toStrictEqual(
      [...Object.keys(leavingWork), ...leavingNone].toSorted()
    );
  });

  // One test per method, each within its own time limit, and each naming
  // its own person rather than this file's: a retry's store is never one
  // that an attempt still running before it uses.
  it.each(Object.entries(leavingWork))(
    "is armed after %s, though the store had none",
    async (_method, leave) => {
      const who = `person-${crypto.randomUUID()}`;
      await settled(who);
      await leave(who);
      await expect(alarmOf(own(who))).resolves.not.toBeNull();
    }
  );

  it("purges only its own old vector files one page per alarm and stops listing across restarts", async () => {
    const prefix = `${await ownPrefix()}vectors/`;
    const sharedKey = `vectors/model/${await sha256(person)}`;
    const bucket = env.BRAIN_OBJECTS;
    await bucket.put(sharedKey, "shared");
    await Promise.all(
      Array.from(
        { length: 101 },
        async (_, index) =>
          await bucket.put(`${prefix}model/${index}`, "personal")
      )
    );
    await add(own(), "Keep this source", theirs());
    const lists: string[] = [];
    const observe = async () => {
      await swapBucket(
        own(),
        Object.fromEntries(
          r2Calls.map((name) => [
            name,
            name === "list"
              ? async (options: R2ListOptions) => {
                  lists.push(options.prefix ?? "");
                  return await bucket.list(options);
                }
              : async (...args: unknown[]) => await r2(name, args),
          ])
        )
      );
    };
    await observe();
    await expect(runDurableObjectAlarm(own())).resolves.toBeTruthy();
    await expect(keysUnder(prefix)).resolves.toHaveLength(1);
    await expect(runDurableObjectAlarm(own())).resolves.toBeTruthy();
    const sharedVector = await bucket.get(sharedKey);
    expect({
      remaining: await keysUnder(prefix),
      shared: await sharedVector?.text(),
      alarm: await alarmOf(own()),
    }).toStrictEqual({ remaining: [], shared: "shared", alarm: null });
    await tick();
    await kill(own());
    await observe();
    await tick();
    expect(lists).toStrictEqual([prefix, prefix]);
  });

  it("retries the last page of old vectors after a failed delete and a restart", async () => {
    const prefix = `${await ownPrefix()}vectors/`;
    const key = `${prefix}model/hash`;
    await env.BRAIN_OBJECTS.put(key, "personal");
    await add(own(), "Still held", theirs());
    await breakBucket(own(), ["delete"]);
    await tick();
    await expect(keysUnder(prefix)).resolves.toStrictEqual([key]);
    await expect(own().workOverview()).resolves.toMatchObject({
      stepsFailed: { sweep: { reason: "failed" } },
    });
    await kill(own());
    await tick();
    await expect(keysUnder(prefix)).resolves.toStrictEqual([]);
  });

  it("is not armed while the store has nothing to do: no model shipped, a model seen and done, or a paused queue with nothing in it", async () => {
    const asleep: Record<string, number | null> = {};
    await settled();
    await own().repackVectors();
    asleep.noModel = await alarmOf(own());

    await sawModel("m@1");
    await own().repackVectors();
    asleep.modelDone = await alarmOf(own());

    await inStore((sql) => {
      sql.exec(
        `INSERT INTO work_model_bucket (id, tokens, at, paused_until)
        VALUES (1, 0, ?1, ?2)
        ON CONFLICT (id) DO UPDATE SET paused_until = ?2`,
        Date.now(),
        Date.now() + 20 * 60_000
      );
    });
    await tick();
    asleep.paused = await alarmOf(own());
    expect(asleep).toStrictEqual({
      noModel: null,
      modelDone: null,
      paused: null,
    });
  });

  it("isn't armed by a recall by meaning naming the model its tick last embedded for, nor in a store that never kept anything", async () => {
    const asleep: Record<string, number | null> = {};
    await own().find(byMeaningOf(splitModel));
    asleep.neverKept = await alarmOf(own());

    await settled();
    await sawModel(splitModelName);
    await own().find(byMeaningOf(splitModel));
    await own().recall(byMeaningOf(splitModel));
    asleep.sameModel = await alarmOf(own());
    expect(asleep).toStrictEqual({ neverKept: null, sameModel: null });
  });

  // A store that can't read whether it was erased answers as it would,
  // never with what its database says.
  it("answers each call as it would while it can't read whether it was erased, never with a database error", async () => {
    const bucket = env.BRAIN_OBJECTS;
    Reflect.set(env, "BRAIN_OBJECTS", failingHeads(bucket));
    try {
      const calls: (() => Promise<unknown>)[] = [
        async () => await own().rebuildWords(),
        async () => await own().reembed(),
        async () => await own().requeueWork(1),
        async () =>
          await own().addSource({
            source: "test:refused",
            change: "1",
            text: "Not yet",
            access: theirs(),
          }),
        async () =>
          await own().recall({
            question: "Not yet",
            reader: me(),
            budget: whole,
          }),
      ];
      const outcomes: string[] = [];
      for (const call of calls) {
        try {
          // oxlint-disable-next-line no-await-in-loop -- one call at a time
          outcomes.push(JSON.stringify(await call()));
        } catch (error) {
          outcomes.push(String(error));
        }
      }
      expect(
        outcomes.map((outcome) => outcome.replace(/^Error: /u, ""))
      ).toStrictEqual([
        '"unavailable"',
        '"unavailable"',
        '"unavailable"',
        expect.stringContaining("can't read its erasure ledger"),
        expect.stringContaining("can't read its erasure ledger"),
      ]);
    } finally {
      Reflect.set(env, "BRAIN_OBJECTS", bucket);
    }
  });

  // An add whose instance was reset after its file was noted (`refs = 0`,
  // the write not yet answered): the next instance wakes for the file
  // nothing holds, at its start.
  it("is armed when an instance starts after an add was cut off mid-write", async () => {
    await settled();
    await inStore((sql) => {
      sql.exec(
        "INSERT INTO files (hash, refs, written_at) VALUES ('cut-off', 0, ?)",
        Date.now()
      );
    });
    await kill(own());

    await own().find({ question: "Cut off", reader: me(), budget: whole });
    await expect(alarmOf(own())).resolves.not.toBeNull();
  });

  // A restore from before an erasure: the start replays it, and wakes for
  // the versions it hid.
  it("is armed when an instance starts and replays an erasure its storage lacks", async () => {
    const kept = await settled();
    const backup = await copyOf(own());
    await own().eraseSource({ source: kept.source, reason: "deleted" });
    await tick();
    await noAlarm();

    await restore(own(), backup);
    await own().find({ question: "Settled", reader: me(), budget: whole });
    await expect(alarmOf(own())).resolves.not.toBeNull();
  });

  it("is not armed when an instance starts with nothing left to do", async () => {
    await settled();
    await kill(own());

    await own().find({ question: "Settled", reader: me(), budget: whole });
    await expect(alarmOf(own())).resolves.toBeNull();
  });

  // The walk's last step: once its items are all settled, a tick marks the
  // rebuild done. Not while one it put there is parked for good.
  it("is armed to mark a walk's rebuild done, but not while a rebuild item is parked for good", async () => {
    await settled();
    await sawModel("m@1");
    await inStore((sql) => {
      sql.exec("UPDATE embedding_state SET rebuilt = 0");
    });
    await own().repackVectors();
    const marking = await alarmOf(own());

    person = `person-${crypto.randomUUID()}`;
    await settled();
    await add(own(), "Rebuilt, then parked for good", theirs());
    await inStore((sql) => {
      sql.exec(
        `UPDATE work_items SET payload = json_set(payload, '$.rebuild', json('true')),
          parked_at = ?, parks = 3`,
        Date.now()
      );
    });
    await sawModel("m@1");
    await inStore((sql) => {
      sql.exec("UPDATE embedding_state SET rebuilt = 0");
    });
    await noAlarm();
    await own().repackVectors();
    expect({
      marking: marking !== null,
      parked: await alarmOf(own()),
    }).toStrictEqual({
      marking: true,
      parked: null,
    });
  });

  // Skipped passages may outlive the last code of a replaced model.
  it.each(["m@1", "m@3"])(
    "is armed to finish dropping %s's remaining skipped passages",
    async (model) => {
      await settled();
      await sawModel("m@2");
      // The alarm check should skip all the current build's passages.
      const rowsReadBy = await countRowsRead(own());
      const check = async () => await own().repackVectors();
      const before = await rowsReadBy(check);
      await inStore((sql) => {
        for (let index = 0; index < 32; index += 1) {
          addSkippedPassage(sql, "m@2", String(index));
        }
      });
      const after = await rowsReadBy(check);
      expect(Math.min(before, after)).toBeGreaterThan(0);
      expect(after - before).toBeLessThanOrEqual(3);
      await expect(alarmOf(own())).resolves.toBeNull();

      await inStore((sql) => {
        addSkippedPassage(sql, model, "remaining");
      });
      await check();
      await expect(alarmOf(own())).resolves.not.toBeNull();
    }
  );

  // A call that did what it was asked but couldn't set the alarm says so in
  // its own words, never the storage's; repeating it is safe.
  it("answers that it did it but couldn't schedule what is left, and a repeat answers the same version", async () => {
    await runInDurableObject(own(), (_instance, state) => {
      Reflect.set(state.storage, "setAlarm", async () => {
        await Promise.resolve();
        throw new Error("Broken by the test: SQLITE_ERROR in the bucket");
      });
    });
    const adding = {
      source: "test:unscheduled",
      change: "1",
      text: "Left to embed",
      access: theirs(),
    };
    let answer = "";
    try {
      await own().addSource(adding);
      answer = "added";
    } catch (error) {
      answer = String(error).replace(/^Error: /u, "");
    }
    await kill(own());

    expect({ answer, again: await own().addSource(adding) }).toStrictEqual({
      answer:
        "The Brain did it but couldn't schedule what it left to finish: try again",
      again: { source: adding.source, version: 1 },
    });
  });
});

/** Puts the same `vector` for the first chunk of each of `sources`' first versions. */
const putTied = async (
  store: Store,
  sources: readonly string[],
  vector: number[]
): Promise<void> => {
  await store.putVectors({
    model: { name: splitModelName, centre: splitCentre },
    vectors: sources.map((source) => ({
      chunk: { source, version: 1, position: 0 },
      vector,
    })),
  });
};

/**
 * Every version of `sources` in `store` added at `at`, as within one
 * millisecond: no two adds can be made to land in one here. Versions are
 * never updated (a trigger refuses it), so the trigger is lifted for this
 * one statement and put back as it was.
 */
const addedAtOnce = async (
  store: Store,
  sources: readonly string[],
  at: number
): Promise<void> => {
  await runInDurableObject(store, (_instance, state) => {
    const { sql } = state.storage;
    state.storage.transactionSync(() => {
      const triggers = sql
        .exec<{ name: string; sql: string }>(
          `SELECT name, sql FROM sqlite_master
          WHERE type = 'trigger' AND tbl_name = 'source_versions'
            AND sql LIKE '%BEFORE UPDATE%'`
        )
        .toArray();
      for (const { name } of triggers) {
        sql.exec(`DROP TRIGGER "${name}"`);
      }
      sql.exec(
        `UPDATE source_versions SET added_at = ?1
        WHERE source IN (SELECT value FROM json_each(?2))`,
        at,
        JSON.stringify(sources)
      );
      for (const { sql: created } of triggers) {
        sql.exec(created);
      }
    });
  });
};

describe("recall by meaning across stores", () => {
  beforeEach(() => {
    person = `person-${crypto.randomUUID()}`;
  });

  // More passages tied by meaning than recall keeps, added within one
  // millisecond in the reverse of their sources' order: which are kept
  // is decided by the tie order alone, in one store as across two.
  it("keeps the same tied passages in one store as across two", async () => {
    const count = 14;
    const names = Array.from(
      { length: count },
      (_, index) => `z${String(count - 1 - index).padStart(2, "0")}`
    );
    const one = { person: `one-${person}`, groups: [`one-${person}`] };
    const two = { person, groups: [`two-${person}`] };
    const vector = [1, 0, 0, 0, 0, 0, 0, 0];
    for (const [index, name] of names.entries()) {
      const text = `Passage ${name} of the tied set`;
      // oxlint-disable-next-line no-await-in-loop -- in order: rows follow it
      await shared().addSource({
        source: `a:${name}`,
        change: "1",
        text,
        access: { kind: "audience", group: one.groups[0] ?? "" },
      });
      // oxlint-disable-next-line no-await-in-loop -- in order: rows follow it
      await (index % 2 === 0 ? own() : shared()).addSource({
        source: `b:${name}`,
        change: "1",
        text,
        access:
          index % 2 === 0
            ? theirs()
            : { kind: "audience", group: two.groups[0] ?? "" },
      });
    }
    const ofOne = names.map((name) => `a:${name}`);
    const ofTwo = names.map((name) => `b:${name}`);
    const ownSources = ofTwo.filter((_, index) => index % 2 === 0);
    const sharedSources = ofTwo.filter((_, index) => index % 2 === 1);
    const at = Date.now();
    await putTied(shared(), [...ofOne, ...sharedSources], vector);
    await putTied(own(), ownSources, vector);
    await addedAtOnce(shared(), [...ofOne, ...sharedSources], at);
    await addedAtOnce(own(), ownSources, at);

    const asking = {
      question: "elephant",
      budget: whole,
      meaning: { model: splitModel, vector, floor },
    };
    const single = await called(shared().recall({ ...asking, reader: one }));
    const split = packAcross(asking.question, asking.budget.tokens, [
      await called(shared().find({ ...asking, reader: two })),
      await called(own().find({ ...asking, reader: two })),
    ]);
    expect({
      ...split,
      items: split.items.map((item) => ({
        ...item,
        source: item.source.replace(/^b:/u, "a:"),
      })),
    }).toStrictEqual(single);
    // The first by their sources, not the first added.
    expect(single.items.map(({ source }) => source)).toStrictEqual(
      ofOne.toSorted().slice(0, single.items.length)
    );
  });
});

/**
 * The text of turn `index`, cut into `chunks` chunks: paragraphs each
 * near a chunk's target size (chunks.ts).
 */
const turnOfChunks = (index: number, chunks: number): string =>
  Array.from(
    { length: chunks },
    (_, part) =>
      `Echidna turn ${index} part ${part} ${"burrow ".repeat(Math.floor(chunkTarget / 8))}`
  ).join("\n\n");

/** A group of this test's own, named as a host names a chat's. */
const newGroup = (): string => `chat:${crypto.randomUUID()}`;

/** Adds `text` to this test's person's store as `key` in `group`. */
const addIn = async (
  group: string,
  key: string,
  text: string
): Promise<{ source: string; version: number }> =>
  await own().addSource({
    source: `${group}/${key}`,
    change: "1",
    group,
    text,
    access: theirs(),
  });

/** The sources a recall of `question` finds for this test's person. */
const foundFor = async (question: string): Promise<string[]> => {
  const { items } = await own().recall({
    question,
    reader: me(),
    budget: whole,
  });
  return items.map(({ source }) => source);
};

/** The ledger's entries in this test's person's store. */
const groupEntries = async (): Promise<string[]> =>
  await keysUnder(`${await ownPrefix()}erasures/`);

/** How many versions this test's person's store still holds, hidden ones included. */
const versionsHeld = async (): Promise<number> => {
  let held = 0;
  await inStore((sql) => {
    ({ held } = sql
      .exec<{ held: number }>("SELECT count(*) AS held FROM source_versions")
      .one());
  });
  return held;
};

// Groups (GRA-1805): a chat's turns are sources of their own, each in the
// chat's group, and deleting the chat erases the group in one call. The
// threat model is on GRA-1805; each test names the threat it holds.
describe("a group in a person's own store", () => {
  beforeEach(() => {
    person = `person-${crypto.randomUUID()}`;
  });

  // Threats 6 and 8: one call erases every turn, and closes the chat.
  it("is erased whole in one call, with one ledger entry, and refuses every add after", async () => {
    const group = newGroup();
    const first = await addIn(group, "1", "Quokka turn one");
    await addIn(group, "2", "Quokka turn two");
    const outside = await add(own(), "Quokka elsewhere", theirs());

    await own().eraseSource({ source: group, reason: "deleted" });

    await expect(foundFor("Quokka")).resolves.toStrictEqual([outside.source]);
    await expect(
      own().readVersion({ ...first, reader: me() })
    ).resolves.toBeNull();
    await expect(groupEntries()).resolves.toHaveLength(1);
    await expect(
      called(addIn(group, "3", "Quokka after the delete"))
    ).rejects.toThrow(erasedSource);
    await expect(called(addIn(group, "1", "Quokka turn one"))).rejects.toThrow(
      erasedSource
    );
  });

  // Review round 3 (P2): the store holds an erased group's keys closed
  // itself, whatever a later add names: not each producer.
  it("refuses a key under an erased group, and answers it erased, though an add names no group", async () => {
    const group = newGroup();
    await addIn(group, "1", "Dingo turn");
    await own().eraseSource({ source: group, reason: "deleted" });
    await tick();
    await tick();

    const states = await Promise.all(
      [`${group}/1`, `${group}/2`].map(async (key) => await own().keyState(key))
    );
    const added = await Promise.all(
      [`${group}/1`, `${group}/2`].map(
        async (source) =>
          await called(
            own().addSource({
              source,
              change: "2",
              text: "Dingo back without its group",
              access: theirs(),
            })
          )
            .then(() => "added")
            .catch((error: unknown) =>
              error instanceof Error ? error.message : String(error)
            )
      )
    );

    expect({ states, added, found: await foundFor("Dingo") }).toStrictEqual({
      states: ["erased", "erased"],
      added: [erasedSource, erasedSource],
      found: [],
    });
  });

  // An erasure survives a restore whole.
  // The copy restored predates the group's first add, so it knows no
  // group: the ledger entry's mark tells the replay.
  it("refuses every key under an erased group after a restore of a copy older than the group", async () => {
    await add(own(), "Before the group", theirs());
    const copy = await copyOf(own());
    const group = newGroup();
    await addIn(group, "1", "Quoll turn");
    await own().eraseSource({ source: group, reason: "deleted" });

    await restore(own(), copy);

    const outcomes = await Promise.all(
      [
        { source: `${group}/1` },
        { source: `${group}/2` },
        { source: `${group}/3`, group },
      ].map(
        async (added) =>
          await called(
            own().addSource({
              ...added,
              change: "2",
              text: "Quoll back",
              access: theirs(),
            })
          )
            .then(() => "added")
            .catch((error: unknown) =>
              error instanceof Error ? error.message : String(error)
            )
      )
    );
    expect({
      states: await Promise.all(
        [`${group}/1`, `${group}/2`].map(
          async (key) => await own().keyState(key)
        )
      ),
      outcomes,
      found: await foundFor("Quoll"),
    }).toStrictEqual({
      states: ["erased", "erased"],
      outcomes: [erasedSource, erasedSource, erasedSource],
      found: [],
    });
  });

  // A group erased before any add named it, as the caller says it is one:
  // the same, and across a restore.
  it("erases a key said to be a group's as one, though no add named it", async () => {
    await add(own(), "Before the group", theirs());
    const group = newGroup();
    const copy = await copyOf(own());
    await own().eraseSource({
      source: group,
      reason: "deleted",
      asGroup: true,
    });

    await restore(own(), copy);

    await expect(own().keyState(`${group}/1`)).resolves.toBe("erased");
    await expect(
      called(
        own().addSource({
          source: `${group}/1`,
          change: "1",
          text: "Wallaby",
          access: theirs(),
        })
      )
    ).rejects.toThrow(erasedSource);
  });

  // A key erased as its own first, then
  // said to be a group's, becomes one, and stays one across a restore.
  it("makes a key erased alone a group's when erased again as one, across a restore too", async () => {
    await add(own(), "Before the group", theirs());
    const group = newGroup();
    const copy = await copyOf(own());
    await own().eraseSource({ source: group, reason: "deleted" });
    await own().eraseSource({
      source: group,
      reason: "deleted",
      asGroup: true,
    });

    const refusedOf = async () =>
      await called(
        own().addSource({
          source: `${group}/1`,
          change: "1",
          text: "Pademelon",
          access: theirs(),
        })
      )
        .then(() => "added")
        .catch((error: unknown) =>
          error instanceof Error ? error.message : String(error)
        );
    const live = {
      state: await own().keyState(`${group}/1`),
      add: await refusedOf(),
    };
    await restore(own(), copy);
    const restored = {
      state: await own().keyState(`${group}/1`),
      add: await refusedOf(),
    };

    expect({ live, restored }).toStrictEqual({
      live: { state: "erased", add: erasedSource },
      restored: { state: "erased", add: erasedSource },
    });
  });

  // An entry without the mark replays as its key's alone, as a key's
  // entry does.
  it("replays a group's entry without the mark as its key's alone", async () => {
    await add(own(), "Before the group", theirs());
    const group = newGroup();
    const copy = await copyOf(own());
    await addIn(group, "1", "Bandicoot turn");
    await own().eraseSource({ source: group, reason: "deleted" });
    const [entry] = await groupEntries();
    if (entry === undefined) {
      throw new Error("No ledger entry");
    }
    await env.BRAIN_OBJECTS.put(entry, "");

    await restore(own(), copy);

    await expect(own().keyState(group)).resolves.toBe("erased");
    await expect(own().keyState(`${group}/2`)).resolves.toBe("free");
  });

  // Only a person's own store reads its entries as it replays them (for
  // the mark of a group), so only here can a slow bucket hold a step.
  it("stops a step of its replay whose reads are slow once its time is up, keeping what it applied, and the next step goes on", async () => {
    const kept = await add(own(), "Answered once through", theirs());
    const copy = await copyOf(own());
    const entries = 15;
    for (let erased = 0; erased < entries; erased += 1) {
      // oxlint-disable-next-line no-await-in-loop -- in order
      await own().eraseSource({
        source: `test:${crypto.randomUUID()}`,
        reason: "deleted",
      });
    }
    await restore(own(), copy);
    // Each read of the ledger takes 4 s, as the store's clock sees it: a
    // step (10 s) starts three, so the first call is refused while the
    // ledger is still being read.
    const bucket = env.BRAIN_OBJECTS;
    let reads = 0;
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    Reflect.set(env, "BRAIN_OBJECTS", {
      head: async (key: string) => await bucket.head(key),
      list: async (options: R2ListOptions) => await bucket.list(options),
      put: async (key: string, value: string) => await bucket.put(key, value),
      delete: async (keys: string | string[]) => {
        await bucket.delete(keys);
      },
      get: async (key: string) => {
        if (key.includes("/erasures/")) {
          reads += 1;
          vi.setSystemTime(Date.now() + 4000);
        }
        return await bucket.get(key);
      },
    });
    try {
      const read = async () =>
        await own()
          .readVersion({ ...kept, reader: me() })
          .then((version) => version?.text)
          .catch(String);
      const first = await read();
      const afterFirst = reads;
      const second = await read();

      expect({
        first,
        stoppedPart: afterFirst < entries,
        second,
        // Each entry read once: what a step applied isn't read again.
        reads,
      }).toStrictEqual({
        first:
          "Error: The Brain is applying its erasure ledger after a restore, so it answers nothing yet: try again shortly",
        stoppedPart: true,
        second: "Answered once through",
        reads: entries,
      });
    } finally {
      Reflect.set(env, "BRAIN_OBJECTS", bucket);
      vi.useRealTimers();
      await kill(own());
    }
  });

  // ...and only a key an add named as a group: an erased key alone closes
  // nothing under it.
  it("leaves a key under a plainly erased key free", async () => {
    const plain = `upload:${crypto.randomUUID()}`;
    await own().addSource({
      source: plain,
      change: "1",
      text: "Kiwi itself",
      access: theirs(),
    });
    await own().eraseSource({ source: plain, reason: "deleted" });

    await own().addSource({
      source: `${plain}/x`,
      change: "1",
      text: "Kiwi under it",
      access: theirs(),
    });

    await expect(foundFor("Kiwi")).resolves.toStrictEqual([`${plain}/x`]);
  });

  // Threat 6: a group erased before anything was added to it is closed too.
  it("closes a group nothing was added to yet", async () => {
    const group = newGroup();

    await own().eraseSource({ source: group, reason: "deleted" });

    await expect(called(addIn(group, "1", "Late turn"))).rejects.toThrow(
      erasedSource
    );
  });

  // Threat 6: a turn's add under way as its chat is deleted. One rule, as
  // the shared store's (core's brain-erasure.test.ts): the erasure
  // never waits for it; the add, back from its file write, is refused as
  // erased, writing nothing (sources.ts `record`), and its file, noted
  // before it was written and held by no version, goes to the sweep.
  it("refuses an add that was writing its file as its group was erased, and sweeps its file", async () => {
    const group = newGroup();
    await addIn(group, "1", "Wombat earlier");
    const text = "Wombat in flight";
    const { reached, release } = await holdFiles(own());
    const adding = Promise.allSettled([called(addIn(group, "2", text))]);
    await reached;
    const store = own();

    const erasing = called(
      store.eraseSource({ source: group, reason: "deleted" })
    );
    // Calls on one stub reach the store in the order they were made: once
    // this read answers, the erasure is in the store, the add still
    // writing its file.
    await store.recall({ question: "Wombat", reader: me(), budget: whole });
    // Done at once, counting what was stored: it waits for no add.
    const erased = await erasing;
    release();
    const [added] = await adding;
    // Past the grace an add has to write its file, the alarm's sweep.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + fileGraceMs + 1 });
    try {
      await runDurableObjectAlarm(own());
    } finally {
      vi.useRealTimers();
    }

    expect({
      erased,
      added: added?.status === "rejected" ? String(added.reason) : "added",
      found: await foundFor("Wombat"),
      file: await keysUnder(
        `${await ownPrefix()}sources/${await sha256(text)}`
      ),
    }).toStrictEqual({
      erased: { sources: 1 },
      added: "Error: The Brain refused it: what this adds was erased",
      found: [],
      file: [],
    });
  });

  // Threat 5: a turn can't join another chat's group, or leave its own.
  it("refuses a source whose key is not under its group, or that names another group than its first", async () => {
    const group = newGroup();
    const kept = await addIn(group, "a/1", "First of its group");

    await expect(
      called(
        own().addSource({
          source: `${newGroup()}/1`,
          change: "1",
          group,
          text: "Under another key",
          access: theirs(),
        })
      )
    ).rejects.toThrow(/must start with its group's/u);
    await expect(
      called(
        own().addSource({
          source: kept.source,
          change: "2",
          group: `${group}/a`,
          text: "Moved to another group",
          access: theirs(),
        })
      )
    ).rejects.toThrow(/keeps the group it was first added in/u);
    await expect(
      called(
        own().addSource({
          source: kept.source,
          change: "2",
          text: "Out of its group",
          access: theirs(),
        })
      )
    ).rejects.toThrow(/keeps the group it was first added in/u);
  });

  // Threat 1: groups never reach the shared store.
  it("is refused by the shared store", async () => {
    const group = newGroup();

    await expect(
      called(
        shared().addSource({
          source: `${group}/1`,
          change: "1",
          group,
          text: "Shared turn",
          access: { kind: "audience", group: "team:a" },
        })
      )
    ).rejects.toThrow(/only a person's own store keeps groups/u);
  });

  // Threat 7: the ledger can't be written; the repeat is the same erasure.
  it("hides the group when its ledger entry can't be written, says so, and a repeat writes the one entry", async () => {
    const group = newGroup();
    await addIn(group, "1", "Numbat turn");
    const { heal } = await breakBucket(own(), ["put"]);

    await expect(
      called(own().eraseSource({ source: group, reason: "deleted" }))
    ).rejects.toThrow(/could not record the erasure/u);
    await heal();
    await expect(foundFor("Numbat")).resolves.toStrictEqual([]);

    await own().eraseSource({ source: group, reason: "deleted" });
    await own().eraseSource({ source: group, reason: "deleted" });

    await expect(groupEntries()).resolves.toHaveLength(1);
  });

  // GRA-1812, threat 1: an erasure cut off as it hides its group (a reset
  // past its CPU, a failure) has hidden and recorded nothing, so no turn
  // reads as erased that isn't, and none is half gone; its repeat is the
  // one erasure.
  it("hides no turn of a group whose erasure is cut off part-way, and its repeat hides them all with one entry", async () => {
    const group = newGroup();
    const turns = await Promise.all(
      ["1", "2", "3"].map(
        async (key) => await addIn(group, key, `Bandicoot turn ${key}`)
      )
    );
    // The second turn's hiding fails, once the first's is done.
    await inStore((sql) => {
      sql.exec(`CREATE TRIGGER cut_off BEFORE INSERT ON erasing_versions
        WHEN EXISTS (SELECT 1 FROM erasing_versions)
        BEGIN SELECT RAISE(ABORT, 'Cut off by the test'); END`);
    });

    await expect(
      called(own().eraseSource({ source: group, reason: "deleted" }))
    ).rejects.toThrow(/Cut off by the test/u);
    const afterCutOff = {
      found: await foundFor("Bandicoot"),
      states: await Promise.all(
        turns.map(async ({ source }) => await own().keyState(source))
      ),
      entries: await groupEntries(),
    };
    await inStore((sql) => {
      sql.exec("DROP TRIGGER cut_off");
    });
    await own().eraseSource({ source: group, reason: "deleted" });

    const foundAfter = await foundFor("Bandicoot");
    const entriesAfter = await groupEntries();
    const sources = turns.map(({ source }) => source);
    expect({
      afterCutOff: {
        ...afterCutOff,
        found: sources.filter((source) => afterCutOff.found.includes(source)),
      },
      afterRepeat: {
        found: sources.filter((source) => foundAfter.includes(source)),
        entries: entriesAfter.length,
      },
    }).toStrictEqual({
      afterCutOff: {
        found: sources,
        states: ["held", "held", "held"],
        entries: [],
      },
      afterRepeat: { found: [], entries: 1 },
    });
  });

  // Threat 10: an older copy of the store comes back.
  it("brings no turn of an erased group back after a restore of an older copy", async () => {
    const group = newGroup();
    await addIn(group, "1", "Platypus turn");
    await tick();
    const copy = await copyOf(own());
    await own().eraseSource({ source: group, reason: "deleted" });

    await restore(own(), copy);

    await expect(foundFor("Platypus")).resolves.toStrictEqual([]);
    await expect(called(addIn(group, "2", "Platypus again"))).rejects.toThrow(
      erasedSource
    );
  });

  // Threat 8: a long chat, deleted in bounded batches that go on where
  // they stopped, through a restart. A batch is `eraseChunksPerBatch`
  // chunks: turns of `chunksPerTurn` chunks each, so the call's own batch,
  // a tick's and a tick after a restart each take part of them.
  it("erases a group of many sources in one call, and deletes them a bounded batch a tick, going on after a restart", async () => {
    const group = newGroup();
    const chunksPerTurn = 10;
    const turns = (2 * eraseChunksPerBatch) / chunksPerTurn + 1;
    const atOnce = 50;
    for (let at = 0; at < turns; at += atOnce) {
      // oxlint-disable-next-line no-await-in-loop -- a few at a time
      await Promise.all(
        Array.from(
          { length: Math.min(atOnce, turns - at) },
          async (_, index) =>
            await addIn(
              group,
              String(at + index),
              turnOfChunks(at + index, chunksPerTurn)
            )
        )
      );
    }

    await own().eraseSource({ source: group, reason: "deleted" });

    await expect(foundFor("Echidna")).resolves.toStrictEqual([]);
    // Each step deletes a bounded part, and the next goes on from there.
    const held = [await versionsHeld()];
    await tick();
    held.push(await versionsHeld());
    await kill(own());
    await tick();
    held.push(await versionsHeld());
    const [afterCall = 0, afterTick = 0, afterRestart = 0] = held;
    expect({
      boundedCall: afterCall > 0 && afterCall < turns,
      boundedTick: afterTick > 0 && afterTick < afterCall,
      afterRestart,
    }).toStrictEqual({
      boundedCall: true,
      boundedTick: true,
      afterRestart: 0,
    });
    await expect(groupEntries()).resolves.toHaveLength(1);
  });
});

/** A memory resting on version `version` of `source`. */
const drawnFrom = ({
  source,
  version,
}: {
  source: string;
  version: number;
}): NewMemory["basis"] => ({
  kind: "source",
  source,
  version,
  quote: "Bilby",
});

/**
 * A memory of this test's person's about `name`, resting on `basis`, as
 * a host pins it when it is handed over (`ErasedMemory`).
 */
const memoryOn = async (
  name: string,
  basis: NewMemory["basis"]
): Promise<ErasedMemory> => {
  const {
    memories: [memory = ""],
    entities: { c: entity = "" },
  } = await own().addMemories({
    change: crypto.randomUUID(),
    access: theirs(),
    entities: [{ key: "c", kind: "customer", names: [name] }],
    memories: [
      {
        about: "c",
        type: "fact",
        statement: `${name} is a customer`,
        speaker: { kind: "internal", person },
        basis,
      },
    ],
  });
  const { memories } = await own().readMemories({ entity, reader: me() });
  const held = memories.find(({ id }) => id === memory);
  return {
    memory,
    source: held?.source?.source ?? null,
    writer: held?.writer ?? null,
    learnedAt: held?.learnedAt.getTime() ?? 0,
    speaker: held?.speaker ?? { kind: "system" },
    about: entity,
    object: null,
  };
};

describe("what an erasure took for good, asked of a person's own store", () => {
  beforeEach(() => {
    person = `person-${crypto.randomUUID()}`;
  });

  it("keeps the full memory context on a linked walk and invalidates retired pins", async () => {
    await add(own(), "Bilby customer", theirs());
    const { memory } = await memoryOn("Bilby", {
      kind: "writer",
      writer: person,
    });
    const request = {
      reader: me(),
      question: "Bilby",
      budget: whole,
      links: { prefix: "shared:", ranked: [], others: [] },
    };
    const full = await own().find(request);
    expect(full.words).toHaveLength(1);
    expect(full.memories.entities.length).toBeGreaterThan(0);
    const linked = await own().find({ ...request, linkedMemories: true });
    expect(linked).toStrictEqual({
      ...full,
      words: [],
      terms: [],
      stopWords: [],
      meaning: [],
      exact: [],
      capped: [],
    });
    const epoch = await own().accessEpoch(me());
    await own().retireMemory({
      memory,
      reader: me(),
      writer: person,
      change: crypto.randomUUID(),
    });
    await expect(own().accessEpoch(me())).resolves.not.toBe(epoch);
    await expect(
      own().readableMemories({ memories: [memory], reader: me() })
    ).resolves.toStrictEqual([]);
  });

  // GRA-1807: the host replaces what a chat showed of what an erasure
  // took, as the ledger says it, and never of what is only kept from
  // readers, nor of what a storage brought back from an older copy lacks.
  it("answers the keys erased, under an erased group too, and the memories resting on one, from the ledger alone, also once an older copy of the store comes back: never a kept key, a retired memory, or one it doesn't hold", async () => {
    const kept = await add(own(), "Bilby kept", theirs());
    const erased = await add(own(), "Bilby erased", theirs());
    const group = newGroup();
    const turn = await addIn(group, "1", "Bilby turn");
    const onKept = await memoryOn("Bilby Kept", drawnFrom(kept));
    const onErased = await memoryOn("Bilby Erased", drawnFrom(erased));
    const onTurn = await memoryOn("Bilby Turn", drawnFrom(turn));
    const retired = await memoryOn("Bilby Retired", {
      kind: "writer",
      writer: person,
    });
    await own().retireMemory({
      memory: retired.memory,
      reader: me(),
      writer: person,
      change: crypto.randomUUID(),
    });
    // A backup from before the erasures, and a memory it doesn't hold.
    const copy = await copyOf(own());
    const later = await memoryOn("Bilby Later", {
      kind: "writer",
      writer: person,
    });
    await own().eraseSource({ source: erased.source, reason: "deleted" });
    await own().eraseSource({ source: group, reason: "deleted" });
    // What erasures hid, deleted.
    await tick();
    await tick();
    const never: ErasedMemory = {
      memory: crypto.randomUUID(),
      source: null,
      writer: null,
      learnedAt: 0,
      speaker: { kind: "system" },
      about: crypto.randomUUID(),
      object: null,
    };
    const asked = {
      sources: [kept.source, erased.source, `${group}/1`, `${group}/2`],
      memories: [onKept, onErased, onTurn, retired, later, never, onErased],
    };
    const now = await own().erasedOf(asked);
    await restore(own(), copy);

    const expected = {
      sources: [erased.source, `${group}/1`, `${group}/2`],
      memories: [onErased, onTurn].map(({ memory, about, object }) => ({
        memory,
        about,
        object,
      })),
    };
    expect({ now, restored: await own().erasedOf(asked) }).toStrictEqual({
      now: expected,
      restored: expected,
    });
  });

  it("answers everything asked once it was erased whole, also once an older copy of the store comes back", async () => {
    const { source } = await add(own(), "Numbat", theirs());
    const memory = await memoryOn("Numbat", { kind: "writer", writer: person });
    const copy = await copyOf(own());
    await eraseWhole();
    const erased = await own().erasedOf({
      sources: [source],
      memories: [memory],
    });
    await restore(own(), copy);

    const all = {
      sources: [source],
      memories: [
        { memory: memory.memory, about: memory.about, object: memory.object },
      ],
    };
    expect({
      erased,
      restored: await own().erasedOf({ sources: [source], memories: [memory] }),
    }).toStrictEqual({ erased: all, restored: all });
  });
});
