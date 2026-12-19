import { connectorIsolateRequests } from "@grasp-os/runtime/connector";
import { auditActorSchema, createAuditEvent } from "@grasp-os/shared/audit";
import type { AuditActor, AuditEvent } from "@grasp-os/shared/audit";
import type { BrainSyncConnection } from "@grasp-os/shared/brain-report";
import { brainSourceErrors } from "@grasp-os/shared/brain-sources";
import {
  brainConnectionsMax,
  brainDeltaConnectionsMax,
  brainDroppedMax,
  brainPagePartSchema,
  compareBrainConnections,
  connectorEventsTakeMax,
} from "@grasp-os/shared/connect";
import type {
  BrainPagePart,
  BrainSourcesHeld,
  BrainSyncPlaces,
  BrainSyncState,
  OutboxedConnectorEvent,
} from "@grasp-os/shared/connect";
import { withinTime } from "@grasp-os/shared/deadline";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { errorFields, errorName, log } from "@grasp-os/shared/log";
import {
  sourceReaderSchema,
  relistDueAt,
  readerProofMaxAgeMs,
} from "@grasp-os/shared/source-readers";
import type { SourceReader } from "@grasp-os/shared/source-readers";
import {
  syncErrors,
  syncFeedSchema,
  syncItemSchema,
} from "@grasp-os/shared/sync";
import type {
  PersonalConnection,
  SyncAbout,
  SyncContent,
  SyncItem,
  SyncReader,
} from "@grasp-os/shared/sync";
import { uploadTypes } from "@grasp-os/shared/uploads";
import type { UploadMediaType } from "@grasp-os/shared/uploads";
import { connectorEventSchema } from "@grasp-os/shared/workflows";
import { clockLeaseMs, clockPeriods } from "@grasp-os/workerflow/clock";
import { and, asc, eq, gt, isNotNull, lt, sql } from "drizzle-orm";
import type { SQL, SQLWrapper } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import type {
  SQLiteTable,
  SQLiteUpdateSetSource,
} from "drizzle-orm/sqlite-core";
import { z } from "zod";

import {
  auditedBatch,
  outboxedEventWhere,
  uuidFromHash,
} from "./audit-outbox.ts";
import { providerIds, signInConfig } from "./auth/config.ts";
import { mayAct, memberMayAct } from "./auth/membership-sql.ts";
import {
  addSource,
  changeSourceReaders,
  eraseOwnGroup,
  eraseSource,
  eventsPerAddMax,
  principalMaxLength,
  recordEvents,
  sourceTextProblem,
  sourceKeyOf,
} from "./brain.ts";
import type { ObservedStep, SourceReaders, SourceRef } from "./brain.ts";
import {
  accounts,
  brainSyncDisconnects,
  brainSyncItems,
  brainSyncPicks,
  brainSyncSequences,
  brainSyncSources,
  connectionAudiences,
  connectionBrainErasures,
  homeBriefDue,
  notifications,
  personErasures,
  users,
} from "./db/core/schema.ts";
import { inList } from "./db/d1.ts";
import { insertWhere } from "./db/insert-where.ts";
import type { InsertedRow } from "./db/insert-where.ts";
import { workspace } from "./durable-objects.ts";
import { ExtractorUnavailableError, localExtractor } from "./files/extract.ts";
import { hasMailHistory, mailBodyMax } from "./home-mail-text.ts";
import { nativeBrainSyncs } from "./native-tool-classes.gen.ts";
import { personalWorkspaceId } from "./personal-workspace.ts";
import { brainCallsPerTick } from "./shared-reads.ts";
import { erasureBegan, inDomains, plainPrincipalOf } from "./source-readers.ts";

// Connect reads each connector's sync and owns its cursor. Core applies
// pages from the Brain's outbox lane, then acknowledges the page. A
// source is a connection, feed and place. A whole account has place '',
// a listed mailbox folder or picked shared drive has its provider ID.
// - Each item is a Brain source under `sync:`, keyed by its connection,
//   a generation, and a hash of its sync and the provider's ID
//   (`keyOf`): the generation goes up each time the item leaves the
//   Brain, so an erased key is never added to again. Each version's
//   change key is the item's change marker with its readers and its
//   text, so reading a page again adds nothing twice. Every add and
//   every change of readers carries when core read the page (`readAt`),
//   never the item's own `changedAt`, which a change of sharing doesn't
//   move: a run that lost its lease and lands late is refused as older.
// - Where it goes: mail and events, and a file only its owner may read
//   (or whose readers couldn't be read whole), to the owner's own store,
//   in the connection's group; any other file to the shared store, read
//   by exactly its readers (`readersOf`). A file that crosses is erased
//   where it was, then added where it goes, under its next key.
// - A shared connection has no owner: everything of a place picked on it
//   goes to the shared store for that place's group, whatever its own
//   readers say (none are read), so never to whoever connected it. Core
//   puts a reader in the place's group only beside the connection's own,
//   which its audience holds (GRA-1831), and only while the place
//   is picked (brain.ts `withConnections`). So an un-pick hides the
//   place in one statement (`hideUnpickedPlaces`), before the admin's
//   save answers; the clock then erases it (`completeDroppedPlaces`), as
//   it erases every place of a connection whose records an admin erases
//   (`dropErasedPlaces`). Nothing is read or kept while the audience is
//   nobody, an erasure of the connection's records is under way, or a
//   disconnect closed it. It records no steps: no one person made them.
// - A page is applied in order: what went away, what lost the shared
//   store, and every change of readers (the narrowings) first, then the
//   adds, then the sequence in one batch with the page's audit event.
//   A page that fails, is throttled or runs out of budget part-way is
//   delivered again: what was done is in each item's row
//   and is not done again.
// - A disconnect closes the connection for the sync before connect's
//   event leaves its outbox (`closeSyncOfDisconnect`): the owner's own
//   group is erased at once, and every key the shared store was given is
//   erased by the clock, a page at a time (`stepSyncErasure`). A key is
//   named here before the Brain is given it, in a statement that refuses
//   a closed connection, so nothing added after the close escapes.
// - Cost: one run spends at most a stated share of the platform's
//   subrequest limit (`syncCallsPerTick`), each call charged before it is
//   made; sources take turns by when they are due, and one that fails or
//   is throttled waits while the others go on.
// - The audit log gets counts per page and connection, never an item's
//   ID, title or readers.

/**
 * Most subrequests one run of the clock spends on Brain sync: the same
 * as the shared store's erasures (shared-reads.ts `brainCallsPerTick`,
 * which states the limit the admin sets and how the share is sized).
 * What is left waits for the next run.
 */
export const syncCallsPerTick = brainCallsPerTick;

/**
 * How long a run holds a source: the clock's own lease on a task, past
 * which it may start the task again (@grasp-os/workerflow/clock), so a
 * run that outlives it finds its source claimed and stops.
 */
const leaseMs = clockLeaseMs;

/**
 * When a source with nothing more, or one that failed, is read again: at
 * the clock's next run, its period.
 */
const pollMs = clockPeriods.minute;

/** Connect schedules all reads. Core never schedules a source itself. */
const never = new Date(8_640_000_000_000_000);

/** A page of keys erased at once after a disconnect, or at a listing's end. */
const erasedPerPage = 100;

/** What one run may still spend: subrequests, each charged before it is made. */
export interface Budget {
  left: number;
}

/**
 * Why a run stopped a page part-way: its budget was spent (`budget`, the
 * rest waits for the next run), or it no longer holds its source
 * (`lost`: another run claimed it, or a disconnect closed it).
 */
class SyncStoppedError extends Error {
  readonly why: "budget" | "lost";

  constructor(why: "budget" | "lost") {
    super(
      why === "budget"
        ? "This run's budget for the sync is spent"
        : "The sync run no longer holds its source"
    );
    this.name = "SyncStoppedError";
    this.why = why;
  }
}

/** Whether `error` stopped a page for `why`. */
const stoppedFor = (error: unknown, why: SyncStoppedError["why"]): boolean =>
  error instanceof SyncStoppedError && error.why === why;

/** Takes `calls` from `budget`, or throws when it hasn't that many left. */
const spend = (budget: Budget, calls: number): void => {
  if (budget.left < calls) {
    budget.left = 0;
    throw new SyncStoppedError("budget");
  }
  budget.left -= calls;
};

/** Core's database, as `drizzle` makes it. */
type Database = DrizzleD1Database & { $client: D1Database };

/** Core's database for reading, and for batches of fenced statements (`writesOf`): it writes nothing itself. */
type Reads = Pick<Database, "select" | "batch">;

/**
 * Work a writer took, and the token it took it with: the lease
 * (`lease_id`) on the row of a source, for a page of it (`dropped`
 * false: `takeBrainSource`) or for the erase of a place no longer
 * listed (`dropped` true: `takeDroppedPlace`), or on the row of a
 * disconnect, for its erase (`takeErasure`). A token is new each time the
 * work is taken, and the work changes it whenever it changes hands or
 * meaning: a new lease, a drop (`hideUnpickedPlaces`), a disconnect
 * (its sources' rows gone).
 */
type Work =
  | {
      readonly db: Database;
      readonly token: string;
      readonly connectionId: string;
      readonly feed: string;
      readonly place: string;
      readonly dropped: boolean;
    }
  | {
      readonly db: Database;
      readonly token: string;
      readonly erasure: string;
    };

/** That `work` is still the writer's, as the token it took it with says, as SQL. */
const fenceOf = (work: Work): SQL =>
  "erasure" in work
    ? sql`EXISTS (SELECT 1 FROM ${brainSyncDisconnects} AS fence WHERE fence.connection_id = ${work.erasure} AND fence.lease_id = ${work.token} AND fence.erasing = 1)`
    : sql`EXISTS (SELECT 1 FROM ${brainSyncSources} AS fence WHERE fence.connection_id = ${work.connectionId} AND fence.feed = ${work.feed} AND fence.place = ${work.place} AND fence.lease_id = ${work.token} AND fence.dropped = ${work.dropped ? 1 : 0})`;

/**
 * The one way a writer of the sync writes, every statement fenced by its
 * work's token in the statement itself (`fenceOf`): once the work has
 * changed hands or meaning, each matches nothing, and the writer stops at
 * the first that a check of its own finds wrote nothing (`heldAfter`).
 * Only taking a lease, changing the places a connection reads and closing
 * the connection on disconnect can change the work itself.
 */
const writesOf = (work: Work) => {
  const { db } = work;
  const fence = fenceOf(work);
  return {
    update: <T extends SQLiteTable>(
      table: T,
      set: SQLiteUpdateSetSource<T>,
      where: SQL
    ) =>
      db
        .update(table)
        .set(set)
        .where(sql`(${where}) AND ${fence}`),
    delete: <T extends SQLiteTable>(table: T, where: SQL) =>
      db.delete(table).where(sql`(${where}) AND ${fence}`),
    /** `row` into `table`, `WHERE (where) AND fence` (`insertWhere`). */
    insert: <T extends SQLiteTable>(
      table: T,
      row: InsertedRow<T>,
      where: SQL = sql`1 = 1`
    ) => insertWhere(db, table, row, sql`(${where}) AND ${fence}`),
  };
};

type Writes = ReturnType<typeof writesOf>;

/** The writes of a page of `source` this run claimed with `leaseId` (`takeBrainSource`). */
const pageWritesOf = (
  db: Database,
  source: Pick<Source, "connectionId" | "feed" | "place">,
  leaseId: string
): Writes =>
  writesOf({
    db,
    token: leaseId,
    connectionId: source.connectionId,
    feed: source.feed,
    place: source.place,
    dropped: false,
  });

type Source = typeof brainSyncSources.$inferSelect;
type Item = typeof brainSyncItems.$inferSelect;
type Store = NonNullable<Item["store"]>;
type Kind = NonNullable<Source["kind"]>;

/**
 * Who reads a synced item, by the Brain's groups: its owner, in their own
 * store, or in the shared store, its `readers`, with them as compared
 * (`readersKey`: as core compares them, sorted, as JSON; hashed into its
 * change keys, never kept).
 */
type Plan =
  | { store: "own"; readersKey: null }
  | { store: "shared"; readers: SourceReaders; readersKey: string };

/**
 * The person whose own store `source` adds to. Only a person's own
 * connection has one: a shared connection's places never go to anyone's
 * own store (`planOf`), so asking for its owner is a bug.
 */
const ownerOf = (source: Pick<Source, "personId">): string => {
  if (source.personId === null) {
    throw new Error("A shared connection's source has no own store");
  }
  return source.personId;
};

/** The group every item synced through `connectionId` into its owner's own store is added in. */
const syncGroupOf = (connectionId: string): SourceRef => ({
  producer: "sync",
  id: connectionId,
});

/**
 * The key of an item in its `generation`, read back as the connection's
 * by source-connections.ts `connectionOfSource`.
 */
const keyOf = async (
  connectionId: string,
  feed: string,
  itemId: string,
  generation: number
): Promise<string> =>
  `${connectionId}/${generation}/${await sha256Hex(JSON.stringify([feed, itemId]))}`;

const sourceRefOf = (key: string): SourceRef => ({ producer: "sync", id: key });

/** `reader` in the shape core's readers take, under the source's provider and tenant. */
const namedReader = (
  provider: string,
  tenant: string,
  reader: SyncReader
): unknown => {
  switch (reader.kind) {
    case "account": {
      return { kind: "account", provider, tenant, account: reader.id };
    }
    case "group": {
      return { kind: "group", provider, tenant, group: reader.id };
    }
    case "tenant": {
      return { kind: "tenant", provider, tenant: reader.id };
    }
    case "link": {
      // Whoever has a link: nobody.
      return { kind: "link" };
    }
    default: {
      return undefined;
    }
  }
};

/**
 * An item's readers as core's readers (GRA-1761), for the source `source`
 * reads, by its connection's provider and tenant: an account as the
 * provider names it (Google's verified address, Microsoft's object ID),
 * which core turns into a token and counts for the person who proved it
 * is theirs; a group, which counts for nobody until core knows its
 * members; a tenant, which counts for everyone holding an account there;
 * a link, which counts for nobody; and anything else the Brain can't
 * name left out. Never a reader the source didn't list: leaving one out
 * only narrows.
 */
export const readersOf = (
  source: Pick<Source, "provider" | "tenant">,
  readers: readonly SyncReader[]
): SourceReader[] => {
  const { provider, tenant } = source;
  if (tenant === null) {
    return [];
  }
  return readers.flatMap((reader) => {
    const parsed = sourceReaderSchema.safeParse(
      namedReader(provider, tenant, reader)
    );
    if (!parsed.success) {
      return [];
    }
    // An account is named by its token; any other by a name that must fit.
    const name = plainPrincipalOf(parsed.data);
    return name !== undefined && name.length > principalMaxLength
      ? []
      : [parsed.data];
  });
};

/** A reader's parts as core compares them: Unicode NFC, lowercase. */
const comparable = (part: string): string =>
  part.normalize("NFC").toLowerCase();

/**
 * `reader` as one entry of a readers' key, compared as core compares
 * them; none for a link, which reaches nobody.
 */
const readerKeyOf = (reader: SourceReader): string | undefined => {
  switch (reader.kind) {
    case "account": {
      return `account:${comparable(reader.account)}`;
    }
    case "group": {
      return `group:${comparable(reader.group)}`;
    }
    case "tenant": {
      return `tenant:${comparable(reader.tenant)}`;
    }
    case "link": {
      return undefined;
    }
    default: {
      return undefined;
    }
  }
};

/**
 * How a sync's items are placed on a person's own connection: all of them
 * in its owner's own store (`owner`: a declared sync of mail or of a
 * calendar, whatever an item names), or each file by who may open it at
 * the source (`readers`: the person's own drive). A constant of the sync,
 * never read from a page.
 */
type Routes = "owner" | "readers";

/**
 * Where `item` goes and who reads it. Of a place picked on a shared
 * connection, the shared store, for the place's group. Of a person's own
 * connection, its owner's own store for a sync of `owner` routes, and for
 * mail, events and attachments, a file whose readers couldn't be read
 * whole, and a file whose readers name nobody but the connection's own
 * account as connect confirmed it (`source.account`: none known, none
 * other can be told from it, so the owner's alone); else the shared
 * store, read by its readers.
 */
const planOf = (
  source: Source,
  routes: Routes,
  item: Extract<SyncItem, { gone: false }>
): Plan => {
  // A place picked on a shared connection: its group, never an owner's,
  // whatever the item's own readers say.
  if (source.personId === null) {
    return {
      store: "shared",
      readers: {
        kind: "place",
        connectionId: source.connectionId,
        feed: source.feed,
        place: source.place,
      },
      readersKey: JSON.stringify(["place", source.place]),
    };
  }
  const own: Plan = { store: "own", readersKey: null };
  // A sync of the owner's alone (mail, calendars): decided by the
  // connection (`addBrainSource`), never by an address its items name,
  // which a renamed account no longer matches.
  if (routes === "owner") {
    return own;
  }
  // Mail is its mailbox's own person's alone, an attachment its message's.
  if (item.kind !== "file" || item.partOf !== null || item.readers === null) {
    return own;
  }
  // The owner's own account unknown (connect confirmed no address for it):
  // no reader can be told from the owner, so nobody but the owner reads.
  if (source.account === null) {
    return own;
  }
  const readers = readersOf(source, item.readers);
  const owner = `account:${comparable(source.account)}`;
  const keys = [
    ...new Set(readers.flatMap((reader) => readerKeyOf(reader) ?? [])),
  ].toSorted();
  if (keys.every((key) => key === owner)) {
    return own;
  }
  // Only ever hashed into a change key: no row keeps a reader.
  return {
    store: "shared",
    readers: { kind: "readers", readers },
    readersKey: JSON.stringify(keys),
  };
};

/** The extractor's types, by the type a connector names. */
const extractable: ReadonlySet<string> = new Set(Object.values(uploadTypes));

const isExtractable = (type: string): type is UploadMediaType =>
  extractable.has(type);

const bytesOf = (base64: string): Uint8Array =>
  Uint8Array.from(atob(base64), (character) => character.codePointAt(0) ?? 0);

