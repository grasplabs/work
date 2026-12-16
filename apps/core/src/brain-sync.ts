import {
  connectorIsolateRequests,
  providerReasonIn,
} from "@grasp-os/runtime/connector";
import { auditActorSchema, createAuditEvent } from "@grasp-os/shared/audit";
import type { AuditActor, AuditEvent } from "@grasp-os/shared/audit";
import type {
  BrainSyncConnection,
  BrainSyncPhase,
} from "@grasp-os/shared/brain-report";
import { brainSourceErrors } from "@grasp-os/shared/brain-sources";
import {
  brainConnectionsMax,
  brainDeltaConnectionsMax,
  brainDroppedMax,
  brainPagePartSchema,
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
  readerProofMaxAgeMs,
  sourceReaderSchema,
} from "@grasp-os/shared/source-readers";
import type { SourceReader } from "@grasp-os/shared/source-readers";
import {
  ownPlace,
  placesListing,
  syncErrors,
  syncFeedSchema,
  syncItemSchema,
} from "@grasp-os/shared/sync";
import type {
  PersonalConnection,
  SyncAbout,
  SyncContent,
  SyncItem,
  SyncPage,
  SyncPlaces,
  SyncReader,
} from "@grasp-os/shared/sync";
import { uploadTypes } from "@grasp-os/shared/uploads";
import type { UploadMediaType } from "@grasp-os/shared/uploads";
import { connectorEventSchema } from "@grasp-os/shared/workflows";
import { clockLeaseMs, clockPeriods } from "@grasp-os/workerflow/clock";
import { and, asc, eq, isNotNull, isNull, lt, sql } from "drizzle-orm";
import type { SQL, SQLWrapper } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import type {
  QueryBuilder,
  SQLiteInsertSelectQueryBuilder,
  SQLiteTable,
  SQLiteUpdateSetSource,
} from "drizzle-orm/sqlite-core";
import { z } from "zod";

import {
  auditedBatch,
  outboxedEventWhere,
  uuidFromHash,
} from "./audit-outbox.ts";
import { mayAct } from "./auth/membership-sql.ts";
import { doublingMs } from "./backoff.ts";
import {
  addSource,
  changeSourceReaders,
  eraseOwnGroup,
  eraseSource,
  eventsPerAddMax,
  principalMaxLength,
  recordEvents,
  sourceTextProblem,
} from "./brain-next.ts";
import type { ObservedStep, SourceReaders, SourceRef } from "./brain-next.ts";
import {
  brainSyncCatchUps,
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
import { insertWhere, value } from "./db/insert-where.ts";
import type { InsertedRow } from "./db/insert-where.ts";
import { localExtractor } from "./files/extract.ts";
import { nativeBrainSyncs, nativeSyncs } from "./native-tool-classes.gen.ts";
import { brainCallsPerTick } from "./shared-reads.ts";
import { erasureBegan, plainPrincipalOf } from "./source-readers.ts";

// Native sync's run (GRA-1758; the design is on GRA-1719, the threat
// model on GRA-1758): pages of a connection's changes, read from connect
// (`readSyncPage`, which holds the token and the provider's code), made
// into Brain sources on core's clock. Connect and the Brain never call
// each other: core reads a page and applies it.
//
// - A source is a connection, one of its connector's syncs (`feed`) and
//   a place: a person's own account (`own`) or a place it lists (a mail
//   folder), or a place an admin picked on a shared connection (a shared
//   drive, a SharePoint library: GRA-1719), as connect lists them
//   (`syncSources`). Core keeps its cursor, so a page is committed in one
//   place.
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
//   is picked (brain-next.ts `withConnections`). So an un-pick hides the
//   place in one statement (`hideUnpickedPlaces`), before the admin's
//   save answers; the clock then erases it (`completeDroppedPlaces`), as
//   it erases every place of a connection whose records an admin erases
//   (`dropErasedPlaces`). Nothing is read or kept while the audience is
//   nobody, an erasure of the connection's records is under way, or a
//   disconnect closed it. It records no steps: no one person made them.
// - A page is applied in order: what went away, what lost the shared
//   store, and every change of readers (the narrowings) first, then the
//   adds, then the cursor, in one batch with the page's one audit event.
//   A page that fails, is throttled or runs out of budget part-way is
//   read again from the same cursor: what was done is in each item's row
//   and is not done again.
// - A connector may answer a cursor with "restart": the source is listed
//   again from the start, and when that listing ends (its first page with
//   nothing more), every item the listing didn't name is erased before
//   the cursor moves: a relist names no "gone" for what went away in the
//   gap.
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
 * Most subrequests one run of the clock spends on native sync: the same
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

/**
 * The longest a rate-limited source waits by its own count
 * (`retryOf`): an hour, as connect's own readers back off.
 */
const throttledMostMs = 60 * clockPeriods.minute;

/**
 * How often every source is listed again in full, its readers read again,
 * and what the listing didn't name taken out: once a day, the age a
 * copied reader list may reach (`readerProofMaxAgeMs`, one constant for
 * both). A product choice, not a number derived from a limit: some
 * sharing changes come with no signal at all (Microsoft gives none for
 * unsharing one file; Google's feed isn't guaranteed either), so where a
 * vendor gives none, a reader the source took off can read an item for at
 * most a day.
 */
const relistMs = readerProofMaxAgeMs;

/**
 * When `source` next starts its daily relist after `now`: at its own
 * fixed time of day, from a hash of its connection, sync and place, so
 * that many connections don't all relist in the same run.
 */
const nextRelistAt = async (
  source: Pick<Source, "connectionId" | "feed" | "place">,
  now: number
): Promise<number> => {
  const hash = await sha256Hex(
    JSON.stringify([source.connectionId, source.feed, source.place])
  );
  const offset = Number.parseInt(hash.slice(0, 12), 16) % relistMs;
  const since = (((now - offset) % relistMs) + relistMs) % relistMs;
  return now - since + relistMs;
};

/**
 * Which of a source's two cursors a read follows: its changes, or the
 * daily relist beside them.
 */
type Stream = "changes" | "relist";

/** When a row's relist is never due: the places listing has none. */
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
 * false: `claimNext`, `listPlaces`) or for the erase of a place no longer
 * listed (`dropped` true: `takeDroppedPlace`), or on the row of a
 * disconnect, for its erase (`takeErasure`). A token is new each time the
 * work is taken, and the work changes it whenever it changes hands or
 * meaning: a new lease, a drop (`listPlaces`), a place listed again
 * (`sourceStatement`), a disconnect (its sources' rows gone).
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
 * Only what takes or changes work writes otherwise: `claimNext`,
 * `takeDroppedPlace`, `takeErasure`, the take of a shared connection's
 * places listing before an un-pick or an erase drops its places
 * (`droppedExcept`), `refreshSources`'s upsert of the sources connect
 * lists, and a disconnect (`closeSyncOfDisconnect`).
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
    /** The rows `select` reads into `table`, `WHERE (where) AND fence`: the select's WHERE. */
    insertFrom: <T extends SQLiteTable>(
      table: T,
      select: (
        qb: QueryBuilder,
        where: SQL
      ) => SQLiteInsertSelectQueryBuilder<T>,
      where: SQL = sql`1 = 1`
    ) =>
      db.insert(table).select((qb) => select(qb, sql`(${where}) AND ${fence}`)),
  };
};

type Writes = ReturnType<typeof writesOf>;

/** The writes of a page of `source` this run claimed with `leaseId` (`claimNext`). */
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
 * by brain-next-origins.ts `connectionOfSource`.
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
 * the source (`readers`: a native sync's, and a declared sync of the
 * person's own drive). A constant of the sync, never read from a page.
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

/**
 * The text the Brain keeps of `item`: its title, then its text, or what
 * the extractor reads of its file; undefined when there is none the Brain
 * takes (no content, a type the extractor doesn't read, a file it can't
 * read, or a text the Brain refuses), which is counted as skipped.
 */
const textOf = async (
  env: Env,
  budget: Budget,
  item: Extract<SyncItem, { gone: false }>
): Promise<string | undefined> => {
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
    // Keep the same per-file budget even when decoding needs no sandbox.
    spend(budget, 1);
    try {
      ({ markdown: body } = await localExtractor(
        env,
        "sync"
      )({
        name: item.title,
        mediaType: contentType,
        bytes: bytesOf(content.base64),
      }));
    } catch (error) {
      // The error's name only: a parser's message may quote the file.
      log.warn("brain.sync.unreadable", { errorName: errorName(error) });
      return undefined;
    }
  }
  const text = `${item.title}\n\n${body}`.toWellFormed();
  return sourceTextProblem(text) === undefined ? text : undefined;
};

/**
 * An item a page names: there, as it now is, or gone, named by its ID
 * alone (a declared sync's deletions name no kind).
 */
type PresentItem = Extract<SyncItem, { gone: false }> & { about?: SyncAbout };
type PageItem = PresentItem | { gone: true; id: string };

/**
 * What applying a page reads of it: its items, and whether more of its
 * listing follow (a listing that ends sweeps what it didn't name).
 */
