import { z } from "zod";

import { entityKinds, speakerSchema } from "./contract.ts";
import type {
  EntitiesCursor,
  Entity,
  EntityNamesCursor,
  EntityNamesPage,
  EntityPage,
  EntityId,
  EntityKind,
  Identifier,
  MemoryId,
  ReadableMemory,
  Reader,
} from "./contract.ts";
import {
  readMoment,
  restingOn,
  retiredSql,
  unerasedSql,
  visibleSql,
} from "./memories.ts";
import type { HeldMemory } from "./memories.ts";
import { readableSql } from "./reader-sets.ts";
import { foldForSearch, sequenceOf } from "./words.ts";

// Entities (contract.ts "Memories and entities"): the things memories are
// about, each with the store's own id and kind. Its names and identifiers
// are kept as each memory gave them (`entity_names`), so a name is seen
// only by those who may read a memory that gave it, and an entity only by
// those who may read a memory that mentions it, as its subject or as what
// a relation relates to. Checked inside every statement, before anything
// is capped.
//
// An add links an entity on its exact identifiers: the first entity of
// the same kind holding one (`linkedBy`); given none, by an exact name of
// two words or more (linking.ts `linkedByName`).

/** An entity's kind as stored. */
const kindSchema = z.enum(entityKinds);

/** A name's type as stored. */
const nameTypeSchema = z.enum(["name", "email", "ref"]);

/** Runs of white space, as one. */
const spaces = /\s+/gu;

/** A name as a find compares it: folded as search folds words, its spaces as one. */
export const foldName = (name: string): string =>
  foldForSearch(name).replaceAll(spaces, " ").trim();

/**
 * An identifier as it is compared: an email without case, a reference as
 * written.
 */
export const foldIdentifier = ({ type, value }: Identifier): string =>
  type === "email" ? value.toLowerCase() : value;

/**
 * An entity the reader may see: a memory they may read, its writer hasn't
 * retired (`retiredSql`), mentions it; with `learnedBy` (an expression,
 * milliseconds), one learned and not retired by then; with `forgotten`,
 * retired or not (a person's own store, for them: contract.ts
 * `EntityRequest`).
 */
export const mentionedSql = (
  entity: string,
  {
    learnedBy,
    forgotten = false,
  }: { learnedBy?: string; forgotten?: boolean } = {}
): string => {
  let kept = "AND m.retired_at IS NULL";
  if (forgotten) {
    kept = "";
  } else if (learnedBy !== undefined) {
    kept = `AND m.learned_at <= ${learnedBy} AND NOT ${retiredSql("m", learnedBy)}`;
  }
  return `(
  EXISTS (SELECT 1 FROM memories AS m
    WHERE m.entity = ${entity} ${kept} AND ${visibleSql("m")})
  OR EXISTS (SELECT 1 FROM memories AS m
    WHERE m.object = ${entity} ${kept} AND ${visibleSql("m")})
)`;
};

/**
 * Whether the memory `alias` is read by exactly the set of readers whose
 * key (`reader_sets.key`) is `?3`:
 * its own set is it, and, resting on a version, so are the version's and
 * its source's current version's, the version not hidden by an erasure;
 * and no erasure of its writer since it was learned (memories.ts
 * `unerasedSql`), so nothing links to an entity by what an erasure took.
 * So everyone who may read an add with those readers may read it too.
 * What an add may name by an id (`mayName`) and, with `holdsSql`, what it
 * links on (`evidenceSql`).
 */
export const coveredSql = (alias: string): string => `(
  ${alias}.readers = ?3
  AND ${unerasedSql(alias)}
  AND (${alias}.source IS NULL OR EXISTS (
    SELECT 1 FROM source_versions AS based
    JOIN current_versions ON current_versions.source = based.source
    JOIN source_versions AS current ON current.row = current_versions.version_row
    JOIN reader_sets AS based_set ON based_set.id = based.reader_set
    JOIN reader_sets AS current_set ON current_set.id = current.reader_set
    WHERE based.source = ${alias}.source AND based.version = ${alias}.version
      AND based.row NOT IN (SELECT version_row FROM erasing_versions)
      AND based_set.key = ?3 AND current_set.key = ?3
  ))
)`;

