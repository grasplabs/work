import { log } from "@grasp-os/shared/log";
import { syncAboutSchema } from "@grasp-os/shared/sync";
import { and, eq, isNotNull, max } from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";

import { invalidateAccess } from "./access-epoch.ts";
import type { BrainBucket } from "./bucket.ts";
import { prepareChunks, writeChunks } from "./chunk-index.ts";
import type { IndexedChunk } from "./chunk-index.ts";
import type {
  Vocabulary,
  AddedVersion,
  ExtractionOverview,
  ChangeRequest,
  CurrentRequest,
  NewSource,
  ReadableRequest,
  ReadersChange,
  SourceVersion,
  SourceVersionRef,
  VersionRequest,
} from "./contract.ts";
import {
  changeTaken,
  erasedSource,
  restoringNow,
  staleVersion,
} from "./contract.ts";
import {
  currentVersions,
  readerSets,
  sourceChanges,
  sourceVersions,
  syncFactKinds,
} from "./db/schema.ts";
import { enqueueEmbedding } from "./embedding.ts";
import {
  groupOfSource,
  isErased,
  isThread,
  isUnderErasedGroup,
  keepGroup,
  keepSubject,
  subjectOf,
  subjectsOver,
} from "./erasure.ts";
import { copyDrawing } from "./extraction-copy.ts";
import {
  singleDocumentPrompts,
  drawingHash,
  isExtracted,
  enqueueExtraction,
  enqueueExtractionIfDue,
  queuedExtractOf,
} from "./extraction.ts";
import {
  fileKeyOf,
  hashOf,
  holdFile,
  isHeld,
  isInDoubt,
  noteWrite,
} from "./files.ts";
import { judgeVersion } from "./quotes.ts";
import {
  addsReaders,
  narrowedAccess,
  readableSql,
  readerSetKeyOf,
  readerSetOf,
} from "./reader-sets.ts";
import { refuseRemoved } from "./removal.ts";
import { isRestoring } from "./restoring.ts";
import { indexSkill } from "./skill-index.ts";
import { forgetUnembeddable, removeVectorsOf } from "./vectors.ts";

// Sources and their versions. A source is an identity its host gives;
// each change its producer adds is a version of it, never written over
// the last: the newest is current, and recall searches it alone, while
// the ones before stay as history. Each version's text is kept whole as a
// file in R2 (files.ts) and in chunks in the store (chunks.ts), whose
// words recall searches. An instruction file is a source kept whole
// only: it has no chunks, so recall never finds it, and it is read whole
// by its current version (`readCurrent`).
//
// An add is recognised as one already made, in this order:
//
// 1. By its change key: the same key answers with the version it made,
//    whatever was added since, so a late retry never brings back what a
//    later version replaced. The same key with other text, readers or
//    upload consent is refused.
// 2. A new key with the same text and readers matches the current version.
//    Keep its key and refresh the source's facts on current_versions unless
//    it would replace facts from a later read. Then answer newer and write nothing.
//
// Both are asked again in the transaction that writes a version, so
// adds racing each other make one version.

/** The store's own parts an add or a read needs. */
export interface SourcesStore {
  readonly vocabulary: Vocabulary;
  readonly extractionCounts: ExtractionOverview;
  readonly storage: DurableObjectStorage;
  readonly db: DrizzleSqliteDODatabase;
  readonly bucket: BrainBucket;
  /** Whether it may hold groups: a person's own store; the shared one never. */
  readonly groups: boolean;
  readonly revocable: readonly { prefix: string }[];
}

const encoder = new TextEncoder();

/**
 * An add, with what it is compared by (its file's hash and its readers'
 * key), and its chunks when its text is indexed for recall: an
 * instruction file's never is (contract.ts `addInstructions`).
 */
interface Adding {
  vocabulary: Vocabulary;
  readonly revocable: boolean;
  readonly readerChange?: "widen" | "narrow" | "narrowOnly";
  /** The add, and the current version it expects when it names one. */
  readonly added: NewSource & { readonly after?: number | null };
  /** The source's key as the erasure ledger names it (erasure.ts). */
  readonly subject: string;
  /** Its group's key as the erasure ledger names it: null for none. */
  readonly group: string | null;
  /** The keys its key lies under, as the ledger names them (`subjectsOver`). */
  readonly over: readonly string[];
  readonly hash: string;
  readonly readers: string;
  /** Its chunks when it is indexed, each with its embedding input's SHA-256: none when not. */
  readonly chunks: readonly IndexedChunk[];
}

/** What an add answers that names another group than its source's first. */
const otherGroup =
  "The Brain refused it: a source keeps the group it was first added in";