interface SourceText {
  text: string;
  /** UTF-16 units before adding any headers or the item's title. */
  contentLength: number;
}

/**
 * The text the Brain keeps of `item`: its title, then its text, or what
 * the extractor reads of its file; undefined when there is none the Brain
 * takes (no content, a type the extractor doesn't read, a file it can't
 * read, or a text the Brain refuses), which is counted as skipped.
 */
const textOf = async (
  { env, budget, source }: Applying,
  plan: Plan,
  item: Extract<SyncItem, { gone: false }>
): Promise<SourceText | undefined> => {
  const { content } = item;
  if (content === null) {
    return undefined;
  }
  let body: string;
  if (content.type === "text") {
    body = content.text;
  } else {
    const { contentType } = content;
    if (!isExtractable(contentType)) {
      return undefined;
    }
    spend(budget, 1);
    try {
      // Authorize reuse by the destination we actually write, never by
      // the document's own claims. With only one call left, start fresh.
      const extract = localExtractor(
        env,
        plan.store === "own" && source.personId !== null && budget.left > 0
          ? {
              personId: source.personId,
              connectionId: source.connectionId,
              beforeRetry: () => {
                spend(budget, 1);
              },
            }
          : "sync"
      );
      ({ markdown: body } = await extract({
        name: item.title,
        mediaType: contentType,
        bytes: bytesOf(content.base64),
      }));
    } catch (error) {
      // A transient loader or sandbox failure says nothing about the
      // file. Let Connect redeliver the page without committing its hash.
      if (error instanceof ExtractorUnavailableError) {
        // Preserve the tick's stop signal if the retry could not be charged.
        throw error.cause instanceof SyncStoppedError ? error.cause : error;
      }
      // The error's name only: a parser's message may quote the file.
      log.warn("brain.sync.unreadable", { errorName: errorName(error) });
      return undefined;
    }
  }
  // Preserve mail headers for search, outside the HTML body converted to
  // Markdown. The body boundary comes from extraction, never the headers.
  const headers =
    content.type === "file" &&
    item.kind === "mail" &&
    item.partOf === null &&
    content.headers !== undefined &&
    content.headers !== ""
      ? `${content.headers}\n\n`
      : "";
  const text = `${item.title}\n\n${headers}${body}`.toWellFormed();
  return sourceTextProblem(text) === undefined
    ? { text, contentLength: body.length }
    : undefined;
};

/**
 * An item a page names: there, as it now is, or gone, named by its ID
 * alone (a declared sync's deletions name no kind).
 */
type PresentItem = Extract<SyncItem, { gone: false }> & { about?: SyncAbout };
type PageItem = PresentItem | { gone: true; id: string };

/** The items in one batch of a page, with its reader and version checks. */
interface Applicable {
  items: readonly PageItem[];
  /**
   * The items whose readers in the shared store the page already changed
   * before their content was read (`applyPageItems`): not changed again.
   */
  narrowed?: ReadonlySet<string>;
  /**
   * The items whose content was read at another version than the page
   * names (`whereRead`): nothing of them added, and what the Brain holds of
   * them left as the page's removals made it.
   */
  withheld?: ReadonlySet<string>;
}

/** What a run holds while it applies a page. */
interface Applying {
  env: Env;
  /** Reads, and batches of statements `write` made: never a write of its own. */
  db: Reads;
  /**
   * The audit outbox's own statements and Home's mark (`marksHomeDue`)
   * alone, each after a fenced write (`changes()`).
   */
  outbox: Database;
  /** Every write of the page, fenced by the source's lease (`writesOf`). */
  write: Writes;
  source: Source;
  speakers: ReadonlyMap<string, string>;
  sequence: number;
  budget: Budget;
  /** When core read the page: every add and change of readers is as of then. */
  readAt: Date;
  /** How many of the page's items this read found nothing of to keep. */
  skipped: number;
  /** A listing populates the archive. Changes enter recent memory. */
  priority: "archive" | "recent";
  kind: Kind;
  routes: Routes;
  /**
   * Whether this run marks Home due (`marksHomeDue`): the clock's run does,
   * a Home brief's own delta sync (`syncPersonalHomeDelta`) doesn't.
   */
  marksHome: boolean;
  /**
   * The page's counters as stored, this read's included: as the claimed
   * row had them, each one up as this read counts it, so the commit needs
   * no read of its own (the run holds the source alone).
   */
  counts: { added: number; changed: number; removed: number };
  /**
   * The person's steps this read applied, one per change counted
   * (`stepped`), recorded once the page is committed (`recordSteps`), and
   * the items they are of.
   */
  steps: ObservedStep[];
  stepped: Set<string>;
  /**
   * Whether an earlier read of this page saved changes and stopped before
   * its commit: its counters, stored with each change and reset only by a
   * commit, weren't all zero when this read claimed the source.
   */
  replay: boolean;
}

/**
 * That a disconnect closed `connectionId` for the sync, as SQL: written by
 * the drain of connect's disconnect event before the connection's captures
 * are erased (capture-erasures.ts), and kept for good, so a write that
 * checks it in its own statement never lands after that drain (also
 * capture-forgetting.ts).
 */
export const closed = (connectionId: SQL | string): SQL =>
  sql`EXISTS (SELECT 1 FROM ${brainSyncDisconnects} WHERE ${brainSyncDisconnects.connectionId} = ${connectionId})`;

/**
 * That the shared connection `connectionId` has an audience now,
 * and no erasure of its records under way or closed by a disconnect
 * (connection-audiences.ts, shared-reads.ts), as SQL.
 */
const audienced = (connectionId: SQL | string): SQL =>
  sql`EXISTS (SELECT 1 FROM ${connectionAudiences} WHERE ${connectionAudiences.connectionId} = ${connectionId})
    AND NOT EXISTS (SELECT 1 FROM ${connectionBrainErasures} WHERE ${connectionBrainErasures.connectionId} = ${connectionId} AND (${connectionBrainErasures.erasing} = 1 OR ${connectionBrainErasures.closed} = 1))`;

/** The row of the source of `place` of `of`'s sync, as SQL. */
const sourceRowOf = (
  of: Pick<Source, "connectionId" | "feed">,
  place: string
): SQL =>
  sql`${brainSyncSources.connectionId} = ${of.connectionId} AND ${brainSyncSources.feed} = ${of.feed} AND ${brainSyncSources.place} = ${place}`;

/** The rows of the items of the place of `source`, as SQL. */
const itemsOfPlace = (source: Source): SQL =>
  sql`${brainSyncItems.connectionId} = ${source.connectionId} AND ${brainSyncItems.feed} = ${source.feed} AND ${brainSyncItems.place} = ${source.place}`;

/**
 * One of the page's counters, one up, while the run holds the source (and
 * `when` holds, if given: a write earlier in the same batch took effect).
 */
const counted = (
  applying: Applying,
  counter: "added" | "changed" | "removed",
  when: SQL = sql`1 = 1`
) =>
  applying.write
    .update(
      brainSyncSources,
      { [counter]: sql`${brainSyncSources[counter]} + 1` },
      sql`${sourceRowOf(applying.source, applying.source.place)} AND ${when}`
    )
    .returning({ leaseId: brainSyncSources.leaseId });

/** The row of `item` as the statement `where` picks it. */
const itemWhere = (applying: Applying, itemId: string): SQL =>
  sql`${brainSyncItems.connectionId} = ${applying.source.connectionId} AND ${brainSyncItems.feed} = ${applying.source.feed} AND ${brainSyncItems.itemId} = ${itemId}`;

/**
 * `row` as the run read it, still in the place the run acts for, as SQL:
 * the same generation, in this place (the run's lease the statement's
 * fence adds, `writesOf`). Every statement that holds, leaves or erases
 * an item for a place checks it in the statement itself: a page of
 * another place may have brought the item there since it was read
 * (`bringBack`), with the same generation, and what this place says of an
 * item no longer in it changes nothing.
 */
const stillHere = (applying: Applying, row: Item): SQL =>
  sql`${itemWhere(applying, row.itemId)} AND ${brainSyncItems.generation} = ${row.generation} AND ${brainSyncItems.place} = ${applying.source.place}`;

/** Throws when a batch's last statement, the counter, found the run no longer holding its source. */
const heldAfter = (counter: readonly unknown[]): void => {
  if (counter.length === 0) {
    throw new SyncStoppedError("lost");
  }
};

/**
 * What a step saved, as its row says it once saved: the key it was in,
 * the change it holds there and the Brain's version of it, or the key it
 * left (`change` "removed", no version).
 */
interface StepSaved {
  key: string;
  change: string;
  version: number | null;
}

/**
 * A step's event key, the one way it is made: from what it saved alone,
 * so a step has the same key whether the read that saved it records it or
 * a read of the same page again rebuilds it from the row
 * (`replayedSteps`), and the Brain keeps it once.
 */
const stepKeyOf = async ({
  key,
  change,
  version,
}: StepSaved): Promise<string> =>
  await sha256Hex(JSON.stringify([key, change, version]));

/**
 * One step of the connection's owner for a change this read counted: the
 * sync's kind and what happened (`file.added`, `mail.removed`), keyed by
 * the item's key in the Brain (its connection, feed, item and generation:
 * `keyOf`) and the change, hashed to stay within a key's length, so a
 * page applied twice keeps it once and two items never share a key (two
 * teammates' copies of one file), on the
 * provider's item, when the provider says it changed. Its
 * system is the connection's provider, as a call's is (brain-events.ts).
 * It writes nothing: the sync saw the change in that system, and who made
 * it there (the owner, a colleague, a sender) it doesn't know.
 */
const stepped = async (
  applying: Applying,
  counter: "added" | "changed" | "removed",
  saved: StepSaved,
  item: string,
  at: Date
): Promise<void> => {
  const { personId } = applying.source;
  // A place picked on a shared connection: no one person's steps, so none.
  if (personId === null) {
    return;
  }
  applying.stepped.add(item);
  applying.steps.push({
    key: await stepKeyOf(saved),
    personId,
    step: `${applying.kind}.${counter}`,
    system: applying.source.provider,
    writes: false,
    item,
    at,
  });
};

/** When the provider says `item` changed, or the read's time if it says none it can use. */
const changedOf = (item: { changedAt: string }, readAt: Date): Date => {
  const at = new Date(item.changedAt);
  return Number.isNaN(at.getTime()) ? readAt : at;
};

/** `counter` one up in what this read knows of the page's counters, once stored. */
const countedIn = (
  applying: Applying,
  counter: "added" | "changed" | "removed",
  stored: readonly unknown[]
): void => {
  heldAfter(stored);
  applying.counts[counter] += 1;
};

/** The readers `source`'s person's own store adds with, or the shared store's. */
const readersIn = (source: Source, store: Store): SourceReaders =>
  store === "own"
    ? { kind: "owner", personId: ownerOf(source) }
    : { kind: "none" };

const forgetHomeSource = async (
  env: Env,
  budget: Budget,
  source: Source,
  key: string
): Promise<void> => {
  if (source.personId !== null) {
    spend(budget, 1);
    const person = source.personId;
    await workspace(env, personalWorkspaceId(person)).eraseHomeSources(person, {
      source: sourceKeyOf(sourceRefOf(key)),
    });
  }
};

// The leaving key is the durable obligation for both stores. Never clear
// it between calls. A crash or lost reply replays the same generation,
// which the Brain has closed for good and Home can safely forget again.
const eraseSyncItem = async (
  env: Env,
  budget: Budget,
  source: Source,
  key: string,
  store: Store
): Promise<void> => {
  const ref = sourceRefOf(key);
  spend(budget, store === "own" ? 2 : 1);
  await eraseSource(env, {
    source: ref,
    readers: readersIn(source, store),
    reason: "deleted",
  });
  if (store === "own") {
    await forgetHomeSource(env, budget, source, key);
  }
};

/**
 * Erases the key `row` is leaving (`leaving`, in `leavingStore`), then
 * forgets that it was: the second half of `leave`, finished on a later
 * read when a stopped run left it (`finishOwedLeaves`). Safe to repeat:
 * erasing an erased key changes nothing.
 */
const finishLeaving = async (applying: Applying, row: Item): Promise<Item> => {
  const { env, write, budget } = applying;
  if (row.leaving === null || row.leavingStore === null) {
    return row;
  }
  await eraseSyncItem(
    env,
    budget,
    applying.source,
    row.leaving,
    row.leavingStore
  );
  spend(budget, 1);
  heldAfter(
    await write
      .update(
        brainSyncItems,
        { leaving: null, leavingStore: null },
        sql`${itemWhere(applying, row.itemId)} AND ${brainSyncItems.leaving} = ${row.leaving}`
      )
      .returning({ key: brainSyncItems.key })
  );
  return { ...row, leaving: null, leavingStore: null };
};

/**
 * Takes `row`'s item out of the Brain. First, in one batch with the
 * page's removal counted, the row moves to its next key, in no store,
 * naming the key it leaves; only then is that key erased
 * (`finishLeaving`). So a run stopped between the two (its budget, a
 * failed write, a lost lease, a killed isolate) leaves a row that says
 * what is still owed, never one that claims a key the Brain erased, and
 * the next read of the source erases it before anything else. Only while
 * the row is still here (`stillHere`): `undefined`, with nothing erased
 * or counted, for an item another place has taken since it was read.
 */
const leave = async (
  applying: Applying,
  row: Item
): Promise<Item | undefined> => {
  const { db, write, budget, source } = applying;
  if (row.store === null) {
    return await finishLeaving(applying, row);
  }
  const generation = row.generation + 1;
  const key = await keyOf(row.connectionId, row.feed, row.itemId, generation);
  const left = {
    store: null,
    generation,
    key,
    change: null,
    version: null,
    marker: null,
    leaving: row.key,
    leavingStore: row.store,
    savedAt: new Date(),
  };
  spend(budget, 1);
  // Owed first, which a leave that took nothing leaves harmlessly set;
  // counted only if the row left, by the state the leave wrote.
  const [owed, gone, counter] = await db.batch([
    write
      .update(
        brainSyncSources,
        { leavesOwed: true },
        sourceRowOf(source, source.place)
      )
      .returning({ place: brainSyncSources.place }),
    write
      .update(brainSyncItems, left, stillHere(applying, row))
      .returning({ key: brainSyncItems.key }),
    counted(
      applying,
      "removed",
      sql`EXISTS (SELECT 1 FROM ${brainSyncItems} WHERE ${itemWhere(applying, row.itemId)} AND ${brainSyncItems.generation} = ${generation} AND ${brainSyncItems.leaving} = ${row.key} AND ${brainSyncItems.place} = ${source.place})`
    ),
  ]);
  heldAfter(owed);
  if (gone.length === 0) {
    return undefined;
  }
  countedIn(applying, "removed", counter);
  await stepped(
    applying,
    "removed",
    { key: row.key, change: "removed", version: null },
    row.itemId,
    applying.readAt
  );
  return await finishLeaving(applying, { ...row, ...left });
};

/**
 * Finishes every erase a stopped run left owed on the source
 * (`finishLeaving`), before anything of the page is applied: only when
 * the source says one may be (`leavesOwed`), so a page with nothing to
 * do reads nothing for it.
 */
const finishOwedLeaves = async (applying: Applying): Promise<void> => {
  const { db, budget, source } = applying;
  if (!source.leavesOwed) {
    return;
  }
  for (;;) {
    spend(budget, 1);
    // oxlint-disable-next-line no-await-in-loop -- a page at a time
    const owed = await db
      .select()
      .from(brainSyncItems)
      .where(
        and(
          eq(brainSyncItems.connectionId, source.connectionId),
          eq(brainSyncItems.feed, source.feed),
          eq(brainSyncItems.place, source.place),
          isNotNull(brainSyncItems.leaving)
        )
      )
      .limit(erasedPerPage);
    if (owed.length === 0) {
      return;
    }
    for (const row of owed) {
      // oxlint-disable-next-line no-await-in-loop -- in order, within the budget
      await finishLeaving(applying, row);
    }
  }
};

/**
 * Moves `row` to its next key without erasing anything: for a key the
 * Brain refused as erased already (a restore of the Brain, or an erase
 * whose record a stopped run lost), so the item is added again under a
 * key never erased instead of waiting for good.
 */
const nextKey = async (applying: Applying, row: Item): Promise<Item> => {
  // Sync itself may have rolled back before a completed erase. Reconcile
  // the refused key before moving its durable row to a new generation.
  if (row.store === "own") {
    await forgetHomeSource(
      applying.env,
      applying.budget,
      applying.source,
      row.key
    );
  }
  const generation = row.generation + 1;
  const key = await keyOf(row.connectionId, row.feed, row.itemId, generation);
  const moved = {
    store: null,
    generation,
    key,
    change: null,
    version: null,
    marker: null,
  };
  spend(applying.budget, 1);
  heldAfter(
    await applying.write
      .update(
        brainSyncItems,
        moved,
        sql`${itemWhere(applying, row.itemId)} AND ${brainSyncItems.generation} = ${row.generation}`
      )
      .returning({ key: brainSyncItems.key })
  );
  return { ...row, ...moved };
};

/**
 * A page names only changes. An attachment not named goes with a
 * deleted message and otherwise stays with the message.
 */
const unnamedParts = (
  applying: Applying,
  page: Applicable,
  rows: ReadonlyMap<string, Item>
): { out: Item[]; kept: Item[] } => {
  const named = new Map(page.items.map((item) => [item.id, item]));
  const out: Item[] = [];
  const kept: Item[] = [];
  for (const row of rows.values()) {
    const parent = row.partOf === null ? undefined : named.get(row.partOf);
    if (parent === undefined || row.store === null || named.has(row.itemId)) {
      continue;
    }
    if (!parent.gone) {
      kept.push(row);
    } else if (row.place === applying.source.place) {
      // Only in the place it is in: a gone elsewhere says nothing of it.
      out.push(row);
    }
  }
  return { out, kept };
};

/**
 * A hash of `item`'s change marker, as its row keeps it: names no reader
 * and no content, and tells a page that passes over an item held at that
 * version from one that changed it.
 */