/**
 * Whether every reader of the set whose key is `readers` (an expression)
 * is one of the readers set `set` (an expression, its row) names.
 */
const coversSql = (set: string, readers: string): string => `NOT EXISTS (
  SELECT 1 FROM reader_sets AS stored
  JOIN reader_set_members AS needed ON needed.reader_set = stored.id
  WHERE stored.key = ${readers} AND NOT EXISTS (
    SELECT 1 FROM reader_set_members AS held
    WHERE held.reader_set = ${set}
      AND held.kind = needed.kind AND held.principal = needed.principal
  )
)`;

/**
 * Whether what the memory `alias` gave holds a link of a memory of the
 * readers whose set's key is `readers` (an expression): the one rule of
 * evidence, which an add links on (`evidenceSql`) and a recount of links
 * keeps a link on (links.ts). Of exactly those readers, as stored; not
 * retired, so a name or identifier its writer took back joins nothing,
 * whoever made or named the entity (the memory itself stays where it is,
 * as history); hidden by no erasure, not even one under way; resting on
 * a source still in use (removal.ts), whose version it rests on and whose
 * current version every one of those readers may read: so narrowing who
 * may read a source takes away what it joined, widening it never does,
 * and a version they never could read joins nothing, whoever may read
 * the source now.
 */
export const holdsSql = (alias: string, readers: string): string => `(
  ${alias}.readers = ${readers}
  AND ${alias}.retired_at IS NULL
  AND ${unerasedSql(alias)}
  AND (${alias}.source IS NULL OR (
    EXISTS (
      SELECT 1 FROM source_versions AS based
      WHERE based.source = ${alias}.source AND based.version = ${alias}.version
        AND based.row NOT IN (SELECT version_row FROM erasing_versions)
        AND ${coversSql("based.reader_set", `${alias}.readers`)}
    )
    AND EXISTS (
      SELECT 1 FROM current_versions
      JOIN source_versions AS current ON current.row = current_versions.version_row
      WHERE current_versions.source = ${alias}.source
        AND ${coversSql("current.reader_set", `${alias}.readers`)}
    )
  ))
)`;

/**
 * Whether the memory `alias` is evidence an add with the readers whose
 * set's key is `?3` links on: read by exactly them (`coveredSql`) and
 * holding a link (`holdsSql`), so an add links on what a recount of links
 * keeps a link on.
 */
export const evidenceSql = (alias: string): string =>
  `(${coveredSql(alias)} AND ${holdsSql(alias, "?3")})`;

/**
 * The first entity of `kind` holding one of `identifiers` by a memory
 * that is evidence for an add of the readers whose set's key is
 * `readers` (`evidenceSql`): what an add with those readers links to. An
 * identifier only a memory others read gave links nothing, so no add
 * learns that two identifiers are one entity through a memory its readers
 * may not read: it makes a new entity, and joining the two is a person's
 * or the linker's to propose (GRA-1740).
 */
export const linkedBy = (
  sql: SqlStorage,
  kind: EntityKind,
  identifiers: readonly Identifier[],
  readers: string
): number | undefined => {
  if (identifiers.length === 0) {
    return undefined;
  }
  const [found] = sql
    .exec<{ row: number | null }>(
      `SELECT min(entities.row) AS row
      FROM json_each(?2) AS asked
      CROSS JOIN entity_names
        ON entity_names.type = asked.value ->> 0
        AND entity_names.folded = asked.value ->> 1
      CROSS JOIN memories AS m ON m.row = entity_names.memory
      CROSS JOIN entities ON entities.row = entity_names.entity
      WHERE entities.kind = ?1 AND ${evidenceSql("m")}`,
      kind,
      JSON.stringify(identifiers.map((id) => [id.type, foldIdentifier(id)])),
      readers
    )
    .toArray();
  return found?.row ?? undefined;
};

