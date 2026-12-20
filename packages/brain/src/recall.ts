import { blocksSql } from "./chunk-blocks.ts";
import {
  exactCandidatesMax,
  recallLimit,
  vectorModelNameOf,
} from "./contract.ts";
import type {
  Finding,
  FindRequest,
  FoundPassage,
  OrderedPassage,
  Reader,
  RecallRequest,
} from "./contract.ts";
import { monthDayOf } from "./dates.ts";
import { exactsOf, foundIn, referenceWords } from "./exact.ts";
import type { Exact } from "./exact.ts";
import { forIdentityRead } from "./identity.ts";
import { readMoment } from "./memories.ts";
import { charactersPerStop, maxLengthPenalty } from "./order.ts";
import { readAtOf } from "./read-at.ts";
import { companyOf, readableSql, withheldSourcesSql } from "./reader-sets.ts";
import type { WayRunner } from "./recall-counts.ts";
import {
  findMemories,
  memoriesByMeaning,
  memoriesByTheirWords,
} from "./recall-memories.ts";
import type { Reached } from "./recall-memories.ts";
import { nearChunks } from "./vectors.ts";
import {
  allOf,
  placedOf,
  sequenceOf,
  termsOf,
  wordsOf,
  isTelling,
  holdsTerm,
  matchesAny,
} from "./words.ts";
import type { Terms, Word, WordMemo } from "./words.ts";

// Recall: several ways at once, fused by rank into a pack (pack.ts). Words,
// in one statement that finds, checks and ranks, and a second for the
// stop words alone when the first finds little; exact, in one statement
// that finds the chunks holding every word of an exact part, whose order
// is then checked in code (exact.ts), or mentioning one of a date's days
// (`chunk_days`, dates.ts). And a third when the host gives the
// question's vector: meaning, the vector way's scan (vectors.ts), with
// the access check inside it. The host embeds the question before it
// calls, so what a store finds is one synchronous read of one snapshot
// (`find`). In the same read, the memories the reader may read: by their
// own words (with the words way), and along the entities the question
// names (recall-memories.ts). Each way's lists are then merged, checked
// and fused across every store recalled from, one or several (across.ts
// `packAcross`).
//
// It searches the chunks of each source's current version (a version is
// current once `current_versions` points at it, set in the transaction
// that wrote it whole), or, as of a moment, of the version each source
// had then: the newest added by then. Either only where the reader is
// among that version's readers and the current version's (`searched`).
//
// Access is part of every statement: a chunk whose version's set of
// readers holds neither the reader nor one of their groups is never
// ranked, checked or returned, and every limit counts only what the reader
// may read.
//
// FTS5's own BM25 counts every indexed row, including those hidden from
// this reader. Instead, automatic recall counts distinct chunks per term
// only in `found`, after every access and version check. Coverage, then
// verbatim coverage, decide first. Rarity over all stores, phrasing and
// length break ties (order.ts, across.ts).
//
// Explicit searches keep the original order:
// 1. how many distinct telling terms its body holds, in any form;
// 2. how many it holds including the breadcrumb, counting each term once;
// 3. how many stop words its body holds as written;
// 4. how many telling terms its body holds as written;
// 5. newer first, then shorter, then by source and place.
//
// Only explicit searches fill spare places with passages found only
// by stop words in the body, ordered by 3 and 5.
// A breadcrumb can supply a topic, never evidence of shared phrasing.
//
// A stop word's posting list is read whole, as any word's, and joined
// with the chunks found: seeking it in each found chunk instead was
// measured at 190 ms against 11 ms for 3 MB of prose. So the order is the
// same whatever else is stored. This order, the exact way's and the
// fusion are the specification the permission harness's oracle and the
// evaluation follow.
//
// The question never reaches FTS5's query syntax: it is folded and cut
// into words, each asked for as a quoted string (words.ts `termsOf`,
// exact.ts).

/** Sources that may require upstream authorization before returning a ranking. */
interface CandidateSources {
  prefixes: readonly string[];
  add: (source: string) => void;
}

// A memory can change identity, supersede another fact or take a
// shortlist slot without surviving the cosine floor. Include every
// revocable basis. For passage-only producers these are empty index
// ranges, independent of how many sources they hold.
const collectMemorySources = (
  sql: SqlStorage,
  candidates: CandidateSources | undefined
) => {
  if (!candidates) {
    return;
  }
  for (const prefix of candidates.prefixes) {
    for (const { source } of sql.exec<{ source: string }>(
      "SELECT DISTINCT source FROM memories INDEXED BY memories_version_idx WHERE source GLOB ?",
      `${prefix}*`
    )) {
      candidates.add(source);
    }
  }
};

const withheldJson = (sources?: ReadonlySet<string>) =>
  sources === undefined || sources.size === 0
    ? undefined
    : JSON.stringify([...sources]);

interface Search {
  candidates: CandidateSources | undefined;
  automatic: boolean;
  asOf: number | undefined;
  withheld: string | undefined;
}

/**
 * The joins and conditions that keep a statement to the chunks the reader
 * may read in the versions searched, for a statement whose `chunks` are
 * joined and whose `?2` and `?3` are the reader (`readableSql`): the
 * current versions, or, as of the moment bound at `asOf` (its parameter's
 * number), the version of each source added last by then that no
 * erasure holds (`erasing_versions`, until the tick deletes it). Either
 * only if the reader is among its readers and the source's current
 * version's: a source whose current version is erased has no pointer, so
 * it answers nothing, as `readVersion` does.
 * Ends in a WHERE the caller adds to with AND.
 */
const searched = (asOf: number | undefined): string =>
  asOf === undefined
    ? `
  JOIN current_versions ON current_versions.version_row = chunks.version_row
  JOIN source_versions ON source_versions.row = chunks.version_row
  WHERE source_versions.reader_set IN (SELECT reader_set FROM readable)`
    : `
  JOIN source_versions ON source_versions.row = chunks.version_row
  JOIN current_versions ON current_versions.source = source_versions.source
  JOIN source_versions AS current
    ON current.row = current_versions.version_row
  WHERE source_versions.added_at <= ?${asOf}
    AND source_versions.row NOT IN (SELECT version_row FROM erasing_versions)
    AND NOT EXISTS (
      SELECT 1 FROM source_versions AS later
      WHERE later.source = source_versions.source
        AND later.version > source_versions.version
        AND later.added_at <= ?${asOf}
        AND later.row NOT IN (SELECT version_row FROM erasing_versions)
    )
    AND source_versions.reader_set IN (SELECT reader_set FROM readable)
    AND current.reader_set IN (SELECT reader_set FROM readable)`;

