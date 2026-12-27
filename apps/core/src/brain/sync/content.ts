import { connectorIsolateRequests } from "@grasp-os/runtime/connector";
import { log } from "@grasp-os/shared/log";
import { syncErrors } from "@grasp-os/shared/sync";
import type { SyncAbout, SyncContent } from "@grasp-os/shared/sync";

import { markerOf } from "./applying.ts";
import type { Applying, PageItem, PresentItem } from "./applying.ts";
import { spend } from "./budget.ts";
import type { Budget } from "./budget.ts";
import { apply, applyRemovals, changeReaders, rowsOf } from "./items.ts";
import type { BrainPage } from "./page.ts";
import { planOf, readerKeyOf, readersOf } from "./placement.ts";
import type { Plan, Routes } from "./placement.ts";
import type { Item } from "./rows.ts";

// A page's items with their content, which connect gives a read at a time.

/** A record's content as connect read it, and the version it read it at, where its connector says. */
interface ContentRead {
  about?: SyncAbout;
  content: SyncContent | null;
  version?: string;
  /** Changed while it was read: none read, `version` the one it changed to. */
  moved?: true;
  /** Access lost, even if the record itself hasn't changed. */
  unavailable?: true;
}

/**
 * The content of `ids`, records of `page` the Brain doesn't hold at their
 * version, as one read of connect's answers it (at most a request's worth
 * of IDs, and what fits in one answer), by ID: null for one with none
 * readable; one the answer leaves out is read by the next. Undefined
 * when connect holds one no longer (the page gone or replaced since it
 * was taken), refuses the read (its place un-picked, its connection
 * paused), or answered none of what was asked: the page waits for its
 * next delivery.
 */
const contentOf = async (
  env: Env,
  budget: Budget,
  page: BrainPage,
  ids: readonly string[]
): Promise<Map<string, ContentRead> | undefined> => {
  spend(budget, 1);
  let read: Awaited<ReturnType<Env["CONNECT"]["readSyncContent"]>>;
  try {
    read = await env.CONNECT.readSyncContent({
      connectionId: page.connectionId,
      type: page.type,
      place: page.place,
      ids: [...ids],
    });
  } catch (error) {
    // A place un-picked, or a connection paused, since the page was
    // read: connect refuses at once, before it stops the source.
    const code = syncErrors.codeOf(error);
    if (code === "sync.not_found" || code === "sync.inactive") {
      return undefined;
    }
    throw error;
  }
  // Connect holds every record of the page until core acks it: one not
  // held is of a page gone or replaced since this run took it.
  if (read.notHeld.length > 0) {
    return undefined;
  }
  const contents = new Map(
    read.contents.map(({ id, ...answer }) => [id, answer] as const)
  );
  return ids.some((id) => contents.has(id)) ? contents : undefined;
};

/** A version of whole digits, as one that only grows is written (`Taken.versions`). */
const wholeNumber = /^\d+$/u;

/** Whether version `a` comes before `b`, both whole numbers of a sync whose versions only grow. */
const before = (a: string, b: string): boolean =>
  wholeNumber.test(a) && wholeNumber.test(b) && BigInt(a) < BigInt(b);

/**
 * Only a stable read at the page's version can supply its readers' bytes.
 * An unversioned answer is valid for owner routing or an explicit null
 * (nothing readable). A moved read supplies no bytes even if it ended at
 * the requested version.
 *
 * Only a provably newer version can wait for its own page (`elsewhere`).
 * A different OneDrive eTag may still be behind the delta. Retry it like
 * a lagging read so, even after the wait, connect won't suppress the same
 * record on the next listing.
 */
const whereRead = (
  record: BrainPage["records"][number],
  read: ContentRead,
  routes: Routes,
  ordered: boolean
): "at" | "behind" | "elsewhere" => {
  if (read.moved !== true) {
    if (read.version === undefined) {
      return read.content === null || routes !== "readers" ? "at" : "behind";
    }
    if (read.version === record.version) {
      return "at";
    }
  }
  return ordered &&
    read.version !== undefined &&
    before(record.version, read.version)
    ? "elsewhere"
    : "behind";
};

