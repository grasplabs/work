import { createFileRoute } from "@tanstack/react-router";

import { chatPresence } from "../chat/chat-presence.ts";
import { ChatStart } from "../chat/chat-start.tsx";

// One place to start a chat. Each conversation opens on its own page.
export const Route = createFileRoute("/_shell/")({
  staticData: { chat: chatPresence.hidden },
  component: ChatStart,
});
