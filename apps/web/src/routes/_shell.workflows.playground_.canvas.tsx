import { createFileRoute } from "@tanstack/react-router";

import { chatPresence } from "../chat/chat-presence.ts";
import { BuildCanvas } from "../workflows/canvas/build-canvas.tsx";

// The build canvas (concept/workflow-canvas only, never merged): one real
// canvas to build a workflow on, kept in this browser.

export const Route = createFileRoute("/_shell/workflows/playground_/canvas")({
  staticData: { chat: chatPresence.hidden },
  component: BuildCanvas,
});
