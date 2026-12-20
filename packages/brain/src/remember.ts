import { createHash } from "node:crypto";

import { log } from "@grasp-os/shared/log";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import { z } from "zod";

import { invalidateAccess } from "./access-epoch.ts";
import type { BrainBucket } from "./bucket.ts";
import { markJudged } from "./catch-up.ts";
import type {
  Vocabulary,
  AddedMemories,
  AttributeRule,
  NewMemory,
  newMemoriesSchema,
  Speaker,
} from "./contract.ts";
import {
  isPersonalAttribute,
  attributeRuleOf,
  changeReused,
  restoringNow,
} from "./contract.ts";
import { foldIdentifier, keepNames, mayName } from "./entities.ts";
import { requireWriterEpoch, subjectOf, writerSubjectOf } from "./erasure.ts";
import type { EvidenceSpan } from "./evidence.ts";
import { spanColumns, storedSpans } from "./evidence.ts";
import { extractorRowOf } from "./extractors.ts";
import type { Extractor } from "./extractors.ts";
import { fileKeyOf, hashOf } from "./files.ts";
import {
  identityBatches,
  matchesIdentity,
  resolveIdentity,
} from "./identity.ts";
import {
  entityRowOf,
  lineageOfSource,
  lineageOfWriter,
  stampWrite,
  readMoment,
  visibleSql,
} from "./memories.ts";
import { isOwnEntityRow, ownEntityRow } from "./own-entity.ts";
import {
  isErasedPerson,
  leavingOutCards,
  namingOf,
  strippedOf,
} from "./people.ts";
import type { Naming } from "./people.ts";
import { CurrentTextsNeededError, heldIn, judgeLate } from "./quotes.ts";
import type { CurrentText, CurrentTexts, Written } from "./quotes.ts";
import {
  accessOfKey,
  readableSql,
  readerSetKeyOf,
  readerSetOf,
} from "./reader-sets.ts";
import { isRestoring } from "./restoring.ts";
import { isPersonalType } from "./vocabulary.ts";
import { indexMemoryWords } from "./word-index.ts";
import { foldName, foldForSearch } from "./words.ts";
import type { WordMemo } from "./words.ts";

// Adding memories (contract.ts `addMemories`): checked whole first, then
// written in one transaction with the entities they name, so an add is
// all or nothing, and two adds racing each other are one after the
// other: within a lineage the order of its memories decides which is
// current (memories.ts), never which add came first, so two writers never
// both win or both lose. The same change again answers what it added,
// whatever was added since; with other memories, it is refused. A memory
// resting on a version before its source's current one is judged against
// the current version's text in the add's transaction (quotes.ts).

/** An add as its schema reads it. */
export type Adding = z.output<typeof newMemoriesSchema>;

/**
 * An add extraction makes (extraction.ts): each memory with the calls that
 * drew it, by its place in `memories` (extractors.ts). Never from a
 * caller: the contract's add takes none.
 */
export type DrawnAdding = Adding & {
  saidAt?: number | null;
  extractors?: readonly Extractor[];
};

const openText: AttributeRule = { values: "many" };

/** A memory of an add, with where its entities are in the add and its attribute's rule. */
interface Planned {
  about: number;
  object: number | undefined;
  rule: AttributeRule | undefined;
}

/** What an add answered, as kept with its change. */
export const answerSchema = z.strictObject({
  memories: z.array(z.string()),
  entities: z.record(z.string(), z.string()),
});

/** A refusal of an add: what rule it broke, never a value. */
const refused = (why: string): Error =>
  new Error(`The Brain refused it: ${why}`);

const checkPersonalWord = (
  memory: NewMemory,
  access: Adding["access"],
  vocabulary: Vocabulary
) => {
  const personal = isPersonalAttribute(memory.attribute, vocabulary);
  const { basis, speaker } = memory;
  if (
    (personal || isPersonalType(memory.type)) &&
    (basis.kind !== "writer" ||
      speaker.kind !== "internal" ||
      speaker.person !== basis.writer ||
      (personal && (access.kind !== "owner" || access.person !== basis.writer)))
  ) {
    throw refused(
      "A personal memory is only an internal person's own word, written by them"
    );
  }
};

/**
 * Each memory of `adding` with its entities and its attribute's rule, or
 * a refusal: every entity key once, every one a memory names given and
 * every one given named; a relation
 * with an entity of a kind it relates to and no value; any other
 * attribute with a value and no entity it relates to.
 */
