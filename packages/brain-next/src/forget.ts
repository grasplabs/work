import { z } from "zod";

import { attributeRuleOf, entityKinds } from "./contract.ts";
import type { EntityKind } from "./contract.ts";
import { coveredSql } from "./entities.ts";
import { unerasedSql } from "./memories.ts";

// What erasure deletes of memories (erasure.ts): the memories resting on
// a version it deletes, or drawn from a source it erases, or those a
// writer's erasure hid (`deleteMemories`, a batch at a time), each
// with its names and its confirmations; every confirmation made over one
// of them, whole, so none shows to readers the erased memory once hid it
// from; then the links to an entity that rested on what they gave
// (`withdrawLinks`); then each entity no memory mentions any more, so no
// name or identifier outlives the last memory that gave it. Run in the
// caller's transaction. Each answers the sets of readers
// (`reader_sets.id`) its memories and marks named by key, for the caller
// to drop once unused.

/** What a memory replaces, as the walk reads it (`Mention.replaces`). */
const replacesSchema = z.array(z.int());

/** A memory that mentions an entity being walked (`withdrawLinks`), as the walk reads it. */
interface Mention extends Record<string, SqlStorageValue> {
  row: number;
  readers: string;
  /** 1 when it is about the entity, and when it relates to it. */
  about: number;
  related: number;
  /** 1 when every side of it on the entity was linked on evidence. */
  evidence: number;
  /** The rows it replaces that are about the entity (JSON, in order), when it is too. */
  replaces: string;
}

/**
 * `?1` the entity's row, `?2` the cut: the memories after it that
 * mention the entity, in their order, but those an erasure hides
 * (`unerasedSql`, a version under erasure), which only wait for their
 * delete. Each side through its own index, from the cut on.
 */
const tailSql = `
SELECT m.row AS row, m.readers AS readers, m.entity = ?1 AS about,
  m.object IS ?1 AS related,
  (m.entity IS NOT ?1 OR m.entity_by_evidence = 1)
    AND (m.object IS NOT ?1 OR m.object_by_evidence = 1) AS evidence,
  CASE WHEN m.entity = ?1 THEN (
    SELECT json_group_array(row) FROM (
      SELECT replaced.row AS row FROM memory_replacements AS named
      CROSS JOIN memories AS replaced ON replaced.row = named.replaced
      WHERE named.memory = m.row AND replaced.entity = ?1
      ORDER BY replaced.row
    )
  ) ELSE '[]' END AS replaces
FROM (
  SELECT row FROM memories WHERE entity = ?1 AND row > ?2
  UNION SELECT row FROM memories WHERE object = ?1 AND row > ?2
) AS mention
CROSS JOIN memories AS m ON m.row = mention.row
WHERE ${unerasedSql("m")}
  AND (m.source IS NULL OR NOT EXISTS (
    SELECT 1 FROM source_versions AS based
    JOIN erasing_versions ON erasing_versions.version_row = based.row
    WHERE based.source = m.source AND based.version = m.version
  ))
ORDER BY m.row`;

/**
 * `?1` a memory's row, `?2` the entity it may stay on or join, `?3` its
 * readers' key, `?4` the entity it mentions now: whether a memory before
 * it on `?2`, read by exactly its readers and hidden by no erasure
 * (entities.ts `coveredSql`), gives the evidence an add links on, as the
 * memory gave it: one of its identifiers, or, given none, one of its
 * names of two words or more (entities.ts `linkedBy`, linking.ts
 * `linkedByName`). Any such memory, not only the one it was linked by.
 */
const supportedSql = `
SELECT 1 FROM entity_names AS asked
-- By the name or identifier first (its index): never every name the
-- entity's memories before it gave.
CROSS JOIN entity_names AS held INDEXED BY entity_names_folded_idx
  ON held.type = asked.type AND held.folded = asked.folded
  AND held.entity = ?2 AND held.memory < ?1
CROSS JOIN memories AS m ON m.row = held.memory
WHERE asked.memory = ?1 AND asked.entity = ?4
  AND CASE WHEN EXISTS (
      SELECT 1 FROM entity_names AS identifier
      WHERE identifier.memory = ?1 AND identifier.entity = ?4
        AND identifier.type <> 'name'
    )
    THEN asked.type <> 'name'
    ELSE asked.type = 'name' AND instr(asked.folded, ' ') > 0
  END
  AND ${coveredSql("m")}
LIMIT 1`;

/**
 * Moves the memory at `row` (`mention`) off the entity `from` (its row,
 * id and kind) onto `to` (its row and id): each side of it on `from`, the
 * names it gave `from`, and, for a relation to `from`, what a newer
 * memory of its lineage must match to end it (remember.ts `valueKeyFor`:
 * the related entity's id, after the restatement filed under no
 * attribute).
 */