/** What an add answers that says otherwise than its source's first whether it is a thread. */
const otherThread =
  "The Brain refused it: a source keeps whether it is a thread, as its first version said";

/**
 * Refuses `adding` when its group's key was erased, or a group its key
 * lies under was (`isUnderErasedGroup`, named or not: as an erased key's
 * add, `erasedSource`), or when its source was first added in another group,
 * or in none: a source keeps its group for good, so a group's erasure
 * finds every version of it.
 */
const refuseByGroup = (sql: SqlStorage, adding: Adding): void => {
  if (
    (adding.group !== null && isErased(sql, adding.group)) ||
    isUnderErasedGroup(sql, adding.over)
  ) {
    throw new Error(erasedSource);
  }
  const held = groupOfSource(sql, adding.added.source);
  if (held !== undefined && held !== adding.group) {
    throw new Error(otherGroup);
  }
  const thread = isThread(sql, adding.added.source);
  if (thread !== undefined && thread !== (adding.added.thread === true)) {
    throw new Error(otherThread);
  }
};

/** A version, as an add finds it: its row, number, file and readers' key. */
const versionFields = {
  row: sourceVersions.row,
  version: sourceVersions.version,
  file: sourceVersions.file,
  evidenceWeek: sourceVersions.evidenceWeek,
  title: sourceVersions.title,
  readers: readerSets.key,
};

/** The indexed time is the item's own, independent of when it was synced. */
const factsOf = (about: NewSource["about"]) => {
  if (about === undefined) {
    return { about: null, aboutAt: null, aboutKind: null };
  }
  const aboutKind =
    "pending" in about ? syncFactKinds.event : syncFactKinds.mail;
  return {
    about: JSON.stringify(about),
    aboutAt: new Date(about.at),
    aboutKind,
  };
};

/** A change of readers (`after`) can inherit queued work without a new opt-in. */
const requestsUploadExtraction = (added?: Adding["added"]) =>
  added?.extract?.priority === "upload" && added.after === undefined;

/** Every opted-in change of a version keeps the same first consent time. */
const uploadConsentAt = (db: DrizzleSqliteDODatabase, versionRow: number) =>
  db
    .select({ at: sourceChanges.uploadConsentAt })
    .from(sourceChanges)
    .where(
      and(
        eq(sourceChanges.versionRow, versionRow),
        isNotNull(sourceChanges.uploadConsentAt)
      )
    )
    .limit(1)
    .get()?.at;

/** Bind the key to its choice in the same transaction that queues extraction. */
const recordChange = (
  db: DrizzleSqliteDODatabase,
  added: Adding["added"],
  versionRow: number,
  addedAt?: Date
): void => {
  db.insert(sourceChanges)
    .values({
      source: added.source,
      change: added.change,
      versionRow,
      readAt: added.readAt === undefined ? null : new Date(added.readAt),
      uploadConsentAt: requestsUploadExtraction(added)
        ? (addedAt ?? uploadConsentAt(db, versionRow) ?? new Date())
        : null,
    })
    .run();
};

/**
 * The source's current version when its text was last read later than
 * `added`'s (each says when it was read: the latest `read_at` among the
 * current version's changes), marked `newer`: then `added` is
 * written nowhere. A later read of the current text is a change of the
 * current version (`madeBefore`), so it counts too.
 */
const newerThan = (
  db: DrizzleSqliteDODatabase,
  added: NewSource
): AddedVersion | undefined => {
  if (added.readAt === undefined) {
    return undefined;
  }
  const current = db
    .select({
      version: sourceVersions.version,
      readAt: max(sourceChanges.readAt),
    })
    .from(currentVersions)
    .innerJoin(
      sourceVersions,
      eq(sourceVersions.row, currentVersions.versionRow)
    )
    .innerJoin(
      sourceChanges,
      eq(sourceChanges.versionRow, currentVersions.versionRow)
    )
    .where(eq(currentVersions.source, added.source))
    .groupBy(sourceVersions.version)
    .get();
  const lastRead = current?.readAt ?? undefined;
  return current !== undefined &&
    lastRead !== undefined &&
    lastRead.getTime() > added.readAt
    ? { source: added.source, version: current.version, newer: true }
    : undefined;
};

/**
 * The version `adding` already made or matches, by the order above,
 * keeping a new change's key for the current version it matches; or
 * `undefined` when it is a new version. Throws when its change was added
 * before with other text, readers or upload consent.
 *
 * A same-text read with different facts can answer `newer` when a later
 * read is already current. Then neither the facts nor the key are written.
 *
 * An add over an expected version (`after`) never matches the current
 * one: it always makes a new version, so landing moves the version, and a
 * writer that read the version before it is refused as stale. Matching
 * would let a decision "land" without moving it, and an older writer's
 * `after` still pass over it.
 */