/**
 * Bind the moment and withheld source keys after the way's own bindings.
 * Exclude the whole source even for a past version, before grouping or
 * limiting any matches. Withheld sources never give rise to memories.
 */
const scopeOf = ({ asOf, withheld }: Search, first: number) => {
  const bindings: (number | string)[] = [];
  let scope = searched(asOf === undefined ? undefined : first);
  if (asOf !== undefined) {
    bindings.push(asOf);
  }
  if (withheld !== undefined) {
    scope += ` AND source_versions.source NOT IN (${withheldSourcesSql(first + bindings.length)})`;
    bindings.push(withheld);
  }
  return { scope, bindings };
};

/**
 * The key prefixes of the sources the host checks (bound at `at`), as a
 * statement's CTE: a handful of values, never a read of the sources.
 */
const checkedPrefixesSql = (at: number): string => `
checked_prefixes AS MATERIALIZED (
  SELECT value AS prefix FROM json_each(?${at})
),`;

/**
 * Whether a chunk found, of a version the reader may read (its
 * `source_versions` joined already), is of a source the host checks
 * (`checkedPrefixesSql`): byte 0xFF sorts after every byte of UTF-8, so
 * the range holds every key that starts with a prefix, and nothing else.
 */
const checkedSql = `EXISTS (SELECT 1 FROM checked_prefixes
    WHERE source_versions.source >= prefix
      AND source_versions.source < prefix || CAST(x'ff' AS TEXT))`;

/**
 * The chunks `index` finds for each of the question's telling terms (its
 * `query`, a path into the term), that the reader may read in a version
 * searched: one row per chunk, term and lookup. Any other match is dropped
 * as the index finds it, never grouped, counted or sorted. (The index's
 * own lookup of a word still reads its whole posting list, as any word
 * index does.)
 */
const foundBy = (
  index: "chunk_words" | "chunk_stems",
  column: "text" | "stems" | "context",
  query: "$.exact" | "$.forms",
  scope: string,
  checked: string | undefined
): string => `
  SELECT chunks.row AS row, asked.key AS term, source_versions.source AS source,
    ${column === "context" ? 0 : 1} AS body,
    ${query === "$.exact" ? 1 : 0} AS exact${
      checked === undefined ? "" : `, ${checked} AS checked`
    }
  FROM json_each(?1) AS asked
  CROSS JOIN blocks
  CROSS JOIN ${index}
  JOIN chunks ON chunks.row = ${index}.rowid${scope}
    AND ${index}.${column} MATCH asked.value ->> '${query}'
    AND ${index}.rowid BETWEEN blocks.first AND blocks.last`;

// Count at most one vote of each case per passage. Discard address-like
// tokens whole so neither the host, mailbox nor URL path votes as prose.
const commonIn = (rows: Iterable<{ text: string }>, word: string) => {
  let lowercaseChunks = 0;
  let capitalizedChunks = 0;
  for (const { text } of rows) {
    const prose = text.replaceAll(/\S+/gu, (token) =>
      /@|:\/\/|[\p{L}\p{N}]\.[\p{L}\p{N}]/u.test(token) ? "" : token
    );
    let lowercase = false;
    let capitalized = false;
    for (const part of placedOf(prose)) {
      if (part.word === word) {
        const written = prose.slice(part.start, part.end);
        const hasCapital = /\p{Lu}/u.test(written);
        lowercase ||= !hasCapital && /\p{Ll}/u.test(written);
        capitalized ||= hasCapital;
      }
    }
    lowercaseChunks += Number(lowercase);
    capitalizedChunks += Number(capitalized);
  }
  return lowercaseChunks >= 2 && lowercaseChunks >= capitalizedChunks;
};

// Only probe readable names. Use the same blocks, versions and source
// exclusions as word search, but only the body can supply prose evidence.
const proseUsage = (
  sql: SqlStorage,
  reader: Reader,
  search: Search,
  checked: readonly string[] | undefined
) => {
  const { scope, bindings } = scopeOf(search, 4);
  // A source still awaiting host approval cannot decide which names
  // match. That decision cannot be undone by withholding its passage.
  const checks =
    checked === undefined ? "" : checkedPrefixesSql(4 + bindings.length);
  if (checked !== undefined) {
    bindings.push(JSON.stringify(checked));
  }
  // Probe once per distinct single-word name matched in this store.
  const known = new Map<string, boolean>();
  return (word: string) => {
    // Names retain punctuation. Only a single index token can be a
    // standalone word, even past the passage search's term limit.
    const tokens = sequenceOf(word);
    if (tokens.length !== 1 || tokens[0] !== word) {
      return false;
    }
    const cached = known.get(word);
    if (cached !== undefined) {
      return cached;
    }
    // Sample 24 passages to weigh repeated usage while bounding text scanned per name.
    const rows = sql.exec<{ text: string; source: string }>(
      `WITH ${readableSql}, ${checks} ${blocksSql}
      SELECT chunks.text, source_versions.source FROM blocks CROSS JOIN chunk_words
      CROSS JOIN chunks ON chunks.row=chunk_words.rowid${scope}
      ${checked === undefined ? "" : `AND NOT ${checkedSql}`}
      AND chunk_words.text MATCH ?1
      AND chunk_words.rowid BETWEEN blocks.first AND blocks.last LIMIT 24`,
      allOf(tokens),
      reader.person,
      JSON.stringify(reader.groups),
      ...bindings
    );
    const sample = rows.toArray();
    for (const { source } of sample) {
      search.candidates?.add(source);
    }
    const common = commonIn(sample, word);
    known.set(word, common);
    return common;
  };
};

/** Also used when merging these lists across stores (across.ts `byPassage`). */
const passageOrder = `source_versions.added_at DESC, length(chunks.text),
  source_versions.source, chunks.position`;

/** What a statement returns of a chunk it found. */
const chunkColumns = `chunks.row AS row, source_versions.source AS source,
  source_versions.version AS version, chunks.position AS position,
  chunks.text AS text, length(chunks.text) AS length,
  source_versions.added_at AS added_at,
  ${readAtOf("chunks.version_row")} AS read_at`;

// Use the projected chunk columns for both the cut and the page order.
const wordOrder = `body_words DESC, words DESC, stops DESC, exact DESC,
  added_at DESC, length, source, position`;

