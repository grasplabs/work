import type { Message } from "@earendil-works/pi-ai";
import { agentErrors } from "@grasp-os/shared/agent";
import type { ChatHandedBack } from "@grasp-os/shared/chat";
import type { PendingAction } from "@grasp-os/shared/connect";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { withheldResult } from "../src/agent.ts";
import type { TurnRequest } from "../src/chat-harness.ts";
import { memberOf } from "../src/connections.ts";
import { confirmHeld } from "../src/pending-actions.ts";
import { idp, restyled, setUp as setUpBuilds } from "./agent-builds-harness.ts";
import {
  chatObjectOf,
  chatOf,
  codeResults,
  codeStep,
  decidedHeld,
  decidedNotes,
  decidedTurnEnded,
  codeStatuses,
  conversationIn,
  heldStepIn,
  model,
  readResult,
  refusingCallsOf,
  restartObject,
  setObjectEnv,
  says,
  serverHolds,
  toolStep,
  transcript,
  turnChecks,
  turnEnded,
  waitingOne,
  waitingStep,
} from "./agent-chat.ts";
import { runRecords } from "./agent-code-runs.ts";
import { requestGranted } from "./apps.ts";
import { submitsUnder, withHostedHarness } from "./chat-harness-host.ts";
import type { HostGates, HostedHarness } from "./chat-harness-host.ts";
import { inboxHeld } from "./held-in-connect.ts";
import { mockIdpWith } from "./idp.ts";
import { mailConnection, mailWithSearch } from "./mail-connection.ts";
import type { MailAnswer } from "./mail-server.ts";
import type { ProviderReply } from "./model-provider.ts";
import { turnRecordsOf } from "./model-usage.ts";
import { signedInApi } from "./sign-in.ts";

// A change a chat's code holds for its person ends the turn it was held
// in (src/held-steps.ts `heldEndsTurn`), and the chat waits on it until
// connect says what became of it (src/chat-harness.ts `#react`). These
// tests start from the ways it can fail: the turn goes on after it,
// whatever else the round called, a check of its drafts, or a question
// queued into it; the run that held it holds another once a restart takes
// it up again; a stop or a message the chat can't take to connect leaves
// it forgotten while connect still holds it; a word from connect lost, or
// a restart as the chat hears it, leaves the agent untold, or told twice.

mockIdpWith(idp);

/** Signing people in and granting permissions can be slow on CI. */
const setUpTime = { timeout: 60_000 };

/** How many calls reached the mail server's send (`mail.did`). */
const sentCalls = async (mail: {
  did: () => Promise<{ calls: number }>;
}): Promise<number> => {
  const { calls } = await mail.did();
  return calls;
};

/** What a call that ran answered, whatever it was. */
const anAnswer: unknown = expect.anything();

/** A send of a mail to Ben, as a script calls it. */
const send = (subject: string) =>
  `tools.connectionsCall({ connection: "MAIL", action: "mail.send", input: { to: "ben@acme.test", subject: ${JSON.stringify(subject)} } })`;

/** A search the mail server answers only once the test lets it go. */
const heldSearch = `tools.connectionsCall({ connection: "MAIL", action: "mail.search", input: { query: "hold" } })`;

/** The model sends Ben one mail, its pending ID returned. */
const sendStep = codeStep(`return (await ${send("One")}).pending?.id ?? null;`);

/** A mail connection the chat's agent may send and search with. */
const mailFor = async (
  agent: Awaited<ReturnType<typeof chatOf>>["agent"],
  plan: MailAnswer[] = []
) => {
  const admin = await signedInApi(idp, "admin");
  const mail = await mailConnection(plan, mailWithSearch, {
    audience: "everyone",
  });
  await requestGranted(idp, admin, {
    subject: agent,
    object: { type: "connection", connectionId: mail.id },
    actions: ["mail.send", "mail.search"],
    binding: "MAIL",
  });
  return mail;
};

/** A person's chat, answered by `replies`, with a mail connection. */
const setUp = async (plan: MailAnswer[], ...replies: ProviderReply[]) => {
  const person = await signedInApi(idp, "user");
  const chat = await chatOf(person.userId, ...replies);
  const mail = await mailFor(chat.agent, plan);
  return { person, chat, mail };
};

/** Runs `run` on a Harness the test hosts in `chat`'s object, with `gates`. */
const hostedOn = async <T>(
  chat: Awaited<ReturnType<typeof setUp>>["chat"],
  gates: HostGates,
  run: (hosted: HostedHarness) => Promise<T>
): Promise<T> =>
  await withHostedHarness(
    chatObjectOf(chat.stub, chat.chat.id),
    chat.personId,
    gates,
    run
  );

/**
 * Connect, as the chat's Harness reaches it, with `before` awaited before
 * each call of its `method`, which may throw in the call's place.
 */
const connectBefore = (
  method: string,
  before: () => Promise<void>
): Env["CONNECT"] =>
  new Proxy(env.CONNECT, {
    get: (target, name): unknown => {
      const value: unknown = Reflect.get(target, name);
      return name === method && typeof value === "function"
        ? async (...args: unknown[]): Promise<unknown> => {
            await before();
            return await Reflect.apply(value, target, args);
          }
        : value;
    },
  });

/**
 * Connect counting the chat's reads of how a held change stands
 * (`heldCall`, `heldOutcome`), in `reads.count`.
 */
const connectCounting = () => {
  const reads = { count: 0 };
  return {
    reads,
    CONNECT: new Proxy(env.CONNECT, {
      get: (target, name): unknown => {
        const value: unknown = Reflect.get(target, name);
        return (name === "heldCall" || name === "heldOutcome") &&
          typeof value === "function"
          ? async (...args: unknown[]): Promise<unknown> => {
              reads.count += 1;
              return await Reflect.apply(value, target, args);
            }
          : value;
      },
    }),
  };
};

/** Connect failing its next `times` calls of `method`, as one out of reach does. */
const connectFailing = (method: string, times: number) => {
  const left = { times };
  return {
    left,
    CONNECT: connectBefore(method, async () => {
      await Promise.resolve();
      if (left.times > 0) {
        left.times -= 1;
        throw new Error("Connect is out of reach");
      }
    }),
  };
};

/**
 * The ID of pi's first entry that holds `text`, if any: a note told the
 * agent (`grasp.note`), or, with `note` false, any other.
 */
const firstEntry = (
  hosted: HostedHarness,
  text: string,
  note: boolean
): number | null =>
  hosted.sql
    .exec<{ id: number | null }>(
      "SELECT min(id) AS id FROM pi_entries WHERE record LIKE ? AND (json_extract(record, '$.kind') = 'grasp.note') = ?",
      `%${text}%`,
      note ? 1 : 0
    )
    .one().id;

/** Declines the step the chat waits on, and waits for the turn after. */
const declined = async (
  person: Awaited<ReturnType<typeof setUp>>["person"],
  chat: Awaited<ReturnType<typeof setUp>>["chat"]
): Promise<void> => {
  const { held } = await waitingStep(person, chat.chat.id, 1);
  await person.api.chats.decide(
    chat.chat.id,
    held.map(({ id }) => ({ id, decision: "decline" as const }))
  );
  await decidedTurnEnded(chat);
};

