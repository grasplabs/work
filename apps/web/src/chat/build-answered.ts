import type { ChatMade, ChatMessage } from "@grasp-os/shared/chat";
import { useEffect, useState } from "react";

import { readBack } from "./chat-watch.ts";
import type { ChatView } from "./follow-chat.ts";

// Whether Grasp's turn after a Build it ended (frame/setting-up.tsx): read
// from the chat itself, so a turn over before the page came, or a reload,
// lands where a turn seen ending would. The messages the tab has say it;
// one whose Build it lies before them reads the chat back to it, at most
// `builtPagesMost` pages, only for what is new and has no version yet,
// which is all this decides. Not known until the chat's watch answered:
// a view kept from before may be behind. Once it answered, a read back
// still on its way, failed or stopped short reads as answered: a new App
// shows "isn't ready yet", never a broken preview first.

/**
 * What the chat says of the Build it that made something: answered after
 * it, not (none answered yet, or not made in this chat), or not known yet
 * (its watch hasn't answered).
 */
export type BuildAnswer = "answered" | "unanswered" | "unknown";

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
 * What reading chat `chatId` back found of the Build it it looked for:
 * answered after, not answered in what was read, none to its start, or
 * not known (the read failed, or stopped at `builtPagesMost` pages).
 */
type ReadBack = "answered" | "unanswered" | "none" | "unknown";

/** What reading back to `made`'s Build it found (`back`; none when the read failed). */
const foundIn = (back: ChatView | undefined, made: ChatMade): ReadBack => {
  const answered =
    back === undefined ? undefined : answeredAfterBuild(back.messages, made);
  if (answered !== undefined) {
    return answered ? "answered" : "unanswered";
  }
  return back?.older === false ? "none" : "unknown";
};

/**
 * Whether the page takes it as answered, the Build it not in the watch's
 * own `view`, from what reading back `found`.
 */
const answeredAsRead = (view: ChatView, found: ReadBack): boolean => {
  // The whole chat is in the view, without its Build it: not made here.
  if (!view.older) {
    return false;
  }
  if (found === "unanswered") {
    // Every message of the view came after it: an answer among them.
    return view.messages.some(({ role }) => role === "assistant");
  }
  return found !== "none";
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
 * The Build it's answer, the Build it not among the messages the chat
 * shows: none to look for (`looked` false), or, following the chat
 * stopped before its watch answered (`current` false), answered, as a
 * read back that fails; else as reading back `found`.
 */
const answerBeyond = ({
  looked,
  current,
  view,
  found,
}: {
  looked: boolean;
  current: boolean;
  view: ChatView;
  found: ReadBack;
}): BuildAnswer => {
  if (!looked) {
    return "unanswered";
  }
  if (!current) {
    return "answered";
  }
  return answeredAsRead(view, found) ? "answered" : "unanswered";
};

/**
 * What chat `chatId` says of the last Build it that made `made`
 * (`BuildAnswer`): from the tab's `view`, else, when `fresh` (`made` has
 * no version yet), from the chat read back to that Build it from the view
 * its watch sent (read again when that window changes). Not known while
 * its watch hasn't answered (`view` none yet, or kept from before), unless
 * following it stopped (`followFailed`): then what the chat shows decides.
 * Answered, as the page takes it, while the read back is on its way, and
 * when it fails or stops at `builtPagesMost` pages: a new App shows "isn't
 * ready yet" rather than a preview that may be broken. Not answered when
 * none made it, none answered yet, or the read back reached the chat's
 * start without its Build it.
 */
export const useAnsweredAfterBuild = (
  chatId: string | undefined,
  view: ChatView,
  made: ChatMade | undefined,
  fresh: boolean,
  followFailed: boolean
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
  // Not known until its watch answers: a kept view may be behind.
  if (chatId !== undefined && !current && !followFailed) {
    return "unknown";
  }
  if (shown !== undefined) {
    return shown ? "answered" : "unanswered";
  }
  return answerBeyond({
    looked: fresh && key !== undefined,
    current,
    view,
    found: read !== undefined && read.key === key ? read.found : "unknown",
  });
};