/** One witness for each term found only in sources the host checks. */
const checkedTermsSql = `(SELECT json_group_array(json_object('term', held.term,
      'source', source_versions.source))
    FROM held
    JOIN chunks ON chunks.row = held.row
    JOIN source_versions ON source_versions.row = chunks.version_row
    WHERE NOT held.open)`;

/**
 * Count readable chunks before cutting. Keep alternatives for cross-store
 * ranking, preferring rarer combinations within a coverage tie. A term
 * found only in checked sources has no frequency row. Treat it as a
 * single hit without counting sources the host may withhold. SQLite's log()
 * is base ten like termWeights. workerd does not allow the log10 alias.
 */
const automaticWordsSql = (
  checked: string | undefined,
  candidates: string
): string => `,
frequency AS MATERIALIZED (
  SELECT term, count(DISTINCT found.row) AS hits
  FROM found
  ${checked === undefined ? "" : "WHERE NOT checked"}
  GROUP BY term
),
weights AS MATERIALIZED (
  SELECT asked.key AS term, log(1.0 + CAST(scale AS REAL) / coalesce(hits, 1)) AS weight
  FROM json_each(?1) AS asked
  CROSS JOIN (SELECT max(1, coalesce(max(hits), 1)) AS scale FROM frequency)
  LEFT JOIN frequency ON term = asked.key
),
ranked AS (
  SELECT scored.*, stops * ${charactersPerStop} - length(chunks.text) AS phrasing,
    rank() OVER (ORDER BY body_words DESC, words DESC, scored.exact DESC) AS coverage,
    row_number() OVER (
      PARTITION BY body_words, matches, verbatim
      ORDER BY stops * ${charactersPerStop} - length(chunks.text) DESC,
        stops DESC, ${passageOrder}
    ) AS place
  FROM scored
  JOIN chunks ON chunks.row = scored.row
  JOIN source_versions ON source_versions.row = chunks.version_row
),
candidates AS (
  SELECT ranked.*,
    (SELECT sum(CASE WHEN value IN (SELECT value FROM json_each(verbatim))
      THEN 1.0 ELSE 0.5 END * weight)
      FROM json_each(matches) JOIN weights ON term = value)
      - ${maxLengthPenalty} * min(1.0, max(0.0, -phrasing * 1.0 / ${charactersPerStop})) AS score
  FROM ranked WHERE coverage <= ?4 AND place <= ?4
  ORDER BY coverage, score DESC, phrasing DESC, stops DESC, place, matches, verbatim
  LIMIT ?4 * 4
),
listed AS (
  SELECT candidates.*, row_number() OVER (ORDER BY coverage, score DESC, phrasing DESC, stops DESC, place, matches, verbatim) AS seq
  FROM candidates
)
SELECT ${chunkColumns}, CASE WHEN seq = 1 THEN ${candidates} END AS candidates, listed.body_words, listed.words, listed.stops, listed.exact,
  listed.matches, listed.verbatim,
  CASE WHEN seq = 1 THEN (SELECT json_group_array(term) FROM frequency) END AS terms,
  CASE WHEN seq = 1 THEN (
    SELECT json_group_array(coalesce(hits, 0) ORDER BY asked.key)
    FROM json_each(?1) AS asked LEFT JOIN frequency ON term = asked.key
  ) END AS counts,
  CASE WHEN seq = 1 THEN ${checked === undefined ? "'[]'" : checkedTermsSql} END AS checked_terms
FROM listed
JOIN chunks ON chunks.row = listed.row
JOIN source_versions ON source_versions.row = chunks.version_row
ORDER BY seq`;

// Even a hit outside the limit can change a frequency or be the only
// occurrence of a term. Collect from the same materialized postings.
const candidateSql = (from: "found" | "ranked", prefixes: number | undefined) =>
  prefixes === undefined
    ? "NULL"
    : `(
    SELECT json_group_array(DISTINCT source) FROM ${from}
    WHERE EXISTS (SELECT 1 FROM json_each(?${prefixes})
      WHERE source >= value AND source < value || CAST(x'ff' AS TEXT))
  )`;

/**
 * `?1` the question's telling terms (JSON, words.ts `Term`), `?2` the
 * reader's person, `?3` their groups (JSON), `?4` the limit, `?5` its stop
 * words (JSON). A term's forms find every chunk its exact form does, and
 * more. Count distinct terms across both columns and in the body alone,
 * where `exact` counts those held as written. Count stop words only for
 * chunks in `matched`, which the reader may read.
 * The first row carries the terms (by index) that any chunk found holds: those
 * no chunk the reader may read holds are what was not found. With the
 * prefixes of the sources the host checks (bound at `checks`:
 * `checkedSql`), only those of a chunk it doesn't (`terms`), and for each
 * other term the source of the newest chunk holding it, the
 * likeliest to stand still (`checked_terms`), from one grouping of what
 * was found by term (`held`).
 */
const recallSql = (
  scope: string,
  checks: number | undefined,
  automatic: boolean,
  prefixes: number | undefined
): string => {
  const candidates = candidateSql("found", prefixes);
  const checked = checks === undefined ? undefined : checkedSql;
  return `
WITH ${readableSql},
${blocksSql},${checks === undefined ? "" : checkedPrefixesSql(checks)}
found AS MATERIALIZED (${foundBy("chunk_words", "text", "$.exact", scope, checked)}
  UNION ALL${foundBy("chunk_words", "text", "$.forms", scope, checked)}
  UNION ALL${foundBy("chunk_stems", "stems", "$.forms", scope, checked)}
  UNION ALL${foundBy("chunk_words", "context", "$.forms", scope, checked)}
  UNION ALL${foundBy("chunk_stems", "context", "$.forms", scope, checked)}
),${
    checked === undefined
      ? ""
      : `
held AS MATERIALIZED (
  SELECT term, max(NOT checked) AS open,
    max(CASE WHEN checked THEN row END) AS row
  FROM found
  GROUP BY term
),`
  }
matched AS (
  SELECT row, count(DISTINCT term) AS words,
    count(DISTINCT term) FILTER (WHERE body) AS body_words, sum(exact) AS exact${
      automatic
        ? `, json_group_array(DISTINCT term ORDER BY term) AS matches,
      json_group_array(term ORDER BY term) FILTER (WHERE exact) AS verbatim`
        : ""
    }
  FROM found
  GROUP BY row
),
stopped AS (
  SELECT chunk_words.rowid AS row, count(*) AS stops
  FROM json_each(?5) AS stop
  CROSS JOIN blocks
  CROSS JOIN chunk_words
  WHERE chunk_words.text MATCH stop.value
    AND chunk_words.rowid BETWEEN blocks.first AND blocks.last
    AND +chunk_words.rowid IN (SELECT row FROM matched)
  GROUP BY chunk_words.rowid
),
scored AS (
  SELECT matched.*, coalesce(stopped.stops, 0) AS stops
  FROM matched
  LEFT JOIN stopped ON stopped.row = matched.row
)${
    automatic
      ? automaticWordsSql(checked, candidates)
      : `,
page AS (
  SELECT ${chunkColumns}, scored.body_words, scored.words, scored.stops, scored.exact
  FROM scored
  JOIN chunks ON chunks.row = scored.row
  JOIN source_versions ON source_versions.row = chunks.version_row
  ORDER BY ${wordOrder}
  LIMIT ?4
),
listed AS (
  SELECT page.*, row_number() OVER (ORDER BY ${wordOrder}) AS seq
  FROM page
)
SELECT listed.*, CASE WHEN seq = 1 THEN ${candidates} END AS candidates,
  CASE WHEN seq = 1 THEN ${
    checked === undefined
      ? "(SELECT json_group_array(DISTINCT term) FROM found)"
      : "(SELECT json_group_array(term) FROM held WHERE open)"
  } END AS terms,
  CASE WHEN seq = 1 THEN ${checked === undefined ? "'[]'" : checkedTermsSql} END AS checked_terms
FROM listed
ORDER BY seq`
  }`;
};

