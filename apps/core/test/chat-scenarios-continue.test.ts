import { describe, expect, it, vi } from "vite-plus/test";

import {
  codeStep,
  model,
  pausedReply,
  returnedText,
  says,
} from "./agent-chat.ts";
import {
  answered,
  ask,
  connectionOf,
  member,
  openTab,
  sentText,
  settled,
  startChat,
  writing,
} from "./chat-scenarios.ts";
import type { Tab } from "./chat-scenarios.ts";
import { mockIdp } from "./idp.ts";
import { answeringProvider, fakeProvider } from "./model-provider.ts";
import type { SentRequest } from "./model-provider.ts";
import { guardNetwork } from "./network-guard.ts";
import { outcome } from "./sign-in.ts";

// A turn that ended short of an answer, picked up where it stopped with
// Continue (`ChatsApi.continueTurn`), end to end: the page's connection to
// core, the chat's own object, pi and a scripted model. The ways it can
// fail: the question goes to the model twice; a step that finished runs
// again; what the turn did before it stopped is lost; Continue is offered
// or taken for a turn that answered, for one its person stopped, or by
// someone whose chat it isn't.

const idp = mockIdp();
guardNetwork();

const slow = { timeout: 60_000 };

/** The model refuses the request: the turn ends failed, cut off. */
const refused = { status: 400, errorType: "invalid_request_error" } as const;

/** How often `text` is in what request `sent` carried, as its JSON quotes it. */
const timesIn = (sent: SentRequest | undefined, text: string): number =>
  sent === undefined
    ? 0
    : sentText([sent]).split(JSON.stringify(text).slice(1, -1)).length - 1;

/** Until the tab offers Continue, its turn over. */
const cutOff = async (tab: Tab): Promise<void> => {
  await vi.waitFor(
    () => {
      expect(tab.state().running).toBeFalsy();
      expect(tab.cutOff()).toBeTruthy();
    },
    { timeout: 20_000, interval: 20 }
  );
};

/** Until the tab's last message is the answer `text`, its turn over. */
const answeredWith = async (tab: Tab, text: string): Promise<void> => {
  await vi.waitFor(
    () => {
      expect(tab.shown().at(-1)).toStrictEqual({
        role: "assistant",
        text,
        end: "done",
      });
      expect(tab.state().running).toBeFalsy();
    },
    { timeout: 20_000, interval: 20 }
  );
};

