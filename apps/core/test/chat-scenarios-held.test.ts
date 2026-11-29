import type { ChatHeldStep } from "@grasp-os/shared/chat";
import { describe, expect, it, vi } from "vite-plus/test";

import { codeStep, says } from "./agent-chat.ts";
import {
  connectionOf,
  heldMail,
  member,
  openTab,
  restartChat,
  sendMailCode,
  sentText,
  settled,
  startChat,
} from "./chat-scenarios.ts";
import type { Chats, Person, Tab } from "./chat-scenarios.ts";
import { mockIdp } from "./idp.ts";
import { fakeProvider } from "./model-provider.ts";
import { guardNetwork } from "./network-guard.ts";

// A call the chat's agent makes that needs its person's yes, end to end:
// the model's code sends a mail through a shared connection, connect holds
// the send, the page shows the step waiting with the held call's real
// values, and the person decides on it there. What it shows, what the mail
// server did and what the model is told afterwards are all read from the
// outside. The ways it can fail: a restart loses the wait or sends twice;
// the model is told something other than what happened; a stop leaves the
// call held, or sends it.

const idp = mockIdp();
guardNetwork();

const slow = { timeout: 60_000 };

/** What the page shows waiting in the chat, once a step waits on one call. */
const waitingCall = async (
  chats: Chats,
  chatId: string
): Promise<ChatHeldStep> =>
  await vi.waitFor(
    async () => {
      const step = await chats.heldStep(chatId);
      expect(step?.calls).toHaveLength(1);
      return step ?? { step: "", calls: [] };
    },
    { timeout: 20_000, interval: 20 }
  );

/** A held send set up and asked for, waiting on its person's decision. */
const sendHeld = async (person: Person) => {
  // The chat's agent is every test's: a binding name of this test's own.
  const binding = `MAIL_${crypto.randomUUID().replaceAll("-", "").toUpperCase()}`;
  const mail = await heldMail(idp, binding);
  const provider = await fakeProvider(
    codeStep(sendMailCode(binding)),
    says("Done.")
  );
  const chatId = await startChat(person.api.chats, "Send Ben the invoice.");
  const tab = await openTab(person.api.chats, chatId);
  const step = await waitingCall(person.api.chats, chatId);
  return { mail, provider, chatId, tab, step };
};

/** What the page's last message says, once its turn ended. */
const lastSaid = async (tab: Tab) => {
  await settled(tab);
  return tab.shown().at(-1);
};

describe("a call held for its person", slow, () => {
  it("waits through a restart of its chat's object, is sent once approved, and the model reads what really happened", async () => {
    const ann = await member(idp);
    const { mail, provider, chatId, tab, step } = await sendHeld(ann);
    // The card shows the call as connect holds it: what it sends, hashed.
    const held = await ann.api.pendingActions.list();
    const waiting = {
      running: tab.state().running,
      inbox: held.map(({ id, action }) => ({ id, action })),
      sent: await mail.did(),
    };
    const [call] = held;

    await restartChat(ann, chatId);
    // The page reads it again, on a connection of its own, as after a reload.
    const { chats } = await connectionOf(ann);
    const again = await waitingCall(chats, chatId);
    const asked = provider.requests.length;
    await chats.decide(chatId, again.step, [
      {
        id: call?.id ?? "",
        decision: "approve",
        inputHash: call?.inputHash ?? "",
      },
    ]);

    expect({
      waiting,
      sameCall: again.calls.map(({ id }) => id),
      said: await lastSaid(tab),
      sent: await mail.did(),
      told: sentText(provider.requests.slice(asked)).includes("message-1"),
      inbox: await ann.api.pendingActions.list(),
      waitingNow: await chats.heldStep(chatId),
    }).toStrictEqual({
      waiting: {
        running: true,
        inbox: step.calls.map(({ id }) => ({ id, action: "mail.send" })),
        sent: { calls: 0, sent: [] },
      },
      sameCall: [call?.id],
      said: { role: "assistant", text: "Done.", end: "done" },
      sent: { calls: 1, sent: [{ to: "ben@acme.test", subject: "Invoice" }] },
      told: true,
      inbox: [],
      waitingNow: null,
    });
  });

  it("is never sent once declined, and the model is told its person declined it", async () => {
    const ann = await member(idp);
    const { mail, provider, chatId, tab, step } = await sendHeld(ann);
    const asked = provider.requests.length;

    await ann.api.chats.decide(
      chatId,
      step.step,
      step.calls.map(({ id }) => ({ id, decision: "decline" as const }))
    );

    expect({
      said: await lastSaid(tab),
      sent: await mail.did(),
      told: sentText(provider.requests.slice(asked)).includes(
        "the person declined it"
      ),
      inbox: await ann.api.pendingActions.list(),
    }).toStrictEqual({
      said: { role: "assistant", text: "Done.", end: "done" },
      sent: { calls: 0, sent: [] },
      told: true,
      inbox: [],
    });
  });

  it("is never sent once its person stops the turn that waits on it, and nothing waits after", async () => {
    const ann = await member(idp);
    const { mail, provider, chatId, tab } = await sendHeld(ann);
    const asked = provider.requests.length;

    await ann.api.chats.cancel(chatId);
    await vi.waitFor(
      () => {
        expect(tab.state().running).toBeFalsy();
      },
      { timeout: 20_000, interval: 20 }
    );

    expect({
      running: tab.state().running,
      sent: await mail.did(),
      asked: provider.requests.length - asked,
      inbox: await ann.api.pendingActions.list(),
      waiting: await ann.api.chats.heldStep(chatId),
    }).toStrictEqual({
      running: false,
      sent: { calls: 0, sent: [] },
      asked: 0,
      inbox: [],
      waiting: null,
    });
  });
});
