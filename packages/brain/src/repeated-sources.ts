import { RpcTarget } from "cloudflare:workers";

import { listPageMax, openingMaxLength } from "./contract.ts";
import type { RepeatedSource, RepeatedSourcesRequest } from "./contract.ts";
import { readableSql, withheldSourcesSql } from "./reader-sets.ts";
import { cosineOf } from "./vectors.ts";

const windowMs = 60 * 24 * 60 * 60 * 1000;
const similarityFloor = 0.82;
// At most 512 KiB of fine codes and 8,128 comparisons even if all differ.
// Exact repeats keep the whole window, including files still awaiting codes.
const candidateLimit = 128;

// Filter before taking any candidate places. Both reads run synchronously
// against the same set, including the host's live withdrawals.
const eligibleSql = `
WITH ${readableSql},
eligible AS (
  SELECT v.file, v.source, v.row, v.reader_set, v.added_at, s.group_subject
  FROM current_versions AS c
  JOIN source_versions AS v ON v.row = c.version_row
  JOIN source_subjects AS s ON s.source = c.source
  WHERE substr(c.source, 1, length(?1)) = ?1
    AND s.group_subject IS NOT NULL
    AND v.reader_set IN (SELECT reader_set FROM readable)
    AND v.row NOT IN (SELECT version_row FROM erasing_versions)
    AND (?4 IS NULL OR c.source NOT IN (${withheldSourcesSql(4)}))
    AND v.added_at >= ?5
)`;

// Take one code per distinct question, never comparing across model builds.
// A shared introductory passage alone cannot establish that two long
// requests ask the same thing. Those still match by whole file.
const candidatesSql = `
${eligibleSql},
coded AS (
  SELECT e.file, e.added_at, c.row AS chunk, v.model,
    row_number() OVER (PARTITION BY e.file ORDER BY e.added_at DESC, e.source DESC, v.model DESC) AS copy
  FROM eligible AS e
  JOIN chunks AS c ON c.version_row = e.row AND c.position = 0
  JOIN vector_codes AS v ON v.chunk = c.row AND v.reader_set = e.reader_set
  JOIN vector_models AS m ON m.id = v.model
  WHERE NOT EXISTS (SELECT 1 FROM chunks WHERE version_row = e.row AND position = 1)
    AND length(c.text) >= 20
    AND (?7 IS NULL OR c.text <> ?7)
    AND m.name = coalesce((SELECT model FROM embedding_state), m.name)
),
recent AS (
  SELECT file, chunk, model FROM coded WHERE copy = 1
  ORDER BY added_at DESC, file LIMIT ${candidateLimit}
)
SELECT r.file, r.model, substr(c.text, 1, ?6) AS opening, v.fine, v.inverse_length AS inverseLength
FROM recent AS r JOIN chunks AS c ON c.row = r.chunk
JOIN vector_codes AS v ON v.chunk = r.chunk AND v.model = r.model
ORDER BY r.file`;

const substantive = (opening: string) =>
  opening.replaceAll(/[^\p{L}\p{N}]/gu, "").length >= 20;

interface Candidate {
  file: string;
  model: number;
  opening: string;
  fine: Int8Array;
  inverseLength: number;
}

// File order keeps the representative stable across retries. Each match
// must be close to that representative, so a chain cannot drift off topic.
const clustersOf = (sql: SqlStorage, bindings: SqlStorageValue[]) => {
  const aliases = new Map<string, string>();
  const openings = new Map<string, string>();
  const representatives: Candidate[] = [];
  for (const row of sql.exec<{
    file: string;
    model: number;
    opening: string;
    fine: ArrayBuffer;
    inverseLength: number;
  }>(candidatesSql, ...bindings)) {
    if (!substantive(row.opening)) {
      continue;
    }
    const candidate = { ...row, fine: new Int8Array(row.fine) };
    const match = representatives.find(
      (other) =>
        other.model === row.model &&
        cosineOf(candidate, other) >= similarityFloor
    );
    if (match === undefined) {
      representatives.push(candidate);
    } else {
      aliases.set(row.file, match.file);
      openings.set(match.file, match.opening);
    }
  }
  return { aliases: JSON.stringify(Object.fromEntries(aliases)), openings };
};

// Collapse exact copies and paraphrases before counting distinct chats.
// Sort the groups together so a reader can stop at the first usable file.
const repeatedSql = `
${eligibleSql},
aliases AS MATERIALIZED (SELECT key, value FROM json_each(?7)),
requests AS (
  SELECT coalesce(a.value, e.file) AS file, e.source, e.row, e.added_at, e.group_subject
  FROM eligible AS e LEFT JOIN aliases AS a ON a.key = e.file
),
copies AS (
  SELECT *, row_number() OVER (
    PARTITION BY file, group_subject ORDER BY added_at DESC, source DESC
  ) AS copy FROM requests
),
ranked AS (
  SELECT *, count(*) OVER (PARTITION BY file) AS groups,
    max(added_at) OVER (PARTITION BY file) AS latest
  FROM copies WHERE copy = 1
)
SELECT file, source, groups, coalesce((
  SELECT substr(text, 1, ?6) FROM chunks
  WHERE version_row = ranked.row AND position = 0
), '') AS opening
FROM ranked WHERE groups > 1
ORDER BY groups DESC, latest DESC, file, added_at DESC, source DESC`;

/** The caller takes bounded pages and releases the cursor on the first match. */
export class RepeatedSources extends RpcTarget {
  readonly #rows?: SqlStorageCursor<
    RepeatedSource & Record<string, SqlStorageValue>
  >;
  readonly #openings?: Map<string, string>;

  constructor(
    sql?: SqlStorage,
    request?: RepeatedSourcesRequest,
    withheld?: ReadonlySet<string>
  ) {
    super();
    if (sql && request) {
      const bindings = [
        request.prefix,
        request.reader.person,
        JSON.stringify(request.reader.groups),
        withheld === undefined ? null : JSON.stringify([...withheld]),
        Date.now() - windowMs,
        openingMaxLength,
      ];
      const { aliases, openings } = clustersOf(sql, [
        ...bindings,
        request.placeholder ?? null,
      ]);
      this.#openings = openings;
      this.#rows = sql.exec(repeatedSql, ...bindings, aliases);
    }
  }

  next(): RepeatedSource[] {
    const page: RepeatedSource[] = [];
    while (page.length < listPageMax) {
      const row = this.#rows?.next().value;
      if (row === undefined) {
        break;
      }
      if (substantive(row.opening)) {
        page.push({
          ...row,
          opening: this.#openings?.get(row.file) ?? row.opening,
        });
      }
    }
    return page;
  }

  [Symbol.dispose](): void {
    this.#rows?.close();
  }
}
