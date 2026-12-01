import type { ChatHeldStep } from "@grasp-os/shared/chat";
import { describe, expect, it, vi } from "vite-plus/test";

import { codeStep, model, pausedReply, says } from "./agent-chat.ts";
import {
  answered,
  ask,
  connectionOf,
  heldMail,
  member,
  openTab,
  restartChat,
  sendMailCode,
  sentText,
  settled,
  startChat,
  wakeChat,
  writing,
} from "./chat-scenarios.ts";
import type { Chats, Person, Tab } from "./chat-scenarios.ts";
import { mockIdp } from "./idp.ts";
import type { MailAnswer } from "./mail-server.ts";
import { fakeProvider } from "./model-provider.ts";
import type { ProviderReply } from "./model-provider.ts";
import { guardNetwork } from "./network-guard.ts";

// A call the chat's agent makes that needs its person's yes, end to end:
// the model's code sends a mail through a shared connection, connect holds
// the send, the page shows the step waiting with the held call's real
// values, and the person decides on it there. What it shows, what the mail
// server did and what the model is told afterwards are all read from the
// outside. A chat holds every side effect of a connection for its person,
// so a code step's side effect is always one approved first. The ways it
// can fail: a restart loses the wait or sends twice, also while the
// outside system is sending;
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

/**
 * A held send set up and asked for, waiting on its person's decision; the
 * model's replies after the step are `last`, then those `later` makes with
 * the send's binding.
 */
const sendHeld = async (
  person: Person,
  {
    plan = [],
    last = says("Done."),
    later = () => [],
  }: {
    plan?: MailAnswer[];
    last?: ProviderReply;
    later?: (binding: string) => ProviderReply[];
  } = {}
) => {
  // The chat's agent is every test's: a binding name of this test's own.
  const binding = `MAIL_${crypto.randomUUID().replaceAll("-", "").toUpperCase()}`;
  const mail = await heldMail(idp, binding, plan);
  const provider = await fakeProvider(
    codeStep(sendMailCode(binding)),
    last,
    ...later(binding)
  );
  const chatId = await startChat(person.api.chats, "Send Ben the invoice.");
  const tab = await openTab(person.api.chats, chatId);
  const step = await waitingCall(person.api.chats, chatId);
  // The card shows the call as connect holds it: what it sends, hashed.
  const [call] = await person.api.pendingActions.list();
  const approve = {
    id: call?.id ?? "",
    decision: "approve" as const,
    inputHash: call?.inputHash ?? "",
  };
  return { mail, provider, chatId, tab, step, approve };
};

/** What the page's last message says, once its turn ended. */
const lastSaid = async (tab: Tab) => {
  await settled(tab);
  return tab.shown().at(-1);
};

/** The model refuses the request: the turn ends failed, cut off. */
const refused = { status: 400, errorType: "invalid_request_error" } as const;

/**
 * Has `person` continue chat `chatId` once `tab` offers it, and answers
 * what the page shows once the continued turn answered `text`.
 */
const continued = async (
  person: Person,
  chatId: string,
  tab: Tab,
  text: string
) => {
  await vi.waitFor(
    () => {
      expect(tab.state().running).toBeFalsy();
      expect(tab.cutOff()).toBeTruthy();
    },
    { timeout: 20_000, interval: 20 }
  );
  await person.api.chats.continueTurn(chatId, { model });
  await vi.waitFor(
    () => {
      expect(tab.shown().at(-1)?.text).toBe(text);
      expect(tab.state().running).toBeFalsy();
    },
    { timeout: 20_000, interval: 20 }
  );
  return tab.shown();
};

