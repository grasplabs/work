import { describe, expect, it } from "vite-plus/test";

import { pausedReply, says } from "./agent-chat.ts";
import { allEvents } from "./audit-events.ts";
import {
  answered,
  ask,
  connectionOf,
  listedOf,
  member,
  openTab,
  openTabElsewhere,
  restartChat,
  settled,
  startChat,
  wakeChat,
  writing,
} from "./chat-scenarios.ts";
import { mockIdp } from "./idp.ts";
import { fakeProvider } from "./model-provider.ts";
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
// shows as one that answered.

const idp = mockIdp();
guardNetwork();

const slow = { timeout: 60_000 };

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

    const ended = [
      { role: "user", text: "Hi?" },
      { role: "assistant", text: "Hello there, Ann.", end: "done" },
    ];
    const events = await allEvents();
    expect({
      midway,
      first: first.shown(),
      second: second.shown(),
      state: [first.state(), second.state()],
      listed: await listedOf(ann),
      audited: events
        .filter(({ target }) => target?.id.includes(chatId) === true)
        .map(({ action }) => action),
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
      listed: [{ id: chatId, running: false }],
      audited: ["chat.created", "chat.turn_noted"],
    });
  });

  it("shows a tab that dropped mid-answer and followed again exactly what a tab that stayed shows", async () => {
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

    // Its connection goes mid-answer; the page follows again on the next.
    tab.drop();
    const next = await connectionOf(ann);
    await dropped.reconnect(next.chats);
    answer.release();
    await answered(stayed, "Tell me.");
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
    const cut = pausedReply(says("Still here."), 5);
    const provider = await fakeProvider(cut.reply, says("Still here."));
    const chatId = await startChat(ann.api.chats, "Are you there?");
    const tab = await openTab(ann.api.chats, chatId);
    await writing(tab, "Still");

    await restartChat(ann, chatId);
    cut.release();
    // Nothing calls it: its alarm wakes it, as the runtime would at the
    // turn's heartbeat.
    await wakeChat(ann, chatId);
    await settled(tab);
    const reopened = await openTabElsewhere(ann, chatId);
    await settled(reopened);

    const ended = [
      { role: "user", text: "Are you there?" },
      { role: "assistant", text: "Still here.", end: "done" },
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

  it("stops where it was when its person stops it, and the question asked right after is answered untouched by the stop", async () => {
    const ann = await member(idp);
    const stopped = pausedReply(says("A long answer about it."), 6);
    const next = pausedReply(says("The short one."), 4);
    await fakeProvider(stopped.reply, next.reply);
    const chatId = await startChat(ann.api.chats, "Tell me all.");
    const tab = await openTab(ann.api.chats, chatId);
    await writing(tab, "A long");

    await ann.api.chats.cancel(chatId);
    // Asked at once, as the person types on: the stop may still be
    // settling in core.
    await ask(ann.api.chats, chatId, "Just the gist.");
    await writing(tab, "The ");
    const answering = tab.state();
    next.release();
    stopped.release();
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
});
