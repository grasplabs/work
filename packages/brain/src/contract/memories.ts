import type {
  EntityKind,
  AttributeRule,
  MemoryId,
  EntityId,
  MemoryAttribute,
} from "@grasp-os/shared/brain-code";
import {
  entityAttributes,
  memoryText,
  valueMaxLength,
  wellFormedString,
  entityIdSchema,
  entityKinds,
  namesPerEntityMax,
  identifierSchema,
  isPersonalAttribute,
  statementMaxLength,
  memoryIdSchema,
  recallBudgetSchema,
} from "@grasp-os/shared/brain-code";
import { z } from "zod";

import { foldForSearch } from "../words.ts";
import { principalSchema, readableCheckMax } from "./common.ts";
import {
  sourceIdSchema,
  versionSchema,
  speakerSchema,
  changeKeySchema,
  accessSchema,
  readerSchema,
  personReaderSchema,
} from "./sources.ts";
import type { SourceVersionRef, Speaker, SourceId, Access } from "./sources.ts";

// Memories and entities (memories.ts, entities.ts).
//
// A memory is a small dated statement drawn from a source or written by
// someone: what it is about (an entity, and an attribute from the fixed
// list of that entity's kind, `entityAttributes`), its two clocks (when it
// was true in the world: `validFrom`, `validUntil`; when the Brain
// learned it: `learnedAt`, and stopped believing it: `endedAt`), the quote
// it rests on and the source version it came from, whose word it is
// (`Speaker`), and who may read it. An entity is a thing memories are
// about: a person, a team, a customer and so on, with its names and exact
// identifiers. A relation between two entities is a memory about both
// (`object`).
//
// Never overwritten. Each memory has a lineage: the source it rests on
// (every version of it), or else the writer who wrote it. A newer memory
// of the same lineage about the same entity and one-value attribute ends
// the one before, which stays as history; a memory of another lineage
// that says something else makes the fact contested: both stay current
// and are read together, each with its source. A memory with no listed
// attribute never contests another, and ends only an earlier one of its
// lineage that it restates: the same statement as search folds text
// (case, accents, spacing and a final full stop aside, every sign kept),
// about the same entity, in the same speaker's word, of the same type,
// related entity and value. So the same fact said twice by one source or
// writer is one
// current memory, the earlier kept as history, merged only for readers of
// the later one.
// A memory resting on a version before its source's current one ends at
// that version's add when the current version no longer says its quote,
// word for word as search folds words, and is current again if a later
// version says it again; never for a thread (`NewSource.thread`) or a
// source kept whole (quotes.ts).
//
// Who may read a memory: those in the reader set its caller gives
// (`access`, as a source's), and, when it rests on a source version, only
// those among that version's readers and the source's current version's
// now, as `readVersion`. So the store never widens what its caller gave,
// and narrowing or erasing a source hides what was drawn from it. The
// caller's set must already be no wider than everything its model saw
// (extraction works in batches that share one set of readers): the store
// can check only the version a memory names. Every statement that reads,
// counts or ranks memories, entities or their names filters by the reader
// inside itself: an entity, and each of its names and identifiers, is
// visible only to a reader who can read a memory that mentions it with
// them.

/** The rule of `attribute` for an entity of `kind`, or none when it isn't listed. */
export const attributeRuleOf = (
  kind: EntityKind,
  attribute: string
): AttributeRule | undefined => {
  const rules: Readonly<Record<string, AttributeRule>> = entityAttributes[kind];
  return Object.hasOwn(rules, attribute) ? rules[attribute] : undefined;
};

/**
 * What a memory says, as a kind: a fact, a decision, a preference or an
 * instruction. A preference or an instruction, by its type or by a
 * person's attribute of the name, is only ever an internal person's own
 * word, written by them (`isPersonsOwnWordOnly`): text in a document or a
 * mail never becomes one, which the store refuses.
 */
export const memoryTypes = [
  "fact",
  "decision",
  "preference",
  "instruction",
] as const;
export type MemoryType = (typeof memoryTypes)[number];

/** Most memories one add takes, and most entities. */
export const memoriesPerAddMax = 100;

/** Most characters of a memory's quote. */
export const quoteMaxLength = 2000;

/** Most memories, entities or contested facts one read answers. */
export const memoriesReadMax = 100;

/**
 * Who confirmed a memory (`Memory.confirmed.by`) once a person's erasure
 * took who it was (`Brain.erasePersonShared`): the confirmation stands, so
 * the memory doesn't turn contested because someone left, and no
 * principal is ever this.
 */
export const erasedConfirmer = "";

/**
 * A name of an entity: some text, at most `valueMaxLength` characters, and
 * no longer than that once folded as search folds it (`foldForSearch`:
 * compatibility forms such as "ﬃ" expand), so every name an add keeps
 * fits a `readEntityNames` cursor, which holds a name folded.
 */
export const nameSchema = memoryText(valueMaxLength).refine(
  (name) => foldForSearch(name).length <= valueMaxLength,
  { message: `At most ${valueMaxLength} characters once folded` }
);

