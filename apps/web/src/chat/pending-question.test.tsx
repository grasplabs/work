// @vitest-environment happy-dom
import type { ChatMessage } from "@grasp-os/shared/chat";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { forgetChat } from "./active-chat.ts";
import { draftFor, keepDraft } from "./drafts.ts";
import {
  forgetNotSent,
  keepNotSent,
  shownNotSent,
  shownPending,
} from "./pending-question.ts";
import type { PendingQuestion, UnsentQuestion } from "./pending-question.ts";

// The question on its way, drawn until core's copy of it comes, and kept
// in the thread as not sent if core doesn't take it. These start from the
// ways it could go wrong: drawn twice once core's copy is there, gone
// before it is, still said to be unsent once core has it after all, its
// words lost with the page, or left behind once the chat is deleted.

const at = "2026-11-26T09:00:00.000Z";

const asked = (id: number, text: string, key?: string): ChatMessage => ({
  id,
  role: "user",
  text,
  ...(key === undefined ? {} : { key }),
  at,
});

const pending: PendingQuestion = {
  text: "Yes",
  mentions: [],
  files: [],
  at,
  queues: false,
  key: "key-1",
  asked: "",
  owner: "start",
  state: "sending",
};

const refused: UnsentQuestion = {
  ...pending,
  why: "The chat is full.",
  mayPass: false,
  userId: "ada",
};

describe("the question on its way", () => {
  it("is drawn until core's copy comes, even when an earlier question had the same words", () => {
    const before = [asked(1, "Yes"), asked(2, "Done?")];

    expect({
      waiting: shownPending(pending, before),
      taken: shownPending({ ...pending, state: "sent" }, [
        ...before,
        asked(3, "Yes", "key-1"),
      ]),
    }).toStrictEqual({
      waiting: pending,
      taken: undefined,
    });
  });

  it("sent while Grasp works and withdrawn by a stop before its send came back, goes once core keeps it as not answered under its key", () => {
    const queuing = { ...pending, queues: true, state: "sent" as const };
    const before = [asked(1, "Send Ben the invoice.")];
    const kept: ChatMessage = {
      id: 2,
      role: "unanswered",
      text: "Yes",
      key: "key-1",
      at,
    };

    expect({
      onItsWay: shownPending(queuing, before),
      kept: shownPending(queuing, [...before, kept]),
    }).toStrictEqual({ onItsWay: queuing, kept: undefined });
  });

  it("sent in the words of a question queued already, is drawn until core queues it too", () => {
    const again = { ...pending, queues: true };
    const older = { id: "7", text: "Yes", key: "key-0" };

    expect({
      older: shownPending(again, [], [older]),
      both: shownPending(
        again,
        [],
        [older, { id: "8", text: "Yes", key: "key-1" }]
      ),
    }).toStrictEqual({ older: again, both: undefined });
  });

  it("stays put while an older queued question is taken and kept, and goes only once core keeps it under its own key", () => {
    const before = [asked(1, "Yes"), asked(2, "Done?")];
    // An older question, queued behind an answer, is taken and kept while
    // this one is still on its way (its file uploading).
    const older = asked(3, "And the totals?", "key-0");
    // The same words asked meanwhile from another tab, under its own key.
    const otherTab = asked(4, "Yes", "key-2");
    const own = asked(5, "Yes", "key-1");

    expect({
      olderTaken: shownPending(pending, [...before, older]),
      otherTab: shownPending(pending, [...before, older, otherTab]),
      ownKept: shownPending(pending, [...before, older, otherTab, own]),
    }).toStrictEqual({
      olderTaken: pending,
      otherTab: pending,
      ownKept: undefined,
    });
  });

  it("not sent, is drawn until core turns out to have it after all", () => {
    const other = asked(1, "Yes", "key-0");

    expect({
      notThere: shownNotSent([refused], [other]),
      there: shownNotSent([refused], [other, asked(2, "Yes", "key-1")]),
      queued: shownNotSent(
        [refused],
        [other],
        [{ id: "8", text: "Yes", key: "key-1" }]
      ),
    }).toStrictEqual({ notThere: [refused], there: [], queued: [] });
  });

  describe("not sent, when the page goes", () => {
    afterEach(() => {
      forgetNotSent("chat-1", refused);
      localStorage.clear();
    });

    it("leaves its words in the chat's draft, before what was typed since", () => {
      keepDraft("ada", "chat-1", "chat", { text: "And no", mentions: [] });
      keepNotSent("chat-1", refused);

      window.dispatchEvent(new Event("pagehide"));

      expect(draftFor("ada", "chat-1", "chat").text).toBe("Yes\n\nAnd no");
    });

    it("leaves nothing of a chat that was deleted", () => {
      keepNotSent("chat-1", refused);
      forgetChat("chat-1");

      window.dispatchEvent(new Event("pagehide"));

      expect(draftFor("ada", "chat-1", "chat").text).toBe("");
    });
  });
});
