import type { Message } from "@earendil-works/pi-ai";
import { agentErrors } from "@grasp-os/shared/agent";
import { waitingOf } from "@grasp-os/shared/chat";
import type { ChatUpdate, ChatWaits } from "@grasp-os/shared/chat";
import type { ChatHeldStep } from "@grasp-os/shared/chat-held";
import type { PendingAction } from "@grasp-os/shared/held-actions";
import { chatIdSchema } from "@grasp-os/shared/ids";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { z } from "zod";

import { withheldResult } from "../src/chat/assistant/agent.ts";
import { chatSession, workspace } from "../src/platform/durable-objects.ts";
import {
  activeTurnIn,
  chatOf,
  codeResults,
  conversationIn,
  codeStep,
  decidedHeld,
  decidedNotes,
  decidedTurnEnded,
  model,
  pausedReply,
  readResult,
  refusingCallsOf,
  restartObject,
  says,
  serverHolds,
  setObjectEnv,
  steeredObjects,
  transcript,
  turnEnded,
  waitingOne,
  waitingStep,
} from "./agent-chat.ts";
import { requestGranted, revokedUntold } from "./apps.ts";
import { allEvents } from "./audit-events.ts";
import {
  actionsIn,
  followedChat,
  heldStepOf,
  stepIn,
  waitsOf,
} from "./chat-follow.ts";
import { chatIn } from "./contexts.ts";
import { heldFor, inboxHeld } from "./held-in-connect.ts";
import { mockIdp } from "./idp.ts";
import { appConnection, mailWithSearch } from "./mail-connection.ts";
import type { MailAnswer } from "./mail-server.ts";
import { turnRecordsOf } from "./model-usage.ts";
import { outcome as settledOutcome, signedInApi } from "./sign-in.ts";
import { connectDb } from "./test-env.ts";

// A code step that held a call for its person ends with it, and its run
// waits on their decision (src/chat/held/steps.ts): connect decides it,
// whoever presses (the chat's card, the Inbox), and the run that waited
// is told what became of it, and goes on.
// These tests start from the ways it can fail: the model is asked again
// while the call is undecided; a call runs twice, or runs though declined;
// a decision is lost on a second press, a second tab or a restart; a stop
// or a message leaves a call waiting behind it.

const idp = mockIdp();

/** Signing people in and granting permissions can be slow on CI. */
const setUpTime = { timeout: 60_000 };

/** The mails the step's code sends, one call each. */
const mails = ["One", "Two", "Three"].map((subject) => ({
  to: "ben@acme.test",
  subject,
}));

/**
 * The model sends `sent` in one code step, all at once (a call made after
 * one waits is refused), each call's pending ID returned.
 */
const sendStep = (sent: readonly { to: string; subject: string }[] = mails) =>
  codeStep(
    `return await Promise.all(${JSON.stringify(sent)}.map(async (mail) => (await tools.connectionsCall({ connection: "MAIL", action: "mail.send", input: mail })).pending?.id ?? null));`
  );

/**
 * The model sends two mails in one code step, one after the other: the
 * second is refused once the first waits for the person.
 */
const sequentialSendStep = () =>
  codeStep(
    `const ids = []; for (const mail of ${JSON.stringify(mails.slice(0, 2))}) { ids.push((await tools.connectionsCall({ connection: "MAIL", action: "mail.send", input: mail })).pending?.id ?? null); } return ids;`
  );

/** A web address the model wrote, which the person never typed. */
const visited = "https://invoices.example/INV-7";

/**
 * The model searches the mail app for `visited`: a read connect holds as a
 * visit, as its input names a web address the person didn't type.
 */
const visitStep = codeStep(
  `return (await tools.connectionsCall({ connection: "MAIL", action: "mail.search", input: { query: ${JSON.stringify(visited)} } })).pending?.id ?? null;`
);

/**
 * The chat's person, with a shared mail connection granted to its agent,
 * whose server answers its sends as `plan` says.
 */
const setUpWith = async (
  plan: MailAnswer[],
  ...replies: Parameters<typeof chatOf>[1][]
) => {
  const person = await signedInApi(idp, "user");
  const admin = await signedInApi(idp, "admin");
  const mail = await appConnection(plan, mailWithSearch, {
    audience: "everyone",
  });
  const chat = await chatOf(person.userId, ...replies);
  const grant = await requestGranted(idp, admin, {
    subject: chat.agent,
    object: { type: "connection", connectionId: mail.id },
    actions: ["mail.send", "mail.search"],
    binding: "MAIL",
  });
  return { person, admin, mail, chat, grant };
};

const setUp = async (...replies: Parameters<typeof chatOf>[1][]) =>
  await setUpWith([], ...replies);

/** The chat's own object, which runs its turn. */
const sessionOf = (chat: Awaited<ReturnType<typeof setUp>>["chat"]) =>
  chatSession(env, {
    workspaceId: chat.id,
    chatId: chatIdSchema.parse(chat.chat.id),
  });

/** How many notes of a decided call (`<decided>`) the chat's log keeps. */
const decidedNotesKept = async (
  chat: Awaited<ReturnType<typeof setUp>>["chat"]
): Promise<number> =>
  await runInDurableObject(
    sessionOf(chat),
    (_instance, state) =>
      state.storage.sql
        .exec<{ notes: number }>(
          "SELECT count(*) AS notes FROM pi_entries WHERE json_extract(record, '$.kind') = 'grasp.note' AND record LIKE '%<decided%'"
        )
        .one().notes
  );

/** Two presses at once, as they come back: one decided, one a duplicate. */
const oneDecided: unknown = expect.arrayContaining(["decided", "duplicate"]);

/** What a call that ran answered, whatever it was. */
const answered: unknown = expect.anything();

/** How many calls reached the mail server's send (`mail.did`). */
const sentCalls = async (mail: {
  did: () => Promise<{ calls: number }>;
}): Promise<number> => {
  const { calls } = await mail.did();
  return calls;
};

const approve = ({ id, inputHash }: PendingAction) => ({
  id,
  decision: "approve" as const,
  inputHash,
});

const decline = ({ id }: PendingAction) => ({
  id,
  decision: "decline" as const,
});

/**
 * What the turn `asked` in `chat` ends in: its ask answered as its step
 * waited on its person, before they decided, and the turn goes on in the
 * chat's object once they did, with nobody's call waiting on it
 * (`turnEnded`).
 */
const endOf = async (
  chat: Awaited<ReturnType<typeof setUp>>["chat"],
  asked: { outcome: string }
): Promise<string> => {
  expect(asked.outcome).toBe("waiting");
  return await decidedTurnEnded(chat);
};

/**
 * The calls of `step` that wait for its person, as connect's record says
 * (`ChatHeldStep`): none for none. A decided one stays in the step, as
 * decided, until the person's next question.
 */
const waitingCalls = (
  step: ChatHeldStep | null | undefined
): string[] | null => {
  const ids =
    step?.calls.flatMap(({ id, state }) => (state === "waiting" ? [id] : [])) ??
    [];
  return ids.length === 0 ? null : ids;
};

/**
 * The calls of the step that wait for the person, as each read of the
 * chat's pages was sent them (`ChatWaits.step`, `waitingCalls`), as a page
 * following the chat hears it.
 */
const stepsTold = async (
  person: Awaited<ReturnType<typeof setUp>>["person"],
  chatId: string
): Promise<() => (string[] | null)[]> => {
  const told: (string[] | null)[] = [];
  await person.api.chats.watch(chatId, null, ({ waits }: ChatUpdate) => {
    const read = waits && waitingOf(waits, "step");
    if (read !== undefined && "found" in read) {
      told.push(waitingCalls(read.found[0]));
    }
  });
  return () => told;
};

/** The calls of the step in `waits` that wait for the person (`waitingCalls`). */
const callsIn = (waits: ChatWaits) => waitingCalls(stepIn(waits));

/** Waits until the last step `told` says stands as `now`. */
const toldNow = async (
  told: () => (string[] | null)[],
  now: string[] | null
): Promise<void> => {
  await vi.waitFor(
    () => {
      expect(told().at(-1)).toStrictEqual(now);
    },
    { timeout: 20_000, interval: 50 }
  );
};

/**
 * A chat whose step waits on one send, which its person confirmed in the
 * Inbox: connect takes it and sends it, the mail server holding it until
 * the test lets it go. What a message, a stop or a press meets meanwhile.
 */
const sendingConfirmed = async () => {
  const set = await setUpWith(
    ["slow"],
    sendStep(mails.slice(0, 1)),
    says("It went out.")
  );
  const { person, mail, chat } = set;
  const asked = await chat.ask("Send Ben the mail.");
  const held = await waitingOne(person, chat.chat.id);
  const confirming = settledOutcome(
    person.api.pendingActions.confirm(held.id, held.inputHash)
  );
  await serverHolds(mail);
  return { ...set, asked, held, confirming };
};

