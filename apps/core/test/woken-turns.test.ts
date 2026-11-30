import { agentErrors } from "@grasp-os/shared/agent";
import type { PendingAction } from "@grasp-os/shared/connect";
import { chatIdSchema } from "@grasp-os/shared/ids";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { chatAgentId } from "../src/agent-scope.ts";
import { chatSession } from "../src/durable-objects.ts";
import {
  chatOf,
  codeStep,
  model,
  says,
  turnEnded,
  waitingStep,
} from "./agent-chat.ts";
import { requestGranted } from "./apps.ts";
import { followedChat } from "./chat-follow.ts";
import type { Frame } from "./chat-follow.ts";
import { mockIdp } from "./idp.ts";
import { mailConnection, mailWithSearch } from "./mail-connection.ts";
import { signedInApi } from "./sign-in.ts";

// RELEASE WINDOW: goes with chat-harness.ts `wokeBeforeRelease`, in the
// contract step one release after this one.
//
// A turn an agent's wake-up started on a release before agents stopped
// waking chats ran with read-only limits, which nothing applies any more.
// Its record still says so in its scope. The ways it can fail: such a turn
// left under way across the release goes on with full powers once its
// object opens again, as its person decides what its step waits on, as
// its alarm resumes it, or as a question is queued into it.

const idp = mockIdp();

/** Signing people in and granting permissions can be slow on CI. */
const setUpTime = { timeout: 60_000 };

/** The mail the step's code sends, held for its person. */
const mail = { to: "ben@acme.test", subject: "Due today" };

/** The model sends `mail` in one code step. */
const sendStep = codeStep(
  `export default async (self, env) => (await env.connections.call("MAIL", "mail.send", ${JSON.stringify(mail)})).pending?.id ?? null;`
);

/** What the chat says of a turn a wake-up started, as it ends it. */
const overdue = agentErrors.create("agent.turn_overdue").message;

/**
 * The chat's person, with a shared mail connection granted to its agent,
 * answered by `replies`.
 */
const setUp = async (...replies: Parameters<typeof chatOf>[1][]) => {
  const person = await signedInApi(idp, "user");
  const admin = await signedInApi(idp, "admin");
  const sent = await mailConnection([], mailWithSearch, {
    audience: "everyone",
  });
  const chat = await chatOf(person.userId, ...replies);
  await requestGranted(idp, admin, {
    subject: chat.agent,
    object: { type: "connection", connectionId: sent.id },
    actions: ["mail.send"],
    binding: "MAIL",
  });
  return { person, sent, chat };
};

type Chat = Awaited<ReturnType<typeof setUp>>["chat"];

/** The chat's own object: a stub of its own, as one to an object that restarted stays broken. */
const sessionOf = (chat: Chat) =>
  chatSession(env, {
    workspaceId: chat.id,
    chatId: chatIdSchema.parse(chat.chat.id),
  });

/**
 * Starts turn `turnId` in `chat` straight on its object, as the release
 * before did: with `woken`, as a wake-up started it, its scope saying so
 * in a field this release no longer types.
 */
const started = async (chat: Chat, turnId: string, woken: boolean) => {
  const scope = {
    workspaceId: chat.id,
    agentId: chatAgentId,
    chatId: chatIdSchema.parse(chat.chat.id),
    personId: chat.personId,
    via: chat.chat.via,
    ownChat: true,
    ...(woken ? { unattended: true } : {}),
  };
  return await sessionOf(chat).run({
    turnId,
    sentAt: Date.now(),
    scope,
    question: { text: "Anything due today?", model, files: [] },
    shared: false,
    personal: true,
    context: { skills: [] },
    capture: { attended: !woken },
  });
};

/** Restarts the chat's object, as a deploy does. */
const restart = async (chat: Chat): Promise<void> => {
  await runInDurableObject(sessionOf(chat), (_instance, state) => {
    state.abort("Restarted by the test");
  }).catch(() => {
    // Aborting fails the call that aborted: that is the restart.
  });
};

/** The page's newest frame once it shows the turn no longer running. */
const endedFrame = async (frames: readonly Frame[]): Promise<Frame> =>
  await vi.waitFor(
    () => {
      const last = frames.at(-1);
      if (last === undefined) {
        throw new Error("No frame yet");
      }
      expect(last.running).toBeFalsy();
      return last;
    },
    { timeout: 20_000, interval: 50 }
  );

const approve = ({ id, inputHash }: PendingAction) => ({
  id,
  decision: "approve" as const,
  inputHash,
});

