/**
 * Whether the reader may read version `version` of the source `source`
 * (expressions): among its readers and its source's current version's,
 * and no erasure hides it. A version no longer stored is read by no one.
 */
export const versionVisibleSql = (
  source: string,
  version: string
): string => `EXISTS (
    SELECT 1 FROM source_versions AS based
    JOIN current_versions ON current_versions.source = based.source
    JOIN source_versions AS current ON current.row = current_versions.version_row
    WHERE based.source = ${source} AND based.version = ${version}
      AND based.row NOT IN (SELECT version_row FROM erasing_versions)
      AND based.reader_set IN (SELECT reader_set FROM readable)
      AND current.reader_set IN (SELECT reader_set FROM readable)
  )`;

/**
 * The keys of the sets of readers the reader is in (`reader_sets.key`):
 * what memories and extraction marks name their readers by. A key whose
 * set is no longer stored matches no one.
 */
export const readableKeysSql = `SELECT key FROM reader_sets
    WHERE id IN (SELECT reader_set FROM readable)`;

/**
 * Whether the row `erasure` of `erasures` is an erasure of the writer
 * whose lineage's SHA-256 is `subject` made after the moment `at` (SQL
 * expressions): one seek of `erasures_writer_idx`, however often the
 * writer was erased. The one rule of what a writer's erasure covers.
 */
export const writerErasedAfterSql = (
  erasure: string,
  subject: string,
  at: string
): string =>
  `(${erasure}.kind = 'writer' AND ${erasure}.subject = ${subject}
    AND ${erasure}.erased_at > ${at})`;

/** Whether the row `erasure` of `erasures` covers the memory `memory` (`writerErasedAfterSql`). */
export const erasedBySql = (memory: string, erasure: string): string =>
  writerErasedAfterSql(
    erasure,
    `${memory}.writer_subject`,
    `${memory}.learned_at`
  );

/**
 * Whether no erasure of the memory `alias`'s writer came after it was
 * learned (erasure.ts `eraseWriter`), and no person's erasure hides it
 * (erasure.ts `erasePersonShared`, people.ts): a writer's erasure hides,
 * from the statement that records it on, every memory of that writer
 * learned before it, and a person's every memory it covers, until the
 * tick deletes them, also those an older copy of the store comes back
 * with (a restore of an export writes none: restore.ts
 * `passesOverMemory`); what the writer adds afterwards is learned after it.
 * Asked of every memory a statement may read, count, link or export.
 */
export const unerasedSql = (alias: string): string => `(
  (${alias}.writer_subject IS NULL OR NOT EXISTS (
    SELECT 1 FROM erasures AS gone WHERE ${erasedBySql(alias, "gone")}
  ))
  AND NOT EXISTS (
    SELECT 1 FROM person_erasure_memories AS hidden
    WHERE hidden.memory = ${alias}.row
  )
)`;

/**
 * The conditions under which the memory `alias` is visible to the reader:
 * in its set of readers, and, resting on a version, in that version's and
 * its source's current version's, that version not hidden by an erasure;
 * and no erasure of its writer since it was learned (`unerasedSql`).
 */
export const visibleSql = (alias: string): string => `(
  ${alias}.readers IN (${readableKeysSql})
  AND (${alias}.source IS NULL
    OR ${versionVisibleSql(`${alias}.source`, `${alias}.version`)})
  AND ${unerasedSql(alias)}
)`;
