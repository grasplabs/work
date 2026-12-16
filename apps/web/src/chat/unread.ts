import { useEffect, useRef, useState } from "react";

import { useCore } from "../use-core.ts";
import { useTabShown } from "../use-tab-shown.ts";
import { markedRead } from "./chat-watch.ts";
import type { ChatView } from "./follow-chat.ts";

export interface ChatOpening {
  unread: boolean | undefined;
  /** Counts each unread opening so a reopened dock remounts on a newer turn. */
  unreadOpen: number;
}

/**
 * Core clears the sidebar dot on every device. Mark through the newest
 * message shown on opening and when an answer ends, never past what this
 * tab has received. A hidden tab or a closed dock counts as a new opening
 * when the person comes back. Only mounting the conversation or opening
 * the dock again chooses a new scroll position.
 */
export const useMarkRead = (
  chatId: string | undefined,
  view: Pick<
    ChatView,
    "messages" | "running" | "loaded" | "stale" | "resuming" | "seenUpTo"
  >,
  seen: boolean
): ChatOpening => {
  const core = useCore();
  const looking = useTabShown() && seen;
  const current = view.loaded && view.stale !== true && view.resuming !== true;
  const upTo = view.messages.at(-1)?.id;
  const answer = view.running
    ? undefined
    : view.messages.findLast(({ role }) => role === "assistant")?.id;
  // The watch outlives the page and the open dock. Decide once with the
  // full opening snapshot, before the effect advances the read position.
  const [opening, setOpening] = useState<{
    seen: boolean;
    unread?: boolean;
    unreadOpen: number;
  }>({
    seen,
    unreadOpen: 0,
  });
  if (seen !== opening.seen) {
    // Keep the thread in place through the close. Choose again on reopen.
    setOpening(
      seen ? { seen, unreadOpen: opening.unreadOpen } : { ...opening, seen }
    );
  } else if (
    seen &&
    current &&
    upTo !== undefined &&
    opening.unread === undefined
  ) {
    const unread =
      answer !== undefined && view.seenUpTo !== null && answer > view.seenUpTo;
    setOpening({
      seen,
      unread,
      unreadOpen: unread ? opening.unreadOpen + 1 : opening.unreadOpen,
    });
  }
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
        const previous = await core.withSession(
          async (session) => await session.chats.markRead(chatId, upTo),
          undefined,
          { repeatable: true }
        );
        markedRead(core, chatId, Math.max(upTo, previous ?? 0));
      } catch {
        // Still unread on core. Try again on the next answer or opening.
      }
    })();
  }, [answer, chatId, core, current, looking, upTo]);
  return { unread: opening.unread, unreadOpen: opening.unreadOpen };
};