describe("a change held for its person", setUpTime, () => {
  it("ends its turn with the round that held it, and no other call of that round runs", async () => {
    const held = sendStep;
    const after = codeStep("return 'ran';");
    const { person, mail, chat } = await setUp(
      [],
      // One response with both calls: the send, then another script.
      {
        ...held,
        toolCalls: [...(held.toolCalls ?? []), ...(after.toolCalls ?? [])],
      },
      says("Not sent.")
    );

    const asked = await chat.ask("Send Ben the mail, then go on.");
    const results = await codeResults(chat.stub, chat.chat.id);
    const messages = await transcript(chat.stub, chat.chat.id);
    const waiting = await inboxHeld(person);
    await declined(person, chat);

    expect({
      outcome: asked.outcome,
      // The second script never ran: refused, and its turn asked the
      // model nothing after the round.
      second: {
        isError: results[1]?.isError,
        refused: results[1]?.text.includes("Not run") ?? false,
      },
      last: messages.at(-1)?.role,
      waiting: waiting.map(({ action }) => action),
      sent: await mail.did(),
    }).toStrictEqual({
      outcome: "waiting",
      second: { isError: true, refused: true },
      last: "toolResult",
      waiting: ["mail.send"],
      sent: { calls: 0, sent: [] },
    });
  });

  it("ends its turn unchecked: a draft the turn wrote never sends the agent back to work past it", async () => {
    // A page that doesn't type-check, which the turn's check reports.
    const mistyped = restyled
      .replace(
        "const Desk = () => (",
        'const count: number = "seven";\n\nconst Desk = () => ('
      )
      .replace("    <Button", "    <p>{count}</p>\n    <Button");
    const { person, chat } = await setUpBuilds((app) => [
      toolStep("writeFile", {
        app,
        files: { "src/routes/index.tsx": mistyped },
      }),
      sendStep,
      says("Not sent."),
    ]);
    await mailFor(chat.agent);

    const asked = await chat.ask("Add a desk page, then mail Ben.");
    const checks = turnChecks(chat.provider);
    const requests = chat.provider.requests.length;
    await declined(person, chat);

    expect({ outcome: asked.outcome, checks, requests }).toStrictEqual({
      outcome: "waiting",
      checks: [],
      requests: 2,
    });
  });

  it("ends its turn with the round all the same when a question was queued into it before it was held: the question is handed back unasked, and the change still waits for its person", async () => {
    const question = "No, show me the draft first.";
    const { person, mail, chat } = await setUp(
      [],
      // Waits at the mail server, then sends.
      codeStep(
        `await ${heldSearch}; return (await ${send("One")}).pending?.id ?? null;`
      ),
      says("Nothing was sent.")
    );
    const shown: { handedBack?: ChatHandedBack } = {};
    await person.api.chats.watch(chat.chat.id, null, ({ handedBack }) => {
      if (handedBack !== undefined && handedBack !== null) {
        shown.handedBack = handedBack;
      }
    });

    const asked = chat.ask("Send Ben the mail.");
    await serverHolds(mail);
    // Sent while the turn runs: queued into it, before the change is held.
    await person.api.chats.send(chat.chat.id, { text: question, model });
    await mail.release();
    const answered = await asked;
    const handedBack = await vi.waitFor(
      () => {
        expect(shown.handedBack).toBeDefined();
        return shown.handedBack;
      },
      { timeout: 20_000, interval: 20 }
    );
    const waiting = await inboxHeld(person);
    const step = await heldStepIn(
      chatObjectOf(chat.stub, chat.chat.id),
      chat.personId
    );
    const during = {
      requests: chat.provider.requests.length,
      waiting: waiting.map(({ action }) => action),
      step: step?.calls.length,
    };
    // Its person declines it in the Inbox: the turn that follows hears it.
    const [change] = waiting;
    if (change === undefined) {
      throw new Error("Expected the held send");
    }
    await person.api.pendingActions.decline(change.id);
    const answer = await decidedTurnEnded(chat);
    const sent = chat.provider.requests.map(({ body }) => JSON.stringify(body));

    expect({
      outcome: answered.outcome,
      handedBack: handedBack && {
        texts: handedBack.questions.map(({ text }) => text),
        stop: handedBack.stop.code,
      },
      during,
      answer,
      // The question was never asked: its person sends it again.
      asked: sent.some((body) => body.includes(question)),
      held: decidedHeld(chat.provider),
      sent: await mail.did(),
    }).toStrictEqual({
      outcome: "waiting",
      handedBack: { texts: [question], stop: "agent.change_waiting" },
      during: { requests: 1, waiting: ["mail.send"], step: 1 },
      answer: "Nothing was sent.",
      asked: false,
      held: [
        expect.objectContaining({
          action: "mail.send",
          notRun: "the person declined it",
        }),
      ],
      sent: { calls: 0, sent: [] },
    });
  });

  it("is sent once when its card and the Inbox approve it at once: connect takes it once, and both say so", async () => {
    const { person, mail, chat } = await setUp([], sendStep, says("Sent."));
    const asked = await chat.ask("Send Ben the mail.");
    const held = await waitingOne(person, chat.chat.id);
    const [card, inbox] = await Promise.all([
      person.api.chats.decide(chat.chat.id, [
        { id: held.id, decision: "approve", inputHash: held.inputHash },
      ]),
      person.api.pendingActions.confirm(held.id, held.inputHash).then(
        () => "ok",
        (error: unknown) =>
          error instanceof Error ? error.message : String(error)
      ),
    ]);
    const answer = await decidedTurnEnded(chat);
    const pressed = card.decided.map(({ outcome }) => outcome);

    expect({
      outcome: asked.outcome,
      // One took it; the other was told it was decided already.
      took: [pressed[0] === "decided", inbox === "ok"].filter(Boolean).length,
      answer,
      held: decidedHeld(chat.provider),
      notes: decidedNotes(chat.provider).length,
      sent: await sentCalls(mail),
      waiting: await inboxHeld(person),
      step: await heldStepIn(
        chatObjectOf(chat.stub, chat.chat.id),
        chat.personId
      ),
    }).toStrictEqual({
      outcome: "waiting",
      took: 1,
      answer: "Sent.",
      held: [{ id: held.id, action: "mail.send", output: anAnswer }],
      notes: 1,
      sent: 1,
      waiting: [],
      step: null,
    });
  });

  it("is decided from its card though the chat can't be asked after it then, the answer naming no change to read it from", async () => {
    const { person, mail, chat } = await setUp([], sendStep, says("Sent."));
    await chat.ask("Send Ben the mail.");
    const held = await waitingOne(person, chat.chat.id);
    // The chat's object can't be reached as the card asks it after the
    // decision.
    const { CHAT_SESSIONS: sessions } = env;
    Reflect.set(env, "CHAT_SESSIONS", refusingCallsOf(sessions, "heldAt"));
    let card: Awaited<ReturnType<typeof person.api.chats.decide>>;
    try {
      card = await person.api.chats.decide(chat.chat.id, [
        { id: held.id, decision: "approve", inputHash: held.inputHash },
      ]);
    } finally {
      Reflect.set(env, "CHAT_SESSIONS", sessions);
    }
    const answer = await decidedTurnEnded(chat);

    expect({ card, answer, sent: await sentCalls(mail) }).toStrictEqual({
      card: { decided: [{ id: held.id, outcome: "decided" }], at: null },
      answer: "Sent.",
      sent: 1,
    });
  });

  it("lets the turn that follows it hold a change of its own at once, which waits as the first did", async () => {
    const { person, mail, chat } = await setUp(
      [],
      sendStep,
      codeStep(`return (await ${send("Two")}).pending?.id ?? null;`),
      says("Both handled.")
    );
    const asked = await chat.ask("Send Ben the mail.");
    const {
      step: first,
      held: [one],
    } = await waitingStep(person, chat.chat.id, 1);
    if (one === undefined) {
      throw new Error("Expected a held change");
    }
    await person.api.chats.decide(chat.chat.id, [
      { id: one.id, decision: "approve", inputHash: one.inputHash },
    ]);
    // The turn that hears it holds the second as it goes on.
    const waits = await vi.waitFor(
      async () => {
        const now = await waitingStep(person, chat.chat.id, 1);
        expect(now.step.step).not.toBe(first.step);
        return now;
      },
      { timeout: 20_000, interval: 50 }
    );
    const [two] = waits.held;
    const results = await codeResults(chat.stub, chat.chat.id);
    const heard = decidedNotes(chat.provider).length;
    if (two !== undefined) {
      await person.api.chats.decide(chat.chat.id, [
        { id: two.id, decision: "decline" },
      ]);
    }
    const answer = await decidedTurnEnded(chat, heard);

    expect({
      outcome: asked.outcome,
      answer,
      second: two?.input,
      refused: results.some(({ text }) =>
        text.includes(agentErrors.create("agent.run_waits").message)
      ),
      sent: await mail.did(),
    }).toStrictEqual({
      outcome: "waiting",
      answer: "Both handled.",
      second: JSON.stringify({ to: "ben@acme.test", subject: "Two" }),
      refused: false,
      sent: { calls: 1, sent: [{ to: "ben@acme.test", subject: "One" }] },
    });
  });
});

/**
 * Asks `chat` to send Ben the mail on a Harness the test hosts, whose turn
 * ends as its change waits: how it ended, the step that waits, and the
 * change as connect holds it, read once the Harness is closed again (the
 * person's own calls can't reach connect from within the chat's object).
 */
const heldOnHost = async (
  person: Awaited<ReturnType<typeof setUp>>["person"],
  chat: Awaited<ReturnType<typeof setUp>>["chat"]
) => {
  const { outcome, step } = await hostedOn(chat, {}, async (hosted) => {
    const end = await hosted
      .harness()
      .run(await hosted.request("Send Ben the mail."));
    return { outcome: end.outcome, step: hosted.harness().heldStep() };
  });
  const [held] = await inboxHeld(person);
  if (held === undefined || step === null) {
    throw new Error("Expected a held change");
  }
  return { outcome, step: step.step, held };
};

/** The write the chat waits on, by its ID; none for none. */
const waitsOn = (hosted: HostedHarness): string | null =>
  hosted.conversation.write.get()?.id ?? null;

/**
 * The turn that follows write `id`, as its chat's object starts it
 * (agent-conversation.ts `followUp`): asking nothing new.
 */
const followUpOf = async (
  hosted: HostedHarness,
  id: string
): Promise<TurnRequest> => ({
  ...(await hosted.request("")),
  turnId: `follows:${id}`,
  continues: { decided: true },
});

