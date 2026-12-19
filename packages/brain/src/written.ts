import type {
  Reader,
  RetiredMemory,
  WrittenCursor,
  WrittenMemory,
  WrittenPage,
} from "./contract.ts";
import {
  forIdentityRead,
  memoryProjection,
  resolveIdentity,
} from "./identity.ts";
import {
  lineageOfWriter,
  memoriesSql,
  memoryOf,
  memoryRows,
  newerSql,
  nextStamp,
  raiseStamp,
  readMoment,
  unerasedSql,
} from "./memories.ts";
import { accessOfKey } from "./reader-sets.ts";

// What one writer wrote (contract.ts `listWritten`, `retireWritten`): a
// person's own word in the shared store (core's share of a memory), which
// its writer may list and take back whoever may read it now, as their
// own. Taking back removes and reads nothing; a listing gives a memory's
// text only to a reader who may read it, and of any other its id, its
// readers and when it was learned alone. Only what is current is listed
// or taken back as such: one a newer memory of the writer's ended, or
// whose time is over, is history.

// Seek by writer and time. Only ties at the cursor's stamp need id
// ordering. A writer's lineage order is always zero, so seek by row.
// Projecting can add matches, but cannot undo a physical match or a
// named replacement. Judge the remaining candidates on their aliases.
interface WrittenRow extends Record<string, SqlStorageValue> {
  row: number;
  id: string;
  learned_at: number;
  readers: string;
  entity: number;
  object: number | null;
}

const writtenSql = `SELECT m.row, m.id, m.readers, m.learned_at,m.entity,m.object
  FROM main.memories AS m
  WHERE m.writer_subject = ?1 AND m.lineage = ?2 AND m.retired_at IS NULL
    AND (m.learned_at,m.id) > (?3,?4) AND m.learned_at <= ?6
    AND (m.valid_until IS NULL OR m.valid_until > ?6)
    AND ${unerasedSql("m")}
    AND NOT EXISTS (${newerSql("m", "?6", "?6", false, "AND newer.row > m.row")})
  ORDER BY m.learned_at, m.id
  LIMIT ?5`;

const currentWrittenSql = `SELECT m.row FROM json_each(?1) asked
  CROSS JOIN memories m ON m.row=asked.value
  WHERE NOT EXISTS (${newerSql("m", "?4", "?4", false)})`;

/** `?1` rows (JSON): those of them the reader may read, current or not, as `memoriesSql` judges them. */
const readableRowsSql = memoriesSql({
  scope: "rows",
  base: `SELECT m.row FROM json_each(?1) AS asked
    CROSS JOIN memories AS m ON m.row = asked.value`,
  filter: "1",
  order: "m.row",
});

/**
 * A page of what `writer` (whose subject is `subject`) wrote and hasn't
 * retired, at most `limit`, after `after`, for `reader`: each with its
 * readers and when it was learned, and the memory itself only when the
 * reader may read it. One synchronous step, so all statements read one
 * snapshot.
 */
export const listWritten = (
  sql: SqlStorage,
  {
    writer,
    subject,
    reader: requester,
    after,
    limit,
  }: {
    writer: string;
    subject: string;
    reader: Reader;
    after: WrittenCursor | undefined;
    limit: number;
  }
): WrittenPage => {
  const at = readMoment(sql);
  const reader = forIdentityRead(requester);
  // Start at page size. Widen only if alias matches discard candidates.
  let batchSize = limit + 1;
  const rows: WrittenRow[] = [];
  const superseded = new Set<number>();
  let stamp = after?.learnedAt.getTime() ?? Number.MIN_SAFE_INTEGER;
  let cursorId = after?.memory ?? "";
  while (rows.length <= limit) {
    const batch = sql
      .exec<WrittenRow>(
        writtenSql,
        subject,
        lineageOfWriter(writer),
        stamp,
        cursorId,
        batchSize,
        at
      )
      .toArray();
    const last = batch.at(-1);
    if (!last) {
      break;
    }
    const pending = batch.filter(({ row }) => !superseded.has(row));
    if (pending.length) {
      const requested = pending.map(({ row }) => row);
      // A writer's reports have no source. As in newerSql(..., false),
      // every started, unretired report of theirs counts across audiences.
      const current = memoryProjection(
        sql,
        reader,
        at,
        pending.flatMap(({ entity, object }) =>
          object === null ? [entity] : [entity, object]
        ),
        undefined,
        false,
        {
          wholePairs: false,
          eligible:
            "m.lineage=?2 AND m.learned_at<=?4 AND (m.valid_from IS NULL OR m.valid_from<=?4) AND m.retired_at IS NULL",
          superseded,
          includeRequested: requested,
        }
      )<{ row: number }>(
        currentWrittenSql,
        JSON.stringify(requested),
        lineageOfWriter(writer),
        null,
        at
      );
      const kept = new Set(current.toArray().map(({ row }) => row));
      rows.push(...pending.filter(({ row }) => kept.has(row)));
    }
    if (batch.length < batchSize) {
      break;
    }
    batchSize = Math.max(batchSize, 128);
    stamp = last.learned_at;
    cursorId = last.id;
  }
  const page = rows.slice(0, limit);
  const readable = new Map(
    memoryRows(
      sql,
      readableRowsSql,
      JSON.stringify(page.map(({ row }) => row)),
      reader,
      at,
      -1
    ).map((row) => [row.row, memoryOf(row)])
  );
  const memories: WrittenMemory[] = page.map(
    ({ row, id, readers, learned_at: learnedAt }) => ({
      id,
      access: accessOfKey(readers) ?? null,
      learnedAt: new Date(learnedAt),
      memory: readable.get(row) ?? null,
    })
  );
  const last = page.at(-1);
  return rows.length > limit && last !== undefined
    ? {
        memories,
        more: true,
        next: { learnedAt: new Date(last.learned_at), memory: last.id },
      }
    : { memories, more: false };
};

