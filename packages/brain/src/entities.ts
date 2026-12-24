import { z } from "zod";

import { entityKindSchema, speakerSchema } from "./contract.ts";
import type {
  CustomerAddresses,
  EntitiesCursor,
  Entity,
  EntityNamesCursor,
  EntityNamesPage,
  EntityPage,
  EntityId,
  EntityKind,
  Identifier,
  ReadableMemoriesRequest,
  ReadableMemory,
  Reader,
} from "./contract.ts";
import {
  resolveIdentity,
  maxIdentityRows,
  identityOfMemories,
  identityBatches,
} from "./identity.ts";
import {
  readMoment,
  restingOn,
  retiredSql,
  unerasedSql,
  visibleSql,
} from "./memories.ts";
import type { HeldMemory } from "./memories.ts";
import { byBytes } from "./order.ts";
import { readableSql } from "./reader-sets.ts";
import { foldName, sequenceOf } from "./words.ts";

// Entities (contract.ts "Memories and entities"): the things memories are
// about, each with the store's own id and kind. Its names and identifiers
// are kept as each memory gave them (`entity_names`), so a name is seen
// only by those who may read a memory that gave it, and an entity only by
// those who may read a memory that mentions it, as its subject or as what
// a relation relates to. Checked inside every statement, before anything
// is capped.

/** An entity's kind as stored. */

/** A name's type as stored. */
const nameTypeSchema = z.enum(["name", "email", "ref"]);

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
 * What an add may name by an id (`mayName`).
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
 * Whether an add may name the entity at `entity` by its id: `reader` may
 * see it, in a person's own store (`forgotten`) also by a memory of
 * theirs they forgot, so their Undo saves it again on the entity it was
 * on, by its id, never by what it gave; or, with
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
 * that mentions any of the entity’s `anchors` was learned: null when there is
 * none, so they may not see it. What entities are ordered by, so where
 * one stands among those a reader sees depends only on what they may
 * read: an entity linked long ago through a hidden memory stands where its
 * first memory they may read puts it.
 */
const firstMentionSql = (
  anchors: string,
  forgotten: boolean
): string => `(SELECT min(first) FROM (
  SELECT m.learned_at AS first FROM memories AS m
  WHERE m.entity IN (${anchors}) AND m.learned_at <= ?9
    AND ${keptSql(forgotten)} AND ${visibleSql("m")}
  UNION ALL
  SELECT m.learned_at FROM memories AS m
  WHERE m.object IN (${anchors}) AND m.learned_at <= ?9
    AND ${keptSql(forgotten)} AND ${visibleSql("m")}
))`;

/**
 * What a search asks, as `candidatesSql` binds it: the search folded as a
 * name is (`?10`), and its words as one FTS5 query (`?11`), when it has
 * any.
 */
interface Searched {
  words: boolean;
}

/**
 * Of the entities `candidatesSql` reads, those a search matches: with a name
 * a memory the reader may read gave that holds `?10`, or, with `words`,
 * that a memory they may read is about whose statement holds every word
 * of `?11` (`memory_words`), each memory learned and not retired by `?9`.
 * Each set read once, never per entity.
 */
const searchedSql = ({ words }: Searched, forgotten: boolean): string => `
        SELECT DISTINCT entity_names.entity FROM entity_names
        CROSS JOIN memories AS m ON m.row = entity_names.memory
        WHERE entity_names.type = 'name'
          AND instr(entity_names.folded, ?10) > 0
          AND m.learned_at <= ?9 AND ${keptSql(forgotten)}
          AND ${visibleSql("m")}
      ${
        words
          ? `
      UNION
        SELECT m.entity FROM memory_words
        CROSS JOIN memories AS m ON m.row = memory_words.rowid
        WHERE memory_words MATCH ?11
          AND m.learned_at <= ?9 AND ${keptSql(forgotten)}
          AND ${visibleSql("m")}`
          : ""
      }`;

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

