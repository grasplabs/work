import type { Message } from "@earendil-works/pi-ai";
import type { StorageWrite } from "@earendil-works/pi-durable";
import { agentErrors } from "@grasp-os/shared/agent";
import { waitingOf } from "@grasp-os/shared/chat";
import type {
  ChatMessage,
  ChatsApi,
  ChatStop,
  ChatWaits,
} from "@grasp-os/shared/chat";
import type { PendingAction } from "@grasp-os/shared/held-actions";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { withheldResult } from "../src/chat/assistant/agent.ts";
import type { ShownBody } from "../src/chat/messages.ts";
import {
  confirmPendingAction,
  declinePendingAction,
} from "../src/connections/held-actions/pending-actions.ts";
import { memberOf } from "../src/connections/person.ts";
import {
  askIn,
  chatObjectOf,
  pausedReply,
  chatOf,
  codeResults,
  codeStep,
  connectBefore,
  conversationIn,
  decidedHeld,
  decidedNotes,
  decidedTurnEnded,
  heldStepIn,
  model,
  readResult,
  refusingCallsOf,
  restartObject,
  says,
  serverHolds,
  setObjectEnv,
  transcript,
  turnEnded,
  waitingOne,
  waitingStep,
} from "./agent-chat.ts";
import { refusalsIn, runRecords } from "./agent-code-runs.ts";
import { requestGranted } from "./apps.ts";
import { actionsIn, followedChat, stepIn, waitsOf } from "./chat-follow.ts";
import { submitsUnder, withHostedHarness } from "./chat-harness-host.ts";
import type { HostGates, HostedHarness } from "./chat-harness-host.ts";
import { chatIn } from "./contexts.ts";
import { declineUnreachable, heldFor, inboxHeld } from "./held-in-connect.ts";
import { mockIdp } from "./idp.ts";
import { appConnection, mailWithSearch } from "./mail-connection.ts";
import type { MailAnswer } from "./mail-server.ts";
import type { ProviderReply } from "./model-provider.ts";
import { turnRecordsOf } from "./model-usage.ts";
import { outcome as settledOutcome, signedInApi } from "./sign-in.ts";
import { connectDb } from "./test-env.ts";

// A change a chat's code holds for its person parks the run that held it
// (src/chat/held/steps.ts `heldWaits`): the round ends on a task of pi's that
// sleeps on their decision, and the same run goes on once connect says
// what became of it, the agent reading it first. These tests start from
// the ways it can fail: the run goes on before the decision, or never;
// the agent reads it twice, or not at all; a stop, a restart, a deploy or
// a word lost leaves the run asleep for good or the change sent twice;
// the chat reads as working while it only waits for its person; and what
// its person sent meanwhile is lost, answered before the decision, or
// answered out of order.

const idp = mockIdp();

/** Signing people in and granting permissions can be slow on CI. */
const setUpTime = { timeout: 60_000 };

/** What a call that ran answered, whatever it was. */
const anAnswer: unknown = expect.anything();

/** How many calls reached the mail server's send (`mail.did`). */
const sentCalls = async (mail: {
  did: () => Promise<{ calls: number }>;
}): Promise<number> => {
  const { calls } = await mail.did();
  return calls;
};

/** A send of a mail to Ben, as a script calls it. */
const send = (subject: string) =>
  `tools.connectionsCall({ connection: "MAIL", action: "mail.send", input: { to: "ben@acme.test", subject: ${JSON.stringify(subject)} } })`;

/** A search the mail server answers only once the test lets it go. */
const heldSearch = `tools.connectionsCall({ connection: "MAIL", action: "mail.search", input: { query: "hold" } })`;

/** The model sends Ben one mail, its pending ID returned. */
const sendStep = codeStep(`return (await ${send("One")}).pending?.id ?? null;`);

/** A person's chat, answered by `replies`, with a mail connection. */
const setUp = async (plan: MailAnswer[], ...replies: ProviderReply[]) => {
  const person = await signedInApi(idp, "user");
  const admin = await signedInApi(idp, "admin");
  const chat = await chatOf(person.userId, ...replies);
  const mail = await appConnection(plan, mailWithSearch, {
    audience: "everyone",
  });
  await requestGranted(idp, admin, {
    subject: chat.agent,
    object: { type: "connection", connectionId: mail.id },
    actions: ["mail.send", "mail.search"],
    binding: "MAIL",
  });
  return { person, chat, mail };
};

type SetUp = Awaited<ReturnType<typeof setUp>>;

/** What the chat's person's page is shown of it as it follows it, kept as it changes. */
const followed = async (person: SetUp["person"], chatId: string) => {
  const shown: {
    queued: string[];
    running: boolean;
    stopped: ChatStop | null;
    cutOff: boolean;
    updates: number;
  } = { queued: [], running: false, stopped: null, cutOff: false, updates: 0 };
  await person.api.chats.watch(chatId, null, (update) => {
    shown.updates += 1;
    shown.queued = (update.queued ?? []).map(({ text }) => text);
    shown.running = update.running;
    shown.stopped = update.stopped;
    shown.cutOff = update.cutOff;
  });
  return shown;
};

/** The step that holds a change, by each of its calls' state as connect's record says it. */
interface StepStates {
  step: string;
  states: (string | undefined)[];
}

/** The step `waits` holds, by its calls' states (`StepStates`); none for none. */
const stepStatesOf = (waits: ChatWaits): StepStates | null => {
  const read = waitingOf(waits, "step");
  const [step] = "found" in read ? read.found : [];
  return step === undefined
    ? null
    : { step: step.step, states: step.calls.map(({ state }) => state) };
};

/**
 * The chat's person's page as it follows it: every message it was sent,
 * and the step its last read of what waits held, by each call's state.
 */
const pageOf = async (person: SetUp["person"], chatId: string) => {
  const page: {
    messages: ChatMessage[];
    step: StepStates | null;
  } = { messages: [], step: null };
  await person.api.chats.watch(chatId, null, (update) => {
    page.messages.push(...update.messages);
    if (update.waits !== undefined) {
      page.step = stepStatesOf(update.waits);
    }
  });
  return page;
};

/**
 * The person's own messages chat `chatId` shows them, oldest first, once
 * it shows `count`: their words, whether each says it wasn't answered,
 * and the names of the files it carried.
 */
const askedShown = async (
  person: SetUp["person"],
  chatId: string,
  count: number
): Promise<{ text: string; unanswered: boolean; files: string[] }[]> => {
  const page = await pageOf(person, chatId);
  const asked = () =>
    page.messages.flatMap((message) =>
      message.role === "user" || message.role === "unanswered"
        ? [
            {
              text: message.text,
              unanswered: message.role === "unanswered",
              files: (message.files ?? []).map(({ name }) => name),
            },
          ]
        : []
    );
  await vi.waitFor(
    () => {
      expect(asked()).toHaveLength(count);
    },
    { timeout: 20_000, interval: 20 }
  );
  return asked();
};

/** A turn's guard read as ever: nothing stops the turn. */
const readable = async (): Promise<void> => {
  await Promise.resolve();
};

/** A turn's guard that can't be read, as when what it checks is out of reach. */
const unchecked = async (): Promise<void> => {
  await Promise.resolve();
  throw agentErrors.create("agent.turn_unchecked");
};

/** Whether `batches` withdraw a question queued into a turn, as a stop does. */
const withdrawsQueued = (batches: readonly (readonly StorageWrite[])[]) =>
  batches.some((writes) =>
    writes.some(
      (write) =>
        write.type === "submission" &&
        write.value.requestId?.startsWith("queued:") === true &&
        write.value.status === "unanswered" &&
        write.value.reason === "aborted"
    )
  );

/**
 * Whether `chatId`'s person's list shows it working (chat/workspace.ts
 * `running:<chat>`).
 */
const listedRunning = async (chat: SetUp["chat"]): Promise<boolean> =>
  (await runInDurableObject(chat.stub, (_instance, state) =>
    state.storage.kv.get(`running:${chat.chat.id}`)
  )) === true;

/** How many rows `sql`, a count, finds in the object `hosted` hosts its Harness in. */
const rowsIn = (
  hosted: HostedHarness,
  sql: string,
  ...values: string[]
): number => hosted.sql.exec<{ rows: number }>(sql, ...values).one().rows;

/** Runs `run` on a Harness the test hosts in `chat`'s object, with `gates`. */
const hostedOn = async <T>(
  chat: SetUp["chat"],
  gates: HostGates,
  run: (hosted: HostedHarness) => Promise<T>
): Promise<T> =>
  await withHostedHarness(
    chatObjectOf(chat.stub, chat.chat.id),
    chat.personId,
    gates,
    run
  );

/** The write the chat waits on, by its ID; none for none. */
const waitsOn = (hosted: HostedHarness): string | null =>
  hosted.conversation.write.get()?.id ?? null;

/**
 * The task that waits on a held write in the chat `hosted` hosts, as pi
 * keeps it (chat/held/steps.ts `grasp.held-waits`): its state and checkpoint.
 */
const waitTaskIn = (hosted: HostedHarness) =>
  hosted.sql
    .exec<{ status: string; phase: string | null; key: number | null }>(
      "SELECT json_extract(record, '$.state.status') AS status, json_extract(record, '$.state.checkpoint.phase') AS phase, json_extract(record, '$.state.checkpoint.key') AS key FROM pi_tasks WHERE json_extract(record, '$.kind') = 'grasp.held-waits' ORDER BY id"
    )
    .toArray()
    .map((row) => ({ ...row }));

/**
 * Waits until the task that waits on a held write in the chat `hosted`
 * hosts sleeps on its person's decision, as pi keeps it, and the chat
 * showed its turn as not working.
 */
const asleepNow = async (hosted: HostedHarness): Promise<void> => {
  await vi.waitFor(
    () => {
      expect({
        task: waitTaskIn(hosted).map(({ status }) => status),
        running: hosted.running(),
      }).toStrictEqual({ task: ["sleeping"], running: false });
    },
    { timeout: 20_000, interval: 20 }
  );
};

/**
 * How long the chat `hosted` hosts kept its turn as waiting on its person
 * (`TurnRecord.waitedMs`), and when the task that waited on its held write
 * was stamped running and ended (`startedAt`, `endedAt`): each as pi keeps
 * it, by pi's clock.
 */
const waitedIn = (hosted: HostedHarness) => {
  const { startedAt, endedAt } = hosted.sql
    .exec<{ startedAt: number | null; endedAt: number | null }>(
      "SELECT json_extract(record, '$.startedAt') AS startedAt, json_extract(record, '$.endedAt') AS endedAt FROM pi_tasks WHERE json_extract(record, '$.kind') = 'grasp.held-waits'"
    )
    .one();
  return {
    kept: hosted.sql
      .exec<{ waitedMs: number }>(
        "SELECT json_extract(r.content, '$.waitedMs') AS waitedMs FROM pi_documents d JOIN pi_document_revisions r ON r.document_id = d.id WHERE d.kind = '\"grasp.turn\"' ORDER BY r.seq DESC LIMIT 1"
      )
      .one().waitedMs,
    startedAt,
    endedAt,
  };
};

/**
 * Asks `chat` to send Ben the mail on a Harness the test hosts, until its
 * run waits on its person: the step that waits, and the change as connect
 * holds it, read once the Harness is closed again (the person's own calls
 * can't reach connect from within the chat's object). The run stays
 * parked: a Harness the next test opens takes it up again.
 */
const heldOnHost = async (person: SetUp["person"], chat: SetUp["chat"]) => {
  const step = await hostedOn(chat, {}, async (hosted) => {
    void (async () => {
      try {
        await hosted.harness().run(await hosted.request("Send Ben the mail."));
      } catch {
        // Ends with the Harness, as the run waits on.
      }
    })();
    await hosted.parkedNow();
    return hosted.harness().heldStep();
  });
  // As connect holds it: the Inbox would open the chat's own Harness.
  const [held] = await heldFor(person, "grasp");
  if (held === undefined || step === null) {
    throw new Error("Expected a held change");
  }
  return { step: step.step, held };
};

/** The person `personId` as connect knows them, and as core does. */
const deciderOf = async (personId: string) => {
  const decider = await memberOf(env, personId);
  if (decider === null) {
    throw new Error(`${personId} is no member`);
  }
  return decider;
};

/**
 * Core as it reaches the chat's Workspace, which refuses to be told what
 * became of a held change (`Workspace.heldDecided`): the word lost on its
 * way. Everything else as it is.
 */
const untold: Env = new Proxy(env, {
  get: (target, name): unknown =>
    name === "WORKSPACES"
      ? refusingCallsOf(target.WORKSPACES, "heldDecided")
      : Reflect.get(target, name),
});

/**
 * Has its person decide `held` as the Inbox does (`confirmPendingAction`,
 * `declinePendingAction`), the chat's word of it lost on its way
 * (`untold`). Approved, with the input shown, or declined.
 */