describe("a call held for its person", slow, () => {
  it("waits through a restart of its chat's object, is sent once approved, and the model reads what really happened", async () => {
    const ann = await member(idp);
    const done = pausedReply(says("Done."), 2);
    const { mail, provider, chatId, tab, step, approve } = await sendHeld(ann, {
      last: done.reply,
    });
    const inbox = await ann.api.pendingActions.list();
    const waiting = {
      running: tab.state().running,
      inbox: inbox.map(({ id, action }) => ({ id, action })),
      sent: await mail.did(),
    };

    // It holds nothing open while it waits on its person: no alarm wakes
    // it, the decision does.
    await restartChat(ann, chatId);
    // The page reads it again, on a connection of its own, as after a reload.
    const { chats } = await connectionOf(ann);
    const again = await waitingCall(chats, chatId);
    const asked = provider.requests.length;
    await chats.decide(chatId, again.step, [approve]);
    // Its alarm fires as the turn goes on, the answer being written: the
    // send is never made twice.
    await writing(tab, "Do");
    await wakeChat(ann, chatId);
    done.release();

    expect({
      waiting,
      sameCall: again.calls.map(({ id }) => id),
      said: await lastSaid(tab),
      sent: await mail.did(),
      toldBefore: sentText(provider.requests.slice(0, asked)).includes(
        "message-1"
      ),
      told: sentText(provider.requests.slice(asked)).includes("message-1"),
      inbox: await ann.api.pendingActions.list(),
      waitingNow: await chats.heldStep(chatId),
    }).toStrictEqual({
      waiting: {
        running: true,
        inbox: step.calls.map(({ id }) => ({ id, action: "mail.send" })),
        sent: { calls: 0, sent: [] },
      },
      sameCall: [approve.id],
      said: { role: "assistant", text: "Done.", end: "done" },
      sent: { calls: 1, sent: [{ to: "ben@acme.test", subject: "Invoice" }] },
      toldBefore: false,
      told: true,
      inbox: [],
      waitingNow: null,
    });
  });

  it("is sent once though its chat's object restarts while the mail server has the approved send", async () => {
    const ann = await member(idp);
    const { mail, chatId, tab, approve, step } = await sendHeld(ann, {
      plan: ["slow"],
    });
    await ann.api.chats.decide(chatId, step.step, [approve]);
    await vi.waitFor(
      async () => {
        await expect(mail.holding()).resolves.toBeTruthy();
      },
      { timeout: 20_000, interval: 20 }
    );

    await restartChat(ann, chatId);
    await mail.release();
    // Nothing calls it: its alarm wakes it, and the step runs again.
    await wakeChat(ann, chatId);

    // Read once the resumed turn ended: a send made twice in the recovery
    // would be in by then.
    const said = await lastSaid(tab);
    const { calls } = await mail.did();
    expect({
      said,
      // The server got the send once, never again, however it ended.
      calls,
      inbox: await ann.api.pendingActions.list(),
      waiting: await ann.api.chats.heldStep(chatId),
    }).toStrictEqual({
      said: { role: "assistant", text: "Done.", end: "done" },
      calls: 1,
      inbox: [],
      waiting: null,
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

  it("is never sent once its person stops the turn that waits on it, nothing waits after, and the next question alone reaches the model", async () => {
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
    const after = {
      sent: await mail.did(),
      inbox: await ann.api.pendingActions.list(),
      waiting: await ann.api.chats.heldStep(chatId),
    };
    // The model's one reply left is for the next question.
    await ask(ann.api.chats, chatId, "Anything new?");
    await answered(tab, "Anything new?");
    const added = provider.requests.slice(asked);

    expect({
      after,
      said: tab.shown().at(-1),
      added: added.length,
      carries: sentText(added).includes("Anything new?"),
    }).toStrictEqual({
      after: { sent: { calls: 0, sent: [] }, inbox: [], waiting: null },
      said: { role: "assistant", text: "Done.", end: "done" },
      added: 1,
      carries: true,
    });
  });

  it("is never carried out by continuing the turn that failed after its person declined it: the model reads it declined once, and nothing waits", async () => {
    const ann = await member(idp);
    const { mail, provider, chatId, tab, step } = await sendHeld(ann, {
      last: refused,
      later: () => [says("I didn't send it.")],
    });
    await ann.api.chats.decide(
      chatId,
      step.step,
      step.calls.map(({ id }) => ({ id, decision: "decline" as const }))
    );

    const shown = await continued(ann, chatId, tab, "I didn't send it.");
    const [, failed, again] = provider.requests;

    expect({
      steps: shown.filter(({ role }) => role === "result").length,
      asked: provider.requests.length,
      told: [failed, again].map(
        (sent) =>
          sentText(sent === undefined ? [] : [sent]).split(
            "the person declined it"
          ).length - 1
      ),
      sent: await mail.did(),
      inbox: await ann.api.pendingActions.list(),
      waiting: await ann.api.chats.heldStep(chatId),
    }).toStrictEqual({
      steps: 1,
      asked: 3,
      told: [1, 1],
      sent: { calls: 0, sent: [] },
      inbox: [],
      waiting: null,
    });
  });

  it("is sent once when approved before its turn failed, and never again by continuing that turn", async () => {
    const ann = await member(idp);
    const { mail, provider, chatId, tab, approve, step } = await sendHeld(ann, {
      last: refused,
      later: () => [says("Sent it.")],
    });
    await ann.api.chats.decide(chatId, step.step, [approve]);

    const shown = await continued(ann, chatId, tab, "Sent it.");

    expect({
      steps: shown.filter(({ role }) => role === "result").length,
      asked: provider.requests.length,
      sent: await mail.did(),
      inbox: await ann.api.pendingActions.list(),
    }).toStrictEqual({
      steps: 1,
      asked: 3,
      sent: { calls: 1, sent: [{ to: "ben@acme.test", subject: "Invoice" }] },
      inbox: [],
    });
  });

  it("is held again for a new yes when the model tries it again in the turn that continues one cut off after it was declined", async () => {
    const ann = await member(idp);
    const { mail, chatId, tab, step, approve } = await sendHeld(ann, {
      last: refused,
      later: (binding) => [
        codeStep(sendMailCode(binding)),
        says("Sent it now."),
      ],
    });
    await ann.api.chats.decide(chatId, step.step, [
      { id: approve.id, decision: "decline" },
    ]);
    await vi.waitFor(
      () => {
        expect(tab.state().running).toBeFalsy();
        expect(tab.cutOff()).toBeTruthy();
      },
      { timeout: 20_000, interval: 20 }
    );

    await ann.api.chats.continueTurn(chatId, { model });
    // The model sends it again: connect holds it again, as a new call.
    const again = await waitingCall(ann.api.chats, chatId);
    const [held] = await ann.api.pendingActions.list();
    const meanwhile = {
      sent: await mail.did(),
      newCall: held !== undefined && held.id !== approve.id,
    };
    await ann.api.chats.decide(chatId, again.step, [
      {
        id: held?.id ?? "",
        decision: "approve",
        inputHash: held?.inputHash ?? "",
      },
    ]);
    await vi.waitFor(
      () => {
        expect(tab.shown().at(-1)?.text).toBe("Sent it now.");
        expect(tab.state().running).toBeFalsy();
      },
      { timeout: 20_000, interval: 20 }
    );

    expect({
      meanwhile,
      sent: await mail.did(),
      inbox: await ann.api.pendingActions.list(),
    }).toStrictEqual({
      meanwhile: { sent: { calls: 0, sent: [] }, newCall: true },
      sent: { calls: 1, sent: [{ to: "ben@acme.test", subject: "Invoice" }] },
      inbox: [],
    });
  });
});
