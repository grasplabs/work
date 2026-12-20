import { z } from "zod";

import { daysIn, monthDayOf } from "./dates.ts";
import { indexedOf } from "./words.ts";
import type { WordMemo } from "./words.ts";
/**
 * Writes the days the chunk at `row` mentions to `chunk_days`, in the
 * caller's transaction (`indexWords`).
 */
const indexDays = (sql: SqlStorage, row: number, text: string): void => {
  for (const day of daysIn(text)) {
    sql.exec(
      "INSERT INTO chunk_days (chunk, month_day, year) VALUES (?, ?, ?)",
      row,
      monthDayOf(day),
      day.year
    );
  }
};
/**
 * Indexes the words of the chunk at `row`, in the caller's transaction,
 * and the days it mentions (`indexDays`). `memo` keeps the words
 * of the add's other chunks.
 */
export const indexWords = (
  sql: SqlStorage,
  row: number,
  text: string,
  memo: WordMemo,
  context = ""
): void => {
  const body = indexedOf(text, memo);
  const prefix = context ? indexedOf(context, memo) : undefined;
  sql.exec(
    "INSERT INTO chunk_words (rowid, text, context) VALUES (?, ?, ?)",
    row,
    body.words,
    prefix?.words ?? ""
  );
  sql.exec(
    "INSERT INTO chunk_stems (rowid, stems, context) VALUES (?, ?, ?)",
    row,
    body.stems,
    prefix?.stems ?? ""
  );
  indexDays(sql, row, text);
};

/**
 * The number of the rules by which words are indexed: bump it whenever
 * folding, the word pattern, the stemmers (a Snowball upgrade) or what the
 * indexes hold of a chunk change, and every store rebuilds its word
 * indexes from its chunks' text (`reindexWords`). The stop words are read
 * from the question alone, so changing them needs no bump. 1: words folded
 * without the primary letters, no stems; 2: stems (GRA-1725). The days a
 * chunk mentions (`chunk_days`, dates.ts) are rebuilt with them, so a
 * change to how dates are read bumps it too; their arrival did not
 * (GRA-1798): a bump clears every source's judged quotes for the catch-up
 * to judge again (catch-up.ts), a cost a new index beside the others need
 * not pay, so chunks added before it mention no day until the next
 * rebuild and are found by their words alone, as before. A store's
 * number is 0 when its indexes were made anew and empty (migration 0006,
 * GRA-1729), so it rebuilds them whatever the rules.
 */
export const wordsVersion = 2;

/**
 * Most chunks a tick re-indexes while a store's word indexes are behind
 * (`reindexWords`), in one transaction, before its queue: the store's
 * `work`. Measured in workerd on this machine on full-size chunks (1,930
 * characters, every word different, the most stemming a chunk asks): 171
 * to 202 ms a tick for 200, about 1 ms a chunk; prose, whose words repeat,
 * costs less. A store of 100,000 chunks rebuilds in 500 ticks, some eight
 * hours at a tick a minute, while the queue runs every tick.
 */
export const reindexPerTick = 200;

/**
 * Indexes the words of the memory at `row`, its statement, in the
 * caller's transaction, as a chunk's (`indexWords`): in `memory_words`
 * and `memory_stems` (migration 0008).
 */
export const indexMemoryWords = (
  sql: SqlStorage,
  row: number,
  statement: string,
  memo: WordMemo
): void => {
  const { words, stems } = indexedOf(statement, memo);
  sql.exec("INSERT INTO memory_words (rowid, text) VALUES (?, ?)", row, words);
  sql.exec("INSERT INTO memory_stems (rowid, stems) VALUES (?, ?)", row, stems);
};

const skillTerms = z.array(z.string());