const madeBefore = (
  db: DrizzleSqliteDODatabase,
  storage: DurableObjectStorage,
  { vocabulary, added, hash, readers, readerChange }: Adding
): AddedVersion | undefined => {
  // Handovers for a source run serially and read its current backing.
  // Refresh only that metadata, even on a retry of the same text.
  const refreshEvidence = (held: {
    row: number;
    evidenceWeek: string | null;
  }) => {
    if (
      readerChange === undefined &&
      added.evidenceWeek !== undefined &&
      added.evidenceWeek !== held.evidenceWeek
    ) {
      db.update(sourceVersions)
        .set({ evidenceWeek: added.evidenceWeek })
        .where(eq(sourceVersions.row, held.row))
        .run();
    }
  };
  const byChange = db
    .select({
      ...versionFields,
      uploadConsentAt: sourceChanges.uploadConsentAt,
    })
    .from(sourceChanges)
    .innerJoin(sourceVersions, eq(sourceVersions.row, sourceChanges.versionRow))
    .innerJoin(readerSets, eq(readerSets.id, sourceVersions.readerSet))
    .where(
      and(
        eq(sourceChanges.source, added.source),
        eq(sourceChanges.change, added.change)
      )
    )
    .get();
  if (byChange !== undefined) {
    if (
      byChange.file !== hash ||
      byChange.readers !== readers ||
      (byChange.uploadConsentAt !== null) !== requestsUploadExtraction(added)
    ) {
      throw new Error(changeTaken);
    }
    // Sent over a version at or past the one it made: no repeat of that
    // add, which was over an earlier one. Refused as stale, never answered
    // as if it had written.
    if (
      added.after !== undefined &&
      added.after !== null &&
      byChange.version <= added.after
    ) {
      throw new Error(staleVersion);
    }
    refreshEvidence(byChange);
    return { source: added.source, version: byChange.version };
  }
  const current = db
    .select({
      ...versionFields,
      about: currentVersions.about,
      aboutKind: currentVersions.aboutKind,
    })
    .from(currentVersions)
    .innerJoin(
      sourceVersions,
      eq(sourceVersions.row, currentVersions.versionRow)
    )
    .innerJoin(readerSets, eq(readerSets.id, sourceVersions.readerSet))
    .where(eq(currentVersions.source, added.source))
    .get();
  // Expected to be over another version than the current one: refused,
  // nothing written, before anything else is compared.
  if (added.after !== undefined && (current?.version ?? null) !== added.after) {
    throw new Error(staleVersion);
  }
  if (
    current === undefined ||
    added.after !== undefined ||
    current.file !== hash ||
    current.readers !== readers
  ) {
    return undefined;
  }
  const facts = factsOf(added.about);
  if (current.aboutKind !== facts.aboutKind || current.about !== facts.about) {
    const newer = newerThan(db, added);
    if (newer !== undefined) {
      return newer;
    }
    db.update(currentVersions)
      .set(facts)
      .where(
        and(
          eq(currentVersions.source, added.source),
          eq(currentVersions.versionRow, current.row)
        )
      )
      .run();
  }
  refreshEvidence(current);
  recordChange(db, added, current.row);
  // A new change asking for memories of a version an earlier add kept
  // without: drawn now, unless drawn already or under way.
  if (added.extract !== undefined) {
    enqueueExtractionIfDue(
      storage,
      added.source,
      current.version,
      added.extract,
      vocabulary
    );
  }
  return { source: added.source, version: current.version };
};

// True only for a completed copy. Decide after judging, inside the version
// write. The prior drawing may have finished while the producer or
// changeReaders was reading the file.
const drawVersion = (
  storage: DurableObjectStorage,
  {
    vocabulary,
    added,
    hash,
    readers,
    chunks: pieces,
    readerChange,
    revocable,
  }: Adding,
  version: number,
  replaced: { version: number; file: string } | undefined
): boolean => {
  const { source, extract } = added;
  if (
    extract === undefined ||
    !pieces.length ||
    readers === "[]" ||
    readerChange === "narrowOnly"
  ) {
    return false;
  }
  const thread = isThread(storage.sql, source) === true;
  if (readerChange !== undefined) {
    // A reader change isn't another message. Replaying a completed
    // thread message would leave both copies current.
    if (thread && !queuedExtractOf(storage, source)) {
      return false;
    }
    if (
      readerChange === "narrow" &&
      isExtracted(storage, source, version - 1)
    ) {
      return false;
    }
  }
  // Revocable producers require the queue's live upstream access check.
  if (
    !revocable &&
    !thread &&
    (readerChange === "widen" || readerChange === undefined) &&
    replaced?.version === version - 1 &&
    replaced.file === hash &&
    copyDrawing(
      storage.sql,
      { source, version, readers },
      drawingHash(extract, vocabulary),
      singleDocumentPrompts(extract, vocabulary)
    )
  ) {
    return true;
  }
  enqueueExtraction(storage, source, version, extract, vocabulary);
  return false;
};

