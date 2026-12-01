import * as stylex from "@stylexjs/stylex";
import { createFileRoute } from "@tanstack/react-router";

import { chatPresence } from "../chat/chat-presence.ts";
import { CardLab } from "../workflows/canvas/card-lab.tsx";

// The workflow card lab (concept/workflow-canvas only, never merged): a
// board of its own, where the concept's `?v=lab` leads. The chat has no
// place on it, nor its bar, so nothing floats over the cards.

const styles = stylex.create({
  // The board: the page's whole height, scrolling.
  board: { height: "100%", overflowY: "auto" },
});

const CardLabPage = () => (
  <div {...stylex.props(styles.board)}>
    <CardLab />
  </div>
);

export const Route = createFileRoute("/_shell/workflows/card-lab")({
  staticData: { chat: chatPresence.hidden },
  component: CardLabPage,
});