/**
 * Whether an add may name the entity at `entity` by its id: `reader` may
 * see it, in a person's own store (`forgotten`) also by a memory of
 * theirs they forgot, so their Undo saves it again on the entity it was
 * on, by its id, never by what it gave (entities.ts `holdsSql`); or, with
 * no reader, a memory read by exactly the add's readers (their set's key,
 * `readers`) mentions it.
 */
export const mayName = (
  sql: SqlStorage,
  entity: number,
  {
    readers,
    reader,
    forgotten,
  }: {
    readers: string;
    reader: Reader | undefined;
    forgotten: boolean;
  }
): boolean => {
  if (reader !== undefined) {
    return (
      sql
        .exec(
          `WITH ${readableSql} SELECT 1 WHERE ${mentionedSql("?1", { forgotten })}`,
          entity,
          reader.person,
          JSON.stringify(reader.groups)
        )
        .toArray().length > 0
    );
  }
  return (
    sql
      .exec(
        `SELECT 1 FROM memories AS m
        WHERE (m.entity = ?1 OR m.object = ?1)
          AND ${coveredSql("m")}
        LIMIT 1`,
        entity,
        null,
        readers
      )
      .toArray().length > 0
  );
};

/** Keeps `names` and `identifiers` of the entity at `entity` as the memory at `memory` gave them. */
export const keepNames = (
  sql: SqlStorage,
  entity: number,
  memory: number,
  names: readonly string[],
  identifiers: readonly Identifier[]
): void => {
  const rows = [
    ...names.map((name) => ["name", name, foldName(name)]),
    ...identifiers.map((id) => [id.type, id.value, foldIdentifier(id)]),
  ];
  sql.exec(
    `INSERT OR IGNORE INTO entity_names (entity, memory, type, value, folded)
    SELECT ?1, ?2, value ->> 0, value ->> 1, value ->> 2 FROM json_each(?3)`,
    entity,
    memory,
    JSON.stringify(rows)
  );
};

/**
 * Whether the memory `m` counts for a find as of `?9`: not retired by
 * then (`retiredSql`), or, with `forgotten` (a person's own store, for
 * them: contract.ts `EntitiesRequest`), retired or not.
 */
const keptSql = (forgotten: boolean): string =>
  forgotten ? "1" : `NOT ${retiredSql("m", "?9")}`;

/**
 * When the first memory the reader may read, not retired (`retiredSql`),
 * that mentions the entity at `entity` was learned: null when there is
 * none, so they may not see it. What entities are ordered by, so where
 * one stands among those a reader sees depends only on what they may
 * read: an entity linked long ago through a hidden memory stands where its
 * first memory they may read puts it.
 */
const firstMentionSql = (
  entity: string,
  forgotten: boolean
): string => `(SELECT min(first) FROM (
  SELECT m.learned_at AS first FROM memories AS m
  WHERE m.entity = ${entity} AND m.learned_at <= ?9
    AND ${keptSql(forgotten)} AND ${visibleSql("m")}
  UNION ALL
  SELECT m.learned_at FROM memories AS m
  WHERE m.object = ${entity} AND m.learned_at <= ?9
    AND ${keptSql(forgotten)} AND ${visibleSql("m")}
))`;

/**
 * What a search asks, as `findSqlOf` binds it: the search folded as a
 * name is (`?10`), and its words as one FTS5 query (`?11`), when it has
 * any.
 */
interface Searched {
  words: boolean;
}

/**
 * Of the entities `findSqlOf` reads, those a search matches: with a name
 * a memory the reader may read gave that holds `?10`, or, with `words`,
 * that a memory they may read is about whose statement holds every word
 * of `?11` (`memory_words`), each memory learned and not retired by `?9`.
 * Each set read once, never per entity.
 */
