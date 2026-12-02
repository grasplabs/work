import type { ChatMade, ChatMessage } from "@grasp-os/shared/chat";
import { useEffect, useState } from "react";

import { readBack } from "./chat-watch.ts";
import type { ChatView } from "./follow-chat.ts";

// Whether Grasp's turn after a Build it ended (frame/setting-up.tsx): read
// from the chat itself, so a turn over before the page came, or a reload,
// lands where a turn seen ending would. The messages the tab has say it;
// one whose Build it lies before them reads the chat back to it, at most
// `builtPagesMost` pages, only for what is new and has no version yet,
// which is all this decides. Until it is decided it reads as answered: a
// new App shows "isn't ready yet", never a broken preview first.

/** How many pages before the tab's own a Build it is looked for (`ChatsApi.history`). */
export const builtPagesMost = 20;

/**
 * Whether the agent answered after the last Build it of `messages` that
 * made `made`; `undefined` when none of them made it.
 */
export const answeredAfterBuild = (
  messages: readonly ChatMessage[],
  made: ChatMade
): boolean | undefined => {
  const built = messages.findLastIndex(
    (message) =>
      message.role === "user" && message.built?.[made.kind]?.id === made.id
  );
  if (built === -1) {
    return undefined;
  }
  return messages.slice(built + 1).some(({ role }) => role === "assistant");
};

/**
 * Whether the agent answered after the last Build it of chat `chatId` that
 * made `made`: from the tab's `view`, else, when `fresh` (`made` has no
 * version yet), from the chat read back to that Build it. Answered, as
 * the page takes it, while that is being decided, and when the read back
 * fails or stops at `builtPagesMost` pages: a new App shows "isn't ready
 * yet" rather than a preview that may be broken. Not answered when none
 * made it, none answered yet, or the read back reached the chat's start
 * without its Build it.
 */
export const useAnsweredAfterBuild = (
  chatId: string | undefined,
  view: ChatView,
  made: ChatMade | undefined,
  fresh: boolean
): boolean => {
  const shown =
    made === undefined ? undefined : answeredAfterBuild(view.messages, made);
  const key =
    chatId === undefined || made === undefined
      ? undefined
      : `${chatId} ${made.kind} ${made.id}`;
  const needed =
    fresh && shown === undefined && view.loaded && view.older ? key : undefined;
  const [read, setRead] = useState<{ key: string; answered: boolean }>();
  const kind = made?.kind;
  const id = made?.id;
  useEffect(() => {
    if (
      needed === undefined ||
      chatId === undefined ||
      kind === undefined ||
      id === undefined
    ) {
      return () => {
        // Nothing read.
      };
    }
    const target = { kind, id };
    // Leaving the page, or another subject, stops the pages still to read.
    const reading = new AbortController();
    void (async () => {
      const back = await readBack(
        chatId,
        (messages) => answeredAfterBuild(messages, target) !== undefined,
        builtPagesMost,
        reading.signal
      );
      if (reading.signal.aborted) {
        return;
      }
      const found =
        back === undefined
          ? undefined
          : answeredAfterBuild(back.messages, target);
      // Failed or stopped at the cap: taken as answered, as while deciding.
      setRead({
        key: needed,
        answered: found ?? (back === undefined || back.older),
      });
    })();
    return () => {
      reading.abort();
    };
  }, [needed, chatId, kind, id]);
  if (shown !== undefined) {
    return shown;
  }
  if (!fresh || key === undefined) {
    return false;
  }
  // The whole chat is in the view, without its Build it: not made here.
  if (view.loaded && !view.older) {
    return false;
  }
  return read?.key === key ? read.answered : true;
};
