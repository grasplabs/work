import type { ChatUpdate } from "@grasp-os/shared/chat";
import type { PendingAction } from "@grasp-os/shared/connect";
import { chatIdSchema } from "@grasp-os/shared/ids";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { chatSession, workspace } from "../src/durable-objects.ts";
import {
  chatOf,
  codeResults,
  codeStep,
  model,
  readResult,
  says,
  setObjectEnv,
  turnEnded,
  waitingStep,
} from "./agent-chat.ts";
import { requestGranted } from "./apps.ts";
import { mockIdp } from "./idp.ts";
import { mailConnection, mailWithSearch } from "./mail-connection.ts";
import type { MailAnswer } from "./mail-server.ts";
import { outcome as settledOutcome, signedInApi } from "./sign-in.ts";
import { connectDb } from "./test-env.ts";

// A code step that held calls for its person waits in place for their
// decision (src/held-steps.ts): the turn goes on in the same run once
// every call of the step is decided, with one result that carries each
// call's answer. These tests start from the ways it can fail: the model is
// asked again while a call of its step is undecided; a call runs twice, or
// runs though declined; a decision lands in another step, or is lost on a
// second press, a second tab or a restart; a stop or a message leaves a
// call waiting behind it.

const idp = mockIdp();

/** Signing people in and granting permissions can be slow on CI. */
const setUpTime = { timeout: 60_000 };

/** The mails the step's code sends, one call each. */
const mails = ["One", "Two", "Three"].map((subject) => ({
  to: "ben@acme.test",
  subject,
}));

/** The model sends `sent` in one code step, each call's pending ID returned. */
const sendStep = (sent: readonly { to: string; subject: string }[] = mails) =>
  codeStep(
    `export default async (self, env) => { const ids = []; for (const mail of ${JSON.stringify(sent)}) { ids.push((await env.connections.call("MAIL", "mail.send", mail)).pending?.id ?? null); } return ids; };`
  );

/** A web address the model wrote, which the person never typed. */
const visited = "https://invoices.example/INV-7";

/**
 * The model searches the mail app for `visited`: a read connect holds as a
 * visit, as its input names a web address the person didn't type.
 */
