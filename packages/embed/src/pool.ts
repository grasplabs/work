/**
 * The bulk embedders: a pool of `Embedder` objects that embed many
 * passages at once, apart from the question embedder (`questionEmbedder`),
 * so a first load never slows a question.
 *
 * A batch uses the least busy object in this isolate, first by number,
 * so a quiet deployment loads just one copy. Calls are of the
 * embedder's own size (`embedMany`: at most `maxTextsPerCall` texts; the
 * embedder defers what passes its tokens a call, and the next call takes
 * it). Each text gets:
 * - its vector;
 * - `unembeddable`: the embedder's own answer that it can't embed that
 *   text: it is too long, or not text; or its module failed on it
 *   (`kernel`: twice in one object, the second time on a fresh instance)
 *   and again in a second object, so that neither object's memory or
 *   state at the time explains it. Its neighbours in the call are
 *   embedded all the same;
 * - null: not embedded this time: its call broke whole (the object
 *   ended, ran out of memory, couldn't load its model, or took the time
 *   left), or the time was up. A hosted batch retries unfinished work
 *   once elsewhere if time remains. That blames no text.
 * Every call, a second object's included, carries the batch's deadline
 * (`embedMany`'s `giveUpAt`). The object sees it pass only as a call
 * arrives or after waiting on I/O (its clock stands still while it
 * embeds): a call that arrives late starts no load, and one that waited
 * for a load defers what is left, which ends the batch. A call already
 * embedding runs to its token bound, and the pool stops waiting for it
 * at the deadline. Only what calls returned before then is kept; the rest
 * is null.
 * A batch where nothing came back at all is `unavailable`. Nothing of a
 * text or of an embedder's error is kept or logged.
 *
 * Where the objects share one thread with every request of the caller's
 * process (`sharedThread`: plain workerd, on-prem), every batch goes to
 * the first object instead, and its calls give way (`embedMany`'s
 * `giveWay`): one after the other, each waiting on a timer before each
 * text, so a request of the process waits for about one text, not for
 * the load. More objects would only run texts side by side on that one
 * thread, and keep more copies of the model. The second still takes the
 * texts the first's module failed on.
 *
 * Every object is got from the namespace given, so the caller picks its
 * jurisdiction (core gives the EU's).
 */
import { withinTime } from "@grasp-os/shared/deadline";

import { maxTextsPerCall } from "./embedder.ts";
import type { EmbedResult, Embedder } from "./embedder.ts";
import type { ModelIdentity } from "./model-files.ts";
import { EmbedderSlots } from "./slots.ts";

/** How many bulk embedders there are: as many as the Brain's queue runs items at once. */
export const bulkEmbedders = 4;
const slots = new EmbedderSlots(bulkEmbedders);

/** What the pool gave a text (above). */
export type PoolResult = number[] | "unembeddable" | null;

/**
 * What the pool gave for a batch: a result per text, in order, and the
 * model and build that answered them, vectors and verdicts alike (null
 * when none answered); or nothing at all, also when two builds answered.
 */
export type PoolReply =
  | { kind: "vectors"; model: ModelIdentity | null; results: PoolResult[] }
  | { kind: "unavailable" };

const sameModel = (a: ModelIdentity, b: ModelIdentity): boolean =>
  a.name === b.name && a.build === b.build;

/**
 * `texts` embedded by one of the bulk embedders of `namespace`, within
 * `timeoutMs`, on a thread of their own or one they share (above).
 */
export const embedWithPool = async (
  namespace: DurableObjectNamespace<Embedder>,
  texts: readonly string[],
  { timeoutMs, sharedThread }: { timeoutMs: number; sharedThread: boolean }
): Promise<PoolReply> => {
  const deadline = Date.now() + timeoutMs;
  const results: PoolResult[] = texts.map(() => null);
  const models: ModelIdentity[] = [];
  /**
   * `indexes`' texts on bulk object `object`, call after call until none
   * is left, a call breaks, or the time is up: each answer kept, and the
   * texts its module failed on (`kernel`) given back, unanswered.
   */
  const embedOn = async (object: number, indexes: readonly number[]) => {
    const embedder = namespace.getByName(`bulk-${object}`);
    const kernel: number[] = [];
    let pending = [...indexes];
    while (pending.length > 0 && Date.now() < deadline) {
      const call = pending.slice(0, maxTextsPerCall);
      let answered: EmbedResult[];
      try {
        // oxlint-disable-next-line no-await-in-loop -- the next call takes what this one deferred
        answered = await withinTime(
          async () =>
            await embedder.embedMany(
              call.map((index) => texts[index] ?? ""),
              deadline,
              { giveWay: sharedThread }
            ),
          deadline - Date.now()
        );
      } catch (error) {
        if (error instanceof DOMException && error.name === "TimeoutError") {
          break;
        }
        return { object, kernel, broken: pending };
      }
      const deferred: number[] = [];
      for (const [at, index] of call.entries()) {
        const result = answered[at];
        if (result?.kind === "embedded") {
          results[index] = [...result.vector];
          models.push(result.model);
        } else if (result?.kind === "failed") {
          // A verdict is its build's: kept with it, as a vector is.
          models.push(result.model);
          if (result.reason === "kernel") {
            kernel.push(index);
          } else {
            results[index] = "unembeddable";
          }
        } else {
          deferred.push(index);
        }
      }
      if (deferred.length === call.length) {
        // Nothing of the call came back: no call would do better now.
        break;
      }
      pending = [...deferred, ...pending.slice(call.length)];
    }
    return { object, kernel, broken: [] };
  };
  const batch = [...texts.keys()];
  const first = sharedThread
    ? await embedOn(0, batch)
    : await slots.run(async (slot) => await embedOn(slot, batch));
  // Retry a broken hosted call once elsewhere under the same deadline.
  // Only a kernel verdict from two distinct objects can condemn a text.
  const retry = sharedThread
    ? first.kernel
    : [...first.kernel, ...first.broken];
  if (retry.length > 0 && Date.now() < deadline) {
    const again = sharedThread
      ? await embedOn(1, retry)
      : await slots.run(
          async (slot) => await embedOn(slot, retry),
          first.object
        );
    const failed = new Set(first.kernel);
    for (const index of again.kernel) {
      if (failed.has(index)) {
        results[index] = "unembeddable";
      }
    }
  }
  const [model] = models;
  if (
    results.every((result) => result === null) ||
    (model !== undefined && !models.every((one) => sameModel(one, model)))
  ) {
    return { kind: "unavailable" };
  }
  return { kind: "vectors", model: model ?? null, results };
};
