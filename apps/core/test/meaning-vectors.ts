import { vectorModelNameOf } from "@grasp-os/brain/contract";
import type { Brain, VectorsToPut } from "@grasp-os/brain/contract";
import { env } from "cloudflare:workers";

import type { SourceRef } from "../src/brain/index.ts";
import { embedderModel, questionVectorOf } from "../src/models/embedder.ts";

/** A store that keeps vectors: the shared one or a person's own, as a stub or through the contract. */
interface VectorStore {
  putVectors: (request: VectorsToPut) => Promise<unknown>;
}

// Vectors a test chooses for passages. Core's tests run the embed
// package's untrained test model, whose scores mean nothing: which
// passages it puts nearest a question, and in what order, is chance. A
// test that needs a passage found by meaning, or ranked before another,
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

// Give the statements a chosen angle to the actual question vector. A
// quarter turn of each pair of coordinates gives an orthogonal unit vector.
export const embedStatements = async (
  store: Brain,
  question: string,
  scores: Map<string, number>
) => {
  const vector = await questionVectorIn(question);
  const embeddingModel = await embedderModel();
  const atScore = (score: number) =>
    vector.map((value, i) => {
      const other = i % 2 === 0 ? -(vector[i + 1] ?? 0) : (vector[i - 1] ?? 0);
      return value * score + other * Math.sqrt(1 - score * score);
    });
  await store.work({
    at: new Date(),
    ask: async () =>
      await Promise.resolve({ kind: "answer", text: "", model: "test" }),
    handOvers: {
      handOver: async (sources) =>
        await Promise.resolve(
          sources.map(() => ({ kind: "nothing" as const }))
        ),
    },
    contextTokens: null,
    embedders: {
      model: embeddingModel,
      embed: async ({ texts }) =>
        await Promise.resolve({
          kind: "vectors",
          model: embeddingModel,
          results: texts.map((text) => atScore(scores.get(text) ?? -1)),
        }),
    },
  });
};
