import { createHash } from "node:crypto";

import { markJudged } from "./catch-up.ts";
import type { NewMemory } from "./contract.ts";
import { stampWrite, unerasedSql } from "./memories.ts";

// The extraction mark ends earlier versions even when judgeVersion kept
// their quotes. Give surviving evidence the new basis in the same write.
// Never copy manual additions, confirmations, or a card's resolved aliases.
// Only the names and identifiers witnessed by this memory travel with it.

export const digestOf = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

// A completion receipt in the same journal as extraction's piece receipts.
// Only a digest of the drawing rules, even for an empty extraction. A
// restore without the receipt will read the next edited document whole.
const completionKey = (source: string, version: number) =>
  // Change keys from callers are UTF-8. Reserve a disjoint input for
  // this receipt so it can never collide with a caller-provided key.
  createHash("sha256")
    .update(Uint8Array.of(255))
    .update(JSON.stringify([source, version]))
    .digest("hex");

export const recordDrawing = (
  sql: SqlStorage,
  source: string,
  version: number,
  hash: string
): void => {
  sql.exec(
    `INSERT INTO memory_changes (key,hash,answer)
    VALUES (?, ?, '{"entities":{},"memories":[]}')`,
    completionKey(source, version),
    hash
  );
};

export const previousDrawing = (
  sql: SqlStorage,
  source: string,
  version: number
) =>
  sql
    .exec<{ file: string; readers: string; hash: string | null }>(
      `
    SELECT prior.file,r.key AS readers,receipt.hash
    FROM source_versions prior
    JOIN reader_sets r ON r.id=prior.reader_set
    JOIN memory_extractions mark ON mark.source=prior.source AND mark.version=prior.version AND mark.readers=r.key
    LEFT JOIN memory_changes receipt ON receipt.key=?3
    WHERE prior.source=?1 AND prior.version=?2
      AND NOT EXISTS (SELECT 1 FROM erasing_versions WHERE version_row=prior.row)`,
      source,
      version - 1,
      completionKey(source, version - 1)
    )
    .toArray()
    .at(0);

interface Basis {
  source: string;
  version: number;
  readers: string;
}

/** One fresh anchor per original anchor when the audience changes. A
 * null address is deliberately unshared, as for independent mentions in
 * remember.ts. No signature from a different audience can be reused. */
const anchorsFor = (sql: SqlStorage, sameReaders: boolean) => {
  const anchors = new Map<number, number>();
  return (original: number) => {
    if (sameReaders) {
      return original;
    }
    const existing = anchors.get(original);
    if (existing !== undefined) {
      return existing;
    }
    const { row } = sql
      .exec<{ row: number }>(
        `INSERT INTO entities(id,kind,apart,address)
      SELECT ?,kind,apart,NULL FROM entities WHERE row=? RETURNING row`,
        crypto.randomUUID(),
        original
      )
      .one();
    anchors.set(original, row);
    return row;
  };
};

const survivingSql = `FROM memories m
    JOIN source_versions v ON v.source=m.source AND v.version=m.version
    JOIN reader_sets r ON r.id=v.reader_set AND r.key=m.readers
    WHERE m.source=?1 AND m.version=?2 AND m.extractor IS NOT NULL
      AND m.retired_at IS NULL AND ${unerasedSql("m")}
      AND NOT EXISTS (SELECT 1 FROM memory_outs WHERE memory=m.row)`;

// A changed sentence may still contain the exact words behind an old
// fact. Bound the set by the proposal, streaming the surviving rows.
export const newFacts = (
  sql: SqlStorage,
  source: string,
  version: number,
  memories: NewMemory[]
): NewMemory[] => {
  if (!memories.length) {
    return [];
  }
  const keys = memories.map(
    ({ statement, basis, type, attribute, value, validUntil }) =>
      JSON.stringify([
        statement,
        basis.quote,
        type,
        attribute,
        value,
        validUntil,
      ])
  );
  const unseen = new Set(keys);
  for (const row of sql.exec<{
    statement: string;
    quote: string;
    type: string;
    attribute: string | null;
    value: string | null;
    valid_until: number | null;
  }>(
    `SELECT m.statement,m.quote,m.type,m.attribute,m.value,m.valid_until ${survivingSql}`,
    source,
    version - 1
  )) {
    unseen.delete(
      JSON.stringify([
        row.statement,
        row.quote,
        row.type,
        row.attribute,
        row.value,
        row.valid_until === null ? null : new Date(row.valid_until),
      ])
    );
  }
  return memories.filter((_, index) => unseen.has(keys[index] ?? ""));
};

export const copyMemories = (
  sql: SqlStorage,
  { source, version, readers }: Basis,
  at: number,
  sameReaders: boolean
): void => {
  const anchor = anchorsFor(sql, sameReaders);
  let first: number | undefined;
  let last: number | undefined;
  const rows = sql.exec<{ row: number; entity: number; object: number | null }>(
    `
    SELECT m.row,m.entity,m.object ${survivingSql}
    ORDER BY m.row`,
    source,
    version - 1
  );
  for (const memory of rows) {
    const entity = anchor(memory.entity);
    const object = memory.object === null ? null : anchor(memory.object);
    const { row } = sql
      .exec<{ row: number }>(
        `INSERT INTO memories(id,entity,attribute,object,value,value_key,
        one_value,type,statement,quote,source,version,subject,lineage,lineage_order,
        speaker,valid_from,valid_until,learned_at,readers,extractor)
      SELECT ?1,?2,attribute,?3,value,
        CASE WHEN ?3 IS NULL THEN value_key
          WHEN attribute IS NULL THEN substr(value_key,1,65)||(SELECT id FROM entities WHERE row=?3)
          ELSE (SELECT id FROM entities WHERE row=?3) END,
        one_value,type,statement,quote,source,?4,subject,lineage,?4,
        speaker,valid_from,valid_until,?5,?6,extractor
      FROM memories WHERE row=?7 RETURNING row`,
        crypto.randomUUID(),
        entity,
        object,
        version,
        at,
        readers,
        memory.row
      )
      .one();
    first ??= row;
    last = row;
    sql.exec(
      `INSERT INTO entity_names(entity,memory,type,value,folded)
      SELECT CASE entity WHEN ?1 THEN ?2 ELSE ?3 END,?4,type,value,folded
      FROM entity_names WHERE memory=?5 AND entity IN (?1,?6)`,
      memory.entity,
      entity,
      object,
      row,
      memory.row,
      memory.object
    );
    sql.exec(
      "INSERT INTO memory_words(rowid,text) SELECT ?,text FROM memory_words WHERE rowid=?",
      row,
      memory.row
    );
    sql.exec(
      "INSERT INTO memory_stems(rowid,stems) SELECT ?,stems FROM memory_stems WHERE rowid=?",
      row,
      memory.row
    );
  }
  if (first !== undefined && last !== undefined) {
    markJudged(sql, first, last);
  }
};

export const copyDrawing = (sql: SqlStorage, basis: Basis): boolean => {
  const { source, version, readers } = basis;
  const previous = previousDrawing(sql, source, version);
  if (!previous || previous.readers === readers) {
    return false;
  }
  const at = stampWrite(sql);
  copyMemories(sql, basis, at, false);
  sql.exec(
    `INSERT INTO memory_extractions(source,version,subject,lineage,at,readers)
    SELECT source,?,subject,lineage,?,? FROM memory_extractions
    WHERE source=? AND version=? AND readers=?`,
    version,
    at,
    readers,
    source,
    version - 1,
    previous.readers
  );
  if (previous.hash !== null) {
    recordDrawing(sql, source, version, previous.hash);
  }
  return true;
};
