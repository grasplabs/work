import { useEffect, useRef, useState } from "react";

import { useCore } from "../core/use-core.ts";
import { frameChanged } from "../frame/frame-read.ts";
import { useTabShown } from "../hooks/use-tab-shown.ts";
import { markedRead } from "./chat-watch.ts";
import { pendingAsk } from "./composer/asked-questions-data.ts";
import type { ChatView } from "./follow-chat.ts";

export interface ChatOpening {
  unread: boolean | undefined;
  /** Counts each unread opening so a reopened dock remounts on a newer turn. */
  unreadOpen: number;
}

/** Below every answer's ID, and below the 0 of a chat with none. */
const noAnswer = -1;

/**
 * Whether `view` asks its person something that Home keeps counting until
 * answered (core's `asks:<chat>`): an open `askQuestions` call (skipping
 * trailing tool results and refused calls) or a turn parked on a web search
 * or routine decision.
 */
const asksIn = ({
  messages,
  running,
  waits,
}: Pick<ChatView, "messages" | "running"> & Partial<Pick<ChatView, "waits">>) =>
  pendingAsk(messages, running) !== undefined ||
  (!running &&
    (waits?.waiting.some(
      ({ kind }) => kind === "webSearch" || kind === "routine"
    ) ??
      false));

/**
 * Core clears the sidebar dot on every device. Mark through the newest
 * message shown on opening and when a turn ends, never past what this
 * tab has received. A hidden tab or a closed dock counts as a new opening
 * when the person comes back. Only mounting the conversation or opening
 * the dock again chooses a new scroll position.
 */
export const useMarkRead = (
  chatId: string | undefined,
  view: Pick<
    ChatView,
    "messages" | "running" | "loaded" | "stale" | "resuming" | "seenUpTo"
  > &
    Partial<Pick<ChatView, "waits">>,
  seen: boolean
): ChatOpening => {
  const core = useCore();
  const looking = useTabShown() && seen;
  const current = view.loaded && view.stale !== true && view.resuming !== true;
  const upTo = view.messages.at(-1)?.id;
  const asks = asksIn(view);
  const answer = view.running
    ? undefined
    : (view.messages.findLast(({ role }) => role === "assistant")?.id ?? 0);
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
  const marked = useRef<
    { chatId: string; answer: number; upTo: number; asks: boolean } | undefined
  >(undefined);

  useEffect(() => {
    if (!looking || !current || chatId === undefined || upTo === undefined) {
      marked.current = undefined;
      return;
    }
    const same = marked.current?.chatId === chatId;
    if (
      same &&
      marked.current !== undefined &&
      (answer === undefined ||
        (answer <= marked.current.answer && upTo <= marked.current.upTo))
    ) {
      if (answer === undefined) {
        // Its turn's end is news with no new answer too: it stopped short.
        marked.current.answer = noAnswer;
      }
      if (asks) {
        marked.current.asks = true;
      }
      return;
    }
    const opened = !same;
    const answered =
      same &&
      marked.current?.asks === true &&
      (!asks || upTo > marked.current.upTo);
    // A stored reply can still be part of a running turn. Mark it again
    // when the turn ends and core updates the sidebar.
    marked.current = { chatId, answer: answer ?? noAnswer, upTo, asks };
    void (async () => {
      try {
        const previous = await core.withSession(
          async (session) => await session.chats.markRead(chatId, upTo),
          undefined,
          { repeatable: true }
        );
        markedRead(core, chatId, Math.max(upTo, previous ?? 0));
        if (answered || (opened && previous !== null && previous < upTo)) {
          // Home may have counted what the person now sees here, or the
          // question they answered, which it counts until then.
          frameChanged();
        }
      } catch {
        // Still unread on core. Try again on the next answer or opening.
      }
    })();
  }, [answer, asks, chatId, core, current, looking, upTo]);
  return { unread: opening.unread, unreadOpen: opening.unreadOpen };
};
