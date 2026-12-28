import type { ChatMessage } from "@grasp-os/shared/chat";
import type { ChatPlanned } from "@grasp-os/shared/chat-plans";
import { describe, expect, it } from "vite-plus/test";

import { pendingCard } from "./make-card.tsx";

// When a plan the chat proposed waits for the person.

const at = "2026-11-17T09:00:00.000Z";

const plan: ChatPlanned = {
  callId: "call-plan",
  parts: [{ kind: "app", name: "Desk", does: "Open questions." }],
  who: "Just me",
};

const said = (id: number): ChatMessage => ({
  id,
  role: "user",
  text: "Something else.",
  at,
});

const reply = (
  id: number,
  more: Partial<Extract<ChatMessage, { role: "assistant" }>>
): ChatMessage => ({
  id,
  role: "assistant",
  text: "",
  code: [],
  tools: [],
  end: "done",
  at,
  ...more,
});

describe("the card that waits for the person", () => {
  it("is the latest reply's, never an earlier one, none once something was said, none while the chat works, and none the tool refused", () => {
    const planAgain = [
      reply(1, { planned: { ...plan, callId: "call-first" } }),
      said(2),
      reply(3, { planned: plan }),
    ];
    expect({
      latest: pendingCard(planAgain, false),
      plan: pendingCard([reply(1, { planned: plan })], false),
      saidSince: pendingCard([reply(1, { planned: plan }), said(2)], false),
      running: pendingCard(planAgain, true),
      refused: pendingCard(
        [
          reply(1, { planned: plan }),
          {
            id: 2,
            role: "result",
            callId: plan.callId,
            text: "Propose again within its parameters.",
            failed: true,
            at,
          },
        ],
        false
      ),
    }).toStrictEqual({
      latest: { kind: "planned", callId: "call-plan" },
      plan: { kind: "planned", callId: "call-plan" },
      saidSince: undefined,
      running: undefined,
      refused: undefined,
    });
  });
});
