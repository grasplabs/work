import { useLocation } from "@tanstack/react-router";

import type { ThreadSoul } from "./thread/soul-line.tsx";

// A chat with Stephen, begun on his own page (stephen-start.tsx). To core it
// is a chat of Grasp's own like any other, so that he is there is kept in the
// address's own history alone, by the way to the chat.

declare module "@tanstack/react-router" {
  interface HistoryState {
    /** The ID of the chat that was begun with him. */
    withStephen?: string;
  }
}

/** Stephen, as who answers in a chat. */
export const stephenThere: ThreadSoul = { name: "Stephen", stephen: true };

/** Stephen, where chat `chatId` was begun with him on the way here. */
export const useStephenIn = (
  chatId: string | undefined
): ThreadSoul | undefined => {
  const begun = useLocation({ select: ({ state }) => state.withStephen });
  return begun !== undefined && begun === chatId ? stephenThere : undefined;
};