/** A record of a declared sync's page as an item to apply, with `content`. */
const recordItem = (
  record: BrainPage["records"][number],
  read: ContentRead | null
): PresentItem => ({
  ...record,
  gone: false,
  content: read?.content ?? null,
  ...(read?.about === undefined ? {} : { about: read.about }),
});

/**
 * How long a page waits for content that may lag the version it names,
 * from when connect first put it in its outbox: Drive's answers lag its
 * change feed by seconds, if at all. Past it, the page goes on without
 * those items (`applyPageItems`), so one file never holds back the rest
 * of its source's pages.
 */
const behindWaitMs = 30 * 60_000;

/**
 * Applies one read of content, `contents`, of the records `asked`: each
 * answered, at the version the page names, with its content; at another,
 * with none, what the Brain holds of it left as it is (`withheld`). One
 * possibly behind the version named waits (`behind`), unless the page
 * has waited for it long enough (`waited`): then it is withheld too, and
 * given up (`givenUp`). Lost access removes the copy at once, even at
 * the same version. Both cases leave the record without a hash.
 */
const applyRead = async (
  applying: Applying,
  asked: BrainPage["records"],
  contents: ReadonlyMap<string, ContentRead>,
  {
    narrowed,
    ordered,
    waited,
  }: { narrowed: ReadonlySet<string>; ordered: boolean; waited: boolean }
): Promise<{ behind: string[]; givenUp: string[]; unavailable: string[] }> => {
  const items: PageItem[] = [];
  const withheld = new Set<string>();
  const behind: string[] = [];
  const givenUp: string[] = [];
  const unavailable: string[] = [];
  for (const record of asked) {
    const read = contents.get(record.id);
    if (read === undefined) {
      continue;
    }
    if (read.unavailable) {
      items.push({ gone: true, id: record.id });
      unavailable.push(record.id);
      continue;
    }
    const at = whereRead(record, read, applying.routes, ordered);
    if (at === "behind") {
      (waited ? givenUp : behind).push(record.id);
    }
    if (at === "behind" && !waited) {
      continue;
    }
    if (at !== "at") {
      withheld.add(record.id);
    }
    items.push(recordItem(record, at === "at" ? read : null));
  }
  await apply(applying, { items, narrowed, withheld });
  return { behind, givenUp, unavailable };
};

/**
 * Has connect commit `ids` of `page`, unavailable or given up on, with no hash
 * (connect's `withholdSyncRecords`), so the next page that names them,
 * the daily relist's at the latest, hands them again: a call for each
 * request's worth of IDs, as a content read takes. Whether it did; false
 * where connect holds the page no longer, withheld none of them, or
 * refuses (as `contentOf`): the page waits.
 */
const withholdRecords = async (
  { env, budget }: Applying,
  page: BrainPage,
  ids: readonly string[]
): Promise<boolean> => {
  for (let at = 0; at < ids.length; at += connectorIsolateRequests) {
    spend(budget, 1);
    try {
      // oxlint-disable-next-line no-await-in-loop -- a slice at a time
      await env.CONNECT.withholdSyncRecords({
        connectionId: page.connectionId,
        type: page.type,
        place: page.place,
        sequence: page.sequence,
        ids: ids.slice(at, at + connectorIsolateRequests),
      });
    } catch (error) {
      const code = syncErrors.codeOf(error);
      if (code === "sync.not_found" || code === "sync.inactive") {
        return false;
      }
      throw error;
    }
  }
  return true;
};

/** A named drop confirms presence but cannot confirm a personal file's readers. */
const narrowUnverified = async (
  applying: Applying,
  ids: readonly string[],
  rows: ReadonlyMap<string, Item>
): Promise<void> => {
  const { source } = applying;
  const readers = readersOf(
    source,
    source.account === null ? [] : [{ kind: "account", id: source.account }]
  );
  const plan: Plan = {
    store: "shared",
    readers: { kind: "readers", readers },
    readersKey: JSON.stringify(readers.map(readerKeyOf)),
  };
  for (const id of ids) {
    const row = rows.get(id);
    if (row?.store === "shared" && row.place === source.place) {
      // oxlint-disable-next-line no-await-in-loop -- narrow before any reads, within the budget
      await changeReaders(applying, row, null, plan);
    }
  }
};