const moveMention = (
  sql: SqlStorage,
  mention: Mention,
  from: { row: number; id: string },
  to: { row: number; id: string }
): void => {
  if (mention.related === 1) {
    const memory = sql
      .exec<{
        attribute: string | null;
        value_key: string | null;
        kind: string;
      }>(
        `SELECT m.attribute AS attribute, m.value_key AS value_key,
          about.kind AS kind
        FROM memories AS m JOIN entities AS about ON about.row = m.entity
        WHERE m.row = ?`,
        mention.row
      )
      .one();
    const kind = entityKinds.find((known) => known === memory.kind);
    const rule =
      memory.attribute === null || kind === undefined
        ? undefined
        : attributeRuleOf(kind, memory.attribute);
    const key = memory.value_key ?? "";
    let moved = memory.value_key;
    if (rule === undefined && key.endsWith(`:${from.id}`)) {
      moved = `${key.slice(0, key.length - from.id.length)}${to.id}`;
    } else if (rule?.relation !== undefined) {
      moved = to.id;
    }
    sql.exec(
      "UPDATE memories SET object = ?2, value_key = ?3 WHERE row = ?1",
      mention.row,
      to.row,
      moved
    );
  }
  if (mention.about === 1) {
    sql.exec(
      "UPDATE memories SET entity = ?2 WHERE row = ?1",
      mention.row,
      to.row
    );
  }
  sql.exec(
    "UPDATE entity_names SET entity = ?3 WHERE memory = ?1 AND entity = ?2",
    mention.row,
    from.row,
    to.row
  );
};

/**
 * Withdraws the links to the entity at `entity` that rested on what was
 * just deleted from it, the first of which was at row `cut`
 * (`deleteMemories`): a link an add made on evidence (an identifier or an
 * exact name: remember.ts `entityRowsOf`) holds only while a memory left
 * before it on the entity gives that evidence to exactly its readers. A
 * link the add made by the entity's id, as the store's own, or to a new
 * entity is its own word and stays.
 *
 * Walks the entity's memories after the cut, in their order (those
 * before it were linked before the erased evidence was given): one linked
 * by its add's word stays, as one a memory that stays still supports
 * does (`supportedSql`); a correction goes where the memory it replaces
 * went, being about that memory's entity; any other joins the first
 * entity this walk made whose memories support it, or starts a new one of
 * the same kind. When nothing before the cut is left and no memory after
 * it was linked by its add's word, the earliest that is left keeps the
 * entity, so its id isn't changed for nothing. Moving only ever parts
 * memories: each keeps its readers, and a new entity is seen only through
 * the memories that mention it. Its cost: the entity's memories after the
 * cut, each with a seek of what gives its names.
 */
const withdrawLinks = (sql: SqlStorage, entity: number, cut: number): void => {
  const [held] = sql
    .exec<{ id: string; kind: EntityKind; kept: number }>(
      `SELECT id, kind,
        EXISTS (SELECT 1 FROM own_entity WHERE entity = ?1)
        OR EXISTS (SELECT 1 FROM memories WHERE entity = ?1 AND row < ?2)
        OR EXISTS (SELECT 1 FROM memories WHERE object = ?1 AND row < ?2)
        AS kept
      FROM entities WHERE row = ?1`,
      entity,
      cut
    )
    .toArray();
  if (held === undefined) {
    return;
  }
  const tail = sql.exec<Mention>(tailSql, entity, cut).toArray();
  const from = { row: entity, id: held.id };
  const replacing = tail.map((mention) =>
    replacesSchema.parse(JSON.parse(mention.replaces))
  );
  // Whether anything holds the entity's id but the walk: what is before
  // the cut, or a memory linked by its add's word that replaces nothing.
  let anchored =
    held.kept === 1 ||
    tail.some(
      (mention, at) =>
        mention.evidence === 0 && (replacing[at] ?? []).length === 0
    );
  const groups = [from];
  const placed = new Map<number, (typeof groups)[number]>();
  for (const [at, mention] of tail.entries()) {
    // A memory it replaces is before it: placed already, or before the cut.
    const replaced = (replacing[at] ?? [])
      .flatMap((row) => {
        const group = placed.get(row);
        if (group !== undefined) {
          return [group];
        }
        return row < cut ? [from] : [];
      })
      .at(0);
    let group = replaced;
    if (group === undefined && (mention.evidence === 0 || !anchored)) {
      group = from;
      anchored = true;
    }
    group ??= groups.find(
      (candidate) =>
        sql
          .exec(
            supportedSql,
            mention.row,
            candidate.row,
            mention.readers,
            entity
          )
          .toArray().length > 0
    );
    if (group === undefined) {
      const id = crypto.randomUUID();
      group = {
        id,
        row: sql
          .exec<{ row: number }>(
            "INSERT INTO entities (id, kind) VALUES (?, ?) RETURNING row",
            id,
            held.kind
          )
          .one().row,
      };
      groups.push(group);
    }
    placed.set(mention.row, group);
    if (group !== from) {
      moveMention(sql, mention, from, group);
    }
  }
};

