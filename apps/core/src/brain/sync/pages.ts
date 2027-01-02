import { createAuditEvent } from "@grasp-os/shared/audit";
import type { AuditEvent } from "@grasp-os/shared/audit";
import { connectorEventsTakeMax } from "@grasp-os/shared/connector-events";
import type { OutboxedConnectorEvent } from "@grasp-os/shared/connector-events";
import { errorName, log } from "@grasp-os/shared/log";
import {
  readerProofMaxAgeMs,
  relistDueAt,
} from "@grasp-os/shared/source-readers";
import type { PersonalConnection } from "@grasp-os/shared/sync";
import { and, isNotNull, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";

import { auditedBatch, outboxedEventWhere } from "../../audit/outbox.ts";
import { erasureBegan, mayAct } from "../../auth/membership-sql.ts";
import { connectionAccessOf } from "../../connections/owners.ts";
import {
  brainSyncItems,
  brainSyncPicks,
  brainSyncSequences,
  brainSyncSources,
} from "../../db/core/schema.ts";
import { insertWhere } from "../../db/insert-where.ts";
import type { InsertedRow } from "../../db/insert-where.ts";
import { heldAfter, marksHomeDue } from "./applying.ts";
import type { Applying } from "./applying.ts";
import {
  SyncStoppedError,
  leaseMs,
  pollMs,
  spend,
  stoppedFor,
} from "./budget.ts";
import type { Budget } from "./budget.ts";
import type { AtConnect } from "./connections.ts";
import { applyPageItems } from "./content.ts";
import { stampListing } from "./items.ts";
import { finishOwedLeaves, sweep } from "./leaving.ts";
import { pagesOf } from "./page.ts";
import type { BrainPage, ContinuingPage } from "./page.ts";
import { verifyOwner } from "./placement.ts";
import {
  audienced,
  disconnectedSql,
  itemsOfPlace,
  pageWritesOf,
  sourceRowOf,
} from "./rows.ts";
import type { Database, Source, Writes } from "./rows.ts";
import { brainSyncsTaken, connectorOfType } from "./taken.ts";
import type { Taken } from "./taken.ts";

// The Brain's pages of connectors' declared syncs of Brain items
// (GRA-2311): connect reads them, a page a poll, at the places its rules
// let it on the connections core names (connect's sync/brain-sources.ts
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
//   connection, as connect says (`connectionAccess`), when its row is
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
//   what their own store's items were called here
//   (organization/erasure/person-erasure.ts), and their own store is erased
//   whole.
// - A disconnect: the connection's group in its
//   person's own store is erased at once and closed to later adds, and no
//   place of it is taken or added after (`closeSyncOfDisconnect`,
//   `disconnectedSql`).
// - A person's own sync read at a place, which could be another's (a
//   calendar shared with them): it reads their connection whole, at no
//   place, as connect allows alone (its sync/brain-places.ts); a page of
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
//   (`addBrainSource`), as connect never reads one (its sync/brain-places.ts).
// - Workflows and Apps: they read the Brain as no person, so never a
//   person's own store (brain/code-recall.ts); connect never hands a workflow a
//   page of the Brain's (its events/event-sources.ts `laneOf`).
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

/**
 * How long a run goes on applying pages, so it ends well within the clock's
 * lease on its task (`leaseMs`), past which the clock would start it again.
 */
const applyMs = 3 * pollMs;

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
  // A cut first listing must not leave the source unmonitored forever.
  relistAt: new Date(Date.now() + readerProofMaxAgeMs),
  listing: 1,
  leaseId: null,
  leaseUntil: null,
  lastSuccessAt: null,
  lastError: null,
  added: 0,
  changed: 0,
  removed: 0,
  relisting: false,
  leavesOwed: false,
  dropped: false,
  lastErrorAt: null,
});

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
      sql`${sourceRowOf(page, page.place)} AND ${brainSyncSources.dropped} = 0
        AND (${brainSyncSources.leaseUntil} IS NULL OR ${brainSyncSources.leaseUntil} <= ${now})
        AND NOT ${disconnectedSql(page.connectionId)}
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
 * Adds the row of `page`'s source, as whose connect says its connection is
 * (`connectionAccess`), never as the page says: refused where the page names
 * another owner than the connection's, or one on a shared connection. On a
 * shared connection, only at a place (a page of the whole connection is
 * refused), where that place is among the picks core hid by last
 * (`placeNamed`), never for a sync of `listed` places, no disconnect closed
 * it and it has an audience: a page read before an un-pick never brings the
 * place back. On a person's own, as theirs, where no disconnect closed it and
 * their erasure hasn't begun: for the whole connection (place `''`), or, for
 * a sync of `listed` places, only at a place connect's last whole listing
 * named (`placeNamed`), which a page can never add; a page of either at the
 * other is refused, and with the tenant and own account connect listed it
 * with this run, if it did as theirs (`refreshPersonal`, which keeps them
 * since). One there already, a dropped one too, stays as it is.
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
  const [owner] = await connectionAccessOf(env, [page.connectionId]);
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
      sql`NOT ${disconnectedSql(page.connectionId)} AND ${audienced(page.connectionId)} AND ${placeNamed(page)}`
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
    sql`NOT ${disconnectedSql(page.connectionId)} AND NOT ${erasureBegan(person)} AND ${listed ? placeNamed(page) : sql`1 = 1`}`
  ).onConflictDoNothing();
  return "added";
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
      sourceRowOf(page, page.place)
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
      sourceRowOf(page, page.place)
    );
    source = {
      ...taken,
      listing: taken.listing + 1,
      listingOpen: true,
      relisting: false,
    };
  }
  const applying: Applying = {
    env,
    db,
    outbox: db,
    write,
    source,
    sequence: page.sequence,
    verifiedOwner: await verifyOwner(env, db, budget, page, source, kind),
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
  await settle(applying, listing, sequenceWrite(write, page));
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
      source,
      leaseId,
      marksHome
    );
    if (outcome === "waits") {
      await pageWritesOf(db, source, leaseId).update(
        brainSyncSources,
        { leaseId: null, leaseUntil: null },
        sourceRowOf(page, page.place)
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
      sourceRowOf(page, page.place)
    );
    throw error;
  }
};

/**
 * Applies one batch of outboxed Brain pages (`outboxed`), settles them with
 * `ackBrainPages`, and reports how many events were settled, the pages
 * applied that have more to come (`more`), the connections of which a
 * page wasn't applied (`behind`), and the connectors of those
 * whose applying failed (`erred`), as it does when the vendor rate limits
 * their content.
 */
export const applyOutboxedBrainPages = async (
  env: Env,
  db: Database,
  budget: Budget,
  leaseId: string,
  atConnect: AtConnect,
  outboxed: readonly OutboxedConnectorEvent[],
  marksHome: boolean
): Promise<{
  settled: number;
  more: ContinuingPage[];
  behind: ReadonlySet<string>;
  erred: ReadonlySet<string>;
}> => {
  const { pages, unreadable } = pagesOf(outboxed);
  const applied = new Set<(typeof pages)[number]>();
  const done: string[] = [];
  const failed: string[] = [];
  const erred = new Set<string>();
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
      erred.add(connectorOfType(page.type));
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
    more: [...applied].flatMap(({ connectionId, type, owner, stream, more }) =>
      more ? [{ connectionId, type, owner, stream }] : []
    ),
    behind: new Set(
      pages.flatMap((page) => (applied.has(page) ? [] : [page.connectionId]))
    ),
    erred,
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
 * next take. Until no page is left, `budget` is spent or `applyMs` has
 * passed: what was applied is settled first. Answers the pages applied
 * that have more to come, none of a connector a page of whose failed to
 * apply: its vendor may have asked to be called less.
 */
export const applyBrainPages = async (
  env: Env,
  db: Database,
  budget: Budget,
  leaseId: string,
  atConnect: AtConnect
): Promise<ContinuingPage[]> => {
  const following: ContinuingPage[] = [];
  const anyErred = new Set<string>();
  budget.until = Date.now() + applyMs;
  for (;;) {
    spend(budget, 1);
    // oxlint-disable-next-line no-await-in-loop -- a take after each ack
    const outboxed = await env.CONNECT.takeBrainPages();
    // oxlint-disable-next-line no-await-in-loop -- a take after each ack
    const { settled, more, erred } = await applyOutboxedBrainPages(
      env,
      db,
      budget,
      leaseId,
      atConnect,
      outboxed,
      true
    );
    following.push(...more);
    for (const connector of erred) {
      anyErred.add(connector);
    }
    if (settled === 0 || outboxed.length < connectorEventsTakeMax) {
      return following.filter(
        ({ type }) => !anyErred.has(connectorOfType(type))
      );
    }
  }
};