const markerOf = async (item: { version: string }): Promise<string> =>
  await sha256Hex(item.version);

/** A change key: a hash of what makes a version this one. */
const changeOf = async (parts: readonly unknown[]): Promise<string> =>
  await sha256Hex(JSON.stringify(parts));

/**
 * The calls core makes to resolve `readers` for the Brain: one batch for
 * a list of them (source-readers.ts `readerPrincipalsOf`), none for a
 * place's group or a person.
 */
const readerCalls = (readers: SourceReaders): number =>
  readers.kind === "readers" ? 1 : 0;

// A sender header, organizer address, attachment or reader list must never
// confer a colleague's authority. Trust only the native feed's editor or
// the authenticated owner's own action, within the deployment's tenant.
// A renamed, stale or ambiguous account must not identify a speaker.
const speakerAccounts = (
  page: BrainPage,
  kind: Kind,
  account: string | null
): string[] => {
  if (page.records.length === 0) {
    return [];
  }
  if (kind !== "file") {
    return account === null || page.owner === null ? [] : [comparable(account)];
  }
  const editors = new Set<string>();
  for (const item of page.records) {
    if (
      item.kind === "file" &&
      item.partOf === null &&
      item.changedBy !== null
    ) {
      editors.add(comparable(item.changedBy));
    }
  }
  return [...editors];
};

/** Resolve the page's candidate accounts in one D1 read, never by users.email. */
const speakersOf = async (
  env: Env,
  db: Reads,
  budget: Budget,
  page: BrainPage,
  source: Source,
  kind: Kind
): Promise<ReadonlyMap<string, string>> => {
  const { provider, tenant, account, personId } = source;
  const config = signInConfig(env);
  const google = provider === providerIds.google;
  const pinned = google
    ? config?.google?.hostedDomain
    : config?.entra?.tenantId;
  if (
    config === undefined ||
    pinned === undefined ||
    tenant === null ||
    comparable(tenant) !== comparable(pinned) ||
    nativeBrainSyncs[provider]?.includes(page.type) !== true ||
    page.owner !== personId ||
    // Outlook folders accept moved mail. Graph's isOrganizer includes
    // delegates and cannot exclude appointments generated from email.
    (kind !== "file" && !google)
  ) {
    return new Map();
  }
  const candidates = speakerAccounts(page, kind, account);
  const wanted = google
    ? candidates.filter((address) => inDomains(address, config.domains))
    : candidates;
  if (wanted.length === 0) {
    return new Map();
  }
  const identity = sql<string>`lower(${google ? accounts.verifiedEmail : accounts.oid})`;
  spend(budget, 1);
  const rows = await db
    .select({ identity, person: accounts.userId })
    .from(accounts)
    .innerJoin(users, eq(users.id, accounts.userId))
    .where(
      and(
        eq(accounts.providerId, provider),
        sql`lower(${accounts.verifiedTenant}) = ${comparable(pinned)}`,
        inList(identity, wanted),
        google
          ? gt(
              accounts.verifiedEmailAt,
              new Date(Date.now() - readerProofMaxAgeMs)
            )
          : undefined,
        memberMayAct(users.id),
        sql`NOT EXISTS (SELECT 1 FROM ${personErasures} WHERE ${personErasures.userId} = ${users.id})`
      )
    )
    .groupBy(identity)
    .having(sql`count(DISTINCT ${accounts.userId}) = 1`);
  return new Map(rows.map((row) => [row.identity, row.person]));
};

// Keep the entire conversation searchable. A quote anywhere in it
// disqualifies the whole message, even when the owner sent the reply.
const isOriginalMail = (
  item: PresentItem,
  about: Extract<SyncAbout, { thread: string }>,
  account: string
): boolean =>
  about.outbound === true &&
  about.sent === true &&
  about.inInbox === false &&
  about.viaService !== true &&
  !about.automated &&
  about.from === comparable(account) &&
  item.content?.type === "text" &&
  about.bodyLength > 0 &&
  about.bodyLength <= mailBodyMax &&
  !hasMailHistory(item.content.text.slice(-about.bodyLength));

const personSpeaker = (personId: string) =>
  ({ kind: "person", personId }) as const;

const speakerOf = (
  { source, speakers, kind }: Applying,
  item: PresentItem,
  about?: SyncAbout
) => {
  const outside = { kind: "outside" } as const;
  if (kind !== item.kind || item.partOf !== null) {
    return outside;
  }
  if (kind === "file") {
    const editor =
      item.changedBy === null
        ? undefined
        : speakers.get(comparable(item.changedBy));
    return editor === undefined ? outside : personSpeaker(editor);
  }
  const { account, personId } = source;
  const [owner] = item.readers ?? [];
  if (
    personId === null ||
    account === null ||
    speakers.get(comparable(account)) !== personId ||
    item.readers?.length !== 1 ||
    owner?.kind !== "account" ||
    comparable(owner.id) !== comparable(account) ||
    about === undefined
  ) {
    return outside;
  }
  const own =
    "sent" in about
      ? isOriginalMail(item, about, account)
      : about.myResponse === "organizer" && !about.pending;
  return own ? personSpeaker(personId) : outside;
};

/**
 * Gives `row`'s item in the shared store the readers `plan` names: a new
 * version with its current text (`changeSourceReaders`), so a narrowing
 * holds for everything the Brain answers before anything of the page is
 * added. Readers its current version has already write nothing, and the
 * row doesn't change: so core keeps no reader list of its own.
 *
 * At the version the row holds, every reader the plan names: how
 * memories are drawn goes along, as an add's, so a reader added at the
 * same version finds what was drawn from it as well as its text (a
 * narrowing draws nothing). At another version or without one (only an
 * ID was reported), the text isn't verified: only those the Brain's current
 * version has already keep it (`narrowOnly`), so one removed loses it
 * now, and one added reads nothing of it until the add of the new text,
 * which gives them that alone.
 */
const changeReaders = async (
  applying: Applying,
  row: Item,
  item: Extract<SyncItem, { gone: false }> | null,
  plan: Extract<Plan, { store: "shared" }>
): Promise<Item> => {
  const { env, db, write, budget, readAt } = applying;
  const same = item !== null && row.marker === (await markerOf(item));
  const change = await changeOf([
    same ? "readers" : "narrowed",
    plan.readersKey,
    readAt.getTime(),
    row.itemId,
  ]);
  // The Brain's change, the readers resolved, and at the same version the
  // organization's time zone, which the drawing reads.
  spend(budget, 1 + readerCalls(plan.readers) + (same ? 1 : 0));
  const made = await changeSourceReaders(env, {
    source: sourceRefOf(row.key),
    change,
    readers: plan.readers,
    ...(same
      ? {
          said: {
            by: speakerOf(applying, item),
            at: changedOf(item, readAt),
            priority: applying.priority,
          },
        }
      : { narrowOnly: true }),
    readAt,
  });
  // The Brain holds a version read later than this run read the page,
  // and wrote nothing: another run took the source since. The page is
  // read again, by a later run.
  if (made?.newer === true) {
    throw new SyncStoppedError("lost");
  }
  // Not held yet, or an add of it under way (`change` null, its record
  // lost with a stopped run): the page's add records and counts it.
  if (made === null || row.change === null || made.version === row.version) {
    return row;
  }
  spend(budget, 1);
  const [, counter] = await db.batch([
    write.update(
      brainSyncItems,
      { version: made.version, savedAt: new Date() },
      sql`${itemWhere(applying, row.itemId)} AND ${brainSyncItems.generation} = ${row.generation}`
    ),
    counted(applying, "changed"),
  ]);
  countedIn(applying, "changed", counter);
  // A sharing change moves no time at the provider: as of the read.
  await stepped(
    applying,
    "changed",
    { key: row.key, change: row.change, version: made.version },
    row.itemId,
    readAt
  );
  return { ...row, version: made.version };
};

/**
 * Whether the Brain may keep what `source` reads now, as SQL, beside its
 * page's fence (which holds only while its place is listed or picked,
 * `writesOf`): for a place picked on a shared connection, an audience
 * chosen for the connection and no erasure of its records under way or
 * closed by a disconnect (`audienced`), as `claimSharedRead` checks it;
 * for a person's own, that their erasure hasn't begun. Nothing is kept
 * while the audience is nobody.
 */
const mayKeep = (source: Source): SQL =>
  source.personId === null
    ? audienced(source.connectionId)
    : sql`NOT ${erasureBegan(source.personId)}`;

/**
 * Names `item`'s key for `plan` before the Brain is given it, while the
 * run holds its source, no disconnect closed its connection and the Brain
 * may keep what it reads (`mayKeep`): the row as it is now, with the add
 * under way (`change` null).
 */
const claim = async (
  applying: Applying,
  row: Item | undefined,
  item: Extract<SyncItem, { gone: false }>,
  plan: Plan
): Promise<Item> => {
  const itemId = item.id;
  const { write, budget, source } = applying;
  const generation = row?.generation ?? 1;
  const key =
    row?.key ??
    (await keyOf(source.connectionId, source.feed, itemId, generation));
  spend(budget, 1);
  const [claimed] = await write
    .insert(
      brainSyncItems,
      {
        connectionId: source.connectionId,
        feed: source.feed,
        itemId,
        place: source.place,
        key,
        generation,
        store: plan.store,
        change: null,
        version: null,
        marker: null,
        partOf: item.partOf,
        listing: source.listing,
        leaving: null,
        leavingStore: null,
        savedAt: null,
      },
      sql`NOT ${closed(source.connectionId)} AND ${mayKeep(source)}`
    )
    .onConflictDoUpdate({
      target: [
        brainSyncItems.connectionId,
        brainSyncItems.feed,
        brainSyncItems.itemId,
      ],
      set: {
        place: source.place,
        store: plan.store,
        change: null,
        partOf: item.partOf,
        listing: source.listing,
      },
      setWhere: sql`${brainSyncItems.generation} = ${generation}`,
    })
    .returning();
  if (claimed === undefined) {
    throw new SyncStoppedError("lost");
  }
  return claimed;
};

/**
 * `row` ready for `plan`'s claim: erased from the store it leaves, if it
 * crosses, and any erase a stopped run owed on it done, here before the
 * claim keeps the row (in this place, which may not be where the erase
 * was owed). An item another place took since the page was read stops
 * the page, to be read again from where that place left it.
 */
const clearedFor = async (
  applying: Applying,
  row: Item | undefined,
  plan: Plan
): Promise<Item | undefined> => {
  if (row === undefined) {
    return undefined;
  }
  if (row.store !== null && row.store !== plan.store) {
    const left = await leave(applying, row);
    if (left === undefined) {
      throw new SyncStoppedError("lost");
    }
    return left;
  }
  return await finishLeaving(applying, row);
};

/**
 * Whether `item`'s content is primary message/event content eligible for
 * personal Brain `about` facts: plain text, or an HTML mail body that
 * `textOf` extracted into Markdown (such as Gmail's HTML messages from
 * `mime.ts`). Attachments have `partOf !== null` and are excluded by
 * `privateFacts`.
 */
const isPrivateFactContent = (item: PresentItem): boolean =>
  item.content?.type === "text" ||
  (item.kind === "mail" &&
    item.content?.type === "file" &&
    item.content.contentType === "text/html" &&
    item.content.headers !== undefined);

/**
 * Whether `item` is a primary message or event of a personal mail or
 * calendar sync, kept in its owner's own store: the only items with
 * facts. The kind comes from the declared feed, independently of what the
 * item says.
 */
const isOwnPrimary = (
  applying: Applying,
  item: PresentItem,
  plan: Plan
): boolean =>
  plan.store === "own" &&
  applying.routes === "owner" &&
  item.partOf === null &&
  item.kind === applying.kind;

const privateFacts = (
  applying: Applying,
  item: PresentItem,
  plan: Plan,
  { text, contentLength }: SourceText
): SyncAbout | undefined => {
  if (
    !isOwnPrimary(applying, item, plan) ||
    !isPrivateFactContent(item) ||
    item.about === undefined ||
    item.kind !== ("pending" in item.about ? "event" : "mail")
  ) {
    return undefined;
  }
  if (item.content?.type === "file") {
    return { ...item.about, bodyLength: contentLength };
  }
  const { bodyLength } = item.about;
  return bodyLength <= contentLength &&
    text.slice(text.length - bodyLength).isWellFormed()
    ? item.about
    : undefined;
};

/**
 * Home's mark for the person whose own mail or calendar changed
 * (`home_brief_due`, which the clock's `home.auto_refresh` drains), as the
 * statement after the write that records the change, in its batch: the
 * page's commit (`settle`), or an item's facts alone (`add`). Written
 * with it or not at all, only if the run still held its source (the
 * statement before it changed a row), and never for someone whose
 * erasure began. A repeat keeps the row's due time, so its place in the
 * queue and any cooldown, and moves `marked_at` on, by a millisecond at
 * the same clock time: a refresh that read the row before clears only the
 * mark it read (`drainDueHomeBriefs`).
 */
const marksHomeDue = (applying: Applying, now: number) => {
  const { outbox, source, kind } = applying;
  if (
    !applying.marksHome ||
    source.personId === null ||
    (kind !== "mail" && kind !== "event")
  ) {
    return [];
  }
  const at = new Date(now);
  return [
    insertWhere(
      outbox,
      homeBriefDue,
      { userId: source.personId, dueAt: at, markedAt: at },
      sql`changes() > 0 AND EXISTS (SELECT 1 FROM ${users} WHERE ${users.id} = ${source.personId}) AND NOT EXISTS (SELECT 1 FROM ${personErasures} WHERE ${personErasures.userId} = ${source.personId})`
    ).onConflictDoUpdate({
      target: homeBriefDue.userId,
      set: {
        markedAt: sql`max(${homeBriefDue.markedAt} + 1, excluded.marked_at)`,
      },
    }),
  ];
};

/**
 * Adds `item`'s `text` to the Brain as `plan` says, after naming its key
 * (`claim`), unless its row has that change already: erased first from
 * the store it leaves, if it crosses.
 */
const add = async (
  applying: Applying,
  given: Item | undefined,
  item: PresentItem,
  plan: Plan,
  content: SourceText
): Promise<void> => {
  const { env, db, write, budget, source, readAt } = applying;
  const { text } = content;
  const about = privateFacts(applying, item, plan, content);
  const change = await changeOf([
    "version",
    item.version,
    plan.readersKey,
    await sha256Hex(text),
    // Facts can return to an earlier state (archive, then move back to
    // inbox). Only a retry of the same page should reuse that change key.
    ...(about === undefined
      ? []
      : [applying.sequence, await sha256Hex(JSON.stringify(about))]),
  ]);
  if (given?.store === plan.store && given.change === change) {
    return;
  }
  const claimed = await claim(
    applying,
    await clearedFor(applying, given, plan),
    item,
    plan
  );
  // An item's own store's add asks the shared store about its key before
  // and after (brain.ts `keptIn`); every add reads the time zone, and
  // a shared one resolves its readers.
  spend(budget, plan.store === "own" ? 4 : 2 + readerCalls(plan.readers));
  let version: number;
  let newer: true | undefined;
  try {
    ({ version, newer } = await addSource(env, {
      source: sourceRefOf(claimed.key),
      change,
      text,
      readers:
        plan.store === "own"
          ? { kind: "owner", personId: ownerOf(source) }
          : plan.readers,
      said: {
        by: speakerOf(applying, item, about),
        at: new Date(item.changedAt),
        // A listing brings what was there before, "old documents and
        // archives"; later pages what changed since, "recent documents"
        // (the Brain's own classes).
        priority: applying.priority,
      },
      ...(plan.store === "own"
        ? {
            group: syncGroupOf(source.connectionId),
            ...(about === undefined ? {} : { about }),
          }
        : {}),
      readAt,
    }));
  } catch (error) {
    if (brainSourceErrors.codeOf(error) !== "brain.source_erased") {
      throw error;
    }
    // A key this source named, erased all the same: its next key, until
    // one was never erased. An item whose row an erase forgot (a place
    // un-picked or no longer listed, an admin's "Erase what the Brain
    // kept") starts again at its first key, so it steps past each key it
    // held before; each step is charged, so the budget bounds a run. A
    // disconnect that closed the connection refuses the next key's claim,
    // and so does a person's erasure, which disconnects.
    await add(applying, await nextKey(applying, claimed), item, plan, content);
    return;
  }
  // The Brain holds a version of the key read later than this run read
  // the page, and wrote nothing: another run took the source since. The
  // claim cleared the row's change, so a later run reads the page again
  // and adds it.
  if (newer === true) {
    throw new SyncStoppedError("lost");
  }
  spend(budget, 1);
  const recorded = write
    .update(
      brainSyncItems,
      { change, version, marker: await markerOf(item), savedAt: new Date() },
      sql`${itemWhere(applying, item.id)} AND ${brainSyncItems.generation} = ${claimed.generation}`
    )
    .returning({ key: brainSyncItems.key });
  // Counted once, by the Brain's answer, the same on a repeat: a key's
  // first version is the item added, a version the row didn't know yet
  // changed it; the current one again (its readers given this page
  // already) nothing.
  if (version === claimed.version) {
    // Private facts change without another version of the text, and with
    // no count for the page's commit to mark Home by: marked here, with
    // the row that records them. Facts read no more (a message whose
    // provider left out its time) clear those stored before: as much a
    // change.
    const [held] = await db.batch([
      recorded,
      ...(isOwnPrimary(applying, item, plan)
        ? marksHomeDue(applying, Date.now())
        : []),
    ]);
    heldAfter(held);
    return;
  }
  const counter =
    claimed.version === null && version === 1 ? "added" : "changed";
  const [, stored] = await db.batch([recorded, counted(applying, counter)]);
  countedIn(applying, counter, stored);
  await stepped(
    applying,
    counter,
    { key: claimed.key, change, version },
    item.id,
    changedOf(item, readAt)
  );
};

/**
 * The rows of the page's items and of their parts (`unnamedParts`), by
 * the provider's ID.
 */
