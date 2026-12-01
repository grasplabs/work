import type { ChatMessage, ChatToolEvent } from "@grasp-os/shared/chat";
import { describe, expect, it } from "vite-plus/test";

import { frameBytes } from "../src/chat-transcript.ts";
import { ChatUpdates } from "../src/chat-updates.ts";
import type { ChatState } from "../src/chat-updates.ts";
import { maxQueuedChat } from "../src/chats-rpc.ts";

// One follower's updates (chat-updates.ts): what one update carries,
// within what a page's follow holds, whatever was owed it at once.

const state: ChatState = {
  partial: null,
  output: null,
  running: false,
  queued: [],
  stopped: null,
  cutOff: false,
  held: 0,
  worked: 0,
  provenanceVersion: 0,
  checking: false,
  waiting: null,
};

/** A question of about `chars` characters, as a page is shown it. */
const question = (id: number, chars: number): ChatMessage => ({
  id,
  role: "user",
  text: "x".repeat(chars),
  at: new Date(0).toISOString(),
});

/** A call of the chat's code of about `chars` characters. */
const tool = (chars: number): ChatToolEvent => ({
  id: 1,
  callId: "call",
  method: "x".repeat(chars),
  target: null,
  summary: {},
  outcome: "ok",
  reason: null,
  at: new Date(0).toISOString(),
});

describe("a follower's updates", () => {
  it("carry no more than a page's follow holds, a frame of new messages, messages sent again and calls owed at once included, and send the rest next", () => {
    const updates = new ChatUpdates();
    // Each message's JSON is a little over its text.
    const share = frameBytes - 64 * 1024;
    updates.add([question(1, share)], [tool(1024 * 1024 - 1024)]);
    updates.sendAgain([0]);
    /** Message `0` as the chat reads it now. */
    const read = (ids: readonly number[]) => ({
      messages: ids.includes(0) ? [question(0, share)] : [],
      looked: ids,
    });
    const first = updates.next(state, () => ({ sources: [] }), read);
    const left = updates.againLeft;
    const second = updates.next(state, () => ({ sources: [] }), read);

    expect({
      fits: JSON.stringify(first).length <= maxQueuedChat,
      first: first.messages.map(({ id }) => id),
      left,
      second: second.messages.map(({ id }) => id),
    }).toStrictEqual({ fits: true, first: [1], left: true, second: [0] });
  });
});