/** The person `personId` as connect knows them, and as core does. */
const deciderOf = async (personId: string) => {
  const decider = await memberOf(env, personId);
  if (decider === null) {
    throw new Error(`${personId} is no member`);
  }
  return decider;
};

/**
 * Has connect decide `held` for its person, as the Inbox does, without
 * telling the chat (`tellChat`): a word of it lost on its way. Approved,
 * with the input shown, or declined.
 */
const decidedUntold = async (
  personId: string,
  held: PendingAction,
  approve: boolean
): Promise<void> => {
  const { identity, person } = await deciderOf(personId);
  await (approve
    ? confirmHeld(env, identity, held, {
        person,
        id: held.id,
        inputHash: held.inputHash,
      })
    : env.CONNECT.declineAction({ person, id: held.id }));
};

/**
 * Approves `held` in the Inbox, connect's word of it to the chat lost
 * (`decidedUntold`): connect sends it, `mail`'s server holding it. What
 * finishes it: the send let go, and connect's word brought to the chat
 * `hosted` hosts, as `tellChat` brings it once it was sent.
 */
const sendingOnHost = async (
  hosted: HostedHarness,
  chat: Awaited<ReturnType<typeof setUp>>["chat"],
  mail: Awaited<ReturnType<typeof setUp>>["mail"],
  held: PendingAction
): Promise<() => Promise<void>> => {
  const deciding = decidedUntold(chat.personId, held, true);
  await serverHolds(mail);
  return async () => {
    await mail.release();
    await deciding;
    await hosted.harness().heldDecided(held.id, "confirmed");
    await hosted.settled();
  };
};

describe(
  "a change held for its person, as the chat's Harness takes a stop",
  setUpTime,
  () => {
    it("is declined, the agent told nothing and no turn started, when its person stops the turn just after the script that held it ended", async () => {
      const { person, mail, chat } = await setUp(
        [],
        sendStep,
        says("Not sent.")
      );
      const gates: HostGates = {};
      const seen = await hostedOn(chat, gates, async (hosted) => {
        const asked = await hosted.request("Send Ben the mail.");
        let stopping: Promise<string[]> | undefined;
        gates.endRun = async () => {
          // The script that held the change ended: its person stops the
          // turn now, before the turn does.
          if (stopping === undefined && waitsOn(hosted) !== null) {
            stopping = hosted.harness().abort(asked.turnId);
            // Until connect declined it, as nothing else of the stop is
            // awaited here.
            await vi.waitFor(
              () => {
                if (waitsOn(hosted) !== null) {
                  throw new Error("Not declined yet");
                }
              },
              { timeout: 20_000, interval: 20 }
            );
          }
        };
        const end = await hosted.harness().run(asked);
        await stopping;
        await hosted.settled();
        return {
          outcome: end.outcome,
          waits: waitsOn(hosted),
          step: hosted.harness().heldStep(),
          notes: hosted.decidedNotes(),
          followUps: hosted.followUps,
        };
      });
      // The next question is the chat's next turn, and nothing of the
      // change reaches its model.
      const next = await chat.ask("Did it go?");

      expect({
        ...seen,
        next: next.answer,
        heard: decidedNotes(chat.provider),
        waiting: await inboxHeld(person),
        sent: await mail.did(),
      }).toStrictEqual({
        outcome: "cancelled",
        waits: null,
        step: null,
        notes: 0,
        followUps: [],
        next: "Not sent.",
        heard: [],
        waiting: [],
        sent: { calls: 0, sent: [] },
      });
    });

    it("refuses its person's stop plainly while connect can't decline the change, which still waits, and stops once connect answers", async () => {
      const { person, mail, chat } = await setUp([], sendStep);
      const { held } = await heldOnHost(person, chat);
      const connect = connectFailing("declineAction", 1);
      const seen = await hostedOn(
        chat,
        { env: { CONNECT: connect.CONNECT } },
        async (hosted) => {
          const refused = await hosted
            .harness()
            .abort()
            .then(
              () => "stopped",
              (error: unknown) =>
                error instanceof Error ? error.message : String(error)
            );
          const still = waitsOn(hosted);
          const again = await hosted.harness().abort();
          await hosted.settled();
          return {
            refused,
            still,
            again,
            waits: waitsOn(hosted),
            notes: hosted.decidedNotes(),
            followUps: hosted.followUps,
          };
        }
      );

      expect({
        ...seen,
        waiting: await inboxHeld(person),
        sent: await sentCalls(mail),
      }).toStrictEqual({
        refused:
          "The change that was waiting couldn't be cancelled. Try again.",
        still: held.id,
        again: [],
        waits: null,
        notes: 0,
        followUps: [],
        waiting: [],
        sent: 0,
      });
    });

    it("declines nothing when its turn's guard stops the turn: it waits on its person, on its card and in the Inbox", async () => {
      const { person, mail, chat } = await setUp(
        [],
        codeStep(
          `const [sent] = await Promise.all([${send("One")}, ${heldSearch}.catch(() => null)]); return sent.pending?.id ?? null;`
        )
      );
      const seen = await hostedOn(chat, {}, async (hosted) => {
        const asking = hosted
          .harness()
          .run(await hosted.request("Send Ben the mail."))
          .catch(() => {});
        // The change waits, and the script still runs at the mail server.
        await vi.waitFor(
          async () => {
            await expect(mail.holding()).resolves.toBeTruthy();
            expect(waitsOn(hosted)).not.toBeNull();
          },
          { timeout: 20_000, interval: 20 }
        );
        // Its guard stops the turn (here: given up on as lost).
        await hosted.harness().setUpStored(true);
        await mail.release();
        await asking;
        await hosted.settled();
        return {
          waits: waitsOn(hosted),
          step: hosted
            .harness()
            .heldStep()
            ?.calls.map(({ id }) => id),
          notes: hosted.decidedNotes(),
          followUps: hosted.followUps,
        };
      });
      const waiting = await inboxHeld(person);

      expect({
        ...seen,
        waiting: waiting.map(({ id }) => id),
        sent: await sentCalls(mail),
      }).toStrictEqual({
        waits: waiting[0]?.id,
        step: [waiting[0]?.id],
        notes: 0,
        followUps: [],
        waiting: [seen.waits],
        sent: 0,
      });
    });
  }
);

