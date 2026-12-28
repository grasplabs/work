import {
  errorCodeOf,
  requestIdOf,
  withReference,
} from "@grasp-os/shared/errors";
import { i18n } from "@lingui/core";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import { CoreDroppedError } from "../../core/core-dropped-error.ts";
import { CoreTimeoutError } from "../../core/core.ts";
import { failureText } from "../../errors/error-words.ts";

/** The refusals whose own words ask for what is done already, or beside them (trying again), said without it. */
const refusals: ReadonlyMap<string | undefined, MessageDescriptor> = new Map([
  [
    "agent.conversation_answering",
    msg`Stephen is still answering one of your conversations.`,
  ],
  ["agent.delete_under_way", msg`Your conversations are being deleted.`],
  ["agent.erasure_unchecked", msg`Grasp couldn't check this chat just now.`],
  ["agent.file_busy", msg`The file's text couldn't be read just now.`],
  ["auth.unauthenticated", msg`You were signed out.`],
  ["internal.unexpected", msg`Something went wrong.`],
  ["model.failed", msg`Grasp couldn't get an answer from the AI model.`],
  ["model.provider_unavailable", msg`The AI model isn't responding.`],
  ["model.rate_limited", msg`The AI model is busy.`],
  ["model.timeout", msg`The AI model took too long to answer.`],
  ["request.rate_limited", msg`Grasp is getting too many requests.`],
  ["request.timeout", msg`This took too long to reach Grasp.`],
]);

const causeOf = (error: unknown): MessageDescriptor | undefined => {
  if (error instanceof CoreTimeoutError) {
    return error.asked
      ? msg`Grasp is taking longer than usual.`
      : msg`Grasp can't be reached right now.`;
  }
  // Sent again with its own key, core takes it once: nothing to check first.
  if (error instanceof CoreDroppedError) {
    return msg`Grasp can't be reached right now.`;
  }
  return refusals.get(errorCodeOf(error));
};

/**
 * Why a question wasn't sent, as it reads in the thread: with "Try again"
 * beside it, so the reason alone, where the words said elsewhere go on to
 * tell the person to try again.
 */
export const whyNotSent = (error: unknown): string => {
  const cause = causeOf(error);
  return cause === undefined
    ? failureText(error, "own")
    : withReference(i18n._(cause), requestIdOf(error));
};
