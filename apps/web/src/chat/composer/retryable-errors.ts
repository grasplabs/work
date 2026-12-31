import { errorCodeOf } from "@grasp-os/shared/errors";

/** What core refuses only for now, of every family a question can be refused with. */
const passing: ReadonlySet<string> = new Set([
  "agent.busy",
  "agent.change_waiting",
  "agent.conversation_answering",
  "agent.delete_under_way",
  "agent.erasure_unchecked",
  "agent.file_busy",
  "agent.history_unchecked",
  "agent.payer_changed",
  "agent.turn_unchecked",
  // Their session ran out as it went; a page they signed out of keeps none.
  "auth.unauthenticated",
  "internal.unexpected",
  "model.failed",
  "model.provider_unavailable",
  "model.rate_limited",
  "model.timeout",
  "request.rate_limited",
  "request.timeout",
]);

/**
 * Whether the same thing may go through on another try, so "Try again" is
 * worth offering: core refused it only for now, or the call never got its
 * answer. Anything else core refused stays so: a full chat, a file that
 * can't be read, a model or an App the person may not use.
 */
export const mayPass = (error: unknown): boolean => {
  const code = errorCodeOf(error);
  // A DOMException: the browser couldn't read a file, which moved or
  // changed on disk.
  return code === undefined
    ? !(error instanceof DOMException)
    : passing.has(code);
};
