import { modelWaitMaxSeconds } from "@grasp-os/brain/contract";
import type { AskModel, Embedders, ModelReply } from "@grasp-os/brain/contract";
import { shippedModel } from "@grasp-os/embed/model-files";
import { deadline } from "@grasp-os/shared/deadline";

import { parseModelRef } from "../models/catalog.ts";
import { embedInBulk, embedderModel } from "../models/embedder.ts";
import { whyFailed } from "../models/failures.ts";
import type { WhyFailed } from "../models/failures.ts";
import { defaultModelOf, modelSettings, models } from "../models/models.ts";

/**
 * Room past the call's own time for the gateway's deadline: the call's
 * signal ends it first, so a call cut off is never taken for anything
 * else.
 */
const gatewayGraceMs = 5000;

/**
 * What a failed call tells the queue. A refusal of the call as it is, and
 * an answer that can't be used or came too slowly, are the item's own
 * failure; every other is of the way to a model, which the whole queue
 * waits out.
 */
const replies: Readonly<
  Record<Exclude<WhyFailed["kind"], "rate_limited">, ModelReply>
> = {
  refused: { kind: "refused" },
  broken: { kind: "refused" },
  slow: { kind: "timed_out" },
  account: { kind: "busy", reason: "account" },
  unavailable: { kind: "busy", reason: "unavailable" },
};

/**
 * What `error` of a call tells the queue; one that isn't the gateway's
 * says nothing of the item, so it is waited out too.
 */
const failedReply = (error: unknown): ModelReply => {
  const why = whyFailed(error) ?? ({ kind: "unavailable" } as const);
  return why.kind === "rate_limited"
    ? {
        kind: "busy",
        reason: "rate_limited",
        retryAfterSeconds: Math.min(why.retryAfterSeconds, modelWaitMaxSeconds),
      }
    : replies[why.kind];
};

/**
 * The Brain's background work asking a model, through core's gateway like
 * every model call: the organization's model and key, judged as core's own
 * upkeep of the Brain (`brain_upkeep`), metered and audited, and cancelled
 * once the time the queue gave it is up (`timed_out`). One call is one
 * request: when the provider limits calls or the way to a model fails, the
 * gateway doesn't wait and retry; the whole queue pauses instead (`busy`).
 * The gateway's refusal of the call as it is fails the item (`refused`):
 * no provider's or gateway's words reach the Brain. A request the work
 * stops as it is sent (`ModelRequest.reauthorize`) is never sent, and the
 * work keeps why. Its time ends with the call however it ends, as the
 * gateway's own does (`deadline`): a timer left running holds open the
 * invocation that asked (core's clock's alarm, a store's own) until it
 * fires.
 */
export const askModel =
  (env: Env): AskModel =>
  async ({ purpose, role, system, input, timeoutMs, reauthorize }) => {
    const limit = deadline(timeoutMs);
    const { signal } = limit;
    try {
      const { text, model } = await models(env).call({
        model: defaultModelOf(await modelSettings(env)),
        // A check asks the quick model to think little: the cheaper call.
        ...(role === "quick" ? { effort: "low" as const } : {}),
        system,
        input,
        purpose,
        trigger: { type: "system" },
        work: { platform: "brain_upkeep" },
        providerRetries: false,
        timeoutMs: timeoutMs + gatewayGraceMs,
        signal,
        // The work's own last word, as the gateway sends each request.
        ...(reauthorize === undefined ? {} : { reauthorize }),
      });
      return { kind: "answer", text, model };
    } catch (error) {
      if (signal.aborted) {
        // No answer within the call's time, which is the item's: its own.
        return { kind: "timed_out" };
      }
      return failedReply(error);
    } finally {
      limit.clear();
    }
  };

/**
 * The context window of the model the Brain's work asks, its quick and
 * careful work alike (the organization's default), in tokens, from the
 * gateway's catalog; null when it is an OpenAI-compatible endpoint's (the
 * catalog gives such a model a window it doesn't know), or no model is
 * set up (the calls then fail as the account's trouble). Null means a
 * version is read as one piece: a model whose window it overflows
 * refuses the call, and the item parks.
 */
export const contextTokensOf = async (env: Env): Promise<number | null> => {
  let ref: ReturnType<typeof parseModelRef>;
  try {
    ref = parseModelRef(defaultModelOf(await modelSettings(env)));
  } catch {
    return null;
  }
  if (ref === undefined || ref.provider === "openai-compatible") {
    return null;
  }
  const window = ref.catalog.contextWindow;
  return window > 0 ? window : null;
};

/**
 * Core's embedders, as the Brain's background work uses them: the bulk
 * embedders, running the model core ships. Whatever an embedder answers
 * or throws, the Brain gets vectors or `unavailable`.
 */
export const embeddersOf = async (env: Env): Promise<Embedders> => ({
  model: await embedderModel(),
  centre: shippedModel.centre,
  embed: async ({ texts, timeoutMs }) =>
    await embedInBulk(env, texts, timeoutMs),
});
