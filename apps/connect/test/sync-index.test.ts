import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import {
  deletionsPerPage,
  recordHash,
  syncIndex,
} from "../src/sync/sync-index.ts";
import type {
  CommitOutcome,
  DeletionPage,
  IndexedRecord,
  IndexPage,
  IndexSource,
  ReadPosition,
  StageOutcome,
  SyncIndex,
} from "../src/sync/sync-index.ts";

// Each sync source's index (src/sync/sync-index.ts), through its own interface:
// a page changes nothing until it is committed, a page read before the
// index last moved changes nothing at all, a listing finishes only on its
// last committed page, and a commit or an erase is all or nothing,
// however the object dies.

/** A fresh stub of a source's index for each call, and the event source that reads it. */
type Index = (() => DurableObjectStub<SyncIndex>) & { source: string };
type Staged = Extract<StageOutcome, { outcome: "staged" }>;

const brainDrive = { record: "brainItem", confirmEmpty: true } as const;

let sources = 0;

/** The index of `place` read by event source `source`. */
const indexAt = (place: IndexSource, source: string): Index =>
  Object.assign(() => syncIndex(env, place), { source });

/** The index `index` is of, read by another event source: its place picked again. */
const pickedAgain = (index: Index): Index =>
  Object.assign(() => index(), { source: crypto.randomUUID() });

/** A source of its own for each test, and a fresh stub of it for each call. */
const freshSource = (): Index => {
  sources += 1;
  return indexAt(
    { connectionId: `connection-${sources}`, feed: "files", place: "own" },
    // A random ID, as connect's: labelled in a source's contents as any.
    crypto.randomUUID()
  );
};

const record = async (id: string, version = 1): Promise<IndexedRecord> => ({
  id,
  hash: await recordHash({ id, version }),
});

/** Record `id` as part of record `of` (a message's attachment). */
const part = async (
  id: string,
  of: string,
  version = 1
): Promise<IndexedRecord> => ({ ...(await record(id, version)), partOf: of });

const records = async (
  ids: readonly string[],
  version = 1
): Promise<IndexedRecord[]> =>
  await Promise.all(ids.map(async (id) => await record(id, version)));

/**
 * A listing's page read now, from where the listing is (from its start
 * for a `restart`); with a `checkpoint`, more follow.
 */
const listing = async (
  index: Index,
  pageRecords: IndexedRecord[],
  {
    checkpoint = null,
    restart = false,
    last = checkpoint === null,
  }: { checkpoint?: string | null; restart?: boolean; last?: boolean } = {}
): Promise<IndexPage> => {
  const at = await index().checkpoint("listing");
  return {
    source: index.source,
    stream: "listing",
    from: restart ? null : at.checkpoint,
    after: at.after,
    records: pageRecords,
    deleted: [],
    checkpoint,
    hasMore: !last,
    leaseEnds: 0,
    readAt: 0,
    whole: true,
  };
};

/** A page of changes read now, from where the changes are, leading to `checkpoint`. */
const changes = async (
  index: Index,
  pageRecords: IndexedRecord[],
  { deleted = [], checkpoint }: { deleted?: string[]; checkpoint: string }
): Promise<IndexPage> => {
  const at = await index().checkpoint("changes");
  return {
    source: index.source,
    stream: "changes",
    from: at.checkpoint,
    after: at.after,
    records: pageRecords,
    deleted,
    checkpoint,
    hasMore: false,
    leaseEnds: 0,
    readAt: 0,
    whole: true,
  };
};

/**
 * A relist's page read now, from where the relist is (from its start
 * when none is under way); with a `checkpoint`, more follow. Not `whole`
 * when it left out a record it couldn't name.
 */
const relist = async (
  index: Index,
  pageRecords: IndexedRecord[],
  {
    checkpoint = null,
    whole = true,
  }: { checkpoint?: string | null; whole?: boolean } = {}
): Promise<IndexPage> => {
  const at = await index().checkpoint("relist");
  return {
    source: index.source,
    stream: "relist",
    from: at.checkpoint,
    after: at.after,
    records: pageRecords,
    deleted: [],
    checkpoint,
    hasMore: checkpoint !== null,
    leaseEnds: 0,
    readAt: 0,
    whole,
  };
};

/** Where a relist's next read of `index` begins. */
const relistAt = async (index: Index): Promise<ReadPosition> => {
  const at = await index().checkpoint("relist");
  return {
    source: index.source,
    stream: "relist",
    from: at.checkpoint,
    after: at.after,
  };
};

/** How a relist's page discarded counts as its failure (`discard`). */
const relistLimit = { limit: 10, retryAt: 0 };

/** Stages `page`, which fits where the index is. */
const stage = async (index: Index, page: IndexPage): Promise<Staged> => {
  const result = await index().stage(page);
  if (result.outcome !== "staged") {
    throw new Error(`The page was refused: ${result.outcome}`);
  }
  return result;
};

/**
 * Stages `page` and commits it, as the caller does once core took it: a
 * listing's last page finishes the listing.
 */
const apply = async (
  index: Index,
  page: IndexPage
): Promise<{ changed: string[]; deleted: string[] }> => {
  const { pageId, changed, deleted } = await stage(index, page);
  await expect(index().commit(pageId)).resolves.toBe(
    page.stream === "listing" && !page.hasMore ? "finished" : "committed"
  );
  return { changed, deleted };
};

/** Lists `pages` in full, each read and committed in turn. */
const listAll = async (
  index: Index,
  pages: readonly IndexedRecord[][]
): Promise<void> => {
  for (const [n, pageRecords] of pages.entries()) {
    const checkpoint = n === pages.length - 1 ? null : `p${n + 2}`;
    // oxlint-disable-next-line no-await-in-loop -- a sync's pages commit in order
    await apply(index, await listing(index, pageRecords, { checkpoint }));
  }
};

/** Commits each of `pageIds` in turn: what each commit answered. */
const commitEach = async (
  index: Index,
  pageIds: readonly string[]
): Promise<CommitOutcome[]> => {
  const outcomes: CommitOutcome[] = [];
  for (const pageId of pageIds) {
    // oxlint-disable-next-line no-await-in-loop -- each commit sees the one before
    outcomes.push(await index().commit(pageId));
  }
  return outcomes;
};

/** The next page of deletions the index stages for a read, if any. */
const deletionsPage = async (
  index: Index,
  leaseEnds = 0
): Promise<DeletionPage | null> => {
  const page = await index().nextDeletions(index.source, leaseEnds);
  if (page === "stale" || page === "erased") {
    throw new Error(`The deletions were refused: ${page}`);
  }
  return page;
};

/** Every deletion the index hands out, a page at a time, each committed. */
const drainDeletions = async (
  index: Index,
  drained: readonly string[] = []
): Promise<string[]> => {
  const page = await deletionsPage(index);
  if (page === null) {
    return [...drained];
  }
  await expect(index().commit(page.pageId)).resolves.toBe("committed");
  return await drainDeletions(index, [...drained, ...page.deleted]);
};

const tables = [
  "records",
  "tombstones",
  "checkpoints",
  "state",
  "staged",
  "staged_records",
  "listing_checkpoints",
  "relist_gone",
  "erased_sources",
];

const uuidPattern =
  /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/u;

/** Each table's rows as [column, value] pairs; a table the object lacks, null. */
type Raw = ([string, unknown][][] | null)[];

/** Everything the object stores, read straight from its SQLite. */
const rawContents = async (stub: DurableObjectStub<SyncIndex>): Promise<Raw> =>
  await runInDurableObject(stub, (_instance, state) => {
    const present = new Set(
      state.storage.sql
        .exec<{ name: string }>(
          "SELECT name FROM sqlite_master WHERE type = 'table'"
        )
        .toArray()
        .map(({ name }) => name)
    );
    return tables.map((table) =>
      present.has(table)
        ? state.storage.sql
            .exec(`SELECT * FROM ${table} ORDER BY 1`)
            .toArray()
            .map((row) => Object.entries(row))
        : null
    );
  });

/** The random IDs in `raw`, in the order they first appear. */
const randomIdsIn = (raw: Raw): string[] => [
  ...new Set(
    raw
      .flat()
      .flatMap((row) => row ?? [])
      .map(([, value]) => value)
      .filter(
        (value): value is string =>
          typeof value === "string" && uuidPattern.test(value)
      )
  ),
];

/**
 * `raw` with each random ID written as its place among `known`, the IDs
 * a source held before an act, and one it didn't as `<new id>`: so two
 * sources' contents compare, and an ID an act wrote shows.
 */
const labelled = (raw: Raw, known: readonly string[]): string =>
  JSON.stringify(raw, (_key, value: unknown) => {
    if (typeof value !== "string" || !uuidPattern.test(value)) {
      return value;
    }
    return known.includes(value) ? `<id ${known.indexOf(value)}>` : "<new id>";
  });

/** A source's contents, labelled against `known` (`labelled`). */
const contents = async (
  stub: DurableObjectStub<SyncIndex>,
  known: readonly string[]
): Promise<string> => labelled(await rawContents(stub), known);

/**
 * Every table of the object that holds a row, by name: SQLite's own and
 * Cloudflare's aside, so a table added later is counted too.
 */
const tablesWithRows = async (
  stub: DurableObjectStub<SyncIndex>
): Promise<string[]> =>
  await runInDurableObject(stub, (_instance, state) =>
    state.storage.sql
      .exec<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*' ORDER BY name"
      )
      .toArray()
      .map(({ name }) => name)
      .filter(
        (name) =>
          state.storage.sql.exec(`SELECT 1 FROM "${name}" LIMIT 1`).toArray()
            .length > 0
      )
  );

/**
 * A source from `prepare` as it was before `act` and as it is after it,
 * labelled against what it held before (`labelled`).
 */
const undisturbed = async <Prepared extends { index: Index }>(
  prepare: () => Promise<Prepared>,
  act: (prepared: Prepared) => Promise<unknown>
): Promise<{ before: string; after: string }> => {
  const prepared = await prepare();
  const known = randomIdsIn(await rawContents(prepared.index()));
  const before = await contents(prepared.index(), known);
  await act(prepared);
  return { before, after: await contents(prepared.index(), known) };
};