/**
 * The chunks only the question's stop words find, for a recall whose
 * telling words found fewer than the limit: `?1` its stop words (JSON),
 * `?2` the reader's person, `?3` their groups (JSON), `?4` how many more,
 * `?5` the chunks already found (JSON). Ranked after every chunk a telling
 * word found, by how many stop words they hold, then as above.
 */
const stopsOnlySql = (scope: string): string => `
WITH ${readableSql},
${blocksSql},
found AS (
  SELECT chunks.row AS row, asked.key AS term
  FROM json_each(?1) AS asked
  CROSS JOIN blocks
  CROSS JOIN chunk_words
  JOIN chunks ON chunks.row = chunk_words.rowid${scope}
    AND chunk_words.text MATCH asked.value
    AND chunk_words.rowid BETWEEN blocks.first AND blocks.last
    AND chunks.row NOT IN (SELECT value FROM json_each(?5))
),
matched AS (
  SELECT row, count(DISTINCT term) AS stops FROM found GROUP BY row
)
SELECT ${chunkColumns}, matched.stops AS stops
FROM matched
JOIN chunks ON chunks.row = matched.row
JOIN source_versions ON source_versions.row = chunks.version_row
ORDER BY matched.stops DESC, ${passageOrder}
LIMIT ?4`;

/**
 * `?1` the exact parts (JSON: each its index as `part`, and a phrase's or
 * an ID's `query` and `near`, or a date's `days`, each its `monthDay` and
 * `year`, exact.ts), `?2`
 * the reader's person, `?3` their groups (JSON), `?4` the most to check of
 * each part: the chunks the reader may read that may hold one of them,
 * each with the parts (by index) within whose most it is (`parts`), and
 * those whose most it is the first past (`past`), which are capped. The
 * cap counts only what the reader may read, in the one statement that
 * checks access: `near` only orders what `found` holds. Both match only
 * the body column, the text exact verification will read. A date's
 * candidates are the chunks that mention one of its days (`chunk_days`):
 * the same day, of the same year or of none written on either side.
 * With the prefixes of the sources the host checks (bound at `checks`:
 * `checkedSql`), each row also carries the parts that candidates of no
 * such source alone take past their most (`open_past`): capped whatever
 * the host withholds. Without, none, and the statement is otherwise the
 * same as it was before the host checked any.
 */
const exactSql = (
  scope: string,
  checks: number | undefined,
  prefixes: number | undefined
): string => `
WITH ${readableSql},
${blocksSql},${checks === undefined ? "" : checkedPrefixesSql(checks)}
asked AS (
  SELECT value ->> '$.part' AS key, value ->> '$.query' AS query,
    value ->> '$.near' AS near
  FROM json_each(?1)
  WHERE value ->> '$.query' IS NOT NULL
),
dated AS (
  SELECT part.value ->> '$.part' AS key,
    day.value ->> '$.monthDay' AS month_day, day.value ->> '$.year' AS year
  FROM json_each(?1) AS part, json_each(part.value -> '$.days') AS day
),
found AS (
  SELECT chunks.row AS row, asked.key AS part
  FROM asked
  CROSS JOIN blocks
  CROSS JOIN chunk_words
  JOIN chunks ON chunks.row = chunk_words.rowid${scope}
    AND chunk_words.text MATCH asked.query
    AND chunk_words.rowid BETWEEN blocks.first AND blocks.last
  UNION
  SELECT chunks.row AS row, dated.key AS part
  FROM dated
  CROSS JOIN blocks
  CROSS JOIN chunk_days INDEXED BY chunk_days_day_chunk_idx
  JOIN chunks ON chunks.row = +chunk_days.chunk${scope}
    AND chunk_days.month_day = dated.month_day
    AND chunk_days.chunk BETWEEN blocks.first AND blocks.last
    AND (dated.year = 0 OR chunk_days.year IN (dated.year, 0))
),
near AS (
  SELECT asked.key AS part, chunk_words.rowid AS row
  FROM asked
  CROSS JOIN blocks
  CROSS JOIN chunk_words
  WHERE chunk_words.text MATCH asked.near
    AND chunk_words.rowid BETWEEN blocks.first AND blocks.last
),
ranked AS${checks === undefined ? "" : " MATERIALIZED"} (
  SELECT found.row AS row, found.part AS part,${
    checks === undefined
      ? ""
      : `
    source_versions.source AS source, ${checkedSql} AS checked,`
  }
    near.row IS NOT NULL AS near,
    row_number() OVER (
      PARTITION BY found.part
      ORDER BY near.row IS NOT NULL DESC, ${passageOrder}
    ) AS rank
  FROM found
  CROSS JOIN chunks ON chunks.row = found.row
  CROSS JOIN source_versions ON source_versions.row = chunks.version_row
  LEFT JOIN near ON near.part = found.part AND near.row = found.row
)
SELECT ${chunkColumns}, ${
  prefixes === undefined
    ? "NULL"
    : `CASE WHEN row_number() OVER (ORDER BY ${passageOrder}) = 1
      THEN ${candidateSql("ranked", prefixes)} END`
} AS candidates,
  json_group_array(ranked.part) FILTER (WHERE ranked.rank <= ?4) AS parts,
  json_group_array(ranked.part) FILTER (WHERE ranked.rank <= ?4 AND ranked.near)
    AS near_parts,
  json_group_array(ranked.part) FILTER (WHERE ranked.rank > ?4) AS past, ${
    checks === undefined
      ? "'[]' AS open_past"
      : `
  (SELECT json_group_array(part) FROM (
    SELECT part FROM ranked WHERE NOT checked GROUP BY part
    HAVING count(*) > ?4
  )) AS open_past`
  }
FROM ranked
CROSS JOIN chunks ON chunks.row = ranked.row
CROSS JOIN source_versions ON source_versions.row = chunks.version_row
WHERE ranked.rank <= ?4 + 1
GROUP BY chunks.row
ORDER BY ${passageOrder}`;

