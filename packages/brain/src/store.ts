import { errorName, log } from "@grasp-os/shared/log";
import { DurableObject } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { migrate } from "drizzle-orm/durable-sqlite/migrator";
import { z } from "zod";

import { accessEpochOf } from "./access-epoch.ts";
import { bucketUnder, countingWrites, keptUntilSettled } from "./bucket.ts";
import type { BrainBucket } from "./bucket.ts";
import { readCard } from "./cards.ts";
import {
  bookmarkRequestSchema,
  cardRequestSchema,
  emptyVocabulary,
  changeRequestSchema,
  confirmRequestSchema,
  contestedRequestSchema,
  counterpartsRequestSchema,
  currentRequestSchema,
  currentRefsRequestSchema,
  contextTokensSchema,
  deploymentSchema,
  embedModelSchema,
  entitiesRequestSchema,
  entityNamesRequestSchema,
  entityRequestSchema,
  erasureLookupSchema,
  exportFileRequestSchema,
  exportIdSchema,
  exportRequestSchema,
  isInGroup,
  handOverRequestSchema,
  isWholeKey,
  memoriesRequestSchema,
  newEventsSchema,
  observedRoutinesRequestSchema,
  newInstructionsSchema,
  newMemoriesSchema,
  newSourceSchema,
  readersChangeSchema,
  onlyInOwnStore,
  ownEntityRequestSchema,
  profileRequestSchema,
  ownExportFileRequestSchema,
  ownExportRequestSchema,
  ownExportStartSchema,
  personErasureSchema,
  principalSchema,
  proposalRequestSchema,
  proposalSettleSchema,
  proposalsRequestSchema,
  retiredTeamsPerPage,
  sharedPersonErasureSchema,
  writerErasureSchema,
  readableMemoriesRequestSchema,
  erasedRequestSchema,
  readableRequestSchema,
  readerSchema,
  findRequestSchema,
  recallOutcomeSchema,
  restoringNow,
  retireRequestSchema,
  retireWrittenRequestSchema,
  sourceErasureSchema,
  sourceRemovalSchema,
  sourceIdSchema,
  skillListRequestSchema,
  skillSelectionRequestSchema,
  sourceListRequestSchema,
  repeatedSourcesSchema,
  aboutListRequestSchema,
  staleProposal,
  staleVersion,
  storeErased as erasedWhole,
  storeKindOf,
  storeUnsupported,
  vectorModelNameOf,
  vectorCentreSchema,
  writtenRequestSchema,
  versionChangeRequestSchema,
  versionListRequestSchema,
  versionRequestSchema,
} from "./contract.ts";
import type {
  Vocabulary,
  BookmarkRequest,
  SourceBookmark,
  NewEvents,
  RepeatedSourcesRequest,
  ObservedRoutinesRequest,
  ObservedRoutine,
  RetireWrittenRequest,
  VersionChange,
  VersionChangeRequest,
  WrittenPage,
  WrittenRequest,
  AddedInstructions,
  AddedVersion,
  Card,
  CardRequest,
  AddedMemories,
  ConfirmRequest,
  ContestedPage,
  ContestedRequest,
  Counterparts,
  CounterpartsRequest,
  EntitiesRequest,
  Entity,
  EntityNamesPage,
  EntityNamesRequest,
  EntityPage,
  EntityId,
  EntityRequest,
  OwnEntityRequest,
  Profile,
  ProfileRequest,
  MemoriesRead,
  MemoriesRequest,
  MemoryChangeOutcome,
  NewMemories,
  ReadableMemoriesRequest,
  CheckedPin,
  ReadableMemory,
  Erased,
  ErasedMemory,
  ErasedRequest,
  RetireRequest,
  RetiredMemory,
  AskModel,
  ChangeRequest,
  CurrentRequest,
  ReadableRequest,
  Embedders,
  ExportFileRequest,
  ExportRequest,
  ExportStatus,
  OwnExportFileRequest,
  OwnExportRequest,
  OwnExportStart,
  KeyState,
  Finding,
  FindRequest,
  ErasureLookup,
  ErasureStatus,
  HandOverRequest,
  HandOvers,
  WorkRequest,
  NewInstructions,
  Reader,
  Access,
  StoreKind,
  NewSource,
  ReadersChange,
  PersonErasure,
  SharedPersonErasure,
  WriterErasure,
  WriterErased,
  RecallOutcome,
  RecallRequest,
  RestoreStatus,
  SourceErased,
  SourceErasure,
  SourceRemoval,
  SourceId,
  SourceList,
  SkillList,
  SkillListRequest,
  SkillSelection,
  SkillSelectionRequest,
  SourceListRequest,
  AboutList,
  AboutListRequest,
  SourceVersion,
  SourceVersionRef,
  StaffActionOutcome,
  VersionList,
  VersionListRequest,
  VersionRequest,
  WorkOverview,
  ProposalRequest,
  ProposalSettle,
  ProposalSources,
  ProposalsRequest,
  SkillProposal,
} from "./contract.ts";
import migrations from "./db/migrations/migrations.js";
import { embeddedFor, embeddingOverview, reembed } from "./embedding.ts";
import {
  findEntities,
  readableMemories,
  readEntity,
  readEntityNames,
} from "./entities.ts";
import {
  erase,
  erasePersonShared,
  eraseWriter,
  erasureStatusOf,
  erasuresOverview,
  erasuresUnfinished,
  isErased,
  isUnderErasedGroup,
  isStoreErased,
  storeErasedKey,
  subjectOf,
  subjectsOver,
  writerSubjectOf,
  requireWriterEpoch,
  writerEpochOf,
  readLedgerStart,
  replayStep,
  sourcesWithoutCurrent,
} from "./erasure.ts";
import type { ErasureStore } from "./erasure.ts";
import { addEvents, expireEvents, retireEventTeams } from "./events.ts";
import {
  exportFile,
  exportStatus,
  latestExportStatus,
  startExport,
} from "./exports.ts";
import { hashOf } from "./files.ts";
import { enqueueHandOvers } from "./handover.ts";
import { forIdentityRead } from "./identity.ts";
import { listAbout, listSources, listVersions } from "./listing.ts";
import {
  confirmMemory,
  listContested,
  readMoment,
  readMemories,
  retireMemory,
  writerErasedAfterSql,
} from "./memories.ts";
import { passesOpenCheck } from "./open-check.ts";
import { ownEntityId, readProfile } from "./own-entity.ts";
import {
  closedOf,
  entityClosureOf,
  memoryClosureOf,
  isErasedPerson,
  personSubjectOf,
} from "./people.ts";
import {
  countOutcome,
  countWithoutMeaning,
  newRecallCounts,
  recallOverviewOf,
} from "./recall-counts.ts";
import { counterpartsOf } from "./recall-memories.ts";
import { addMemories } from "./remember.ts";
import { isRemoved, removeSources } from "./removal.ts";
import { RepeatedSources } from "./repeated-sources.ts";
import { checkRestore, restoreStatus, startRestore } from "./restore.ts";
import { isRestoring } from "./restoring.ts";
import { observedRoutines } from "./routines-observed.ts";
import {
  listSkillCards,
  selectSkillCards,
  prepareSkills,
} from "./skill-index.ts";
import {
  enqueueProposal,
  hasCurrentBasis,
  isOpenProposal,
  listProposals,
  queueProcedures,
  queueRefinement,
  requireOpenProposal,
  settleProposal,
} from "./skill-proposals.ts";
import { findLive, nothingFound, readPrefixes } from "./source-access.ts";
import type {
  LiveStore,
  PersonalAccess,
  SourceAccess,
} from "./source-access.ts";
import {
  addVersion,
  changeReaders,
  changeVersion,
  readCurrent,
  currentVersionRefs,
  readVersion,
  readableVersions,
  receiptAt,
} from "./sources.ts";
import type { SourcesStore } from "./sources.ts";
import { newTickState, nextWorkAt, tick } from "./tick.ts";
import { readVersionChange } from "./version-change.ts";
import { eraseWhole } from "./whole-erasure.ts";
import {
  markWordsCurrentIfEmpty,
  startWordsRebuild,
  wordsRebuilding,
} from "./word-index.ts";
import {
  newWorkState,
  releaseInterrupted,
  requeueWork,
  stopWorkOn,
  workOverview,
} from "./work.ts";
import { listWritten, retireWritten } from "./written-memories.ts";

/** What a person's own store's alarm works with (`BrainStore.alarmHost`). */
export interface AlarmHost {
  ask: AskModel;
  embedders: Embedders;
  /** The host's model's context window, in tokens; null when unknown. */
  contextTokens: number | null;
  /**
   * The host's pick of the sources a skill's draft is drawn from
   * (skill-proposals.ts); a host that gives none has no draft made.
   */
  proposalSources?: ProposalSources;
  /**
   * Told the store's overview once each tick ends, done or `failed`, while
   * the store has its schema and wasn't erased: for the host's health row
   * of the store, which the host keeps or drops by what the overview says
   * it holds (`holding`). Whatever it throws is dropped, and the tick's
   * work stands.
   */
  report: (overview: WorkOverview, failed: boolean) => Promise<void>;
}

/** What the store needs of its host's Worker: the Brain's bucket. */
export interface BrainStoreEnv {
  /** Where the original files of source versions are kept (files.ts). */
  readonly BRAIN_OBJECTS: R2Bucket;
}

const placementOf = ({ memory, about, object }: ErasedMemory) => ({
  memory,
  about,
  object,
});

/**
 * `input` as `schema` reads it, or an error that says why not: its paths
 * and the rules they broke, never the values. A ZodError itself reaches
 * the host over RPC as no more than its name.
 */
const checked = <T>(schema: z.ZodType<T>, input: unknown): T => {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new Error(`The Brain refused it: ${z.prettifyError(result.error)}`);
  }
  return result.data;
};

/**
 * What every call but the overview answers while the store can't read
 * its erasure ledger: it serves nothing it may have erased.
 */
const ledgerUnreadable =
  "The Brain can't read its erasure ledger yet, so it answers nothing: try again shortly";

/**
 * What every call but the overview answers while a long replay of the
 * erasure ledger is under way, after a restore: each call goes on with it.
 */
const ledgerCatchingUp =
  "The Brain is applying its erasure ledger after a restore, so it answers nothing yet: try again shortly";

/** How long after a failed read of the ledger a call reads it again. */
export const ledgerRetryMs = 30_000;

/**
 * The soonest a person's own store wakes itself again (`alarm`): a
 * minute, as the host's clock ticks the shared store.
 */
const alarmWaitMs = 60_000;

const needsProposalAccess = (key: string) =>
  key.startsWith("chat:") || key.startsWith("skill:");

/** A tick's time: a valid date. */
const tickAtSchema = z.date();

/** An item of the queue, by its id. */
const workIdSchema = z.int().positive();

/** What a person's own store answers a reader who is not that person. */
const notTheirs =
  "The Brain refused it: this store answers only the person whose it is";

/** What a person's own store answers a call only the shared store takes. */
const sharedOnly = "The Brain refused it: only the shared store takes this";

/** What the shared store answers a call only a person's own store takes. */
const ownOnly = "The Brain refused it: only a person's own store takes this";

/** What a person's own store answers an add anyone else may read. */
const notTheirsAlone =
  "The Brain refused it: this store keeps only what its person alone may read";

/**
 * What the shared store answers an add naming a group: groups are a
 * person's own store's alone, as no export or restore of the shared store
 * carries them.
 */
