import { chatIdSchema } from "@grasp-os/shared/ids";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { chatSession } from "../src/durable-objects.ts";
import { chatOf, testRunOpening } from "./agent-chat.ts";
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
