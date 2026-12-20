import { z } from "zod";

import { invalidateAccess } from "./access-epoch.ts";
import {
  entityAttributes,
  factSidesShown,
  memoryAttributeSchema,
  memoryTypes,
  recallLimit,
  speakerSchema,
} from "./contract.ts";
import type {
  ContestedCursor,
  ContestedFact,
  ContestedPage,
  ErasedMemory,
  MemoriesCursor,
  MemoriesRead,
  EntityId,
  Memory,
  MemoryChangeOutcome,
  MemoryId,
  PersonReader,
  Reader,
  RetiredMemory,
  SourceVersionRef,
} from "./contract.ts";
import { exactsOf, foundIn, referenceWords } from "./exact.ts";
import type { ProjectionScope } from "./identity.ts";
import {
  identityOfMemories,
  identityBatches,
  memoryScope,
  maxIdentityRows,
  memoryProjection,
  resolveIdentity,
} from "./identity.ts";
import {
  readableKeysSql,
  unerasedSql,
  versionVisibleSql,
  visibleSql,
} from "./memory-access.ts";
import { removeMemoryVectors } from "./memory-vectors.ts";
import { byWordsFound } from "./order.ts";
import type { MemoryOrder, WordsOrder } from "./order.ts";
import { groupSetsSql, readableSql } from "./reader-sets.ts";
import { termsOf, wordsOf, holdsTerm } from "./words.ts";

export {
  readableKeysSql,
  versionVisibleSql,
  visibleSql,
  unerasedSql,
  erasedBySql,
  writerErasedAfterSql,
} from "./memory-access.ts";
// Memories (contract.ts "Memories and entities"): small dated statements
// about an entity, each of one lineage (the source it rests on, or its
// writer), never written over. Identity is resolved per reader.
// What is current is read, never stored: a
// memory is ended by a newer one of its lineage about the same entity and
// one-value attribute (or the same value, for one of many), or, filed
// under no attribute, by a newer one of its lineage that restates it
// (remember.ts `valueKeyFor`), counted only when the reader may read the
// newer one, so a reader is told what a
// store without the memories hidden from them would tell; or by its
// writer retiring it, the one change ever written to what it says; or, for a
// memory resting on a version before its source's current one, by that
// version's text no longer holding its quote (quotes.ts). A time-bound
// one stops being current at its end (`validUntil`).
//
// Every statement here filters by the reader inside itself, before
// anything is ordered, counted or capped: a memory's own set of readers,
// and, when it rests on a version, that version's readers and the
// source's current version's, the version not hidden by an erasure
// (`visibleSql`). So narrowing a source, or erasing it, hides what was
// drawn from it from the next statement on, history included.
//
// Contested and confirmed are read the same way: a memory is contested
// when the reader may read another current memory of the same entity and
// one-value attribute that says something else (one lineage has one
// current memory of it, so that one is of another lineage); a
// confirmation counts for a reader who may read the memory and every
// memory it was confirmed over.
//
// The statements bind the reader as `readableSql` does (`?2` the person,
// `?3` their groups), the moment what the store learned is read at `?4`
// (milliseconds: the read's moment, or an earlier one asked), the moment
// the dates a fact is true are judged at `?20` (`validSql`: when unbound,
// `?4`), and the limit at `?5`.

/**
 * Whether the memory `alias` was retired by its writer by the moment `at`
 * (an expression, milliseconds). A retired memory stays history, read
 * where history is asked for (`readMemories` with `history`), and gives
 * nothing to any other read: no name, no match of a name or identifier
 * asked, no mention that makes its entity seen (entities.ts), so nothing
 * those reads answer rests on a memory every pin check withholds
 * (`readableMemories`).
 */
export const retiredSql = (alias: string, at: string): string =>
  `(${alias}.retired_at IS NOT NULL AND ${alias}.retired_at <= ${at})`;

/**
 * The moment the dates a fact is true are judged at: `?20`, a read as of a
 * moment ahead of what the store learned; else `?4`, the moment what the
 * store learned is read at. A statement that binds no `?20` judges both
 * at `?4`.
 */
const validSql = "coalesce(?20, ?4)";

/** When a memory starts to count: when it was learned, or its world start if later. */
const startSql = (alias: string): string =>
  `max(${alias}.learned_at, coalesce(${alias}.valid_from, ${alias}.learned_at))`;

/**
 * When the memory `alias` went out by `at` (quotes.ts): the add of its
 * source's current version, when that version is the one its source's
 * memories were judged against and the memory is out. One row or none:
 * a seek of `memory_outs` that finds nothing for a memory never put out.
 */
const outSql = (alias: string, at: string, only = ""): string => `
  SELECT current.added_at AS at FROM memory_outs AS out
  -- The out row first, by its key: one row read (workerd counts a seek
  -- that finds nothing as one) for a memory never out.
  CROSS JOIN current_versions AS pointer
    ON pointer.source = ${alias}.source AND pointer.judged_row = pointer.version_row
  CROSS JOIN source_versions AS current ON current.row = pointer.version_row
  WHERE out.memory = ${alias}.row AND current.added_at <= ${at} ${only}`;

const eligibleAt = (
  valid: string
) => `m.learned_at<=?4 AND ${startSql("m")}<=${valid} AND NOT ${retiredSql("m", "?4")}
 AND (m.source IS NULL OR NOT EXISTS (${outSql("m", "?4")})) AND ${visibleSql("m")}`;
export const eligibleReport = eligibleAt("?4");

/**
 * The newer memories of `alias`'s lineage that end it, by the order of
 * its lineage (a later version's, or a later row of the same), about the
 * same entity and attribute and, for an attribute of many values, the
 * same value; for a memory filed under no attribute, a restatement of it
 * (remember.ts `valueKeyFor`); and those that name it as one they replace
 * (`memory_replacements`, contract.ts `NewMemory.replaces`: of its
 * lineage, entity and readers, as their add checked), whatever their
 * attribute: each learned by `learned` and started by
 * `valid` (its world start, or when it was learned), and not out by
 * `learned`. One of the first two ends nothing once retired by then, so
 * forgetting a newer value makes the one before current again; a
 * replacement ends what it names retired or not, as its writer said, until
 * an undo of it (`retireMemory`), as read at `learned`; nor does one whose
 * quote left its source (quotes.ts), so a source that says "Anna", then
 * "Bob", then "Anna" again, with no memory drawn from the last, has Anna
 * current again. `visible` keeps to those the reader may read, so a
 * restatement merges what one says twice only for a reader of the newer:
 * nobody reads a memory they couldn't before. `only` narrows them further
 * (a condition on `newer`).
 */
export const newerSql = (
  alias: string,
  learned: string,
  valid: string,
  visible: boolean,
  only = ""
): string => {
  // Two seeks, one for each kind of attribute, never an OR between them:
  // an OR kept `value_key` out of the index (`memories_lineage_value_idx`),
  // so a memory of many values read every memory of its lineage. The
  // second compares the attribute with IS, which the index takes as it
  // takes =, so one filed under none (one_value 0, attribute null) seeks
  // its restatements the same way.
  const named = `
    AND (newer.lineage_order > ${alias}.lineage_order
      OR (newer.lineage_order = ${alias}.lineage_order AND newer.row > ${alias}.row))
    AND newer.learned_at <= ${learned}
    AND ${startSql("newer")} <= ${valid}
    AND NOT EXISTS (${outSql("newer", learned)})
    AND ${visible ? visibleSql("newer") : unerasedSql("newer")}
    ${only}`;
  const rest = `${named}
    AND (newer.retired_at IS NULL OR newer.retired_at > ${learned})`;
  // One term of the statement it is in, whose compound holds few
  // (workerd's SQLite): its three ways in a compound of their own.
  return `
  SELECT at FROM (
  SELECT ${startSql("newer")} AS at FROM memories AS newer
  WHERE ${alias}.one_value = 1
    AND newer.entity = ${alias}.entity
    AND newer.attribute = ${alias}.attribute
    AND newer.lineage = ${alias}.lineage${rest}
  UNION ALL
  SELECT ${startSql("newer")} AS at FROM memories AS newer
  WHERE ${alias}.one_value = 0
    AND newer.entity = ${alias}.entity
    AND newer.attribute IS ${alias}.attribute
    AND newer.lineage = ${alias}.lineage
    AND newer.value_key = ${alias}.value_key${rest}
  UNION ALL
  SELECT ${startSql("newer")} AS at FROM memory_replacements AS named
  -- A named replacement follows the row even after its subject moves
  -- off this card. Its lineage, visibility and dates need no projection.
  CROSS JOIN main.memories AS newer ON newer.row = named.memory
  WHERE named.replaced = ${alias}.row
    AND (named.undone_at IS NULL OR named.undone_at > ${learned})${named}
  )`;
};