const searchedSql = ({ words }: Searched, forgotten: boolean): string => `AND (
      entities.row IN (
        SELECT entity_names.entity FROM entity_names
        CROSS JOIN memories AS m ON m.row = entity_names.memory
        WHERE entity_names.type = 'name'
          AND instr(entity_names.folded, ?10) > 0
          AND m.learned_at <= ?9 AND ${keptSql(forgotten)}
          AND ${visibleSql("m")}
      )${
        words
          ? `
      OR entities.row IN (
        SELECT m.entity FROM memory_words
        CROSS JOIN memories AS m ON m.row = memory_words.rowid
        WHERE memory_words MATCH ?11
          AND m.learned_at <= ?9 AND ${keptSql(forgotten)}
          AND ${visibleSql("m")}
      )`
          : ""
      }
    )`;

/**
 * `search`'s words as one FTS5 query: each as written or as the start of
 * a word, all of them (`sequenceOf` folds them as the index holds a
 * statement's). Built from quoted words alone, so nothing of FTS5's
 * syntax comes from the search; null when it holds no word.
 */
const searchWordsOf = (search: string): string | null => {
  const words = [...new Set(sequenceOf(search))];
  return words.length === 0
    ? null
    : words.map((word) => `"${word}"*`).join(" AND ");
};

/**
 * `?1` the kind or null, `?4` the names and identifiers asked (JSON, each
 * `[type, folded]`, every one to be held), `?5` the most to read, `?6` 1
 * to go on after the entity whose place is `?7` (when its first memory
 * the reader may read was learned) and `?8` (its id), `?9` the moment the
 * first page was read: the entities the reader may see by a memory
 * learned by then that hold each, by a memory they may read, in that
 * order, then by id. With a search (`searchedSql`), of those only the
 * ones it matches.
 */
// Its cost: by kind alone, every entity of that kind is checked for a
// memory the reader may read (and its first one found) before the limit,
// so it grows with the entities of the kind; with nothing asked, every
// entity. A name or an identifier drives it from `entity_names` instead:
// it reads the entities so named. A search reads every name once and the
// memories whose words match, each set once. No cheap bound keeps the
// order exact; measure before a client's scale.
const findSqlOf = (
  search: Searched | undefined,
  forgotten: boolean
): string => `
WITH ${readableSql},
found AS MATERIALIZED (
  SELECT entities.row AS row, entities.id AS id, entities.kind AS kind,
    ${firstMentionSql("entities.row", forgotten)} AS first
  FROM (
    -- Driven from the index of names when one is asked (the first), each
    -- entity once, reached by its row: never every entity.
    SELECT entities.row, entities.id, entities.kind
    FROM (
      SELECT DISTINCT entity_names.entity AS entity FROM entity_names
      WHERE json_array_length(?4) > 0
        AND entity_names.type = ?4 ->> '$[0][0]'
        AND entity_names.folded = ?4 ->> '$[0][1]'
    ) AS named
    CROSS JOIN entities ON entities.row = named.entity
    UNION ALL
    SELECT row, id, kind FROM entities WHERE json_array_length(?4) = 0
  ) AS entities
  WHERE (?1 IS NULL OR entities.kind = ?1)
    AND NOT EXISTS (
      SELECT 1 FROM json_each(?4) AS asked
      WHERE NOT EXISTS (
        SELECT 1 FROM entity_names
        CROSS JOIN memories AS m ON m.row = entity_names.memory
        WHERE entity_names.entity = entities.row
          AND entity_names.type = asked.value ->> 0
          AND entity_names.folded = asked.value ->> 1
          AND m.learned_at <= ?9
          AND ${keptSql(forgotten)}
          AND ${visibleSql("m")}
      )
    )
    ${search === undefined ? "" : searchedSql(search, forgotten)}
)
SELECT row, id, kind, first FROM found
WHERE first IS NOT NULL
  AND (?6 = 0 OR first > ?7 OR (first = ?7 AND id > ?8))
ORDER BY first, id
LIMIT ?5`;

