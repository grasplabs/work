import { isExpectedError } from "@grasp-os/shared/errors";
import { modelErrors } from "@grasp-os/shared/models";
import type { ModelErrorCode } from "@grasp-os/shared/models";

/**
 * Why a model call failed, as far as it decides what to do next: the
 * gateway (models.ts) says why, and whoever called decides.
 */
export type WhyFailed =
  /** The provider limits calls for now: ask again after the wait it named. */
  | { kind: "rate_limited"; retryAfterSeconds: number }
  /**
   * The way to a model doesn't work: its provider is down, or connect is
   * out of reach. It says nothing of the call, and it passes.
   */
  | { kind: "unavailable" }
  /** The answer was on its way, too slowly for the call. */
  | { kind: "slow" }
  /**
   * The AI account needs someone: no model set up or allowed, a key
   * refused, no credit left. Every call fails alike until they see to it.
   */
  | { kind: "account" }
  /** The call as it is was refused: the same again gets the same. */
  | { kind: "refused" }
  /** The model gave an answer that can't be used, asked again or not. */
  | { kind: "broken" };

/** Every code of the gateway's, so a new one has to say what it is. */
const kinds: Readonly<Record<ModelErrorCode, WhyFailed["kind"]>> = {
  "model.rate_limited": "rate_limited",
  "model.provider_unavailable": "unavailable",
  // Never the call's own: on Grasp's key it is any failure of the
  // provider, and it is connect out of reach.
  "model.failed": "unavailable",
  "model.timeout": "slow",
  "model.no_provider": "account",
  "model.unconfigured": "account",
  "model.not_allowed": "account",
  "model.provider_key_failed": "account",
  "model.provider_out_of_credit": "account",
  // Grasp's AI used up for the month: until the next month, or the
  // organization's own key.
  "model.grasp_limit_reached": "account",
  "model.personal_unavailable": "account",
  "model.personal_key_failed": "account",
  "model.personal_out_of_credit": "account",
  "model.invalid_call": "refused",
  "model.answer_too_long": "refused",
  // The provider refusing the request itself (a 4xx other than its key,
  // credit or rate: a bad request, a prompt too long, a content policy).
  "model.request_refused": "refused",
  "model.declined": "refused",
  "model.context_too_long": "refused",
  "model.invalid_output": "broken",
};

/** Whether a failure with `code` passes by itself, so the same may be asked again later. */
export const passes = (code: ModelErrorCode): boolean =>
  ["rate_limited", "unavailable", "slow"].includes(kinds[code]);

/** Why the gateway failed a call with `error`; none for an error that isn't the gateway's. */
export const whyFailed = (error: unknown): WhyFailed | undefined => {
  const code = modelErrors.codeOf(error);
  if (code === undefined) {
    return undefined;
  }
  const kind = kinds[code];
  if (kind !== "rate_limited") {
    return { kind };
  }
  const wait = isExpectedError(error)
    ? error.details?.retryAfterSeconds
    : undefined;
  // A rate limit names its wait; an account out of credit names none.
  return typeof wait === "number" && wait > 0
    ? { kind, retryAfterSeconds: wait }
    : { kind: "account" };
};