const rowsOf = async (
  applying: Applying,
  ids: readonly string[]
): Promise<Map<string, Item>> => {
  const { db, budget, source } = applying;
  if (ids.length === 0) {
    return new Map();
  }
  const rowsWhere = (column: SQLWrapper) =>
    db
      .select()
      .from(brainSyncItems)
      .where(
        and(
          eq(brainSyncItems.connectionId, source.connectionId),
          eq(brainSyncItems.feed, source.feed),
          inList(column, ids)
        )
      );
  spend(budget, 1);
  // Two halves, not one OR: each half by its own index, never a scan of
  // the connection's every row.
  const rows = await rowsWhere(brainSyncItems.itemId).unionAll(
    rowsWhere(brainSyncItems.partOf)
  );
  return new Map(rows.map((row) => [row.itemId, row]));
};

/**
 * Brings back, here, each item the page names that the Brain holds
 * (`kept`, its unchanged parts included): in
 * this place, the one a later gone counts in (`applyRemovals`). Whether
 * or not anything of it is written after, so an item that comes back as
 * it was is never erased by a gone from the place it left. One statement
 * for the page, only when one of them is elsewhere.
 */
const bringBack = async (
  applying: Applying,
  page: Applicable,
  rows: Map<string, Item>,
  kept: readonly Item[]
): Promise<void> => {
  const { write, budget, source } = applying;
  const back = [
    ...page.items.flatMap((item) => {
      const row = item.gone ? undefined : rows.get(item.id);
      return row === undefined ? [] : [row];
    }),
    ...kept,
  ].filter((row) => row.store !== null && row.place !== source.place);
  if (back.length === 0) {
    return;
  }
  const here = { place: source.place, listing: source.listing };
  spend(budget, 1);
  await write.update(
    brainSyncItems,
    here,
    sql`${brainSyncItems.connectionId} = ${source.connectionId} AND ${brainSyncItems.feed} = ${source.feed} AND ${inList(
      brainSyncItems.itemId,
      back.map(({ itemId }) => itemId)
    )} AND ${brainSyncItems.store} IS NOT NULL`
  );
  for (const row of back) {
    rows.set(row.itemId, { ...row, ...here });
  }
};

/**
 * Erases every item of the listing that just ended (`source.listing`)
 * that it didn't name: a relist names no "gone" for what went away while
 * the cursor was lost. A page of rows at a time, until none is left.
 */
const sweep = async (applying: Applying): Promise<void> => {
  const { db, budget, source } = applying;
  for (;;) {
    spend(budget, 1);
    // oxlint-disable-next-line no-await-in-loop -- a page at a time
    const left = await db
      .select()
      .from(brainSyncItems)
      .where(
        and(
          eq(brainSyncItems.connectionId, source.connectionId),
          eq(brainSyncItems.feed, source.feed),
          eq(brainSyncItems.place, source.place),
          isNotNull(brainSyncItems.store),
          lt(brainSyncItems.listing, source.listing)
        )
      )
      .orderBy(asc(brainSyncItems.itemId))
      .limit(erasedPerPage);
    if (left.length === 0) {
      return;
    }
    for (const row of left) {
      // oxlint-disable-next-line no-await-in-loop -- in order, within the budget
      await leave(applying, row);
    }
  }
};

/**
 * A page's first half: what went away and every change of readers of the
 * shared store (an item that leaves it for its owner's own store erased
 * there), then the parts that go with their item (`unnamedParts`).
 * Nothing of the page is added before all of it.
 */
