import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { goOnText } from "../src/chat/assistant/chat-agent.ts";
import { AgentConversation } from "../src/chat/assistant/conversation.ts";
import {
  codeStep,
  model,
  pausedReply,
  returnedText,
  says,
} from "./agent-chat.ts";
import { allEvents } from "./audit-events.ts";
import {
  answered,
  ask,
  connectionOf,
  listedOf,
  member,
  noteTo,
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
import {
  answeringProvider,
  fakeProvider,
  fakeProviderFor,
} from "./model-provider.ts";
import type { Answer, SentRequest } from "./model-provider.ts";
import { guardNetwork } from "./network-guard.ts";

// A chat's turns end to end, as the person and the outside see them: the
// page's connection to core, core's chat and model gateway, connect, and
// a model whose every step the test scripts (model-provider.ts), each
// step that matters held until the test lets it go. Nothing here reads
// the chat's own object, only restarts and wakes it as the runtime would,
// so these hold however it keeps its transcript and however a tab follows
// it. The ways it can fail: a tab that joins, drops
// or reconnects mid-answer shows text lost, doubled or left half-written;
// a restart leaves a ghost answer or asks twice; a stop's late cleanup
// reaches the next question's answer; a turn that failed or was cut off
// shows as one that answered; a response the model's limit cut off before
// it came to anything leaves the person to ask for the rest, runs its half
// written call, or is asked for again without end.

const idp = mockIdp();
guardNetwork();

const slow = { timeout: 60_000 };

/** A model with a small window, which a few long questions outgrow. */
const smallWindow = "mistral/voxtral-small-latest";

/** A question long enough that a few outgrow `smallWindow`. */
const longQuestion = (turn: number): string =>
  `Turn ${turn}: ${"long words ".repeat(2600).trim()}`;

/** How pi's summarizer's instructions begin: what its request carries. */
const summarizer = "context summarization assistant";

/** How the script `cutInCall` breaks off in begins. */
const halfScript = "const total";

/** The model's limit cuts it off in a step's script, half written. */
const cutInCall = (): Answer => ({
  ...codeStep(
    `${halfScript} = 40 + 2; const twice = total * 2; return [total, twice];`
  ),
  truncated: true,
});

/** What the model thinks in `cutInThought`. */
const longThought = "Which file goes first?";

/** The model's limit cuts it off as it still thinks, before a word. */
const cutInThought = (): Answer => ({
  ...says(""),
  thinking: { text: longThought, tokens: 20 },
  truncated: true,
});

/** What the model says before the call `cutAfterWords` breaks off in. */
const narration = "I'll write the file now.";

/** The model's limit cuts it off in a call, after it thought and said so. */
const cutAfterWords = (): Answer => ({
  ...cutInCall(),
  text: narration,
  thinking: { text: longThought, tokens: 20 },
});

/** How often request `sent` tells the model to go on from a cut response. */
const toldToGoOn = (sent: SentRequest | undefined): number =>
  sent === undefined ? 0 : sentText([sent]).split(goOnText).length - 1;

/** A reply shown with no words, as one that only thought or called tools. */
const silent = (end: string) => ({ role: "assistant", text: "", end });

/** What a step's result shows for code that returned `value`. */
const returnedResult = (value: unknown) => ({
  role: "result",
  text: returnedText(value),
});

/** The actions the audit log holds for chat `chatId`, oldest first. */
const auditedFor = async (chatId: string): Promise<string[]> => {
  const events = await allEvents();
  return events
    .filter(({ target }) => target?.id.includes(chatId) === true)
    .map(({ action }) => action);
};

describe("a chat's turn", slow, () => {
  it("streams to the tab that asked, and a tab opened mid-answer catches up and ends the same, the turn audited once", async () => {
    const ann = await member(idp);
    const answer = pausedReply(says("Hello there, Ann."), 6);
    await fakeProvider(answer.reply);
    const chatId = await startChat(ann.api.chats, "Hi?");
    const first = await openTab(ann.api.chats, chatId);
    await writing(first, "Hello ");

    // Another tab of hers, opened while the answer is being written.
    const second = await openTabElsewhere(ann, chatId);
    await writing(second, "Hello ");
    const midway = {
      shown: second.shown(),
      running: second.state().running,
      listed: await listedOf(ann),
    };
    answer.release();
    await settled(first);
    await settled(second);
    // The list and the audit log are told after the tabs, by themselves.
    await vi.waitFor(
      async () => {
        await expect(listedOf(ann)).resolves.toStrictEqual([
          { id: chatId, running: false },
        ]);
        await expect(auditedFor(chatId)).resolves.toStrictEqual([
          "chat.created",
          "chat.turn_noted",
        ]);
      },
      { timeout: 20_000, interval: 50 }
    );

    const ended = [
      { role: "user", text: "Hi?" },
      { role: "assistant", text: "Hello there, Ann.", end: "done" },
    ];
    expect({
      midway,
      first: first.shown(),
      second: second.shown(),
      state: [first.state(), second.state()],
    }).toStrictEqual({
      midway: {
        shown: [{ role: "user", text: "Hi?" }],
        running: true,
        listed: [{ id: chatId, running: true }],
      },
      first: ended,
      second: ended,
      state: [
        { running: false, stopped: null },
        { running: false, stopped: null },
      ],
    });
  });

  it("shows a tab that dropped mid-answer, missed the rest and followed again exactly what a tab that stayed shows", async () => {
    const ann = await member(idp);
    const answer = pausedReply(says("Half an answer, then the rest."), 14);
    await fakeProvider(says("Noted."), answer.reply);
    const chatId = await startChat(ann.api.chats, "Remember this.");
    const stayed = await openTab(ann.api.chats, chatId);
    const tab = await connectionOf(ann);
    const dropped = await openTab(tab.chats, chatId);
    await settled(stayed);
    await ask(ann.api.chats, chatId, "Tell me.");
    await writing(dropped, "Half an answer");

    // Its connection goes mid-answer, and the rest streams meanwhile.
    tab.drop();
    answer.release();
    await answered(stayed, "Tell me.");
    // The page follows again on its next connection.
    const next = await connectionOf(ann);
    await dropped.reconnect(next.chats);
    await answered(dropped, "Tell me.");

    expect({
      stayed: stayed.shown(),
      dropped: dropped.shown(),
    }).toStrictEqual({
      stayed: [
        { role: "user", text: "Remember this." },
        { role: "assistant", text: "Noted.", end: "done" },
        { role: "user", text: "Tell me." },
        {
          role: "assistant",
          text: "Half an answer, then the rest.",
          end: "done",
        },
      ],
      dropped: stayed.shown(),
    });
  });

  it("goes on once its chat's object restarted mid-answer: asked again, shown once, no half-written answer left", async () => {
    const ann = await member(idp);
    const cut = pausedReply(says("Still here, I was saying."), 5);
    const provider = await fakeProvider(cut.reply, says("Here again."));
    const chatId = await startChat(ann.api.chats, "Are you there?");
    const tab = await openTab(ann.api.chats, chatId);
    await writing(tab, "Still");

    await restartChat(ann, chatId);
    // The restart ends the request it had out.
    await vi.waitFor(
      () => {
        expect(provider.requests[0]?.signal.aborted).toBeTruthy();
      },
      { timeout: 20_000, interval: 20 }
    );
    cut.release();
    // Nothing calls it: its alarm wakes it, as the runtime would at the
    // turn's heartbeat.
    await wakeChat(ann, chatId);
    await settled(tab);
    const reopened = await openTabElsewhere(ann, chatId);
    await settled(reopened);

    const ended = [
      { role: "user", text: "Are you there?" },
      { role: "assistant", text: "Here again.", end: "done" },
    ];
    expect({
      tab: tab.shown(),
      reopened: reopened.shown(),
      state: tab.state(),
      asked: provider.requests.length,
    }).toStrictEqual({
      tab: ended,
      reopened: ended,
      state: { running: false, stopped: null },
      asked: 2,
    });
  });

  it("goes on once its chat's object restarted mid-answer while a tab follows it, without waiting for its alarm", async () => {
    const ann = await member(idp);
    const cut = pausedReply(says("Still here."), 5);
    await fakeProvider(cut.reply, says("Still here."));
    const chatId = await startChat(ann.api.chats, "Are you there?");
    const tab = await openTab(ann.api.chats, chatId);
    await writing(tab, "Still");

    await restartChat(ann, chatId);
    cut.release();
    await settled(tab);

    expect(tab.shown().at(-1)).toStrictEqual({
      role: "assistant",
      text: "Still here.",
      end: "done",
    });
  });

  it("goes on as its chat opens once its object restarted mid-answer, though nothing else the page reads opens pi", async () => {
    // What waits is read without pi: only the chat's opening can start
    // its turn again before its alarm.
    const held = vi
      .spyOn(AgentConversation.prototype, "heldStep")
      .mockResolvedValue(null);
    onTestFinished(() => {
      held.mockRestore();
    });
    const ann = await member(idp);
    const cut = pausedReply(says("Still here."), 5);
    await fakeProvider(cut.reply, says("Still here."));
    const chatId = await startChat(ann.api.chats, "Are you there?");
    const tab = await openTab(ann.api.chats, chatId);
    await writing(tab, "Still");

    await restartChat(ann, chatId);
    cut.release();
    await settled(tab);

    expect(tab.shown().at(-1)).toStrictEqual({
      role: "assistant",
      text: "Still here.",
      end: "done",
    });
  });

  it("stops where it was when its person stops it, and the question asked right after is answered untouched by the stop", async () => {
    const ann = await member(idp);
    const stopped = pausedReply(says("A long answer about it."), 6);
    const next = pausedReply(says("The short one."), 4);
    const provider = await fakeProvider(stopped.reply, next.reply);
    const chatId = await startChat(ann.api.chats, "Tell me all.");
    const tab = await openTab(ann.api.chats, chatId);
    await writing(tab, "A long");

    await ann.api.chats.cancel(chatId);
    // Asked at once, as the person types on: the stop may still be
    // settling in core.
    await ask(ann.api.chats, chatId, "Just the gist.");
    // The stopped answer's rest comes: its request was ended, so it goes
    // nowhere.
    stopped.release();
    await vi.waitFor(
      () => {
        expect(provider.requests[0]?.signal.aborted).toBeTruthy();
      },
      { timeout: 20_000, interval: 20 }
    );
    await writing(tab, "The ");
    const answering = tab.state();
    next.release();
    await settled(tab);

    expect({
      answering,
      shown: tab.shown(),
      state: tab.state(),
    }).toStrictEqual({
      answering: { running: true, stopped: null },
      shown: [
        { role: "user", text: "Tell me all." },
        { role: "assistant", text: "A long", end: "cancelled" },
        { role: "user", text: "Just the gist." },
        { role: "assistant", text: "The short one.", end: "done" },
      ],
      state: { running: false, stopped: null },
    });
  });

  it("ends showing why when the model fails, and when it is cut off at its limit", async () => {
    const ann = await member(idp);
    await fakeProvider(
      { status: 400, errorType: "invalid_request_error" },
      { ...says("The first half"), truncated: true }
    );
    const failed = await startChat(ann.api.chats, "Hi?");
    const failedTab = await openTab(ann.api.chats, failed);
    await settled(failedTab);
    const cutOff = await startChat(ann.api.chats, "Tell me everything.");
    const cutOffTab = await openTab(ann.api.chats, cutOff);
    await settled(cutOffTab);

    expect({
      failed: failedTab.shown(),
      cutOff: cutOffTab.shown(),
    }).toStrictEqual({
      failed: [
        { role: "user", text: "Hi?" },
        { role: "assistant", text: "", end: "failed", failure: "model.failed" },
      ],
      cutOff: [
        { role: "user", text: "Tell me everything." },
        { role: "assistant", text: "The first half", end: "cut_off" },
      ],
    });
  });

  it.for([model, "openai/gpt-5.4", "openai-compatible/llama-3.3-70b"])(
    "goes on by itself from a call and from a thought the limit of %s cut off, keeping the step done before, running no half call and never saying it was cut off",
    async (used) => {
      const ann = await member(idp);
      const provider = await fakeProviderFor(
        [used],
        codeStep("return 1 + 1;"),
        cutInCall(),
        cutInThought(),
        says("Both are in.")
      );
      const chatId = await startChat(ann.api.chats, "Build it.", {
        model: provider.models[0],
      });
      const tab = await openTab(ann.api.chats, chatId);
      await settled(tab);
      // The chat as another tab opens it, read back from its history.
      const reopened = await openTabElsewhere(ann, chatId);
      await settled(reopened);

      expect({
        shown: tab.shown(),
        reopened: reopened.shown(),
        saidCutOff: tab.received().includes("cut_off"),
        asked: provider.requests.length,
        told: provider.requests.map(toldToGoOn),
        // The finished step is there once each time, and nothing the limit
        // cut off is sent back.
        kept: provider.requests
          .slice(2)
          .map(
            (sent) =>
              sentText([sent]).split(
                JSON.stringify(returnedText(2)).slice(1, -1)
              ).length - 1
          ),
        cutSent: [halfScript, longThought].filter((part) =>
          sentText(provider.requests).includes(part)
        ),
      }).toStrictEqual({
        shown: [
          { role: "user", text: "Build it." },
          silent("done"),
          returnedResult(2),
          silent("done"),
          silent("done"),
          { role: "assistant", text: "Both are in.", end: "done" },
        ],
        reopened: tab.shown(),
        saidCutOff: false,
        asked: 4,
        told: [0, 0, 1, 2],
        kept: [1, 1],
        cutSent: [],
      });
    }
  );

  it("shows of a response it went on from only what the model thought, never the words before the call its limit cut off", async () => {
    const ann = await member(idp);
    await fakeProvider(cutAfterWords(), says("The file is in."));
    const chatId = await startChat(ann.api.chats, "Build it.");
    const tab = await openTab(ann.api.chats, chatId);
    await settled(tab);
    const reopened = await openTabElsewhere(ann, chatId);
    await settled(reopened);
    const kept = reopened.received();

    expect({
      shown: tab.shown(),
      reopened: reopened.shown(),
      thought: kept.includes(longThought),
      narrated: kept.includes(narration),
    }).toStrictEqual({
      shown: [
        { role: "user", text: "Build it." },
        silent("done"),
        { role: "assistant", text: "The file is in.", end: "done" },
      ],
      reopened: tab.shown(),
      thought: true,
      narrated: false,
    });
  });

  it("stops going on by itself after two tries that got nowhere, keeping the last one's words and saying it was cut off, and tries afresh for the next question", async () => {
    const ann = await member(idp);
    const provider = await fakeProvider(
      cutInCall(),
      cutInThought(),
      cutAfterWords(),
      cutInCall(),
      says("Done now.")
    );
    const chatId = await startChat(ann.api.chats, "Build it.");
    const tab = await openTab(ann.api.chats, chatId);
    await settled(tab);
    const stopped = {
      asked: provider.requests.length,
      shown: tab.shown(),
      state: tab.state(),
    };

    await ask(ann.api.chats, chatId, "Try again.");
    await answered(tab, "Try again.");

    expect({
      stopped,
      asked: provider.requests.length,
      last: tab.shown().at(-1),
    }).toStrictEqual({
      stopped: {
        asked: 3,
        shown: [
          { role: "user", text: "Build it." },
          silent("done"),
          silent("done"),
          { role: "assistant", text: narration, end: "cut_off" },
        ],
        state: { running: false, stopped: null },
      },
      asked: 5,
      last: { role: "assistant", text: "Done now.", end: "done" },
    });
  });

  it("goes on by itself six times for one question at most, however many steps it finishes in between", async () => {
    const ann = await member(idp);
    const provider = await answeringProvider((requests) =>
      requests.length % 2 === 1 ? cutInCall() : codeStep("return 1 + 1;")
    );
    const chatId = await startChat(ann.api.chats, "Build it all.");
    const tab = await openTab(ann.api.chats, chatId);
    await settled(tab);

    expect({
      asked: provider.requests.length,
      steps: tab.shown().filter(({ role }) => role === "result").length,
      last: tab.shown().at(-1),
      running: tab.state().running,
    }).toStrictEqual({
      asked: 13,
      steps: 6,
      last: silent("cut_off"),
      running: false,
    });
  });

  it("goes on once from a response its limit cut off, though its object restarted as it did", async () => {
    const ann = await member(idp);
    const goingOn = pausedReply(says("Here it is."), 4);
    const provider = await fakeProvider(
      cutInCall(),
      goingOn.reply,
      says("Here it is.")
    );
    const chatId = await startChat(ann.api.chats, "Build it.");
    const tab = await openTab(ann.api.chats, chatId);
    await writing(tab, "Here");

    await restartChat(ann, chatId);
    goingOn.release();
    const reopened = await openTabElsewhere(ann, chatId);
    await settled(reopened);

    expect({
      shown: reopened.shown(),
      told: provider.requests.map(toldToGoOn),
    }).toStrictEqual({
      shown: [
        { role: "user", text: "Build it." },
        silent("done"),
        { role: "assistant", text: "Here it is.", end: "done" },
      ],
      told: [0, 1, 1],
    });
  });

  it("goes on by itself, never saying it was cut off, though its agent was told of a decision as its limit cut it off", async () => {
    const ann = await member(idp);
    const cut = Promise.withResolvers<boolean>();
    const provider = await fakeProvider(
      {
        ...cutInThought(),
        thinking: {
          text: longThought,
          tokens: 20,
          pause: { until: cut.promise },
        },
      },
      says("Here it is.")
    );
    const chatId = await startChat(ann.api.chats, "Build it.");
    const tab = await openTab(ann.api.chats, chatId);
    await vi.waitFor(
      () => {
        expect(provider.requests).toHaveLength(1);
      },
      { timeout: 20_000, interval: 20 }
    );
    const decision = "The packages you asked for were approved.";
    await noteTo(ann, chatId, decision);
    cut.resolve(true);
    await settled(tab);
    const reopened = await openTabElsewhere(ann, chatId);
    await settled(reopened);

    expect({
      shown: tab.shown(),
      reopened: reopened.shown(),
      saidCutOff: tab.received().includes("cut_off"),
      told: provider.requests.map(toldToGoOn),
      heard: provider.requests.map((sent) =>
        sentText([sent]).includes(decision)
      ),
    }).toStrictEqual({
      shown: [
        { role: "user", text: "Build it." },
        silent("done"),
        { role: "assistant", text: "Here it is.", end: "done" },
      ],
      reopened: tab.shown(),
      saidCutOff: false,
      told: [0, 1],
      heard: [false, true],
    });
  });

  it("answers a question sent as its limit cuts it off, rather than go on by itself", async () => {
    const ann = await member(idp);
    const cut = Promise.withResolvers<boolean>();
    const provider = await fakeProvider(
      {
        ...cutInThought(),
        thinking: {
          text: longThought,
          tokens: 20,
          pause: { until: cut.promise },
        },
      },
      says("Blue it is.")
    );
    const chatId = await startChat(ann.api.chats, "Build it.");
    const tab = await openTab(ann.api.chats, chatId);
    await vi.waitFor(
      () => {
        expect(provider.requests).toHaveLength(1);
      },
      { timeout: 20_000, interval: 20 }
    );
    await ask(ann.api.chats, chatId, "Make it blue.");
    await vi.waitFor(
      () => {
        expect(tab.queued()).toStrictEqual(["Make it blue."]);
      },
      { timeout: 20_000, interval: 20 }
    );
    cut.resolve(true);
    await answered(tab, "Make it blue.");

    expect({
      told: provider.requests.map(toldToGoOn),
      last: tab.shown().at(-1),
    }).toStrictEqual({
      told: [0, 0],
      last: { role: "assistant", text: "Blue it is.", end: "done" },
    });
  });

  it("stops when its person stops it as it goes on by itself, and asks the model nothing more", async () => {
    const ann = await member(idp);
    const goingOn = pausedReply(says("Here it is."), 4);
    const provider = await fakeProvider(cutInCall(), goingOn.reply);
    const chatId = await startChat(ann.api.chats, "Build it.");
    const tab = await openTab(ann.api.chats, chatId);
    await writing(tab, "Here");

    await ann.api.chats.cancel(chatId);
    goingOn.release();
    await settled(tab);

    expect({
      asked: provider.requests.length,
      shown: tab.shown(),
    }).toStrictEqual({
      asked: 2,
      shown: [
        { role: "user", text: "Build it." },
        silent("done"),
        { role: "assistant", text: "Here", end: "cancelled" },
      ],
    });
  });

  it("answers two questions asked while it works once each, in order, showing them waiting until it takes them", async () => {
    const ann = await member(idp);
    const first = pausedReply(says("First."), 2);
    const provider = await fakeProvider(
      first.reply,
      says("Second."),
      says("Third.")
    );
    const chatId = await startChat(ann.api.chats, "One?");
    const tab = await openTab(ann.api.chats, chatId);
    await writing(tab, "Fi");

    await ask(ann.api.chats, chatId, "Two?");
    await ask(ann.api.chats, chatId, "Three?");
    await vi.waitFor(
      () => {
        expect(tab.queued()).toStrictEqual(["Two?", "Three?"]);
      },
      { timeout: 20_000, interval: 20 }
    );
    first.release();
    await answered(tab, "Three?");

    expect({
      shown: tab.shown(),
      queued: tab.queued(),
      asked: provider.requests.length,
    }).toStrictEqual({
      shown: [
        { role: "user", text: "One?" },
        { role: "assistant", text: "First.", end: "done" },
        { role: "user", text: "Two?" },
        { role: "assistant", text: "Second.", end: "done" },
        { role: "user", text: "Three?" },
        { role: "assistant", text: "Third.", end: "done" },
      ],
      queued: [],
      asked: 3,
    });
  });

  it("returns Gemini's signature with the tool call before asking it to finish the turn", async () => {
    const ann = await member(idp);
    const gemini = "gemini/gemini-3.8-flash";
    const provider = await fakeProviderFor(
      [gemini],
      codeStep("return 2 * 3;"),
      says("Six.")
    );
    const question = "What is two times three?";
    const chatId = await startChat(ann.api.chats, question, { model: gemini });
    const tab = await openTab(ann.api.chats, chatId);
    await answered(tab, question);
    expect(tab.shown()).toContainEqual(returnedResult(6));
    expect(tab.shown().at(-1)?.text).toBe("Six.");
    expect(sentText(provider.requests.slice(1))).toContain(
      '"thoughtSignature":"c2lnbmVk"'
    );
  });

  it("shows the words between its steps the same in a tab that joined and one that followed again at a step's end", async () => {
    const ann = await member(idp);
    const between = pausedReply(
      { ...codeStep("return 2 * 3;"), text: "One more." },
      4
    );
    const provider = await fakeProvider(
      { ...codeStep("return 1 + 1;"), text: "Let me." },
      between.reply,
      says("Two and six.")
    );
    const chatId = await startChat(ann.api.chats, "Work it out.");
    const stayed = await openTab(ann.api.chats, chatId);
    const tab = await connectionOf(ann);
    const dropped = await openTab(tab.chats, chatId);
    // The first step ran, and the second is being written.
    await vi.waitFor(
      () => {
        expect(provider.requests).toHaveLength(2);
      },
      { timeout: 20_000, interval: 20 }
    );

    const joined = await openTabElsewhere(ann, chatId);
    tab.drop();
    const next = await connectionOf(ann);
    await dropped.reconnect(next.chats);
    between.release();
    for (const each of [stayed, joined, dropped]) {
      // oxlint-disable-next-line no-await-in-loop -- one tab after another
      await settled(each);
    }

    expect({
      stayed: stayed.shown(),
      joined: joined.shown(),
      dropped: dropped.shown(),
    }).toStrictEqual({
      stayed: [
        { role: "user", text: "Work it out." },
        { role: "assistant", text: "Let me.", end: "done" },
        returnedResult(2),
        { role: "assistant", text: "One more.", end: "done" },
        returnedResult(6),
        { role: "assistant", text: "Two and six.", end: "done" },
      ],
      joined: stayed.shown(),
      dropped: stayed.shown(),
    });
  });

  it("is summarized for the model once the chat outgrows its window, and the tab still shows the whole chat", async () => {
    const ann = await member(idp);
    const summary = `Summary ${crypto.randomUUID()}.`;
    const provider = await answeringProvider(
      (requests) =>
        sentText(requests.slice(-1)).includes(summarizer)
          ? says(summary)
          : says("Noted."),
      { models: [model, smallWindow] }
    );
    const chatId = await startChat(ann.api.chats, longQuestion(0), {
      model: smallWindow,
    });
    const tab = await openTab(ann.api.chats, chatId);
    await settled(tab);
    const summarized = (): number =>
      provider.requests.findIndex(({ body }) =>
        sentText([{ body }]).includes(summarizer)
      );
    let turns = 1;
    while (summarized() === -1 && turns < 10) {
      // oxlint-disable-next-line no-await-in-loop -- one turn after another
      await ask(ann.api.chats, chatId, longQuestion(turns), {
        model: smallWindow,
      });
      // oxlint-disable-next-line no-await-in-loop -- one turn after another
      await answered(tab, longQuestion(turns));
      turns += 1;
    }
    // One more turn after the summary was made.
    await ask(ann.api.chats, chatId, "And now?", { model: smallWindow });
    await answered(tab, "And now?");
    const after = provider.requests
      .slice(summarized() + 1)
      .filter(({ body }) => !sentText([{ body }]).includes(summarizer));

    expect({
      summarized: summarized() >= 0,
      carried: sentText(after.slice(-1)).includes(summary),
      questions: tab
        .shown()
        .flatMap(({ role, text }) =>
          role === "user" ? [text.slice(0, text.indexOf(":") + 1) || text] : []
        ),
      answers: tab.shown().filter(({ role }) => role === "assistant").length,
    }).toStrictEqual({
      summarized: true,
      carried: true,
      questions: [
        ...Array.from({ length: turns }, (_, turn) => `Turn ${turn}:`),
        "And now?",
      ],
      answers: turns + 1,
    });
  });

  it("moves an older chat to the top of the list a second tab shows once it is asked in", async () => {
    const ann = await member(idp);
    await fakeProvider(says("Older."), says("Newer."), says("Again."));
    const older = await startChat(ann.api.chats, "First chat?");
    await settled(await openTab(ann.api.chats, older));
    const newer = await startChat(ann.api.chats, "Second chat?");
    await settled(await openTab(ann.api.chats, newer));
    const { chats } = await connectionOf(ann);
    const order = async (): Promise<string[]> => {
      const listed = await chats.list();
      return listed.map(({ id }) => id);
    };
    const before = await order();

    await ask(ann.api.chats, older, "Back to this?");
    await answered(await openTab(ann.api.chats, older), "Back to this?");

    await vi.waitFor(
      async () => {
        await expect(order()).resolves.toStrictEqual([older, newer]);
      },
      { timeout: 20_000, interval: 50 }
    );
    expect(before).toStrictEqual([newer, older]);
  });
});