/**
 * The later versions of `alias`'s source marked fully extracted by `?4`,
 * for readers of both the add that marked it and that version: each ends
 * every memory of an earlier version of it, whatever its attribute
 * (contract.ts `extracted`); a thread's never do, each version being one
 * message (`NewSource.thread`). The thread is asked of a mark found, so a
 * memory with none reads nothing more.
 */
const extractedSql = (alias: string, only = ""): string => `
  SELECT extracted.at AS at FROM memory_extractions AS extracted
  WHERE extracted.lineage = ${alias}.lineage ${only}
    AND extracted.version > ${alias}.lineage_order
    AND extracted.at <= ?4
    AND extracted.readers IN (${readableKeysSql})
    AND ${versionVisibleSql("extracted.source", "extracted.version")}
    AND NOT EXISTS (
      SELECT 1 FROM source_subjects AS kept
      WHERE kept.source = extracted.source AND kept.thread = 1
    )`;

/**
 * Every moment something other than its own text ended `m` for the reader
 * by `?4`: retired, a newer memory of its lineage, a later version marked
 * fully extracted (`endedAtSql`).
 */
const replacingsSql = `
  SELECT m.retired_at AS at WHERE m.retired_at IS NOT NULL AND m.retired_at <= ?4
  UNION ALL${newerSql("m", "?4", validSql, true)}
  UNION ALL${extractedSql("m")}`;

/**
 * When the reader saw `m` stop being believed, as of `?4`: retired then,
 * or ended by a newer memory of its lineage they may read, from its
 * start, or by a later version of its source marked fully extracted, or
 * out (`outSql`: its source's current version, which the reader may read,
 * no longer holds its quote); never before it was learned itself (an
 * older version's memory that came late is history from the start). Null
 * while believed.
 */
export const endedAtSql = `max(m.learned_at, (SELECT min(at) FROM (${replacingsSql}
  UNION ALL${outSql("m", "?4")}
)))`;

/**
 * Whether version `version` of `m`'s source replaced `m` for the reader as
 * of `?4`: the first thing other than its own text that ended it
 * (`replacingsSql`) is a memory of that version or its mark of being fully
 * extracted. A memory that left only because a version's text no longer
 * holds its quote is credited to no version (`outOnlySql`). What the
 * reader may not read ends nothing here either (version-change.ts).
 */
export const endedByVersionSql = (version: string): string => `(
  (SELECT min(at) FROM (${replacingsSql}
  )) = (SELECT min(at) FROM (${newerSql("m", "?4", validSql, true, `AND newer.version = ${version}`)}
    UNION ALL${extractedSql("m", `AND extracted.version = ${version}`)}
  ))
)`;

/**
 * Whether `m` stopped being believed for the reader as of `?4` only because
 * its source's current version, which is version `version`, no longer
 * holds its quote (`outSql`): nothing else ended it (`replacingsSql`).
 */
export const outOnlySql = (version: string): string => `(
  EXISTS (${outSql("m", "?4", `AND current.version = ${version}`)})
  AND NOT EXISTS (${replacingsSql})
)`;

/** A current rival of `m` the reader may read: judged current, same fact, another value. */
const rivalSql = `
    SELECT 1 FROM judged AS other
    JOIN memories AS rival ON rival.row = other.row
    WHERE other.is_current = 1 AND m.one_value = 1
      AND rival.entity = m.entity
      AND rival.attribute = m.attribute AND rival.value_key IS NOT m.value_key`;

/**
 * The latest confirmation of `m` that counts for the reader, as JSON (its
 * row too, for what it rests on), or null: one made over memories they
 * may all read, and over every current rival they may read, so one made
 * without seeing a rival never ranks first for a reader who sees it. A
 * memory it was made over that its writer retired since still decides
 * this by whether the reader may read it: a reader who never could learns
 * nothing from its retirement.
 */
const confirmationSql = `(
  SELECT json_object('by', confirmed.person, 'at', confirmed.at, 'row', confirmed.row)
  FROM memory_confirmations AS confirmed
  WHERE confirmed.memory = m.row AND confirmed.at <= ?4
    AND NOT EXISTS (
      SELECT 1 FROM memory_confirmed_over AS overruled
      LEFT JOIN memories AS other ON other.row = overruled.memory
      WHERE overruled.confirmation = confirmed.row AND (other.entity IS NOT m.entity OR NOT ${visibleSql("other")})
    )
    AND NOT EXISTS (${rivalSql}
      AND rival.row NOT IN (
        SELECT memory FROM memory_confirmed_over WHERE confirmation = confirmed.row
      )
    )
  ORDER BY confirmed.at DESC, confirmed.row DESC
  LIMIT 1
)`;

/** A memory as the statements below return it. */
export interface MemoryRow extends Record<string, SqlStorageValue> {
  row: number;
  entity_row: number;
  one_value: number;
  id: string;
  about: string;
  attribute: string | null;
  object: string | null;
  value: string | null;
  value_key: string | null;
  lineage: string;
  type: string;
  statement: string;
  quote: string | null;
  source: string | null;
  evidence_week: string | null;
  version: number | null;
  writer: string | null;
  speaker: string;
  valid_from: number | null;
  valid_until: number | null;
  learned_at: number;
  ended_at: number | null;
  superseded_by: string | null;
  superseded_at: number | null;
  previous: string | null;
  is_current: number;
  contested: number;
  confirmation: string | null;
}

// The same two lineage keys and ordering as newerSql. Rank only
// visible, started, unretired reports whose quote still stands. Expiry
// and named replacements may end the winner but never revive a loser.
const reportGroup = (subject: string) =>
  `${subject},m.attribute,m.lineage,CASE WHEN m.one_value=0 THEN m.value_key END`;
// SQLite takes the other columns from the row supplying a single max.
// Version (zero for writers) and row are nonnegative integers. Compare
// them as a pair, including late arrivals from an earlier version.
const latestReport = "max(printf('%016x%016x',m.lineage_order,m.row))";

/** What a statement over memories is made of (`memoriesSql`). */
export interface MemoriesQuery {
  scope?: ProjectionScope;
  /** Eliminate superseded candidates before judging rivals. Keep the
   * complete memory set for checking what confirmations rested on. */
  currentOnly?: boolean;
  /** Common tables the others use, after `readable`. */
  prelude?: string;
  /** The memories asked about, as rows (`row`). */
  base: string;
  /** Which of them to return, with `judged` and `m` (the memory) at hand. */
  filter: string;
  /** Their order. */
  order: string;
  /** More columns for the caller. */
  columns?: string;
  /**
   * The statement over the rows, given them as the common table `rows`:
   * what is returned of them, in which order. Without it, the rows
   * themselves, by `order`, at most `?5`.
   */
  outer?: string;
  seeds?: string;
  preferred?: boolean;
  /** All relation ends for a card, or just outgoing one-value objects for comparisons. */
  relations?: boolean | "one" | "attribute" | "changed";
  /** Known starting subjects, when the resolver itself discovers the other ends. */
  anchors?: string;
}

/**
 * A statement over the memories `base` names, as the reader sees them as
 * of `?4`: each with when it ended for them, whether it is current then,
 * contested, and its latest confirmation they may see. Every memory the
 * reader may not read is left out before anything is judged, so the
 * memories a reader may read are judged alike whatever else is stored. The
 * memories that may contest one asked about (the same entity and
 * one-value attribute) are judged with them, and returned only if asked
 * about too.
 */
