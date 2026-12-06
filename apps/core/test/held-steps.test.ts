import { agentErrors } from "@grasp-os/shared/agent";
import { waitingOf } from "@grasp-os/shared/chat";
import type { ChatUpdate, ChatWaits } from "@grasp-os/shared/chat";
import type { PendingAction } from "@grasp-os/shared/connect";
import { chatIdSchema } from "@grasp-os/shared/ids";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { AgentConversation } from "../src/agent-conversation.ts";
import { withheldResult } from "../src/agent.ts";
import { chatSession, workspace } from "../src/durable-objects.ts";
import {
  chatOf,
  codeResults,
  conversationIn,
  codeStep,
  decidedHeld,
  decidedNotes,
  decidedTurnEnded,
  model,
  readResult,
  says,
  setObjectEnv,
  steeredObjects,
  transcript,
  turnEnded,
  waitingStep,
} from "./agent-chat.ts";
import { requestGranted } from "./apps.ts";
import { followedChat, heldStepOf, stepIn, waitsOf } from "./chat-follow.ts";
import { inboxHeld } from "./held-in-connect.ts";
import { mockIdp } from "./idp.ts";
import { mailConnection, mailWithSearch } from "./mail-connection.ts";
import type { MailAnswer } from "./mail-server.ts";
import { turnRecordsOf } from "./model-usage.ts";
import { outcome as settledOutcome, signedInApi } from "./sign-in.ts";
import { connectDb } from "./test-env.ts";

// A code step that held a call for its person ends its turn with it
// (src/held-steps.ts): connect decides it, whoever presses (the chat's
// card, the Inbox), and the chat's next turn is told what became of it.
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
 * The calls of the step each read of the chat's pages was sent
 * (`ChatWaits.step`), as a page following the chat hears it: none for no
 * step.
 */
const stepsTold = async (
  person: Awaited<ReturnType<typeof setUp>>["person"],
  chatId: string
): Promise<() => (string[] | null)[]> => {
  const told: (string[] | null)[] = [];
  await person.api.chats.watch(chatId, null, ({ waits }: ChatUpdate) => {
    const read = waits && waitingOf(waits, "step");
    if (read !== undefined && "found" in read) {
      told.push(read.found[0]?.calls.map(({ id }) => id) ?? null);
    }
  });
  return () => told;
};

/** The calls of the step that waits in `waits`; none for no step. */
const callsIn = (waits: ChatWaits) =>
  stepIn(waits)?.calls.map(({ id }) => id) ?? null;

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