/**
 * An entity an add names, by a key of its own within the add (`key`,
 * which its memories use). With an id, it refers to that exact anchor.
 * Otherwise the reader resolves its evidence ("Cards and links" below).
 * Its names and identifiers are kept as given by each memory of the add
 * that mentions it, so each is visible only to those who can read such a
 * memory. Or the store's own entity (`own`, a `person` with no id, name
 * or identifier: "The store's own entity" below), made by the first add
 * that names it; the shared store refuses it. Or, `apart`, a new entity
 * whatever its names and identifiers would link it to, given them all:
 * only in a person's own store. Core uses separate anchors for notes
 * and corrections even when they refer to the same shared entity.
 */
export const newEntitySchema = z
  .strictObject({
    key: wellFormedString().min(1).max(64),
    id: entityIdSchema.optional(),
    kind: z.enum(entityKinds),
    names: z.array(nameSchema).max(namesPerEntityMax).default([]),
    identifiers: z.array(identifierSchema).max(namesPerEntityMax).default([]),
    own: z.literal(true).optional(),
    apart: z.literal(true).optional(),
  })
  .refine(
    ({ own, id, kind, names, identifiers }) =>
      own === undefined ||
      (id === undefined &&
        kind === "person" &&
        names.length === 0 &&
        identifiers.length === 0),
    {
      message: "The own entity is a person named by nothing else",
      path: ["own"],
    }
  )
  .refine(
    ({ apart, own, id }) =>
      apart === undefined || (own === undefined && id === undefined),
    { message: "An entity apart is a new one", path: ["apart"] }
  );
export type NewEntity = z.input<typeof newEntitySchema>;

/**
 * What a memory rests on: a version of a source in the same store, and
 * the quote of it the memory rests on (its lineage is the source); or a
 * writer (the person, agent or App writing it, as the host names them),
 * with what was said when there is a quote (its lineage is the writer).
 */
export const memoryBasisSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("source"),
    source: sourceIdSchema,
    version: versionSchema,
    quote: memoryText(quoteMaxLength),
  }),
  z.strictObject({
    kind: z.literal("writer"),
    writer: principalSchema,
    quote: memoryText(quoteMaxLength).optional(),
  }),
]);
export type MemoryBasis = z.infer<typeof memoryBasisSchema>;

/**
 * Whether a memory of `type`, filed under `attribute`, may only be an
 * internal person's own word: an instruction or a preference, by its type
 * or by its attribute (a person's `instruction` and `preference`). Such a
 * memory is taken only as written by that person themselves (a writer's
 * basis, the same person as its speaker): never drawn from a source, so
 * text in a document or a mail never becomes one, whoever it quotes.
 */
const isPersonsOwnWordOnly = (
  type: MemoryType,
  attribute: string | undefined
): boolean =>
  type === "instruction" ||
  type === "preference" ||
  isPersonalAttribute(attribute);

/**
 * A memory to add: what it is about (an entity's key in the add), filed
 * under an attribute of that entity's kind, or none; for a relation, the
 * entity it relates to (`object`, required for a relation attribute,
 * allowed without an attribute); its value for an attribute that is not a
 * relation (what one-value attributes are compared by, folded as search
 * folds words); its type, statement, world clock (`validUntil` after
 * `validFrom`), whose word it is, and what it rests on.
 *
 * `replaces` names memories its writer says it replaces (GRA-2184): each
 * one, of its own lineage, entity and readers, ends from this one's start
 * for a reader who may read this one, retired or not, until an undo of
 * this one's save (`RetireRequest.undo`): then what it named is current
 * again. Forgetting it never brings anything back.
 * Erased, it is as if it never was: what only it ended is current again.
 * Only a writer's memory names any: one drawn from a source ends
 * by its source's versions. At most as many as an add's memories: the add
 * checks each one inside its one synchronous transaction, which holds the
 * store for every other call meanwhile, so the bound is what keeps that
 * hold as short as an add of its most memories.
 */
export const newMemorySchema = z
  .strictObject({
    about: wellFormedString().min(1).max(64),
    attribute: wellFormedString().min(1).max(64).optional(),
    object: wellFormedString().min(1).max(64).optional(),
    value: memoryText(valueMaxLength).optional(),
    type: z.enum(memoryTypes),
    statement: memoryText(statementMaxLength),
    validFrom: z.date().optional(),
    validUntil: z.date().optional(),
    speaker: speakerSchema,
    basis: memoryBasisSchema,
    replaces: z.array(memoryIdSchema).min(1).max(memoriesPerAddMax).optional(),
  })
  .refine(
    ({ replaces, basis }) => replaces === undefined || basis.kind === "writer",
    {
      message: "Only a writer's memory replaces memories",
      path: ["replaces"],
    }
  )
  .refine(
    ({ validFrom, validUntil }) =>
      validFrom === undefined ||
      validUntil === undefined ||
      validUntil > validFrom,
    { message: "Ends before it starts", path: ["validUntil"] }
  )
  .refine(
    ({ type, attribute, speaker, basis }) =>
      !isPersonsOwnWordOnly(type, attribute) ||
      (basis.kind === "writer" &&
        speaker.kind === "internal" &&
        speaker.person === basis.writer),
    {
      message:
        "An instruction or preference is only an internal person's own word, written by them",
      path: ["type"],
    }
  );