export const memoriesSql = ({
  prelude,
  base,
  filter,
  order,
  columns = "",
  outer,
  seeds,
  preferred,
  relations = false,
  anchors: supplied,
  currentOnly = false,
  scope,
}: MemoriesQuery) => {
  const tables = `
WITH ${readableSql},${prelude === undefined ? "" : `\n${prelude},`}
base AS MATERIALIZED (${base}),
candidates AS MATERIALIZED (
  SELECT row FROM base
  UNION
  SELECT partner.row FROM (
    SELECT DISTINCT asked.entity, asked.attribute FROM base
    CROSS JOIN memories AS asked ON asked.row=base.row AND asked.one_value=1
  ) fact CROSS JOIN memories AS partner
    ON partner.attribute=fact.attribute AND partner.entity=fact.entity
),
${
  currentOnly
    ? `latest AS (
 SELECT m.row, ${latestReport} FROM candidates c
 CROSS JOIN memories m ON m.row=c.row WHERE ${eligibleAt(validSql)} GROUP BY ${reportGroup("m.entity")}
),`
    : ""
}
seen AS MATERIALIZED (
  SELECT m.row AS row, ${endedAtSql} AS ended_at, m.learned_at,
    (m.valid_from IS NULL OR m.valid_from <= ${validSql}) AND
    (m.valid_until IS NULL OR m.valid_until > ${validSql}) AS valid,
    m.one_value AND m.source IS NOT NULL AND m.said_at IS NOT NULL AS dated
  FROM ${currentOnly ? "latest" : "candidates"} c
  CROSS JOIN memories AS m ON m.row=c.row
  WHERE ${currentOnly ? "1" : `m.learned_at <= ?4 AND ${visibleSql("m")}`}
),
-- Only verified source assertions may revise another source. Neither
-- ingestion order nor the outside speaker tag identifies an author.
dated AS MATERIALIZED (
 SELECT m.row,m.id,m.entity,m.value_key,m.said_at AS asserted,
  first_value(m.value_key) OVER (PARTITION BY m.entity,m.attribute,json_extract(m.speaker,'$.person')
   ORDER BY m.said_at DESC,m.value_key DESC) AS highest_value,
  first_value(m.id) OVER newest AS successor,
  first_value(m.row) OVER newest AS successor_row,
  first_value(m.value_key) OVER newest AS latest_value,
  first_value(m.said_at) OVER newest AS latest_at,
  first_value(m.learned_at) OVER newest AS learned
 FROM seen a CROSS JOIN memories m ON m.row=a.row
 WHERE a.dated AND a.valid AND a.ended_at IS NULL
   AND json_extract(m.speaker,'$.kind')='internal'
 WINDOW newest AS (PARTITION BY m.entity,m.attribute,json_extract(m.speaker,'$.person')
   ORDER BY m.said_at DESC,m.value_key,m.id DESC)
),
resolutions AS (
 SELECT c.memory,o.memory AS rival FROM memory_confirmations c
 JOIN memory_confirmed_over o ON o.confirmation=c.row
 JOIN memories target ON target.row=c.memory
 WHERE c.at<=?4 AND NOT EXISTS (
   SELECT 1 FROM memory_confirmed_over x LEFT JOIN memories other ON other.row=x.memory
   WHERE x.confirmation=c.row AND (other.entity IS NOT target.entity OR NOT ${visibleSql("other")}))
),
revisions AS MATERIALIZED (
 SELECT d.*,row_number() OVER (PARTITION BY successor ORDER BY asserted DESC,id DESC) AS position FROM dated d WHERE d.asserted<d.latest_at AND d.value_key IS NOT d.latest_value
 AND d.highest_value=d.latest_value
 AND NOT EXISTS (SELECT 1 FROM resolutions WHERE memory=d.row AND rival=d.successor_row)
),
-- Keep the expensive window and confirmation checks lazy. A writer's
-- own profile, for instance, contains no dated source assertions.
revision_of AS MATERIALIZED (
 SELECT a.*,
   CASE WHEN a.dated THEN (
     SELECT json_array(r.successor,r.latest_at,r.learned) FROM revisions r WHERE r.row=a.row
   ) END AS revision,
   CASE WHEN a.dated THEN (
     SELECT id FROM revisions r WHERE r.successor_row=a.row AND r.position=1
   ) END AS previous
 FROM seen a
),
judged AS MATERIALIZED (
 SELECT row, CASE WHEN revision IS NULL THEN ended_at ELSE max(learned_at,revision ->> 2) END AS ended_at,
   ended_at IS NULL AND valid AND revision IS NULL AS is_current,
   revision ->> 0 AS superseded_by, revision ->> 1 AS superseded_at, previous
 FROM revision_of
)`;
  const select = `
SELECT m.row AS row, about.row AS entity_row, m.id AS id, about.id AS about,
  m.attribute AS attribute, m.one_value AS one_value, object.id AS object, m.value AS value,
  m.value_key AS value_key, m.lineage AS lineage, m.type AS type,
  m.statement AS statement, m.quote AS quote, m.source AS source,
  (SELECT evidence_week FROM source_versions WHERE source = m.source AND version = m.version) AS evidence_week,
  m.version AS version, m.writer AS writer, m.speaker AS speaker,
  m.valid_from AS valid_from, m.valid_until AS valid_until,
  m.learned_at AS learned_at, judged.ended_at AS ended_at,
  judged.is_current AS is_current,judged.superseded_by,judged.superseded_at,judged.previous,
  (judged.is_current = 1 AND EXISTS (${rivalSql})) AS contested,
  ${confirmationSql} AS confirmation${columns}
FROM judged
JOIN memories AS m ON m.row = judged.row
JOIN entities AS about ON about.row = m.entity
LEFT JOIN entities AS object ON object.row = m.object
WHERE judged.row IN (SELECT row FROM base) AND ${filter}`;
  const statement =
    outer === undefined
      ? `${tables}${select}\nORDER BY ${order}\nLIMIT ?5`
      : `${tables},\nrows AS (${select}\n)\n${outer}`;
  const anchors = `WITH ${readableSql},${prelude === undefined ? "" : `${prelude},`}
 initial AS MATERIALIZED (${base})
 SELECT m.entity,m.object ${relations === "changed" ? ", m.one_value AND m.object IS NOT NULL AS expand" : ""}
 FROM initial CROSS JOIN memories m ON m.row=initial.row
 WHERE m.learned_at<=?4 AND ${visibleSql("m")} AND ?20 IS ?20
 ${seeds === undefined ? "" : ` UNION ALL ${seeds}`}`;
  return {
    statement,
    anchors: supplied ?? anchors,
    scope,
    preferred,
    relations,
  };
};

export type MemoryStatement = ReturnType<typeof memoriesSql> & {
  whole?: number[];
  preferredRow?: number;
};

const relationAttributes = Object.values(entityAttributes).flatMap((rules) =>
  Object.entries(rules).filter(([, rule]) => "relation" in rule)
);
const oneValueRelations = {
  attributes: [
    ...new Set(
      relationAttributes
        .filter(([, rule]) => rule.values === "one")
        .map(([name]) => name)
    ),
  ],
};

// Attribute queries bind their attribute at ?6. Seek only outgoing
// objects for that attribute, or both directions for a whole card.
const relationsOf = (
  query: MemoryStatement,
  attribute: SqlStorageValue | undefined,
  subjects: Set<number>
) => {
  if (query.relations === "one") {
    return oneValueRelations;
  }
  // Only a changed relation subject can have competing targets.
  if (query.relations === "changed") {
    return subjects.size
      ? { ...oneValueRelations, whole: [...subjects] }
      : false;
  }
  if (query.relations === "attribute" && typeof attribute === "string") {
    return relationAttributes.some(([name]) => name === attribute)
      ? { attributes: [attribute] }
      : false;
  }
  if (query.relations === false) {
    return false;
  }
  return query.whole === undefined ? true : { whole: query.whole };
};

export const executeMemories = <T extends Record<string, SqlStorageValue>>(
  sql: SqlStorage,
  query: MemoryStatement,
  reader: Reader,
  at: number,
  ...bindings: SqlStorageValue[]
) => {
  const rows = new Set<number>();
  const subjects = new Set<number>();
  for (const { entity, object, expand } of sql.exec<{
    expand: number | null;
    entity: number | null;
    object: number | null;
  }>(query.anchors, ...bindings)) {
    if (entity !== null) {
      rows.add(entity);
      if (expand === 1) {
        subjects.add(entity);
      }
    }
    if (object !== null) {
      rows.add(object);
    }
  }
  const [first] = bindings;
  return memoryProjection(
    sql,
    reader,
    at,
    [...rows],
    query.preferredRow ??
      (query.preferred === true && typeof first === "number"
        ? first
        : undefined),
    relationsOf(query, bindings[5], subjects),
    query.scope
  )<T>(query.statement, ...bindings);
};

/** The latest stamp a write was given, or 0 before the first. */
const latestStamp = (sql: SqlStorage): number =>
  sql
    .exec<{ latest: number }>("SELECT latest FROM memory_stamps WHERE id = 1")
    .toArray()
    .at(0)?.latest ?? 0;

/** The stamp the next write gets (`stampWrite`), not yet kept. */
export const nextStamp = (sql: SqlStorage): number =>
  Math.max(Date.now(), latestStamp(sql)) + 1;

/** `stamp` kept as the latest a write was given. */
const keepStamp = (sql: SqlStorage, stamp: number): void => {
  sql.exec(
    `INSERT INTO memory_stamps (id, latest) VALUES (1, ?1)
    ON CONFLICT (id) DO UPDATE SET latest = ?1`,
    stamp
  );
};