describe(
  "a change held for its person, as the chat hears what became of it",
  setUpTime,
  () => {
    it("refuses its person's question plainly while connect can't decline the write it writes over, which still waits, and declines it as they ask again", async () => {
      const { person, mail, chat } = await setUp(
        [],
        sendStep,
        says("Left it.")
      );
      const { held } = await heldOnHost(person, chat);
      const connect = connectFailing("declineAction", 1);
      const words = "Leave it.";
      const seen = await hostedOn(
        chat,
        { env: { CONNECT: connect.CONNECT } },
        async (hosted) => {
          const refused = await hosted
            .harness()
            .run(await hosted.request(words))
            .then(
              () => "asked",
              (error: unknown) =>
                error instanceof Error ? error.message : String(error)
            );
          const still = waitsOn(hosted);
          const asked = await hosted.harness().run(await hosted.request(words));
          await hosted.settled();
          const note = firstEntry(hosted, "<decided", true);
          const question = firstEntry(hosted, words, false);
          return {
            refused,
            still,
            answer: asked.answer,
            heardFirst: note !== null && question !== null && note < question,
            waits: waitsOn(hosted),
            notes: hosted.decidedNotes(),
            followUps: hosted.followUps,
          };
        }
      );

      expect({
        ...seen,
        heard: decidedHeld(chat.provider),
        waiting: await inboxHeld(person),
        sent: await sentCalls(mail),
      }).toStrictEqual({
        refused:
          "The change that was waiting couldn't be cancelled. Try again.",
        still: held.id,
        answer: "Left it.",
        heardFirst: true,
        waits: null,
        notes: 1,
        followUps: [],
        heard: [
          {
            id: held.id,
            action: "mail.send",
            notRun: `the person wrote instead: ${words}`,
          },
        ],
        waiting: [],
        sent: 0,
      });
    });

    it("asks connect after it as its object opens, should connect's word that its person declined it have been lost, and starts the turn that hears it", async () => {
      const { person, mail, chat } = await setUp([], sendStep);
      const { held } = await heldOnHost(person, chat);
      await decidedUntold(chat.personId, held, false);
      const seen = await hostedOn(chat, {}, async (hosted) => {
        // The object opens, as after a restart.
        await hosted.reopen();
        await hosted.settled();
        return {
          waits: waitsOn(hosted),
          notes: hosted.decidedNotes(),
          followUps: hosted.followUps.map(({ turnId }) => turnId),
        };
      });

      expect({
        ...seen,
        waiting: await inboxHeld(person),
        sent: await sentCalls(mail),
      }).toStrictEqual({
        waits: null,
        notes: 1,
        followUps: [`follows:${held.id}`],
        waiting: [],
        sent: 0,
      });
    });

    it("asks connect after it as its person writes, should connect's word that the Inbox sent it have been lost, and their turn hears it", async () => {
      const { person, mail, chat } = await setUp(
        [],
        sendStep,
        says("It went out.")
      );
      const { held } = await heldOnHost(person, chat);
      const words = "Did it go?";
      const seen = await hostedOn(chat, {}, async (hosted) => {
        await decidedUntold(chat.personId, held, true);
        const asked = await hosted.harness().run(await hosted.request(words));
        await hosted.settled();
        const note = firstEntry(hosted, "<decided", true);
        const question = firstEntry(hosted, words, false);
        return {
          answer: asked.answer,
          heardFirst: note !== null && question !== null && note < question,
          waits: waitsOn(hosted),
          notes: hosted.decidedNotes(),
          followUps: hosted.followUps,
        };
      });

      expect({
        ...seen,
        heard: decidedHeld(chat.provider),
        waiting: await inboxHeld(person),
        sent: await sentCalls(mail),
      }).toStrictEqual({
        answer: "It went out.",
        heardFirst: true,
        waits: null,
        notes: 1,
        followUps: [],
        heard: [{ id: held.id, action: "mail.send", output: anAnswer }],
        waiting: [],
        sent: 1,
      });
    });

    it("tells the agent once what became of it though the object restarts just after the note was stored, and starts the turn that hears it once", async () => {
      const { person, mail, chat } = await setUp([], sendStep);
      const { held } = await heldOnHost(person, chat);
      await decidedUntold(chat.personId, held, true);
      const gates: HostGates = {};
      const seen = await hostedOn(chat, gates, async (hosted) => {
        // The note is stored, and the object restarts before anything
        // after it is.
        let restarted = false;
        gates.stored = (batches) => {
          if (!restarted && submitsUnder(batches, "note:decided:")) {
            restarted = true;
            throw new Error("The object restarted");
          }
        };
        // The object opens, and asks connect after it.
        await hosted.reopen();
        await hosted.settled();
        const cut = { waits: waitsOn(hosted), notes: hosted.decidedNotes() };
        await hosted.reopen();
        await hosted.settled();
        return {
          restarted,
          cut,
          waits: waitsOn(hosted),
          notes: hosted.decidedNotes(),
          followUps: hosted.followUps.map(({ turnId }) => turnId),
        };
      });

      expect({ ...seen, sent: await sentCalls(mail) }).toStrictEqual({
        restarted: true,
        cut: { waits: held.id, notes: 1 },
        waits: null,
        notes: 1,
        followUps: [`follows:${held.id}`],
        sent: 1,
      });
    });

    it("stops waiting on it before the turn that follows starts, which a restart between the two starts once, its note written once", async () => {
      const { person, mail, chat } = await setUp([], sendStep);
      const { held } = await heldOnHost(person, chat);
      const gates: HostGates = {};
      const seen = await hostedOn(chat, gates, async (hosted) => {
        let restarted = false;
        let waitedAsItStarted: string | null | undefined;
        gates.followUp = async () => {
          waitedAsItStarted ??= waitsOn(hosted);
          // The note is kept: the object restarts as the turn starts.
          if (!restarted) {
            restarted = true;
            await hosted.harness().close();
            throw new Error("The object restarted");
          }
        };
        await decidedUntold(chat.personId, held, true);
        // Connect's word, as `tellChat` brings it.
        await hosted.harness().heldDecided(held.id, "confirmed");
        await hosted.settled();
        const cut = { waits: waitsOn(hosted), notes: hosted.decidedNotes() };
        await hosted.reopen();
        await hosted.settled();
        // Told again, as a word sent twice is: nothing happens twice.
        await hosted.harness().heldDecided(held.id, "confirmed");
        await hosted.settled();
        return {
          restarted,
          waitedAsItStarted,
          cut,
          waits: waitsOn(hosted),
          notes: hosted.decidedNotes(),
          followUps: hosted.followUps.map(({ turnId }) => turnId),
        };
      });

      expect({ ...seen, sent: await sentCalls(mail) }).toStrictEqual({
        restarted: true,
        waitedAsItStarted: null,
        cut: { waits: null, notes: 1 },
        waits: null,
        notes: 1,
        // Keyed by the write: asked again, the same turn.
        followUps: [`follows:${held.id}`],
        sent: 1,
      });
    });

    it("shows a change it sent once, by its connection, though connect told the chat twice", async () => {
      const { person, mail, chat } = await setUp([], sendStep);
      const { held, step } = await heldOnHost(person, chat);
      await decidedUntold(chat.personId, held, true);
      const seen = await hostedOn(chat, {}, async (hosted) => {
        await hosted.harness().heldDecided(held.id, "confirmed");
        await hosted.harness().heldDecided(held.id, "confirmed");
        await hosted.settled();
        return {
          notes: hosted.decidedNotes(),
          shown: hosted.sql
            .exec<{ method: string; connectionId: string; outcome: string }>(
              "SELECT json_extract(event, '$.method') AS method, json_extract(event, '$.summary.connectionId') AS connectionId, json_extract(event, '$.outcome') AS outcome FROM tool_events WHERE call_id = ? ORDER BY id",
              step
            )
            .toArray()
            .map((row) => ({ ...row })),
        };
      });

      expect({ ...seen, sent: await sentCalls(mail) }).toStrictEqual({
        notes: 1,
        // The call as the script made it, then as it was sent, once.
        shown: [
          {
            method: "connections.call",
            connectionId: mail.id,
            outcome: "pending",
          },
          { method: "connections.call", connectionId: mail.id, outcome: "ok" },
        ],
        sent: 1,
      });
    });

    it("is sent once though its person stops while connect sends it: the chat shows it sent and tells the agent, and no turn follows it", async () => {
      const { person, mail, chat } = await setUp(["slow"], sendStep);
      const { held } = await heldOnHost(person, chat);
      const seen = await hostedOn(chat, {}, async (hosted) => {
        const sent = await sendingOnHost(hosted, chat, mail, held);
        // Its person stops: what is being sent can't be declined.
        const stopped = await hosted.harness().abort();
        const during = waitsOn(hosted);
        await sent();
        return {
          stopped,
          during,
          waits: waitsOn(hosted),
          step: hosted.harness().heldStep(),
          notes: hosted.decidedNotes(),
          followUps: hosted.followUps,
        };
      });

      expect({ ...seen, sent: await sentCalls(mail) }).toStrictEqual({
        stopped: [],
        during: held.id,
        waits: null,
        step: null,
        notes: 1,
        followUps: [],
        sent: 1,
      });
    });

    it("refuses its person's message at once while connect sends it, asking connect once, and the message sent again once it was sent hears how it went", async () => {
      const { person, mail, chat } = await setUp(
        ["slow"],
        sendStep,
        says("It went out.")
      );
      const { held } = await heldOnHost(person, chat);
      const connect = connectCounting();
      const words = "Did it go?";
      const seen = await hostedOn(
        chat,
        { env: { CONNECT: connect.CONNECT } },
        async (hosted) => {
          const sent = await sendingOnHost(hosted, chat, mail, held);
          // What is being sent can't be declined: refused, nothing asked.
          const refused = await hosted
            .harness()
            .run(await hosted.request(words))
            .then(
              () => "asked",
              (error: unknown) =>
                error instanceof Error ? error.message : String(error)
            );
          const during = {
            refused,
            reads: connect.reads.count,
            waits: waitsOn(hosted),
            asked: firstEntry(hosted, words, false),
          };
          await sent();
          // Sent again: its turn hears how it went first.
          const asked = await hosted.harness().run(await hosted.request(words));
          await hosted.settled();
          const note = firstEntry(hosted, "<decided", true);
          const question = firstEntry(hosted, words, false);
          return {
            during,
            answer: asked.answer,
            heardFirst: note !== null && question !== null && note < question,
            waits: waitsOn(hosted),
            notes: hosted.decidedNotes(),
            followUps: hosted.followUps,
          };
        }
      );

      expect({ ...seen, sent: await sentCalls(mail) }).toStrictEqual({
        during: {
          refused: agentErrors.create("agent.held_sending").message,
          reads: 1,
          waits: held.id,
          asked: null,
        },
        answer: "It went out.",
        heardFirst: true,
        waits: null,
        notes: 1,
        // Once sent, the chat goes on by itself, as after any decision.
        followUps: [{ model, turnId: `follows:${held.id}` }],
        sent: 1,
      });
    });

    it("starts the turn that follows it once the turn that held it settles, though connect told the chat as that turn settled", async () => {
      const { mail, chat } = await setUp([], sendStep);
      const gates: HostGates = {};
      const seen = await hostedOn(chat, gates, async (hosted) => {
        const { identity, person: decider } = await deciderOf(chat.personId);
        let confirmed: string | undefined;
        // The script that held it ends: its person approves it in the
        // Inbox at once, connect sending it before the turn ends.
        gates.endRun = async () => {
          const id = waitsOn(hosted);
          if (confirmed !== undefined || id === null) {
            return;
          }
          confirmed = id;
          const held = await env.CONNECT.pendingAction({
            person: decider,
            id,
          });
          if (held === null) {
            throw new Error("Expected a held change");
          }
          await confirmHeld(env, identity, held, {
            person: decider,
            id,
            inputHash: held.inputHash,
          });
        };
        // Connect's word reaches the chat as the turn that held it
        // settles, just before its settling commit.
        let afterWord: number | undefined;
        gates.settling = async () => {
          if (confirmed === undefined || afterWord !== undefined) {
            return;
          }
          await hosted.harness().heldDecided(confirmed, "confirmed");
          afterWord = hosted.followUps.length;
        };
        const end = await hosted
          .harness()
          .run(await hosted.request("Send Ben the mail."));
        // As the chat asks once the turn it waited on ended (`endLive`).
        await hosted.harness().followUpIfOwed();
        await hosted.settled();
        return {
          outcome: end.outcome,
          afterWord,
          waits: waitsOn(hosted),
          notes: hosted.decidedNotes(),
          followUps: hosted.followUps.map(({ turnId }) => turnId),
          confirmed,
        };
      });

      const { confirmed, ...rest } = seen;
      expect({ ...rest, sent: await sentCalls(mail) }).toStrictEqual({
        // Its turn ended with the round that held it, already decided.
        outcome: "answered",
        // None while the turn that held it hadn't settled; one after.
        afterWord: 0,
        waits: null,
        notes: 1,
        followUps: [`follows:${confirmed ?? "none"}`],
        sent: 1,
      });
    });

    it("starts no turn after it once its person stops after the chat heard of it, before that turn started", async () => {
      const { person, mail, chat } = await setUp([], sendStep);
      const { held } = await heldOnHost(person, chat);
      await decidedUntold(chat.personId, held, true);
      const asked = chat.provider.requests.length;
      const seen = await hostedOn(chat, {}, async (hosted) => {
        // Heard: the turn that follows is asked for, not yet started.
        await hosted.harness().heldDecided(held.id, "confirmed");
        await hosted.settled();
        const stopped = await hosted.harness().abort();
        const started = await hosted
          .harness()
          .run(await followUpOf(hosted, held.id))
          .then(
            () => "started",
            (error: unknown) =>
              error instanceof Error ? error.message : String(error)
          );
        await hosted.harness().followUpIfOwed();
        await hosted.settled();
        return {
          stopped,
          started,
          notes: hosted.decidedNotes(),
          followUps: hosted.followUps.map(({ turnId }) => turnId),
        };
      });

      expect({
        ...seen,
        asked: chat.provider.requests.length - asked,
        sent: await sentCalls(mail),
      }).toStrictEqual({
        stopped: [],
        started: agentErrors.create("agent.nothing_to_continue").message,
        notes: 1,
        // The one asked for before the stop, and none after it.
        followUps: [`follows:${held.id}`],
        asked: 0,
        sent: 1,
      });
    });

    it("starts the turn that follows it again when its first start failed before reaching the model", async () => {
      const { person, chat } = await setUp([], sendStep);
      const { held } = await heldOnHost(person, chat);
      await decidedUntold(chat.personId, held, false);
      const gates: HostGates = {};
      const seen = await hostedOn(chat, gates, async (hosted) => {
        await hosted.harness().heldDecided(held.id, "declined");
        await hosted.settled();
        // That turn's setup fails once, as a database out of reach does.
        let failed = false;
        gates.turnGuard = async () => {
          await Promise.resolve();
          if (!failed) {
            failed = true;
            throw new Error("The guard is out of reach");
          }
        };
        const first = await hosted
          .harness()
          .run(await followUpOf(hosted, held.id))
          .then(
            () => "started",
            (error: unknown) =>
              error instanceof Error ? error.message : String(error)
          );
        // As the chat asks once a turn ended, or as it opens.
        await hosted.harness().followUpIfOwed();
        await hosted.settled();
        return {
          first,
          notes: hosted.decidedNotes(),
          followUps: hosted.followUps.map(({ turnId }) => turnId),
        };
      });

      expect(seen).toStrictEqual({
        first: "The guard is out of reach",
        notes: 1,
        followUps: [`follows:${held.id}`, `follows:${held.id}`],
      });
    });
  }
);