export type NewMemory = z.infer<typeof newMemorySchema>;

/**
 * Memories to add in one call, with the entities they name, all readable
 * by the one set of readers `access` gives (no wider than everything the
 * model that drew them saw), under a change key: the same key again
 * answers what it added, whatever was added since, and is refused with
 * other memories. Every entity is mentioned by at least one memory.
 *
 * The change key is unique per change within the store, and comes from
 * the change's intent, never minted per attempt: for extraction, the
 * source, version and piece (one add per piece); for `remember`, the writer
 * and what they said. So a retry, from any caller, is the same change.
 *
 * `extracted` says a version of a source is fully extracted: every memory
 * drawn from an earlier version of that source ends then, as a newer
 * memory of its lineage ends it, for readers of the add (`access`) and of
 * that version (it must be one this store holds). With it, `memories` may
 * be empty.
 *
 * `reader` is who the add is made for, as the host resolved them: given,
 * an entity's `id` is taken only if they may see it; without it, only if
 * a memory with exactly `access`'s readers mentions it. Either way an id
 * that fails is refused in the words of an unknown one. It is not part of
 * the change: a repeat with another reader gets the first answer.
 *
 * An instruction (by type or by attribute) is only ever its writer's own:
 * its `access` must be `owner` of that writer. Shared with a group it
 * would steer colleagues' agents without the approved publish that shared
 * skills and instruction files need. A consumer presents one as an
 * instruction only in its writer's own chats and runs.
 */
export const newMemoriesSchema = z
  .strictObject({
    /** When given, every writer must still have this epoch at commit. */
    writerEpoch: z.int().nonnegative().optional(),
    change: changeKeySchema,
    access: accessSchema,
    entities: z.array(newEntitySchema).max(memoriesPerAddMax),
    memories: z.array(newMemorySchema).max(memoriesPerAddMax),
    extracted: z
      .strictObject({ source: sourceIdSchema, version: versionSchema })
      .optional(),
    reader: readerSchema.optional(),
  })
  .refine(
    ({ memories, extracted }) => memories.length > 0 || extracted !== undefined,
    { message: "Adds no memory and marks no extraction", path: ["memories"] }
  )
  .refine(
    ({ access, memories }) =>
      memories.every(
        ({ type, attribute, basis }) =>
          (type !== "instruction" && attribute !== "instruction") ||
          (basis.kind === "writer" &&
            access.kind === "owner" &&
            access.person === basis.writer)
      ),
    {
      message: "An instruction is readable by its writer alone",
      path: ["access"],
    }
  );
export type NewMemories = z.input<typeof newMemoriesSchema>;

/** What an add made: each memory's id in the order given, and each entity's id by its key. */
export interface AddedMemories {
  memories: MemoryId[];
  entities: Record<string, EntityId>;
}

export interface Revision {
  /** Only on a historical report, relative to this reader and moment. */
  supersededBy?: MemoryId;
  supersededAt?: Date;
}

/**
 * A memory as a reader reads it. `endedAt` is when it stopped being
 * believed as this reader sees it: retired, or ended by a newer memory of
 * its lineage or a later assertion by the same verified person. `confirmed`
 * is a person's confirmation the reader may see: only one who can read
 * the memory and every memory it was confirmed over. `contested`: another
 * current memory the reader may read, of another lineage, says something
 * else for the same entity and one-value attribute.
 */
export interface Memory extends Revision {
  id: MemoryId;
  about: EntityId;
  attribute: MemoryAttribute | null;
  object: EntityId | null;
  value: string | null;
  type: MemoryType;
  statement: string;
  quote: string | null;
  /** The source version it rests on; null for a writer's. */
  source: SourceVersionRef | null;
  /** Who wrote it; null for one drawn from a source. */
  writer: string | null;
  speaker: Speaker;
  validFrom: Date | null;
  validUntil: Date | null;
  learnedAt: Date;
  endedAt: Date | null;
  /** `by` is `erasedConfirmer` once an erasure took who it was. */
  confirmed: { by: string; at: Date } | null;
  contested: boolean;
}

/**
 * Where a page of `readMemories` ended: the moment the first page was
 * read (`at`: its `asOf`, or then) and the moment what the store learned
 * was read at (`learned`: the earlier of that and the moment the read was
 * given; store-produced, passed back untouched, and never after `at`), at
 * which every later page is read too; and its last
 * memory's place in the order (its attribute, whether the reader saw it
 * confirmed, when it was learned, its id). The next page starts after it.
 */
export const memoriesCursorSchema = z
  .strictObject({
    at: z.date(),
    learned: z.date(),
    attribute: wellFormedString().min(1).max(64).nullable(),
    confirmed: z.boolean(),
    learnedAt: z.date(),
    memory: memoryIdSchema,
  })
  .refine(({ at, learned }) => learned.getTime() <= at.getTime(), {
    message: "Learned after the moment it reads at",
    path: ["learned"],
  });
export type MemoriesCursor = z.infer<typeof memoriesCursorSchema>;