const groupsOwnOnly =
  "The Brain refused it: only a person's own store keeps groups";

/** What an add answers whose key isn't under the group it names. */
const notInGroup =
  "The Brain refused it: a source's key must start with its group's, then /";

/** What a person's own store answers a restore: restores go into the shared store. */
const restoresShared =
  "The Brain refused it: a restore goes only into the shared store";

/**
 * What an add answers under the wrong kind of key (contract.ts
 * `wholeKeyPrefixes`): what is kept whole is never indexed, and nothing
 * indexed is kept whole.
 */
const notInstructions =
  "The Brain refused it: an instruction file or a skill is added with addInstructions";
const onlyInstructions =
  "The Brain refused it: addInstructions takes only an instruction file's or a skill's key";

/** What a store whose name says no one's answers every call. */
const noOnes =
  "The Brain refused it: this store's name doesn't say whose it is";

/**
 * What a call that changed a person's own store answers when it could not
 * set when the store wakes for what it left: done, but to repeat.
 */
const alarmUnset =
  "The Brain did it but couldn't schedule what it left to finish: try again";

const encoder = new TextEncoder();

/**
 * Where in the host's bucket the store of `kind` keeps its objects
 * (bucket.ts): a shared store at the root, a person's own under the
 * SHA-256 of their id.
 */
const prefixOf = async (kind: StoreKind): Promise<string> =>
  kind.kind === "person"
    ? `people/${await hashOf(encoder.encode(kind.person))}/`
    : "";

/** Whether the store keeps a version of a source or a memory: anything at all. */
const holdsAnything = (sql: SqlStorage): boolean =>
  sql
    .exec(
      `SELECT 1 WHERE EXISTS (SELECT 1 FROM source_versions)
        OR EXISTS (SELECT 1 FROM memories)`
    )
    .toArray().length > 0;

/** Whether the store's schema was ever made: a person's own store makes it at its first write. */
const hasSchema = (sql: SqlStorage): boolean =>
  sql
    .exec(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'source_versions'"
    )
    .toArray().length > 0;

/**
 * The Brain's store: its sources and their versions, who may read them
 * and their words, in the object's own SQLite, with each version's
 * original file in the host's Brain bucket. Its public methods are the
 * contract (contract.ts `Brain`), and they are all there is: nothing else
 * can read its storage. Each checks what it is given, so nothing
 * malformed is stored or asked; who the reader is, is the host's to say.
 *
 * One class, two kinds of store, told apart by the object's name alone
 * (contract.ts `storeKindOf`):
 *
 * - The shared store (`brainOf`): what more than one person may read. It
 *   refuses what only one person may read (`#mayKeep`, `onlyInOwnStore`),
 *   whoever calls, so none of it is ever there.
 * - A person's own store (`personalBrainOf`, named by their id): what
 *   only they may read. It keeps nothing anyone else may read, answers no
 *   other reader, keeps its files under a prefix of its own (bucket.ts),
 *   makes its schema only at its first write, and is erased whole: then
 *   it deletes itself and refuses every call, also after a restore of
 *   its storage (erasure.ts `isStoreErased`). Which person's store a
 *   call reaches is the host's to say, from the person it verified: the
 *   store checks every call against its own name, so a reader, an owner
 *   or an erasure of anyone else is refused, never answered.
 *
 * A store whose id has no name refuses every call: it can't say whose it
 * is.
 */
export class BrainStore extends DurableObject<BrainStoreEnv> {
  protected readonly vocabulary: Vocabulary = emptyVocabulary;
  readonly #db = drizzle(this.ctx.storage);

  /**
   * Whose the store is, by its name (contract.ts `storeKindOf`): shared,
   * or one person's own, which keeps only what they alone may read,
   * answers only them, and is erased whole; or no one's, refusing every
   * call.
   */
  readonly #kind = storeKindOf(this.ctx.id.name);

  /** Where the store's part of the host's bucket is (bucket.ts), once known. */
  #prefix: string | undefined;

  /**
   * Whether the store's schema is made, as this instance's start found or
   * made it (`#start`): false until then, so nothing reads a table that
   * may not exist (a person's store that couldn't read whether it was
   * erased stops before it looks). A person's own store makes it at its
   * first write, so a person who never had anything kept costs no
   * storage: until then every read answers that nothing is there.
   */
  #schema = false;

  /** Whether this person's own store was erased whole: then it refuses every call. */
  #erased = false;

  /**
   * Every write this instance sent that hasn't been answered yet, whoever
   * sent it and whether or not it still waits: to its part of the bucket
   * (bucket.ts `countingWrites`), and its report to its host (`#report`).
   */
  readonly #inFlight = new Set<Promise<unknown>>();

  /** Whether this instance made its schema current (`#start`). */
  #opened = false;

  /**
   * Whether the store failed its check as it opened (open-check.ts): then
   * every call but the overview, staff's erasure lookup (`unavailable`)
   * and a person's erasure whole fails with `storeUnsupported`, its
   * ledger is never read, and it is checked again only by the next
   * instance.
   */
  #unsupported = false;

  /** What the tick's steps keep between ticks (tick.ts): gone with the instance. */
  readonly #tickState = newTickState();

