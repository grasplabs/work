import { sha256Hex } from "@grasp-os/shared/encoding";
import { chatIdSchema } from "@grasp-os/shared/ids";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { heldStartMs } from "../src/held-starts.ts";
import { chatSession } from "../src/platform/durable-objects.ts";
import { chatOf } from "./agent-chat.ts";
import { allEvents } from "./audit-events.ts";
import { mockIdp } from "./idp.ts";
import { outcome, signedInWithRole } from "./sign-in.ts";

// App writes held in a chat for its person, in the chat's own object
// (chat-held-calls.ts): the behaviour its Workspace's held calls have
// (chat-private-writes.test.ts), asserted again where they now live.

const idp = mockIdp();

const chatFor = async () => {
  const { userId } = await signedInWithRole(idp, "user");
  const made = await chatOf(userId);
  const object = chatSession(env, {
    workspaceId: made.id,
    chatId: chatIdSchema.parse(made.chat.id),
  });
  const appId = crypto.randomUUID();
  const holdOf = async (title: string, now: number) =>
    await object.holdAppCall(
      userId,
      {
        agentId: made.agent.agentId,
        appId,
        function: "notes.create",
        kind: "mutation",
        request: title,
        requestHash: await sha256Hex(title),
      },
      now
    );
  return { ...made, userId, object, holdOf };
};

describe("App writes held in a chat's own object", () => {
  it("keep the order asked, held in the same millisecond too: each later than the one before", async () => {
    const chat = await chatFor();
    const now = Date.now();
    const first = await chat.holdOf("first", now);
    const second = await chat.holdOf("second", now);
    const listed = await chat.object.heldAppCalls(chat.userId, "web", now);
    expect({
      later: second.heldAt > first.heldAt,
      listed: listed.map(({ request }) => request),
    }).toStrictEqual({ later: true, listed: ["first", "second"] });
  });

  it("hold the same request once while it waits, and are decided once, confirmed only for the request shown", async () => {
    const chat = await chatFor();
    const now = Date.now();
    const held = await chat.holdOf("once", now);
    const again = await chat.holdOf("once", now);
    const wrong = await outcome(
      chat.object.decideHeldAppCall(
        { userId: chat.userId, staff: false },
        "web",
        held.id,
        { confirm: true, requestHash: "0".repeat(64) },
        now
      )
    );
    const confirmed = await chat.object.decideHeldAppCall(
      { userId: chat.userId, staff: false },
      "web",
      held.id,
      { confirm: true, requestHash: held.requestHash },
      now
    );
    const twice = await outcome(
      chat.object.decideHeldAppCall(
        { userId: chat.userId, staff: false },
        "web",
        held.id,
        { confirm: false },
        now
      )
    );
    const stored = await runInDurableObject(chat.object, (_instance, state) =>
      state.storage.sql
        .exec<{ status: string; request: string | null }>(
          "SELECT status, request FROM held_app_calls"
        )
        .toArray()
    );
    expect({
      same: again.id === held.id,
      wrong,
      request: confirmed.request,
      twice,
      stored,
      listed: await chat.object.heldAppCalls(chat.userId, "web", now),
    }).toStrictEqual({
      same: true,
      wrong: "agent.held_call_not_found",
      request: "once",
      twice: "agent.held_call_not_found",
      stored: [{ status: "confirmed", request: null }],
      listed: [],
    });
  });

  it("end past their day, never listed or confirmed after, the end recorded once", async () => {
    const chat = await chatFor();
    const now = Date.now();
    const held = await chat.holdOf("late", now);
    const later = now + heldStartMs + 1;
    const listed = await chat.object.heldAppCalls(chat.userId, "web", later);
    const confirmed = await outcome(
      chat.object.decideHeldAppCall(
        { userId: chat.userId, staff: false },
        "web",
        held.id,
        { confirm: true, requestHash: held.requestHash },
        later
      )
    );
    const recorded = await runInDurableObject(chat.object, (_instance, state) =>
      state.storage.sql
        .exec<{ status: string; request: string | null }>(
          "SELECT status, request FROM held_app_calls"
        )
        .toArray()
    );
    const ended = await vi.waitFor(async () => {
      const all = await allEvents();
      const lapsed = all.filter(
        (event) =>
          event.action === "chat.app_call.lapsed" &&
          event.detail.held === held.id
      );
      expect(lapsed.length).toBeGreaterThan(0);
      return lapsed;
    });
    expect({
      listed,
      confirmed,
      recorded,
      ended: ended.length,
    }).toStrictEqual({
      listed: [],
      confirmed: "agent.held_call_not_found",
      recorded: [{ status: "lapsed", request: null }],
      ended: 1,
    });
  });

  it("are refused anyone but the chat's person, and listed only where the chat came through", async () => {
    const chat = await chatFor();
    const { userId: other } = await signedInWithRole(idp, "user");
    const now = Date.now();
    await chat.holdOf("mine", now);
    expect({
      other: await outcome(chat.object.heldAppCalls(other, "web", now)),
      elsewhere: await outcome(
        chat.object.heldAppCalls(chat.userId, "teams", now)
      ),
    }).toStrictEqual({
      other: "agent.chat_not_found",
      elsewhere: "agent.chat_not_found",
    });
  });
});
