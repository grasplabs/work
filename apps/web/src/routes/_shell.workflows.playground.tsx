import * as stylex from "@stylexjs/stylex";
import { createFileRoute } from "@tanstack/react-router";

import { chatPresence } from "../chat/chat-presence.ts";
import { Playground } from "../workflows/canvas/playground.tsx";

// The workflow playground (concept/workflow-canvas only, never merged): what
// was chosen for the canvas, part by part, on a board of its own, where the
// concept's `?v=lab` leads. The chat has no place on it, nor its bar.

const styles = stylex.create({
  // The board: the page's whole height, scrolling.
  board: { height: "100%", overflowY: "auto" },
});

const PlaygroundPage = () => {
  const { ed, chat } = Route.useSearch();
  return (
    <div {...stylex.props(styles.board)}>
      <Playground chat={chat === "open"} ed={ed} />
    </div>
  );
};

export const Route = createFileRoute("/_shell/workflows/playground")({
  staticData: { chat: chatPresence.hidden },
  validateSearch: (
    search: Record<string, unknown>
  ): { ed?: string; chat?: "open"; lijst?: string } => ({
    ...(typeof search.ed === "string" ? { ed: search.ed } : {}),
    // The comments list's design (a, b or c), read by the list itself.
    ...(typeof search.lijst === "string" ? { lijst: search.lijst } : {}),
    ...(search.chat === "open" ? { chat: "open" as const } : {}),
  }),
  component: PlaygroundPage,
});
