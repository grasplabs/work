import { functionRequestMaxBytes } from "@grasp-os/shared/function-limits";
import { canonicalJson } from "@grasp-os/shared/json";

import type { AccessFence } from "./access-fence.ts";
import { clientError } from "./client-error.ts";
import type { Layer, OptimisticLayers } from "./client-optimistic.ts";
import {
  inputOf,
  mutationOptionKeys,
  readOptions,
  submitOptionKeys,
} from "./client-request.ts";
import type { ReadReference } from "./client-request.ts";
import { waitAfter, waitFor } from "./client-retry.ts";
import { freshKey, sleep } from "./client-shared.ts";
import { settlesSubmission } from "./refusals.ts";
import {
  showsStale,
  submissionVerdict,
  uncertainScope,
} from "./submission-verdict.ts";

/** `done` once it settled, whatever it settled as: its caller hears how. */
const settledOf = async (done: Promise<unknown>): Promise<void> => {
  try {
    await done;
  } catch {
    // Its own caller hears of it.
  }
};

/** A submission in flight, by its scoped key. */
interface Submission {
  readonly input: string;
  readonly done: Promise<unknown>;
  /** Whether it was sent: one still waiting its turn wasn't. */
  readonly sent: () => boolean;
}

/**
 * The client's mutations and actions: one logical submission per explicit
 * call, sent again under its key until the host settles it.
 */
export class Submissions {
  readonly #fence: AccessFence;
  /** Marks every query old after a change the host may have made. */
  readonly #changed: () => void;
  readonly #submissions = new Map<string, Submission>();
  /**
   * The keys of submissions whose outcome was left unknown, scoped by App
   * and function as the host scopes them (`uncertainScope`), by the
   * generation they were sent under: one is sent again only within it,
   * never for someone who signed in since, as the host scopes keys by
   * person. Another function under the same key never clears it.
   */
  readonly #uncertainKeys = new Map<string, number>();
  /**
   * Where each call's layer is held until the page's results include
   * what it committed, and its optimistic update, if any
   * (client-optimistic.ts).
   */
  readonly #layers: OptimisticLayers;
  /**
   * The last mutation sent with an optimistic update, answered either way:
   * the next one is sent once it has answered, so they commit in the
   * order the page made them, as their layers show them. Their wait is
   * hidden behind those layers; a mutation without one goes at once.
   */
  #ordered: Promise<void> = Promise.resolve();

  constructor(
    fence: AccessFence,
    changed: () => void,
    layers: OptimisticLayers
  ) {
    this.#fence = fence;
    this.#changed = changed;
    this.#layers = layers;
  }

  /** Forgets every submission in flight: none is joined after a fence. */
  clear(): void {
    this.#submissions.clear();
  }