export const planOf = (
  { entities, memories, access }: Adding,
  vocabulary: Vocabulary
): Planned[] => {
  const byKey = new Map(entities.map(({ key }, index) => [key, index]));
  if (byKey.size !== entities.length) {
    throw refused("two entities have the same key");
  }
  const mentioned = new Set<number>();
  const planned = memories.map((memory, index) => {
    const about = byKey.get(memory.about);
    const object =
      memory.object === undefined ? undefined : byKey.get(memory.object);
    if (
      about === undefined ||
      (memory.object !== undefined && object === undefined)
    ) {
      throw refused(`memory ${index} names an entity the add doesn't give`);
    }
    mentioned.add(about);
    if (object !== undefined) {
      mentioned.add(object);
    }
    checkPersonalWord(memory, access, vocabulary);
    if (memory.attribute === undefined) {
      return { about, object, rule: undefined };
    }
    const kind = entities[about]?.kind;
    const rule =
      (kind === undefined
        ? undefined
        : attributeRuleOf(vocabulary, kind, memory.attribute)) ?? openText;
    if (rule.relation === undefined) {
      if (memory.value === undefined || object !== undefined) {
        throw refused(
          `memory ${index} needs a value and no related entity for its attribute`
        );
      }
    } else {
      const related = object === undefined ? undefined : entities[object];
      if (
        related === undefined ||
        memory.value !== undefined ||
        !rule.relation.includes(related.kind)
      ) {
        throw refused(
          `memory ${index} needs a related entity of a kind its attribute relates to, and no value`
        );
      }
    }
    return { about, object, rule };
  });
  if (mentioned.size !== entities.length) {
    throw refused("an entity no memory mentions");
  }
  return planned;
};

/** The store's parts an add needs. */
export interface RememberStore {
  vocabulary: Vocabulary;
  storage: DurableObjectStorage;
  db: DrizzleSqliteDODatabase;
  /** Where versions' files are: the current text a late memory is judged against. */
  bucket: BrainBucket;
  /** Whether it is the shared store, which keeps nothing one person alone may read. */
  shared: boolean;
}

const encoder = new TextEncoder();

/** An address depends only on the evidence asserted and its audience.
 * Never use an inferred match to choose how a mention is stored. */
const anchorOf = (
  sql: SqlStorage,
  entity: Adding["entities"][number],
  address: string | null
): number => {
  if (entity.own === true) {
    return ownEntityRow(sql);
  }
  if (entity.id !== undefined) {
    const known = entityRowOf(sql, entity.id);
    if (!known) {
      throw refused("unknown entity");
    }
    return known.row;
  }
  if (address !== null) {
    const [existing] = sql
      .exec<{ row: number }>(
        "SELECT row FROM entities WHERE address=?",
        address
      )
      .toArray();
    if (existing !== undefined) {
      return existing.row;
    }
  }
  return sql
    .exec<{ row: number }>(
      "INSERT INTO entities (id, kind, apart,address) VALUES (?, ?, ?,?) RETURNING row",
      crypto.randomUUID(),
      entity.kind,
      entity.apart === true ? 1 : 0,
      address
    )
    .one().row;
};

/**
 * Whether this store holds the version, no erasure hides it and its source
 * wasn't removed (removal.ts: nothing new is drawn from it), a refusal
 * (`why`) if not, alike; in the shared store, a refusal too when one
 * person alone may read it: what is drawn from it is theirs alone, and
 * lies only in their own store.
 */
const holdVersion = (
  { sql, shared }: { sql: SqlStorage; shared: boolean },
  source: string,
  version: number,
  why: string
): string => {
  const [found] = sql
    .exec<{ readers: string }>(
      `SELECT reader_sets.key AS readers
      FROM source_versions
      JOIN reader_sets ON reader_sets.id = source_versions.reader_set
      WHERE source = ?1 AND version = ?2
        AND row NOT IN (SELECT version_row FROM erasing_versions)
        AND NOT EXISTS (SELECT 1 FROM removed_sources WHERE source = ?1)`,
      source,
      version
    )
    .toArray();
  if (found === undefined) {
    throw refused(why);
  }
  if (!shared) {
    return found.readers;
  }
  // Closed for a key the store can't read: it may be one person's.
  const access = accessOfKey(found.readers);
  if (access === undefined) {
    throw refused("who may read what it is drawn from can't be read");
  }
  if (access.kind === "owner") {
    throw refused(
      "what one person alone may read is kept in that person's own store"
    );
  }
  return found.readers;
};

/**
 * Refuses `asked` for what its write would refuse, each part by its place
 * in the add as asked: every version a memory rests on, and the one it
 * marks extracted (`holdVersion`); every entity named as a person's own
 * (in their own store alone: never one a name or an identifier finds, and
 * never in the shared store) or `apart` (their own store's alone) or by id (one of its kind the add may name,
 * refused in the words of an unknown one, as whether it exists is no
 * answer of the store's; the store's own entity, by its id, takes no name
 * or identifier either: no evidence may ever find it, own-entity.ts). Run
 * before a person's erasure leaves anything out (people.ts), so whether
 * and how an add is refused never depends on who was erased.
 */
