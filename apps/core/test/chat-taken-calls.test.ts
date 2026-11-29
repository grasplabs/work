import type { AgentDraft } from "@grasp-os/shared/agents";
import type { ChatPlan } from "@grasp-os/shared/chat";
import { chatIdSchema } from "@grasp-os/shared/ids";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { chatSession } from "../src/durable-objects.ts";
import { chatOf, pausedReply, says, toolStep } from "./agent-chat.ts";
import { mockIdp } from "./idp.ts";
import type { ProviderReply } from "./model-provider.ts";
import { outcome, signedInWithRole } from "./sign-in.ts";

// Build it, Make it and Change it take a call of the chat's agent once,
// in the chat's own object (chat-session.ts `takePlan`, `takeAgentDraft`,
// `takeAgentChange`): the behaviour its Workspace's takes have
// (make.test.ts, agent-from-chat.test.ts), asserted again where they now
// live, and kept across the take-over.

const idp = mockIdp();

const plan = {
  parts: [{ kind: "app", name: "Desk", does: "A list of open questions." }],
  who: "Just me",
} as const satisfies ChatPlan;

const draft = {
  name: "HR helper",
  job: "Checks incoming mail for HR once a week.",
  instructions: "Every Monday, read HR's new mail and sum it up.",
  whose: "own",
} as const satisfies AgentDraft;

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
    // The chat's transcript holds the call once its turn is copied.
    await vi.waitFor(
      async () => {
        const held = await runInDurableObject(object, (_instance, state) =>
          state.storage.sql
            .exec<{ message: string }>("SELECT message FROM messages")
            .toArray()
            .some(({ message }) => message.includes(callId))
        );
        expect(held).toBeTruthy();
      },
      { timeout: 10_000, interval: 100 }
    );
  };
  return { ...made, userId, ref, object, asked };
};

describe("a press taking a call in the chat's own object", () => {
  it("takes a plan once, gives it back when Build it made nothing, and refuses another person or a call the chat doesn't hold", async () => {
    const proposed = called("proposePlan", plan);
    const chat = await chatFor(proposed.step);
    await chat.asked("Keep track of open questions.", proposed.callId);
    const { userId: other } = await signedInWithRole(idp, "builder");

    const taken = await chat.object.takePlan(chat.userId, proposed.callId);
    const again = await outcome(
      chat.object.takePlan(chat.userId, proposed.callId)
    );
    await chat.object.releaseCall(chat.userId, "proposePlan", proposed.callId);
    const released = await chat.object.takePlan(chat.userId, proposed.callId);

    expect({
      taken,
      again,
      released,
      unknown: await outcome(chat.object.takePlan(chat.userId, "call_none")),
      notAString: await outcome(chat.object.takePlan(chat.userId, 7)),
      otherPerson: await outcome(chat.object.takePlan(other, proposed.callId)),
      // A plan is no agent's draft.
      asDraft: await outcome(
        chat.object.takeAgentDraft(chat.userId, proposed.callId)
      ),
    }).toStrictEqual({
      taken: plan,
      again: "agent.plan_not_found",
      released: plan,
      unknown: "agent.plan_not_found",
      notAString: "agent.plan_not_found",
      otherPerson: "agent.chat_not_found",
      asDraft: "agent.draft_not_found",
    });
  });

  it("takes nothing the tool refused back to the model", async () => {
    // A change to one of the company's agents, which only an admin drafts:
    // in the tool's bounds, refused to the model, which goes on.
    const change = called("draftAgentChange", {
      agent: "HR helper",
      whose: "company",
      job: "Checks HR's mail every day.",
    });
    const chat = await chatFor(change.step, says("Only an admin can."));
    await chat.asked(
      "Have the company's HR helper check daily.",
      change.callId
    );

    await expect(
      outcome(chat.object.takeAgentChange(chat.userId, change.callId))
    ).resolves.toBe("agent.draft_not_found");
  });

  it("takes nothing while the chat's agent works, and the plan after", async () => {
    const proposed = called("proposePlan", plan);
    const working = pausedReply(says("Still thinking it over."), 5);
    const chat = await chatFor(proposed.step, working.reply);
    await chat.asked("Keep track of open questions.", proposed.callId);
    const answering = chat.ask("And one more thing?");
    await vi.waitFor(
      async () => {
        await expect(chat.object.activeTurn()).resolves.toBeDefined();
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
        await expect(chat.object.activeTurn()).resolves.toBeUndefined();
      },
      { timeout: 10_000, interval: 100 }
    );

    expect({
      busy,
      after: await chat.object.takePlan(chat.userId, proposed.callId),
    }).toStrictEqual({ busy: "agent.busy", after: plan });
  });

  it("names the agent Make it made of a draft it couldn't tell, taking it again, and says when a change was drafted", async () => {
    const drafted = called("draftAgent", draft);
    const change = called("draftAgentChange", {
      agent: "HR helper",
      whose: "own",
      job: "Checks HR's mail every day.",
    });
    const chat = await chatFor(drafted.step, change.step);
    await chat.asked("Make me an HR agent.", drafted.callId);
    const before = Date.now();
    await chat.asked("Have it check every day.", change.callId);
    const agentId = crypto.randomUUID();

    const first = await chat.object.takeAgentDraft(chat.userId, drafted.callId);
    await chat.object.keepAgentDraftMade(chat.userId, drafted.callId, agentId);
    const second = await chat.object.takeAgentDraft(
      chat.userId,
      drafted.callId
    );
    const changed = await chat.object.takeAgentChange(
      chat.userId,
      change.callId
    );

    expect({
      first,
      second,
      changeTaken: changed.change.job,
      draftedSince: changed.at.getTime() >= before - 1000,
      third: await outcome(
        chat.object.takeAgentDraft(chat.userId, drafted.callId)
      ),
    }).toStrictEqual({
      first: { draft, made: null },
      second: { draft, made: agentId },
      changeTaken: "Checks HR's mail every day.",
      draftedSince: true,
      third: "agent.draft_not_found",
    });
  });
});