/** The ids of the stored sets of readers whose keys are `keys`. */
const setsOf = (sql: SqlStorage, keys: readonly string[]): number[] =>
  keys.length === 0
    ? []
    : sql
        .exec<{ id: number }>(
          "SELECT id FROM reader_sets WHERE key IN (SELECT value FROM json_each(?))",
          JSON.stringify([...new Set(keys)])
        )
        .toArray()
        .map(({ id }) => id);

/** `rows` of memories deleted whole: answers the sets of readers they named. */
export const deleteMemories = (
  sql: SqlStorage,
  rows: readonly number[]
): number[] => {
  if (rows.length === 0) {
    return [];
  }
  const listed = JSON.stringify(rows);
  // Where on each entity they mentioned the first of them was: what the
  // links after it may have rested on (`withdrawLinks`).
  const cuts = sql
    .exec<{ entity: number; cut: number }>(
      `SELECT entity, min(row) AS cut FROM (
        SELECT entity, row FROM memories WHERE row IN (SELECT value FROM json_each(?1))
        UNION ALL SELECT object, row FROM memories
        WHERE row IN (SELECT value FROM json_each(?1)) AND object IS NOT NULL
      ) GROUP BY entity`,
      listed
    )
    .toArray();
  const touched = sql
    .exec<{ entity: number | null; readers: string }>(
      `SELECT entity, readers FROM memories WHERE row IN (SELECT value FROM json_each(?1))
      UNION SELECT object, readers FROM memories
      WHERE row IN (SELECT value FROM json_each(?1)) AND object IS NOT NULL`,
      listed
    )
    .toArray();
  // Their confirmations, and every one made over any of them, whole.
  const confirmations = JSON.stringify(
    sql
      .exec<{ row: number }>(
        `SELECT row FROM memory_confirmations
        WHERE memory IN (SELECT value FROM json_each(?1))
        UNION SELECT confirmation FROM memory_confirmed_over
        WHERE memory IN (SELECT value FROM json_each(?1))`,
        listed
      )
      .toArray()
      .map(({ row }) => row)
  );
  sql.exec(
    `DELETE FROM memory_confirmed_over
    WHERE confirmation IN (SELECT value FROM json_each(?))`,
    confirmations
  );
  sql.exec(
    "DELETE FROM memory_confirmations WHERE row IN (SELECT value FROM json_each(?))",
    confirmations
  );
  sql.exec(
    "DELETE FROM entity_names WHERE memory IN (SELECT value FROM json_each(?))",
    listed
  );
  // Their words and stems go with them (migration 0008's trigger).
  sql.exec(
    "DELETE FROM memories WHERE row IN (SELECT value FROM json_each(?))",
    listed
  );
  for (const { entity, cut } of cuts) {
    withdrawLinks(sql, entity, cut);
  }
  const gone = sql
    .exec<{ id: string }>(
      `DELETE FROM entities WHERE row IN (
        SELECT touched.value FROM json_each(?1) AS touched
        WHERE NOT EXISTS (SELECT 1 FROM memories WHERE memories.entity = touched.value)
          AND NOT EXISTS (SELECT 1 FROM memories WHERE memories.object = touched.value)
          -- The store's own entity stays with no memories (own-entity.ts).
          AND NOT EXISTS (SELECT 1 FROM own_entity WHERE own_entity.entity = touched.value)
      ) RETURNING id`,
      JSON.stringify(touched.flatMap(({ entity }) => entity ?? []))
    )
    .toArray();
  // A card a restore given up recorded goes with what it recorded of it.
  if (gone.length > 0) {
    sql.exec(
      "DELETE FROM restore_cards WHERE entity IN (SELECT value FROM json_each(?))",
      JSON.stringify(gone.map(({ id }) => id))
    );
  }
  return setsOf(
    sql,
    touched.map(({ readers }) => readers)
  );
};

/** The rows of memories `statement` names with `bindings`. */
const rowsOf = (
  sql: SqlStorage,
  statement: string,
  ...bindings: SqlStorageValue[]
): number[] =>
  sql
    .exec<{ row: number }>(statement, ...bindings)
    .toArray()
    .map(({ row }) => row);

/**
 * Deletes the memories resting on the version at `versionRow`, and its
 * marks of being fully extracted, as the version is deleted: answers the
 * sets of readers they named.
 */
export const eraseMemoriesOn = (
  sql: SqlStorage,
  versionRow: number
): number[] => {
  const [version] = sql
    .exec<{ source: string; version: number }>(
      "SELECT source, version FROM source_versions WHERE row = ?",
      versionRow
    )
    .toArray();
  if (version === undefined) {
    return [];
  }
  const marks = sql
    .exec<{ readers: string }>(
      `DELETE FROM memory_extractions WHERE source = ? AND version = ?
      RETURNING readers`,
      version.source,
      version.version
    )
    .toArray()
    .map(({ readers }) => readers);
  return [
    ...setsOf(sql, marks),
    ...deleteMemories(
      sql,
      rowsOf(
        sql,
        "SELECT row FROM memories WHERE source = ? AND version = ?",
        version.source,
        version.version
      )
    ),
  ];
};
