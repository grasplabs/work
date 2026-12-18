import { modelWaitMaxSeconds } from "@grasp-os/brain-next/contract";
import type {
  AskModel,
  Embedders,
  ModelReply,
} from "@grasp-os/brain-next/contract";
import { deadline } from "@grasp-os/shared/deadline";
import { isExpectedError } from "@grasp-os/shared/errors";
import { modelErrors } from "@grasp-os/shared/models";
import type { ModelErrorCode } from "@grasp-os/shared/models";

import {
  aiRoutesOf,
  readAiSettings,
  smallModelOf,
  usableModels,
} from "../ai-model-choice.ts";
import { embedInBulk, embedderModel } from "../embedder.ts";
import { parseModelRef } from "../model-catalog.ts";
import { models } from "../models.ts";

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

/** Background extraction calls (`brain.extract` propose & `brain.extract.check`). */
const isExtractionPurpose = (purpose: string): boolean =>
  purpose === "brain.extract" || purpose.startsWith("brain.extract.");

/**
 * The Brain's background work asking a model, through core's gateway like
 * every model call: the organization's small model (`smallModelOf`) for
 * quick checks and extraction (`brain.extract*`), and its main model for
 * careful non-extraction work, judged as core's own upkeep of the Brain
 * (`brain_upkeep`), metered and audited, and cancelled once the time the
 * queue gave it is up (`timed_out`). One call is one request: when the
 * provider limits calls or the way to a model fails, the gateway doesn't
 * wait and retry; the whole queue pauses instead (`busy`). The gateway's
 * refusal of the call as it is fails the item (`refused`): no provider's
 * or gateway's words reach the Brain. Its time ends with the call however
 * it ends, as the gateway's own does (`deadline`): a timer left running
 * holds open the invocation that asked (core's clock's alarm, a store's
 * own) until it fires.
 */
export const askModel =
  (env: Env): AskModel =>
  async ({ purpose, role, system, input, timeoutMs }) => {
    const limit = deadline(timeoutMs);
    const { signal } = limit;
    try {
      const common = {
        // A check asks the quick model to think little: the cheaper call.
        ...(role === "quick" ? { effort: "low" as const } : {}),
        system,
        input,
        purpose,
        trigger: { type: "system" as const },
        work: { platform: "brain_upkeep" as const },
        providerRetries: false,
        timeoutMs: timeoutMs + gatewayGraceMs,
        signal,
      };
      const { text, model } =
        role === "quick" || isExtractionPurpose(purpose)
          ? await models(env).small(common)
          : await models(env).call(common);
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

const windowOf = (model: string | undefined): number | null => {
  if (model === undefined) {
    return null;
  }
  const ref = parseModelRef(model);
  if (ref === undefined || ref.provider === "openai-compatible") {
    return null;
  }
  const window = ref.catalog.contextWindow;
  return window > 0 ? window : null;
};

/** Per-task context windows for the Brain's background work. */
export interface BrainContextWindows {
  /** Window of the organization's main model for careful non-extraction work. */
  careful: number | null;
  /** Window of the organization's small model for `brain.extract*` work. */
  extract: number | null;
}

/**
 * Each task's own context window from the gateway's catalog, in tokens:
 * `careful` for the organization's main model (e.g. skill proposals) and
 * `extract` for its small model (`brain.extract*`). Each resolves independently
 * so an OpenAI-compatible main model never wipes out a known small-model limit
 * (or vice versa). Null means that task reads as one piece: a model whose
 * window it overflows refuses the call, and the item parks.
 */
export const contextWindowsOf = async (
  env: Env
): Promise<BrainContextWindows> => {
  try {
    const [routes, { choice, source, small, grasp }] = await Promise.all([
      aiRoutesOf(env),
      readAiSettings(env),
    ]);
    const [main] = usableModels(routes, choice, source, grasp);
    const smallModel = smallModelOf(routes, choice, source, small, grasp);
    return {
      careful: windowOf(main),
      extract: windowOf(smallModel),
    };
  } catch {
    return { careful: null, extract: null };
  }
};

/**
 * Core's embedders, as the Brain's background work uses them: the bulk
 * embedders, running the model core ships. Whatever an embedder answers
 * or throws, the Brain gets vectors or `unavailable`.
 */
export const embeddersOf = async (env: Env): Promise<Embedders> => ({
  model: await embedderModel(),
  embed: async ({ texts, timeoutMs }) =>
    await embedInBulk(env, texts, timeoutMs),
});
