import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { recordHash, syncIndex } from "../src/sync-index.ts";
import type {
  CommitOutcome,
  IndexedRecord,
  IndexPage,
  IndexSource,
  SyncIndex,
} from "../src/sync-index.ts";

// Each sync source's index (src/sync-index.ts), through its own interface:
// a page changes nothing until it is committed, a listing finishes only on
// its last committed page, and a commit is all or nothing, however the
// object dies.

type Index = () => DurableObjectStub<SyncIndex>;

let sources = 0;

/** A source of its own for each test, and a fresh stub of it for each call. */
const freshSource = (): Index => {
  sources += 1;
  const source: IndexSource = {
    connectionId: `connection-${sources}`,
    feed: "files",
    place: "own",
  };
  return () => syncIndex(env, source);
};

const record = async (id: string, version = 1): Promise<IndexedRecord> => ({
  id,
  hash: await recordHash({ id, version }),
});

const records = async (
  ids: readonly string[],
  version = 1
): Promise<IndexedRecord[]> =>
  await Promise.all(ids.map(async (id) => await record(id, version)));

const listing = (
  pageRecords: IndexedRecord[],
  hasMore: boolean,
  {
    checkpoint = null,
    restart = false,
  }: { checkpoint?: string | null; restart?: boolean } = {}
): IndexPage => ({
  stream: "listing",
  records: pageRecords,
  deleted: [],
  checkpoint,
  hasMore,
  restart,
});

const changes = (
  pageRecords: IndexedRecord[],
  deleted: string[] = [],
  checkpoint: string | null = "delta"
): IndexPage => ({
  stream: "changes",
  records: pageRecords,
  deleted,
  checkpoint,
  hasMore: false,
});

/** Stages `page` and commits it, as the caller does once core took it. */
const apply = async (
  index: Index,
  page: IndexPage
): Promise<{ changed: string[]; deleted: string[] }> => {
  const { pageId, changed, deleted } = await index().stage(page);
  await expect(index().commit(pageId)).resolves.toBe("committed");
  return { changed, deleted };
};

/** Applies `pages` one after the other, as a sync reads them. */
const applyInOrder = async (
  index: Index,
  pages: readonly IndexPage[]
): Promise<void> => {
  for (const page of pages) {
    // oxlint-disable-next-line no-await-in-loop -- a sync's pages commit in order
    await apply(index, page);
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

/** Every deletion the index hands out, a page at a time, each committed. */
const drainDeletions = async (
  index: Index,
  drained: readonly string[] = []
): Promise<string[]> => {
  const page = await index().nextDeletions();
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
];

const uuidPattern =
  /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/u;

/** A stored value, `pageId` written as `<page>` and any other page's ID as `<earlier page>`. */
const comparable = (value: unknown, pageId: string): unknown => {
  if (value === pageId) {
    return "<page>";
  }
  if (typeof value === "string" && uuidPattern.test(value)) {
    return "<earlier page>";
  }
  return value;
};

/**
 * Everything the object stores, read straight from its SQLite, with page
 * IDs written so that two sources' contents compare (`comparable`).
 */
const contents = async (
  stub: DurableObjectStub<SyncIndex>,
  pageId: string
): Promise<string> =>
  await runInDurableObject(stub, (_instance, state) =>
    JSON.stringify(
      tables.map((table) =>
        state.storage.sql
          .exec(`SELECT * FROM ${table} ORDER BY 1`)
          .toArray()
          .map((row) =>
            Object.entries(row).map(([key, value]) => [
              key,
              comparable(value, pageId),
            ])
          )
      )
    )
  );

/** Restarts the object, as a deploy or a crash does: what is in flight fails. */
const restart = async (stub: DurableObjectStub<SyncIndex>): Promise<void> => {
  await runInDurableObject(stub, (_instance, state) => {
    state.abort("Restarted by the test");
  }).catch(() => {
    // Aborting fails the call that aborted: that is the restart.
  });
};

/**
 * Commits `pageId` in the object itself, killing the object as its
 * `at`-th SQL statement starts. Whether it died, or the commit ran fewer
 * statements than that and answered.
 */
const commitDyingAt = async (
  stub: DurableObjectStub<SyncIndex>,
  pageId: string,
  at: number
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
        state.abort("Killed mid-commit by the test");
      }
      return exec(query, ...bindings);
    };
    await instance.commit(pageId);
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
  await apply(index, listing(await records(["a", "b", "c"]), false));
  await apply(
    index,
    listing(await records(["a"]), true, { checkpoint: "page-2" })
  );
  const { pageId } = await index().stage(
    listing([await record("b", 2), await record("d")], false)
  );
  return { index, pageId };
};