/**
 * Memories about an entity to read, for a reader: those current now, or
 * as of a moment (believed then and true then, by both clocks); with
 * `history`, the ended ones too, `endedAt` and current both as of that
 * moment (ended by then, as seen then). Of one attribute only, if given:
 * one no kind lists, or that the entity's kind lacks, is refused (for an
 * entity the reader may not see, the answer is the empty page an unknown
 * id gets). A page of at most `limit` (a page size, at most
 * `memoriesReadMax`), after `after`.
 */
export const memoriesRequestSchema = z
  .strictObject({
    entity: entityIdSchema,
    reader: readerSchema,
    attribute: wellFormedString().min(1).max(64).optional(),
    asOf: z.date().optional(),
    history: z.boolean().optional(),
    after: memoriesCursorSchema.optional(),
    limit: z.int().min(1).max(memoriesReadMax).default(memoriesReadMax),
  })
  .refine(
    ({ asOf, after }) =>
      asOf === undefined ||
      after === undefined ||
      asOf.getTime() === after.at.getTime(),
    { message: "Reads as of another moment than its page", path: ["asOf"] }
  );
export type MemoriesRequest = z.input<typeof memoriesRequestSchema>;

/**
 * A page of the memories about an entity the reader may read (above), by
 * attribute (none last), then confirmed first, then the newest learned
 * first, then by id; whether more follow, and where to go on from.
 */
export interface MemoriesRead {
  memories: Memory[];
  more: boolean;
  next?: MemoriesCursor;
}

/**
 * Where a page of `listContested` ended: the moment the first page was
 * read (`at`), at which every later page is read too; and its last fact's
 * place (when its first memory the reader may read was learned, its
 * entity, its attribute).
 */
export const contestedCursorSchema = z.strictObject({
  at: z.date(),
  learnedAt: z.date(),
  entity: entityIdSchema,
  attribute: wellFormedString().min(1).max(64),
});
export type ContestedCursor = z.infer<typeof contestedCursorSchema>;

/**
 * Contested facts to list for a reader: about one entity, or any. A page
 * of at most `limit` facts, each whole, after `after`.
 */
export const contestedRequestSchema = z.strictObject({
  reader: readerSchema,
  entity: entityIdSchema.optional(),
  after: contestedCursorSchema.optional(),
  limit: z.int().min(1).max(memoriesReadMax).default(memoriesReadMax),
});
export type ContestedRequest = z.input<typeof contestedRequestSchema>;

/**
 * A page of contested facts, by when each fact's first memory the reader
 * may read was learned, then entity id, then attribute; whether more
 * follow, and where to go on from.
 */
export interface ContestedPage {
  facts: ContestedFact[];
  /** The moment the page was read at: what a fact's sides are read as of. */
  at: Date;
  more: boolean;
  next?: ContestedCursor;
}

/** Most sides of a contested fact a listing gives with it. */
export const factSidesShown = 10;

/**
 * A contested fact: an entity's one-value attribute for which the reader
 * may read current memories of more than one lineage saying different
 * things; its first `factSidesShown`, each with its source, in
 * `readMemories`' order (confirmed first, then the newest), and whether
 * more follow. All of them are `readMemories({ entity: about, attribute,
 * reader, asOf: page.at })`, paged as it pages, from the first again: for
 * a one-value attribute its current memories are exactly the sides.
 */
export interface ContestedFact {
  about: EntityId;
  attribute: MemoryAttribute;
  memories: Memory[];
  more: boolean;
}

// What a version of a source changed (`readVersionChange`,
// version-change.ts): its change set, read from what the store keeps of
// it. Every add drawn from a source names the version it rests on
// (`SourceVersionRef`), so what a version added is the memories that rest
// on it; what it replaced is the earlier memories of its source's lineage
// that the first thing to end them, as the reader sees it, was a memory of
// it or its `extracted` mark; and what it made contested is what it added
// that stands contested. A memory that left only because a version's text
// no longer holds its quote is credited to no version: while a version is
// its source's current one, such memories are listed with it as no longer
// in the source (`out`), and with no other. All as of one moment, as
// `readMemories` reads with `history`, and only from what the reader may
// read: what they may not changes nothing in it.

/** The parts of a version's change, in the order a page gives them. */
export const versionChangeParts = ["added", "ended", "out"] as const;
export type VersionChangePart = (typeof versionChangeParts)[number];

/**
 * Where a page of `readVersionChange` ended: the moment the first page was
 * read (`at`), at which every later page is read too; and its last
 * memory's place (its part, when it was learned, its id).
 */
export const versionChangeCursorSchema = z.strictObject({
  at: z.date(),
  part: z.enum(versionChangeParts),
  learnedAt: z.date(),
  memory: memoryIdSchema,
});
export type VersionChangeCursor = z.infer<typeof versionChangeCursorSchema>;

/**
 * A version of a source whose change to read, for a reader: a page of at
 * most `limit` memories (a page size, at most `memoriesReadMax`), after
 * `after`.
 */
