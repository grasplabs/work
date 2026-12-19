import { packAcross } from "./across.ts";
import { blocksSql } from "./chunk-blocks.ts";
import {
  exactCandidatesMax,
  recallLimit,
  vectorModelNameOf,
} from "./contract.ts";
import type {
  Finding,
  FindRequest,
  OrderedPassage,
  Pack,
  Reader,
  RecallRequest,
} from "./contract.ts";
import { monthDayOf } from "./dates.ts";
import { exactsOf } from "./exact.ts";
import type { Exact } from "./exact.ts";
import { readMoment } from "./memories.ts";
import { charactersPerStop } from "./order.ts";
import { readAtOf } from "./read-at.ts";
import { readableSql, withheldSourcesSql } from "./reader-sets.ts";
import type { WayRunner } from "./recall-counts.ts";
import { findMemories, memoriesByTheirWords } from "./recall-memories.ts";
import type { Reached } from "./recall-memories.ts";
import { nearChunks } from "./vectors.ts";
import { termsOf } from "./words.ts";
import type { Terms } from "./words.ts";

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
// Explicit searches keep the original order: coverage, stop words, exact
// forms, length, recency, source and position. Only those searches fill
// spare places with passages that share just the phrasing ("wie helpt me").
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

/** Optional restrictions on the sources searched, shared by every passage way. */
interface Search {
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
  query: "$.exact" | "$.forms",
  exact: 0 | 1,
  scope: string,
  checked: string | undefined
): string => `
  SELECT chunks.row AS row, asked.key AS term, ${exact} AS exact${
    checked === undefined ? "" : `, ${checked} AS checked`
  }
  FROM json_each(?1) AS asked
  CROSS JOIN blocks
  CROSS JOIN ${index}
  JOIN chunks ON chunks.row = ${index}.rowid${scope}
    AND ${index} MATCH asked.value ->> '${query}'
    AND ${index}.rowid BETWEEN blocks.first AND blocks.last`;

/** What a statement returns of a chunk it found. */
const chunkColumns = `chunks.row AS row, source_versions.source AS source,
  source_versions.version AS version, chunks.position AS position,
  chunks.text AS text, length(chunks.text) AS length,
  source_versions.added_at AS added_at,
  ${readAtOf("chunks.version_row")} AS read_at`;

/** One witness for each term found only in sources the host checks. */
const checkedTermsSql = `(SELECT json_group_array(json_object('term', held.term,
      'source', source_versions.source))
    FROM held
    JOIN chunks ON chunks.row = held.row
    JOIN source_versions ON source_versions.row = chunks.version_row
    WHERE NOT held.open)`;

interface CompanyScope {
  binding: number;
  historical: boolean;
}

const countsOf = (column: string) => `CASE WHEN seq = 1 THEN (
    SELECT json_group_array(coalesce(${column}, 0) ORDER BY asked.key)
    FROM json_each(?1) AS asked LEFT JOIN frequency ON term = asked.key
  ) END`;

/**
 * Count distinct readable chunks before cutting. For a private turn the
 * shared store uses the company audience even for its local tie-break.
 * Keep alternatives for cross-store ranking, but never materialize text
 * for every combination of sixteen matches. Within a coverage tie prefer
 * rarer combinations, taking the best of each before its next copy.
 */
const automaticWordsSql = (
  checked: string | undefined,
  company: CompanyScope | undefined
): string => {
  // Historical access, like searched(), requires the current version too.
  const publicSet = `(source_versions.reader_set IN (SELECT reader_set FROM company_sets)${
    company?.historical === true
      ? ` AND EXISTS (
      SELECT 1 FROM current_versions
      JOIN source_versions AS current ON current.row = current_versions.version_row
      WHERE current_versions.source = source_versions.source
        AND current.reader_set IN (SELECT reader_set FROM company_sets)
    )`
      : ""
  })`;
  return `,${
    company === undefined
      ? ""
      : `
company_sets AS MATERIALIZED (
  SELECT reader_set FROM json_each(?${company.binding}) AS audience
  CROSS JOIN reader_set_members ON kind = 'group' AND principal = audience.value
),`
  }
frequency AS MATERIALIZED (
  SELECT term, count(DISTINCT found.row) AS hits
    ${company === undefined ? "" : `, count(DISTINCT found.row) FILTER (WHERE ${publicSet}) AS public_hits`}
  FROM found ${
    company === undefined
      ? ""
      : `
  JOIN chunks ON chunks.row = found.row
  JOIN source_versions ON source_versions.row = chunks.version_row`
  }
  ${checked === undefined ? "" : "WHERE NOT checked"}
  GROUP BY term
),
ranked AS (
  SELECT scored.*, rank() OVER (ORDER BY words DESC, scored.exact DESC) AS coverage,
    row_number() OVER (
      PARTITION BY matches, verbatim
      ORDER BY stops * ${charactersPerStop} - length(chunks.text) DESC,
        stops DESC, source_versions.added_at DESC,
        source_versions.source, chunks.position
    ) AS place
  FROM scored
  JOIN chunks ON chunks.row = scored.row
  JOIN source_versions ON source_versions.row = chunks.version_row
),
candidates AS (
  SELECT ranked.*,
    (SELECT sum(CASE WHEN value IN (SELECT value FROM json_each(verbatim))
      THEN 1.0 ELSE 0.5 END / ${company === undefined ? "hits" : "public_hits"})
      FROM json_each(matches) JOIN frequency ON term = value) AS rarity
  FROM ranked WHERE coverage <= ?4 AND place <= ?4
  ORDER BY coverage, place, rarity DESC, matches, verbatim
  LIMIT ?4 * 4
),
listed AS (
  SELECT candidates.*, row_number() OVER (ORDER BY coverage, place, rarity DESC, matches, verbatim) AS seq
  FROM candidates
)
SELECT ${chunkColumns}, listed.words, listed.stops, listed.exact,
  listed.matches, listed.verbatim,
  CASE WHEN seq = 1 THEN (SELECT json_group_array(term) FROM frequency) END AS terms,
  ${countsOf("hits")} AS counts,
  ${
    company === undefined
      ? ""
      : `${countsOf("public_hits")} AS company_counts,
  NOT ${publicSet} AS restricted,`
  }
  CASE WHEN seq = 1 THEN ${checked === undefined ? "'[]'" : checkedTermsSql} END AS checked_terms
FROM listed
JOIN chunks ON chunks.row = listed.row
JOIN source_versions ON source_versions.row = chunks.version_row
ORDER BY seq`;
};