/**
 * Stamps a write of memories (an add's memories, a confirmation, a
 * retire, an extraction mark), in the caller's transaction: after now, and
 * after every stamp before it (`memory_stamps`), so a read given a moment
 * (`readMoment`) never sees a write made after it, in its own millisecond
 * too, and sees every write made before it. Ahead of the real clock by
 * at most 1 ms plus the number of writes in the current millisecond.
 */
export const stampWrite = (sql: SqlStorage): number => {
  const stamp = nextStamp(sql);
  keepStamp(sql, stamp);
  return stamp;
};

/**
 * Keeps `at` as the latest stamp if it is later, in the caller's
 * transaction: a writer's erasure (erasure.ts), so every write after it,
 * also after a replay of it into an older copy of the store, is stamped
 * after it. Never lowers it.
 */
export const raiseStamp = (sql: SqlStorage, at: number): void => {
  if (at > latestStamp(sql)) {
    keepStamp(sql, at);
  }
};

/**
 * The moment a read of now is given: now, or the latest stamp if later,
 * so it sees every write made before it; what its cursor carries. If the
 * clock goes back, reads keep to the latest stamp until it catches up:
 * `learnedAt` can then be ahead of the clock, and the dates a fact is
 * true are judged at that moment, so one valid a little longer can read
 * as ended until the clock is past it.
 */
export const readMoment = (sql: SqlStorage): number =>
  Math.max(Date.now(), latestStamp(sql));

/** The lineage of a writer's memories. */
export const lineageOfWriter = (writer: string): string => `writer:${writer}`;

/** The lineage of the memories drawn from a source, every version of it. */
export const lineageOfSource = (source: string): string => `source:${source}`;

/** A date of a memory, from its milliseconds. */
const dateOf = (at: number | null): Date | null =>
  at === null ? null : new Date(at);

/** A confirmation as `confirmationSql` builds it. */
const confirmationSchema = z.strictObject({
  by: z.string(),
  at: z.number(),
  row: z.number(),
});

/** A memory's type as stored. */
const memoryTypeSchema = z.enum(memoryTypes);

/** A confirmation as `confirmationSql` gives it, or none. */
const confirmationOf = (
  json: string | null
): { by: string; at: number; row: number } | null => {
  if (json === null) {
    return null;
  }
  return confirmationSchema.parse(JSON.parse(json));
};

/** `row` as the contract's `Memory`. */
export const memoryOf = (row: MemoryRow): Memory => {
  const confirmed = confirmationOf(row.confirmation);
  return {
    id: row.id,
    about: row.about,
    attribute:
      row.attribute === null
        ? null
        : memoryAttributeSchema.parse(row.attribute),
    object: row.object,
    value: row.value,
    type: memoryTypeSchema.parse(row.type),
    statement: row.statement,
    quote: row.quote,
    source:
      row.source === null || row.version === null
        ? null
        : { source: row.source, version: row.version },
    writer: row.writer,
    speaker: speakerSchema.parse(JSON.parse(row.speaker)),
    validFrom: dateOf(row.valid_from),
    validUntil: dateOf(row.valid_until),
    learnedAt: new Date(row.learned_at),
    endedAt: dateOf(row.ended_at),
    ...(row.superseded_by !== null && row.superseded_at !== null
      ? {
          supersededBy: row.superseded_by,
          supersededAt: new Date(row.superseded_at),
        }
      : {}),
    confirmed:
      confirmed === null
        ? null
        : { by: confirmed.by, at: new Date(confirmed.at) },
    contested: row.contested === 1,
  };
};

/** Most bindings before `?20` (`validSql`): `?6` to `?19`. */
const bindingsBeforeValid = 14;

/**
 * As `memoryRows`, with the moment the dates a fact is true are judged at
 * (`?20`), when not `at`.
 */
const memoryCursorAt = <T extends Record<string, SqlStorageValue>>(
  sql: SqlStorage,
  statement: MemoryStatement,
  valid: number | null,
  first: SqlStorageValue,
  reader: Reader,
  at: number,
  limit: number,
  ...rest: SqlStorageValue[]
) =>
  executeMemories<T>(
    sql,
    statement,
    reader,
    at,
    first,
    reader.person,
    memoryScope(reader),
    at,
    limit,
    ...rest,
    ...Array.from<null>({ length: bindingsBeforeValid - rest.length }).fill(
      null
    ),
    valid
  );

export const memoryRowsAt = (
  ...args: Parameters<typeof memoryCursorAt>
): MemoryRow[] => memoryCursorAt<MemoryRow>(...args).toArray();

/** Runs a statement over memories with its bindings, as rows. */
export const memoryRows = (
  sql: SqlStorage,
  statement: MemoryStatement,
  first: SqlStorageValue,
  reader: Reader,
  at: number,
  limit: number,
  ...rest: SqlStorageValue[]
): MemoryRow[] =>
  memoryRowsAt(sql, statement, null, first, reader, at, limit, ...rest);

/** The row and kind of the entity `id`, or none. */
export const entityRowOf = (
  sql: SqlStorage,
  id: EntityId
): { row: number; kind: string } | undefined =>
  sql
    .exec<{ row: number; kind: string }>(
      "SELECT row, kind FROM entities WHERE id = ?",
      id
    )
    .toArray()
    .at(0);

export const subjectAnchorSql =
  "SELECT ?1 AS entity,NULL AS object WHERE ?20 IS ?20";

// A hub may have more neighbours than an identity walk can hold. Seek
// the card's own reports first. A confirmation can lose its standing
// after projection, so offer those rows in both positions in page order.
// Only the position the full judgement supports is returned.
const cardCandidatesSql = (history: boolean) => `WITH ${readableSql},
reports AS (
 SELECT m.row,?1 AS subject FROM identity_map i CROSS JOIN memories m ON m.entity=i.anchor
 WHERE i.card=?1 AND (?6 IS NULL OR m.attribute=?6)
 UNION ALL SELECT m.row,m.entity FROM identity_map i CROSS JOIN memories m ON m.object=i.anchor
 WHERE i.card=?1 AND ?6 IS NULL AND m.entity NOT IN (SELECT anchor FROM identity_map WHERE card=?1)
),
-- Collapse restatements on the requested card before paging. For
-- incoming reports keep subjects distinct until the other end is walked.
ranked AS (
 SELECT m.row,m.attribute,m.learned_at,m.id,
   ${history ? "1" : latestReport}
 FROM reports r CROSS JOIN memories m ON m.row=r.row
 WHERE ${history ? `m.learned_at<=?4 AND ${visibleSql("m")}` : eligibleAt("?5")}
 ${history ? "" : `GROUP BY ${reportGroup("r.subject")}`}
),
positions AS (
 SELECT m.row,m.attribute,m.learned_at,m.id,rank.value AS unconfirmed
 FROM ranked m CROSS JOIN json_each('[0,1]') rank
 WHERE (rank.value=1 OR EXISTS(SELECT 1 FROM memory_confirmations c WHERE c.memory=m.row AND c.at<=?4))
)
SELECT row,unconfirmed FROM positions
WHERE ?7=0 OR (attribute IS NULL, coalesce(attribute,''),unconfirmed,-learned_at)
  > (?8,?9,?10,-?11)
 OR ((attribute IS NULL,coalesce(attribute,''),unconfirmed,learned_at)=(?8,?9,?10,?11) AND id<?12)
ORDER BY attribute IS NULL,coalesce(attribute,''),unconfirmed,learned_at DESC,id DESC`;

const aboutSql = (history: boolean) =>
  memoriesSql({
    currentOnly: !history,
    scope: "rows",
    seeds: "SELECT ?6,NULL",
    base: "SELECT value AS row FROM json_each(?1)",
    filter: "(?7 OR judged.is_current=1) AND (m.entity=?6 OR m.object=?6)",
    order: "m.row",
  });

/**
 * `?1` the entity's row, `?6` the attribute: its current memories the
 * reader may read.
 */
export const attributeScope = {
  wholePairs: true,
  base: `SELECT m.row FROM identity_map i CROSS JOIN main.memories m
    ON m.entity=i.anchor AND m.attribute=?6 WHERE i.card=?1`,
} as const;

export const currentOfAttributeSql = memoriesSql({
  currentOnly: true,
  scope: attributeScope,
  relations: "attribute",
  anchors: subjectAnchorSql,
  preferred: true,
  base: `SELECT row FROM memories
    WHERE entity = ?1 AND attribute = ?6`,
  filter: "judged.is_current = 1",
  order: "m.row",
});