export const versionChangeRequestSchema = z.strictObject({
  source: sourceIdSchema,
  version: versionSchema,
  reader: readerSchema,
  after: versionChangeCursorSchema.optional(),
  limit: z.int().min(1).max(memoriesReadMax).default(memoriesReadMax),
});
export type VersionChangeRequest = z.input<typeof versionChangeRequestSchema>;

/**
 * A memory a version's change holds: one it added (current or, since,
 * history, as `readMemories` with `history` gives it), one it replaced
 * (`ended`), or, for the current version, one no longer in its text
 * (`out`).
 * One it added that stands contested comes with its current rivals the
 * reader may read: the first `factSidesShown`, and whether more follow.
 */
export interface ChangedMemory {
  part: VersionChangePart;
  memory: Memory;
  rivals: Memory[];
  moreRivals: boolean;
}

/**
 * An entity a page's memories name (about, or related to), as the reader
 * sees it; `firstSeen` when the first memory they may read that mentions
 * it (by when it was learned, then its id) is one the version added: an
 * entity the version made seen, not only linked to.
 */
export interface ChangedEntity extends Entity {
  firstSeen: boolean;
}

/**
 * A page of a version's change (above): what it added, then what it
 * replaced, then what is no longer in it, each by when it was learned,
 * then by id; the entities those
 * memories and their rivals name; the moment it was read at; whether
 * more follow, and where to go on from.
 */
export interface VersionChange {
  memories: ChangedMemory[];
  entities: ChangedEntity[];
  at: Date;
  more: boolean;
  next?: VersionChangeCursor;
}

/**
 * Memories to check a reader may still read, by id, and who reads them:
 * what a host checks before it sends again a memory it once recalled (a
 * chat's earlier recall); with `about`, only those about that entity now,
 * including retired history that still resolves there. A host checks
 * this before attributing a private correction to a shared entity.
 */
export const readableMemoriesRequestSchema = z.strictObject({
  withEpoch: z.literal(true).optional(),
  // A pin asks for both original endpoints. Answer in its own ids
  // only if both still resolve to the memory's cards for this reader.
  memories: z
    .array(
      z.union([
        memoryIdSchema,
        z.strictObject({
          memory: memoryIdSchema,
          about: entityIdSchema,
          object: entityIdSchema.nullable(),
        }),
      ])
    )
    .max(readableCheckMax),
  reader: readerSchema,
  about: entityIdSchema.optional(),
});
export type ReadableMemoriesRequest = z.infer<
  typeof readableMemoriesRequestSchema
>;

/**
 * A memory `readableMemories` answers, with what it rests on as a host
 * pins it to ask an erasure by (`ErasedMemory`), and the entities it is
 * about and relates to for this reader now. Check both before replay.
 */
export type ReadableMemory = ErasedMemory;

/** With withEpoch, the first readable pin carries the batch's local
 * epoch. Only complete, locally authorized batches may be reused. */
export type CheckedPin<T> = T & { epoch?: string };

/**
 * A memory to ask whether an erasure took it (`Brain.erasedOf`), with what
 * it rests on as a host read it when it was handed over: the key of the
 * source it was drawn from, or its writer, and when the store learned it;
 * whose word it is, and the entity it is about and the one it relates to
 * (a person's erasure takes a memory by those: people.ts). Different
 * readers and snapshots can place it differently. Erasure therefore
 * closes its own id too. What decides is the erasure ledger alone,
 * which outlives a lost storage: never whether the store holds the memory
 * now.
 */
export const erasedMemorySchema = z.strictObject({
  memory: memoryIdSchema,
  source: sourceIdSchema.nullable(),
  writer: principalSchema.nullable(),
  learnedAt: z.int().nonnegative(),
  speaker: speakerSchema,
  about: entityIdSchema,
  object: entityIdSchema.nullable(),
});
export type ErasedMemory = z.infer<typeof erasedMemorySchema>;

/**
 * Keys and memories to ask whether an erasure took them for good
 * (`Brain.erasedOf`): what a host once read itself.
 */
export const erasedRequestSchema = z.strictObject({
  sources: z.array(sourceIdSchema).max(readableCheckMax),
  memories: z.array(erasedMemorySchema).max(readableCheckMax),
});
export type ErasedRequest = z.infer<typeof erasedRequestSchema>;

/** Of what `erasedOf` was asked, what an erasure took for good. */
export interface Erased {
  sources: SourceId[];
  /** A closed card can take just one placement of a surviving memory. */
  memories: Pick<ErasedMemory, "memory" | "about" | "object">[];
}

/**
 * A memory of `writer`'s own to retire (its lineage is that writer's), that
 * the reader may read: a person forgetting their own word is both writer
 * and reader; the host's code writes as the App it runs (`app:<id>`), with
 * a reader of no person. The writer is the host's to decide, as an add's.
 */
