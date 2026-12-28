// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vite-plus/test";

import {
  activeChat,
  forgetActiveChats,
  forgetChat,
  setActiveChat,
} from "./active-chat.ts";
import { slotOf } from "./chat-subject.ts";
import {
  draftFilesAt,
  draftFor,
  draftKeyOf,
  forgetDrafts,
  keepDraft,
  keepDraftFiles,
  keepUnsent,
  unsentAt,
} from "./composer/drafts.ts";

// The tab's open chats, as a deleted chat leaves them: it is open in none
// of them, an App's slot included, so the App's workspace asks core for
// its chat again, nor is what was typed and picked for it kept; every
// other open chat stays, with its own.

/** What is kept of what was typed, picked and not sent for `chatId`. */
const left = (chatId: string) => ({
  words: draftFor("ada", chatId, "chat").text,
  files: draftFilesAt(draftKeyOf("ada", chatId, "chat")).map(
    ({ file }) => file.name
  ),
  stored: localStorage.getItem(draftKeyOf("ada", chatId, "chat")) !== null,
  unsent: unsentAt(draftKeyOf("ada", chatId, "chat"))?.key,
});

describe(forgetChat, () => {
  afterEach(() => {
    forgetActiveChats();
    forgetDrafts();
  });

  it("closes a deleted chat wherever the tab holds it open, and no other", () => {
    setActiveChat("chat-deleted", "chat");
    setActiveChat("chat-deleted", slotOf({ kind: "app", id: "invoices" }));
    setActiveChat("chat-kept", slotOf({ kind: "app", id: "holidays" }));

    forgetChat("chat-deleted");

    expect({
      chat: activeChat(),
      invoices: activeChat(slotOf({ kind: "app", id: "invoices" })),
      holidays: activeChat(slotOf({ kind: "app", id: "holidays" })),
      stored: sessionStorage.getItem("grasp.chat.slot.app:invoices"),
    }).toStrictEqual({
      chat: undefined,
      invoices: undefined,
      holidays: "chat-kept",
      stored: null,
    });
  });

  it("lets go of what was typed, picked and not sent for a deleted chat, and of no other's", () => {
    for (const chatId of ["chat-deleted", "chat-kept"]) {
      keepDraft("ada", chatId, "chat", { text: "Who owes us?", mentions: [] });
      keepDraftFiles(draftKeyOf("ada", chatId, "chat"), [
        { id: chatId, file: new File(["a,b"], "rows.csv") },
      ]);
      keepUnsent(draftKeyOf("ada", chatId, "chat"), {
        key: "key-1",
        at: "2026-12-01T09:00:00.000Z",
        question: "Who owes us?",
        asked: "",
        chatId,
      });
    }

    forgetChat("chat-deleted");

    expect({
      deleted: left("chat-deleted"),
      kept: left("chat-kept"),
    }).toStrictEqual({
      deleted: { words: "", files: [], stored: false, unsent: undefined },
      kept: {
        words: "Who owes us?",
        files: ["rows.csv"],
        stored: true,
        unsent: "key-1",
      },
    });
  });
});
