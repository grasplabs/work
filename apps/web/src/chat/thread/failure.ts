import { modelErrors } from "@grasp-os/shared/models";
import type { ModelErrorCode } from "@grasp-os/shared/models";
import type { I18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import type { Reader } from "../../errors/error-words.ts";
import { codeText } from "../../errors/error-words.ts";

// Why an answer failed, in people's words (grasplabs/prototype
// `components/chat/chat-thread.tsx`): core sends the model gateway's error
// code, never its message or a provider's, and the page says it in the
// words the error lookup has for that code (errors/error-words.ts). A code with
// no words there says what `model.failed` says; an answer in the chat that
// one ended reads as cut off (`endsCutOff`).

const cutOff = msg`The answer was cut off.`;

/**
 * The failures after which the person can only try again: an answer they
 * end reads as cut off, which Continue picks up. The rest say what else
 * helps first (wait out a rate limit or the provider's outage, have the
 * key fixed, pick another model), and an answer they end says so.
 */
const unexplained: ReadonlySet<unknown> = new Set<ModelErrorCode>([
  "model.invalid_call",
  "model.failed",
  "model.request_refused",
  "model.invalid_output",
]);

/**
 * The failures asking the same again can't mend: the model declined, or
 * the chat is past its window. Their answers offer no Try
 * again, and their words say what helps instead.
 */
const unmendable: ReadonlySet<unknown> = new Set<ModelErrorCode>([
  "model.declined",
  "model.context_too_long",
]);

/** Whether `failure` is one of the model gateway's codes. */
const isModelCode = (failure: unknown): failure is ModelErrorCode =>
  modelErrors.codeOf({ code: failure }) !== undefined;

/** Why an answer failed, in people's words, from core's code for it. */
export const failureMessage = (
  failure: unknown,
  reader: Reader = "any"
): string => {
  const unknown = codeText("model.failed", "");
  return isModelCode(failure) ? codeText(failure, unknown, reader) : unknown;
};

/** Whether an answer that failed with `failure` reads as cut off, a code this page doesn't know too. */
export const endsCutOff = (failure: unknown): boolean =>
  !isModelCode(failure) || unexplained.has(failure);

/** Why an answer failed, as the chat says it: cut off (`endsCutOff`), or why in people's words. */
export const answerFailureMessage = (failure: unknown, i18n: I18n): string =>
  endsCutOff(failure) ? i18n._(cutOff) : failureMessage(failure, "own");

/** Whether asking the same again may mend an answer that failed with `failure`. */
export const retryMends = (failure: unknown): boolean =>
  !unmendable.has(failure);