/**
 * Writes the next version of `adding.added.source`, whole: the version,
 * its chunks and their words when it is indexed, with an item on the
 * queue to embed them (embedding.ts), its count on the file,
 * its change, and the source's current pointer, which makes it visible and
 * removes the vector codes of the version it replaces (vectors.ts). Run it
 * in one transaction. Answers `undefined` when the file's row is gone (swept
 * since it was noted), noting it again for the sweep to find what the add
 * wrote; and, writing nothing, when a delete of the file may still land
 * (a sweep gave up waiting for R2 while this add's write was under way).
 */
const record = (
  db: DrizzleSqliteDODatabase,
  storage: DurableObjectStorage,
  adding: Adding
): { added: AddedVersion; copied: boolean } | undefined => {
  // Erased while this add wrote its file: closed for good, writing nothing
  // (its file is left to the sweep). A restore is under way
  // (restoring.ts): nothing is added meanwhile.
  if (isRestoring(storage.sql)) {
    throw new Error(restoringNow);
  }
  if (isErased(storage.sql, adding.subject)) {
    throw new Error(erasedSource);
  }
  // Removed while this add wrote its file: closed, its history kept.
  refuseRemoved(storage.sql, adding.added.source);
  refuseByGroup(storage.sql, adding);
  // The same change, or the same text and readers, added meanwhile.
  const before = madeBefore(db, storage, adding);
  if (before !== undefined) {
    return { added: before, copied: false };
  }
  const { added, hash } = adding;
  // Read before the current version was: a late add of an older read
  // never replaces a newer one. Checked here, in the transaction that
  // would make it current, so no other add slips in between.
  const newer = newerThan(db, added);
  if (newer !== undefined) {
    return { added: newer, copied: false };
  }
  if (isInDoubt(db, hash)) {
    return undefined;
  }
  if (!holdFile(db, hash)) {
    noteWrite(db, hash);
    return undefined;
  }
  const last = db
    .select({ version: max(sourceVersions.version) })
    .from(sourceVersions)
    .where(eq(sourceVersions.source, added.source))
    .get();
  // A number names one version for good, so nothing that holds an old
  // one (a late vector put, a citation) ever meets new text under it: only
  // an erasure deletes a version, and it closes the source's key.
  const version = (last?.version ?? 0) + 1;
  const readerSet = readerSetOf(db, added.access);
  const addedAt = new Date();
  // The supporting week can change without moving the version while a
  // reader change fetches the text. Inherit it here, in the same write.
  const replaced = db
    .select({
      versionRow: currentVersions.versionRow,
      judgedRow: currentVersions.judgedRow,
      file: sourceVersions.file,
      evidenceWeek: sourceVersions.evidenceWeek,
      version: sourceVersions.version,
    })
    .from(currentVersions)
    .innerJoin(
      sourceVersions,
      eq(sourceVersions.row, currentVersions.versionRow)
    )
    .where(eq(currentVersions.source, added.source))
    .get();
  const { row } = db
    .insert(sourceVersions)
    .values({
      source: added.source,
      version,
      file: hash,
      evidenceWeek:
        adding.readerChange === undefined
          ? (added.evidenceWeek ?? null)
          : (replaced?.evidenceWeek ?? null),
      title: added.title ?? null,
      readerSet,
      addedAt,
    })
    .returning({ row: sourceVersions.row })
    .get();
  writeChunks(storage.sql, row, readerSet, adding.chunks);
  if (adding.chunks.length > 0) {
    // Embedded through the queue, put on it with the chunks: no crash
    // leaves chunks that are never embedded.
    enqueueEmbedding(storage, added.source, version);
  }
  recordChange(db, added, row, addedAt);
  keepSubject(
    storage.sql,
    added.source,
    adding.subject,
    adding.group,
    added.thread === true
  );
  if (adding.group !== null) {
    keepGroup(storage.sql, adding.group);
  }
  // The version before stops being found by meaning as it stops being
  // current: its chunks' vector codes go with the pointer.
  if (replaced !== undefined) {
    // Current readers govern older versions too. Replacing evidence
    // can also change the placement of a pinned memory.
    invalidateAccess(storage.sql);
    removeVectorsOf(storage.sql, replaced.versionRow);
  }
  // Its memories judged against it as it becomes current, the text in
  // hand, and marked judged with the pointer (quotes.ts).
  const pointer = {
    versionRow: row,
    savedVersion: null,
    judgedRow: row,
    ...factsOf(added.about),
  };
  db.insert(currentVersions)
    .values({ source: added.source, ...pointer })
    .onConflictDoUpdate({
      target: currentVersions.source,
      set: pointer,
    })
    .run();
  if (indexSkill(storage.sql, row, added.source, added.text)) {
    enqueueEmbedding(storage, added.source, version);
  }
  judgeVersion(storage.sql, {
    source: added.source,
    version,
    text: added.text,
    chunks: adding.chunks,
    replaced:
      replaced === undefined
        ? undefined
        : {
            version: replaced.version,
            judged: replaced.judgedRow === replaced.versionRow,
          },
  });
  const copied = drawVersion(storage, adding, version, replaced);
  if (replaced !== undefined) {
    forgetUnembeddable(storage.sql, replaced.versionRow);
  }
  return { added: { source: added.source, version }, copied };
};
/**
 * The version's time, or the first consent time for an opted-in upload.
 * Both survive extraction and retries, and go with the version on erasure.
 */