/**
 * The audit log's events of the call held as `held` on `connectionId`, and
 * of every decision on it, a refused one of no row included.
 */
const decisionsOn = async (connectionId: string, held: PendingAction) => {
  const events = await allEvents();
  return events
    .filter(
      ({ action, target, detail }) =>
        (action === "connection.call" && target?.id === connectionId) ||
        (action.startsWith("connection.action.") &&
          detail.pendingActionId === held.id)
    )
    .map(({ action, actor, detail }) => {
      const outcome = detail.outcome ?? detail.reason;
      return {
        action,
        actor: actor.type,
        ...(outcome === undefined ? {} : { outcome }),
      };
    });
};

/**
 * A step that held one mail stopped by its person, who presses `press` on
 * it in the Inbox as the chat's object declines it in connect, in the
 * background: once core read that it waits, `before` its decline reaches
 * connect, or `after`. What the press came to, what was sent, what still
 * waits, and the audit log's events of the call.
 */
const stoppedAsPressed = async (
  when: "before" | "after",
  press: (
    person: Awaited<ReturnType<typeof setUp>>["person"],
    action: PendingAction
  ) => Promise<unknown>
) => {
  const { person, mail, chat } = await setUp(sendStep(mails.slice(0, 1)));
  const asked = chat.ask("Send Ben the mail.");
  const {
    held: [held],
  } = await waitingStep(person, chat.chat.id, 1);
  if (held === undefined) {
    throw new Error("Expected a held call");
  }
  await asked;
  // The object's decline is held at the gate until the test pressed: the
  // press goes from the test, which holds the person's session. Told by
  // flags, never a promise: the chat's object runs in its own context.
  const gate = { racing: true, reached: false, released: false };
  const untilReleased = async (): Promise<void> => {
    gate.reached = true;
    while (!gate.released) {
      // oxlint-disable-next-line no-await-in-loop -- until the test lets it go
      await scheduler.wait(10);
    }
  };
  const restore = await setObjectEnv(sessionOf(chat), {
    CONNECT: new Proxy(env.CONNECT, {
      get: (target, name): unknown => {
        const value: unknown = Reflect.get(target, name);
        if (typeof value !== "function") {
          return value;
        }
        if (name !== "declineUnwaited") {
          return (...args: unknown[]): unknown =>
            Reflect.apply(value, target, args);
        }
        return async (...args: unknown[]): Promise<unknown> => {
          // Only core's first decline races the press.
          const first = gate.racing;
          gate.racing = false;
          if (first && when === "before") {
            await untilReleased();
          }
          const declined: unknown = await Reflect.apply(value, target, args);
          if (first && when === "after") {
            await untilReleased();
          }
          return declined;
        };
      },
    }),
  });
  onTestFinished(async () => {
    gate.released = true;
    await restore();
  });
  const stopped = person.api.chats.cancel(chat.chat.id);
  await vi.waitFor(
    () => {
      expect(gate.reached).toBeTruthy();
    },
    { timeout: 20_000, interval: 20 }
  );
  const pressed = await settledOutcome(press(person, held));
  gate.released = true;
  await stopped;
  await turnEnded(chat);
  return {
    pressed,
    sent: await mail.did(),
    waiting: await inboxHeld(person),
    events: await decisionsOn(mail.id, held),
  };
};

/** A message's words, as the person reads them. */
const wordsOf = (message: Message): string =>
  typeof message.content === "string"
    ? message.content
    : message.content
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("");

/**
 * What chat `chat` shows from `question` on: each question and answer, by
 * role and words.
 */
const shownFrom = async (
  chat: Awaited<ReturnType<typeof setUp>>["chat"],
  question: string
): Promise<{ role: string; text: string }[]> => {
  const messages = await transcript(chat.stub, chat.chat.id);
  const at = messages.findIndex(
    (message) => message.role === "user" && wordsOf(message) === question
  );
  return at === -1
    ? []
    : messages
        .slice(at)
        .flatMap((message) =>
          message.role === "user" || message.role === "assistant"
            ? [{ role: message.role, text: wordsOf(message) }]
            : []
        );
};

/**
 * What chat `chat` shows from `question` on that has words (`shownFrom`):
 * a code step's call, which has none, left out.
 */
const saidFrom = async (
  chat: Awaited<ReturnType<typeof setUp>>["chat"],
  question: string
): Promise<{ role: string; text: string }[]> => {
  const shown = await shownFrom(chat, question);
  return shown.filter(({ text }) => text !== "");
};

