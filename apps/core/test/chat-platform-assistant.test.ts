import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { chatAgentId, personalWorkspaceId } from "../src/chats-rpc.ts";
import { workspace } from "../src/durable-objects.ts";
import { chatObjectOf, says } from "./agent-chat.ts";
import { allEvents } from "./audit-events.ts";
import { mockIdp } from "./idp.ts";
import { saveInstructions } from "./instruction-saves.ts";
import { fakeProviderFor } from "./model-provider.ts";
import type { FakeProvider } from "./model-provider.ts";
import { signedInApi, unique } from "./sign-in.ts";

// Every chat, in Grasp and in a chat app, runs as the platform's assistant
// (`chatAgentId`) with Grasp's own instructions: the company's agents don't
// answer in chats yet. The ways it can fail, which these start from: what
// an admin sets on the agents pages for the first agent (Stephen: a name,
// an instruction file, a document, a model, a pause) reaching a chat or a
// Teams conversation; a chat whose stored agent is one of the company's
// agents answering as it.

const idp = mockIdp();

const setUpTime = { timeout: 120_000 };

/** The models the organization chose: the person's default first. */
const [model, otherModel] = [
  "anthropic/claude-sonnet-4-5",
  "anthropic/claude-haiku-4-5",
] as const;
const models = [model, otherModel];

const isTurn = (body: unknown): body is Record<string, unknown> =>
  typeof body === "object" && body !== null && "tools" in body;

/** What decides what a turn is told: its system prompt, its tools and its model. */
const toldOf = (body: Record<string, unknown>) => ({
  system: body.system,
  tools: body.tools,
  model: body.model,
});

/** What the next turn's first request to the model was told, once `go` asked it. */
const nextTurn = async (provider: FakeProvider, go: () => Promise<unknown>) => {
  const before = provider.requests.filter(({ body }) => isTurn(body)).length;
  await go();
  return await vi.waitFor(
    () => {
      const turns = provider.requests.flatMap(({ body }) =>
        isTurn(body) ? [body] : []
      );
      const first = turns[before];
      expect(first).toBeDefined();
      return toldOf(first ?? {});
    },
    { timeout: 60_000, interval: 100 }
  );
};

describe("a chat's assistant", setUpTime, () => {
  it("is the platform's, told the same whatever an admin set for the first agent on the agents pages, in Grasp and in Teams", async () => {
    const admin = await signedInApi(idp, "admin");
    const member = await signedInApi(idp, "user");
    const provider = await fakeProviderFor(
      models,
      ...Array.from({ length: 4 }, () => says("Fine."))
    );
    const web = async () =>
      await nextTurn(provider, async () => {
        const key = crypto.randomUUID();
        await member.api.chats.send(crypto.randomUUID(), {
          key,
          text: "Hello there",
          model,
          start: { key, title: "Hello there" },
        });
      });
    const teams = async () =>
      await nextTurn(
        provider,
        async () =>
          await workspace(env, personalWorkspaceId(member.userId)).askThrough(
            member.userId,
            "teams",
            "Hello there",
            undefined,
            {
              thread: `19:${unique()}@thread.v2`,
              kind: "group",
              audience: { members: [member.userId], outsiders: false },
            }
          )
      );
    const before = { web: await web(), teams: await teams() };

    // Stephen as an admin changes him on the agents pages: renamed, given
    // the second model, an instruction file and a document, then paused.
    await admin.api.connections.changeAgent(chatAgentId, {
      name: "Ada",
      face: "stephen",
      job: "Changed on the agents page.",
      modelRole: null,
      model: otherModel,
    });
    await saveInstructions(
      admin.api,
      { scope: "agent", agentId: chatAgentId },
      `Always sign as Ada ${unique()}.`
    );
    await admin.api.connections.addAgentDocument(chatAgentId, {
      name: "Handbook.md",
      bytes: new TextEncoder().encode("# Handbook\n\nBe nice."),
    });
    await admin.api.connections.setAgentPaused(chatAgentId, true);

    expect({ web: await web(), teams: await teams() }).toStrictEqual(before);
  });

  it("is the platform's in a chat whose stored agent is one of the company's, which nothing of that agent reaches", async () => {
    const admin = await signedInApi(idp, "admin");
    const member = await signedInApi(idp, "user");
    const claire = await admin.api.connections.makeAgent({
      name: "Claire",
      face: "pen",
      job: "Chases unpaid invoices.",
      modelRole: null,
      model: otherModel,
    });
    await saveInstructions(
      admin.api,
      { scope: "agent", agentId: claire.id },
      `Answer as Claire ${unique()}.`
    );
    const provider = await fakeProviderFor(
      models,
      says("Fine."),
      says("Fine.")
    );
    const stub = workspace(env, personalWorkspaceId(member.userId));
    const ask = async () => {
      const chat = await stub.createChat("Questions", member.userId);
      return {
        chat,
        told: await nextTurn(
          provider,
          async () => await stub.ask(chat.id, { text: "Hello there", model })
        ),
      };
    };
    const plain = await ask();
    // A chat the release before kept as Claire's, in its row and its facts.
    const claires = await stub.createChat("Questions", member.userId);
    await runInDurableObject(stub, (_instance, state) => {
      state.storage.sql.exec(
        "UPDATE chats SET agent_id = ? WHERE id = ?",
        claire.id,
        claires.id
      );
    });
    const told = await nextTurn(provider, async () => {
      // Its facts, as its object kept them before this release.
      await runInDurableObject(
        chatObjectOf(stub, claires.id),
        (_instance, state) => {
          state.storage.kv.put("chat", {
            personId: member.userId,
            via: "web",
            agentId: claire.id,
            thread: null,
            privateRead: false,
          });
        }
      );
      await stub.ask(claires.id, { text: "Hello there", model });
    });
    const events = await allEvents();
    // Nothing done as Claire: every call of the chat's is the platform's.
    const asClaire = events.some(
      ({ actor }) => actor.type === "agent" && actor.agentId === claire.id
    );

    expect({ told, asClaire }).toStrictEqual({
      told: plain.told,
      asClaire: false,
    });
  });
});
