import type { EntityId } from "@grasp-os/shared/brain-contract";

import { principalSchema } from "./common.ts";
import type {
  CheckedPin,
  NewMemories,
  AddedMemories,
  MemoriesRequest,
  MemoriesRead,
  ContestedRequest,
  ContestedPage,
  VersionChangeRequest,
  VersionChange,
  ReadableMemoriesRequest,
  ReadableMemory,
  ErasedRequest,
  Erased,
  RetireRequest,
  RetiredMemory,
  WrittenRequest,
  WrittenPage,
  RetireWrittenRequest,
  ConfirmRequest,
  MemoryChangeOutcome,
  EntitiesRequest,
  EntityPage,
  EntityNamesRequest,
  EntityNamesPage,
  CustomerAddresses,
  CustomerAddressesRequest,
  EntityRequest,
  Entity,
  OwnEntityRequest,
  ProfileRequest,
  Profile,
  CardRequest,
  Card,
} from "./memories.ts";
import type {
  WorkRequest,
  HandOverRequest,
  StaffActionOutcome,
  WorkOverview,
  SourceErasure,
  SourceErased,
  SourceRemoval,
  NewEvents,
  ObservedRoutinesRequest,
  ObservedRoutine,
  PersonErasure,
  WriterErasure,
  WriterErased,
  SharedPersonErasure,
  ErasureLookup,
  ErasureStatus,
} from "./ops.ts";
import type {
  RecallRequest,
  Pack,
  RecallOutcome,
  FindRequest,
  Finding,
  CounterpartsRequest,
  Counterparts,
  VectorsToPut,
  VectorSearch,
  VectorsFound,
} from "./recall.ts";
import type {
  SkillListRequest,
  SkillList,
  SkillSelectionRequest,
  SkillSelection,
  ProposalRequest,
  ProposalsRequest,
  SkillProposal,
  ProposalSettle,
} from "./skills.ts";
import type {
  BookmarkRequest,
  SourceBookmark,
  NewSource,
  AddedVersion,
  ReadersChange,
  NewInstructions,
  AddedInstructions,
  VersionRequest,
  SourceVersion,
  ChangeRequest,
  CurrentRequest,
  SourceVersionRef,
  SourceId,
  KeyState,
  SourceListRequest,
  SourceList,
  RepeatedSourcesRequest,
  RepeatedSource,
  AboutListRequest,
  AboutList,
  VersionListRequest,
  VersionList,
  ReadableRequest,
  Reader,
  ExportRequest,
  ExportStatus,
  ExportFileRequest,
  OwnExportStart,
  OwnExportRequest,
  OwnExportFileRequest,
  RestoreStatus,
} from "./sources.ts";

