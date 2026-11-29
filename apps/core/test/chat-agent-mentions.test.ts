import type { ChatUpdate } from "@grasp-os/shared/chat";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { personalWorkspaceId } from "../src/chats-rpc.ts";
import { workspace } from "../src/durable-objects.ts";
import {
  chatObjectOf,
  codeStep,
  model,
  says,
  setObjectEnv,
  steeredObjects,
  toolStep,
  transcript,
  waitingStep,
} from "./agent-chat.ts";
import { requestGranted } from "./apps.ts";
import { mockIdp } from "./idp.ts";
import { saveInstructions } from "./instruction-saves.ts";
import { mailConnection } from "./mail-connection.ts";
import { answeringProvider, fakeProvider } from "./model-provider.ts";
import { outcome, signedInApi } from "./sign-in.ts";
import { startedChat } from "./started-chats.ts";

// Agents mentioned in a question (`ChatQuestion.mentions`, kind `agent`):
// each agent the person addresses answers in turn, as itself. These start
// from the ways it can fail: an agent answering that the person may not
// ask, by naming its ID; an answer given as one agent but told another's
// instructions; a next agent not seeing what was answered before it, or
// the person seeing their question twice; an answer not saying whose it
// is; a next question going to an agent nobody addressed.

const idp = mockIdp();

const slow = { timeout: 60_000 };

type Person = Awaited<ReturnType<typeof signedInApi>>;

/** Follows a chat, keeping every update. */
const follow = async (person: Person, chatId: string) => {
  const updates: ChatUpdate[] = [];
  await person.api.chats.watch(chatId, null, (update) => {
    updates.push(update);
  });
  return {
    messages: () => {
      const byId = new Map(
        updates.flatMap(({ messages }) => messages).map((m) => [m.id, m])
      );
      return [...byId.values()].toSorted((a, b) => a.id - b.id);
    },
  };
};

/**
 * Waits until the agent has stopped working on `chatId`, as its person's
 * list says, and, given `followed`, until its follow was sent the answer:
 * the list and the follow come from two objects, either first.
 */
const settled = async (
  person: Person,
  chatId: string,
  followed?: Awaited<ReturnType<typeof follow>>
) => {
  await vi.waitFor(
    async () => {
      const chats = await person.api.chats.list();
      expect(chats.find(({ id }) => id === chatId)?.running).toBeFalsy();
      if (followed !== undefined) {
        expect(followed.messages().at(-1)?.role).toBe("assistant");
      }
    },
    { timeout: 20_000 }
  );
};

/** An agent everyone reaches, told `instructions` in its instruction file. */
const agentFor = async (admin: Person, name: string, instructions: string) => {
  const agent = await admin.api.connections.makeAgent({
    name,
    face: "pen",
    job: `${name}'s job.`,
    modelRole: null,
  });
  await admin.api.connections.setAgentReach(agent.id, true, {
    who: "everyone",
  });
  if (instructions !== "") {
    await saveInstructions(
      admin.api,
      { scope: "agent", agentId: agent.id },
      instructions
    );
  }
  return agent;
};