describe("a turn cut off", slow, () => {
  it("goes on where it stopped once its person continues it: the question sent once, the step's result read, no step run again", async () => {
    const ann = await member(idp);
    const provider = await fakeProvider(
      { ...codeStep("export default async () => 1 + 1;"), text: "Let me." },
      refused,
      says("It is two.")
    );
    const question = "Work it out.";
    const chatId = await startChat(ann.api.chats, question);
    const tab = await openTab(ann.api.chats, chatId);
    await cutOff(tab);
    const stopped = tab.shown();

    await ann.api.chats.continueTurn(chatId, { model });
    await answeredWith(tab, "It is two.");
    const [first, failed, continued] = provider.requests;
    // However often the first request carries the question's words.
    const once = timesIn(first, question);

    expect(once).toBeGreaterThan(0);
    expect({
      stopped,
      shown: tab.shown(),
      offered: tab.cutOff(),
      asked: provider.requests.length,
      // The request that continued carries what the failed one did: the
      // question as often as ever, and the step's result once.
      question: [first, failed, continued].map((sent) =>
        timesIn(sent, question)
      ),
      result: [
        timesIn(failed, returnedText(2)),
        timesIn(continued, returnedText(2)),
      ],
    }).toStrictEqual({
      stopped: [
        { role: "user", text: question },
        { role: "assistant", text: "Let me.", end: "done" },
        { role: "result", text: returnedText(2) },
        { role: "assistant", text: "", end: "failed", failure: "model.failed" },
      ],
      shown: [
        ...stopped,
        { role: "assistant", text: "It is two.", end: "done" },
      ],
      offered: false,
      asked: 3,
      question: [once, once, once],
      result: [1, 1],
    });
  });

  it("is offered and taken only for a turn cut off, and only by its person: never after an answer, nor after a stop of theirs", async () => {
    const ann = await member(idp);
    const ben = await member(idp);
    const stoppedReply = pausedReply(says("A long answer."), 3);
    await fakeProvider(refused, says("Hello."), stoppedReply.reply);
    const chatId = await startChat(ann.api.chats, "Hi?");
    const tab = await openTab(ann.api.chats, chatId);
    await cutOff(tab);
    // Someone else's chat: there is no such chat, whatever its turn.
    const byBen = await outcome(ben.api.chats.continueTurn(chatId, { model }));

    await ann.api.chats.continueTurn(chatId, { model });
    await answeredWith(tab, "Hello.");
    const afterAnswer = {
      offered: tab.cutOff(),
      refused: await outcome(ann.api.chats.continueTurn(chatId, { model })),
    };
    // A turn its person stops ends short of an answer, but isn't cut off.
    await ann.api.chats.send(chatId, {
      key: crypto.randomUUID(),
      text: "Tell me more.",
      model,
    });
    await writing(tab, "A l");
    await ann.api.chats.cancel(chatId);
    stoppedReply.release();
    await settled(tab);
    const afterStop = {
      offered: tab.cutOff(),
      refused: await outcome(ann.api.chats.continueTurn(chatId, { model })),
    };

    expect({ byBen, afterAnswer, afterStop }).toStrictEqual({
      byBen: "agent.chat_not_found",
      afterAnswer: { offered: false, refused: "agent.nothing_to_continue" },
      afterStop: { offered: false, refused: "agent.nothing_to_continue" },
    });
  });

  it("is not offered after a question queued behind a failed request is answered in a run of its own", async () => {
    const ann = await member(idp);
    // The first request fails only once the second question is queued.
    const queued = Promise.withResolvers<boolean>();
    const provider = await answeringProvider(async (requests) => {
      if (requests.length > 1) {
        return says("Two is two.");
      }
      await queued.promise;
      return refused;
    });
    const chatId = await startChat(ann.api.chats, "One?");
    const tab = await openTab(ann.api.chats, chatId);
    await vi.waitFor(
      () => {
        expect(provider.requests).toHaveLength(1);
      },
      { timeout: 20_000, interval: 20 }
    );
    await ask(ann.api.chats, chatId, "Two?");
    await vi.waitFor(
      () => {
        expect(tab.queued()).toStrictEqual(["Two?"]);
      },
      { timeout: 20_000, interval: 20 }
    );
    queued.resolve(true);
    await answered(tab, "Two?");

    const refusedContinue = await outcome(
      ann.api.chats.continueTurn(chatId, { model })
    );
    expect({
      shown: tab.shown(),
      offered: tab.cutOff(),
      refusedContinue,
      asked: provider.requests.length,
    }).toStrictEqual({
      shown: [
        { role: "user", text: "One?" },
        { role: "assistant", text: "", end: "failed", failure: "model.failed" },
        { role: "user", text: "Two?" },
        { role: "assistant", text: "Two is two.", end: "done" },
      ],
      offered: false,
      refusedContinue: "agent.nothing_to_continue",
      asked: 2,
    });
  });

  it("is continued once when two tabs press Continue at once: the other is told the agent is at work", async () => {
    const ann = await member(idp);
    const goingOn = pausedReply(says("Going on from there."), 5);
    const provider = await fakeProvider(refused, goingOn.reply);
    const chatId = await startChat(ann.api.chats, "Hi?");
    const tab = await openTab(ann.api.chats, chatId);
    await cutOff(tab);
    const other = await connectionOf(ann);

    const pressed = await Promise.all([
      outcome(ann.api.chats.continueTurn(chatId, { model })),
      outcome(other.chats.continueTurn(chatId, { model })),
    ]);
    goingOn.release();
    await answeredWith(tab, "Going on from there.");

    expect({
      pressed: pressed.toSorted(),
      asked: provider.requests.length,
    }).toStrictEqual({ pressed: ["agent.busy", "ok"], asked: 2 });
  });
});
