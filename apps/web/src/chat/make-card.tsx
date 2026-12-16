import type { ChatMessage } from "@grasp-os/shared/chat";

/** The card waiting for the person, if one does: the latest reply's, while nothing runs and nothing was said since. */
export const pendingCard = (
  messages: readonly ChatMessage[],
  running: boolean
): { kind: "planned"; callId: string } | undefined => {
  if (running) {
    return undefined;
  }
  const last = messages.findLast(({ role }) => role !== "result");
  if (last?.role !== "assistant") {
    return undefined;
  }
  return last.planned === undefined
    ? undefined
    : { kind: "planned", callId: last.planned.callId };
};