export const receiptAt = (
  db: DrizzleSqliteDODatabase,
  { source, version }: SourceVersionRef,
  added?: NewSource
): Date => {
  const found = db
    .select({ row: sourceVersions.row, addedAt: sourceVersions.addedAt })
    .from(sourceVersions)
    .where(
      and(
        eq(sourceVersions.source, source),
        eq(sourceVersions.version, version)
      )
    )
    .get();
  const at =
    found !== undefined && requestsUploadExtraction(added)
      ? uploadConsentAt(db, found.row)
      : found?.addedAt;
  if (at === undefined || at === null) {
    throw new Error("The Brain no longer holds that receipt");
  }
  return at;
};

/** What an add that must be made again says: the same words as a lost file's. */
const addAgain = "The Brain lost the file while adding it: add it again";

/**
 * Adds `added` as a version of its source, or answers with the version it
 * already is (above): the file first, then the version whole. So an add
 * can be repeated after a lost reply, or after a crash between the file
 * and the version, which it then finishes. Its text is cut into chunks
 * and indexed for recall when `indexed`; otherwise it is only kept whole.
 * With `after`, only over that current version (`staleVersion` otherwise),
 * asked again in the transaction that writes.
 */
export const addVersion = async (
  {
    storage,
    db,
    bucket,
    groups,
    revocable,
    vocabulary,
    extractionCounts,
  }: SourcesStore,
  added: Adding["added"],
  {
    indexed,
    readerChange,
    proposal,
  }: {
    indexed: boolean;
    readerChange?: Adding["readerChange"];
    proposal?: { checkAccess: () => Promise<void>; settle: () => void };
  }
): Promise<AddedVersion> => {
  const body = encoder.encode(added.text);
  const adding: Adding = {
    vocabulary,
    added,
    readerChange,
    revocable: revocable.some(({ prefix }) => added.source.startsWith(prefix)),
    subject: await subjectOf(added.source),
    group: added.group === undefined ? null : await subjectOf(added.group),
    // The shared store holds no group: nothing under one to look up.
    over: groups ? await subjectsOver(added.source) : [],
    hash: await hashOf(body),
    readers: readerSetKeyOf(added.access),
    chunks: indexed ? await prepareChunks(added.text, added.title) : [],
  };
  if (isErased(storage.sql, adding.subject)) {
    throw new Error(erasedSource);
  }
  // Before its change is looked up: a retry of an add made before the
  // removal is refused too.
  refuseRemoved(storage.sql, added.source);
  refuseByGroup(storage.sql, adding);
  if (isRestoring(storage.sql)) {
    throw new Error(restoringNow);
  }
  // A matching version can take a new change and its facts here too.
  // For a proposal, after makes this a read-only check for a taken
  // name or a retry. Even a retry must pass the live check and settle below.
  const before = storage.transactionSync(() => madeBefore(db, storage, adding));
  if (before !== undefined && proposal === undefined) {
    return before;
  }
  // A delete of this file may still land (a sweep gave up waiting for R2):
  // writing it now could lose it under a version. Added again later.
  if (isInDoubt(db, adding.hash)) {
    throw new Error(addAgain);
  }
  if (!isHeld(db, adding.hash)) {
    noteWrite(db, adding.hash);
    // R2 checks the bytes against the hash as it takes them.
    await bucket.put(fileKeyOf(adding.hash), body, {
      sha256: adding.hash,
      httpMetadata: { contentType: "text/plain; charset=utf-8" },
    });
  }
  // Access can change while the file is in flight. Check it last, even
  // for a file already held, then commit the version and settlement together.
  if (proposal !== undefined) {
    await proposal.checkAccess();
  }
  const recorded = storage.transactionSync(() => {
    // A refinement replaces its own basis. Check and settle before moving
    // the pointer, rolling both back together if the write cannot commit.
    proposal?.settle();
    const version = record(db, storage, adding);
    if (version === undefined && proposal !== undefined) {
      throw new Error(addAgain);
    }
    return version;
  });
  if (recorded === undefined) {
    throw new Error(addAgain);
  }
  if (recorded.copied) {
    extractionCounts.copied += 1;
  }
  return recorded.added;
};

