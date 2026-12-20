import { placeChunks } from "./chunk-blocks.ts";
import { chunksOf } from "./chunks.ts";
import type { Chunk } from "./chunks.ts";
import { hashOf } from "./files.ts";
import { indexWords } from "./word-index.ts";
import type { WordMemo } from "./words.ts";

export interface IndexedChunk extends Chunk {
  hash: string;
}

/** Vector reuse is by the exact input the queued embedder will read. */
export const prepareChunks = async (
  text: string,
  title?: string
): Promise<IndexedChunk[]> => {
  const encoder = new TextEncoder();
  return await Promise.all(
    chunksOf(text, title).map(async (chunk) => ({
      ...chunk,
      hash: await hashOf(encoder.encode(chunk.context + chunk.text)),
    }))
  );
};

/** Adds and restores write the same passages and indexes in their transaction. */
export const writeChunks = (
  sql: SqlStorage,
  version: number,
  readerSet: number,
  chunks: readonly IndexedChunk[]
): void => {
  const memo: WordMemo = new Map();
  const first = placeChunks(sql, readerSet, chunks.length);
  for (const [position, chunk] of chunks.entries()) {
    const row = first + position;
    sql.exec(
      `INSERT INTO chunks (row, version_row, position, text, context, hash)
      VALUES (?, ?, ?, ?, ?, ?)`,
      row,
      version,
      position,
      chunk.text,
      chunk.context,
      chunk.hash
    );
    indexWords(sql, row, chunk.text, memo, chunk.context);
  }
};