/**
 * `?1` the entities asked (JSON rows), `?4` the moment read at: each
 * one's earliest name a memory the reader may read, learned and not
 * retired by then (`retiredSql`), gave (by when that memory was learned,
 * then its id), with the source and
 * version that memory rests on (both null for a writer's word) and its
 * id (`[name, source, version, memory]`), or null.
 */
const firstNameSql = `
WITH ${readableSql}
SELECT asked.value AS entity, (
  SELECT json_array(entity_names.value, m.source, m.version, m.id)
  FROM entity_names
  CROSS JOIN memories AS m ON m.row = entity_names.memory
  WHERE entity_names.entity = asked.value AND entity_names.type = 'name'
    AND m.learned_at <= ?4 AND NOT ${retiredSql("m", "?4")}
    AND ${visibleSql("m")}
  ORDER BY m.learned_at, m.id, entity_names.folded
  LIMIT 1
) AS named
FROM json_each(?1) AS asked`;

/** A name `firstNameSql` gave: the name, the source and version it rests on, and the memory that gave it. */
const namedSchema = z.tuple([
  z.string(),
  z.string().nullable(),
  z.number().nullable(),
  z.string(),
]);

/**
 * Entities found, as the reader sees them: with the earliest name they
 * may see, and the memories that gave those names (`held`).
 */
export const namedOf = (
  sql: SqlStorage,
  found: readonly { row: number; id: string; kind: string }[],
  reader: Reader,
  at: number
): { entities: Entity[]; held: HeldMemory[] } => {
  if (found.length === 0) {
    return { entities: [], held: [] };
  }
  const names = new Map(
    sql
      .exec<{ entity: number; named: string | null }>(
        firstNameSql,
        JSON.stringify(found.map(({ row }) => row)),
        reader.person,
        JSON.stringify(reader.groups),
        at
      )
      .toArray()
      .map(({ entity, named }) => [
        entity,
        named === null ? null : namedSchema.parse(JSON.parse(named)),
      ])
  );
  const held: HeldMemory[] = [];
  const entities = found.map(({ row, id, kind }) => {
    const named = names.get(row) ?? null;
    if (named === null) {
      return { id, kind: kindSchema.parse(kind), name: null };
    }
    const [name, source, version, memory] = named;
    held.push({ source, version, memory });
    return { id, kind: kindSchema.parse(kind), name };
  });
  return { entities, held };
};

/** Entities found, as the reader sees them: with the earliest name they may see. */
export const asSeen = (
  sql: SqlStorage,
  found: readonly { row: number; id: string; kind: string }[],
  reader: Reader,
  at: number
): Entity[] => namedOf(sql, found, reader, at).entities;

/**
 * `?1` the entities' rows (JSON), `?4` the moment read at, `?5` the names
 * and identifiers asked (JSON, each `[type, folded]`): the memories what
 * makes each one seen and found rests on. The first memory the reader may
 * read, learned and not retired by then (`retiredSql`), that mentions it
 * (by when it was learned, then its id: the one `firstMentionSql` stands
 * it by), and of each asked, the earliest such memory that gave it (one
 * of the rows `findSqlOf` holds it by).
 */
