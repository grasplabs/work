/**
 * A question's vector, for recall: one text, from the question embedder
 * (`questionEmbedder`), within a deadline. Recall goes ahead without it
 * whatever happens, so this never throws: an embedder that breaks or
 * can't load its model, refuses the text, or answers past the deadline
 * gives no vector and why. The embedder is told when this caller gives
 * up, and skips the text if it gets to it later.
 * An embedder asleep that must load its model first (seconds) answers
 * past any deadline a question can wait: that question goes without, and
 * the load it started goes on, so the next question finds the model
 * loaded.
 */
import { withinTime } from "@grasp-os/shared/deadline";

import { questionEmbedder } from "./embedder.ts";
import type { Embedder } from "./embedder.ts";
import type { ModelIdentity } from "./model-files.ts";
import { EmbedderSlots } from "./slots.ts";

/**
 * A question's vector and the model and build that made it; or why there
 * is none: the deadline passed (`timed_out`), the embedder broke or has
 * no model to run (`failed`), or it can't embed this text (`refused`).
 * Nothing of the question or of the embedder's error.
 */
export type QuestionVector =
  | { kind: "vector"; model: ModelIdentity; vector: number[] }
  | { kind: "none"; reason: "timed_out" | "failed" | "refused" };

const timedOut: QuestionVector = { kind: "none", reason: "timed_out" };

/** `question`'s vector by `embedder`, within `timeoutMs` (above). */
export const embedQuestion = async (
  embedder: DurableObjectStub<Embedder>,
  question: string,
  { timeoutMs, keepWarmMs = 0 }: { timeoutMs: number; keepWarmMs?: number }
): Promise<QuestionVector> => {
  if (timeoutMs <= 0) {
    return timedOut;
  }
  // The embedder skips the text once this caller has given up, so a
  // question abandoned behind others or behind a load costs it nothing
  // more. By this isolate's clock: a skew of a few milliseconds between
  // machines moves when it gives up by as much.
  const giveUpAt = Date.now() + timeoutMs;
  try {
    const [result] = await withinTime(
      async () =>
        await embedder.embedMany([question], giveUpAt, { keepWarmMs }),
      timeoutMs
    );
    if (result?.kind === "embedded") {
      return {
        kind: "vector",
        model: result.model,
        vector: [...result.vector],
      };
    }
    // Deferred: the embedder got to it once this caller had given up.
    return {
      kind: "none",
      reason: result?.kind === "deferred" ? "timed_out" : "refused",
    };
  } catch (error) {
    return {
      kind: "none",
      reason:
        error instanceof DOMException && error.name === "TimeoutError"
          ? "timed_out"
          : "failed",
    };
  }
};

const questions = new EmbedderSlots(2);
export const questionSpillName = "questions-1";
// Only actual questions renew the hosted primary, with no clock RPCs
// or persistent activity records. The spill object can sleep immediately.
const questionIdleMs = 15 * 60_000;

/**
 * Only overlapping hosted questions try a second object. Allow a third
 * of the budget for it (a warm call normally takes 20 to 55 ms). If it
 * is cold, let its load continue and use the remaining time on the warm
 * primary. Neither a request nor its stub lives in the pool.
 */
export const embedQuestionWithPool = async (
  namespace: DurableObjectNamespace<Embedder>,
  question: string,
  { timeoutMs, sharedThread }: { timeoutMs: number; sharedThread: boolean }
): Promise<QuestionVector> => {
  if (timeoutMs <= 0) {
    return timedOut;
  }
  const deadline = Date.now() + timeoutMs;
  const primary = async () => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      return timedOut;
    }
    return await embedQuestion(questionEmbedder(namespace), question, {
      timeoutMs: remaining,
      keepWarmMs: sharedThread ? 0 : questionIdleMs,
    });
  };
  if (sharedThread) {
    return await primary();
  }
  const spillMs = Math.floor(timeoutMs / 3);
  if (spillMs <= 0) {
    return await questions.run(primary, 1);
  }
  const answer = await questions.run(async (slot) => {
    if (slot === 0) {
      return await primary();
    }
    const result = await embedQuestion(
      namespace.getByName(questionSpillName),
      question,
      {
        timeoutMs: spillMs,
      }
    );
    if (
      result.kind === "vector" ||
      result.reason === "refused" ||
      Date.now() >= deadline
    ) {
      return result;
    }
    return null;
  });
  // Release the spill slot and count the fallback against the primary.
  return answer ?? (await questions.run(primary, 1));
};