const checkAsAsked = (
  sql: SqlStorage,
  shared: boolean,
  asked: Adding,
  readers: string
) => {
  const basedReaders = asked.memories.map(({ basis }, index) =>
    basis.kind === "source"
      ? holdVersion(
          { sql, shared },
          basis.source,
          basis.version,
          `memory ${index} rests on a version this store doesn't hold`
        )
      : null
  );
  if (asked.extracted !== undefined) {
    holdVersion(
      { sql, shared },
      asked.extracted.source,
      asked.extracted.version,
      "it marks extracted a version this store doesn't hold"
    );
  }
  for (const [index, entity] of asked.entities.entries()) {
    if (entity.own === true && shared) {
      throw refused(
        `entity ${index} names a person's own, which only their own store holds`
      );
    }
    if (entity.apart === true && shared) {
      throw refused(
        `entity ${index} is apart, which only a person's own store makes`
      );
    }
    if (entity.own !== true && entity.id !== undefined) {
      const known = entityRowOf(sql, entity.id);
      if (
        known === undefined ||
        known.kind !== entity.kind ||
        !mayName(sql, known.row, {
          readers,
          reader: asked.reader,
          forgotten: !shared,
        })
      ) {
        throw refused(`entity ${index} names no entity of its kind`);
      }
      if (
        isOwnEntityRow(sql, known.row) &&
        (entity.names.length > 0 || entity.identifiers.length > 0)
      ) {
        throw refused(
          `entity ${index}: the own entity is a person named by nothing else`
        );
      }
    }
  }
  return basedReaders;
};

/** Where an add writes its memories: its entities' rows and ids, and what every memory shares. */
interface Into {
  sql: SqlStorage;
  entities: Adding["entities"];
  rows: readonly number[];
  ids: readonly string[];
  /** The add's readers, by their set's key (`reader_sets.key`). */
  readers: string;
  reader: Adding["reader"];
  /** Whether the add is to the shared store. */
  shared: boolean;
  /** Each source the add names, by its SHA-256 as the erasure ledger names it. */
  subjects: ReadonlyMap<string, string>;
  /** Each writer the add names, by the SHA-256 of its lineage, as the ledger names it. */
  writers: ReadonlyMap<string, string>;
  /** Each memory's restatement key, by its place in the add as asked (`restatementOf`). */
  restatements: readonly string[];
  /** Supplied by extraction from the source, never the model or the upload clock. */
  saidAt: number | null;
  /** The calls that drew each memory, in add order. */
  extractors: readonly Extractor[] | undefined;
  /** What each memory replaces, by its place in the add as asked (`replacedRowsOf`). */
  replaced: ReadonlyMap<number, readonly number[]>;
  learnedAt: number;
  memo: WordMemo;
  spans: Map<NewMemory, EvidenceSpan | null>;
}

/** Spacing, as a statement is compared: any run of it is one space. */
const spacing = /\s+/gu;

/** A statement's end as a sentence ends it, which saying it again may drop or add. */
const sentenceEnd = /[.!]+$/u;

/**
 * A statement as a restatement compares it: folded as search folds text
 * (words.ts `foldForSearch`: case, accents and Unicode's forms), its
 * spacing one space, and a final `.` or `!` taken off. Every other sign
 * stays, so "-5%" and "5%", "$5M" and "€5M", "> 100" and "< 100",
 * "1,500" and "1.500", "C++" and "C#" are never the same fact.
 */
const statementKeyOf = (statement: string): string =>
  foldForSearch(statement)
    .replaceAll(spacing, " ")
    .trim()
    .replace(sentenceEnd, "");

/** Whose word a memory is, as a restatement compares it: its kind, and the person or agent. */
const speakerKeyOf = (speaker: Speaker): [string, string | null] => {
  if (speaker.kind === "internal") {
    return [speaker.kind, speaker.person];
  }
  if (speaker.kind === "agent") {
    return [speaker.kind, speaker.agent];
  }
  return [speaker.kind, null];
};

/**
 * What a memory filed under no attribute is a restatement of another by:
 * the SHA-256 of its type, whose word it is, its value folded and its
 * statement as a restatement compares it (`statementKeyOf`), so the index
 * holds a fixed length whatever the statement's. Hashed before a
 * transaction.
 */
export const restatementOf = async ({
  type,
  speaker,
  value,
  statement,
}: {
  type: string;
  speaker: Speaker;
  value: string | null;
  statement: string;
}): Promise<string> =>
  await hashOf(
    encoder.encode(
      JSON.stringify([
        type,
        speakerKeyOf(speaker),
        foldName(value ?? ""),
        statementKeyOf(statement),
      ])
    )
  );

