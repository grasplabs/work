import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { personalWorkspaceId } from "../src/chats-rpc.ts";
import { workspace } from "../src/durable-objects.ts";
import { model } from "./agent-chat.ts";
import { mockIdp } from "./idp.ts";
import { outcome, signedInApi } from "./sign-in.ts";
import { startedChat, startedThrough } from "./started-chats.ts";

const idp = mockIdp();
describe("agent setup history", () => {
  it("refuses new setup starts and mentions even for an admin", async () => {
    const person = await signedInApi(idp, "admin");
    const { chats } = person.api;

    const start = {
      key: crypto.randomUUID(),
      title: "New agent",
      make: { kind: "agent" as const, toolClasses: [] },
    };
    await expect(
      outcome(chats.send(crypto.randomUUID(), { text: "Hi", model, start }))
    ).resolves.toBe("agent.invalid_request");
    await expect(
      outcome(startedThrough(chats, start.title, start))
    ).resolves.toBe("agent.invalid_request");
    await expect(
      outcome(startedChat(person, start.title, start))
    ).resolves.toBe("agent.invalid_request");
    const chat = await startedChat(person, "Notes");
    await expect(
      outcome(
        chats.send(chat.id, {
          text: "Hi",
          model,
          mentions: [{ kind: "agent", id: "organization" }],
        })
      )
    ).resolves.toBe("agent.invalid_request");
  });

  it("opens a saved setup but refuses turns and decisions before they have effects", async () => {
    const person = await signedInApi(idp, "user");
    const { chats } = person.api;
    const { id } = await startedChat(person, "Previous setup");
    const stub = workspace(env, personalWorkspaceId(person.userId));
    await runInDurableObject(stub, (_, state) => {
      state.storage.sql.exec(
        "UPDATE chats SET make_kind = 'agent', made_agent_id = 'scout' WHERE id = ?",
        id
      );
    });
    await expect(chats.summary(id)).resolves.toMatchObject({
      make: { kind: "agent" },
      madeAgentId: "scout",
    });
    await expect(
      chats.history(id, Number.MAX_SAFE_INTEGER)
    ).resolves.toMatchObject({ messages: [] });
    expect({
      send: await outcome(chats.send(id, { text: "Change it", model })),
      resume: await outcome(chats.continueTurn(id, { model })),
      retry: await outcome(chats.askAgain(id, { model })),
      rate: await outcome(chats.rate(id, 1, null)),
      file: await outcome(
        chats.attachFile(id, {
          name: "notes.txt",
          bytes: new TextEncoder().encode("Notes"),
        })
      ),
      grant: await outcome(chats.grantConnection(id, crypto.randomUUID())),
      held: await outcome(
        chats.confirmHeldCall(id, crypto.randomUUID(), "hash")
      ),
    }).toStrictEqual({
      send: "agent.invalid_request",
      resume: "agent.invalid_request",
      retry: "agent.invalid_request",
      rate: "agent.invalid_request",
      file: "agent.invalid_request",
      grant: "agent.invalid_request",
      held: "agent.invalid_request",
    });
  });
});