const decidedUntold = async (
  personId: string,
  held: PendingAction,
  approve: boolean
): Promise<void> => {
  const { identity } = await deciderOf(personId);
  await (approve
    ? confirmPendingAction(untold, identity, held.id, held.inputHash)
    : declinePendingAction(untold, identity, held.id));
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

/** Whether `batches` end the task that waits on a held write, aborted (a stop). */
const abortsTheWait = (batches: readonly (readonly StorageWrite[])[]) =>
  batches.some((writes) =>
    writes.some(
      (write) =>
        write.type === "task" &&
        write.value.kind === "grasp.held-waits" &&
        write.value.state.status === "terminal" &&
        write.value.state.outcome.status === "aborted"
    )
  );

/** Whether `batches` put the task that waits on a held write to sleep. */
const sleepsTheWait = (batches: readonly (readonly StorageWrite[])[]) =>
  batches.some((writes) =>
    writes.some(
      (write) =>
        write.type === "task" &&
        write.value.kind === "grasp.held-waits" &&
        write.value.state.status === "sleeping"
    )
  );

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
  messages: readonly ShownBody[],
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

/** Declines the step the chat waits on, and waits for its run to end. */
const declined = async (person: SetUp["person"], chat: SetUp["chat"]) => {
  const { held } = await waitingStep(person, chat.chat.id, 1);
  await person.api.chats.decide(
    chat.chat.id,
    held.map(({ id }) => ({ id, decision: "decline" as const }))
  );
  return await decidedTurnEnded(chat);
};

describe(
  "a run that waits on its person for a change its code held",
  setUpTime,
  () => {
    it("waits in the round that held it, no other call of that round running, and goes on in the same turn once its person declines it", async () => {
      const held = sendStep;
      const after = codeStep("return 'ran';");
      const { person, mail, chat } = await setUp(
        [],
        // One response with both calls: the send, then another script.
        {
          ...held,
          toolCalls: [...(held.toolCalls ?? []), ...(after.toolCalls ?? [])],
        },
        says("Not sent, as you decided.")
      );

      const asked = await chat.ask("Send Ben the mail, then go on.");
      const results = await codeResults(chat.stub, chat.chat.id);
      const messages = await transcript(chat.stub, chat.chat.id);
      const listed = await inboxHeld(person);
      const during = {
        last: messages.at(-1)?.role,
        requests: chat.provider.requests.length,
        waiting: listed.map(({ action }) => action),
      };
      const answer = await declined(person, chat);
      const turns = await turnRecordsOf(chat.chat.id, 1);

      expect({
        outcome: asked.outcome,
        // The second script never ran: refused, and the run asked the model
        // nothing more while the change waited.
        second: {
          isError: results[1]?.isError,
          refused: results[1]?.text.includes("Not run") ?? false,
        },
        during,
        answer,
        notes: decidedNotes(chat.provider).length,
        // One turn: the one that held it went on.
        turns: turns.length,
        requests: chat.provider.requests.length,
        sent: await mail.did(),
      }).toStrictEqual({
        outcome: "waiting",
        second: { isError: true, refused: true },
        during: { last: "toolResult", requests: 1, waiting: ["mail.send"] },
        answer: "Not sent, as you decided.",
        notes: 1,
        turns: 1,
        requests: 2,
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
        (async () => {
          try {
            await person.api.pendingActions.confirm(held.id, held.inputHash);
            return "ok";
          } catch (error) {
            return error instanceof Error ? error.message : String(error);
          }
        })(),
      ]);
      const answer = await decidedTurnEnded(chat);
      const shownStep = await heldStepIn(
        chatObjectOf(chat.stub, chat.chat.id),
        chat.personId
      );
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
        step: shownStep?.calls.map(({ id, state }) => ({ id, state })),
      }).toStrictEqual({
        outcome: "waiting",
        took: 1,
        answer: "Sent.",
        held: [{ id: held.id, action: "mail.send", output: anAnswer }],
        notes: 1,
        sent: 1,
        waiting: [],
        // Shown as decided until its person's next question.
        step: [{ id: held.id, state: "done" }],
      });
    });

    it("is decided from its card though the chat can't be asked after it then", async () => {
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

    it.each([
      ["approves", "approve", "Sent.", 1],
      ["declines", "decline", "Not sent.", 0],
    ] as const)(
      "answers what its person sent while it waited once they %s it: the decision first, then each message in the order sent, after the agent read the decision once, from the same run",
      async (_, decision, said, sent) => {
        const first = "Can Cleo have a copy?";
        const second = "And thanks!";
        const { person, mail, chat } = await setUp(
          [],
          sendStep,
          says(said),
          says("Cleo can have a copy too."),
          says("You're welcome.")
        );
        const shown = await followed(person, chat.chat.id);
        const asked = await chat.ask("Send Ben the mail.");
        // Both sent while the run waits: queued by pi, answered by nothing yet.
        await person.api.chats.send(chat.chat.id, { text: first, model });
        await person.api.chats.send(chat.chat.id, { text: second, model });
        await vi.waitFor(() => {
          expect(shown.queued).toStrictEqual([first, second]);
        });
        const during = {
          requests: chat.provider.requests.length,
          running: shown.running,
          listed: await listedRunning(chat),
        };
        const held = await waitingOne(person, chat.chat.id);
        await person.api.chats.decide(chat.chat.id, [
          decision === "approve"
            ? { id: held.id, decision, inputHash: held.inputHash }
            : { id: held.id, decision },
        ]);
        const answer = await decidedTurnEnded(chat);
        const bodies = chat.provider.requests.map(({ body }) =>
          JSON.stringify(body)
        );
        const turns = await turnRecordsOf(chat.chat.id, 1);

        expect({
          outcome: asked.outcome,
          during,
          answer,
          after: saidFrom(await transcript(chat.stub, chat.chat.id), first),
          // The decision read once, and answered on its own, before either
          // message was asked.
          notes: decidedNotes(chat.provider).length,
          decisionFirst:
            bodies[1]?.includes("<decided") === true &&
            !bodies[1]?.includes(first),
          // Each message asked once the one before it was answered.
          inOrder: [
            (bodies[2]?.indexOf(said) ?? -1) > -1 &&
              (bodies[2]?.indexOf(said) ?? -1) <
                (bodies[2]?.indexOf(first) ?? -1) &&
              bodies[2]?.includes(second) === false,
            bodies[3]?.includes(second) === true,
          ],
          turns: turns.length,
          sent: await sentCalls(mail),
        }).toStrictEqual({
          outcome: "waiting",
          during: { requests: 1, running: false, listed: false },
          answer: "You're welcome.",
          after: [
            { role: "user", text: first },
            { role: "assistant", text: "Cleo can have a copy too." },
            { role: "user", text: second },
            { role: "assistant", text: "You're welcome." },
          ],
          notes: 1,
          decisionFirst: true,
          inOrder: [true, true],
          turns: 1,
          sent,
        });
      }
    );

    it.each([
      ["asks it after the one queued before", false],
      ["on Send now, stops the answer and asks each in the order sent", true],
    ] as const)(
      "takes a message its person sends while the decision is being answered, with one sent while it waited still queued: %s",
      async (_, now) => {
        const [first, second] = ["Can Cleo have a copy?", "And thanks!"];
        // The decision's answer, stopped mid-stream until let go.
        const answering = Promise.withResolvers<null>();
        const go = Promise.withResolvers<null>();
        const { person, mail, chat } = await setUp(
          [],
          sendStep,
          {
            ...says("Sent to Ben."),
            pause: {
              at: 4,
              until: go.promise,
              reached: () => {
                answering.resolve(null);
              },
            },
          },
          says("Cleo can have a copy too."),
          says("You're welcome.")
        );
        const shown = await followed(person, chat.chat.id);
        await chat.ask("Send Ben the mail.");
        await person.api.chats.send(chat.chat.id, { text: first, model });
        await vi.waitFor(() => {
          expect(shown.queued).toStrictEqual([first]);
        });
        const held = await waitingOne(person, chat.chat.id);
        await person.api.chats.decide(chat.chat.id, [
          { id: held.id, decision: "approve", inputHash: held.inputHash },
        ]);
        await answering.promise;
        await person.api.chats.send(chat.chat.id, { text: second, model });
        await vi.waitFor(() => {
          expect(shown.queued).toStrictEqual([first, second]);
        });
        if (now) {
          await chatObjectOf(chat.stub, chat.chat.id).sendNow(chat.personId);
        }
        go.resolve(null);
        const answer = await decidedTurnEnded(chat);
        const bodies = chat.provider.requests.map(({ body }) =>
          JSON.stringify(body)
        );

        expect({
          answer,
          // The decision first, on its own, then each message once the
          // one before it was answered.
          asked: bodies
            .slice(1)
            .map((body) => [
              body.includes("<decided"),
              body.includes(first),
              body.includes(second),
            ]),
          said: saidFrom(
            await transcript(chat.stub, chat.chat.id),
            "Send Ben the mail."
          ).filter(({ text }) => text !== ""),
          sent: await sentCalls(mail),
        }).toStrictEqual({
          answer: "You're welcome.",
          asked: [
            [true, false, false],
            [true, true, false],
            [true, true, true],
          ],
          said: [
            { role: "user", text: "Send Ben the mail." },
            // Send now stopped the decision's answer before it ended.
            ...(now ? [] : [{ role: "assistant", text: "Sent to Ben." }]),
            { role: "user", text: first },
            { role: "assistant", text: "Cleo can have a copy too." },
            { role: "user", text: second },
            { role: "assistant", text: "You're welcome." },
          ],
          sent: 1,
        });
      }
    );

    it("does nothing on Send now while it waits: the change still waits, the run still parked, and what was queued is answered after the decision", async () => {
      const question = "Copy Cleo in too?";
      const { person, chat } = await setUp(
        [],
        sendStep,
        says("Sent to Ben."),
        says("Cleo wasn't copied.")
      );
      const shown = await followed(person, chat.chat.id);
      await chat.ask("Send Ben the mail.");
      await person.api.chats.send(chat.chat.id, { text: question, model });
      await vi.waitFor(() => {
        expect(shown.queued).toStrictEqual([question]);
      });
      await chatObjectOf(chat.stub, chat.chat.id).sendNow(chat.personId);
      const held = await waitingOne(person, chat.chat.id);
      const listed = await inboxHeld(person);
      const step = await heldStepIn(
        chatObjectOf(chat.stub, chat.chat.id),
        chat.personId
      );
      const during = {
        requests: chat.provider.requests.length,
        queued: shown.queued,
        waiting: listed.map(({ id }) => id),
        step: step?.calls.map(({ id }) => id),
      };
      await person.api.chats.decide(chat.chat.id, [
        { id: held.id, decision: "approve", inputHash: held.inputHash },
      ]);
      const answer = await decidedTurnEnded(chat);

      expect({
        during,
        answer,
        after: saidFrom(await transcript(chat.stub, chat.chat.id), question),
      }).toStrictEqual({
        during: {
          requests: 1,
          queued: [question],
          waiting: [held.id],
          step: [held.id],
        },
        answer: "Cleo wasn't copied.",
        after: [
          { role: "user", text: question },
          { role: "assistant", text: "Cleo wasn't copied." },
        ],
      });
    });

    it("is waited on through an eviction of its object, which wakes for the decision and goes on", async () => {
      const { person, mail, chat } = await setUp([], sendStep, says("Sent."));
      await chat.ask("Send Ben the mail.");
      const held = await waitingOne(person, chat.chat.id);
      await restartObject(chatObjectOf(chat.stub, chat.chat.id));
      // Decided in the Inbox, which tells the chat's object: it wakes.
      await person.api.pendingActions.confirm(held.id, held.inputHash);
      const answer = await decidedTurnEnded(chat);

      const turns = await turnRecordsOf(chat.chat.id, 1);

      expect({
        answer,

        notes: decidedNotes(chat.provider).length,

        sent: await sentCalls(mail),

        turns: turns.length,
      }).toStrictEqual({ answer: "Sent.", notes: 1, sent: 1, turns: 1 });
    });

    it("answers what its person sent while it waited after the decision though its object restarted with it queued: once, in the same turn", async () => {
      const question = "Can Cleo have a copy?";
      const { person, mail, chat } = await setUp(
        [],
        sendStep,
        says("Sent."),
        says("Cleo can have a copy too.")
      );
      const shown = await followed(person, chat.chat.id);
      await chat.ask("Send Ben the mail.");
      await person.api.chats.send(chat.chat.id, { text: question, model });
      await vi.waitFor(() => {
        expect(shown.queued).toStrictEqual([question]);
      });
      const held = await waitingOne(person, chat.chat.id);
      await restartObject(chatObjectOf(chat.stub, chat.chat.id));
      await person.api.pendingActions.confirm(held.id, held.inputHash);
      const answer = await decidedTurnEnded(chat);
      const bodies = chat.provider.requests.map(({ body }) =>
        JSON.stringify(body)
      );
      const turns = await turnRecordsOf(chat.chat.id, 1);

      expect({
        answer,
        after: saidFrom(await transcript(chat.stub, chat.chat.id), question),
        decisionFirst: bodies[1]?.includes(question) === false,
        requests: bodies.length,
        turns: turns.length,
        sent: await sentCalls(mail),
      }).toStrictEqual({
        answer: "Cleo can have a copy too.",
        after: [
          { role: "user", text: question },
          { role: "assistant", text: "Cleo can have a copy too." },
        ],
        decisionFirst: true,
        requests: 3,
        turns: 1,
        sent: 1,
      });
    });

    it("keeps what its person sent while it waited in the chat as not answered on their Stop, in order, once, never asked, handing nothing back: the change is declined, nothing sent", async () => {
      const first = "Can Cleo have a copy?";
      const second = "And thanks!";
      const { person, mail, chat } = await setUp([], sendStep, says("Never."));
      const shown = await followed(person, chat.chat.id);
      await chat.ask("Send Ben the mail.");
      await person.api.chats.send(chat.chat.id, { text: first, model });
      await person.api.chats.send(chat.chat.id, { text: second, model });
      await vi.waitFor(() => {
        expect(shown.queued).toStrictEqual([first, second]);
      });
      const stopped = await person.api.chats.cancel(chat.chat.id);
      await vi.waitFor(async () => {
        expect(shown.queued).toStrictEqual([]);
        await expect(heldFor(person, "grasp")).resolves.toStrictEqual([]);
      });

      expect({
        stopped,
        kept: await askedShown(person, chat.chat.id, 3),
        requests: chat.provider.requests.length,
        waiting: await heldFor(person, "grasp"),
        sent: await sentCalls(mail),
      }).toStrictEqual({
        stopped: true,
        kept: [
          { text: "Send Ben the mail.", unanswered: false, files: [] },
          { text: first, unanswered: true, files: [] },
          { text: second, unanswered: true, files: [] },
        ],
        requests: 1,
        waiting: [],
        sent: 0,
      });
    });

    it.each([
      ["approves it and it is sent", "approve", ["sent"], "done"],
      [
        "approves it and its outcome is unknown",
        "approve",
        ["lost"],
        "unknown",
      ],
      ["declines it", "decline", [], "declined"],
    ] as const)(
      "shows its person's page the step that holds it as waiting for the whole wait, the step's result kept as it was held; once its person %s, as connect's record says, until their next question",
      async (_, decision, plan, state) => {
        const { person, chat } = await setUp(
          [...plan],
          sendStep,
          says("Done."),
          says("You're welcome.")
        );
        const page = await pageOf(person, chat.chat.id);
        await chat.ask("Send Ben the mail.");
        const held = await waitingOne(person, chat.chat.id);
        await vi.waitFor(() => {
          expect(page.step?.states).toStrictEqual(["waiting"]);
        });
        const step = page.step?.step;
        const waiting = {
          step: page.step,
          result: page.messages.some(
            (message) => message.role === "result" && message.callId === step
          ),
        };
        await person.api.chats.decide(chat.chat.id, [
          decision === "approve"
            ? { id: held.id, decision, inputHash: held.inputHash }
            : { id: held.id, decision },
        ]);
        await decidedTurnEnded(chat);
        // As a page opened now reads it, and the page that pressed once
        // it hears the same.
        const reloaded = stepStatesOf(
          await waitsOf(person.api.chats, chat.chat.id)
        );
        await vi.waitFor(
          () => {
            expect(page.step).toStrictEqual(reloaded);
          },
          { timeout: 10_000, interval: 20 }
        );
        await chat.ask("Thanks!");
        await vi.waitFor(
          () => {
            expect(page.step).toBeNull();
          },
          { timeout: 10_000, interval: 20 }
        );

        expect({ waiting, reloaded }).toStrictEqual({
          waiting: { step: { step, states: ["waiting"] }, result: true },
          reloaded: { step, states: [state] },
        });
      }
    );
  }
);

/**
 * What became of the one change `person`'s chat held, once its turn
 * ended: whether the Inbox lists it, how its approval is answered, what
 * connect still holds, and what was sent.
 */
const afterItsTurn = async (
  person: SetUp["person"],
  mail: SetUp["mail"],
  id: string,
  inputHash: string
) => {
  const listed = await inboxHeld(person);
  const approved = await settledOutcome(
    person.api.pendingActions.confirm(id, inputHash)
  );
  const held = await heldFor(person, "grasp");
  return {
    listed: listed.map((action) => action.id),
    approved,
    held: held.map((action) => action.id),
    sent: await sentCalls(mail),
  };
};

/** A change no turn of its chat waits on any more: declined, never sent. */
const declinedForGood = {
  listed: [],
  approved: "connect.pending_not_found",
  held: [],
  sent: 0,
};

/** How often `part` stands in `body`, a request's JSON. */
const timesIn = (body: string, part: string): number =>
  body.split(JSON.stringify(part).slice(1, -1)).length - 1;

describe("the card of a change a page is sent", setUpTime, () => {
  it("comes with what connect holds of it, however long connect takes, and holds nothing else back", async () => {
    const { person, chat } = await setUp([], sendStep, says("Sent."));
    const object = chatObjectOf(chat.stub, chat.chat.id);
    const gate = { open: false };
    const restore = await setObjectEnv(object, {
      CONNECT: connectBefore("listPendingActions", async () => {
        while (!gate.open) {
          // oxlint-disable-next-line no-await-in-loop -- until the test lets it go
          await scheduler.wait(10);
        }
      }),
    });
    onTestFinished(async () => {
      gate.open = true;
      await restore();
    });
    await chat.ask("Send Ben the mail.");
    const page = await followedChat(object, person.userId);
    const sent = () => page.frames.flatMap(({ waits }) => waits ?? []);
    // The rest goes out without it, once it was waited for a while.
    await vi.waitFor(
      () => {
        expect(sent().at(-1)?.refused).toStrictEqual([
          { kind: "step", stop: null },
          { kind: "action", stop: null },
        ]);
      },
      { timeout: 30_000, interval: 50 }
    );
    gate.open = true;
    await vi.waitFor(
      () => {
        expect(sent().at(-1)?.refused).toStrictEqual([]);
      },
      { timeout: 30_000, interval: 50 }
    );

    expect(
      sent().map((waits) => [
        stepIn(waits)?.calls.length ?? 0,
        actionsIn(waits).length,
      ])
    ).toStrictEqual([
      [0, 0],
      [1, 1],
    ]);
  });
});

describe("a run parked on its person, on the chat's Harness", setUpTime, () => {
  it("reads as waiting for its person, not working, for the whole wait: its watchdog lets it wait, and its record leaves the wait out", async () => {
    const { chat } = await setUp([], sendStep, says("Sent."));
    const seen = await hostedOn(
      chat,
      // Its watchdog stops any turn that committed nothing for 1 ms.
      { env: { CHAT_TURN_IDLE_MS: "1" } },
      async (hosted) => {
        const asked = await hosted.request("Send Ben the mail.");
        const running = hosted.harness().run(asked);
        await hosted.parkedNow();
        await asleepNow(hosted);
        // The object's alarm, as its heartbeat checks the turn.
        hosted.harness().resume();
        const during = {
          running: hosted.running(),
          parked: hosted.parked().length,
          waits: hosted.harness().waitsOnPerson(),
          task: waitTaskIn(hosted),
        };
        const id = waitsOn(hosted);
        const { person: decider } = await deciderOf(chat.personId);
        const held =
          id === null
            ? null
            : await env.CONNECT.pendingAction({ person: decider, id });
        if (id === null || held === null) {
          throw new Error("Expected a held change");
        }
        await decidedUntold(chat.personId, held, true);
        // By the object's clock, which pi's reads too.
        const decidedAt = Date.now();
        await hosted.harness().heldDecided(id, "confirmed");
        const end = await running;
        await hosted.settled();
        return {
          during,
          end: end.outcome,
          answer: end.answer,
          waited: { ...waitedIn(hosted), decidedAt },
          running: hosted.running(),
        };
      }
    );

    const { waited, ...rest } = seen;
    const { kept, startedAt, endedAt, decidedAt } = waited;
    expect({
      ...rest,
      // Its record's time leaves out the wait: from the task's start until
      // it heard the decision, read as it ended, never past its end.
      waited:
        startedAt !== null &&
        endedAt !== null &&
        startedAt + kept >= decidedAt &&
        startedAt + kept <= endedAt,
    }).toStrictEqual({
      during: {
        running: false,
        parked: 1,
        waits: true,
        task: [{ status: "sleeping", phase: "hear", key: 1 }],
      },
      end: "answered",
      answer: "Sent.",
      waited: true,
      running: false,
    });
  });

  it("sleeps until its day's end as connect keeps it, its object armed for then, and ends it as expired once past it", async () => {
    const { mail, chat } = await setUp(
      [],
      codeStep(
        `const [sent] = await Promise.all([${send("One")}, ${heldSearch}.catch(() => null)]); return sent.pending?.id ?? null;`
      ),
      says("It ended with the day: not sent.")
    );
    const dayEnds = Date.now() + 24 * 60 * 60_000;
    const seen = await hostedOn(chat, {}, async (hosted) => {
      const running = hosted
        .harness()
        .run(await hosted.request("Send Ben the mail."));
      // Held, the round still under way at the search: its day's end set
      // as a chat app's is.
      await vi.waitFor(
        async () => {
          await expect(mail.holding()).resolves.toBeTruthy();
          expect(waitsOn(hosted)).not.toBeNull();
        },
        { timeout: 20_000, interval: 20 }
      );
      const id = waitsOn(hosted) ?? "";
      await connectDb()
        .prepare("UPDATE pending_actions SET ends_at = ? WHERE id = ?")
        .bind(dayEnds, id)
        .run();
      await mail.release();
      await hosted.parkedNow();
      await asleepNow(hosted);
      const { until } = hosted.sql
        .exec<{ until: number | null }>(
          "SELECT json_extract(record, '$.state.until') AS until FROM pi_tasks WHERE json_extract(record, '$.kind') = 'grasp.held-waits'"
        )
        .one();
      // Its object armed for the wake pi stored.
      await vi.waitFor(
        () => {
          expect(hosted.armed()?.at).toBe(until);
        },
        { timeout: 20_000, interval: 20 }
      );
      const parked = { until, armed: hosted.armed()?.at };
      // Its day over: connect confirms it no more, its clock not yet
      // having dropped it. Asked after it, as its wake at that time asks.
      await connectDb()
        .prepare("UPDATE pending_actions SET ends_at = ? WHERE id = ?")
        .bind(Date.now() - 1, id)
        .run();
      await hosted.harness().askAfterHeld();
      const end = await running;
      await hosted.settled();
      return { id, parked, answer: end.answer, waits: waitsOn(hosted) };
    });

    expect({
      ...seen,
      heard: decidedHeld(chat.provider),
      sent: await sentCalls(mail),
    }).toStrictEqual({
      id: seen.id,
      parked: { until: dayEnds, armed: dayEnds },
      answer: "It ended with the day: not sent.",
      waits: null,
      heard: [
        {
          id: seen.id,
          action: "mail.send",
          notRun:
            "it waited past the end of the company's day, so it ended: ask for it afresh, with today's values, if it is still wanted",
        },
      ],
      sent: 0,
    });
  });

  it("stops a restored agent setup through the harness and declines its pending write", async () => {
    const { person, mail, chat } = await setUp([], sendStep, says("Sent."));
    const { held } = await heldOnHost(person, chat);
    // Seed the saved question as a pre-retirement setup, with pi parked
    // mid-turn. No new request may be made as the object opens again.
    await runInDurableObject(
      chatObjectOf(chat.stub, chat.chat.id),
      (_, state) => {
        state.storage.sql.exec(`UPDATE pi_document_revisions
        SET content=json_set(content,'$.request',json_set(json_extract(content,'$.request'),'$.question.make',json('{"kind":"agent","toolClasses":[]}')) || '')
        WHERE document_id IN (SELECT id FROM pi_documents WHERE kind='"grasp.turn"') AND json_type(content,'$.request')='text'`);
      }
    );
    const before = chat.provider.requests.length;
    const records = await hostedOn(chat, {}, async (hosted) => {
      await hosted.settled();
      return hosted.records().map(({ outcome }) => outcome);
    });
    expect({
      records,
      requests: chat.provider.requests.length,
      ...(await afterItsTurn(person, mail, held.id, held.inputHash)),
    }).toStrictEqual({
      records: ["cancelled"],
      requests: before,
      ...declinedForGood,
    });
  });

  it("takes the decision up after a deploy: opened again with its extensions installed anew, the task still asleep at its checkpoint, it wakes and goes on once", async () => {
    const { person, mail, chat } = await setUp([], sendStep, says("Sent."));
    const { held } = await heldOnHost(person, chat);
    const seen = await hostedOn(chat, {}, async (hosted) => {
      // Opened again, as after a deploy: the code installed now decides.
      const before = waitTaskIn(hosted);
      await hosted.reopen();
      const reopened = {
        task: waitTaskIn(hosted),
        waits: hosted.harness().waitsOnPerson(),
        step: hosted
          .harness()
          .heldStep()
          ?.calls.map(({ id }) => id),
      };
      await decidedUntold(chat.personId, held, true);
      await hosted.harness().heldDecided(held.id, "confirmed");
      await hosted.settled();
      return {
        before,
        reopened,
        task: waitTaskIn(hosted),
        waits: waitsOn(hosted),
        notes: hosted.decidedNotes(),
        active: hosted.harness().activeTurn(),
      };
    });

    expect({ ...seen, sent: await sentCalls(mail) }).toStrictEqual({
      before: [{ status: "sleeping", phase: "hear", key: 1 }],
      reopened: {
        task: [{ status: "sleeping", phase: "hear", key: 1 }],
        waits: true,
        step: [held.id],
      },
      task: [{ status: "terminal", phase: null, key: null }],
      waits: null,
      notes: 1,
      active: undefined,
      sent: 1,
    });
  });

  it("goes on once with a decision told after the task, woken before, read connect still waiting and before it sleeps again", async () => {
    const { person, mail, chat } = await setUp([], sendStep, says("Sent."));
    const { held } = await heldOnHost(person, chat);
    // The task's read of the change, answered and held until the test lets
    // it go: what it read is stale by then.
    const read = { reached: false, go: Promise.withResolvers<null>() };
    const seen = await hostedOn(
      chat,
      {
        env: {
          CONNECT: new Proxy(env.CONNECT, {
            get: (target, name): unknown => {
              const value: unknown = Reflect.get(target, name);
              return name === "heldCall" && typeof value === "function"
                ? async (...args: unknown[]): Promise<unknown> => {
                    const answer: unknown = await Reflect.apply(
                      value,
                      target,
                      args
                    );
                    if (!read.reached) {
                      read.reached = true;
                      await read.go.promise;
                    }
                    return answer;
                  }
                : value;
            },
          }),
        },
      },
      async (hosted) => {
        // The object opens and asks after the change: the task wakes, and
        // reads connect, which says it still waits.
        await vi.waitFor(
          () => {
            expect(read.reached).toBeTruthy();
          },
          { timeout: 20_000, interval: 10 }
        );
        const asking = waitTaskIn(hosted);
        await decidedUntold(chat.personId, held, true);
        await hosted.harness().heldDecided(held.id, "confirmed");
        read.go.resolve(null);
        await hosted.settled();
        await vi.waitFor(
          () => {
            expect(waitsOn(hosted)).toBeNull();
          },
          { timeout: 20_000, interval: 20 }
        );
        await hosted.settled();
        return {
          asking,
          task: waitTaskIn(hosted),
          notes: hosted.decidedNotes(),
          heard: decidedHeld(chat.provider),
        };
      }
    );

    expect({ ...seen, sent: await sentCalls(mail) }).toStrictEqual({
      // Woken once already: it sleeps on its second key next.
      asking: [{ status: "running", phase: "hear", key: 1 }],
      task: [{ status: "terminal", phase: null, key: null }],
      notes: 1,
      // What it read after its second sleep woke at once: it was sent.
      heard: [expect.objectContaining({ id: held.id, action: "mail.send" })],
      sent: 1,
    });
  });

  it("waits on its person after a restart the moment pi stored the task that waits, before it ran: shown as waiting, and on approval goes on once", async () => {
    const { mail, chat } = await setUp([], sendStep, says("Sent."));
    let cut = false;
    const gates: HostGates = {
      // The object restarts just as the task that waits is stored.
      stored: (batches) => {
        if (
          !cut &&
          batches.some((writes) =>
            writes.some(
              (write) =>
                write.type === "task" &&
                write.value.kind === "grasp.held-waits" &&
                write.value.state.status === "pending"
            )
          )
        ) {
          cut = true;
          throw new Error("The object restarted");
        }
      },
    };
    const seen = await hostedOn(chat, gates, async (hosted) => {
      const asked = await hosted.request("Send Ben the mail.");
      void (async () => {
        try {
          await hosted.harness().run(asked);
        } catch {
          // Ends with the Harness the restart closed.
        }
      })();
      await vi.waitFor(
        () => {
          expect(cut).toBeTruthy();
        },
        { timeout: 20_000, interval: 20 }
      );
      await hosted.reopen();
      // Asked for again, as its Workspace does after a call that broke.
      const running = hosted.harness().run(asked);
      await hosted.parkedNow();
      const reopened = {
        waits: hosted.harness().waitsOnPerson(),
        step: hosted
          .harness()
          .heldStep()
          ?.calls.map(({ id }) => id),
      };
      const id = waitsOn(hosted);
      const { person: decider } = await deciderOf(chat.personId);
      const held =
        id === null
          ? null
          : await env.CONNECT.pendingAction({ person: decider, id });
      if (held === null) {
        throw new Error("Expected a held change");
      }
      await decidedUntold(chat.personId, held, true);
      await hosted.harness().heldDecided(held.id, "confirmed");
      const end = await running;
      await hosted.settled();
      return {
        id: held.id,
        reopened,
        answer: end.answer,
        task: waitTaskIn(hosted).map(({ status }) => status),
        notes: hosted.decidedNotes(),
        waits: waitsOn(hosted),
      };
    });

    expect({ ...seen, sent: await sentCalls(mail) }).toStrictEqual({
      id: seen.id,
      reopened: { waits: true, step: [seen.id] },
      answer: "Sent.",
      task: ["terminal"],
      notes: 1,
      waits: null,
      sent: 1,
    });
  });

  it("goes on once with an approval taken while pi held the task that waits pending, before it first ran, and told no one: its own reads of connect hear it", async () => {
    const { mail, chat } = await setUp([], sendStep, says("Sent."));
    let cut = false;
    const gates: HostGates = {
      // The object restarts just as the task that waits is stored.
      stored: (batches) => {
        if (
          !cut &&
          batches.some((writes) =>
            writes.some(
              (write) =>
                write.type === "task" &&
                write.value.kind === "grasp.held-waits" &&
                write.value.state.status === "pending"
            )
          )
        ) {
          cut = true;
          throw new Error("The object restarted");
        }
      },
    };
    const seen = await hostedOn(chat, gates, async (hosted) => {
      const asked = await hosted.request("Send Ben the mail.");
      void (async () => {
        try {
          await hosted.harness().run(asked);
        } catch {
          // Ends with the Harness the restart closed.
        }
      })();
      await vi.waitFor(
        () => {
          expect(cut).toBeTruthy();
        },
        { timeout: 20_000, interval: 20 }
      );
      // Approved while the object is down, the task stored pending: the
      // word of it reaches no one.
      const id = waitsOn(hosted);
      const { person: decider } = await deciderOf(chat.personId);
      const held =
        id === null
          ? null
          : await env.CONNECT.pendingAction({ person: decider, id });
      if (held === null) {
        throw new Error("Expected a held change");
      }
      await decidedUntold(chat.personId, held, true);
      await hosted.reopen();
      // Asked for again, as its Workspace does after a call that broke.
      const end = await hosted.harness().run(asked);
      await hosted.settled();
      return {
        answer: end.answer,
        task: waitTaskIn(hosted).map(({ status }) => status),
        notes: hosted.decidedNotes(),
        waits: waitsOn(hosted),
      };
    });

    expect({ ...seen, sent: await sentCalls(mail) }).toStrictEqual({
      answer: "Sent.",
      task: ["terminal"],
      notes: 1,
      waits: null,
      sent: 1,
    });
  });

  it("is declined as the turn its person stopped ends, a word of a decision racing the stop finding the task closed: nothing sent, the agent told nothing", async () => {
    const { person, mail, chat } = await setUp([], sendStep, says("Not sent."));
    const { held } = await heldOnHost(person, chat);
    const gates: HostGates = {};
    const seen = await hostedOn(chat, gates, async (hosted) => {
      // The stop's abort of the task that waits, held until the person's
      // decision, sent as it stops, reached the chat.
      const gate = { reached: false, open: false };
      gates.committing = async (batches) => {
        if (!abortsTheWait(batches)) {
          return;
        }
        gate.reached = true;
        while (!gate.open) {
          // oxlint-disable-next-line no-await-in-loop -- until the test lets it go
          await scheduler.wait(10);
        }
      };
      const stopping = hosted.harness().abort();
      await vi.waitFor(
        () => {
          expect(gate.reached).toBeTruthy();
        },
        { timeout: 20_000, interval: 10 }
      );
      // A word of a decision reaches the chat as the stop is being
      // committed: the task is abort-marked, so pi answers its wake as
      // closed once the stop is in.
      const told = hosted.harness().heldDecided(held.id, "confirmed");
      gate.open = true;
      await told;
      await stopping;
      await hosted.settled();
      return {
        waits: waitsOn(hosted),
        step: hosted.harness().heldStep(),
        notes: hosted.decidedNotes(),
        task: waitTaskIn(hosted).map(({ status }) => status),
      };
    });
    const next = await chat.ask("Did it go?");

    expect({
      ...seen,
      next: next.answer,
      heard: decidedNotes(chat.provider),
      waiting: await inboxHeld(person),
      sent: await mail.did(),
    }).toStrictEqual({
      waits: null,
      step: null,
      notes: 0,
      task: ["terminal"],
      next: "Not sent.",
      heard: [],
      waiting: [],
      sent: { calls: 0, sent: [] },
    });
  });

  it("takes its person's stop while connect can't decline the change, which the next check declines: never listed, approved nor sent", async () => {
    const { person, mail, chat } = await setUp([], sendStep);
    const { held } = await heldOnHost(person, chat);
    const connect = connectFailing("declineUnwaited", 1);
    const seen = await hostedOn(
      chat,
      { env: { CONNECT: connect.CONNECT } },
      async (hosted) => {
        const stopped = await settledOutcome(hosted.harness().abort());
        await hosted.settled();
        return {
          stopped,
          // Its end's decline didn't reach connect: kept for the next check.
          waits: waitsOn(hosted),
          active: hosted.harness().activeTurn() ?? null,
          notes: hosted.decidedNotes(),
        };
      }
    );

    expect({
      ...seen,
      declineTried: connect.left.times,
      ...(await afterItsTurn(person, mail, held.id, held.inputHash)),
    }).toStrictEqual({
      stopped: "ok",
      waits: held.id,
      active: null,
      notes: 0,
      declineTried: 0,
      ...declinedForGood,
    });
  });

  it("asks connect after it as its object opens, should connect's word that its person declined it have been lost, and the run goes on with it", async () => {
    const { person, mail, chat } = await setUp([], sendStep, says("Left."));
    const { held } = await heldOnHost(person, chat);
    await decidedUntold(chat.personId, held, false);
    const seen = await hostedOn(chat, {}, async (hosted) => {
      // The object opens, as after a restart, and asks after it.
      await vi.waitFor(
        () => {
          expect(hosted.harness().activeTurn()).toBeUndefined();
        },
        { timeout: 20_000, interval: 20 }
      );
      await hosted.settled();
      return { waits: waitsOn(hosted), notes: hosted.decidedNotes() };
    });

    expect({
      ...seen,
      heard: decidedHeld(chat.provider),
      waiting: await inboxHeld(person),
      sent: await sentCalls(mail),
    }).toStrictEqual({
      waits: null,
      notes: 1,
      heard: [
        { id: held.id, action: "mail.send", notRun: "the person declined it" },
      ],
      waiting: [],
      sent: 0,
    });
  });

  it("tells the agent once though the object restarts just after the note was stored, and waits on the change no more as it opens", async () => {
    const { person, mail, chat } = await setUp([], sendStep, says("Sent."));
    const { held } = await heldOnHost(person, chat);
    await decidedUntold(chat.personId, held, true);
    // The note is stored, and the object restarts before anything after
    // it is: set before the Harness opens, which asks after it at once.
    let restarted = false;
    const gates: HostGates = {
      stored: (batches) => {
        if (!restarted && submitsUnder(batches, "note:decided:")) {
          restarted = true;
          throw new Error("The object restarted");
        }
      },
    };
    const seen = await hostedOn(chat, gates, async (hosted) => {
      await vi.waitFor(
        () => {
          expect(restarted).toBeTruthy();
        },
        { timeout: 20_000, interval: 20 }
      );
      const cut = { waits: waitsOn(hosted), notes: hosted.decidedNotes() };
      await hosted.reopen();
      await vi.waitFor(
        () => {
          expect(hosted.harness().activeTurn()).toBeUndefined();
        },
        { timeout: 20_000, interval: 20 }
      );
      await hosted.settled();
      return {
        cut,
        waits: waitsOn(hosted),
        notes: hosted.decidedNotes(),
      };
    });

    expect({
      ...seen,
      told: decidedNotes(chat.provider).length,
      sent: await sentCalls(mail),
    }).toStrictEqual({
      // Its note stored, as a write pi places as the round ends.
      cut: { waits: held.id, notes: 0 },
      waits: null,
      notes: 1,
      told: 1,
      sent: 1,
    });
  });

  it.each([
    ["at once", false],
    ["only once the run answers the decision, the second's first", true],
  ] as const)(
    "answers the decision first, then each message in the order sent, both sent once the decision is in pi's queue before the run read it, who pays for them read %s",
    async (_, late) => {
      const [first, second] = ["Can Cleo have a copy?", "And thanks!"];
      const { person, mail, chat } = await setUp(
        [],
        sendStep,
        // The decision's answer calls a tool first: a steer would be
        // placed with its result, before the answer ends.
        codeStep('return "checked";'),
        says("Sent."),
        says("Cleo can have a copy too."),
        says("You're welcome.")
      );
      const { held } = await heldOnHost(person, chat);
      await decidedUntold(chat.personId, held, true);
      // Each message's read of whose key pays, in the order asked.
      const payers = { asked: 0, secondRead: false };
      const gates: HostGates = late
        ? {
            env: {
              CONNECT: connectBefore("aiProviderKeys", async () => {
                payers.asked += 1;
                const isFirst = payers.asked === 1;
                await vi.waitFor(
                  () => {
                    // The run took the decision: its answer was asked for.
                    if (
                      chat.provider.requests.length < 2 ||
                      (isFirst && !payers.secondRead)
                    ) {
                      throw new Error("Not to be read yet");
                    }
                  },
                  { timeout: 8000, interval: 5 }
                );
                if (!isFirst) {
                  payers.secondRead = true;
                }
              }),
            },
          }
        : {};
      const seen = await hostedOn(chat, gates, async (hosted) => {
        const turnId = hosted.harness().activeTurn();
        if (turnId === undefined) {
          throw new Error("Expected the turn that waits");
        }
        const ask = async (text: string) =>
          await hosted.harness().queueQuestion(turnId, {
            id: crypto.randomUUID(),
            text,
            files: [],
          });
        // The commit that queues the decision's note, held until both
        // messages are on their way to pi.
        const reached = Promise.withResolvers<null>();
        const go = Promise.withResolvers<null>();
        gates.committing = async (batches) => {
          if (submitsUnder(batches, "note:decided:")) {
            gates.committing = undefined;
            reached.resolve(null);
            await go.promise;
          }
        };
        const told = hosted.harness().heldDecided(held.id, "confirmed");
        await reached.promise;
        const queued = [ask(first), ask(second)];
        go.resolve(null);
        await told;
        const taken = await Promise.all(queued);
        await hosted.settled();
        return { taken, notes: hosted.decidedNotes() };
      });
      const bodies = chat.provider.requests.map(({ body }) =>
        JSON.stringify(body)
      );

      expect({
        ...seen,
        // The decision answered on its own, its tool's result too, then
        // each message once the one before it was answered.
        asked: bodies
          .slice(1)
          .map((body) => [
            body.includes("<decided"),
            body.includes(first),
            body.includes(second),
          ]),
        sent: await sentCalls(mail),
      }).toStrictEqual({
        taken: [true, true],
        notes: 1,
        asked: [
          [true, false, false],
          [true, false, false],
          [true, true, false],
          [true, true, true],
        ],
        sent: 1,
      });
    }
  );

  it("shows a change it sent once, by its connection, though connect told the chat twice", async () => {
    const { person, mail, chat } = await setUp([], sendStep, says("Sent."));
    const { held, step } = await heldOnHost(person, chat);
    await decidedUntold(chat.personId, held, true);
    const seen = await hostedOn(chat, {}, async (hosted) => {
      await hosted.harness().heldDecided(held.id, "confirmed");
      await hosted.harness().heldDecided(held.id, "confirmed");
      await vi.waitFor(
        () => {
          expect(hosted.harness().activeTurn()).toBeUndefined();
        },
        { timeout: 20_000, interval: 20 }
      );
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

  it("stops the answer at once on its person's Stop, though who pays for a message sent before it is still being read: no tool runs, nothing more is asked, and each message is kept as not answered, once, in the order sent", async () => {
    const [first, second] = ["Can Cleo have a copy?", "And thanks!"];
    // The model is about to call a tool, whose result would be asked after.
    const cut = pausedReply(
      { ...codeStep('return "ran";'), text: "Checking." },
      3
    );
    const { person, chat } = await setUp([], cut.reply, says("Never."));
    // The first message is queued; the second's payer waits for the test.
    const payer = { asked: 0, known: false };
    const gates: HostGates = {
      env: {
        CONNECT: connectBefore("aiProviderKeys", async () => {
          payer.asked += 1;
          if (payer.asked === 1) {
            return;
          }
          await vi.waitFor(
            () => {
              if (!payer.known) {
                throw new Error("Not to be read yet");
              }
            },
            { timeout: 9000, interval: 5 }
          );
        }),
      },
    };
    const seen = await hostedOn(chat, gates, async (hosted) => {
      const asked = await hosted.request("Check it.");
      const running = hosted.harness().run(asked);
      await vi.waitFor(
        () => {
          expect(chat.provider.requests).toHaveLength(1);
        },
        { timeout: 20_000, interval: 20 }
      );
      const queue = async (id: string, text: string) =>
        await hosted.harness().queueQuestion(asked.turnId, {
          id,
          text,
          files: [],
        });
      // Settled before the Harness closes, however the test ends.
      const started: Promise<unknown>[] = [running];
      try {
        await queue("first", first);
        const sending = queue("second", second);
        started.push(sending);
        await vi.waitFor(() => {
          expect(payer.asked).toBe(2);
        });
        const stopping = hosted.harness().abort(asked.turnId);
        started.push(stopping);
        // The stop is kept; only then does the model go on to its tool.
        await vi.waitFor(() => {
          expect(
            rowsIn(
              hosted,
              "SELECT count(*) AS rows FROM pi_document_revisions WHERE document_id IN (SELECT id FROM pi_documents WHERE json_extract(kind, '$') = 'grasp.stopped') AND instr(content, ?) > 0",
              asked.turnId
            )
          ).toBeGreaterThan(0);
        });
        cut.release();
        // Whatever still ran is over before the payer is known.
        await vi.waitFor(
          () => {
            expect(
              rowsIn(
                hosted,
                "SELECT count(*) AS rows FROM pi_tasks WHERE status <> 'terminal'"
              )
            ).toBe(0);
          },
          { timeout: 8000, interval: 20 }
        );
        const requests = chat.provider.requests.length;
        payer.known = true;
        const taken = await sending;
        await stopping;
        const { outcome } = await running;
        // Sent again, as after a call that broke: kept once.
        const again = await queue("second", second);
        await hosted.settled();
        return { taken, again, outcome, requests, queued: hosted.queued() };
      } finally {
        payer.known = true;
        cut.release();
        await Promise.allSettled(started);
      }
    });

    const ran = await codeResults(chat.stub, chat.chat.id);

    expect({
      ...seen,
      kept: await askedShown(person, chat.chat.id, 3),
      ran,
      after: chat.provider.requests.length,
    }).toStrictEqual({
      taken: true,
      again: true,
      outcome: "cancelled",
      requests: 1,
      queued: [],
      kept: [
        { text: "Check it.", unanswered: false, files: [] },
        { text: first, unanswered: true, files: [] },
        { text: second, unanswered: true, files: [] },
      ],
      ran: [],
      after: 1,
    });
  });

  it("stops its turn once pi ended the task that waits on it, cut off as it asked connect: no request goes while it waits, the turn's end declines the change and keeps what was sent meanwhile in the chat as not answered: nothing is sent, and there is nothing to continue", async () => {
    const question = "Can Cleo have a copy?";
    const { person, mail, chat } = await setUp([], sendStep);
    // Connect's read of the change, held until the test lets it go.
    const read = { reached: false, go: Promise.withResolvers<boolean>() };
    let cut = false;
    const gates: HostGates = {
      env: {
        // pi ends a task of ours once cut off this many times as it ran.
        CHAT_RESTART_LIMIT: "1",
        CONNECT: connectBefore("heldCall", async () => {
          read.reached = true;
          await read.go.promise;
        }),
      },
      // The object restarts as the task would sleep: cut off as it ran.
      storing: (batches) => {
        if (!cut && sleepsTheWait(batches)) {
          cut = true;
          throw new Error("The object restarted");
        }
      },
    };
    const seen = await hostedOn(chat, gates, async (hosted) => {
      const asked = await hosted.request("Send Ben the mail.");
      void (async () => {
        try {
          await hosted.harness().run(asked);
        } catch {
          // Ends with the Harness the restart closed.
        }
      })();
      await vi.waitFor(
        () => {
          expect(read.reached).toBeTruthy();
        },
        { timeout: 20_000, interval: 20 }
      );
      // Sent as the task asks connect: queued into the run that waits.
      const queued = await hosted.harness().queueQuestion(asked.turnId, {
        id: crypto.randomUUID(),
        text: question,
        files: [],
      });
      read.go.resolve(true);
      await vi.waitFor(
        () => {
          expect(cut).toBeTruthy();
        },
        { timeout: 20_000, interval: 20 }
      );
      await hosted.reopen();
      // Asked for again, as its Workspace does after a call that broke.
      const end = await hosted.harness().run(asked);
      await hosted.settled();
      return {
        queued,
        task: hosted.sql
          .exec<{ outcome: string }>(
            "SELECT json_extract(record, '$.state.outcome.status') AS outcome FROM pi_tasks WHERE json_extract(record, '$.kind') = 'grasp.held-waits'"
          )
          .toArray()
          .map(({ outcome }) => outcome),
        stopped: end.stopped,
        code: hosted.records().at(-1)?.code,
        waits: waitsOn(hosted),
        requests: chat.provider.requests.length,
      };
    });
    const inConnect = await heldFor(person, "grasp");
    const inInbox = await inboxHeld(person);
    const after = {
      held: inConnect.map(({ id }) => id),
      inbox: inInbox.map(({ id }) => id),
    };
    // Nothing waits on a decision any more, and nothing was asked after it.
    const continued = await settledOutcome(
      person.api.chats.continueTurn(chat.chat.id, { model })
    );
    const shown = await askedShown(person, chat.chat.id, 2);

    expect({
      ...seen,
      after,
      continued,
      shown,
      asked: chat.provider.requests.length,
      sent: await sentCalls(mail),
    }).toStrictEqual({
      queued: true,
      task: ["faulted"],
      stopped: "held_unheard",
      code: "held_unheard",
      // Declined as the turn ended: the chat waits on nothing.
      waits: null,
      // No request went while it waited.
      requests: 1,
      after: { held: [], inbox: [] },
      continued: "agent.nothing_to_continue",
      shown: [
        { text: "Send Ben the mail.", unanswered: false, files: [] },
        { text: question, unanswered: true, files: [] },
      ],
      asked: 1,
      sent: 0,
    });
  });

  it.each([
    ["one message", ["Can Cleo have a copy?"]],
    ["two messages", ["Can Cleo have a copy?", "And thanks!"]],
  ] as const)(
    "keeps %s sent while it waits in the chat as not answered, in the order sent, once, when the chat stops the turn as it can't be checked once set up again, a restart cutting that stop off once it kept them, before it withdrew them: Continue asks the model nothing of them",
    async (_, questions) => {
      const { person, mail, chat } = await setUp([], sendStep);
      await hostedOn(chat, {}, async (hosted) => {
        const asked = await hosted.request("Send Ben the mail.");
        void (async () => {
          try {
            await hosted.harness().run(asked);
          } catch {
            // Ends with the Harness, as the run waits on.
          }
        })();
        await hosted.parkedNow();
        for (const text of questions) {
          // oxlint-disable-next-line no-await-in-loop -- in the order sent
          await hosted.harness().queueQuestion(asked.turnId, {
            id: crypto.randomUUID(),
            text,
            files: [],
          });
        }
      });
      // Opened again, its turn can't be checked, and the chat stops it: the
      // object restarts as the stop withdraws them, once it kept them,
      // cutting the open off. Opened once more, the chat stops it again.
      let cut = false;
      const restarted = await settledOutcome(
        hostedOn(
          chat,
          {
            turnGuard: unchecked,
            storing: (batches) => {
              if (!cut && withdrawsQueued(batches)) {
                cut = true;
                throw new Error("The object restarted");
              }
            },
          },
          async () => {
            await Promise.resolve();
          }
        )
      );
      const stopped = await hostedOn(
        chat,
        { turnGuard: unchecked },
        async (hosted) => {
          await hosted.settled();
          return {
            restarted,
            codes: hosted.records().map(({ code }) => code),
            queued: hosted.queued(),
            waits: waitsOn(hosted),
          };
        }
      );
      await restartObject(chatObjectOf(chat.stub, chat.chat.id));
      const shown = await askedShown(
        person,
        chat.chat.id,
        1 + questions.length
      );
      const continued = await settledOutcome(
        person.api.chats.continueTurn(chat.chat.id, { model })
      );
      await turnEnded(chat);
      const bodies = chat.provider.requests.map(({ body }) =>
        JSON.stringify(body)
      );

      expect({
        stopped,
        shown,
        continued,
        // No request carried any of them: only the turn's own went.
        requests: chat.provider.requests.length,
        carried: bodies.filter((body) =>
          questions.some((text) => body.includes(text))
        ).length,
        waiting: await heldFor(person, "grasp"),
        sent: await sentCalls(mail),
      }).toStrictEqual({
        stopped: {
          restarted: "Error: The object restarted",
          codes: ["unchecked"],
          queued: [],
          waits: null,
        },
        shown: [
          { text: "Send Ben the mail.", unanswered: false, files: [] },
          ...questions.map((text) => ({ text, unanswered: true, files: [] })),
        ],
        // As after any stop with nothing left to answer.
        continued: "agent.nothing_to_continue",
        requests: 1,
        carried: 0,
        waiting: [],
        sent: 0,
      });
    }
  );

  it("keeps a message sent while it waits in the chat as not answered with the file it carried, when the chat stops the turn as it can't be checked once set up again", async () => {
    const question = "Can Cleo have a copy of this?";
    const { person, mail, chat } = await setUp([], sendStep);
    const file = await person.api.chats.attachFile(chat.chat.id, {
      name: "invoice.txt",
      bytes: new TextEncoder().encode("Invoice 42: 120 euros."),
    });
    let guard: () => Promise<void> = readable;
    const stopped = await hostedOn(
      chat,
      {
        turnGuard: async () => {
          await guard();
        },
      },
      async (hosted) => {
        const asked = await hosted.request("Send Ben the mail.");
        void (async () => {
          try {
            await hosted.harness().run(asked);
          } catch {
            // Ends with the Harness, as the run waits on.
          }
        })();
        await hosted.parkedNow();
        await hosted.harness().queueQuestion(asked.turnId, {
          id: crypto.randomUUID(),
          text: question,
          files: [{ id: file.id, type: file.type }],
        });
        // Opened again, its turn can't be checked: the chat stops it.
        guard = unchecked;
        await hosted.reopen();
        await hosted.settled();
        return { queued: hosted.queued(), waits: waitsOn(hosted) };
      }
    );
    const shown = await askedShown(person, chat.chat.id, 2);
    const bodies = chat.provider.requests.map(({ body }) =>
      JSON.stringify(body)
    );

    expect({
      stopped,
      shown,
      carried: bodies.filter((body) => body.includes(question)).length,
      sent: await sentCalls(mail),
    }).toStrictEqual({
      stopped: { queued: [], waits: null },
      shown: [
        { text: "Send Ben the mail.", unanswered: false, files: [] },
        { text: question, unanswered: true, files: ["invoice.txt"] },
      ],
      carried: 0,
      sent: 0,
    });
  });

  it.each([
    ["the chat's stop alone", "alone"],
    ["the chat's stop first, the person's Stop as it kept the first", "chat"],
    [
      "the person's Stop first, the chat's stop as it keeps the first",
      "person",
    ],
  ] as const)(
    "keeps each of two messages queued while its run waits in the chat once, in order, never asked, when the chat stops the live turn (its person no longer a member, as a check of the change finds): %s",
    async (_, first) => {
      const questions = ["Can Cleo have a copy?", "And thanks!"];
      const { person, mail, chat } = await setUp([], sendStep);
      let hosted: HostedHarness | undefined;
      let stop: Promise<void> | undefined;
      // The person's Stop.
      const stopNow = () => {
        const harness = hosted?.harness();
        stop ??= harness?.abort(harness.activeTurn());
      };
      // The check's guard: entered, it finds the person no longer a member
      // once let go, and the chat stops the turn as it returns.
      const guard = {
        entered: false,
        returned: false,
        go: Promise.withResolvers<null>(),
      };
      let held = false;
      const gates: HostGates = {
        // The chat's stop first: the person's Stop as it kept the first.
        stored: (batches) => {
          if (first === "chat" && submitsUnder(batches, "unanswered:")) {
            stopNow();
          }
        },
        // The person's Stop first: its first message held from being kept
        // until the chat's stop came.
        committing: async (batches) => {
          if (
            first === "person" &&
            !held &&
            submitsUnder(batches, "unanswered:")
          ) {
            held = true;
            guard.go.resolve(null);
            await vi.waitFor(
              () => {
                if (!guard.returned) {
                  throw new Error("The chat's stop hasn't come yet");
                }
              },
              { timeout: 20_000, interval: 10 }
            );
            await scheduler.wait(50);
          }
        },
      };
      const result = await hostedOn(chat, gates, async (on) => {
        hosted = on;
        const asked = await on.request("Send Ben the mail.");
        void (async () => {
          try {
            await on.harness().run(asked);
          } catch {
            // Ends with the Harness, as the run waits on.
          }
        })();
        await on.parkedNow();
        for (const text of questions) {
          // oxlint-disable-next-line no-await-in-loop -- in the order sent
          await on.harness().queueQuestion(asked.turnId, {
            id: crypto.randomUUID(),
            text,
            files: [],
          });
        }
        if (first !== "person") {
          guard.go.resolve(null);
        }
        const checked = on.harness().heldChecked(waitsOn(on) ?? "", {
          personId: chat.personId,
          runOpen: false,
          guard: async () => {
            guard.entered = true;
            await guard.go.promise;
            guard.returned = true;
            return {
              withheld: [],
              sources: [],
              stop: "person_inactive" as const,
            };
          },
        });
        if (first === "person") {
          await vi.waitFor(
            () => {
              if (!guard.entered) {
                throw new Error("The check hasn't read the guard yet");
              }
            },
            { timeout: 20_000, interval: 10 }
          );
          stopNow();
        }
        await checked;
        await stop;
        await on.settled();
        return {
          // The chat's stop ran: the turn's record names its reason.
          records: on.records().map(({ outcome, code }) => ({ outcome, code })),
          queued: on.queued(),
        };
      });
      const shown = await askedShown(person, chat.chat.id, 3);

      expect({
        ...result,
        shown,
        asked: chat.provider.requests.length,
        sent: await sentCalls(mail),
      }).toStrictEqual({
        records: [{ outcome: "failed", code: "person_inactive" }],
        queued: [],
        shown: [
          { text: "Send Ben the mail.", unanswered: false, files: [] },
          ...questions.map((text) => ({ text, unanswered: true, files: [] })),
        ],
        asked: 1,
        sent: 0,
      });
    }
  );

  it("leaves no wait behind once pi ended the task that waited: the turn's end declines the change, and the chat's next turn reads as working, with its Stop, and its watchdog stops it once overdue", async () => {
    const { person, mail, chat } = await setUp(
      [],
      sendStep,
      codeStep(`return await ${heldSearch};`),
      says("Found.")
    );
    let cut = false;
    const ended = await hostedOn(
      chat,
      {
        // pi ends a task of ours once cut off this many times as it ran.
        env: { CHAT_RESTART_LIMIT: "1" },
        // The object restarts as the task would sleep: cut off as it ran.
        storing: (batches) => {
          if (!cut && sleepsTheWait(batches)) {
            cut = true;
            throw new Error("The object restarted");
          }
        },
      },
      async (hosted) => {
        const asked = await hosted.request("Send Ben the mail.");
        void (async () => {
          try {
            await hosted.harness().run(asked);
          } catch {
            // Ends with the Harness the restart closed.
          }
        })();
        await vi.waitFor(
          () => {
            expect(cut).toBeTruthy();
          },
          { timeout: 20_000, interval: 20 }
        );
        await hosted.reopen();
        const end = await hosted.harness().run(asked);
        await hosted.settled();
        return { stopped: end.stopped, waits: waitsOn(hosted) };
      }
    );
    const next = await hostedOn(
      chat,
      // Its watchdog stops any turn that committed nothing for 1 ms.
      { env: { CHAT_TURN_IDLE_MS: "1" } },
      async (hosted) => {
        const running = hosted
          .harness()
          .run(await hosted.request("Find the mail."));
        await serverHolds(mail);
        const shown = hosted.running();
        // The object's alarm, as its heartbeat checks the turn.
        hosted.harness().resume();
        await hosted.settled();
        // Let go only once the watchdog has looked at it.
        await mail.release();
        const end = await running;
        await hosted.settled();
        return { shown, stopped: end.stopped ?? null };
      }
    );

    expect({
      ended,
      next,
      held: await heldFor(person, "grasp"),
      sent: await sentCalls(mail),
    }).toStrictEqual({
      ended: { stopped: "held_unheard", waits: null },
      next: { shown: true, stopped: "overdue" },
      held: [],
      sent: 0,
    });
  });

  it("is sent once though its person stops while connect sends what they approved: the run stops, and the agent reads what was sent in its next turn", async () => {
    const { person, mail, chat } = await setUp(
      ["slow"],
      sendStep,
      says("It went out.")
    );
    await chat.ask("Send Ben the mail.");
    const held = await waitingOne(person, chat.chat.id);
    const approving = settledOutcome(
      person.api.pendingActions.confirm(held.id, held.inputHash)
    );
    await serverHolds(mail);
    // Its person stops: what is being sent can't be declined.
    const stopped = await person.api.chats.cancel(chat.chat.id);
    await mail.release();
    const approved = await approving;
    const next = await chat.ask("Did it go?");

    expect({
      stopped,
      approved,
      next: next.answer,
      heard: decidedHeld(chat.provider),
      notes: decidedNotes(chat.provider).length,
      waiting: await heldFor(person, "grasp"),
      sent: await sentCalls(mail),
    }).toStrictEqual({
      stopped: true,
      approved: "ok",
      next: "It went out.",
      heard: [{ id: held.id, action: "mail.send", output: anAnswer }],
      notes: 1,
      waiting: [],
      sent: 1,
    });
  });
});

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
  const reply = (async () => {
    try {
      await set.chat.ask("Send Ben both mails.");
    } catch {
      // Ended either way.
    }
  })();
  await vi.waitFor(
    async () => {
      await expect(set.mail.holding()).resolves.toBeTruthy();
      // As connect holds it: the Inbox lists it only once its run parks.
      await expect(heldFor(set.person, "grasp")).resolves.toHaveLength(1);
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

    it("still refuses every later call of its script once its change was decided in the Inbox before the restart, and its run reads the decision once", async () => {
      const { person, mail, chat, reply } = await heldMidScript();
      const [held] = await heldFor(person, "grasp");
      if (held === undefined) {
        throw new Error("Expected a held change");
      }
      // Declined in the Inbox, which tells the chat, before the object
      // restarts, the script still under way.
      await person.api.pendingActions.decline(held.id);
      await restartObject(chatObjectOf(chat.stub, chat.chat.id));
      await mail.release();
      await reply;
      const answer = await decidedTurnEnded(chat);
      const [result] = await codeResults(chat.stub, chat.chat.id);
      const turns = await turnRecordsOf(chat.chat.id, 1);

      expect({
        returned: readResult(result?.text).returned,
        waiting: await inboxHeld(person),
        sent: await mail.did(),
        searched: await mail.searched(),
        answer,
        told: chat.provider.requests.filter(({ body }) =>
          JSON.stringify(body).includes("<decided")
        ).length,
        turns: turns.length,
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
        turns: 1,
      });
    });
  }
);

/** The write the chat's own record says it waits on, if any. */
const chatWaitsOn = async (chat: SetUp["chat"]) =>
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
                    await scheduler.wait(10);
                  }
                }
                return answer;
              }
            : value;
        },
      }),
    });

    const reply = (async () => {
      try {
        await chat.ask("Send Ben both mails.");
      } catch {
        // Ended either way.
      }
    })();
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
    // Declined in the Inbox before the round that held it ended.
    await person.api.pendingActions.decline(one);
    gate.open = true;
    await reply;
    const answer = await decidedTurnEnded(chat);
    await restore();
    const [result] = await codeResults(chat.stub, chat.chat.id);
    const turns = await turnRecordsOf(chat.chat.id, 1);

    expect({
      returned: readResult(result?.text).returned,
      // The second never waits: declined at connect as it was refused.
      waiting: await inboxHeld(person),
      step: await chatWaitsOn(chat),
      sent: await mail.did(),
      answer,
      notes: decidedNotes(chat.provider).length,
      turns: turns.length,
    }).toStrictEqual({
      returned: {
        one,
        two: agentErrors.create("agent.run_waits").message,
      },
      waiting: [],
      step: null,
      sent: { calls: 0, sent: [] },
      answer: "Not sent.",
      notes: 1,
      turns: 1,
    });
  });
});