/**
 * What a newer memory of its lineage must match to end it (memories.ts
 * `newerSql`), using its stored cardinality. One-value attributes, and
 * many-value ones per value, compare its `value` folded, or the id of the
 * entity a relation relates to (`object`). A memory filed under no
 * attribute is a restatement of another when it says the same of the
 * same related entity, in the same speaker's word (`restatementOf`, then
 * the entity's id): so the
 * same fact said again by its source or its writer ends what it said
 * before, kept as history, and anything worded otherwise never does. For
 * an add and a restore (restore.ts) alike.
 */
export const valueKeyFor = (
  attribute: string | null | undefined,
  {
    value,
    object,
    restatement,
  }: { value: string | null; object: string | null; restatement: string }
): string | null => {
  if (attribute === null || attribute === undefined) {
    return `${restatement}:${object ?? ""}`;
  }
  return object ?? foldName(value ?? "");
};

/** What a newer memory of its lineage must match to end `memory` (`valueKeyFor`). */
const valueKeyOf = (
  { ids, restatements }: Into,
  memory: NewMemory,
  plan: Planned,
  index: number
): string | null =>
  valueKeyFor(memory.attribute, {
    value: memory.value ?? null,
    object: plan.object === undefined ? null : (ids[plan.object] ?? null),
    restatement: restatements[index] ?? "",
  });

/** The SHA-256 of `source`, which the add hashed before its transaction. */
const subjectOfSource = (
  subjects: ReadonlyMap<string, string>,
  source: string
): string => {
  const subject = subjects.get(source);
  if (subject === undefined) {
    throw new Error("The Brain did not hash a source it adds");
  }
  return subject;
};

/** The SHA-256 of `writer`'s lineage, which the add hashed before its transaction. */
const subjectOfWriter = (
  writers: ReadonlyMap<string, string>,
  writer: string
): string => {
  const subject = writers.get(writer);
  if (subject === undefined) {
    throw new Error("The Brain did not hash a writer it adds");
  }
  return subject;
};

/** Where a memory's basis puts it: its version, writer, lineage and place in that lineage. */
const basisOf = (
  into: Into,
  basis: NewMemory["basis"]
): {
  source: string | null;
  version: number | null;
  subject: string | null;
  writer: string | null;
  writerSubject: string | null;
  lineage: string;
  order: number;
} => {
  if (basis.kind === "writer") {
    return {
      source: null,
      version: null,
      subject: null,
      writer: basis.writer,
      writerSubject: subjectOfWriter(into.writers, basis.writer),
      lineage: lineageOfWriter(basis.writer),
      order: 0,
    };
  }
  // Its version held: checked for the add as asked (`writeAdd`).
  return {
    source: basis.source,
    version: basis.version,
    subject: subjectOfSource(into.subjects, basis.source),
    writer: null,
    writerSubject: null,
    lineage: lineageOfSource(basis.source),
    order: basis.version,
  };
};

/** The names and identifiers of the entities a memory mentions, kept as it gave them. */
const keepMentions = (into: Into, plan: Planned, row: number): void => {
  for (const at of plan.object === undefined
    ? [plan.about]
    : [plan.about, plan.object]) {
    const entity = into.entities[at];
    const entityRow = into.rows[at];
    if (entity !== undefined && entityRow !== undefined) {
      keepNames(into.sql, entityRow, row, entity.names, entity.identifiers);
    }
  }
};

/** The row of the store's own entity, if it has one: never made here. */
const ownEntityRowIfAny = (sql: SqlStorage): number | undefined =>
  sql
    .exec<{ entity: number }>("SELECT entity FROM own_entity WHERE id = 1")
    .toArray()[0]?.entity;

/**
 * The rows of what each memory of `asked` replaces (contract.ts
 * `NewMemory.replaces`), by its place in the add as asked: judged on the
 * add as asked, before anything is left out of it (people.ts), so whether
 * and how an add is refused never depends on what an erasure hid. Each
 * one named must be of the memory's lineage, about its entity, of the
 * add's readers (`readers`: so whoever reads one reads the other) and
 * readable by the add's reader (so none without one), no erasure hiding
 * it; and the memory names its entity by id or as the store's own, so
 * which entity it is about is known before anything is linked. Anything
 * else is refused, alike, as one there isn't. Each was stored before the
 * add, so is earlier in its lineage: a replacement never comes round to
 * itself.
 */
