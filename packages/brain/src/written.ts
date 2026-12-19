import type {
  Reader,
  RetiredMemory,
  WrittenCursor,
  WrittenMemory,
  WrittenPage,
} from "./contract.ts";
import {
  checkIdentitySize,
  forIdentityRead,
  identityMapping,
  maxIdentityRows,
  projection,
} from "./identity.ts";
import type { resolveIdentity } from "./identity.ts";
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

// Same expression as memories_writer_copy_idx. A scalar of many
// values must match exactly. A free relation retains its statement
// key when projection substitutes the other end's id.
const copyKey = (
  m: string
) => `(CASE WHEN ${m}.one_value=0 AND ${m}.object IS NULL THEN ${m}.value_key
  WHEN ${m}.attribute IS NULL THEN substr(${m}.value_key,1,65) END)`;

// A newer report only ends a copy for good if it reaches everyone
// that copy reached. Personal copies always require the exact owner.
const covers = (earlier: string, later: string, company: string) =>
  `(${earlier}=${later} OR (${earlier}<>'[]' AND NOT EXISTS (
    SELECT 1 FROM json_each(${earlier}) required WHERE required.value ->> 0 <> 'group'
      OR NOT EXISTS (SELECT 1 FROM reader_set_members held
        WHERE held.reader_set=(SELECT id FROM reader_sets WHERE key=${later})
        AND held.kind='group' AND held.principal IN (required.value ->> 1,${company}))
  )))`;

// A withdrawal or writer page can compare several audiences. Bound
// their combined work as well as each complete walk, as in erasure.
const writerBudget = () => {
  let resolved = 0;
  return {
    seeks: 0,
    onBatch: ({
      mapping,
      evidenceRows,
    }: ReturnType<typeof resolveIdentity>) => {
      resolved += Math.max(mapping.length, evidenceRows);
      checkIdentitySize(resolved, 16 * maxIdentityRows);
    },
  };
};