/** What reads of memories are asked with. */
export interface MemoriesAsked {
  entity: EntityId;
  reader: Reader;
  attribute?: string;
  at: number;
  /** The moment the next page's cursor carries (store.ts `#pageMoments`). */
  cursorAt: number;
  /** The moment what the store learned is read at: `at`, or earlier. */
  learned: number;
  history: boolean;
  after?: MemoriesCursor;
  limit: number;
}

const cardRows = (
  sql: SqlStorage,
  subject: number,
  { reader, attribute, at, learned, history, after, limit }: MemoriesAsked
) => {
  const candidates = resolveIdentity(
    sql,
    reader,
    learned,
    [subject],
    subject
  ).queryAnchors<{ row: number; unconfirmed: number }>(
    cardCandidatesSql(history),
    subject,
    reader.person,
    memoryScope(reader),
    learned,
    at,
    attribute ?? null,
    after === undefined ? 0 : 1,
    after?.attribute === null ? 1 : 0,
    after?.attribute ?? "",
    after?.confirmed === true ? 0 : 1,
    after?.learnedAt.getTime() ?? 0,
    after?.memory ?? ""
  );
  const rows: MemoryRow[] = [];
  const batch: { row: number; unconfirmed: number }[] = [];
  const statement = { ...aboutSql(history), preferredRow: subject };
  const judge = () => {
    const ids = [...new Set(batch.map(({ row }) => row))];
    const byRow = new Map(
      memoryRowsAt(
        sql,
        statement,
        at,
        JSON.stringify(ids),
        reader,
        learned,
        -1,
        subject,
        history ? 1 : 0
      ).map((item) => [item.row, item])
    );
    for (const { row, unconfirmed } of batch) {
      const item = byRow.get(row);
      if (item && Number(item.confirmation === null) === unconfirmed) {
        rows.push(item);
        if (rows.length > limit) {
          break;
        }
      }
    }
    batch.length = 0;
  };
  let batchSize = limit + 1;
  for (const candidate of candidates) {
    batch.push(candidate);
    if (batch.length === batchSize) {
      judge();
      if (rows.length > limit) {
        break;
      }
      batchSize = 128;
    }
  }
  if (batch.length) {
    judge();
  }
  return rows;
};

/**
 * A page of the memories about an entity the reader may read (contract.ts
 * `readMemories`): one more is read than asked, to tell whether more
 * follow.
 */
const readMemoryRows = (
  sql: SqlStorage,
  asked: MemoriesAsked
): {
  read: MemoriesRead;
  rows: MemoryRow[];
  limit: number;
  reader: Reader;
  at: number;
  learned: number;
} => {
  const { entity, reader, at, learned, cursorAt, limit } = asked;
  const found = entityRowOf(sql, entity);
  if (found === undefined) {
    return {
      read: { memories: [], more: false },
      rows: [],
      limit,
      reader,
      at,
      learned,
    };
  }
  const rows = cardRows(sql, found.row, asked);
  const memories = rows.slice(0, limit).map(memoryOf);
  const last = memories.at(-1);
  const read: MemoriesRead =
    rows.length <= limit || last === undefined
      ? { memories, more: false }
      : {
          memories,
          more: true,
          next: {
            at: new Date(cursorAt),
            learned: new Date(learned),
            attribute: last.attribute,
            confirmed: last.confirmed !== null,
            learnedAt: last.learnedAt,
            memory: last.id,
          },
        };
  return { read, rows, limit, reader, at, learned };
};

/** `readMemories`, as the contract answers it. */
export const readMemories = (
  sql: SqlStorage,
  asked: MemoriesAsked
): MemoriesRead => readMemoryRows(sql, asked).read;

/**
 * A memory an answer rests on, as a statement finds it: the version of a
 * source it rests on, or, in a writer's word (`source` null), itself.
 */
export interface HeldMemory {
  source: string | null;
  version: number | null;
  memory: string;
}

/**
 * `?1` the ids of memories an answer rests on (JSON): each one's record as
 * an erasure is asked by it (contract.ts `ErasedMemory`), one seek by id
 * each.
 */
const restingRecordsSql = `
SELECT m.id AS memory, m.source AS source, m.writer AS writer,
  m.learned_at AS learned_at, m.speaker AS speaker,
  about.id AS about, object.id AS object
FROM json_each(?1) AS asked
CROSS JOIN memories AS m ON m.id = asked.value
CROSS JOIN entities AS about ON about.row = m.entity
LEFT JOIN entities AS object ON object.row = m.object`;

/** Erasure records of readable memories, in the same snapshot as the read. */
export const restingMemoriesOf = (
  sql: SqlStorage,
  ids: readonly MemoryId[],
  reader: Reader,
  at: number
): ErasedMemory[] =>
  ids.length === 0
    ? []
    : identityBatches([...new Set(ids)], (batch) =>
        identityOfMemories(sql, reader, at, batch)
          .query<{
            memory: string;
            source: string | null;
            writer: string | null;
            learned_at: number;
            speaker: string;
            about: string;
            object: string | null;
          }>(restingRecordsSql, JSON.stringify(batch))
          .toArray()
      ).map((row) => ({
        memory: row.memory,
        source: row.source,
        writer: row.writer,
        learnedAt: row.learned_at,
        speaker: speakerSchema.parse(JSON.parse(row.speaker)),
        about: row.about,
        object: row.object,
      }));

/**
 * What an answer rests on (contract.ts `Card.restsOn`, `restsOnWords`,
 * `restsOnMemories`): of `held`, each version of a source once, each
 * memory in a writer's word once, by id, and each memory once with its
 * record, read in the caller's snapshot (a read is synchronous).
 */
export const restingOn = (
  sql: SqlStorage,
  reader: Reader,
  at: number,
  held: readonly HeldMemory[]
): {
  restsOn: SourceVersionRef[];
  restsOnWords: MemoryId[];
  restsOnMemories: ErasedMemory[];
} => ({
  restsOnMemories: restingMemoriesOf(
    sql,
    held.map(({ memory }) => memory),
    reader,
    at
  ),
  restsOn: [
    ...new Map(
      held.flatMap(({ source, version }) =>
        source === null || version === null
          ? []
          : [[JSON.stringify([source, version]), { source, version }] as const]
      )
    ).values(),
  ],
  restsOnWords: [
    ...new Set(
      held.flatMap(({ source, memory }) => (source === null ? [memory] : []))
    ),
  ],
});

/** `row`, as what an answer rests on. */
const heldOfRow = ({ source, version, id }: MemoryRow): HeldMemory => ({
  source,
  version,
  memory: id,
});

/**
 * `?1` the confirmations' rows (JSON), `?2` the moment read at: the
 * memories each was made over, but those their writer retired by then,
 * which an answer rests on no more (a forgotten memory gives nothing to a
 * read but history, `retiredSql`). Whether the confirmation counts still
 * turns on whether the reader may read each (`confirmationSql`), so a
 * reader who loses access to a retired one later keeps an earlier read
 * that says it was confirmed (Known on #2261).
 */
const overruledSql = `
SELECT DISTINCT m.source AS source, m.version AS version, m.id AS memory
FROM json_each(?1) AS asked
CROSS JOIN memory_confirmed_over AS over ON over.confirmation = asked.value
CROSS JOIN memories AS m ON m.row = over.memory
WHERE NOT ${retiredSql("m", "?2")}`;

/**
 * `readMemories`, with every memory what the page says rests on
 * (contract.ts `Card.restsOn`, `restsOnWords`): its memories; each
 * contested one's current rivals, judged as the page was; the memories
 * each counted confirmation was made over; and the memory past the page
 * (`more`).
 */
export const readMemoriesHeld = (
  sql: SqlStorage,
  asked: MemoriesAsked
): { read: MemoriesRead; held: HeldMemory[] } => {
  const { read, rows, limit, reader, at, learned } = readMemoryRows(sql, asked);
  const page = rows.slice(0, limit);
  // The current memories of each entity (the memory's own: a relation's
  // subject, whichever side the card is on) and attribute a contested
  // memory of the page has, read once however many of them it holds.
  const current = new Map<string, MemoryRow[]>();
  const currentOf = (entityRow: number, attribute: string): MemoryRow[] => {
    const key = JSON.stringify([entityRow, attribute]);
    const memories =
      current.get(key) ??
      memoryRowsAt(
        sql,
        currentOfAttributeSql,
        at,
        entityRow,
        reader,
        learned,
        -1,
        attribute
      );
    current.set(key, memories);
    return memories;
  };
  const rivals = page.flatMap((row) => {
    if (row.contested !== 1 || row.attribute === null) {
      return [];
    }
    // An incoming relation can show the requested alias on the card.
    // Compare both values as projected from the subject's side.
    const sides = currentOf(row.entity_row, row.attribute);
    const value = sides.find((side) => side.row === row.row)?.value_key;
    return sides.filter(({ value_key: key }) => key !== value);
  });
  const confirmations = page.flatMap(
    (row) => confirmationOf(row.confirmation)?.row ?? []
  );
  const overruled =
    confirmations.length === 0
      ? []
      : sql
          .exec<{
            source: string | null;
            version: number | null;
            memory: string;
          }>(overruledSql, JSON.stringify(confirmations), learned)
          .toArray()
          .map(({ source, version, memory }) => ({ source, version, memory }));
  return {
    read,
    held: [
      // The page's memories, and the one past it.
      ...rows.map((row) => heldOfRow(row)),
      ...rivals.map((row) => heldOfRow(row)),
      ...overruled,
    ],
  };
};