const replacedRowsOf = (
  sql: SqlStorage,
  asked: Adding,
  readers: string
): Map<number, number[]> => {
  const rows = new Map<number, number[]>();
  for (const [index, memory] of asked.memories.entries()) {
    if (memory.replaces === undefined) {
      continue;
    }
    const why = `memory ${index} replaces a memory it may not name`;
    const about = asked.entities.find(({ key }) => key === memory.about);
    let entity: number | undefined;
    if (about?.own === true) {
      entity = ownEntityRowIfAny(sql);
    } else if (about?.id !== undefined) {
      entity = entityRowOf(sql, about.id)?.row;
    }
    const { reader } = asked;
    if (
      entity === undefined ||
      reader === undefined ||
      memory.basis.kind !== "writer"
    ) {
      throw refused(why);
    }
    const ids = [...new Set(memory.replaces)];
    // A name can be unique for the add's audience but ambiguous to
    // the writer. A replacement ends a fact even across card boundaries,
    // so check the stored anchor against both views before recording it.
    const at = readMoment(sql);
    const seeds = [entity];
    const audience = resolveIdentity(sql, readers, at, seeds).membersOf(seeds);
    const writer = new Set(
      resolveIdentity(sql, reader, at, seeds).membersOf(seeds)
    );
    const found = sql
      .exec<{ row: number }>(
        `WITH ${readableSql}
        SELECT m.row FROM memories AS m
        WHERE m.id IN (SELECT value FROM json_each(?1))
          AND m.lineage = ?4 AND m.entity IN (SELECT value FROM json_each(?5))
          AND m.readers = ?6 AND ${visibleSql("m")}`,
        JSON.stringify(ids),
        reader.person,
        JSON.stringify(reader.groups),
        lineageOfWriter(memory.basis.writer),
        JSON.stringify(audience.filter((row) => writer.has(row))),
        readers
      )
      .toArray()
      .map(({ row }) => row);
    if (found.length !== ids.length) {
      throw refused(why);
    }
    rows.set(index, found);
  }
  return rows;
};

/**
 * Records that the memory of row `row`, the add's `index`th as asked,
 * replaces what the add as asked was checked to replace
 * (`replacedRowsOf`). Only a memory written records any: one an erasure
 * left out of the add records none.
 */
const keepReplaces = (into: Into, row: number, index: number): void => {
  for (const replaced of into.replaced.get(index) ?? []) {
    into.sql.exec(
      "INSERT INTO memory_replacements (memory, replaced) VALUES (?, ?)",
      row,
      replaced
    );
  }
};

const placementOf = (
  into: Into,
  plan: Planned | undefined,
  index: number
): Into => {
  const targets = into.replaced.get(index);
  const target = targets?.[0];
  if (plan === undefined || target === undefined || targets?.length !== 1) {
    return into;
  }
  const about = into.entities[plan.about];
  const subject = into.rows[plan.about];
  if (about === undefined || subject === undefined) {
    return into;
  }
  const keys =
    about.identifiers.length > 0
      ? about.identifiers.map((id) => ({
          type: id.type,
          folded: foldIdentifier(id),
          kind: about.kind,
        }))
      : about.names
          .map(foldName)
          .filter((name) => name.includes(" "))
          .map((folded) => ({ type: "name", folded, kind: about.kind }));
  if (keys.length === 0) {
    return into;
  }
  const { entity } = into.sql
    .exec<{ entity: number }>("SELECT entity FROM memories WHERE row=?", target)
    .one();
  if (
    entity === subject ||
    into.reader === undefined ||
    !matchesIdentity(into.sql, into.readers, into.learnedAt, subject, keys) ||
    !matchesIdentity(into.sql, into.reader, into.learnedAt, subject, keys)
  ) {
    return into;
  }
  // Only independently matched evidence can stand apart from the
  // supplied id when the bridge that authorized the correction disappears.
  const row = anchorOf(into.sql, { ...about, id: undefined }, null);
  const { id } = into.sql
    .exec<{ id: string }>("SELECT id FROM entities WHERE row=?", row)
    .one();
  return {
    ...into,
    rows: into.rows.with(plan.about, row),
    ids: into.ids.with(plan.about, id),
  };
};

/**
 * Writes `memory`, the add's `index`th, with its words and stems and the
 * names and identifiers of the entities it mentions, as it gave them.
 * Answers its id, and its row with what it rests on.
 */
const writeMemory = (
  into: Into,
  memory: NewMemory,
  plan: Planned | undefined,
  index: number
): { id: string; written: Written } => {
  const placement = placementOf(into, plan, index);
  const { sql, rows } = placement;
  const aboutRow = plan === undefined ? undefined : rows[plan.about];
  if (plan === undefined || aboutRow === undefined) {
    throw refused(`memory ${index} names an entity the add doesn't give`);
  }
  const based = basisOf(into, memory.basis);
  const extractor = into.extractors?.[index];
  if (into.extractors !== undefined && extractor === undefined) {
    throw new Error("A memory drawn without its extractor");
  }
  const id = crypto.randomUUID();
  const { row } = sql
    .exec<{ row: number }>(
      `INSERT INTO memories (id, entity, attribute, object, value, value_key,
        one_value, type, statement, quote, source, version, subject, writer,
        writer_subject, lineage, lineage_order, speaker, valid_from,
        valid_until, learned_at, readers, said_at, extractor,chunk_position,quote_start,quote_end)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      RETURNING row`,
      id,
      aboutRow,
      memory.attribute ?? null,
      plan.object === undefined ? null : (rows[plan.object] ?? null),
      memory.value ?? null,
      valueKeyOf(placement, memory, plan, index),
      plan.rule?.values === "one" ? 1 : 0,
      memory.type,
      memory.statement,
      memory.basis.quote ?? null,
      based.source,
      based.version,
      based.subject,
      based.writer,
      based.writerSubject,
      based.lineage,
      based.order,
      JSON.stringify(memory.speaker),
      memory.validFrom?.getTime() ?? null,
      memory.validUntil?.getTime() ?? null,
      into.learnedAt,
      into.readers,
      into.saidAt,
      extractor === undefined ? null : extractorRowOf(sql, extractor),
      ...spanColumns(into.spans.get(memory))
    )
    .one();
  keepReplaces(into, row, index);
  indexMemoryWords(sql, row, memory.statement, into.memo);
  keepMentions(placement, plan, row);
  return {
    id,
    written: {
      row,
      source: based.source,
      version: based.version,
      quote: memory.basis.quote ?? null,
    },
  };
};

