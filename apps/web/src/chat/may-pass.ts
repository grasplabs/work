import { agentErrors } from "@grasp-os/shared/agent";

/** What core refuses only for now, among the agent's own refusals. */
const passing: ReadonlySet<string> = new Set([
  "agent.busy",
  "agent.change_waiting",
  "agent.conversation_answering",
  "agent.delete_under_way",
  "agent.erasure_unchecked",
  "agent.file_busy",
]);

/**
 * Whether the same thing may go through on another try, so "Try again" is
 * worth offering: core refused it only for now, or the call never got its
 * answer. A chat that is full or a file that can't be read stays so.
 */
export const mayPass = (error: unknown): boolean => {
  const code = agentErrors.codeOf(error);
  // A DOMException: the browser couldn't read a file, which moved or
  // changed on disk.
  return code === undefined
    ? !(error instanceof DOMException)
    : passing.has(code);
};