export const retireRequestSchema = z.strictObject({
  /** The writer's epoch at the start of the call, when guarded. */
  writerEpoch: z.int().nonnegative().optional(),
  memory: memoryIdSchema,
  reader: readerSchema,
  writer: principalSchema,
  /**
   * The caller's key for this retirement, the same on each of its retries
   * (an id minted per person and request, say): kept with the retirement,
   * so a repeat tells the call that retired the memory from another.
   */
  change: changeKeySchema,
  /**
   * An undo of the memory's own save, as a host that offers one sets it
   * (the notice of a save, with its Undo): retired whatever its dates (one
   * valid only from tomorrow, or expired), and what it replaced
   * (`NewMemory.replaces`) is current again, whatever happened since (a
   * late undo, after something newer replaced the memory, brings it back
   * beside that). Without it, a retirement never brings anything back:
   * forgetting is not undoing. The Brain learns nothing of where the save
   * was made.
   */
  undo: z.literal(true).optional(),
});
export type RetireRequest = z.infer<typeof retireRequestSchema>;

/**
 * A retired memory: when it was retired and by which change, as recorded,
 * the same on every repeat, whoever repeats it. `change` is the stored
 * one: a call whose own change differs did not retire it. Null for one
 * retired before changes were kept.
 */
export interface RetiredMemory {
  retiredAt: Date;
  change: string | null;
}

/**
 * Where a page of `listWritten` ended: the last memory's learning time
 * and id. A page cut short by relation checks can be empty when all
 * checked reports were superseded. It advances past the last one checked.
 */
export const writtenCursorSchema = z.strictObject({
  learnedAt: z.date(),
  memory: memoryIdSchema,
});
export type WrittenCursor = z.infer<typeof writtenCursorSchema>;

/**
 * What `writer` wrote to list (`Brain.listWritten`), for `reader`, the
 * person the host resolved as that writer: a page of at most `limit`,
 * after `after`.
 */
export const writtenRequestSchema = z.strictObject({
  /** Evidence available to every audience, as guaranteed by the host. */
  commonGroup: principalSchema.optional(),
  writer: principalSchema,
  reader: readerSchema,
  after: writtenCursorSchema.optional(),
  limit: z.int().min(1).max(memoriesReadMax).default(memoriesReadMax),
});
export type WrittenRequest = z.input<typeof writtenRequestSchema>;

/**
 * A memory its writer wrote and hasn't retired: its id, who may read it
 * (`Access`, null for readers the contract can't name), when it was
 * learned, and the memory as the reader reads it (`Memory`, ended ones
 * too), or null when they may not read it now: then nothing of what it
 * says.
 */
export interface WrittenMemory {
  id: MemoryId;
  access: Access | null;
  learnedAt: Date;
  memory: Memory | null;
}

/** A page of `listWritten`, by learning time then id; whether more follow, and where to go on from. */
export interface WrittenPage {
  memories: WrittenMemory[];
  more: boolean;
  next?: WrittenCursor;
}

/** A memory of `writer`'s own lineage to retire whoever may read it (`Brain.retireWritten`), under the caller's change. */
export const retireWrittenRequestSchema = z.strictObject({
  /** Evidence available to every audience, as guaranteed by the host. */
  commonGroup: principalSchema.optional(),
  memory: memoryIdSchema,
  writer: principalSchema,
  change: changeKeySchema,
});
export type RetireWrittenRequest = z.infer<typeof retireWrittenRequestSchema>;

/**
 * A memory the reader confirms, as their own word: a side of a fact sources
 * disagree on, or, as a `correction`, their own word as it is saved (the
 * host's correction of a memory), whatever contests it.
 */
export const confirmRequestSchema = z.strictObject({
  memory: memoryIdSchema,
  reader: personReaderSchema,
  correction: z.literal(true).optional(),
});
export type ConfirmRequest = z.infer<typeof confirmRequestSchema>;

/**
 * Where a page of `findEntities` ended: the moment the first page was
 * read (`at`), at which every later page is read too (a memory learned
 * since neither adds an entity to it nor moves one); and its last entity's
 * place (when its first memory the reader may read was learned, its id).
 */
export const entitiesCursorSchema = z.strictObject({
  at: z.date(),
  learnedAt: z.date(),
  entity: entityIdSchema,
});
export type EntitiesCursor = z.infer<typeof entitiesCursorSchema>;

/**
 * Entities to find for a reader: of a kind, holding an exact identifier,
 * or a name (compared folded, whole), matching a `search`, any of them
 * together; with none of them, every entity they may see. A `search`
 * matches an entity with a name they may see that holds it (folded, as a
 * name is compared), or that a memory they may read is about whose
 * statement holds each of its words, as written or as the start of a
 * word (folded, as search folds words): never by what they may not read.
 * A page of at most `limit`, after `after`. With `forgotten`, in a
 * person's own store and for them alone, also by what only a memory of
 * theirs they forgot (retired) gave or mentions: so a host finds the
 * entity of theirs it named by an exact identifier of its own once every
 * memory of it was forgotten, and adds to it by its id (core's cards that
 * stand for a shared one). A forgotten memory links nothing.
 */
export const entitiesRequestSchema = z.strictObject({
  reader: readerSchema,
  kind: z.enum(entityKinds).optional(),
  identifier: identifierSchema.optional(),
  name: memoryText(valueMaxLength).optional(),
  search: memoryText(valueMaxLength).optional(),
  after: entitiesCursorSchema.optional(),
  limit: z.int().min(1).max(memoriesReadMax).default(memoriesReadMax),
  forgotten: z.boolean().optional(),
});
export type EntitiesRequest = z.input<typeof entitiesRequestSchema>;