/** The Brain, as its host calls it. */
export interface Brain {
  /** Check or set a bookmark in the person's own store. */
  bookmark: (request: BookmarkRequest) => Promise<SourceBookmark | null>;
  /**
   * Adds the change `source.change` to `source.source` as a version with
   * this text, readable as its access says, and makes it the source's
   * current one. In this order: a change added before answers with the
   * version it made, whatever was added since, and is refused with other
   * text, readers or upload consent. A new change with the same text and
   * readers as the current version is that version. An add is safe to repeat
   * after a lost reply or a crash. With receipt, include
   * the version's stored time, or its first consent time for an upload
   * requesting extraction, for a repeatable audit event. A plain
   * version reference can be passed directly to a read.
   */
  addSource: (
    source: NewSource,
    options?: { receipt: true }
  ) => Promise<AddedVersion & { addedAt?: Date }>;
  /**
   * Gives `source` other readers (`change.access`): a new version with the
   * text of its current one, added as `addSource` adds one, in one
   * transaction. So narrowing takes effect at once for everything the
   * Brain answers, history and what was drawn from it included: a reader
   * reads a version only while among its readers and the current one's.
   * The producer never reads back the text it takes away. A change added
   * before answers with the version it made, whatever came since; readers
   * the current version already has answer with it, writing nothing; a
   * version added meanwhile is read again, so text is never taken back.
   * Null for a source with no current version. Access a store may not
   * keep is refused as an add's is.
   *
   * With `extract`, adding readers copies a compatible completed document
   * extraction with fresh ids and readers, or queues a fresh read (including
   * for batched evidence and revocable sources). Without it, only a pending
   * read supplies instructions. With neither, nothing is copied or queued.
   * Narrowing keeps completed memories on their original version, including
   * confirmations. Changing readers never replays a completed thread message.
   *
   * With `narrowOnly`, the new version's readers are only those of
   * `change.access` the current version has too, as of the transaction
   * that writes it (none when it has none of them), and nothing is drawn:
   * a change that can only take readers away, for a producer whose text
   * for the new readers isn't read yet. A reader it would add is given
   * the source only with the text it was added for, by the add of it.
   */
  changeReaders: (change: ReadersChange) => Promise<AddedVersion | null>;
  /**
   * Adds a version of an instruction file as `addSource` adds a source,
   * with the same versions, change keys and safe repeats, but kept whole:
   * never cut into chunks or indexed, so recall never returns it. The
   * shared store refuses one only one person may read (`owner`): it is
   * kept in that person's own store alone. With `after`, only over that
   * current version (null: none yet), checked in the writing transaction:
   * otherwise refused with `staleVersion`, nothing written; a change it
   * has answers with its version first. Answers when that version was
   * added too, so a repeat answers the time the first try made.
   */
  addInstructions: (source: NewInstructions) => Promise<AddedInstructions>;
  /**
   * A pack of what the reader may read for the question, within its
   * budget. Two ways search at once, each among the passages of the
   * versions the reader may read: words (those holding the question's
   * telling words in any of their forms, best first: more of them, then
   * more of its commonest words, the stop words of English, Dutch, German,
   * French and Spanish, then more of them as asked, then newer, then
   * shorter; passages holding only its commonest words after them, and only
   * when the others are fewer than the limit), and exact (for each of its
   * IDs and quoted phrases, the passages holding it as written, in
   * the words way's order, then newer, then shorter). Given the question's
   * vector (`meaning`), a third: the passages whose vectors of that model
   * and build are nearest it (as `searchVectors`, at most `recallLimit`),
   * of those at least its `floor` near; none when the store holds no
   * vectors of that build or the vector has other dimensions than
   * theirs, so a vector never fails a recall. The
   * lists are fused by rank and packed to the budget: each passage's best
   * part first, then whole passages. Meaning never makes a word found:
   * what was not found is the words way's and the exact way's alone.
   *
   * The versions searched are the current ones; as of a moment, each
   * source's version current then, only if the reader is among that
   * version's readers and among the current version's now (as
   * `readVersion`): so narrowing a source hides its past from recall too.
   * As of a moment, never by meaning, whatever vector is given: vectors
   * are kept for current versions only.
   * Nothing in a pack (its items, their order, what was not found, being
   * cut short) depends on what the reader may not read.
   */
  recall: (request: RecallRequest) => Promise<Pack>;
  /** Count a pack the host made from one or more finds. Shared store only. */
  noteRecallOutcome: (outcome: RecallOutcome) => Promise<void>;
  /**
   * What `recall` finds before packing: the requested lists (`only`) with
   * what they are ordered by (`Finding`). A host recalling from several
   * stores asks each, with the same request, and packs them together
   * (across.ts `packAcross`): `recall` is that, over this store alone.
   */
  find: (request: FindRequest) => Promise<Finding>;
  /** Recheck a batch of name witnesses and read their current scalar facts. */
  counterparts: (request: CounterpartsRequest) => Promise<Counterparts>;
  /**
   * A version of a source, current or history, whole as it was added, for
   * a reader among that version's readers and the source's current
   * version's, with the groups the host counts them in now: `null` when
   * there is none or they may not, alike. So narrowing a source's readers
   * hides its history from those taken off.
   */
  readVersion: (request: VersionRequest) => Promise<SourceVersion | null>;
  /**
   * The version the change `change` of `source` made, by the rule
   * `readVersion` reads by: `null` when it made none, or the reader may
   * not read it, alike. Answers a number alone, never text: for a caller
   * whose reply to an add was lost, to learn whether the change landed
   * without sending it again.
   */
  changeVersion: (request: ChangeRequest) => Promise<number | null>;
  /**
   * The current version of each source asked for, whole, in the order
   * asked, leaving out alike each that doesn't exist and each whose
   * current version the reader may not read.
   */
  readCurrent: (request: CurrentRequest) => Promise<SourceVersion[]>;
  /** Current, readable versions in request order, without reading files. */
  currentVersionRefs: (request: CurrentRequest) => Promise<SourceVersionRef[]>;
  /**
   * What this store has of the key `source`, whoever may read it: `erased`
   * when an erasure closed it, `held` when a version of it is kept
   * (current or history) or it was removed (`removeSources`), `free` when
   * it was never given it. For the host
   * only, before it keeps a source in another store (one person's own):
   * a key lives in one store. A person's own store erased whole holds
   * nothing: `free`.
   */
  keyState: (source: SourceId) => Promise<KeyState>;
  /** Readable current skill metadata, newest first. */
  listSkillCards: (request: SkillListRequest) => Promise<SkillList>;
  /** Highest scoring eligible skills, after same-name overrides. */
  selectSkillCards: (request: SkillSelectionRequest) => Promise<SkillSelection>;
  /**
   * The sources whose current version the reader may read, among those
   * whose key starts with one of the prefixes asked: newest first by when
   * their current version was added, then by key, a page at a time. Each
   * counts only the versions the reader may read. What they may not read,
   * and what an erasure hid, is left out of everything a listing answers,
   * its order, its counts and whether more follow, as if it didn't exist.
   */
  listSources: (request: SourceListRequest) => Promise<SourceList>;
  /** One read of repeated personal requests, paged even within a large group. */
  repeatedSources: (request: RepeatedSourcesRequest) => Promise<
    Disposable & {
      next: () => Promise<RepeatedSource[]>;
    }
  >;
  /**
   * The sources whose current version the reader may read and is about
   * what was asked (`AboutListRequest`): latest or earliest first by the
   * time it is about, then by key, a page at a time. Only a person's own store keeps
   * such facts. What they may not read, and what an erasure hid, is left
   * out, as `listSources` leaves it.
   */
  listAbout: (request: AboutListRequest) => Promise<AboutList>;
  /**
   * The versions of a source the reader may read (as `readVersion`
   * answers them: only while they may read its current version), newest
   * first, a page at a time; none, alike, for a source that doesn't
   * exist and one they may not read.
   */
  listVersions: (request: VersionListRequest) => Promise<VersionList>;
  /**
   * Of the versions asked for, those the reader may read now, as
   * `readVersion` decides it, in the order asked and each once, without
   * reading their text: what a host checks before it sends again what it
   * once read (a chat's earlier recall). Each left out alike, whether it
   * doesn't exist, was erased, or the reader may not read it.
   */
  readableVersions: (
    request: ReadableRequest
  ) => Promise<CheckedPin<SourceVersionRef>[]>;
  /** Validates local pins only. Upstream revocable sources always need a live check. */
  accessEpoch: (reader: Reader) => Promise<string>;
  /**
   * One tick of the host's clock, at `at`, the host's time now. First it
   * deletes one batch of what erasures hid and haven't deleted yet. Then
   * it removes one batch of what adds that never finished left (files no
   * version holds, once past the time an add takes). Then it repacks a few
   * blocks of vector codes that hold removed ones, and takes a step of
   * keeping the vectors to the host's embedding model (`embedders.model`):
   * versions still to embed onto the queue, a replaced build's vectors
   * removed. Then it works the queue: runs what is due, a few at a time,
   * asking `ask` for the model calls it makes and `embedders` for vectors,
   * and returns once what it started has ended and nothing more is due,
   * or its time to start more is up. `ask`, `embedders` and `handOvers`
   * (the host's side of hand-overs) are used only while this call is open.
   * A second tick at the same time shares the same limits and claims
   * nothing the first has under way.
   */
  work: (request: WorkRequest) => Promise<void>;
  /**
   * Puts each source on the work queue to be handed over (above), in
   * place of one of its hand-overs still waiting or parked. What the item
   * adds is whatever the host's `HandOvers.handOver` adds when it runs:
   * so putting a source on twice, or late, adds nothing twice and nothing
   * stale. The shared store's alone: a person's own store refuses it.
   */
  handOver: (request: HandOverRequest) => Promise<void>;
  /**
   * Starts the rebuild for the host's model again: every current version
   * with chunks it hasn't embedded goes on the queue again, those parked
   * for good among them, over the next ticks, and the passages it couldn't
   * embed are tried again. For staff: after the embedders were broken long
   * enough for items to park. Codes already there stay. During a walk, it
   * starts the walk over. `nothing` while no model was seen; `unavailable`,
   * changing nothing, while the store reads its erasure ledger.
   */
  reembed: () => Promise<StaffActionOutcome>;
  /** The queue, as staff see it. */
  workOverview: () => Promise<WorkOverview>;
  /**
   * Puts the parked item `id` back in the queue, due at once with its
   * attempts reset; its parks are kept, so one parked for good that fails
   * again is parked for good again. `nothing` when no item `id` is
   * parked; `unavailable`, changing nothing, while the store reads its
   * erasure ledger.
   */
  requeueWork: (id: number) => Promise<StaffActionOutcome>;
  /**
   * Starts a rebuild of the word indexes from every chunk's text, which
   * the tick works a batch at a time while recall goes on. `nothing` when
   * one is under way already, which goes on as it is; `unavailable`,
   * changing nothing, while the store reads its erasure ledger.
   */
  rebuildWords: () => Promise<StaffActionOutcome>;
  /**
   * Keeps each vector as the codes of its chunk for `model`, readable as
   * the chunk's version is. A chunk that is not of a current version is
   * left out, so a late put never brings back what a newer version
   * replaced. Codes are written once per chunk and model name: a chunk
   * that already holds codes for the model keeps them, so a put is safe
   * to repeat, and a wrong vector stays until the chunk's next version,
   * so a model's every build needs a name of its own. Refused when the
   * model's name is known with another centre. For the Brain's own work
   * queue (GRA-1768): the host has no way to it.
   */
  putVectors: (request: VectorsToPut) => Promise<void>;
  /**
   * The chunks of current versions the reader may read whose codes for
   * the model are nearest the vector, nearest first, none for a model
   * with no codes: an exact 1-bit scan of every such code, then the
   * nearest candidates re-scored by cosine, so a chunk near the top by
   * cosine whose 1-bit code is not among the candidates is missed. For
   * recall (GRA-1769): the host has no way to it.
   */
  searchVectors: (request: VectorSearch) => Promise<VectorsFound>;
  /**
   * Repacks one block of codes that holds removed ones, dropping them for
   * good: true when more are left. Harmless to run at any time or twice;
   * the store's own tick repacks a few blocks each time (`work`), and an
   * erasure repacks each block it removed codes from.
   */
  repackVectors: () => Promise<boolean>;
  /**
   * Erases a source for good: every version, its chunks and their words,
   * vector codes, change keys and queued work, the memories drawn from it
   * (hidden at once, deleted with their version) with any entity no other
   * memory mentions, and its files once no version holds them (the
   * sweep). Returns once the erasure is in the
   * ledger and nothing of the source is found or read any more; what is
   * left to delete, the store's tick finishes. The source's key is closed:
   * an add to it is refused from then on. Every source added in the key
   * as its group (`NewSource.group`) is erased with it, in the same one
   * entry. Once a key an add named as a group is erased, every key under
   * it (`<group>/…`) is refused and answers `erased` (`keyState`), named
   * in the group or not; a key no add named as a group closes alone, so
   * `upload:1` erased leaves `upload:1/x` free. Never an erasure by
   * prefix: what is erased is the key and its group's members. Safe to
   * repeat. The shared store answers nothing, alike whether the source
   * held anything; a person's own store, whose caller acts for that
   * person, answers how many sources the erasure covered, the same each
   * time it is repeated (`SourceErased`).
   */
  eraseSource: (request: SourceErasure) => Promise<SourceErased | undefined>;
  /**
   * Takes sources out of use for good and keeps their history (removal.ts),
   * up to `removalsMax` at once, all in one transaction: from when it
   * returns, nothing of them is found, listed or read by anyone, history
   * and memories drawn from them included, and nothing new is drawn from
   * them. Their versions, memories and files stay, and nothing is written
   * to the ledger. Each key is closed: an add to it, a retry of an earlier
   * change included, is refused (`removedSource`), and nothing puts it
   * back in use. A personal export holding one expires. A company export
   * holds them removed and a restore brings them back so.
   * `eraseSource` still erases one for good. Covers each key's
   * own source alone, never a group's members. Safe to repeat, and
   * answers alike whatever there was.
   */
  removeSources: (request: SourceRemoval) => Promise<void>;
  /**
   * Keeps events (events.ts), each once by its key and team: a repeat adds
   * nothing. One dated later than now is kept as of now, and one already
   * older than `eventsKeptMs`, or under a tag an erasure closed, is not
   * kept. Under another `keyId` than last time, every event and closed person tag
   * is deleted first. Nothing reads them back: no
   * member answers an event, so they are never in a recall, an export or
   * a figure about one person. The shared store's alone: a person's own
   * store refuses them.
   */
  addEvents: (request: NewEvents) => Promise<void>;
  /** Deletes expired events and returns the host's last retirement cursor, or null to start. */
  expireEvents: () => Promise<string | null>;
  /**
   * Clears and permanently closes these groups. A sweep records its next
   * cursor (null at the end). An immediate deletion leaves it alone.
   */
  retireEventTeams: (teams: string[], next?: string | null) => Promise<void>;
  /**
   * The routines seen in each team's events now (routines-observed.ts):
   * sequences completed in a single task by at least `minPeople`
   * distinct people (five by default). A gap over four hours between rounded-down hour
   * buckets starts a new task, as does a change of known item. Consecutive
   * repeats collapse into one step. The search limits length, loops and
   * branches and omits teams exceeding its working memory budget. Worked
   * out at each call from the events there are, never kept: one resting
   * on fewer people since (an erasure, an expiry) is gone at the next.
   * The shared store's alone.
   */
  observedRoutines: (
    request?: ObservedRoutinesRequest
  ) => Promise<ObservedRoutine[]>;
  /**
   * Erases `person`'s own store whole, the one place what only they may
   * read is kept: everything it holds, and from then on every call is
   * refused, also after a restore of its storage. Safe to repeat. A
   * person's own store alone, and only for that person: the shared store
   * holds nothing only one person may read (it refuses such an add), so it
   * refuses this.
   */
  erasePerson: (request: PersonErasure) => Promise<void>;
  /**
   * Erases every memory `writer` wrote (its lineage is the writer's),
   * learned up to now, retired ones too, as `eraseSource` erases a source:
   * recorded in the ledger and hidden from every read at once, deleted by
   * the tick if not by the call, with every name, entity, link and
   * confirmation that rests on them alone; a restore of an older copy or
   * of an export can't bring them back. Nothing else is touched: no
   * source, and no memory of anyone else, on the same entity or not. The
   * writer isn't closed: what it adds afterwards is new and kept. Answers
   * when it was recorded and how many memories it covered
   * (`WriterErased`); repeated with the same change, the same again and
   * nothing more erased, also after a restart or a restore, so a retry's
   * answer is the first one's. Another change is another erasure. Returns only
   * once the erasure is in the ledger: one that throws must be repeated.
   * The shared store's alone: a person's own store refuses.
   */
  eraseWriter: (request: WriterErasure) => Promise<WriterErased>;
  /** The last erasure stamp, zero before the first. Shared store only. */
  writerEpoch: (writer: string) => Promise<number>;
  /**
   * Erases from the shared store what it derived about `person`, and what
   * is in their own word, for an erasure of the person (erasure.ts
   * `erasePersonShared`, people.ts): every memory whose speaker is them;
   * on an entity of kind `person` holding one of `identifiers`, or a card
   * identified exclusively by those identifiers,
   * every memory about it or relating to it, so it goes whole with its
   * names; on any other entity holding one of them, that identifier alone.
   * Hidden from every read at once, recorded in the ledger, deleted by the
   * tick if not by the call. Their confirmations stand, the confirmer
   * replaced by `erasedConfirmer`; every export started before it is
   * stale, when it changed anything. Their identifiers stay closed: a
   * write leaves one out and writes the rest, answering as for an
   * identifier held nowhere; what is drawn from a source (extraction, a
   * write resting on a version) also leaves out a person's card holding
   * one, with what is about it or relates to it, and their word. A restore
   * of an export (`startRestore`), before it writes any line and again on
   * every start, closes each matching card using the same rule, and
   * then passes over every line about it or relating to it, whichever
   * comes first, and every line in their word; another entity only loses
   * the identifier. Closed for good: nothing opens one again, also once
   * the host gives the address to someone else. The sources stay. Safe
   * to repeat: the same person is the same erasure, its identifiers those
   * of its first call. Refused while a restore runs (`restoringNow`), to
   * be asked again once it is through or given up; not held by one that
   * failed.
   * Returns only once its entry is in the ledger: one that throws must be
   * repeated. The shared store's alone: a person's own store refuses.
   */
  erasePersonShared: (request: SharedPersonErasure) => Promise<void>;
  /**
   * Whether a source was erased, from the store's record of its ledger
   * alone (`ErasureStatus`). For staff, who name what a client
   * gave them: it reads nothing but that record, so what was never erased
   * answers as what never existed. The shared store's alone: a person's
   * own store refuses, as it does `handOver` (staff's lookup reads a
   * person's own erasure from core's record of it, never from their store).
   */
  erasureStatus: (request: ErasureLookup) => Promise<ErasureStatus>;
  /**
   * Starts an export of the company's Brain for `deployment`, written by
   * the queue a part a run as files in the store's part of the bucket
   * (exports.ts): what the store holds as it starts, every version a group
   * may read, with its readers, current or history. While one is being
   * written, it answers with that one. A person's own store refuses.
   */
  startExport: (deployment: string) => Promise<{ id: string }>;
  /** Where an export is: null when there is none. */
  exportStatus: (request: ExportRequest) => Promise<ExportStatus | null>;
  /**
   * A file of a done export, as written: null for any other, alike, and
   * for one the ledger made stale.
   */
  exportFile: (request: ExportFileRequest) => Promise<string | null>;
  /**
   * Starts an export of what `person`'s own store holds, which only they
   * may read, by the company's rules (above), in their store's part of
   * the bucket: their sources and versions, memories, the entities and
   * names those give, confirmations, extraction marks and change keys.
   * Only their own store takes it, and only for them; erasing them deletes
   * it. While one is being written, it answers with that one. Nothing
   * restores it.
   */
  startOwnExport: (request: OwnExportStart) => Promise<{ id: string }>;
  /**
   * The export `person`'s own store shows them: their most recent one,
   * whatever came of it; null when there is none or the store was erased.
   * Only their own store answers, and only them.
   */
  ownExport: (request: OwnExportRequest) => Promise<ExportStatus | null>;
  /**
   * A file of `person`'s own done export, as `exportFile`: null for any
   * other, alike. Only their own store answers, and only them.
   */
  ownExportFile: (request: OwnExportFileRequest) => Promise<string | null>;
  /**
   * Puts a draft of a skill for `person` on their own store's queue
   * (skill-proposals.ts): the host's model writes it from the current
   * versions of the sources the host picks as it runs, as that person
   * reads them, once per key, open or settled. Only their own store takes
   * it, and only for them.
   */
  proposeSkill: (request: ProposalRequest) => Promise<void>;
  /**
   * The reader's open skill proposals, each only while every version it
   * rests on is still current and theirs to read. Only their own store
   * answers them; the shared store answers none.
   */
  skillProposals: (request: ProposalsRequest) => Promise<SkillProposal[]>;
  /**
   * Settles the exact open draft in its owner's store, returning the new
   * version for acceptance or null for dismissal. Refuses a stale draft.
   */
  settleSkillProposal: (
    request: ProposalSettle
  ) => Promise<AddedVersion | null>;
  /**
   * Starts restoring the company export `id` of `deployment` from the
   * bucket into this shared store, which must hold no version: a part a
   * run of the queue, every part checked against the manifest before any
   * is written, and each version left out when the erasure ledger names
   * it. Nothing is added to the store while it runs. Answers with the
   * restore of that export when one was started already; a failed one
   * starts again.
   */
  startRestore: (id: string, deployment: string) => Promise<RestoreStatus>;
  /**
   * Whether a restore of the company export `id` of `deployment` may start
   * now, starting nothing: throws as `startRestore` refuses. So the host
   * can prepare the store first.
   */
  checkRestore: (id: string, deployment: string) => Promise<void>;
  /** Where the restore of export `id` is: null when none was started. */
  restoreStatus: (id: string) => Promise<RestoreStatus | null>;
  /**
   * Adds memories and the entities they name, in one transaction, all
   * readable by `access` (above). Each entity is the known `id` (as
   * `reader` may see it), else the first of its kind holding one of its
   * identifiers by a memory with exactly `access`'s readers, else new. Each
   * memory of a one-value attribute ends the current one of its lineage
   * about the same entity and attribute (a source's: one from an earlier
   * version, or the same; a writer's: one added before); one from an
   * earlier version than a memory already there is kept, as history from
   * the start. Refused, adding nothing, when an entity key is unknown or
   * unmentioned, an attribute isn't its kind's, a relation lacks its
   * object or names one of another kind, a value is missing or given to a
   * relation, a source version isn't one this store holds (erased ones
   * included), a person's own store is given anyone else's readers, or the
   * change was added before with other memories, or a memory names in
   * `replaces` one it may not: one that isn't of its own lineage, about
   * its entity (which it names by id or as the store's own), of its
   * readers, and readable by the add's `reader` (which `replaces` needs),
   * all refused alike, as one there isn't, judged on the add as asked,
   * before anything below is left out of it. An identifier a person's
   * erasure closed is left out (`erasePersonShared`); when the add is
   * drawn from a source, so is that person's card with what is about it
   * or relates to it, which the answer then doesn't name. The same change
   * again answers what it added.
   */
  addMemories: (memories: NewMemories) => Promise<AddedMemories>;
  /**
   * A page of the memories about an entity the reader may read
   * (`MemoriesRead`).
   *
   * Pages of one read are read at one moment: a memory write after the
   * first page (an add, a confirmation, a retire, an extraction mark) is on
   * none of its later pages, and nothing is repeated, skipped or shown
   * current that was ended, while who may read the sources is unchanged.
   * Who may read a source is not held to that moment: a change to it
   * applies at once, so a page after it can repeat an item or skip one.
   * Dedupe pages by id. Nothing the reader may not read is ever returned.
   */
  readMemories: (request: MemoriesRequest) => Promise<MemoriesRead>;
  /**
   * The contested facts the reader may read, those of the entity given or
   * any: never one only memories hidden from the reader would contest.
   *
   * Pages of one read are read at one moment: a memory write after the
   * first page (an add, a confirmation, a retire, an extraction mark) is on
   * none of its later pages, and nothing is repeated, skipped or shown
   * current that was ended, while who may read the sources is unchanged.
   * Who may read a source is not held to that moment: a change to it
   * applies at once, so a page after it can repeat an item or skip one.
   * Dedupe pages by id. Nothing the reader may not read is ever returned.
   */
  listContested: (request: ContestedRequest) => Promise<ContestedPage>;
  /**
   * A page of what a version of a source changed, as the reader sees it
   * (`VersionChange`); null alike when the version doesn't exist, when
   * they may not read it or its source's current version, and when an
   * erasure hides it, as `readVersion` answers.
   *
   * Pages of one read are read at one moment, as `readMemories`' are: a
   * memory write after the first page is on none of its later pages,
   * while who may read the sources is unchanged. Dedupe pages by id.
   * Nothing the reader may not read is ever returned.
   */
  readVersionChange: (
    request: VersionChangeRequest
  ) => Promise<VersionChange | null>;
  /**
   * Of the memories asked for, by id, those the reader may read now (as
   * `readMemories` decides who may read one) and their writer has not
   * retired, in the order asked and each once: what a host checks before
   * it sends again a memory it once recalled (a chat's earlier recall).
   * Each left out alike, whether it doesn't exist, was erased, rests on a
   * version the reader may no longer read, or was retired. One ended by a
   * newer memory of its lineage, or whose time is over, stays: as a
   * source's older version stays readable once a newer one is added.
   * With `about`, one about another entity now is left out too, and one
   * retired is answered only as history of that entity. Each with
   * what it rests on, the entities it is about and
   * relates to now, and the name it gave its subject (`ReadableMemory`).
   * A pinned placement is returned in the requested ids only while both
   * resolve to those cards.
   */
  readableMemories: (
    request: ReadableMemoriesRequest
  ) => Promise<CheckedPin<ReadableMemory>[]>;
  /**
   * Of the keys and memories asked, those an erasure took for good, as
   * the erasure ledger alone says it, whoever may read them, in the order
   * asked and each placement once: a key as `keyState` answers `erased`; a memory
   * whose source's key is so erased, whose writer was erased after the
   * store learned it (`eraseWriter`), or that a person's erasure takes
   * (`erasePersonShared`): in that person's word, or about or relating to
   * an entity it closed (their card). Never a retired memory, a key whose
   * readers only changed, nor a memory only because the store doesn't
   * hold it now: a lost storage, until a restore puts it back, lacks what
   * was never erased. For the host only, which asks of what it once read
   * itself, to replace what a chat showed of it. Ids alone, never text or
   * readers. A person's own store erased whole answers all of it; a store
   * restoring an export refuses (`restoringNow`).
   */
  erasedOf: (request: ErasedRequest) => Promise<Erased>;
  /**
   * Retires one of the writer's own memories (its lineage is the writer's,
   * `RetireRequest`) that the reader may read and that is not retired:
   * current, or ended by a newer one of the writer's. It stops being
   * current from now on, or can never become current again, and stays as
   * history. It no longer ends older memories, which may become current
   * again unless retired too. Answers when it was retired and by which
   * change, as recorded (`RetiredMemory`): one this writer already retired
   * answers that same time and change again, whatever change the call
   * names, and changes nothing, so a retry never reads as not found nor
   * gets a new time, and a call that didn't retire it can tell by the
   * change.
   * Null alike when there is no such memory, when it is another writer's
   * (retired or not), when the reader may not read it, and when it
   * expired before it was retired, unless the call is an undo of its save
   * (`RetireRequest.undo`), which retires it whatever its dates: nothing
   * tells another writer's memory
   * from one there isn't. One this writer retired that expired afterwards
   * still answers its time on a repeat.
   */
  retireMemory: (request: RetireRequest) => Promise<RetiredMemory | null>;
  /**
   * A page of what `writer` wrote (its lineage is the writer's) and hasn't
   * retired, by when it was learned: each with who may read it and when
   * it was learned, and the memory itself only where the reader may read
   * it now; of any other, nothing of what it says. Never one an erasure
   * hides. For the host only, for a person listing their own word
   * (core's shares of a memory), the writer and the reader both that
   * person, as the host verified them: the store can't tell.
   */
  listWritten: (request: WrittenRequest) => Promise<WrittenPage>;
  /**
   * Retires one of `writer`'s own memories whoever may read it, as
   * `retireMemory` retires one, expired or not: its writer taking back
   * their own word, which removes and reads nothing. Answers when and by
   * which change (`RetiredMemory`), the same again for one this writer
   * retired before. Null alike for no such memory, another writer's, and
   * one an erasure hides. For the host only, the writer as the host
   * verified them.
   */
  retireWritten: (
    request: RetireWrittenRequest
  ) => Promise<RetiredMemory | null>;
  /**
   * The reader settles a fact sources disagree on: confirms a current
   * memory they may read, over the current memories of other lineages
   * they may read that say something else of the same entity and
   * attribute: recorded as the reader's own word, and read first among
   * them by a reader who may read the memory and each one it was
   * confirmed over, and no current rival besides. A repeat by the same
   * person over the same rivals records nothing new. `nothing` for a
   * memory no current memory they may read contests (a saved memory is
   * taken as correct, so there is nothing to confirm), unless it is a
   * `correction` of theirs: their own word, confirmed as it is saved.
   */
  confirmMemory: (request: ConfirmRequest) => Promise<MemoryChangeOutcome>;
  /**
   * The entities the reader may see that match, in the order of the first
   * memory they may read that mentions each.
   *
   * Pages of one read are read at one moment: a memory write after the
   * first page (an add, a confirmation, a retire, an extraction mark) is on
   * none of its later pages, and nothing is repeated, skipped or shown
   * current that was ended, while who may read the sources is unchanged.
   * Who may read a source is not held to that moment: a change to it
   * applies at once, so a page after it can repeat an item or skip one.
   * Dedupe pages by entity id. Nothing the reader may not read is ever returned.
   */
  findEntities: (request: EntitiesRequest) => Promise<EntityPage>;
  /**
   * A page of the names and identifiers of an entity the reader may see
   * (`EntityNamesPage`).
   *
   * Pages of one read are read at one moment: a memory write after the
   * first page (an add, a confirmation, a retire, an extraction mark) is on
   * none of its later pages, and nothing is repeated, skipped or shown
   * current that was ended, while who may read the sources is unchanged.
   * Who may read a source is not held to that moment: a change to it
   * applies at once, so a page after it can repeat an item or skip one.
   * Dedupe pages by type and value. Nothing the reader may not read is ever returned.
   */
  readEntityNames: (request: EntityNamesRequest) => Promise<EntityNamesPage>;
  /**
   * Of the entities asked for, the customers the reader may see, each with
   * the addresses `readEntityNames` gives them, all read at one moment.
   */
  customerAddresses: (
    request: CustomerAddressesRequest
  ) => Promise<CustomerAddresses[]>;
  /** An entity, if the reader may see it; null alike when there is none. */
  readEntity: (request: EntityRequest) => Promise<Entity | null>;
  /**
   * The id of the reader's own entity ("The store's own entity"), in their
   * own store; null until an add names it, and once the store is erased
   * whole. Only for that store's person; the shared store refuses.
   */
  ownEntity: (request: OwnEntityRequest) => Promise<EntityId | null>;
  /**
   * The reader's profile (`Profile`), in their own store, built now: empty
   * while they have no own entity, and once the store is erased whole.
   * Only for that store's person; the shared store refuses.
   */
  readProfile: (request: ProfileRequest) => Promise<Profile>;
  /**
   * An entity's card as the reader sees it (`Card`), built now from the
   * memories they may read: null when they may see no such entity, alike
   * for one nobody holds; with `asOf`, null too when no memory they may
   * read mentioned it by then.
   */
  readCard: (request: CardRequest) => Promise<Card | null>;
}