/**
 * A chat whose script holds a send to Ben beside a search its mail server
 * holds, then tries a read and a second send: asked, until the send waits
 * for its person with the script still under way at the search.
 */
const heldMidScript = async () => {
  const set = await setUp(
    [],
    codeStep(
      `const [, one] = await Promise.all([${heldSearch}.catch(() => null), ${send("One")}]); const after = async (call) => { try { await call(); return "ran"; } catch (error) { return String(error.message); } }; return { one: one.pending?.id ?? null, read: await after(() => tools.connectionsCall({ connection: "MAIL", action: "mail.search", input: { query: "later" } })), two: await after(() => ${send("Two")}) };`
    ),
    says("Not sent.")
  );
  const reply = set.chat.ask("Send Ben both mails.").then(
    () => "settled",
    () => "settled"
  );
  await vi.waitFor(
    async () => {
      await expect(set.mail.holding()).resolves.toBeTruthy();
      await expect(inboxHeld(set.person)).resolves.toHaveLength(1);
    },
    { timeout: 20_000, interval: 50 }
  );
  return { ...set, reply };
};

describe(
  "a run that held a change, taken up again after a restart",
  setUpTime,
  () => {
    it("still waits on it: a later call of its script is refused, a read or a change, and only the first change waits", async () => {
      const { person, mail, chat, reply } = await heldMidScript();
      await restartObject(chatObjectOf(chat.stub, chat.chat.id));
      await mail.release();
      await reply;
      const {
        held: [one],
      } = await waitingStep(person, chat.chat.id, 1);
      const [result] = await codeResults(chat.stub, chat.chat.id);
      const waiting = await inboxHeld(person);
      await declined(person, chat);

      expect({
        returned: readResult(result?.text).returned,
        waiting: waiting.map(({ id }) => id),
        sent: await mail.did(),
        // Its read after the restart never reached the mail server.
        searched: await mail.searched(),
      }).toStrictEqual({
        returned: {
          one: one?.id,
          read: agentErrors.create("agent.run_waits").message,
          two: agentErrors.create("agent.run_waits").message,
        },
        waiting: [one?.id],
        sent: { calls: 0, sent: [] },
        searched: ["hold"],
      });
    });

    it("still refuses every later call of its script once its change was decided in the Inbox before the restart, and its turn ends with one turn after it", async () => {
      const { person, mail, chat, reply } = await heldMidScript();
      const [held] = await inboxHeld(person);
      if (held === undefined) {
        throw new Error("Expected a held change");
      }
      // Declined in the Inbox, which tells the chat: it waits on it no
      // more before the object restarts, the script still under way.
      await person.api.pendingActions.decline(held.id);
      await vi.waitFor(
        async () => {
          await expect(
            heldStepIn(chatObjectOf(chat.stub, chat.chat.id), chat.personId)
          ).resolves.toBeNull();
        },
        { timeout: 20_000, interval: 50 }
      );
      await restartObject(chatObjectOf(chat.stub, chat.chat.id));
      await mail.release();
      await reply;
      const answer = await decidedTurnEnded(chat);
      const [result] = await codeResults(chat.stub, chat.chat.id);
      // The turn that held it and the one that follows, each recorded as
      // it settled.
      const turns = await turnRecordsOf(chat.chat.id, 2);

      expect({
        returned: readResult(result?.text).returned,
        waiting: await inboxHeld(person),
        sent: await mail.did(),
        // Its read after the restart never reached the mail server.
        searched: await mail.searched(),
        answer,
        // Only the turn that follows asked the model with the note.
        told: chat.provider.requests.filter(({ body }) =>
          JSON.stringify(body).includes("<decided")
        ).length,
        turns: turns.map(({ id }) => id).slice(1),
      }).toStrictEqual({
        returned: {
          one: held.id,
          read: agentErrors.create("agent.run_waits").message,
          two: agentErrors.create("agent.run_waits").message,
        },
        waiting: [],
        sent: { calls: 0, sent: [] },
        searched: ["hold"],
        answer: "Not sent.",
        told: 1,
        turns: [`follows:${held.id}`],
      });
    });
  }
);

/** The write the chat's own record says it waits on, if any. */
const chatWaitsOn = async (chat: Awaited<ReturnType<typeof chatOf>>) =>
  await runInDurableObject(
    chatObjectOf(chat.stub, chat.chat.id),
    (instance) => conversationIn(instance).write.get()?.id ?? null
  );

