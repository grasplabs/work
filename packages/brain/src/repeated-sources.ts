import { RpcTarget } from "cloudflare:workers";

import { listPageMax, openingMaxLength } from "./contract.ts";
import type { RepeatedSource, RepeatedSourcesRequest } from "./contract.ts";
import { readableSql, withheldSourcesSql } from "./reader-sets.ts";

// One row per file and source group, even after thousands of retries.
// SQLite takes the source and row from the version with max(added_at).
// Sort the groups together so a reader can stop at the first usable file.
const repeatedSql = `
WITH ${readableSql},
copies AS (
  SELECT v.file, v.source, v.row, max(v.added_at) AS added
  FROM current_versions AS c
  JOIN source_versions AS v ON v.row = c.version_row
  JOIN source_subjects AS s ON s.source = c.source
  WHERE substr(c.source, 1, length(?1)) = ?1
    AND s.group_subject IS NOT NULL
    AND v.reader_set IN (SELECT reader_set FROM readable)
    AND v.row NOT IN (SELECT version_row FROM erasing_versions)
    AND (?4 IS NULL OR c.source NOT IN (${withheldSourcesSql(4)}))
  GROUP BY v.file, s.group_subject
),
ranked AS (
  SELECT *, count(*) OVER (PARTITION BY file) AS groups,
    max(added) OVER (PARTITION BY file) AS latest
  FROM copies
)
SELECT file, source, groups, coalesce((
  SELECT substr(text, 1, ?5) FROM chunks
  WHERE version_row = ranked.row AND position = 0
), '') AS opening
FROM ranked WHERE groups > 1
ORDER BY groups DESC, latest DESC, file, added DESC, source DESC`;

/** The caller takes bounded pages from one query and releases it on the first match. */
export class RepeatedSources extends RpcTarget {
  readonly #rows?: SqlStorageCursor<
    RepeatedSource & Record<string, SqlStorageValue>
  >;

  constructor(
    sql?: SqlStorage,
    request?: RepeatedSourcesRequest,
    withheld?: ReadonlySet<string>
  ) {
    super();
    if (sql && request) {
      this.#rows = sql.exec(
        repeatedSql,
        request.prefix,
        request.reader.person,
        JSON.stringify(request.reader.groups),
        withheld === undefined ? null : JSON.stringify([...withheld]),
        openingMaxLength
      );
    }
  }

  next(): RepeatedSource[] {
    const page: RepeatedSource[] = [];
    while (page.length < listPageMax) {
      const row = this.#rows?.next().value;
      if (row === undefined) {
        break;
      }
      // Ignore short acknowledgements, including punctuation and padding.
      if (row.opening.replaceAll(/[^\p{L}\p{N}]/gu, "").length >= 20) {
        page.push(row);
      }
    }
    return page;
  }

  [Symbol.dispose](): void {
    this.#rows?.close();
  }
}