/**
 * The text of a version's file, under its hash `file`: null when the file
 * is gone. Only a restore of the store brings back a version whose file
 * the sweep deleted (erasure.ts replays the ledger then): it reads as
 * missing, never failing a read of others.
 */
const textOf = async (
  bucket: BrainBucket,
  file: string
): Promise<string | null> => {
  const object = await bucket.get(fileKeyOf(file));
  if (object === null) {
    // One fixed event and no ids, so a file deleted by mistake is noticed
    // and nothing of what it held is told.
    log.warn("brain.version_file_missing", {});
    return null;
  }
  return await object.text();
};

/**
 * `?1` the source, `?2` the reader's person, `?3` their groups (JSON), `?4`
 * the version: its file and when it was added, if no erasure hid it and
 * the reader is among that version's readers and the source's current
 * version's. So
 * narrowing a source's readers hides its history from those taken off,
 * and a person or group added as a reader in a later version never sees
 * the versions before. Both are matched against the groups the host
 * counts the reader in now (the Brain keeps no membership): someone who
 * joins a group reads what that group could read from before they
 * joined.
 */
const versionSql = `
WITH ${readableSql}
SELECT file, evidence_week, added_at FROM source_versions
WHERE source = ?1 AND version = ?4
  AND row NOT IN (SELECT version_row FROM erasing_versions)
  AND reader_set IN (SELECT reader_set FROM readable)
  AND EXISTS (
    SELECT 1 FROM current_versions
    JOIN source_versions AS current ON current.row = current_versions.version_row
    WHERE current_versions.source = ?1
      AND current.reader_set IN (SELECT reader_set FROM readable)
  )`;

// A sync's facts follow the current pointer. A past citation must never
// receive a newer version's facts, even if the reader may read both.
const syncedVersionSql = `
WITH ${readableSql}
SELECT file, evidence_week, added_at, about FROM source_versions
JOIN current_versions ON current_versions.version_row = source_versions.row
WHERE current_versions.source = ?1 AND version = ?4
  AND about_kind IN (?5, ?6) AND about IS NOT NULL
  AND source_versions.row NOT IN (SELECT version_row FROM erasing_versions)
  AND reader_set IN (SELECT reader_set FROM readable)`;

/** `?1` the source, `?4` the change: the version it made, by `versionSql`'s rule. */
const changeVersionSql = `
WITH ${readableSql}
SELECT version.version AS version FROM source_changes AS change
JOIN source_versions AS version ON version.row = change.version_row
WHERE change.source = ?1 AND change.change = ?4
  AND version.row NOT IN (SELECT version_row FROM erasing_versions)
  AND version.reader_set IN (SELECT reader_set FROM readable)
  AND EXISTS (
    SELECT 1 FROM current_versions
    JOIN source_versions AS current ON current.row = current_versions.version_row
    WHERE current_versions.source = ?1
      AND current.reader_set IN (SELECT reader_set FROM readable)
  )`;

/**
 * The version the change `change` of `source` made: `null` when it made
 * none or `reader` may not read it (as `readVersion`), alike.
 */
export const changeVersion = (
  { storage }: Pick<SourcesStore, "storage">,
  { source, change, reader }: ChangeRequest
): number | null =>
  storage.sql
    .exec<{ version: number }>(
      changeVersionSql,
      source,
      reader.person,
      JSON.stringify(reader.groups),
      change
    )
    .toArray()
    .at(0)?.version ?? null;

/**
 * A version of a source, current or history, whole from its file:
 * `null` when there is none or `reader` may not read it (above), alike.
 */
