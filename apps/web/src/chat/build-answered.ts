import type { ChatMade, ChatMessage } from "@grasp-os/shared/chat";
import { useEffect, useState } from "react";

import { readBack } from "./chat-watch.ts";
import type { ChatView } from "./follow-chat.ts";

// What a chat says of the Build it that made an App or a workflow
// (frame/setting-up.tsx): read from the chat itself, so a turn over before
// the page came, or a reload, lands where a turn seen ending would. The
// messages the tab has say it; one whose Build it lies before them reads
// the chat back to it, at most `builtPagesMost` pages, only for what is
// new and has no version yet, which is all this decides. Not known until
// the chat's watch answered (a view kept from before may be behind), nor
// while the chat is read back. A read back that fails, or stops at the
// most pages, reads as answered: something new shows "isn't ready yet",
// never what may be broken.

/**
 * What the chat says of the Build it that made something: not known yet;
 * none (no Build it of it in the chat); there and not answered yet; or
 * answered after.
 */
export type BuildAnswer = "unknown" | "none" | "unanswered" | "answered";

/** How many pages before the tab's own a Build it is looked for (`ChatsApi.history`). */
const builtPagesMost = 20;

/**
 * Whether the agent answered after the last Build it of `messages` that
 * made `made`; `undefined` when none of them made it.
 */
const answeredAfterBuild = (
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
 * What reading chat `chatId` back found of the Build it it looked for:
 * answered after, not answered in what was read, none to its start, or
 * not read (the read failed, or stopped at `builtPagesMost` pages).
 */
type ReadBack = "answered" | "unanswered" | "none" | "unread";

/** What reading back to `made`'s Build it found (`back`; none when the read failed). */
const foundIn = (back: ChatView | undefined, made: ChatMade): ReadBack => {
  const answered =
    back === undefined ? undefined : answeredAfterBuild(back.messages, made);
  if (answered !== undefined) {
    return answered ? "answered" : "unanswered";
  }
  return back?.older === false ? "none" : "unread";
};

/**
 * What reading chat `chatId` back to `made`'s Build it found, read for
 * `needed` (a key of what is looked for), none while nothing is needed or
 * the read is on its way; read again as `needed` changes.
 */
const useReadBack = (
  needed: string | undefined,
  chatId: string | undefined,
  made: ChatMade | undefined
): { key: string; found: ReadBack } | undefined => {
  const [read, setRead] = useState<{ key: string; found: ReadBack }>();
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
        (page) => answeredAfterBuild(page, target) !== undefined,
        builtPagesMost,
        reading.signal
      );
      if (reading.signal.aborted) {
        return;
      }
      setRead({ key: needed, found: foundIn(back, target) });
    })();
    return () => {
      reading.abort();
    };
  }, [needed, chatId, kind, id]);
  return read;
};

/**
 * The Build it's answer, the Build it not among the messages of the
 * watch's own `view`: none where it wasn't looked for (`looked`) or the
 * view is the whole chat; not known while the read back is on its way
 * (`found` unset); else as reading back found it, a read that failed or
 * stopped short taken as answered.
 */
const answerBeyond = ({
  looked,
  view,
  found,
}: {
  looked: boolean;
  view: ChatView;
  found: ReadBack | undefined;
}): BuildAnswer => {
  if (!looked || !view.older) {
    return "none";
  }
  if (found === undefined) {
    return "unknown";
  }
  if (found === "unanswered") {
    // Every message of the view came after it: an answer among them.
    return view.messages.some(({ role }) => role === "assistant")
      ? "answered"
      : "unanswered";
  }
  return found === "unread" ? "answered" : found;
};

/**
 * What chat `chatId` says of the last Build it that made `made`
 * (`BuildAnswer`): from the tab's `view`, else, when `fresh` (`made` has
 * no version yet), from the chat read back to that Build it from the view
 * its watch sent (read again when that window changes). Not known while
 * its watch hasn't answered (`view` none yet, or kept from before), nor
 * while the read back is on its way. None without a chat or a subject.
 */
export const useAnsweredAfterBuild = (
  chatId: string | undefined,
  view: ChatView,
  made: ChatMade | undefined,
  fresh: boolean
): BuildAnswer => {
  const shown =
    made === undefined ? undefined : answeredAfterBuild(view.messages, made);
  // The view its watch sent, not one kept from before (`ChatView.stale`).
  const current = view.loaded && view.stale !== true;
  const key =
    chatId === undefined || made === undefined
      ? undefined
      : `${chatId} ${made.kind} ${made.id} ${view.messages[0]?.id ?? ""}`;
  const needed =
    fresh && shown === undefined && current && view.older ? key : undefined;
  const read = useReadBack(needed, chatId, made);
  if (key === undefined) {
    return "none";
  }
  if (!current) {
    return "unknown";
  }
  if (shown !== undefined) {
    return shown ? "answered" : "unanswered";
  }
  return answerBeyond({
    looked: fresh,
    view,
    found: read !== undefined && read.key === key ? read.found : undefined,
  });
};