interface Applicable {
  items: readonly PageItem[];
  more: boolean;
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
  /** The audit outbox's own statements alone, each after a fenced write (`changes()`). */
  outbox: Database;
  /** Every write of the page, fenced by the source's lease (`writesOf`). */
  write: Writes;
  source: Source;
  budget: Budget;
  /** When core read the page: every add and change of readers is as of then. */
  readAt: Date;
  /** How many of the page's items this read found nothing of to keep. */
  skipped: number;
  /** Which cursor the page was read from. */
  stream: Stream;
  /**
   * What the page is: one read from a cursor (`page`), a names-only
   * listing (`names`: IDs and versions, no content), or the items a
   * names-only listing found unknown or changed, fetched in full
   * (`catchUp`, those asked for in `asked`); or a page of a connector's
   * declared sync of Brain items, which connect read (`declared`:
   * `applyBrainPages`).
   */
  mode: "page" | "names" | "catchUp" | "declared";
  /**
   * The kind of the items the page's sync reads, as a person's steps name
   * them (`stepped`): a native sync's own (its source's `kind`), or a
   * declared sync's, as core takes it (`brainSyncsTaken`), its source
   * having none.
   */
  kind: Kind;
  /**
   * How the page's items are placed (`planOf`): a native sync's by their
   * readers, a declared sync's as core takes it (`brainSyncsTaken`).
   */
  routes: Routes;
  asked: string[];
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
 * Whether `applying`'s page is part of a listing: the relist's, or the
 * changes' own after a restart (or the first), each until its first page
 * with nothing more. A declared sync's page says itself which it is
 * (`applyBrainPage`).
 */
const isListing = ({ source, stream, mode }: Applying): boolean =>
  stream === "relist" || (source.listingOpen && mode !== "declared");

/** That a disconnect closed `connectionId` for the sync, as SQL. */
const closed = (connectionId: SQL | string): SQL =>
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

/** The Brain's readers of `row`'s source as it was added: whose store it is in. */
const addedReaders = (applying: Applying, store: Store): SourceReaders =>
  store === "own"
    ? { kind: "owner", personId: ownerOf(applying.source) }
    : { kind: "none" };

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
  spend(budget, row.leavingStore === "own" ? 2 : 1);
  await eraseSource(env, {
    source: sourceRefOf(row.leaving),
    readers: addedReaders(applying, row.leavingStore),
    reason: "deleted",
  });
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
 * What `page` says of the parts it doesn't name (`partOf`: a message's
 * attachments), the one rule for an item's parts: they follow the item
 * they are part of. A page that reads an item in full (with its content)
 * names every part it has with it; one that names it without content (a
 * names-only listing, whose list calls name no attachments, or an item
 * passed over) may name none. So a part the page doesn't name goes with
 * an item the page names gone (`out`), goes when
 * the page reads its item in full (`dropped`: no longer one of its
 * parts), and stays, named with it, when the page names its item without
 * content (`kept`). A part the page names is applied as any item is. The
 * rows are the page's (`rowsOf`), parts included.
 */
const unnamedParts = (
  applying: Applying,
  page: Applicable,
  rows: ReadonlyMap<string, Item>
): { out: Item[]; dropped: Item[]; kept: Item[] } => {
  const named = new Map(page.items.map((item) => [item.id, item]));
  const out: Item[] = [];
  const dropped: Item[] = [];
  const kept: Item[] = [];
  for (const row of rows.values()) {
    const parent = row.partOf === null ? undefined : named.get(row.partOf);
    if (parent === undefined || row.store === null || named.has(row.itemId)) {
      continue;
    }
    if (!parent.gone) {
      // A declared sync's page names only what changed: a part it leaves
      // out is unchanged, never one its item no longer has.
      (parent.content === null || applying.mode === "declared"
        ? kept
        : dropped
      ).push(row);
    } else if (row.place === applying.source.place) {
      // Only in the place it is in: a gone elsewhere says nothing of it.
      out.push(row);
    }
  }
  return { out, dropped, kept };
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
 * narrowing draws nothing). At another version, the current text isn't
 * the one the plan's readers were given: only those the Brain's current
 * version has already keep it (`narrowOnly`), so one removed loses it
 * now, and one added reads nothing of it until the add of the new text,
 * which gives them that alone.
 */
const changeReaders = async (
  applying: Applying,
  row: Item,
  item: Extract<SyncItem, { gone: false }>,
  plan: Extract<Plan, { store: "shared" }>
): Promise<Item> => {
  const { env, db, write, budget, readAt } = applying;
  const same = row.marker === (await markerOf(item));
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
            by: { kind: "outside" },
            at: changedOf(item, readAt),
            priority: isListing(applying) ? "archive" : "recent",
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
    item.content.contentType.split(";", 1)[0]?.trim().toLowerCase() ===
      "text/html");

