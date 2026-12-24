import { openDurableObjectSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/cloudflare";
import type { ChatMessage } from "@grasp-os/shared/chat";
import { chatIdSchema } from "@grasp-os/shared/ids";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { stepsOpenText } from "../src/agent-task.ts";
import { piTablePrefix } from "../src/chat-entries.ts";
import { openViewer } from "../src/chat-harness.ts";
import { personalWorkspaceId } from "../src/chats-rpc.ts";
import { chatSession } from "../src/durable-objects.ts";
import { codeStep, model, pausedReply, says, toolStep } from "./agent-chat.ts";
import {
  answered,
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
import { signedInApi } from "./sign-in.ts";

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

  it("marks only showSteps and writeDocument replies as taskCall, not show_thinking", async () => {
    const ann = await member(idp);
    await fakeProvider(
      toolStep("show_thinking", { summary: "Looking closely." }),
      steps(1),
      toolStep("writeDocument", comparison),
      steps(3),
      says("Done.")
    );
    const chatId = await startChat(ann.api.chats, "Compare our suppliers.");
    const tab = await openTab(ann.api.chats, chatId);
    await settled(tab);

    const replies = tab
      .messages()
      .flatMap((message) =>
        message.role === "assistant" &&
        !message.tools.some(({ callId }) => callId.startsWith("recall_"))
          ? [message.taskCall === true]
          : []
      );
    expect(replies).toStrictEqual([false, true, true, true, false]);
  });

  it("does not hold a Plan mode turn to open steps from before the switch", async () => {
    const builder = await signedInApi(idp, "builder");
    const { id } = await builder.api.apps.create({ name: "Offers board" });
    const provider = await fakeProvider(
      steps(1),
      { status: 400, errorType: "invalid_request_error" },
      says("Plan ready.")
    );
    const chatId = await startChat(
      builder.api.chats,
      "Compare offers on the board.",
      { about: { kind: "app", id } }
    );
    const tab = await openTab(builder.api.chats, chatId);
    await vi.waitFor(
      () => {
        expect(tab.state().running).toBeFalsy();
        expect(tab.cutOff()).toBeTruthy();
      },
      { timeout: 20_000, interval: 20 }
    );

    await builder.api.chats.setMode(chatId, "plan");
    await builder.api.chats.continueTurn(chatId, { model });
    await vi.waitFor(() => {
      expect(provider.requests).toHaveLength(3);
      expect(tab.state().running).toBeFalsy();
    });

    expect({
      last: tab.shown().at(-1),
      asked: provider.requests.length,
    }).toStrictEqual({
      last: { role: "assistant", text: "Plan ready.", end: "done" },
      asked: 3,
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

  it("clears all steps when none can be done, and its answer stands", async () => {
    const ann = await member(idp);
    const provider = await fakeProvider(
      steps(0),
      toolStep("showSteps", { steps: [] }),
      says("I can't read the offers without access to the mailbox.")
    );
    const chatId = await startChat(ann.api.chats, "Compare our suppliers.");
    const tab = await openTab(ann.api.chats, chatId);
    await settled(tab);

    expect({
      last: tab.shown().at(-1),
      asked: provider.requests.length,
      latestSteps: tab
        .messages()
        .flatMap((message) =>
          message.role === "result" && message.steps !== undefined
            ? [message.steps]
            : []
        )
        .at(-1),
    }).toStrictEqual({
      last: {
        role: "assistant",
        text: "I can't read the offers without access to the mailbox.",
        end: "done",
      },
      asked: 3,
      latestSteps: [],
    });
  });

  it("is sent on twice at most, even when it shows the list again in between", async () => {
    const ann = await member(idp);
    const provider = await fakeProvider(
      steps(1),
      says("Done."),
      steps(1),
      says("Really."),
      steps(1),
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
      asked: 6,
    });
    // The next question starts with a clean slate.
    await ask(ann.api.chats, chatId, "Thanks.");
    await vi.waitFor(() => {
      expect(provider.requests).toHaveLength(7);
    });
  });

  it("reads what follows an answer from the same page in both orders, asking pi's log only at the edge", async () => {
    const ann = await member(idp);
    await fakeProvider(
      steps(0),
      says("All done!"),
      steps(3),
      says("First answer."),
      says("Second answer."),
      says("Third answer."),
      says("Fourth answer.")
    );
    const chatId = await startChat(ann.api.chats, "First question.");
    const tab = await openTab(ann.api.chats, chatId);
    await settled(tab);
    for (const question of [
      "Second question.",
      "Third question.",
      "Fourth question.",
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one turn after another
      await ask(ann.api.chats, chatId, question);
      // oxlint-disable-next-line no-await-in-loop -- wait for each turn's answer
      await answered(tab, question);
    }

    const object = chatSession(env, {
      workspaceId: personalWorkspaceId(ann.userId),
      chatId: chatIdSchema.parse(chatId),
    });
    const read = await runInDurableObject(object, async (_instance, state) => {
      let entryReads = 0;
      const sql = new Proxy(state.storage.sql, {
        get(target, prop) {
          if (prop === "exec") {
            return (...args: Parameters<SqlStorage["exec"]>) => {
              if (args[0].includes(`${piTablePrefix}entries`)) {
                entryReads += 1;
              }
              return target.exec(...args);
            };
          }
          const value: unknown = Reflect.get(target, prop);
          return typeof value === "function"
            ? (...args: unknown[]): unknown =>
                Reflect.apply(value, target, args)
            : value;
        },
      });
      const wrapped = new Proxy(state.storage, {
        get(target, prop) {
          if (prop === "sql") {
            return sql;
          }
          const value: unknown = Reflect.get(target, prop);
          return typeof value === "function"
            ? (...args: unknown[]): unknown =>
                Reflect.apply(value, target, args)
            : value;
        },
      });
      const storage = await openDurableObjectSqliteStorage(wrapped, {
        prefix: piTablePrefix,
      });
      const viewer = await openViewer(storage);
      try {
        entryReads = 0;
        const ascending = await viewer.shown({ order: "ascending" }, 50);
        const ascendingReads = entryReads;

        entryReads = 0;
        const descending = await viewer.shown({ order: "descending" }, 50);
        const descendingReads = entryReads;

        // Cut a descending page right on the sent-back answer (the empty
        // `stop` assistant entry in the first turn): the edge lookup still strips it.
        const sentBackEntry = ascending
          .flat()
          .find(
            ({ message }) =>
              message.role === "assistant" &&
              message.stopReason === "stop" &&
              message.content.every(({ type }) => type !== "text")
          )?.entryId;
        const edge =
          sentBackEntry === undefined
            ? []
            : await viewer.shown(
                { order: "descending", before: sentBackEntry + 1 },
                2
              );
        const texts = (pages: typeof ascending) =>
          pages.flatMap((group) =>
            group.flatMap(({ message }) => {
              if (message.role !== "assistant") {
                return [];
              }
              const text = message.content
                .flatMap((part) => (part.type === "text" ? [part.text] : []))
                .join("");
              return text === "" ? [] : [text];
            })
          );
        const edgeFirst = edge[0]?.[0]?.message;
        return {
          ascendingReads,
          descendingReads,
          ascendingTexts: texts(ascending),
          descendingTexts: texts(descending).toReversed(),
          sentBackFound: sentBackEntry !== undefined,
          edgeText:
            edgeFirst?.role === "assistant"
              ? edgeFirst.content
                  .flatMap((part) => (part.type === "text" ? [part.text] : []))
                  .join("")
              : undefined,
        };
      } finally {
        await viewer.close();
      }
    });

    expect(read).toStrictEqual({
      // One read for the page and at most one at its trailing/leading edge.
      ascendingReads: 2,
      descendingReads: 2,
      ascendingTexts: [
        "First answer.",
        "Second answer.",
        "Third answer.",
        "Fourth answer.",
      ],
      descendingTexts: [
        "First answer.",
        "Second answer.",
        "Third answer.",
        "Fourth answer.",
      ],
      sentBackFound: true,
      edgeText: "",
    });
  });
});
