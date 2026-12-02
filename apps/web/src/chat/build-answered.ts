import type { ChatMade, ChatMessage } from "@grasp-os/shared/chat";
import { useEffect, useState } from "react";

import { readBack } from "./chat-watch.ts";
import type { ChatView } from "./follow-chat.ts";

// Whether Grasp's turn after a Build it ended (frame/setting-up.tsx): read
// from the chat itself, so a turn over before the page came, or a reload,
// lands where a turn seen ending would. The messages the tab has say it;
// one whose Build it lies before them reads the chat back to it, at most
// `builtPagesMost` pages, only for what is new and has no version yet,
// which is all this decides.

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
 * version yet), from the chat read back to that Build it. False while none
 * made it, none answered yet, it is being read, or it lies further back
 * than `builtPagesMost` pages.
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
    let current = true;
    void (async () => {
      const back = await readBack(
        chatId,
        (messages) => answeredAfterBuild(messages, target) !== undefined,
        builtPagesMost
      );
      const answered =
        back === undefined ? false : answeredAfterBuild(back.messages, target);
      if (current) {
        setRead({ key: needed, answered: answered === true });
      }
    })();
    return () => {
      current = false;
    };
  }, [needed, chatId, kind, id]);
  return shown ?? (read !== undefined && read.key === key && read.answered);
};
