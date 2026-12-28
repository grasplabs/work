import type { ChatPlan } from "@grasp-os/shared/chat-plans";
import { chatIdSchema } from "@grasp-os/shared/ids";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { chatSession } from "../src/platform/durable-objects.ts";
import {
  activeTurnIn,
  chatOf,
  pausedReply,
  says,
  toolStep,
  transcriptIn,
} from "./agent-chat.ts";
import { mockIdp } from "./idp.ts";
import type { ProviderReply } from "./model-provider.ts";
import { outcome, signedInWithRole } from "./sign-in.ts";

// Build it reads a plan of the chat's agent from the chat's own object, with
// the parts it makes of it (chat/session.ts `takePlan`), until it is built
// (`planBuilt`). How Build it goes: make.test.ts.

const idp = mockIdp();

const plan = {
  parts: [{ kind: "app", name: "Desk", does: "A list of open questions." }],
  who: "Just me",
  markdown: "## What you'll get\n\nEvery open question, oldest first.",
} as const satisfies ChatPlan;

/** A step of the model calling `tool` with `input`, and that call's ID. */
const called = (tool: string, input: Record<string, unknown>) => {
  const step = toolStep(tool, input);
  return { step, callId: step.toolCalls?.[0]?.id ?? "" };
};

/** A builder's chat answered by `replies`, its object, and an ask that waits until the object holds the turn. */
const chatFor = async (...replies: ProviderReply[]) => {
  const { userId } = await signedInWithRole(idp, "builder");
  const made = await chatOf(userId, ...replies);
  const ref = {
    workspaceId: made.id,
    chatId: chatIdSchema.parse(made.chat.id),
  };
  const object = chatSession(env, ref);
  const asked = async (text: string, callId: string) => {
    await made.ask(text);
    // The chat's transcript holds the call once its turn is shown.
    await vi.waitFor(
      async () => {
        const held = JSON.stringify(await transcriptIn(object)).includes(
          callId
        );
        expect(held).toBeTruthy();
      },
      { timeout: 10_000, interval: 100 }
    );
  };
  return { ...made, userId, ref, object, asked };
};

describe("a press taking a call in the chat's own object", () => {
  it("gives the same parts of a plan until it is built, then none, and refuses another person or a call the chat doesn't hold", async () => {
    const proposed = called("proposePlan", plan);
    const chat = await chatFor(proposed.step);
    await chat.asked("Keep track of open questions.", proposed.callId);
    const { userId: other } = await signedInWithRole(idp, "builder");

    const taken = await chat.object.takePlan(chat.userId, proposed.callId);
    // Nothing said it was built: the same parts, to go on with.
    const again = await chat.object.takePlan(chat.userId, proposed.callId);
    await chat.object.planBuilt(chat.userId, proposed.callId);

    expect({
      taken: {
        plan: taken.plan,
        parts: taken.parts.map(({ kind, name, begun }) => ({
          kind,
          name,
          begun,
        })),
      },
      again,
      built: await outcome(chat.object.takePlan(chat.userId, proposed.callId)),
      unknown: await outcome(chat.object.takePlan(chat.userId, "call_none")),
      otherPerson: await outcome(chat.object.takePlan(other, proposed.callId)),
    }).toStrictEqual({
      taken: { plan, parts: [{ kind: "app", name: null, begun: false }] },
      again: {
        plan,
        needs: [],
        parts: taken.parts.map((part) => ({ ...part, begun: true })),
      },
      built: "agent.plan_not_found",
      unknown: "agent.plan_not_found",
      otherPerson: "agent.chat_not_found",
    });
  });

  it("takes nothing the tool refused back to the model", async () => {
    // A plan with no part: refused to the model, which goes on.
    const empty = called("proposePlan", { parts: [], who: "Just me" });
    const chat = await chatFor(empty.step, says("Let me try again."));
    await chat.asked("Keep track of open questions.", empty.callId);

    await expect(
      outcome(chat.object.takePlan(chat.userId, empty.callId))
    ).resolves.toBe("agent.plan_not_found");
  });

  it("takes nothing while the chat's agent works, and the plan after", async () => {
    const proposed = called("proposePlan", plan);
    const working = pausedReply(says("Still thinking it over."), 5);
    const chat = await chatFor(proposed.step, working.reply);
    await chat.asked("Keep track of open questions.", proposed.callId);
    const answering = chat.ask("And one more thing?");
    await vi.waitFor(
      async () => {
        await expect(activeTurnIn(chat.object)).resolves.toBeDefined();
      },
      { timeout: 10_000, interval: 100 }
    );
    const busy = await outcome(
      chat.object.takePlan(chat.userId, proposed.callId)
    );
    working.release();
    await answering;
    await vi.waitFor(
      async () => {
        await expect(activeTurnIn(chat.object)).resolves.toBeUndefined();
      },
      { timeout: 10_000, interval: 100 }
    );

    const after = await chat.object.takePlan(chat.userId, proposed.callId);
    expect({ busy, after: after.plan }).toStrictEqual({
      busy: "agent.busy",
      after: plan,
    });
  });
});