const heldBySql = `
WITH ${readableSql},
held AS (
  SELECT (SELECT mention.row FROM (
      SELECT m.row AS row, m.learned_at AS learned, m.id AS id
      FROM memories AS m
      WHERE m.entity = asked.value AND m.learned_at <= ?4
        AND NOT ${retiredSql("m", "?4")} AND ${visibleSql("m")}
      UNION ALL
      SELECT m.row, m.learned_at, m.id FROM memories AS m
      WHERE m.object = asked.value AND m.learned_at <= ?4
        AND NOT ${retiredSql("m", "?4")} AND ${visibleSql("m")}
    ) AS mention
    ORDER BY mention.learned, mention.id
    LIMIT 1) AS row
  FROM json_each(?1) AS asked
  UNION ALL
  SELECT (SELECT m.row FROM entity_names
      CROSS JOIN memories AS m ON m.row = entity_names.memory
      WHERE entity_names.entity = asked.value
        AND entity_names.type = named.value ->> 0
        AND entity_names.folded = named.value ->> 1
        AND m.learned_at <= ?4 AND NOT ${retiredSql("m", "?4")}
        AND ${visibleSql("m")}
      ORDER BY m.learned_at, m.id
      LIMIT 1)
  FROM json_each(?1) AS asked CROSS JOIN json_each(?5) AS named
)
SELECT DISTINCT m.source AS source, m.version AS version, m.id AS memory
FROM held CROSS JOIN memories AS m ON m.row = held.row`;

/**
 * The memories what makes the entities at `rows` seen by the reader as of
 * `at`, and found by each of `asked` (`[type, folded]`), rests on
 * (`heldBySql`).
 */
export const heldBy = (
  sql: SqlStorage,
  rows: readonly number[],
  reader: Reader,
  at: number,
  asked: readonly (readonly [string, string])[] = []
): HeldMemory[] =>
  rows.length === 0
    ? []
    : sql
        .exec<{
          source: string | null;
          version: number | null;
          memory: string;
        }>(
          heldBySql,
          JSON.stringify(rows),
          reader.person,
          JSON.stringify(reader.groups),
          at,
          JSON.stringify(asked)
        )
        .toArray()
        .map(({ source, version, memory }) => ({ source, version, memory }));

/**
 * `?1` the entity's row, `?4` the moment read at, `?5` 1 to go on after
 * the name whose place is `?6` (when the first memory that gave it was
 * learned), `?7` (that memory's id), `?8` (its type) and `?9` (folded),
 * `?10` the most to read: each name and identifier of the entity a
 * memory the reader may read, learned and not retired by then
 * (`retiredSql`), gave, once, as the first such memory wrote it, in that
 * order.
 */
const namesPageSql = `
WITH ${readableSql},
given AS (
  SELECT entity_names.type AS type, entity_names.value AS value,
    entity_names.folded AS folded, m.learned_at AS learned, m.id AS memory,
    row_number() OVER (
      PARTITION BY entity_names.type, entity_names.folded
      ORDER BY m.learned_at, m.id
    ) AS copy
  FROM entity_names
  CROSS JOIN memories AS m ON m.row = entity_names.memory
  WHERE entity_names.entity = ?1 AND m.learned_at <= ?4
    AND (?11 = 1 OR NOT ${retiredSql("m", "?4")}) AND ${visibleSql("m")}
)
SELECT type, value, folded, learned, memory FROM given
WHERE copy = 1
  AND (?5 = 0 OR learned > ?6 OR (learned = ?6 AND (
    memory > ?7 OR (memory = ?7 AND (
      type > ?8 OR (type = ?8 AND folded > ?9)
    ))
  )))
ORDER BY learned, memory, type, folded
LIMIT ?10`;

/** What a page of an entity's names asks (contract.ts `EntityNamesRequest`, checked). */
export interface EntityNamesAsked {
  entity: EntityId;
  reader: Reader;
  at: number;
  cursorAt: number;
  after?: EntityNamesCursor;
  limit: number;
  /** Also those only a forgotten (retired) memory gave: a person's own store's, for them (contract.ts). */
  forgotten?: boolean;
}

/**
 * A page of the names and identifiers of an entity the reader may see
 * (contract.ts `readEntityNames`): one more is read than asked, to tell
 * whether more follow. An entity they may not see has none they may read.
 */
