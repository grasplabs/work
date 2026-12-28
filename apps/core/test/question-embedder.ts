import { questionEmbedderOf } from "../src/models/embedder.ts";

/** `value`, as the binding it stands in for. */
const asBinding = (value: unknown): never =>
  // SAFETY: core reaches its question embedder by `jurisdiction` (unless
  // the env turns jurisdictions off) and `getByName`, and calls
  // `embedMany` alone (@grasp-os/embed/question).
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  value as never;

const questionBinding = (embedMany: () => Promise<unknown>) => {
  const namespace = {
    jurisdiction: () => namespace,
    getByName: () => ({ embedMany }),
  };
  return asBinding(namespace);
};

/** Compare two questions with the same semantic signal. Leave their words,
 * tool names, audience checks and every candidate vector untouched. */
export const withFixedMeaning = async (
  env: Env,
  question: string
): Promise<Env> => {
  const [result] = await questionEmbedderOf(env).embedMany([question]);
  if (result?.kind !== "embedded") {
    throw new Error("The shared question could not be embedded.");
  }
  return {
    ...env,
    EMBEDDER: questionBinding(async () => await Promise.resolve([result])),
  };
};

/**
 * Core's env with a question embedder that never answers: core's recall
 * then goes by words and exact parts alone, as it does whenever its
 * embedder fails (brain-meaning.test.ts tries that against a broken
 * embedder of the test model). For a test or a measurement whose recall
 * must not search by meaning: core's tests ship the embed package's
 * untrained test model, and a recall naming it also wakes the asker's own
 * store (packages/brain `#wakeForModel`), which then embeds its
 * passages with that model on its own alarm.
 */
export const withoutEmbedder = <T extends { EMBEDDER: unknown }>(
  env: T
): T => ({
  ...env,
  EMBEDDER: questionBinding(async () => {
    await Promise.resolve();
    throw new Error("No question embedder here");
  }),
});
