// Vectors in a store, as its own work leaves and reads them (vectors.ts):
// a test that needs a passage near a question puts its vector there
// itself, with no model to ask.
import type { FoundChunk, Reader } from "@grasp-os/brain/contract";
import { runInDurableObject } from "cloudflare:test";

import { nearChunks, putVectors, repackVectors } from "../src/vectors.ts";
import type { VectorsToPut } from "../src/vectors.ts";

export { blockSize, rescoreCandidates } from "../src/vectors.ts";

/** Most vectors kept in one transaction. */
const vectorsPerPut = 256;

/**
 * Keeps `vectors` of current chunks as their codes in `store`, as its
 * queue does once it embedded them.
 */
export const putVectorsIn = async (
  store: DurableObjectStub,
  { model, vectors }: VectorsToPut
): Promise<void> => {
  await runInDurableObject(store, (_instance, { storage }) => {
    for (let start = 0; start < vectors.length; start += vectorsPerPut) {
      storage.transactionSync(() => {
        putVectors(storage.sql, {
          model,
          vectors: vectors.slice(start, start + vectorsPerPut),
        });
      });
    }
  });
};

/** A search by meaning alone, with no floor. */
interface NearestRequest {
  /** The model's name with its build (`vectorModelNameOf`). */
  model: string;
  vector: readonly number[];
  reader: Reader;
  limit: number;
}

/** What `nearestIn` finds, asked of a store's SQL from within. */
export const nearest = (
  sql: SqlStorage,
  { model, vector, reader, limit }: NearestRequest
): FoundChunk[] =>
  nearChunks(sql, model, vector, reader, limit, -1).map(
    ({ source, version, position, score }) => ({
      source,
      version,
      position,
      score,
    })
  );

/**
 * The chunks in `store` that `reader` may read nearest `vector`, as recall
 * finds them by meaning, for a `limit` past recall's own.
 */
export const nearestIn = async (
  store: DurableObjectStub,
  request: NearestRequest
): Promise<FoundChunk[]> =>
  await runInDurableObject(store, (_instance, { storage }) =>
    nearest(storage.sql, request)
  );

/** Repacks one block of `store` that holds removed codes: true when more are left. */
export const repackIn = async (store: DurableObjectStub): Promise<boolean> =>
  await runInDurableObject(
    store,
    (_instance, { storage }) =>
      storage.transactionSync(() => repackVectors(storage.sql)) === "more"
  );