/** The shared store's name: everything readable by more than one person. */
const storeName = "brain";

/** What a person's own store's name starts with; the rest is their id. */
const personalPrefix = "person:";

/** Whose a store is, by its name: shared, one person's own, or unknown. */
export type StoreKind =
  | { kind: "shared" }
  | { kind: "person"; person: string }
  | { kind: "unknown" };

/**
 * Whose the store named `name` is. A name is all a store knows of itself
 * (store.ts), so this is the one rule of which store is whose, and it
 * fails closed: exactly `brain` is the shared store; `person:` followed
 * by a well-formed id is that person's own store; any other name (a
 * different case, a space, another separator, an id that isn't one), or
 * no name at all (an id not made from a name), is no one's, and refuses
 * every call. So a mistyped name never makes a second shared store,
 * sharing the shared store's part of the bucket, nor keeps private
 * content where it isn't guarded.
 */
export const storeKindOf = (name: string | undefined): StoreKind => {
  if (name === storeName) {
    return { kind: "shared" };
  }
  if (name === undefined || !name.startsWith(personalPrefix)) {
    return { kind: "unknown" };
  }
  const person = principalSchema.safeParse(name.slice(personalPrefix.length));
  return person.success
    ? { kind: "person", person: person.data }
    : { kind: "unknown" };
};