/** A chunk a statement found, with what the ways order it by. */
interface Row extends Record<string, SqlStorageValue> {
  row: number;
  source: string;
  version: number;
  position: number;
  text: string;
  length: number;
  added_at: number;
  read_at: number | null;
}

/** The indexes in a statement's JSON array. */
const indexesOf = (json: SqlStorageValue | undefined): number[] => {
  if (typeof json !== "string") {
    return [];
  }
  const parsed: unknown = JSON.parse(json);
  return Array.isArray(parsed)
    ? parsed.filter((index): index is number => typeof index === "number")
    : [];
};

/** The terms of a statement's `checked_terms` (JSON), each with its source. */
const checkedTermsOf = (
  json: SqlStorageValue | undefined
): Finding["checkedTerms"] => {
  if (typeof json !== "string") {
    return [];
  }
  const parsed: unknown = JSON.parse(json);
  return Array.isArray(parsed)
    ? parsed.flatMap((held: unknown) =>
        typeof held === "object" &&
        held !== null &&
        "term" in held &&
        "source" in held &&
        typeof held.term === "number" &&
        typeof held.source === "string"
          ? [{ term: held.term, source: held.source }]
          : []
      )
    : [];
};

/** `row` as a passage of a finding. */
const passageOf = ({
  row,
  source,
  version,
  position,
  text,
  length,
  added_at: addedAt,
  read_at: readAt,
}: Row): OrderedPassage => ({
  row,
  source,
  version,
  position,
  text,
  length,
  addedAt,
  ...(readAt === null ? {} : { readAt }),
});

// Automatic recall can reject a whole page of readable passages.
// Keep one more page per way for that decision, without scanning vectors
// again or paging until enough matches survive.
const automaticCandidateLimit = 2 * recallLimit;

const collectCandidates = (
  json: SqlStorageValue | undefined,
  candidates: CandidateSources | undefined
): void => {
  if (typeof json === "string") {
    const keys: unknown = JSON.parse(json);
    if (!Array.isArray(keys)) {
      throw new TypeError("Missing candidate sources");
    }
    for (const key of keys) {
      if (typeof key !== "string") {
        throw new TypeError("Invalid candidate source");
      }
      candidates?.add(key);
    }
  }
};

/**
 * The candidates for the words way, and what they matched. Only explicit
 * searches also return the passages found by stop words alone.
 */
const byWords = (
  sql: SqlStorage,
  { telling, stops }: Terms,
  reader: Reader,
  search: Search,
  checked: readonly string[] | undefined,
  limit: number = recallLimit
): Pick<
  Finding,
  "words" | "stopWords" | "terms" | "checkedTerms" | "automatic"
> => {
  const { scope, bindings } = scopeOf(search, 6);
  const checks = checked === undefined ? [] : [JSON.stringify(checked)];
  const prefixes =
    search.candidates === undefined
      ? []
      : [JSON.stringify(search.candidates.prefixes)];
  const rows = sql
    .exec<
      Row & {
        candidates: string | null;
        body_words: number;
        words: number;
        stops: number;
        exact: number;
        terms: string | null;
        checked_terms: string | null;
      }
    >(
      recallSql(
        scope,
        checks.length === 0 ? undefined : 6 + bindings.length,
        search.automatic,
        prefixes.length === 0 ? undefined : 6 + bindings.length + checks.length
      ),
      JSON.stringify(telling.map(({ exact, forms }) => ({ exact, forms }))),
      reader.person,
      JSON.stringify(reader.groups),
      limit,
      JSON.stringify(stops),
      ...bindings,
      ...checks,
      ...prefixes
    )
    .toArray();
  collectCandidates(rows[0]?.candidates, search.candidates);
  // Stop words alone are useful for deliberate searches only.
  const more =
    !search.automatic && rows.length < limit && stops.length > 0
      ? sql
          .exec<Row & { stops: number }>(
            stopsOnlySql(scope),
            JSON.stringify(stops),
            reader.person,
            JSON.stringify(reader.groups),
            limit - rows.length,
            JSON.stringify(rows.map(({ row }) => row)),
            ...bindings
          )
          .toArray()
      : [];
  return {
    ...(search.automatic && {
      automatic: {
        counts: indexesOf(rows[0]?.counts),
      },
    }),
    words: rows.map((row) => ({
      ...(search.automatic && {
        matches: {
          terms: indexesOf(row.matches),
          verbatim: indexesOf(row.verbatim),
        },
      }),
      ...passageOf(row),
      bodyWords: row.body_words,
      words: row.words,
      stops: row.stops,
      exact: row.exact,
    })),
    stopWords: more.map((row) => ({ ...passageOf(row), stops: row.stops })),
    terms: indexesOf(rows[0]?.terms),
    checkedTerms: checkedTermsOf(rows[0]?.checked_terms),
  };
};

/**
 * The exact way's candidates: the chunks the reader may read that may
 * hold one of the question's exact parts, each with the parts within whose
 * first `exactCandidatesMax` it is, and those it is near for; and the
 * parts capped. Which candidates hold a part as written, and each part's
 * list, are across.ts's (`packAcross`), over every store's candidates.
 */
