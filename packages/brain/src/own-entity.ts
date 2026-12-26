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

const profileBatchSize = 32;

// Advance both indexes together, so neither repeated offsets nor a
// second scan of the shorter side are needed. Take the writer on ties.
// Once the writer has a batch or both sides are large, stream by time.
const profileRows = (sql: SqlStorage, entity: number, subject: string) => {
  const card = sql.exec<{ candidate: number | null }>(
    `SELECT CASE WHEN writer_subject=?2 THEN row END AS candidate
    FROM memories INDEXED BY memories_entity_object_idx
    WHERE entity=?1 AND object IS NULL`,
    entity,
    subject
  );
  const writer = sql.exec<{ candidate: number | null }>(
    `SELECT CASE WHEN entity=?1 AND object IS NULL THEN row END AS candidate
    FROM memories INDEXED BY memories_writer_idx WHERE writer_subject=?2
    ORDER BY learned_at DESC`,
    entity,
    subject
  );
  const onCard: number[] = [];
  const written: number[] = [];
  for (let i = 0; i < 1024 && written.length < profileBatchSize; i += 1) {
    const byWriter = writer.next();
    if (byWriter.done === true) {
      return written;
    }
    const byCard = card.next();
    if (byCard.done === true) {
      return onCard;
    }
    if (byWriter.value.candidate !== null) {
      written.push(byWriter.value.candidate);
    }
    if (byCard.value.candidate !== null) {
      onCard.push(byCard.value.candidate);
    }
  }
  return null;
};

const profileCandidates = (bounded: boolean, type: "fact" | "preference") => `
SELECT m.row, m.statement FROM memories m
${bounded ? "NOT INDEXED" : "INDEXED BY memories_writer_idx"}
WHERE m.writer_subject = ?5
${bounded ? "AND m.row IN (SELECT value FROM json_each(?6))" : ""}
AND m.entity = ?1 AND m.object IS NULL AND m.source IS NULL
AND m.writer = ?2 AND m.speaker ->> 'kind' = 'internal' AND m.speaker ->> 'person' = ?2
AND m.type = '${type}' AND m.attribute IS NOT 'instruction'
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

/**
 * Whole current statements in the reader's own word: what they asked for
 * within half the budget, so newer facts never push it out, then facts, then
 * what they asked for that is left. Each stops at the first that won't fit.
 */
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
  const held = new Set<number>();
  let left = 0;
  // Check a batch as soon as its statements could fill the budget.
  // Superseded or hidden rows may leave room for the next batch.
  let pending = 0;
  const batch: number[] = [];
  const collect = () => {
    const asked = JSON.stringify(batch);
    batch.length = 0;
    pending = 0;
    for (const row of memoryRowsAt(
      sql,
      profileSql,
      at,
      own.entity,
      reader,
      learned,
      -1,
      asked
    )) {
      const cost = tokensOf(row.statement);
      if (cost > left) {
        return false;
      }
      memories.push(memoryOf(row));
      held.add(row.row);
      left -= cost;
    }
    return left > 0;
  };
  const rows = profileRows(sql, own.entity, subject);
  /** Whether every statement of `type` not held yet fits, with `room` more. */
  const take = (type: "fact" | "preference", room: number): boolean => {
    left += room;
    for (const { row, statement } of sql.exec<{
      row: number;
      statement: string;
    }>(
      profileCandidates(rows !== null, type),
      own.entity,
      reader.person,
      learned,
      at,
      subject,
      ...(rows === null ? [] : [JSON.stringify(rows)])
    )) {
      if (held.has(row)) {
        continue;
      }
      batch.push(row);
      pending += tokensOf(statement);
      if (
        (pending >= left || batch.length === profileBatchSize) &&
        !collect()
      ) {
        return false;
      }
    }
    return batch.length === 0 || collect();
  };
  const whole = take("preference", tokens / 2);
  take("fact", tokens / 2);
  if (!whole) {
    take("preference", 0);
  }
  return { memories };
};