  /** Sends one submission (see the header), and waits as its caller asked. */
  async submit(
    reference: ReadReference,
    args: unknown,
    options: unknown
  ): Promise<unknown> {
    const { signal, idempotencyKey, optimisticUpdate } = readOptions(
      options,
      reference.kind === "mutation" ? mutationOptionKeys : submitOptionKeys
    );
    const input = inputOf(args);
    // A key an unknown outcome was left under is the person's it was sent
    // for: sent again for someone who signed in since, the host would take
    // it as theirs, and commit the first person's change as them.
    const sentUnder =
      idempotencyKey === undefined
        ? undefined
        : this.#uncertainKeys.get(uncertainScope(reference, idempotencyKey));
    if (sentUnder !== undefined && sentUnder !== this.#fence.generation) {
      throw clientError("auth.principal_changed");
    }
    const key = idempotencyKey ?? freshKey();
    const request = JSON.stringify({
      reference,
      args: input,
      idempotencyKey: key,
    });
    if (
      new TextEncoder().encode(request).byteLength > functionRequestMaxBytes
    ) {
      throw clientError("contract.input_too_large", {
        maxBytes: functionRequestMaxBytes,
      });
    }
    if (signal?.aborted === true) {
      throw clientError("submission.cancelled", { sent: false });
    }
    // Joined only by a call for the same person, as the host scopes keys:
    // within one generation, which a fence ends (it also drops the joins).
    const scoped = canonicalJson([
      this.#fence.generation,
      reference.name,
      reference.kind,
      key,
    ]);
    const inputText = canonicalJson(input);
    const joined = this.#submissions.get(scoped);
    // The same key and input while the first is in flight: the same
    // submission. Other input under the key is the host's to refuse.
    // A call that joins one in flight is that submission: its update, if
    // any, is the first call's.
    const submission =
      joined?.input === inputText
        ? joined
        : this.#send(reference, request, key, {
            scoped,
            input: inputText,
            layer: this.#layers.add(
              optimisticUpdate === undefined
                ? undefined
                : (localStore) => {
                    // The input as sent, a copy for each run: neither the
                    // caller changing its object later nor the update
                    // changing what it is given changes another run.
                    optimisticUpdate(localStore, structuredClone(input));
                  }
            ),
            signal,
          });
    return await waitFor(submission.done, signal, () =>
      clientError("submission.cancelled", { sent: submission.sent() })
    );
  }

  /**
   * Sends `request` until the host settles it: a lost response under the
   * same key until the host answers from its receipt, a refusal that ran
   * nothing a few times. Kept among the submissions in flight until it
   * settles: once answered, when the page's results include what it
   * committed (its layer goes). One with an optimistic update waits its
   * turn first, and is never sent if its caller cancels meanwhile.
   */
  #send(
    reference: ReadReference,
    request: string,
    key: string,
    held: {
      readonly scoped: string;
      readonly input: string;
      /** Its layer, until it settles. */
      readonly layer: Layer;
      readonly signal: AbortSignal | undefined;
    }
  ): Submission {
    const { layer, signal } = held;
    const isAction = reference.kind === "action";
    // Bound to the fence it was called under: never sent again for whoever
    // has access after it.
    const { generation } = this.#fence;
    const optimistic = layer.update !== undefined;
    const after = optimistic ? this.#ordered : undefined;
    let sent = after === undefined;
    // Cancelled while it waits: its guess goes at once, as its caller
    // hears it was never sent.
    const cancelled = (): void => {
      if (!sent) {
        this.#layers.failed(layer);
      }
    };
    if (!sent) {
      signal?.addEventListener("abort", cancelled, { once: true });
    }
    /** Its answer: its value, and what its commit moved. */
    const run = async (): Promise<{
      value: unknown;
      generations: Readonly<Record<string, number>>;
    }> => {
      if (!sent) {
        await after;
        signal?.removeEventListener("abort", cancelled);
        // Cancelled while it waited: taken out of the line, never sent.
        if (signal?.aborted === true) {
          throw clientError("submission.cancelled", { sent: false });
        }
        sent = true;
      }
      const started = Date.now();
      let lostSince: number | undefined;
      for (let tries = 1; ; tries += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one attempt after another
        const settled = await this.#fence.call(request, generation);
        if (showsStale(settled, isAction)) {
          this.#changed();
        }
        const now = Date.now();
        const verdict = submissionVerdict(settled, {
          isAction,
          key,
          started,
          lostSince,
          now,
        });
        if (verdict.next === "settle") {
          this.#uncertainKeys.delete(uncertainScope(reference, key));
          return {
            value: verdict.value,
            // Answered without generations (an action, or a mutation that
            // changed no table the person may read): nothing to wait for.
            generations:
              (settled.kind === "value" ? settled.generations : undefined) ??
              {},
          };
        }
        if (verdict.next === "fail") {
          if (verdict.error.category === "uncertain") {
            this.#uncertainKeys.set(uncertainScope(reference, key), generation);
          } else if (settlesSubmission(verdict.error)) {
            this.#uncertainKeys.delete(uncertainScope(reference, key));
          }
          throw verdict.error;
        }
        if (verdict.unknown) {
          lostSince ??= now;
        }
        // oxlint-disable-next-line no-await-in-loop -- one attempt after another
        await sleep(waitAfter(settled, tries));
      }
    };
    const running = run();
    if (optimistic) {
      this.#ordered = settledOf(running);
    }
    let submission: Submission | undefined = undefined;
    const done = (async () => {
      try {
        const { value, generations } = await running;
        // Its caller hears the answer once the page shows what it
        // committed, as Convex's client tells it (client-optimistic.ts).
        await this.#layers.answered(layer, generations);
        return value;
      } catch (error) {
        // Failed, refused or left unknown: the page shows core's results
        // again before its caller hears why.
        this.#layers.failed(layer);
        throw error;
      } finally {
        if (this.#submissions.get(held.scoped) === submission) {
          this.#submissions.delete(held.scoped);
        }
      }
    })();
    submission = { input: held.input, done, sent: () => sent };
    this.#submissions.set(held.scoped, submission);
    return submission;
  }
}
