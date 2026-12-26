import { createFileRoute } from "@tanstack/react-router";

import { chatPresence } from "../chat/chat-presence.ts";
import { ChatStart } from "../chat/chat-start.tsx";
import { StephenStart } from "../chat/stephen-start.tsx";

const Start = () =>
  Route.useSearch().with === "stephen" ? <StephenStart /> : <ChatStart />;

// One place to start a chat, or, from his place among the Souls, one with
// Stephen. Each conversation opens on its own page.
export const Route = createFileRoute("/_shell/")({
  staticData: { chat: chatPresence.hidden },
  validateSearch: (search: Record<string, unknown>): { with?: "stephen" } =>
    search.with === "stephen" ? { with: "stephen" } : {},
  component: Start,
});