/** Where a read of `stub`'s listing by event source `source` beginning now stands. */
const here = async (
  stub: { checkpoint: SyncIndex["checkpoint"] },
  source: string
): Promise<ReadPosition> => {
  const at = await stub.checkpoint("listing");
  return { source, stream: "listing", from: at.checkpoint, after: at.after };
};

/** Abandons the listing under way, as the caller does past its retries. */
const abandon = async ({ index }: { index: Index }): Promise<void> => {
  await expect(
    index().abandonListing(await here(index(), index.source))
  ).resolves.toBe("abandoned");
};

/** Restarts the object, as a deploy or a crash does: what is in flight fails. */
const restart = async (stub: DurableObjectStub<SyncIndex>): Promise<void> => {
  await runInDurableObject(stub, (_instance, state) => {
    state.abort("Restarted by the test");
  }).catch(() => {
    // Aborting fails the call that aborted: that is the restart.
  });
};

/**
 * Runs `act` in the object itself, killing the object as its `at`-th SQL
 * statement starts. Whether it died, or `act` ran fewer statements than
 * that and answered.
 */
const dyingAt = async (
  stub: DurableObjectStub<SyncIndex>,
  at: number,
  act: (instance: SyncIndex) => Promise<unknown>
): Promise<"died" | "answered"> => {
  let died = false;
  await runInDurableObject(stub, async (instance, state) => {
    const { sql } = state.storage;
    const exec = sql.exec.bind(sql);
    let statements = 0;
    sql.exec = (query: string, ...bindings: SqlStorageValue[]) => {
      statements += 1;
      if (statements === at) {
        died = true;
        state.abort("Killed mid-way by the test");
      }
      return exec(query, ...bindings);
    };
    await act(instance);
  }).catch(() => {
    // Aborting fails the call that aborted: that is the kill.
  });
  return died ? "died" : "answered";
};

/** A source whose staged page finishes a listing: every statement of a commit runs. */
const finishingSource = async (): Promise<{
  index: Index;
  pageId: string;
}> => {
  const index = freshSource();
  await apply(index, await listing(index, await records(["a", "b", "c"])));
  await apply(
    index,
    await listing(index, await records(["a"]), { checkpoint: "p2" })
  );
  const { pageId } = await stage(
    index,
    await listing(index, [await record("b", 2), await record("d")])
  );
  return { index, pageId };
};

/**
 * A source listed, whose relist's last page is staged: a record changed
 * and one deleted by changes read since the relist began, one it doesn't
 * see, to finish.
 */
const relistingSource = async (): Promise<{
  index: Index;
  pageId: string;
}> => {
  const index = freshSource();
  await apply(index, await listing(index, await records(["a", "b", "c", "d"])));
  await apply(index, await changes(index, [], { checkpoint: "c1" }));
  await apply(
    index,
    await relist(index, await records(["a"]), { checkpoint: "r2" })
  );
  await apply(
    index,
    await changes(index, [await record("b", 2)], {
      deleted: ["d"],
      checkpoint: "c2",
    })
  );
  const { pageId } = await stage(
    index,
    await relist(index, await records(["b", "d"]))
  );
  return { index, pageId };
};

/** A source whose second listing is under way, to abandon. */
const listingSource = async (): Promise<{ index: Index }> => {
  const index = freshSource();
  await apply(index, await listing(index, await records(["a", "b"])));
  await apply(
    index,
    await listing(index, await records(["a"]), { checkpoint: "p2" })
  );
  return { index };
};

/** A source with records, tombstones, checkpoints and a staged page, to erase. */
const fullSource = async (): Promise<Index> => {
  const index = freshSource();
  await apply(index, await listing(index, await records(["a", "b", "c"])));
  await apply(index, await listing(index, await records(["a"])));
  await apply(
    index,
    await changes(index, await records(["d"]), { checkpoint: "d1" })
  );
  await stage(
    index,
    await listing(index, await records(["a"]), { checkpoint: "p2" })
  );
  return index;
};

/** Which of a source's contents `now` is: as before an act, as after it, or neither. */
const stateOf = (
  now: string,
  { before, after }: { before: string; after: string }
): "before" | "after" | "between" => {
  if (now === before) {
    return "before";
  }
  return now === after ? "after" : "between";
};

interface KilledRun {
  startedAs: string;
  ended: "died" | "answered";
  wokeAs: string;
}

/**
 * Kills `act` on a fresh source from `prepare` at its `at`-th statement,
 * or, when it has fewer, restarts the object once it answered; then wakes
 * it. Then the next statement, until `act` answers.
 */
const killedFrom = async <Prepared extends { index: Index }>(
  at: number,
  prepare: () => Promise<Prepared>,
  act: (instance: SyncIndex, prepared: Prepared) => Promise<unknown>,
  reference: { before: string; after: string },
  runs: readonly KilledRun[] = []
): Promise<KilledRun[]> => {
  const prepared = await prepare();
  const { index } = prepared;
  const known = randomIdsIn(await rawContents(index()));
  const startedAs = stateOf(await contents(index(), known), reference);
  const ended = await dyingAt(index(), at, async (instance) => {
    await act(instance, prepared);
  });
  if (ended === "answered") {
    await restart(index());
  }
  const wokeAs = stateOf(await contents(index(), known), reference);
  const all = [...runs, { startedAs, ended, wokeAs }];
  return ended === "answered"
    ? all
    : await killedFrom(at + 1, prepare, act, reference, all);
};

/** The scale test's record ids, in order. */
const scaleId = (n: number): string => `record-${String(n).padStart(6, "0")}`;

const prepareFullSource = async (): Promise<{ index: Index }> => ({
  index: await fullSource(),
});