/**
 * `?1` the question's telling terms (JSON, words.ts `Term`), `?2` the
 * reader's person, `?3` their groups (JSON), `?4` the limit, `?5` its stop
 * words (JSON). A term's forms find every chunk its exact form does, and
 * more: so `words` counts the terms a chunk holds in any form, `exact`
 * those it holds as written. Stop words are counted only for chunks
 * `matched` holds, which the reader may read: no other chunk is grouped.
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
  company: CompanyScope | undefined
): string => {
  const checked = checks === undefined ? undefined : checkedSql;
  return `
WITH ${readableSql},
${blocksSql},${checks === undefined ? "" : checkedPrefixesSql(checks)}
found AS MATERIALIZED (${foundBy("chunk_words", "$.exact", 1, scope, checked)}
  UNION ALL${foundBy("chunk_words", "$.forms", 0, scope, checked)}
  UNION ALL${foundBy("chunk_stems", "$.forms", 0, scope, checked)}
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
  SELECT row, count(DISTINCT term) AS words, sum(exact) AS exact${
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
  WHERE chunk_words MATCH stop.value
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
      ? automaticWordsSql(checked, company)
      : `
SELECT ${chunkColumns}, scored.words AS words, scored.stops AS stops,
  scored.exact AS exact, ${
    checked === undefined
      ? `(SELECT json_group_array(DISTINCT term) FROM found) AS terms,
  '[]' AS checked_terms`
      : `(SELECT json_group_array(term) FROM held WHERE open) AS terms,
  ${checkedTermsSql} AS checked_terms`
  }
FROM scored
JOIN chunks ON chunks.row = scored.row
JOIN source_versions ON source_versions.row = chunks.version_row
ORDER BY scored.words DESC, scored.stops DESC, scored.exact DESC,
  length(chunks.text), source_versions.added_at DESC, source_versions.source,
  chunks.position
LIMIT ?4`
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
    AND chunk_words MATCH asked.value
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
ORDER BY matched.stops DESC, length(chunks.text),
  source_versions.added_at DESC, source_versions.source, chunks.position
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
 * checks access: `near` only orders what `found` holds. A date's
 * candidates are the chunks that mention one of its days (`chunk_days`):
 * the same day, of the same year or of none written on either side.
 * With the prefixes of the sources the host checks (bound at `checks`:
 * `checkedSql`), each row also carries the parts that candidates of no
 * such source alone take past their most (`open_past`): capped whatever
 * the host withholds. Without, none, and the statement is otherwise the
 * same as it was before the host checked any.
 */
const exactSql = (scope: string, checks: number | undefined): string => `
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
    AND chunk_words MATCH asked.query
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
  WHERE chunk_words MATCH asked.near
    AND chunk_words.rowid BETWEEN blocks.first AND blocks.last
),
ranked AS${checks === undefined ? "" : " MATERIALIZED"} (
  SELECT found.row AS row, found.part AS part,${
    checks === undefined
      ? ""
      : `
    ${checkedSql} AS checked,`
  }
    near.row IS NOT NULL AS near,
    row_number() OVER (
      PARTITION BY found.part
      ORDER BY near.row IS NOT NULL DESC, length(chunks.text),
        source_versions.added_at DESC, source_versions.source, chunks.position
    ) AS rank
  FROM found
  CROSS JOIN chunks ON chunks.row = found.row
  CROSS JOIN source_versions ON source_versions.row = chunks.version_row
  LEFT JOIN near ON near.part = found.part AND near.row = found.row
)
SELECT ${chunkColumns},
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
ORDER BY length(chunks.text), source_versions.added_at DESC,
  source_versions.source, chunks.position`;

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
  companyGroups: readonly string[] | undefined
): Pick<
  Finding,
  "words" | "stopWords" | "terms" | "checkedTerms" | "automatic"