const visitStep = codeStep(
  `export default async (self, env) => (await env.connections.call("MAIL", "mail.search", { query: ${JSON.stringify(visited)} })).pending?.id ?? null;`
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
  const mail = await mailConnection(plan, mailWithSearch, {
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

/** The chat's Workspace, out of reach, as a binding whose every call throws. */
const away = new Proxy(
  {},
  {
    get: () => () => {
      throw new Error("The Workspace is away");
    },
  }
);

/** The chat's own object, which runs its turn. */
const sessionOf = (chat: Awaited<ReturnType<typeof setUp>>["chat"]) =>
  chatSession(env, {
    workspaceId: chat.id,
    chatId: chatIdSchema.parse(chat.chat.id),
  });

/** Whether connect still holds the action `id`, as its own table has it. */
const stillHeld = async (id: string): Promise<boolean> => {
  const { results } = await connectDb()
    .prepare("SELECT id FROM pending_actions WHERE id = ?")
    .bind(id)
    .all();
  return results.length > 0;
};

/** Two presses at once, as they come back: one decided, one a duplicate. */
const oneDecided: unknown = expect.arrayContaining(["decided", "duplicate"]);

/** What a call that ran answered, whatever it was. */
const answered: unknown = expect.anything();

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
 * What the turn `asked` in `chat` ends in: its ask answers as its step
 * waits on its person, and the turn goes on in the chat's object once
 * they decided, with nobody's call waiting on it (`turnEnded`).
 */
const endOf = async (
  chat: Awaited<ReturnType<typeof setUp>>["chat"],
  asked: Promise<{ outcome: string }>
): Promise<string> => {
  const waiting = await asked;
  expect(waiting.outcome).toBe("waiting");
  return await turnEnded(chat);
};

/** What the step's result handed the model of its held calls. */
const heldAnswers = async (chat: Awaited<ReturnType<typeof setUp>>["chat"]) => {
  const [result] = await codeResults(chat.stub, chat.chat.id);
  return readResult(result?.text).held;
};

describe("a step that held calls", setUpTime, () => {
  it("asks the model nothing until its last call is decided, then once, with every call's answer", async () => {
    const { person, mail, chat } = await setUp(sendStep(), says("All sent."));
    const asked = chat.ask("Send Ben the three mails.");

    const {
      step,
      held: [one, two, three],
    } = await waitingStep(person, chat.chat.id, 3);
    const before = chat.provider.requests.length;
    const first = await person.api.chats.decide(chat.chat.id, step.step, [
      approve(one ?? (await Promise.reject(new Error("no first")))),
    ]);
    const second = await person.api.chats.decide(chat.chat.id, step.step, [
      approve(two ?? (await Promise.reject(new Error("no second")))),
    ]);
    const meanwhile = chat.provider.requests.length;
    const third = await person.api.chats.decide(chat.chat.id, step.step, [
      approve(three ?? (await Promise.reject(new Error("no third")))),
    ]);
    const answer = await endOf(chat, asked);

    expect({
      decided: [first, second, third].map((each) =>
        each.map(({ outcome }) => outcome)
      ),
      asked: meanwhile - before,
      after: chat.provider.requests.length - before,
      answer,
      held: await heldAnswers(chat),
      sent: await mail.did(),
      waiting: await person.api.pendingActions.list(),
    }).toStrictEqual({
      decided: [["decided"], ["decided"], ["decided"]],
      asked: 0,
      after: 1,
      answer: "All sent.",
      held: [one, two, three].map((held) => ({
        id: held?.id,
        action: "mail.send",
        output: answered,
      })),
      sent: { calls: 3, sent: mails },
      waiting: [],
    });
  });

  it("goes on once with Approve all, and runs each call once", async () => {
    const { person, mail, chat } = await setUp(sendStep(), says("Sent."));
    const asked = chat.ask("Send Ben the three mails.");

    const { step, held } = await waitingStep(person, chat.chat.id, 3);
    const decided = await person.api.chats.decide(
      chat.chat.id,
      step.step,
      held.map(approve)
    );
    await endOf(chat, asked);

    const results = await codeResults(chat.stub, chat.chat.id);
    expect({
      decided: decided.map(({ outcome }) => outcome),
      sent: await mail.did(),
      results: results.length,
    }).toStrictEqual({
      decided: ["decided", "decided", "decided"],
      sent: { calls: 3, sent: mails },
      results: 1,
    });
  });

  it("runs what was approved, and hands the model a plain refusal for what was declined", async () => {
    const { person, mail, chat } = await setUp(sendStep(), says("Two sent."));
    const asked = chat.ask("Send Ben the three mails.");

    const {
      step,
      held: [one, two, three],
    } = await waitingStep(person, chat.chat.id, 3);
    if (one === undefined || two === undefined || three === undefined) {
      throw new Error("Expected three held calls");
    }
    await person.api.chats.decide(chat.chat.id, step.step, [
      approve(one),
      decline(two),
      approve(three),
    ]);
    await endOf(chat, asked);

    expect({
      held: await heldAnswers(chat),
      sent: await mail.did(),
      waiting: await person.api.pendingActions.list(),
    }).toStrictEqual({
      held: [
        { id: one.id, action: "mail.send", output: answered },
        { id: two.id, action: "mail.send", notRun: "the person declined it" },
        { id: three.id, action: "mail.send", output: answered },
      ],
      sent: { calls: 2, sent: [mails[0], mails[2]] },
      waiting: [],
    });
  });

  it("tells the chat's pages each time its waiting step changes: a call decided, and the step gone on", async () => {
    const { person, chat } = await setUp(
      sendStep(mails.slice(0, 2)),
      says("Sent.")
    );
    // What the page last heard of what waits (`ChatUpdate.held`).
    let heard = 0;
    await chat.stub.watch(
      chat.chat.id,
      chat.personId,
      null,
      async (update: ChatUpdate) => {
        heard = update.held;
        await Promise.resolve();
      }
    );
    const asked = chat.ask("Send Ben the two mails.");
    const {
      step,
      held: [one, two],
    } = await waitingStep(person, chat.chat.id, 2);
    if (one === undefined || two === undefined) {
      throw new Error("Expected two held calls");
    }
    const waiting = heard;
    await person.api.chats.decide(chat.chat.id, step.step, [approve(one)]);
    await vi.waitFor(() => {
      expect(heard).toBeGreaterThan(waiting);
    });
    const afterOne = heard;
    await person.api.chats.decide(chat.chat.id, step.step, [approve(two)]);
    await endOf(chat, asked);

    await vi.waitFor(() => {
      expect(heard).toBeGreaterThan(afterOne);
    });
    await expect(person.api.chats.heldStep(chat.chat.id)).resolves.toBeNull();
  });

  it("keeps one decision, from a second press or a second tab, and shows it to each", async () => {
    const { person, mail, chat } = await setUp(
      sendStep(mails.slice(0, 2)),
      says("Sent.")
    );
    const asked = chat.ask("Send Ben the two mails.");

    const {
      step,
      held: [one, two],
    } = await waitingStep(person, chat.chat.id, 2);
    if (one === undefined || two === undefined) {
      throw new Error("Expected two held calls");
    }
    // Two presses at once, then one from another tab: one decision.
    const presses = await Promise.all([
      person.api.chats.decide(chat.chat.id, step.step, [approve(one)]),
      person.api.chats.decide(chat.chat.id, step.step, [approve(one)]),
    ]);
    const otherTab = await person.api.chats.decide(chat.chat.id, step.step, [
      decline(one),
    ]);
    // What a reload or another tab reads meanwhile: one decided, one
    // waiting, the turn still at that step.
    const read = await person.api.chats.heldStep(chat.chat.id);
    const before = await mail.did();
    await person.api.chats.decide(chat.chat.id, step.step, [approve(two)]);
    await endOf(chat, asked);

    expect({
      presses: presses.flatMap((each) => each.map(({ outcome }) => outcome)),
      otherTab: otherTab.map(({ outcome }) => outcome),
      read: read?.calls.map(({ id, state }) => ({ id, state })),
      before,
      sent: await mail.did(),
    }).toStrictEqual({
      presses: oneDecided,
      otherTab: ["duplicate"],
      read: [
        { id: one.id, state: "decided" },
        { id: two.id, state: "waiting" },
      ],
      before: { calls: 0, sent: [] },
      sent: { calls: 2, sent: mails.slice(0, 2) },
    });
  });

  it("declines what still waits when the person writes instead, and answers what they wrote in the same turn", async () => {
    const { person, mail, chat } = await setUp(
      sendStep(mails.slice(0, 1)),
      says("Here is the draft instead.")
    );
    const asked = chat.ask("Send Ben the mail.");

    await waitingStep(person, chat.chat.id, 1);
    // Sent as the page sends it while the turn runs: queued into it.
    await person.api.chats.send(chat.chat.id, {
      text: "No, show me the draft first.",
      model,
    });
    const answer = await endOf(chat, asked);

    const sentToModel = JSON.stringify(chat.provider.requests.at(-1)?.body);
    expect({
      answer,
      held: await heldAnswers(chat),
      sent: await mail.did(),
      waiting: await person.api.pendingActions.list(),
      steered: sentToModel.includes("No, show me the draft first."),
    }).toStrictEqual({
      answer: "Here is the draft instead.",
      held: [
        expect.objectContaining({
          notRun: "the person wrote instead: No, show me the draft first.",
        }),
      ],
      sent: { calls: 0, sent: [] },
      waiting: [],
      steered: true,
    });
  });

  it("waits in place on a read that would visit a web address the person didn't type, runs it once approved, and goes on with its answer in the same run", async () => {
    const { person, mail, chat } = await setUp(
      visitStep,
      says("The page lists it.")
    );
    const asked = chat.ask("Look the invoice up.");

    const {
      step,
      held: [held],
    } = await waitingStep(person, chat.chat.id, 1);
    if (held === undefined) {
      throw new Error("Expected a held visit");
    }
    const before = {
      requests: chat.provider.requests.length,
      searched: await mail.searched(),
    };
    const decided = await person.api.chats.decide(chat.chat.id, step.step, [
      approve(held),
    ]);
    const answer = await endOf(chat, asked);
    const results = await codeResults(chat.stub, chat.chat.id);

    expect({
      visits: held.visits,
      before: before.searched,
      decided: decided.map(({ outcome }) => outcome),
      asked: chat.provider.requests.length - before.requests,
      answer,
      results: results.length,
      held: await heldAnswers(chat),
      searched: await mail.searched(),
      waiting: await person.api.pendingActions.list(),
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

  it("declines a visit that waits when the person writes instead, and visits nothing", async () => {
    const { person, mail, chat } = await setUp(
      visitStep,
      says("I won't open it.")
    );
    const asked = chat.ask("Look the invoice up.");

    const {
      held: [held],
    } = await waitingStep(person, chat.chat.id, 1);
    await person.api.chats.send(chat.chat.id, {
      text: "Don't open that page.",
      model,
    });
    const answer = await endOf(chat, asked);

    expect({
      visits: held?.visits,
      answer,
      held: await heldAnswers(chat),
      searched: await mail.searched(),
      waiting: await person.api.pendingActions.list(),
    }).toStrictEqual({
      visits: [visited],
      answer: "I won't open it.",
      held: [
        {
          id: held?.id,
          action: "mail.search",
          notRun: "the person wrote instead: Don't open that page.",
        },
      ],
      searched: [],
      waiting: [],
    });
  });

  it("declines what still waits once the person stops the turn", async () => {
    const { person, mail, chat } = await setUp(sendStep(mails.slice(0, 2)));
    const asked = chat.ask("Send Ben the two mails.");

    await waitingStep(person, chat.chat.id, 2);
    const waiting = await asked;
    const stopped = await person.api.chats.cancel(chat.chat.id);
    await turnEnded(chat);

    expect({
      outcome: waiting.outcome,
      stopped,
      // Its step ended where it stood, as pi ends a call it stopped.
      results: await codeResults(chat.stub, chat.chat.id),
      sent: await mail.did(),
      waiting: await person.api.pendingActions.list(),
    }).toStrictEqual({
      outcome: "waiting",
      stopped: { dropped: [] },
      results: [{ isError: true, text: "Tool executeCode was aborted" }],
      sent: { calls: 0, sent: [] },
      waiting: [],
    });
  });

  it("goes on with the answer connect has when a page of the release before confirms through pendingActions", async () => {
    const { person, mail, chat } = await setUp(
      sendStep(mails.slice(0, 1)),
      says("Sent.")
    );
    const asked = chat.ask("Send Ben the mail.");

    const {
      held: [held],
    } = await waitingStep(person, chat.chat.id, 1);
    await person.api.pendingActions.confirm(
      held?.id ?? "",
      held?.inputHash ?? ""
    );
    await endOf(chat, asked);

    expect({
      held: await heldAnswers(chat),
      sent: await mail.did(),
    }).toStrictEqual({
      held: [{ id: held?.id, action: "mail.send", output: answered }],
      sent: { calls: 1, sent: mails.slice(0, 1) },
    });
  });

  it("hands on what a call answered when the person writes instead just as a page of the release before confirms it", async () => {
    const { person, mail, chat } = await setUp(
      sendStep(mails.slice(0, 1)),
      says("Done.")
    );
    const asked = chat.ask("Send Ben the mail.");
    const {
      held: [held],
    } = await waitingStep(person, chat.chat.id, 1);
    if (held === undefined) {
      throw new Error("Expected a held call");
    }
    // At the same moment: the confirmation takes the call in connect, and
    // the message declines it in the step. One of them decides it.
    const [confirmed] = await Promise.all([
      settledOutcome(
        person.api.pendingActions.confirm(held.id, held.inputHash)
      ),
      person.api.chats.send(chat.chat.id, { text: "Actually, wait.", model }),
    ]);
    await endOf(chat, asked);

    const did = await mail.did();
    // What the model is told is what happened, whichever came first.
    expect({
      calls: did.calls,
      confirmed,
      held: await heldAnswers(chat),
    }).toStrictEqual(
      did.calls === 1
        ? {
            calls: 1,
            confirmed: "ok",
            held: [{ id: held.id, action: "mail.send", output: answered }],
          }
        : {
            calls: 0,
            confirmed: "connect.pending_not_found",
            held: [
              {
                id: held.id,
                action: "mail.send",
                notRun: "the person wrote instead: Actually, wait.",
              },
            ],
          }
    );
  });

  it("declines what its code held once a restart cut the code off, and runs none of it again", async () => {
    const { person, mail, chat } = await setUp(
      codeStep(
        `export default async (self, env) => { const { pending } = await env.connections.call("MAIL", "mail.send", ${JSON.stringify(mails[0])}); await env.connections.call("MAIL", "mail.search", { query: "hold-reply" }); return pending?.id ?? null; };`
      ),
      says("It was cut off.")
    );
    const asked = settledOutcome(
      chat.ask("Send Ben the mail, then find his reply.")
    );
    // The send is held, and the code waits on the search's answer.
    await vi.waitFor(
      async () => {
        await expect(mail.holding()).resolves.toBeTruthy();
      },
      { timeout: 20_000, interval: 50 }
    );
    const heldMeanwhile = await person.api.pendingActions.list();
    await runInDurableObject(sessionOf(chat), (_instance, state) => {
      state.abort("Restarted by the test");
    }).catch(() => {
      // Aborting fails the call that aborted: that is the restart.
    });
    await mail.release();
    await runDurableObjectAlarm(sessionOf(chat));
    await asked;
    const answer = await turnEnded(chat);

    expect({
      heldMeanwhile: heldMeanwhile.map(({ action }) => action),
      answer,
      results: await codeResults(chat.stub, chat.chat.id),
      sent: await mail.did(),
      waiting: await person.api.pendingActions.list(),
    }).toStrictEqual({
      heldMeanwhile: ["mail.send"],
      answer: "It was cut off.",
      results: [
        {
          isError: true,
          text: "The code step was cut off by a restart and was not run again.",
        },
      ],
      sent: { calls: 0, sent: [] },
      waiting: [],
    });
  });

  it("declines what still waits once carrying out the person's decision fails, and sends nothing", async () => {
    const { person, mail, chat } = await setUp(
      sendStep(mails.slice(0, 1)),
      says("It failed.")
    );
    const waiting = await chat.ask("Send Ben the mail.");
    const {
      step,
      held: [held],
    } = await waitingStep(person, chat.chat.id, 1);
    if (held === undefined) {
      throw new Error("Expected a held call");
    }
    // The approval reaches the step, which can't reach its Workspace to
    // carry it out.
    const session = sessionOf(chat);
    const restore = await setObjectEnv(session, { WORKSPACES: away });
    let declined: boolean;
    try {
      await session.decide(person.userId, step.step, [approve(held)]);
      declined = await vi.waitFor(
        async () => {
          await expect(stillHeld(held.id)).resolves.toBeFalsy();
          return true;
        },
        { timeout: 20_000, interval: 50 }
      );
    } finally {
      await restore();
    }
    await runDurableObjectAlarm(sessionOf(chat));
    await turnEnded(chat);

    expect({
      outcome: waiting.outcome,
      declined,
      sent: await mail.did(),
      waiting: await person.api.pendingActions.list(),
    }).toStrictEqual({
      outcome: "waiting",
      declined: true,
      sent: { calls: 0, sent: [] },
      waiting: [],
    });
  });

  it("refuses a decision on a call no step waits on, and declines it", async () => {
    const { person, chat } = await setUp(
      sendStep(mails.slice(0, 1)),
      says("Sent.")
    );
    const asked = chat.ask("Send Ben the mail.");
    const {
      step,
      held: [held],
    } = await waitingStep(person, chat.chat.id, 1);
    await person.api.chats.decide(chat.chat.id, step.step, [
      decline(held ?? (await Promise.reject(new Error("none")))),
    ]);
    await endOf(chat, asked);

    // Another chat of theirs knows no step of this one's.
    const other = await chat.stub.createChat(
      "Questions",
      person.userId,
      chat.agent.agentId
    );
    await chat.stub.ask(other.id, { text: "Hi.", model }).catch(() => null);
    const refused = await person.api.chats.decide(other.id, step.step, [
      { id: crypto.randomUUID(), decision: "decline" },
    ]);
    expect(refused.map(({ outcome }) => outcome)).toStrictEqual(["refused"]);
  });

  it("waits again, with why, on a call whose permission went between the decision and its run, and never runs it", async () => {
    const { person, admin, mail, chat, grant } = await setUp(
      sendStep(mails.slice(0, 1)),
      says("It wasn't sent.")
    );
    const asked = chat.ask("Send Ben the mail.");
    const {
      step,
      held: [held],
    } = await waitingStep(person, chat.chat.id, 1);
    if (held === undefined) {
      throw new Error("Expected a held call");
    }
    await admin.api.permissions.revoke(grant);

    await person.api.chats.decide(chat.chat.id, step.step, [approve(held)]);
    const again = await vi.waitFor(
      async () => {
        const read = await person.api.chats.heldStep(chat.chat.id);
        expect(read?.calls[0]?.reason).toBeTruthy();
        return read;
      },
      { timeout: 20_000, interval: 50 }
    );
    const sentMeanwhile = await mail.did();
    await person.api.chats.decide(chat.chat.id, again?.step ?? "", [
      decline(held),
    ]);
    await endOf(chat, asked);

    expect({
      again: again?.calls.map(({ id, state, reason }) => ({
        id,
        state,
        reason,
      })),
      sentMeanwhile,
      held: await heldAnswers(chat),
      sent: await mail.did(),
    }).toStrictEqual({
      again: [{ id: held.id, state: "waiting", reason: "permission.denied" }],
      sentMeanwhile: { calls: 0, sent: [] },
      held: [
        { id: held.id, action: "mail.send", notRun: "the person declined it" },
      ],
      sent: { calls: 0, sent: [] },
    });
  });

  it("never sends an approved call twice though a restart cuts the step off while the outside system has it", async () => {
    const { person, mail, chat } = await setUpWith(
      ["slow"],
      sendStep(mails.slice(0, 1)),
      says("Sent.")
    );
    const asked = chat.ask("Send Ben the mail.");
    const {
      step,
      held: [held],
    } = await waitingStep(person, chat.chat.id, 1);
    if (held === undefined) {
      throw new Error("Expected a held call");
    }
    await person.api.chats.decide(chat.chat.id, step.step, [approve(held)]);
    // Connect took it, and the outside system has it: the step is cut off.
    await vi.waitFor(
      async () => {
        await expect(mail.holding()).resolves.toBeTruthy();
      },
      { timeout: 20_000, interval: 50 }
    );
    const session = chatSession(env, {
      workspaceId: chat.id,
      chatId: chatIdSchema.parse(chat.chat.id),
    });
    await runInDurableObject(session, (_instance, state) => {
      state.abort("Restarted by the test");
    }).catch(() => {
      // Aborting fails the call that aborted: that is the restart.
    });
    await mail.release();
    // Woken by its alarm, as nothing calls it: its caller had its answer
    // as the step began to wait.
    await runDurableObjectAlarm(
      chatSession(env, {
        workspaceId: chat.id,
        chatId: chatIdSchema.parse(chat.chat.id),
      })
    );
    const answer = await endOf(chat, asked);

    // The step ran again and found it taken under its key: never sent
    // again, and the model told its outcome isn't known.
    const did = await mail.did();
    expect({
      answer,
      held: await heldAnswers(chat),
      calls: did.calls,
      waiting: await person.api.pendingActions.list(),
    }).toStrictEqual({
      answer: "Sent.",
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
    // Read again after the restarts, as a reload does: it still waits.
    const {
      step: after,
      held: [held],
    } = await waitingStep(person, chat.chat.id, 1);
    if (held === undefined) {
      throw new Error("Expected a held call");
    }
    const before = chat.provider.requests.length;
    await person.api.chats.decide(chat.chat.id, after.step, [approve(held)]);
    const answer = await turnEnded(chat);

    expect({
      outcome: waiting.outcome,
      sameStep: after.step === step.step,
      answer,
      asked: chat.provider.requests.length - before,
      held: await heldAnswers({ ...chat, stub: workspace(env, chat.id) }),
      sent: await mail.did(),
      waiting: await person.api.pendingActions.list(),
    }).toStrictEqual({
      outcome: "waiting",
      sameStep: true,
      answer: "Sent.",
      asked: 1,
      held: [{ id: held.id, action: "mail.send", output: answered }],
      sent: { calls: 1, sent: mails.slice(0, 1) },
      waiting: [],
    });
  });

  it("ends a call whose day ended before it was approved, and says so", async () => {
    const { person, mail, chat } = await setUp(
      sendStep(mails.slice(0, 1)),
      says("It ended.")
    );
    const asked = chat.ask("Send Ben the mail.");
    const {
      step,
      held: [held],
    } = await waitingStep(person, chat.chat.id, 1);
    if (held === undefined) {
      throw new Error("Expected a held call");
    }
    // Its day ends in connect before the person presses.
    await connectDb()
      .prepare("UPDATE pending_actions SET ends_at = ? WHERE id = ?")
      .bind(Date.now() - 1, held.id)
      .run();
    await person.api.chats.decide(chat.chat.id, step.step, [approve(held)]);
    await endOf(chat, asked);

    expect({
      held: await heldAnswers(chat),
      sent: await mail.did(),
      waiting: await person.api.pendingActions.list(),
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
});