/**
 * Retires memory `id` of `writer`'s own lineage, whoever may read it:
 * when and by which change (`RetiredMemory`), the same again for one this
 * writer retired before. Null for no such memory, another writer's, and
 * one an erasure hides. In the caller's transaction.
 *
 * In the same statement, every older memory of theirs it ends (memories.ts
 * `newerSql`: the same entity and attribute, and for an attribute of many
 * values or none, the same value) is retired too, under the same change:
 * a retired memory ends nothing, so taking back the newer of two copies
 * would otherwise make the older one current again for its readers.
 */
export const retireWritten = (
  sql: SqlStorage,
  {
    id,
    writer,
    change,
    commonGroup,
  }: {
    id: string;
    writer: string;
    change: string;
    commonGroup: string | undefined;
  }
): RetiredMemory | null => {
  const stamp = nextStamp(sql);
  // Take back the copies this assertion ended in its own audience.
  // Compute the projected subjects before retiring anything, in this
  // same transaction. Losing membership does not forfeit authorship.
  const [target] = sql
    .exec<{ entity: number; object: number | null; readers: string }>(
      "SELECT entity,object,readers FROM memories WHERE id=? AND lineage=? AND retired_at IS NULL",
      id,
      lineageOfWriter(writer)
    )
    .toArray();
  // A share can rely on directory evidence available to every group.
  // Never borrow unrelated memberships from the writer's current view.
  const access = target && accessOfKey(target.readers);
  const groups = access?.kind === "audience" ? [access.group] : [];
  if (access?.kind === "readers") {
    groups.push(...access.groups);
  }
  const identity =
    target &&
    resolveIdentity(
      sql,
      groups.length
        ? {
            person: null,
            groups:
              commonGroup === undefined ? groups : [...groups, commonGroup],
          }
        : target.readers,
      stamp,
      target.object === null ? [target.entity] : [target.entity, target.object]
    );
  const anchors = target && identity ? identity.membersOf([target.entity]) : [];
  const objects =
    target && identity && target.object !== null
      ? identity.membersOf([target.object])
      : [];
  const retiredRows = sql
    .exec<{ id: string; retired_at: number; retired_change: string | null }>(
      `WITH taken AS MATERIALIZED (
        SELECT m.row, m.entity,m.object, m.attribute, m.one_value, m.value_key,
          m.lineage_order
        FROM memories AS m
        WHERE m.id = ?1 AND m.lineage = ?2 AND m.retired_at IS NULL
          AND ${unerasedSql("m")}
      )
      UPDATE memories AS m SET retired_at = ?3, retired_change = ?4
      WHERE m.lineage = ?2 AND m.retired_at IS NULL AND ${unerasedSql("m")}
        AND EXISTS (
          SELECT 1 FROM taken WHERE taken.row = m.row
            OR (m.entity IN (SELECT value FROM json_each(?5))
              AND (taken.lineage_order > m.lineage_order
                OR (taken.lineage_order = m.lineage_order AND taken.row > m.row))
              AND ((m.one_value = 1 AND m.attribute = taken.attribute)
                OR (m.one_value = 0 AND m.attribute IS taken.attribute
                  AND ((taken.object IS NULL AND m.value_key = taken.value_key)
                    OR (m.object IN (SELECT value FROM json_each(?6))
                      AND (taken.attribute IS NOT NULL OR substr(m.value_key,1,65)=substr(taken.value_key,1,65)))))))
        )
      RETURNING id, retired_at, retired_change`,
      id,
      lineageOfWriter(writer),
      stamp,
      change,
      JSON.stringify(anchors),
      JSON.stringify(objects)
    )
    .toArray();
  const retired = retiredRows.find((row) => row.id === id);
  if (retired !== undefined) {
    raiseStamp(sql, stamp);
    return {
      retiredAt: new Date(retired.retired_at),
      change: retired.retired_change,
    };
  }
  const [again] = sql
    .exec<{ retired_at: number; retired_change: string | null }>(
      `SELECT m.retired_at, m.retired_change FROM memories AS m
      WHERE m.id = ?1 AND m.lineage = ?2 AND m.retired_at IS NOT NULL
        AND ${unerasedSql("m")}`,
      id,
      lineageOfWriter(writer)
    )
    .toArray();
  return again === undefined
    ? null
    : { retiredAt: new Date(again.retired_at), change: again.retired_change };
};
