import { vectorModelNameOf } from "@grasp-os/brain-next/contract";
import type { VectorsToPut } from "@grasp-os/brain-next/contract";
import { env } from "cloudflare:workers";

import type { SourceRef } from "../src/brain-next.ts";
import { embedderModel, questionVectorOf } from "../src/embedder.ts";

/** A store that keeps vectors: the shared one or a person's own, as a stub or through the contract. */
interface VectorStore {
  putVectors: (request: VectorsToPut) => Promise<unknown>;
}

// Vectors a test chooses for passages. Core's tests run the embed
// package's untrained test model, whose scores mean nothing: what it
// makes of two texts can fall either side of the floor recall finds by
// meaning above. A test that needs a passage found by meaning, or not,
// gives it a vector of its own before the Brain's queue embeds it.

/** Most times `questionVectorIn` asks the question embedder for a vector in time. */
const vectorAsksMost = 5;

/** The vector core's question embedder gives `question`, asked until it answers in time. */
export const questionVectorIn = async (question: string): Promise<number[]> => {
  for (let ask = 0; ask < vectorAsksMost; ask += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one ask after another
    const embedded = await questionVectorOf(env, question);
    if (embedded.kind === "vector") {
      return embedded.vector;
    }
  }
  throw new Error("The question embedder never answered in time");
};

/**
 * Gives the first passage of `source`'s `version` in `store` `vector`, by
 * the model core runs, before the Brain's queue embeds it: recall then
 * finds it by meaning as that vector says.
 */
export const putVector = async (
  store: VectorStore,
  { producer, id }: SourceRef,
  version: number,
  vector: readonly number[]
): Promise<void> => {
  await store.putVectors({
    model: {
      name: vectorModelNameOf(await embedderModel()),
      centre: vector.map(() => 0),
    },
    vectors: [
      {
        chunk: { source: `${producer}:${id}`, version, position: 0 },
        vector: [...vector],
      },
    ],
  });
};

/**
 * Gives a passage the vector of `question` itself (`putVector`): what it
 * means is exactly what the question means, the nearest there is.
 */
export const meantAs = async (
  store: VectorStore,
  source: SourceRef,
  version: number,
  question: string
): Promise<void> => {
  await putVector(store, source, version, await questionVectorIn(question));
};

/**
 * Halfway between two unit vectors, as long as either: nearer each than
 * the other is to it, and past the floor for both unless they point
 * nearly opposite ways.
 */
export const between = (
  a: readonly number[],
  b: readonly number[]
): number[] => {
  const sum = a.map((value, at) => value + (b[at] ?? 0));
  const length = Math.hypot(...sum);
  return sum.map((value) => value / length);
};