/**
 * Marks version `version` of `source` fully extracted by the add `into`
 * writes (contract.ts `extracted`): every memory of an earlier version of
 * it ends then, for readers of the add and of that version (memories.ts).
 * Once per version and set of readers: a repeat changes nothing.
 */
const markExtracted = (
  sql: SqlStorage,
  { source, version }: { source: string; version: number },
  into: Into
): void => {
  const { learnedAt, readers, subjects } = into;
  // Its version held: checked for the add as asked (`checkAsAsked`).
  sql.exec(
    `INSERT OR IGNORE INTO memory_extractions
      (source, version, subject, lineage, at, readers)
    VALUES (?, ?, ?, ?, ?, ?)`,
    source,
    version,
    subjectOfSource(subjects, source),
    lineageOfSource(source),
    learnedAt,
    readers
  );
};

/** What an add hashes before its transaction (`hashesOf`), for its write (`writeAdd`). */
export interface AddHashes {
  key: string;
  hash: string;
  subjects: ReadonlyMap<string, string>;
  writers: ReadonlyMap<string, string>;
  /** Each memory's restatement key (`restatementOf`), in the add's order. */
  restatements: readonly string[];
  /** What its entities and speakers name, as a person's erasure closes them (people.ts). */
  naming: Naming;
}

// Reuse only identical, identified mentions in one audience and lineage
// scope. Names alone may become ambiguous. Both ends of a relation inherit
// its basis, and a key shared by different bases stays independent.
const addressesOf = (
  asked: Adding,
  naming: Naming,
  readers: string,
  basedReaders: readonly (string | null)[],
  writers: ReadonlyMap<string, string>
) => {
  const scopes = new Map<string, string | null>();
  for (const [index, { about, object, basis }] of asked.memories.entries()) {
    const scope = JSON.stringify([
      basedReaders[index],
      basis.kind === "writer" ? subjectOfWriter(writers, basis.writer) : null,
    ]);
    for (const key of object === undefined ? [about] : [about, object]) {
      const previous = scopes.get(key);
      scopes.set(
        key,
        previous === undefined || previous === scope ? scope : null
      );
    }
  }
  const addresses = new Map<string, string>();
  for (const [index, entity] of asked.entities.entries()) {
    const scope = scopes.get(entity.key);
    if (
      scope === null ||
      scope === undefined ||
      entity.own ||
      entity.id !== undefined ||
      entity.apart ||
      !entity.identifiers.length
    ) {
      continue;
    }
    const identifiers = [...new Set(naming.identifiers[index])].toSorted();
    // A person's nickname can vary across writes. A customer's only
    // identifier may be a contact address that erasure later removes.
    const names = [
      ...new Set(
        entity.names
          .map(foldName)
          .filter((name) => entity.kind !== "person" || name.includes(" "))
      ),
    ].toSorted();
    // The checked version's readers are known only inside transactionSync.
    const signature = JSON.stringify([
      readers,
      scope,
      entity.kind,
      identifiers,
      names,
    ]);
    addresses.set(
      entity.key,
      createHash("sha256").update(signature).digest("hex")
    );
  }
  const independent = new Set<string>();
  for (const { about, object } of asked.memories) {
    if (
      object !== undefined &&
      object !== about &&
      addresses.has(about) &&
      addresses.get(about) === addresses.get(object)
    ) {
      independent.add(about);
      independent.add(object);
    }
  }
  for (const key of independent) {
    addresses.delete(key);
  }
  return addresses;
};

