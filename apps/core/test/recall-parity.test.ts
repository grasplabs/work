import { graspAi } from "@grasp-os/shared/ai-providers";
import { chatIdSchema } from "@grasp-os/shared/ids";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { addSource } from "../src/brain/index.ts";
import { chatAgentId } from "../src/chat/assistant/scope.ts";
import { analysisPurpose } from "../src/chat/assistant/turn-recall.ts";
import { workspace } from "../src/platform/durable-objects.ts";
import { personalWorkspaceId } from "../src/platform/personal-workspace.ts";
import { adminCommands } from "./admin-command.ts";
import {
  askIn,
  chatObjectOf,
  model,
  restartObject,
  says,
  toolResults,
} from "./agent-chat.ts";
import { allEvents } from "./audit-events.ts";
import {
  platformAnthropicKey,
  platformOpenAiKey,
} from "./connect-providers.ts";
import { mockIdp } from "./idp.ts";
import {
  answeringProvider,
  recallDecision,
  setAiSource,
} from "./model-provider.ts";
import type { ProviderReply } from "./model-provider.ts";
import { withRecallClock } from "./recall-clock.ts";
import { outcome, signedInApi } from "./sign-in.ts";
import { startedChat } from "./started-chats.ts";

// A chat recalls the same whoever's AI it runs on: the person's own, the
// organization's or Grasp's. The ways it can fail: a payer whose chats
// search every message as written, or without what was said before; a
// decision on a person's own key sent, or falling back, to another payer;
// a turn a restart took up deciding on another key than it began on.

const idp = mockIdp();

/** The person's own model: of another provider than the organization's. */
const ownModel = "openai/gpt-5.4";

type Payer = "personal" | "organization" | "platform";

/** A new member's chat on `payer`'s AI, answered by `replies` on any key. */
const chatOn = async (payer: Payer, ...replies: ProviderReply[]) => {
  const person = await signedInApi(idp, "user");
  const key = `test-personal-${crypto.randomUUID()}`;
  const provider = await answeringProvider(() => replies.shift(), {
    models: [model],
    platformKeys: [key, platformAnthropicKey, platformOpenAiKey],
  });
  const saveOwn = async (ownKey = key) => {
    const saved = await person.api.personalAi.add({
      provider: "openai",
      key: ownKey,
    });
    await person.api.personalAi.setChoice({
      enabled: true,
      defaultModel: ownModel,
    });
    return saved;
  };
  let keyId = "";
  let revision = "";
  if (payer === "personal") {
    await adminCommands().setAiAccess("personal", true);
    const saved = await saveOwn();
    ({ id: keyId, revision } = saved);
  }
  if (payer === "platform") {
    await setAiSource("grasp");
  }
  const asked = {
    personal: ownModel,
    organization: model,
    platform: graspAi.models[0].model,
  }[payer];
  const chat = await startedChat(person, "Renewals");
  const stub = workspace(env, personalWorkspaceId(person.userId));
  return {
    chat,
    key,
    keyId,
    person,
    provider,
    revision,
    saveOwn,
    stub,
    ask: async (text: string) =>
      await withRecallClock(
        async () => await askIn(stub, chat.id, { text, model: asked })
      ),
  };
};

/** Adds a source only `personId` may read. */
const addOwn = async (personId: string, text: string): Promise<void> => {
  await addSource(env, {
    source: { producer: "upload", id: crypto.randomUUID() },
    change: crypto.randomUUID(),
    text,
    readers: { kind: "owner", personId },
  });
};

/** Whose key paid for each decision of chat `chatId`, once `count` are recorded. */
const decisionsPaidBy = async (
  chatId: string,
  count: number
): Promise<unknown[]> =>
  await vi.waitFor(
    async () => {
      const events = await allEvents();
      const paid = events
        .filter(
          ({ action, detail }) =>
            action === "model.call" &&
            detail.chat === chatId &&
            detail.purpose === analysisPurpose
        )
        .map(({ detail }) => detail.credential);
      expect(paid).toHaveLength(count);
      return paid;
    },
    { timeout: 10_000, interval: 50 }
  );