export const readEntityNames = (
  sql: SqlStorage,
  { entity, reader, at, cursorAt, after, limit, forgotten }: EntityNamesAsked
): EntityNamesPage => {
  const [found] = sql
    .exec<{ row: number }>("SELECT row FROM entities WHERE id = ?", entity)
    .toArray();
  if (found === undefined) {
    return { names: [], more: false };
  }
  const rows = sql
    .exec<{
      type: string;
      value: string;
      folded: string;
      learned: number;
      memory: string;
    }>(
      namesPageSql,
      found.row,
      reader.person,
      JSON.stringify(reader.groups),
      at,
      after === undefined ? 0 : 1,
      after?.learnedAt.getTime() ?? 0,
      after?.memory ?? "",
      after?.type ?? "",
      after?.folded ?? "",
      limit + 1,
      forgotten === true ? 1 : 0
    )
    .toArray();
  const names = rows
    .slice(0, limit)
    .map(({ type, value }) => ({ type: nameTypeSchema.parse(type), value }));
  const last = rows.at(limit - 1);
  if (rows.length <= limit || last === undefined) {
    return { names, more: false };
  }
  return {
    names,
    more: true,
    next: {
      at: new Date(cursorAt),
      learnedAt: new Date(last.learned),
      memory: last.memory,
      type: nameTypeSchema.parse(last.type),
      folded: last.folded,
    },
  };
};

/** What a find of entities asks (contract.ts `EntitiesRequest`, checked). */
export interface EntitiesAsked {
  reader: Reader;
  at: number;
  cursorAt: number;
  kind?: EntityKind;
  identifier?: Identifier;
  name?: string;
  search?: string;
  after?: EntitiesCursor;
  limit: number;
  /** Also by what only a forgotten (retired) memory gave: a person's own store's, for them (contract.ts). */
  forgotten?: boolean;
}

/**
 * A page of the entities the reader may see that match (contract.ts
 * `findEntities`): one more is read than asked, to tell whether more
 * follow.
 */
export const findEntities = (
  sql: SqlStorage,
  {
    reader,
    at,
    cursorAt,
    kind,
    identifier,
    name,
    search,
    after,
    limit,
    forgotten = false,
  }: EntitiesAsked
): EntityPage => {
  const asked: (readonly [string, string])[] = [
    ...(identifier === undefined
      ? []
      : [[identifier.type, foldIdentifier(identifier)] as const]),
    ...(name === undefined ? [] : [["name", foldName(name)] as const]),
  ];
  const words = search === undefined ? null : searchWordsOf(search);
  const searched =
    search === undefined
      ? []
      : [foldName(search), ...(words === null ? [] : [words])];
  const found = sql
    .exec<{ row: number; id: string; kind: string; first: number }>(
      findSqlOf(
        search === undefined ? undefined : { words: words !== null },
        forgotten
      ),
      kind ?? null,
      reader.person,
      JSON.stringify(reader.groups),
      JSON.stringify(asked),
      limit + 1,
      after === undefined ? 0 : 1,
      after?.learnedAt.getTime() ?? 0,
      after?.entity ?? "",
      at,
      ...searched
    )
    .toArray();
  const { entities, held: names } = namedOf(
    sql,
    found.slice(0, limit),
    reader,
    at
  );
  // What makes each found, the one past the page too (`more`).
  const resting = restingOn(sql, [
    ...names,
    ...heldBy(
      sql,
      found.map(({ row }) => row),
      reader,
      at,
      asked
    ),
  ]);
  const last = found.at(limit - 1);
  if (found.length <= limit || last === undefined) {
    return { entities, more: false, ...resting };
  }
  return {
    entities,
    more: true,
    ...resting,
    next: {
      at: new Date(cursorAt),
      learnedAt: new Date(last.first),
      entity: last.id,
    },
  };
};

/** `?1` the entity's id: it, if the reader may see it, with `forgotten` also by a memory they forgot (`mentionedSql`). */
const oneSqlOf = (forgotten: boolean): string => `
WITH ${readableSql}
SELECT entities.row AS row, entities.id AS id, entities.kind AS kind
FROM entities
WHERE entities.id = ?1 AND ${mentionedSql("entities.row", { forgotten })}`;