/** Which of a source's contents `now` is: as before its commit, as after it, or neither. */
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
  commitThen: CommitOutcome;
  endedAs: string;
}

/**
 * Kills a fresh finishing source's commit at its `at`-th statement, or,
 * when it has fewer, restarts the object once the commit answered; then
 * wakes it and commits the page again. Then the next statement, until the
 * commit answers.
 */
const killedFrom = async (
  at: number,
  reference: { before: string; after: string },
  runs: readonly KilledRun[] = []
): Promise<KilledRun[]> => {
  const { index, pageId } = await finishingSource();
  const startedAs = stateOf(await contents(index(), pageId), reference);
  const ended = await commitDyingAt(index(), pageId, at);
  if (ended === "answered") {
    await restart(index());
  }
  const wokeAs = stateOf(await contents(index(), pageId), reference);
  const commitThen = await index().commit(pageId);
  const endedAs = stateOf(await contents(index(), pageId), reference);
  const all = [...runs, { startedAs, ended, wokeAs, commitThen, endedAs }];
  return ended === "answered" ? all : await killedFrom(at + 1, reference, all);
};

/** The scale test's record ids, in order. */
const scaleId = (n: number): string => `record-${String(n).padStart(6, "0")}`;

describe("a sync source's index", () => {
  it("changes nothing until a page is committed, and a new stage replaces the one before", async () => {
    const index = freshSource();
    const page = listing(await records(["a", "b"]), false, {
      checkpoint: "next",
    });
    const first = await index().stage(page);
    const second = await index().stage(page);
    expect([first, second]).toStrictEqual([
      { pageId: first.pageId, changed: ["a", "b"], deleted: [] },
      { pageId: second.pageId, changed: ["a", "b"], deleted: [] },
    ]);
    expect(second.pageId).not.toBe(first.pageId);
    await expect(
      Promise.all([index().checkpoint("listing"), index().nextDeletions()])
    ).resolves.toStrictEqual([null, null]);
    // Only the page staged last commits.
    await expect(
      commitEach(index, [first.pageId, second.pageId])
    ).resolves.toStrictEqual(["stale", "committed"]);
  });

  it("reports a new or changed record, never an unchanged one", async () => {
    const index = freshSource();
    await apply(index, listing(await records(["a", "b"]), false));
    const page = changes([
      await record("a"),
      await record("b", 2),
      await record("c"),
    ]);
    await expect(apply(index, page)).resolves.toStrictEqual({
      changed: ["b", "c"],
      deleted: [],
    });
    await expect(index().checkpoint("changes")).resolves.toBe("delta");
    // As committed, nothing of it is news again.
    await expect(index().stage(page)).resolves.toMatchObject({
      changed: [],
      deleted: [],
    });
  });

  it("reports a deletion the vendor names only for a record core has", async () => {
    const index = freshSource();
    await apply(index, listing(await records(["a", "b"]), false));
    // An id both changed and deleted on one page is deleted.
    await expect(
      apply(index, changes([await record("b", 2)], ["a", "b", "never-seen"]))
    ).resolves.toStrictEqual({ changed: [], deleted: ["a", "b"] });
    await expect(
      apply(index, changes(await records(["a"])))
    ).resolves.toStrictEqual({ changed: ["a"], deleted: [] });
  });

  it("tombstones exactly what a finished listing didn't see, and nothing a change brought meanwhile", async () => {
    const index = freshSource();
    await apply(
      index,
      listing(await records(["a", "b"]), true, { checkpoint: "page-2" })
    );
    await expect(index().checkpoint("listing")).resolves.toBe("page-2");
    await apply(index, listing(await records(["c", "d"]), false));
    await expect(
      Promise.all([index().checkpoint("listing"), index().nextDeletions()])
    ).resolves.toStrictEqual([null, null]);

    // The next listing sees a and c; e comes as a change while it runs.
    await apply(
      index,
      listing(await records(["a"]), true, { checkpoint: "page-2" })
    );
    await apply(index, changes(await records(["e"])));
    await expect(index().nextDeletions()).resolves.toBeNull();
    await apply(index, listing(await records(["c"]), false));
    await expect(drainDeletions(index)).resolves.toStrictEqual(["b", "d"]);
    // What is left is what was seen: none of it is news.
    await expect(
      index().stage(changes(await records(["a", "c", "e"])))
    ).resolves.toMatchObject({ changed: [] });
  });

  it("never finishes a listing on a page that failed or restarted it", async () => {
    const index = freshSource();
    await apply(index, listing(await records(["a", "b", "c"]), false));
    await apply(
      index,
      listing(await records(["a"]), true, { checkpoint: "page-2" })
    );
    // The last page is staged, but core never takes it: it is never
    // committed, and the listing stays open where it was.
    await index().stage(listing([], false));
    await expect(
      Promise.all([index().nextDeletions(), index().checkpoint("listing")])
    ).resolves.toStrictEqual([null, "page-2"]);

    // The vendor dropped its cursor: the listing restarts, keeping what
    // the old one saw, even on a page with nothing after it.
    await apply(
      index,
      listing(await records(["b"]), false, {
        checkpoint: "restarted-2",
        restart: true,
      })
    );
    await expect(
      Promise.all([index().nextDeletions(), index().checkpoint("listing")])
    ).resolves.toStrictEqual([null, "restarted-2"]);
    // Only the restarted listing's own last page finishes it: a, seen by
    // the old listing alone, is deleted.
    await apply(index, listing(await records(["c"]), false));
    await expect(drainDeletions(index)).resolves.toStrictEqual(["a"]);
  });

  it("hands deletions out a page at a time, each leaving only on its commit, once", async () => {
    const index = freshSource();
    const ids = Array.from(
      { length: 150 },
      (_, n) => `r${String(n).padStart(3, "0")}`
    );
    await apply(index, listing(await records(ids), false));
    await apply(index, listing([], false));

    const first = await index().nextDeletions();
    const again = await index().nextDeletions();
    // Not committed, the same ids go out again, on a page of its own.
    expect([first?.deleted, again?.deleted]).toStrictEqual([
      ids.slice(0, 100),
      ids.slice(0, 100),
    ]);
    await expect(
      commitEach(index, [first?.pageId ?? "", again?.pageId ?? ""])
    ).resolves.toStrictEqual(["stale", "committed"]);
    await expect(drainDeletions(index)).resolves.toStrictEqual(ids.slice(100));
    await expect(index().nextDeletions()).resolves.toBeNull();
  });

  it("no longer deletes a record that comes back before its deletion went out", async () => {
    const index = freshSource();
    await apply(index, listing(await records(["a", "b"]), false));
    await apply(index, listing([], false));
    await expect(
      apply(index, changes(await records(["a"])))
    ).resolves.toStrictEqual({ changed: ["a"], deleted: [] });
    await expect(drainDeletions(index)).resolves.toStrictEqual(["b"]);
  });

  it("answers a commit sent again as made, and changes nothing", async () => {
    const index = freshSource();
    const { pageId } = await index().stage(
      listing(await records(["a"]), false)
    );
    await expect(commitEach(index, [pageId, pageId])).resolves.toStrictEqual([
      "committed",
      "replayed",
    ]);
    // Still so with another page staged since, which it leaves staged.
    const next = await index().stage(changes(await records(["a", "b"])));
    expect(next.changed).toStrictEqual(["b"]);
    await expect(
      commitEach(index, [pageId, next.pageId])
    ).resolves.toStrictEqual(["replayed", "committed"]);
  });

  it("refuses to commit a page that isn't staged, and changes nothing", async () => {
    const index = freshSource();
    const older = await index().stage(listing(await records(["a"]), false));
    const newer = await index().stage(
      listing(await records(["a", "b"]), false)
    );
    // The newer page is still staged after the refusals, and still news.
    await expect(
      commitEach(index, [
        older.pageId,
        "not-a-page",
        newer.pageId,
        older.pageId,
      ])
    ).resolves.toStrictEqual(["stale", "stale", "committed", "stale"]);
    await expect(
      index().stage(changes(await records(["a", "b"])))
    ).resolves.toMatchObject({ changed: [] });
  });

  it("erases everything it holds", async () => {
    const index = freshSource();
    await apply(
      index,
      listing(await records(["a", "b"]), true, { checkpoint: "page-2" })
    );
    await apply(index, changes(await records(["c"])));
    await apply(index, listing([], false));
    await apply(index, listing([], false));
    await index().stage(changes(await records(["d"])));
    await index().erase();

    await expect(
      runInDurableObject(index(), (_instance, state) =>
        state.storage.sql
          .exec<{ name: string }>(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'"
          )
          .toArray()
      )
    ).resolves.toStrictEqual([]);
    // Used again, it starts from nothing.
    await expect(
      Promise.all([index().checkpoint("changes"), index().nextDeletions()])
    ).resolves.toStrictEqual([null, null]);
    await expect(
      index().stage(changes(await records(["a"])))
    ).resolves.toMatchObject({ changed: ["a"] });
  });

  it("keeps a staged page across a restart between stage and commit", async () => {
    const index = freshSource();
    await apply(index, listing(await records(["a"]), false));
    const staged = await index().stage(
      changes([await record("a", 2)], [], "after")
    );
    await restart(index());
    // Nothing of it was applied: staged again, it is the same news.
    await expect(index().checkpoint("changes")).resolves.toBeNull();
    const again = await index().stage(
      changes([await record("a", 2)], [], "after")
    );
    expect(again.changed).toStrictEqual(staged.changed);
    await restart(index());
    await expect(index().commit(again.pageId)).resolves.toBe("committed");
    await expect(index().checkpoint("changes")).resolves.toBe("after");
    await expect(
      index().stage(changes([await record("a", 2)]))
    ).resolves.toMatchObject({ changed: [] });
  });

  it("is as before a commit or as after it, never between, wherever the object dies in it", async () => {
    const undisturbed = await finishingSource();
    const before = await contents(undisturbed.index(), undisturbed.pageId);
    await expect(undisturbed.index().commit(undisturbed.pageId)).resolves.toBe(
      "committed"
    );
    const after = await contents(undisturbed.index(), undisturbed.pageId);
    expect(after).not.toBe(before);

    // Killed at each statement of the commit in turn, and last, restarted
    // once it answered. (Killed after its last statement but before its
    // answer left, the object answers nothing and keeps nothing: the
    // answer waits for the write to be durable.) Each time it woke as
    // before, the page still to commit, or as after, the commit made.
    const runs = await killedFrom(1, { before, after });
    expect(
      runs.filter(
        (run) =>
          run.startedAs !== "before" ||
          run.endedAs !== "after" ||
          !(
            (run.wokeAs === "before" && run.commitThen === "committed") ||
            (run.wokeAs === "after" && run.commitThen === "replayed")
          )
      )
    ).toStrictEqual([]);
    expect(runs.length).toBeGreaterThan(2);
    expect(runs.at(-1)).toMatchObject({
      ended: "answered",
      wokeAs: "after",
      commitThen: "replayed",
    });
  });

  it("finishes a listing of 20,000 ids that drops half of them", async () => {
    const index = freshSource();
    const pages = 200;
    const perPage = 100;
    const page = (from: number, step: number): IndexedRecord[] =>
      Array.from({ length: perPage }, (_, n) => ({
        id: scaleId(from + n * step),
        hash: "first",
      }));
    const started = Date.now();
    await applyInOrder(
      index,
      Array.from({ length: pages }, (_, p) =>
        listing(page(p * perPage, 1), p < pages - 1, {
          checkpoint: `page-${p + 1}`,
        })
      )
    );
    const listed = Date.now();
    // The next listing sees every other id.
    await applyInOrder(
      index,
      Array.from({ length: pages / 2 }, (_, p) =>
        listing(page(p * perPage * 2, 2), p < pages / 2 - 1, {
          checkpoint: `page-${p + 1}`,
        })
      )
    );
    const relisted = Date.now();
    const deleted = await drainDeletions(index);
    const drained = Date.now();
    expect(deleted).toHaveLength((pages * perPage) / 2);
    expect(deleted.slice(0, 3)).toStrictEqual([
      scaleId(1),
      scaleId(3),
      scaleId(5),
    ]);
    console.info(
      `sync-index scale: ${pages} pages of ${perPage} listed in ${listed - started} ms, half of them listed again and the listing finished in ${relisted - listed} ms, ${deleted.length} deletions handed out and committed in ${drained - relisted} ms`
    );
  });
});
