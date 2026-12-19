import { tokensOf } from "./contract.ts";
import type { EntityId, Memory, Profile, Reader } from "./contract.ts";
import {
  memoryOf,
  memoryRowsAt,
  memoriesSql,
  retiredSql,
  subjectAnchorSql,
} from "./memories.ts";

// The store's own entity (contract.ts "The store's own entity"): the
// entity a person's own store's person is, one row at most, made fresh by
// the first add that names it and never found by a name or an identifier.

/** The id of the store's own entity, if it has one. */
export const ownEntityId = (sql: SqlStorage): EntityId | null =>
  sql
    .exec<{ id: string }>(
      `SELECT entities.id AS id FROM own_entity
      JOIN entities ON entities.row = own_entity.entity
      WHERE own_entity.id = 1`
    )
    .toArray()
    .at(0)?.id ?? null;

/** Whether the entity at `row` is the store's own entity. */
export const isOwnEntityRow = (sql: SqlStorage, row: number): boolean =>
  sql
    .exec("SELECT 1 FROM own_entity WHERE id = 1 AND entity = ?", row)
    .toArray().length > 0;

/**
 * The row of the store's own entity: the one it has, or else a new
 * `person` made now. Run inside an add's transaction, so two first adds
 * make one.
 */
export const ownEntityRow = (sql: SqlStorage): number => {
  const [linked] = sql
    .exec<{ entity: number }>("SELECT entity FROM own_entity WHERE id = 1")
    .toArray();
  if (linked !== undefined) {
    return linked.entity;
  }
  const { row } = sql
    .exec<{ row: number }>(
      "INSERT INTO entities (id, kind) VALUES (?, 'person') RETURNING row",
      crypto.randomUUID()
    )
    .one();
  sql.exec("INSERT INTO own_entity (id, entity) VALUES (1, ?)", row);
  return row;
};

// A small self card is cheaper to sort than walking a writer's entire
// directory. Bound the probe on large cards (including source imports),
// where the writer index streams by time and sorts only ties by id.
const profileIndex = (sql: SqlStorage, entity: number) =>
  sql
    .exec(
      `SELECT 1 FROM memories INDEXED BY memories_entity_object_idx
    WHERE entity=? AND object IS NULL LIMIT 1 OFFSET 64`,
      entity
    )
    .toArray().length
    ? "memories_writer_idx"
    : "memories_entity_object_idx";

const profileCandidates = (index: string) => `
SELECT m.row, m.statement FROM memories m INDEXED BY ${index}
WHERE m.writer_subject = ?5
AND m.entity = ?1 AND m.object IS NULL AND m.source IS NULL
AND m.writer = ?2 AND m.speaker ->> 'kind' = 'internal' AND m.speaker ->> 'person' = ?2
AND m.type IN ('fact','preference') AND m.attribute IS NOT 'instruction'
AND m.learned_at <= ?3 AND NOT ${retiredSql("m", "?3")}
AND (m.valid_from IS NULL OR m.valid_from <= ?4)
AND (m.valid_until IS NULL OR m.valid_until > ?4)
ORDER BY m.learned_at DESC, m.id DESC`;

// No evidence can link the own entity to another anchor. Judge only
// the requested rows, keeping all rivals and replacements in scope.
const profileSql = memoriesSql({
  currentOnly: true,
  anchors: subjectAnchorSql,
  base: "SELECT value AS row FROM json_each(?6)",
  filter: "judged.is_current = 1",
  order: "m.learned_at DESC, m.id DESC",
});

/** Whole current statements in the reader's own word, stopping at the first that won't fit. */
export const readProfile = (
  sql: SqlStorage,
  {
    reader,
    tokens,
    subject,
    at,
    learned,
  }: {
    reader: Reader & { person: string };
    tokens: number;
    subject: string;
    at: number;
    learned: number;
  }
): Profile => {
  const [own] = sql
    .exec<{ entity: number }>("SELECT entity FROM own_entity WHERE id=1")
    .toArray();
  const memories: Memory[] = [];
  if (!own) {
    return { memories };
  }
  let left = tokens;
  // Check a batch as soon as its statements could fill the budget.
  // Superseded or hidden rows may leave room for the next batch.
  let pending = 0;
  const batch: number[] = [];
  const collect = () => {
    for (const row of memoryRowsAt(
      sql,
      profileSql,
      at,
      own.entity,
      reader,
      learned,
      -1,
      JSON.stringify(batch)
    )) {
      const cost = tokensOf(row.statement);
      if (cost > left) {
        return false;
      }
      memories.push(memoryOf(row));
      left -= cost;
    }
    batch.length = 0;
    pending = 0;
    return left > 0;
  };
  for (const { row, statement } of sql.exec<{ row: number; statement: string }>(
    profileCandidates(profileIndex(sql, own.entity)),
    own.entity,
    reader.person,
    learned,
    at,
    subject
  )) {
    batch.push(row);
    pending += tokensOf(statement);
    if ((pending >= left || batch.length === 32) && !collect()) {
      return { memories };
    }
  }
  if (batch.length) {
    collect();
  }
  return { memories };
};