> => {
  const { scope, bindings } = scopeOf(search, 6);
  const checks = checked === undefined ? [] : [JSON.stringify(checked)];
  const company =
    search.automatic && companyGroups ? [JSON.stringify(companyGroups)] : [];
  const rows = sql
    .exec<
      Row & {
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
        company.length === 0
          ? undefined
          : {
              binding: 6 + bindings.length + checks.length,
              historical: search.asOf !== undefined,
            }
      ),
      JSON.stringify(telling.map(({ exact, forms }) => ({ exact, forms }))),
      reader.person,
      JSON.stringify(reader.groups),
      recallLimit,
      JSON.stringify(stops),
      ...bindings,
      ...checks,
      ...company
    )
    .toArray();
  // Stop words alone are useful for deliberate searches only.
  const more =
    !search.automatic && rows.length < recallLimit && stops.length > 0
      ? sql
          .exec<Row & { stops: number }>(
            stopsOnlySql(scope),
            JSON.stringify(stops),
            reader.person,
            JSON.stringify(reader.groups),
            recallLimit - rows.length,
            JSON.stringify(rows.map(({ row }) => row)),
            ...bindings
          )
          .toArray()
      : [];
  return {
    ...(search.automatic && {
      automatic: {
        counts: indexesOf(rows[0]?.counts),
        ...(company.length > 0 && {
          companyCounts: indexesOf(rows[0]?.company_counts),
        }),
      },
    }),
    words: rows.map((row) => ({
      ...(search.automatic && {
        matches: {
          terms: indexesOf(row.matches),
          verbatim: indexesOf(row.verbatim),
          ...(row.restricted === 1 && { restricted: true }),
        },
      }),
      ...passageOf(row),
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
  const rows = sql
    .exec<
      Row & {
        parts: string;
        near_parts: string;
        past: string;
        open_past: string;
      }
    >(
      exactSql(scope, checks.length === 0 ? undefined : 5 + bindings.length),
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
      ...checks
    )
    .toArray();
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
 * question's model and build are nearest its vector, best first, at most
 * `recallLimit`, none below the model's floor (vectors.ts `nearChunks`).
 */
const byMeaning = (
  sql: SqlStorage,
  meaning: NonNullable<RecallRequest["meaning"]>,
  reader: Reader,
  withheld: string | undefined
): Finding["meaning"] =>
  nearChunks(
    sql,
    vectorModelNameOf(meaning.model),
    meaning.vector,
    reader,
    recallLimit,
    meaning.floor,
    withheld
  );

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
    reader,
    asOf,
    meaning,
    only,
    links,
    checked,
    companyGroups,
    rankConfirmationsFor,
  }: FindRequest,
  way: WayRunner,
  withheld?: ReadonlySet<string>
): Finding => {
  const withMemories = only !== "passages";
  const withPassages = only !== "memories";
  const exacts = withPassages ? exactsOf(question) : [];
  const terms = termsOf(question);
  const search = {
    automatic: mode === "automatic",
    asOf: asOf?.getTime(),
    withheld:
      withheld === undefined || withheld.size === 0
        ? undefined
        : JSON.stringify([...withheld]),
  };
  const asks = withPassages && terms.telling.length + exacts.length > 0;
  // Memories are read as of the moment asked, or the store's read moment
  // (memories.ts `readMoment`), never the caller's clock: a memory written
  // in the same millisecond is seen. Their two clocks say what was
  // believed and true then, one moment for both (recall-memories.ts).
  // Read only when memories are: passages alone need no moment of theirs.
  const memorySearch = {
    reader,
    at: withMemories ? (asOf?.getTime() ?? readMoment(sql)) : 0,
    rankConfirmationsFor,
  };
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
            ? byWords(sql, terms, reader, search, checked, companyGroups)
            : empty),
          memoryWords: withMemories
            ? memoriesByTheirWords(sql, { question, ...memorySearch })
            : [],
        }));
  const exact =
    exacts.length === 0
      ? { exact: [], capped: [] }
      : way("exact", () => byExact(sql, exacts, reader, search, checked));
  const meant =
    meaning === undefined || !asks || asOf !== undefined
      ? []
      : way("meaning", () => byMeaning(sql, meaning, reader, search.withheld));
  const found = withMemories
    ? findMemories(
        sql,
        {
          question,
          ...memorySearch,
          links,
          words: memoryWords,
          withPassages,
        },
        way
      )
    : { subjects: [], memories: { words: [], entities: [], rivals: [] } };
  return { ...words, ...exact, meaning: meant, ...found };
};

/**
 * What the reader may read for the question, as a pack within its budget
 * (contract.ts `Brain.recall`): what this store finds (`find`), packed as
 * across.ts packs what several stores find, so one store's pack and the
 * pack of stores holding the same passages between them are the same.
 */
export const recall = (
  sql: SqlStorage,
  request: RecallRequest,
  way: WayRunner,
  withheld?: ReadonlySet<string>
): Pack =>
  packAcross(request.question, request.budget.tokens, [
    find(sql, request, way, withheld),
  ]);
