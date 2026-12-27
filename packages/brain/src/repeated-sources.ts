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
appearances AS (
  SELECT *, min(added_at) OVER (PARTITION BY file) AS first_seen FROM eligible
),
coded AS (
  SELECT e.file, e.added_at, e.first_seen, c.row AS chunk, v.model,
    row_number() OVER (PARTITION BY e.file ORDER BY e.added_at DESC, e.source DESC, v.model DESC) AS copy
  FROM appearances AS e
  JOIN chunks AS c ON c.version_row = e.row AND c.position = 0
  -- The plus keeps SQLite to the chunk's own code: by the set alone it
  -- would walk every code the person has, once for each request.
  JOIN vector_codes AS v ON v.chunk = c.row AND +v.reader_set = e.reader_set
  JOIN vector_models AS m ON m.id = v.model
  WHERE NOT EXISTS (SELECT 1 FROM chunks WHERE version_row = e.row AND position = 1)
    AND length(c.text) >= 20
    AND (?7 IS NULL OR c.text <> ?7)
    AND m.name = coalesce((SELECT model FROM embedding_state), m.name)
),
recent AS (
  SELECT file, chunk, model, first_seen FROM coded WHERE copy = 1
  ORDER BY added_at DESC, file LIMIT ${candidateLimit}
)
SELECT r.file, r.model, substr(c.text, 1, ?6) AS opening, v.fine, v.inverse_length AS inverseLength
FROM recent AS r JOIN chunks AS c ON c.row = r.chunk
JOIN vector_codes AS v ON v.chunk = r.chunk AND v.model = r.model
ORDER BY r.first_seen, r.file`;

const substantive = (opening: string) =>
  opening.replaceAll(/[^\p{L}\p{N}]/gu, "").length >= 20;

interface Candidate {
  file: string;
  model: number;
  opening: string;
  fine: Int8Array;
  inverseLength: number;
}

type Cluster = [Candidate, ...Candidate[]];

// Compare the weakest link in each cluster. Every pair must clear the
// floor, and ties keep the earliest representative for the dismissal key.
const bestCluster = (candidate: Candidate, clusters: Cluster[]) => {
  let best: Cluster | undefined;
  let bestScore = -1;
  for (const cluster of clusters) {
    if (cluster[0].model !== candidate.model) {
      continue;
    }
    let score = 1;
    for (const member of cluster) {
      score = Math.min(score, cosineOf(candidate, member));
      if (score < similarityFloor) {
        break;
      }
    }
    if (score >= similarityFloor && score > bestScore) {
      best = cluster;
      bestScore = score;
    }
  }
  return best;
};

const clustersOf = (sql: SqlStorage, bindings: SqlStorageValue[]) => {
  const aliases = new Map<string, string>();
  const openings = new Map<string, string>();
  const clusters: Cluster[] = [];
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
    const match = bestCluster(candidate, clusters);
    if (match === undefined) {
      clusters.push([candidate]);
    } else {
      const [representative] = match;
      match.push(candidate);
      aliases.set(row.file, representative.file);
      openings.set(representative.file, representative.opening);
    }
  }
  return { aliases: JSON.stringify(Object.fromEntries(aliases)), openings };
};

// Collapse exact copies and paraphrases before counting distinct chats.
// Sort the groups together so a reader can stop at the first usable file.
const distinctChatsSql = `
${eligibleSql},
aliases AS MATERIALIZED (SELECT key, value FROM json_each(?8)),
requests AS (
  SELECT coalesce(a.value, e.file) AS file, e.file AS original, e.source, e.row, e.added_at, e.group_subject
  FROM eligible AS e LEFT JOIN aliases AS a ON a.key = e.file
),
copies AS (
  SELECT *, row_number() OVER (
    PARTITION BY file, group_subject ORDER BY added_at DESC, source DESC
  ) AS copy FROM requests
)`;

const repeatedSql = `
${distinctChatsSql},
ranked AS (
  SELECT *, count(*) OVER (PARTITION BY file) AS groups,
    max(added_at) OVER (PARTITION BY file) AS latest
  FROM copies WHERE copy = 1
)
SELECT file, source, groups, coalesce((
  SELECT substr(text, 1, ?6) FROM chunks
  WHERE version_row = ranked.row AND position = 0 AND (?7 IS NULL OR text <> ?7)
), '') AS opening
FROM ranked WHERE groups > 1
ORDER BY groups DESC, latest DESC, file, added_at DESC, source DESC`;

/** A bounded sample for private drafts. Keep the three newest distinct
 * chats per request. A very frequent question cannot fill the whole page
 * or prevent a newer procedure from qualifying. No additional RPC. */
export const procedureSamples = (
  sql: SqlStorage,
  owner: string,
  placeholder: string
) => {
  const bindings = [
    `chat:${owner}/`,
    owner,
    "[]",
    null,
    Date.now() - windowMs,
    openingMaxLength,
    placeholder,
  ];
  const { aliases } = clustersOf(sql, bindings);
  return sql
    .exec<{
      file: string;
      original: string;
      source: string;
      opening: string;
      version: number;
    }>(
      `${distinctChatsSql},
    recent AS (
      SELECT *, row_number() OVER (PARTITION BY file ORDER BY added_at DESC, source DESC) AS position,
        count(*) OVER (PARTITION BY file) AS groups,
        max(added_at) OVER (PARTITION BY file) AS latest
      FROM copies WHERE copy=1
    )
    SELECT r.file, r.original, r.source, v.version, substr(c.text,1,?6) AS opening
    FROM recent r JOIN chunks c ON c.version_row=r.row AND c.position=0
    JOIN source_versions v ON v.row=r.row
    WHERE r.groups>=3 AND r.position<=3 AND c.text<>?7
    ORDER BY r.latest DESC,r.file,r.position LIMIT ${listPageMax - (listPageMax % 3)}`,
      ...bindings,
      aliases
    )
    .toArray()
    .filter(({ opening }) => substantive(opening));
};

/**
 * The caller takes bounded pages and releases the cursor on the first
 * match. Nothing more once the store is `erased` whole: its cursor is gone
 * with its database.
 */
export class RepeatedSources extends RpcTarget {
  readonly #rows?: SqlStorageCursor<
    RepeatedSource & Record<string, SqlStorageValue>
  >;
  readonly #openings?: Map<string, string>;
  readonly #erased: () => boolean;

  constructor(
    erased: () => boolean,
    sql?: SqlStorage,
    request?: RepeatedSourcesRequest,
    withheld?: ReadonlySet<string>
  ) {
    super();
    this.#erased = erased;
    if (sql && request) {
      const bindings = [
        request.prefix,
        request.reader.person,
        JSON.stringify(request.reader.groups),
        withheld === undefined ? null : JSON.stringify([...withheld]),
        Date.now() - windowMs,
        openingMaxLength,
        request.placeholder ?? null,
      ];
      const { aliases, openings } = clustersOf(sql, bindings);
      this.#openings = openings;
      this.#rows = sql.exec(repeatedSql, ...bindings, aliases);
    }
  }

  next(): RepeatedSource[] {
    if (this.#erased()) {
      return [];
    }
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
    if (!this.#erased()) {
      this.#rows?.close();
    }
  }
}