describe("a step that held calls", setUpTime, () => {
  it("refuses a script's change after one that waits, and tells the model once, in the run that waited, how the one that waited went", async () => {
    const { person, mail, chat } = await setUp(
      sequentialSendStep(),
      says("One sent; I'll send the other next.")
    );
    const asked = await chat.ask("Send Ben the two mails.");

    const {
      held: [one],
    } = await waitingStep(person, chat.chat.id, 1);
    const [result] = await codeResults(chat.stub, chat.chat.id);
    const before = chat.provider.requests.length;
    const decided = await person.api.chats.decide(chat.chat.id, [
      approve(one ?? (await Promise.reject(new Error("no held call")))),
    ]);
    const answer = await endOf(chat, asked);

    expect({
      // The second change was refused as the script made it, with why.
      refused: readResult(result?.text).error?.includes(
        agentErrors.create("agent.run_waits").message
      ),
      decided: decided.decided.map(({ outcome }) => outcome),
      after: chat.provider.requests.length - before,
      answer,
      held: decidedHeld(chat.provider),
      sent: await mail.did(),
      waiting: await inboxHeld(person),
    }).toStrictEqual({
      refused: true,
      decided: ["decided"],
      after: 1,
      answer: "One sent; I'll send the other next.",
      held: [{ id: one?.id, action: "mail.send", output: answered }],
      sent: { calls: 1, sent: [mails[0]] },
      waiting: [],
    });
  });

  it.each([
    ["approved", "approve", "Both sent."],
    ["declined", "decline", "The first wasn't sent; the second was."],
  ] as const)(
    "completes a request for two changes one approval at a time, the first %s: the second waits in the same run once the first was decided, alone, and is made once approved",
    async (_, first, said) => {
      const { person, mail, chat } = await setUp(
        sequentialSendStep(),
        // The run that read the first decision asks for the second.
        codeStep(
          `return (await tools.connectionsCall({ connection: "MAIL", action: "mail.send", input: ${JSON.stringify(mails[1])} })).pending?.id ?? null;`
        ),
        says(said)
      );
      const asked = await chat.ask("Send Ben the two mails.");
      expect(asked.outcome).toBe("waiting");

      // The first change waits alone: the second wasn't held beside it.
      const one = await waitingOne(person, chat.chat.id);
      const heldFirst = await inboxHeld(person);
      const waitingFirst = heldFirst.map(({ id }) => id);
      await person.api.chats.decide(chat.chat.id, [
        first === "approve" ? approve(one) : decline(one),
      ]);
      // The same run holds the second, alone.
      const second = await vi.waitFor(
        async () => {
          const {
            held: [two],
          } = await waitingStep(person, chat.chat.id, 1);
          if (two === undefined || two.id === one.id) {
            throw new Error("The second change doesn't wait yet");
          }
          return two;
        },
        { timeout: 20_000, interval: 50 }
      );
      const heldSecond = await inboxHeld(person);
      const waitingSecond = heldSecond.map(({ id }) => id);
      await person.api.chats.decide(chat.chat.id, [approve(second)]);
      const answer = await decidedTurnEnded(chat, 1);
      const turns = await turnRecordsOf(chat.chat.id, 1);

      expect({
        waitingFirst,
        waitingSecond,
        answer,
        // Each decision told once, as it went, in the one run.
        held: decidedNotes(chat.provider).map((note) => {
          const [call] = z
            .array(z.object({ id: z.string() }).loose())
            .parse(readResult(note).held);
          return call?.id;
        }),
        sent: await mail.did(),
        waiting: await inboxHeld(person),
        // One turn: the one asked, its run waiting on each in turn.
        turns: turns.length,
      }).toStrictEqual({
        waitingFirst: [one.id],
        waitingSecond: [second.id],
        answer: said,
        held: [one.id, second.id],
        sent: {
          calls: first === "approve" ? 2 : 1,
          sent: first === "approve" ? mails.slice(0, 2) : [mails[1]],
        },
        waiting: [],
        turns: 1,
      });
    }
  );

  it("still tells the model once how a write went when a stop for an earlier turn comes late, as the run waits and after it was decided", async () => {
    const { person, chat } = await setUp(
      says("Hello."),
      sendStep(mails.slice(0, 1)),
      says("Sent.")
    );
    await chat.ask("Hi.");
    const [earlier] = await turnRecordsOf(chat.chat.id, 1);
    const asked = await chat.ask("Send Ben the mail.");
    const {
      held: [one],
    } = await waitingStep(person, chat.chat.id, 1);
    // The earlier turn's stop, sent again after the way back broke: as the
    // run waits, and once its write was decided.
    await sessionOf(chat).abort(earlier?.id);
    const waiting = await inboxHeld(person);
    await person.api.chats.decide(chat.chat.id, [
      approve(one ?? (await Promise.reject(new Error("no held call")))),
    ]);
    await sessionOf(chat).abort(earlier?.id);
    const answer = await endOf(chat, asked);

    expect({
      waiting: waiting.map(({ id }) => id),
      answer,
      told: chat.provider.requests.filter(({ body }) =>
        JSON.stringify(body).includes("<decided")
      ).length,
    }).toStrictEqual({ waiting: [one?.id], answer: "Sent.", told: 1 });
  });

  it("sends the chat's pages its waiting step each time it changes: it waits, and is decided as connect's record says once decided", async () => {
    const { person, chat } = await setUp(
      sendStep(mails.slice(0, 1)),
      says("Sent.")
    );
    const told = await stepsTold(person, chat.chat.id);
    const asked = await chat.ask("Send Ben the mail.");
    const one = await waitingOne(person, chat.chat.id);
    await toldNow(told, [one.id]);
    await person.api.chats.decide(chat.chat.id, [approve(one)]);
    await endOf(chat, asked);
    await toldNow(told, null);

    await expect(
      heldStepOf(person.api.chats, chat.chat.id)
    ).resolves.toStrictEqual(
      expect.objectContaining({
        calls: [expect.objectContaining({ id: one.id, state: "done" })],
      })
    );
  });

  it("refuses an Approve once a permission it rests on was revoked, with why, and still waits on it, on its card and in the Inbox, until declined there", async () => {
    const { person, mail, chat, grant } = await setUp(
      sendStep(mails.slice(0, 1)),
      says("Not sent.")
    );
    const told = await stepsTold(person, chat.chat.id);
    const asked = await chat.ask("Send Ben the mail.");
    const one = await waitingOne(person, chat.chat.id);
    await toldNow(told, [one.id]);
    await revokedUntold(grant);
    // Connect's own check refuses it, with why: nothing is kept of it.
    const pressed = await person.api.chats.decide(chat.chat.id, [approve(one)]);
    const stillStep = await heldStepOf(person.api.chats, chat.chat.id);
    const stillListed = await inboxHeld(person);
    const after = {
      step: stillStep?.calls,
      inbox: stillListed.map(({ id }) => id),
    };
    // Declined on a Teams card or in the Inbox: connect decides it, and
    // tells the chat (connections/held-actions/pending-actions.ts `tellChat`).
    await person.api.pendingActions.decline(one.id);
    await endOf(chat, asked);
    await toldNow(told, null);

    expect({
      pressed: pressed.decided,
      after,
      held: decidedHeld(chat.provider),
      sent: await mail.did(),
    }).toStrictEqual({
      pressed: [
        { id: one.id, outcome: "refused", reason: "permission.denied" },
      ],
      after: {
        step: [expect.objectContaining({ id: one.id, state: "waiting" })],
        inbox: [one.id],
      },
      held: [
        { id: one.id, action: "mail.send", notRun: "the person declined it" },
      ],
      sent: { calls: 0, sent: [] },
    });
  });

  it("keeps one decision, from a second press or a second tab, and shows it to each", async () => {
    const { person, mail, chat } = await setUp(
      sendStep(mails.slice(0, 1)),
      says("Sent.")
    );
    const asked = await chat.ask("Send Ben the mail.");

    const one = await waitingOne(person, chat.chat.id);
    // Two presses at once, then one from another tab: one decision.
    const presses = await Promise.all([
      person.api.chats.decide(chat.chat.id, [approve(one)]),
      person.api.chats.decide(chat.chat.id, [approve(one)]),
    ]);
    const otherTab = await person.api.chats.decide(chat.chat.id, [
      decline(one),
    ]);
    await endOf(chat, asked);

    expect({
      presses: presses.flatMap((each) =>
        each.decided.map(({ outcome }) => outcome)
      ),
      otherTab: otherTab.decided.map(({ outcome }) => outcome),
      sent: await mail.did(),
    }).toStrictEqual({
      presses: oneDecided,
      otherTab: ["duplicate"],
      sent: { calls: 1, sent: mails.slice(0, 1) },
    });
  });

  it("answers a second tab's Approve as decided already when it found the change waiting but went on only once the first tab's was sent and its agent read it: sent once, and an Approve the Inbox sends again is answered the same", async () => {
    const { person, mail, chat } = await setUp(
      sendStep(mails.slice(0, 1)),
      says("Sent.")
    );
    const asked = await chat.ask("Send Ben the mail.");
    const one = await waitingOne(person, chat.chat.id);
    // The second tab's press reads the change as waiting in connect, and
    // goes on only once the test lets it. Told by flags, never a promise:
    // the press runs in a context of its own.
    const gate = { reached: false, released: false };
    const { CONNECT: connect } = env;
    Reflect.set(
      env,
      "CONNECT",
      new Proxy(connect, {
        get: (target, name): unknown => {
          const value: unknown = Reflect.get(target, name);
          if (typeof value !== "function") {
            return value;
          }
          if (name !== "pendingAction") {
            return (...args: unknown[]): unknown =>
              Reflect.apply(value, target, args);
          }
          return async (...args: unknown[]): Promise<unknown> => {
            const found: unknown = await Reflect.apply(value, target, args);
            // Only the first read, the second tab's, waits.
            if (!gate.reached) {
              gate.reached = true;
              while (!gate.released) {
                // oxlint-disable-next-line no-await-in-loop -- until the test lets it go
                await scheduler.wait(10);
              }
            }
            return found;
          };
        },
      })
    );
    onTestFinished(() => {
      gate.released = true;
      Reflect.set(env, "CONNECT", connect);
    });
    const secondTab = person.api.chats.decide(chat.chat.id, [approve(one)]);
    await vi.waitFor(
      () => {
        expect(gate.reached).toBeTruthy();
      },
      { timeout: 20_000, interval: 20 }
    );
    const firstTab = await person.api.chats.decide(chat.chat.id, [
      approve(one),
    ]);
    // The run that waited goes on: its agent reads that it was sent.
    const answer = await endOf(chat, asked);
    gate.released = true;
    const second = await secondTab;
    // The Inbox's Approve sent again, its first answer lost on its way.
    const again = await settledOutcome(
      person.api.pendingActions.confirm(one.id, one.inputHash)
    );
    const shown = await heldStepOf(person.api.chats, chat.chat.id);

    expect({
      firstTab: firstTab.decided,
      second: second.decided,
      again,
      answer,
      held: decidedHeld(chat.provider),
      notes: await decidedNotesKept(chat),
      shown: shown?.calls.map(({ id, state }) => ({ id, state })),
      sent: await mail.did(),
    }).toStrictEqual({
      firstTab: [{ id: one.id, outcome: "decided" }],
      second: [{ id: one.id, outcome: "duplicate" }],
      again: "connect.pending_not_found",
      answer: "Sent.",
      held: [{ id: one.id, action: "mail.send", output: answered }],
      notes: 1,
      shown: [{ id: one.id, state: "done" }],
      sent: { calls: 1, sent: mails.slice(0, 1) },
    });
  });

  it("shows an Approve whose send went out with no answer as of unknown outcome once its agent read it, on its card read afresh and in the Inbox, and answers a second Approve as decided already", async () => {
    const { person, mail, chat } = await setUpWith(
      ["lost"],
      sendStep(mails.slice(0, 1)),
      says("I can't tell whether it went out.")
    );
    const asked = await chat.ask("Send Ben the mail.");
    const one = await waitingOne(person, chat.chat.id);
    const pressed = await person.api.chats.decide(chat.chat.id, [approve(one)]);
    await endOf(chat, asked);
    // Pressed again, as from a second tab, once its agent read it.
    const again = await person.api.chats.decide(chat.chat.id, [approve(one)]);
    // As a page reloaded, or opened in another tab, reads it.
    const reloaded = await heldStepOf(person.api.chats, chat.chat.id);
    const { items } = await person.api.waiting.list();

    expect({
      pressed: pressed.decided,
      again: again.decided,
      reloaded: reloaded?.calls.map(({ id, state }) => ({ id, state })),
      inbox: items.flatMap((item): string[] => {
        if (item.kind === "heldWrite") {
          return [`waiting ${item.action.id}`];
        }
        return item.kind === "unknownOutcome" &&
          item.outcome.key.connectionId === mail.id
          ? [`unknown ${item.outcome.key.action}`]
          : [];
      }),
      calls: await sentCalls(mail),
    }).toStrictEqual({
      pressed: [{ id: one.id, outcome: "unknown" }],
      again: [{ id: one.id, outcome: "duplicate" }],
      reloaded: [{ id: one.id, state: "unknown" }],
      inbox: ["unknown mail.send"],
      calls: 1,
    });
  });

  it("answers a decision with the change from which its pages are sent it, which a restart never takes back, and goes on after it", async () => {
    const cut = pausedReply(says("Never finished."), 0);
    const { person, chat } = await setUp(
      sendStep(mails.slice(0, 1)),
      cut.reply,
      says("Sent.")
    );
    const asked = await chat.ask("Send Ben the mail.");
    const one = await waitingOne(person, chat.chat.id);
    const sent: ChatWaits[] = [];
    await person.api.chats.watch(chat.chat.id, null, ({ waits }) => {
      if (waits !== undefined) {
        sent.push(waits);
      }
    });
    const { at } = await person.api.chats.decide(chat.chat.id, [approve(one)]);
    if (at === null) {
      throw new Error("Expected the change the decision is shown from");
    }
    const shown = await vi.waitFor(
      () => {
        const first = sent.find((waits) => waits.at >= at);
        expect(first).toBeDefined();
        return first && callsIn(first);
      },
      { timeout: 20_000, interval: 50 }
    );
    // The chat's object restarts, as an eviction or a deploy does, as the
    // run that waited goes on: its answer is cut off, and asked for again.
    await cut.reached;
    await restartObject(sessionOf(chat));
    cut.release();
    const after = await waitsOf(person.api.chats, chat.chat.id);
    const answer = await endOf(chat, asked);

    // From that change on, a page never reads the call waiting again, and
    // the run that waited reads the decision once.
    expect({
      shown: shown ?? null,
      after: { later: after.at >= at, waiting: callsIn(after) },
      answer,
      told: decidedNotes(chat.provider).length,
    }).toStrictEqual({
      shown: null,
      after: { later: true, waiting: null },
      answer: "Sent.",
      told: 1,
    });
  });

  it("keeps what the person writes while it waits, which still waits, and once they decided answers the decision first, then what they wrote after it, in the same run", async () => {
    const message = "No, show me the draft first.";
    const { person, mail, chat } = await setUp(
      sendStep(mails.slice(0, 1)),
      says("Not sent."),
      says("Here is the draft instead.")
    );
    const asked = await chat.ask("Send Ben the mail.");

    const one = await waitingOne(person, chat.chat.id);
    // Sent as the page sends it while the run waits: queued into it.
    await person.api.chats.send(chat.chat.id, { text: message, model });
    const listed = await inboxHeld(person);
    const during = {
      waiting: listed.map(({ id }) => id),
      requests: chat.provider.requests.length,
    };
    await person.api.chats.decide(chat.chat.id, [decline(one)]);
    const answer = await endOf(chat, asked);
    const bodies = chat.provider.requests.map(({ body }) =>
      JSON.stringify(body)
    );

    expect({
      during,
      answer,
      shown: await saidFrom(chat, "Send Ben the mail."),
      // The decision answered on its own, the message asked only after
      // that answer.
      asked: bodies
        .slice(1)
        .map((body) => [
          body.includes("<decided"),
          body.includes("Not sent."),
          body.includes(message),
        ]),
      held: decidedHeld(chat.provider),
      sent: await mail.did(),
      waiting: await inboxHeld(person),
    }).toStrictEqual({
      during: { waiting: [one.id], requests: 1 },
      answer: "Here is the draft instead.",
      shown: [
        { role: "user", text: "Send Ben the mail." },
        { role: "assistant", text: "Not sent." },
        { role: "user", text: message },
        { role: "assistant", text: "Here is the draft instead." },
      ],
      asked: [
        [true, false, false],
        [true, true, true],
      ],
      held: [
        { id: one.id, action: "mail.send", notRun: "the person declined it" },
      ],
      sent: { calls: 0, sent: [] },
      waiting: [],
    });
  });

  it("waits in place on a read that would visit a web address the person didn't type, runs it once approved, and goes on with its answer in the same run", async () => {
    const { person, mail, chat } = await setUp(
      visitStep,
      says("The page lists it.")
    );
    const asked = await chat.ask("Look the invoice up.");

    const held = await waitingOne(person, chat.chat.id);
    const before = {
      requests: chat.provider.requests.length,
      searched: await mail.searched(),
    };
    const decided = await person.api.chats.decide(chat.chat.id, [
      approve(held),
    ]);
    const answer = await endOf(chat, asked);
    const results = await codeResults(chat.stub, chat.chat.id);

    expect({
      visits: held.visits,
      before: before.searched,
      decided: decided.decided.map(({ outcome }) => outcome),
      asked: chat.provider.requests.length - before.requests,
      answer,
      results: results.length,
      held: decidedHeld(chat.provider),
      searched: await mail.searched(),
      waiting: await inboxHeld(person),
    }).toStrictEqual({
      visits: [visited],
      before: [],
      decided: ["decided"],
      asked: 1,
      answer: "The page lists it.",
      results: 1,
      held: [
        {
          id: held.id,
          action: "mail.search",
          output: { messages: [`${visited}-1`] },
        },
      ],
      searched: [visited],
      waiting: [],
    });
  });

  it("tells the agent what an approved read answered, and withholds it from the model as the step's result once the permission it was read under is revoked", async () => {
    const { person, admin, chat, grant } = await setUp(
      visitStep,
      says("The page lists it."),
      says("I can't read that any more.")
    );
    const asked = await chat.ask("Look the invoice up.");
    const held = await waitingOne(person, chat.chat.id);
    await person.api.chats.decide(chat.chat.id, [approve(held)]);
    await endOf(chat, asked);
    const heard = decidedHeld(chat.provider);
    await admin.api.permissions.revoke(grant);

    await chat.ask("And now?");
    const sent = JSON.stringify(chat.provider.requests.at(-1)?.body);
    expect({
      heard,
      answer: sent.includes(`${visited}-1`),
      withheld: sent.includes(withheldResult),
      asked: sent.includes("And now?"),
    }).toStrictEqual({
      heard: [
        {
          id: held.id,
          action: "mail.search",
          output: { messages: [`${visited}-1`] },
        },
      ],
      answer: false,
      withheld: true,
      asked: true,
    });
  });

  it("keeps a visit waiting when the person writes meanwhile, visits nothing once they decline it, and answers the decline first, then what they wrote after it", async () => {
    const message = "Don't open that page.";
    const { person, mail, chat } = await setUp(
      visitStep,
      says("Not opened."),
      says("I won't open it.")
    );
    const asked = await chat.ask("Look the invoice up.");

    const {
      held: [held],
    } = await waitingStep(person, chat.chat.id, 1);
    if (held === undefined) {
      throw new Error("Expected a held visit");
    }
    await person.api.chats.send(chat.chat.id, { text: message, model });
    const listed = await inboxHeld(person);
    await person.api.chats.decide(chat.chat.id, [decline(held)]);
    const answer = await endOf(chat, asked);
    const bodies = chat.provider.requests.map(({ body }) =>
      JSON.stringify(body)
    );

    expect({
      visits: held.visits,
      during: listed.map(({ id }) => id),
      answer,
      shown: await saidFrom(chat, "Look the invoice up."),
      // The decline answered on its own, the message asked only after
      // that answer.
      asked: bodies
        .slice(1)
        .map((body) => [
          body.includes("<decided"),
          body.includes("Not opened."),
          body.includes(message),
        ]),
      held: decidedHeld(chat.provider),
      searched: await mail.searched(),
      waiting: await inboxHeld(person),
    }).toStrictEqual({
      visits: [visited],
      during: [held.id],
      answer: "I won't open it.",
      shown: [
        { role: "user", text: "Look the invoice up." },
        { role: "assistant", text: "Not opened." },
        { role: "user", text: message },
        { role: "assistant", text: "I won't open it." },
      ],
      asked: [
        [true, false, false],
        [true, true, true],
      ],
      held: [
        {
          id: held.id,
          action: "mail.search",
          notRun: "the person declined it",
        },
      ],
      searched: [],
      waiting: [],
    });
  });

  it("returns the chat to idle when the guard stops a waiting turn after a restart", async () => {
    const { person, chat } = await setUp(
      says("Hello."),
      sendStep(mails.slice(0, 1))
    );
    const chatId = chat.chat.id;
    const listed = async () => {
      const chats = await person.api.chats.list();
      return chats.find(({ id }) => id === chatId);
    };
    // Leave the first answer's capture due. After restart its delivery holds
    // the sync that showed the turn parked until the guard has stopped it.
    const capture = {
      attempted: false,
      restarted: false,
      held: false,
      released: false,
    };
    const connect = env.CONNECT;
    let declineResult: Promise<boolean> | undefined;
    const restore = await setObjectEnv(chat.stub, {
      WORKSPACES: steeredObjects(env.WORKSPACES, {
        captureTurn:
          (own) =>
          async (...args) => {
            capture.attempted = true;
            if (!capture.restarted) {
              throw new Error("Workspace unavailable");
            }
            capture.held = true;
            while (!capture.released) {
              // oxlint-disable-next-line no-await-in-loop -- until the guard stops the turn
              await scheduler.wait(10);
            }
            return await own(...args);
          },
      }),
      // Deliver connect's decline immediately, before pi finishes aborting.
      CONNECT: new Proxy(connect, {
        get: (target, name): unknown =>
          name === "declineUnwaited" && declineResult !== undefined
            ? async () => await declineResult
            : Reflect.get(target, name),
      }),
    });
    let before: Awaited<ReturnType<typeof transcript>>;
    try {
      await chat.stub.send(chatId, person.userId, { text: "Hello", model });
      await vi.waitUntil(() => capture.attempted, { timeout: 20_000 });
      await chat.ask("Send Ben the mail.");
      await restartObject(sessionOf(chat));
      capture.restarted = true;
      const held = await waitingOne(person, chatId);
      await vi.waitUntil(() => capture.held, { timeout: 20_000 });
      before = await transcript(chat.stub, chatId);
      const guard = async () => {
        declineResult = connect.declineUnwaited({
          userId: person.userId,
          id: held.id,
        });
        await declineResult;
        return { withheld: [], sources: [], stop: "person_inactive" as const };
      };
      const check = { personId: person.userId, runOpen: false, guard };
      const checked = await runInDurableObject(
        sessionOf(chat),
        async (instance) =>
          await conversationIn(instance).work(
            async (harness) => await harness.heldChecked(held.id, check)
          )
      );
      expect(checked).toBe("ended");
      await vi.waitFor(
        async () => {
          await expect(activeTurnIn(sessionOf(chat))).resolves.toBeUndefined();
          await expect(listed()).resolves.toMatchObject({ running: true });
        },
        { timeout: 20_000 }
      );
    } finally {
      capture.released = true;
      await restore();
    }
    await turnEnded(chat);
    await expect(transcript(chat.stub, chatId)).resolves.toStrictEqual(before);
    await expect(listed()).resolves.toMatchObject({
      running: false,
      waiting: false,
    });
  });

  it("declines what still waits once the person stops the turn, and the agent hears nothing of it", async () => {
    const { person, mail, chat } = await setUp(sendStep(mails.slice(0, 1)));
    const asked = chat.ask("Send Ben the mail.");

    const told = await stepsTold(person, chat.chat.id);
    const {
      held: [one],
    } = await waitingStep(person, chat.chat.id, 1);
    const waiting = await asked;
    await toldNow(told, [one?.id ?? ""]);
    const requests = chat.provider.requests.length;
    const stopped = await person.api.chats.cancel(chat.chat.id);
    // Its pages are sent the step again: it no longer waits.
    await toldNow(told, null);

    expect({
      outcome: waiting.outcome,
      stopped,
      asked: chat.provider.requests.length - requests,
      sent: await mail.did(),
      waiting: await inboxHeld(person),
    }).toStrictEqual({
      outcome: "waiting",
      stopped: true,
      asked: 0,
      sent: { calls: 0, sent: [] },
      waiting: [],
    });
  });

  it("refuses its person's Confirm in the Inbox once the stop ended the turn, which declines the change, and keeps their Decline there as the stop's end declines it, recording no refusal", async () => {
    const confirmed = await stoppedAsPressed(
      "before",
      async (person, held) =>
        await person.api.pendingActions.confirm(held.id, held.inputHash)
    );
    const declined = await stoppedAsPressed("before", async (person, held) => {
      await person.api.pendingActions.decline(held.id);
    });

    // Its Confirm checked once the stop ended the turn: declined then,
    // and refused. Its Decline is never checked: the stop's end found the
    // call decided and recorded nothing. The last event of the Decline is
    // the chat reading what became of the call, for the note its agent
    // reads next.
    expect({ confirmed, declined }).toStrictEqual({
      confirmed: {
        pressed: "permission.denied",
        sent: { calls: 0, sent: [] },
        waiting: [],
        events: [
          { action: "connection.call", actor: "agent", outcome: "held" },
          { action: "connection.action.declined", actor: "system" },
        ],
      },
      declined: {
        pressed: "ok",
        sent: { calls: 0, sent: [] },
        waiting: [],
        events: [
          { action: "connection.call", actor: "agent", outcome: "held" },
          { action: "connection.action.declined", actor: "person" },
          { action: "connection.call", actor: "agent", outcome: "refused" },
        ],
      },
    });
  });

  it("refuses, and records, its person's decline in the Inbox once the stop's end declined what waits, as the system's", async () => {
    const late = await stoppedAsPressed("after", async (person, held) => {
      await person.api.pendingActions.decline(held.id);
    });

    expect(late).toStrictEqual({
      pressed: "connect.pending_not_found",
      sent: { calls: 0, sent: [] },
      waiting: [],
      events: [
        { action: "connection.call", actor: "agent", outcome: "held" },
        { action: "connection.action.declined", actor: "system" },
        {
          action: "connection.action.decline_refused",
          actor: "person",
          outcome: "connect.pending_not_found",
        },
      ],
    });
  });

  it("is deleted at once while its step waits on its person, which declines what waits", async () => {
    const { person, mail, chat } = await setUp(sendStep(mails.slice(0, 1)));
    const waiting = await chat.ask("Send Ben the mail.");
    const {
      held: [held],
    } = await waitingStep(person, chat.chat.id, 1);

    const deleted = await settledOutcome(person.api.chats.remove(chat.chat.id));

    expect({
      outcome: waiting.outcome,
      deleted,
      listed: await person.api.chats.list(),
      inConnect: await connectDb()
        .prepare("SELECT id FROM pending_actions WHERE id = ?")
        .bind(held?.id ?? "")
        .first(),
      sent: await mail.did(),
    }).toStrictEqual({
      outcome: "waiting",
      deleted: "ok",
      listed: [],
      inConnect: null,
      sent: { calls: 0, sent: [] },
    });
  });

  it("is deleted while connect sends its approved call: sent once, nothing left in connect", async () => {
    const { person, mail, chat } = await setUpWith(
      ["slow"],
      sendStep(mails.slice(0, 1)),
      says("Sent.")
    );
    const waiting = await chat.ask("Send Ben the mail.");
    const held = await waitingOne(person, chat.chat.id);
    // Answered once connect sent it: the mail server has it meanwhile.
    const deciding = settledOutcome(
      person.api.chats.decide(chat.chat.id, [approve(held)])
    );
    await serverHolds(mail);
    const deleted = await settledOutcome(person.api.chats.remove(chat.chat.id));
    await mail.release();
    await deciding;

    expect({
      outcome: waiting.outcome,
      deleted,
      listed: await person.api.chats.list(),
      waiting: await inboxHeld(person),
      calls: await sentCalls(mail),
    }).toStrictEqual({
      outcome: "waiting",
      deleted: "ok",
      listed: [],
      waiting: [],
      calls: 1,
    });
  });

  it("lets its person be erased at once while its step waits on them", async () => {
    const { person, admin, mail, chat } = await setUp(
      sendStep(mails.slice(0, 1))
    );
    const waiting = await chat.ask("Send Ben the mail.");
    const {
      held: [held],
    } = await waitingStep(person, chat.chat.id, 1);
    await admin.api.members.remove(person.userId);

    const erased = await admin.api.members.erase(
      person.userId,
      String(person.person.name)
    );

    expect({
      outcome: waiting.outcome,
      area: erased.areas.find(({ area }) => area === "workspace"),
      chats: await runInDurableObject(
        workspace(env, chat.id),
        (_instance, state) =>
          state.storage.sql
            .exec<{ count: number }>("SELECT count(*) AS count FROM chats")
            .one().count
      ),
      inConnect: await connectDb()
        .prepare("SELECT id FROM pending_actions WHERE id = ?")
        .bind(held?.id ?? "")
        .first(),
      sent: await mail.did(),
    }).toStrictEqual({
      outcome: "waiting",
      area: { area: "workspace", state: "complete" },
      chats: 0,
      inConnect: null,
      sent: { calls: 0, sent: [] },
    });
  });

  it("goes on with the answer connect has when the Inbox confirms through pendingActions", async () => {
    const { person, mail, chat } = await setUp(
      sendStep(mails.slice(0, 1)),
      says("Sent.")
    );
    const asked = await chat.ask("Send Ben the mail.");

    const {
      held: [held],
    } = await waitingStep(person, chat.chat.id, 1);
    await person.api.pendingActions.confirm(
      held?.id ?? "",
      held?.inputHash ?? ""
    );
    await endOf(chat, asked);

    expect({
      held: decidedHeld(chat.provider),
      sent: await mail.did(),
    }).toStrictEqual({
      held: [{ id: held?.id, action: "mail.send", output: answered }],
      sent: { calls: 1, sent: mails.slice(0, 1) },
    });
  });

  it("takes its person's Stop at once while connect sends what the Inbox confirmed, what they wrote meanwhile never asked, and their next question reads what was sent", async () => {
    const { person, mail, chat, asked, held, confirming } =
      await sendingConfirmed();
    // Only then does the person write, queued into the run that waits, and
    // press Stop: what is being sent can't be declined, and the stop
    // doesn't wait on it.
    await person.api.chats.send(chat.chat.id, {
      text: "Actually, wait.",
      model,
    });
    const stopped = await person.api.chats.cancel(chat.chat.id);
    await mail.release();
    const confirmed = await confirming;
    // The next question: its turn reads how the send went first.
    const before = chat.provider.requests.length;
    const written = await chat.ask("Did it go?");
    const asking = chat.provider.requests
      .slice(before)
      .map(({ body }) => JSON.stringify(body));

    expect({
      outcome: asked.outcome,
      stopped,
      confirmed,
      written: written.answer,
      readFirst: asking[0]?.includes("<decided"),
      held: decidedHeld(chat.provider),
      notes: await decidedNotesKept(chat),
      calls: await sentCalls(mail),
      step: await heldStepOf(person.api.chats, chat.chat.id),
      asked: asking.length,
    }).toStrictEqual({
      outcome: "waiting",
      stopped: true,
      confirmed: "ok",
      written: "It went out.",
      readFirst: true,
      held: [{ id: held.id, action: "mail.send", output: answered }],
      notes: 1,
      calls: 1,
      step: null,
      asked: 1,
    });
  });

  it("answers a Decline in the chat as decided already when the Inbox's confirmation had taken the call, and tells the agent it was sent", async () => {
    const { person, mail, chat, asked, held, confirming } =
      await sendingConfirmed();
    const told = await stepsTold(person, chat.chat.id);
    // The press of Decline in the chat lands once connect took it: decided
    // already, as connect says.
    const pressed = await person.api.chats.decide(chat.chat.id, [
      decline(held),
    ]);
    await mail.release();
    const confirmed = await confirming;
    await endOf(chat, asked);
    await toldNow(told, null);

    expect({
      pressed: pressed.decided.map(({ outcome }) => outcome),
      confirmed,
      held: decidedHeld(chat.provider),
      calls: await sentCalls(mail),
    }).toStrictEqual({
      pressed: ["duplicate"],
      confirmed: "ok",
      held: [{ id: held.id, action: "mail.send", output: answered }],
      calls: 1,
    });
  });

  it("refuses a continue while its run waits on a change, which goes on waiting in connect, nothing told the agent", async () => {
    const { person, mail, chat } = await setUp(
      sendStep(mails.slice(0, 1)),
      says("Not sent.")
    );
    const asked = await chat.ask("Send Ben the mail.");
    const held = await waitingOne(person, chat.chat.id);
    const continued = await settledOutcome(
      person.api.chats.continueTurn(chat.chat.id, { model })
    );
    const listed = await inboxHeld(person);
    const still = {
      inbox: listed.map(({ id }) => id),
      notes: await decidedNotesKept(chat),
    };

    expect({ continued, still, calls: await sentCalls(mail) }).toStrictEqual({
      continued: "agent.busy",
      still: { inbox: [held.id], notes: 0 },
      calls: 0,
    });
    // Its person still decides it, and the run that waits hears that.
    await person.api.chats.decide(chat.chat.id, [decline(held)]);
    await expect(endOf(chat, asked)).resolves.toBe("Not sent.");
  });

  it("goes on once its page reads it after an admin disconnected its connection, which dropped the change: the agent hears it wasn't sent, and the next message is a turn of its own", async () => {
    const { person, admin, mail, chat } = await setUp(
      sendStep(mails.slice(0, 1)),
      says("Not sent."),
      says("Answered.")
    );
    const asked = await chat.ask("Send Ben the mail.");
    const held = await waitingOne(person, chat.chat.id);
    await admin.api.connections.disconnect(mail.id);
    // Its person opens the chat: nothing pressed, no object restarted.
    const step = await heldStepOf(person.api.chats, chat.chat.id);
    const answer = await endOf(chat, asked);
    const next = await chat.ask("And now?");

    expect({
      shown: step?.calls.map(({ id, state }) => ({ id, state })),
      answer,
      held: decidedHeld(chat.provider),
      notes: decidedNotes(chat.provider).length,
      next: [next.outcome, next.answer],
      waiting: await inboxHeld(person),
      sent: await sentCalls(mail),
    }).toStrictEqual({
      shown: [{ id: held.id, state: "failed" }],
      answer: "Not sent.",
      held: [
        {
          id: held.id,
          action: "mail.send",
          error: "connection.disconnected",
          output: null,
        },
      ],
      notes: 1,
      next: ["answered", "Answered."],
      waiting: [],
      sent: 0,
    });
  });

  it("answers what its person writes after an admin disconnected its connection, which dropped the change, with no page reading the chat: the run that waits asks connect as the message comes, answers that it wasn't sent, then the message after it, in the same turn", async () => {
    const message = "Did it go?";
    const { person, admin, mail, chat } = await setUp(
      sendStep(mails.slice(0, 1)),
      says("Not sent."),
      says("Not sent: the connection went.")
    );
    const asked = await chat.ask("Send Ben the mail.");
    const held = await waitingOne(person, chat.chat.id);
    await admin.api.connections.disconnect(mail.id);
    // Sent as its page sends it, an old page that reads nothing again.
    const sent = await settledOutcome(
      person.api.chats.send(chat.chat.id, { text: message, model })
    );
    const answer = await endOf(chat, asked);
    const bodies = chat.provider.requests.map(({ body }) =>
      JSON.stringify(body)
    );
    const turns = await turnRecordsOf(chat.chat.id, 1);

    expect({
      sent,
      answer,
      shown: await saidFrom(chat, "Send Ben the mail."),
      // Why it wasn't sent answered on its own, the message asked only
      // after that answer.
      asked: bodies
        .slice(1)
        .map((body) => [
          body.includes("connection.disconnected"),
          body.includes("Not sent."),
          body.includes(message),
        ]),
      heard: decidedHeld(chat.provider),
      turns: turns.length,
      mails: await sentCalls(mail),
    }).toStrictEqual({
      sent: "ok",
      answer: "Not sent: the connection went.",
      shown: [
        { role: "user", text: "Send Ben the mail." },
        { role: "assistant", text: "Not sent." },
        { role: "user", text: message },
        { role: "assistant", text: "Not sent: the connection went." },
      ],
      asked: [
        [true, false, false],
        [true, true, true],
      ],
      heard: [
        {
          id: held.id,
          action: "mail.send",
          error: "connection.disconnected",
          output: null,
        },
      ],
      turns: 1,
      mails: 0,
    });
  });

  it("goes on once its page reads it after its person declined it in the Inbox, connect's word of it to the chat lost on its way", async () => {
    const { person, mail, chat } = await setUp(
      sendStep(mails.slice(0, 1)),
      says("Not sent.")
    );
    const asked = await chat.ask("Send Ben the mail.");
    const held = await waitingOne(person, chat.chat.id);
    // The word to the chat's Workspace is lost, this once.
    const { WORKSPACES: workspaces } = env;
    Reflect.set(env, "WORKSPACES", refusingCallsOf(workspaces, "heldDecided"));
    try {
      await person.api.pendingActions.decline(held.id);
    } finally {
      Reflect.set(env, "WORKSPACES", workspaces);
    }
    const step = await heldStepOf(person.api.chats, chat.chat.id);
    const answer = await endOf(chat, asked);

    expect({
      shown: step?.calls.map(({ id, state }) => ({ id, state })),
      answer,
      held: decidedHeld(chat.provider),
      notes: decidedNotes(chat.provider).length,
      sent: await sentCalls(mail),
    }).toStrictEqual({
      shown: [{ id: held.id, state: "declined" }],
      answer: "Not sent.",
      held: [
        { id: held.id, action: "mail.send", notRun: "the person declined it" },
      ],
      notes: 1,
      sent: 0,
    });
  });

  it("answers a decision on a call connect holds for nobody as decided already, and changes nothing", async () => {
    const { person, chat } = await setUp(
      sendStep(mails.slice(0, 1)),
      says("Sent.")
    );
    const asked = await chat.ask("Send Ben the mail.");
    const held = await waitingOne(person, chat.chat.id);
    const unknown = await person.api.chats.decide(chat.chat.id, [
      { id: crypto.randomUUID(), decision: "decline" },
    ]);
    const still = await heldStepOf(person.api.chats, chat.chat.id);
    await person.api.chats.decide(chat.chat.id, [decline(held)]);
    await endOf(chat, asked);

    expect({
      unknown: unknown.decided.map(({ outcome }) => outcome),
      still: still?.calls,
    }).toStrictEqual({
      unknown: ["duplicate"],
      still: [expect.objectContaining({ id: held.id, state: "waiting" })],
    });
  });

  it("waits with no call held open, through a restart of both objects, and goes on by itself once its person decides", async () => {
    const { person, mail, chat } = await setUp(
      sendStep(mails.slice(0, 1)),
      says("Sent.")
    );
    // Answered as the step waits: nothing is held open for the person.
    const waiting = await chat.ask("Send Ben the mail.");
    const { step } = await waitingStep(person, chat.chat.id, 1);
    // Both objects restart while it waits, as an eviction or a deploy does.
    const session = chatSession(env, {
      workspaceId: chat.id,
      chatId: chatIdSchema.parse(chat.chat.id),
    });
    for (const stub of [session, chat.stub]) {
      // oxlint-disable-next-line no-await-in-loop -- one restart after the other
      await runInDurableObject(stub, (_instance, state) => {
        state.abort("Restarted by the test");
      }).catch(() => {
        // Aborting fails the call that aborted: that is the restart.
      });
    }
    // A stub of its own: one to an object that restarted stays broken.
    const woken = sessionOf(chat);
    // What its list is told from now on, whether its turn runs, each time.
    const told: unknown[] = [];
    const restore = await setObjectEnv(woken, {
      WORKSPACES: steeredObjects(env.WORKSPACES, {
        chatChanged:
          (own) =>
          async (...args) => {
            const turn = args.at(3);
            if (typeof turn === "object" && turn !== null) {
              told.push(Reflect.get(turn, "running"));
            }
            return await own(...args);
          },
      }),
    });
    let asked: number;
    let opened: boolean | undefined;
    let after: Awaited<ReturnType<typeof waitingStep>>["step"];
    let held: PendingAction | undefined;
    try {
      // The page opened first: the turn ended as the step began to wait,
      // so it shows none under way.
      const page = await followedChat(woken, person.userId);
      opened = await vi.waitFor(
        () => {
          expect(page.frames.length).toBeGreaterThan(0);
          return page.frames[0]?.running;
        },
        { timeout: 20_000, interval: 50 }
      );
      // Read again after the restarts, as a reload does: it still waits.
      ({
        step: after,
        held: [held],
      } = await waitingStep(person, chat.chat.id, 1));
      if (held === undefined) {
        throw new Error("Expected a held call");
      }
      const before = chat.provider.requests.length;
      await person.api.chats.decide(chat.chat.id, [approve(held)]);
      // The run that waited goes on by itself, in the same turn.
      await vi.waitFor(
        () => {
          expect(decidedNotes(chat.provider)).not.toHaveLength(0);
        },
        { timeout: 20_000, interval: 50 }
      );
      // Its list told that turn ended (read here: the steered env holds no stubs
      // a test can reach into).
      await vi.waitFor(
        () => {
          expect(told.length > 0 && told.at(-1) === false).toBeTruthy();
        },
        { timeout: 20_000, interval: 50 }
      );
      asked = chat.provider.requests.length - before;
    } finally {
      await restore();
    }
    // Read once the chat's own env is its own again.
    const answer = await turnEnded(chat);

    expect({
      opened,
      // Running while the turn that went on ran, then no more.
      told: { until: told.slice(0, -1).every(Boolean), last: told.at(-1) },
      outcome: waiting.outcome,
      sameStep: after.step === step.step,
      answer,
      asked,
      held: decidedHeld(chat.provider),
      sent: await mail.did(),
      waiting: await inboxHeld(person),
    }).toStrictEqual({
      opened: false,
      told: { until: true, last: false },
      outcome: "waiting",
      sameStep: true,
      answer: "Sent.",
      asked: 1,
      held: [{ id: held?.id, action: "mail.send", output: answered }],
      sent: { calls: 1, sent: mails.slice(0, 1) },
      waiting: [],
    });
  });

  it("ends a call whose day ended before it was approved, and says so", async () => {
    const { person, mail, chat } = await setUp(
      sendStep(mails.slice(0, 1)),
      says("It ended.")
    );
    const asked = await chat.ask("Send Ben the mail.");
    const held = await waitingOne(person, chat.chat.id);
    // Its day ends in connect before the person presses.
    await connectDb()
      .prepare("UPDATE pending_actions SET ends_at = ? WHERE id = ?")
      .bind(Date.now() - 1, held.id)
      .run();
    await person.api.chats.decide(chat.chat.id, [approve(held)]);
    await endOf(chat, asked);

    expect({
      held: decidedHeld(chat.provider),
      sent: await mail.did(),
      waiting: await inboxHeld(person),
    }).toStrictEqual({
      held: [
        {
          id: held.id,
          action: "mail.send",
          notRun:
            "it waited past the end of the company's day, so it ended: ask for it afresh, with today's values, if it is still wanted",
        },
      ],
      sent: { calls: 0, sent: [] },
      waiting: [],
    });
  });

  it.each([
    // As connect has it: maybe before the chat kept that it waits on it.
    ["the Inbox declined it while the round ran", false],
    // Told before the round ended: still waited on, its run not parked yet.
    ["the chat was told it was declined before the round ended", true],
  ] as const)(
    "waits on a call once %s, a Confirm before then refused with nothing declined, and the object restarted then: the run that held it hears it once, and goes on",
    async (_, heardFirst) => {
      const { person, mail, chat } = await setUp(
        codeStep(
          // The send held for the person, and a search under way beside it.
          `const [{ pending }] = await Promise.all([tools.connectionsCall({ connection: "MAIL", action: "mail.send", input: ${JSON.stringify(mails[0])} }), tools.connectionsCall({ connection: "MAIL", action: "mail.search", input: { query: "hold" } }).catch(() => null)]); return pending?.id ?? null;`
        ),
        says("Not sent.")
      );
      const waitsOn = async () =>
        await runInDurableObject(
          sessionOf(chat),
          (instance) => conversationIn(instance).write.get()?.id ?? null
        );
      const reply = chat
        .ask("Send Ben the mail.")
        .then(() => "settled")
        .catch(() => "settled");
      // The send held, its round still under way at the search: kept as
      // connect has it, or as the chat's own record has it too. No Inbox
      // lists it before its run parks on it.
      const held = async (): Promise<boolean> => {
        if (heardFirst) {
          return (await waitsOn()) !== null;
        }
        const waiting = await heldFor(person, "grasp");
        return waiting.length === 1;
      };
      await vi.waitFor(
        async () => {
          await expect(mail.holding()).resolves.toBeTruthy();
          await expect(held()).resolves.toBeTruthy();
        },
        { timeout: 20_000, interval: 50 }
      );
      const [one] = await heldFor(person, "grasp");
      if (one === undefined) {
        throw new Error("Expected a held call");
      }
      // A Confirm while its run may still park on it: refused, and the
      // call still waits.
      const early = await settledOutcome(
        person.api.pendingActions.confirm(one.id, one.inputHash)
      );
      const still = await heldFor(person, "grasp");
      // A Decline is never refused so.
      await person.api.pendingActions.decline(one.id);
      const heard = heardFirst ? await waitsOn() : null;
      await restartObject(sessionOf(chat));
      await mail.release();
      await reply;
      const answer = await decidedTurnEnded(chat);
      // One turn: the one that held it went on.
      const turns = await turnRecordsOf(chat.chat.id, 1);

      expect({
        early,
        still: still.map(({ id }) => id),
        heard,
        answer,
        told: chat.provider.requests.filter(({ body }) =>
          JSON.stringify(body).includes("<decided")
        ).length,
        turns: turns.length,
        held: decidedHeld(chat.provider),
        notes: await decidedNotesKept(chat),
        calls: await sentCalls(mail),
        waiting: await heldFor(person, "grasp"),
      }).toStrictEqual({
        early: "agent.busy",
        still: [one.id],
        // Waited on until its run read the decision.
        heard: heardFirst ? one.id : null,
        answer: "Not sent.",
        told: 1,
        turns: 1,
        held: [
          { id: one.id, action: "mail.send", notRun: "the person declined it" },
        ],
        notes: 1,
        calls: 0,
        waiting: [],
      });
    }
  );

  it("reads a write connect is sending as still waiting, asked after it meanwhile, and once sent tells the agent what it answered: never that it wasn't run", async () => {
    const { person, mail, chat, asked, held, confirming } =
      await sendingConfirmed();
    // The chat asks connect after it while connect sends it, as after a
    // press on its card.
    await sessionOf(chat).heldAt(person.userId);
    const step = await heldStepOf(person.api.chats, chat.chat.id);
    const during = {
      notes: await decidedNotesKept(chat),
      step: step?.calls.map(({ id }) => id),
    };
    await mail.release();
    const confirmed = await confirming;
    const answer = await endOf(chat, asked);

    expect({
      during,
      confirmed,
      answer,
      held: decidedHeld(chat.provider),
      calls: await sentCalls(mail),
    }).toStrictEqual({
      during: { notes: 0, step: [held.id] },
      confirmed: "ok",
      answer: "It went out.",
      held: [{ id: held.id, action: "mail.send", output: answered }],
      calls: 1,
    });
  });

  it("sends a page that opens while connect sends the approved call how connect says it stands, named as connect's record names it: waiting, then being sent, nothing left to decide", async () => {
    const { person, mail, chat } = await setUpWith(
      ["slow"],
      sendStep(mails.slice(0, 1)),
      says("It went out.")
    );
    const asked = await chat.ask("Send Ben the mail.");
    const held = await waitingOne(person, chat.chat.id);
    // A page opened before the press, and one opened (or reloaded) while
    // connect sends it: each reads what waits afresh.
    const before = await waitsOf(person.api.chats, chat.chat.id);
    const confirming = settledOutcome(
      person.api.pendingActions.confirm(held.id, held.inputHash)
    );
    await serverHolds(mail);
    const during = await waitsOf(person.api.chats, chat.chat.id);
    await mail.release();
    await confirming;
    await endOf(chat, asked);
    // As connect's record names it, which its card says on any page.
    const named = {
      action: "mail.send",
      connectionId: held.connectionId,
      connectionName: held.connectionName,
    };

    expect({
      before: {
        step: stepIn(before)?.calls,
        actions: actionsIn(before).map(({ id }) => id),
      },
      during: {
        step: stepIn(during)?.calls,
        actions: actionsIn(during).map(({ id }) => id),
      },
    }).toStrictEqual({
      before: {
        step: [{ id: held.id, state: "waiting", named }],
        actions: [held.id],
      },
      // Gone from what waits in connect, it is still named as it was.
      during: { step: [{ id: held.id, state: "sending", named }], actions: [] },
    });
  });

  it("answers an Approve whose send went out with no answer as of unknown outcome, never as not done, and tells the agent so", async () => {
    const { person, mail, chat } = await setUpWith(
      ["lost"],
      sendStep(mails.slice(0, 1)),
      says("I can't tell whether it went out.")
    );
    const asked = await chat.ask("Send Ben the mail.");
    const held = await waitingOne(person, chat.chat.id);
    const pressed = await person.api.chats.decide(chat.chat.id, [
      approve(held),
    ]);
    const answer = await endOf(chat, asked);

    expect({
      pressed: pressed.decided,
      answer,
      held: decidedHeld(chat.provider),
      calls: await sentCalls(mail),
      waiting: await inboxHeld(person),
    }).toStrictEqual({
      pressed: [{ id: held.id, outcome: "unknown" }],
      answer: "I can't tell whether it went out.",
      held: [
        {
          id: held.id,
          action: "mail.send",
          error: "connect.outcome_unknown",
          output: null,
        },
      ],
      calls: 1,
      waiting: [],
    });
  });

  it("decides through a chat only a write held in that chat: one named through another chat of the person's, or a chat that isn't, runs nothing and still waits", async () => {
    const { person, mail, chat } = await setUp(
      sendStep(mails.slice(0, 1)),
      says("Not sent.")
    );
    const asked = await chat.ask("Send Ben the mail.");
    const held = await waitingOne(person, chat.chat.id);
    const other = await chatIn(chat.stub, "Elsewhere", person.userId);
    const throughOther = await person.api.chats.decide(other.id, [
      approve(held),
    ]);
    const declinedThroughOther = await person.api.chats.decide(other.id, [
      decline(held),
    ]);
    const throughNone = await settledOutcome(
      person.api.chats.decide(crypto.randomUUID(), [approve(held)])
    );
    const step = await heldStepOf(person.api.chats, chat.chat.id);
    const inbox = await inboxHeld(person);
    const still = {
      step: step?.calls.map(({ id }) => id),
      inbox: inbox.map(({ id }) => id),
      calls: await sentCalls(mail),
    };
    await person.api.chats.decide(chat.chat.id, [decline(held)]);
    await endOf(chat, asked);

    expect({
      throughOther: throughOther.decided,
      declinedThroughOther: declinedThroughOther.decided,
      throughNone,
      still,
      held: decidedHeld(chat.provider),
    }).toStrictEqual({
      throughOther: [
        {
          id: held.id,
          outcome: "refused",
          reason: "agent.held_call_not_found",
        },
      ],
      declinedThroughOther: [
        {
          id: held.id,
          outcome: "refused",
          reason: "agent.held_call_not_found",
        },
      ],
      throughNone: "agent.chat_not_found",
      still: { step: [held.id], inbox: [held.id], calls: 0 },
      held: [
        { id: held.id, action: "mail.send", notRun: "the person declined it" },
      ],
    });
  });

  it("reads that nothing waits from the chat's own record, its run left closed", async () => {
    const { person, chat } = await setUp(says("Hello."));
    await chat.ask("Hi.");
    await restartObject(sessionOf(chat));
    const seen = await runInDurableObject(sessionOf(chat), async (instance) => {
      const conversation = conversationIn(instance);
      const step = await conversation.heldStep(person.userId);
      // What pi shows of the chat, 0 while it isn't open.
      return { step, opened: conversation.shownUpTo() > 0 };
    });

    expect(seen).toStrictEqual({ step: null, opened: false });
  });
});