/** Both a new card and a word rebuild use the same stored metadata. */
export const indexSkillWords = (sql: SqlStorage, row: number): void => {
  const card = sql
    .exec<{
      title: string;
      summary: string;
      triggers: string;
      tags: string;
      tools: string;
    }>(
      "SELECT title, summary, triggers, tags, tools FROM skill_cards WHERE version_row = ?",
      row
    )
    .one();
  const fields = [card.triggers, card.tags, card.tools].flatMap((field) =>
    skillTerms.parse(JSON.parse(field))
  );
  const { words, stems } = indexedOf(
    [card.title, card.summary, ...fields].join(" ")
  );
  sql.exec(
    "INSERT INTO skill_words (rowid, terms) VALUES (?, ?)",
    row,
    `${words} ${stems}`
  );
};

/**
 * Marks the store's word indexes as built by the current rules when it
 * holds no chunks, memories or skill cards: nothing to rebuild. Run as the store
 * starts: a new store's migrations leave its rules number 0 (migration
 * 0006), and an empty store has nothing to rebuild after a change of
 * `wordsVersion` either.
 */
export const markWordsCurrentIfEmpty = (sql: SqlStorage): void => {
  sql.exec(
    `UPDATE word_index SET version = ?1, target = ?1, cursor = 0, memory_cursor = 0, skill_cursor = 0
    WHERE id = 1 AND version <> ?1 AND NOT EXISTS (SELECT 1 FROM chunks)
      AND NOT EXISTS (SELECT 1 FROM memories) AND NOT EXISTS (SELECT 1 FROM skill_cards)`,
    wordsVersion
  );
};

/**
 * The next `limit` memories after `cursor` re-indexed (`indexMemoryWords`):
 * the last one's row, or null past the last memory.
 */
const reindexMemories = (
  sql: SqlStorage,
  cursor: number,
  limit: number
): number | null => {
  const batch = sql
    .exec<{ row: number; statement: string }>(
      "SELECT row, statement FROM memories WHERE row > ? ORDER BY row LIMIT ?",
      cursor,
      limit
    )
    .toArray();
  const memo: WordMemo = new Map();
  for (const { row, statement } of batch) {
    sql.exec("DELETE FROM memory_words WHERE rowid = ?", row);
    sql.exec("DELETE FROM memory_stems WHERE rowid = ?", row);
    indexMemoryWords(sql, row, statement, memo);
  }
  const last = batch.at(-1);
  return last === undefined || batch.length < limit ? null : last.row;
};

/**
 * Rebuilds the word indexes of the next `limit` chunks, in chunk order
 * from where the last batch stopped, when the store's are behind the
 * current rules: each chunk's rows in both indexes deleted and written
 * again from its text, then the place reached saved. Run it in one
 * transaction, so a stop at any point leaves each chunk's rows whole, by
 * the old rules or the new, and the next batch starts after the last one
 * written. Past the last chunk, the memories' word indexes the same way
 * (`memory_words`, `memory_stems`), then the skill cards, before marking the store current.
 * Answers whether more are left.
 *
 * Recall goes on meanwhile: a chunk not yet rebuilt answers by the rules
 * it was indexed by, so a word folded or stemmed otherwise now may miss it
 * until its turn; after migration 0006 made the indexes anew and empty
 * (rules number 0), a chunk is found by no word at all until the rebuild
 * reaches it, `reindexPerTick` (200) chunks a tick, so a store of 100,000
 * chunks is whole again after 500 ticks. New and changed sources are
 * indexed by the current rules
 * as they are added; one added during a rebuild may be rewritten once more
 * by it, the same.
 */