describe(
  "a change connect holds for a chat that doesn't wait on it",
  setUpTime,
  () => {
    it("is declined, never listed in the Inbox nor sent on approval, once its run was revoked as connect held it and connect couldn't be reached to decline it then", async () => {
      const { person, mail, chat } = await setUp(
        [],
        codeStep(
          `const asked = async (call) => { try { return (await call()).pending?.id ?? "ran"; } catch (error) { return String(error.message); } }; const [one, after] = await Promise.all([asked(() => ${send("One")}), (async () => { await ${heldSearch}.catch(() => null); return await asked(() => tools.chatInfo()); })()]); return { one, after };`
        ),
        says("Not sent.")
      );
      const admin = await signedInApi(idp, "admin");
      const other = await appConnection([], mailWithSearch, {
        audience: "everyone",
      });
      const extra = await requestGranted(idp, admin, {
        subject: chat.agent,
        object: { type: "connection", connectionId: other.id },
        actions: ["mail.search"],
        binding: "OTHER",
      });
      // The change's answer kept on its way back from connect until the test
      // lets it go, and connect out of reach for the decline that follows.
      const gate = { open: false, waiting: false };
      const declines = { failing: 1 };
      const restore = await setObjectEnv(
        chatObjectOf(chat.stub, chat.chat.id),
        {
          CONNECT: new Proxy(env.CONNECT, {
            get: (target, name): unknown => {
              const value: unknown = Reflect.get(target, name);
              if (typeof value !== "function") {
                return value;
              }
              if (name === "declineUnwaited") {
                return async (...args: unknown[]): Promise<unknown> => {
                  await Promise.resolve();
                  if (declines.failing > 0) {
                    declines.failing -= 1;
                    throw new Error("Connect is out of reach");
                  }
                  return await Reflect.apply(value, target, args);
                };
              }
              return name === "call"
                ? async (...args: unknown[]): Promise<unknown> => {
                    const answer: unknown = await Reflect.apply(
                      value,
                      target,
                      args
                    );
                    if (JSON.stringify(args).includes('"subject":"One"')) {
                      gate.waiting = true;
                      while (!gate.open) {
                        // oxlint-disable-next-line no-await-in-loop -- until the test lets it go
                        await scheduler.wait(10);
                      }
                    }
                    return answer;
                  }
                : (...args: unknown[]): unknown =>
                    Reflect.apply(value, target, args);
            },
          }),
        }
      );
      let held: PendingAction | undefined;
      try {
        const reply = (async () => {
          try {
            await chat.ask("Send Ben the mail.");
          } catch {
            // Ended either way.
          }
        })();
        await vi.waitFor(
          async () => {
            expect(gate.waiting).toBeTruthy();
            await expect(mail.holding()).resolves.toBeTruthy();
          },
          { timeout: 20_000, interval: 50 }
        );
        // A permission of its agent revoked as connect held the change: the
        // run's next call finds it, and the run is closed as revoked.
        await admin.api.permissions.revoke(extra);
        await mail.release();
        await vi.waitFor(
          async () => {
            await expect(
              refusalsIn(chat.chat.id, "agent.run_revoked")
            ).resolves.toHaveLength(1);
          },
          { timeout: 20_000, interval: 50 }
        );
        gate.open = true;
        await reply;
        await turnEnded(chat);
        [held] = await heldFor(person, "grasp");
      } finally {
        await restore();
      }
      if (held === undefined) {
        throw new Error("Expected connect to hold the change");
      }
      const listed = await inboxHeld(person);
      const approved = await settledOutcome(
        person.api.pendingActions.confirm(held.id, held.inputHash)
      );

      expect({
        declineFailed: declines.failing,
        waits: await chatWaitsOn(chat),
        listed,
        approved,
        held: await heldFor(person, "grasp"),
        sent: await sentCalls(mail),
      }).toStrictEqual({
        declineFailed: 0,
        waits: null,
        listed: [],
        approved: "connect.pending_not_found",
        held: [],
        sent: 0,
      });
    });

    it("is left out of the Inbox while the run that made it is still to keep it, never declined then: kept, it waits, is listed, and is sent once approved", async () => {
      const { person, mail, chat } = await setUp([], sendStep, says("Sent."));
      // The change's answer kept on its way back from connect until the test
      // lets it go.
      const gate = { open: false, waiting: false };
      const restore = await setObjectEnv(
        chatObjectOf(chat.stub, chat.chat.id),
        {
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
                    gate.waiting = true;
                    while (!gate.open) {
                      // oxlint-disable-next-line no-await-in-loop -- until the test lets it go
                      await scheduler.wait(10);
                    }
                    return answer;
                  }
                : value;
            },
          }),
        }
      );
      let before: PendingAction[];
      try {
        const asked = chat.ask("Send Ben the mail.");
        await vi.waitFor(
          () => {
            expect(gate.waiting).toBeTruthy();
          },
          { timeout: 20_000, interval: 50 }
        );
        before = await inboxHeld(person);
        gate.open = true;
        await asked;
      } finally {
        gate.open = true;
        await restore();
      }
      const held = await waitingOne(person, chat.chat.id);
      const listed = await inboxHeld(person);
      const {
        decided: [pressed],
      } = await person.api.chats.decide(chat.chat.id, [
        { id: held.id, decision: "approve", inputHash: held.inputHash },
      ]);
      const answer = await decidedTurnEnded(chat);

      expect({
        before,
        listed: listed.map(({ id }) => id),
        pressed: pressed?.outcome,
        answer,
        sent: await sentCalls(mail),
      }).toStrictEqual({
        before: [],
        listed: [held.id],
        pressed: "decided",
        answer: "Sent.",
        sent: 1,
      });
    });

    it("is the one its agent read the decision of: its card reads it done, nothing left to decide, while its turn's next run goes on", async () => {
      const { person, mail, chat } = await setUp(
        [],
        sendStep,
        codeStep(`return await ${heldSearch};`),
        says("Sent.")
      );
      await chat.ask("Send Ben the mail.");
      const held = await waitingOne(person, chat.chat.id);
      const {
        decided: [pressed],
      } = await person.api.chats.decide(chat.chat.id, [
        { id: held.id, decision: "approve", inputHash: held.inputHash },
      ]);
      // Its turn goes on past the decision, its next run kept at its
      // search until the test lets it go.
      await serverHolds(mail);
      const waits = await waitsOf(person.api.chats, chat.chat.id);
      await mail.release();
      const answer = await decidedTurnEnded(chat);

      expect({
        pressed: pressed?.outcome,
        step: stepStatesOf(waits)?.states,
        actions: waitingOf(waits, "action"),
        answer,
        sent: await sentCalls(mail),
      }).toStrictEqual({
        pressed: "decided",
        step: ["done"],
        actions: { found: [] },
        answer: "Sent.",
        sent: 1,
      });
    });
  }
);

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
  const a = await appConnection([], mailWithSearch, { audience: "everyone" });
  const b = await appConnection(["slow"], mailWithSearch, {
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
  const shown = await followed(person, chat.chat.id);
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
  const asked = (async () => {
    try {
      await chat.ask("Send Ben the mail, then say what you found.");
    } catch {
      // Ended either way.
    }
  })();
  await serverHolds(a);
  // Sent while the script runs: queued into its turn.
  await person.api.chats.send(chat.chat.id, { text: question, model });
  await vi.waitFor(() => {
    expect(shown.queued).toStrictEqual([question]);
  });
  await a.release();
  // Held in connect, its round still under way: no Inbox lists it yet.
  await vi.waitFor(
    async () => {
      await expect(heldFor(person, "grasp")).resolves.toHaveLength(1);
      await expect(a.holding()).resolves.toBeTruthy();
    },
    { timeout: 20_000, interval: 50 }
  );
  const [change] = await heldFor(person, "grasp");
  if (change === undefined) {
    throw new Error("Expected a held send");
  }
  const result = await held(change);
  await a.release();
  await asked;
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

/** Revokes the permission `granted` as `admin`, as their Settings do. */
const revokedAs = async (
  admin: { api: { permissions: { revoke: (id: string) => Promise<unknown> } } },
  granted: string
): Promise<void> => {
  await admin.api.permissions.revoke(granted);
};

/** What chat `chat` shows from `question` on (`saidFrom`). */
const shownFrom = async (
  chat: Awaited<ReturnType<typeof sendBesideSearch>>["chat"],
  question: string
) => saidFrom(await transcript(chat.stub, chat.chat.id), question);

describe(
  "a question queued into a turn before the change it waits on was held",
  setUpTime,
  () => {
    it("is answered once, after the decision and with its note, when its person approves the change once its run parked on it, an Approve before the round that held it ended refused with nothing sent: no turn more, nothing asked while it waited", async () => {
      const question = "And who else should get it?";
      const set = await sendBesideSearch(
        says("Sent to Ben, and nobody else."),
        says("A second answer.")
      );
      const { person, chat, b, shown } = set;
      const { change, result } = await roundEnds(
        set,
        question,
        async (held) => {
          // The change waits, the round's second search still held.
          const waiting = {
            requests: chat.provider.requests.length,
            waits: await chatWaitsOn(chat),
          };
          // Approved in the Inbox before the round ends: refused, as its
          // run isn't parked on it yet, and nothing goes.
          const early = await settledOutcome(
            person.api.pendingActions.confirm(held.id, held.inputHash)
          );
          const still = await heldFor(person, "grasp");
          return {
            waiting,
            early,
            decided: chat.provider.requests.length,
            still: still.map(({ id }) => id),
          };
        }
      );
      // Its run parked on it: the same Approve goes.
      await vi.waitFor(
        async () => {
          await expect(inboxHeld(person)).resolves.toHaveLength(1);
        },
        { timeout: 20_000, interval: 50 }
      );
      const { approving } = await approvedHeld(set, change);
      await b.release();
      await approving;
      const answer = await decidedTurnEnded(chat);
      const sent = chat.provider.requests.map(({ body }) =>
        JSON.stringify(body)
      );
      const answering = sent.filter((body) => body.includes(question));
      const turns = await turnRecordsOf(chat.chat.id, 1);

      expect({
        ...result,
        answer,
        after: await shownFrom(chat, question),
        // The one request that carried the question came after the
        // decision, its note in it.
        answering: answering.map((body) => timesIn(body, "<decided")),
        notes: decidedNotes(chat.provider).length,
        requests: sent.length,
        turns: turns.length,
        stopped: shown.stopped,
        cutOff: shown.cutOff,
      }).toStrictEqual({
        waiting: { requests: 1, waits: change.id },
        early: "agent.busy",
        decided: 1,
        still: [change.id],
        answer: "Sent to Ben, and nobody else.",
        after: [
          { role: "user", text: question },
          { role: "assistant", text: "Sent to Ben, and nobody else." },
        ],
        answering: [1],
        notes: 1,
        requests: 2,
        turns: 1,
        stopped: null,
        cutOff: false,
      });
    });

    it("stops the run that waited as revoked once a permission its script read with was revoked while the change, approved once its run parked on it, was sent, and the next turn withholds that script and the note under it", async () => {
      const question = "And what did the search find?";
      const set = await sendBesideSearch(
        says("That read is no longer mine to share.")
      );
      const { person, admin, chat, b, readA } = set;
      const { change } = await roundEnds(set, question, async () => {
        await Promise.resolve();
      });
      // Its run parked on it: approved, and sent while A's grant goes, B's
      // staying.
      await vi.waitFor(
        async () => {
          await expect(inboxHeld(person)).resolves.toHaveLength(1);
        },
        { timeout: 20_000, interval: 50 }
      );
      const { approving } = await approvedHeld(set, change);
      await revokedAs(admin, readA);
      const during = chat.provider.requests.length;
      await b.release();
      await approving;
      // Once the agent read the decision, its context holds what it may no
      // longer read: its guard stops the run, sending nothing.
      await vi.waitFor(
        async () => {
          await expect(
            runInDurableObject(
              chatObjectOf(chat.stub, chat.chat.id),
              async (instance) => await conversationIn(instance).activeTurn()
            )
          ).resolves.toBeUndefined();
        },
        { timeout: 20_000, interval: 50 }
      );
      const [turn] = await turnRecordsOf(chat.chat.id, 1);
      const stopped = {
        requests: chat.provider.requests.length,
        code: turn?.code,
        waiting: await inboxHeld(set.person),
      };
      const next = await chat.ask("What did you find, then?");
      const [run] = await runRecords(chat.stub, chat.chat.id);
      const sent = chat.provider.requests.map(({ body }) =>
        JSON.stringify(body)
      );

      expect({
        during,
        stopped,
        answer: next.answer,
        asked: sent.at(-1)?.includes(question) ?? false,
        status: run?.status,
        // The script's result and the note of the send, both withheld.
        withheld: timesIn(sent.at(-1) ?? "", withheldResult),
        leaked: sent.filter(
          (body) => body.includes(found) || body.includes(markers.sent)
        ).length,
      }).toStrictEqual({
        during: 1,
        stopped: { requests: 1, code: "history_revoked", waiting: [] },
        answer: "That read is no longer mine to share.",
        asked: true,
        // Its script ended before the grant went: the guard withholds it.
        status: "completed",
        withheld: 2,
        leaked: 0,
      });
    });
  }
);

/** How a person ends what a change waits on: on its card, or by Stop. */
type WayOut = "approve" | "decline" | "stop";

/**
 * Ends the change `held` chat `chat` waits on as its person does, `way`:
 * once the chat waits on it no more. What Stop answered, for a stop.
 */
const endedAs = async (
  person: {
    api: {
      chats: Pick<ChatsApi, "decide"> & {
        cancel: (chatId: string) => Promise<unknown>;
      };
    };
  },
  chat: SetUp["chat"],
  held: PendingAction,
  way: WayOut
): Promise<unknown> => {
  let stopped: unknown = null;
  if (way === "stop") {
    stopped = await person.api.chats.cancel(chat.chat.id);
  } else {
    await person.api.chats.decide(chat.chat.id, [
      way === "approve"
        ? { id: held.id, decision: way, inputHash: held.inputHash }
        : { id: held.id, decision: way },
    ]);
  }
  await vi.waitFor(
    async () => {
      await expect(
        runInDurableObject(
          chatObjectOf(chat.stub, chat.chat.id),
          (instance) => conversationIn(instance).write.get() ?? null
        )
      ).resolves.toBeNull();
    },
    { timeout: 20_000, interval: 50 }
  );
  return stopped;
};

/** The IDs of the changes connect holds for `person`, as their Inbox lists them. */
const heldIds = async (person: SetUp["person"]): Promise<string[]> => {
  const held = await inboxHeld(person);
  return held.map(({ id }) => id);
};

/**
 * A chat whose script reads the mail on connection A (`MAILA`), then
 * holds a send to Ben on `MAIL`, answered by `replies` after: its person,
 * the admin who granted A's read (`readA`), and the chat.
 */
const readThenSend = async (...replies: ProviderReply[]) => {
  const person = await signedInApi(idp, "user");
  const admin = await signedInApi(idp, "admin");
  const chat = await chatOf(
    person.userId,
    codeStep(
      `const found = await tools.connectionsCall({ connection: "MAILA", action: "mail.search", input: { query: "invoices" } }); return { found, pending: (await ${send("One")}).pending?.id ?? null };`
    ),
    ...replies
  );
  const a = await appConnection([], mailWithSearch, { audience: "everyone" });
  const mail = await appConnection([], mailWithSearch, {
    audience: "everyone",
  });
  const readA = await requestGranted(idp, admin, {
    subject: chat.agent,
    object: { type: "connection", connectionId: a.id },
    actions: ["mail.search"],
    binding: "MAILA",
  });
  await requestGranted(idp, admin, {
    subject: chat.agent,
    object: { type: "connection", connectionId: mail.id },
    actions: ["mail.send"],
    binding: "MAIL",
  });
  return { person, admin, chat, mail, readA };
};

describe(
  "a message sent while a change waits that no run is parked on",
  setUpTime,
  () => {
    it("is answered after a Stop whose decline connect couldn't take: the message's check declines the change first, nothing sent", async () => {
      const question = "Did Ben get it?";
      const { person, mail, chat } = await setUp(
        [],
        sendStep,
        says("Answered.")
      );
      const { held } = await heldOnHost(person, chat);
      // Its person's Stop: the run stops, its end's decline not reaching
      // connect.
      const connect = connectFailing("declineUnwaited", 1);
      const stop = await hostedOn(
        chat,
        { env: { CONNECT: connect.CONNECT } },
        async (hosted) => {
          const stopped = await settledOutcome(hosted.harness().abort());
          await hosted.settled();
          return {
            stopped,
            waits: waitsOn(hosted),
            active: hosted.harness().activeTurn() ?? null,
          };
        }
      );
      const next = await chat.ask(question);

      expect({
        stop,
        answer: next.answer,
        heard: decidedNotes(chat.provider).length,
        waits: await chatWaitsOn(chat),
        held: await heldFor(person, "grasp"),
        sent: await sentCalls(mail),
      }).toStrictEqual({
        stop: { stopped: "ok", waits: held.id, active: null },
        answer: "Answered.",
        // Declined by the check, the agent is told nothing of it.
        heard: 0,
        waits: null,
        held: [],
        sent: 0,
      });
    });

    it("is a turn of its own after a Stop whose decline connect couldn't take, once an admin disconnected the change's connection, which dropped it: the message's check asks connect first, and the agent reads it wasn't sent", async () => {
      const question = "Did Ben get it?";
      const { person, mail, chat } = await setUp(
        [],
        sendStep,
        says("Answered.")
      );
      const admin = await signedInApi(idp, "admin");
      const { held } = await heldOnHost(person, chat);
      // Its person's Stop: the run stops, its end's decline not reaching
      // connect.
      const connect = connectFailing("declineUnwaited", 1);
      const stop = await hostedOn(
        chat,
        { env: { CONNECT: connect.CONNECT } },
        async (hosted) => {
          const stopped = await settledOutcome(hosted.harness().abort());
          await hosted.settled();
          return { stopped, waits: waitsOn(hosted) };
        }
      );
      await admin.api.connections.disconnect(mail.id);
      // Sent as its page sends it, with no page reading the chat.
      const before = chat.provider.requests.length;
      const asked = await settledOutcome(
        person.api.chats.send(chat.chat.id, { text: question, model })
      );
      const answer = await turnEnded(chat);

      expect({
        stop,
        asked,
        answer,
        requests: chat.provider.requests.length - before,
        held: decidedHeld(chat.provider),
        waits: await runInDurableObject(
          chatObjectOf(chat.stub, chat.chat.id),
          (instance) => conversationIn(instance).write.get() ?? null
        ),
        sent: await sentCalls(mail),
      }).toStrictEqual({
        stop: { stopped: "ok", waits: held.id },
        asked: "ok",
        answer: "Answered.",
        requests: 1,
        held: [
          {
            id: held.id,
            action: "mail.send",
            error: "connection.disconnected",
            output: null,
          },
        ],
        waits: null,
        sent: 0,
      });
    });

    it("is answered after pi ended the task that waited on it and the turn stopped: the turn's end declined the change, nothing sent", async () => {
      const question = "Did Ben get it?";
      const { person, mail, chat } = await setUp(
        [],
        sendStep,
        says("Answered.")
      );
      let cut = false;
      const gates: HostGates = {
        // pi ends a task of ours once cut off this many times as it ran.
        env: { CHAT_RESTART_LIMIT: "1" },
        // The object restarts as the task would sleep: cut off as it ran.
        storing: (batches) => {
          if (!cut && sleepsTheWait(batches)) {
            cut = true;
            throw new Error("The object restarted");
          }
        },
      };
      const stop = await hostedOn(chat, gates, async (hosted) => {
        const asked = await hosted.request("Send Ben the mail.");
        void (async () => {
          try {
            await hosted.harness().run(asked);
          } catch {
            // Ends with the Harness the restart closed.
          }
        })();
        await vi.waitFor(
          () => {
            expect(cut).toBeTruthy();
          },
          { timeout: 20_000, interval: 20 }
        );
        await hosted.reopen();
        // Asked for again, as its Workspace does after a call that broke.
        const end = await hosted.harness().run(asked);
        await hosted.settled();
        return {
          stopped: end.stopped,
          waits: waitsOn(hosted),
          active: hosted.harness().activeTurn() ?? null,
        };
      });
      const next = await chat.ask(question);

      expect({
        stop,
        answer: next.answer,
        held: await heldFor(person, "grasp"),
        sent: await sentCalls(mail),
      }).toStrictEqual({
        stop: { stopped: "held_unheard", waits: null, active: null },
        answer: "Answered.",
        held: [],
        sent: 0,
      });
    });
  }
);

/** The write chat `chat` waits on, by its ID, as its own object holds it; none for none. */
const chatWaitsOnNow = async (chat: SetUp["chat"]): Promise<string | null> =>
  (await runInDurableObject(
    chatObjectOf(chat.stub, chat.chat.id),
    (instance) => conversationIn(instance).write.get()?.id
  )) ?? null;

/**
 * Waits until chat `chat` runs no turn, its object open, and waits on no
 * write.
 */
const settledUnheld = async (chat: SetUp["chat"]): Promise<void> => {
  await vi.waitFor(
    async () => {
      await expect(
        runInDurableObject(
          chatObjectOf(chat.stub, chat.chat.id),
          async (instance) => await conversationIn(instance).activeTurn()
        )
      ).resolves.toBeUndefined();
      await expect(chatWaitsOnNow(chat)).resolves.toBeNull();
    },
    { timeout: 20_000, interval: 50 }
  );
};

describe(
  "a change whose script read what its chat may no longer read while it waits",
  setUpTime,
  () => {
    it("is declined, never sent, as its person approves it once a permission its script read with was revoked: they are told why, the run that waited stops, and the next message is answered", async () => {
      const { person, admin, chat, mail, readA } = await readThenSend(
        says("Answered.")
      );
      await chat.ask("Send Ben the mail.");
      const held = await waitingOne(person, chat.chat.id);
      await revokedAs(admin, readA);
      const { decided: pressed } = await person.api.chats.decide(chat.chat.id, [
        { id: held.id, decision: "approve", inputHash: held.inputHash },
      ]);
      await settledUnheld(chat);
      const [turn] = await turnRecordsOf(chat.chat.id, 1);
      const next = await chat.ask("Did Ben get it?");

      expect({
        pressed,
        code: turn?.code,
        waiting: await heldIds(person),
        answer: next.answer,
        sent: await sentCalls(mail),
      }).toStrictEqual({
        pressed: [
          { id: held.id, outcome: "refused", reason: "permission.denied" },
        ],
        code: "history_revoked",
        waiting: [],
        answer: "Answered.",
        sent: 0,
      });
    });

    it("shows its card without what it would send once a permission its script read with was revoked, which declined it: the run that waited stops, a press on it is answered as decided already, nothing is sent, and the next message is answered", async () => {
      const { person, admin, chat, mail, readA } = await readThenSend(
        says("Answered.")
      );
      await chat.ask("Send Ben the mail.");
      const held = await waitingOne(person, chat.chat.id);
      await revokedAs(admin, readA);
      // A page opened now.
      const read = waitingOf(
        await waitsOf(person.api.chats, chat.chat.id),
        "action"
      );
      await settledUnheld(chat);
      const { decided: pressed } = await person.api.chats.decide(chat.chat.id, [
        { id: held.id, decision: "approve", inputHash: held.inputHash },
      ]);
      const next = await chat.ask("Did Ben get it?");

      expect({
        card:
          "refused" in read
            ? read.refused?.code
            : read.found.map(({ action }) => action),
        pressed,
        waiting: await heldIds(person),
        answer: next.answer,
        sent: await sentCalls(mail),
      }).toStrictEqual({
        card: "permission.denied",
        pressed: [{ id: held.id, outcome: "duplicate" }],
        waiting: [],
        answer: "Answered.",
        sent: 0,
      });
    });

    it("is declined as its guard stops the run that waited on it, set up again after a restart once a permission its script read with was revoked: nothing is sent, and the next message is answered", async () => {
      const { person, admin, chat, mail, readA } = await readThenSend(
        says("Answered.")
      );
      const asked = await chat.ask("Send Ben the mail.");
      await waitingOne(person, chat.chat.id);
      await revokedAs(admin, readA);
      // Its object restarts, and its guard stops the run as it is set up
      // again: what it read from A is no longer its to read.
      await restartObject(chatObjectOf(chat.stub, chat.chat.id));
      await settledUnheld(chat);
      const [turn] = await turnRecordsOf(chat.chat.id, 1);
      const next = await chat.ask("Did Ben get it?");

      expect({
        outcome: asked.outcome,
        code: turn?.code,
        waiting: await heldIds(person),
        answer: next.answer,
        sent: await sentCalls(mail),
      }).toStrictEqual({
        outcome: "waiting",
        code: "history_revoked",
        waiting: [],
        answer: "Answered.",
        sent: 0,
      });
    });

    it("is left out of its person's Inbox once a permission its script read with was revoked, and declined as the Inbox is read: a change another chat of theirs holds is still listed with its input, and nothing is sent", async () => {
      const { person, admin, chat, mail, readA } = await readThenSend(
        codeStep(`return (await ${send("Two")}).pending?.id ?? null;`),
        says("Answered.")
      );
      await chat.ask("Send Ben the mail.");
      const held = await waitingOne(person, chat.chat.id);
      // Another chat of theirs, whose script read nothing.
      const other = await chatIn(chat.stub, "Questions", person.userId);
      await askIn(chat.stub, other.id, { text: "Send Ben another.", model });
      const otherHeld = await waitingOne(person, other.id);
      await revokedAs(admin, readA);

      const listed = await inboxHeld(person);
      const inConnect = await connectDb()
        .prepare("SELECT id FROM pending_actions WHERE id = ?")
        .bind(held.id)
        .first();

      expect({
        listed: listed.map(({ id, input }) => ({ id, input })),
        inConnect,
        sent: await sentCalls(mail),
      }).toStrictEqual({
        listed: [{ id: otherHeld.id, input: otherHeld.input }],
        inConnect: null,
        sent: 0,
      });
      await settledUnheld(chat);
      await endedAs(person, { ...chat, chat: other }, otherHeld, "decline");
    });

    it("is left out of its person's Inbox while what its script read can't be checked, and listed again with its input once it can: nothing is declined or sent meanwhile", async () => {
      const { person, chat, mail } = await readThenSend(says("Answered."));
      await chat.ask("Send Ben the mail.");
      const held = await waitingOne(person, chat.chat.id);
      // Connect can't say whose the connection the script read is.
      const restore = await setObjectEnv(
        chatObjectOf(chat.stub, chat.chat.id),
        {
          CONNECT: connectFailing("connectionAccess", Number.POSITIVE_INFINITY)
            .CONNECT,
        }
      );
      let away: PendingAction[];
      try {
        away = await inboxHeld(person);
      } finally {
        await restore();
      }
      const listed = await inboxHeld(person);

      expect({
        away: away.map(({ id }) => id),
        listed: listed.map(({ id, input }) => ({ id, input })),
        sent: await sentCalls(mail),
      }).toStrictEqual({
        away: [],
        listed: [{ id: held.id, input: held.input }],
        sent: 0,
      });
      await endedAs(person, chat, held, "decline");
    });
  }
);

/**
 * Connect, as the chat's object reaches it: the answer to the send of
 * `subject` kept on its way back until `gate` opens, and its first
 * `failing` declines out of reach.
 */
const connectHoldingSend = (subject: string, failing: number) => {
  const gate = { open: false, waiting: false };
  const declines = { failing };
  const CONNECT = new Proxy(env.CONNECT, {
    get: (target, name): unknown => {
      const value: unknown = Reflect.get(target, name);
      if (typeof value !== "function") {
        return value;
      }
      if (name === "declineUnwaited") {
        return async (...args: unknown[]): Promise<unknown> => {
          await Promise.resolve();
          if (declines.failing > 0) {
            declines.failing -= 1;
            throw new Error("Connect is out of reach");
          }
          return await Reflect.apply(value, target, args);
        };
      }
      return name === "call"
        ? async (...args: unknown[]): Promise<unknown> => {
            const answer: unknown = await Reflect.apply(value, target, args);
            if (JSON.stringify(args).includes(`"subject":"${subject}"`)) {
              gate.waiting = true;
              while (!gate.open) {
                // oxlint-disable-next-line no-await-in-loop -- until the test lets it go
                await scheduler.wait(10);
              }
            }
            return answer;
          }
        : (...args: unknown[]): unknown => Reflect.apply(value, target, args);
    },
  });
  return { gate, declines, CONNECT };
};

/** Whether `batches` hold a write of the task that waits on a held write. */
const writesTheWait = (batches: readonly (readonly StorageWrite[])[]) =>
  batches.some((writes) =>
    writes.some(
      (write) =>
        write.type === "task" && write.value.kind === "grasp.held-waits"
    )
  );

describe("a held change whose turn ended", setUpTime, () => {
  it("is declined once its run ends revoked after connect held it, though connect couldn't be reached as the turn stopped: never listed, approved nor sent", async () => {
    const { person, mail, chat } = await setUp(
      [],
      codeStep(
        `const asked = async (call) => { try { return (await call()).pending?.id ?? "ran"; } catch (error) { return String(error.message); } }; const [, one] = await Promise.all([${heldSearch}.catch(() => null), asked(() => ${send("One")})]); return { one, after: await asked(() => tools.chatInfo()) };`
      ),
      says("Not sent.")
    );
    const admin = await signedInApi(idp, "admin");
    const other = await appConnection([], mailWithSearch, {
      audience: "everyone",
    });
    // A permission of its agent the script never reads with.
    const extra = await requestGranted(idp, admin, {
      subject: chat.agent,
      object: { type: "connection", connectionId: other.id },
      actions: ["mail.search"],
      binding: "OTHER",
    });
    // Connect out of reach for every decline until the turn has ended.
    const connect = connectHoldingSend("none", Number.POSITIVE_INFINITY);
    const restore = await setObjectEnv(chatObjectOf(chat.stub, chat.chat.id), {
      CONNECT: connect.CONNECT,
    });
    let held: PendingAction | undefined;
    try {
      const reply = (async () => {
        try {
          await chat.ask("Send Ben the mail.");
        } catch {
          // Ended either way.
        }
      })();
      // Connect held the change and the chat kept it, the script still
      // under way at the search.
      await vi.waitFor(
        async () => {
          await expect(mail.holding()).resolves.toBeTruthy();
          await expect(chatWaitsOn(chat)).resolves.not.toBeNull();
        },
        { timeout: 20_000, interval: 50 }
      );
      await admin.api.permissions.revoke(extra);
      await mail.release();
      await reply;
      await turnEnded(chat);
      [held] = await heldFor(person, "grasp");
    } finally {
      connect.declines.failing = 0;
      await restore();
    }
    if (held === undefined) {
      throw new Error("Expected connect to hold the change");
    }

    await expect(
      afterItsTurn(person, mail, held.id, held.inputHash)
    ).resolves.toStrictEqual(declinedForGood);
  });

  it("is declined once its turn, set up again after a restart, can't be checked, though connect couldn't be reached as the turn stopped", async () => {
    const { person, mail, chat } = await setUp([], sendStep, says("Not sent."));
    const { held } = await heldOnHost(person, chat);
    const connect = connectFailing("declineUnwaited", 1);
    const stopped = await hostedOn(
      chat,
      {
        env: { CONNECT: connect.CONNECT },
        turnGuard: async () => {
          await Promise.resolve();
          throw agentErrors.create("agent.turn_unchecked");
        },
      },
      async (hosted) => {
        await hosted.settled();
        return hosted.records().map(({ outcome }) => outcome);
      }
    );

    expect({
      stopped: stopped.length,
      declineTried: connect.left.times,
      ...(await afterItsTurn(person, mail, held.id, held.inputHash)),
    }).toStrictEqual({ stopped: 1, declineTried: 0, ...declinedForGood });
  });

  it("is declined as its person stops the turn while connect is still answering the call that holds it", async () => {
    const { person, mail, chat } = await setUp([], sendStep, says("Not sent."));
    const connect = connectHoldingSend("One", 0);
    const restore = await setObjectEnv(chatObjectOf(chat.stub, chat.chat.id), {
      CONNECT: connect.CONNECT,
    });
    let held: PendingAction | undefined;
    try {
      const reply = (async () => {
        try {
          await chat.ask("Send Ben the mail.");
        } catch {
          // Ended either way.
        }
      })();
      await vi.waitFor(
        () => {
          expect(connect.gate.waiting).toBeTruthy();
        },
        { timeout: 20_000, interval: 20 }
      );
      [held] = await heldFor(person, "grasp");
      await person.api.chats.cancel(chat.chat.id);
      connect.gate.open = true;
      await reply;
      await turnEnded(chat);
      await vi.waitFor(
        async () => {
          await expect(heldFor(person, "grasp")).resolves.toStrictEqual([]);
        },
        { timeout: 20_000, interval: 50 }
      );
    } finally {
      connect.gate.open = true;
      await restore();
    }
    if (held === undefined) {
      throw new Error("Expected connect to hold the change");
    }

    await expect(
      afterItsTurn(person, mail, held.id, held.inputHash)
    ).resolves.toStrictEqual(declinedForGood);
  });

  it("is declined as the turn its person stopped settles after a restart that came before the stop reached connect", async () => {
    const { person, mail, chat } = await setUp([], sendStep, says("Not sent."));
    const { held } = await heldOnHost(person, chat);
    // The stop's decline never reaches connect before the restart.
    const unreached = { open: false, cut: 1 };
    const gates: HostGates = {
      env: {
        CONNECT: connectBefore("declineUnwaited", async () => {
          if (unreached.cut === 0) {
            return;
          }
          unreached.cut -= 1;
          while (!unreached.open) {
            // oxlint-disable-next-line no-await-in-loop -- until the restart
            await scheduler.wait(10);
          }
          throw new Error("The object restarted");
        }),
      },
    };
    const outcomes = await hostedOn(chat, gates, async (hosted) => {
      let cut = false;
      gates.stored = () => {
        if (!cut) {
          cut = true;
          throw new Error("The object restarted");
        }
      };
      const stopping = (async () => {
        try {
          // As its person's Stop: kept first (`StoppedDoc`), then pi's run
          // stopped.
          await hosted.harness().abort(hosted.harness().activeTurn());
        } catch {
          // Cut short by the restart.
        }
      })();
      await vi.waitFor(
        () => {
          expect(cut).toBeTruthy();
        },
        { timeout: 20_000, interval: 10 }
      );
      gates.stored = undefined;
      unreached.open = true;
      await stopping;
      await hosted.reopen();
      await hosted.settled();
      return { cut, records: hosted.records().map(({ outcome }) => outcome) };
    });

    expect({
      outcomes,
      ...(await afterItsTurn(person, mail, held.id, held.inputHash)),
    }).toStrictEqual({
      outcomes: { cut: true, records: ["cancelled"] },
      ...declinedForGood,
    });
  });

  it("is declined as its watchdog stops the turn overdue after connect held it, before its run parked on it", async () => {
    const { person, mail, chat } = await setUp([], sendStep, says("Not sent."));
    const gate = { reached: false, open: false };
    const stopped = await hostedOn(
      chat,
      {
        // Its watchdog stops any turn that committed nothing for 1 ms.
        env: { CHAT_TURN_IDLE_MS: "1" },
        committing: async (batches) => {
          if (gate.open || !writesTheWait(batches)) {
            return;
          }
          gate.reached = true;
          while (!gate.open) {
            // oxlint-disable-next-line no-await-in-loop -- until the test lets it go
            await scheduler.wait(10);
          }
        },
      },
      async (hosted) => {
        const running = hosted
          .harness()
          .run(await hosted.request("Send Ben the mail."));
        await vi.waitFor(
          () => {
            expect(gate.reached).toBeTruthy();
          },
          { timeout: 20_000, interval: 10 }
        );
        const kept = waitsOn(hosted);
        const { person: decider } = await deciderOf(chat.personId);
        const action = await env.CONNECT.pendingAction({
          person: decider,
          id: kept ?? "",
        });
        // The object's alarm, as its heartbeat checks the turn.
        hosted.harness().resume();
        gate.open = true;
        const end = await running;
        await hosted.settled();
        return {
          kept: action?.id === kept,
          stopped: end.stopped ?? null,
          held: action,
        };
      }
    );
    const { held, ...seen } = stopped;
    if (held === null) {
      throw new Error("Expected connect to hold the change");
    }

    expect({
      seen,
      ...(await afterItsTurn(person, mail, held.id, held.inputHash)),
    }).toStrictEqual({
      seen: { kept: true, stopped: "overdue" },
      ...declinedForGood,
    });
  });

  it("is declined in connect once its person is no longer a member, as the turn that waited on it is set up again and stops for them", async () => {
    const { person, mail, chat } = await setUp([], sendStep, says("Not sent."));
    const { held } = await heldOnHost(person, chat);
    await env.DB.prepare("DELETE FROM members WHERE user_id = ?")
      .bind(person.userId)
      .run();
    const stopped = await hostedOn(chat, {}, async (hosted) => {
      await hosted.settled();
      return hosted.records().map(({ outcome }) => outcome);
    });
    const { results } = await connectDb()
      .prepare("SELECT id FROM pending_actions WHERE id = ?")
      .bind(held.id)
      .all();

    expect({
      stopped: stopped.length,
      inConnect: results.length,
      sent: await sentCalls(mail),
    }).toStrictEqual({ stopped: 1, inConnect: 0, sent: 0 });
  });

  it("is declined once pi no longer holds the task its run waited on, after a restart", async () => {
    const { person, mail, chat } = await setUp([], sendStep, says("Not sent."));
    const { held } = await heldOnHost(person, chat);
    await runInDurableObject(
      chatObjectOf(chat.stub, chat.chat.id),
      (_instance, state) => {
        state.storage.sql.exec(
          "DELETE FROM pi_tasks WHERE json_extract(record, '$.kind') = 'grasp.held-waits'"
        );
      }
    );
    await restartObject(chatObjectOf(chat.stub, chat.chat.id));

    await expect(
      afterItsTurn(person, mail, held.id, held.inputHash)
    ).resolves.toStrictEqual(declinedForGood);
  });
});

/** Asks `text` on the Harness `hosted` hosts, in the background. */
const runIn = (hosted: HostedHarness, text: string) => {
  void (async () => {
    try {
      await hosted.harness().run(await hosted.request(text));
    } catch {
      // Ends with the Harness, as the run waits on.
    }
  })();
};

/** A guard of the chat's turn with nothing to stop or withhold. */
const cleanGuard = { withheld: [], sources: [] };

/**
 * Checks `id` on the Harness `hosted` hosts (`ChatHarness.heldChecked`),
 * its guard held until `release` resolves: `reading` once it is.
 */
const checkHeldOpen = (hosted: HostedHarness, personId: string, id: string) => {
  const guard = Promise.withResolvers<null>();
  const state = { reading: false };
  const checked = hosted.harness().heldChecked(id, {
    personId,
    runOpen: false,
    guard: async () => {
      state.reading = true;
      await guard.promise;
      return cleanGuard;
    },
  });
  return {
    checked,
    state,
    release: () => {
      guard.resolve(null);
    },
  };
};

describe("the one check of a held change", setUpTime, () => {
  it("never lets it go once its person stopped the turn while the check read the turn's guard, the stop's own decline failing: nothing sent", async () => {
    const { person, mail, chat } = await setUp([], sendStep, says("Not sent."));
    const { held } = await heldOnHost(person, chat);
    const connect = connectFailing("declineUnwaited", 1);
    const checked = await hostedOn(
      chat,
      { env: { CONNECT: connect.CONNECT } },
      async (hosted) => {
        await hosted.parkedNow();
        const check = checkHeldOpen(hosted, chat.personId, held.id);
        await vi.waitFor(
          () => {
            expect(check.state.reading).toBeTruthy();
          },
          { timeout: 20_000, interval: 10 }
        );
        await hosted.harness().abort(hosted.harness().activeTurn());
        await vi.waitFor(
          () => {
            expect(hosted.records()).toHaveLength(1);
          },
          { timeout: 20_000, interval: 10 }
        );
        check.release();
        const answer = await check.checked;
        await hosted.settled();
        return answer;
      }
    );

    expect({
      checked,
      declineTried: connect.left.times,
      ...(await afterItsTurn(person, mail, held.id, held.inputHash)),
    }).toStrictEqual({ checked: "ended", declineTried: 0, ...declinedForGood });
  });

  it("never stops a later turn, nor declines the change that turn waits on, once a check of a change its stopped turn held ends", async () => {
    const { person, chat } = await setUp(
      [],
      sendStep,
      codeStep(`return (await ${send("Two")}).pending?.id ?? null;`)
    );
    const seen = await hostedOn(chat, {}, async (hosted) => {
      runIn(hosted, "Send Ben the mail.");
      await hosted.parkedNow();
      const first = waitsOn(hosted) ?? "";
      const guard = Promise.withResolvers<null>();
      const reading = { now: false };
      const checking = hosted.harness().heldChecked(first, {
        personId: chat.personId,
        runOpen: false,
        guard: async () => {
          reading.now = true;
          await guard.promise;
          return { withheld: [], sources: [], stop: "person_inactive" };
        },
      });
      await vi.waitFor(
        () => {
          expect(reading.now).toBeTruthy();
        },
        { timeout: 20_000, interval: 10 }
      );
      // Its person stops that turn, and asks again: the next turn waits on
      // a change of its own.
      await hosted.harness().abort(hosted.harness().activeTurn());
      await vi.waitFor(
        () => {
          expect(hosted.records()).toHaveLength(1);
          expect(waitsOn(hosted)).toBeNull();
        },
        { timeout: 20_000, interval: 10 }
      );
      runIn(hosted, "Send Ben the other mail.");
      await vi.waitFor(
        () => {
          expect(waitsOn(hosted)).not.toBeNull();
          expect(hosted.harness().waitsOnPerson()).toBeTruthy();
        },
        { timeout: 20_000, interval: 10 }
      );
      const second = waitsOn(hosted);
      guard.resolve(null);
      const checked = await checking;
      await scheduler.wait(50);
      return {
        checked,
        second,
        waitsOn: waitsOn(hosted),
        parked: hosted.harness().waitsOnPerson(),
        settled: hosted.records().length,
      };
    });
    const waiting = await heldFor(person, "grasp");

    expect({
      ...seen,
      waiting: waiting.map(({ id }) => id),
    }).toStrictEqual({
      // Declined as its own turn ended: decided already.
      checked: "decided",
      second: seen.second,
      waitsOn: seen.second,
      parked: true,
      settled: 1,
      waiting: [seen.second],
    });
  });

  it("shows it, lists it and sends it on approval right after its chat's object restarted, while the task that waits on it asks connect after it", async () => {
    const { person, mail, chat } = await setUp([], sendStep, says("Sent."));
    const { held } = await heldOnHost(person, chat);
    await restartObject(chatObjectOf(chat.stub, chat.chat.id));
    // The first ask after it, the task's as the chat opens, held.
    const asking = { reached: false, open: false };
    const restore = await setObjectEnv(chatObjectOf(chat.stub, chat.chat.id), {
      CONNECT: connectBefore("heldCall", async () => {
        if (asking.reached) {
          return;
        }
        asking.reached = true;
        while (!asking.open) {
          // oxlint-disable-next-line no-await-in-loop -- until the test lets it go
          await scheduler.wait(10);
        }
      }),
    });
    let seen: unknown;
    try {
      // As it opens, the chat asks connect after the change it waits on.
      await inboxHeld(person);
      await vi.waitFor(
        () => {
          expect(asking.reached).toBeTruthy();
        },
        { timeout: 20_000, interval: 10 }
      );
      const card = await waitsOf(person.api.chats, chat.chat.id);
      const listed = await inboxHeld(person);
      seen = {
        card: stepStatesOf(card)?.states,
        listed: listed.map(({ id }) => id),
        approved: await settledOutcome(
          person.api.pendingActions.confirm(held.id, held.inputHash)
        ),
      };
    } finally {
      asking.open = true;
      await restore();
    }
    // Sent once the task that waits heard it was approved.
    try {
      await vi.waitFor(
        async () => {
          await expect(sentCalls(mail)).resolves.toBe(1);
        },
        { timeout: 20_000, interval: 50 }
      );
    } catch {
      // Compared below, with what was seen.
    }
    const sent = await sentCalls(mail);
    // Its last request answered here, not by the next test's script.
    await decidedTurnEnded(chat);

    expect({ seen, sent }).toStrictEqual({
      seen: { card: ["waiting"], listed: [held.id], approved: "ok" },
      sent: 1,
    });
    // Its answer settled too: still on its way, its request would take the
    // next test's first reply.
    await decidedTurnEnded(chat);
  });

  it("is declined once the task pi holds for its run waits on another change, after a restart", async () => {
    const { person, mail, chat } = await setUp([], sendStep, says("Not sent."));
    const { held } = await heldOnHost(person, chat);
    await runInDurableObject(
      chatObjectOf(chat.stub, chat.chat.id),
      (_instance, state) => {
        state.storage.sql.exec(
          "UPDATE pi_tasks SET record = json_set(record, '$.input.id', ?) WHERE json_extract(record, '$.kind') = 'grasp.held-waits'",
          crypto.randomUUID()
        );
      }
    );
    await restartObject(chatObjectOf(chat.stub, chat.chat.id));

    await expect(
      afterItsTurn(person, mail, held.id, held.inputHash)
    ).resolves.toStrictEqual(declinedForGood);
  });
});

/** How a chat's row in its person's list stands. */
interface ListedRow {
  running: boolean;
  waiting: boolean;
  unread: boolean;
}

/**
 * `chat`'s row in its person's list as each push of the list leaves it,
 * each change once, and a wait for the push that makes `test` true of it
 * (`until`), driven by the pushes alone.
 */
const listFollowed = async (person: SetUp["person"], chat: SetUp["chat"]) => {
  const rows: ListedRow[] = [];
  const waiters = new Set<{
    test: (row: ListedRow) => boolean;
    told: () => void;
  }>();
  await person.api.chats.watchList((update) => {
    const listed = update.chats.find(({ id }) => id === chat.chat.id);
    if (listed === undefined) {
      return;
    }
    const row = {
      running: listed.running,
      waiting: listed.waiting,
      unread: listed.unread,
    };
    const last = rows.at(-1);
    if (
      last?.running !== row.running ||
      last.waiting !== row.waiting ||
      last.unread !== row.unread
    ) {
      rows.push(row);
    }
    for (const waiter of waiters) {
      if (waiter.test(row)) {
        waiters.delete(waiter);
        waiter.told();
      }
    }
  });
  return {
    rows,
    /** Once the row's last push makes `test` true: now, or at the push that does. */
    until: async (test: (row: ListedRow) => boolean): Promise<void> => {
      const last = rows.at(-1);
      if (last !== undefined && test(last)) {
        return;
      }
      const pushed = Promise.withResolvers<null>();
      waiters.add({
        test,
        told: () => {
          pushed.resolve(null);
        },
      });
      await pushed.promise;
    },
  };
};

/** `chat`'s row as its person's list reads it now. */
const rowNow = async (
  person: SetUp["person"],
  chat: SetUp["chat"]
): Promise<ListedRow | undefined> => {
  const listed = await person.api.chats.list();
  const row = listed.find(({ id }) => id === chat.chat.id);
  return row === undefined
    ? undefined
    : { running: row.running, waiting: row.waiting, unread: row.unread };
};

describe("a chat whose change waits, in its person's list", setUpTime, () => {
  it("is marked waiting while the change waits; once approved, working while the answer is written, then unread, the mark gone", async () => {
    // The decision's answer, held as it is written.
    const sent = pausedReply(says("Sent."), 0);
    const { person, chat } = await setUp([], sendStep, sent.reply);
    try {
      const list = await listFollowed(person, chat);
      await chat.ask("Send Ben the mail.");
      await list.until(({ waiting }) => waiting);
      const waits = await rowNow(person, chat);
      const held = await waitingOne(person, chat.chat.id);
      await person.api.chats.decide(chat.chat.id, [
        { id: held.id, decision: "approve", inputHash: held.inputHash },
      ]);
      await sent.reached;
      await list.until(({ running }) => running);
      const writing = list.rows.at(-1);
      sent.release();
      const answer = await decidedTurnEnded(chat);
      await list.until(({ unread }) => unread);

      expect({
        waits,
        writing,
        answer,
        now: await rowNow(person, chat),
        // Working wins: never both at once.
        both: list.rows.filter(({ running, waiting }) => running && waiting),
      }).toStrictEqual({
        waits: { running: false, waiting: true, unread: false },
        writing: { running: true, waiting: false, unread: false },
        answer: "Sent.",
        now: { running: false, waiting: false, unread: true },
        both: [],
      });
    } finally {
      sent.release();
    }
  });

  it("loses the mark once the change is declined and the turn answered", async () => {
    const { person, chat } = await setUp([], sendStep, says("Not sent."));
    const list = await listFollowed(person, chat);
    await chat.ask("Send Ben the mail.");
    await list.until(({ waiting }) => waiting);
    const answer = await declined(person, chat);
    await list.until(({ running, waiting }) => !running && !waiting);

    expect({ answer, now: await rowNow(person, chat) }).toStrictEqual({
      answer: "Not sent.",
      now: { running: false, waiting: false, unread: true },
    });
  });

  it("loses the mark once its person stops the turn, which declines the change", async () => {
    const { person, chat } = await setUp([], sendStep, says("Never."));
    const list = await listFollowed(person, chat);
    await chat.ask("Send Ben the mail.");
    await list.until(({ waiting }) => waiting);
    await person.api.chats.cancel(chat.chat.id);
    await list.until(({ running, waiting }) => !running && !waiting);
    await vi.waitFor(async () => {
      await expect(heldFor(person, "grasp")).resolves.toStrictEqual([]);
    });

    await expect(rowNow(person, chat)).resolves.toMatchObject({
      running: false,
      waiting: false,
    });
  });

  it("keeps the mark through a restart of the chat's object, and loses it once the change is decided after", async () => {
    const { person, chat } = await setUp([], sendStep, says("Sent."));
    const list = await listFollowed(person, chat);
    await chat.ask("Send Ben the mail.");
    await list.until(({ waiting }) => waiting);
    const held = await waitingOne(person, chat.chat.id);
    await restartObject(chatObjectOf(chat.stub, chat.chat.id));
    // Opened again as its page reads what waits.
    await waitingOne(person, chat.chat.id);
    const restarted = await rowNow(person, chat);
    await person.api.pendingActions.confirm(held.id, held.inputHash);
    const answer = await decidedTurnEnded(chat);
    await list.until(({ running, waiting }) => !running && !waiting);

    expect({
      restarted,
      answer,
      now: await rowNow(person, chat),
    }).toStrictEqual({
      restarted: { running: false, waiting: true, unread: false },
      answer: "Sent.",
      now: { running: false, waiting: false, unread: true },
    });
  });

  it("loses the mark once its object, restarted after a Stop whose decline connect couldn't take, declines the change as its person's Inbox reads it", async () => {
    const { person, chat } = await setUp([], sendStep, says("Never."));
    const list = await listFollowed(person, chat);
    await chat.ask("Send Ben the mail.");
    await list.until(({ waiting }) => waiting);
    // Its person's Stop: the turn ends, its decline not reaching connect,
    // and the change still waits, with no run parked on it.
    const { CONNECT: connect } = env;
    Reflect.set(env, "CONNECT", declineUnreachable(connect));
    try {
      await person.api.chats.cancel(chat.chat.id);
      await vi.waitFor(async () => {
        await expect(rowNow(person, chat)).resolves.toMatchObject({
          running: false,
        });
      });
    } finally {
      Reflect.set(env, "CONNECT", connect);
    }
    const stopped = await rowNow(person, chat);
    await restartObject(chatObjectOf(chat.stub, chat.chat.id));
    // The Inbox checks it, which opens the chat's object again: declined
    // now, it is listed no more.
    const inbox = await inboxHeld(person);
    await list.until(({ running, waiting }) => !running && !waiting);

    expect({
      stopped,
      inbox,
      waits: await chatWaitsOn(chat),
      now: await rowNow(person, chat),
    }).toMatchObject({
      stopped: { running: false, waiting: true },
      inbox: [],
      waits: null,
      now: { running: false, waiting: false },
    });
  });

  it("loses the mark once its own object gave the turn up", async () => {
    const { person, chat } = await setUp([], sendStep, says("Not sent."));
    const list = await listFollowed(person, chat);
    await chat.ask("Send Ben the mail.");
    await list.until(({ waiting }) => waiting);
    // A stub of its own each time: one a restart broke answers nothing.
    const object = () => chatObjectOf(chat.stub, chat.chat.id);
    // What six opens a reset cut short leave, then a restart: the alarm
    // that wakes it gives the turn up (chat/assistant/conversation.ts
    // `#giveUp`).
    await runInDurableObject(object(), async (_instance, state) => {
      state.storage.kv.put("failedOpens", 6);
      await state.storage.setAlarm(Date.now());
    });
    await restartObject(object());
    const alarmed = await runDurableObjectAlarm(object());
    await list.until(({ running, waiting }) => !running && !waiting);

    expect({
      alarmed,
      now: await rowNow(person, chat),
    }).toMatchObject({
      alarmed: true,
      now: { running: false, waiting: false },
    });
  });

  it("keeps the mark while a question sent to it waits in its queue, and loses it once the change is declined and both are answered", async () => {
    const { person, chat } = await setUp(
      [],
      sendStep,
      // The decision is answered on its own, then the queued question.
      says("Not sent."),
      says("Nothing went out, so there is no mail to copy Ann in on.")
    );
    const list = await listFollowed(person, chat);
    const shown = await followed(person, chat.chat.id);
    const asked = "Send Ben the mail.";
    await chat.ask(asked);
    await list.until(({ waiting }) => waiting);
    const message = "Copy Ann in too.";
    await person.api.chats.send(chat.chat.id, { text: message, model });
    await vi.waitFor(() => {
      expect(shown.queued).toStrictEqual([message]);
    });
    const queued = await rowNow(person, chat);
    await declined(person, chat);
    await list.until(({ running, waiting }) => !running && !waiting);

    expect({
      queued,
      // What the person reads: the code step's calls carry no words.
      said: saidFrom(await transcript(chat.stub, chat.chat.id), asked).filter(
        ({ text }) => text !== ""
      ),
      now: await rowNow(person, chat),
    }).toStrictEqual({
      queued: { running: false, waiting: true, unread: false },
      said: [
        { role: "user", text: asked },
        { role: "assistant", text: "Not sent." },
        { role: "user", text: message },
        {
          role: "assistant",
          text: "Nothing went out, so there is no mail to copy Ann in on.",
        },
      ],
      now: { running: false, waiting: false, unread: true },
    });
  });
});