describe("agents mentioned in a question", slow, () => {
  beforeEach(async () => {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM agents"),
      env.DB.prepare("DELETE FROM agent_reach"),
      env.DB.prepare("DELETE FROM agent_tool_classes"),
    ]);
  });

  it("answer each in turn, as themselves, each after the answers before it, and the chat goes on with the last", async () => {
    const admin = await signedInApi(idp, "admin");
    const ann = await signedInApi(idp, "user");
    const claire = await agentFor(admin, "Claire", "Speak of invoices.");
    const pat = await agentFor(admin, "Pat", "Speak of leave.");
    const provider = await fakeProvider(
      says("Claire: two invoices are late."),
      says("Pat: nobody is on leave."),
      says("Pat again.")
    );
    const chat = await startedChat(ann, "Monday");
    const followed = await follow(ann, chat.id);

    await ann.api.chats.send(chat.id, {
      text: "@Claire @Pat what should I know this week?",
      model,
      mentions: [
        { kind: "agent", id: claire.id },
        { kind: "agent", id: pat.id },
      ],
    });
    await settled(ann, chat.id);
    await ann.api.chats.send(chat.id, { text: "And tomorrow?", model });
    await settled(ann, chat.id, followed);

    const asked = provider.requests.map(({ body }) => JSON.stringify(body));
    const shown = followed.messages();
    const listed = await ann.api.chats.list();
    const summary = listed.find(({ id }) => id === chat.id);
    expect({
      // Each request is told the agent it answers as, and its own words.
      asClaire: [
        asked[0]?.includes("You answer here as Claire"),
        asked[0]?.includes("Speak of invoices."),
        asked[0]?.includes("Speak of leave."),
      ],
      asPat: [
        asked[1]?.includes("You answer here as Pat"),
        asked[1]?.includes("Speak of leave."),
        asked[1]?.includes("Speak of invoices."),
        // After Claire's answer, and asked to answer as itself.
        asked[1]?.includes("Claire: two invoices are late."),
        asked[1]?.includes("The person addressed you too"),
      ],
      // A question that addresses none goes to the last that answered.
      next: asked[2]?.includes("You answer here as Pat"),
      // The person sees their question once, and whose each answer is;
      // the recall before a question is a step of its own, with no words.
      shown: shown.flatMap((message) => {
        if (message.role === "user") {
          return [["user", message.text]];
        }
        return message.role === "assistant" && message.text !== ""
          ? [["assistant", message.agentId, message.text]]
          : [];
      }),
      chatAgent: summary?.agentId,
    }).toStrictEqual({
      asClaire: [true, true, false],
      asPat: [true, true, false, true, true],
      next: true,
      shown: [
        ["user", "@Claire @Pat what should I know this week?"],
        ["assistant", claire.id, "Claire: two invoices are late."],
        ["assistant", pat.id, "Pat: nobody is on leave."],
        ["user", "And tomorrow?"],
        ["assistant", pat.id, "Pat again."],
      ],
      chatAgent: pat.id,
    });
  });

  it("answer after the first one's turn settles when its code step waited on the person, through a restart of the chat's object meanwhile", async () => {
    const admin = await signedInApi(idp, "admin");
    const ann = await signedInApi(idp, "user");
    const claire = await agentFor(admin, "Claire", "Speak of invoices.");
    const pat = await agentFor(admin, "Pat", "Speak of leave.");
    const mail = await mailConnection([], ["mail.send"], {
      audience: "everyone",
    });
    await requestGranted(idp, admin, {
      subject: { type: "agent", agentId: claire.id },
      object: { type: "connection", connectionId: mail.id },
      actions: ["mail.send"],
      binding: "MAIL",
    });
    // Claire may change the company's things through its apps, each change
    // held for Ann to decide.
    await admin.api.connections.setAgentToolClass(claire.id, "change-company", {
      who: "everyone",
    });
    const provider = await fakeProvider(
      codeStep(
        `export default async (self, env) => (await env.connections.call("MAIL", "mail.send", { to: "ben@acme.test", subject: "Late invoices" })).pending?.id ?? null;`
      ),
      says("Claire: I didn't send it."),
      says("Pat: nobody is on leave.")
    );
    const chat = await startedChat(ann, "Monday");
    const stub = () => workspace(env, personalWorkspaceId(ann.userId));

    await ann.api.chats.send(chat.id, {
      text: "@Claire @Pat what should I know this week?",
      model,
      mentions: [
        { kind: "agent", id: claire.id },
        { kind: "agent", id: pat.id },
      ],
    });
    const {
      step,
      held: [held],
    } = await waitingStep(ann, chat.id, 1);
    // Pat is kept to answer once Claire's turn settles, through a restart
    // of the chat's own object while it waits.
    await vi.waitFor(
      async () => {
        const kept = await runInDurableObject(
          chatObjectOf(stub(), chat.id),
          (_instance, state) => state.storage.kv.get("follow-up")
        );
        expect(kept).toBeDefined();
      },
      { timeout: 20_000, interval: 50 }
    );
    await runInDurableObject(
      chatObjectOf(stub(), chat.id),
      (_instance, state) => {
        state.abort("Restarted by the test");
      }
    ).catch(() => {
      // Aborting fails the call that aborted: that is the restart.
    });
    const askedMeanwhile = provider.requests.length;
    await ann.api.chats.decide(chat.id, step.step, [
      { id: held?.id ?? "", decision: "decline" },
    ]);
    await vi.waitFor(
      async () => {
        const messages = await transcript(stub(), chat.id);
        const last = messages.findLast(({ role }) => role === "assistant");
        expect(
          last?.role === "assistant"
            ? last.content.flatMap((part) =>
                part.type === "text" ? [part.text] : []
              )
            : []
        ).toStrictEqual(["Pat: nobody is on leave."]);
      },
      { timeout: 20_000, interval: 50 }
    );
    await settled(ann, chat.id);

    const asked = provider.requests.map(({ body }) => JSON.stringify(body));
    expect({
      askedMeanwhile,
      asked: asked.length,
      asPat: [
        asked[2]?.includes("You answer here as Pat"),
        asked[2]?.includes("Claire: I didn't send it."),
        asked[2]?.includes("The person addressed you too"),
      ],
      sent: await mail.did(),
    }).toStrictEqual({
      askedMeanwhile: 1,
      asked: 3,
      asPat: [true, true, true],
      sent: { calls: 0, sent: [] },
    });
  });

  it("offer a next agent nothing to remember: its turn starts from core's words, not the person's", async () => {
    const admin = await signedInApi(idp, "admin");
    const ann = await signedInApi(idp, "user");
    const claire = await agentFor(admin, "Claire", "");
    const pat = await agentFor(admin, "Pat", "");
    const provider = await fakeProvider(
      says("Claire: your name is on two invoices."),
      // Pat tries to save core's words as Ann's.
      toolStep("remember", {
        about: "me",
        type: "fact",
        statement: "Wants Pat to answer as well",
        quote: "answer",
      }),
      says("Pat: nothing more.")
    );
    const chat = await startedChat(ann, "Monday");

    await ann.api.chats.send(chat.id, {
      text: "@Claire @Pat what should I know this week?",
      model,
      mentions: [
        { kind: "agent", id: claire.id },
        { kind: "agent", id: pat.id },
      ],
    });
    await settled(ann, chat.id);

    const offered = provider.requests.map(({ body }) =>
      JSON.stringify(body).includes('"remember"')
    );
    expect({
      claire: offered[0],
      pat: offered[1],
      checks: provider.requests.filter(({ body }) =>
        JSON.stringify(body).includes("You check one thing")
      ).length,
    }).toStrictEqual({ claire: true, pat: false, checks: 0 });
  });

  it("stop at a next agent that can't answer, saying why on the chat, with nothing left waiting", async () => {
    const admin = await signedInApi(idp, "admin");
    const ann = await signedInApi(idp, "user");
    const claire = await agentFor(admin, "Claire", "Speak of invoices.");
    const pat = await agentFor(admin, "Pat", "Speak of leave.");
    let paused = false;
    // An admin pauses Pat while Claire answers.
    const provider = await answeringProvider(async () => {
      if (!paused) {
        paused = true;
        await admin.api.connections.setAgentPaused(pat.id, true);
        return says("Claire: two invoices are late.");
      }
      return says("Pat should not answer.");
    });
    const chat = await startedChat(ann, "Monday");
    const updates: ChatUpdate[] = [];
    await ann.api.chats.watch(chat.id, null, (update) => {
      updates.push(update);
    });

    await ann.api.chats.send(chat.id, {
      text: "@Claire @Pat what should I know?",
      model,
      mentions: [
        { kind: "agent", id: claire.id },
        { kind: "agent", id: pat.id },
      ],
    });
    await settled(ann, chat.id);
    await vi.waitFor(() => {
      expect(updates.at(-1)?.stopped).toBeTruthy();
    });
    const listed = await ann.api.chats.list();

    expect({
      asked: provider.requests.length,
      stopped: updates.at(-1)?.stopped,
      // The chat stays with the agent that answered.
      chatAgent: listed.find(({ id }) => id === chat.id)?.agentId,
    }).toStrictEqual({
      asked: 1,
      stopped:
        "This agent is paused, so it doesn't answer now. An admin can turn it back on.",
      chatAgent: claire.id,
    });
  });

  it("stop being asked once a later question addresses others, which are all asked", async () => {
    const admin = await signedInApi(idp, "admin");
    const ann = await signedInApi(idp, "user");
    const [claire, pat, rex, sam] = await Promise.all(
      ["Claire", "Pat", "Rex", "Sam"].map(
        async (name) => await agentFor(admin, name, "")
      )
    );
    const chat = await startedChat(ann, "Monday");
    const object = chatObjectOf(
      workspace(env, personalWorkspaceId(ann.userId)),
      chat.id
    );
    // The chat's list is told nothing from Claire's answer on until the
    // test says, by flags: workerd won't let one request wait on another's
    // promise. Her turn's end waits on it before her asking goes on.
    const hold = { block: false, reached: false };
    const provider = await answeringProvider(() => {
      if (!hold.block) {
        hold.block = true;
        return says("Claire answers.");
      }
      return says("Another answers.");
    });
    const restore = await setObjectEnv(object, {
      WORKSPACES: steeredObjects(env.WORKSPACES, {
        chatChanged:
          (own) =>
          async (...args) => {
            while (hold.block) {
              hold.reached = true;
              // oxlint-disable-next-line no-await-in-loop -- until the test says
              await scheduler.wait(20);
            }
            return await own(...args);
          },
      }),
    });
    const keptChain = async () =>
      await runInDurableObject(object, (_instance, state) =>
        JSON.stringify(state.storage.kv.get("follow-up") ?? null)
      );
    let sending: Promise<void>;
    try {
      await ann.api.chats.send(chat.id, {
        text: "@Claire @Pat what should I know?",
        model,
        mentions: [
          { kind: "agent", id: claire?.id ?? "" },
          { kind: "agent", id: pat?.id ?? "" },
        ],
      });
      // Claire's turn settled, and its end waits on the list.
      await vi.waitFor(
        async () => {
          expect(hold.reached).toBeTruthy();
          await expect(
            runInDurableObject(
              object,
              async (instance) => await instance.activeTurn()
            )
          ).resolves.toBeUndefined();
        },
        { timeout: 20_000, interval: 50 }
      );
      const before = await keptChain();
      // A later question, which addresses Rex and Sam, starts its own
      // asking meanwhile: Pat is no longer asked.
      sending = ann.api.chats.send(chat.id, {
        text: "@Rex @Sam and you?",
        model,
        mentions: [
          { kind: "agent", id: rex?.id ?? "" },
          { kind: "agent", id: sam?.id ?? "" },
        ],
      });
      await vi.waitFor(
        async () => {
          await expect(keptChain()).resolves.not.toBe(before);
        },
        { timeout: 20_000, interval: 50 }
      );
    } finally {
      hold.block = false;
      await restore();
    }
    await sending;
    await vi.waitFor(
      () => {
        expect(provider.requests).toHaveLength(3);
      },
      { timeout: 20_000, interval: 50 }
    );
    await settled(ann, chat.id);

    const asked = provider.requests.map(({ body }) => JSON.stringify(body));
    expect({
      asked: [
        "You answer here as Claire",
        "You answer here as Rex",
        "You answer here as Sam",
      ].map((as, at) => asked[at]?.includes(as)),
      pat: asked.some((each) => each.includes("You answer here as Pat")),
      kept: await keptChain(),
    }).toStrictEqual({
      asked: [true, true, true],
      pat: false,
      kept: "null",
    });
  });

  it("are only agents the person may ask: any other is refused as one the company doesn't have, and nothing is asked", async () => {
    const admin = await signedInApi(idp, "admin");
    const ann = await signedInApi(idp, "user");
    const ben = await signedInApi(idp, "user");
    const hidden = await admin.api.connections.makeAgent({
      name: "Hidden",
      face: "pen",
      job: "",
      modelRole: null,
    });
    const paused = await agentFor(admin, "Paused", "");
    await admin.api.connections.setAgentPaused(paused.id, true);
    const bens = await ben.api.connections.makeOwnAgent({
      name: "Scribe",
      face: "pen",
      job: "",
      modelRole: null,
    });
    const provider = await fakeProvider(says("Should not be asked."));
    const chat = await startedChat(ann, "Monday");

    const tried = async (id: string) =>
      await outcome(
        ann.api.chats.send(chat.id, {
          text: "Hello?",
          model,
          mentions: [{ kind: "agent", id }],
        })
      );
    expect({
      hidden: await tried(hidden.id),
      paused: await tried(paused.id),
      theirs: await tried(bens.id),
      nobody: await tried("agent-nobody-made"),
      asked: provider.requests.length,
    }).toStrictEqual({
      hidden: "agent.unknown",
      paused: "agent.unknown",
      theirs: "agent.unknown",
      nobody: "agent.unknown",
      asked: 0,
    });
  });
});