// Live anchors join only through names or identifiers (both in
// entity_names). Even a transitive join needs a shared key at each end.
// Group those anchors together conservatively, and every other anchor
// separately. Projecting relation targets can collapse distinct values
// but cannot separate equal ones. This scans the name index and eligible
// reports. With widespread shared names it can still retain every fact.
const possibleDisputes = `WITH ${readableSql},
shared AS MATERIALIZED (
  SELECT DISTINCT n.entity FROM (
    SELECT type, folded FROM entity_names
    GROUP BY type, folded HAVING min(entity) <> max(entity)
  ) k CROSS JOIN entity_names n ON n.type=k.type AND n.folded=k.folded
),
disputes AS MATERIALIZED (
  SELECT CASE WHEN m.entity NOT IN (SELECT entity FROM shared) THEN m.entity END AS anchor,
    m.attribute FROM memories m
  WHERE m.one_value=1 AND m.attribute IS NOT NULL AND ${eligibleReport}
    AND (m.valid_until IS NULL OR m.valid_until>?4)
  GROUP BY anchor,m.attribute HAVING min(m.value_key) IS NOT max(m.value_key)
)
SELECT anchor,attribute FROM disputes WHERE anchor IS NOT NULL
UNION ALL
SELECT shared.entity,disputes.attribute FROM disputes CROSS JOIN shared
WHERE disputes.anchor IS NULL AND EXISTS (
  SELECT 1 FROM memories m WHERE m.entity=shared.entity AND m.attribute=disputes.attribute
    AND m.one_value=1 AND ${eligibleReport} AND (m.valid_until IS NULL OR m.valid_until>?4)
)`;

/**
 * `?1` the entity's row or null, `?6` the most facts, `?7` 1 to go on
 * after the fact whose place is `?8` (when its first memory the reader
 * may read was learned), `?9` (its entity's id) and `?10` (its
 * attribute), `?11` the most sides of a fact to give: the current,
 * contested memories of one-value attributes, of the facts in that order,
 * so where a fact stands, and whether it is listed, depends on nothing
 * hidden; each fact's first `?11` sides in `readMemories`' order.
 */
const contestedSql = (scoped: boolean) =>
  memoriesSql({
    currentOnly: true,
    relations: "one",
    ...(scoped && { anchors: subjectAnchorSql, preferred: true }),
    base: scoped
      ? "SELECT row FROM memories WHERE entity=?1 AND one_value=1"
      : `SELECT m.row FROM json_each(?12) fact CROSS JOIN main.memories m
         ON m.entity=fact.value ->> 0 AND m.attribute=fact.value ->> 1
         WHERE m.one_value=1 AND ${eligibleReport} AND (m.valid_until IS NULL OR m.valid_until>?4)`,
    filter: `judged.is_current = 1 AND contested = 1`,
    order: "m.row",
    outer: `,
facts AS (
  SELECT entity_row, about, attribute, min(learned_at) AS first FROM rows
  GROUP BY entity_row, attribute
),
page AS (
  SELECT * FROM facts
  WHERE ?7 = 0 OR first > ?8 OR (first = ?8 AND (
    about > ?9 OR (about = ?9 AND attribute > ?10)
  ))
  ORDER BY first, about, attribute
  LIMIT ?6
)
SELECT * FROM (
  SELECT rows.*, page.first AS fact_first,
    row_number() OVER (
      PARTITION BY rows.entity_row, rows.attribute
      ORDER BY rows.confirmation IS NULL, rows.learned_at DESC, rows.id DESC
    ) AS side
  FROM rows
  JOIN page ON page.entity_row = rows.entity_row AND page.attribute = rows.attribute
)
WHERE side <= ?11
ORDER BY fact_first, about, attribute, side`,
  });

/**
 * A page of the contested facts the reader may read (contract.ts
 * `listContested`), each whole: one fact more is read than asked, to tell
 * whether more follow.
 */
export const listContested = (
  sql: SqlStorage,
  {
    entity,
    reader,
    at,
    cursorAt,
    after,
    limit,
  }: {
    entity?: EntityId;
    reader: Reader;
    at: number;
    cursorAt: number;
    after?: ContestedCursor;
    limit: number;
  }
): ContestedPage => {
  let entityRow: number | null = null;
  if (entity !== undefined) {
    const found = entityRowOf(sql, entity);
    if (found === undefined) {
      return { facts: [], at: new Date(cursorAt), more: false };
    }
    entityRow = found.row;
  }
  const candidates =
    entityRow === null
      ? sql
          .exec<{ anchor: number; attribute: string }>(
            possibleDisputes,
            null,
            reader.person,
            memoryScope(reader),
            at
          )
          .toArray()
          .map(({ anchor, attribute }) => [anchor, attribute])
      : undefined;
  if (candidates?.length === 0) {
    return { facts: [], at: new Date(cursorAt), more: false };
  }
  const facts = new Map<string, ContestedFact & { first: number }>();
  for (const row of memoryRows(
    sql,
    contestedSql(entityRow !== null),
    entityRow,
    reader,
    at,
    -1,
    limit + 1,
    after === undefined ? 0 : 1,
    after?.learnedAt.getTime() ?? 0,
    after?.entity ?? "",
    after?.attribute ?? "",
    factSidesShown + 1,
    JSON.stringify(candidates ?? [])
  )) {
    const key = JSON.stringify([row.entity_row, row.attribute]);
    const fact = facts.get(key) ?? {
      about: row.about,
      attribute: memoryAttributeSchema.parse(row.attribute),
      memories: [],
      more: false,
      first: Number(row.fact_first),
    };
    if (fact.memories.length < factSidesShown) {
      fact.memories.push(memoryOf(row));
    } else {
      fact.more = true;
    }
    facts.set(key, fact);
  }
  const all = [...facts.values()];
  const page = all
    .slice(0, limit)
    .map(({ about, attribute, memories, more }) => ({
      about,
      attribute,
      memories,
      more,
    }));
  const moment = new Date(cursorAt);
  const last = all.at(limit - 1);
  if (all.length <= limit || last === undefined) {
    return { facts: page, at: moment, more: false };
  }
  return {
    facts: page,
    at: moment,
    more: true,
    next: {
      at: moment,
      learnedAt: new Date(last.first),
      entity: last.about,
      attribute: last.attribute,
    },
  };
};

/** `?1` the memory's id: that memory, if current for the reader. */
const currentOneSql = memoriesSql({
  base: "SELECT row FROM memories WHERE id = ?1",
  filter: "(judged.is_current = 1 OR judged.superseded_by IS NOT NULL)",
  order: "m.row",
});

/**
 * The reader confirms the memory `id`, current and readable to them, over
 * the current memories they may read that say something else of its
 * entity and one-value attribute (contract.ts `confirmMemory`): a side of
 * a fact they may read sources disagree on, or, as a `correction`, their
 * own word whatever contests it. A saved memory is taken as correct, so
 * any other is `nothing`. Run in one transaction: what it reads and writes
 * is one snapshot.
 */