describe("a turn a wake-up started on the release before", setUpTime, () => {
  it("ends once its person decides what its step waits on after a restart: sends nothing, asks the model nothing, and declines the call", async () => {
    const { person, sent, chat } = await setUp(sendStep, says("Sent."));
    const waiting = await started(chat, crypto.randomUUID(), true);
    const {
      step,
      held: [held],
    } = await waitingStep(person, chat.chat.id, 1);
    if (held === undefined) {
      throw new Error("Expected a held call");
    }
    await restart(chat);
    const page = await followedChat(sessionOf(chat), person.userId);
    const before = chat.provider.requests.length;

    const decided = await person.api.chats.decide(chat.chat.id, step.step, [
      approve(held),
    ]);
    const ended = await endedFrame(page.frames);

    expect({
      outcome: waiting.outcome,
      decided: decided.map(({ outcome }) => outcome),
      stopped: ended.stopped,
      asked: chat.provider.requests.length - before,
      step: await person.api.chats.heldStep(chat.chat.id),
      sent: await sent.did(),
      waiting: await person.api.pendingActions.list(),
    }).toStrictEqual({
      outcome: "waiting",
      // No step waits on it any more.
      decided: ["refused"],
      stopped: overdue,
      asked: 0,
      step: null,
      sent: { calls: 0, sent: [] },
      waiting: [],
    });
  });

  it("ends as its alarm resumes it after a restart cut its model request short, and asks the model nothing again", async () => {
    const person = await signedInApi(idp, "user");
    const chat = await chatOf(person.userId, { hang: true }, says("Late."));
    const asked = started(chat, crypto.randomUUID(), true).catch(
      () => "cut off"
    );
    await vi.waitFor(
      () => {
        expect(chat.provider.requests).toHaveLength(1);
      },
      { timeout: 20_000, interval: 50 }
    );
    await restart(chat);
    await asked;
    const page = await followedChat(sessionOf(chat), person.userId);

    await runDurableObjectAlarm(sessionOf(chat));
    const ended = await endedFrame(page.frames);

    expect({
      stopped: ended.stopped,
      asked: chat.provider.requests.length,
    }).toStrictEqual({ stopped: overdue, asked: 1 });
  });

  it("takes no question queued into it after a restart: it ends first, and its step's call is declined", async () => {
    const { person, sent, chat } = await setUp(sendStep, says("Sent."));
    const turnId = crypto.randomUUID();
    await started(chat, turnId, true);
    await waitingStep(person, chat.chat.id, 1);
    await restart(chat);
    const before = chat.provider.requests.length;

    const queued = await sessionOf(chat).queueQuestion(turnId, {
      id: crypto.randomUUID(),
      text: "And send it to Ann too.",
      files: [],
    });

    expect({
      // Its Workspace asks it in a turn of its own instead.
      queued,
      asked: chat.provider.requests.length - before,
      step: await person.api.chats.heldStep(chat.chat.id),
      sent: await sent.did(),
      waiting: await person.api.pendingActions.list(),
    }).toStrictEqual({
      queued: false,
      asked: 0,
      step: null,
      sent: { calls: 0, sent: [] },
      waiting: [],
    });
  });

  it("is told apart from its person's own turn, which waits through the restart and its alarm and goes on once they decide", async () => {
    const { person, sent, chat } = await setUp(sendStep, says("Sent."));
    const waiting = await started(chat, crypto.randomUUID(), false);
    await waitingStep(person, chat.chat.id, 1);
    await restart(chat);
    const page = await followedChat(sessionOf(chat), person.userId);
    const before = chat.provider.requests.length;

    await runDurableObjectAlarm(sessionOf(chat));
    const {
      step,
      held: [held],
    } = await waitingStep(person, chat.chat.id, 1);
    if (held === undefined) {
      throw new Error("Expected a held call");
    }
    const meanwhile = chat.provider.requests.length - before;
    await person.api.chats.decide(chat.chat.id, step.step, [approve(held)]);
    const ended = await endedFrame(page.frames);

    expect({
      outcome: waiting.outcome,
      meanwhile,
      stopped: ended.stopped,
      answer: await turnEnded(chat),
      asked: chat.provider.requests.length - before,
      sent: await sent.did(),
      waiting: await person.api.pendingActions.list(),
    }).toStrictEqual({
      outcome: "waiting",
      meanwhile: 0,
      stopped: null,
      answer: "Sent.",
      asked: 1,
      sent: { calls: 1, sent: [mail] },
      waiting: [],
    });
  });
});