export const reindexWords = (
  sql: SqlStorage,
  limit: number = reindexPerTick
): boolean => {
  const state = sql
    .exec<{
      version: number;
      target: number;
      cursor: number;
      memory_cursor: number;
      skill_cursor: number;
    }>(
      "SELECT version, target, cursor, memory_cursor, skill_cursor FROM word_index WHERE id = 1"
    )
    .one();
  if (state.version === wordsVersion) {
    return false;
  }
  // A rebuild to other rules than these starts over. The chunks first;
  // past the last one (`cursor` -1), the memories, by `memory_cursor`.
  const again = state.target === wordsVersion;
  const cursor = again ? state.cursor : 0;
  const memoryCursor = again ? state.memory_cursor : 0;
  if (!again) {
    // Quotes were judged by the rules before (quotes.ts): no source's
    // judgment counts until it is judged by these, from its first memory
    // (a pass of the catch-up under way starts over: catch-up.ts).
    sql.exec(
      "UPDATE current_versions SET judged_row = NULL WHERE judged_row IS NOT NULL"
    );
    sql.exec("DELETE FROM memory_judging_places");
  }
  if (cursor >= 0) {
    const batch = sql
      .exec<{ row: number; text: string; context: string }>(
        "SELECT row, text, context FROM chunks WHERE row > ? ORDER BY row LIMIT ?",
        cursor,
        limit
      )
      .toArray();
    const memo: WordMemo = new Map();
    for (const { row, text, context } of batch) {
      sql.exec("DELETE FROM chunk_words WHERE rowid = ?", row);
      sql.exec("DELETE FROM chunk_stems WHERE rowid = ?", row);
      sql.exec("DELETE FROM chunk_days WHERE chunk = ?", row);
      indexWords(sql, row, text, memo, context);
    }
    const last = batch.at(-1);
    if (last !== undefined && batch.length === limit) {
      sql.exec(
        "UPDATE word_index SET target = ?, cursor = ?, memory_cursor = 0, skill_cursor = 0 WHERE id = 1",
        wordsVersion,
        last.row
      );
      return true;
    }
  }
  const reached =
    memoryCursor < 0 ? null : reindexMemories(sql, memoryCursor, limit);
  if (reached !== null) {
    sql.exec(
      "UPDATE word_index SET target = ?, cursor = -1, memory_cursor = ?, skill_cursor = 0 WHERE id = 1",
      wordsVersion,
      reached
    );
    return true;
  }
  const cards = sql
    .exec<{ version_row: number }>(
      "SELECT version_row FROM skill_cards WHERE title IS NOT NULL AND version_row > ? ORDER BY version_row LIMIT ?",
      again ? state.skill_cursor : 0,
      limit
    )
    .toArray();
  for (const { version_row: row } of cards) {
    sql.exec("DELETE FROM skill_words WHERE rowid = ?", row);
    indexSkillWords(sql, row);
  }
  const last = cards.at(-1);
  if (last && cards.length === limit) {
    sql.exec(
      "UPDATE word_index SET target = ?, cursor = -1, memory_cursor = -1, skill_cursor = ? WHERE id = 1",
      wordsVersion,
      last.version_row
    );
    return true;
  }
  sql.exec(
    `UPDATE word_index SET version = ?1, target = ?1, cursor = 0, memory_cursor = 0, skill_cursor = 0
    WHERE id = 1`,
    wordsVersion
  );
  return false;
};

/** Whether the word indexes are behind the current rules: a rebuild under way. */
export const wordsRebuilding = (sql: SqlStorage): boolean =>
  sql
    .exec<{ behind: number }>(
      "SELECT version <> ? AS behind FROM word_index WHERE id = 1",
      wordsVersion
    )
    .one().behind === 1;

/**
 * Starts a rebuild of the word indexes from the first chunk, when none is
 * under way: their rules marked as none (0), so the tick rebuilds them a
 * batch at a time (`reindexWords`), by the current rules, while recall
 * goes on with each chunk's rows as they are until its turn. One under
 * way goes on as it is. Answers whether it started one.
 */
export const startWordsRebuild = (sql: SqlStorage): boolean => {
  const started = sql.exec(
    "UPDATE word_index SET version = 0, target = 0, cursor = 0, memory_cursor = 0, skill_cursor = 0 WHERE id = 1 AND version = ?",
    wordsVersion
  );
  started.toArray();
  return started.rowsWritten > 0;
};
