import type { ChatMessage } from "@grasp-os/shared/chat";
import { describe, expect, it, vi } from "vite-plus/test";

import { stepsOpenText } from "../src/agent-task.ts";
import { codeStep, pausedReply, says, toolStep } from "./agent-chat.ts";
import {
  ask,
  connectionOf,
  member,
  openTab,
  openTabElsewhere,
  restartChat,
  sentText,
  settled,
  startChat,
  wakeChat,
  writing,
} from "./chat-scenarios.ts";
import { mockIdp } from "./idp.ts";
import { fakeProvider } from "./model-provider.ts";
import type { SentRequest } from "./model-provider.ts";
import { guardNetwork } from "./network-guard.ts";

// Work that takes a while, from the page's question to what it reads back:
// its steps, the document it ends in, and that it can't end before its
// steps do. The ways it can fail: a restart half-way loses or repeats a
// step; it says it is done with steps still open; it is sent on for ever;
// its document is lost once the chat is opened again.

const idp = mockIdp();
guardNetwork();

const slow = { timeout: 60_000 };

const suppliers = ["Read the three offers", "Compare them", "Write it up"];

/** The steps, the first `done` of them ticked off, the rest waiting for the person where it `waits`. */
const steps = (done: number, waits = false) =>
  toolStep("showSteps", {
    steps: suppliers.map((text, index) => ({
      text,
      done: index < done,
      ...(waits && index >= done ? { waits } : {}),
    })),
  });

const comparison = {
  title: "Three suppliers compared",
  markdown:
    "| Supplier | Price |\n| --- | --- |\n| A | 10 |\n| B | 12 |\n| C | 9 |",
};

/** How often request `sent` tells the model that its last two steps are open. */
const sentOn = (sent: SentRequest | undefined): number =>
  sent === undefined
    ? 0
    : sentText([sent]).split(stepsOpenText([2, 3])).length - 1;

/** Of each message, what the page shows of the work. */
const workOf = (messages: readonly ChatMessage[]) =>
  messages.flatMap<number | string>((message) => {
    if (message.role === "result" && message.steps !== undefined) {
      return [message.steps.filter(({ done }) => done).length];
    }
    return message.role === "assistant"
      ? (message.documents ?? []).map(({ title }) => title)
      : [];
  });

describe("work that takes a while", slow, () => {
  it("goes on with its page closed and its object restarted half-way, can't end with steps open, and ends in a document", async () => {
    const ann = await member(idp);
    const cut = pausedReply(says("Reading on."), 7);
    const provider = await fakeProvider(
      steps(0),
      codeStep("return 'offer A, B and C';"),
      steps(1),
      cut.reply,
      // Asked again after the restart: it thinks it is done.
      says("All done!"),
      toolStep("writeDocument", comparison),
      steps(3),
      says("C is the cheapest.")
    );
    const chatId = await startChat(
      ann.api.chats,
      "Compare our three suppliers and write the summary for Monday."
    );
    const page = await connectionOf(ann);
    const tab = await openTab(page.chats, chatId);
    await writing(tab, "Reading");
    // The page is gone and the object restarts, as in a deploy.
    page.drop();
    await restartChat(ann, chatId);
    cut.release();
    await wakeChat(ann, chatId);

    const back = await openTabElsewhere(ann, chatId);
    await settled(back);

    expect({
      work: workOf(back.messages()),
      // The answer sent back never reached the page.
      last: back.shown().at(-1),
      saidDone: back.shown().some(({ text }) => text === "All done!"),
      document: back
        .messages()
        .flatMap((message) =>
          message.role === "assistant"
            ? (message.documents ?? []).map(({ markdown }) => markdown)
            : []
        ),
      sentOn: provider.requests.map(sentOn),
    }).toStrictEqual({
      work: [0, 1, comparison.title, 3],
      last: { role: "assistant", text: "C is the cheapest.", end: "done" },
      saidDone: false,
      document: [comparison.markdown],
      sentOn: [0, 0, 0, 0, 0, 1, 1, 1],
    });
  });

  it("may stop with steps open to ask its person", async () => {
    const ann = await member(idp);
    const provider = await fakeProvider(
      steps(2),
      toolStep("askQuestions", {
        questions: [
          {
            kind: "choice",
            question: "Which matters more?",
            options: [{ label: "Price" }, { label: "Speed" }],
            multiple: false,
          },
        ],
      })
    );
    const chatId = await startChat(ann.api.chats, "Compare our suppliers.");
    const tab = await openTab(ann.api.chats, chatId);
    await vi.waitFor(() => {
      expect(provider.requests).toHaveLength(2);
      expect(tab.state().running).toBeFalsy();
    });

    expect(
      tab
        .messages()
        .some(
          (message) =>
            message.role === "assistant" && message.asked !== undefined
        )
    ).toBeTruthy();
    expect(provider.requests).toHaveLength(2);
  });

  it.each([
    {
      stops: "says that what is left waits for its person's yes",
      last: steps(1, true),
      answer: says("It waits for you."),
      text: "It waits for you.",
      end: "done",
    },
    {
      stops: "reaches its limit in the words of its answer",
      last: steps(1),
      answer: { ...says("Offer A says"), truncated: true },
      text: "Offer A says",
      end: "cut_off",
    },
  ] as const)(
    "keeps its answer with steps open once it $stops",
    async ({ last, answer, text, end }) => {
      const ann = await member(idp);
      const provider = await fakeProvider(last, answer);
      const chatId = await startChat(ann.api.chats, "Compare our suppliers.");
      const tab = await openTab(ann.api.chats, chatId);
      await settled(tab);

      expect({
        last: tab.shown().at(-1),
        asked: provider.requests.length,
      }).toStrictEqual({ last: { role: "assistant", text, end }, asked: 2 });
    }
  );

  it("is sent on twice at most, then its answer stands", async () => {
    const ann = await member(idp);
    const provider = await fakeProvider(
      steps(1),
      says("Done."),
      says("Really."),
      says("I can't do the rest."),
      says("You're welcome.")
    );
    const chatId = await startChat(ann.api.chats, "Compare our suppliers.");
    const tab = await openTab(ann.api.chats, chatId);
    await settled(tab);

    expect({
      last: tab.shown().at(-1),
      // Nor in the tab that watched it: only the last one is its answer.
      early: tab.shown().filter(({ text }) => /Done|Really/u.test(text)),
      asked: provider.requests.length,
    }).toStrictEqual({
      last: { role: "assistant", text: "I can't do the rest.", end: "done" },
      early: [],
      asked: 4,
    });
    // The next question starts with a clean slate.
    await ask(ann.api.chats, chatId, "Thanks.");
    await vi.waitFor(() => {
      expect(provider.requests).toHaveLength(5);
    });
  });
});
