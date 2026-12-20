import { createHash } from "node:crypto";

import type { Reader, VectorModel } from "./contract.ts";
import { unerasedSql } from "./memory-access.ts";
import { readableSql } from "./reader-sets.ts";
import {
  bitsOf,
  cosineOf,
  distanceOf,
  fineOf,
  modelOf,
  nearestOf,
  offer,
  rescoreCandidates,
  storedModel,
} from "./vectors.ts";

// Smaller than a passage block so deleting even one report can repack
// its survivors in the erasure transaction. No stale slot or file survives.
export const memoryBlockSize = 128;

const packTail = (sql: SqlStorage, model: number, readers: number) => {
  const rows = sql
    .exec<{ memory: number; bits: ArrayBuffer }>(
      `SELECT memory,bits FROM memory_vector_codes
   WHERE model=? AND reader_set=? AND block IS NULL LIMIT ?`,
      model,
      readers,
      memoryBlockSize
    )
    .toArray();
  const [first] = rows;
  if (!first || rows.length < memoryBlockSize) {
    return;
  }
  const bits = new Uint8Array(first.bits.byteLength * rows.length);
  const ids = Float64Array.from(rows, ({ memory }) => memory);
  for (const [index, row] of rows.entries()) {
    bits.set(new Uint8Array(row.bits), index * first.bits.byteLength);
  }
  const { id } = sql
    .exec<{ id: number }>(
      "INSERT INTO memory_vector_blocks(model,reader_set,memories,bits) VALUES(?,?,?,?) RETURNING id",
      model,
      readers,
      ids.buffer,
      bits.buffer
    )
    .one();
  sql.exec(
    "UPDATE memory_vector_codes SET block=? WHERE model=? AND memory IN (SELECT value FROM json_each(?))",
    id,
    model,
    JSON.stringify([...ids])
  );
};

export const removeMemoryVectors = (sql: SqlStorage, listed: string) => {
  const blocks = new Set<number>();
  for (const { block } of sql.exec<{ block: number | null }>(
    "DELETE FROM memory_vector_codes WHERE memory IN (SELECT value FROM json_each(?)) RETURNING block",
    listed
  )) {
    if (block !== null) {
      blocks.add(block);
    }
  }
  for (const block of blocks) {
    sql.exec("UPDATE memory_vector_codes SET block=NULL WHERE block=?", block);
    const { model, reader_set } = sql
      .exec<{ model: number; reader_set: number }>(
        "DELETE FROM memory_vector_blocks WHERE id=? RETURNING model,reader_set",
        block
      )
      .one();
    packTail(sql, model, reader_set);
  }
};

interface Statement extends Record<string, SqlStorageValue> {
  row: number;
  reader_set: number;
  statement: string;
  source: string | null;
}
const held = `m.retired_at IS NULL AND ${unerasedSql("m")}
 AND (m.source IS NULL OR EXISTS (SELECT 1 FROM source_versions v
 WHERE v.source=m.source AND v.version=m.version AND v.row NOT IN (SELECT version_row FROM erasing_versions)))`;

export const statementsFor = (
  sql: SqlStorage,
  after: number,
  last: number,
  name: string,
  limit: number
) =>
  sql
    .exec<Statement>(
      `SELECT m.row,r.id AS reader_set,m.statement,m.source
 FROM memories m CROSS JOIN reader_sets r ON r.key=m.readers
 WHERE m.row>? AND m.row<=? AND ${held}
 AND NOT EXISTS (SELECT 1 FROM memory_vector_codes c WHERE c.memory=m.row
 AND c.model=(SELECT id FROM vector_models WHERE name=?)) ORDER BY m.row LIMIT ?`,
      after,
      last,
      name,
      limit
    )
    .toArray()
    .map((row) => {
      const hash = createHash("sha256").update(row.statement).digest("hex");
      return { ...row, hash, key: `${row.reader_set}:${hash}` };
    });

type Pending = ReturnType<typeof statementsFor>[number];
export interface Code extends Record<string, SqlStorageValue> {
  bits: ArrayBuffer;
  fine: ArrayBuffer;
  inverse_length: number;
}
export const reusableCode = (sql: SqlStorage, name: string, row: Pending) =>
  sql
    .exec<Code>(
      `SELECT bits,fine,inverse_length FROM memory_vector_codes WHERE
 model=(SELECT id FROM vector_models WHERE name=?) AND reader_set=? AND hash=? LIMIT 1`,
      name,
      row.reader_set,
      row.hash
    )
    .toArray()[0];

// Rows are immutable and AUTOINCREMENT. Repeat all liveness checks
// after the embedder yields, in the same transaction as the insert.
export const putMemoryCodes = (
  sql: SqlStorage,
  model: VectorModel,
  rows: Pending[],
  codes: ReadonlyMap<string, Code | number[]>
) => {
  const { id, centre } = modelOf(sql, model);
  const groups = new Set<number>();
  for (const row of rows) {
    const code = codes.get(row.key);
    if (!code) {
      continue;
    }
    let stored: Code;
    if (Array.isArray(code)) {
      const fine = fineOf(code);
      stored = {
        bits: bitsOf(code, centre).buffer,
        fine: fine.fine.buffer,
        inverse_length: fine.inverseLength,
      };
    } else {
      stored = code;
    }
    sql.exec(
      `INSERT OR IGNORE INTO memory_vector_codes(memory,model,reader_set,hash,bits,fine,inverse_length)
   SELECT m.row,?,r.id,?,?,?,? FROM memories m JOIN reader_sets r ON r.key=m.readers
   WHERE m.row=? AND r.id=? AND ${held}`,
      id,
      row.hash,
      stored.bits,
      stored.fine,
      stored.inverse_length,
      row.row,
      row.reader_set
    );
    groups.add(row.reader_set);
  }
  for (const readers of groups) {
    packTail(sql, id, readers);
  }
};