const candidatesSql = (
  search: Searched | undefined,
  forgotten: boolean,
  named: boolean
) => {
  if (!search && !named) {
    // The readers index has no time key, and a restore can insert an
    // older mention last. Unfiltered browse scans readable mentions on
    // every page without spooling them to a temporary table. Only the
    // projected card decides its position.
    return `WITH ${readableSql}
      SELECT CASE WHEN ?1 IS NULL OR EXISTS (
        SELECT 1 FROM entities WHERE row=m.entity AND kind=?1
      ) THEN m.entity END AS row,
      CASE WHEN ?1 IS NULL OR EXISTS (
        SELECT 1 FROM entities WHERE row=m.object AND kind=?1
      ) THEN m.object END AS object,m.learned_at AS mentioned
      FROM memories m INDEXED BY memories_readers_idx
      WHERE (?7 IS NULL OR m.learned_at>=?7) AND m.learned_at<=?9
        AND ${keptSql(forgotten)} AND ${visibleSql("m")}`;
  }
  // Each hit already has a visible mention. Only the projected card's
  // first mention matters, so avoid a second walk over its anchor here.
  const hits = search
    ? searchedSql(search, forgotten)
    : `
    SELECT hits.entity FROM (
      SELECT DISTINCT entity FROM entity_names INDEXED BY entity_names_folded_idx
      WHERE type=?4 ->> '$[0][0]' AND folded=?4 ->> '$[0][1]'
    ) hits WHERE EXISTS (
      SELECT 1 FROM entity_names n INDEXED BY entity_names_entity_idx
      CROSS JOIN memories m ON m.row=n.memory
      WHERE n.entity=hits.entity AND n.type=?4 ->> '$[0][0]' AND n.folded=?4 ->> '$[0][1]'
        AND m.learned_at<=?9 AND ${keptSql(forgotten)} AND ${visibleSql("m")}
    )`;
  return `WITH ${readableSql}
 SELECT entities.row,NULL AS object,NULL AS mentioned FROM (${hits}) hits
 CROSS JOIN entities ON entities.row=hits.entity
 WHERE (?1 IS NULL OR entities.kind=?1)`;
};

