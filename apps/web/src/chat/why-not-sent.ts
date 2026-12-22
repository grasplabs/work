import { requestIdOf, withReference } from "@grasp-os/shared/errors";
import { i18n } from "@lingui/core";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import { CoreDroppedError } from "../core-dropped-error.ts";
import { CoreTimeoutError } from "../core.ts";
import { codeOf, failureText } from "../error-words.ts";

/** The refusals whose own words end in trying again, said without it. */
const refusals: ReadonlyMap<string | undefined, MessageDescriptor> = new Map([
  [
    "agent.conversation_answering",
    msg`Stephen is still answering one of your conversations.`,
  ],
  ["agent.delete_under_way", msg`Your conversations are being deleted.`],
  ["agent.erasure_unchecked", msg`Grasp couldn't check this chat just now.`],
  ["agent.file_busy", msg`The file's text couldn't be read just now.`],
  ["internal.unexpected", msg`Something went wrong.`],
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
  return refusals.get(codeOf(error));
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
