import { syncAboutSchema } from "@grasp-os/shared/sync";

import { listPageMax, openingMaxLength } from "./contract.ts";
import type {
  AboutList,
  AboutListRequest,
  SourceList,
  SourceListRequest,
  VersionList,
  VersionListRequest,
} from "./contract.ts";
import { syncFactKinds } from "./db/schema.ts";
import { readAtOf } from "./read-at.ts";
import { readableSql, withheldSourcesSql } from "./reader-sets.ts";

// Listings: which sources a reader may read, and which versions of one.
// Each is one statement, the reader's sets of readers inside it, so
// nothing they may not read takes a place in a page, its order, a count,
// or whether more follow. Nothing hidden by an erasure is listed. A page's
// place is kept by what the reader read on the page before (a time and a
// key, or a version's number), never by a row of the store, whose number
// would count what others added.
//
// A listed source says whether it is the reader's alone (`personal`), so
// nobody else sees it, admins included: it is when their own store lists
// it, never when the shared one does, which keeps nothing one person alone
// may read (store.ts `#mayKeep`). Which store answered says it, never a
// comparison of readers. A host lists both stores with the same page place
// (a time and a key, the same order in each) and merges them.

/**
 * `?1` the prefixes (JSON), `?2` the reader's person, `?3` their groups
 * (JSON), `?4` and `?5` the time (ms) and key a page starts after, or
 * null, `?6` the most rows, `?7` the most characters of an opening,
 * `?8` and `?9` the required sync facts' kinds or null, `?10` the sources
 * withheld by the host (JSON or null): the
 * current versions the reader may read whose source starts with a prefix,
 * newest first, then by key. A source's versions are counted among those
 * the reader may read.
 */
const sourcesSql = (repeated: boolean) => `
WITH ${readableSql},
eligible AS (
  SELECT current_versions.source AS source, source_versions.row AS row,
    source_versions.version AS version, source_versions.added_at AS added_at,
    source_versions.file AS file
  FROM current_versions
  JOIN source_versions ON source_versions.row = current_versions.version_row
  WHERE source_versions.reader_set IN (SELECT reader_set FROM readable)
    AND source_versions.row NOT IN (SELECT version_row FROM erasing_versions)
    AND (?8 IS NULL OR current_versions.about_kind IN (?8, ?9))
    AND (?10 IS NULL OR current_versions.source NOT IN (${withheldSourcesSql(10)}))
    AND EXISTS (
      SELECT 1 FROM json_each(?1) AS prefix
      WHERE substr(current_versions.source, 1, length(prefix.value)) = prefix.value
    )
),
listed AS (
  SELECT * FROM eligible
  WHERE (?4 IS NULL OR added_at < ?4 OR (added_at = ?4 AND source < ?5))
    ${repeated ? "AND file IN (SELECT file FROM eligible GROUP BY file HAVING count(*) > 1)" : ""}
  ORDER BY added_at DESC, source DESC
  LIMIT ?6
)
SELECT listed.source AS source, listed.version AS version, listed.file AS file,
  listed.added_at AS added_at, ${readAtOf("listed.row")} AS read_at,
  coalesce((
    SELECT substr(chunks.text, 1, ?7) FROM chunks
    WHERE chunks.version_row = listed.row AND chunks.position = 0
  ), '') AS opening,
  (
    SELECT count(*) FROM source_versions AS each
    WHERE each.source = listed.source
      AND each.reader_set IN (SELECT reader_set FROM readable)
      AND each.row NOT IN (SELECT version_row FROM erasing_versions)
  ) AS versions
FROM listed
ORDER BY listed.added_at DESC, listed.source DESC`;

/**
 * A page of the sources `reader` may read among `prefixes`, newest first,
 * after `after` when given, each `personal` as the store listing them is
 * the reader's own or not (above).
 */
export const listSources = (
  sql: SqlStorage,
  {
    reader,
    prefixes,
    after,
    limit = listPageMax,
    withAbout,
    repeated,
  }: SourceListRequest,
  { personal, withheld }: { personal: boolean; withheld?: ReadonlySet<string> }
): SourceList => {
  // Count matches before the cursor, after all access checks. A file is
  // the hash of the whole text, even when two openings are identical.
  if (repeated && !personal) {
    return { sources: [], more: false };
  }
  const rows = sql
    .exec<{
      file: string;
      source: string;
      version: number;
      added_at: number;
      read_at: number | null;
      opening: string;
      versions: number;
    }>(
      sourcesSql(repeated === true),
      JSON.stringify(prefixes),
      reader.person,
      JSON.stringify(reader.groups),
      after?.addedAt.getTime() ?? null,
      after?.source ?? null,
      // One more than the page, to tell whether more follow.
      limit + 1,
      openingMaxLength,
      withAbout ? syncFactKinds.mail : null,
      withAbout ? syncFactKinds.event : null,
      withheld === undefined ? null : JSON.stringify([...withheld])
    )
    .toArray();
  return {
    sources: rows.slice(0, limit).map((row) => ({
      ...(repeated ? { textHash: row.file } : {}),
      source: row.source,
      version: row.version,
      addedAt: new Date(row.added_at),
      opening: row.opening,
      personal,
      versions: row.versions,
      ...(row.read_at === null ? {} : { readAt: new Date(row.read_at) }),
    })),
    more: rows.length > limit,
  };
};