// A source may narrow without changing a memory's own reader set.
// Judge in fixed windows (320 KiB of ids, distances and sort positions).
// A rejected report never consumes a place or forces a second index scan.
const scanWindow = 16_384;
export const nearestMemories = <
  T extends { row: number; restricted?: SqlStorageValue },
>(
  sql: SqlStorage,
  reader: Reader,
  name: string,
  vector: readonly number[],
  automatic: boolean,
  eligible: (rows: number[]) => T[]
): T[] => {
  const model = storedModel(sql, name);
  // Like nearChunks, a different model shape answers by words alone.
  if (!model || model.centre.length !== vector.length) {
    return [];
  }
  const bindings = [model.id, reader.person, JSON.stringify(reader.groups)];
  const query = bitsOf(vector, model.centre);
  // Keep the reader's nearest reports and a company reserve. A public
  // reader set alone is insufficient: a narrowed source or a restricted
  // rival can still rule a report out of the reserve.
  const shortlist = () => {
    const nearest = nearestOf(rescoreCandidates);
    const current = new Map<number, T>();
    const competitive = (id: number, distance: number) =>
      nearest.count < rescoreCandidates ||
      distance < (nearest.distances[0] ?? 0) ||
      (distance === nearest.distances[0] && id < (nearest.chunks[0] ?? 0));
    const keep = (hit: T, distance: number) => {
      if (!competitive(hit.row, distance)) {
        return;
      }
      if (nearest.count === rescoreCandidates) {
        current.delete(nearest.chunks[0] ?? 0);
      }
      offer(nearest, distance, hit.row);
      current.set(hit.row, hit);
    };
    return { competitive, keep, current };
  };
  const ranked = shortlist();
  const common = automatic ? shortlist() : undefined;
  const ids = new Float64Array(scanWindow);
  const distances = new Uint32Array(scanWindow);
  const order = new Uint32Array(scanWindow);
  let count = 0;
  const possible = (id: number, distance: number) =>
    ranked.competitive(id, distance) ||
    common?.competitive(id, distance) === true;
  const judge = () => {
    const sorted = order
      .subarray(0, count)
      .toSorted(
        (a, b) =>
          (distances[a] ?? 0) - (distances[b] ?? 0) ||
          (ids[a] ?? 0) - (ids[b] ?? 0)
      );
    for (let start = 0; start < count; start += rescoreCandidates) {
      const page = new Map<number, number>();
      for (const slot of sorted.subarray(start, start + rescoreCandidates)) {
        const id = ids[slot] ?? 0;
        const distance = distances[slot] ?? 0;
        if (!possible(id, distance)) {
          break;
        }
        page.set(id, distance);
      }
      if (!page.size) {
        break;
      }
      for (const hit of eligible([...page.keys()])) {
        const distance = page.get(hit.row);
        if (distance !== undefined) {
          ranked.keep(hit, distance);
          if (hit.restricted !== 1) {
            common?.keep(hit, distance);
          }
        }
      }
    }
    count = 0;
  };
  const consider = (memory: number, bits: Uint32Array, offset: number) => {
    const distance = distanceOf(query, bits, offset);
    if (possible(memory, distance)) {
      ids[count] = memory;
      distances[count] = distance;
      order[count] = count;
      count += 1;
      if (count === scanWindow) {
        judge();
      }
    }
  };
  for (const block of sql.exec<{ memories: ArrayBuffer; bits: ArrayBuffer }>(
    `WITH ${readableSql}
 SELECT b.memories,b.bits FROM readable CROSS JOIN memory_vector_blocks b INDEXED BY memory_vector_blocks_group_idx
 ON b.model=?1 AND b.reader_set=readable.reader_set`,
    ...bindings
  )) {
    const bits = new Uint32Array(block.bits);
    for (const [i, memory] of new Float64Array(block.memories).entries()) {
      consider(memory, bits, i * query.length);
    }
  }
  for (const code of sql.exec<{ memory: number; bits: ArrayBuffer }>(
    `WITH ${readableSql}
 SELECT c.memory,c.bits FROM readable CROSS JOIN memory_vector_codes c INDEXED BY memory_vector_codes_group_idx
 ON c.model=?1 AND c.reader_set=readable.reader_set AND c.block IS NULL`,
    ...bindings
  )) {
    consider(code.memory, new Uint32Array(code.bits), 0);
  }
  if (count) {
    judge();
  }
  for (const [id, hit] of common?.current ?? []) {
    ranked.current.set(id, hit);
  }
  return [...ranked.current.values()];
};

export const memoryScores = (
  sql: SqlStorage,
  name: string,
  vector: readonly number[],
  rows: number[]
) => {
  const asked = fineOf(vector);
  const scores = new Map<number, number>();
  for (const code of sql.exec<{
    memory: number;
    fine: ArrayBuffer;
    inverse_length: number;
  }>(
    `SELECT memory,fine,inverse_length FROM memory_vector_codes
 WHERE memory IN (SELECT value FROM json_each(?)) AND model=(SELECT id FROM vector_models WHERE name=?)`,
    JSON.stringify(rows),
    name
  )) {
    scores.set(
      code.memory,
      cosineOf(asked, {
        fine: new Int8Array(code.fine),
        inverseLength: code.inverse_length,
      })
    );
  }
  return scores;
};