const byExact = (
  sql: SqlStorage,
  exacts: readonly Exact[],
  reader: Reader,
  search: Search,
  checked: readonly string[] | undefined
): Pick<Finding, "exact" | "capped"> => {
  const { scope, bindings } = scopeOf(search, 5);
  const checks = checked === undefined ? [] : [JSON.stringify(checked)];
  // Even a source beyond the first past the cap can change open_past.
  const prefixes =
    checked && search.candidates
      ? [JSON.stringify(search.candidates.prefixes)]
      : [];
  const rows = sql
    .exec<
      Row & {
        parts: string;
        near_parts: string;
        past: string;
        open_past: string;
        candidates: string | null;
      }
    >(
      exactSql(
        scope,
        checks.length === 0 ? undefined : 5 + bindings.length,
        prefixes.length === 0 ? undefined : 5 + bindings.length + checks.length
      ),
      JSON.stringify(
        exacts.map((exact, part) =>
          exact.kind === "date"
            ? {
                part,
                days: exact.days.map((day) => ({
                  monthDay: monthDayOf(day),
                  year: day.year,
                })),
              }
            : { part, query: exact.query, near: exact.near }
        )
      ),
      reader.person,
      JSON.stringify(reader.groups),
      exactCandidatesMax,
      ...bindings,
      ...checks,
      ...prefixes
    )
    .toArray();
  collectCandidates(rows[0]?.candidates, search.candidates);
  for (const { source } of rows) {
    search.candidates?.add(source);
  }
  const open = new Set(indexesOf(rows[0]?.open_past));
  return {
    exact: rows.flatMap((row) => {
      const parts = indexesOf(row.parts);
      return parts.length === 0
        ? []
        : [
            {
              ...passageOf(row),
              parts,
              nearParts: indexesOf(row.near_parts),
            },
          ];
    }),
    // Each part's one candidate past its most, returned for it alone:
    // none where those of sources the host doesn't check take it past.
    capped: rows.flatMap(({ past, source }) =>
      indexesOf(past).map((part) => ({
        part,
        past: open.has(part) ? null : source,
      }))
    ),
  };
};

/**
 * The meaning way: the chunks the reader may read whose vectors of the
 * question's model and build are nearest its vector, best first,
 * none below the model's floor (vectors.ts `nearChunks`).
 */
const byMeaning = (
  sql: SqlStorage,
  meaning: NonNullable<RecallRequest["meaning"]>,
  reader: Reader,
  withheld: string | undefined,
  candidates: CandidateSources | undefined,
  limit: number,
  company?: Reader
): Finding["meaning"] =>
  nearChunks(
    sql,
    vectorModelNameOf(meaning.model),
    meaning.vector,
    reader,
    limit,
    meaning.floor,
    withheld,
    company,
    candidates?.add
  );

/** Only rows already found for the reader, in the same snapshot. A
 * historical passage must share both audiences to support another one.
 * Keep these keys local to the search. */
const restrictedAudiences = (
  sql: SqlStorage,
  company: Reader,
  found: Finding,
  historical: boolean
) => {
  const rows = new Set(
    [...found.words, ...found.meaning, ...found.exact].map(({ row }) => row)
  );
  if (rows.size === 0) {
    return new Map<number, string>();
  }
  const current = historical ? "current" : "source_versions";
  const restricted = sql.exec<{ row: number; audience: string }>(
    `WITH ${readableSql}
     SELECT chunks.row AS row,
       json_array(source_versions.reader_set, ${current}.reader_set) AS audience
     FROM json_each(?1) AS hit
     CROSS JOIN chunks ON chunks.row = hit.value
     CROSS JOIN source_versions ON source_versions.row = chunks.version_row
     ${
       historical
         ? `CROSS JOIN current_versions ON current_versions.source = source_versions.source
     CROSS JOIN source_versions AS current ON current.row = current_versions.version_row`
         : ""
     }
     WHERE source_versions.reader_set NOT IN (SELECT reader_set FROM readable)
       ${historical ? "OR current.reader_set NOT IN (SELECT reader_set FROM readable)" : ""}`,
    JSON.stringify([...rows]),
    company.person,
    JSON.stringify(company.groups)
  );
  return new Map(
    restricted.toArray().map(({ row, audience }) => [row, audience])
  );
};

// A short value can follow a label directly. In prose, compare the
// words immediately around the subject, not stop words anywhere in it.
const directAnswer = (
  text: string,
  subject: Word,
  distinct: readonly Word[],
  stops: ReadonlySet<string>
) => {
  // A stem of the question alone need not be the same subject.
  const forms = new Set(
    distinct
      .filter(
        (word) =>
          word.word === subject.word ||
          (word.stems.length > 0 && holdsTerm([word], subject))
      )
      .map((word) => word.word)
  );
  const matches = (word: string) => forms.has(word);
  const words = sequenceOf(text);
  const newline = text.indexOf("\n");
  if (newline > 0) {
    const heading = sequenceOf(text.slice(0, newline));
    if (heading.some(matches) && words.slice(heading.length).some(matches)) {
      return true;
    }
  }
  return words.some(
    (word, index) =>
      matches(word) &&
      (words.length <= 2 ||
        (index === 0 && text.trimStart().startsWith(": ", word.length)) ||
        (stops.has(words[index - 1] ?? "") &&
          stops.has(words[index + 1] ?? "")))
  );
};

// A related passage has to supply a query term and share a separate
// substantive word with an independent answer in exactly its audience.
const relatedPassages = (
  terms: Terms,
  anchors: FoundPassage[],
  candidates: FoundPassage[],
  strong: Set<number>,
  memo: WordMemo,
  audiences: ReadonlyMap<number, string>
) => {
  const asked = matchesAny(terms.telling);
  const context = (hit: FoundPassage) =>
    wordsOf(hit.text, memo).filter(
      (word) => isTelling(word.word) && !asked(word)
    );
  const evidence = anchors.map((hit) => ({
    audience: audiences.get(hit.row),
    matches: matchesAny(context(hit)),
  }));
  for (const hit of candidates) {
    const words = context(hit);
    if (
      evidence.some(
        (anchor) =>
          anchor.audience === audiences.get(hit.row) &&
          words.some(anchor.matches)
      )
    ) {
      strong.add(hit.row);
    }
  }
};