/** `adding`'s change key, content and sources, hashed: what its write needs, made before it. */
export const hashesOf = async (adding: Adding): Promise<AddHashes> => {
  const key = await hashOf(encoder.encode(adding.change));
  const hash = await hashOf(
    encoder.encode(
      JSON.stringify([
        adding.access,
        adding.entities,
        adding.memories,
        adding.extracted ?? null,
      ])
    )
  );
  const sources = new Set([
    ...adding.memories.flatMap(({ basis }) =>
      basis.kind === "source" ? [basis.source] : []
    ),
    ...(adding.extracted === undefined ? [] : [adding.extracted.source]),
  ]);
  const subjects = new Map(
    await Promise.all(
      [...sources].map(
        async (source) => [source, await subjectOf(source)] as const
      )
    )
  );
  const restatements = await Promise.all(
    adding.memories.map(
      async ({ type, speaker, value, statement }) =>
        await restatementOf({ type, speaker, value: value ?? null, statement })
    )
  );
  const writers = new Map(
    await Promise.all(
      [
        ...new Set(
          adding.memories.flatMap(({ basis }) =>
            basis.kind === "writer" ? [basis.writer] : []
          )
        ),
      ].map(async (writer) => [writer, await writerSubjectOf(writer)] as const)
    )
  );
  const naming = await namingOf(
    adding.entities,
    adding.memories.map(({ speaker }) => speaker)
  );
  return { key, hash, subjects, writers, restatements, naming };
};

/**
 * Writes `adding` (above), or answers what its change added before, with
 * `hashes` made of it before (`hashesOf`), and its memories that rest on a
 * version before their source's current one judged against `texts`, the
 * current versions' texts (quotes.ts): `CurrentTextsNeededError` when one is
 * missing, writing nothing. Synchronous: run it in a transaction, which a
 * caller may share with checks of its own, so what it checks holds as the
 * add writes.
 */
export const writeAdd = (
  { storage, db, shared, vocabulary }: Omit<RememberStore, "bucket">,
  asked: DrawnAdding,
  { key, hash, subjects, writers, restatements, naming }: AddHashes,
  texts: CurrentTexts = new Map()
): AddedMemories => {
  // Refused as asked, before anything is left out of it.
  planOf(asked, vocabulary);
  const { sql } = storage;
  {
    // Nothing is added while a restore runs (restoring.ts): it writes a
    // lineage's memories in their order, which an add between would break.
    if (isRestoring(sql)) {
      throw new Error(restoringNow);
    }
    if (asked.writerEpoch !== undefined) {
      for (const subject of writers.values()) {
        requireWriterEpoch(sql, subject, asked.writerEpoch);
      }
    }
    const [before] = sql
      .exec<{ hash: string; answer: string }>(
        "SELECT hash, answer FROM memory_changes WHERE key = ?",
        key
      )
      .toArray();
    if (before !== undefined) {
      if (before.hash !== hash) {
        throw new Error(changeReused);
      }
      return answerSchema.parse(JSON.parse(before.answer));
    }
    // An identifier a person's erasure closed (people.ts) is left out,
    // and the rest written: answered as for an identifier the store holds
    // nowhere, so an add learns nothing of an erasure. Drawn from a source
    // (a memory rests on a version, or it marks one extracted), the erased
    // person's card is left out too, with what is about it or relates to
    // it: it is answered for none of them. Only extraction
    // speaks for an internal person in the shared store, and it leaves out
    // what is in an erased person's word before it writes: one here is a
    // host's fault. A repeat of an add made before answers above, as it was.
    // What each memory replaces, judged on the add as asked, before any
    // other refusal and anything an erasure leaves out (`replacedRowsOf`).
    const readers = readerSetKeyOf(asked.access);
    const replaced = replacedRowsOf(sql, asked, readers);
    if (naming.speakers.some((person) => isErasedPerson(sql, person))) {
      throw refused("it is in the word of a person an erasure took");
    }
    // Every check on the add as asked, then what an erasure leaves out,
    // then the write: whether and how an add is refused never depends on
    // who was erased.
    const basedReaders = checkAsAsked(sql, shared, asked, readers);
    const drawn =
      asked.extracted !== undefined ||
      asked.memories.some(({ basis }) => basis.kind === "source");
    const adding: Adding = {
      ...asked,
      ...(drawn
        ? leavingOutCards(sql, asked, naming.identifiers, vocabulary)
        : {
            entities: strippedOf(
              sql,
              asked.entities,
              naming.identifiers,
              vocabulary
            ).entities,
          }),
    };
    const planned = planOf(adding, vocabulary);
    // The set is stored (read sets match readers by it); memories name it
    // by its key alone, never its row id.
    readerSetOf(db, adding.access);
    // A supplied id can add evidence beyond the original signature. Retire
    // it before any implicit mention in this very add can reuse the anchor.
    for (const entity of adding.entities) {
      if (entity.id !== undefined) {
        sql.exec(
          "UPDATE entities SET address=NULL WHERE id=? AND address IS NOT NULL",
          entity.id
        );
      }
    }
    const addresses = addressesOf(
      asked,
      naming,
      readers,
      basedReaders,
      writers
    );
    // Erasure strips identifiers inside this transaction, after hashing.
    // Never use an address that includes a stripped identifier.
    const original = new Map(
      asked.entities.map((entity) => [entity.key, entity])
    );
    const rows = adding.entities.map((entity) =>
      anchorOf(
        sql,
        entity,
        original.get(entity.key) === entity
          ? (addresses.get(entity.key) ?? null)
          : null
      )
    );
    const ids = rows.map(
      (row) =>
        sql
          .exec<{ id: string }>("SELECT id FROM entities WHERE row = ?", row)
          .one().id
    );
    const into: Into = {
      sql,
      entities: adding.entities,
      rows,
      ids,
      readers,
      reader: asked.reader,
      shared,
      subjects,
      writers,
      restatements,
      saidAt: asked.saidAt ?? null,
      extractors: asked.extractors,
      replaced,
      learnedAt: stampWrite(sql),
      memo: new Map(),
      spans: storedSpans(sql, adding.memories, ({ basis }) =>
        basis.kind === "source" ? basis : undefined
      ),
    };
    // Each memory by its place in the add as asked: its restatement, and
    // what a refusal names.
    const made = adding.memories.map((memory, index) =>
      writeMemory(into, memory, planned[index], asked.memories.indexOf(memory))
    );
    const written = made.map((memory) => memory.written);
    judgeLate(sql, written, texts);
    const first = written.at(0);
    const last = written.at(-1);
    if (first !== undefined && last !== undefined) {
      // New evidence can split an identity, invalidating a pinned placement.
      invalidateAccess(sql);
      markJudged(sql, first.row, last.row);
    }
    const memories = made.map((memory) => memory.id);
    if (adding.extracted !== undefined) {
      markExtracted(sql, adding.extracted, into);
    }
    const receipts = identityBatches(rows, (batch) => {
      const identity = resolveIdentity(sql, readers, into.learnedAt, batch);
      return batch.map(identity.receipt);
    });
    const answer: AddedMemories = {
      memories,
      entities: Object.fromEntries(
        adding.entities.map(({ key: entityKey }, index) => [
          entityKey,
          receipts[index] ?? ids[index] ?? "",
        ])
      ),
    };
    sql.exec(
      "INSERT INTO memory_changes (key, hash, answer) VALUES (?, ?, ?)",
      key,
      hash,
      JSON.stringify(answer)
    );
    return answer;
  }
};

