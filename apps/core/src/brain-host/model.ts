import { modelWaitMaxSeconds } from "@grasp-os/brain/contract";
import type { AskModel, Embedders, ModelReply } from "@grasp-os/brain/contract";
import { shippedModel } from "@grasp-os/embed/model-files";
import { deadline } from "@grasp-os/shared/deadline";
import { isExpectedError } from "@grasp-os/shared/errors";
import { modelErrors } from "@grasp-os/shared/models";
import type { ModelErrorCode } from "@grasp-os/shared/models";

import { embedInBulk, embedderModel } from "../embedder.ts";
import { parseModelRef } from "../model-catalog.ts";
import { defaultModelOf, modelSettings, models } from "../models.ts";

/**
 * The gateway's refusals of a call as it is: the item's own failure. Every
 * other failure is of the way to a model, which the whole queue waits out.
 * `model.request_refused` is a provider refusing the request itself (a
 * 4xx other than its key, credit or rate: a bad request, a prompt too
 * long, a content policy), on any key. `model.failed` is not the item's:
 * on Grasp's key it is any failure of the provider, and it is connect
 * out of reach.
 */
const itemRefusals: ReadonlySet<string> = new Set<ModelErrorCode>([
  "model.invalid_call",
  "model.answer_too_long",
  "model.invalid_output",
  "model.request_refused",
]);

/**
 * The gateway's failures that need someone at the AI account: no model
 * set up or allowed, a key refused or revoked. Out of credit comes as a
 * rate limit with no wait to keep (`waitOf`).
 */
const accountTroubles: ReadonlySet<string> = new Set<ModelErrorCode>([
  "model.no_provider",
  "model.unconfigured",
  "model.not_allowed",
  "model.provider_key_failed",
  // Grasp's AI used up for the month: until the next month, or the
  // organization's own key.
  "model.grasp_limit_reached",
]);

/**
 * Room past the call's own time for the gateway's deadline: the call's
 * signal ends it first, so a call cut off is never taken for anything
 * else.
 */
const gatewayGraceMs = 5000;

/** What `error` of the gateway asks the queue to wait for, and why. */
const waitOf = (error: unknown): ModelReply => {
  const code = modelErrors.codeOf(error);
  if (code !== undefined && accountTroubles.has(code)) {
    return { kind: "busy", reason: "account" };
  }
  if (code !== "model.rate_limited") {
    return { kind: "busy", reason: "unavailable" };
  }
  const wait = isExpectedError(error)
    ? error.details?.retryAfterSeconds
    : undefined;
  // A rate limit names its wait; an account out of credit names none.
  return typeof wait === "number" && wait > 0
    ? {
        kind: "busy",
        reason: "rate_limited",
        retryAfterSeconds: Math.min(wait, modelWaitMaxSeconds),
      }
    : { kind: "busy", reason: "account" };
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
      const code = modelErrors.codeOf(error);
      if (code !== undefined && itemRefusals.has(code)) {
        return { kind: "refused" };
      }
      return waitOf(error);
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