const strongPassages = (
  found: Finding,
  terms: Terms,
  exacts: readonly Exact[],
  exact: Finding["exact"],
  common: Finding["words"],
  checked: readonly string[] | undefined,
  audiences: ReadonlyMap<number, string>
) => {
  if (audiences.size === 0) {
    return new Set<number>();
  }
  const stable = (hit: FoundPassage) =>
    checked === undefined ||
    !checked.some((prefix) => hit.source.startsWith(prefix));
  const memo: WordMemo = new Map();
  // A date or identifier supplies one signal, never separate subjects
  // for its individual components.
  const references = referenceWords(exacts);
  const subjects = terms.telling.filter(({ word }) => !references.has(word));
  const matched = (words: readonly Word[]) => {
    const matches = subjects.filter((term) => holdsTerm(words, term));
    // When both texts still have unmatched subjects, require a visible
    // root for a match between two different inflections.
    if (
      matches.length === subjects.length ||
      words.filter((word) => isTelling(word.word)).every(matchesAny(matches))
    ) {
      return matches;
    }
    return matches.filter((term) =>
      words.some(
        (word) =>
          term.word === word.word ||
          term.stems.includes(word.word) ||
          word.stems.includes(term.word) ||
          term.stems.some(
            (stem) =>
              word.stems.includes(stem) &&
              word.word.includes(stem) &&
              term.word.includes(stem)
          )
      )
    );
  };
  const lead = common.find(stable);
  const leading = lead ? matched(wordsOf(lead.text, memo)) : [];
  const stops = new Set(terms.stops.map((stop) => stop.slice(1, -1)));
  const strong = new Set<number>();
  const dated = new Set<number>();
  const candidates = new Map<number, FoundPassage>();
  for (const hit of exact) {
    if (hit.restricted !== true) {
      continue;
    }
    if (hit.parts.some((part) => exacts[part]?.kind !== "date")) {
      strong.add(hit.row);
    } else {
      dated.add(hit.row);
    }
    candidates.set(hit.row, hit);
  }
  for (const hit of found.meaning) {
    if (hit.score >= (hit.contextual ? 0.57 : 0.5)) {
      strong.add(hit.row);
    }
    candidates.set(hit.row, hit);
  }
  for (const hit of found.words) {
    candidates.set(hit.row, hit);
  }
  const counts = found.automatic?.counts ?? [];
  const asksForDay = () => {
    const day =
      exacts.length === 1 && exacts[0]?.kind === "date" ? exacts[0] : undefined;
    const onDay = exact.filter((hit) => stable(hit) && hit.parts.includes(0));
    // A complete date can be a lookup key when it distinguishes
    // entries and no stable entry on that date names a better subject.
    return (
      day !== undefined &&
      (subjects.length === 0 ||
        (day.days.every((item) => item.year !== 0) &&
          stops.size > 0 &&
          terms.telling.some(
            ({ word }, index) =>
              references.has(word) && (counts[index] ?? 0) > onDay.length
          ) &&
          !onDay.some((hit) => matched(wordsOf(hit.text, memo)).length > 0)))
    );
  };
  const dayLookup = asksForDay();
  const semantic = found.meaning.find(stable);
  const distinctive = (
    hit: FoundPassage,
    tokens: string[],
    word: string,
    count: number,
    phrasing: boolean
  ) => {
    // A heading repeated in the body is not independent evidence.
    const repeated = hit.text.split("\n").some((line) => {
      const parts = sequenceOf(line);
      return parts.indexOf(word) !== parts.lastIndexOf(word);
    });
    const emphasized = hit.text
      .split(/\n\s*\n/u)
      .slice(1)
      .some((part) => sequenceOf(part)[0] === word);
    const overlap = [...stops].some((stop) => tokens.includes(stop));
    // Distinguish an entry heading or a recurring subject from an
    // isolated mention. Repetition alone says nothing about intent.
    return (
      emphasized ||
      (overlap && repeated) ||
      (phrasing &&
        stops.size >= 2 &&
        (count === 1 ||
          tokens.some(
            (token, i) => token === word && stops.has(tokens[i - 1] ?? "")
          )))
    );
  };
  const corroborated = (
    hit: FoundPassage,
    single?: Terms["telling"][number]
  ) => {
    if (
      !stable(hit) ||
      exacts.length ||
      subjects.length < 2 ||
      (single && leading.includes(single))
    ) {
      return false;
    }
    const tokens = sequenceOf(hit.text);
    const literal = single !== undefined && tokens.includes(single.word);
    const phrasing =
      stops.size > 0 && [...stops].every((word) => tokens.includes(word));
    if (
      semantic?.row === hit.row &&
      !semantic.contextual &&
      phrasing &&
      (literal || stops.size >= 2)
    ) {
      return true;
    }
    // A lone literal needs independent evidence in the passage itself.
    if (!single || !literal) {
      return false;
    }
    const count = counts[terms.telling.indexOf(single)] ?? 0;
    return distinctive(hit, tokens, single.word, count, phrasing);
  };
  const evidence = (hit: FoundPassage) => {
    if (strong.has(hit.row)) {
      return "direct";
    }
    const words = wordsOf(hit.text, memo);
    const matches = matched(words);
    const [single] = matches;
    if (matches.length < 2 && corroborated(hit, single)) {
      return "standalone";
    }
    if (!single) {
      return dated.has(hit.row) && dayLookup ? "standalone" : "none";
    }
    if (dated.has(hit.row)) {
      return matches.length >= 2 ? "direct" : "standalone";
    }
    if (terms.telling.length === 1) {
      return !leading.includes(single) ||
        directAnswer(hit.text, single, words, stops)
        ? "direct"
        : "related";
    }
    const covered =
      matches.length === 2 &&
      subjects.length > 2 &&
      matches.every((term) => leading.includes(term));
    // A public passage can cover both terms of a concise answer.
    // Count that pair when it accounts for at least half the answer's
    // subject words and the vector search independently found it.
    if (
      covered &&
      words.filter((word) => isTelling(word.word)).length <=
        2 * matches.length &&
      found.meaning.some((other) => other.row === hit.row && !other.contextual)
    ) {
      return "standalone";
    }
    return matches.length >= 2 && !covered ? "direct" : "related";
  };
  // An anchor must be independently strong and stable. Never expand
  // recursively, or let a pending host check decide what else to read.
  const restricted = (hit: FoundPassage) => audiences.has(hit.row);
  const {
    direct = [],
    related = [],
    standalone = [],
  } = Object.groupBy([...candidates.values()].filter(restricted), evidence);
  for (const hit of [...direct, ...standalone]) {
    strong.add(hit.row);
  }
  const anchors = direct.filter(stable);
  if (anchors.length > 0 && related.length > 0) {
    relatedPassages(terms, anchors, related, strong, memo, audiences);
  }
  return strong;
};

/**
 * Check every passage before it can enter any list.
 * The index can find a phrase in the wrong order. Verify it before it
 * admits the chunk by any other way. The company word list supplies both
 * coverage beyond the limit and replacements for discarded matches.
 */