/**
 * What `needed` holds of `adding`'s quotes, read from the bucket one
 * version at a time, each text let go before the next is read: what a late
 * add's transaction asked for (`CurrentTextsNeededError`). A version whose
 * file is gone holds none (quotes.ts `heldIn`).
 */
const textsOf = async (
  bucket: BrainBucket,
  needed: CurrentTextsNeededError["needed"],
  adding: Adding
): Promise<Map<string, CurrentText>> => {
  const read = new Map<string, CurrentText>();
  for (const { source, row, file } of needed) {
    const quotes = adding.memories.flatMap(({ basis }) =>
      basis.kind === "source" && basis.source === source ? [basis.quote] : []
    );
    // oxlint-disable-next-line no-await-in-loop -- one text in memory at a time
    const object = await bucket.get(fileKeyOf(file));
    if (object === null) {
      // As a read of a version whose file is gone says it (sources.ts).
      log.warn("brain.version_file_missing", {});
    }
    // oxlint-disable-next-line no-await-in-loop -- one text in memory at a time
    const text = object === null ? null : await object.text();
    read.set(source, { row, file, held: heldIn(text, quotes) });
  }
  return read;
};

/**
 * Adds `adding` (above), or answers what its change added before. Its
 * memories are readable by its `access` (and, resting on a version, by
 * that version's readers too: memories.ts). A memory resting on a version
 * before its source's current one needs that current version's text: the
 * transaction asks for it, the file is read, and the add is made again
 * with it, again whenever a newer version landed while it read, so it is
 * judged against the version current as it is written.
 */
export const addMemories = async (
  store: RememberStore,
  adding: Adding
): Promise<AddedMemories> => {
  // Checked before anything is hashed, as the add always was.
  planOf(adding, store.vocabulary);
  const hashes = await hashesOf(adding);
  const attempt = (given: CurrentTexts): AddedMemories =>
    store.storage.transactionSync(() => writeAdd(store, adding, hashes, given));
  let texts: CurrentTexts = new Map();
  for (;;) {
    try {
      return attempt(texts);
    } catch (error) {
      if (!(error instanceof CurrentTextsNeededError)) {
        throw error;
      }
      texts = new Map([
        ...texts,
        // oxlint-disable-next-line no-await-in-loop -- read again only when a newer version landed
        ...(await textsOf(store.bucket, error.needed, adding)),
      ]);
    }
  }
};
