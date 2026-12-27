import { defineSchema, defineTable, v } from "@grasp-os/runtime/app";
import { manifestText, schemaManifest } from "@grasp-os/runtime/host";
import { querySubscriptionLimits } from "@grasp-os/shared/pages";
import { evictDurableObject } from "cloudflare:test";
import { describe, expect, it, vi } from "vite-plus/test";

import { storeMaxWatches } from "../src/data-stores/watches.ts";
import {
  commit,
  newStore,
  noteFields,
  objectOf,
  storeOfNotes,
  v1,
  withCategory,
} from "./notes-stores.ts";
import { applied, namedIds, newRecordId } from "./store-schemas.ts";
import { watchStore } from "./store-watch-sockets.ts";

/** The notes of v1, each read only by its owner now. */
const ownersOnly = manifestText(
  schemaManifest(
    defineSchema({
      notes: defineTable(noteFields).access({ read: "owner", write: "owner" }),
    })
  )
);

/** The notes of v1 under another name. */
const memos = manifestText(
  schemaManifest(
    defineSchema({
      memos: defineTable(noteFields).access({
        read: "appMembers",
        write: "appMembers",
      }),
    })
  )
);

/** The notes of v1 under another name, and a new notes table. */
const memosAndNotes = manifestText(
  schemaManifest(
    defineSchema({
      memos: defineTable(noteFields).access({
        read: "appMembers",
        write: "appMembers",
      }),
      notes: defineTable(noteFields).access({
        read: "appMembers",
        write: "appMembers",
      }),
    })
  )
);

/** The ID of v1's notes table, which every store of these tests holds it by. */
const notesIdOf = (): string => namedIds(v1).notes?.id ?? "";

/** The notes of v1, and eleven more tables: more than a socket has tags for. */
const manyTables = manifestText(
  schemaManifest(
    defineSchema({
      notes: defineTable(noteFields).access({
        read: "appMembers",
        write: "appMembers",
      }),
      ...Object.fromEntries(
        Array.from({ length: 11 }, (_, index) => [
          `extra${index}`,
          defineTable({ label: v.string().max(20) }).access({
            read: "appMembers",
            write: "appMembers",
          }),
        ])
      ),
    })
  )
);

// The live queries a business store's object tells of its writes
// (data-stores/watches.ts), each a socket as core's Worker opens one: told of
// every write that moves a table its query read, a schema change's as much
// as a commit's, through hibernation; and its bounds, which pages gone
// without a word must not fill for everyone.

/** The store's current generation of each of `tables`. */
const generationsOf = async (
  store: Awaited<ReturnType<typeof newStore>>,
  tables: string[]
): Promise<Record<string, number>> =>
  await objectOf(store).generations(store.id, tables);

/** Inserts one note into `store` under `schemaHash`. */
const addNote = async (
  store: Awaited<ReturnType<typeof newStore>>,
  schemaHash: string
): Promise<void> => {
  await commit(store, schemaHash, [
    {
      op: "insert",
      table: "notes",
      id: newRecordId(),
      fields: { title: "Another" },
    },
  ]);
};