describe("a script that asks for two changes at once", setUpTime, () => {
  it("lets only the first wait, even once the person decided it while the second was still on its way back from connect, which declines the second", async () => {
    const { person, mail, chat } = await setUp(
      [],
      codeStep(
        `const asked = async (call) => { try { return (await call()).pending?.id ?? "ran"; } catch (error) { return String(error.message); } }; const [one, two] = await Promise.all([asked(() => ${send("One")}), asked(() => ${send("Two")})]); return { one, two };`
      ),
      says("Not sent.")
    );
    // The second change held at connect, its answer kept on its way back
    // to the chat until the test lets it go.
    const gate = { open: false, waiting: false };
    const restore = await setObjectEnv(chatObjectOf(chat.stub, chat.chat.id), {
      CONNECT: new Proxy(env.CONNECT, {
        get: (target, name): unknown => {
          const value: unknown = Reflect.get(target, name);
          return name === "call" && typeof value === "function"
            ? async (...args: unknown[]): Promise<unknown> => {
                const answer: unknown = await Reflect.apply(
                  value,
                  target,
                  args
                );
                if (JSON.stringify(args).includes('"subject":"Two"')) {
                  gate.waiting = true;
                  while (!gate.open) {
                    // oxlint-disable-next-line no-await-in-loop -- until the test lets it go
                    await scheduler.wait(20);
                  }
                }
                return answer;
              }
            : value;
        },
      }),
    });

    const reply = chat.ask("Send Ben both mails.").then(
      () => "settled",
      () => "settled"
    );
    // The first change waits for the person; the second is held at
    // connect, its answer not back yet.
    const one = await vi.waitFor(
      async () => {
        expect(gate.waiting).toBeTruthy();
        const held = await chatWaitsOn(chat);
        if (held === null) {
          throw new Error("Nothing waits yet");
        }
        return held;
      },
      { timeout: 20_000, interval: 50 }
    );
    // Declined in the Inbox: the chat waits on it no more.
    await person.api.pendingActions.decline(one);
    await vi.waitFor(
      async () => {
        await expect(chatWaitsOn(chat)).resolves.toBeNull();
      },
      { timeout: 20_000, interval: 50 }
    );
    gate.open = true;
    await reply;
    const answer = await decidedTurnEnded(chat);
    await restore();
    const [result] = await codeResults(chat.stub, chat.chat.id);
    const turns = await turnRecordsOf(chat.chat.id, 2);

    expect({
      returned: readResult(result?.text).returned,
      // The second never waits: declined at connect as it was refused.
      waiting: await inboxHeld(person),
      step: await chatWaitsOn(chat),
      sent: await mail.did(),
      answer,
      turns: turns.map(({ id }) => id).slice(1),
    }).toStrictEqual({
      returned: {
        one,
        two: agentErrors.create("agent.run_waits").message,
      },
      waiting: [],
      step: null,
      sent: { calls: 0, sent: [] },
      answer: "Not sent.",
      turns: [`follows:${one}`],
    });
  });
});

describe(
  "a change held for its person, sent as a permission its script read with is revoked",
  setUpTime,
  () => {
    it("still ends its turn with the round that held it, as it can't be declined, and the turn after it hears it once it was sent", async () => {
      const person = await signedInApi(idp, "user");
      const admin = await signedInApi(idp, "admin");
      const chat = await chatOf(
        person.userId,
        codeStep(
          // The send on B held for the person, a search on A held beside it.
          `const [sent] = await Promise.all([tools.connectionsCall({ connection: "MAILB", action: "mail.send", input: { to: "ben@acme.test", subject: "One" } }), ${heldSearch}.catch(() => null)]); return sent.pending?.id ?? null;`
        ),
        says("Sent.")
      );
      const a = await mailConnection([], mailWithSearch, {
        audience: "everyone",
      });
      const b = await mailConnection(["slow"], mailWithSearch, {
        audience: "everyone",
      });
      const readA = await requestGranted(idp, admin, {
        subject: chat.agent,
        object: { type: "connection", connectionId: a.id },
        actions: ["mail.search"],
        binding: "MAIL",
      });
      await requestGranted(idp, admin, {
        subject: chat.agent,
        object: { type: "connection", connectionId: b.id },
        actions: ["mail.send"],
        binding: "MAILB",
      });

      const reply = chat.ask("Send Ben the mail.").then(
        () => "settled",
        () => "settled"
      );
      await vi.waitFor(
        async () => {
          await expect(inboxHeld(person)).resolves.toHaveLength(1);
          await expect(a.holding()).resolves.toBeTruthy();
        },
        { timeout: 20_000, interval: 50 }
      );
      const [held] = await inboxHeld(person);
      if (held === undefined) {
        throw new Error("Expected a held send");
      }
      // Approved in the Inbox: connect sends it, B's server has it.
      const approving = person.api.pendingActions.confirm(
        held.id,
        held.inputHash
      );
      await serverHolds(b);
      // A's grant goes, B's stays; the script ends, its run revoked.
      await admin.api.permissions.revoke(readA);
      await a.release();
      await reply;
      await turnEnded(chat);
      const step = await heldStepIn(
        chatObjectOf(chat.stub, chat.chat.id),
        chat.personId
      );
      // While it is sent: the turn ended with the round, asking nothing
      // more, and the send still waits.
      const during = {
        requests: chat.provider.requests.length,
        waits: step?.calls.map(({ id }) => id),
      };
      await b.release();
      await approving;
      const answer = await decidedTurnEnded(chat);
      const turns = await turnRecordsOf(chat.chat.id, 2);

      expect({
        during,
        answer,
        statuses: await codeStatuses(chat.stub, chat.chat.id),
        turns: turns.map(({ id }) => id).slice(1),
        requests: chat.provider.requests.length,
        sent: await b.did(),
      }).toStrictEqual({
        during: { requests: 1, waits: [held.id] },
        answer: "Sent.",
        statuses: ["revoked"],
        turns: [`follows:${held.id}`],
        requests: 2,
        sent: { calls: 1, sent: [{ to: "ben@acme.test", subject: "One" }] },
      });
    });
  }
);

/** How often `part` stands in `body`, a request's JSON. */
const timesIn = (body: string, part: string): number =>
  body.split(JSON.stringify(part).slice(1, -1)).length - 1;

/**
 * What A's search is for (`found`, which the script names) and what B
 * answers to the send (`sent`).
 */
const markers = { found: "alpha-7f3q", sent: "bravo-9k2w" };

/** What A's search found: in no request, ever, as B's answer is in none. */
const found = `hold-${markers.found}-1`;

/**
 * A chat whose one script searches connection A (`MAIL`), its search held
 * at A's server, then holds a send on connection B (`MAILB`) beside a
 * second held search. The send's answer names {@link markers.sent}, and
 * B's server holds it once approved. What the person's page is shown of
 * it, as it follows the chat, kept as it changes.
 */
const sendBesideSearch = async (...replies: ProviderReply[]) => {
  const person = await signedInApi(idp, "user");
  const admin = await signedInApi(idp, "admin");
  const chat = await chatOf(
    person.userId,
    codeStep(
      `const found = await tools.connectionsCall({ connection: "MAIL", action: "mail.search", input: { query: "hold-${markers.found}" } }); const [sent] = await Promise.all([tools.connectionsCall({ connection: "MAILB", action: "mail.send", input: { to: "ben@acme.test", subject: "One" } }), tools.connectionsCall({ connection: "MAIL", action: "mail.search", input: { query: "hold-later" } }).catch(() => null)]); return { found, pending: sent.pending?.id ?? null };`
    ),
    ...replies
  );
  const a = await mailConnection([], mailWithSearch, { audience: "everyone" });
  const b = await mailConnection(["slow"], mailWithSearch, {
    audience: "everyone",
  });
  const answer = { messageId: markers.sent };
  await b.answer("mail.send", {
    content: [{ type: "text", text: JSON.stringify(answer) }],
    structuredContent: answer,
  });
  const readA = await requestGranted(idp, admin, {
    subject: chat.agent,
    object: { type: "connection", connectionId: a.id },
    actions: ["mail.search"],
    binding: "MAIL",
  });
  await requestGranted(idp, admin, {
    subject: chat.agent,
    object: { type: "connection", connectionId: b.id },
    actions: ["mail.send"],
    binding: "MAILB",
  });
  const shown: {
    queued: string[];
    /** The IDs the questions last queued waited under. */
    queuedIds: string[];
    running: boolean;
    handedBack: ChatHandedBack | undefined;
  } = { queued: [], queuedIds: [], running: false, handedBack: undefined };
  await person.api.chats.watch(chat.chat.id, null, (update) => {
    shown.queued = (update.queued ?? []).map(({ text }) => text);
    if (update.queued !== undefined && update.queued.length > 0) {
      shown.queuedIds = update.queued.map(({ id }) => id);
    }
    shown.running = update.running;
    shown.handedBack = update.handedBack;
  });
  return { person, admin, chat, a, b, readA, shown };
};