describe("a step that held calls", setUpTime, () => {
  it("refuses a script's change after one that waits, and tells the model once, in a turn of its own, how the one that waited went", async () => {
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
    "completes a request for two changes one approval at a time, the first %s: the second waits in the turn that follows, alone, and is made once approved",
    async (_, first, said) => {
      const { person, mail, chat } = await setUp(
        sequentialSendStep(),
        // The turn that follows the first decision asks for the second.
        codeStep(
          `return (await tools.connectionsCall({ connection: "MAIL", action: "mail.send", input: ${JSON.stringify(mails[1])} })).pending?.id ?? null;`
        ),
        says(said)
      );
      const asked = await chat.ask("Send Ben the two mails.");
      expect(asked.outcome).toBe("waiting");

      // The first change waits alone: the second wasn't held beside it.
      const {
        held: [one],
      } = await waitingStep(person, chat.chat.id, 1);
      if (one === undefined) {
        throw new Error("Expected the first change to wait");
      }
      const heldFirst = await inboxHeld(person);
      const waitingFirst = heldFirst.map(({ id }) => id);
      await person.api.chats.decide(chat.chat.id, [
        first === "approve" ? approve(one) : decline(one),
      ]);
      // The turn that follows holds the second, alone.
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

      expect({
        waitingFirst,
        waitingSecond,
        answer,
        // Each decision told once, in the turn after it, as it went.
        held: decidedNotes(chat.provider).map((note) => {
          const [call] = z
            .array(z.object({ id: z.string() }).loose())
            .parse(readResult(note).held);
          return call?.id;
        }),
        sent: await mail.did(),
        waiting: await inboxHeld(person),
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
      });
    }
  );

  it("still tells the model once how a write went when a stop for an earlier turn comes late, after the write was decided", async () => {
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
    // The turn that follows the decided write starts only once the stop
    // for the earlier turn is in. Told by flags: the chat's object runs in
    // its own context.
    const start = { reached: false, held: true };
    // oxlint-disable-next-line typescript/unbound-method -- called with its object below
    const following = AgentConversation.prototype.followUp;
    const followUp = vi
      .spyOn(AgentConversation.prototype, "followUp")
      .mockImplementation(async function followUp(
        this: AgentConversation,
        ...args
      ) {
        start.reached = true;
        while (start.held) {
          // oxlint-disable-next-line no-await-in-loop -- until let go
          await scheduler.wait(10);
        }
        await following.apply(this, args);
      });
    try {
      await person.api.chats.decide(chat.chat.id, [
        approve(one ?? (await Promise.reject(new Error("no held call")))),
      ]);
      await vi.waitFor(
        () => {
          expect(start.reached).toBeTruthy();
        },
        { timeout: 10_000 }
      );
      // The earlier turn's stop, sent again after the way back broke.
      await sessionOf(chat).abort(earlier?.id);
      start.held = false;
      const answer = await endOf(chat, asked);
      expect({
        answer,
        told: chat.provider.requests.filter(({ body }) =>
          JSON.stringify(body).includes("<decided")
        ).length,
      }).toStrictEqual({ answer: "Sent.", told: 1 });
    } finally {
      start.held = false;
      followUp.mockRestore();
    }
  });

  it("sends the chat's pages its waiting step each time it changes: it waits, and is gone once decided", async () => {
    const { person, chat } = await setUp(
      sendStep(mails.slice(0, 1)),
      says("Sent.")
    );
    const told = await stepsTold(person, chat.chat.id);
    const asked = await chat.ask("Send Ben the mail.");
    const {
      held: [one],
    } = await waitingStep(person, chat.chat.id, 1);
    if (one === undefined) {
      throw new Error("Expected a held call");
    }
    await toldNow(told, [one.id]);
    await person.api.chats.decide(chat.chat.id, [approve(one)]);
    await endOf(chat, asked);
    await toldNow(told, null);

    await expect(
      heldStepOf(person.api.chats, chat.chat.id)
    ).resolves.toBeNull();
  });

  it("refuses an Approve once a permission it rests on was revoked, with why, and still waits on it, on its card and in the Inbox, until declined there", async () => {
    const { person, admin, mail, chat, grant } = await setUp(
      sendStep(mails.slice(0, 1)),
      says("Not sent.")
    );
    const told = await stepsTold(person, chat.chat.id);
    const asked = await chat.ask("Send Ben the mail.");
    const {
      held: [one],
    } = await waitingStep(person, chat.chat.id, 1);
    if (one === undefined) {
      throw new Error("Expected a held call");
    }
    await toldNow(told, [one.id]);
    await admin.api.permissions.revoke(grant);
    // Connect's own check refuses it, with why: nothing is kept of it.
    const pressed = await person.api.chats.decide(chat.chat.id, [approve(one)]);
    const stillStep = await heldStepOf(person.api.chats, chat.chat.id);
    const stillListed = await inboxHeld(person);
    const after = {
      step: stillStep?.calls,
      inbox: stillListed.map(({ id }) => id),
    };
    // Declined on a Teams card or in the Inbox: connect decides it, and
    // tells the chat (pending-actions.ts `tellChat`).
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
      after: { step: [{ id: one.id }], inbox: [one.id] },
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

    const {
      held: [one],
    } = await waitingStep(person, chat.chat.id, 1);
    if (one === undefined) {
      throw new Error("Expected a held call");
    }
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

  it("answers a decision with the change from which its pages are sent it, which a restart never takes back", async () => {
    const { person, chat } = await setUp(
      sendStep(mails.slice(0, 1)),
      says("Sent.")
    );
    const asked = await chat.ask("Send Ben the mail.");
    const {
      held: [one],
    } = await waitingStep(person, chat.chat.id, 1);
    if (one === undefined) {
      throw new Error("Expected a held call");
    }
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
    // The chat's object restarts, as an eviction or a deploy does.
    await runInDurableObject(sessionOf(chat), (_instance, state) => {
      state.abort("Restarted by the test");
    }).catch(() => {
      // Aborting fails the call that aborted: that is the restart.
    });
    const after = await waitsOf(person.api.chats, chat.chat.id);
    await endOf(chat, asked);

    // From that change on, a page never reads the call waiting again.
    expect({
      shown: shown ?? null,
      after: { later: after.at >= at, waiting: callsIn(after) },
    }).toStrictEqual({
      shown: null,
      after: { later: true, waiting: null },
    });
  });

  it("declines what still waits when the person writes instead, and answers what they wrote in the same turn", async () => {
    const { person, mail, chat } = await setUp(
      sendStep(mails.slice(0, 1)),
      says("Here is the draft instead.")
    );
    const asked = await chat.ask("Send Ben the mail.");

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
      held: decidedHeld(chat.provider),
      sent: await mail.did(),
      waiting: await inboxHeld(person),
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
    const asked = await chat.ask("Look the invoice up.");

    const {
      held: [held],
    } = await waitingStep(person, chat.chat.id, 1);
    if (held === undefined) {
      throw new Error("Expected a held visit");
    }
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
    const {
      held: [held],
    } = await waitingStep(person, chat.chat.id, 1);
    if (held === undefined) {
      throw new Error("Expected a held visit");
    }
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

  it("declines a visit that waits when the person writes instead, and visits nothing", async () => {
    const { person, mail, chat } = await setUp(
      visitStep,
      says("I won't open it.")
    );
    const asked = await chat.ask("Look the invoice up.");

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
      held: decidedHeld(chat.provider),
      searched: await mail.searched(),
      waiting: await inboxHeld(person),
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
      stopped: { dropped: [] },
      asked: 0,
      sent: { calls: 0, sent: [] },
      waiting: [],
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
    const {
      held: [held],
    } = await waitingStep(person, chat.chat.id, 1);
    if (held === undefined) {
      throw new Error("Expected a held call");
    }
    // Answered once connect sent it: the mail server has it meanwhile.
    const deciding = settledOutcome(
      person.api.chats.decide(chat.chat.id, [approve(held)])
    );
    await vi.waitFor(
      async () => {
        await expect(mail.holding()).resolves.toBeTruthy();
      },
      { timeout: 20_000, interval: 20 }
    );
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

  it("refuses at once the message its person writes while connect sends what the Inbox confirmed, and takes their Stop then at once, and answers the message sent again knowing what was sent", async () => {
    const { person, mail, chat } = await setUpWith(
      ["slow"],
      sendStep(mails.slice(0, 1)),
      says("It went out.")
    );
    const asked = await chat.ask("Send Ben the mail.");
    const {
      held: [held],
    } = await waitingStep(person, chat.chat.id, 1);
    if (held === undefined) {
      throw new Error("Expected a held call");
    }
    // The Inbox's confirmation takes the call in connect: the mail server
    // has it.
    const confirming = settledOutcome(
      person.api.pendingActions.confirm(held.id, held.inputHash)
    );
    await vi.waitFor(
      async () => {
        await expect(mail.holding()).resolves.toBeTruthy();
      },
      { timeout: 20_000, interval: 20 }
    );
    // Only then does the person write, and press Stop, as the page calls
    // core: what is being sent can't be declined, and neither waits on it,
    // in whichever order core takes them.
    const [refused, stopped] = await Promise.all([
      settledOutcome(
        person.api.chats.send(chat.chat.id, { text: "Actually, wait.", model })
      ),
      person.api.chats.cancel(chat.chat.id),
    ]);
    await mail.release();
    const confirmed = await confirming;
    // Sent again once it went out: its turn reads how the send went first.
    const before = chat.provider.requests.length;
    const written = await chat.ask("Did it go?");
    const asking = chat.provider.requests
      .slice(before)
      .map(({ body }) => JSON.stringify(body));

    expect({
      outcome: asked.outcome,
      refused,
      stopped,
      confirmed,
      written: written.answer,
      readFirst: asking[0]?.includes("<decided"),
      // The refused message reached neither the model nor the chat.
      dropped: [
        ...asking,
        JSON.stringify(await transcript(chat.stub, chat.chat.id)),
      ].some((text) => text.includes("Actually, wait.")),
      held: decidedHeld(chat.provider),
      notes: await decidedNotesKept(chat),
      calls: await sentCalls(mail),
      step: await heldStepOf(person.api.chats, chat.chat.id),
      // One request: no turn followed the write its person stopped.
      asked: asking.length,
    }).toStrictEqual({
      outcome: "waiting",
      refused: "agent.held_sending",
      stopped: { dropped: [] },
      confirmed: "ok",
      written: "It went out.",
      readFirst: true,
      dropped: false,
      held: [{ id: held.id, action: "mail.send", output: answered }],
      notes: 1,
      calls: 1,
      step: null,
      asked: 1,
    });
  });

  it("answers a Decline in the chat as decided already when the Inbox's confirmation had taken the call, and tells the agent it was sent", async () => {
    const { person, mail, chat } = await setUpWith(
      ["slow"],
      sendStep(mails.slice(0, 1)),
      says("It went out.")
    );
    const told = await stepsTold(person, chat.chat.id);
    const asked = await chat.ask("Send Ben the mail.");
    const {
      held: [held],
    } = await waitingStep(person, chat.chat.id, 1);
    if (held === undefined) {
      throw new Error("Expected a held call");
    }
    const confirming = settledOutcome(
      person.api.pendingActions.confirm(held.id, held.inputHash)
    );
    await vi.waitFor(
      async () => {
        await expect(mail.holding()).resolves.toBeTruthy();
      },
      { timeout: 20_000, interval: 20 }
    );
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

  it("answers a decision on a call connect holds for nobody as decided already, and changes nothing", async () => {
    const { person, chat } = await setUp(
      sendStep(mails.slice(0, 1)),
      says("Sent.")
    );
    const asked = await chat.ask("Send Ben the mail.");
    const {
      held: [held],
    } = await waitingStep(person, chat.chat.id, 1);
    if (held === undefined) {
      throw new Error("Expected a held call");
    }
    const unknown = await person.api.chats.decide(chat.chat.id, [
      { id: crypto.randomUUID(), decision: "decline" },
    ]);
    const still = await heldStepOf(person.api.chats, chat.chat.id);
    await person.api.chats.decide(chat.chat.id, [decline(held)]);
    await endOf(chat, asked);

    expect({
      unknown: unknown.decided.map(({ outcome }) => outcome),
      still: still?.calls,
    }).toStrictEqual({ unknown: ["duplicate"], still: [{ id: held.id }] });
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
      // The chat goes on by itself in a turn of its own.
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
    const {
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

  it("tells the turn that held a call the Inbox decided while it ran, though its object restarted after", async () => {
    const { person, mail, chat } = await setUp(
      codeStep(
        // The send held for the person, and a search under way beside it.
        `const [{ pending }] = await Promise.all([tools.connectionsCall({ connection: "MAIL", action: "mail.send", input: ${JSON.stringify(mails[0])} }), tools.connectionsCall({ connection: "MAIL", action: "mail.search", input: { query: "hold" } }).catch(() => null)]); return pending?.id ?? null;`
      ),
      says("Sent.")
    );
    const reply = chat.ask("Send Ben the mail.").then(
      () => "settled",
      () => "settled"
    );
    await vi.waitFor(
      async () => {
        await expect(mail.holding()).resolves.toBeTruthy();
        await expect(inboxHeld(person)).resolves.toHaveLength(1);
      },
      { timeout: 20_000, interval: 50 }
    );
    const [held] = await inboxHeld(person);
    if (held === undefined) {
      throw new Error("Expected a held call");
    }
    // Decided in the Inbox while the turn still runs, maybe before the
    // chat kept that it waits on it: sent at once.
    await person.api.pendingActions.confirm(held.id, held.inputHash);
    await runInDurableObject(sessionOf(chat), (_instance, state) => {
      state.abort("Restarted by the test");
    }).catch(() => {
      // Aborting fails the call that aborted: that is the restart.
    });
    await mail.release();
    await reply;
    // The heartbeat that takes a turn a restart cut short up again: a read
    // of what waits no longer opens the chat's run for nothing.
    await runDurableObjectAlarm(sessionOf(chat));
    const answer = await decidedTurnEnded(chat);
    const { calls } = await mail.did();

    expect({
      answer,
      held: decidedHeld(chat.provider),
      calls,
      notes: await decidedNotesKept(chat),
      waiting: await inboxHeld(person),
    }).toStrictEqual({
      answer: "Sent.",
      held: [{ id: held.id, action: "mail.send", output: answered }],
      calls: 1,
      notes: 1,
      waiting: [],
    });
  });

  it("ends the turn that held a call with its round though the call was decided, and the object restarted, before the round ended: the agent hears it once, in the one turn that follows", async () => {
    const { person, mail, chat } = await setUp(
      codeStep(
        // The send held for the person, and a search under way beside it.
        `const [{ pending }] = await Promise.all([tools.connectionsCall({ connection: "MAIL", action: "mail.send", input: ${JSON.stringify(mails[0])} }), tools.connectionsCall({ connection: "MAIL", action: "mail.search", input: { query: "hold" } }).catch(() => null)]); return pending?.id ?? null;`
      ),
      says("Sent.")
    );
    const waitsOn = async () =>
      await runInDurableObject(
        sessionOf(chat),
        (instance) => conversationIn(instance).write.get()?.id ?? null
      );
    const reply = chat.ask("Send Ben the mail.").then(
      () => "settled",
      () => "settled"
    );
    // The chat waits on the send, its round still under way at the search.
    await vi.waitFor(
      async () => {
        await expect(mail.holding()).resolves.toBeTruthy();
        await expect(waitsOn()).resolves.not.toBeNull();
      },
      { timeout: 20_000, interval: 50 }
    );
    const [held] = await inboxHeld(person);
    if (held === undefined) {
      throw new Error("Expected a held call");
    }
    // Decided in the Inbox, which tells the chat: heard (its note kept for
    // the agent, the call waited on no more) before the round ends, then
    // the object restarts.
    await person.api.pendingActions.confirm(held.id, held.inputHash);
    const heard = await waitsOn();
    await runInDurableObject(sessionOf(chat), (_instance, state) => {
      state.abort("Restarted by the test");
    }).catch(() => {
      // Aborting fails the call that aborted: that is the restart.
    });
    await mail.release();
    await reply;
    await runDurableObjectAlarm(sessionOf(chat));
    const answer = await decidedTurnEnded(chat);
    // The turn that held it and the one that follows, each recorded as it
    // settled: the one that follows answered, so it asked the model.
    const turns = await turnRecordsOf(chat.chat.id, 2);

    expect({
      heard,
      answer,
      // Only the turn that follows asked the model with the note: the
      // turn that held it asked nothing after its round.
      told: chat.provider.requests.filter(({ body }) =>
        JSON.stringify(body).includes("<decided")
      ).length,
      turns: turns.map(({ id }) => id).slice(1),
      held: decidedHeld(chat.provider),
      notes: await decidedNotesKept(chat),
      calls: await sentCalls(mail),
    }).toStrictEqual({
      heard: null,
      answer: "Sent.",
      told: 1,
      turns: [`follows:${held.id}`],
      held: [{ id: held.id, action: "mail.send", output: answered }],
      notes: 1,
      calls: 1,
    });
  });

  it("reads a write connect is sending as still waiting, asked after it meanwhile, and once sent tells the agent what it answered: never that it wasn't run", async () => {
    const { person, mail, chat } = await setUpWith(
      ["slow"],
      sendStep(mails.slice(0, 1)),
      says("It went out.")
    );
    const asked = await chat.ask("Send Ben the mail.");
    const {
      held: [held],
    } = await waitingStep(person, chat.chat.id, 1);
    if (held === undefined) {
      throw new Error("Expected a held call");
    }
    const confirming = settledOutcome(
      person.api.pendingActions.confirm(held.id, held.inputHash)
    );
    await vi.waitFor(
      async () => {
        await expect(mail.holding()).resolves.toBeTruthy();
      },
      { timeout: 20_000, interval: 20 }
    );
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

  it("answers an Approve whose send went out with no answer as of unknown outcome, never as not done, and tells the agent so", async () => {
    const { person, mail, chat } = await setUpWith(
      ["lost"],
      sendStep(mails.slice(0, 1)),
      says("I can't tell whether it went out.")
    );
    const asked = await chat.ask("Send Ben the mail.");
    const {
      held: [held],
    } = await waitingStep(person, chat.chat.id, 1);
    if (held === undefined) {
      throw new Error("Expected a held call");
    }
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
    const {
      held: [held],
    } = await waitingStep(person, chat.chat.id, 1);
    if (held === undefined) {
      throw new Error("Expected a held call");
    }
    const other = await chat.stub.createChat("Elsewhere", person.userId);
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
    await runInDurableObject(sessionOf(chat), (_instance, state) => {
      state.abort("Restarted by the test");
    }).catch(() => {
      // Aborting fails the call that aborted: that is the restart.
    });
    const seen = await runInDurableObject(sessionOf(chat), async (instance) => {
      const conversation = conversationIn(instance);
      const step = await conversation.heldStep(person.userId);
      // What pi shows of the chat, 0 while it isn't open.
      return { step, opened: conversation.shownUpTo() > 0 };
    });

    expect(seen).toStrictEqual({ step: null, opened: false });
  });
});
