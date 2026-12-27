// The list of sources (listing.ts): the reader's own pages in order, and
// what a page costs. Held by cost as version-change-cost.test.ts is: the
// rows the store's SQL reads must stay flat as the reader's sources grow,
// or one person's "load more" holds up everyone's searches.
import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { ListedSource } from "../src/contract.ts";
import { audience, readerOf } from "./entity-helpers.ts";
import { countRowsRead } from "./rows-read.ts";

const reader = readerOf("ada", "sales", "support");

/** The shared store, from empty storage. */
const emptyStore = async () => {
  await reset();
  return env.BRAIN_STORE.getByName("brain");
};

type Store = Awaited<ReturnType<typeof emptyStore>>;

const add = async (stub: Store, source: string, group: string) => {
  await stub.addSource({
    source,
    change: crypto.randomUUID(),
    text: `About ${source}`,
    access: audience(group),
  });
};

/** Sources `from` up to `until`, each group's in turn: `doc:000`, `doc:001`. */
const addMany = async (stub: Store, from: number, until: number) => {
  const groups = ["sales", "support", "finance"];
  for (let index = from; index < until; index += 1) {
    const source = `doc:${String(index).padStart(3, "0")}`;
    // oxlint-disable-next-line no-await-in-loop -- one after another, so newest last
    await add(stub, source, groups[index % groups.length] ?? "sales");
  }
};

/** The page of `limit` that starts after `last`, or the first. */
const pageAfter = async (
  stub: Store,
  last: ListedSource | undefined,
  limit: number
) =>
  await stub.listSources({
    reader,
    prefixes: ["doc:"],
    after: last && { addedAt: last.addedAt, source: last.source },
    limit,
  });

/** Every page of `limit`, from the newest on. */
const pagesOf = async (stub: Store, limit: number): Promise<string[][]> => {
  const pages: string[][] = [];
  let last: ListedSource | undefined;
  let more = true;
  while (more) {
    // oxlint-disable-next-line no-await-in-loop -- each page starts where the last ended
    const page = await pageAfter(stub, last, limit);
    pages.push(page.sources.map(({ source }) => source));
    last = page.sources.at(-1);
    ({ more } = page);
  }
  return pages;
};

describe("the list of sources", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("pages through what every set of readers holds, newest first, then by key", async () => {
    const stub = await emptyStore();
    // Moments shared within and across sets, by more than a page holds.
    vi.useFakeTimers({ toFake: ["Date"] });
    await addMany(stub, 4, 8);
    vi.setSystemTime(Date.now() + 1000);
    await addMany(stub, 0, 4);
    vi.setSystemTime(Date.now() + 1000);
    await addMany(stub, 8, 16);
    await add(stub, "mail:1", "sales");

    // Finance's (002, 005, 008, 011, 014) are never listed.
    const pages = await pagesOf(stub, 1);
    expect(pages.flat()).toStrictEqual([
      "doc:015",
      "doc:013",
      "doc:012",
      "doc:010",
      "doc:009",
      "doc:003",
      "doc:001",
      "doc:000",
      "doc:007",
      "doc:006",
      "doc:004",
    ]);
  });

  it("reads a page's worth, however many sources the reader may read", async () => {
    const stub = await emptyStore();
    const rowsReadBy = await countRowsRead(stub);
    await addMany(stub, 0, 30);
    const few = await rowsReadBy(
      async () => await pageAfter(stub, undefined, 5)
    );
    await addMany(stub, 30, 150);
    const many = await rowsReadBy(
      async () => await pageAfter(stub, undefined, 5)
    );
    const { sources } = await pageAfter(stub, undefined, 50);
    const deep = await rowsReadBy(
      async () => await pageAfter(stub, sources.at(-1), 5)
    );

    // An index seek may read a row or so more as its tree grows deeper.
    expect(Math.max(many, deep)).toBeLessThanOrEqual(few + 8);
  });
});