/**
 * `?1` the kind, `?2` the reader's person, `?3` their groups (JSON), `?4`
 * the prefixes (JSON), `?5` and `?6` the times (ms) the facts' time is at
 * or after and before, `?7` and `?8` the time and key a page starts after,
 * or null, `?9` the most rows: the current versions the reader may read
 * whose facts are of the kind and in the window, latest first (or
 * earliest), then by key. The window is read on the facts' index (`current_versions_about_idx`).
 */
const aboutSqlOf = (earliest: boolean): string => `
WITH ${readableSql}
SELECT current_versions.source AS source, source_versions.version AS version,
  current_versions.about AS about
FROM current_versions
JOIN source_versions ON source_versions.row = current_versions.version_row
WHERE current_versions.about_kind = ?1
  AND current_versions.about_at >= ?5 AND current_versions.about_at < ?6
  AND (?7 IS NULL
    OR current_versions.about_at ${earliest ? ">" : "<"} ?7
    OR (current_versions.about_at = ?7
      AND current_versions.source ${earliest ? ">" : "<"} ?8))
  AND source_versions.reader_set IN (SELECT reader_set FROM readable)
  AND source_versions.row NOT IN (SELECT version_row FROM erasing_versions)
  AND EXISTS (
    SELECT 1 FROM json_each(?4) AS prefix
    WHERE substr(current_versions.source, 1, length(prefix.value)) = prefix.value
  )
ORDER BY current_versions.about_at ${earliest ? "ASC" : "DESC"},
  current_versions.source ${earliest ? "ASC" : "DESC"}
LIMIT ?9`;

/** Latest first, and earliest first. */
const aboutSql = { latest: aboutSqlOf(false), earliest: aboutSqlOf(true) };

/**
 * A page of the sources `reader` may read among `prefixes` whose facts
 * are of `kind` and in the window, latest first unless `order` says
 * earliest, after `after` when given. Facts are kept checked against
 * the one shape there is (`syncAboutSchema`, `NewSource.about`): one that
 * doesn't parse is a fault, and fails the listing.
 */
export const listAbout = (
  sql: SqlStorage,
  {
    reader,
    kind,
    prefixes,
    from,
    until,
    after,
    order = "latest",
    limit = listPageMax,
  }: AboutListRequest
): AboutList => {
  const rows = sql
    .exec<{ source: string; version: number; about: string }>(
      aboutSql[order],
      syncFactKinds[kind],
      reader.person,
      JSON.stringify(reader.groups),
      JSON.stringify(prefixes),
      from.getTime(),
      until.getTime(),
      after?.at.getTime() ?? null,
      after?.source ?? null,
      // One more than the page, to tell whether more follow.
      limit + 1
    )
    .toArray();
  return {
    sources: rows.slice(0, limit).map((row) => ({
      source: row.source,
      version: row.version,
      about: syncAboutSchema.parse(JSON.parse(row.about)),
    })),
    more: rows.length > limit,
  };
};

/**
 * `?1` the source, `?2` the reader's person, `?3` their groups (JSON), `?4`
 * the version a page starts below, or null, `?5` the most rows: the
 * source's versions the reader may read, newest first, while they may read
 * its current version (sources.ts `versionSql`, the same rule).
 */
const versionsSql = `
WITH ${readableSql}
SELECT version, added_at FROM source_versions
WHERE source = ?1
  AND row NOT IN (SELECT version_row FROM erasing_versions)
  AND reader_set IN (SELECT reader_set FROM readable)
  AND (?4 IS NULL OR version < ?4)
  AND EXISTS (
    SELECT 1 FROM current_versions
    JOIN source_versions AS current ON current.row = current_versions.version_row
    WHERE current_versions.source = ?1
      AND current.reader_set IN (SELECT reader_set FROM readable)
  )
ORDER BY version DESC
LIMIT ?5`;

/** A page of the versions of `source` that `reader` may read, newest first. */
export const listVersions = (
  sql: SqlStorage,
  { source, reader, before, limit = listPageMax }: VersionListRequest
): VersionList => {
  const rows = sql
    .exec<{ version: number; added_at: number }>(
      versionsSql,
      source,
      reader.person,
      JSON.stringify(reader.groups),
      before ?? null,
      limit + 1
    )
    .toArray();
  return {
    versions: rows.slice(0, limit).map((row) => ({
      version: row.version,
      addedAt: new Date(row.added_at),
    })),
    more: rows.length > limit,
  };
};