const applyRemovals = async (
  applying: Applying,
  page: Applicable,
  rows: Map<string, Item>,
  parts: { out: readonly Item[] }
): Promise<void> => {
  const { source } = applying;
  for (const item of page.items) {
    const row = rows.get(item.id);
    if (row?.store === null || row === undefined) {
      continue;
    }
    if (item.gone) {
      // Gone from here, but named in another place since (`bringBack`):
      // moved there, so this gone says nothing of it.
      if (row.place !== source.place) {
        continue;
      }
      // oxlint-disable-next-line no-await-in-loop -- in order, within the budget
      const after = await leave(applying, row);
      if (after !== undefined) {
        rows.set(item.id, after);
      }
      continue;
    }
    if (row.store !== "shared") {
      continue;
    }
    const plan = planOf(source, applying.routes, item);
    if (plan.store === "shared" && page.narrowed?.has(item.id) === true) {
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop -- in order, within the budget
    const changed = await (plan.store === "own"
      ? leave(applying, row)
      : changeReaders(applying, row, item, plan));
    if (changed === undefined) {
      // Taken by another place since the page was read: read it again.
      throw new SyncStoppedError("lost");
    }
    rows.set(item.id, changed);
  }
  for (const part of parts.out) {
    // oxlint-disable-next-line no-await-in-loop -- in order, within the budget
    await leave(applying, part);
  }
};

/**
 * A page's second half: each item there added as it now is; one with
 * nothing the Brain takes counted as skipped, kept when passed over at
 * the version held, else taken out.
 */
const applyAdds = async (
  applying: Applying,
  page: Applicable,
  rows: ReadonlyMap<string, Item>
): Promise<void> => {
  const { source } = applying;
  for (const item of page.items) {
    // Read at another version: its text isn't the one the page's readers
    // were given, and what the Brain holds stays, its readers no wider
    // than the page's (`applyRemovals`), until the page that names the
    // version read brings it.
    if (item.gone || page.withheld?.has(item.id) === true) {
      continue;
    }
    const row = rows.get(item.id);
    const plan = planOf(source, applying.routes, item);
    // oxlint-disable-next-line no-await-in-loop -- in order, within the budget
    const text = await textOf(applying, plan, item);
    if (text === undefined) {
      if (row?.store === null || row === undefined) {
        // Counted by the read that commits the page, which meets every
        // item of it: never twice.
        applying.skipped += 1;
        continue;
      }
      // oxlint-disable-next-line no-await-in-loop -- in order, within the budget
      if (row.marker === (await markerOf(item))) {
        // Passed over at the version the Brain holds (its content late,
        // or not read this time): kept as it is.
        continue;
      }
      // Changed to something the Brain can't take: out.
      // oxlint-disable-next-line no-await-in-loop -- in order, within the budget
      await leave(applying, row);
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop -- in order, within the budget
    await add(applying, row, item, plan, text);
  }
};

/** Mark only existing items in this place. This grants no new access. */
const stampListing = async (
  { source, budget, write }: Applying,
  ids: string[]
): Promise<void> => {
  if (source.listingOpen && ids.length > 0) {
    // Named while a listing is under way, by it or by a change since,
    // whatever else the page does with them, their parts with them
    // (`unnamedParts`): there, so not swept. What is in another place is
    // brought here, listing and all, or left alone (`bringBack`).
    spend(budget, 1);
    await write.update(
      brainSyncItems,
      { listing: source.listing },
      sql`${brainSyncItems.connectionId} = ${source.connectionId} AND ${brainSyncItems.feed} = ${source.feed} AND ${brainSyncItems.place} = ${source.place} AND ${inList(brainSyncItems.itemId, ids)}`
    );
  }
};

/** Apply all removals and reader changes in this batch before its additions. */
const apply = async (applying: Applying, page: Applicable): Promise<void> => {
  const rows = await rowsOf(
    applying,
    page.items.map(({ id }) => id)
  );
  const parts = unnamedParts(applying, page, rows);
  await stampListing(applying, [...rows.keys()]);
  await bringBack(applying, page, rows, parts.kept);
  await applyRemovals(applying, page, rows, parts);
  await applyAdds(applying, page, rows);
};

/** The event that records what one page did: counts, never items. */
const appliedEvent = (
  source: Source,
  counts: Pick<Source, "added" | "changed" | "removed"> & { skipped: number }
): AuditEvent =>
  createAuditEvent(
    {
      actor: { type: "system" },
      action: "brain.sync.applied",
      target: { type: "connection", id: source.connectionId },
      detail: { feed: source.feed, ...counts },
    },
    "core"
  );

/**
 * Keeps the page's steps as the Brain's events, after its commit, for the
 * owner's teams of at least `minTeamShown` (`recordEvents` decides).
 * Never holds up the sync: a failure is logged, and so is a run whose
 * budget can't cover it, and their steps are not kept. Its calls: the
 * owner's teams, their sizes, and at least one add per `eventsPerAddMax`
 * steps (a step is an event for each of the owner's teams).
 */
const recordSteps = async (applying: Applying): Promise<void> => {
  const { env, budget, source, steps } = applying;
  if (steps.length === 0) {
    return;
  }
  try {
    spend(budget, 2 + Math.ceil(steps.length / eventsPerAddMax));
    await recordEvents(env, steps);
  } catch (error) {
    log.warn("brain.sync.steps_not_kept", {
      connectionId: source.connectionId,
      steps: steps.length,
      ...errorFields(error),
    });
  }
};

/**
 * The steps of what an earlier read of this page saved before it stopped
 * short of its commit (`replay`), which this read, finding them done,
 * didn't take again: each row of the place saved since the source last
 * committed a page (`savedAt`), not stepped by this read. Its step is what
 * the row now says: gone (no store), its key's first version (added), or
 * a later one (changed), keyed as the read that saved it keyed it
 * (`stepKeyOf`); only the read that commits records steps, so the Brain
 * keeps each once. Read while this read still holds the source, before its
 * commit gives the lease up: no row of a later page is saved by then. Only for
 * a replay: an ordinary page, a relist of what was committed long ago
 * among them, takes none.
 */
const replayedSteps = async (
  applying: Applying,
  page: Applicable
): Promise<void> => {
  const { db, budget, source, readAt } = applying;
  if (!applying.replay) {
    return;
  }
  const since = source.lastSuccessAt?.getTime() ?? 0;
  spend(budget, 1);
  const saved = await db
    .select()
    .from(brainSyncItems)
    .where(
      sql`${itemsOfPlace(source)} AND ${brainSyncItems.savedAt} > ${since}`
    );
  const named = new Map(
    page.items.flatMap((item) => (item.gone ? [] : [[item.id, item] as const]))
  );
  for (const row of saved) {
    if (applying.stepped.has(row.itemId)) {
      continue;
    }
    const at = named.get(row.itemId);
    const when =
      at === undefined ? (row.savedAt ?? readAt) : changedOf(at, readAt);
    if (row.store === null) {
      // oxlint-disable-next-line no-await-in-loop -- a hash each, no call
      const left = await keyOf(
        row.connectionId,
        row.feed,
        row.itemId,
        row.generation - 1
      );
      // oxlint-disable-next-line no-await-in-loop -- a hash each, no call
      await stepped(
        applying,
        "removed",
        { key: left, change: "removed", version: null },
        row.itemId,
        when
      );
    } else if (row.change !== null) {
      // oxlint-disable-next-line no-await-in-loop -- a hash each, no call
      await stepped(
        applying,
        row.version === 1 ? "added" : "changed",
        { key: row.key, change: row.change, version: row.version },
        row.itemId,
        when
      );
    }
  }
};

/**
 * Keeps `page` as the last applied of its place, fenced by the lease
 * `write` holds (`brainSyncSequences`): its sequence, never lowered, and
 * the source that read it, in one statement.
 */
const sequenceWrite = (
  write: Writes,
  page: {
    connectionId: string;
    feed: string;
    place: string;
    sequence: number;
    source: string;
  }
) =>
  write
    .insert(brainSyncSequences, {
      connectionId: page.connectionId,
      feed: page.feed,
      place: page.place,
      sequence: page.sequence,
      source: page.source,
    })
    .onConflictDoUpdate({
      target: [
        brainSyncSequences.connectionId,
        brainSyncSequences.feed,
        brainSyncSequences.place,
      ],
      set: { sequence: page.sequence, source: page.source },
      setWhere: sql`${brainSyncSequences.sequence} < ${page.sequence}`,
    });

/**
 * Record the sequence while the lease still holds, release it and reset
 * the counters in one batch with the page's audit event, if it did work,
 * and Home's mark, if it changed someone's own mail or calendar.
 */
const settle = async (
  applying: Applying,
  page: Applicable,
  listing: Pick<Source, "listingOpen" | "relisting" | "relistAt">,
  sequence: ReturnType<typeof sequenceWrite>
): Promise<void> => {
  const { env, db, write, outbox, budget, source, counts } = applying;
  const now = Date.now();
  const moved = write
    .update(
      brainSyncSources,
      {
        ...listing,
        leaseId: null,
        leaseUntil: null,
        lastSuccessAt: new Date(now),
        throttled: 0,
        added: 0,
        changed: 0,
        removed: 0,
        // Every erase this page owed is done: they ran before this.
        leavesOwed: false,
      },
      sourceRowOf(source, source.place)
    )
    .returning({ leaseId: brainSyncSources.leaseId });
  const did = counts.added + counts.changed + counts.removed + applying.skipped;
  // The page's one event, only if we still hold the lease (`changes()`).
  const event = outboxedEventWhere(
    outbox,
    appliedEvent(source, { ...counts, skipped: applying.skipped }),
    sql`changes() > 0`
  );
  // The steps an earlier read of this page left, while the lease that
  // keeps the next page from being read is still this read's.
  await replayedSteps(applying, page);
  spend(budget, 1);
  // Home's mark last, on the one before it: the release, or the event
  // that stores one row only after it (`changes()`).
  const due =
    counts.added + counts.changed + counts.removed > 0
      ? marksHomeDue(applying, now)
      : [];
  const [, committed] =
    did === 0
      ? await db.batch([sequence, moved, ...due])
      : await auditedBatch(env, outbox, [sequence, moved, event, ...due]);
  heldAfter(committed);
  await recordSteps(applying);
};

/** A time a grouped read gave in milliseconds, as ISO 8601; null as null. */
const isoOf = (ms: number | null): string | null =>
  ms === null ? null : new Date(ms).toISOString();

/**
 * Where a declared sync's places stand at connect, for the staff's view
 * of the Brain (`syncForStaff`): failing (a read failed, or the vendor's
 * rate limit holds it), its latest error by code and time (a failure's
 * when it was, a rate limit's since when it holds), behind since when (a
 * run of the clock went by without connect reading a place due), and why
 * a place couldn't be read there, if one couldn't
 * (`BrainSyncConnection.unread`).
 */
interface SyncStanding {
  failing: boolean;
  error: { code: string; at: number } | null;
  behindSince: number | null;
  unread: BrainSyncConnection["unread"];
}

/**
 * Where one place stands at connect at `now`, from connect's state of it
 * (`BrainSyncState`): codes core names, never what a vendor said. A
 * connection that needs connecting again is `sync.inactive`, a failure
 * `sync.failed` and a rate limit `sync.throttled`,
 * the first before the others, which end only once it is connected again.
 */
const placeAtConnect = (state: BrainSyncState, now: number): SyncStanding => {
  let error: SyncStanding["error"] = null;
  if (state.inactiveAt !== null) {
    error = { code: "sync.inactive", at: state.inactiveAt };
  } else if (state.failedAt !== null) {
    error = { code: "sync.failed", at: state.failedAt };
  } else if (state.limitedSince !== null) {
    error = { code: "sync.throttled", at: state.limitedSince };
  }
  return {
    failing: error !== null,
    error,
    behindSince: state.pollAt < now - pollMs ? state.pollAt : null,
    unread: undefined,
  };
};

/** A place connect couldn't say anything of, and why. */
const unreadAtConnect = (
  unread: NonNullable<SyncStanding["unread"]>
): SyncStanding => ({
  failing: false,
  error: null,
  behindSince: null,
  unread,
});

/** The earlier of two times, either null for none. */
const earlierOf = (one: number | null, other: number | null): number | null => {
  if (one === null) {
    return other;
  }
  return other === null ? one : Math.min(one, other);
};

/**
 * Two places, or core's view and connect's, as one connection's
 * sync: failing if either is, the later error, the earlier behind, and
 * connect unreachable over a place it doesn't read.
 */
const mergedAtConnect = (
  one: SyncStanding,
  other: SyncStanding
): SyncStanding => {
  let error = one.error ?? other.error;
  if (one.error !== null && other.error !== null) {
    error = other.error.at > one.error.at ? other.error : one.error;
  }
  return {
    failing: one.failing || other.failing,
    error,
    behindSince: earlierOf(one.behindSince, other.behindSince),
    unread:
      one.unread === "unreachable" || other.unread === "unreachable"
        ? "unreachable"
        : (one.unread ?? other.unread),
  };
};

/**
 * How long staff's read waits for connect's answer: well inside the time
 * the admin gives the whole read (its `healthTimeoutMs`, 5 s), so a slow
 * connect leaves the rest of Brain health to show.
 */
export const connectStatesWithinMs = 3000;

/**
 * Where every source of the Brain's stands at connect, in one call; none
 * when connect can't be reached or doesn't answer within
 * {@link connectStatesWithinMs}, which is logged: the places it reads are
 * then said to be unread, never fine.
 */
const statesAtConnect = async (
  env: Pick<Env, "CONNECT">
): Promise<BrainSyncState[] | undefined> => {
  try {
    return await withinTime(
      async () => await env.CONNECT.brainSyncStates(),
      connectStatesWithinMs
    );
  } catch (error) {
    log.warn("brain.sync.staff_connect_unread", errorFields(error));
    return undefined;
  }
};

/** A place of a connection's sync, as a key. */
const placeOf = (row: {
  connectionId: string;
  feed: string;
  place: string;
}): string => JSON.stringify([row.connectionId, row.feed, row.place]);

/**
 * Where each connection's declared syncs stand at connect, by
 * `${connection}\n${feed}`: each place core keeps (`declared`, its rows
 * without a kind), and each place connect reads that core keeps no row of
 * yet, as before a first page applied (a library deleted before it was
 * ever read), with its connection's provider. A place core dropped counts
 * no more, whatever connect still reads there. A place core keeps that
 * connect doesn't read is `not_read`; every place core keeps is
 * `unreachable` when connect didn't answer (`states` undefined).
 */
const declaredAtConnect = (
  declared: readonly {
    connectionId: string;
    feed: string;
    place: string;
    provider: string;
    dropped: boolean;
  }[],
  states: readonly BrainSyncState[] | undefined,
  now: number
): Map<string, SyncStanding & { provider: string | undefined }> => {
  const kept = new Set(declared.map(placeOf));
  const read = new Map((states ?? []).map((state) => [placeOf(state), state]));
  const synced = new Map<
    string,
    SyncStanding & { provider: string | undefined }
  >();
  const addPlace = (
    row: { connectionId: string; feed: string },
    at: SyncStanding,
    provider?: string
  ) => {
    const key = `${row.connectionId}\n${row.feed}`;
    const known = synced.get(key);
    synced.set(key, {
      ...(known === undefined ? at : mergedAtConnect(known, at)),
      provider: known?.provider ?? provider,
    });
  };
  for (const row of declared) {
    if (row.dropped) {
      continue;
    }
    const state = read.get(placeOf(row));
    if (states === undefined) {
      addPlace(row, unreadAtConnect("unreachable"), row.provider);
    } else {
      addPlace(
        row,
        state === undefined
          ? unreadAtConnect("not_read")
          : placeAtConnect(state, now),
        row.provider
      );
    }
  }
  for (const state of states ?? []) {
    if (!kept.has(placeOf(state))) {
      addPlace(state, placeAtConnect(state, now), state.provider);
    }
  }
  return synced;
};

/**
 * Staff see a hash of the connection ID, counts, times and errors, never
 * the account, places or contents. Merge core's applied pages with one
 * call to connect for all places, including those without a page yet.
 * Ignore dropped places. If connect is unreachable, mark the places
 * unread instead of reporting success. A place is overdue a day after
 * its next full listing was due. Count places, even within one feed.
 */
export const syncForStaff = async (
  env: Pick<Env, "DB" | "CONNECT">
): Promise<{
  overdueRelists: number;
  connections: BrainSyncConnection[];
  connectAnswered: boolean;
}> => {
  const db = drizzle(env.DB);
  const now = Date.now();
  const s = brainSyncSources;
  const latestError = (column: SQL) =>
    sql`(SELECT ${column} FROM ${brainSyncSources} AS e WHERE e.connection_id = ${s.connectionId} AND e.feed = ${s.feed} AND e.dropped = 0 AND e.last_error_at IS NOT NULL ORDER BY e.last_error_at DESC LIMIT 1)`;
  const [rows, held, declared, states] = await Promise.all([
    db
      .select({
        connectionId: s.connectionId,
        feed: s.feed,
        provider: sql<string>`max(${s.provider})`,
        listing: sql<number>`max(${s.listingOpen})`,
        relisting: sql<number>`max(${s.relisting})`,
        overdue: sql<number>`sum(${s.relistAt} < ${now - readerProofMaxAgeMs})`,
        syncedAt: sql<number | null>`max(${s.lastSuccessAt})`,
        failing: sql<number>`max(${s.lastErrorAt} IS NOT NULL AND (${s.lastSuccessAt} IS NULL OR ${s.lastErrorAt} > ${s.lastSuccessAt}))`,
        errorCode: sql<string | null>`${latestError(sql`e.last_error`)}`,
        errorAt: sql<number | null>`${latestError(sql`e.last_error_at`)}`,
      })
      .from(s)
      .where(eq(s.dropped, false))
      .groupBy(s.connectionId, s.feed)
      .all(),
    db
      .select({
        connectionId: brainSyncItems.connectionId,
        feed: brainSyncItems.feed,
        items: sql<number>`count(*)`,
      })
      .from(brainSyncItems)
      .where(isNotNull(brainSyncItems.store))
      .groupBy(brainSyncItems.connectionId, brainSyncItems.feed)
      .all(),
    db
      .select({
        connectionId: s.connectionId,
        feed: s.feed,
        place: s.place,
        // Its own, so a place added between this read and the grouped
        // one still names its provider.
        provider: s.provider,
        dropped: s.dropped,
      })
      .from(s)
      .all(),
    statesAtConnect(env),
  ]);
  const itemsOf = new Map(
    held.map((row) => [`${row.connectionId}\n${row.feed}`, row.items])
  );
  const atConnect = declaredAtConnect(declared, states, now);
  const fromRows = rows.map((row) => {
    const key = `${row.connectionId}\n${row.feed}`;
    const ownView: SyncStanding = {
      failing: row.failing === 1,
      error:
        row.errorCode === null || row.errorAt === null
          ? null
          : { code: row.errorCode, at: row.errorAt },
      behindSince: null,
      unread: undefined,
    };
    const there = atConnect.get(key);
    atConnect.delete(key);
    return {
      row,
      view: there === undefined ? ownView : mergedAtConnect(ownView, there),
    };
  });
  // Places connect reads of a connection's sync core keeps no row of yet:
  // no page of it applied, so listing from the start, holding nothing.
  const fromConnect = [...atConnect].map(([key, view]) => {
    const [connectionId = "", feed = ""] = key.split("\n");
    return {
      row: {
        connectionId,
        feed,
        provider: view.provider ?? "",
        listing: 1,
        relisting: 0,
        overdue: 0,
        syncedAt: null,
      },
      view,
    };
  });
  const connections = await Promise.all(
    [...fromRows, ...fromConnect].map(
      async ({ row, view }): Promise<BrainSyncConnection> => {
        const hash = await sha256Hex(row.connectionId);
        const activePhase = row.relisting === 1 ? "relisting" : "changes";
        return {
          connection: hash.slice(0, 12),
          provider: row.provider,
          feed: row.feed,
          phase: row.listing === 1 ? "listing" : activePhase,
          items: itemsOf.get(`${row.connectionId}\n${row.feed}`) ?? 0,
          syncedAt: isoOf(row.syncedAt),
          behindSince: isoOf(view.behindSince),
          relistOverdue: row.overdue > 0,
          error:
            view.error === null
              ? null
              : {
                  code: view.error.code,
                  at: new Date(view.error.at).toISOString(),
                },
          failing: view.failing,
          ...(view.unread === undefined ? {} : { unread: view.unread }),
        };
      }
    )
  );
  return {
    overdueRelists: rows.reduce((count, row) => count + row.overdue, 0),
    connections: connections.toSorted(
      (one, other) =>
        one.connection.localeCompare(other.connection) ||
        one.feed.localeCompare(other.feed)
    ),
    connectAnswered: states !== undefined,
  };
};

/**
 * A source's row as it is first written: `fields`, on its first listing,
 * with nothing leased, counted, relisted, dropped or owed.
 */
const newSourceRow = (
  fields: Pick<
    Source,
    | "connectionId"
    | "feed"
    | "place"
    | "personId"
    | "provider"
    | "tenant"
    | "account"
  >
): InsertedRow<typeof brainSyncSources> => ({
  ...fields,
  listingOpen: false,
  dueAt: never,
  // A cut first listing must not leave the source unmonitored forever.
  relistAt: new Date(Date.now() + readerProofMaxAgeMs),
  kind: null,
  seenIn: null,
  cursor: null,
  listing: 1,
  leaseId: null,
  leaseUntil: null,
  lastSuccessAt: null,
  lastError: null,
  added: 0,
  changed: 0,
  removed: 0,
  relistCursor: null,
  relisting: false,
  relistSince: null,
  leavesOwed: false,
  dropped: false,
  relistCatchUp: false,
  lastErrorAt: null,
  picksVersion: null,
  throttled: 0,
});

/**
 * The people's own connections connect lists now (`personalConnections`:
 * active, of a connector of the release, their person's erasure not
 * begun, whatever syncs it has), a page at a time, by connection: core
 * names them to connect for their declared syncs (`brainConnections`).
 * Each one's tenant and own account are written onto the rows of its
 * syncs in the statement that checks, as of the write,
 * that the row is its person's, and that no disconnect closed the
 * connection nor their erasure began: a connection connect lists is
 * never written onto another's rows, nor onto a row core may no longer
 * keep anything through.
 */
const refreshPersonal = async (
  env: Env,
  db: Database,
  budget: Budget
): Promise<Map<string, PersonalConnection>> => {
  const personal = new Map<string, PersonalConnection>();
  let after: string | null = null;
  do {
    spend(budget, 1);
    // oxlint-disable-next-line no-await-in-loop -- a page at a time
    const page = await env.CONNECT.personalConnections({ after });
    const statements = page.connections.map((listed) => {
      personal.set(listed.connectionId, listed);
      const { connectionId, ownerUserId, tenant, account } = listed;
      return db
        .update(brainSyncSources)
        .set({ tenant, account })
        .where(
          sql`${brainSyncSources.connectionId} = ${connectionId} AND ${brainSyncSources.personId} = ${ownerUserId}
            AND (${brainSyncSources.tenant} IS NOT ${tenant} OR ${brainSyncSources.account} IS NOT ${account})
            AND NOT ${closed(connectionId)} AND NOT ${erasureBegan(ownerUserId)}`
        );
    });
    const [first, ...rest] = statements;
    if (first !== undefined) {
      spend(budget, 1);
      // oxlint-disable-next-line no-await-in-loop -- a page at a time
      await db.batch([first, ...rest]);
    }
    after = page.next;
  } while (after !== null);
  return personal;
};

/**
 * Hides at once every place of the shared connection `connectionId`'s
 * sync `feed` that `picks` no longer names, once connect saved the
 * admin's picks (sync-picks.ts), before their save answers (GRA-1719), or
 * of a person's own connection's sync of `listed` places that connect's
 * last whole listing of them no longer names (`syncAtConnect`), in
 * one batch: from the next read on nobody is in an
 * un-picked place's group (brain.ts `withConnections`), and nothing
 * more is kept of it (a page's fence holds only while its place is not
 * dropped: `writesOf`); its copies are erased by the clock
 * (`completeDroppedPlaces`). Only for picks newer than the
 * last whose hide ran (`version`, connect's): an older save's hide that
 * lands late, after a newer one's, drops nothing the newer one picks.
 * Kept as `personId`'s (null for an admin's picks), and only while no
 * disconnect closed the connection and that person's erasure hasn't
 * begun, checked in the statement that writes them: one that overtook
 * connect's answer keeps nothing of it.
 */
export const hideUnpickedPlaces = async (
  env: Pick<Env, "DB">,
  {
    connectionId,
    feed,
    picks,
    version,
    personId,
  }: {
    connectionId: string;
    feed: string;
    picks: readonly string[];
    version: number;
    personId: string | null;
  }
): Promise<void> => {
  const db = drizzle(env.DB);
  const kept = JSON.stringify(picks);
  const newest = sql`EXISTS (SELECT 1 FROM ${brainSyncPicks} WHERE ${brainSyncPicks.connectionId} = ${connectionId} AND ${brainSyncPicks.feed} = ${feed} AND ${brainSyncPicks.version} = ${version} AND ${brainSyncPicks.places} = ${kept})`;
  await db.batch([
    // The picks, unless a newer save's are here already.
    insertWhere(
      db,
      brainSyncPicks,
      { connectionId, feed, version, places: kept, personId },
      sql`NOT ${closed(connectionId)} AND ${personId === null ? sql`1 = 1` : sql`NOT ${erasureBegan(personId)}`}`
    ).onConflictDoUpdate({
      target: [brainSyncPicks.connectionId, brainSyncPicks.feed],
      set: { version, places: kept },
      setWhere: sql`${brainSyncPicks.version} < ${version}`,
    }),
    // A declared sync's places they no longer name, only for the newest
    // picks: no page applies to them from now on (`takeBrainSource`).
    db
      .update(brainSyncSources)
      .set({ dropped: true, leaseId: null, leaseUntil: null })
      .where(
        sql`${brainSyncSources.connectionId} = ${connectionId} AND ${brainSyncSources.feed} = ${feed} AND ${brainSyncSources.dropped} = 0
          AND ${brainSyncSources.place} NOT IN (SELECT value FROM json_each(${kept})) AND ${newest}`
      ),
  ]);
};

/**
 * Drops every place of each shared connection whose records an admin's
 * "Erase what the Brain kept" is erasing (shared-reads.ts, GRA-2066), as
 * an un-pick of all of them does: the clock then erases
 * what they copied (`completeDroppedPlaces`), each copy counted in that
 * erasure, which ends only once none is left (shared-reads.ts `ended`).
 * The places stay picked, so once an admin chooses an audience again,
 * connect lists them again from the start.
 */
const dropErasedPlaces = async (
  db: Database,
  budget: Budget
): Promise<void> => {
  spend(budget, 1);
  await db
    .update(brainSyncSources)
    .set({ dropped: true, leaseId: null, leaseUntil: null })
    .where(
      sql`${brainSyncSources.personId} IS NULL AND ${brainSyncSources.dropped} = 0
        AND EXISTS (SELECT 1 FROM ${connectionBrainErasures} WHERE ${connectionBrainErasures.connectionId} = ${brainSyncSources.connectionId} AND ${connectionBrainErasures.erasing} = 1)`
    );
};

/**
 * Takes the erase of `source`, a place no longer listed, for this run:
 * its row's lease, the token every statement of the erase is fenced by
 * (`writesOf`), unless another run holds it.
 */
const takeDroppedPlace = async (
  db: Database,
  budget: Budget,
  source: Source,
  leaseId: string
): Promise<Writes | undefined> => {
  const now = Date.now();
  spend(budget, 1);
  const [taken] = await db
    .update(brainSyncSources)
    .set({ leaseId, leaseUntil: new Date(now + leaseMs) })
    .where(
      sql`${sourceRowOf(source, source.place)} AND ${brainSyncSources.dropped} = 1 AND (${brainSyncSources.leaseUntil} IS NULL OR ${brainSyncSources.leaseUntil} <= ${now})`
    )
    .returning({ place: brainSyncSources.place });
  return taken === undefined
    ? undefined
    : writesOf({
        db,
        token: leaseId,
        connectionId: source.connectionId,
        feed: source.feed,
        place: source.place,
        dropped: true,
      });
};

/**
 * `completeDroppedPlaces` for one dropped source, which this run took
 * (`write`): each page of its rows begins with its lease renewed, so an
 * erase whose place was listed again, or which another run took over,
 * stops there, and every statement after is fenced by the same token.
 */
const eraseDroppedPlace = async (
  env: Env,
  db: Reads,
  write: Writes,
  budget: Budget,
  source: Source
): Promise<void> => {
  for (;;) {
    spend(budget, 1);
    // oxlint-disable-next-line no-await-in-loop -- a page at a time
    const [still] = await write
      .update(
        brainSyncSources,
        { leaseUntil: new Date(Date.now() + leaseMs) },
        sourceRowOf(source, source.place)
      )
      .returning({ place: brainSyncSources.place });
    if (still === undefined) {
      return;
    }
    spend(budget, 1);
    // oxlint-disable-next-line no-await-in-loop -- a page at a time
    const rows = await db
      .select()
      .from(brainSyncItems)
      .where(itemsOfPlace(source))
      .orderBy(asc(brainSyncItems.itemId))
      .limit(erasedPerPage);
    if (rows.length === 0) {
      break;
    }
    const ids = rows.map(({ itemId }) => itemId);
    // What a stopped run owed first: a key a row is leaving is no one's.
    for (const row of rows) {
      if (row.leaving !== null && row.leavingStore !== null) {
        // oxlint-disable-next-line no-await-in-loop -- within the budget
        await eraseSyncItem(env, budget, source, row.leaving, row.leavingStore);
      }
    }
    // Then each key a row holds, taken from it (leaving, a generation on,
    // so a claim from an earlier read misses it) in a statement that
    // checks it is still in this place: one another place brought over
    // since the read keeps its key (`stillHere`).
    spend(budget, 1);
    // oxlint-disable-next-line no-await-in-loop -- a page at a time
    const taken = await write
      .update(
        brainSyncItems,
        {
          leaving: sql`${brainSyncItems.key}`,
          leavingStore: sql`${brainSyncItems.store}`,
          store: null,
          generation: sql`${brainSyncItems.generation} + 1`,
        },
        sql`${itemsOfPlace(source)} AND ${inList(brainSyncItems.itemId, ids)} AND ${brainSyncItems.store} IS NOT NULL`
      )
      .returning();
    for (const row of taken) {
      if (row.leaving !== null && row.leavingStore !== null) {
        // oxlint-disable-next-line no-await-in-loop -- within the budget
        await eraseSyncItem(env, budget, source, row.leaving, row.leavingStore);
      }
    }
    spend(budget, 1);
    // oxlint-disable-next-line no-await-in-loop -- a page at a time
    await db.batch([
      write.delete(
        brainSyncItems,
        sql`${itemsOfPlace(source)} AND ${inList(brainSyncItems.itemId, ids)} AND ${brainSyncItems.store} IS NULL`
      ),
      // Each copy erased of a shared connection whose records an admin's
      // erase is erasing (`dropErasedPlaces`) is one of the records that
      // erase reports. One of a place un-picked just before is too: it
      // was kept, and is erased while the erase is under way.
      write.update(
        connectionBrainErasures,
        { erased: sql`${connectionBrainErasures.erased} + ${taken.length}` },
        sql`${connectionBrainErasures.connectionId} = ${source.connectionId} AND ${connectionBrainErasures.erasing} = 1 AND ${source.personId === null ? sql`1 = 1` : sql`1 = 0`}`
      ),
    ]);
  }
  // The sequence and the source itself, still under the same
  // token: listed again meanwhile, it stays.
  spend(budget, 1);
  await db.batch([
    write.delete(
      brainSyncSequences,
      sql`${brainSyncSequences.connectionId} = ${source.connectionId} AND ${brainSyncSequences.feed} = ${source.feed} AND ${brainSyncSequences.place} = ${source.place}`
    ),
    write.delete(brainSyncSources, sourceRowOf(source, source.place)),
  ]);
};

/** A place of a declared sync, as core and connect name it. */
const placeKeyOf = ({
  connectionId,
  feed,
  place,
}: {
  connectionId: string;
  feed: string;
  place: string;
}): string => JSON.stringify([connectionId, feed, place]);

/**
 * Erases what each dropped source added (its place no longer listed: a
 * folder deleted), as a disconnect does for a connection, each taken by
 * this run first (`takeDroppedPlace`): each key it holds or was leaving
 * erased in its store, a page of rows at a time, the rows forgotten,
 * then, once none is left, its sequence and the source itself.
 * A declared sync's place only once connect reads it no more
 * (`erasable`, `syncAtConnect`). One that fails is given up, logged and
 * tried again at the next run.
 */
const completeDroppedPlaces = async (
  env: Env,
  db: Database,
  budget: Budget,
  leaseId: string,
  erasable: ReadonlySet<string>
): Promise<void> => {
  spend(budget, 1);
  const dropped = await db
    .select()
    .from(brainSyncSources)
    .where(eq(brainSyncSources.dropped, true));
  for (const source of dropped) {
    if (!erasable.has(placeKeyOf(source))) {
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop -- one source at a time
    const write = await takeDroppedPlace(db, budget, source, leaseId);
    if (write === undefined) {
      continue;
    }
    try {
      // oxlint-disable-next-line no-await-in-loop -- one source at a time
      await eraseDroppedPlace(env, db, write, budget, source);
    } catch (error) {
      // Given up, never left held until its lease runs out.
      // oxlint-disable-next-line no-await-in-loop -- one source at a time
      await write.update(
        brainSyncSources,
        { leaseId: null, leaseUntil: null },
        sourceRowOf(source, source.place)
      );
      if (stoppedFor(error, "budget")) {
        throw error;
      }
      log.warn("brain.sync.place_erasure_owed", {
        connectionId: source.connectionId,
        errorName: errorName(error),
      });
    }
  }
};

/** A disconnect that stopped a native connection, for the sync's erasure. */
export interface SyncDisconnect {
  connectionId: string;
  /** Whose own connection it was; null for a shared one. */
  personId: string | null;
  /** Connect's `connection.disconnect` event's ID. */
  request: string;
  actor: AuditActor;
  at: Date;
}

/**
 * Closes the disconnected connection for Brain sync, for
 * good, before connect's event leaves its outbox (capture-erasures.ts):
 * for a person's own, everything synced into their own store erased at
 * once, in one call (the connection's group, closed, so a late add in it
 * is refused); then, for a shared one too, in one batch, the connection closed here (nothing
 * named under it again), its sources gone, the notices that one of them
 * stopped gone (connector-source-notices.ts, which writes none once it is
 * closed), and the erasure of what it
 * synced into the shared store owed to the clock (`stepSyncErasure`). A
 * repeat of the same disconnect changes nothing. Throws when the Brain or
 * the database failed: the disconnect is held for the next drain.
 */
export const closeSyncOfDisconnect = async (
  env: Env,
  { connectionId, personId, request, actor, at }: SyncDisconnect
): Promise<void> => {
  // A shared connection put nothing in anyone's own store (`planOf`).
  const erased =
    personId === null
      ? 0
      : await eraseOwnGroup(env, {
          personId,
          group: syncGroupOf(connectionId),
          reason: "deleted",
        });
  if (personId !== null) {
    // The disconnect stays in connect's outbox until both stores agree.
    await workspace(env, personalWorkspaceId(personId)).eraseHomeSources(
      personId,
      { connectionId }
    );
  }
  const db = drizzle(env.DB);
  await db.batch([
    // Over the stand-in a disconnect wrote as it answered (`fenceDisconnect`)
    // alone: a repeat of a disconnect already closed changes nothing.
    db
      .insert(brainSyncDisconnects)
      .values({
        connectionId,
        request,
        actor: JSON.stringify(actor),
        requestedAt: at,
        erasing: true,
        erased,
      })
      .onConflictDoUpdate({
        target: brainSyncDisconnects.connectionId,
        set: {
          request,
          actor: JSON.stringify(actor),
          requestedAt: at,
          erasing: true,
          erased,
        },
        setWhere: sql`${brainSyncDisconnects.request} = ''`,
      }),
    db
      .delete(brainSyncSources)
      .where(eq(brainSyncSources.connectionId, connectionId)),
    db
      .delete(brainSyncPicks)
      .where(eq(brainSyncPicks.connectionId, connectionId)),
    db
      .delete(brainSyncSequences)
      .where(eq(brainSyncSequences.connectionId, connectionId)),
    db
      .delete(notifications)
      .where(
        and(
          eq(notifications.connectionId, connectionId),
          inList(notifications.type, [
            "brain_sync_stopped",
            "company_brain_sync_stopped",
          ])
        )
      ),
  ]);
};

/**
 * Closes a person's own native connection `connectionId` here as its
 * disconnect answers (connections.ts `disconnect`), before connect's
 * event of it is drained: a stand-in of the row that drain writes
 * (`closeSyncOfDisconnect`, which takes its place), naming no disconnect
 * and owing nothing, so every write fenced by `closed` (sync's, and the
 * forgetting of single captures: capture-forgetting.ts) stops at once,
 * while the Brain's erasures still wait for the drain. Safe to repeat.
 */
export const fenceDisconnect = async (
  env: Pick<Env, "DB">,
  connectionId: string
): Promise<void> => {
  await drizzle(env.DB)
    .insert(brainSyncDisconnects)
    .values({
      connectionId,
      request: "",
      actor: null,
      requestedAt: new Date(),
      erasing: false,
      erased: 0,
    })
    .onConflictDoNothing();
};

/** The event that ends a disconnect's erasure: by who disconnected, when they did. */
const erasedEvent = async (
  row: typeof brainSyncDisconnects.$inferSelect
): Promise<AuditEvent> => ({
  ...createAuditEvent(
    {
      actor: auditActorSchema.parse(JSON.parse(row.actor ?? "null")),
      action: "brain.sync.erased",
      target: { type: "connection", id: row.connectionId },
      detail: { sources: row.erased },
    },
    "core"
  ),
  id: uuidFromHash(
    await sha256Hex(JSON.stringify(["brain.sync.erased", row.request]))
  ),
  at: row.requestedAt.toISOString(),
});

/**
 * Takes the erase a disconnect of `connectionId` owes for this run: its
 * row's lease, the token every statement of the erase is fenced by
 * (`writesOf`), unless another run holds it.
 */
const takeErasure = async (
  db: Database,
  budget: Budget,
  connectionId: string,
  leaseId: string
): Promise<Writes | undefined> => {
  const now = Date.now();
  spend(budget, 1);
  const [taken] = await db
    .update(brainSyncDisconnects)
    .set({ leaseId, leaseUntil: new Date(now + leaseMs) })
    .where(
      sql`${brainSyncDisconnects.connectionId} = ${connectionId} AND ${brainSyncDisconnects.erasing} = 1 AND (${brainSyncDisconnects.leaseUntil} IS NULL OR ${brainSyncDisconnects.leaseUntil} <= ${now})`
    )
    .returning({ connectionId: brainSyncDisconnects.connectionId });
  return taken === undefined
    ? undefined
    : writesOf({ db, token: leaseId, erasure: connectionId });
};

/**
 * Takes the erasure a disconnect of `connectionId` owes a step on, which
 * this run took (`write`), out of `budget`: each page begins with its
 * lease renewed, so an erase another run took over stops there; the keys
 * it gave the shared store erased and forgotten, a page at a time, and
 * once none is left, its rows forgotten and the erasure ended, with its
 * one event (`brain.sync.erased`, how many sources), in one batch, every
 * statement fenced by the same token. A step that fails leaves what it
 * erased forgotten; the next erases the rest, a key again without change.
 */
const stepSyncErasure = async (
  env: Env,
  db: Database,
  write: Writes,
  connectionId: string,
  budget: Budget
): Promise<void> => {
  const ofDisconnect = sql`${brainSyncDisconnects.connectionId} = ${connectionId}`;
  for (;;) {
    spend(budget, 1);
    // oxlint-disable-next-line no-await-in-loop -- a page at a time
    const [still] = await write
      .update(
        brainSyncDisconnects,
        { leaseUntil: new Date(Date.now() + leaseMs) },
        ofDisconnect
      )
      .returning({ connectionId: brainSyncDisconnects.connectionId });
    if (still === undefined) {
      return;
    }
    spend(budget, 1);
    // oxlint-disable-next-line no-await-in-loop -- a page at a time
    const page = await db
      .select({
        key: brainSyncItems.key,
        store: brainSyncItems.store,
        leaving: brainSyncItems.leaving,
        leavingStore: brainSyncItems.leavingStore,
      })
      .from(brainSyncItems)
      .where(
        sql`${brainSyncItems.connectionId} = ${connectionId} AND (${brainSyncItems.store} = 'shared' OR ${brainSyncItems.leavingStore} = 'shared')`
      )
      .orderBy(asc(brainSyncItems.feed), asc(brainSyncItems.itemId))
      .limit(erasedPerPage);
    if (page.length === 0) {
      break;
    }
    // Its key in the shared store, and the one it was leaving there when a
    // run stopped, if any.
    const keys = page.flatMap(({ key, store, leaving, leavingStore }) => [
      ...(store === "shared" ? [key] : []),
      ...(leavingStore === "shared" && leaving !== null ? [leaving] : []),
    ]);
    for (const key of keys) {
      spend(budget, 1);
      // oxlint-disable-next-line no-await-in-loop -- within the budget
      await eraseSource(env, {
        source: sourceRefOf(key),
        readers: { kind: "none" },
        reason: "deleted",
      });
    }
    spend(budget, 1);
    // oxlint-disable-next-line no-await-in-loop -- a page at a time
    await db.batch([
      write.delete(
        brainSyncItems,
        sql`${brainSyncItems.connectionId} = ${connectionId} AND ${inList(
          brainSyncItems.key,
          page.map(({ key }) => key)
        )}`
      ),
      write.update(
        brainSyncDisconnects,
        { erased: sql`${brainSyncDisconnects.erased} + changes()` },
        ofDisconnect
      ),
    ]);
  }
  spend(budget, 1);
  const row = await db
    .select()
    .from(brainSyncDisconnects)
    .where(
      and(
        eq(brainSyncDisconnects.connectionId, connectionId),
        eq(brainSyncDisconnects.erasing, true)
      )
    )
    .get();
  if (row === undefined) {
    return;
  }
  spend(budget, 1);
  await auditedBatch(env, db, [
    write.delete(
      brainSyncItems,
      sql`${brainSyncItems.connectionId} = ${connectionId}`
    ),
    write.update(
      brainSyncDisconnects,
      // Its event holds who disconnected: the row no longer needs to.
      { erasing: false, actor: null, leaseId: null, leaseUntil: null },
      ofDisconnect
    ),
    outboxedEventWhere(db, await erasedEvent(row), sql`changes() > 0`),
  ]);
};

/**
 * Takes every erasure a disconnect owes a step on (`stepSyncErasure`),
 * oldest first, each taken by this run first (`takeErasure`), out of
 * `budget`. One that fails is given up, logged with its connection and
 * its error's name, and tried again at the next run.
 */
const completeSyncErasures = async (
  env: Env,
  budget: Budget,
  leaseId: string
): Promise<void> => {
  const db = drizzle(env.DB);
  spend(budget, 1);
  const owed = await db
    .select({ connectionId: brainSyncDisconnects.connectionId })
    .from(brainSyncDisconnects)
    .where(eq(brainSyncDisconnects.erasing, true))
    .orderBy(asc(brainSyncDisconnects.requestedAt));
  for (const { connectionId } of owed) {
    // oxlint-disable-next-line no-await-in-loop -- one erasure at a time
    const write = await takeErasure(db, budget, connectionId, leaseId);
    if (write === undefined) {
      continue;
    }
    try {
      // oxlint-disable-next-line no-await-in-loop -- one erasure at a time
      await stepSyncErasure(env, db, write, connectionId, budget);
    } catch (error) {
      // Given up, never left held until its lease runs out.
      // oxlint-disable-next-line no-await-in-loop -- one erasure at a time
      await write.update(
        brainSyncDisconnects,
        { leaseId: null, leaseUntil: null },
        sql`${brainSyncDisconnects.connectionId} = ${connectionId}`
      );
      if (stoppedFor(error, "budget")) {
        throw error;
      }
      log.warn("brain.sync.erasure_owed", {
        connectionId,
        errorName: errorName(error),
      });
    }
  }
};

// The Brain's pages of connectors' declared syncs of Brain items
// (GRA-2311): connect reads them, a page a poll, at the places its rules
// let it on the connections core names (connect's events.ts
// `syncBrainSources`), and keeps each in the Brain's own lane of its
// outbox; core takes them (`takeBrainPages`), reads the content of what
// they name by ID (connect's `readSyncContent`, which serves only what a
// page the Brain's lane holds names), applies each page behind its
// source's lease (`applyBrainPage`),
// and only then settles it (`ackBrainPages`), whose ack of a page's last
// event commits the page at connect: a shared connection's places an
// admin picked, and a person's own connection's own content (their
// calendar, their mailbox), into their own store. Connect's index of a place remembers
// what it sent core, and core keeps what it applied: the two must never
// part. The ways it can go wrong, and what stops each:
//
// - A page applied for the wrong person: whose a place is comes from the
//   connection, as connect says (`connectionOwners`), when its row is
//   added (`addBrainSource`), never from the page or an address its items
//   name; a page whose owner isn't the connection's is rejected, and so is
//   one whose parts disagree (`pagesOf`). Every page after must name the
//   row's person, checked in the statement that takes the row
//   (`takeBrainSource`): one of a shared connection names none.
// - A person's own content in the company's store: a person's own place
//   applies to their own store, in the connection's group (`planOf`,
//   `syncGroupOf`), whatever its kind or the readers its items name, for
//   every sync core takes as its owner's (`routes`: mail, calendars); the
//   shared store refuses an owner's source besides (brain's store).
//   Only their own drive's files go by who may open each (`readers`):
//   one shared with others to the shared store for
//   exactly those its connector names, one only its owner may open, whose
//   readers it couldn't read whole, or whose owner connect confirmed no
//   address for, to their own store. A file whose sharing changed at the
//   same version isn't held where it was (`applyPageItems`): it is read
//   again and crosses, and what leaves the shared store, or is read by
//   fewer there, does so before any content is read.
// - A file named without a usable record proves presence alone. Its old
//   sharing may have been revoked. Keep at most the connected account's
//   existing access until a version and its readers are verified.
// - A person erased, or who may not act, mid-page: their place is taken
//   only while their erasure hasn't begun and they may act, and added only
//   before it began, each in its own statement; a page that can't be
//   taken waits. Their erasure deletes their places, their last pages and
//   what their own store's items were called here (person-erasure.ts),
//   and their own store is erased whole.
// - A disconnect: the connection's group in its
//   person's own store is erased at once and closed to later adds, and no
//   place of it is taken or added after (`closeSyncOfDisconnect`,
//   `closed`).
// - A person's own sync read at a place, which could be another's (a
//   calendar shared with them): it reads their connection whole, at no
//   place, as connect allows alone (its brain-places.ts); a page of
//   theirs at any place is refused all the same (`addBrainSource`). Only
//   a sync whose places their own account lists (`listed`: a mailbox's
//   folders) is read at a place, one connect's last whole listing of
//   them named for that connection and sync, which core's copy of it
//   holds (`brainSyncPicks`) and a page can never add: a page of it at
//   no place, at a place the listing didn't name, or of a shared
//   connection is refused.
// - A shared connection's account read as a whole (the mailbox of the
//   person who connected it for the company): a shared connection is read
//   only at a place an admin picked; a page of it at no place is refused
//   (`addBrainSource`), as connect never reads one (its brain-places.ts).
// - Workflows and Apps: they read the Brain as no person, so never a
//   person's own store (brain-recall.ts); connect never hands a workflow a
//   page of the Brain's (its events.ts `laneOf`).
// - A page of a sync core doesn't take (left in the outbox by a stop that
//   failed): rejected before a place is added for it or any content read.
// - A reader wider than the source allows: a place picked on a shared
//   connection is read by its group alone, whatever its items' readers
//   say (`planOf`), and only while it is picked
//   and the connection's audience holds (`audienced`).
// - Another connection's page applied to this one's place: a page applies
//   only through the row of its own connection, sync and place, taken by
//   this run in a statement that checks the connection is still one the
//   Brain reads (`takeBrainSource`), and every write of it is fenced by
//   that row (`writesOf`). Connect names the connection, the sync and the
//   place of every event itself.
// - Core's picks behind connect's, a save core stopped short of learning
//   of: the picks are connect's fact, and every run's call answers them,
//   with their version, for core's copy to follow (`syncAtConnect`,
//   `hideUnpickedPlaces`): what a save un-picked is dropped and erased,
//   what it picked is read, at the next run at the latest. The places a
//   person's own account lists are followed the same way: a folder their
//   listing no longer names is dropped and erased. Connect answers only a
//   whole listing, never one that failed part-way, so core never takes a
//   folder it couldn't list for one that went.
// - A place added after it was un-picked: a place's row is added only in
//   a statement that finds the place among the picks core hid by last
//   (`brainSyncPicks`, `addBrainSource`); an un-pick that lands after the
//   add drops the row, in the statement that records the picks
//   (`hideUnpickedPlaces`).
// - Core erasing a place while connect still reads it from an index that
//   remembers what it sent, which then never sends what didn't change (a
//   place un-picked and picked again before a run; a stop at connect
//   that failed): core names every place it dropped and hasn't erased to
//   connect, which reads none of them at that call, picked again or not,
//   and stops its source there, its index erased; core erases a place
//   only once connect answers it reads it no more (`syncAtConnect`). A
//   stop that fails costs a run's wait before the erase. A place picked
//   again is then read from nothing.
// - Connect reading a place again from nothing while core keeps what it
//   had (its source stopped while the connection had no audience, or
//   anything else that erased its index): what the place lost meanwhile
//   connect never tells as deleted. Each page names the source at connect
//   that read it, and a page of a source core hasn't applied a page of at
//   that place opens a listing there (`listingOpen`): that source's
//   listings name all the place holds, and the end of the first that
//   connect tells complete takes out what it didn't name (`sweep`).
//   Complete is connect's index's fact, the one by which it deletes what
//   a listing didn't see itself: a listing or relist that saw every
//   record of the place, including those whose content could not be
//   read. Never an unconfirmed empty listing (an outage can also return
//   no records), one given up and started again (its
//   count starts again with it), or a relist that left out a record it
//   couldn't name: each leaves the listing open for the next complete
//   one, whatever pages of changes named meanwhile. The sweep takes only
//   what is stamped with an older listing than its row's.
// - An item kept past its removal otherwise: a page's deletions are
//   erased with the page that names them, each item's parts with it
//   (`unnamedParts`). A message moved
//   between two folders of a mailbox is two keys, one per folder
//   (`<folder>/<message>`), so neither page's order erases the copy that
//   stays; it is missing only until the folder it went to is read; connect sends what a listing or its daily relist of
//   the same index didn't see as deleted itself. An un-pick, an admin's
//   erase and a disconnect all remove the copies core kept.
// - A page applied twice, after a newer one, or of a source connect
//   replaced: the last page applied is kept beside its row
//   (`brainSyncSequences`, its sequence and source), written in the batch
//   that ends the page; connect's index numbers a place's pages on across
//   its sources, so a page of that sequence or older is settled without a
//   write, or rejected if another source read it.
// - A page too big to read whole: its content is read a read at a time,
//   each read's items applied before the next is read (`applyPageItems`),
//   so a run that dies or runs out of budget keeps what it applied, and
//   the page's next delivery reads only what is left.
// - Content of another page than the one applied: connect serves the
//   records of the one page its lane holds for the source until core acks
//   it, and answers any other as not held; one not held stops the pass,
//   what it applied kept, and the page comes again (`contentOf`).
// - A page acked but not applied, or a crash between any two steps: a
//   page is acked only once its batch is written; one taken and not acked
//   is taken again and applied again, which changes nothing done.

/** The sync a declared sync's type names, `<connector>/<sync>`: its name, as core keeps its feed. */
const feedOfType = (type: string): string | undefined => {
  const at = type.indexOf("/");
  const feed = syncFeedSchema.safeParse(at === -1 ? "" : type.slice(at + 1));
  return feed.success ? feed.data : undefined;
};

/** A record of a declared sync of Brain items: an item without its content. */
const brainRecordSchema = syncItemSchema.options[0]
  .omit({ content: true, gone: true })
  .strict();

/** A part of a page of a declared sync of Brain items (`brainPagePartSchema`), each record a Brain item's. */
const brainPageSchema = brainPagePartSchema.extend({
  records: z.array(brainRecordSchema),
});

/** A page of a declared sync's source, its parts as taken so far. */
interface BrainPage {
  connectionId: string;
  type: string;
  feed: string;
  place: string;
  owner: string | null;
  /** Whether its parts named different owners, or some one and some none. */
  mixed: boolean;
  sequence: number;
  /** The source at connect that read it (`brainSyncSequences`). */
  source: string;
  parts: number;
  stream: BrainPagePart["stream"];
  more: boolean;
  /** Whether this listing authoritatively accounts for the whole place. */
  complete: boolean;
  listedAt: number | undefined;
  /** Each part's event's ID at connect, by its part. */
  events: Map<number, string>;
  /** When connect put the first of its parts in its outbox, on connect's clock. */
  createdAt: number;
  records: z.infer<typeof brainRecordSchema>[];
  deleted: string[];
  kept: string[];
}

/** The events `taken` carries, as pages, and the IDs of those core can't read. */
const pagesOf = (
  taken: readonly OutboxedConnectorEvent[]
): { pages: BrainPage[]; unreadable: string[] } => {
  const pages = new Map<string, BrainPage>();
  const unreadable: string[] = [];
  for (const { id, event, createdAt } of taken) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(event);
    } catch {
      parsed = undefined;
    }
    const read = connectorEventSchema.safeParse(parsed);
    const payload = brainPageSchema.safeParse(read.data?.payload);
    const feed = read.success ? feedOfType(read.data.type) : undefined;
    if (!read.success || !payload.success || feed === undefined) {
      unreadable.push(id);
      continue;
    }
    const { connection, type, resource = "", owner } = read.data;
    const key = JSON.stringify([
      connection,
      type,
      resource,
      payload.data.sequence,
      payload.data.source,
    ]);
    const page: BrainPage = pages.get(key) ?? {
      connectionId: connection,
      type,
      feed,
      place: resource,
      owner,
      mixed: false,
      sequence: payload.data.sequence,
      source: payload.data.source,
      parts: payload.data.parts,
      stream: payload.data.stream,
      more: payload.data.more,
      complete: payload.data.complete,
      listedAt: payload.data.listedAt,
      events: new Map(),
      createdAt,
      records: [],
      deleted: [],
      kept: [],
    };
    // Every part names the page's one owner, or none does: a page whose
    // parts disagree is no one's, and is rejected unread.
    page.mixed ||= page.owner !== owner;
    page.createdAt = Math.min(page.createdAt, createdAt);
    if (!page.events.has(payload.data.part)) {
      page.events.set(payload.data.part, id);
      page.records.push(...payload.data.records);
      page.deleted.push(...payload.data.deleted);
      page.kept.push(...(payload.data.kept ?? []));
    }
    pages.set(key, page);
  }
  return { pages: [...pages.values()], unreadable };
};

/**
 * The connections the Brain reads declared syncs of, as core names them
 * to connect: each shared connection with an audience, none whose records
 * an erasure is erasing or a disconnect closed, and each person's own
 * connection connect listed this run (`personal`, from `refreshPersonal`:
 * active, their person's erasure not begun). Finish both listings before
 * naming anything: an interruption must never look like a revocation.
 */
const brainConnections = async (
  db: Database,
  budget: Budget,
  personal: ReadonlyMap<string, PersonalConnection>
): Promise<string[]> => {
  const named = new Set(personal.keys());
  const id = connectionAudiences.connectionId;
  let after: string | undefined;
  do {
    spend(budget, 1);
    // oxlint-disable-next-line no-await-in-loop -- each page starts after the last
    const rows = await db
      .select({ connectionId: id })
      .from(connectionAudiences)
      .where(
        and(
          sql`${audienced(sql`${id}`)} AND NOT ${closed(sql`${id}`)}`,
          after === undefined ? undefined : gt(id, after)
        )
      )
      .orderBy(id)
      .limit(brainConnectionsMax);
    for (const { connectionId } of rows) {
      named.add(connectionId);
    }
    after =
      rows.length === brainConnectionsMax
        ? rows.at(-1)?.connectionId
        : undefined;
  } while (after !== undefined);
  return [...named].toSorted(compareBrainConnections);
};

/** The row of `page`'s source, as SQL. */
const brainSourceOf = (page: BrainPage): SQL =>
  sql`${brainSyncSources.connectionId} = ${page.connectionId} AND ${brainSyncSources.feed} = ${page.feed} AND ${brainSyncSources.place} = ${page.place}`;

/**
 * Takes the row of `page`'s source for this run (`leaseId`), unless
 * another run holds it, the place was dropped (an un-pick, an erase), the
 * page isn't its person's (a shared connection's row has none, and its
 * pages name none), or the connection is no longer one the Brain may keep
 * anything of: closed by a disconnect; a shared one without an audience
 * (`audienced`); a person's own once their erasure began, or while they
 * may not act (suspended, until suspension lifts).
 */
const takeBrainSource = async (
  db: Database,
  budget: Budget,
  page: BrainPage,
  leaseId: string
): Promise<Source | undefined> => {
  const now = Date.now();
  spend(budget, 1);
  const [taken] = await db
    .update(brainSyncSources)
    .set({ leaseId, leaseUntil: new Date(now + leaseMs) })
    .where(
      sql`${brainSourceOf(page)} AND ${brainSyncSources.dropped} = 0
        AND (${brainSyncSources.leaseUntil} IS NULL OR ${brainSyncSources.leaseUntil} <= ${now})
        AND NOT ${closed(page.connectionId)}
        AND ${
          page.owner === null
            ? sql`${brainSyncSources.personId} IS NULL AND ${audienced(page.connectionId)}`
            : sql`${brainSyncSources.personId} = ${page.owner} AND NOT ${erasureBegan(page.owner)} AND ${mayAct(page.owner)}`
        }`
    )
    .returning();
  return taken;
};

/**
 * Whether connect names `page`'s place for its connection's sync, as
 * core's copy holds it (`brainSyncPicks`): an admin's pick on a shared
 * connection, or a place a person's own account lists (a mailbox's
 * folder) that connect's last whole listing found, kept as the page's
 * person's (none for a shared connection's): neither stands in for the
 * other.
 */
const placeNamed = (page: BrainPage): SQL =>
  sql`EXISTS (SELECT 1 FROM ${brainSyncPicks}, json_each(${brainSyncPicks.places}) AS picked
    WHERE ${brainSyncPicks.connectionId} = ${page.connectionId} AND ${brainSyncPicks.feed} = ${page.feed} AND ${brainSyncPicks.personId} IS ${page.owner} AND picked.value = ${page.place})`;

/**
 * Adds the row of `page`'s source, never due (connect reads it), as whose
 * connect says its connection is (`connectionOwners`), never as the page
 * says: refused where the page names another owner than the connection's,
 * or one on a shared connection. On a shared connection, only at a place
 * (a page of the whole connection is refused), where that place is among
 * the picks core hid by last (`placeNamed`), never for a sync of `listed`
 * places, no
 * disconnect closed it and it has an audience: a page read before an
 * un-pick never brings the place back. On a person's own, as theirs,
 * where no disconnect closed it and their erasure hasn't begun: for the
 * whole connection (place `''`), or, for a sync of `listed` places, only
 * at a place connect's last whole listing named (`placeNamed`), which a
 * page can never add; a page of either at the other is refused, and with
 * the tenant and own account connect listed it with this run, if it did
 * as theirs (`refreshPersonal`, which keeps them since). One there
 * already, a dropped one too, stays as it is.
 */
const addBrainSource = async (
  env: Env,
  db: Database,
  budget: Budget,
  page: BrainPage,
  listed: boolean,
  personal: ReadonlyMap<string, PersonalConnection>
): Promise<"added" | "refused"> => {
  spend(budget, 1);
  const [owner] = await env.CONNECT.connectionOwners([page.connectionId]);
  if (owner === undefined) {
    return "added";
  }
  if (owner.ownerUserId !== page.owner) {
    return "refused";
  }
  if (owner.ownerUserId === null) {
    // A shared connection is read only at a place an admin picked, never
    // as a whole: its account's own mail and files are no one's to share,
    // nor at the places its account lists (`listed`: its mailbox's
    // folders), which only a person's own connection is read at.
    if (page.place === "" || listed) {
      return "refused";
    }
    spend(budget, 1);
    await insertWhere(
      db,
      brainSyncSources,
      newSourceRow({
        connectionId: page.connectionId,
        feed: page.feed,
        place: page.place,
        personId: null,
        provider: owner.provider,
        tenant: null,
        account: null,
      }),
      sql`NOT ${closed(page.connectionId)} AND ${audienced(page.connectionId)} AND ${placeNamed(page)}`
    ).onConflictDoNothing();
    return "added";
  }
  if ((page.place === "") === listed) {
    return "refused";
  }
  const person = owner.ownerUserId;
  const known = personal.get(page.connectionId);
  const { tenant, account } =
    known?.ownerUserId === person ? known : { tenant: null, account: null };
  spend(budget, 1);
  await insertWhere(
    db,
    brainSyncSources,
    newSourceRow({
      connectionId: page.connectionId,
      feed: page.feed,
      place: page.place,
      personId: person,
      provider: owner.provider,
      tenant,
      account,
    }),
    sql`NOT ${closed(page.connectionId)} AND NOT ${erasureBegan(person)} AND ${listed ? placeNamed(page) : sql`1 = 1`}`
  ).onConflictDoNothing();
  return "added";
};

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
  // An unversioned download cannot be attributed to the listed editor.
  // A reader change (no download) uses the version already held.
  changedBy:
    read !== null && read.version === undefined ? null : record.changedBy,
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
const applyPageItems = async (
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

/** What became of a page core took: applied (or applied already), waiting, or refused. */
type PageOutcome = "applied" | "waits" | "refused";

/**
 * Connect sends the last page even if no record changed. Track its
 * schedule independently of permission to sweep. Only a whole listing
 * refreshes the deadline.
 */
const listingAfter = async (
  { source, db, budget }: Applying,
  page: BrainPage
) => {
  const { listingOpen, relistAt, relisting } = source;
  if (page.stream !== "listing") {
    return { listingOpen, relistAt, relisting };
  }
  if (page.more) {
    return { listingOpen, relistAt, relisting: !listingOpen };
  }
  // After an index reset, Connect can report a whole empty listing while
  // Core still holds files. Their readers haven't been verified.
  if (listingOpen && !page.complete && page.listedAt !== undefined) {
    spend(budget, 1);
    const [held] = await db
      .select({ id: brainSyncItems.itemId })
      .from(brainSyncItems)
      .where(and(itemsOfPlace(source), isNotNull(brainSyncItems.store)))
      .limit(1);
    if (held !== undefined) {
      return { listingOpen, relistAt, relisting: false };
    }
  }
  const due =
    page.listedAt === undefined
      ? relistAt
      : new Date(
          await relistDueAt(
            {
              connectionId: page.connectionId,
              type: page.type,
              resource: page.place,
            },
            page.listedAt
          )
        );
  return {
    listingOpen: listingOpen && !page.complete,
    relisting: false,
    relistAt: due,
  };
};

/**
 * Applies `page` to the Brain through its source's row, which this run
 * took (`taken`). A page of the sequence applied last or older is one
 * applied already, of the same source, or of a source connect replaced
 * since, refused. The first page of a source core hasn't applied a page
 * of opens a listing of the place: connect's index of it is new (a
 * place read again from nothing), so its first listing names
 * all the place holds, and the end of a listing connect tells complete
 * takes out what it did not name. An unconfirmed empty listing or
 * a relist cut short leaves the
 * listing open for the next complete one. Then any erase a stopped
 * run left, the page's deletions and what the Brain holds at its version,
 * then the rest, a read of content at a time, each applied before the
 * next is read, so a run that dies or runs out of budget keeps what it
 * applied; then the row moved past the page, in one batch with its
 * sequence, source and its one event.
 */
const applyBrainPage = async (
  env: Env,
  db: Database,
  budget: Budget,
  page: BrainPage,
  { kind, routes, versions }: Taken,
  taken: Source,
  leaseId: string,
  marksHome: boolean
): Promise<PageOutcome> => {
  const write = pageWritesOf(db, taken, leaseId);
  spend(budget, 1);
  const [recorded] = await db
    .select()
    .from(brainSyncSequences)
    .where(
      sql`${brainSyncSequences.connectionId} = ${page.connectionId} AND ${brainSyncSequences.feed} = ${page.feed} AND ${brainSyncSequences.place} = ${page.place}`
    );
  if (recorded !== undefined && page.sequence <= recorded.sequence) {
    await write.update(
      brainSyncSources,
      { leaseId: null, leaseUntil: null },
      brainSourceOf(page)
    );
    // Connect's index of a place numbers its pages on across its sources:
    // an older page of another source is one read before the place was
    // read again from nothing.
    return page.source === recorded.source ? "applied" : "refused";
  }
  const opening = recorded?.source !== page.source;
  let source = taken;
  if (opening) {
    spend(budget, 1);
    await write.update(
      brainSyncSources,
      { listing: taken.listing + 1, listingOpen: true },
      brainSourceOf(page)
    );
    source = {
      ...taken,
      listing: taken.listing + 1,
      listingOpen: true,
      relisting: false,
      relistSince: null,
    };
  }
  const applying: Applying = {
    env,
    db,
    outbox: db,
    write,
    source,
    sequence: page.sequence,
    speakers: await speakersOf(env, db, budget, page, source, kind),
    budget,
    readAt: new Date(),
    skipped: 0,
    // A listing's items are the Brain's archive, a change's recent.
    priority: page.stream === "listing" ? "archive" : "recent",
    kind,
    routes,
    marksHome,
    counts: {
      added: source.added,
      changed: source.changed,
      removed: source.removed,
    },
    steps: [],
    stepped: new Set(),
    replay: source.added + source.changed + source.removed > 0,
  };
  await finishOwedLeaves(applying);
  await stampListing(applying, page.kept);
  if (!(await applyPageItems(applying, page, versions === "ordered"))) {
    return "waits";
  }
  const listing = await listingAfter(applying, page);
  if (source.listingOpen && !listing.listingOpen) {
    await sweep(applying);
  }
  const applicable: Applicable = {
    items: [
      ...page.deleted.map((id) => ({ gone: true as const, id })),
      ...page.records.map((record) => recordItem(record, null)),
    ],
  };
  await settle(applying, applicable, listing, sequenceWrite(write, page));
  return "applied";
};

/**
 * Applies the page `page`, if its connection is one the Brain reads:
 * through its source's row, taken for this run, added first if it has
 * none (`addBrainSource`), given up again however the page ends. What
 * became of it; waiting, where it has no row the Brain may keep anything
 * through.
 */
const applyTaken = async (
  env: Env,
  db: Database,
  budget: Budget,
  page: BrainPage,
  taken: Taken,
  { named, personal, sharedTenants }: AtConnect,
  leaseId: string,
  marksHome: boolean
): Promise<PageOutcome> => {
  if (!named.has(page.connectionId)) {
    return "waits";
  }
  let source = await takeBrainSource(db, budget, page, leaseId);
  if (source === undefined) {
    if (
      (await addBrainSource(env, db, budget, page, taken.listed, personal)) ===
      "refused"
    ) {
      return "refused";
    }
    source = await takeBrainSource(db, budget, page, leaseId);
  }
  if (source === undefined) {
    return "waits";
  }
  try {
    const outcome = await applyBrainPage(
      env,
      db,
      budget,
      page,
      taken,
      source.personId === null
        ? { ...source, tenant: sharedTenants.get(source.connectionId) ?? null }
        : source,
      leaseId,
      marksHome
    );
    if (outcome === "waits") {
      await pageWritesOf(db, source, leaseId).update(
        brainSyncSources,
        { leaseId: null, leaseUntil: null },
        brainSourceOf(page)
      );
    }
    return outcome;
  } catch (error) {
    // Given up, never left held until its lease runs out.
    await pageWritesOf(db, source, leaseId).update(
      brainSyncSources,
      {
        leaseId: null,
        leaseUntil: null,
        ...(stoppedFor(error, "budget")
          ? {}
          : { lastError: "sync.failed", lastErrorAt: new Date() }),
      },
      brainSourceOf(page)
    );
    throw error;
  }
};

/**
 * A declared sync core takes: the kind of its items as a person's steps
 * name them (`stepped`), whether its places are those a person's own
 * account lists (a mailbox's folders), which connect's whole listing of
 * them names (`listed`, followed as picks are: `syncAtConnect`), and how
 * its items on a person's own connection are placed (`routes`, `planOf`):
 * a person's own drive by who may open each file, every other its
 * owner's alone.
 */
interface Taken {
  kind: Kind;
  listed: boolean;
  routes: Routes;
  /**
   * Its versions are whole numbers that only grow (`ordered`), so a read
   * of content behind the version a page names is told from one past it
   * (`whereRead`).
   */
  versions?: "ordered";
}

/** Routing policy for each Brain sync, keyed by its declared connector event. */
const brainSyncsTaken: Readonly<Record<string, Taken>> = {
  "microsoft-365/drive": { kind: "file", listed: false, routes: "readers" },
  "microsoft-365/libraries": { kind: "file", listed: false, routes: "owner" },
  "microsoft-365/calendar": { kind: "event", listed: false, routes: "owner" },
  "microsoft-365/mail": { kind: "mail", listed: true, routes: "owner" },
  "google-workspace/calendar": {
    kind: "event",
    listed: false,
    routes: "owner",
  },
  // Drive's `version`: "A monotonically increasing version number for the
  // file", an int64 (https://developers.google.com/workspace/drive/api/reference/rest/v3/files).
  "google-workspace/drive": {
    kind: "file",
    listed: false,
    routes: "readers",
    versions: "ordered",
  },
  "google-workspace/shared-drives": {
    kind: "file",
    listed: false,
    routes: "owner",
    versions: "ordered",
  },
  "google-workspace/gmail": { kind: "mail", listed: false, routes: "owner" },
};

/** Whether this release serves a Brain sync for the provider. */
export const takesBrainSync = (provider: string): boolean => {
  const declared = Object.hasOwn(nativeBrainSyncs, provider)
    ? nativeBrainSyncs[provider]
    : undefined;
  return (declared ?? []).some((type) => Object.hasOwn(brainSyncsTaken, type));
};

/**
 * The version of the picks core holds (`brainSyncPicks`) of each
 * connection's sync `picks` names, by `placeKeyOf` with no place, in one
 * statement.
 */
const picksVersionsOf = async (
  db: Database,
  budget: Budget,
  picks: readonly BrainSyncPlaces[]
): Promise<Map<string, number>> => {
  if (picks.length === 0) {
    return new Map();
  }
  spend(budget, 1);
  const rows = await db
    .select({
      connectionId: brainSyncPicks.connectionId,
      feed: brainSyncPicks.feed,
      version: brainSyncPicks.version,
    })
    .from(brainSyncPicks)
    .where(
      sql`${brainSyncPicks.connectionId} IN (SELECT value FROM json_each(${JSON.stringify(
        [...new Set(picks.map(({ connectionId }) => connectionId))]
      )}))`
    );
  return new Map(
    rows.map(({ connectionId, feed, version }) => [
      placeKeyOf({ connectionId, feed, place: "" }),
      version,
    ])
  );
};

/** The feeds of the declared syncs core takes whose places are listed (`listed`), or not. */
const feedsTaken = (listed: boolean): ReadonlySet<string> =>
  new Set(
    Object.entries(brainSyncsTaken).flatMap(([type, taken]) => {
      const feed = taken.listed === listed ? feedOfType(type) : undefined;
      return feed === undefined ? [] : [feed];
    })
  );

/**
 * What core's copy follows of connect's answer, each as whose it is: an
 * admin's picks only of a shared connection (none of `personal`) and a
 * sync of picked places, as no person's; a listing only of a person's own
 * connection and a sync of listed places, as the connection's person
 * (`personal`, core's own record of it). Any other entry is passed over:
 * a pick never stands in for a person's listing, nor the reverse.
 */
const followedOf = (
  answer: BrainSourcesHeld,
  personal: ReadonlyMap<string, PersonalConnection>
): (BrainSyncPlaces & { personId: string | null })[] => {
  const picked = feedsTaken(false);
  const listedFeeds = feedsTaken(true);
  return [
    ...answer.picks.flatMap((picks) =>
      personal.has(picks.connectionId) || !picked.has(picks.feed)
        ? []
        : [{ ...picks, personId: null }]
    ),
    ...answer.listed.flatMap((listing) => {
      const personId = personal.get(listing.connectionId)?.ownerUserId;
      return personId === undefined || !listedFeeds.has(listing.feed)
        ? []
        : [{ ...listing, personId }];
    }),
  ];
};

/** Hide places missing from newer picks or listings before taking any pages. */
const followBrainPlaces = async (
  env: Env,
  db: Database,
  budget: Budget,
  personal: ReadonlyMap<string, PersonalConnection>,
  answer: BrainSourcesHeld
): Promise<void> => {
  const followed = followedOf(answer, personal);
  const heldPicks = await picksVersionsOf(db, budget, followed);
  for (const { connectionId, feed, version, places, personId } of followed) {
    // Core holds these picks, or newer, hidden already in their batch.
    if (
      (heldPicks.get(placeKeyOf({ connectionId, feed, place: "" })) ?? -1) >=
      version
    ) {
      continue;
    }
    spend(budget, 1);
    // oxlint-disable-next-line no-await-in-loop -- one connection's sync at a time
    await hideUnpickedPlaces(env, {
      connectionId,
      feed,
      picks: places,
      version,
      personId,
    });
  }
};

/** What core and connect settled of the Brain's declared syncs at a run. */
interface AtConnect {
  /** The connections core named. */
  named: ReadonlySet<string>;
  /** The people's own connections connect listed (`refreshPersonal`). */
  personal: ReadonlyMap<string, PersonalConnection>;
  sharedTenants: ReadonlyMap<string, string>;
  /** The dropped places connect reads no more, which core may erase now. */
  erasable: ReadonlySet<string>;
}

/**
 * Names to connect what the Brain reads of declared syncs: the
 * connections (`brainConnections`), the syncs it takes, and the places
 * core dropped and hasn't erased yet, which connect reads no more from
 * this call on, its index of each erased. Then core's copy of the picks
 * follows connect's (`hideUnpickedPlaces`, by their version, so a save
 * core stopped short of learning of still lands), and of the places each
 * person's own connection lists (`personal`, by its person) alike: picks
 * only of a shared connection's sync of picked places, a listing only of
 * a person's own connection's sync of listed places, any other entry
 * passed over (`followedOf`). Of the dropped
 * places, those connect no longer reads may be erased: never one connect
 * still reads from an index that remembers what it sent, so a place
 * picked again is read from nothing. If a call fails, no pages are
 * taken or dropped places erased until a run covers all ranges.
 */
const syncAtConnect = async (
  env: Env,
  db: Database,
  budget: Budget,
  personal: ReadonlyMap<string, PersonalConnection>
): Promise<AtConnect | undefined> => {
  const connections = await brainConnections(db, budget, personal);
  spend(budget, 1);
  const dropped = await db
    .select({
      connectionId: brainSyncSources.connectionId,
      feed: brainSyncSources.feed,
      place: brainSyncSources.place,
    })
    .from(brainSyncSources)
    .where(sql`${brainSyncSources.dropped} = 1`)
    .orderBy(
      brainSyncSources.connectionId,
      brainSyncSources.feed,
      brainSyncSources.place
    )
    .limit(brainDroppedMax);
  // Cover even an empty set, gaps between pages and the tail beyond
  // the last named ID. Those are exactly where revoked connections lie.
  const ranges = [];
  let offset = 0;
  do {
    const after = connections[offset - 1] ?? null;
    const page = connections.slice(offset, offset + brainConnectionsMax);
    offset += page.length;
    const through = offset < connections.length ? (page.at(-1) ?? null) : null;
    // Dropped places have the same ordering and may belong to a connection
    // no longer named. Send each with the range that can stop its source.
    const next =
      through === null
        ? -1
        : dropped.findIndex(
            ({ connectionId }) =>
              compareBrainConnections(connectionId, through) > 0
          );
    const places = dropped.splice(0, next < 0 ? dropped.length : next);
    ranges.push({ after, through, page, places });
  } while (offset < connections.length);

  // Rotate the first range every tick so every range gets a turn at
  // the shared listing window. Connect polls once the walk wraps around.
  const first = Math.floor(Date.now() / pollMs) % ranges.length;
  const erasable = new Set<string>();
  const sharedTenants = new Map<string, string>();
  let progress: BrainSourcesHeld["next"];
  for (const { after, through, page, places } of [
    ...ranges.slice(first),
    ...ranges.slice(0, first),
  ]) {
    spend(budget, 1);
    let answer: BrainSourcesHeld;
    try {
      // oxlint-disable-next-line no-await-in-loop -- one complete range at a time
      answer = await env.CONNECT.syncBrainSources({
        connections: page,
        range: { after, through, progress },
        syncs: Object.keys(brainSyncsTaken),
        dropped: places,
      });
    } catch (error) {
      log.warn("brain.sync.connect_failed", { errorName: errorName(error) });
      return undefined;
    }
    progress = answer.next;
    for (const { connectionId, tenant } of answer.picks) {
      if (tenant !== null) {
        sharedTenants.set(connectionId, tenant);
      }
    }
    // oxlint-disable-next-line no-await-in-loop -- bound the picks and listings kept at once
    await followBrainPlaces(env, db, budget, personal, answer);
    const held = new Set(answer.held.map(placeKeyOf));
    for (const place of places.map(placeKeyOf)) {
      if (!held.has(place)) {
        erasable.add(place);
      }
    }
  }
  if (progress !== undefined) {
    return undefined;
  }
  return { named: new Set(connections), personal, sharedTenants, erasable };
};

/** Declared sync types read by Home (personal mail and calendar feeds only). */
const homeDeltaSyncTypes: readonly string[] = Object.entries(
  brainSyncsTaken
).flatMap(([type, { kind }]) =>
  kind === "mail" || kind === "event" ? [type] : []
);

/** Tight bounds for an on-demand Home delta sync (`syncPersonalHomeDelta`). */
const homeDeltaCallsMax = 150;
const homeDeltaMaxPasses = 2;

/**
 * Applies one batch of outboxed Brain pages (`outboxed`), settles them with
 * `ackBrainPages`, and reports how many events were settled, whether any
 * applied page still has more pages waiting (`more`), and the connections of
 * which a page wasn't applied (`behind`).
 */
const applyOutboxedBrainPages = async (
  env: Env,
  db: Database,
  budget: Budget,
  leaseId: string,
  atConnect: AtConnect,
  outboxed: readonly OutboxedConnectorEvent[],
  marksHome: boolean
): Promise<{
  settled: number;
  appliedWithMore: boolean;
  behind: ReadonlySet<string>;
}> => {
  const { pages, unreadable } = pagesOf(outboxed);
  const applied = new Set<(typeof pages)[number]>();
  const done: string[] = [];
  const failed: string[] = [];
  let appliedWithMore = false;
  let stopped: SyncStoppedError | undefined;
  for (const page of pages) {
    if (page.events.size < page.parts || stopped !== undefined) {
      continue;
    }
    const ids = [...page.events.values()];
    const taken = Object.hasOwn(brainSyncsTaken, page.type)
      ? brainSyncsTaken[page.type]
      : undefined;
    // A sync core doesn't take (connect stops reading one core no longer
    // names, but a stop can fail), or a page whose parts name different
    // owners: refused before anything of it is added or read.
    if (taken === undefined || page.mixed) {
      unreadable.push(...ids);
      continue;
    }
    try {
      // oxlint-disable-next-line no-await-in-loop -- one page at a time
      const outcome = await applyTaken(
        env,
        db,
        budget,
        page,
        taken,
        atConnect,
        leaseId,
        marksHome
      );
      if (outcome === "applied") {
        applied.add(page);
        appliedWithMore ||= page.more;
      }
      ({ applied: done, waits: failed, refused: unreadable })[outcome].push(
        ...ids
      );
    } catch (error) {
      if (error instanceof SyncStoppedError && error.why === "budget") {
        stopped = error;
        continue;
      }
      log.warn("brain.sync.page_failed", {
        connectionId: page.connectionId,
        errorName: errorName(error),
      });
      failed.push(...ids);
    }
  }
  const settled = done.length + failed.length + unreadable.length;
  if (settled > 0) {
    await env.CONNECT.ackBrainPages({
      done,
      failed,
      triggered: [],
      expired: [],
      rejected: unreadable,
    });
  }
  if (stopped !== undefined) {
    throw stopped;
  }
  return {
    settled,
    appliedWithMore,
    behind: new Set(
      pages.flatMap((page) => (applied.has(page) ? [] : [page.connectionId]))
    ),
  };
};

/**
 * Takes what connect read of the declared syncs of Brain items on the
 * connections core named (`named`), applies each page
 * (`applyBrainPage`), and settles what it took: a page applied, or one
 * applied already, as done; one whose source has no row the Brain may
 * keep anything through, whose content waits, or that failed, as failed,
 * taken again later; one core can't read, of a sync it doesn't take,
 * whose owner isn't its connection's (or its parts name different ones),
 * of a person's own connection at a place, of a shared connection as a
 * whole, or of a source connect replaced since, as rejected. A page of which not every part is taken yet waits for the
 * next take. Until no page is left, or `budget` is spent: what was
 * applied is settled first.
 */
const applyBrainPages = async (
  env: Env,
  db: Database,
  budget: Budget,
  leaseId: string,
  atConnect: AtConnect
): Promise<void> => {
  for (;;) {
    spend(budget, 1);
    // oxlint-disable-next-line no-await-in-loop -- a take after each ack
    const outboxed = await env.CONNECT.takeBrainPages();
    // oxlint-disable-next-line no-await-in-loop -- a take after each ack
    const { settled } = await applyOutboxedBrainPages(
      env,
      db,
      budget,
      leaseId,
      atConnect,
      outboxed,
      true
    );
    if (settled === 0 || outboxed.length < connectorEventsTakeMax) {
      return;
    }
  }
};

/**
 * Fast, bounded on-demand delta sync for one person's Home-enabled personal
 * mail and calendar connections (`HomeRpc.makeBrief`): wakes quiet sources in
 * connect (respecting rate-limit and error backoff), pulls at most 2 pages per
 * source within a tight subrequest budget, and applies them straight into the
 * person's personal Brain store. Strictly non-fatal: logs and returns on any
 * error or budget limit so "Look again" always proceeds on existing Brain
 * state. Answers the connections whose newest items it didn't bring in: after
 * a failure, all of them.
 */
export const syncPersonalHomeDelta = async (
  env: Env,
  personId: string,
  connectionIds: readonly string[]
): Promise<ReadonlySet<string>> => {
  const asked = [...new Set(connectionIds)];
  const connections = asked.slice(0, brainDeltaConnectionsMax);
  const past = asked.slice(brainDeltaConnectionsMax);
  if (connections.length === 0 || homeDeltaSyncTypes.length === 0) {
    return new Set(past);
  }
  const db = drizzle(env.DB);
  const budget: Budget = { left: homeDeltaCallsMax };
  const leaseId = crypto.randomUUID();
  const atConnect: AtConnect = {
    named: new Set(connections),
    personal: new Map(),
    sharedTenants: new Map(),
    erasable: new Set(),
  };
  // What the last pass left: each pass goes on where the one before stopped.
  let left: string[] = [];
  const notApplied = new Set<string>();
  try {
    for (let pass = 0; pass < homeDeltaMaxPasses; pass += 1) {
      spend(budget, 1);
      // oxlint-disable-next-line no-await-in-loop -- at most 2 bounded delta passes
      const { pages, behind } = await env.CONNECT.syncBrainDelta({
        ownerUserId: personId,
        connections,
        syncs: [...homeDeltaSyncTypes],
      });
      left = behind;
      if (pages.length === 0) {
        break;
      }
      // oxlint-disable-next-line no-await-in-loop -- apply and ack before checking page 2
      const taken = await applyOutboxedBrainPages(
        env,
        db,
        budget,
        leaseId,
        atConnect,
        pages,
        // The brief this sync is for is the refresh: no mark for another.
        false
      );
      for (const id of taken.behind) {
        notApplied.add(id);
      }
      if (taken.settled === 0 || !taken.appliedWithMore) {
        break;
      }
    }
    return new Set([...past, ...left, ...notApplied]);
  } catch (error) {
    if (stoppedFor(error, "budget")) {
      log.info("home.delta_sync_budget_spent", { personId });
    } else {
      log.warn("home.delta_sync_failed", {
        personId,
        ...errorFields(error),
      });
    }
    return new Set(asked);
  }
};

/**
 * One run on core's clock. Finish owed erasures, reconcile sources and
 * picks with connect, then apply and acknowledge pages, each page that
 * changes a person's own mail or calendar marking their Home due as it
 * commits (`marksHomeDue`).
 */
export const runSync = async (env: Env, given?: Budget): Promise<void> => {
  const budget = given ?? { left: syncCallsPerTick };
  const db = drizzle(env.DB);
  const leaseId = crypto.randomUUID();
  try {
    await completeSyncErasures(env, budget, leaseId);
    const personal = await refreshPersonal(env, db, budget);
    await dropErasedPlaces(db, budget);
    const atConnect = await syncAtConnect(env, db, budget, personal);
    if (atConnect !== undefined) {
      if (atConnect.erasable.size > 0) {
        await completeDroppedPlaces(
          env,
          db,
          budget,
          leaseId,
          atConnect.erasable
        );
      }
      await applyBrainPages(env, db, budget, leaseId, atConnect);
    }
  } catch (error) {
    if (!stoppedFor(error, "budget")) {
      throw error;
    }
    // The next run resumes unfinished work from the last committed page.
    log.info("brain.sync.budget_spent", {});
  }
};