export const readVersion = async (
  { storage, bucket }: SourcesStore,
  { source, version, reader, withAbout }: VersionRequest
): Promise<SourceVersion | null> => {
  const stillReadable = () =>
    storage.sql
      .exec<{
        file: string;
        evidence_week: string | null;
        added_at: number;
        about?: string;
      }>(
        withAbout ? syncedVersionSql : versionSql,
        source,
        reader.person,
        JSON.stringify(reader.groups),
        version,
        ...(withAbout ? [syncFactKinds.mail, syncFactKinds.event] : [])
      )
      .toArray()
      .at(0);
  const found = stillReadable();
  if (found === undefined) {
    return null;
  }
  const text = await textOf(bucket, found.file);
  // Asked again once the file is read: an erasure or a narrowing of the
  // source may have landed while it was.
  const checked = stillReadable();
  if (text === null || checked === undefined) {
    return null;
  }
  // A read with unchanged text may have refreshed the facts meanwhile.
  return {
    source,
    version,
    text,
    addedAt: new Date(checked.added_at),
    ...(checked.evidence_week === null
      ? {}
      : { evidenceWeek: checked.evidence_week }),
    ...(checked.about === undefined
      ? {}
      : { about: syncAboutSchema.parse(JSON.parse(checked.about)) }),
  };
};

/**
 * `?1` the versions (JSON, each `[source, version]`), `?2` the reader's
 * person, `?3` their groups (JSON): of those, each the reader may read
 * now, by `versionSql`'s rule, in the order given.
 */
const readableVersionsSql = `
WITH ${readableSql}
SELECT version.source AS source, version.version AS version
FROM json_each(?1) AS asked
JOIN source_versions AS version
  ON version.source = asked.value ->> 0 AND version.version = asked.value ->> 1
WHERE version.row NOT IN (SELECT version_row FROM erasing_versions)
  AND version.reader_set IN (SELECT reader_set FROM readable)
  AND EXISTS (
    SELECT 1 FROM current_versions
    JOIN source_versions AS current ON current.row = current_versions.version_row
    WHERE current_versions.source = version.source
      AND current.reader_set IN (SELECT reader_set FROM readable)
  )
ORDER BY asked.key`;

/**
 * Of `versions`, those `reader` may read now, as `readVersion` decides
 * it, in the order given and each once: one statement, no file read.
 */
export const readableVersions = (
  { storage }: SourcesStore,
  { versions, reader }: ReadableRequest
): SourceVersionRef[] => {
  const asked = [
    ...new Map(
      versions.map(({ source, version }) => [
        JSON.stringify([source, version]),
        [source, version] as const,
      ])
    ).values(),
  ];
  return storage.sql
    .exec<{ source: string; version: number }>(
      readableVersionsSql,
      JSON.stringify(asked),
      reader.person,
      JSON.stringify(reader.groups)
    )
    .toArray()
    .map(({ source, version }) => ({ source, version }));
};

/**
 * `?1` the sources (JSON), `?2` the reader's person, `?3` their groups
 * (JSON): each source's current version the reader may read, its number,
 * file and when it was added, in the order the sources are given.
 */
const currentSql = `
WITH ${readableSql}
SELECT asked.value AS source, source_versions.version AS version,
  source_versions.file AS file, source_versions.added_at AS added_at, source_versions.evidence_week
FROM json_each(?1) AS asked
JOIN current_versions ON current_versions.source = asked.value
JOIN source_versions ON source_versions.row = current_versions.version_row
WHERE source_versions.reader_set IN (SELECT reader_set FROM readable)
ORDER BY asked.key`;

const currentRows = (
  { storage }: Pick<SourcesStore, "storage">,
  { sources, reader }: CurrentRequest
) =>
  storage.sql
    .exec<{
      source: string;
      version: number;
      file: string;
      evidence_week: string | null;
      added_at: number;
    }>(
      currentSql,
      JSON.stringify(sources),
      reader.person,
      JSON.stringify(reader.groups)
    )
    .toArray();

/** Only the references leave the store, never a file key. */
export const currentVersionRefs = (
  store: SourcesStore,
  request: CurrentRequest
): SourceVersionRef[] =>
  currentRows(store, request).map(({ source, version }) => ({
    source,
    version,
  }));

/**
 * The current version of each of `sources`, whole from its file, in the
 * order given: leaving out each that doesn't exist, each `reader` may
 * not read and each whose file is gone, alike.
 */
export const readCurrent = async (
  store: Pick<SourcesStore, "storage" | "bucket">,
  request: CurrentRequest
): Promise<SourceVersion[]> => {
  const files = await Promise.all(
    currentRows(store, request).map(
      async ({ source, version, file }) =>
        [source, { version, text: await textOf(store.bucket, file) }] as const
    )
  );
  const read = new Map(files);
  // Recheck access after reading files and use the latest evidence week,
  // which can change independently of the cited version.
  return currentRows(store, request).flatMap(
    ({ source, version, added_at: addedAt, evidence_week: evidenceWeek }) => {
      const held = read.get(source);
      if (held?.version !== version || held.text === null) {
        return [];
      }
      return [
        {
          source,
          version,
          text: held.text,
          addedAt: new Date(addedAt),
          ...(evidenceWeek === null ? {} : { evidenceWeek }),
        },
      ];
    }
  );
};