// A question queued into a turn before its step held a call: the person
// still sees it while the call waits, the model is asked nothing
// meanwhile, and the answer after the decision answers it.
describe(
  "a question queued into a turn before its step held a call",
  setUpTime,
  () => {
    it.each([
      ["approved", "approve", "Sent. Nobody else was copied."],
      ["declined", "decline", "Not sent. Nobody else was copied."],
      ["ended with its day", "expire", "It ended. Nobody else was copied."],
    ] as const)(
      "stays the person's while the call waits, and the answer after the call was %s answers it",
      async (_, decision, said) => {
        const question = "Copy nobody else, right?";
        const { person, mail, chat } = await setUp(
          // A search the mail server holds, then the send.
          codeStep(
            `await tools.connectionsCall({ connection: "MAIL", action: "mail.search", input: { query: "hold" } }); return (await tools.connectionsCall({ connection: "MAIL", action: "mail.send", input: ${JSON.stringify(mails[0])} })).pending?.id ?? null;`
          ),
          says(said)
        );
        const queuedNow = async (): Promise<string[]> =>
          await runInDurableObject(sessionOf(chat), (instance) =>
            conversationIn(instance).shown.queued.map(({ text }) => text)
          );
        const asked = chat
          .ask("Send Ben the mail.")
          .then(() => "settled")
          .catch(() => "settled");
        await serverHolds(mail);
        // Sent while the script searches: queued into its turn.
        await person.api.chats.send(chat.chat.id, { text: question, model });
        await vi.waitFor(
          async () => {
            await expect(queuedNow()).resolves.toStrictEqual([question]);
          },
          { timeout: 20_000, interval: 20 }
        );
        await mail.release();
        const held = await waitingOne(person, chat.chat.id);
        await asked;
        const shownNow = await shownFrom(chat, question);
        const queued = await queuedNow();
        const during = {
          requests: chat.provider.requests.length,
          seen: shownNow.length > 0 || queued.includes(question),
        };
        if (decision === "expire") {
          // Its day ends in connect before the person presses.
          await connectDb()
            .prepare("UPDATE pending_actions SET ends_at = ? WHERE id = ?")
            .bind(Date.now() - 1, held.id)
            .run();
        }
        await person.api.chats.decide(chat.chat.id, [
          decision === "decline" ? decline(held) : approve(held),
        ]);
        const answer = await decidedTurnEnded(chat);
        const last = JSON.stringify(chat.provider.requests.at(-1)?.body ?? "");

        expect({
          during,
          answer,
          after: await shownFrom(chat, question),
          asked: last.includes(question),
          sent: await sentCalls(mail),
          waiting: await inboxHeld(person),
        }).toStrictEqual({
          during: { requests: 1, seen: true },
          answer: said,
          after: [
            { role: "user", text: question },
            { role: "assistant", text: said },
          ],
          asked: true,
          sent: decision === "approve" ? 1 : 0,
          waiting: [],
        });
      }
    );
  }
);