/** An entity, if the reader may see it (contract.ts `readEntity`). */
export const readEntity = (
  sql: SqlStorage,
  {
    entity,
    reader,
    forgotten = false,
  }: { entity: EntityId; reader: Reader; forgotten?: boolean }
): Entity | null => {
  const found = sql
    .exec<{ row: number; id: string; kind: string }>(
      oneSqlOf(forgotten),
      entity,
      reader.person,
      JSON.stringify(reader.groups)
    )
    .toArray();
  return asSeen(sql, found, reader, readMoment(sql)).at(0) ?? null;
};

/**
 * `?1` the memory ids asked about (JSON), `?2` and `?3` the reader
 * (`readableSql`), `?4` the moment, `?5` an entity's id or null: the ids
 * of those learned by then that the reader may read (`visibleSql`, as
 * every read decides it) and that their writer had not retired by then,
 * or, with `?5`, those about that entity now, retired or not (a retired
 * memory stays history the reader may read: where it is, not whether it
 * is current), a seek by id each; with the entities each is about and
 * relates to now. One linked by its add's own word only while it holds
 * a link (`holdsSql`): retired, its source removed or narrowed away, it
 * stays where it is for good, so it says nothing of whom the entity is
 * now, while one its add linked on evidence a recount of links still
 * moves (links.ts). Retiring the memory that made Anna's card with Jan's
 * address, or narrowing its source, leaves the card his, the memory on
 * it. Whether a newer memory ended one, or its time is over,
 * is not asked: a memory once recalled stays as readable as a passage of
 * an older version does.
 */
const readableMemoriesSql = `
WITH ${readableSql}
SELECT m.id AS id, m.source AS source, m.writer AS writer,
  m.learned_at AS learned_at, m.speaker AS speaker,
  about.id AS about, object.id AS object
FROM json_each(?1) AS asked
CROSS JOIN memories AS m ON m.id = asked.value
JOIN entities AS about ON about.row = m.entity
LEFT JOIN entities AS object ON object.row = m.object
WHERE m.learned_at <= ?4
  AND CASE WHEN ?5 IS NULL THEN m.retired_at IS NULL OR m.retired_at > ?4
    ELSE about.id = ?5
      AND (m.entity_by_evidence = 1 OR ${holdsSql("m", "m.readers")}) END
  AND ${visibleSql("m")}`;

/**
 * Of `memories`, those the reader may read now and their writer has not
 * retired (contract.ts `readableMemories`), or, with `about`, those about
 * that entity now, where their add linked them on evidence or they hold
 * a link, in the order asked, each once, with the entities each is on
 * now. Recall can check learning and retirement at its own read moment.
 */
export const readableMemories = (
  sql: SqlStorage,
  {
    memories,
    reader,
    about,
  }: { memories: readonly MemoryId[]; reader: Reader; about?: EntityId },
  at?: number
): ReadableMemory[] => {
  const asked = [...new Set(memories)];
  if (asked.length === 0) {
    return [];
  }
  const readable = new Map(
    sql
      .exec<{
        id: string;
        source: string | null;
        writer: string | null;
        learned_at: number;
        speaker: string;
        about: string;
        object: string | null;
      }>(
        readableMemoriesSql,
        JSON.stringify(asked),
        reader.person,
        JSON.stringify(reader.groups),
        at ?? readMoment(sql),
        about ?? null
      )
      .toArray()
      .map((row) => [row.id, row])
  );
  return asked.flatMap((id) => {
    const row = readable.get(id);
    return row === undefined
      ? []
      : [
          {
            memory: id,
            source: row.source,
            writer: row.writer,
            learnedAt: row.learned_at,
            speaker: speakerSchema.parse(JSON.parse(row.speaker)),
            about: row.about,
            object: row.object,
          },
        ];
  });
};