/**
 * Asks the chat of `set` (`sendBesideSearch`) for the mail; queues
 * `question` into its turn while its first search is held, before the
 * script holds anything; and once the send waits for the person, the
 * second search held at A's server, `held` with it (approves it in the
 * Inbox, say, or revokes a permission). Then A's search is let go: the
 * script ends, its round with it. The send held, and `held`'s result.
 */
const roundEnds = async <T>(
  set: Awaited<ReturnType<typeof sendBesideSearch>>,
  question: string,
  held: (change: PendingAction) => Promise<T>
) => {
  const { person, chat, a, shown } = set;
  const asked = chat.ask("Send Ben the mail, then say what you found.").then(
    () => "settled",
    () => "settled"
  );
  await serverHolds(a);
  // Sent while the script runs: queued into its turn.
  await person.api.chats.send(chat.chat.id, { text: question, model });
  await vi.waitFor(() => {
    expect(shown.queued).toStrictEqual([question]);
  });
  await a.release();
  await vi.waitFor(
    async () => {
      await expect(inboxHeld(person)).resolves.toHaveLength(1);
      await expect(a.holding()).resolves.toBeTruthy();
    },
    { timeout: 20_000, interval: 50 }
  );
  const [change] = await inboxHeld(person);
  if (change === undefined) {
    throw new Error("Expected a held send");
  }
  const result = await held(change);
  await a.release();
  await asked;
  await turnEnded(chat);
  return { change, result };
};

/**
 * Approves `change` in the Inbox as its person: connect sends it, and B's
 * server holds it. The approval, settling once B's server lets it go.
 */
const approvedHeld = async (
  set: Awaited<ReturnType<typeof sendBesideSearch>>,
  change: PendingAction
) => {
  const approving = set.person.api.pendingActions.confirm(
    change.id,
    change.inputHash
  );
  await serverHolds(set.b);
  return { approving };
};

/**
 * What the page of `set` shows once the turn handed its questions back
 * and no turn runs (`ChatUpdate.handedBack`).
 */
const handedBackShown = async (
  set: Awaited<ReturnType<typeof sendBesideSearch>>
) =>
  await vi.waitFor(
    () => {
      expect(set.shown.running).toBeFalsy();
      expect(set.shown.handedBack).toBeDefined();
      return { ...set.shown };
    },
    { timeout: 20_000, interval: 20 }
  );

/**
 * What the turn that follows the change `chat`'s first turn held answered,
 * once it ended: the model's second request, whatever it heard.
 */
const followedUp = async (
  chat: Awaited<ReturnType<typeof sendBesideSearch>>["chat"]
): Promise<string> => {
  await vi.waitFor(
    () => {
      expect(chat.provider.requests).toHaveLength(2);
    },
    { timeout: 20_000, interval: 50 }
  );
  return await turnEnded(chat);
};

/**
 * Why a turn hands its questions back as it ends on a change it held: the
 * change waits for its person's OK.
 */
const handedBackStop = {
  code: "agent.change_waiting",
  message: agentErrors.create("agent.change_waiting").message,
};

describe(
  "a question queued into a turn before the change it ends on was held",
  setUpTime,
  () => {
    it("is handed back unasked while the change is sent, no run starting, and the turn after the change hears only it", async () => {
      const question = "And who else should get it?";
      const set = await sendBesideSearch(says("Sent to Ben."));
      const { person, chat, b, shown } = set;
      const {
        change,
        result: { approving },
      } = await roundEnds(
        set,
        question,
        async (held) => await approvedHeld(set, held)
      );
      // While it is sent: nothing runs or asks the model again, the
      // question is no longer queued but handed back, and the send waits.
      const step = await heldStepIn(
        chatObjectOf(chat.stub, chat.chat.id),
        chat.personId
      );
      const [first] = await turnRecordsOf(chat.chat.id, 1);
      const seen = await handedBackShown(set);
      const during = {
        requests: chat.provider.requests.length,
        queued: seen.queued,
        running: seen.running,
        handedBack: seen.handedBack,
        waits: step?.calls.map(({ id }) => id),
      };
      // Under the ID it waited with, for the page to put it back once.
      const [queuedId] = seen.queuedIds;
      await b.release();
      await approving;
      const answer = await decidedTurnEnded(chat);
      // The turn after the change is no question of the person's: what was
      // handed back is still sent, should the page not have heard it yet.
      await vi.waitFor(() => {
        expect(shown.running).toBeFalsy();
      });
      const after = shown.handedBack?.questions.map(({ text }) => text);
      const turns = await turnRecordsOf(chat.chat.id, 2);
      const sent = chat.provider.requests.map(({ body }) =>
        JSON.stringify(body)
      );

      expect({
        during,
        answer,
        // One turn after the change, which heard it, and not the question.
        turns: turns.map(({ id }) => id).slice(1),
        requests: sent.length,
        heard: {
          note: sent.at(-1)?.includes("<decided"),
          question: sent.some((body) => body.includes(question)),
        },
        waiting: await inboxHeld(person),
        after,
      }).toStrictEqual({
        during: {
          requests: 1,
          queued: [],
          running: false,
          handedBack: {
            turnId: first?.id,
            questions: [{ id: queuedId, text: question }],
            stop: handedBackStop,
          },
          waits: [change.id],
        },
        answer: "Sent to Ben.",
        turns: [`follows:${change.id}`],
        requests: 2,
        heard: { note: true, question: false },
        waiting: [],
        after: [question],
      });
    });

    it("is handed back unasked while the change is sent though a permission the script read with was revoked, and the turn after the change withholds that script and the note under it", async () => {
      const question = "And what did the search find?";
      const set = await sendBesideSearch(
        says("That read is no longer mine to share.")
      );
      const { admin, chat, b, readA } = set;
      const {
        change,
        result: { approving },
      } = await roundEnds(set, question, async (held) => {
        const approved = await approvedHeld(set, held);
        // A's grant goes, B's stays.
        await admin.api.permissions.revoke(readA);
        return approved;
      });
      const seen = await handedBackShown(set);
      const during = {
        requests: chat.provider.requests.length,
        handedBack: seen.handedBack?.stop,
      };
      await b.release();
      await approving;
      // Its note withheld, the turn after it names nothing decided.
      const answer = await followedUp(chat);
      const turns = await turnRecordsOf(chat.chat.id, 2);
      const [run] = await runRecords(chat.stub, chat.chat.id);
      const sent = chat.provider.requests.map(({ body }) =>
        JSON.stringify(body)
      );

      expect({
        during,
        answer,
        turns: turns.map(({ id }) => id).slice(1),
        status: run?.status,
        // The script's result and the note of the send, both withheld.
        withheld: timesIn(sent.at(-1) ?? "", withheldResult),
        leaked: sent.filter(
          (body) => body.includes(found) || body.includes(markers.sent)
        ).length,
      }).toStrictEqual({
        during: { requests: 1, handedBack: handedBackStop },
        answer: "That read is no longer mine to share.",
        turns: [`follows:${change.id}`],
        status: "revoked",
        withheld: 2,
        leaked: 0,
      });
    });

    it("is handed back unasked with nothing asked of connect, out of reach or not, and the change still waits for its person", async () => {
      const question = "Actually, hold off.";
      const set = await sendBesideSearch(says("Not sent."));
      const { person, chat } = set;
      const connect = connectFailing("declineAction", 1);
      const { change, result: restore } = await roundEnds(
        set,
        question,
        async () =>
          await setObjectEnv(chatObjectOf(chat.stub, chat.chat.id), {
            CONNECT: connect.CONNECT,
          })
      );
      await restore();
      const waitingNow = await inboxHeld(person);
      const seen = await handedBackShown(set);
      const during = {
        requests: chat.provider.requests.length,
        queued: seen.queued,
        handedBack: seen.handedBack && {
          texts: seen.handedBack.questions.map(({ text }) => text),
          stop: seen.handedBack.stop,
        },
        waiting: waitingNow.map(({ id }) => id),
        // Its decline never tried: connect would have refused it once.
        declinesLeft: connect.left.times,
      };
      await person.api.pendingActions.decline(change.id);
      const answer = await decidedTurnEnded(chat);
      const turns = await turnRecordsOf(chat.chat.id, 2);

      expect({
        during,
        answer,
        turns: turns.map(({ id }) => id).slice(1),
        requests: chat.provider.requests.length,
      }).toStrictEqual({
        during: {
          requests: 1,
          queued: [],
          handedBack: {
            texts: [question],
            stop: handedBackStop,
          },
          waiting: [change.id],
          declinesLeft: 1,
        },
        answer: "Not sent.",
        turns: [`follows:${change.id}`],
        requests: 2,
      });
    });
  }
);

// A question queued into a turn before its code held a change, and Send
// now pressed meanwhile, or the question reaching pi only after the hold:
// what the person must get whatever the design. No model request goes
// while the change waits, the change still waits for them, the question
// stays theirs to see (asked or queued), and the answer after the
// decision answers it. Each is expected to fail until that is so: today
// Send now asks the model while the change waits, and a question that
// reached pi after the hold is withdrawn.