describe(
  "the recall before a question, whoever pays",
  { timeout: 60_000 },
  () => {
    afterEach(async () => {
      await env.DB.prepare(
        "DELETE FROM org_settings WHERE kind IN ('ai_access_personal', 'ai_source')"
      ).run();
    });

    it.each(["personal", "organization", "platform"] as const)(
      "skips, and resolves a reply from what was said before, on the %s key",
      async (payer) => {
        const { chat, person, provider, stub, ask } = await chatOn(
          payer,
          says("Should I find the renewal?"),
          says("Here."),
          says("Hecho.")
        );
        const reference = `zq${crypto.randomUUID().replaceAll("-", "")}`;
        await addOwn(person.userId, `Renewal ${reference}`);
        provider.analysisReplies.push(
          recallDecision("skip"),
          recallDecision("subject", "Renewal"),
          recallDecision("skip")
        );
        await ask("Hello again");
        await ask("Yes please");
        await ask("Now translate that into Spanish.");
        const recalls = await toolResults(stub, chat.id, { recalls: true });
        expect({
          // The reply is read with the offer it accepts.
          offered: JSON.stringify(provider.analyses[1]?.body).includes(
            "Should I find the renewal?"
          ),
          // Only the reply searched, and only for what it stands for.
          recalls: recalls.length,
          found: JSON.stringify(provider.requests[1]?.body).includes(reference),
          paid: await decisionsPaidBy(chat.id, 3),
        }).toStrictEqual({
          offered: true,
          recalls: 1,
          found: true,
          paid: [payer, payer, payer],
        });
      }
    );

    it("asks nobody else for the decision when the person's own key fails it", async () => {
      const { chat, provider, stub, ask } = await chatOn(
        "personal",
        says("Good morning.")
      );
      provider.analysisReplies.push({ status: 401 });
      const turn = await ask("Good morning all");
      await expect(
        toolResults(stub, chat.id, { recalls: true })
      ).resolves.toStrictEqual([]);
      expect({
        answer: turn.answer,
        decisions: provider.analyses.length,
        paid: await decisionsPaidBy(chat.id, 1),
      }).toStrictEqual({
        answer: "Good morning.",
        decisions: 1,
        paid: ["personal"],
      });
    });

    // Without the admission of its asker, as its Workspace asks again for a
    // turn a restart cut off before pi had its question.
    it("decides on the key a turn began on after a restart, and on none once that key is replaced", async () => {
      const {
        chat,
        key,
        keyId,
        person,
        provider,
        revision,
        saveOwn,
        stub,
        ask,
      } = await chatOn("personal", says("Should I find it?"), says("Here."));
      await ask("Hello again");
      await restartObject(chatObjectOf(stub, chat.id));
      const again = async (turnId: string, text: string) =>
        await chatObjectOf(stub, chat.id).run({
          turnId,
          sentAt: Date.now(),
          scope: {
            workspaceId: personalWorkspaceId(person.userId),
            agentId: chatAgentId,
            chatId: chatIdSchema.parse(chat.id),
            personId: person.userId,
            via: "web",
            ownChat: true,
          },
          modelKey: {
            credential: "personal",
            userId: person.userId,
            keyId,
            revision,
          },
          question: { text, model: ownModel, files: [] },
          shared: false,
          personal: true,
          context: { skills: [] },
        });
      await expect(
        withRecallClock(async () => await again("turn-again", "Yes please"))
      ).resolves.toMatchObject({ answer: "Here." });
      const [, decided] = provider.analyses;
      expect({
        key: decided?.headers.get("authorization"),
        history: JSON.stringify(decided?.body).includes("Should I find it?"),
      }).toStrictEqual({ key: `Bearer ${key}`, history: true });

      await saveOwn(`test-personal-${crypto.randomUUID()}`);
      await expect(
        outcome(again("turn-replaced", "My private plan?"))
      ).resolves.toBe("model.personal_unavailable");
      expect(
        JSON.stringify([provider.requests, provider.analyses])
      ).not.toContain("My private plan?");
    });
  }
);