describe("a sync source's index", () => {
  it("changes nothing until a page is committed, and a new stage replaces the one before", async () => {
    const index = freshSource();
    const page = await listing(index, await records(["a", "b"]), {
      checkpoint: "p2",
    });
    const first = await stage(index, page);
    const second = await stage(index, page);
    expect([first, second]).toStrictEqual([
      { ...first, changed: ["a", "b"], deleted: [] },
      { ...second, changed: ["a", "b"], deleted: [] },
    ]);
    expect(second.pageId).not.toBe(first.pageId);
    await expect(
      Promise.all([
        index().checkpoint("listing"),
        index().nextDeletions(index.source, 0),
      ])
    ).resolves.toStrictEqual([{ checkpoint: null, after: null }, null]);
    // Only the page staged last commits.
    await expect(
      commitEach(index, [first.pageId, second.pageId])
    ).resolves.toStrictEqual(["stale", "committed"]);
  });

  it("keeps the page a newer read staged in place of one an older read stages after it", async () => {
    const index = freshSource();
    const page = await listing(index, await records(["a", "b"]), {
      checkpoint: "p2",
    });
    const newer = await stage(index, { ...page, leaseEnds: 2 });
    await expect(
      index().stage({ ...page, leaseEnds: 1 })
    ).resolves.toStrictEqual({ outcome: "stale" });
    const later = await stage(index, { ...page, leaseEnds: 3 });
    await expect(
      commitEach(index, [newer.pageId, later.pageId])
    ).resolves.toStrictEqual(["stale", "committed"]);
  });

  it("reports a new or changed record, never an unchanged one", async () => {
    const index = freshSource();
    await apply(index, await listing(index, await records(["a", "b"])));
    const pageRecords = [
      await record("a"),
      await record("b", 2),
      await record("c"),
    ];
    await expect(
      apply(index, await changes(index, pageRecords, { checkpoint: "d1" }))
    ).resolves.toStrictEqual({ changed: ["b", "c"], deleted: [] });
    await expect(index().checkpoint("changes")).resolves.toMatchObject({
      checkpoint: "d1",
    });
    // As committed, nothing of it is news again.
    await expect(
      index().stage(await changes(index, pageRecords, { checkpoint: "d2" }))
    ).resolves.toMatchObject({ changed: [], deleted: [] });
  });

  it("reports a workflow deletion only for a record core has", async () => {
    const index = freshSource();
    await apply(index, {
      ...(await listing(index, await records(["a", "b"]))),
      kept: ["never-seen"],
    });
    // An id both changed and deleted on one page is deleted.
    await expect(
      apply(
        index,
        await changes(index, [await record("b", 2)], {
          deleted: ["a", "b", "never-seen"],
          checkpoint: "d1",
        })
      )
    ).resolves.toStrictEqual({ changed: [], deleted: ["a", "b"] });
    await expect(
      apply(
        index,
        await changes(index, await records(["a"]), { checkpoint: "d2" })
      )
    ).resolves.toStrictEqual({ changed: ["a"], deleted: [] });
  });

  it("takes the records part of one a page of changes deletes with it, reporting only that one, and reports them again when they come back", async () => {
    const index = freshSource();
    const parts = [await part("m1/1", "m1"), await part("m1/2", "m1")];
    await apply(
      index,
      await listing(index, [await record("m1"), ...parts, await record("m2")])
    );
    const gone = await apply(
      index,
      await changes(index, [], { deleted: ["m1"], checkpoint: "c1" })
    );
    const back = await apply(
      index,
      await changes(index, [await record("m1"), ...parts], {
        checkpoint: "c2",
      })
    );
    expect({ gone, back }).toStrictEqual({
      gone: { changed: [], deleted: ["m1"] },
      back: { changed: ["m1", "m1/1", "m1/2"], deleted: [] },
    });
  });

  it("takes the records part of one a finished listing didn't see with it, handing out only that one's deletion", async () => {
    const index = freshSource();
    const parts = [await part("m1/1", "m1")];
    await apply(
      index,
      await listing(index, [await record("m1"), ...parts, await record("m2")])
    );
    await apply(index, await listing(index, [await record("m2")]));
    const deleted = await drainDeletions(index);
    const back = await apply(
      index,
      await listing(index, [await record("m1"), ...parts, await record("m2")])
    );
    expect({ deleted, back }).toStrictEqual({
      deleted: ["m1"],
      back: { changed: ["m1", "m1/1"], deleted: [] },
    });
  });

  it("learns what a record is part of when a listing sees it unchanged", async () => {
    const index = freshSource();
    // Written before the index kept what a record is part of.
    await apply(
      index,
      await listing(index, [await record("m1"), await record("m1/1")])
    );
    const seen = await apply(
      index,
      await listing(index, [await record("m1"), await part("m1/1", "m1")])
    );
    await apply(
      index,
      await changes(index, [], { deleted: ["m1"], checkpoint: "c1" })
    );
    const back = await apply(
      index,
      await changes(index, [await record("m1"), await part("m1/1", "m1")], {
        checkpoint: "c2",
      })
    );
    expect({ seen, back }).toStrictEqual({
      seen: { changed: [], deleted: [] },
      back: { changed: ["m1", "m1/1"], deleted: [] },
    });
  });

  it("tells core of the deletion of a record it holds only parts of, which go with it", async () => {
    const index = freshSource();
    // Its message never listed: core holds the attachment alone.
    await apply(
      index,
      await listing(index, [await part("m1/1", "m1"), await record("m2")])
    );
    const gone = await apply(
      index,
      await changes(index, [], { deleted: ["m1"], checkpoint: "c1" })
    );
    const back = await apply(
      index,
      await changes(index, [await part("m1/1", "m1")], { checkpoint: "c2" })
    );
    expect({ gone, back }).toStrictEqual({
      gone: { changed: [], deleted: ["m1"] },
      back: { changed: ["m1/1"], deleted: [] },
    });
  });

  it("leaves out of a page the records part of one it deletes", async () => {
    const index = freshSource();
    await apply(index, await listing(index, [await record("m1")]));
    const page = await apply(
      index,
      await changes(index, [await part("m1/1", "m1"), await record("m2")], {
        deleted: ["m1"],
        checkpoint: "c1",
      })
    );
    const back = await apply(
      index,
      await changes(index, [await record("m1"), await part("m1/1", "m1")], {
        checkpoint: "c2",
      })
    );
    expect({ page, back }).toStrictEqual({
      page: { changed: ["m2"], deleted: ["m1"] },
      back: { changed: ["m1", "m1/1"], deleted: [] },
    });
  });

  it("refuses a record that is part of itself and ordinary listings or relists that delete", async () => {
    const index = freshSource();
    await apply(index, await listing(index, [await record("m1")]));
    await apply(index, await changes(index, [], { checkpoint: "c1" }));
    const refused = [
      await listing(index, [await part("m1", "m1")]),
      { ...(await listing(index, [])), deleted: ["m1"] },
      { ...(await relist(index, [])), deleted: ["m1"] },
    ];
    // Called inside the object, as for a record without a hash.
    await runInDurableObject(index(), async (instance) => {
      for (const page of refused) {
        // oxlint-disable-next-line no-await-in-loop -- one refusal at a time
        await expect(instance.stage(page)).rejects.toThrow(
          "Not a page of records"
        );
      }
    });
  });

  it("takes a record's parts with it, one level: a part's own parts, and parts of each other, a finished listing didn't see go each as itself", async () => {
    const index = freshSource();
    await apply(
      index,
      await listing(index, [
        await record("a"),
        await part("b", "a"),
        await part("c", "b"),
        await part("x", "y"),
        await part("y", "x"),
        await record("z"),
      ])
    );
    await apply(index, await listing(index, [await record("z")]));
    await expect(drainDeletions(index)).resolves.toStrictEqual([
      "a",
      "c",
      "x",
      "y",
    ]);
  });

  it("hands out the deletion of a part a listing no longer sees with its record, once, and keeps the rest", async () => {
    const index = freshSource();
    const kept = [await record("m1"), await part("m1/1", "m1")];
    await apply(
      index,
      await listing(index, [...kept, await part("m1/2", "m1")])
    );
    const fewer = await apply(index, await listing(index, kept));
    const deleted = await drainDeletions(index);
    const again = await apply(index, await listing(index, kept));
    expect({
      fewer,
      deleted,
      again,
      after: await drainDeletions(index),
    }).toStrictEqual({
      fewer: { changed: [], deleted: [] },
      deleted: ["m1/2"],
      again: { changed: [], deleted: [] },
      after: [],
    });
  });

  it("keeps a part whose record changed, on its own page or on the one that deletes its old record, with its new one", async () => {
    const before = async () => {
      const index = freshSource();
      await apply(
        index,
        await listing(index, [
          await record("m1"),
          await record("m2"),
          await part("p", "m1"),
          await part("q", "m1"),
        ])
      );
      return index;
    };
    const moved = [await part("p", "m2", 2), await record("q", 2)];
    // Moved on a page of its own, then its old record deleted.
    const own = await before();
    await apply(own, await changes(own, moved, { checkpoint: "c1" }));
    const ownGone = await apply(
      own,
      await changes(own, [], { deleted: ["m1"], checkpoint: "c2" })
    );
    // Moved on the page that deletes its old record.
    const same = await before();
    const sameGone = await apply(
      same,
      await changes(same, moved, { deleted: ["m1"], checkpoint: "c1" })
    );
    // Both still held, and p goes with its new record.
    const after = async (index: Index) => ({
      relisted: await apply(
        index,
        await listing(index, [await record("m2"), ...moved])
      ),
      m2Gone: await apply(
        index,
        await changes(index, [], { deleted: ["m2"], checkpoint: "c3" })
      ),
      back: await apply(
        index,
        await changes(index, moved, { checkpoint: "c4" })
      ),
    });
    const held = {
      relisted: { changed: [], deleted: [] },
      m2Gone: { changed: [], deleted: ["m2"] },
      back: { changed: ["p"], deleted: [] },
    };
    expect({
      ownGone,
      sameGone,
      own: await after(own),
      same: await after(same),
    }).toStrictEqual({
      ownGone: { changed: [], deleted: ["m1"] },
      sameGone: { changed: ["p", "q"], deleted: ["m1"] },
      own: held,
      same: held,
    });
  });

  it("takes more parts of a record than a page of deletions holds with it in one commit, and hands out only its deletion", async () => {
    const index = freshSource();
    const parts = await Promise.all(
      Array.from(
        { length: deletionsPerPage + 1 },
        async (_, n) => await part(`m1/${String(n).padStart(3, "0")}`, "m1")
      )
    );
    const all = [await record("m1"), ...parts, await record("z")];
    await apply(index, await listing(index, all));
    const gone = await apply(
      index,
      await changes(index, [], { deleted: ["m1"], checkpoint: "c1" })
    );
    const afterGone = await drainDeletions(index);
    const back = await apply(index, await listing(index, all));
    await apply(index, await listing(index, [await record("z")]));
    expect({
      gone,
      afterGone,
      back: back.changed.length,
      unseen: await drainDeletions(index),
    }).toStrictEqual({
      gone: { changed: [], deleted: ["m1"] },
      afterGone: [],
      back: deletionsPerPage + 2,
      unseen: ["m1"],
    });
  });

  it("tombstones exactly what a finished listing didn't see", async () => {
    const index = freshSource();
    await listAll(index, [
      await records(["a", "b"]),
      await records(["c", "d"]),
    ]);
    await expect(
      Promise.all([
        index().checkpoint("listing"),
        index().nextDeletions(index.source, 0),
      ])
    ).resolves.toMatchObject([{ checkpoint: null }, null]);
    await listAll(index, [await records(["a"]), await records(["c"])]);
    await expect(drainDeletions(index)).resolves.toStrictEqual(["b", "d"]);
  });

  it("refuses a listing's last page read again after the listing finished, and deletes nothing", async () => {
    const index = freshSource();
    await apply(
      index,
      await listing(index, await records(["a", "b"]), { checkpoint: "p2" })
    );
    await apply(
      index,
      await listing(index, await records(["c", "d"]), { checkpoint: "p3" })
    );
    // Read from p3 before the listing finished, and read again later: a
    // retried step, or a second sync of the same source.
    const last = await listing(index, await records(["e", "f"]));
    await apply(index, last);
    await expect(index().stage(last)).resolves.toStrictEqual({
      outcome: "stale",
    });
    await expect(
      Promise.all([
        index().checkpoint("listing"),
        index().nextDeletions(index.source, 0),
      ])
    ).resolves.toMatchObject([{ checkpoint: null }, null]);
  });

  it("refuses a listing's page whose cursor comes round again in the next listing", async () => {
    const index = freshSource();
    await apply(
      index,
      await listing(index, await records(["a"]), { checkpoint: "p2" })
    );
    const lastOfFirst = await listing(index, await records(["b"]));
    await apply(index, lastOfFirst);
    // The next listing reaches the same cursor, p2, again: the first
    // listing's last page, read from it, would finish this one there.
    await apply(
      index,
      await listing(index, await records(["c"]), { checkpoint: "p2" })
    );
    await expect(index().checkpoint("listing")).resolves.toMatchObject({
      checkpoint: lastOfFirst.from,
    });
    await expect(index().stage(lastOfFirst)).resolves.toStrictEqual({
      outcome: "stale",
    });
    await expect(index().nextDeletions(index.source, 0)).resolves.toBeNull();
  });

  it("refuses a listing read from the start before a change committed, reporting no old version", async () => {
    const index = freshSource();
    await apply(index, await listing(index, await records(["a", "b"])));
    const old = await listing(index, await records(["a", "b"]));
    await apply(
      index,
      await changes(index, [await record("a", 2)], { checkpoint: "d1" })
    );
    await expect(index().stage(old)).resolves.toStrictEqual({
      outcome: "stale",
    });
    await expect(index().nextDeletions(index.source, 0)).resolves.toBeNull();
    // The index still has a at its second version.
    await expect(
      index().stage(
        await changes(index, [await record("a", 2)], { checkpoint: "d2" })
      )
    ).resolves.toMatchObject({ outcome: "staged", changed: [] });
  });

  it("refuses a page of changes read before the stream moved on", async () => {
    const index = freshSource();
    const fromStart = await changes(index, await records(["a"]), {
      checkpoint: "d1",
    });
    await apply(index, fromStart);
    const deletingA = await changes(index, [], {
      deleted: ["a"],
      checkpoint: "d2",
    });
    await apply(
      index,
      await changes(index, [await record("a", 2)], { checkpoint: "d2" })
    );
    await expect(
      Promise.all([index().stage(deletingA), index().stage(fromStart)])
    ).resolves.toStrictEqual([{ outcome: "stale" }, { outcome: "stale" }]);
    await expect(index().checkpoint("changes")).resolves.toMatchObject({
      checkpoint: "d2",
    });
  });

  it("refuses changes while a listing is under way, and takes them once it finished", async () => {
    const index = freshSource();
    await apply(index, await listing(index, await records(["a"])));
    await apply(
      index,
      await listing(index, await records(["a"]), { checkpoint: "p2" })
    );
    // a changed meanwhile: the listing's next page could carry it older.
    await expect(
      index().stage(
        await changes(index, [await record("a", 2)], { checkpoint: "d1" })
      )
    ).resolves.toStrictEqual({ outcome: "listing" });
    await expect(index().checkpoint("changes")).resolves.toMatchObject({
      checkpoint: null,
    });
    await apply(index, await listing(index, await records(["b"])));
    await expect(
      apply(
        index,
        await changes(index, [await record("a", 2)], { checkpoint: "d1" })
      )
    ).resolves.toStrictEqual({ changed: ["a"], deleted: [] });
  });

  it("takes changes once a listing is abandoned, and refuses the abandoned listing's late pages", async () => {
    const { index } = await listingSource();
    // Read before the abandon: its next page, and a restart from its start,
    // which only the page committed last moving on makes stale.
    const bRecords = await records(["b"]);
    const late = await Promise.all([
      listing(index, bRecords),
      listing(index, bRecords, { restart: true }),
    ]);
    await expect(
      index().abandonListing(await here(index(), index.source))
    ).resolves.toBe("abandoned");
    await expect(
      Promise.all(late.map(async (page) => await index().stage(page)))
    ).resolves.toStrictEqual([{ outcome: "stale" }, { outcome: "stale" }]);
    await expect(
      apply(
        index,
        await changes(index, [await record("a", 2), await record("c")], {
          checkpoint: "d1",
        })
      )
    ).resolves.toStrictEqual({ changed: ["a", "c"], deleted: [] });
    // Abandoning deletes nothing: b, which the abandoned listing didn't
    // see, stays until a listing finishes without it.
    await expect(index().nextDeletions(index.source, 0)).resolves.toBeNull();
  });

  it("deletes after an abandoned listing exactly what the next listing didn't see", async () => {
    const index = freshSource();
    await apply(
      index,
      await listing(index, await records(["a", "b", "c", "d"]))
    );
    await apply(
      index,
      await listing(index, await records(["a", "b"]), { checkpoint: "p2" })
    );
    await index().abandonListing(await here(index(), index.source));
    await apply(
      index,
      await changes(index, [await record("c", 2)], { checkpoint: "d1" })
    );
    // a was seen by the abandoned listing, c by a change after it, d only
    // by the listing before: the next listing sees none of them.
    await listAll(index, [await records(["b"]), await records(["e"])]);
    await expect(drainDeletions(index)).resolves.toStrictEqual(["a", "c", "d"]);
  });

  it("abandons nothing when no listing is under way, and changes nothing", async () => {
    const index = await fullSource();
    const known = randomIdsIn(await rawContents(index()));
    const before = await contents(index(), known);
    const fresh = freshSource();
    const [indexPosition, freshPosition] = await Promise.all([
      here(index(), index.source),
      here(fresh(), fresh.source),
    ]);
    await expect(
      Promise.all([
        index().abandonListing(indexPosition),
        fresh().abandonListing(freshPosition),
      ])
    ).resolves.toStrictEqual(["none", "none"]);
    await expect(contents(index(), known)).resolves.toBe(before);
  });

  it("gives up nothing, and answers stale, for a read the index moved on from since it began", async () => {
    const { index } = await listingSource();
    const began = await here(index(), index.source);
    await apply(
      index,
      await listing(index, await records(["b"]), { checkpoint: "p3" })
    );
    const known = randomIdsIn(await rawContents(index()));
    const before = await contents(index(), known);
    await expect(
      Promise.all([index().restart(began), index().abandonListing(began)])
    ).resolves.toStrictEqual(["stale", "stale"]);
    await expect(contents(index(), known)).resolves.toBe(before);
  });

  it("is as before an abandon or as after it, never between, wherever the object dies in it", async () => {
    const reference = await undisturbed(listingSource, abandon);
    // The page committed last moved on: a new ID where the old one was.
    expect(reference.after).toContain('"<new id>"');
    const runs = await killedFrom(
      1,
      listingSource,
      async (instance, { index }) =>
        await instance.abandonListing(await here(instance, index.source)),
      reference
    );
    expect(
      runs.filter(
        (run) =>
          run.startedAs !== "before" ||
          (run.wokeAs !== "before" && run.wokeAs !== "after")
      )
    ).toStrictEqual([]);
    expect(runs.length).toBeGreaterThan(2);
    expect(runs.at(-1)).toMatchObject({ ended: "answered", wokeAs: "after" });
  });

  it("reads the changes on from where a finished listing ends, a listing from the start again too", async () => {
    const index = freshSource();
    await apply(
      index,
      await listing(index, await records(["a"]), { checkpoint: "p2" })
    );
    await apply(
      index,
      await listing(index, await records(["b"]), {
        checkpoint: "c0",
        last: true,
      })
    );
    await expect(
      Promise.all([
        index().checkpoint("listing"),
        index().checkpoint("changes"),
      ])
    ).resolves.toMatchObject([{ checkpoint: null }, { checkpoint: "c0" }]);
    // From none, now that the changes have a checkpoint: stale.
    const fromNone = {
      ...(await changes(index, [], { checkpoint: "c1" })),
      from: null,
    };
    await expect(index().stage(fromNone)).resolves.toStrictEqual({
      outcome: "stale",
    });
    await expect(
      apply(
        index,
        await changes(index, [await record("a", 2)], { checkpoint: "c1" })
      )
    ).resolves.toStrictEqual({ changed: ["a"], deleted: [] });
    // A listing from the start, its changes checkpoint lost: where it ends
    // is where the changes go on from, the one before replaced.
    await apply(
      index,
      await listing(index, [await record("a", 2)], {
        checkpoint: "c5",
        last: true,
        restart: true,
      })
    );
    await expect(index().checkpoint("changes")).resolves.toMatchObject({
      checkpoint: "c5",
    });
  });

  it("never finishes a listing on a page that failed, and a restart deletes nothing of the old one until it finishes", async () => {
    const index = freshSource();
    await apply(index, await listing(index, await records(["a", "b", "c"])));
    await apply(
      index,
      await listing(index, await records(["a"]), { checkpoint: "p2" })
    );
    // The last page is staged, but core never takes it: it is never
    // committed, and the listing stays open where it was.
    await stage(index, await listing(index, []));
    await expect(
      Promise.all([
        index().nextDeletions(index.source, 0),
        index().checkpoint("listing"),
      ])
    ).resolves.toMatchObject([null, { checkpoint: "p2" }]);

    // The vendor dropped its cursor: the listing reads from its start.
    await apply(
      index,
      await listing(index, await records(["b"]), {
        checkpoint: "r2",
        restart: true,
      })
    );
    await expect(
      Promise.all([
        index().nextDeletions(index.source, 0),
        index().checkpoint("listing"),
      ])
    ).resolves.toMatchObject([null, { checkpoint: "r2" }]);
    // Only the restarted listing's own last page finishes it: a, seen by
    // the old listing alone, is deleted.
    await apply(index, await listing(index, await records(["c"])));
    await expect(drainDeletions(index)).resolves.toStrictEqual(["a"]);
  });

  it("finishes a restart of a single page", async () => {
    const index = freshSource();
    await apply(index, await listing(index, await records(["a", "b"])));
    await apply(
      index,
      await listing(index, await records(["a"]), { checkpoint: "p2" })
    );
    await apply(
      index,
      await listing(index, await records(["b"]), { restart: true })
    );
    await expect(
      Promise.all([index().checkpoint("listing"), drainDeletions(index)])
    ).resolves.toMatchObject([{ checkpoint: null }, ["a"]]);
  });

  it("finishes a listing that saw nothing, deleting nothing, until a listing that sees a record finishes", async () => {
    const index = freshSource();
    await apply(index, await listing(index, await records(["a", "b"])));
    await apply(
      index,
      await listing(index, [], { checkpoint: "p2", last: false })
    );
    const last = await stage(
      index,
      await listing(index, [], { checkpoint: "c0", last: true })
    );
    // Staged saying how many records its commit keeps, then finished.
    expect(last.emptyListing).toBe(2);
    await expect(commitEach(index, [last.pageId])).resolves.toStrictEqual([
      "finished",
    ]);
    await expect(
      Promise.all([
        index().checkpoint("listing"),
        index().checkpoint("changes"),
        deletionsPage(index),
      ])
    ).resolves.toMatchObject([
      { checkpoint: null },
      { checkpoint: "c0" },
      null,
    ]);
    await apply(
      index,
      await listing(index, await records(["b"]), { restart: true })
    );
    await expect(drainDeletions(index)).resolves.toStrictEqual(["a"]);
  });

  it("finishes an empty listing of an empty index", async () => {
    const index = freshSource();
    await apply(index, await listing(index, []));
    await expect(
      Promise.all([
        index().checkpoint("listing"),
        index().nextDeletions(index.source, 0),
      ])
    ).resolves.toMatchObject([{ checkpoint: null }, null]);
  });

  it("passes explicit drive removals to core at cutover and keeps unseen files pending confirmation", async () => {
    const index = freshSource();
    const refused = await stage(index, {
      ...(await listing(index, [], { checkpoint: "c0", last: true })),
      ...brainDrive,
      deleted: ["before-cutover"],
    });
    expect({
      deleted: refused.deleted,
      complete: refused.complete,
    }).toStrictEqual({
      deleted: ["before-cutover"],
      complete: undefined,
    });
    await index().commit(refused.pageId);
    const removed = await apply(index, {
      ...(await changes(index, [], { checkpoint: "c1", deleted: ["old"] })),
      ...brainDrive,
    });
    expect(removed.deleted).toStrictEqual(["old"]);

    await listAll(index, [await records(["private", "unseen"])]);
    const relisted = await stage(index, {
      ...(await relist(index, [])),
      ...brainDrive,
      deleted: ["private"],
    });
    expect({
      deleted: relisted.deleted,
      complete: relisted.complete,
      kept: relisted.emptyListing,
    }).toStrictEqual({ deleted: ["private"], complete: undefined, kept: 1 });
    await index().commit(relisted.pageId);
    await expect(
      index().held(index.source, ["private", "unseen"], [])
    ).resolves.toStrictEqual(["unseen"]);
    await expect(deletionsPage(index)).resolves.toBeNull();
  });

  it("applies a fresh permission refusal even after an intervening change during a relist", async () => {
    const index = freshSource();
    await apply(index, await relist(index, [], { checkpoint: "r2" }));
    await apply(
      index,
      await changes(index, [await record("a")], { checkpoint: "c1" })
    );
    const page = await apply(index, {
      ...(await relist(index, [])),
      record: "brainItem",
      confirmEmpty: true,
      deleted: ["a"],
    });
    expect(page).toStrictEqual({ changed: [], deleted: ["a"] });
    await expect(index().held(index.source, ["a"], [])).resolves.toStrictEqual(
      []
    );
  });

  it("reconciles an empty drive only after two whole listings, counting a committed listing once", async () => {
    const index = freshSource();
    await listAll(index, [await records(["a", "b"])]);
    const empty = { ...(await listing(index, [])), confirmEmpty: true };
    const discarded = await stage(index, empty);
    await index().discard(discarded.pageId, relistLimit);
    const first = await stage(index, empty);
    expect({
      kept: first.emptyListing,
      commits: await commitEach(index, [first.pageId, first.pageId]),
      deletions: await deletionsPage(index),
    }).toStrictEqual({
      kept: 2,
      commits: ["finished", "replayed"],
      deletions: null,
    });
    await apply(index, await changes(index, [], { checkpoint: "c1" }));
    await apply(index, {
      ...(await relist(index, [], { checkpoint: "r2" })),
      confirmEmpty: true,
    });
    await expect(deletionsPage(index)).resolves.toBeNull();
    const last = await stage(index, {
      ...(await relist(index, [])),
      confirmEmpty: true,
    });
    expect({ complete: last.complete, kept: last.emptyListing }).toStrictEqual({
      complete: true,
      kept: undefined,
    });
    await expect(index().commit(last.pageId)).resolves.toBe("committed");
    await expect(drainDeletions(index)).resolves.toStrictEqual(["a", "b"]);
  });

  it("keeps a named drop without shielding unrelated deletions on a non-empty drive", async () => {
    const index = freshSource();
    await listAll(index, [await records(["gone", "kept", "present"])]);
    await apply(index, {
      ...(await relist(index, [], { checkpoint: "r2" })),
      ...brainDrive,
      kept: ["kept"],
    });
    const last = await stage(index, {
      ...(await relist(index, [await record("present")])),
      ...brainDrive,
    });
    expect(last.complete).toBeTruthy();
    expect(last.listedAt).toBeUndefined();
    await index().commit(last.pageId);
    await expect(drainDeletions(index)).resolves.toStrictEqual(["gone"]);
    await expect(
      index().held(index.source, ["kept"], [])
    ).resolves.toStrictEqual([]);
  });

  it("rechecks a dropped Brain record on a feed without empty confirmation", async () => {
    const index = freshSource();
    const files = await records(["private", "present"]);
    await listAll(index, [files]);
    const dropped = await stage(index, {
      ...(await relist(index, [await record("present")])),
      record: "brainItem",
      kept: ["private"],
    });
    expect(dropped.complete).toBeTruthy();
    expect(dropped.listedAt).toBeUndefined();
    await index().commit(dropped.pageId);
    await expect(
      index().held(index.source, ["private"], [])
    ).resolves.toStrictEqual([]);
    const recovered = await apply(index, {
      ...(await changes(index, files, { checkpoint: "restored" })),
      record: "brainItem",
    });
    expect(recovered.changed).toStrictEqual(["private"]);
  });

  it.each([false, true])(
    "reconciles unknown dropped Brain IDs without granting reads (confirmEmpty=%s)",
    async (confirmEmpty) => {
      const index = freshSource();
      const kept = ["missing", "removed", "restored"];
      const asked = ["present", ...kept];
      const page = await stage(index, {
        ...(await listing(index, [await record("present")])),
        record: "brainItem",
        confirmEmpty,
        kept,
      });
      expect({
        changed: page.changed,
        complete: page.complete,
        held: await index().held(index.source, asked, [page.pageId]),
      }).toStrictEqual({
        changed: ["present"],
        complete: true,
        held: ["present"],
      });
      await expect(
        index().withhold(index.source, { sequence: page.sequence, ids: kept }, [
          page.pageId,
        ])
      ).resolves.toBe("none");
      await index().commit(page.pageId);
      await expect(
        index().held(index.source, asked, [])
      ).resolves.toStrictEqual(["present"]);

      const update = await apply(index, {
        ...(await changes(index, [await record("restored")], {
          checkpoint: "c1",
          deleted: ["removed"],
        })),
        record: "brainItem",
        confirmEmpty,
      });
      expect({
        ...update,
        held: await index().held(index.source, asked, []),
      }).toStrictEqual({
        changed: ["restored"],
        deleted: ["removed"],
        held: ["present", "restored"],
      });
      await apply(index, {
        ...(await relist(index, await records(["present", "restored"]))),
        record: "brainItem",
        confirmEmpty,
      });
      await expect(drainDeletions(index)).resolves.toStrictEqual(["missing"]);
    }
  );

  it("agrees at staging and commit that a named drop cannot confirm emptiness", async () => {
    const index = freshSource();
    await listAll(index, [await records(["a"])]);
    const empty = async () => ({
      ...(await listing(index, [])),
      ...brainDrive,
    });
    await apply(index, await empty());
    const named = await stage(index, { ...(await empty()), kept: ["unknown"] });
    expect(named.complete).toBeUndefined();
    await index().commit(named.pageId);
    await apply(index, await empty());
    await expect(deletionsPage(index)).resolves.toBeNull();
    await apply(index, await empty());
    await expect(drainDeletions(index)).resolves.toStrictEqual([
      "a",
      "unknown",
    ]);
  });

  it("starts confirmation over after a cut listing, a named drop or a change that brought a record", async () => {
    const index = freshSource();
    await listAll(index, [await records(["a"])]);
    const empty = async () => ({
      ...(await listing(index, [])),
      confirmEmpty: true,
    });
    await apply(index, await empty());
    await apply(index, {
      ...(await empty()),
      checkpoint: "p2",
      hasMore: true,
      whole: false,
    });
    await apply(index, await empty());
    await apply(index, await empty());
    await expect(deletionsPage(index)).resolves.toBeNull();
    await apply(index, {
      ...(await empty()),
      kept: ["unknown"],
      hasMore: true,
      checkpoint: "next",
    });
    await index().abandonListing(await here(index(), index.source));
    await apply(index, await empty());
    await expect(deletionsPage(index)).resolves.toBeNull();
    await apply(
      index,
      await changes(index, await records(["b"]), { checkpoint: "c1" })
    );
    await apply(index, await empty());
    await expect(deletionsPage(index)).resolves.toBeNull();
    await apply(index, await empty());
    await expect(drainDeletions(index)).resolves.toStrictEqual(["a", "b"]);
  });

  it("does not count an empty relist that a new file overtakes as evidence the drive is empty", async () => {
    const index = freshSource();
    const empty = async (checkpoint: string | null = null) => ({
      ...(await relist(index, [], { checkpoint })),
      confirmEmpty: true,
    });
    await apply(index, {
      ...(await listing(index, [], { checkpoint: "c0", last: true })),
      confirmEmpty: true,
    });
    await apply(index, await empty("r2"));
    await apply(
      index,
      await changes(index, await records(["new"]), { checkpoint: "c1" })
    );
    await apply(index, await empty());
    await apply(index, await empty());
    await expect(deletionsPage(index)).resolves.toBeNull();
    await apply(index, await empty());
    await expect(drainDeletions(index)).resolves.toStrictEqual(["new"]);
  });

  it("hands deletions out a page at a time, each leaving only on its commit, once", async () => {
    const index = freshSource();
    const ids = Array.from(
      { length: 150 },
      (_, n) => `r${String(n).padStart(3, "0")}`
    );
    await apply(index, await listing(index, await records(ids)));
    await apply(index, await listing(index, await records(["z"])));
    const { after } = await index().checkpoint("changes");

    const first = await deletionsPage(index);
    const again = await deletionsPage(index);
    // Not committed, the same ids go out again, on a page of its own, read
    // after the same commit.
    expect([first, again]).toMatchObject([
      { deleted: ids.slice(0, 100), after, hasMore: true },
      { deleted: ids.slice(0, 100), after, hasMore: true },
    ]);
    await expect(
      commitEach(index, [first?.pageId ?? "", again?.pageId ?? ""])
    ).resolves.toStrictEqual(["stale", "committed"]);
    const last = await deletionsPage(index);
    expect(last).toMatchObject({
      deleted: ids.slice(100),
      after: again?.pageId,
      hasMore: false,
    });
    await expect(
      commitEach(index, [last?.pageId ?? ""])
    ).resolves.toStrictEqual(["committed"]);
    await expect(deletionsPage(index)).resolves.toBeNull();
  });

  it("keeps the page of deletions a newer read staged in place of one an older read asks for after it", async () => {
    const index = freshSource();
    await apply(index, await listing(index, await records(["a", "b"])));
    await apply(index, await listing(index, await records(["b"])));
    const newer = await deletionsPage(index, 2);
    await expect(index().nextDeletions(index.source, 1)).resolves.toBe("stale");
    const later = await deletionsPage(index, 3);
    expect([newer?.deleted, later?.deleted]).toStrictEqual([["a"], ["a"]]);
    await expect(
      commitEach(index, [newer?.pageId ?? "", later?.pageId ?? ""])
    ).resolves.toStrictEqual(["stale", "committed"]);
  });

  it("no longer deletes a record that comes back before its deletion went out", async () => {
    const index = freshSource();
    await apply(index, await listing(index, await records(["a", "b"])));
    await apply(index, await listing(index, await records(["c"])));
    await expect(
      apply(
        index,
        await changes(index, await records(["a"]), { checkpoint: "d1" })
      )
    ).resolves.toStrictEqual({ changed: ["a"], deleted: [] });
    await expect(drainDeletions(index)).resolves.toStrictEqual(["b"]);
  });

  it("numbers pages in an order that only grows, across a replaced page, restarts, and an erase and its place picked again", async () => {
    const index = freshSource();
    await apply(index, await listing(index, await records(["a", "b"])));
    await apply(index, await listing(index, await records(["a"])));
    const replaced = await stage(
      index,
      await changes(index, await records(["c"]), { checkpoint: "d1" })
    );
    const replacing = await stage(
      index,
      await changes(index, await records(["c", "d"]), { checkpoint: "d1" })
    );
    await restart(index());
    const deletions = await deletionsPage(index);
    await index().commit(deletions?.pageId ?? "");
    await restart(index());
    await index().erase(index.source);
    const again = pickedAgain(index);
    const next = await stage(
      again,
      await changes(again, await records(["e"]), { checkpoint: "d1" })
    );
    const sequences = [
      replaced.sequence,
      replacing.sequence,
      deletions?.sequence ?? 0,
      next.sequence,
    ];
    expect(sequences).toStrictEqual(sequences.toSorted((x, y) => x - y));
    expect(new Set(sequences).size).toBe(sequences.length);
  });

  it("answers a commit sent again as made, and changes nothing", async () => {
    const index = freshSource();
    const { pageId } = await stage(
      index,
      await listing(index, await records(["a"]))
    );
    await expect(commitEach(index, [pageId, pageId])).resolves.toStrictEqual([
      "finished",
      "replayed",
    ]);
    // Still so with another page staged since, which it leaves staged.
    const next = await stage(
      index,
      await changes(index, await records(["a", "b"]), { checkpoint: "d1" })
    );
    expect(next.changed).toStrictEqual(["b"]);
    await expect(
      commitEach(index, [pageId, next.pageId])
    ).resolves.toStrictEqual(["replayed", "committed"]);
  });

  it("refuses to commit a page that isn't staged, and changes nothing", async () => {
    const index = freshSource();
    const page = await listing(index, await records(["a"]));
    const older = await stage(index, page);
    const newer = await stage(index, {
      ...page,
      records: await records(["a", "b"]),
    });
    // The newer page is still staged after the refusals, and still news.
    await expect(
      commitEach(index, [
        older.pageId,
        "not-a-page",
        newer.pageId,
        older.pageId,
      ])
    ).resolves.toStrictEqual(["stale", "stale", "finished", "stale"]);
    await expect(
      index().stage(
        await changes(index, await records(["a", "b"]), { checkpoint: "d1" })
      )
    ).resolves.toMatchObject({ changed: [] });
  });

  it("reconciles unverified Brain files even when another read prevents a page from committing", async () => {
    const index = freshSource();
    const restored = await record("restored");
    await listAll(index, [[restored]]);
    await apply(index, {
      ...(await relist(index, [await record("present")], { checkpoint: "p2" })),
      record: "brainItem",
    });
    const failed = await stage(index, {
      ...(await relist(index, [await record("unread")])),
      record: "brainItem",
      kept: ["missing", "restored"],
    });
    await index().discard(failed.pageId, relistLimit);
    await expect(index().checkpoint("relist")).resolves.toMatchObject({
      checkpoint: "p2",
    });
    await expect(
      index().held(index.source, ["missing", "restored", "unread"], [])
    ).resolves.toStrictEqual([]);
    const replacement = await apply(index, {
      ...(await relist(index, [restored])),
      record: "brainItem",
    });
    expect(replacement.changed).toStrictEqual(["restored"]);
    await expect(drainDeletions(index)).resolves.toStrictEqual(["missing"]);
  });

  it("never restores readers from a superseded relist snapshot and redelivers the next fresh record", async () => {
    const index = freshSource();
    const fresh = await record("file", 2);
    await listAll(index, [[await record("file")]]);
    await apply(index, await changes(index, [], { checkpoint: "c1" }));
    await apply(
      index,
      await relist(index, [await record("other")], { checkpoint: "p2" })
    );
    await apply(index, await changes(index, [fresh], { checkpoint: "c2" }));
    const lost = await stage(index, {
      ...(await relist(index, [])),
      record: "brainItem",
      kept: ["file", "missing"],
    });
    // This replacement read still belongs to the snapshot before c2.
    const replacement = await stage(index, {
      ...(await relist(index, [await record("file")])),
      record: "brainItem",
    });
    expect({
      changed: replacement.changed,
      verified: replacement.listedAt,
    }).toStrictEqual({ changed: [], verified: undefined });
    await expect(index().commit(lost.pageId)).resolves.toBe("stale");
    await index().commit(replacement.pageId);
    await expect(
      index().held(index.source, ["file"], [])
    ).resolves.toStrictEqual([]);
    await expect(drainDeletions(index)).resolves.toStrictEqual(["missing"]);
    const verified = await apply(index, {
      ...(await relist(index, [fresh, await record("other")])),
      record: "brainItem",
    });
    expect(verified.changed).toStrictEqual(["file"]);
  });

  it("discards only the page it names: an older page's discard, a second one or none staged change nothing", async () => {
    const index = freshSource();
    const none = await index().discard("not-a-page", relistLimit);
    const page = await listing(index, await records(["a"]));
    const older = await stage(index, page);
    const newer = await stage(index, {
      ...page,
      records: await records(["a", "b"]),
    });
    const olderDiscard = await index().discard(older.pageId, relistLimit);
    const kept = await index().commit(newer.pageId);
    const next = await stage(
      index,
      await changes(index, await records(["a", "b", "c"]), { checkpoint: "d1" })
    );
    const discards = [
      await index().discard(next.pageId, relistLimit),
      await index().discard(next.pageId, relistLimit),
    ];
    const discarded = await index().commit(next.pageId);
    // Read again from where the index stands: the discarded page's news
    // is news still.
    const again = await stage(
      index,
      await changes(index, await records(["a", "b", "c"]), { checkpoint: "d1" })
    );
    expect({
      none,
      olderDiscard,
      kept,
      discards,
      discarded,
      again: again.changed,
    }).toStrictEqual({
      none: "none",
      olderDiscard: "none",
      kept: "finished",
      discards: ["discarded", "none"],
      discarded: "stale",
      again: ["c"],
    });
  });

  it("refuses a record without a hash of the expected form, never reading it as a deletion", async () => {
    const index = freshSource();
    await apply(index, await listing(index, await records(["a"])));
    const { pageId } = await stage(
      index,
      await changes(index, await records(["b"]), { checkpoint: "d1" })
    );
    // An empty hash and one of another form: refused, not read as none.
    const unhashed = {
      ...(await changes(index, [], { checkpoint: "d1" })),
      records: [
        { id: "a", hash: "" },
        { id: "b", hash: "not-a-hash" },
      ],
    };
    // Called inside the object: the test pool reports an error thrown
    // across its RPC wrapper as unhandled, even when the caller handles it
    // (as core's audit-log.test.ts).
    await runInDurableObject(index(), async (instance) => {
      await expect(instance.stage(unhashed)).rejects.toThrow(
        "Not a page of records"
      );
    });
    // Nothing was staged in place of the page before.
    await expect(index().commit(pageId)).resolves.toBe("committed");
  });

  it("refuses a page of changes that names no checkpoint", async () => {
    const index = freshSource();
    const nowhere = {
      ...(await changes(index, await records(["a"]), { checkpoint: "d1" })),
      checkpoint: null,
    };
    // Called inside the object, as above.
    await runInDurableObject(index(), async (instance) => {
      await expect(instance.stage(nowhere)).rejects.toThrow(
        "Not a page of records"
      );
    });
    await expect(index().checkpoint("changes")).resolves.toStrictEqual({
      checkpoint: null,
      after: null,
    });
  });

  it("erases all but its page sequence for the source that ended, refuses every page read before, and lets its place picked again start from nothing", async () => {
    const index = await fullSource();
    const [aRecords, eRecords] = await Promise.all([
      records(["a"]),
      records(["e"]),
    ]);
    const beforeErase = await Promise.all([
      listing(index, aRecords, { restart: true }),
      changes(index, eRecords, { checkpoint: "d2" }),
    ]);
    // A source never committed: a page read before its erase was read
    // after none.
    const neverCommitted = freshSource();
    const readFirst = await listing(neverCommitted, await records(["a"]));
    const known = randomIdsIn(await rawContents(index()));
    await Promise.all([
      index().erase(index.source),
      neverCommitted().erase(neverCommitted.source),
    ]);

    // Every table but the state row's, the sources erased and the
    // migrations' is empty, one added later too.
    await expect(tablesWithRows(index())).resolves.toStrictEqual([
      "__drizzle_migrations",
      "erased_sources",
      "state",
    ]);
    // The sequence stays; the page committed last is a new ID.
    await expect(contents(index(), known)).resolves.toBe(
      JSON.stringify([
        [],
        [],
        [],
        [
          [
            ["id", 1],
            ["generation", 0],
            ["seen", 0],
            ["sequence", 4],
            ["committed", "<new id>"],
            ["restart", "none"],
            ["listed_at", null],
            ["listing_began", null],
            ["relist_since", null],
            ["relist_turn", 0],
            ["relist_failures", 0],
            ["listing_cut", 0],
            ["relist_after", null],
            ["all_verified", 0],
            ["last_listing_empty", 0],
          ],
        ],
        [],
        [],
        [],
        [],
        [[["source", "<new id>"]]],
      ])
    );
    const again = pickedAgain(index);
    await expect(
      Promise.all([
        ...beforeErase.map(async (page) => await index().stage(page)),
        neverCommitted().stage(readFirst),
        // Read before the erase, but staged for the place picked again.
        ...beforeErase.map(
          async (page) => await index().stage({ ...page, source: again.source })
        ),
      ])
    ).resolves.toStrictEqual([
      { outcome: "erased" },
      { outcome: "erased" },
      { outcome: "erased" },
      { outcome: "stale" },
      { outcome: "stale" },
    ]);
    // Picked again, it starts from nothing.
    await expect(
      index().stage(await listing(again, await records(["a"])))
    ).resolves.toMatchObject({ outcome: "staged", changed: ["a"] });
  });

  it("refuses every write of an erased source, whatever it read, and changes nothing", async () => {
    const index = await fullSource();
    const [listed, changed] = await Promise.all([
      records(["f"]),
      records(["g"]),
    ]);
    const read = await Promise.all([
      listing(index, listed, { checkpoint: "p3" }),
      changes(index, changed, { checkpoint: "d2" }),
    ]);
    const began = await here(index(), index.source);
    await index().erase(index.source);
    const known = randomIdsIn(await rawContents(index()));
    const erased = await contents(index(), known);
    // Each as a read in flight of the source that ended would send it.
    const answers = [
      ...(await Promise.all(
        read.map(async (page) => await index().stage(page))
      )),
      await index().nextDeletions(index.source, 0),
      await index().abandonListing(began),
      await index().restart(began),
      await index().markRestart(index.source, "none"),
    ];
    expect({
      answers,
      unchanged: (await contents(index(), known)) === erased,
      held: await tablesWithRows(index()),
    }).toStrictEqual({
      answers: [
        { outcome: "erased" },
        { outcome: "erased" },
        "erased",
        "erased",
        "erased",
        false,
      ],
      unchanged: true,
      held: ["__drizzle_migrations", "erased_sources", "state"],
    });
  });

  it("refuses the commit of a page an erased source staged before its erase, and a late ack's commit of it after its place was picked again", async () => {
    const index = freshSource();
    await apply(index, await listing(index, await records(["a"])));
    const { pageId } = await stage(
      index,
      await changes(index, await records(["b"]), { checkpoint: "d1" })
    );
    await index().erase(index.source);
    const before = await index().commit(pageId);
    const again = pickedAgain(index);
    await apply(again, await listing(again, await records(["c"])));
    const after = await index().commit(pageId);
    expect({
      before,
      after,
      records: await runInDurableObject(index(), (_instance, state) =>
        state.storage.sql
          .exec<{ id: string }>("SELECT id FROM records ORDER BY id")
          .toArray()
          .map(({ id }) => id)
      ),
    }).toStrictEqual({ before: "stale", after: "stale", records: ["c"] });
  });

  it("erases a source once: its erase sent again after its place was picked again erases nothing of the newer source", async () => {
    const index = freshSource();
    await apply(index, await listing(index, await records(["a"])));
    await index().erase(index.source);
    const again = pickedAgain(index);
    await apply(again, await listing(again, await records(["b"])));
    await stage(
      again,
      await changes(again, await records(["c"]), { checkpoint: "d1" })
    );
    const known = randomIdsIn(await rawContents(index()));
    const before = await contents(index(), known);
    await index().erase(index.source);
    await expect(contents(index(), known)).resolves.toBe(before);
  });

  it("answers which ids it holds for the source that listed them, and none for an erased one, whatever its place picked again listed since", async () => {
    const index = freshSource();
    await apply(index, await listing(index, await records(["a", "b"])));
    const before = await index().held(index.source, ["a", "c"], []);
    await index().erase(index.source);
    const again = pickedAgain(index);
    await apply(again, await listing(again, await records(["b", "c"])));
    expect({
      before,
      erased: await index().held(index.source, ["a", "b", "c"], []),
      again: await again().held(again.source, ["a", "b", "c"], []),
    }).toStrictEqual({ before: ["a"], erased: "erased", again: ["b", "c"] });
  });

  it("holds a staged page's records beside the committed ones only while it is the page named as taken, until it is discarded", async () => {
    const index = freshSource();
    await apply(index, await listing(index, await records(["a", "b"])));
    const { pageId } = await stage(
      index,
      await changes(index, await records(["c"]), {
        deleted: ["a"],
        checkpoint: "d1",
      })
    );
    const asked = ["a", "b", "c"];
    const taken = await index().held(index.source, asked, [pageId]);
    const unnamed = await index().held(index.source, asked, ["another"]);
    await index().discard(pageId, { limit: 10, retryAt: 0 });
    expect({
      taken,
      unnamed,
      discarded: await index().held(index.source, asked, [pageId]),
    }).toStrictEqual({
      // What the page deletes is held until it commits, as before it.
      taken: ["a", "b", "c"],
      unnamed: ["a", "b"],
      discarded: ["a", "b"],
    });
  });

  it("is as before an erase or as after it, never between, wherever the object dies in it", async () => {
    const reference = await undisturbed(
      prepareFullSource,
      async ({ index }) => {
        await index().erase(index.source);
      }
    );
    // The page committed last moved on: a new ID where the old one was.
    expect(reference.after).toContain('"<new id>"');

    const runs = await killedFrom(
      1,
      prepareFullSource,
      async (instance, { index }) => {
        await instance.erase(index.source);
      },
      reference
    );
    expect(
      runs.filter(
        (run) =>
          run.startedAs !== "before" ||
          (run.wokeAs !== "before" && run.wokeAs !== "after")
      )
    ).toStrictEqual([]);
    expect(runs.length).toBeGreaterThan(2);
    expect(runs.at(-1)).toMatchObject({ ended: "answered", wokeAs: "after" });
  });

  it("keeps a staged page across a restart between stage and commit", async () => {
    const index = freshSource();
    await apply(index, await listing(index, await records(["a"])));
    const page = await changes(index, [await record("a", 2)], {
      checkpoint: "after",
    });
    const staged = await stage(index, page);
    await restart(index());
    // Nothing of it was applied: staged again, it is the same news.
    await expect(index().checkpoint("changes")).resolves.toMatchObject({
      checkpoint: null,
    });
    const again = await stage(index, page);
    expect(again.changed).toStrictEqual(staged.changed);
    await restart(index());
    await expect(index().commit(again.pageId)).resolves.toBe("committed");
    await expect(
      index().stage(
        await changes(index, [await record("a", 2)], { checkpoint: "later" })
      )
    ).resolves.toMatchObject({ changed: [] });
  });

  it("is as before a commit or as after it, never between, wherever the object dies in it", async () => {
    const reference = await undisturbed(
      finishingSource,
      async ({ index, pageId }) => {
        await expect(index().commit(pageId)).resolves.toBe("finished");
      }
    );

    // Killed at each statement of the commit in turn, and last, restarted
    // once it answered. (Killed after its last statement but before its
    // answer left, the object answers nothing and keeps nothing: the
    // answer waits for the write to be durable.)
    const runs = await killedFrom(
      1,
      finishingSource,
      async (instance, { pageId }) => await instance.commit(pageId),
      reference
    );
    expect(
      runs.filter(
        (run) =>
          run.startedAs !== "before" ||
          (run.wokeAs !== "before" && run.wokeAs !== "after")
      )
    ).toStrictEqual([]);
    expect(runs.length).toBeGreaterThan(2);
    expect(runs.at(-1)).toMatchObject({ ended: "answered", wokeAs: "after" });
  });

  it("commits a page it woke before, and answers one it woke after as made", async () => {
    // Woken as before, the page is still staged; as after, it was made.
    const dying = await finishingSource();
    await dyingAt(dying.index(), 3, async (instance) => {
      await instance.commit(dying.pageId);
    });
    const answered = await finishingSource();
    await expect(answered.index().commit(answered.pageId)).resolves.toBe(
      "finished"
    );
    await restart(answered.index());
    await expect(
      Promise.all([
        dying.index().commit(dying.pageId),
        answered.index().commit(answered.pageId),
      ])
    ).resolves.toStrictEqual(["finished", "replayed"]);
  });

  it("finishes a listing of 20,000 ids that drops half of them", async () => {
    const index = freshSource();
    const pages = 200;
    const perPage = 100;
    const hash = await recordHash({ version: 1 });
    /** `count` pages of `perPage` ids, `step` apart. */
    const pagesOf = (count: number, step: number): IndexedRecord[][] =>
      Array.from({ length: count }, (_page, p) =>
        Array.from({ length: perPage }, (_record, n) => ({
          id: scaleId((p * perPage + n) * step),
          hash,
        }))
      );
    await listAll(index, pagesOf(pages, 1));
    // The next listing sees every other id.
    await listAll(index, pagesOf(pages / 2, 2));
    const deleted = await drainDeletions(index);
    expect(deleted).toHaveLength((pages * perPage) / 2);
    expect(deleted.slice(0, 3)).toStrictEqual([
      scaleId(1),
      scaleId(3),
      scaleId(5),
    ]);
  });

  it("[relist] refuses a relist's page while a listing is under way", async () => {
    const index = freshSource();
    await listAll(index, [await records(["a", "b"])]);
    await apply(index, await changes(index, [], { checkpoint: "c1" }));
    await apply(
      index,
      await listing(index, await records(["a"]), {
        checkpoint: "l2",
        restart: true,
      })
    );
    await expect(
      index().stage(await relist(index, await records(["a", "b"])))
    ).resolves.toStrictEqual({ outcome: "listing" });
  });

  it("[relist] moves no restart mark: a restart after a relist finished is answered as the mark stood before it", async () => {
    const index = freshSource();
    await listAll(index, [await records(["a"])]);
    await apply(index, await changes(index, [], { checkpoint: "c1" }));
    /** Where a read of the changes beginning now stands. */
    const atChanges = async (): Promise<ReadPosition> => {
      const at = await index().checkpoint("changes");
      return {
        source: index.source,
        stream: "changes",
        from: at.checkpoint,
        after: at.after,
      };
    };
    const first = await index().restart(await atChanges());
    await index().markRestart(index.source, "none");
    await apply(index, await relist(index, await records(["a"])));
    const afterRelist = await index().restart(await atChanges());
    expect({ first, afterRelist }).toStrictEqual({
      first: "first",
      afterRelist: "again",
    });
  });

  it("[newer] keeps a change read since the relist began over every later page of the relist that lists the record as it was", async () => {
    const index = freshSource();
    await listAll(index, [await records(["a", "b"])]);
    await apply(index, await changes(index, [], { checkpoint: "c1" }));
    await apply(
      index,
      await relist(index, await records(["b"]), { checkpoint: "r2" })
    );
    await apply(
      index,
      await changes(index, [await record("a", 2)], { checkpoint: "c2" })
    );
    // The vendor lists the record as it is, then, from an older snapshot,
    // as it was.
    const seenAsItIs = await apply(
      index,
      await relist(index, [await record("a", 2)], { checkpoint: "r3" })
    );
    const seenAsItWas = await apply(
      index,
      await relist(index, [await record("a", 1)])
    );
    expect({ seenAsItIs, seenAsItWas }).toStrictEqual({
      seenAsItIs: { changed: [], deleted: [] },
      seenAsItWas: { changed: [], deleted: [] },
    });
  });

  it("[newer] leaves out of a later page of the relist the records part of one a change deleted since it began", async () => {
    const index = freshSource();
    await listAll(index, [
      [await record("m1"), await part("m1/1", "m1"), await record("a")],
    ]);
    await apply(index, await changes(index, [], { checkpoint: "c1" }));
    await apply(
      index,
      await relist(index, await records(["a"]), { checkpoint: "r2" })
    );
    await apply(
      index,
      await changes(index, [], { deleted: ["m1"], checkpoint: "c2" })
    );
    // From an older snapshot: the message and its attachment as they were.
    const listedAsItWas = await apply(
      index,
      await relist(index, [await record("m1"), await part("m1/1", "m1")])
    );
    expect(listedAsItWas).toStrictEqual({ changed: [], deleted: [] });
  });

  it("[newer] leaves out of a later page of the relist the parts of a record a change deleted since it began, which the index never held", async () => {
    const index = freshSource();
    await listAll(index, [[await record("a")]]);
    await apply(index, await changes(index, [], { checkpoint: "c1" }));
    await apply(
      index,
      await relist(index, await records(["a"]), { checkpoint: "r2" })
    );
    // Made and deleted between two reads of the changes.
    await apply(
      index,
      await changes(index, [], { deleted: ["m1"], checkpoint: "c2" })
    );
    const listedAsItWas = await apply(
      index,
      await relist(index, [await record("m1"), await part("m1/1", "m1")])
    );
    expect(listedAsItWas).toStrictEqual({ changed: [], deleted: [] });
  });

  it("[newer] forgets at the relist's end a part it held as none's, whose record a change deleted since the relist began", async () => {
    const index = freshSource();
    // Written before the index kept what a record is part of.
    await listAll(index, [await records(["a", "m1", "m1/1"])]);
    await apply(index, await changes(index, [], { checkpoint: "c1" }));
    await apply(
      index,
      await relist(index, await records(["a"]), { checkpoint: "r2" })
    );
    // Core takes the attachment with its message; the index held it as
    // part of none.
    await apply(
      index,
      await changes(index, [], { deleted: ["m1"], checkpoint: "c2" })
    );
    const listedAsItWas = await apply(
      index,
      await relist(index, [await record("m1"), await part("m1/1", "m1")])
    );
    expect({
      listedAsItWas,
      deleted: await drainDeletions(index),
    }).toStrictEqual({
      listedAsItWas: { changed: [], deleted: [] },
      deleted: ["m1/1"],
    });
  });

  it("[newer] keeps a part a change moved to another record since the relist began, with that one, over the relist's", async () => {
    const index = freshSource();
    await listAll(index, [
      [
        await record("a"),
        await record("m1"),
        await record("m2"),
        await part("p", "m1"),
      ],
    ]);
    await apply(index, await changes(index, [], { checkpoint: "c1" }));
    await apply(
      index,
      await relist(index, await records(["a"]), { checkpoint: "r2" })
    );
    const moved = await part("p", "m2", 2);
    await apply(index, await changes(index, [moved], { checkpoint: "c2" }));
    await apply(
      index,
      await changes(index, [], { deleted: ["m1"], checkpoint: "c3" })
    );
    // From an older snapshot: p still part of m1.
    const listedAsItWas = await apply(
      index,
      await relist(index, [
        await record("m1"),
        await record("m2"),
        await part("p", "m1"),
      ])
    );
    const unseen = await drainDeletions(index);
    const m2Gone = await apply(
      index,
      await changes(index, [], { deleted: ["m2"], checkpoint: "c4" })
    );
    const back = await apply(
      index,
      await changes(index, [moved], { checkpoint: "c5" })
    );
    expect({ listedAsItWas, unseen, m2Gone, back }).toStrictEqual({
      listedAsItWas: { changed: [], deleted: [] },
      unseen: [],
      m2Gone: { changed: [], deleted: ["m2"] },
      back: { changed: ["p"], deleted: [] },
    });
  });

  it("[newer] takes a relist's version of a record a change wrote only before the relist began", async () => {
    const index = freshSource();
    await listAll(index, [await records(["a", "b"])]);
    await apply(
      index,
      await changes(index, [await record("a", 2)], { checkpoint: "c1" })
    );
    await apply(
      index,
      await relist(index, await records(["b"]), { checkpoint: "r2" })
    );
    // Changed since with no signal from the vendor: the relist's to tell.
    const relisted = await apply(
      index,
      await relist(index, [await record("a", 3)])
    );
    expect(relisted).toStrictEqual({ changed: ["a"], deleted: [] });
  });

  it("[empty] deletes nothing at the end of a relist a page of which left out a record it couldn't name", async () => {
    const index = freshSource();
    await listAll(index, [await records(["a", "b", "c"])]);
    await apply(index, await changes(index, [], { checkpoint: "c1" }));
    await apply(
      index,
      await relist(index, await records(["a"]), {
        checkpoint: "r2",
        whole: false,
      })
    );
    // Its last page whole, and c seen by neither.
    const last = await stage(index, await relist(index, await records(["b"])));
    expect(last.listedAt).toBeUndefined();
    expect(last.changed).toStrictEqual([]);
    expect(last.deleted).toStrictEqual([]);
    await index().commit(last.pageId);
    await expect(deletionsPage(index)).resolves.toBeNull();
  });

  it("[failures] counts a relist's failed read once, and none while its page core took waits for its commit, which then commits once", async () => {
    const index = freshSource();
    await listAll(index, [await records(["a"])]);
    await apply(index, await changes(index, [], { checkpoint: "c1" }));
    const failure = {
      kind: "failed",
      limit: 2,
      retryAt: 0,
      leaseEnds: 0,
    } as const;
    // The relist's first page staged, core taking it, its commit to come.
    const taken = await relist(index, await records(["a"]), {
      checkpoint: "r1",
    });
    const { pageId } = await stage(index, taken);
    const { relistTurn: turnWhileAwaited } = await index().standing();
    const whileAwaited = await index().relistFailed(
      await relistAt(index),
      failure
    );
    const { relistTurn: turnAfter } = await index().standing();
    const committed = await index().commit(pageId);
    const replayed = await index().commit(pageId);
    // The relist's next page fails.
    await apply(index, await changes(index, [], { checkpoint: "c2" }));
    const page = await relist(index, await records(["a"]), {
      checkpoint: "r2",
    });
    const at = await relistAt(index);
    const first = await index().relistFailed(at, failure);
    const again = await index().relistFailed(at, failure);
    const late = await index().stage(page);
    expect({
      turnWhileAwaited,
      whileAwaited,
      turnAfter,
      committed,
      replayed,
      first,
      again,
      late,
    }).toStrictEqual({
      turnWhileAwaited: true,
      whileAwaited: "stale",
      turnAfter: false,
      committed: "committed",
      replayed: "replayed",
      first: "counted",
      again: "stale",
      late: { outcome: "stale" },
    });
  });

  it("[failures] counts no failure of a relist read whose lease a later read's outlasts", async () => {
    const index = freshSource();
    await listAll(index, [await records(["a"])]);
    await apply(index, await changes(index, [], { checkpoint: "c1" }));
    await apply(
      index,
      await listing(index, await records(["a"]), {
        checkpoint: "p2",
        restart: true,
      })
    );
    // A page a read leased until 2 staged, left staged where the index no
    // longer stands once the listing is given up.
    await stage(index, {
      ...(await listing(index, await records(["a"]), { checkpoint: "p3" })),
      leaseEnds: 2,
    });
    await index().abandonListing(await here(index(), index.source));
    const failure = { kind: "failed", limit: 10, retryAt: 0 } as const;
    const outlasted = await index().relistFailed(await relistAt(index), {
      ...failure,
      leaseEnds: 1,
    });
    const own = await index().relistFailed(await relistAt(index), {
      ...failure,
      leaseEnds: 2,
    });
    expect({ outlasted, own }).toStrictEqual({
      outlasted: "stale",
      own: "counted",
    });
  });

  it("[failures] counts no relist failure where no relist may run, nor while a page of changes or of deletions waits for its commit, which then commits", async () => {
    const failure = {
      kind: "failed",
      limit: 1,
      retryAt: 0,
      leaseEnds: 0,
    } as const;
    // Nothing staged here ever: no state at all.
    const empty = freshSource();
    const nothing = await empty().relistFailed(await relistAt(empty), failure);
    // A listing under way, after one finished.
    const listingAgain = freshSource();
    await listAll(listingAgain, [await records(["a"])]);
    await apply(
      listingAgain,
      await listing(listingAgain, await records(["a"]), {
        checkpoint: "p2",
        restart: true,
      })
    );
    const duringListing = await listingAgain().relistFailed(
      await relistAt(listingAgain),
      failure
    );
    // A page of changes staged, core taking it, its commit to come.
    const index = freshSource();
    await listAll(index, [await records(["a"])]);
    await apply(index, await changes(index, [], { checkpoint: "c1" }));
    const { pageId } = await stage(
      index,
      await changes(index, [await record("a", 2)], { checkpoint: "c2" })
    );
    const awaiting = await index().relistFailed(await relistAt(index), failure);
    const committed = await index().commit(pageId);
    // A page of a finished relist's deletions staged, its commit to come.
    const relisted = freshSource();
    await listAll(relisted, [await records(["a", "b"])]);
    await apply(relisted, await changes(relisted, [], { checkpoint: "c1" }));
    await apply(relisted, await relist(relisted, await records(["a"])));
    const deletions = await deletionsPage(relisted);
    const deletionsAwaiting = await relisted().relistFailed(
      await relistAt(relisted),
      failure
    );
    const deletionsCommitted = await relisted().commit(deletions?.pageId ?? "");
    expect({
      nothing,
      duringListing,
      awaiting,
      committed,
      deletionsAwaiting,
      deletionsCommitted,
    }).toStrictEqual({
      nothing: "stale",
      duringListing: "stale",
      awaiting: "stale",
      committed: "committed",
      deletionsAwaiting: "stale",
      deletionsCommitted: "committed",
    });
  });

  it("[relist] is as before a relist's last commit or as after it, never between, wherever the object dies in it", async () => {
    const reference = await undisturbed(
      relistingSource,
      async ({ index, pageId }) => {
        await expect(index().commit(pageId)).resolves.toBe("committed");
      }
    );
    const runs = await killedFrom(
      1,
      relistingSource,
      async (instance, { pageId }) => await instance.commit(pageId),
      reference
    );
    expect(
      runs.filter(
        (run) =>
          run.startedAs !== "before" ||
          (run.wokeAs !== "before" && run.wokeAs !== "after")
      )
    ).toStrictEqual([]);
    expect(runs.length).toBeGreaterThan(2);
    expect(runs.at(-1)).toMatchObject({ ended: "answered", wokeAs: "after" });
  });
});