/**
 * Presses Send now in `chat` as its person, as their page's call reaches
 * the chat's object (chats-rpc.ts `sendNow`).
 */
const sendNow = async (
  chat: Awaited<ReturnType<typeof sendBesideSearch>>["chat"]
): Promise<void> => {
  await chatObjectOf(chat.stub, chat.chat.id).sendNow(chat.personId);
};

/** A message's words, as the person reads them. */
const wordsOf = (message: Message): string =>
  typeof message.content === "string"
    ? message.content
    : message.content
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("");

/**
 * What `messages`, a chat's transcript as its person reads it, show from
 * `question` on: each question and answer, by role and words.
 */
const saidFrom = (
  messages: readonly Message[],
  question: string
): { role: string; text: string }[] => {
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

/** What chat `chat` shows from `question` on (`saidFrom`). */
const shownFrom = async (
  chat: Awaited<ReturnType<typeof sendBesideSearch>>["chat"],
  question: string
) => saidFrom(await transcript(chat.stub, chat.chat.id), question);

/** What the chat `hosted` hosts shows from `question` on (`saidFrom`). */
const hostedFrom = async (
  hosted: HostedHarness,
  question: string
): Promise<{ role: string; text: string }[]> => {
  const shown = await hosted.harness().shown({ order: "ascending" }, 1000);
  return saidFrom(
    shown.flat().map(({ message }) => message),
    question
  );
};

/**
 * What chat `set` stands at once its turn ended on the send it held, with
 * `question` queued into it before: how many requests the model was sent,
 * whether its person still sees the question (asked, or queued), and what
 * waits in connect.
 */
const whileWaiting = async (
  set: Awaited<ReturnType<typeof sendBesideSearch>>,
  question: string
) => {
  const { person, chat, shown } = set;
  await vi.waitFor(
    () => {
      expect(shown.running).toBeFalsy();
    },
    { timeout: 20_000, interval: 20 }
  );
  const said = await shownFrom(chat, question);
  const waiting = await inboxHeld(person);
  return {
    requests: chat.provider.requests.length,
    seen: said.length > 0 || shown.queued.includes(question),
    waiting: waiting.map(({ id }) => id),
  };
};

/** Whether the model's last request carried `question`. */
const lastAsked = (
  chat: Awaited<ReturnType<typeof sendBesideSearch>>["chat"],
  question: string
): boolean =>
  JSON.stringify(chat.provider.requests.at(-1)?.body ?? "").includes(question);

describe(
  "a question queued into a turn before the change it ends on was held, expected to fail until it is answered after the decision",
  setUpTime,
  () => {
    it.fails("asks the model nothing on Send now while the change waits, which still waits, and the answer after the approval answers the question", async () => {
      const question = "And who else should get it?";
      const set = await sendBesideSearch(says("Sent to Ben, and nobody else."));
      const { chat, b } = set;
      const { change } = await roundEnds(set, question, async () => {
        // Send now, while the round that held the send still runs.
        await sendNow(chat);
      });
      const during = await whileWaiting(set, question);
      const { approving } = await approvedHeld(set, change);
      await b.release();
      await approving;
      const answer = await decidedTurnEnded(chat);

      expect({
        during,
        answer,
        after: await shownFrom(chat, question),
        asked: lastAsked(chat, question),
      }).toStrictEqual({
        during: { requests: 1, seen: true, waiting: [change.id] },
        answer: "Sent to Ben, and nobody else.",
        after: [
          { role: "user", text: question },
          { role: "assistant", text: "Sent to Ben, and nobody else." },
        ],
        asked: true,
      });
    });

    it.fails("asks the model nothing once the object wakes from a restart just after Send now, the change still waiting, and the answer after the approval answers the question", async () => {
      const question = "Copy Cleo in too?";
      const set = await sendBesideSearch(
        says("Sent to Ben. Cleo wasn't copied.")
      );
      const { chat, b } = set;
      const { change } = await roundEnds(set, question, async () => {
        await sendNow(chat);
        await restartObject(chatObjectOf(chat.stub, chat.chat.id));
      });
      // The object wakes, as its alarm wakes it.
      await runDurableObjectAlarm(chatObjectOf(chat.stub, chat.chat.id));
      const during = await whileWaiting(set, question);
      const { approving } = await approvedHeld(set, change);
      await b.release();
      await approving;
      const answer = await decidedTurnEnded(chat);

      expect({
        during,
        answer,
        after: await shownFrom(chat, question),
        asked: lastAsked(chat, question),
      }).toStrictEqual({
        during: { requests: 1, seen: true, waiting: [change.id] },
        answer: "Sent to Ben. Cleo wasn't copied.",
        after: [
          { role: "user", text: question },
          { role: "assistant", text: "Sent to Ben. Cleo wasn't copied." },
        ],
        asked: true,
      });
    });

    it.fails("keeps a question that reached pi after the change was held and before its round ended, asks the model nothing while the change waits, and answers it after the decline", async () => {
      const question = "Who else gets it?";
      const { person, mail, chat } = await setUp(
        [],
        codeStep(
          `const [sent] = await Promise.all([${send("One")}, ${heldSearch}.catch(() => null)]); return sent.pending?.id ?? null;`
        ),
        says("Not sent, as you decided. Nobody else gets it.")
      );
      // Connect's answer to the send, kept on its way back to the chat
      // until the test lets it go: connect holds the send, the chat doesn't
      // know yet.
      const answer = { open: false, waiting: false };
      const gates: HostGates = {
        env: {
          CONNECT: new Proxy(env.CONNECT, {
            get: (target, name): unknown => {
              const value: unknown = Reflect.get(target, name);
              return name === "call" && typeof value === "function"
                ? async (...args: unknown[]): Promise<unknown> => {
                    const answered: unknown = await Reflect.apply(
                      value,
                      target,
                      args
                    );
                    if (JSON.stringify(args).includes('"subject":"One"')) {
                      answer.waiting = true;
                      while (!answer.open) {
                        // oxlint-disable-next-line no-await-in-loop -- until the test lets it go
                        await scheduler.wait(20);
                      }
                    }
                    return answered;
                  }
                : value;
            },
          }),
        },
      };
      const seen = await hostedOn(chat, gates, async (hosted) => {
        const asked = await hosted.request("Send Ben the mail.");
        const running = hosted.harness().run(asked);
        await vi.waitFor(
          async () => {
            expect(answer.waiting).toBeTruthy();
            await expect(mail.holding()).resolves.toBeTruthy();
          },
          { timeout: 20_000, interval: 20 }
        );
        // The question finds the turn holding nothing yet; pi stores it
        // only once the chat kept that the send waits.
        const stored = { waiting: false };
        gates.committing = async (batches) => {
          if (!submitsUnder(batches, "queued:")) {
            return;
          }
          stored.waiting = true;
          while (!hosted.conversation.runs.heldIn(asked.turnId)) {
            // oxlint-disable-next-line no-await-in-loop -- until the hold is kept
            await scheduler.wait(20);
          }
        };
        const queued = hosted.harness().queueQuestion(asked.turnId, {
          id: crypto.randomUUID(),
          text: question,
          files: [],
        });
        await vi.waitFor(
          () => {
            expect(stored.waiting).toBeTruthy();
          },
          { timeout: 20_000, interval: 20 }
        );
        answer.open = true;
        const taken = await queued;
        // The round ends with the search.
        await mail.release();
        await running;
        await hosted.settled();
        const held = waitsOn(hosted);
        const said = await hostedFrom(hosted, question);
        const during = {
          taken,
          requests: chat.provider.requests.length,
          seen: said.length > 0 || hosted.queued().includes(question),
          waits: held !== null,
        };
        if (held === null) {
          throw new Error("Expected the send to wait");
        }
        // Declined in connect, which tells the chat; whatever turn it
        // starts goes on.
        const { person: decider } = await deciderOf(chat.personId);
        await env.CONNECT.declineAction({ person: decider, id: held });
        await hosted.harness().heldDecided(held, "declined");
        await hosted.settled();
        for (const { turnId } of hosted.followUps) {
          // oxlint-disable-next-line no-await-in-loop -- one after another
          const request = await hosted.request("");
          // oxlint-disable-next-line no-await-in-loop -- see above
          await hosted
            .harness()
            .run({ ...request, turnId, continues: { decided: true } });
        }
        await hosted.settled();
        return { during, after: await hostedFrom(hosted, question) };
      });

      expect({
        ...seen,
        asked: lastAsked(chat, question),
        waiting: await inboxHeld(person),
        sent: await mail.did(),
      }).toStrictEqual({
        during: { taken: true, requests: 1, seen: true, waits: true },
        after: [
          { role: "user", text: question },
          {
            role: "assistant",
            text: "Not sent, as you decided. Nobody else gets it.",
          },
        ],
        asked: true,
        waiting: [],
        sent: { calls: 0, sent: [] },
      });
    });
  }
);