// Only common evidence can establish a match. Identity also checks
// whether extra group evidence could change it for some readers.
const sharedMapping = (
  sql: SqlStorage,
  at: number,
  seeds: number[],
  readers: string,
  commonGroup: string | undefined,
  budget: ReturnType<typeof writerBudget>
) => {
  const access = accessOfKey(readers);
  return identityMapping(
    sql,
    access?.kind === "readers" || access?.kind === "audience"
      ? { required: readers, commonGroup }
      : readers,
    at,
    seeds,
    undefined,
    false,
    budget
  );
};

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
    AND NOT EXISTS (${newerSql("m", "?6", "?6", false, `AND newer.row > m.row AND ${covers("m.readers", "newer.readers", "?7")}`)})
  ORDER BY m.learned_at, m.id
  LIMIT ?5`;

const currentWrittenSql = `SELECT m.row FROM json_each(?1) asked
  CROSS JOIN memories m ON m.row=asked.value
  WHERE NOT EXISTS (${newerSql("m", "?4", "?4", false, `AND ${covers("m.readers", "newer.readers", "?2")}`)})`;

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
    commonGroup,
    after,
    limit,
  }: {
    writer: string;
    subject: string;
    reader: Reader;
    commonGroup: string | undefined;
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
  const budget = writerBudget();
  let deferred = false;
  let scanned: WrittenRow | undefined;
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
        at,
        commonGroup ?? null
      )
      .toArray();
    const last = batch.at(-1);
    if (!last) {
      break;
    }
    const pending = batch.filter(({ row }) => !superseded.has(row));
    const kept = new Set<number>();
    let end = batch.length;
    for (const [readers, group] of Map.groupBy(pending, (row) => row.readers)) {
      const requested = group.map(({ row }) => row);
      const mapping = sharedMapping(
        sql,
        at,
        group.flatMap(({ entity, object }) =>
          object === null ? [entity] : [entity, object]
        ),
        readers,
        commonGroup,
        budget
      );
      const current = projection(sql, [...mapping], {
        wholePairs: false,
        eligible: `m.lineage=(SELECT lineage FROM main.memories WHERE row=?1 ->> 0)
          AND ${covers("?3", "m.readers", "?2")} AND m.learned_at<=?4
          AND (m.valid_from IS NULL OR m.valid_from<=?4) AND m.retired_at IS NULL AND ${unerasedSql("m")}`,
        superseded,
        written: { requested, budget },
      })<{ row: number }>(
        currentWrittenSql,
        JSON.stringify(requested),
        commonGroup ?? null,
        readers,
        at
      );
      for (const { row } of current) {
        kept.add(row);
      }
      // Audience groups can interleave. Never advance past the first
      // row left for the next page, even if a later row was judged.
      const next = group[requested.length];
      if (next) {
        end = Math.min(end, batch.indexOf(next));
        deferred = true;
      }
    }
    const checked = batch.slice(0, end);
    rows.push(...checked.filter(({ row }) => kept.has(row)));
    scanned = checked.at(-1) ?? scanned;
    if (deferred || batch.length < batchSize) {
      break;
    }
    batchSize = Math.max(batchSize, 128);
    stamp = last.learned_at;
    cursorId = last.id;
  }
  // The actual reader may have more aliases than the shared view.
  // Limit this projection too, before revealing any memory text.
  const requested = rows.slice(0, limit).map(({ row }) => row);
  const readable = new Map(
    memoryRows(
      sql,
      {
        ...readableRowsSql,
        scope: {
          wholePairs: false,
          written: { requested, budget: { seeks: 0 } },
        },
      },
      JSON.stringify(requested),
      reader,
      at,
      -1
    ).map((row) => [row.row, memoryOf(row)])
  );
  const page = rows.slice(0, requested.length);
  const memories: WrittenMemory[] = page.map(
    ({ row, id, readers, learned_at: learnedAt }) => ({
      id,
      access: accessOfKey(readers) ?? null,
      learnedAt: new Date(learnedAt),
      memory: readable.get(row) ?? null,
    })
  );
  // An entire checked prefix can consist of alias restatements.
  const last = page.at(-1) ?? scanned;
  return (deferred || rows.length > page.length) && last !== undefined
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
  // Take back only the copies this assertion ended for their readers.
  // Compute the projected subjects before retiring anything, in this
  // same transaction. Losing membership does not forfeit authorship.
  const [target] = sql
    .exec<{
      entity: number;
      object: number | null;
      one_value: number;
    }>(
      `SELECT entity,object,one_value FROM memories m
       WHERE id=? AND lineage=? AND retired_at IS NULL
       AND (valid_from IS NULL OR valid_from<=?) AND ${unerasedSql("m")}`,
      id,
      lineageOfWriter(writer),
      stamp
    )
    .toArray();
  // For a scalar of many values seek its key, even among thousands
  // of unrelated notes by the same writer on this very card.
  const scalar =
    target?.one_value === 0 && target.object === null
      ? "AND m.value_key=taken.value_key"
      : "";
  // Judge a copy in its own audience. A wider share can supersede
  // it, but a narrower one cannot withdraw it for the other readers.
  // Keep the two ends of each relation in the very same view.
  const views = [];
  const budget = writerBudget();
  let size = 0;
  if (target) {
    // Seek by the part of the fact that survives projection. Even a
    // company report can supersede a copy through team-only evidence.
    const audiences = sql.exec<{ readers: string }>(
      `SELECT DISTINCT m.readers FROM memories taken
       CROSS JOIN memories m INDEXED BY memories_writer_copy_idx
       WHERE taken.id=?1 AND m.writer_subject=taken.writer_subject AND m.writer_subject IS NOT NULL
         AND m.attribute IS taken.attribute AND ${copyKey("m")} IS ${copyKey("taken")}
         AND m.row<taken.row AND m.retired_at IS NULL AND m.lineage=taken.lineage
         AND ${unerasedSql("m")} AND ${covers("m.readers", "taken.readers", "?2")}`,
      id,
      commonGroup ?? null
    );
    for (const { readers } of audiences) {
      const mapping = sharedMapping(
        sql,
        stamp,
        target.object === null
          ? [target.entity]
          : [target.entity, target.object],
        readers,
        commonGroup,
        budget
      );
      const members = (seed: number) =>
        [...mapping].flatMap(([row, card]) =>
          card === mapping.get(seed) ? [row] : []
        );
      const anchors = members(target.entity);
      const objects = target.object === null ? [] : members(target.object);
      size += anchors.length + objects.length;
      checkIdentitySize(size);
      views.push([readers, anchors, objects]);
    }
  }
  const retired = sql.exec(
    `WITH taken AS MATERIALIZED (
        SELECT m.row,m.attribute,m.object,m.value_key,m.lineage
        FROM memories AS m
        WHERE m.id = ?1 AND m.lineage = ?2 AND m.retired_at IS NULL
          AND ${unerasedSql("m")}
      )
      UPDATE memories SET retired_at = ?3, retired_change = ?4
      WHERE row IN (
        SELECT row FROM taken
        UNION ALL
        SELECT m.row FROM taken CROSS JOIN json_each(?5) view
        CROSS JOIN json_each(view.value,'$[1]') anchor
        CROSS JOIN memories m ON m.entity=anchor.value AND m.attribute IS taken.attribute AND m.lineage=taken.lineage ${scalar}
        WHERE m.readers=view.value ->> 0 AND m.row<taken.row AND m.retired_at IS NULL
          AND ${unerasedSql("m")}
          AND (m.one_value=1 OR (taken.object IS NULL AND m.value_key=taken.value_key)
            OR (m.object IN (SELECT value FROM json_each(view.value,'$[2]'))
              AND (taken.attribute IS NOT NULL OR substr(m.value_key,1,65)=substr(taken.value_key,1,65))))
      )`,
    id,
    lineageOfWriter(writer),
    stamp,
    change,
    JSON.stringify(views)
  );
  if (retired.rowsWritten > 0) {
    raiseStamp(sql, stamp);
    return { retiredAt: new Date(stamp), change };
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
