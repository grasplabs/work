import type { ChatMessage } from "@grasp-os/shared/chat";
import type { ChatPlanned, ChatPlanPart } from "@grasp-os/shared/chat-plans";
import { describe, expect, it } from "vite-plus/test";

import { pendingCard } from "./make-card.tsx";

// When a plan the chat proposed waits for the person.

const at = "2026-11-17T09:00:00.000Z";

const desk = {
  kind: "app",
  name: "Desk",
  does: "Open questions.",
} as const satisfies ChatPlanPart;

const plan: ChatPlanned = {
  callId: "call-plan",
  parts: [desk],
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

/** What the tool answered the call that proposed the plan. */
const result = (
  more: Partial<Extract<ChatMessage, { role: "result" }>>
): ChatMessage => ({
  id: 2,
  role: "result",
  callId: plan.callId,
  text: "",
  failed: false,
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
        [reply(1, { planned: plan }), result({ failed: true })],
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

  it("is a plan that needs an app only once core said which one that is", () => {
    const planned = reply(1, {
      planned: { ...plan, parts: [{ ...desk, needs: ["Outlook"] }] },
    });
    const needs = result({
      planNeeds: [
        {
          source: "native",
          provider: "microsoft",
          name: "Outlook",
          parts: ["app"],
        },
      ],
    });
    expect({
      before: pendingCard([planned], false),
      after: pendingCard([planned, needs], false),
    }).toStrictEqual({
      before: undefined,
      after: { kind: "planned", callId: plan.callId },
    });
  });
});
