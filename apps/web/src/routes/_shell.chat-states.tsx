import { createFileRoute } from "@tanstack/react-router";

import { ChatStatesBoard } from "../chat-states/board.tsx";
import { chatPresence } from "../chat/chat-presence.ts";

// Local only: every state of the chat on one page (chat-states/board.tsx).
export const Route = createFileRoute("/_shell/chat-states")({
  staticData: { chat: chatPresence.hidden },
  component: () => <ChatStatesBoard />,
});