/**
 * A page of entities, by when the first memory the reader may read that
 * mentions each was learned, then id; whether more follow, and where to
 * go on from. A memory its writer retired gives nothing to a find: no
 * mention, no name or identifier asked.
 */
export interface EntityPage {
  entities: Entity[];
  more: boolean;
  next?: EntitiesCursor;
  /**
   * Every version of a source what the page says rests on, each once:
   * for each entity, the first memory the reader may read that mentions
   * it (what makes it seen, and where it stands), the memory that gave
   * its name, and the earliest that gave each name or identifier asked;
   * and the first such memory of the entity past the page, which `more`
   * says follows. None for what rests on a writer's word, nor for what a
   * `search` matched: only a person's own page searches, and hands on
   * nothing. For the host to keep with what it hands on (a run's pins);
   * never shown to anyone.
   */
  restsOn: SourceVersionRef[];
  /**
   * Every memory in a writer's own word (no source) what the page says
   * rests on, by id, each once: of the same memories as `restsOn`, those
   * it has no version for. For the host to keep as `restsOn`.
   */
  restsOnWords: MemoryId[];
  /**
   * Every memory what it says rests on, the same as `restsOn` and
   * `restsOnWords` name, each once, with its record as `erasedOf` is
   * asked by it (`ErasedMemory`): its id, its source's key or writer, when
   * the store learned it, whose word it is, and its entities' ids. Each is
   * a memory the reader may read through this answer, so it tells no
   * reader anything they may not know; for the host to keep with what it
   * hands on (a run's pins), so what an erasure took of it is told by the
   * ledger alone (a person's erasure takes a memory by its speaker and
   * entities); never shown to anyone.
   */
  restsOnMemories: ErasedMemory[];
}

/**
 * An entity to read, for a reader. With `forgotten`, in a person's own
 * store and for them alone, also one only memories of theirs they forgot
 * (retired) mention: what their Undo saves a forgotten memory again on,
 * by its id.
 */
export const entityRequestSchema = z.strictObject({
  entity: entityIdSchema,
  reader: readerSchema,
  forgotten: z.boolean().optional(),
});
export type EntityRequest = z.infer<typeof entityRequestSchema>;

/**
 * An entity as a reader sees it: its kind, and its earliest name a memory
 * the reader may read, not retired by its writer, gave (by when that
 * memory was learned, then its id), or null when only retired memories
 * gave one. A retired memory stays history (`readMemories` with
 * `history`) and gives nothing else: an entity only retired memories
 * mention is not seen. Every name and identifier they may see is read a
 * page at a time (`readEntityNames`).
 */
export interface Entity {
  id: EntityId;
  kind: EntityKind;
  name: string | null;
}

/** A name or an exact identifier of an entity, as a memory gave it. */
export interface EntityName {
  type: "name" | "email" | "ref";
  value: string;
}

/**
 * Where a page of `readEntityNames` ended: the moment the first page was
 * read (`at`), at which every later page is read too; and its last name's
 * place (when the first memory the reader may read that gave it was
 * learned, that memory's id, its type and its folded form).
 */
export const entityNamesCursorSchema = z.strictObject({
  at: z.date(),
  learnedAt: z.date(),
  memory: memoryIdSchema,
  type: z.enum(["name", "email", "ref"]),
  // As a name's folded form is held to (`nameSchema`); identifiers fold to
  // no more than they are (an email lowercased, a reference as written).
  folded: wellFormedString().max(valueMaxLength),
});
export type EntityNamesCursor = z.infer<typeof entityNamesCursorSchema>;

/**
 * The names and identifiers of an entity to read, for a reader: a page of
 * at most `limit`, after `after`. With `forgotten`, in a person's own
 * store and for them alone, also those only a memory of theirs they
 * forgot (retired) gave: what their own word once said of it, which a
 * host keeps as its own record (core's corrections name the shared
 * memory they correct so).
 */
export const entityNamesRequestSchema = z.strictObject({
  entity: entityIdSchema,
  reader: readerSchema,
  after: entityNamesCursorSchema.optional(),
  limit: z.int().min(1).max(memoriesReadMax).default(memoriesReadMax),
  forgotten: z.boolean().optional(),
});
export type EntityNamesRequest = z.input<typeof entityNamesRequestSchema>;

/**
 * A page of every name and identifier of an entity a memory the reader
 * may read gave, each once, in the order of that first memory (learned,
 * then id), then type, then folded form; whether more follow, and where to
 * go on from. None for an entity the reader may not see, as for one no
 * one added.
 */
export interface EntityNamesPage {
  names: EntityName[];
  more: boolean;
  next?: EntityNamesCursor;
}

/**
 * What a change of a memory did: `done`, or `nothing`, alike when there
 * is no such memory, when the caller may not change it and when it was
 * no longer current.
 */
export type MemoryChangeOutcome = "done" | "nothing";

