import type { ChatMessage } from "@grasp-os/shared/chat";
import type { ReactNode } from "react";

import { plannedOf } from "./app-plan.ts";
import { ChatCard } from "./chat-card.tsx";
import { useGliding } from "./gliding.ts";

/** The card waiting for the person, if one does: the latest reply's, while nothing runs and nothing was said since. */
export const pendingCard = (
  messages: readonly ChatMessage[],
  running: boolean
): { kind: "planned"; callId: string } | undefined => {
  if (running) {
    return undefined;
  }
  const planned = plannedOf(
    messages.findLast(({ role }) => role !== "result"),
    messages
  );
  return planned === undefined
    ? undefined
    : { kind: "planned", callId: planned.callId };
};

/** The plan stays a named region when its actions go away. */
export const MakeCard = ({
  label,
  waiting,
  children,
}: {
  label: string;
  waiting: boolean;
  children: ReactNode;
}) => {
  const card = useGliding<HTMLElement>(waiting ? "waits" : "made", "height");
  return (
    <ChatCard label={label} region ref={card}>
      {children}
    </ChatCard>
  );
};