/** What a change of readers answers when the text it would keep is gone. */
const textLost =
  "The Brain lost the text of the version whose readers it would change";

/**
 * The version of `source` the change `change` made, if any, else its
 * current one: its number, file and readers' key.
 */
const versionToKeep = (
  db: DrizzleSqliteDODatabase,
  source: string,
  change: string
):
  | {
      made: boolean;
      evidenceWeek: string | null;
      title: string | null;
      row: number;
      version: number;
      file: string;
      readers: string;
    }
  | undefined => {
  const made = db
    .select(versionFields)
    .from(sourceChanges)
    .innerJoin(sourceVersions, eq(sourceVersions.row, sourceChanges.versionRow))
    .innerJoin(readerSets, eq(readerSets.id, sourceVersions.readerSet))
    .where(
      and(eq(sourceChanges.source, source), eq(sourceChanges.change, change))
    )
    .get();
  if (made !== undefined) {
    return { made: true, ...made };
  }
  const current = db
    .select(versionFields)
    .from(currentVersions)
    .innerJoin(
      sourceVersions,
      eq(sourceVersions.row, currentVersions.versionRow)
    )
    .innerJoin(readerSets, eq(readerSets.id, sourceVersions.readerSet))
    .where(eq(currentVersions.source, source))
    .get();
  return current === undefined ? undefined : { made: false, ...current };
};

/**
 * How memories of a change of `source`'s readers are drawn, when they
 * need drawing: as the caller says, or as the queue was drawing the
 * source; never for one that may only take readers away (`narrowOnly`).
 */
const drawingOf = (
  store: SourcesStore,
  source: ReadersChange["source"],
  { extract, narrowOnly }: Pick<ReadersChange, "extract" | "narrowOnly">
): ReadersChange["extract"] =>
  narrowOnly === true
    ? undefined
    : (extract ?? queuedExtractOf(store.storage, source));

/**
 * Gives `source` other readers (contract.ts `changeReaders`): a new
 * version with the text and title of the version its change made, if it made one
 * (a repeat, which `addVersion` answers with that version), else of the
 * current one, over that version (`after`), so an add that lands while
 * the text is read is never undone: the change is then made again over
 * it. Readers the current version already has answer with it and
 * record the change on it, with when it was read, and no new version:
 * decided without an await, so it holds as answered.
 */
export const changeReaders = async (
  store: SourcesStore,
  { source, change, access, readAt, extract, narrowOnly }: ReadersChange
): Promise<AddedVersion | null> => {
  for (;;) {
    const kept = versionToKeep(store.db, source, change);
    if (kept === undefined) {
      return null;
    }
    // Only those it has already, of the version the write goes over
    // (`after`, checked as it writes): one added since is read again.
    const given =
      narrowOnly === true ? narrowedAccess(kept.readers, access) : access;
    if (!kept.made && kept.readers === readerSetKeyOf(given)) {
      // The current version is this change too, and keeps when it was
      // read, so a later change read before it is refused as older
      // (`newerThan`), as when an add matches the current version
      // (`madeBefore`). Without an await since it was read: still current.
      store.db
        .insert(sourceChanges)
        .values({
          source,
          change,
          versionRow: kept.row,
          ...(readAt === undefined ? {} : { readAt: new Date(readAt) }),
        })
        .run();
      return { source, version: kept.version };
    }
    // Drawn again only when it needs it (contract.ts `changeReaders`): as
    // the caller says, or as the queue was drawing the source.
    const drawing = drawingOf(store, source, { extract, narrowOnly });
    const changeKind = addsReaders(kept.readers, given) ? "widen" : "narrow";
    // oxlint-disable-next-line no-await-in-loop -- again only after another add
    const text = await textOf(store.bucket, kept.file);
    if (text === null) {
      throw new Error(textLost);
    }
    try {
      // oxlint-disable-next-line no-await-in-loop -- again only after another add
      return await addVersion(
        store,
        {
          source,
          change,
          text,
          ...(kept.title === null ? {} : { title: kept.title }),
          evidenceWeek: kept.evidenceWeek,
          access: given,
          ...(isThread(store.storage.sql, source) === true
            ? { thread: true }
            : {}),
          ...(readAt === undefined ? {} : { readAt }),
          ...(kept.made ? {} : { after: kept.version }),
          ...(drawing === undefined || kept.made ? {} : { extract: drawing }),
        },
        {
          indexed: true,
          readerChange: narrowOnly === true ? "narrowOnly" : changeKind,
        }
      );
    } catch (error) {
      if (
        kept.made ||
        !(error instanceof Error) ||
        error.message !== staleVersion
      ) {
        throw error;
      }
    }
  }
};
