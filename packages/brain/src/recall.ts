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
  FoundMemory,
  OrderedPassage,
  Pack,
  Reader,
  RecallRequest,
} from "./contract.ts";
import { monthDayOf } from "./dates.ts";
import { readableMemories } from "./entities.ts";
import { exactsOf, foundIn } from "./exact.ts";
import type { Exact } from "./exact.ts";
import { readMoment } from "./memories.ts";
import { readAtOf } from "./read-at.ts";
import { readableSql, withheldSourcesSql } from "./reader-sets.ts";
import type { WayRunner } from "./recall-counts.ts";
import { findMemories, memoriesByTheirWords } from "./recall-memories.ts";
import type { Reached } from "./recall-memories.ts";
import { nearChunks } from "./vectors.ts";
import {
  sequenceOf,
  termsOf,
  wordsOf,
  isTelling,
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
// Never BM25: its weights count a word over every row of the index, rows
// the reader can't read too, so the order of a reader's results would tell
// them how often a word is in those. A chunk is scored on its own words
// alone, in this order:
//
// 1. how many of the question's telling words it holds, in any form (as
//    written, or sharing a stem: words.ts `termsOf`);
// 2. how many of the question's stop words it holds, as written, counted
//    only for the chunks a telling word found, so a stop word never
//    outweighs a word that matters;
// 3. how many of its telling words it holds as written, so an exact form
//    ranks above another form of the word;
// 4. shorter first, then newer, then by source and place.
//
// When the telling words find fewer chunks than the limit, the chunks only
// the stop words find come after them, in the same order (2 and 4): a
// question in other words than its answer still finds what shares its
// phrasing ("wie helpt me").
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

/**
 * `?1` the question's telling terms (JSON, words.ts `Term`), `?2` the
 * reader's person, `?3` their groups (JSON), `?4` the limit, `?5` its stop
 * words (JSON). A term's forms find every chunk its exact form does, and
 * more: so `words` counts the terms a chunk holds in any form, `exact`
 * those it holds as written. Stop words are counted only for chunks
 * `matched` holds, which the reader may read: no other chunk is grouped.
 * Each row carries the terms (by index) that any chunk found holds: those
 * no chunk the reader may read holds are what was not found. With the
 * prefixes of the sources the host checks (bound at `checks`:
 * `checkedSql`), only those of a chunk it doesn't (`terms`), and for each
 * other term the source of the newest chunk found holding it, the
 * likeliest to stand still (`checked_terms`), from one grouping of what
 * was found by term (`held`); without, the statement is the same as it
 * was before the host checked any.
 */
const recallSql = (scope: string, checks: number | undefined): string => {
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
  SELECT row, count(DISTINCT term) AS words, sum(exact) AS exact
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
)
SELECT ${chunkColumns}, scored.words AS words, scored.stops AS stops,
  scored.exact AS exact, ${
    checked === undefined
      ? `(SELECT json_group_array(DISTINCT term) FROM found) AS terms,
  '[]' AS checked_terms`
      : `(SELECT json_group_array(term) FROM held WHERE open) AS terms,
  (SELECT json_group_array(json_object('term', held.term,
      'source', source_versions.source))
    FROM held
    JOIN chunks ON chunks.row = held.row
    JOIN source_versions ON source_versions.row = chunks.version_row
    WHERE NOT held.open) AS checked_terms`
  }
FROM scored
JOIN chunks ON chunks.row = scored.row
JOIN source_versions ON source_versions.row = chunks.version_row
ORDER BY scored.words DESC, scored.stops DESC, scored.exact DESC,
  length(chunks.text), source_versions.added_at DESC, source_versions.source,
  chunks.position
LIMIT ?4`;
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
 * The words way: the passages its telling words find, best first, those
 * only its stop words find when those are fewer than the limit, and the
 * telling terms it found.
 */
const byWords = (
  sql: SqlStorage,
  { telling, stops }: Terms,
  reader: Reader,
  search: Search,
  checked: readonly string[] | undefined
): Pick<Finding, "words" | "stopWords" | "terms" | "checkedTerms"> => {
  const { scope, bindings } = scopeOf(search, 6);
  const checks = checked === undefined ? [] : [JSON.stringify(checked)];
  const rows = sql
    .exec<
      Row & {
        words: number;
        stops: number;
        exact: number;
        terms: string;
        checked_terms: string;
      }
    >(
      recallSql(scope, checks.length === 0 ? undefined : 6 + bindings.length),
      JSON.stringify(telling.map(({ exact, forms }) => ({ exact, forms }))),
      reader.person,
      JSON.stringify(reader.groups),
      recallLimit,
      JSON.stringify(stops),
      ...bindings,
      ...checks
    )
    .toArray();
  // A question whose telling words find little is asked again by its
  // stop words alone: what they find comes after.
  const more =
    rows.length < recallLimit && stops.length > 0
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
    words: rows.map((row) => ({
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

const factKeyOf = ({ about, attribute }: FoundMemory) =>
  JSON.stringify([about, attribute]);

/**
 * A weak hit mustn't carry a restricted dispute into an otherwise public
 * answer. Keep the reader's view of each fact (including supersession),
 * never substitute a company's older version. Unranked sides can complete
 * a dispute, including one a private correction starts, but never start one.
 */
const automaticMemories = (
  sql: SqlStorage,
  { memories, subjects }: Finding,
  company: Reader,
  minimum: number,
  at: number,
  companyEntities: () => FoundMemory[]
): Finding["memories"] => {
  const { words, entities, rivals } = memories;
  if (words.every((hit) => hit.words >= minimum) && entities.length === 0) {
    return memories;
  }
  const all = [...words, ...entities, ...rivals];
  const open = new Set(
    readableMemories(
      sql,
      {
        reader: company,
        memories: all.map(({ id }) => id),
      },
      at
    ).map(({ memory }) => memory)
  );
  const disputed = new Set(
    all.filter((hit) => hit.contested && !open.has(hit.id)).map(factKeyOf)
  );
  const common = (hit: FoundMemory) =>
    open.has(hit.id) && !disputed.has(factKeyOf(hit));
  // A company fact reached through a team-only alias or edge isn't a
  // public match. Keep it as a possible counterpart, without ranking it
  // above the reader's linked correction or revealing the path to it.
  const reached = new Set(
    entities.some(common) ? companyEntities().map(({ id }) => id) : []
  );
  const kept: Finding["memories"] = {
    words: words.filter((hit) => hit.words >= minimum || common(hit)),
    entities: entities.filter((hit) =>
      common(hit) ? reached.has(hit.id) : hit.step === 0
    ),
    rivals: [],
  };
  const ranked = [...kept.words, ...kept.entities];
  const needed = new Set(ranked.filter((hit) => hit.contested).map(factKeyOf));
  const seen = new Set(ranked.map(({ id }) => id));
  const direct = new Set(subjects.map(({ entity }) => entity));
  // A weak ranked side can become a rival. Keep its own source and
  // quote, and retain scalar counterparts for linked private corrections.
  for (const hit of all) {
    if (
      !seen.has(hit.id) &&
      (needed.has(factKeyOf(hit)) ||
        (hit.object === null &&
          hit.attribute !== null &&
          direct.has(hit.about)))
    ) {
      kept.rivals.push(hit);
      seen.add(hit.id);
    }
  }
  return kept;
};

/** Check meaning and exact hits against both the searched version and
 * the current one. Only the reader's own candidates are considered. */
const companyChunks = (
  sql: SqlStorage,
  company: Reader,
  search: Search,
  hits: readonly { row: number }[]
): Set<number> => {
  if (hits.length === 0) {
    return new Set();
  }
  const { scope, bindings } = scopeOf(search, 4);
  const rows = sql.exec<{ row: number }>(
    `WITH ${readableSql}
     SELECT chunks.row AS row FROM json_each(?1) AS hit
     CROSS JOIN chunks ON chunks.row = hit.value${scope}`,
    JSON.stringify(hits.map(({ row }) => row)),
    company.person,
    JSON.stringify(company.groups),
    ...bindings
  );
  return new Set(rows.toArray().map(({ row }) => row));
};

const literalTerms = (text: string, terms: Terms) => {
  const words = new Set(sequenceOf(text));
  return terms.telling.filter(({ word }) => words.has(word));
};

// A direct stem is evidence in either direction, even when inflection
// changes the spelling. When both forms were reduced, also require a
// common written root: the shared stem or one of the two words itself.
const supports = (term: Word, word: Word) =>
  term.word === word.word ||
  term.stems.includes(word.word) ||
  word.stems.includes(term.word) ||
  term.stems.some(
    (stem) =>
      word.stems.includes(stem) &&
      [term.word, word.word, stem].some(
        (root) => term.word.includes(root) && word.word.includes(root)
      )
  );

// Only words outside the query can provide a second signal. Ignore short
// roots that collide easily across languages and never expand recursively.
const relatedPassages = (
  found: Finding,
  terms: Terms,
  anchors: Finding["words"],
  singles: readonly { row: number; text: string }[],
  strong: Set<number>,
  memo: WordMemo
) => {
  // Judge the original word before expanding it. A stop word can produce
  // a telling stem and a query inflection can have other stems of its own.
  const asked = matchesAny(terms.telling);
  const context = (text: string) =>
    wordsOf(text, memo)
      .filter(
        (word) => word.word.length >= 5 && isTelling(word.word) && !asked(word)
      )
      .flatMap(({ word, stems }) => [
        word,
        ...stems.filter((stem) => stem.length >= 5 && isTelling(stem)),
      ]);
  const related = new Set(anchors.flatMap((hit) => context(hit.text)));
  for (const hit of singles) {
    if (
      !strong.has(hit.row) &&
      context(hit.text).some((word) => related.has(word))
    ) {
      strong.add(hit.row);
    }
  }
  // With only phrasing in common require all the stop words and a
  // separate word repeated both here and in a strong passage.
  const phrasing = found.stopWords.filter(
    (hit) => hit.stops >= 2 && hit.stops === terms.stops.length
  );
  if (phrasing.length === 0) {
    return;
  }
  const repeated = (text: string) => {
    const seen = new Set<string>();
    return sequenceOf(text).filter((word) => {
      if (seen.has(word)) {
        return related.has(word);
      }
      seen.add(word);
      return false;
    });
  };
  const shared = new Set(anchors.flatMap((hit) => repeated(hit.text)));
  for (const hit of phrasing) {
    if (repeated(hit.text).some((word) => shared.has(word))) {
      strong.add(hit.row);
    }
  }
};

const strongPassages = (
  found: Finding,
  terms: Terms,
  exact: Finding["exact"],
  common: Finding["words"],
  checked: readonly string[] | undefined,
  minimum: number
) => {
  const strong = new Set(exact.map(({ row }) => row));
  for (const { row, score } of found.meaning) {
    if (score >= 0.5) {
      strong.add(row);
    }
  }
  const stable = (hit: OrderedPassage) =>
    checked === undefined ||
    !checked.some((prefix) => hit.source.startsWith(prefix));
  const open = new Set(common.map((hit) => hit.row));
  const memo: WordMemo = new Map();
  const top = found.words.find(stable);
  const lead = top && open.has(top.row) ? top : undefined;
  const leading = lead ? literalTerms(lead.text, terms) : [];
  const covered = (literal: Terms["telling"]) =>
    literal.length === 2 &&
    terms.telling.length > 2 &&
    literal.every((term) => leading.includes(term));
  const supported = (hit: Finding["words"][number]) => {
    // When the company already matches the phrasing, distinguish a
    // bare mention from an answer that also fits the question.
    if (hit.words === 1) {
      return (
        hit.stops > 0 ||
        !common.some(
          (other) => stable(other) && other.stops > 0 && other.exact > 0
        )
      );
    }
    if (hit.words !== 2 || terms.telling.length <= 2) {
      return true;
    }
    if (hit.exact === 2) {
      return !covered(literalTerms(hit.text, terms));
    }
    const words = wordsOf(hit.text, memo);
    return (
      terms.telling.filter((term) => words.some((word) => supports(term, word)))
        .length >= 2
    );
  };
  const singles: { row: number; text: string }[] = [];
  for (const hit of found.words) {
    if (open.has(hit.row) || strong.has(hit.row)) {
      continue;
    }
    if (hit.words < minimum) {
      singles.push(hit);
    } else if (supported(hit)) {
      strong.add(hit.row);
    }
  }
  // The lexical list is capped. A passage found only by meaning can
  // still supply several literal terms, or one needing corroboration.
  for (const hit of found.meaning) {
    if (strong.has(hit.row) || found.words.some(({ row }) => row === hit.row)) {
      continue;
    }
    const literal = literalTerms(hit.text, terms);
    if (literal.length >= 2 && !covered(literal)) {
      strong.add(hit.row);
    } else if (literal.length === 1) {
      singles.push(hit);
    }
  }
  // A source awaiting a host check cannot corroborate another one.
  const anchors = found.words.filter(
    (hit) => stable(hit) && strong.has(hit.row) && !open.has(hit.row)
  );
  if (anchors.length > 0) {
    relatedPassages(found, terms, anchors, singles, strong, memo);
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
  checked: readonly string[] | undefined,
  minimum: number
) => {
  const open = companyChunks(sql, company, search, [
    ...found.meaning,
    ...found.exact,
  ]);
  // A restricted candidate can also displace an open one past a part's
  // cap. Refill from the same snapshot only where that can happen.
  const refill =
    found.capped.length === 0
      ? undefined
      : byExact(sql, exacts, company, search, checked);
  const exact: Finding["exact"] = found.exact.flatMap((hit) => {
    if (open.has(hit.row)) {
      return refill ? [] : [hit];
    }
    const parts = foundIn(hit.text, exacts, hit.parts);
    return parts.length === 0 ? [] : [{ ...hit, parts, restricted: true }];
  });
  if (refill) {
    exact.push(...refill.exact);
  }
  const common =
    found.words.length + found.stopWords.length === 0
      ? found
      : byWords(sql, terms, company, search, checked);
  const strong = strongPassages(
    found,
    terms,
    exact,
    common.words,
    checked,
    minimum
  );
  const admitted = <T extends { row: number }>(
    hits: T[],
    shared: T[],
    limit: number
  ) => {
    const rows = new Set(shared.map(({ row }) => row));
    const kept = hits.filter(({ row }) => rows.has(row) || strong.has(row));
    const seen = new Set(kept.map(({ row }) => row));
    return [...kept, ...shared.filter(({ row }) => !seen.has(row))].slice(
      0,
      limit
    );
  };
  const words = admitted(found.words, common.words, recallLimit);
  return {
    words,
    stopWords: admitted(
      found.stopWords,
      common.stopWords,
      recallLimit - words.length
    ),
    terms: common.terms,
    checkedTerms: common.checkedTerms,
    exact,
    capped: refill?.capped ?? [],
    meaning: found.meaning.filter(
      ({ row }) => open.has(row) || strong.has(row)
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
    reader,
    asOf,
    meaning,
    used,
    only,
    links,
    checked,
    companyGroups,
  }: FindRequest,
  way: WayRunner,
  withheld?: ReadonlySet<string>
): Finding => {
  const withMemories = only !== "passages";
  const withPassages = only !== "memories";
  const exacts = withPassages ? exactsOf(question) : [];
  const terms = termsOf(question);
  const search = {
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
  const memoriesAt = withMemories ? (asOf?.getTime() ?? readMoment(sql)) : 0;
  const usedAt = used ?? new Map<string, number>();
  const empty = { words: [], stopWords: [], terms: [], checkedTerms: [] };
  const {
    memoryWords,
    ...words
  }: Pick<Finding, "words" | "stopWords" | "terms" | "checkedTerms"> & {
    memoryWords: Reached[];
  } =
    terms.telling.length === 0
      ? { ...empty, memoryWords: [] }
      : way("words", () => ({
          ...(withPassages
            ? byWords(sql, terms, reader, search, checked)
            : empty),
          memoryWords: withMemories
            ? memoriesByTheirWords(sql, {
                question,
                reader,
                at: memoriesAt,
                used: usedAt,
              })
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
          reader,
          at: memoriesAt,
          used: usedAt,
          links,
          words: memoryWords,
          withPassages,
        },
        way
      )
    : { subjects: [], memories: { words: [], entities: [], rivals: [] } };
  const result = { ...words, ...exact, meaning: meant, ...found };
  if (companyGroups === undefined) {
    return result;
  }
  const held = new Set(reader.groups);
  const company = {
    person: null,
    groups: companyGroups.filter((group) => held.has(group)),
  };
  const minimum = Math.min(2, terms.telling.length);
  const companyEntities = () =>
    findMemories(
      sql,
      {
        question,
        reader: company,
        at: memoriesAt,
        used: usedAt,
        links: undefined,
        words: [],
        withPassages: false,
      },
      (_name, read) => read()
    ).memories.entities;
  return {
    ...found,
    companyCoverage: true,
    ...automaticPassages(
      sql,
      result,
      company,
      terms,
      exacts,
      search,
      checked,
      minimum
    ),
    memories: automaticMemories(
      sql,
      result,
      company,
      minimum,
      memoriesAt,
      companyEntities
    ),
  };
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