const automaticPassages = (
  sql: SqlStorage,
  found: Finding,
  company: Reader,
  terms: Terms,
  exacts: readonly Exact[],
  search: Search,
  checked: readonly string[] | undefined
) => {
  const audiences = restrictedAudiences(
    sql,
    company,
    found,
    search.asOf !== undefined
  );
  // A restricted candidate can also displace an open one past a part's
  // cap. Refill from the same snapshot only where that can happen.
  const refill =
    found.capped.length === 0
      ? undefined
      : byExact(sql, exacts, company, search, checked);
  const exact: Finding["exact"] = found.exact.flatMap((hit) => {
    if (!audiences.has(hit.row)) {
      return refill ? [] : [hit];
    }
    const parts = foundIn(hit.text, exacts, hit.parts);
    return parts.length === 0 ? [] : [{ ...hit, parts, restricted: true }];
  });
  if (refill) {
    exact.push(...refill.exact);
  }
  // Even an entirely open first page can hide restricted term
  // coverage below it. Only reuse the index totals for a complete list.
  const common =
    found.words.length < recallLimit &&
    !found.words.some((hit) => audiences.has(hit.row))
      ? found
      : byWords(sql, terms, company, search, checked);

  const strong = strongPassages(
    found,
    terms,
    exacts,
    exact,
    common.words.slice(0, recallLimit),
    checked,
    audiences
  );
  const restrictedRows = new Set(
    [...strong].filter((row) => audiences.has(row))
  );
  const extra = found.words.filter((hit) => restrictedRows.has(hit.row));
  return {
    ...(common.automatic && {
      automatic: {
        counts: common.automatic.counts,
        readerCounts: found.automatic?.counts ?? [],
      },
    }),
    ...(restrictedRows.size > 0 && { restrictedRows }),
    words: [...common.words, ...extra],
    stopWords: [],
    terms: common.terms,
    checkedTerms: common.checkedTerms,
    exact: exact.filter(
      (hit) => hit.restricted !== true || strong.has(hit.row)
    ),
    capped: refill?.capped ?? [],
    meaning: found.meaning.filter(
      ({ row }) => !audiences.has(row) || strong.has(row)
    ),
  };
};

/**
 * What the reader may read for the question, found by each way, before it
 * is packed (contract.ts `Brain.find`): one synchronous read of one
 * snapshot.
 *
 * A question with no telling word and no exact part (common words alone,
 * or none: words.ts `termsOf`) is searched by neither words nor meaning:
 * whatever those found would be unrelated. It is still searched for the
 * entities it names, by their names as written ("Who is Will?", "Wie is
 * Ben?"), which finds only what it names. Otherwise a way runs, through
 * `way` (which counts it), only when the question has something for it:
 * telling words, exact parts, or a vector, and by meaning never as of a
 * moment: vectors are kept for current versions only, so the scan can't
 * tell which were current then, and nearer chunks added since would take
 * every place. A way that throws fails the recall.
 * An omitted way never reads, counts, or competes for the budget.
 */
export const find = (
  sql: SqlStorage,
  {
    question,
    mode,
    reader: askedReader,
    asOf,
    meaning,
    only,
    links,
    checked,
    companyGroups,
    linkedMemories,
  }: FindRequest,
  way: WayRunner,
  withheld?: ReadonlySet<string>,
  candidates?: CandidateSources
): Finding => {
  const reader = forIdentityRead(askedReader, withheld);
  const withMemories = only !== "passages";
  if (withMemories) {
    collectMemorySources(sql, candidates);
  }
  const withPassages = only !== "memories" && !linkedMemories;
  const exacts = exactsOf(question);
  const terms = termsOf(question);
  const search = {
    candidates,
    automatic: mode === "automatic" || companyGroups !== undefined,
    asOf: asOf?.getTime(),
    withheld: withheldJson(withheld),
  };
  const asks = terms.telling.length + exacts.length > 0;
  const common = companyOf(reader, companyGroups);
  const company = common && forIdentityRead(common, withheld);
  // Memories are read as of the moment asked, or the store's read moment
  // (memories.ts `readMoment`), never the caller's clock: a memory written
  // in the same millisecond is seen. Their two clocks say what was
  // believed and true then, one moment for both (recall-memories.ts).
  // Read only when memories are: passages alone need no moment of theirs.
  const memorySearch = {
    company,
    reader,
    at: withMemories ? (asOf?.getTime() ?? readMoment(sql)) : 0,
  };
  const limit = company ? automaticCandidateLimit : recallLimit;
  const empty = {
    ...(search.automatic && { automatic: { counts: [] } }),
    words: [],
    stopWords: [],
    terms: [],
    checkedTerms: [],
  };
  const {
    memoryWords,
    ...words
  }: Pick<
    Finding,
    "words" | "stopWords" | "terms" | "checkedTerms" | "automatic"
  > & {
    memoryWords: Reached[];
  } =
    terms.telling.length === 0
      ? { ...empty, memoryWords: [] }
      : way("words", () => ({
          ...(withPassages
            ? byWords(sql, terms, reader, search, checked, limit)
            : empty),
          memoryWords: withMemories
            ? memoriesByTheirWords(sql, {
                question,
                ...memorySearch,
              })
            : [],
        }));
  const exact =
    !withPassages || exacts.length === 0
      ? { exact: [], capped: [] }
      : way("exact", () => byExact(sql, exacts, reader, search, checked));
  const meant =
    meaning === undefined || !asks || asOf !== undefined
      ? { passages: [], memories: [] }
      : way("meaning", () => ({
          passages: withPassages
            ? byMeaning(
                sql,
                meaning,
                reader,
                search.withheld,
                candidates,
                limit,
                company
              )
            : [],
          memories: withMemories
            ? memoriesByMeaning(sql, memorySearch, meaning)
            : [],
        }));
  const found = withMemories
    ? findMemories(
        sql,
        {
          question,
          ...memorySearch,
          links,
          words: memoryWords,
          meaning: meant.memories,
          inProse: proseUsage(sql, reader, search, checked),
          companyProse: company && proseUsage(sql, company, search, checked),
          withPassages: only !== "memories",
        },
        way
      )
    : {
        subjects: [],
        memories: { words: [], meaning: [], entities: [], rivals: [] },
      };
  const result = { ...words, ...exact, meaning: meant.passages, ...found };
  if (company === undefined) {
    return result;
  }
  return {
    ...found,
    companyCoverage: true,
    ...automaticPassages(sql, result, company, terms, exacts, search, checked),
  };
};