// Recheck every requested key on the projected card, then apply the
// cursor to that card's earliest visible mention.
const findSqlOf = (forgotten: boolean): string => `
WITH ${readableSql},
found AS MATERIALIZED (
  SELECT entities.row AS row, entities.id AS id, entities.kind AS kind,
    ${firstMentionSql("SELECT anchor FROM identity_map WHERE card=entities.row", forgotten)} AS first
  FROM json_each(?1) batch CROSS JOIN entities ON entities.row=batch.value
  WHERE NOT EXISTS (
      SELECT 1 FROM json_each(?4) AS asked
      WHERE NOT EXISTS (
        SELECT 1 FROM identity_map i CROSS JOIN entity_names ON entity_names.entity=i.anchor
        CROSS JOIN memories AS m ON m.row = entity_names.memory
        WHERE i.card = entities.row
          AND entity_names.type = asked.value ->> 0
          AND entity_names.folded = asked.value ->> 1
          AND m.learned_at <= ?9
          AND ${keptSql(forgotten)}
          AND ${visibleSql("m")}
      )
    )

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
  FROM identity_map i CROSS JOIN entity_names ON entity_names.entity=i.anchor
  CROSS JOIN memories AS m ON m.row = entity_names.memory
  WHERE i.card = asked.value AND entity_names.type = 'name'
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
    identityBatches(
      found.map(({ row }) => row),
      (batch) =>
        resolveIdentity(
          sql,
          reader,
          at,
          batch,
          found.length === 1 ? found[0]?.row : undefined
        )
          .queryAnchors<{ entity: number; named: string | null }>(
            firstNameSql,
            JSON.stringify(batch),
            reader.person,
            JSON.stringify(reader.groups),
            at
          )
          .toArray()
    ).map(({ entity, named }) => [
      entity,
      named === null ? null : namedSchema.parse(JSON.parse(named)),
    ])
  );
  const held: HeldMemory[] = [];
  const entities = found.map(({ row, id, kind }) => {
    const named = names.get(row) ?? null;
    if (named === null) {
      return { id, kind: entityKindSchema.parse(kind), name: null };
    }
    const [name, source, version, memory] = named;
    held.push({ source, version, memory });
    return { id, kind: entityKindSchema.parse(kind), name };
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
      WHERE m.entity IN (SELECT anchor FROM identity_map WHERE card=asked.value) AND m.learned_at <= ?4
        AND NOT ${retiredSql("m", "?4")} AND ${visibleSql("m")}
      UNION ALL
      SELECT m.row, m.learned_at, m.id FROM memories AS m
      WHERE m.object IN (SELECT anchor FROM identity_map WHERE card=asked.value) AND m.learned_at <= ?4
        AND NOT ${retiredSql("m", "?4")} AND ${visibleSql("m")}
    ) AS mention
    ORDER BY mention.learned, mention.id
    LIMIT 1) AS row
  FROM json_each(?1) AS asked
  UNION ALL
  SELECT (SELECT m.row FROM identity_map i CROSS JOIN entity_names ON entity_names.entity=i.anchor
      CROSS JOIN memories AS m ON m.row = entity_names.memory
      WHERE i.card = asked.value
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
    : identityBatches(rows, (batch) =>
        resolveIdentity(
          sql,
          reader,
          at,
          batch,
          rows.length === 1 ? rows[0] : undefined
        )
          .queryAnchors<{
            source: string | null;
            version: number | null;
            memory: string;
          }>(
            heldBySql,
            JSON.stringify(batch),
            reader.person,
            JSON.stringify(reader.groups),
            at,
            JSON.stringify(asked)
          )
          .toArray()
      ).map(({ source, version, memory }) => ({ source, version, memory }));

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
  FROM identity_map i CROSS JOIN entity_names ON entity_names.entity=i.anchor
  CROSS JOIN memories AS m ON m.row = entity_names.memory
  WHERE i.card = ?1 AND m.learned_at <= ?4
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
  const rows = resolveIdentity(sql, reader, at, [found.row], found.row)
    .queryAnchors<{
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

const matchingCards = (
  sql: SqlStorage,
  { reader, at, search, kind, after, limit, forgotten = false }: EntitiesAsked,
  asked: readonly (readonly [string, string])[]
) => {
  const words = search === undefined ? null : searchWordsOf(search);
  const searched =
    search === undefined
      ? []
      : [foldName(search), ...(words === null ? [] : [words])];
  interface Found extends Record<string, SqlStorageValue> {
    row: number;
    id: string;
    kind: string;
    first: number;
  }
  const groups = JSON.stringify(reader.groups);
  const keys = JSON.stringify(asked);
  const candidates = sql.exec<{
    row: number | null;
    object: number | null;
    mentioned: number | null;
  }>(
    candidatesSql(
      search === undefined ? undefined : { words: words !== null },
      forgotten,
      search === undefined && asked.length > 0
    ),
    kind ?? null,
    reader.person,
    groups,
    keys,
    null,
    null,
    after?.learnedAt.getTime() ?? null,
    null,
    at,
    ...searched
  );
  let found: Found[] = [];
  const browsing = search === undefined && asked.length === 0;
  const batchSize = browsing ? Math.min(limit + 1, 128) : 128;
  const batch: number[] = [];
  const collect = () => {
    if (batch.length === 0) {
      return;
    }
    const matches = identityBatches(batch, (seeds) => {
      const identity = resolveIdentity(sql, reader, at, seeds);
      const cards = new Set(seeds.map(identity.canonical));
      return identity
        .queryAnchors<Found>(
          findSqlOf(forgotten),
          JSON.stringify([...cards]),
          reader.person,
          groups,
          keys,
          limit + 1,
          after === undefined ? 0 : 1,
          after?.learnedAt.getTime() ?? 0,
          after?.entity ?? "",
          at
        )
        .toArray();
    });
    batch.length = 0;
    const best = new Map(found.map((item) => [item.row, item]));
    for (const item of matches) {
      best.set(item.row, item);
    }
    found = [...best.values()]
      .toSorted((a, b) => a.first - b.first || byBytes(a.id, b.id))
      .slice(0, limit + 1);
  };
  // Every qualifying card has a mention at its first timestamp.
  // Once the page fills the boundary can only move earlier. Keep ties,
  // and keep scanning for earlier mentions from other reader sets.
  const seen = new Set<number>();
  const consider = (row: number) => {
    if (seen.has(row)) {
      return;
    }
    if (seen.size === maxIdentityRows) {
      seen.clear();
    }
    seen.add(row);
    batch.push(row);
    if (batch.length === batchSize) {
      collect();
    }
  };
  for (const { row, object, mentioned } of candidates) {
    if (
      mentioned !== null &&
      mentioned > (found[limit]?.first ?? Number.POSITIVE_INFINITY)
    ) {
      continue;
    }
    if (row !== null) {
      consider(row);
    }
    if (object !== null) {
      consider(object);
    }
  }
  collect();
  return found;
};

/**
 * A page of the entities the reader may see that match (contract.ts
 * `findEntities`): one more is read than asked, to tell whether more
 * follow.
 */
export const findEntities = (
  sql: SqlStorage,
  request: EntitiesAsked
): EntityPage => {
  const { identifier, name, reader, at, cursorAt, limit } = request;
  const asked: (readonly [string, string])[] = [
    ...(identifier === undefined
      ? []
      : [[identifier.type, foldIdentifier(identifier)] as const]),
    ...(name === undefined ? [] : [["name", foldName(name)] as const]),
  ];
  const found = matchingCards(sql, request, asked);
  const { entities, held: names } = namedOf(
    sql,
    found.slice(0, limit),
    reader,
    at
  );
  // What makes each found, the one past the page too (`more`).
  const resting = restingOn(sql, reader, at, [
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

/** The customers among `entities`, with their addresses (contract.ts `customerAddresses`). */
export const customerAddresses = (
  sql: SqlStorage,
  { entities, reader }: { entities: readonly EntityId[]; reader: Reader }
): CustomerAddresses[] => {
  const at = readMoment(sql);
  return entities.flatMap((entity) => {
    if (readEntity(sql, { entity, reader })?.kind !== "customer") {
      return [];
    }
    const { names } = readEntityNames(sql, {
      entity,
      reader,
      at,
      cursorAt: at,
      // All of them: nothing of a page leaves the store.
      limit: Number.MAX_SAFE_INTEGER - 1,
    });
    const addresses = names.flatMap(({ type, value }) =>
      type === "email" ? [value] : []
    );
    return [{ entity, addresses }];
  });
};

/** The anchors a host may still read, with a stricter subject check for corrections. */
const readableMemoriesSql = `
WITH ${readableSql}
SELECT m.id AS id, m.source AS source, m.writer AS writer,
  m.learned_at AS learned_at, m.speaker AS speaker,
  about.id AS about, object.id AS object,
  (SELECT n.value FROM main.memories AS raw
    JOIN entity_names AS n
      ON n.entity = raw.entity AND n.memory = raw.row AND n.type = 'name'
    WHERE raw.row = m.row
    ORDER BY n.folded
    LIMIT 1) AS about_name
