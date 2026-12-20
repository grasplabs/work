import { invalidateAccess } from "./access-epoch.ts";
import type {
  Reader,
  RetiredMemory,
  WrittenCursor,
  WrittenMemory,
  WrittenPage,
} from "./contract.ts";
import type { IdentityPage, resolveIdentity } from "./identity.ts";
import {
  checkIdentitySize,
  forIdentityRead,
  identityMapping,
  maxIdentityRows,
  maxWriterWalk,
  projection,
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
import { removeMemoryVectors } from "./memory-vectors.ts";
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
  `(${earlier}=${later} OR (${earlier} ->> '$[0][0]'='group' AND (
    EXISTS(SELECT 1 FROM reader_set_members company
      WHERE company.reader_set=(SELECT id FROM reader_sets WHERE key=${later})
        AND company.kind='group' AND company.principal=${company})
    OR NOT EXISTS (
      SELECT 1 FROM json_each(${earlier}) required WHERE required.value ->> 0 <> 'group'
        OR NOT EXISTS (SELECT 1 FROM reader_set_members held
          WHERE held.reader_set=(SELECT id FROM reader_sets WHERE key=${later})
          AND held.kind='group' AND held.principal=required.value ->> 1)
    )
  )))`;

// A withdrawal or writer page can compare several audiences. Bound
// their combined work as well as each complete walk, as in erasure.
const writerBudget = (paging = false) => {
  // Reserve room for a complete walk before starting the next one.
  // A withdrawal has no cursor and must prove every match atomically.
  const limit = 16 * maxIdentityRows;
  let resolved = 0;
  const page: IdentityPage | undefined = paging
    ? {
        accepted: 0,
        canStart: () => !page?.failure && resolved <= limit - maxWriterWalk,
      }
    : undefined;
  return {
    seeks: 0,
    page,
    // Charge a failed attempt too. On a fresh page isolate the first
    // report (at most two seeds) before splitting the rest. Even if its
    // endpoints need separate walks, the page can then make progress.
    onSplit: () => {
      resolved += maxWriterWalk;
      checkIdentitySize(resolved, limit);
      return page?.accepted === 0 ? 2 : undefined;
    },
    onBatch: ({
      mapping,
      evidenceRows,
    }: ReturnType<typeof resolveIdentity>) => {
      resolved += Math.max(mapping.length, evidenceRows);
      checkIdentitySize(resolved, limit);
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

// Keep only completely resolved reports, including both ends of a
// relation. A report the writer can no longer read still has a place
// on the page, but contributes no private evidence to their view.
const checkedGroup = (
  group: WrittenRow[],
  budget: ReturnType<typeof writerBudget>,
  walk: (seeds: number[]) => Map<number, number>,
  hasPrefix: boolean,
  visible?: ReadonlySet<number>
) => {
  const before = budget.page?.accepted ?? 0;
  const seeds: number[] = [];
  const ends = group.map(({ entity, object }) => {
    if (!visible || visible.has(entity)) {
      seeds.push(entity);
    }
    if (object !== null && (!visible || visible.has(object))) {
      seeds.push(object);
    }
    return seeds.length;
  });
  const mapping = walk(seeds);
  const accepted = (budget.page?.accepted ?? 0) - before;
  const stop = ends.findIndex((end) => end > accepted);
  if (stop === 0 && !hasPrefix && budget.page?.failure) {
    throw budget.page.failure;
  }
  const requested = group
    .slice(0, stop === -1 ? group.length : stop)
    .map(({ row }) => row);
  return { mapping, requested };
};

const checkBatch = (
  sql: SqlStorage,
  batch: WrittenRow[],
  at: number,
  commonGroup: string | undefined,
  budget: ReturnType<typeof writerBudget>,
  superseded: Set<number>,
  hasPrefix: boolean
) => {
  const pending = batch.filter(({ row }) => !superseded.has(row));
  const kept = new Set<number>();
  let end = batch.length;
  for (const [readers, candidates] of Map.groupBy(
    pending,
    (row) => row.readers
  )) {
    const through = end;
    const group =
      through === batch.length
        ? candidates
        : candidates.filter((row) => batch.indexOf(row) < through);
    const [first] = group;
    if (!first) {
      break;
    }
    if (budget.page?.canStart() === false) {
      end = Math.min(end, batch.indexOf(first));
      break;
    }
    const { requested, mapping } = checkedGroup(
      group,
      budget,
      (seeds) => sharedMapping(sql, at, seeds, readers, commonGroup, budget),
      hasPrefix || first !== batch[0]
    );
    if (!requested.length) {
      end = Math.min(end, batch.indexOf(first));
      break;
    }
    const current = projection(sql, [...mapping], {
      wholePairs: false,
      eligible: `m.lineage=(SELECT lineage FROM main.memories WHERE row=?1 ->> 0)
          AND ${covers("?3", "m.readers", "?2")} AND m.learned_at<=?4
          AND (m.valid_from IS NULL OR m.valid_from<=?4) AND m.retired_at IS NULL AND ${unerasedSql("m")}`,
      superseded,
      written: {
        requested,
        budget,
        hasPrefix: hasPrefix || first !== batch[0],
      },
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
    }
  }
  return { checked: batch.slice(0, end), kept };
};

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
  const budget = writerBudget(true);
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
    const { checked, kept } = checkBatch(
      sql,
      batch,
      at,
      commonGroup,
      budget,
      superseded,
      scanned !== undefined
    );
    deferred = checked.length < batch.length;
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
  const selected = rows.slice(0, limit);
  const requested = selected.map(({ row }) => row);
  const actual = writerBudget(true);
  const mapVisible = (visible: ReadonlySet<number>) => {
    const checked = checkedGroup(
      selected,
      actual,
      (seeds) =>
        identityMapping(sql, reader, at, seeds, undefined, false, actual),
      false,
      visible
    );
    requested.length = checked.requested.length;
    return checked.mapping;
  };
  const readable = new Map(
    memoryRows(
      sql,
      {
        ...readableRowsSql,
        scope: {
          wholePairs: false,
          written: { requested, budget: actual, mapVisible },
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

// The partial index seeks only earlier copies with the same writer
// and fact key. Their endpoints can differ across aliases.
const earlierCopies = `FROM memories taken
    CROSS JOIN memories m INDEXED BY memories_writer_copy_idx
    WHERE taken.id=?1 AND m.writer_subject=taken.writer_subject AND m.writer_subject IS NOT NULL
      AND m.attribute IS taken.attribute AND ${copyKey("m")} IS ${copyKey("taken")}
      AND (m.one_value=1 OR (m.object IS NULL)=(taken.object IS NULL))
      AND m.row<taken.row AND m.retired_at IS NULL AND m.lineage=taken.lineage
      AND ${unerasedSql("m")} AND ${covers("m.readers", "taken.readers", "?2")}`;

// A distinct endpoint cannot match without sharing an indexed key
// with another anchor. Only rule out isolated anchors here. The actual
// match still requires a complete walk in the earlier copy's audience.
const hasPeer = (endpoint: string) => `EXISTS (
    SELECT 1 FROM entity_names n WHERE n.entity=${endpoint}
      AND (n.type<>'name' OR instr(n.folded,' ')>0)
      AND (EXISTS (SELECT 1 FROM entity_names p WHERE p.type=n.type AND p.folded=n.folded AND p.entity<n.entity)
        OR EXISTS (SELECT 1 FROM entity_names p WHERE p.type=n.type AND p.folded=n.folded AND p.entity>n.entity)))`;

interface Target extends Record<string, SqlStorageValue> {
  readers: string;
  entity: number;
  object: number | null;
}

const matches = (mapping: Map<number, number>, a: number, b: number) =>
  (mapping.get(a) ?? a) === (mapping.get(b) ?? b);

const matchesCopy = (
  mapping: Map<number, number>,
  target: Target,
  entity: number,
  object: number | null
) =>
  matches(mapping, entity, target.entity) &&
  (object === null
    ? target.object === null
    : target.object !== null && matches(mapping, object, target.object));

// Seek from the earlier side. An unrelated team need never resolve
// the target's aliases. Reuse a completed component within the same
// audience, and retain only the pairs proved to match.
const matchingCopies = (
  sql: SqlStorage,
  id: string,
  at: number,
  company: string | undefined,
  target: Target
) => {
  // Keep the peer probes outside DISTINCT, once per pair even when
  // the writer restated it thousands of times (LIMIT blocks pushdown).
  // Check the fixed target too, before walking any unrelated hubs.
  const candidates = sql.exec<{
    audienceId: number;
    readers: string;
    entity: number;
    object: number | null;
  }>(
    `SELECT c.*,r.key AS readers FROM (
       SELECT DISTINCT (SELECT id FROM reader_sets WHERE key=m.readers) AS audienceId,
         m.entity,CASE WHEN m.one_value=0 THEN m.object END AS object
       ${earlierCopies}
       AND (m.entity<>taken.entity OR (m.one_value=0 AND m.object IS NOT taken.object))
       LIMIT -1
     ) c CROSS JOIN reader_sets r ON r.id=c.audienceId
     WHERE (c.entity=?3 OR (${hasPeer("?3")} AND ${hasPeer("c.entity")}))
       AND (c.object IS NULL OR c.object=?4 OR (${hasPeer("?4")} AND ${hasPeer("c.object")}))
     ORDER BY c.audienceId`,
    id,
    company ?? null,
    target.entity,
    target.object
  );
  const copies = [];
  const budget = writerBudget();
  let common: Map<number, number> | undefined;
  let audience: string | undefined;
  const mapping = new Map<number, number>();
  for (const { audienceId, readers, entity, object } of candidates) {
    if (readers !== audience) {
      // Once a real match spans audiences, prove what can be reused
      // from the wider report. Only a positive, stable match carries
      // over. A team can still establish its own additional aliases.
      if (copies.length && !common) {
        const { entity: subject, object: other } = target;
        common = sharedMapping(
          sql,
          at,
          other === null ? [subject] : [subject, other],
          target.readers,
          company,
          budget
        );
      }
      audience = readers;
      mapping.clear();
    }
    if (!common || !matchesCopy(common, target, entity, object)) {
      const seeds = [
        entity === target.entity ? null : entity,
        object === target.object ? null : object,
      ].filter((seed): seed is number => seed !== null && !mapping.has(seed));
      if (seeds.length) {
        for (const [row, card] of sharedMapping(
          sql,
          at,
          seeds,
          readers,
          company,
          budget
        )) {
          mapping.set(row, card);
        }
      }
      if (!matchesCopy(mapping, target, entity, object)) {
        continue;
      }
    }
    copies.push([audienceId, entity, object]);
    checkIdentitySize(copies.length);
  }
  return copies;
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
    .exec<Target>(
      `SELECT readers,entity,CASE WHEN one_value=0 THEN object END AS object FROM memories m
       WHERE id=? AND lineage=? AND retired_at IS NULL
       AND (valid_from IS NULL OR valid_from<=?) AND ${unerasedSql("m")}`,
      id,
      lineageOfWriter(writer),
      stamp
    )
    .toArray();
  const copies = target
    ? matchingCopies(sql, id, stamp, commonGroup, target)
    : [];
  // A physical match needs no alias evidence. Both projected ends
  // must be proved for the very same earlier copy's readers.
  const retired = sql.exec<{ row: number }>(
    `WITH copies AS MATERIALIZED (
       SELECT CAST(value ->> 0 AS INTEGER) AS audience, CAST(value ->> 1 AS INTEGER) AS entity,
         CAST(value ->> 2 AS INTEGER) AS object FROM json_each(?6)
     )
     UPDATE memories SET retired_at=?3, retired_change=?4
      WHERE row IN (
        SELECT m.row FROM memories m WHERE m.id=?1 AND m.lineage=?5 AND m.retired_at IS NULL AND ${unerasedSql("m")}
        UNION ALL
        SELECT m.row ${earlierCopies}
        AND taken.lineage=?5 AND taken.retired_at IS NULL AND ${unerasedSql("taken")}
        AND (taken.valid_from IS NULL OR taken.valid_from<=?3)
        AND ((m.entity=taken.entity AND (m.one_value=1 OR m.object IS taken.object))
          OR EXISTS(SELECT 1 FROM copies c WHERE c.entity=m.entity AND c.audience=(SELECT id FROM reader_sets WHERE key=m.readers)
          AND c.object IS CASE WHEN m.one_value=0 THEN m.object END))
      ) RETURNING row`,
    id,
    commonGroup ?? null,
    stamp,
    change,
    lineageOfWriter(writer),
    JSON.stringify(copies)
  );
  const rows: number[] = [];
  for (const { row } of retired) {
    rows.push(row);
    if (rows.length === 1000) {
      removeMemoryVectors(sql, JSON.stringify(rows));
      rows.length = 0;
    }
  }
  if (rows.length) {
    removeMemoryVectors(sql, JSON.stringify(rows));
  }
  if (retired.rowsWritten > 0) {
    invalidateAccess(sql);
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