/**
 * The Brain's shared store, in `store`, the host's namespace of
 * `BrainStore`, in the jurisdiction the host keeps its objects in: what
 * more than one person may read.
 */
export const brainOf = <T extends Brain>(store: {
  getByName: (name: string) => T;
}): T => store.getByName(storeName);

/**
 * `person`'s own store, in `store` as `brainOf`'s: what only they may
 * read. It answers them alone and keeps nothing anyone else may read
 * (store.ts). For the host only, with the person it has just verified:
 * whoever names it reaches that person's own content.
 */
export const personalBrainOf = (
  store: { getByName: (name: string) => Brain },
  person: string
): Brain =>
  store.getByName(`${personalPrefix}${principalSchema.parse(person)}`);

export type { WorkPriority } from "./common.ts";
export {
  readerGroupsMax,
  principalMaxLength,
  readableCheckMax,
  principalSchema,
  workPriorities,
  refusalPrefix,
} from "./common.ts";
export type {
  KeyState,
  SourceId,
  Access,
  Speaker,
  Extract,
  NewSource,
  ReadersChange,
  NewInstructions,
  Reader,
  PersonReader,
  SourceVersionRef,
  AddedInstructions,
  AddedVersion,
  VersionRequest,
  ChangeRequest,
  BookmarkRequest,
  SourceBookmark,
  CurrentRequest,
  SourceListRequest,
  ListedSource,
  SourceList,
  RepeatedSource,
  RepeatedSourcesRequest,
  AboutListRequest,
  ListedAbout,
  AboutList,
  VersionListRequest,
  ListedVersion,
  VersionList,
  ReadableRequest,
  SourceVersion,
  ExportRequest,
  ExportFileRequest,
  OwnExportRequest,
  OwnExportStart,
  OwnExportFileRequest,
  ExportStatus,
  RestoreStatus,
} from "./sources.ts";
export {
  sourceTextMaxBytes,
  erasedSource,
  removedSource,
  changeTaken,
  changeReused,
  storeErased,
  onlyInOwnStore,
  staleVersion,
  staleWriter,
  currentReadMax,
  sourceIdSchema,
  changeKeySchema,
  versionSchema,
  accessSchema,
  speakerSchema,
  extractSchema,
  fitsSourceText,
  isSourceText,
  sourceTitleSchema,
  evidenceWeekSchema,
  newSourceSchema,
  readersChangeSchema,
  instructionsTextSchema,
  newInstructionsSchema,
  readerSchema,
  personReaderSchema,
  listPrefixesMax,
  versionRequestSchema,
  changeRequestSchema,
  bookmarkRequestSchema,
  currentRequestSchema,
  currentRefsRequestSchema,
  listPageMax,
  openingMaxLength,
  sourceListRequestSchema,
  repeatedSourcesSchema,
  aboutListRequestSchema,
  versionListRequestSchema,
  readableRequestSchema,
  restoringNow,
  storeUnsupported,
  wholeKeyPrefixes,
  isWholeKey,
  deploymentSchema,
  exportIdSchema,
  exportRequestSchema,
  exportPartNameOf,
  exportPartOf,
  exportFileNameSchema,
  exportFileRequestSchema,
  ownExportRequestSchema,
  ownExportStartSchema,
  ownExportFileRequestSchema,
} from "./sources.ts";
export type {
  MemoryType,
  NewEntity,
  MemoryBasis,
  NewMemory,
  NewMemories,
  AddedMemories,
  Revision,
  Memory,
  MemoriesCursor,
  MemoriesRequest,
  MemoriesRead,
  ContestedCursor,
  ContestedRequest,
  ContestedPage,
  ContestedFact,
  VersionChangePart,
  VersionChangeCursor,
  VersionChangeRequest,
  ChangedMemory,
  ChangedEntity,
  VersionChange,
  ReadableMemoriesRequest,
  ReadableMemory,
  CheckedPin,
  ErasedMemory,
  ErasedRequest,
  Erased,
  RetireRequest,
  RetiredMemory,
  WrittenCursor,
  WrittenRequest,
  WrittenMemory,
  WrittenPage,
  RetireWrittenRequest,
  ConfirmRequest,
  EntitiesCursor,
  EntitiesRequest,
  EntityPage,
  EntityRequest,
  Entity,
  EntityName,
  EntityNamesCursor,
  EntityNamesRequest,
  EntityNamesPage,
  CustomerAddresses,
  CustomerAddressesRequest,
  MemoryChangeOutcome,
  ProfileRequest,
  Profile,
  OwnEntityRequest,
  CardRequest,
  CardAttribute,
  CardRelation,
  Card,
} from "./memories.ts";
export {
  attributeRuleOf,
  emptyVocabulary,
  isPersonsOwnWordOnly,
  memoryTypes,
  memoriesPerAddMax,
  quoteMaxLength,
  memoriesReadMax,
  erasedConfirmer,
  nameSchema,
  newEntitySchema,
  memoryBasisSchema,
  newMemorySchema,
  newMemoriesSchema,
  memoriesCursorSchema,
  memoriesRequestSchema,
  contestedCursorSchema,
  contestedRequestSchema,
  factSidesShown,
  versionChangeParts,
  versionChangeCursorSchema,
  versionChangeRequestSchema,
  readableMemoriesRequestSchema,
  erasedMemorySchema,
  erasedRequestSchema,
  retireRequestSchema,
  writtenCursorSchema,
  writtenRequestSchema,
  retireWrittenRequestSchema,
  confirmRequestSchema,
  entitiesCursorSchema,
  entitiesRequestSchema,
  entityRequestSchema,
  entityNamesCursorSchema,
  entityNamesRequestSchema,
  customerAddressesRequestSchema,
  profileRequestSchema,
  ownEntityRequestSchema,
  cardRequestSchema,
} from "./memories.ts";
export type {
  EmbedModel,
  WithoutMeaningReason,
  RecallRequest,
  RecallOutcome,
  FindRequest,
  SearchWay,
  WayCounts,
  RecallOverview,
  FoundBy,
  PackItem,
  Pack,
  FoundPassage,
  OrderedPassage,
  Finding,
  VectorModel,
  ChunkRef,
  VectorsToPut,
  VectorSearch,
  FoundChunk,
  VectorsFound,
  MemoryFoundBy,
  FoundMemory,
  PackMemory,
  PackContested,
  CounterpartsRequest,
  Counterparts,
} from "./recall.ts";
export {
  recallLimit,
  rankedSubjectsMax,
  exactCandidatesMax,
  embedModelSchema,
  vectorModelNameOf,
  vectorDimensionsMax,
  withoutMeaningReasons,
  recallRequestSchema,
  recallOutcomeSchema,
  findRequestSchema,
  searchWays,
  tokensOf,
  packItemTokens,
  vectorsPerPutMax,
  vectorSearchLimitMax,
  modelNameMaxLength,
  vectorModelSchema,
  chunkRefSchema,
  vectorsToPutSchema,
  vectorSearchSchema,
  packMemoryTokens,
  counterpartsRequestSchema,
} from "./recall.ts";
export type {
  SkillListRequest,
  SkillSelectionRequest,
  SkillSelection,
  IndexedSkill,
  SkillList,
  ProposalRequest,
  ProposalSources,
  ProposalsRequest,
  SkillProposal,
  ProposalSettle,
} from "./skills.ts";
export {
  skillListRequestSchema,
  skillSelectionRequestSchema,
  proposalKeySchema,
  proposalRequestSchema,
  proposalsRequestSchema,
  proposalBasisSchema,
  staleProposal,
  proposalSettleSchema,
} from "./skills.ts";
export type {
  ExtractionOverview,
  ModelRole,
  ModelRequest,
  ModelTrouble,
  ModelReply,
  AskModel,
  WorkErrorCode,
  WaitingWork,
  ParkedWork,
  WorkPause,
  OverdueWork,
  WorkOverview,
  StaffActionOutcome,
  ErasureCount,
  ErasuresOverview,
  EmbeddingOverview,
  EmbedRequest,
  EmbedReply,
  Embedders,
  HandOverPriority,
  HandOverRequest,
  HandOverRefusal,
  HandOverResult,
  HandOverAnswer,
  HandOvers,
  WorkRequest,
  StepFailure,
  ErasureReason,
  SourceErased,
  SourceErasure,
  SourceRemoval,
  NewEvent,
  NewEvents,
  ObservedRoutineStep,
  ObservedVariant,
  ObservedRoutinesRequest,
  ObservedRoutine,
  PersonEvents,
  PersonErasure,
  WriterErasure,
  WriterErased,
  ErasureLookup,
  ErasureStatus,
  SharedPersonErasure,
} from "./ops.ts";
export {
  modelRoles,
  contextTokensSchema,
  modelTimeoutMaxMs,
  modelWaitMaxSeconds,
  modelTroubles,
  modelReplySchema,
  workErrors,
  workErrorsParkedAtOnce,
  parkedListed,
  storeBytesMax,
  embedTextsMax,
  embedReplySchema,
  handOverPriorities,
  handOversMax,
  handOverRequestSchema,
  handOverRefusals,
  handOverResultSchema,
  handOversPerPage,
  handOverAnswerSchema,
  erasureReasons,
  sourceErasureSchema,
  removalsMax,
  sourceRemovalSchema,
  eventsKeptMs,
  eventsPerAddMax,
  retiredTeamsPerPage,
  newEventSchema,
  newEventsSchema,
  observedRoutinesRequestSchema,
  personEventsSchema,
  isInGroup,
  personErasureSchema,
  writerErasureSchema,
  erasureLookupSchema,
  sharedPersonErasureSchema,
  fileGraceMs,
  stillDeletingAtMostMs,
  stillDeleting,
  isStillDeleting,
  purposeMaxLength,
} from "./ops.ts";
