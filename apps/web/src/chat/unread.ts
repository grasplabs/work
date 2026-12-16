import { useEffect, useRef } from "react";

import { useCore } from "../use-core.ts";
import { useTabShown } from "../use-tab-shown.ts";
import type { ChatView } from "./follow-chat.ts";

/**
 * Core clears the sidebar dot on every device. Mark through the newest
 * message shown on opening and when an answer ends, never past what this
 * tab has received. A hidden tab or a closed dock counts as a new opening
 * when the person comes back.
 */
export const useMarkRead = (
  chatId: string | undefined,
  view: Pick<
    ChatView,
    "messages" | "running" | "loaded" | "stale" | "resuming"
  >,
  seen: boolean
): void => {
  const core = useCore();
  const looking = useTabShown() && seen;
  const current = view.loaded && view.stale !== true && view.resuming !== true;
  const upTo = view.messages.at(-1)?.id;
  const answer = view.running
    ? undefined
    : view.messages.findLast(({ role }) => role === "assistant")?.id;
  const marked = useRef<{ chatId: string; answer: number } | undefined>(
    undefined
  );

  useEffect(() => {
    if (!looking || !current || chatId === undefined || upTo === undefined) {
      marked.current = undefined;
      return;
    }
    if (
      marked.current?.chatId === chatId &&
      (answer === undefined || answer <= marked.current.answer)
    ) {
      return;
    }
    // A stored reply can still be part of a running turn. Mark it again
    // when the turn ends and core updates the sidebar.
    marked.current = { chatId, answer: answer ?? 0 };
    void (async () => {
      try {
        await core.withSession(
          async (session) => await session.chats.markRead(chatId, upTo),
          undefined,
          { repeatable: true }
        );
      } catch {
        // Still unread on core. Try again on the next answer or opening.
      }
    })();
  }, [answer, chatId, core, current, looking, upTo]);
};