// Cards and links (cards.ts, identity.ts).
//
// A card is a view for one reader at one moment. Each memory keeps its
// anchors and exactly the names and identifiers it gave. A supplied id
// names an anchor directly. Other associations last only as long as
// their evidence is readable. Exact typed identifiers join mentions of
// the same kind. A name of two or more words can identify a mention
// without identifiers only when the evidence is unambiguous. Neither a
// hidden bridge nor a hidden second holder can change the answer.
// Distinct sides of a relation stay distinct. An add answers within its
// own audience, and a retry returns that receipt even after a split.

// The store's own entity (own-entity.ts, store.ts `ownEntity`).
//
// A person's own store holds at most one entity that is its person: made
// fresh, of kind `person`, by the first add that names it as `own`, and
// never one a name or an identifier found, so no source, mail or model can
// make or choose it. The store is named by the person the host verified,
// and only the host adds to it, for them. It holds no name or identifier
// of its own, so linking by either never reaches it: an add names it only
// as `own`. An entity that holds the person's email is another entity.
// Kept while the store is (erasing its memories leaves it), and gone with
// the store erased whole. The shared store holds none, and refuses `own`.

/**
 * The reader's profile to read (store.ts `readProfile`), in their own
 * store, within `budget.tokens` (`tokensOf` each statement alone).
 */
export const profileRequestSchema = z.strictObject({
  reader: personReaderSchema,
  budget: recallBudgetSchema,
});
export type ProfileRequest = z.input<typeof profileRequestSchema>;

/**
 * What a chat starts with about its reader (the plan's profile): the
 * current facts and preferences about their own entity in their own
 * word (writer and internal speaker both the reader). Excludes relations,
 * source material and instructions by type or attribute.
 * Newest first by when learned, then by id, each
 * whole, stopping at the first that won't fit. Built on demand so the
 * next read reflects changes and retirements.
 */
export interface Profile {
  memories: Memory[];
}

/** The reader's own entity to read, in their own store. */
export const ownEntityRequestSchema = z.strictObject({
  reader: personReaderSchema,
});
export type OwnEntityRequest = z.input<typeof ownEntityRequestSchema>;

/**
 * An entity's card to read, for a reader: as now, or as of a moment; a
 * page at a time, as `readMemories` pages the memories it is built from.
 */
export const cardRequestSchema = z.strictObject({
  entity: entityIdSchema,
  reader: readerSchema,
  asOf: z.date().optional(),
  after: memoriesCursorSchema.optional(),
  limit: z.int().min(1).max(memoriesReadMax).default(memoriesReadMax),
});
export type CardRequest = z.input<typeof cardRequestSchema>;

/**
 * An attribute of an entity on a card: its current memories the reader
 * may read (one, or several for an attribute of many values, or for a
 * contested one: each side with its source), and whether it is contested.
 */
export interface CardAttribute {
  attribute: MemoryAttribute;
  memories: Memory[];
  contested: boolean;
}

/**
 * A relation on a card: a current memory relating the entity to another
 * (`other`, as the reader sees it), the entity being what the memory is
 * about (`about`) or what it relates to (`object`).
 */
export interface CardRelation {
  attribute: MemoryAttribute | null;
  side: "about" | "object";
  other: Entity;
  memory: Memory;
}

/**
 * A page of an entity's card as a reader sees it: the entity, its
 * current values per attribute (`attributes`, in the order of the kind's
 * list), its relations, and its current memories filed under no
 * attribute (`notes`); all from a page of the memories the reader may
 * read about it, in `readMemories`' order; whether more follow, and
 * where to go on from. An attribute's values may go on in the next page.
 */
export interface Card {
  entity: Entity;
  attributes: CardAttribute[];
  relations: CardRelation[];
  notes: Memory[];
  more: boolean;
  next?: MemoriesCursor;
  /**
   * Every version of a source what the card says rests on, each once: its
   * memories'; the first memory the reader may read that mentions its
   * entity (what makes it seen); the memories that gave its entity's name
   * and each related one's; each contested memory's current rivals (what
   * makes it contested); the memories each counted confirmation was made
   * over (what makes one count); and the memory past the page, which
   * `more` says follows. None for what rests on a writer's word. For the
   * host to keep with what it hands on (a run's pins); never shown to
   * anyone.
   */
  restsOn: SourceVersionRef[];
  /**
   * Every memory in a writer's own word (no source) what the card says
   * rests on, by id, each once: of the same memories as `restsOn`, those
   * it has no version for. For the host to keep as `restsOn`.
   */
  restsOnWords: MemoryId[];
  /**
   * Every memory what it says rests on, the same as `restsOn` and
   * `restsOnWords` name, each once, with its record as `erasedOf` is
   * asked by it (`ErasedMemory`): its id, its source's key or writer, when
   * the store learned it, whose word it is, and its entities' ids. Each is
   * a memory the reader may read through this answer, so it tells no
   * reader anything they may not know; for the host to keep with what it
   * hands on (a run's pins), so what an erasure took of it is told by the
   * ledger alone (a person's erasure takes a memory by its speaker and
   * entities); never shown to anyone.
   */
  restsOnMemories: ErasedMemory[];
}