describe("a store's live queries", { timeout: 120_000 }, () => {
  it("tells a watch of a schema change that rewrote records, not only of commits", async () => {
    const { store } = await storeOfNotes(3);
    const watch = await watchStore(
      objectOf(store),
      store.id,
      "ada",
      await generationsOf(store, ["notes"])
    );

    await store.applySchema(applied(withCategory));

    await vi.waitFor(() => {
      expect(watch.told).toStrictEqual([["notes"]]);
    });
  });

  it("tells a watch of a schema change that only changes who may read", async () => {
    const { store } = await storeOfNotes(2);
    const watch = await watchStore(
      objectOf(store),
      store.id,
      "ada",
      await generationsOf(store, ["notes"])
    );

    await store.applySchema(applied(ownersOnly));

    await vi.waitFor(() => {
      expect(watch.told).toStrictEqual([["notes"]]);
    });
  });

  it("tells a watch of a reset of the store's data, its table past every generation it read", async () => {
    const { store } = await storeOfNotes(5);
    const read = await generationsOf(store, ["notes"]);
    const watch = await watchStore(objectOf(store), store.id, "ada", read);

    await objectOf(store).resetData(store.id, {
      actor: { type: "person", userId: "ada" },
      app: "notes",
      apply: applied(v1),
    });

    await vi.waitFor(() => {
      expect(watch.told).toStrictEqual([["notes"]]);
    });
    await expect(generationsOf(store, ["notes"])).resolves.not.toStrictEqual(
      read
    );
  });

  it("tells a watch at once of a write that landed between its query's read and its socket", async () => {
    const { store } = await storeOfNotes(1);
    const { notes = 0 } = await generationsOf(store, ["notes"]);

    const watch = await watchStore(objectOf(store), store.id, "ada", {
      notes: notes - 1,
    });

    await vi.waitFor(() => {
      expect(watch.told).toStrictEqual([["notes"]]);
    });
  });

  it("tells a write only to the watches whose query read the table it moved, each write once", async () => {
    const store = await newStore();
    const { schemaHash } = await store.applySchema(applied(manyTables));
    const now = await generationsOf(store, ["notes", "extra0"]);
    const ofNotes = await watchStore(objectOf(store), store.id, "ada", {
      notes: now.notes ?? 0,
    });
    const ofExtra = await watchStore(objectOf(store), store.id, "ada", {
      extra0: now.extra0 ?? 0,
    });
    const addExtra = async (): Promise<void> => {
      await commit(store, schemaHash, [
        {
          op: "insert",
          table: "extra0",
          id: newRecordId(),
          fields: { label: "Other" },
        },
      ]);
    };

    await addNote(store, schemaHash);
    await addExtra();
    await addNote(store, schemaHash);
    // One more write to each table, told last on its socket: a telling
    // sent twice, or to the wrong socket, would have arrived before it.
    await addNote(store, schemaHash);
    await addExtra();
    await vi.waitFor(() => {
      expect([ofNotes.told.length, ofExtra.told.length]).toStrictEqual([3, 2]);
    });

    expect({ notes: ofNotes.told, extra: ofExtra.told }).toStrictEqual({
      notes: [["notes"], ["notes"], ["notes"]],
      extra: [["extra0"], ["extra0"]],
    });
  });

  it("tells a query that read more tables than its socket has tags for of a write to any of them", async () => {
    const store = await newStore();
    const { schemaHash } = await store.applySchema(applied(manyTables));
    const tables = [
      "notes",
      ...Array.from({ length: 11 }, (_, i) => `extra${i}`),
    ];
    const watch = await watchStore(
      objectOf(store),
      store.id,
      "ada",
      await generationsOf(store, tables)
    );

    await commit(store, schemaHash, [
      {
        op: "insert",
        table: "extra10",
        id: newRecordId(),
        fields: { label: "Last" },
      },
    ]);

    await vi.waitFor(() => {
      expect(watch.told).toStrictEqual([["extra10"]]);
    });
  });

  it("tells a watch of a write made while its object slept, its socket kept", async () => {
    const { store, schemaHash } = await storeOfNotes(1);
    const watch = await watchStore(
      objectOf(store),
      store.id,
      "ada",
      await generationsOf(store, ["notes"])
    );

    // Hibernated: its memory gone, the socket kept.
    await evictDurableObject(objectOf(store));
    await addNote(store, schemaHash);

    await vi.waitFor(() => {
      expect(watch.told).toStrictEqual([["notes"]]);
    });
  });

  it("tells a reopened watch of a table it read that was renamed while its socket was down", async () => {
    const { store } = await storeOfNotes(1);
    const read = await generationsOf(store, ["notes"]);
    const before = await watchStore(objectOf(store), store.id, "ada", read);
    before.close();
    await vi.waitFor(() => {
      expect(before.closed).toHaveLength(1);
    });

    // The same table, by its ID, under another name.
    await store.applySchema(
      applied(memos, {
        ids: { memos: { id: notesIdOf(), fields: { title: "title" } } },
      })
    );
    const reopened = await watchStore(objectOf(store), store.id, "ada", read);

    await vi.waitFor(() => {
      expect(reopened.told).toStrictEqual([["notes"]]);
    });
  });

  it("tells an open watch of a table renamed under it, by the name its query read", async () => {
    const { store } = await storeOfNotes(1);
    const watch = await watchStore(
      objectOf(store),
      store.id,
      "ada",
      await generationsOf(store, ["notes"])
    );

    await store.applySchema(
      applied(memos, {
        ids: { memos: { id: notesIdOf(), fields: { title: "title" } } },
      })
    );

    await vi.waitFor(() => {
      expect(watch.told).toStrictEqual([["notes"]]);
    });
  });

  it("tells a reopened watch of a new table under the name the table it read had", async () => {
    const { store } = await storeOfNotes(3);
    const read = await generationsOf(store, ["notes"]);
    const before = await watchStore(objectOf(store), store.id, "ada", read);
    before.close();
    await vi.waitFor(() => {
      expect(before.closed).toHaveLength(1);
    });

    // The notes table renamed away, then a new one under its name.
    await store.applySchema(
      applied(memos, {
        ids: { memos: { id: notesIdOf(), fields: { title: "title" } } },
      })
    );
    await store.applySchema(
      applied(memosAndNotes, {
        ids: {
          memos: { id: notesIdOf(), fields: { title: "title" } },
          notes: { id: crypto.randomUUID(), fields: { title: "title" } },
        },
      })
    );
    const reopened = await watchStore(objectOf(store), store.id, "ada", read);

    await vi.waitFor(() => {
      expect(reopened.told).toStrictEqual([["notes"]]);
    });
  });

  it("refuses a person's watch past their bound, letting go of none of theirs, which keep being told", async () => {
    const store = await newStore();
    const { schemaHash } = await store.applySchema(applied(v1));
    const read = await generationsOf(store, ["notes"]);
    const other = await watchStore(objectOf(store), store.id, "grace", read);
    const theirs = await Promise.all(
      Array.from(
        { length: querySubscriptionLimits.perPerson },
        async () => await watchStore(objectOf(store), store.id, "ada", read)
      )
    );

    const refused = await watchStore(objectOf(store), store.id, "ada", read);
    await addNote(store, schemaHash);

    // Every watch was told of the write: had one been let go of, it would
    // have closed before it was told.
    const all = [other, ...theirs];
    await vi.waitFor(() => {
      expect(all.every(({ told }) => told.length === 1)).toBeTruthy();
    });
    expect({
      refused: refused.status,
      closed: all.filter(({ closed }) => closed.length > 0).length,
    }).toStrictEqual({ refused: 429, closed: 0 });
  });

  it("refuses a watch past the store's bound, letting go of nothing for it", async () => {
    const store = await newStore();
    const { schemaHash } = await store.applySchema(applied(v1));
    const read = await generationsOf(store, ["notes"]);
    const people = Math.ceil(
      storeMaxWatches / querySubscriptionLimits.perPerson
    );
    const held: Awaited<ReturnType<typeof watchStore>>[] = [];
    for (let person = 0; person < people; person += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one person's at a time
      const theirs = await Promise.all(
        Array.from(
          { length: querySubscriptionLimits.perPerson },
          async () =>
            await watchStore(objectOf(store), store.id, `p${person}`, read)
        )
      );
      held.push(...theirs);
    }

    const newcomer = await watchStore(objectOf(store), store.id, "grace", read);
    await addNote(store, schemaHash);

    await vi.waitFor(
      () => {
        expect(held.every(({ told }) => told.length === 1)).toBeTruthy();
      },
      { timeout: 30_000 }
    );
    expect({
      newcomer: newcomer.status,
      closed: held.filter(({ closed }) => closed.length > 0).length,
    }).toStrictEqual({ newcomer: 429, closed: 0 });
  });
});
