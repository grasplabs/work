import { chatIdSchema } from "@grasp-os/shared/ids";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { chatSession } from "../src/durable-objects.ts";
import { chatOf, says, testRunOpening } from "./agent-chat.ts";
import { allEvents } from "./audit-events.ts";
import { mockIdp } from "./idp.ts";
import { signedInWithRole } from "./sign-in.ts";

// What a chat's turn may send, and which writes of a chat app it may hold,
// decided in the chat's own object (chat-session.ts `turnGuard`,
// `heldWriteRefusal`): the behaviour its Workspace's checks have
// (chat-history.test.ts, agent.test.ts, chat-app-writes.test.ts),
// asserted again where they now live.

const idp = mockIdp();

const chatFor = async (...replies: Parameters<typeof chatOf>[1][]) => {
  const { userId } = await signedInWithRole(idp, "user");
  const made = await chatOf(userId, ...replies);
  const object = chatSession(env, {
    workspaceId: made.id,
    chatId: chatIdSchema.parse(made.chat.id),
  });
  return { ...made, userId, object };
};

describe("a chat's turn check in its own object", () => {
  // A run kept as having read a Knowledge collection, or a document
  // version it was handed there: nothing checks either now, so it can
  // never be shown readable again. Withheld, as any pin no check confirms
  // (history-access.ts), never sent.
  it("withholds a run whose history pins a Knowledge collection or document from every later request, and audits it once", async () => {
    const chat = await chatFor();
    const run = await chat.object.openCodeRun(
      chat.userId,
      crypto.randomUUID(),
      testRunOpening
    );
    await chat.object.recordRunReads(chat.userId, run, [
      "handbook",
      `brain-document:${JSON.stringify(["handbook", "doc-1", 1, "Departs"])}`,
    ]);
    await chat.object.endTurnRun(chat.userId, run, "completed");

    const first = await chat.object.turnGuard(chat.userId);
    const second = await chat.object.turnGuard(chat.userId);
    expect({ first, second }).toStrictEqual({
      first: { withheld: [run], sources: [] },
      second: { withheld: [run], sources: [] },
    });

    // Audited once, by the agent for its person: the run and each pin,
    // counted by kind (one no check names is `unknown`), never which.
    const events = await vi.waitFor(
      async () => {
        const all = await allEvents();
        const withheld = all.filter(
          ({ action, target }) =>
            action === "chat.history_withheld" && target?.id === chat.chat.id
        );
        expect(withheld.length).toBeGreaterThan(0);
        return withheld;
      },
      { timeout: 10_000, interval: 100 }
    );
    expect(
      events.map((event) => ({
        actor: event.actor.type,
        target: event.target,
        detail: event.detail,
      }))
    ).toStrictEqual([
      {
        actor: "agent",
        target: { type: "chat", id: chat.chat.id },
        detail: { workspace: chat.id, runs: 1, sources: 2, unknown: 2 },
      },
    ]);
  });

  it("carries everything the chat read from, and stops acting for a person who has left", async () => {
    const chat = await chatFor();
    const run = await chat.object.openCodeRun(
      chat.userId,
      crypto.randomUUID(),
      testRunOpening
    );
    await chat.object.recordSources(chat.userId, run, ["connection-1"]);
    const before = await chat.object.turnGuard(chat.userId);
    await env.DB.prepare("DELETE FROM members WHERE user_id = ?")
      .bind(chat.userId)
      .run();

    // A connection the agent may not read: its run withheld, both times.
    expect({
      before,
      after: await chat.object.turnGuard(chat.userId),
    }).toStrictEqual({
      before: { withheld: [run], sources: ["connection-1"] },
      after: {
        withheld: [run],
        sources: ["connection-1"],
        stop: "person_inactive",
      },
    });
  });
});

describe("a chat app's write checks in the chat's own object", () => {
  it("take a recipient only from what the person said in the chat, and an ID only from what it read", async () => {
    const chat = await chatFor(says("Noted."));
    await chat.ask("Reply to john.smith@acme.test about Q3.");
    const run = await chat.object.openCodeRun(
      chat.userId,
      crypto.randomUUID(),
      testRunOpening
    );
    await chat.object.keepRead(chat.userId, run, ["AAMkAD-00421"], {
      read: "mail",
      where: "outlook",
    });
    const inputs = ["messageId", "to", "body"];
    const refusalOf = async (input: Record<string, string>) =>
      await chat.object.heldWriteRefusal(chat.userId, input, inputs);

    // The chat's transcript holds the question once its turn is copied.
    await vi.waitFor(
      async () => {
        await expect(
          refusalOf({ to: "john.smith@acme.test" })
        ).resolves.toBeUndefined();
      },
      { timeout: 10_000, interval: 100 }
    );
    expect([
      await refusalOf({ to: "smith@acme.test" }),
      await refusalOf({ messageId: "AAMkAD-0042" }),
      await refusalOf({
        messageId: "AAMkAD-00421",
        to: "john.smith@acme.test",
      }),
    ]).toStrictEqual([
      "agent.write_recipient_unsaid",
      "agent.write_untraced",
      undefined,
    ]);
  });
});