// Only a primary message or event of a personal mail or calendar sync. The kind
// comes from the declared feed, independently of what the item says.
const privateFacts = (
  applying: Applying,
  item: PresentItem,
  plan: Plan
): SyncAbout | undefined =>
  plan.store === "own" &&
  applying.mode === "declared" &&
  applying.routes === "owner" &&
  item.partOf === null &&
  isPrivateFactContent(item) &&
  item.kind === applying.kind &&
  item.about !== undefined &&
  item.kind === ("pending" in item.about ? "event" : "mail")
    ? item.about
    : undefined;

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
  text: string
): Promise<void> => {
  const { env, db, write, budget, source, readAt } = applying;
  const about = privateFacts(applying, item, plan);
  const change = await changeOf([
    "version",
    item.version,
    plan.readersKey,
    await sha256Hex(text),
    ...(about === undefined ? [] : [await sha256Hex(JSON.stringify(about))]),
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
  // and after (brain-next.ts `keptIn`); every add reads the time zone, and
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
        by: { kind: "outside" },
        at: new Date(item.changedAt),
        // A listing brings what was there before, "old documents and
        // archives"; later pages what changed since, "recent documents"
        // (the Brain's own classes).
        priority: isListing(applying) ? "archive" : "recent",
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
    await add(applying, await nextKey(applying, claimed), item, plan, text);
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
    heldAfter(await recorded);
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
  items: readonly PageItem[]
): Promise<Map<string, Item>> => {
  const { db, budget, source } = applying;
  if (items.length === 0) {
    return new Map();
  }
  const ids = items.map(({ id }) => id);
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
 * (`kept`, its parts a names-only listing keeps with it included): in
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
 * Notes what a names-only listing found that the Brain doesn't hold at
 * the version named (unknown, held without content, or changed), to be
 * fetched once in full when the listing ends (`catchUp`): one statement
 * for the page. What is held at that version stays as it is.
 */
const noteCatchUps = async (
  applying: Applying,
  page: Applicable,
  rows: ReadonlyMap<string, Item>
): Promise<void> => {
  const { write, budget, source } = applying;
  const wanted: string[] = [];
  for (const item of page.items) {
    if (item.gone) {
      continue;
    }
    const row = rows.get(item.id);
    const held =
      row !== undefined &&
      row.store !== null &&
      // oxlint-disable-next-line no-await-in-loop -- a hash each, no call
      row.marker === (await markerOf(item));
    if (!held) {
      wanted.push(item.id);
    }
  }
  if (wanted.length === 0) {
    return;
  }
  spend(budget, 1);
  // The IDs bound as one value, however many the page names (`inList`):
  // D1 binds at most 100 to a statement, and a listing's page can name a
  // thousand. Its WHERE (the fence, `writesOf`) is SQLite's too: without
  // one, its parser takes the conflict clause for a join's.
  await write
    .insertFrom(brainSyncCatchUps, (qb, where) =>
      qb
        .select({
          connectionId: value(source.connectionId, "connection_id"),
          feed: value(source.feed, "feed"),
          place: value(source.place, "place"),
          itemId: sql<string>`value`.as("item_id"),
        })
        .from(sql`json_each(${JSON.stringify(wanted)})`)
        .where(where)
    )
    .onConflictDoNothing();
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
  parts: { out: readonly Item[]; dropped: readonly Item[] }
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
    // A names-only listing names no readers: mail and events are their
    // own person's alone.
    if (row.store !== "shared" || applying.mode === "names") {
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
  for (const part of parts.dropped) {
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
  const { budget, source } = applying;
  for (const item of page.items) {
    // Read at another version: its text isn't the one the page's readers
    // were given, and what the Brain holds stays, its readers no wider
    // than the page's (`applyRemovals`), until the page that names the
    // version read brings it.
    if (item.gone || page.withheld?.has(item.id) === true) {
      continue;
    }
    const row = rows.get(item.id);
    // oxlint-disable-next-line no-await-in-loop -- in order, within the budget
    const text = await textOf(applying.env, budget, item);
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
    await add(applying, row, item, planOf(source, applying.routes, item), text);
  }
};

/**
 * Applies `page` to the Brain: any erase a stopped run left first, then
 * its removals (`applyRemovals`), then its adds (`applyAdds`), or, for a
 * names-only listing, what it found not held noted to fetch; then, at the
 * end of a listing, what it didn't name erased.
 */
const apply = async (applying: Applying, page: Applicable): Promise<void> => {
  const { write, budget, source } = applying;
  const rows = await rowsOf(applying, page.items);
  const parts = unnamedParts(applying, page, rows);
  if ((source.listingOpen || source.relisting) && rows.size > 0) {
    // Named while a listing is under way, by it or by a change since,
    // whatever else the page does with them, their parts with them
    // (`unnamedParts`): there, so not swept. What is in another place is
    // brought here, listing and all, or left alone (`bringBack`).
    spend(budget, 1);
    await write.update(
      brainSyncItems,
      { listing: source.listing },
      sql`${brainSyncItems.connectionId} = ${source.connectionId} AND ${brainSyncItems.feed} = ${source.feed} AND ${brainSyncItems.place} = ${source.place} AND ${inList(brainSyncItems.itemId, [...rows.keys()])}`
    );
  }
  await bringBack(applying, page, rows, parts.kept);
  await applyRemovals(applying, page, rows, parts);
  await (applying.mode === "names"
    ? noteCatchUps(applying, page, rows)
    : applyAdds(applying, page, rows));
  if (isListing(applying) && applying.mode !== "catchUp" && !page.more) {
    await sweep(applying);
  }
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

/** A relist ended: due again on its next day. */
const endedRelist = async (
  source: Source,
  now: number
): Promise<Partial<typeof brainSyncSources.$inferInsert>> => ({
  relisting: false,
  relistCatchUp: false,
  relistAt: new Date(await nextRelistAt(source, now)),
  relistSince: null,
});

/**
 * The IDs a catch-up asked for that `page` answers: there, or gone. Only
 * these are fetched; what it doesn't answer stays owed. A connector that
 * reads no IDs answers its ordinary first page, which may answer some of
 * them, or none.
 */
const coveredOf = (applying: Applying, page: SyncPage): string[] => {
  const answered = new Set(page.items.map(({ id }) => id));
  return applying.asked.filter((id) => answered.has(id));
};

/**
 * Whether `page` is a names-only answer: nothing in it with content. A
 * connector that reads no names answers its ordinary page, in full, which
 * is then applied as a full listing's page is: never taken for names,
 * whose items would all be fetched again by ID.
 */
const namesOnly = (page: SyncPage): boolean =>
  page.items.every((item) => item.gone || item.content === null);

/**
 * Where a relist's page moves it: on while there is more; a names-only
 * listing that ended goes on to fetch what it noted (`relistCatchUp`), at
 * once; a full listing that ended ends the relist until its next day. A
 * catch-up page that answered some of what it asked stays due at once:
 * the next read asks what is left, or ends the relist (`syncPage`). One
 * that answered none of it (a connector that reads no IDs) ends the relist
 * for the day: what it asked stays owed, noted again by the next day's.
 */
const relistMoved = async (
  applying: Applying,
  page: SyncPage,
  now: number
): Promise<Partial<typeof brainSyncSources.$inferInsert>> => {
  const { mode, source } = applying;
  if (mode === "catchUp") {
    if (coveredOf(applying, page).length > 0) {
      return { relistAt: new Date(now) };
    }
    log.warn("brain.sync.catch_up_unanswered", {
      connectionId: source.connectionId,
      feed: source.feed,
      asked: applying.asked.length,
    });
    return await endedRelist(source, now);
  }
  if (page.more) {
    return { relistCursor: page.cursor, relistAt: new Date(now) };
  }
  // A relist that asked for names (every one but files'), whichever way
  // its last page answered, fetches what its names-only pages noted.
  if (source.kind !== "file") {
    return {
      relistCursor: page.cursor,
      relistCatchUp: true,
      relistAt: new Date(now),
    };
  }
  return await endedRelist(source, now);
};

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
 * The end of every page's apply: the source's row as `moved` says (where
 * its next page reads on from), its counters reset, its lease given up,
 * in one batch with what else marks the page done (`fetched`: what a
 * catch-up fetched, or the sequence of a declared sync's page), written
 * while the lease that fences it is still this read's, and the page's one
 * event, if it did anything.
 */
const settle = async (
  applying: Applying,
  page: Applicable,
  cursorMoved: Partial<typeof brainSyncSources.$inferInsert>,
  fetched?: ReturnType<Writes["delete"]> | ReturnType<typeof sequenceWrite>
): Promise<void> => {
  const { env, db, write, outbox, budget, source, counts } = applying;
  const now = Date.now();
  const moved = write
    .update(
      brainSyncSources,
      {
        ...cursorMoved,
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
  // The page's one event, only if the cursor moved (`changes()`).
  const event = outboxedEventWhere(
    outbox,
    appliedEvent(source, { ...counts, skipped: applying.skipped }),
    sql`changes() > 0`
  );
  // The steps an earlier read of this page left, while the lease that
  // keeps the next page from being read is still this read's.
  await replayedSteps(applying, page);
  spend(budget, 1);
  let committed: readonly unknown[];
  if (did === 0 && fetched === undefined) {
    [committed] = await db.batch([moved]);
  } else if (did === 0 && fetched !== undefined) {
    [, committed] = await db.batch([fetched, moved]);
  } else if (fetched === undefined) {
    [committed] = await auditedBatch(env, outbox, [moved, event]);
  } else {
    [, committed] = await auditedBatch(env, outbox, [fetched, moved, event]);
  }
  heldAfter(committed);
  await recordSteps(applying);
};

/**
 * Moves the source's cursor past `page`, once it is applied, in one batch
 * with the page's one event (if it did anything): its counters reset,
 * the listing closed at its first page with nothing more, due again at
 * once while there is more, and its lease given up.
 */
const commit = async (applying: Applying, page: SyncPage): Promise<void> => {
  const { write, source } = applying;
  const now = Date.now();
  const cursorMoved =
    applying.stream === "changes"
      ? {
          cursor: page.cursor,
          listingOpen: source.listingOpen && page.more,
          dueAt: new Date(page.more ? now : now + pollMs),
        }
      : await relistMoved(applying, page, now);
  // Before the cursor moves, which gives up the lease that fences it.
  const fetched =
    applying.mode === "catchUp"
      ? write.delete(
          brainSyncCatchUps,
          sql`${brainSyncCatchUps.connectionId} = ${source.connectionId} AND ${brainSyncCatchUps.feed} = ${source.feed} AND ${brainSyncCatchUps.place} = ${source.place} AND ${inList(brainSyncCatchUps.itemId, coveredOf(applying, page))}`
        )
      : undefined;
  await settle(applying, page, cursorMoved, fetched);
};

/**
 * Gives up `applying`'s source: its `stream` due again at `at`, its
 * cursors as they were or as `set` says, with when, if it names an
 * error. A rate limit (`set` counts it: `retryOf`) holds the row's other
 * stream back to `at` as well, in the same write: the changes while a
 * relist is limited, and a relist under way while the changes are, so a
 * limited source keeps one schedule and is asked once per wait, not once
 * per stream. A relist not under way keeps its daily time, by which an
 * overdue one is told (`relistLate`); once it starts, it is held back too.
 */
const release = async (
  applying: Pick<Applying, "write" | "source" | "stream">,
  at: number,
  set: Partial<
    Pick<
      Source,
      | "cursor"
      | "listing"
      | "listingOpen"
      | "lastError"
      | "relistCursor"
      | "relisting"
      | "relistAt"
      | "throttled"
    >
  > = {}
): Promise<void> => {
  const s = brainSyncSources;
  const changes = applying.stream === "changes";
  const due = changes ? { dueAt: new Date(at) } : { relistAt: new Date(at) };
  let heldBack = {};
  if (set.throttled !== undefined) {
    heldBack = changes
      ? {
          relistAt: sql`CASE WHEN ${s.relisting} = 1 THEN max(${s.relistAt}, ${at}) ELSE ${s.relistAt} END`,
        }
      : { dueAt: sql`max(${s.dueAt}, ${at})` };
  }
  await applying.write.update(
    brainSyncSources,
    {
      ...due,
      ...heldBack,
      ...set,
      ...(set.lastError === undefined ? {} : { lastErrorAt: new Date() }),
      leaseId: null,
      leaseUntil: null,
    },
    sourceRowOf(applying.source, applying.source.place)
  );
};

/** The details of an error connect threw, if it has any. */
const detailsOf = (error: unknown): unknown =>
  typeof error === "object" && error !== null && "details" in error
    ? error.details
    : undefined;

/**
 * What a log of a failed read says of `error`: its code, the provider's
 * reason where connect passed one on (`accessNotConfigured`), and its name.
 */
const readFailure = (error: unknown) => ({
  code: syncErrors.codeOf(error),
  reason: providerReasonIn(detailsOf(error)),
  errorName: errorName(error),
});

/**
 * The wait a throttled read's error names (`retryAfterMs`), 0 if none:
 * the provider's own, or what the connection's pause has left, which
 * connect sets to a minute for a rate limit that names none, so a read
 * here never tells the two apart.
 */
const namedWaitOf = (error: unknown): number => {
  const details = detailsOf(error);
  const after: unknown =
    typeof details === "object" && details !== null
      ? Reflect.get(details, "retryAfterMs")
      : undefined;
  return typeof after === "number" && Number.isFinite(after) && after > 0
    ? after
    : 0;
};

/**
 * When a read of `source` that failed with `code` at `now` is tried
 * again, and what its row keeps of that. Any failure but a rate limit:
 * at the next run, its count of rate-limited reads left as it is. A rate
 * limit (`sync.throttled`): one more in a row, and the longer of the wait
 * its error names and one that grows with the count (a minute, doubling,
 * to an hour), so a limit that holds for hours (a daily cap) is asked
 * about less and less often, and pauses the connection for the person's
 * own calls (connect's egress, on each refused read) a minute an hour
 * rather than all day. A read that gets through sets the count back to 0
 * (`commit`, `listPlaces`).
 */
const retryOf = (
  source: Pick<Source, "throttled">,
  error: unknown,
  code: string | undefined,
  now: number
): { at: number; set: { throttled?: number } } => {
  if (code !== "sync.throttled") {
    return { at: now + pollMs, set: {} };
  }
  const throttled = source.throttled + 1;
  return {
    at:
      now +
      Math.max(
        namedWaitOf(error),
        doublingMs(pollMs, throttled, throttledMostMs)
      ),
    set: { throttled },
  };
};

/**
 * How long `source`'s relist is past its day at `now`: the one under way
 * by when it was due to start, else the next by when it is due; 0 while
 * within it.
 */
const overdueBy = (source: Source, now: number): number => {
  const since = source.relisting
    ? (source.relistSince ?? source.relistAt)
    : source.relistAt;
  return Math.max(0, now - since.getTime() - relistMs);
};

/**
 * Whether a source's relist is past its day at `now`: the one under way
 * by when it was due to start, else the next by when it is due
 * (`overdueBy` in SQL).
 */
const relistLate = (now: number): SQL =>
  sql`CASE WHEN ${brainSyncSources.relisting} = 1 THEN coalesce(${brainSyncSources.relistSince}, ${brainSyncSources.relistAt}) ELSE ${brainSyncSources.relistAt} END < ${now - relistMs}`;

/**
 * How many sources' relists are past their day now, a dropped place's
 * left out (it is read no more): where it is not 0, a reader list can be
 * staler than a day. The staff's view of the Brain counts the same in
 * `syncForStaff`.
 */
export const overdueRelists = async (env: Pick<Env, "DB">): Promise<number> => {
  const row = await drizzle(env.DB)
    .select({ count: sql<number>`count(*)` })
    .from(brainSyncSources)
    .where(and(eq(brainSyncSources.dropped, false), relistLate(Date.now())))
    .get();
  return row?.count ?? 0;
};

/** Where a connection's sync stands, from its places' rows grouped. */
const phaseOf = ({
  listing,
  relisting,
}: {
  listing: number;
  relisting: number;
}): BrainSyncPhase => {
  if (listing === 1) {
    return "listing";
  }
  return relisting === 1 ? "relisting" : "changes";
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
 * `sync.failed` and a rate limit `sync.throttled`, as a native source's;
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
 * Two places, or a native sync's view and connect's, as one connection's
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
 * Native sync for the staff's view of the Brain (brain-report.ts,
 * GRA-1817): each synced connection, sync by sync, from its sources' rows
 * alone, never whose it is, its account, its places or anything it holds;
 * and how many sources' relists are past their day, counted over the same
 * rows. A connector's declared sync, which connect reads (its rows here
 * never due), is merged with where connect says its places stand
 * (`declaredAtConnect`), read in one call for every place: its connection
 * to connect again, failing, rate limited or behind, as a native one says each, never its relist; a place
 * connect reads that has no row here yet as its connection's sync too;
 * and a place connect doesn't read, or every place when connect didn't
 * answer, as unread, never fine. Whether connect answered is said of the
 * whole, as it may read syncs core keeps no row of. The connection is named by a hash of its ID; a
 * dropped place counts no more. Three reads here and one call to connect,
 * whatever the number of connections: the sources, grouped, how many
 * items each holds in a store, and the declared sync's places.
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
  const place = sql`${s.place} <> ${placesListing}`;
  const latestError = (column: SQL) =>
    sql`(SELECT ${column} FROM ${brainSyncSources} AS e WHERE e.connection_id = ${s.connectionId} AND e.feed = ${s.feed} AND e.dropped = 0 AND e.last_error_at IS NOT NULL ORDER BY e.last_error_at DESC LIMIT 1)`;
  const [rows, held, declared, states] = await Promise.all([
    db
      .select({
        connectionId: s.connectionId,
        feed: s.feed,
        provider: sql<string>`max(${s.provider})`,
        listing: sql<number>`max(${place} AND ${s.listingOpen})`,
        relisting: sql<number>`max(${s.relisting})`,
        syncedAt: sql<number | null>`max(${s.lastSuccessAt})`,
        // Missed by a run: due before the run a period ago.
        behindSince: sql<
          number | null
        >`min(CASE WHEN ${s.dueAt} < ${now - pollMs} THEN ${s.dueAt} END)`,
        relistsOverdue: sql<number>`sum(${relistLate(now)})`,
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
      .where(isNull(s.kind))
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
      behindSince: row.behindSince,
      unread: undefined,
    };
    const there = atConnect.get(key);
    atConnect.delete(key);
    return {
      row,
      view: there === undefined ? ownView : mergedAtConnect(ownView, there),
      // Native sources' relists alone: a declared sync's rows here are
      // never due, so never late. Connect keeps when a declared place's
      // relist is due in each source's own object, and reading thousands
      // of them on a staff page is not acceptable, so connect's view says
      // nothing of it; a time connect stores with the source is a later
      // change.
      relistsOverdue: row.relistsOverdue,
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
        syncedAt: null,
      },
      view,
      relistsOverdue: 0,
    };
  });
  const connections = await Promise.all(
    [...fromRows, ...fromConnect].map(async ({ row, view, relistsOverdue }) => {
      const hash = await sha256Hex(row.connectionId);
      return {
        connection: hash.slice(0, 12),
        provider: row.provider,
        feed: row.feed,
        phase: phaseOf(row),
        items: itemsOf.get(`${row.connectionId}\n${row.feed}`) ?? 0,
        syncedAt: isoOf(row.syncedAt),
        behindSince: isoOf(view.behindSince),
        relistOverdue: relistsOverdue > 0,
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
    })
  );
  return {
    overdueRelists: [...fromRows, ...fromConnect].reduce(
      (sum, { relistsOverdue }) => sum + relistsOverdue,
      0
    ),
    connections: connections.toSorted(
      (one, other) =>
        one.connection.localeCompare(other.connection) ||
        one.feed.localeCompare(other.feed)
    ),
    connectAnswered: states !== undefined,
  };
};

/**
 * Starts `applying`'s daily relist, unless a listing is under way already
 * (the first, or a restart's), which is one: then the relist waits for
 * its next day. A relist is a listing of its own number, from the start.
 * Whether it started.
 */
const startRelist = async (applying: Applying): Promise<boolean> => {
  const { db, write, budget, source } = applying;
  const now = Date.now();
  spend(budget, 1);
  if (source.listingOpen) {
    await release(applying, await nextRelistAt(source, now));
    return false;
  }
  // What an earlier relist left to fetch goes: one catch-up per relist.
  const [, [started]] = await db.batch([
    write.delete(
      brainSyncCatchUps,
      sql`${brainSyncCatchUps.connectionId} = ${source.connectionId} AND ${brainSyncCatchUps.feed} = ${source.feed} AND ${brainSyncCatchUps.place} = ${source.place}`
    ),
    write
      .update(
        brainSyncSources,
        {
          relisting: true,
          relistCatchUp: false,
          relistCursor: null,
          listing: source.listing + 1,
          relistSince: source.relistAt,
        },
        sourceRowOf(source, source.place)
      )
      .returning(),
  ]);
  if (started === undefined) {
    throw new SyncStoppedError("lost");
  }
  applying.source = started;
  return true;
};

/** What `applying`'s relist noted to fetch, as many as one request may name. */
const catchUpsOf = async (applying: Applying): Promise<string[]> => {
  const { db, budget, source } = applying;
  spend(budget, 1);
  const rows = await db
    .select({ itemId: brainSyncCatchUps.itemId })
    .from(brainSyncCatchUps)
    .where(
      and(
        eq(brainSyncCatchUps.connectionId, source.connectionId),
        eq(brainSyncCatchUps.feed, source.feed),
        eq(brainSyncCatchUps.place, source.place)
      )
    )
    .orderBy(asc(brainSyncCatchUps.itemId))
    .limit(connectorIsolateRequests);
  return rows.map(({ itemId }) => itemId);
};

/** Ends `applying`'s relist, nothing left to fetch, and gives its source up. */
const finishRelist = async (applying: Applying): Promise<void> => {
  const { write, budget, source } = applying;
  spend(budget, 1);
  heldAfter(
    await write
      .update(
        brainSyncSources,
        {
          ...(await endedRelist(source, Date.now())),
          leaseId: null,
          leaseUntil: null,
        },
        sourceRowOf(source, source.place)
      )
      .returning({ place: brainSyncSources.place })
  );
};

/**
 * The kind of a native sync's source. Only a declared sync's has none,
 * and connect reads those, never `syncPage` (`claimNext` claims no
 * source without a kind).
 */
const nativeKindOf = (source: Source): Kind => {
  if (source.kind === null) {
    throw new Error("A declared sync's source is read by connect");
  }
  return source.kind;
};

/**
 * Reads the next page of `source`'s `stream`, which this run holds, and
 * applies it; a read that failed leaves the cursor where it was, due
 * again when the provider asked or at the next run; a "restart" lists it
 * again from the start.
 */
const syncPage = async (
  env: Env,
  db: Database,
  source: Source,
  leaseId: string,
  budget: Budget,
  stream: Stream
): Promise<void> => {
  const applying: Applying = {
    env,
    db,
    outbox: db,
    write: pageWritesOf(db, source, leaseId),
    source,
    budget,
    readAt: new Date(),
    skipped: 0,
    stream,
    mode: "page",
    kind: nativeKindOf(source),
    routes: "readers",
    asked: [],
    counts: {
      added: source.added,
      changed: source.changed,
      removed: source.removed,
    },
    steps: [],
    stepped: new Set(),
    replay: source.added + source.changed + source.removed > 0,
  };
  // What earlier runs left owed needs only core and the Brain: done before
  // the read, so a source whose provider fails or whose connection waits
  // to be connected again still erases what it owes.
  await finishOwedLeaves(applying);
  if (stream === "relist") {
    const overdue = overdueBy(source, Date.now());
    if (overdue > 0) {
      // A relist past its day: the bound on a stale reader list is broken
      // for this source until it ends (`overdueRelists` counts them).
      log.warn("brain.sync.relist_overdue", {
        connectionId: source.connectionId,
        feed: source.feed,
        overdueMs: overdue,
      });
    }
    if (!source.relisting && !(await startRelist(applying))) {
      return;
    }
    if (applying.source.relistCatchUp) {
      applying.mode = "catchUp";
      applying.asked = await catchUpsOf(applying);
      if (applying.asked.length === 0) {
        await finishRelist(applying);
        return;
      }
    } else if (applying.source.kind !== "file") {
      // Mail and events are their own person's alone: their relist only
      // notices what went and what isn't held, by names (no content
      // fetched again). Files are listed in full, their readers read again.
      applying.mode = "names";
    }
  }
  let page: SyncPage;
  spend(budget, 1);
  try {
    page = await env.CONNECT.readSyncPage({
      connectionId: source.connectionId,
      feed: source.feed,
      place: source.place,
      cursor: (() => {
        if (stream === "changes") {
          return applying.source.cursor;
        }
        return applying.mode === "catchUp"
          ? null
          : applying.source.relistCursor;
      })(),
      ...(applying.mode === "names" ? { names: true } : {}),
      ...(applying.mode === "catchUp" ? { ids: applying.asked } : {}),
    });
  } catch (error) {
    const code = syncErrors.codeOf(error);
    const now = Date.now();
    const { listing } = applying.source;
    spend(budget, 1);
    if (code === "sync.restart") {
      // Listed again from the next run on, not at once: a source that
      // answers "restart" to every read spends one read a run, never the
      // run's budget. The changes' own listing is a full one: a relist
      // under way gives way to it.
      await release(
        applying,
        now + pollMs,
        stream === "changes"
          ? {
              cursor: null,
              listing: listing + 1,
              listingOpen: true,
              relisting: false,
              relistCursor: null,
              relistAt: new Date(await nextRelistAt(source, now)),
              lastError: code,
            }
          : { relistCursor: null, listing: listing + 1, lastError: code }
      );
      return;
    }
    log.warn("brain.sync.read_failed", {
      connectionId: source.connectionId,
      ...readFailure(error),
    });
    const retry = retryOf(applying.source, error, code, now);
    await release(applying, retry.at, {
      lastError: code ?? "sync.failed",
      ...retry.set,
    });
    return;
  }
  if (applying.mode === "names" && !namesOnly(page)) {
    applying.mode = "page";
  }
  await apply(applying, page);
  await commit(applying, page);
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
    | "listingOpen"
    | "dueAt"
    | "relistAt"
    | "kind"
    | "seenIn"
  >
): InsertedRow<typeof brainSyncSources> => ({
  ...fields,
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
 * The statement that keeps the source of `place` for the sync `of` names
 * (its connection's person, none for a shared connection, provider,
 * tenant, account and kind), unless a disconnect closed its connection
 * or its person's erasure began (a row
 * naming them, written after their erasure deleted theirs, would outlive
 * it): made from no cursor, or one dropped
 * before read again from the start; `seenIn`, the places listing that
 * named it last, for a sync that lists places.
 */
const sourceStatement = (
  insert: Writes["insert"],
  of: Pick<
    Source,
    | "connectionId"
    | "feed"
    | "personId"
    | "provider"
    | "tenant"
    | "account"
    | "kind"
  >,
  place: string,
  relistAt: number,
  now: number,
  seenIn: number | null = null
) =>
  insert(
    brainSyncSources,
    newSourceRow({
      connectionId: of.connectionId,
      feed: of.feed,
      place,
      personId: of.personId,
      provider: of.provider,
      tenant: of.tenant,
      account: of.account,
      listingOpen: true,
      dueAt: new Date(now),
      relistAt: new Date(relistAt),
      kind: of.kind,
      seenIn,
    }),
    of.personId === null
      ? sql`NOT ${closed(of.connectionId)}`
      : sql`NOT ${closed(of.connectionId)} AND NOT ${erasureBegan(of.personId)}`
  ).onConflictDoUpdate({
    target: [
      brainSyncSources.connectionId,
      brainSyncSources.feed,
      brainSyncSources.place,
    ],
    set: {
      tenant: of.tenant,
      account: of.account,
      kind: of.kind,
      ...(seenIn === null ? {} : { seenIn }),
      dropped: false,
      // Listed again: the work changes meaning, and its token with it, so
      // nothing taken while it was dropped (its erase) writes on.
      leaseId: sql`CASE WHEN ${brainSyncSources.dropped} = 1 THEN NULL ELSE ${brainSyncSources.leaseId} END`,
      leaseUntil: sql`CASE WHEN ${brainSyncSources.dropped} = 1 THEN NULL ELSE ${brainSyncSources.leaseUntil} END`,
      cursor: sql`CASE WHEN ${brainSyncSources.dropped} = 1 THEN NULL ELSE ${brainSyncSources.cursor} END`,
      listing: sql`CASE WHEN ${brainSyncSources.dropped} = 1 THEN ${brainSyncSources.listing} + 1 ELSE ${brainSyncSources.listing} END`,
      listingOpen: sql`CASE WHEN ${brainSyncSources.dropped} = 1 THEN 1 ELSE ${brainSyncSources.listingOpen} END`,
    },
  });

/**
 * The syncs connect lists now, each kept here, a page of connections at
 * a time: a sync of the whole account as its one source (`own`); a sync
 * that lists places, or reads those picked on a shared connection, as the
 * row that lists them (`placesListing`), due at once when it is new. Its places are listed by that row in the queue
 * (`listPlaces`), never here: listing every mailbox's folders on every
 * run would leave no run for the pages.
 */
const refreshSources = async (
  env: Env,
  db: Database,
  budget: Budget
): Promise<void> => {
  // What connect lists is the registry of work, which taking a page of
  // it fences (`writesOf`): kept as it comes, not fenced by a token.
  const registered: Writes["insert"] = (table, row, where) =>
    insertWhere(db, table, row, sql`(${where ?? sql`1 = 1`})`);
  let after: string | null = null;
  do {
    spend(budget, 1);
    // oxlint-disable-next-line no-await-in-loop -- a page at a time
    const page = await env.CONNECT.syncSources({ after });
    const now = Date.now();
    const statements = [];
    for (const listed of page.sources) {
      const of = { ...listed, personId: listed.ownerUserId };
      statements.push(
        listed.places === "own"
          ? sourceStatement(
              registered,
              of,
              ownPlace,
              // oxlint-disable-next-line no-await-in-loop -- a hash, no call
              await nextRelistAt({ ...listed, place: ownPlace }, now),
              now
            )
          : sourceStatement(registered, of, placesListing, never.getTime(), now)
      );
    }
    const [first, ...rest] = statements;
    if (first !== undefined) {
      spend(budget, 1);
      // oxlint-disable-next-line no-await-in-loop -- a page at a time
      await db.batch([first, ...rest]);
    }
    after = page.next;
  } while (after !== null);
};

/**
 * The people's own connections connect lists now (`personalConnections`:
 * active, of a connector of the release, their person's erasure not
 * begun, whatever syncs it has), a page at a time, by connection: core
 * names them to connect for their declared syncs (`brainConnections`).
 * Each one's tenant and own account are written onto the rows of its
 * declared syncs (no `kind`) as a native source's are kept
 * (`sourceStatement`), in the statement that checks, as of the write,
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
          sql`${brainSyncSources.connectionId} = ${connectionId} AND ${brainSyncSources.kind} IS NULL AND ${brainSyncSources.personId} = ${ownerUserId}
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
 * Lists a sync's places, a read at a time, as work in the queue: the row
 * `listing` holds is the sync's places listing (`placesListing`), its
 * cursor where the listing goes on, its `listing` the listing's number.
 * Each read keeps a source for each place it names, marked as seen by
 * this listing; once the cursor ends, every place the listing didn't name
 * is dropped (read no more, its copies erased by the clock:
 * `completeDroppedPlaces`), and the next listing is due on the sync's
 * daily time, the relist's rhythm (`relistMs`, `nextRelistAt`): a folder
 * made or deleted is seen within a day, and at connect. A read that fails
 * changes nothing: tried again from the same cursor at the next run.
 */
const listPlaces = async (
  env: Env,
  db: Database,
  listing: Source,
  leaseId: string,
  budget: Budget
): Promise<void> => {
  const write = pageWritesOf(db, listing, leaseId);
  const applying = { write, source: listing, stream: "changes" as const };
  const number =
    listing.cursor === null ? listing.listing + 1 : listing.listing;
  spend(budget, 1);
  let read: SyncPlaces;
  try {
    read = await env.CONNECT.listSyncPlaces({
      connectionId: listing.connectionId,
      feed: listing.feed,
      cursor: listing.cursor,
    });
  } catch (error) {
    const code = syncErrors.codeOf(error);
    log.warn("brain.sync.places_failed", {
      connectionId: listing.connectionId,
      ...readFailure(error),
    });
    spend(budget, 1);
    // The connector no longer knows the cursor (an expired folder-list
    // token): the listing starts over from no cursor at the next run,
    // under a new number, as a page read does. What the abandoned listing
    // named stays; only a listing that ends drops anything. A rate limit
    // waits as a page read's does (`retryOf`).
    const retry = retryOf(listing, error, code, Date.now());
    await release(applying, retry.at, {
      lastError: code ?? "sync.failed",
      ...retry.set,
      ...(code === "sync.restart" ? { cursor: null } : {}),
    });
    return;
  }
  const now = Date.now();
  const ended = read.cursor === null;
  // Each place's daily time first: a query returned from an async
  // function would run there and then, outside the batch.
  const relists = await Promise.all(
    read.places.map(
      async (place) => await nextRelistAt({ ...listing, place }, now)
    )
  );
  // Only while this run still holds the listing, in the statement that
  // keeps or drops (`writesOf`): a run that lost it changes nothing.
  const kept = read.places.map((place, index) =>
    sourceStatement(
      write.insert,
      listing,
      place,
      relists[index] ?? now + relistMs,
      now,
      number
    )
  );
  // What the listing no longer names, once it has ended: in the batch
  // that moves its cursor, before that gives up the lease the statement
  // checks.
  // The lease goes with it: a page of that place under way writes nothing
  // more (`stillHeld`).
  const drop = write.update(
    brainSyncSources,
    { dropped: true, leaseId: null, leaseUntil: null },
    sql`${brainSyncSources.connectionId} = ${listing.connectionId} AND ${brainSyncSources.feed} = ${listing.feed} AND ${brainSyncSources.place} <> ${placesListing} AND ${brainSyncSources.dropped} = 0 AND (${brainSyncSources.seenIn} IS NULL OR ${brainSyncSources.seenIn} < ${number})`
  );
  // The places first, then the cursor with what the listing drops: a run
  // stopped between the two reads the same places again, which changes
  // nothing.
  const [first, ...rest] = kept;
  if (first !== undefined) {
    spend(budget, 1);
    await db.batch([first, ...rest]);
  }
  const move = write
    .update(
      brainSyncSources,
      {
        cursor: read.cursor,
        listing: number,
        dueAt: new Date(ended ? await nextRelistAt(listing, now) : now),
        leaseId: null,
        leaseUntil: null,
        lastSuccessAt: new Date(now),
        throttled: 0,
      },
      sourceRowOf(listing, placesListing)
    )
    .returning({ place: brainSyncSources.place });
  spend(budget, 1);
  if (ended) {
    const [, moved] = await db.batch([drop, move]);
    heldAfter(moved);
    return;
  }
  heldAfter(await move);
};

/**
 * The places listing of the shared connection's sync `of`, taken for the
 * work `token` names: the statement that takes it (its lease, from
 * whatever run held it, so a listing that read the picks before they
 * changed writes nothing more), and the statements fenced by it
 * (`writesOf`), for one batch, the take first: every place of the sync
 * that `keep` doesn't name dropped (read no more, out of its audience's
 * reach from the next read on: connection-audiences.ts
 * `sharedPlacesRead`; its copies erased by the clock,
 * `completeDroppedPlaces`), then the listing started again from nothing,
 * due now, its lease given up. Only a shared connection's (no person).
 * With `version`, the version of the picks `keep` is (connect's, one up
 * with each save): taken only for a version newer than the last one hid
 * for, which it records, so a save that lands late, after a newer one hid,
 * drops nothing.
 */
const droppedExcept = (
  db: Database,
  of: Pick<Source, "connectionId" | "feed">,
  keep: readonly string[],
  token: string,
  version?: number
) => {
  const now = Date.now();
  const write = writesOf({
    db,
    token,
    connectionId: of.connectionId,
    feed: of.feed,
    place: placesListing,
    dropped: false,
  });
  return [
    db
      .update(brainSyncSources)
      .set({
        leaseId: token,
        leaseUntil: new Date(now + leaseMs),
        ...(version === undefined ? {} : { picksVersion: version }),
      })
      .where(
        sql`${sourceRowOf(of, placesListing)} AND ${brainSyncSources.personId} IS NULL AND ${brainSyncSources.dropped} = 0
          AND ${version === undefined ? sql`1 = 1` : sql`coalesce(${brainSyncSources.picksVersion}, 0) < ${version}`}`
      ),
    write.update(
      brainSyncSources,
      { dropped: true, leaseId: null, leaseUntil: null },
      sql`${brainSyncSources.connectionId} = ${of.connectionId} AND ${brainSyncSources.feed} = ${of.feed} AND ${brainSyncSources.place} <> ${placesListing} AND ${brainSyncSources.dropped} = 0
        AND ${brainSyncSources.place} NOT IN (SELECT value FROM json_each(${JSON.stringify(keep)}))`
    ),
    write.update(
      brainSyncSources,
      { cursor: null, dueAt: new Date(now), leaseId: null, leaseUntil: null },
      sourceRowOf(of, placesListing)
    ),
  ] as const;
};

/**
 * Hides at once every place of the shared connection `connectionId`'s
 * sync `feed` that `picks` no longer names, once connect saved the
 * admin's picks (sync-picks.ts), before their save answers (GRA-1719), or
 * of a person's own connection's sync of `listed` places that connect's
 * last whole listing of them no longer names (`syncAtConnect`), in
 * one batch (`droppedExcept`): from the next read on nobody is in an
 * un-picked place's group (brain-next.ts `withConnections`), and nothing
 * more is kept of it (a page's fence holds only while its place is not
 * dropped: `writesOf`); its copies are erased by the clock
 * (`completeDroppedPlaces`). The sync's places listing starts again, due
 * now, so a place picked now is read soon. Only for picks newer than the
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
        sql`${brainSyncSources.connectionId} = ${connectionId} AND ${brainSyncSources.feed} = ${feed} AND ${brainSyncSources.kind} IS NULL AND ${brainSyncSources.dropped} = 0
          AND ${brainSyncSources.place} NOT IN (SELECT value FROM json_each(${kept})) AND ${newest}`
      ),
    ...droppedExcept(
      db,
      { connectionId, feed },
      picks,
      crypto.randomUUID(),
      version
    ),
  ]);
};

/**
 * Drops every place of each shared connection whose records an admin's
 * "Erase what the Brain kept" is erasing (shared-reads.ts, GRA-2066), as
 * an un-pick of all of them does (`droppedExcept`): the clock then erases
 * what they copied (`completeDroppedPlaces`), each copy counted in that
 * erasure, which ends only once none is left (shared-reads.ts `ended`).
 * The places stay picked: their listing starts again from nothing, due
 * now, and runs once an admin chooses an audience again (`claimNext`).
 * One batch per connection; again each run while the erasure is under
 * way, which changes nothing once its places are dropped.
 */
const dropErasedPlaces = async (
  db: Database,
  budget: Budget,
  token: string
): Promise<void> => {
  spend(budget, 1);
  const listings = await db
    .select({
      connectionId: brainSyncSources.connectionId,
      feed: brainSyncSources.feed,
    })
    .from(brainSyncSources)
    .where(
      sql`${brainSyncSources.place} = ${placesListing} AND ${brainSyncSources.personId} IS NULL
        AND EXISTS (SELECT 1 FROM ${connectionBrainErasures} WHERE ${connectionBrainErasures.connectionId} = ${brainSyncSources.connectionId} AND ${connectionBrainErasures.erasing} = 1)
        AND (${brainSyncSources.cursor} IS NOT NULL OR EXISTS (SELECT 1 FROM ${brainSyncSources} AS live WHERE live.connection_id = ${brainSyncSources.connectionId} AND live.feed = ${brainSyncSources.feed} AND live.place <> ${placesListing} AND live.dropped = 0))`
    );
  for (const of of listings) {
    spend(budget, 1);
    // oxlint-disable-next-line no-await-in-loop -- one connection at a time
    await db.batch(droppedExcept(db, of, [], token));
  }
  // A declared sync's places of such a connection, in one statement: they
  // have no listing, and stay picked (`brainSyncPicks`), so once an admin
  // chooses an audience again, connect lists them again from the start.
  spend(budget, 1);
  await db
    .update(brainSyncSources)
    .set({ dropped: true, leaseId: null, leaseUntil: null })
    .where(
      sql`${brainSyncSources.kind} IS NULL AND ${brainSyncSources.personId} IS NULL AND ${brainSyncSources.dropped} = 0
        AND EXISTS (SELECT 1 FROM ${connectionBrainErasures} WHERE ${connectionBrainErasures.connectionId} = ${brainSyncSources.connectionId} AND ${connectionBrainErasures.erasing} = 1)`
    );
};

/** The readers `source`'s person's own store adds with, or the shared store's. */
const readersIn = (source: Source, store: Store): SourceReaders =>
  store === "own"
    ? { kind: "owner", personId: ownerOf(source) }
    : { kind: "none" };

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
    const erase = async (key: string, store: Store) => {
      spend(budget, store === "own" ? 2 : 1);
      await eraseSource(env, {
        source: sourceRefOf(key),
        readers: readersIn(source, store),
        reason: "deleted",
      });
    };
    // What a stopped run owed first: a key a row is leaving is no one's.
    for (const row of rows) {
      if (row.leaving !== null && row.leavingStore !== null) {
        // oxlint-disable-next-line no-await-in-loop -- within the budget
        await erase(row.leaving, row.leavingStore);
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
        await erase(row.leaving, row.leavingStore);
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
  // What it noted to fetch, then the source itself, still under the same
  // token: listed again meanwhile, it stays.
  spend(budget, 1);
  await db.batch([
    write.delete(
      brainSyncCatchUps,
      sql`${brainSyncCatchUps.connectionId} = ${source.connectionId} AND ${brainSyncCatchUps.feed} = ${source.feed} AND ${brainSyncCatchUps.place} = ${source.place}`
    ),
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
 * then, once none is left, what it noted to fetch and the source itself.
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
    if (source.kind === null && !erasable.has(placeKeyOf(source))) {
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

/**
 * Claims the next source to read, unless its connection was closed by a
 * disconnect, another run holds it, or it is a shared connection's with
 * no audience (`audienced`: nothing is kept for nobody, so nothing is
 * read): this run's until `leaseMs` from
 * now, with the cursor to follow: whichever has waited longest since it
 * was due, a source's changes or a relist's page, changes on a tie. So a
 * relist is never held up for good by changes that came due after it
 * (with more sources than a run reads, changes alone would fill every
 * run and the relist's day would pass), and a change waits behind no
 * relist page that came due after it.
 */
const claimNext = async (
  db: Database,
  budget: Budget,
  leaseId: string
): Promise<{ source: Source; stream: Stream } | undefined> => {
  const now = Date.now();
  spend(budget, 1);
  const [claimed] = await db
    .update(brainSyncSources)
    .set({ leaseId, leaseUntil: new Date(now + leaseMs) })
    .where(
      sql`rowid = (SELECT rowid FROM ${brainSyncSources} AS due
        WHERE (due.due_at <= ${now} OR due.relist_at <= ${now})
          AND due.dropped = 0
          -- Never a declared sync's: connect reads it (\`applyBrainPages\`).
          AND due.kind IS NOT NULL
          AND (due.lease_until IS NULL OR due.lease_until <= ${now})
          AND NOT ${closed(sql`due.connection_id`)}
          AND (due.person_id IS NOT NULL OR (${audienced(sql`due.connection_id`)}))
          -- A person's own connection, only while they may act: a
          -- suspended person's sources wait, cursors and all, until it
          -- lifts (GRA-2143). A shared one has no person, which the check
          -- lets through: it is the company's, and goes on.
          AND ${mayAct(sql`due.person_id`)}
        ORDER BY CASE
            WHEN due.due_at <= ${now} AND due.relist_at <= ${now} THEN min(due.due_at, due.relist_at)
            WHEN due.due_at <= ${now} THEN due.due_at
            ELSE due.relist_at
          END,
          due.due_at > ${now},
          due.connection_id, due.feed, due.place
        LIMIT 1)`
    )
    .returning();
  if (claimed === undefined) {
    return undefined;
  }
  // The cursor that has waited longest; its changes on a tie.
  const changesAt = claimed.dueAt.getTime();
  const relistAt = claimed.relistAt.getTime();
  const changesDue = changesAt <= now;
  return {
    source: claimed,
    stream:
      changesDue && (relistAt > now || changesAt <= relistAt)
        ? "changes"
        : "relist",
  };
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
 * Closes the native connection a disconnect stopped for native sync, for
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
  const db = drizzle(env.DB);
  await db.batch([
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
      .onConflictDoNothing(),
    db
      .delete(brainSyncSources)
      .where(eq(brainSyncSources.connectionId, connectionId)),
    db
      .delete(brainSyncCatchUps)
      .where(eq(brainSyncCatchUps.connectionId, connectionId)),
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
// page the Brain's lane holds names), applies each page as a native
// page is applied (`apply`, its source's row its fence and its record),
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
//   shared store refuses an owner's source besides (brain-next's store).
//   Only their own drive's files go by who may open each (`readers`), as
//   a native sync's do: one shared with others to the shared store for
//   exactly those its connector names, one only its owner may open, whose
//   readers it couldn't read whole, or whose owner connect confirmed no
//   address for, to their own store. A file whose sharing changed at the
//   same version isn't held where it was (`applyPageItems`): it is read
//   again and crosses, and what leaves the shared store, or is read by
//   fewer there, does so before any content is read.
// - A person erased, or who may not act, mid-page: their place is taken
//   only while their erasure hasn't begun and they may act, and added only
//   before it began, each in its own statement; a page that can't be
//   taken waits. Their erasure deletes their places, their last pages and
//   what their own store's items were called here (person-erasure.ts),
//   and their own store is erased whole.
// - A disconnect: as for a native sync's, the connection's group in its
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
//   say (`planOf`), as a native sync's is, and only while it is picked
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
//   record of the place, one whose content can't be read too, and at
//   least one. Never an empty one (an outage answers no records as
//   readily as an empty place), one given up and started again (its
//   count starts again with it), or a relist that left out a record it
//   couldn't name: each leaves the listing open for the next complete
//   one, whatever pages of changes named meanwhile. The cut-over is that
//   case: a place the native sync kept, with no source recorded. The
//   sweep takes only what is stamped with an older listing than its
//   row's.
// - An item kept past its removal otherwise: a page's deletions are
//   erased with the page that names them, as a native page's gone items
//   are, each item's parts with it (`unnamedParts`). A message moved
//   between two folders of a mailbox is two keys, one per folder
//   (`<folder>/<message>`), so neither page's order erases the copy that
//   stays; it is missing only until the folder it went to is read; connect sends what a listing or its daily relist of
//   the same index didn't see as deleted itself. An un-pick, an admin's
//   erase and a disconnect erase as they do for a native sync's places.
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
  /** Whether it ends a listing that saw every record of its place, and some. */
  complete: boolean;
  /** Each part's event's ID at connect, by its part. */
  events: Map<number, string>;
  /** When connect put the first of its parts in its outbox, on connect's clock. */
  createdAt: number;
  records: z.infer<typeof brainRecordSchema>[];
  deleted: string[];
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
      events: new Map(),
      createdAt,
      records: [],
      deleted: [],
    };
    // Every part names the page's one owner, or none does: a page whose
    // parts disagree is no one's, and is rejected unread.
    page.mixed ||= page.owner !== owner;
    page.createdAt = Math.min(page.createdAt, createdAt);
    if (!page.events.has(payload.data.part)) {
      page.events.set(payload.data.part, id);
      page.records.push(...payload.data.records);
      page.deleted.push(...payload.data.deleted);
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
 * active, their person's erasure not begun). Connect stops reading any it
 * no longer names. At most `brainConnectionsMax`, a known limit: the rest
 * are left out, and logged.
 */
const brainConnections = async (
  db: Database,
  budget: Budget,
  personal: readonly string[]
): Promise<string[]> => {
  spend(budget, 1);
  const rows = await db
    .select({ connectionId: connectionAudiences.connectionId })
    .from(connectionAudiences)
    .where(
      sql`${audienced(sql`${connectionAudiences.connectionId}`)} AND NOT ${closed(sql`${connectionAudiences.connectionId}`)}`
    )
    .orderBy(connectionAudiences.connectionId)
    .limit(brainConnectionsMax + 1);
  const named = [
    ...new Set([...rows.map(({ connectionId }) => connectionId), ...personal]),
  ].toSorted();
  if (named.length > brainConnectionsMax) {
    log.warn("brain.sync.connections_over", { most: brainConnectionsMax });
  }
  return named.slice(0, brainConnectionsMax);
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
 * may not act (suspended, as a native sync's source waits: `claimNext`).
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
      sql`${brainSourceOf(page)} AND ${brainSyncSources.kind} IS NULL AND ${brainSyncSources.dropped} = 0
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
        listingOpen: false,
        dueAt: never,
        relistAt: never,
        kind: null,
        seenIn: null,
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
      listingOpen: false,
      dueAt: never,
      relistAt: never,
      kind: null,
      seenIn: null,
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
 * Where `read`, `record`'s content, was read: at the record's own
 * version (`at`), so its text goes to the readers the page named for it;
 * before it (`behind`), the vendor not caught up yet with its own change
 * feed, to be read again; or at another (`elsewhere`), past it, as a
 * file edited since the page was read, and the page naming that version
 * brings it with its own readers. Content of none readable is at the
 * version, as is any content of a sync routed to its owner that names no
 * version; a sync routed by readers must name it. Only a sync whose
 * versions only grow (`ordered`) tells behind from past. An item that
 * changed while it was read (`moved`) is past only where it changed to a
 * version after the one named, and else read again: it may have changed
 * to that version, from one before it.
 */
const whereRead = (
  record: BrainPage["records"][number],
  read: ContentRead,
  routes: Routes,
  ordered: boolean
): "at" | "behind" | "elsewhere" => {
  if (read.moved === true) {
    return ordered &&
      read.version !== undefined &&
      before(record.version, read.version)
      ? "elsewhere"
      : "behind";
  }
  if (read.version === undefined) {
    return read.content === null || routes !== "readers" ? "at" : "elsewhere";
  }
  if (read.version === record.version) {
    return "at";
  }
  return ordered && before(read.version, record.version)
    ? "behind"
    : "elsewhere";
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
 * How long a page waits for content read behind the version it names,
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
 * read behind the version named isn't applied (`behind`), unless the page
 * has waited for it long enough (`waited`): then it is withheld too, and
 * given up (`givenUp`).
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
): Promise<{ behind: string[]; givenUp: string[] }> => {
  const items: PresentItem[] = [];
  const withheld = new Set<string>();
  const behind: string[] = [];
  const givenUp: string[] = [];
  for (const record of asked) {
    const read = contents.get(record.id);
    const at =
      read === undefined
        ? undefined
        : whereRead(record, read, applying.routes, ordered);
    if (at === "behind") {
      (waited ? givenUp : behind).push(record.id);
    }
    if (read === undefined || (at === "behind" && !waited)) {
      continue;
    }
    if (at !== "at") {
      withheld.add(record.id);
    }
    items.push(recordItem(record, at === "at" ? read : null));
  }
  await apply(applying, { items, more: true, narrowed, withheld });
  return { behind, givenUp };
};

/**
 * Has connect commit `ids` of `page`, content given up on, with no hash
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

/**
 * Applies `page`'s deletions and records through `applying`: first what
 * needs no content (what leaves the shared store or is read by fewer
 * there, its deletions, parts going with their item, and what the Brain
 * holds at the version named, where its readers put it, stamped with the
 * listing), then the rest a read of content at a time (`contentOf`), each
 * applied before the next is read, so a run that dies or runs out of
 * budget keeps what it applied, and the page's next delivery reads only
 * what is left. Content read behind the version named, the vendor not
 * caught up with its own change feed yet, isn't read again in this run:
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
  const rows = await rowsOf(
    applying,
    page.records.map(({ id }) => ({ gone: true, id }))
  );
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
  const narrowed =
    source.personId === null || routes !== "readers"
      ? []
      : left.filter(({ id }) => rows.get(id)?.store === "shared");
  if (narrowed.length > 0) {
    await applyRemovals(
      applying,
      {
        items: narrowed.map((record) => recordItem(record, null)),
        more: true,
      },
      rows,
      { out: [], dropped: [] }
    );
  }
  const narrowedIds = new Set(narrowed.map(({ id }) => id));
  if (page.deleted.length + held.length > 0) {
    await apply(applying, {
      items: [
        ...page.deleted.map((id) => ({ gone: true as const, id })),
        ...held.map((record) => recordItem(record, null)),
      ],
      more: true,
    });
  }
  const waited = applying.readAt.getTime() - page.createdAt >= behindWaitMs;
  const behind: string[] = [];
  const givenUp: string[] = [];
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
    left = left.filter(({ id }) => !contents.has(id));
  }
  if (givenUp.length > 0) {
    log.warn("brain.sync.content_behind_given_up", {
      connectionId: page.connectionId,
      items: givenUp.length,
    });
    if (!(await withholdRecords(applying, page, givenUp))) {
      return false;
    }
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
 * Applies `page` to the Brain through its source's row, which this run
 * took (`taken`). A page of the sequence applied last or older is one
 * applied already, of the same source, or of a source connect replaced
 * since, refused. The first page of a source core hasn't applied a page
 * of opens a listing of the place: connect's index of it is new (the
 * cut-over, a place read again from nothing), so its first listing names
 * all the place holds, and the end of a listing connect tells complete
 * (one that saw every record of the place, and some: as its index deletes
 * what that listing didn't see) takes out what it didn't name; an empty
 * listing, as an outage answers one, or a relist cut short, leaves the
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
  onPersonalHomeChanged?: (personId: string) => void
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
    source = { ...taken, listing: taken.listing + 1, listingOpen: true };
  }
  const applying: Applying = {
    env,
    db,
    outbox: db,
    write,
    source,
    budget,
    readAt: new Date(),
    skipped: 0,
    // A listing's items are the Brain's archive, a change's recent.
    stream: page.stream === "listing" ? "relist" : "changes",
    mode: "declared",
    kind,
    routes,
    asked: [],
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
  if (!(await applyPageItems(applying, page, versions === "ordered"))) {
    return "waits";
  }
  const swept =
    source.listingOpen &&
    page.stream === "listing" &&
    !page.more &&
    page.complete;
  if (swept) {
    await sweep(applying);
  }
  const applicable: Applicable = {
    items: [
      ...page.deleted.map((id) => ({ gone: true as const, id })),
      ...page.records.map((record) => recordItem(record, null)),
    ],
    more: true,
  };
  await settle(
    applying,
    applicable,
    { listingOpen: source.listingOpen && !swept },
    sequenceWrite(write, page)
  );
  if (
    onPersonalHomeChanged !== undefined &&
    source.personId !== null &&
    (kind === "mail" || kind === "event") &&
    applying.counts.added + applying.counts.changed > 0
  ) {
    onPersonalHomeChanged(source.personId);
  }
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
  { named, personal }: AtConnect,
  leaseId: string,
  onPersonalHomeChanged?: (personId: string) => void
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
      source,
      leaseId,
      onPersonalHomeChanged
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

/**
 * The declared syncs of Brain items core takes (`syncBrainSources`), each
 * by its type (`<connector>/<sync>`): exactly those whose native sync
 * was cut over to them, so connect reads no sync for the Brain that a
 * native sync still reads. Goes when the last native sync is removed,
 * and core takes every declared sync of Brain items.
 */
const brainSyncsTaken: Readonly<Record<string, Taken>> = {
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
  "google-workspace/gmail": { kind: "mail", listed: false, routes: "owner" },
};

/**
 * Whether the Brain reads a sync of `provider`'s connections: each native
 * sync connect lists (`refreshSources`), and each declared sync of the
 * Brain's items core takes (`brainSyncsTaken`).
 */
export const takesBrainSync = (provider: string): boolean => {
  const declared = Object.hasOwn(nativeBrainSyncs, provider)
    ? nativeBrainSyncs[provider]
    : undefined;
  return (
    Object.hasOwn(nativeSyncs, provider) ||
    (declared ?? []).some((type) => Object.hasOwn(brainSyncsTaken, type))
  );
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

/** What core and connect settled of the Brain's declared syncs at a run. */
interface AtConnect {
  /** The connections core named. */
  named: ReadonlySet<string>;
  /** The people's own connections connect listed (`refreshPersonal`). */
  personal: ReadonlyMap<string, PersonalConnection>;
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
 * picked again is read from nothing. Undefined where connect can't be
 * reached: nothing of the declared syncs is done this run.
 */
const syncAtConnect = async (
  env: Env,
  db: Database,
  budget: Budget,
  personal: ReadonlyMap<string, PersonalConnection>
): Promise<AtConnect | undefined> => {
  const connections = await brainConnections(db, budget, [...personal.keys()]);
  spend(budget, 1);
  const dropped = await db
    .select({
      connectionId: brainSyncSources.connectionId,
      feed: brainSyncSources.feed,
      place: brainSyncSources.place,
    })
    .from(brainSyncSources)
    .where(
      sql`${brainSyncSources.kind} IS NULL AND ${brainSyncSources.dropped} = 1`
    )
    .orderBy(
      brainSyncSources.connectionId,
      brainSyncSources.feed,
      brainSyncSources.place
    )
    .limit(brainDroppedMax);
  spend(budget, 1);
  let answer: BrainSourcesHeld;
  try {
    answer = await env.CONNECT.syncBrainSources({
      connections,
      syncs: Object.keys(brainSyncsTaken),
      dropped,
    });
  } catch (error) {
    log.warn("brain.sync.connect_failed", { errorName: errorName(error) });
    return undefined;
  }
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
  const held = new Set(answer.held.map(placeKeyOf));
  return {
    named: new Set(connections),
    personal,
    erasable: new Set(
      dropped.map(placeKeyOf).filter((place) => !held.has(place))
    ),
  };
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
  onPersonalHomeChanged?: (personId: string) => void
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
        onPersonalHomeChanged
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
  atConnect: AtConnect,
  onPersonalHomeChanged?: (personId: string) => void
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
      onPersonalHomeChanged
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
        pages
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
 * Records durably in `home_brief_due` that each person in `people` received
 * new or changed personal mail/calendar items during `brain.sync`, so the
 * dedicated `home.auto_refresh` clock task refreshes their Home brief on its
 * own lease without stalling `brain.sync` or dropping mail arriving during
 * the 5-minute cooldown. On conflict, `due_at` stays untouched (preserving
 * FIFO queue order and any active cooldown/busy reschedule) while `marked_at`
 * advances so mail arriving mid-refresh prevents the finishing run from
 * deleting the row. Strictly non-fatal.
 */
const markHomeBriefsDue = async (
  db: Database,
  people: ReadonlySet<string>
): Promise<void> => {
  if (people.size === 0) {
    return;
  }
  const now = Date.now();
  try {
    await db.run(
      sql`INSERT INTO ${homeBriefDue} (user_id, due_at, marked_at)
        SELECT value, ${now}, ${now} FROM json_each(${JSON.stringify([...people])})
        WHERE EXISTS (SELECT 1 FROM ${users} WHERE ${users.id} = value)
          AND NOT EXISTS (SELECT 1 FROM ${personErasures} WHERE ${personErasures.userId} = value)
        ON CONFLICT (user_id) DO UPDATE SET marked_at = max(marked_at, excluded.marked_at)`
    );
  } catch (error) {
    log.warn("home.mark_due_failed", errorFields(error));
  }
};

/**
 * One run of native sync on core's clock: owed erasures first, then the
 * sources connect lists, then pages of the sources due, each claimed in
 * turn, the one due longest first, until none is due or the run's
 * `budget` (`syncCallsPerTick`) is spent. A source whose page failed is
 * logged and left due again later; the others go on. Any person whose
 * personal mail or calendar received new/changed items is marked in
 * `home_brief_due` in `finally` (even if the tick stopped on budget) for the
 * dedicated `home.auto_refresh` clock task.
 */
export const runSync = async (env: Env, given?: Budget): Promise<void> => {
  const budget = given ?? { left: syncCallsPerTick };
  const db = drizzle(env.DB);
  const leaseId = crypto.randomUUID();
  const homeRefreshPeople = new Set<string>();
  try {
    await completeSyncErasures(env, budget, leaseId);
    await refreshSources(env, db, budget);
    const personal = await refreshPersonal(env, db, budget);
    await dropErasedPlaces(db, budget, leaseId);
    const atConnect = await syncAtConnect(env, db, budget, personal);
    await completeDroppedPlaces(
      env,
      db,
      budget,
      leaseId,
      atConnect?.erasable ?? new Set()
    );
    if (atConnect !== undefined) {
      await applyBrainPages(env, db, budget, leaseId, atConnect, (personId) => {
        homeRefreshPeople.add(personId);
      });
    }
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- one source at a time
      const claimed = await claimNext(db, budget, leaseId);
      if (claimed === undefined) {
        break;
      }
      const { source, stream } = claimed;
      try {
        // oxlint-disable-next-line no-await-in-loop -- one source at a time
        await (source.place === placesListing
          ? listPlaces(env, db, source, leaseId, budget)
          : syncPage(env, db, source, leaseId, budget, stream));
      } catch (error) {
        if (stoppedFor(error, "budget")) {
          log.info("brain.sync.budget_spent", {
            connectionId: source.connectionId,
          });
          // What was done is in its rows: the page is read again next run,
          // still due since when it was, so it keeps its turn.
          // oxlint-disable-next-line no-await-in-loop -- ends the run
          await release(
            { write: pageWritesOf(db, source, leaseId), source, stream },
            (stream === "changes" ? source.dueAt : source.relistAt).getTime()
          );
          return;
        }
        // Any other stop: logged, and the source given up (only while
        // this run still holds it), due again at the next run, its cursor
        // where it was. Never left held until its lease runs out.
        const lost = stoppedFor(error, "lost");
        log.warn(lost ? "brain.sync.page_stopped" : "brain.sync.page_failed", {
          connectionId: source.connectionId,
          errorName: errorName(error),
        });
        // oxlint-disable-next-line no-await-in-loop -- one source at a time
        await release(
          { write: pageWritesOf(db, source, leaseId), source, stream },
          Date.now() + pollMs,
          {
            lastError: lost ? "sync.lost" : "sync.failed",
          }
        );
      }
    }
  } catch (error) {
    if (!stoppedFor(error, "budget")) {
      throw error;
    }
    // Spent before any page was claimed: what is owed waits for the next.
    log.info("brain.sync.budget_spent", {});
  } finally {
    await markHomeBriefsDue(db, homeRefreshPeople);
  }
};
