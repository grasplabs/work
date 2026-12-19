/**
 * The bulk embedders: a pool of `Embedder` objects that embed many
 * passages at once, apart from the question embedder (`questionEmbedder`),
 * so a first load never slows a question.
 *
 * Each hosted batch asks the objects in order. A busy object sends it
 * on to the next, across caller isolates. The last queues it. Once one
 * accepts, keep the batch there so kernel retries use a distinct object.
 * Each call takes at most `maxTextsPerCall` texts and defers those past
 * its token budget to the next call. Each text gets:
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
 * (`embedMany`'s `giveUpAt`). The object yields before each text so it
 * can answer busy probes and see the clock advance. A late call starts
 * no load. The pool keeps only answers returned before the deadline.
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

/** How many bulk embedders there are: as many as the Brain's queue runs items at once. */
export const bulkEmbedders = 4;
const bulkSlots = Array.from({ length: bulkEmbedders }, (_, index) => index);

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
  const embedOn = async (candidates: number[], indexes: readonly number[]) => {
    const [first = 0, ...remaining] = candidates;
    let object = first;
    const kernel: number[] = [];
    let pending = [...indexes];
    while (pending.length > 0 && Date.now() < deadline) {
      const call = pending.slice(0, maxTextsPerCall);
      let answered: EmbedResult[];
      try {
        const embedder = namespace.getByName(`bulk-${object}`);
        const next = remaining.shift();
        // oxlint-disable-next-line no-await-in-loop -- the next call takes what this one deferred
        const reply = await withinTime(
          async () =>
            await embedder.embedBulk(
              call.map((index) => texts[index] ?? ""),
              deadline,
              next !== undefined
            ),
          deadline - Date.now()
        );
        if (!Array.isArray(reply)) {
          if (next === undefined) {
            break;
          }
          object = next;
          continue;
        }
        remaining.length = 0;
        answered = reply;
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
  const first = await embedOn(sharedThread ? [0] : bulkSlots, batch);
  // Retry a broken hosted call once elsewhere under the same deadline.
  // Only a kernel verdict from two distinct objects can condemn a text.
  const retry = sharedThread
    ? first.kernel
    : [...first.kernel, ...first.broken];
  if (retry.length > 0 && Date.now() < deadline) {
    const again = await embedOn(
      sharedThread ? [1] : bulkSlots.filter((slot) => slot !== first.object),
      retry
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