/**
 * Applies `page`'s deletions and records through `applying`: first what
 * needs no content (what leaves the shared store or is read by fewer
 * there, its deletions, parts going with their item, and what the Brain
 * holds at the version named, where its readers put it, stamped with the
 * listing), then the rest a read of content at a time (`contentOf`), each
 * applied before the next is read, so a run that dies or runs out of
 * budget keeps what it applied, and the page's next delivery reads only
 * what is left. Content that may lag the version named in the vendor's
 * change feed isn't read again in this run:
 * the page waits, and connect hands it again a minute or more later
 * (its wait after a failed take), when only what is left is read; once
 * the page has waited `behindWaitMs`, it goes on without those items,
 * whose records connect commits with no hash (`withholdRecords`).
 * Whether all of it was applied; false where its content waits.
 */
export const applyPageItems = async (
  applying: Applying,
  page: BrainPage,
  ordered: boolean
): Promise<boolean> => {
  const { env, budget, source, routes } = applying;
  const byReaders = source.personId !== null && routes === "readers";
  const unverified = byReaders ? page.kept : [];
  const rows = await rowsOf(applying, [
    ...page.records.map(({ id }) => id),
    ...unverified,
  ]);
  if (unverified.length > 0) {
    await narrowUnverified(applying, unverified, rows);
  }
  const held: BrainPage["records"] = [];
  let left: BrainPage["records"] = [];
  for (const record of page.records) {
    const row = rows.get(record.id);
    // Held only where it is at that version and where its readers now put
    // it: a file shared or un-shared since is read again, to cross to the
    // store it now goes to.
    const kept =
      row !== undefined &&
      row.store !== null &&
      row.store === planOf(source, routes, recordItem(record, null)).store &&
      // oxlint-disable-next-line no-await-in-loop -- a hash each, no call
      row.marker === (await markerOf(record));
    (kept ? held : left).push(record);
  }
  // What the shared store holds of the rest: out of it, or read by fewer,
  // before any content is read (`applyRemovals`), so who lost a file's
  // sharing never waits on a read of its content, nor on one that fails.
  // Only a person's own source routes by readers: a shared connection's
  // place keeps its group, whatever a version says (`planOf`).
  const narrowed = byReaders
    ? left.filter(({ id }) => rows.get(id)?.store === "shared")
    : [];
  if (narrowed.length > 0) {
    await applyRemovals(
      applying,
      {
        items: narrowed.map((record) => recordItem(record, null)),
      },
      rows,
      { out: [] }
    );
  }
  const narrowedIds = new Set(narrowed.map(({ id }) => id));
  if (page.deleted.length + held.length > 0) {
    await apply(applying, {
      items: [
        ...page.deleted.map((id) => ({ gone: true as const, id })),
        ...held.map((record) => recordItem(record, null)),
      ],
    });
  }
  const waited = applying.readAt.getTime() - page.createdAt >= behindWaitMs;
  const behind: string[] = [];
  const givenUp: string[] = [];
  const unavailable: string[] = [];
  while (left.length > 0) {
    const asked = left.slice(0, connectorIsolateRequests);
    // oxlint-disable-next-line no-await-in-loop -- a read at a time, applied before the next
    const contents = await contentOf(
      env,
      budget,
      page,
      asked.map(({ id }) => id)
    );
    if (contents === undefined) {
      return false;
    }
    // oxlint-disable-next-line no-await-in-loop -- a read at a time, applied before the next
    const read = await applyRead(applying, asked, contents, {
      narrowed: narrowedIds,
      ordered,
      waited,
    });
    behind.push(...read.behind);
    givenUp.push(...read.givenUp);
    unavailable.push(...read.unavailable);
    left = left.filter(({ id }) => !contents.has(id));
  }
  if (givenUp.length > 0) {
    log.warn("brain.sync.content_behind_given_up", {
      connectionId: page.connectionId,
      items: givenUp.length,
    });
  }
  if (!(await withholdRecords(applying, page, [...givenUp, ...unavailable]))) {
    return false;
  }
  if (behind.length > 0) {
    log.warn("brain.sync.content_behind", {
      connectionId: page.connectionId,
      items: behind.length,
    });
  }
  return behind.length === 0;
};