FROM json_each(?1) AS asked
CROSS JOIN memories AS m ON m.id = asked.value
JOIN entities AS about ON about.row = m.entity
LEFT JOIN entities AS object ON object.row = m.object
WHERE m.learned_at <= ?4
  AND CASE WHEN ?5 IS NULL THEN m.retired_at IS NULL OR m.retired_at > ?4
    ELSE about.id = ?5
      AND (m.retired_at IS NULL OR m.retired_at>?4
        OR EXISTS (SELECT 1 FROM json_each(?6) member CROSS JOIN main.memories live
          WHERE (live.entity=member.value OR live.object=member.value)
          AND live.learned_at<=?4 AND NOT ${retiredSql("live", "?4")} AND ${visibleSql("live")})) AND
         (m.source IS NULL OR NOT EXISTS (
          SELECT 1 FROM current_versions p JOIN source_versions v ON v.row=p.version_row
          JOIN reader_sets audience ON audience.key=m.readers
          JOIN reader_set_members required ON required.reader_set=audience.id
          WHERE p.source=m.source AND NOT EXISTS (
           SELECT 1 FROM reader_set_members held WHERE held.reader_set=v.reader_set
           AND held.kind=required.kind AND held.principal=required.principal
          ))) END
  AND ${visibleSql("m")}`;

const readableBatch = (
  sql: SqlStorage,
  reader: Reader,
  at: number,
  memories: readonly ReadableMemoriesRequest["memories"][number][],
  about?: string
): ReadableMemory[] => {
  const asked = [
    ...new Set(
      memories.map((item) => (typeof item === "string" ? item : item.memory))
    ),
  ];
  if (asked.length === 0) {
    return [];
  }
  const preferred =
    about === undefined
      ? undefined
      : sql
          .exec<{ row: number }>("SELECT row FROM entities WHERE id=?", about)
          .toArray()[0]?.row;
  const identity = identityOfMemories(sql, reader, at, asked, preferred);
  const readable = new Map(
    identity
      .query<{
        id: string;
        source: string | null;
        writer: string | null;
        learned_at: number;
        speaker: string;
        about: string;
        object: string | null;
        about_name: string | null;
      }>(
        readableMemoriesSql,
        JSON.stringify(asked),
        reader.person,
        JSON.stringify(reader.groups),
        at,
        about ?? null,
        JSON.stringify(
          preferred === undefined ? [] : identity.membersOf([preferred])
        )
      )
      .toArray()
      .map((row) => [row.id, row])
  );
  const aliases = memories.some((item) => typeof item !== "string")
    ? identity.aliases()
    : undefined;
  const matches = (pinned: string | null, current: string | null) =>
    pinned === current || (pinned !== null && aliases?.get(pinned) === current);
  return memories.flatMap((request) => {
    const id = typeof request === "string" ? request : request.memory;
    const row = readable.get(id);
    if (!row) {
      return [];
    }
    const placement = typeof request === "string" ? row : request;
    if (
      !matches(placement.about, row.about) ||
      !matches(placement.object, row.object)
    ) {
      return [];
    }
    return [
      {
        memory: id,
        source: row.source,
        writer: row.writer,
        learnedAt: row.learned_at,
        speaker: speakerSchema.parse(JSON.parse(row.speaker)),
        about: placement.about,
        object: placement.object,
        aboutName: row.about_name,
      },
    ];
  });
};

/**
 * Of `memories`, those the reader may read now and their writer has not
 * retired (contract.ts `readableMemories`), or, with `about`, those about
 * that entity now, where their add linked them on evidence or they hold
 * a link, in the order asked, each once, with the entities each is on
 * now and the name it gave its subject.
 */
export const readableMemories = (
  sql: SqlStorage,
  { memories, reader, about }: ReadableMemoriesRequest
): ReadableMemory[] => {
  const requests = new Map(
    memories.map((item) => [JSON.stringify(item), item])
  );
  const at = readMoment(sql);
  // Unrelated pins can together exceed one walk. Split only between
  // requests, always checking both endpoints in the same projection.
  return identityBatches([...requests.values()], (batch) =>
    readableBatch(sql, reader, at, batch, about)
  );
};