export const confirmMemory = (
  sql: SqlStorage,
  {
    id,
    reader,
    correction = false,
  }: { id: string; reader: PersonReader; correction?: boolean }
): MemoryChangeOutcome => {
  const at = readMoment(sql);
  const [target] = memoryRows(sql, currentOneSql, id, reader, at, 1);
  if (target === undefined) {
    return "nothing";
  }
  // A contested memory has an attribute: `rivalSql` asks for one.
  const settles =
    target.attribute !== null &&
    (target.contested === 1 || target.superseded_by !== null);
  if (!settles && !(correction && target.writer === reader.person)) {
    return "nothing";
  }
  const over =
    target.attribute === null || !settles
      ? []
      : memoryRows(
          sql,
          currentOfAttributeSql,
          target.entity_row,
          reader,
          at,
          -1,
          target.attribute
        ).filter(({ value_key: key }) => key !== target.value_key);
  const overRows = JSON.stringify(over.map((memory) => memory.row));
  // The same person over the same rivals again: already recorded.
  const [again] = sql
    .exec(
      `SELECT 1 FROM memory_confirmations AS confirmed
      WHERE confirmed.memory = ?1 AND confirmed.person = ?2
        AND (SELECT count(*) FROM memory_confirmed_over AS overruled
          WHERE overruled.confirmation = confirmed.row) = json_array_length(?3)
        AND NOT EXISTS (SELECT 1 FROM memory_confirmed_over AS overruled
          WHERE overruled.confirmation = confirmed.row
            AND overruled.memory NOT IN (SELECT value FROM json_each(?3)))`,
      target.row,
      reader.person,
      overRows
    )
    .toArray();
  if (again !== undefined) {
    return "done";
  }
  const { row } = sql
    .exec<{ row: number }>(
      "INSERT INTO memory_confirmations (memory, person, at) VALUES (?, ?, ?) RETURNING row",
      target.row,
      reader.person,
      stampWrite(sql)
    )
    .one();
  sql.exec(
    `INSERT INTO memory_confirmed_over (confirmation, memory)
    SELECT ?, value FROM json_each(?)`,
    row,
    overRows
  );
  return "done";
};

/**
 * Retires the memory `id` if its lineage is `writer`'s own, the reader may
 * read it, it is not retired, and it is in its world time now: current, or
 * ended by a newer memory of its lineage, which a writer forgets as well,
 * so it never becomes current again when the newer one is retired too.
 * An undo of its save (`undo`) retires it whatever its world time (one
 * valid from tomorrow, or expired, still ends what it replaced), and it no
 * longer replaces what it named from then on
 * (`memory_replacements.undone_at`, the first undo's time), which is
 * current again, whatever happened since, also when it was retired
 * before; any other retirement keeps them ended: forgetting never brings
 * anything back.
 * Answers when it was retired and by which change (`change`, kept with
 * it), as recorded: one this writer already retired answers its recorded
 * time and change again, never new ones, whatever change the call names,
 * so a retry answers what the first try did and another call learns it
 * wasn't the one (contract.ts `retireMemory`). Null alike
 * for no such memory, another writer's (retired or not), one the reader
 * may not read and, unless it is an undo, one outside its world time.
 */
export const retireMemory = (
  sql: SqlStorage,
  {
    id,
    reader,
    writer,
    change,
    undo,
  }: {
    id: string;
    reader: Reader;
    writer: string;
    change: string;
    undo: boolean;
  }
): RetiredMemory | null => {
  const asked = [
    id,
    reader.person,
    memoryScope(reader),
    lineageOfWriter(writer),
    readMoment(sql),
  ];
  const stamp = nextStamp(sql);
  const [retired] = sql
    .exec<{ row: number; retired_at: number; retired_change: string | null }>(
      `WITH ${readableSql}
      UPDATE memories AS m SET retired_at = ?6, retired_change = ?7
      WHERE m.id = ?1 AND m.lineage = ?4 AND m.retired_at IS NULL
        AND (?8 = 1 OR (
          (m.valid_from IS NULL OR m.valid_from <= ?5)
          AND (m.valid_until IS NULL OR m.valid_until > ?5)
        ))
        AND ${visibleSql("m")}
      RETURNING row, retired_at, retired_change`,
      ...asked,
      stamp,
      change,
      undo ? 1 : 0
    )
    .toArray();
  if (retired) {
    removeMemoryVectors(sql, JSON.stringify([retired.row]));
  }
  // Retired already, by this writer, and the reader may read it: a retry
  // or another call, answered with the time and change recorded then.
  const [again] =
    retired === undefined
      ? sql
          .exec<{
            row: number;
            retired_at: number;
            retired_change: string | null;
          }>(
            `WITH ${readableSql}
            SELECT m.row, m.retired_at, m.retired_change FROM memories AS m
            WHERE m.id = ?1 AND m.lineage = ?4 AND m.retired_at <= ?5
              AND ${visibleSql("m")}`,
            ...asked
          )
          .toArray()
      : [];
  const kept = retired ?? again;
  if (kept === undefined) {
    return null;
  }
  // An undo of its save: it no longer replaces anything from now on, so
  // what it replaced is current again, whatever happened since, also when
  // it was retired before (forgotten, then undone); a read of a moment
  // before still sees it replaced. Each link once: a repeat keeps the
  // first undo. Any other retirement keeps them ended (`newerSql`):
  // forgetting brings nothing back.
  const undone = undo
    ? sql
        .exec(
          `UPDATE memory_replacements SET undone_at = ?2
          WHERE memory = ?1 AND undone_at IS NULL RETURNING memory`,
          kept.row,
          stamp
        )
        .toArray()
    : [];
  if (retired !== undefined || undone.length > 0) {
    invalidateAccess(sql);
    keepStamp(sql, stamp);
  }
  return {
    retiredAt: new Date(kept.retired_at),
    change: kept.retired_change,
  };
};

// Project aliases, current versions, confirmations and all rivals for
// the reader first. A weak hit cannot introduce a restricted dispute.
const restrictedSql = `,
restricted AS MATERIALIZED (
  WITH readable AS (${groupSetsSql(6)})
  SELECT m.row,m.entity,m.attribute FROM judged
  CROSS JOIN memories m ON m.row=judged.row
  WHERE judged.is_current AND NOT ${visibleSql("m")}
)`;

const restrictedCandidate = `    (rows.row IN (SELECT row FROM restricted) OR
      (rows.contested AND (rows.entity_row,rows.attribute) IN
        (SELECT entity,attribute FROM restricted WHERE attribute IS NOT NULL))) AS restricted`;

/**
 * What a statement returns of each candidate it judged instead of the
 * memory itself, so the store orders and cuts them (`cutMemories`):
 * `rows` as `memoriesSql`'s `outer` gives them, and what the way scores
 * them by besides.
 */
export const candidatesOuter = (score = "", automatic = false): string => `
${automatic ? restrictedSql : ""}
SELECT row, id, json_extract(confirmation, '$.by') AS confirmed_by, learned_at${score}${automatic ? `, ${restrictedCandidate}` : ""}
FROM rows`;

/** A candidate as `candidatesOuter` returns it. */
export interface CandidateRow extends Record<string, SqlStorageValue> {
  row: number;
  id: string;
  confirmed_by: string | null;
  learned_at: number;
}

export interface MemorySearch {
  reader: Reader;
  at: number;
  company?: Reader | undefined;
}

const confirmedByReader = (by: string | null, { reader }: MemorySearch) =>
  by !== null && by === reader.person;

export const orderOf = (
  { id, confirmed_by: by, learned_at: learnedAt }: CandidateRow,
  search: MemorySearch
): MemoryOrder => ({
  confirmed: by !== null,
  learnedAt,
  confirmedByReader: confirmedByReader(by, search),
  id,
});

export const rankedMemoryOf = (row: MemoryRow, search: MemorySearch) => {
  const memory = memoryOf(row);
  return {
    ...memory,
    ...(typeof row.evidence_week === "string"
      ? { evidenceWeek: row.evidence_week }
      : {}),
    ...(row.previous === null ? {} : { previous: row.previous }),
    confirmedByReader: confirmedByReader(memory.confirmed?.by ?? null, search),
  };
};

/**
 * `?1` the rows of memories a cut chose (JSON): those of them the reader
 * may read that are current as of `?4`, judged again here, in the same
 * statement as they are read (`memoriesSql`): never trusted from the
 * statement that chose them.
 */
const chosenQuery = {
  base: `SELECT m.row FROM json_each(?1) AS asked
    CROSS JOIN memories AS m ON m.row = asked.value`,
  filter: "judged.is_current = 1",
  order: "m.row",
};
const chosenSql = memoriesSql(chosenQuery);
const automaticChosenSql = memoriesSql({
  ...chosenQuery,
  outer: `${restrictedSql} SELECT rows.*, ${restrictedCandidate} FROM rows`,
});

/**
 * The memories of `chosen` (rows, in their order) the reader may read and
 * that are current as of `at`, read whole, in that order: a cut's second
 * statement, after the one that judged and chose them (`candidatesOuter`).
 * Run in the same synchronous step as that one, with no await between, so
 * both read one snapshot; and judged again all the same, so one that is
 * not readable or current gives nothing.
 */