  /**
   * Recall by each way and without meaning, since this instance started:
   * in memory, gone with it, as `#tickState` (recall-counts.ts).
   */
  readonly #recallCounts = newRecallCounts();
  readonly #extractionCounts: WorkOverview["extraction"] = {
    since: this.#recallCounts.since,
    full: 0,
    diffed: 0,
    copied: 0,
    skippedEmpty: 0,
    batched: 0,
  };

  /**
   * Where this instance is with its erasure ledger: read through, a replay
   * under way, or the last read failed. What the gate (`#ready`) and the
   * overview both read.
   */
  #ledger: WorkOverview["ledgerReplay"] = "replaying";

  /** When a call may read the ledger again, after a read that failed. */
  #ledgerRetryAfter = 0;

  /** This instance's state of its work queue: gone with it. */
  readonly #work = newWorkState(() => {
    // Only once what it wrote is on disk: an abort drops the writes not
    // yet confirmed, the settles of the handlers it is to end among them.
    // A flush that fails still ends in the restart. The restart also ends
    // whatever else the store is doing then: an add, a read or a vector
    // put under way fails and its caller retries; a write such a call made
    // after the flush is dropped whole, never half; nothing acknowledged
    // is lost.
    void (async () => {
      try {
        await this.ctx.storage.sync();
      } finally {
        this.ctx.abort("Handlers past their time held up the queue");
      }
    })();
  });

  constructor(ctx: DurableObjectState, env: BrainStoreEnv) {
    super(ctx, env);
    // The schema is current, what an earlier instance had under way put
    // back in the queue, and every erasure in the ledger applied (an older
    // copy of the store may have come back), before the object handles
    // anything. A ledger out of reach leaves the store answering nothing
    // but its overview, each call refused with why, until a later call
    // reads it (`#ready`).
    void ctx.blockConcurrencyWhile(async () => {
      if (this.#kind.kind === "unknown") {
        return;
      }
      this.#prefix = await prefixOf(this.#kind);
      await this.#start(false);
      // What an earlier instance left (a write cut off by a reset, what
      // this start's replay hid) wakes this one: nothing else would.
      await this.#armQuietly();
    });
  }

  /**
   * The store started, while it takes nothing else, and again by each call
   * until it is (`#ledgerStep`): a person's own store first reads whether
   * it was erased whole, and if so deletes whatever came back (a restore
   * of its storage) before anything else, and answers nothing from then
   * on. Then the schema made current, the store checked once
   * (open-check.ts: one that fails is left as it is, reads no ledger and
   * answers nothing), what an earlier instance had under way put back in
   * the queue, and the ledger read (`#readLedger`). A
   * person's own store whose schema was never made makes none unless
   * `create` (its first write, `#readyToWrite`): until then it holds
   * nothing and writes nothing. A failure to read whether it was erased
   * is kept as the ledger's, never thrown.
   */
  async #start(create: boolean): Promise<void> {
    if (this.#kind.kind === "person") {
      try {
        if (await isStoreErased(this.#bucket)) {
          if (!this.#erased) {
            await this.#forget();
          }
          this.#ledger = "through";
          return;
        }
      } catch {
        // Nothing of the error is kept.
        this.#ledger = "unreadable";
        return;
      }
    }
    if (!this.#opened) {
      if (this.#kind.kind === "person" && !hasSchema(this.ctx.storage.sql)) {
        if (!create) {
          this.#schema = false;
          this.#ledger = "through";
          return;
        }
        // Its ledger read before any table is made: a store that can't
        // read it makes nothing.
        try {
          await readLedgerStart(this.#bucket);
        } catch {
          // Nothing of the error is kept.
          this.#ledger = "unreadable";
          return;
        }
      }
      await migrate(this.#db, migrations);
      // Checked before anything of its work is touched: a store that fails
      // keeps everything as it was.
      this.#unsupported = !passesOpenCheck(
        this.ctx.storage,
        this.#kind.kind === "person"
      );
      if (this.#unsupported) {
        // Staff read the overview's `unreadable`; this says why. Nothing of
        // what it holds is named.
        log.warn("brain.store_unsupported", { kind: this.#kind.kind });
      } else {
        releaseInterrupted(this.ctx.storage);
        markWordsCurrentIfEmpty(this.ctx.storage.sql);
      }
      this.#opened = true;
      this.#schema = true;
    }
    if (this.#unsupported) {
      this.#ledger = "unreadable";
      return;
    }
    await this.#readLedger();
  }

  /**
   * The store's part of the host's bucket, as the env has it now: known
   * before any call is taken.
   */
  get #bucket(): BrainBucket {
    if (this.#prefix === undefined) {
      throw new Error(noOnes);
    }
    return countingWrites(
      bucketUnder(this.env.BRAIN_OBJECTS, this.#prefix),
      this.#inFlight,
      () => this.#work.forgotten,
      storeErasedKey
    );
  }

  /**
   * Everything the store holds deleted, as a person's store erased whole:
   * it refuses every call from then on. Run while the store takes nothing
   * else.
   */
  async #forget(): Promise<void> {
    // First: a handler of the queue that ends from now on settles nothing.
    this.#work.forgotten = true;
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    this.#erased = true;
    this.#schema = false;
    // Nothing it held is left to refuse: its ledger is read again.
    this.#unsupported = false;
  }

  /**
   * Refuses a call to a store whose name says no one's, and ends this
   * instance: an id reached once without its name (`idFromString`) makes
   * an instance that can't know whose it is, and the next call, by name,
   * gets an instance of its own that can. The instance is ended before
   * the refusal is thrown, which ends this call with the same words.
   */
  #refuseNoOnes(): never {
    this.ctx.abort(noOnes);
    throw new Error(noOnes);
  }

  /**
   * The moment a page is read at, which its cursor carries (`at`,
   * `cursorAt`), and the moment what the store learned is read at
   * (`learned`): a later page's, its cursor's; a first page's, `asOf` or
   * the moment a read of now is given (memories.ts `readMoment`), and what
   * was learned by the earlier of the two: every write made before the
   * read is at or before it, every write after it later (`stampWrite`),
   * an `asOf` ahead of it included. The dates a fact is true are judged
   * at `at`.
   */
  #pageMoments(
    after?: { at: Date; learned?: Date },
    asOf?: Date
  ): { at: number; cursorAt: number; learned: number } {
    if (after !== undefined) {
      const at = after.at.getTime();
      return { at, cursorAt: at, learned: after.learned?.getTime() ?? at };
    }
    const given = readMoment(this.ctx.storage.sql);
    const at = asOf?.getTime() ?? given;
    return { at, cursorAt: at, learned: Math.min(at, given) };
  }

  /** Refuses `reader` on a person's own store unless they are that person. */
  #mayRead(reader: Reader): void {
    if (this.#kind.kind === "person" && reader.person !== this.#kind.person) {
      throw new Error(notTheirs);
    }
  }

  /** Refuses a call only the shared store takes on any other. */
  #sharedOnly(): void {
    if (this.#kind.kind === "unknown") {
      this.#refuseNoOnes();
    }
    if (this.#kind.kind === "person") {
      throw new Error(sharedOnly);
    }
  }

  /**
   * Refuses a call only a person's own store takes, asked for `person`,
   * unless this is that person's own store.
   */
  #ownOnly(person: string): void {
    if (this.#kind.kind !== "person") {
      throw new Error(ownOnly);
    }
    if (person !== this.#kind.person) {
      throw new Error(notTheirs);
    }
  }

  /**
   * Refuses `access` on a person's own store unless it is that person's
   * alone, and on the shared store when it is one person's alone
   * (`onlyInOwnStore`): what only one person may read is kept only where
   * they alone can reach it, whoever calls. Every add checks it first,
   * before it reads or writes anything.
   */
  #mayKeep(access: Access): void {
    if (
      this.#kind.kind === "person" &&
      (access.kind !== "owner" || access.person !== this.#kind.person)
    ) {
      throw new Error(notTheirsAlone);
    }
    if (this.#kind.kind === "shared" && access.kind === "owner") {
      throw new Error(onlyInOwnStore);
    }
  }

  /**
   * One step of reading the erasure ledger and applying what the store
   * lacks (erasure.ts `replayStep`: one page, done well inside the 30 s the
   * store may be held); read through once nothing is left. A failure is
   * kept, never thrown, as a throw here would reset the store; what a step
   * applied stays applied. Run while the store takes nothing else.
   */
  async #readLedger(): Promise<void> {
    try {
      const { stopped, more } = await replayStep(this.#erasures);
      stopWorkOn(this.#work, stopped);
      this.#ledger = more ? "replaying" : "through";
    } catch {
      // Nothing of the error is kept: it may name a key.
      this.#ledger = "unreadable";
    }
  }

  /**
   * Resolves once this instance has read its erasure ledger through. Until
   * then each call (a tick's among them) reads one more step while the
   * store takes nothing else, and is refused with why: the ledger can't
   * be read, or a long replay is under way (the overview says which).
   * Every call but the overview waits for it.
   */
  async #ready(): Promise<void> {
    if (this.#kind.kind === "unknown") {
      this.#refuseNoOnes();
    }
    // Read after the step, which may have changed it.
    const now = await this.#ledgerStep();
    if (this.#erased) {
      throw new Error(erasedWhole);
    }
    if (this.#unsupported) {
      throw new Error(storeUnsupported);
    }
    if (now !== "through") {
      throw new Error(
        now === "replaying" ? ledgerCatchingUp : ledgerUnreadable
      );
    }
  }

  /**
   * Where the store is with its erasure ledger, once one more step of
   * reading it was taken while it isn't read through (`#ready`'s step).
   */
  async #ledgerStep(): Promise<WorkOverview["ledgerReplay"]> {
    // After a failed read, read again at most every `ledgerRetryMs`: calls
    // between are refused at once, so an outage of R2 holds no caller
    // waiting for it. A store that failed its check is never read: its
    // next instance checks it again.
    if (
      this.#ledger !== "through" &&
      !this.#unsupported &&
      Date.now() >= this.#ledgerRetryAfter
    ) {
      await this.ctx.blockConcurrencyWhile(async () => {
        // A call queued behind the one that found the store failing its
        // check starts nothing again.
        if (this.#ledger === "through" || this.#unsupported) {
          return;
        }
        await this.#start(false);
        if (this.#ledger === "unreadable" && !this.#unsupported) {
          this.#ledgerRetryAfter = Date.now() + ledgerRetryMs;
        }
        // A replay may have hidden versions to delete, from a read.
        await this.#armQuietly();
      });
    }
    return this.#ledger;
  }

  /**
   * As `#ready`, for a read by a reader `#mayRead` let through: whether
   * the store holds anything to read. A person's own store erased whole
   * holds nothing, and answers as a store that never held anything does:
   * its person reads after their erasure what nothing gives.
   */
  async #readable(source?: string): Promise<boolean> {
    if (await this.#erasedWhole()) {
      return false;
    }
    await this.#ready();
    if (
      !this.#schema ||
      source === undefined ||
      this.#sourceAccess()?.prefixes.some(({ prefix }) =>
        source.startsWith(prefix)
      ) !== true
    ) {
      return this.#schema;
    }
    const withheld = await this.#withheld([source]);
    // Asked again: the store may have been erased whole meanwhile.
    return this.#schema && !withheld.has(source);
  }

  /** Whether this is a person's own store erased whole, once its ledger step is taken. */
  async #erasedWhole(): Promise<boolean> {
    if (this.#kind.kind !== "person") {
      return false;
    }
    await this.#ledgerStep();
    return this.#erased;
  }

  /**
   * As `#ready`, for a call that writes: a person's own store whose schema
   * was never made makes it first, while it takes nothing else.
   */
  async #readyToWrite(): Promise<void> {
    await this.#ready();
    if (this.#schema) {
      return;
    }
    await this.ctx.blockConcurrencyWhile(async () => {
      if (!this.#schema && !this.#erased) {
        await this.#start(true);
      }
    });
    await this.#ready();
    // Made only once its ledger was read (`#start`): until then, a store
    // that holds nothing answers reads as such, and refuses a write.
    if (!this.#schema) {
      throw new Error(ledgerUnreadable);
    }
  }

  /** The parts erasure.ts works with: the store's part of the bucket. */
  get #erasures(): ErasureStore {
    return {
      vocabulary: this.vocabulary,
      storage: this.ctx.storage,
      bucket: this.#bucket,
      groups: this.#kind.kind === "person",
    };
  }

  /** The parts sources.ts works with: the store's part of the bucket. */
  get #sources(): SourcesStore {
    return {
      storage: this.ctx.storage,
      db: this.#db,
      bucket: this.#bucket,
      groups: this.#kind.kind === "person",
      revocable: this.#sourceAccess()?.prefixes ?? [],
      vocabulary: this.vocabulary,
      extractionCounts: this.#extractionCounts,
    };
  }

  /**
   * Adds a version of a source: its file, then the version, its readers,
   * chunks and words, in one transaction, visible only once whole. The
   * same text and readers as the current version answer with it.
   */
  async addSource(
    source: NewSource,
    options?: { receipt: true }
  ): Promise<AddedVersion & { addedAt?: Date }> {
    const adding = checked(newSourceSchema, source);
    if (isWholeKey(adding.source)) {
      throw new Error(notInstructions);
    }
    this.#mayKeep(adding.access);
    if (
      adding.about !== undefined &&
      (this.#kind.kind !== "person" || adding.group === undefined)
    ) {
      throw new Error(onlyInOwnStore);
    }
    if (adding.group !== undefined) {
      if (this.#kind.kind !== "person") {
        throw new Error(groupsOwnOnly);
      }
      if (!isInGroup(adding.source, adding.group)) {
        throw new Error(notInGroup);
      }
    }
    return await this.#changing(async () => {
      await this.#readyToWrite();
      return await this.#unlessErasedMeanwhile(async () => {
        const version = await addVersion(this.#sources, adding, {
          indexed: true,
        });
        return options?.receipt === true
          ? {
              ...version,
              addedAt: receiptAt(this.#sources.db, version, adding),
            }
          : version;
      });
    });
  }

  /**
   * Gives a source other readers: a new version with its current text
   * (sources.ts `changeReaders`), checked as an add is.
   */
  async changeReaders(change: ReadersChange): Promise<AddedVersion | null> {
    const changing = checked(readersChangeSchema, change);
    if (isWholeKey(changing.source)) {
      throw new Error(notInstructions);
    }
    this.#mayKeep(changing.access);
    return await this.#changing(async () => {
      await this.#readyToWrite();
      return await this.#unlessErasedMeanwhile(
        async () => await changeReaders(this.#sources, changing)
      );
    });
  }

  /**
   * Adds a version of an instruction file, as `addSource` does, kept
   * whole: no chunks, no words, so recall never finds it.
   */
  async addInstructions(source: NewInstructions): Promise<AddedInstructions> {
    const adding = checked(newInstructionsSchema, source);
    if (!isWholeKey(adding.source)) {
      throw new Error(onlyInstructions);
    }
    this.#mayKeep(adding.access);
    return await this.#changing(async () => {
      await this.#readyToWrite();
      return await this.#unlessErasedMeanwhile(async () => {
        const { source: added, version } = await addVersion(
          this.#sources,
          adding,
          { indexed: false }
        );
        if (this.#kind.kind === "person") {
          await queueRefinement(this.ctx.storage, added, version);
        }
        return {
          source: added,
          version,
          addedAt: receiptAt(this.#sources.db, { source: added, version }),
        };
      });
    });
  }

  /**
   * `add` run, refused as an erased store refuses (`erasedWhole`) when
   * this person's own store was erased whole while it ran: its storage
   * is gone under it, and what went wrong is never the database's words.
   */
  async #unlessErasedMeanwhile<T>(add: () => Promise<T>): Promise<T> {
    try {
      return await add();
    } catch (error) {
      if (this.#erased) {
        // Nothing of the error is kept: it is the database's.
        throw new Error(erasedWhole, { cause: error });
      }
      throw error;
    }
  }

  /**
   * What `read` answers, or `nothing` when this person's own store was
   * erased whole while it waited for a file or an access check: its storage
   * is gone under it, and it holds nothing, as a store erased before
   * (`#readable`).
   */
  async #nothingOnceErased<T>(read: () => Promise<T>, nothing: T): Promise<T> {
    try {
      return await read();
    } catch (error) {
      if (this.#erased) {
        return nothing;
      }
      throw error;
    }
  }

  /**
   * `change` run as a call that may change the store: once it ends, done
   * or failed, a person's own store's alarm set from what it then has to do
   * (`#armAlarm`). Every method that can leave work for a tick runs
   * through here, so none can leave it without the store waking for it:
   * a person's store has no clock but its own alarm.
   */
  async #changing<T>(change: () => Promise<T>): Promise<T> {
    let outcome: { done: true; value: T } | { done: false; error: unknown };
    try {
      outcome = { done: true, value: await change() };
    } catch (error) {
      outcome = { done: false, error };
    }
    // The call's own answer stands: a failure to arm never replaces it,
    // and never reaches the caller in its own words.
    const armed = await this.#armQuietly();
    if (!outcome.done) {
      throw outcome.error;
    }
    if (!armed) {
      throw new Error(alarmUnset);
    }
    return outcome.value;
  }

  /** A partial restore may still be missing evidence of ambiguity. */
  #linked<T>(read: () => T): T {
    if (isRestoring(this.ctx.storage.sql)) {
      throw new Error(restoringNow);
    }
    return read();
  }

  /**
   * `#armAlarm`, its failure kept from the caller: whether it armed (or
   * had nothing to arm). Nothing of the error is kept: it may be the
   * database's own words.
   */
  async #armQuietly(): Promise<boolean> {
    try {
      await this.#armAlarm();
      return true;
    } catch {
      return false;
    }
  }

  // A field like alarmHost, supplied by core alone. Never take a caller's
  // word for which of the owner's captures they may still use.
  protected readonly personalAccess?: PersonalAccess;

  /** Shared passages whose producer can withdraw them before erasure finishes. */
  protected readonly sharedAccess?: SourceAccess;

  #sourceAccess(): SourceAccess | undefined {
    if (this.#kind.kind !== "person") {
      return this.sharedAccess;
    }
    const access = this.personalAccess;
    const { person } = this.#kind;
    return access === undefined
      ? undefined
      : {
          prefixes: access.prefixes,
          withheld: access.withheld.bind(undefined, person),
        };
  }

  get #live(): LiveStore {
    return {
      sql: this.ctx.storage.sql,
      access: this.#sourceAccess(),
      erased: () => this.#erased,
    };
  }

  /** Apply the same upstream rule to point reads and pins as to searches. */
  async #withheld(keys: Iterable<string>): Promise<Set<string>> {
    return (await this.#sourceAccess()?.withheld(keys)) ?? new Set();
  }

  /**
   * What the reader may read for the question, before the host packs it
   * (recall-across-stores.ts `packAcross`), each way counted.
   */
  async find(request: FindRequest): Promise<Finding> {
    const asked = checked(findRequestSchema, request);
    this.#mayRead(asked.reader);
    const readable = await this.#readable();
    this.#countWithoutMeaning(asked);
    if (!readable) {
      const empty = nothingFound(asked);
      // A personal store with no schema yet has no evidence to revoke.
      if (asked.withSnapshot && !this.#erased && !this.#schema) {
        empty.snapshot = {
          epoch: this.#epoch(),
          revocable: false,
          revocableKeys: [],
        };
      }
      return empty;
    }
    await this.#wakeForModel(asked);
    return await findLive(
      {
        ...this.#live,
        vocabulary: this.vocabulary,
        counts: this.#recallCounts,
        readable: async () => await this.#readable(),
        linked: (read) => this.#linked(read),
        epoch: () => this.#epoch(),
      },
      asked
    );
  }

  /** The host alone sees the final pack after combining and filtering finds. */
  noteRecallOutcome(outcome: RecallOutcome): void {
    this.#sharedOnly();
    const { mode, empty, truncated } = checked(recallOutcomeSchema, outcome);
    countOutcome(this.#recallCounts, mode, empty, truncated);
  }

  async counterparts(request: CounterpartsRequest): Promise<Counterparts> {
    const asked = checked(counterpartsRequestSchema, request);
    this.#mayRead(asked.reader);
    return (await this.#readable())
      ? this.#linked(() => counterpartsOf(this.ctx.storage.sql, asked))
      : { subjects: [], rivals: [] };
  }

  /**
   * A person's own store's alarm set, once, when a recall by meaning names
   * a model other than the one its tick last embedded for: the host's model
   * changed, and nothing else would tell a store nobody writes. Its tick
   * then notes the model and walks its versions onto the queue for it
   * (embedding.ts). The recall's answer stands whether or not it could set
   * the alarm: a later recall tries again.
   */
  async #wakeForModel({
    meaning,
  }: Pick<RecallRequest, "meaning">): Promise<void> {
    if (
      this.#kind.kind !== "person" ||
      meaning === undefined ||
      embeddedFor(this.ctx.storage.sql) === vectorModelNameOf(meaning.model)
    ) {
      return;
    }
    try {
      await this.#armAgain();
    } catch {
      // Nothing of the error is kept.
    }
  }

  /** A recall the host made without the question's vector, counted by why. */
  #countWithoutMeaning({ withoutMeaning }: RecallRequest): void {
    if (withoutMeaning !== undefined) {
      countWithoutMeaning(this.#recallCounts, withoutMeaning);
    }
  }

  // Only an owner's store, where every version has exactly that reader.
  // Never let a stale click bookmark a replacement, a status or a partially
  // erased source. Removal and erasure drop the current pointer and its mark.
  async bookmark(request: BookmarkRequest): Promise<SourceBookmark | null> {
    const { person, source, change, file, saved } = checked(
      bookmarkRequestSchema,
      request
    );
    this.#ownOnly(person);
    if (!(await this.#readable(source))) {
      return null;
    }
    const { storage } = this.ctx;
    return storage.transactionSync(() => {
      const row = storage.sql
        .exec<{ version: number; saved_version: number | null }>(
          `SELECT v.version, c.saved_version FROM current_versions c
         JOIN source_versions v ON v.row = c.version_row
         JOIN source_changes h ON h.source = c.source AND h.version_row = v.row
         WHERE c.source = ? AND h.change = ?
           AND (v.file = ? OR (c.saved_version = v.version AND ? = 0))
           AND v.row NOT IN (SELECT version_row FROM erasing_versions)
           AND EXISTS (SELECT 1 FROM chunks WHERE version_row = v.row)`,
          source,
          change,
          file,
          saved === true ? 1 : 0
        )
        .toArray()
        .at(0);
      if (row === undefined) {
        return null;
      }
      const marked = row.saved_version === row.version;
      if (saved !== undefined && saved !== marked) {
        storage.sql.exec(
          "UPDATE current_versions SET saved_version = ? WHERE source = ?",
          saved ? row.version : null,
          source
        );
      }
      return file === null && saved === false
        ? null
        : { version: row.version, saved: saved ?? marked };
    });
  }

  /** A version, current or history, whole: if the reader may read it. */
  async readVersion(request: VersionRequest): Promise<SourceVersion | null> {
    const asked = checked(versionRequestSchema, request);
    this.#mayRead(asked.reader);
    return (await this.#readable(asked.source))
      ? await this.#nothingOnceErased(
          async () => await readVersion(this.#sources, asked),
          null
        )
      : null;
  }

  /**
   * The version a change of a source made, if the reader may read it: a
   * number alone, never text (contract.ts `changeVersion`).
   */
  async changeVersion(request: ChangeRequest): Promise<number | null> {
    const asked = checked(changeRequestSchema, request);
    this.#mayRead(asked.reader);
    return (await this.#readable(asked.source))
      ? changeVersion(this.#sources, asked)
      : null;
  }

  async #readableCurrent(
    asked: CurrentRequest
  ): Promise<CurrentRequest | undefined> {
    this.#mayRead(asked.reader);
    if (!(await this.#readable())) {
      return undefined;
    }
    const withheld = await this.#withheld(asked.sources);
    if (!this.#schema) {
      return undefined;
    }
    return withheld.size === 0
      ? asked
      : {
          ...asked,
          sources: asked.sources.filter((key) => !withheld.has(key)),
        };
  }

  /** The current versions of sources, whole: those the reader may read. */
  async readCurrent(request: CurrentRequest): Promise<SourceVersion[]> {
    const asked = await this.#readableCurrent(
      checked(currentRequestSchema, request)
    );
    return asked
      ? await this.#nothingOnceErased(
          async () => await readCurrent(this.#sources, asked),
          []
        )
      : [];
  }

  /** The same readable current versions, without fetching their files. */
  async currentVersionRefs(
    request: CurrentRequest
  ): Promise<SourceVersionRef[]> {
    const asked = await this.#readableCurrent(
      checked(currentRefsRequestSchema, request)
    );
    return asked ? currentVersionRefs(this.#sources, asked) : [];
  }

  /**
   * What this store has of the key `source` (contract.ts): `free` for a
   * person's own store erased whole, which holds nothing.
   */
  async keyState(source: SourceId): Promise<KeyState> {
    const key = checked(sourceIdSchema, source);
    if (await this.#erasedWhole()) {
      return "free";
    }
    await this.#ready();
    if (!this.#schema) {
      return "free";
    }
    if (await this.#keyErased(key)) {
      return "erased";
    }
    const { sql } = this.ctx.storage;
    // A removed key is held: closed, though it may hold no version.
    const held =
      isRemoved(sql, key) ||
      sql
        .exec("SELECT 1 FROM source_versions WHERE source = ? LIMIT 1", key)
        .toArray().length > 0;
    return held ? "held" : "free";
  }

  /**
   * Whether an erasure closed `key` here: its own, or, in a person's own
   * store, a group's it lies under. The shared store holds no group:
   * nothing under one to look up.
   */
  async #keyErased(key: string): Promise<boolean> {
    const { sql } = this.ctx.storage;
    return (
      isErased(sql, await subjectOf(key)) ||
      (this.#kind.kind === "person" &&
        isUnderErasedGroup(sql, await subjectsOver(key)))
    );
  }

  /**
   * What an erasure took for good of the keys and memories asked
   * (contract.ts), from the erasure ledger alone: what this store has
   * applied of it (`erasures`, and what a person's erasure closed:
   * `person_erasure_subjects`), which a lost storage reads again before
   * it answers (`#ready`). Never from whether it holds a memory: a
   * storage lost or brought back from an older copy lacks memories nobody
   * erased, which a restore puts back by their own ids. A person's own
   * store without storage (never written, or lost) has replayed no ledger
   * yet, so until it is written again it answers nothing erased: every
   * memory of its own kept (GRA-1934).
   */
  async erasedOf(request: ErasedRequest): Promise<Erased> {
    const asked = checked(erasedRequestSchema, request);
    const sources = [...new Set(asked.sources)];
    const seen = new Set<string>();
    const memories = asked.memories.filter(({ memory, about, object }) => {
      const placement = JSON.stringify([memory, about, object]);
      if (seen.has(placement)) {
        return false;
      }
      seen.add(placement);
      return true;
    });
    if (await this.#erasedWhole()) {
      return { sources, memories: memories.map(placementOf) };
    }
    await this.#ready();
    if (!this.#schema) {
      return { sources: [], memories: [] };
    }
    const { sql } = this.ctx.storage;
    // What a restore brings back isn't in place yet: asked again later.
    if (isRestoring(sql)) {
      throw new Error(restoringNow);
    }
    const keys = [
      ...new Set([
        ...sources,
        ...memories.flatMap(({ source }) => source ?? []),
      ]),
    ];
    const writers = [
      ...new Set(memories.flatMap(({ writer }) => writer ?? [])),
    ];
    const people = [
      ...new Set(
        memories.flatMap(({ speaker }) =>
          speaker.kind === "internal" ? [speaker.person] : []
        )
      ),
    ];
    const [found, subjects, personSubjects] = await Promise.all([
      Promise.all(
        keys.map(async (key) => ((await this.#keyErased(key)) ? [key] : []))
      ),
      Promise.all(
        writers.map(
          async (writer) => [writer, await writerSubjectOf(writer)] as const
        )
      ),
      Promise.all(
        people.map(
          async (person) => [person, await personSubjectOf(person)] as const
        )
      ),
    ]);
    const closed = new Set(found.flat());
    const subjectOfWriter = new Map(subjects);
    /** Whether an erasure of `writer` came after the store learned a memory of it at `at`. */
    const writerErased = (writer: string, at: number): boolean =>
      sql
        .exec(
          `SELECT 1 FROM erasures AS gone
          WHERE ${writerErasedAfterSql("gone", "?1", "?2")} LIMIT 1`,
          subjectOfWriter.get(writer) ?? "",
          at
        )
        .toArray().length > 0;
    // A person's erasure (people.ts) takes a memory in their word, for
    // good, whenever it was learned (an add in it is refused after), and
    // one about or relating to an entity it closed by its id: a UUID never
    // used again, that nobody may name once its memories are hidden. Both
    // are the ledger's (`erasures`, `person_erasure_subjects`), never the
    // rows it hid, which the tick deletes.
    const erasedPeople = new Set(
      personSubjects.flatMap(([person, subject]) =>
        isErasedPerson(sql, subject) ? [person] : []
      )
    );
    const closedCards = closedOf(
      sql,
      memories.flatMap(({ about, object }) =>
        (object === null ? [about] : [about, object]).map((entity) =>
          entityClosureOf(entity)
        )
      )
    );
    // A pin can name another card under a different reader's evidence.
    const closedMemories = closedOf(
      sql,
      memories.map(({ memory }) => memoryClosureOf(memory))
    );
    const takenByPerson = ({
      memory,
      speaker,
      about,
      object,
    }: ErasedMemory): boolean =>
      (speaker.kind === "internal" && erasedPeople.has(speaker.person)) ||
      closedCards.has(entityClosureOf(about)) ||
      (object !== null && closedCards.has(entityClosureOf(object))) ||
      closedMemories.has(memoryClosureOf(memory));
    return {
      sources: sources.filter((key) => closed.has(key)),
      memories: memories
        .filter(
          (memory) =>
            (memory.source !== null && closed.has(memory.source)) ||
            (memory.writer !== null &&
              writerErased(memory.writer, memory.learnedAt)) ||
            takenByPerson(memory)
        )
        .map(placementOf),
    };
  }

  async listSkillCards(request: SkillListRequest): Promise<SkillList> {
    const asked = checked(skillListRequestSchema, request);
    this.#mayRead(asked.reader);
    if (!(await this.#readable())) {
      return { skills: [], more: false };
    }
    return await this.#nothingOnceErased(
      async () => {
        await prepareSkills(this.ctx.storage, this.#bucket, asked);
        return await readPrefixes(this.#live, asked.prefixes, (withheld) =>
          listSkillCards(this.ctx.storage.sql, asked, withheld)
        );
      },
      { skills: [], more: false }
    );
  }

  async selectSkillCards(
    request: SkillSelectionRequest
  ): Promise<SkillSelection> {
    const asked = checked(skillSelectionRequestSchema, request);
    this.#mayRead(asked.reader);
    if (!(await this.#readable())) {
      return { skills: [], overrides: [] };
    }
    await this.#wakeForModel(asked);
    return await this.#nothingOnceErased(
      async () => {
        await prepareSkills(this.ctx.storage, this.#bucket, asked);
        return await readPrefixes(this.#live, asked.prefixes, (withheld) =>
          selectSkillCards(
            this.ctx.storage.sql,
            asked,
            this.#kind.kind === "person",
            this.builtInSkillPrefix,
            withheld
          )
        );
      },
      { skills: [], overrides: [] }
    );
  }

  /**
   * A page of the sources the reader may read, newest first: none in a
   * store that holds nothing (never written, or erased whole).
   */
  async listSources(request: SourceListRequest): Promise<SourceList> {
    const asked = checked(sourceListRequestSchema, request);
    this.#mayRead(asked.reader);
    if (!(await this.#readable())) {
      return { sources: [], more: false };
    }
    const list = (withheld?: ReadonlySet<string>) =>
      listSources(this.ctx.storage.sql, asked, {
        personal: this.#kind.kind === "person",
        withheld,
      });
    return await this.#nothingOnceErased(
      async () => await readPrefixes(this.#live, asked.prefixes, list),
      { sources: [], more: false }
    );
  }

  /** Only a person's own store can supply repeated requests. */
  async repeatedSources(
    request: RepeatedSourcesRequest
  ): Promise<RepeatedSources> {
    const asked = checked(repeatedSourcesSchema, request);
    this.#ownOnly(asked.reader.person);
    const erased = () => this.#erased;
    if (!(await this.#readable())) {
      return new RepeatedSources(erased);
    }
    return await this.#nothingOnceErased(
      async () =>
        await readPrefixes(
          this.#live,
          [asked.prefix],
          (withheld) =>
            new RepeatedSources(erased, this.ctx.storage.sql, asked, withheld)
        ),
      new RepeatedSources(erased)
    );
  }

  /**
   * A page of the sources the reader may read by what they are about,
   * latest or earliest first, as asked: none in a store that holds nothing (never written, or
   * erased whole), and none in the shared store, which keeps no such facts.
   */
  async listAbout(request: AboutListRequest): Promise<AboutList> {
    const asked = checked(aboutListRequestSchema, request);
    this.#mayRead(asked.reader);
    return (await this.#readable())
      ? listAbout(this.ctx.storage.sql, asked)
      : { sources: [], more: false };
  }

  /**
   * A page of the versions of a source the reader may read, newest first:
   * none in a store that holds nothing (never written, or erased whole).
   */
  async listVersions(request: VersionListRequest): Promise<VersionList> {
    const asked = checked(versionListRequestSchema, request);
    this.#mayRead(asked.reader);
    return (await this.#readable(asked.source))
      ? listVersions(this.ctx.storage.sql, asked)
      : { versions: [], more: false };
  }

  async accessEpoch(reader: Reader): Promise<string> {
    this.#mayRead(checked(readerSchema, reader));
    if (this.#kind.kind === "unknown") {
      this.#refuseNoOnes();
    }
    if (
      (await this.#ledgerStep()) !== "through" ||
      this.#unsupported ||
      this.#erased
    ) {
      return crypto.randomUUID();
    }
    return this.#epoch();
  }

  #epoch(): string {
    const { sql } = this.ctx.storage;
    return this.#schema && isRestoring(sql)
      ? crypto.randomUUID()
      : accessEpochOf(sql);
  }

  /** Of some versions, those the reader may read now: no text read. */
  async readableVersions(
    request: ReadableRequest
  ): Promise<CheckedPin<SourceVersionRef>[]> {
    const asked = checked(readableRequestSchema, request);
    this.#mayRead(asked.reader);
    if (!(await this.#readable())) {
      return [];
    }
    const withheld = await this.#withheld(
      asked.versions.map(({ source }) => source)
    );
    if (this.#erased) {
      return [];
    }
    const pins: CheckedPin<SourceVersionRef>[] = readableVersions(
      this.#sources,
      {
        ...asked,
        versions: asked.versions.filter(({ source }) => !withheld.has(source)),
      }
    );
    if (asked.withEpoch && pins[0]) {
      pins[0].epoch = this.#epoch();
    }
    return pins;
  }

  /**
   * Erases a source for good (erasure.ts): recorded in the ledger and
   * hidden before it returns, deleted by its tick if not at once. Work
   * under way on it is stopped (work.ts `stopWorkOn`). A person's own
   * store erased whole holds nothing to erase: done, so a caller erasing
   * that person's sources after them isn't held pending for good. A
   * person's own store answers how many sources the erasure covered (none
   * once erased whole); the shared one answers nothing, alike whatever
   * there was.
   */
  async eraseSource(request: SourceErasure): Promise<SourceErased | undefined> {
    const { source, reason, asGroup } = checked(sourceErasureSchema, request);
    const own = this.#kind.kind === "person";
    if (await this.#erasedWhole()) {
      return own ? { sources: 0 } : undefined;
    }
    return await this.#changing(async () => {
      await this.#readyToWrite();
      const covered = await erase(
        this.#erasures,
        source,
        reason,
        (stopped) => {
          stopWorkOn(this.#work, stopped);
        },
        { asGroup: asGroup === true }
      );
      return own ? { sources: covered } : undefined;
    });
  }

  /**
   * Takes sources out of use for good, keeping their history, in one
   * transaction (removal.ts): work under way on them is stopped (work.ts
   * `stopWorkOn`). A person's own store erased whole holds nothing to
   * remove: done.
   */
  async removeSources(request: SourceRemoval): Promise<void> {
    const { sources } = checked(sourceRemovalSchema, request);
    if (await this.#erasedWhole()) {
      return;
    }
    await this.#changing(async () => {
      await this.#readyToWrite();
      const removed = await removeSources(this.ctx.storage, sources, {
        personal: this.#kind.kind === "person",
      });
      if (removed.length > 0) {
        stopWorkOn(this.#work, removed);
      }
    });
  }

  /**
   * Keeps events (events.ts): the shared store's alone, as they name a
   * team, never one person. Nothing in the store reads them back.
   */
  async addEvents(request: NewEvents): Promise<void> {
    const { keyId, events } = checked(newEventsSchema, request);
    this.#sharedOnly();
    await this.#readyToWrite();
    addEvents(this.ctx.storage, keyId, events, Date.now());
  }

  /**
   * The routines seen in each team's events, at most an hour behind them
   * (routines-observed.ts), each held to `minPeople` distinct people
   * inside the read itself.
   */
  async observedRoutines(
    request: ObservedRoutinesRequest = {}
  ): Promise<ObservedRoutine[]> {
    this.#sharedOnly();
    await this.#ready();
    return observedRoutines(
      this.ctx.storage.sql,
      checked(observedRoutinesRequestSchema, request),
      Date.now()
    );
  }

  /** Commit retention before the host reads the next page of retired teams. */
  async expireEvents(): Promise<string | null> {
    this.#sharedOnly();
    await this.#readyToWrite();
    return expireEvents(this.ctx.storage, Date.now());
  }

  async retireEventTeams(teams: string[], next?: string | null): Promise<void> {
    this.#sharedOnly();
    await this.#readyToWrite();
    retireEventTeams(
      this.ctx.storage,
      checked(z.array(principalSchema).max(retiredTeamsPerPage), teams),
      checked(principalSchema.nullish(), next)
    );
  }

  /**
   * Erases this person's own store whole (whole-erasure.ts), and only for
   * that person. The shared store refuses, before it reads or makes
   * anything: it keeps nothing only one person may read (`#mayKeep`), so
   * it has nothing of a person's to erase.
   */
  async erasePerson(request: PersonErasure): Promise<void> {
    const { person, reason } = checked(personErasureSchema, request);
    this.#ownOnly(person);
    await eraseWhole(
      {
        ctx: this.ctx,
        bucket: this.#bucket,
        work: this.#work,
        inFlight: this.#inFlight,
        erased: () => this.#erased,
        hasSchema: () => hasSchema(this.ctx.storage.sql),
        forget: async () => {
          await this.#forget();
        },
        ledgerStep: async () => await this.#ledgerStep(),
        ledgerThrough: () => this.#ledger === "through",
      },
      reason
    );
  }

  /**
   * Erases what this shared store derived about a person, and what is in
   * their own word (erasure.ts `erasePersonShared`, people.ts): recorded in
   * the ledger and hidden before it returns, deleted by its tick if not at
   * once. The shared store's alone: a person's own store is erased whole
   * (`erasePerson`).
   */
  async erasePersonShared(request: SharedPersonErasure): Promise<void> {
    const { person, identifiers, reason, events } = checked(
      sharedPersonErasureSchema,
      request
    );
    this.#sharedOnly();
    await this.#changing(async () => {
      await this.#readyToWrite();
      await erasePersonShared(this.#erasures, {
        person,
        identifiers,
        reason,
        ...(events === undefined ? {} : { events }),
      });
    });
  }

  /** A host captures this before a call reads anything it might remember. */
  async writerEpoch(writer: string): Promise<number> {
    this.#sharedOnly();
    const subject = await writerSubjectOf(checked(principalSchema, writer));
    await this.#ready();
    return writerEpochOf(this.ctx.storage.sql, subject);
  }

  /**
   * Erases every memory a writer wrote, learned up to now (erasure.ts
   * `eraseWriter`), as `eraseSource` erases a source: recorded in the
   * ledger and hidden before it returns, deleted by its tick if not at
   * once. The shared store's alone: a writer's memories (an App's) are
   * kept nowhere else.
   */
  async eraseWriter(request: WriterErasure): Promise<WriterErased> {
    const { writer, reason, change } = checked(writerErasureSchema, request);
    this.#sharedOnly();
    return await this.#changing(async () => {
      await this.#readyToWrite();
      const { at, memories } = await eraseWriter(this.#erasures, {
        writer,
        reason,
        change,
      });
      return { erasedAt: new Date(at), memories };
    });
  }

  /**
   * Whether a source was erased, from this store's record of its ledger
   * alone (erasure.ts `erasureStatusOf`, by the SHA-256 the ledger names
   * it by). A read: it changes nothing and leaves no work.
   * `unavailable` while the ledger can't be read or is being replayed, or
   * the store failed its check as it opened (the gate `#ready` throws
   * for, answered instead).
   *
   * The shared store's alone: a person's own store refuses, as it refuses
   * `handOver`, before it reads or makes anything. Staff's lookup (core's
   * brain/report.ts) needs no answer of it: a source's erasure closes its
   * key in the shared ledger only once the owner's own store returned, and
   * a person's is done in core's own record (its `brain_sources` area)
   * only once their own store answered erased whole, files included. So
   * no staff path addresses a person's own store (GRA-1762), and a store
   * that was never written is never asked into being.
   */
  async erasureStatus(request: ErasureLookup): Promise<ErasureStatus> {
    this.#sharedOnly();
    const { source } = checked(erasureLookupSchema, request);
    const subject = await subjectOf(source);
    // Through, the shared store's schema is made (`#start`); the gate,
    // then the record, with no await between. A store that failed its
    // check as it opened is never through: never an answer from a record
    // that erasures may have passed by.
    const ledger = await this.#ledgerStep();
    if (ledger !== "through") {
      return { state: "unavailable" };
    }
    return erasureStatusOf(this.ctx.storage.sql, subject);
  }

  /**
   * One tick of the host's clock at `at`: the erasure ledger's entries
   * not yet written written, then one batch of what erasures still hold
   * deleted, then one batch of the sweep, then up
   * to `repackPerTick` blocks of vector codes repacked, then, while the
   * word indexes are behind their rules, one batch of them rebuilt, then
   * a step of the catch-up of quotes (catch-up.ts), then a step of
   * embedding (embedding.ts), then the queue, asking `ask` for
   * its model calls, `embedders` for vectors and `handOvers` for what is
   * handed over (work.ts, handover.ts). Each step is
   * bounded, so
   * none starves the next, and the queue runs whatever the others did.
   */
  async work({
    ask,
    at,
    embedders,
    handOvers,
    contextTokens,
    proposalSources,
  }: WorkRequest): Promise<void> {
    await this.#changing(async () => {
      await this.#workNow(ask, at, embedders, contextTokens, {
        handOvers,
        proposalSources,
      });
    });
  }

  /** `work`, as one of the calls that may write to the bucket. */
  async #workNow(
    ask: AskModel,
    at: Date,
    embedders: Embedders,
    contextTokens: number | null,
    {
      handOvers,
      proposalSources,
    }: { handOvers?: HandOvers; proposalSources?: ProposalSources } = {}
  ): Promise<void> {
    await this.#ready();
    const tickAt = checked(tickAtSchema, at);
    const model = checked(embedModelSchema.nullable(), embedders.model);
    const tokens = checked(contextTokensSchema, contextTokens);
    if (!this.#schema) {
      // Nothing was ever kept: nothing to do.
      return;
    }
    await tick(
      {
        ctx: this.ctx,
        db: this.#db,
        erasures: this.#erasures,
        work: this.#work,
        state: this.#tickState,
        erased: () => this.#erased,
      },
      {
        ...this.#workHost(),
        ask,
        embedders: {
          model,
          centre: checked(vectorCentreSchema.optional(), embedders.centre),
          embed: async (request) => await embedders.embed(request),
        },
        contextTokens: tokens,
        // Hand-overs are queued on the shared store only (`handOver`), and
        // a draft's sources are picked on a person's own store only.
        ...(this.#kind.kind === "person" ? { proposalSources } : { handOvers }),
      },
      tickAt
    );
  }

  /** What the queue works with of this store itself (work.ts `WorkHost`). */
  #workHost() {
    const access = this.personalAccess;
    const person = this.#kind.kind === "person" ? this.#kind.person : undefined;
    return {
      builtInSkillPrefix: this.builtInSkillPrefix,
      vocabulary: this.vocabulary,
      extractionCounts: this.#extractionCounts,
      bucket: this.#bucket,
      withheldSources: this.#sourceAccess()?.withheld,
      ...(person !== undefined && {
        owner: person,
        queueProcedures: () => {
          queueProcedures(this.ctx.storage);
        },
        withheldForProposal:
          access === undefined
            ? undefined
            : async (keys: readonly string[]) =>
                await access.withheld(person, keys, "proposal"),
      }),
    };
  }

  /** A host-installed skill namespace, fixed across selection, exports and restores. */
  protected readonly builtInSkillPrefix?: `skill:${string}`;

  /**
   * What the store's own alarm works with: the host's model calls and
   * embedders, as its clock gives them to the shared store's tick. The
   * host's subclass gives them; null, as here, works nothing on an alarm.
   * A field, not a method: no caller reaches it over RPC, which exposes
   * only the class's methods.
   */
  protected readonly alarmHost: (() => Promise<AlarmHost>) | null = null;

  /**
   * A person's own store's tick, on the alarm it set itself (`#armAlarm`):
   * the host's clock ticks only the shared store, so each person's store
   * wakes itself while it has work, and sleeps, costing nothing, once it
   * has none. Its tick sets the next.
   */
  override async alarm(): Promise<void> {
    if (this.#kind.kind === "unknown") {
      // Ended as every call to it is (`#refuseNoOnes`): the runtime retries
      // the alarm on an instance of its own.
      this.ctx.abort(noOnes);
      return;
    }
    if (this.#kind.kind !== "person") {
      return;
    }
    try {
      // An erased store wakes to nothing (`#ready` would refuse the tick).
      await this.#ledgerStep();
      if (this.#erased) {
        return;
      }
      if (this.alarmHost !== null) {
        const host = await this.alarmHost();
        // No side of hand-overs: a person's own store never queues one
        // (`handOver` refuses), so none is ever due here.
        let failed = true;
        try {
          await this.#changing(async () => {
            await this.#workNow(
              host.ask,
              new Date(),
              host.embedders,
              host.contextTokens,
              { proposalSources: host.proposalSources }
            );
          });
          failed = false;
        } finally {
          // Once its next alarm is set too: a tick that can't set one failed.
          await this.#report(host, failed);
        }
      }
    } catch (error) {
      // A tick that couldn't run (its ledger unreadable or still replaying,
      // the host's model unreachable) wakes the store again in a minute,
      // until it can: never only after the runtime's own retries, which
      // give up. Only the error's name is logged, as its message could say
      // what the store holds; and nothing of a store catching up with its
      // ledger, or erased meanwhile, where nothing failed.
      if (this.#ledger !== "replaying" && !this.#erased) {
        log.error("brain.own_tick_failed", { errorName: errorName(error) });
      }
      await this.#armAgain();
    }
  }

  /**
   * The store's overview told its host as a tick ends (`AlarmHost.report`):
   * one snapshot, read at once. Not once the store was erased, nor before
   * it has its schema; one that holds nothing says so (`holding`), and its
   * host keeps no row for it then. What the host throws is dropped: the
   * row is only stale until the next tick.
   */
  async #report(host: AlarmHost, failed: boolean): Promise<void> {
    if (this.#erased || !this.#schema) {
      return;
    }
    try {
      // A write to core's row of the store, counted as the bucket's are:
      // a whole-store erasure isn't done while it is on its way, so it
      // can't land after core removed the row (whole-erasure.ts).
      await keptUntilSettled(
        host.report(this.workOverview(), failed),
        this.#inFlight
      );
    } catch {
      // Nothing of the error is kept.
    }
  }

  /**
   * A person's own store's alarm set a minute on, unless one is set
   * sooner, whatever work it holds: after a tick that couldn't run. None
   * for a store that failed its check: no tick of it runs until it is
   * erased whole.
   */
  async #armAgain(): Promise<void> {
    if (this.#erased || this.#unsupported) {
      return;
    }
    const at = Date.now() + alarmWaitMs;
    const set = await this.ctx.storage.getAlarm();
    if (set === null || set > at) {
      await this.ctx.storage.setAlarm(at);
    }
  }

  /**
   * A person's own store's alarm set for when a tick next has something
   * to do (tick.ts `nextWorkAt`), a minute on at the soonest, unless one is set
   * sooner; none when nothing is left, the store holds nothing, or it
   * failed its check (open-check.ts). Run
   * after every call that can change the store (`#changing`).
   */
  async #armAlarm(): Promise<void> {
    if (
      this.#kind.kind !== "person" ||
      !this.#schema ||
      this.#erased ||
      this.#unsupported
    ) {
      return;
    }
    const now = Date.now();
    const due = nextWorkAt(
      this.ctx.storage,
      this.#tickState,
      this.builtInSkillPrefix,
      now
    );
    if (due === null) {
      return;
    }
    const at = Math.max(due, now + alarmWaitMs);
    const set = await this.ctx.storage.getAlarm();
    if (set === null || set > at) {
      await this.ctx.storage.setAlarm(at);
    }
  }
  /**
   * Puts sources on the queue to be handed over (handover.ts), each in
   * place of one of its hand-overs still waiting or parked. The shared
   * store's alone: the host's clock ticks it with its side of hand-overs
   * (`work`), and a person's own store, which it never ticks, refuses.
   */
  async handOver(request: HandOverRequest): Promise<void> {
    this.#sharedOnly();
    const checkedRequest = checked(handOverRequestSchema, request);
    await this.#changing(async () => {
      await this.#ready();
      enqueueHandOvers(this.ctx.storage, checkedRequest);
    });
  }

  /**
   * Puts every current version whose chunks lack vectors of the host's
   * model on the queue again, over the next ticks (embedding.ts):
   * `nothing` while no model was seen; during a walk, it starts the walk
   * over; `unavailable`, changing nothing, until the ledger is read
   * through.
   */
  async reembed(): Promise<StaffActionOutcome> {
    return await this.#changing(async () => {
      if (!(await this.#actionable())) {
        return "unavailable";
      }
      return this.#schema && reembed(this.ctx.storage) ? "done" : "nothing";
    });
  }

  /**
   * Whether a staff action may apply: the store is someone's, its ledger
   * read through, and it wasn't erased whole.
   */
  async #actionable(): Promise<boolean> {
    if (this.#kind.kind === "unknown") {
      this.#refuseNoOnes();
    }
    return (await this.#ledgerStep()) === "through" && !this.#erased;
  }

  /** The queue, as staff see it: empty while nothing was ever kept. */
  workOverview(): WorkOverview {
    if (this.#kind.kind === "unknown") {
      this.#refuseNoOnes();
    }
    // A person's own store shows nothing of what it holds until its ledger
    // is read through: a restored copy of an erased store, started while
    // its record can't be read, would show its queue, sizes and counts.
    const unread =
      this.#kind.kind === "person" &&
      (this.#ledger !== "through" || this.#erased);
    if (!this.#schema || unread) {
      return this.#emptyOverview();
    }
    return {
      ...workOverview(this.ctx.storage, this.#work),
      erasing: erasuresUnfinished(this.ctx.storage.sql),
      ledgerReplay: this.#ledger,
      sourcesWithoutCurrent: sourcesWithoutCurrent(this.ctx.storage.sql),
      holding: holdsAnything(this.ctx.storage.sql),
      stepsFailed: { ...this.#tickState.stepsFailed },
      embedding: embeddingOverview(this.ctx.storage),
      storeBytes: this.ctx.storage.sql.databaseSize,
      words: wordsRebuilding(this.ctx.storage.sql) ? "rebuilding" : "current",
      erasures: erasuresOverview(this.ctx.storage.sql),
      recall: recallOverviewOf(this.#recallCounts),
      extraction: structuredClone(this.#extractionCounts),
    };
  }

  /**
   * Puts a parked item back in the queue: `nothing` when none is parked by
   * that id; `unavailable`, changing nothing, until the ledger is read
   * through (the same gate as `#ready`, answered rather than thrown).
   */
  async requeueWork(id: number): Promise<StaffActionOutcome> {
    const item = checked(workIdSchema, id);
    return await this.#changing(async () => {
      if (!(await this.#actionable())) {
        return "unavailable";
      }
      return this.#schema && requeueWork(this.ctx.storage, item)
        ? "done"
        : "nothing";
    });
  }

  /**
   * Starts a rebuild of the word indexes: `nothing` when one is under way;
   * `unavailable`, changing nothing, until the ledger is read through.
   */
  async rebuildWords(): Promise<StaffActionOutcome> {
    return await this.#changing(async () => {
      if (!(await this.#actionable())) {
        return "unavailable";
      }
      return this.#schema && startWordsRebuild(this.ctx.storage.sql)
        ? "done"
        : "nothing";
    });
  }

  /** The overview of a store that never kept anything. */
  #emptyOverview(): WorkOverview {
    return {
      waiting: [],
      running: 0,
      parked: [],
      parkedCount: 0,
      paused: null,
      overdue: [],
      erasing: 0,
      sourcesWithoutCurrent: 0,
      holding: false,
      ledgerReplay: this.#ledger,
      stepsFailed: { ...this.#tickState.stepsFailed },
      embedding: {
        model: null,
        chunks: 0,
        embedded: 0,
        unembeddable: 0,
        parked: 0,
        rebuilt: true,
      },
      storeBytes: 0,
      words: "current",
      erasures: {
        source: { written: 0, unwritten: 0 },
        writer: { written: 0, unwritten: 0 },
        person: { written: 0, unwritten: 0 },
        byReason: { deleted: 0, retention: 0, person_erased: 0, withdrawn: 0 },
      },
      recall: recallOverviewOf(this.#recallCounts),
      extraction: structuredClone(this.#extractionCounts),
    };
  }

  /**
   * Starts an export of the company's Brain (exports.ts), or answers with
   * the one being written. A person's own store refuses: its person's
   * export is `startOwnExport`.
   */
  async startExport(deployment: string): Promise<{ id: string }> {
    const of = checked(deploymentSchema, deployment);
    this.#sharedOnly();
    return await this.#changing(async () => {
      await this.#ready();
      return { id: startExport(this.ctx.storage, of) };
    });
  }

  /** Where an export is: null when there is none. A person's own store refuses. */
  async exportStatus(request: ExportRequest): Promise<ExportStatus | null> {
    const asked = checked(exportRequestSchema, request);
    this.#sharedOnly();
    await this.#ready();
    return exportStatus(this.ctx.storage.sql, asked);
  }

  /** A file of a done export: null for any other, alike. A person's own store refuses. */
  async exportFile(request: ExportFileRequest): Promise<string | null> {
    const asked = checked(exportFileRequestSchema, request);
    this.#sharedOnly();
    await this.#ready();
    return await exportFile(
      this.ctx.storage.sql,
      this.#bucket,
      asked,
      this.#sourceAccess()?.withheld
    );
  }

  /**
   * Starts an export of what this person's own store holds, only for that
   * person (exports.ts, scope `person`), or answers with the one being
   * written. A store that never kept anything makes its schema first, so
   * the export says, whole, that it holds nothing. Refused once the store
   * was erased whole, and by the shared store.
   */
  async startOwnExport(request: OwnExportStart): Promise<{ id: string }> {
    const { person, deployment } = checked(ownExportStartSchema, request);
    this.#ownOnly(person);
    return await this.#changing(async () => {
      await this.#readyToWrite();
      try {
        return { id: startExport(this.ctx.storage, deployment) };
      } catch (error) {
        if (this.#erased) {
          // Nothing of the error is kept: it is the database's.
          throw new Error(erasedWhole, { cause: error });
        }
        throw error;
      }
    });
  }

  /**
   * The export this person's own store shows them (exports.ts
   * `latestExportStatus`): null when there is none, or the store was erased
   * whole or never kept anything. Only for that person.
   */
  async ownExport(request: OwnExportRequest): Promise<ExportStatus | null> {
    const { person } = checked(ownExportRequestSchema, request);
    this.#ownOnly(person);
    if (!(await this.#readable())) {
      return null;
    }
    return latestExportStatus(this.ctx.storage.sql);
  }

  /**
   * A file of this person's own done export, as `exportFile`: null for any
   * other, alike, and once the store was erased whole, also while the file
   * was being read. Only for that person.
   */
  async ownExportFile(request: OwnExportFileRequest): Promise<string | null> {
    const { person, ...asked } = checked(ownExportFileRequestSchema, request);
    this.#ownOnly(person);
    if (!(await this.#readable())) {
      return null;
    }
    return await this.#nothingOnceErased(
      async () =>
        await exportFile(
          this.ctx.storage.sql,
          this.#bucket,
          asked,
          this.#sourceAccess()?.withheld
        ),
      null
    );
  }

  /**
   * Puts a draft of a skill for this person on their own store's queue
   * (skill-proposals.ts), unless one was drafted under its key already.
   * Only for that person, by the host when what the sources have in common
   * changed; refused once the store was erased whole, and by the shared
   * store.
   */
  async proposeSkill(request: ProposalRequest): Promise<void> {
    const asked = checked(proposalRequestSchema, request);
    this.#ownOnly(asked.person);
    await this.#changing(async () => {
      await this.#readyToWrite();
      enqueueProposal(this.ctx.storage, asked);
    });
  }

  /**
   * This person's open skill proposals, each only while every version it
   * rests on is still current and theirs to read (skill-proposals.ts): none
   * from the shared store, and none once the store was erased whole.
   */
  async skillProposals(request: ProposalsRequest): Promise<SkillProposal[]> {
    const { reader, discovery } = checked(proposalsRequestSchema, request);
    this.#mayRead(reader);
    if (this.#kind.kind !== "person" || !(await this.#readable())) {
      return [];
    }
    const { sql } = this.ctx.storage;
    const visible = async (draft: SkillProposal) => {
      if (!hasCurrentBasis(sql, reader, draft)) {
        return false;
      }
      const keys = draft.restsOn.map(({ source }) => source);
      if (!keys.some(needsProposalAccess)) {
        return true;
      }
      const withheld = await this.personalAccess?.withheld(
        reader.person,
        keys,
        "proposal"
      );
      return withheld?.size === 0;
    };
    let page = discovery;
    for (;;) {
      const drafts = listProposals(sql, page);
      const last = drafts.at(-1);
      if (!last) {
        return [];
      }
      // Access is checked per draft. An erased store has no tables to
      // consult on resumption, even to advance past a withheld page.
      // oxlint-disable-next-line no-await-in-loop -- one page of access checks at a time
      const allowed = await Promise.all(drafts.map(visible));
      if (this.#erased) {
        return [];
      }
      const open = drafts.filter(
        (draft, index) =>
          allowed[index] === true && isOpenProposal(sql, reader.person, draft)
      );
      if (open.length > 0 || discovery === undefined) {
        return open;
      }
      page = { chat: discovery.chat, after: last.key };
    }
  }

  /**
   * Settles one of this person's proposals as they chose: its key alone is
   * kept, so nothing is drafted under it again. Only for that person.
   */
  async settleSkillProposal(
    request: ProposalSettle
  ): Promise<AddedVersion | null> {
    const { person, draft, add } = checked(proposalSettleSchema, request);
    this.#ownOnly(person);
    if (!(await this.#readable())) {
      throw new Error(staleProposal);
    }
    const settle = () => {
      settleProposal(this.ctx.storage.sql, person, draft);
    };
    if (add === undefined) {
      this.ctx.storage.transactionSync(settle);
      return null;
    }
    const target = draft.restsOn.find(({ source }) =>
      source.startsWith("skill:")
    );
    if (target !== undefined && target.source !== add.source) {
      throw new Error(staleProposal);
    }
    return await this.#changing(async () => {
      await this.#readyToWrite();
      requireOpenProposal(this.ctx.storage.sql, person, draft);
      const checkAccess = async () => {
        const keys = draft.restsOn.map(({ source }) => source);
        const withheld = await this.personalAccess?.withheld(
          person,
          keys,
          "proposal"
        );
        if (
          (withheld?.size ?? 0) > 0 ||
          (withheld === undefined && keys.some(needsProposalAccess))
        ) {
          throw new Error(staleProposal);
        }
      };
      try {
        return await this.#unlessErasedMeanwhile(
          async () =>
            await addVersion(
              this.#sources,
              {
                ...add,
                after: target?.version ?? null,
                text: draft.text,
                access: { kind: "owner", person },
              },
              { indexed: false, proposal: { checkAccess, settle } }
            )
        );
      } catch (error) {
        // A concurrent edit invalidates the reviewed version. Only a new
        // skill can fail because its name is already taken.
        if (
          target !== undefined &&
          error instanceof Error &&
          error.message === staleVersion
        ) {
          throw new Error(staleProposal, { cause: error });
        }
        throw error;
      }
    });
  }

  /**
   * Starts restoring a company export into this shared store, which holds
   * nothing (restore.ts); a person's own store refuses.
   */
  async startRestore(id: string, deployment: string): Promise<RestoreStatus> {
    const asked = checked(exportIdSchema, id);
    const of = checked(deploymentSchema, deployment);
    if (this.#kind.kind === "person") {
      throw new Error(restoresShared);
    }
    return await this.#changing(async () => {
      await this.#ready();
      return await startRestore(
        this.ctx.storage,
        this.#bucket,
        asked,
        of,
        this.builtInSkillPrefix
      );
    });
  }

  /**
   * Whether a restore of the company export `id` of `deployment` may start
   * now, starting nothing (restore.ts `checkRestore`): throws as
   * `startRestore` refuses.
   */
  async checkRestore(id: string, deployment: string): Promise<void> {
    const asked = checked(exportIdSchema, id);
    const of = checked(deploymentSchema, deployment);
    if (this.#kind.kind === "person") {
      throw new Error(restoresShared);
    }
    await this.#ready();
    await checkRestore(
      this.ctx.storage,
      this.#bucket,
      asked,
      of,
      this.builtInSkillPrefix
    );
  }

  /** Where the restore of export `id` is: null when none was started. */
  async restoreStatus(id: string): Promise<RestoreStatus | null> {
    const asked = checked(exportIdSchema, id);
    if (this.#kind.kind === "person") {
      throw new Error(restoresShared);
    }
    await this.#ready();
    return restoreStatus(this.ctx.storage.sql, asked);
  }

  /** Adds memories and the entities they name (remember.ts). */
  async addMemories(memories: NewMemories): Promise<AddedMemories> {
    const adding = checked(newMemoriesSchema, memories);
    this.#mayKeep(adding.access);
    if (adding.reader !== undefined) {
      this.#mayRead(adding.reader);
    }
    return await this.#changing(async () => {
      await this.#readyToWrite();
      // As a source's add: one cut off by an erasure of this person's own
      // store answers as an erased store does, never in the database's
      // words (its hashing before its transaction leaves room for one).
      return await this.#unlessErasedMeanwhile(
        async () =>
          await addMemories(
            {
              storage: this.ctx.storage,
              db: this.#db,
              bucket: this.#bucket,
              vocabulary: this.vocabulary,
              shared: this.#kind.kind === "shared",
            },
            adding
          )
      );
    });
  }

  /**
   * A page of the memories about an entity the reader may read
   * (memories.ts). Any valid attribute key can filter the page. A hidden
   * entity and an unknown one both answer with an empty page.
   */
  async readMemories(request: MemoriesRequest): Promise<MemoriesRead> {
    const asked = checked(memoriesRequestSchema, request);
    this.#mayRead(asked.reader);
    const { attribute } = asked;
    const reader = forIdentityRead(asked.reader);
    if (!(await this.#readable())) {
      return { memories: [], more: false };
    }
    const { sql } = this.ctx.storage;
    return this.#linked(() =>
      readMemories(sql, {
        entity: asked.entity,
        reader,
        ...(attribute === undefined ? {} : { attribute }),
        ...this.#pageMoments(asked.after, asked.asOf),
        history: asked.history ?? false,
        ...(asked.after === undefined ? {} : { after: asked.after }),
        limit: asked.limit,
      })
    );
  }

  /** A page of the contested facts the reader may read (memories.ts). */
  async listContested(request: ContestedRequest): Promise<ContestedPage> {
    const asked = checked(contestedRequestSchema, request);
    this.#mayRead(asked.reader);
    if (!(await this.#readable())) {
      return { facts: [], at: asked.after?.at ?? new Date(), more: false };
    }
    return this.#linked(() =>
      listContested(this.ctx.storage.sql, {
        ...(asked.entity === undefined ? {} : { entity: asked.entity }),
        reader: asked.reader,
        ...this.#pageMoments(asked.after),
        ...(asked.after === undefined ? {} : { after: asked.after }),
        limit: asked.limit,
      })
    );
  }

  /**
   * A page of what a version of a source changed, as the reader sees it
   * (version-change.ts), or null when they may not read the version.
   */
  async readVersionChange(
    request: VersionChangeRequest
  ): Promise<VersionChange | null> {
    const asked = checked(versionChangeRequestSchema, request);
    this.#mayRead(asked.reader);
    if (!(await this.#readable(asked.source))) {
      return null;
    }
    return this.#linked(() =>
      readVersionChange(this.ctx.storage.sql, {
        source: asked.source,
        version: asked.version,
        reader: forIdentityRead(asked.reader),
        at: this.#pageMoments(asked.after).at,
        ...(asked.after === undefined ? {} : { after: asked.after }),
        limit: asked.limit,
      })
    );
  }

  /**
   * Of some memories, by id, those the reader may read now and their
   * writer has not retired (memories.ts), replaced and expired ones
   * included: never a way to tell which are current. Each with the
   * entities it resolves to now for this reader. None
   * in a store that holds nothing.
   */
  async readableMemories(
    request: ReadableMemoriesRequest
  ): Promise<CheckedPin<ReadableMemory>[]> {
    const asked = checked(readableMemoriesRequestSchema, request);
    this.#mayRead(asked.reader);
    if (!(await this.#readable())) {
      return [];
    }
    const { sql } = this.ctx.storage;
    const pins: CheckedPin<ReadableMemory>[] = this.#linked(() =>
      readableMemories(sql, asked)
    );
    if (asked.withEpoch && pins[0]) {
      pins[0].epoch = accessEpochOf(sql);
    }
    return pins;
  }

  /** Retires one of the writer's own memories the reader may read (memories.ts). */
  async retireMemory(request: RetireRequest): Promise<RetiredMemory | null> {
    const { memory, reader, writer, change, undo, writerEpoch } = checked(
      retireRequestSchema,
      request
    );
    this.#mayRead(reader);
    const subject =
      writerEpoch === undefined ? undefined : await writerSubjectOf(writer);
    return await this.#changing(async () => {
      if (!(await this.#readable())) {
        return null;
      }
      return this.ctx.storage.transactionSync(() => {
        // Refused while a restore runs, as an add is (restoring.ts).
        if (isRestoring(this.ctx.storage.sql)) {
          throw new Error(restoringNow);
        }
        if (subject !== undefined && writerEpoch !== undefined) {
          requireWriterEpoch(this.ctx.storage.sql, subject, writerEpoch);
        }
        return retireMemory(this.ctx.storage.sql, {
          id: memory,
          reader,
          writer,
          change,
          undo: undo === true,
        });
      });
    });
  }

  /**
   * A page of what a writer wrote and hasn't retired, for a reader
   * (written-memories.ts).
   */
  async listWritten(request: WrittenRequest): Promise<WrittenPage> {
    const { writer, reader, after, limit, commonGroup } = checked(
      writtenRequestSchema,
      request
    );
    this.#mayRead(reader);
    if (!(await this.#readable())) {
      return { memories: [], more: false };
    }
    const subject = await writerSubjectOf(writer);
    return this.#linked(() =>
      listWritten(this.ctx.storage.sql, {
        commonGroup,
        writer,
        subject,
        reader,
        after,
        limit,
      })
    );
  }

  /**
   * Retires one of a writer's own memories, whoever may read it
   * (written-memories.ts).
   */
  async retireWritten(
    request: RetireWrittenRequest
  ): Promise<RetiredMemory | null> {
    const { memory, writer, change, commonGroup } = checked(
      retireWrittenRequestSchema,
      request
    );
    return await this.#changing(async () => {
      if (!(await this.#readable())) {
        return null;
      }
      return this.ctx.storage.transactionSync(() => {
        // Refused while a restore runs, as an add is (restoring.ts).
        if (isRestoring(this.ctx.storage.sql)) {
          throw new Error(restoringNow);
        }
        return retireWritten(this.ctx.storage.sql, {
          commonGroup,
          id: memory,
          writer,
          change,
        });
      });
    });
  }

  /** The reader confirms a memory as their own word (memories.ts). */
  async confirmMemory(request: ConfirmRequest): Promise<MemoryChangeOutcome> {
    const { memory, reader, correction } = checked(
      confirmRequestSchema,
      request
    );
    this.#mayRead(reader);
    return await this.#changing(async () => {
      if (!(await this.#readable())) {
        return "nothing";
      }
      return this.ctx.storage.transactionSync(() => {
        // Refused while a restore runs, as an add is (restoring.ts).
        if (isRestoring(this.ctx.storage.sql)) {
          throw new Error(restoringNow);
        }
        return confirmMemory(this.ctx.storage.sql, {
          id: memory,
          reader,
          ...(correction === undefined ? {} : { correction }),
        });
      });
    });
  }

  /** The entities the reader may see that match (entities.ts). */
  async findEntities(request: EntitiesRequest): Promise<EntityPage> {
    const asked = checked(entitiesRequestSchema, request);
    this.#mayRead(asked.reader);
    if (asked.forgotten === true) {
      this.#ownOnly(asked.reader.person ?? "");
    }
    if (!(await this.#readable())) {
      return {
        entities: [],
        more: false,
        restsOn: [],
        restsOnWords: [],
        restsOnMemories: [],
      };
    }
    return this.#linked(() =>
      findEntities(this.ctx.storage.sql, {
        reader: forIdentityRead(asked.reader),
        ...this.#pageMoments(asked.after),
        ...(asked.kind === undefined ? {} : { kind: asked.kind }),
        ...(asked.identifier === undefined
          ? {}
          : { identifier: asked.identifier }),
        ...(asked.name === undefined ? {} : { name: asked.name }),
        ...(asked.search === undefined ? {} : { search: asked.search }),
        ...(asked.after === undefined ? {} : { after: asked.after }),
        limit: asked.limit,
        forgotten: asked.forgotten === true,
      })
    );
  }

  /** A page of the names and identifiers of an entity the reader may see (entities.ts). */
  async readEntityNames(request: EntityNamesRequest): Promise<EntityNamesPage> {
    const asked = checked(entityNamesRequestSchema, request);
    this.#mayRead(asked.reader);
    if (asked.forgotten === true) {
      this.#ownOnly(asked.reader.person ?? "");
    }
    if (!(await this.#readable())) {
      return { names: [], more: false };
    }
    return this.#linked(() =>
      readEntityNames(this.ctx.storage.sql, {
        entity: asked.entity,
        reader: asked.reader,
        ...this.#pageMoments(asked.after),
        ...(asked.after === undefined ? {} : { after: asked.after }),
        limit: asked.limit,
        forgotten: asked.forgotten === true,
      })
    );
  }

  /** An entity, if the reader may see it (entities.ts). */
  async readEntity(request: EntityRequest): Promise<Entity | null> {
    const asked = checked(entityRequestSchema, request);
    this.#mayRead(asked.reader);
    if (asked.forgotten === true) {
      this.#ownOnly(asked.reader.person ?? "");
    }
    return (await this.#readable())
      ? this.#linked(() => readEntity(this.ctx.storage.sql, asked))
      : null;
  }

  /**
   * The id of the reader's own entity, in their own store; null until an
   * add names it (contract.ts "The store's own entity"). Only for this
   * store's person; the shared store refuses.
   */
  async ownEntity(request: OwnEntityRequest): Promise<EntityId | null> {
    const { reader } = checked(ownEntityRequestSchema, request);
    this.#ownOnly(reader.person);
    return (await this.#readable())
      ? this.#linked(() => ownEntityId(this.ctx.storage.sql))
      : null;
  }

  /** The reader's profile, in their own store, built now (own-entity.ts). */
  async readProfile(request: ProfileRequest): Promise<Profile> {
    const { reader, budget } = checked(profileRequestSchema, request);
    this.#ownOnly(reader.person);
    const subject = await writerSubjectOf(reader.person);
    return (await this.#readable())
      ? this.#linked(() =>
          readProfile(this.ctx.storage.sql, {
            reader,
            subject,
            tokens: budget.tokens,
            ...this.#pageMoments(),
          })
        )
      : { memories: [] };
  }

  /** An entity's card as the reader sees it, built now (cards.ts). */
  async readCard(request: CardRequest): Promise<Card | null> {
    const asked = checked(cardRequestSchema, request);
    this.#mayRead(asked.reader);
    return (await this.#readable())
      ? this.#linked(() =>
          readCard(this.ctx.storage.sql, {
            vocabulary: this.vocabulary,
            entity: asked.entity,
            reader: forIdentityRead(asked.reader),
            ...this.#pageMoments(asked.after, asked.asOf),
            ...(asked.after === undefined ? {} : { after: asked.after }),
            limit: asked.limit,
          })
        )
      : null;
  }
}