export const chosenMemories = (
  sql: SqlStorage,
  chosen: readonly number[],
  reader: Reader,
  at: number,
  superseded?: Set<number>,
  company?: Reader
): MemoryRow[] => {
  if (chosen.length === 0) {
    return [];
  }
  const read = new Map(
    memoryRows(
      sql,
      {
        ...(company ? automaticChosenSql : chosenSql),
        scope: {
          wholePairs: false,
          eligible: eligibleReport,
          ...(superseded && { superseded }),
        },
      },
      JSON.stringify(chosen),
      reader,
      at,
      -1,
      company ? JSON.stringify(company.groups) : null
    ).map((row) => [row.row, row])
  );
  return chosen.flatMap((row) => read.get(row) ?? []);
};

/** A reader's confirmation may depend on a retired team rival. */
export const companyConfirmations = (
  sql: SqlStorage,
  candidates: number[],
  company: Reader,
  at: number
) =>
  new Set(
    identityBatches(candidates, (batch) =>
      chosenMemories(sql, batch, company, at)
    )
      .filter((row) => row.confirmation !== null)
      .map((row) => row.id)
  );

/**
 * `?1` the question's telling terms (JSON, words.ts `Term`): each readable
 * match and its scores. Only the subsequent projection can decide which
 * reports are still current across aliases.
 */
const wordMatches = `WITH ${readableSql}, found AS (
  SELECT memory_words.rowid AS row, asked.key AS term, 1 AS exact
  FROM json_each(?1) AS asked CROSS JOIN memory_words
  WHERE memory_words MATCH asked.value ->> '$.exact'
  UNION ALL
  SELECT memory_words.rowid, asked.key, 0
  FROM json_each(?1) AS asked CROSS JOIN memory_words
  WHERE memory_words MATCH asked.value ->> '$.forms'
  UNION ALL
  SELECT memory_stems.rowid, asked.key, 0
  FROM json_each(?1) AS asked CROSS JOIN memory_stems
  WHERE memory_stems MATCH asked.value ->> '$.forms'
),
matched AS (
  SELECT row, count(DISTINCT term) AS words, sum(exact) AS exact
  FROM found GROUP BY row
)
SELECT matched.*, m.id, m.learned_at, m.one_value,
  EXISTS (SELECT 1 FROM memory_confirmations c WHERE c.memory=m.row AND c.at<=?4) AS possible
FROM matched CROSS JOIN memories m ON m.row=matched.row
WHERE ${eligibleReport} AND (m.valid_until IS NULL OR m.valid_until>?4)
ORDER BY words DESC, exact DESC, possible DESC, m.learned_at DESC, m.id DESC`;

const wordsSql = (automatic: boolean) =>
  memoriesSql({
    ...chosenQuery,
    currentOnly: true,
    relations: "changed",
    // The same judgement covers every rival, including matches further
    // down the stream. Return their discarded ids without their contents.
    outer: `${automatic ? restrictedSql : ""}
  SELECT c.row AS candidate, rows.*${
    automatic
      ? `,
${restrictedCandidate}`
      : ""
  } FROM candidates c
    LEFT JOIN rows ON rows.row=c.row
    WHERE rows.row IS NOT NULL OR (c.row NOT IN (SELECT row FROM base)
      AND c.row NOT IN (SELECT row FROM judged WHERE is_current=1))`,
  });

interface WordMatch extends Record<string, SqlStorageValue> {
  row: number;
  words: number;
  exact: number;
  possible: number;
  one_value: number;
  learned_at: number;
  id: string;
}

/**
 * A memory the words way found: how many of the question's telling words
 * it holds in any form, and how many as written.
 */
export interface MemoryFound extends Memory {
  words: number;
  exact: number;
  confirmedByReader: boolean;
}

/**
 * The current memories the reader may read, as of `at` (milliseconds),
 * that hold the question's telling words in any form, best first, as
 * order.ts `byWordsFound` orders them: more of them, then more of them as
 * written, then confirmed, newer, confirmed by this reader. At
 * most `recallLimit`, cut in that order. For
 * recall's words way: each memory is scored on its own words alone, never
 * on how often a word is in what the reader may not read.
 *
 * Stream in optimistic order. Any confirmation might count for this
 * reader. Judgement can only lower that rank or discard the row. Once
 * the next upper bound loses to the last winner, no later match can win.
 * Keep the fully judged winners in this same synchronous snapshot.
 */
export const memoriesByWords = (
  sql: SqlStorage,
  search: MemorySearch & { question: string }
): MemoryFound[] => {
  const { question, reader, at } = search;
  const { telling } = termsOf(question);
  if (telling.length === 0) {
    return [];
  }
  const exacts = search.company ? exactsOf(question) : [];
  const references = referenceWords(exacts);
  const subjects = telling.filter(({ word }) => !references.has(word));
  type Winner = WordsOrder & { memory: MemoryFound };
  const winners: Winner[] = [];
  const reserve: Winner[] = [];
  const matches = new Map<number, WordMatch>();
  // An alias walk can prove later hits to be restatements too. Keep
  // that bounded cache only for many-value batches. For one-value
  // claims even superseded rivals can still underpin a confirmation.
  const superseded = new Set<number>();
  // Never remove a discarded rival from the projection. A later
  // confirmation may still depend on its visibility.
  const discarded = new Set<number>();
  let batchSize: number = recallLimit;
  const rank = () => {
    const confirmed = new Map<number, Winner>();
    for (const row of memoryCursorAt<
      MemoryRow | { row: null; candidate: number }
    >(
      sql,
      {
        ...wordsSql(search.company !== undefined),
        scope: {
          wholePairs: false,
          eligible: eligibleReport,
          ...([...matches.values()].every((match) => !match.one_value) && {
            superseded,
          }),
        },
      },
      null,
      JSON.stringify([...matches.keys()]),
      reader,
      at,
      -1,
      search.company ? JSON.stringify(search.company.groups) : null
    )) {
      if (row.row === null) {
        if (discarded.size < maxIdentityRows) {
          discarded.add(row.candidate);
        }
        continue;
      }
      const match = matches.get(row.row);
      if (match) {
        const { words, exact } = match;
        if (row.restricted === 1) {
          const tokens =
            references.size > 0 ? wordsOf(row.statement) : undefined;
          const matched = tokens
            ? subjects.filter((term) => holdsTerm(tokens, term)).length
            : words;
          if (
            matched < 2 &&
            !(matched === 1 && telling.length === 1) &&
            !foundIn(
              row.statement,
              exacts,
              exacts.map((_, index) => index)
            ).some(
              (index) =>
                exacts[index]?.kind !== "date" ||
                matched > 0 ||
                subjects.length === 0
            )
          ) {
            continue;
          }
        }
        const memory = rankedMemoryOf(row, search);
        const winner = {
          words,
          exact,
          id: row.id,
          learnedAt: row.learned_at,
          confirmed: row.confirmation !== null,
          confirmedByReader: memory.confirmedByReader,
          memory: { ...memory, words, exact },
        };
        winners.push(winner);
        if (search.company && row.restricted !== 1) {
          if (winner.confirmed) {
            confirmed.set(row.row, winner);
          } else {
            reserve.push(winner);
          }
        }
      }
    }
    if (search.company) {
      const valid = companyConfirmations(
        sql,
        [...confirmed.keys()],
        search.company,
        at
      );
      for (const winner of confirmed.values()) {
        // Only the reserve loses the boost. Hand over the reader's
        // original memory so a mixed answer retains its confirmation.
        reserve.push(
          valid.has(winner.id)
            ? winner
            : { ...winner, confirmed: false, confirmedByReader: false }
        );
      }
    }
    winners.sort(byWordsFound);
    winners.splice(recallLimit);
    reserve.sort(byWordsFound);
    reserve.splice(recallLimit);
    matches.clear();
  };
  for (const match of sql.exec<WordMatch>(
    wordMatches,
    JSON.stringify(telling),
    reader.person,
    memoryScope(reader),
    at
  )) {
    // A later public match can still fill a place after withholding.
    const last = (search.company ? reserve : winners)[recallLimit - 1];
    if (
      last &&
      byWordsFound(
        {
          words: match.words,
          exact: match.exact,
          id: match.id,
          learnedAt: match.learned_at,
          confirmed: match.possible === 1,
          confirmedByReader: match.possible === 1,
        },
        last
      ) >= 0
    ) {
      break;
    }
    if (
      match.one_value ? discarded.has(match.row) : superseded.has(match.row)
    ) {
      continue;
    }
    matches.set(match.row, match);
    if (matches.size === batchSize) {
      rank();
      batchSize = batchSize === recallLimit ? 64 : 128;
    }
  }
  if (matches.size) {
    rank();
  }
  return [...new Set([...winners, ...reserve].map(({ memory }) => memory))];
};
