import { agentErrors } from "@grasp-os/shared/agent";
import { waitingOf } from "@grasp-os/shared/chat";
import type { ChatUpdate, ChatWaits } from "@grasp-os/shared/chat";
import type { PendingAction } from "@grasp-os/shared/connect";
import { chatIdSchema } from "@grasp-os/shared/ids";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { chatSession, workspace } from "../src/durable-objects.ts";
import {
  askIn,
  chatOf,
  codeResults,
  codeStep,
  decidedHeld,
  decidedNotes,
  decidedTurnEnded,
  model,
  readResult,
  says,
  setObjectEnv,
  steeredObjects,
  turnEnded,
  waitingStep,
} from "./agent-chat.ts";
import { requestGranted } from "./apps.ts";
import { followedChat, heldStepOf, stepIn, waitsOf } from "./chat-follow.ts";
import { inboxHeld } from "./held-in-connect.ts";
import { mockIdp } from "./idp.ts";
import { mailConnection, mailWithSearch } from "./mail-connection.ts";
import type { MailAnswer } from "./mail-server.ts";
import { outcome as settledOutcome, signedInApi } from "./sign-in.ts";
import { connectDb } from "./test-env.ts";

// A code step that held calls for its person ends its turn with them
// (src/held-steps.ts): once every call of the step is decided, they are
// carried out and the chat's next turn is told each call's answer. These tests start from the ways it can fail: the model is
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

/** How the chat's pending write stands, as its object keeps it. */
const writeIn = async (chat: Awaited<ReturnType<typeof setUp>>["chat"]) =>
  await runInDurableObject(sessionOf(chat), (_instance, state) =>
    state.storage.sql
      .exec<{ state: string; tell: string | null; by: string | null }>(
        "SELECT state, tell, coalesce(json_extract(decision, '$.by'), json_extract(decision, '$.decision')) AS by FROM pending_write"
      )
      .toArray()
      .at(0)
  );

/** How many notes of a decided call (`<decided>`) the chat's log keeps. */
const decidedNotesKept = async (
  chat: Awaited<ReturnType<typeof setUp>>["chat"]
): Promise<number> =>
  await runInDurableObject(
    sessionOf(chat),
    (_instance, state) =>
      state.storage.sql
        .exec<{ notes: number }>(
          "SELECT count(*) AS notes FROM pi_entries WHERE json_extract(record, '$.kind') = 'grasp.note' AND record LIKE '%<decided>%'"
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
 * How each of the chat's calls stood in each step its pages were sent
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
      told.push(
        read.found[0]?.calls.map(
          ({ state, reason }) =>
            `${state}${reason === null ? "" : `: ${reason}`}`
        ) ?? null
      );
    }
  });
  return () => told;
};

/** How each call of the step that waits in `waits` stands; none for no step. */
const states = (waits: ChatWaits) =>
  stepIn(waits)?.calls.map(({ state }) => state) ?? null;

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
      step,
      held: [one],
    } = await waitingStep(person, chat.chat.id, 1);
    const [result] = await codeResults(chat.stub, chat.chat.id);
    const before = chat.provider.requests.length;
    const decided = await person.api.chats.decide(chat.chat.id, step.step, [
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

  it("sends the chat's pages its waiting step each time it changes: it waits, and is gone once decided", async () => {
    const { person, chat } = await setUp(
      sendStep(mails.slice(0, 1)),
      says("Sent.")
    );
    const told = await stepsTold(person, chat.chat.id);
    const asked = await chat.ask("Send Ben the mail.");
    const {
      step,
      held: [one],
    } = await waitingStep(person, chat.chat.id, 1);
    if (one === undefined) {
      throw new Error("Expected a held call");
    }
    await toldNow(told, ["waiting"]);
    await person.api.chats.decide(chat.chat.id, step.step, [approve(one)]);
    await endOf(chat, asked);
    // No longer waiting: as it went.
    await toldNow(told, ["done"]);

    await expect(
      heldStepOf(person.api.chats, chat.chat.id)
    ).resolves.toBeNull();
  });

  it("sends the chat's pages a call that waits again with why, and one decided outside the chat", async () => {
    const { person, admin, mail, chat, grant } = await setUp(
      sendStep(mails.slice(0, 1)),
      says("Not sent.")
    );
    const told = await stepsTold(person, chat.chat.id);
    const asked = await chat.ask("Send Ben the mail.");
    const {
      step,
      held: [one],
    } = await waitingStep(person, chat.chat.id, 1);
    if (one === undefined) {
      throw new Error("Expected a held call");
    }
    await toldNow(told, ["waiting"]);
    // Approved once its permission went: it waits again, with why.
    await admin.api.permissions.revoke(grant);
    await person.api.chats.decide(chat.chat.id, step.step, [approve(one)]);
    await toldNow(told, ["waiting: permission.denied"]);
    // Declined on a Teams card or in the Inbox: connect decides it, and
    // the step reads it (pending-actions.ts `tellChat`).
    await person.api.pendingActions.decline(one.id);
    await endOf(chat, asked);
    await toldNow(told, ["declined"]);

    expect({
      waitedAgain: told().some(
        (calls) => calls?.[0] === "waiting: permission.denied"
      ),
      sent: await mail.did(),
    }).toStrictEqual({
      waitedAgain: true,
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
      step,
      held: [one],
    } = await waitingStep(person, chat.chat.id, 1);
    if (one === undefined) {
      throw new Error("Expected a held call");
    }
    // Two presses at once, then one from another tab: one decision.
    const presses = await Promise.all([
      person.api.chats.decide(chat.chat.id, step.step, [approve(one)]),
      person.api.chats.decide(chat.chat.id, step.step, [approve(one)]),
    ]);
    const otherTab = await person.api.chats.decide(chat.chat.id, step.step, [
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
      step,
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
    const { at } = await person.api.chats.decide(chat.chat.id, step.step, [
      approve(one),
    ]);
    const shown = await vi.waitFor(
      () => {
        const first = sent.find((waits) => waits.at >= at);
        expect(first).toBeDefined();
        return first && states(first);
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

    // From that change on, a page never reads the call waiting again: it
    // reads it decided, or the step gone on.
    expect({
      shown: shown?.includes("waiting") ?? false,
      after: {
        later: after.at >= at,
        waiting: states(after)?.includes("waiting") ?? false,
      },
    }).toStrictEqual({
      shown: false,
      after: { later: true, waiting: false },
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
    await waitingStep(person, chat.chat.id, 1);
    const waiting = await asked;
    await toldNow(told, ["waiting"]);
    const requests = chat.provider.requests.length;
    const stopped = await person.api.chats.cancel(chat.chat.id);
    // Its pages are sent the step again: it no longer waits, and its card
    // says it was declined.
    await toldNow(told, ["declined"]);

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

  it("is deleted while its approved call is being sent only once that send ended: sent once, nothing left in connect", async () => {
    const { person, mail, chat } = await setUpWith(
      ["slow"],
      sendStep(mails.slice(0, 1)),
      says("Sent.")
    );
    const waiting = await chat.ask("Send Ben the mail.");
    const {
      step,
      held: [held],
    } = await waitingStep(person, chat.chat.id, 1);
    if (held === undefined) {
      throw new Error("Expected a held call");
    }
    await person.api.chats.decide(chat.chat.id, step.step, [approve(held)]);
    await vi.waitFor(
      async () => {
        await expect(mail.holding()).resolves.toBeTruthy();
      },
      { timeout: 20_000, interval: 20 }
    );
    // Deleted while the mail server has the send: the delete stops it,
    // and waits for what connect does with it before anything goes.
    const deleting = settledOutcome(person.api.chats.remove(chat.chat.id));
    await vi.waitFor(
      async () => {
        await expect(writeIn(chat)).resolves.toMatchObject({
          state: "carrying",
          by: "stop",
        });
      },
      { timeout: 20_000, interval: 20 }
    );
    await mail.release();
    const deleted = await deleting;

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

  it("hands on what a call answered when the person writes instead once the Inbox's confirmation took it, as it is sent", async () => {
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
    // Only then does the person write instead: their message declines it
    // in the chat, after connect took it.
    const writing = chat.ask("Actually, wait.");
    await vi.waitFor(
      async () => {
        await expect(writeIn(chat)).resolves.toMatchObject({ by: "words" });
      },
      { timeout: 20_000, interval: 20 }
    );
    await mail.release();
    const [confirmed, next] = await Promise.all([confirming, writing]);

    // What the model is told is what happened: it was sent.
    expect({
      outcome: asked.outcome,
      confirmed,
      next: next.answer,
      held: decidedHeld(chat.provider),
      calls: await sentCalls(mail),
      write: await writeIn(chat),
    }).toStrictEqual({
      outcome: "waiting",
      confirmed: "ok",
      next: "It went out.",
      held: [{ id: held.id, action: "mail.send", output: answered }],
      calls: 1,
      write: { state: "closed", tell: "note", by: "words" },
    });
  });

  it("shows a call its person declined in the chat as sent, when the Inbox's confirmation had taken it, and tells the agent so", async () => {
    const { person, mail, chat } = await setUpWith(
      ["slow"],
      sendStep(mails.slice(0, 1)),
      says("It went out.")
    );
    const told = await stepsTold(person, chat.chat.id);
    const asked = await chat.ask("Send Ben the mail.");
    const {
      step,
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
    // The press of Decline in the chat lands once connect took it.
    const pressed = await person.api.chats.decide(chat.chat.id, step.step, [
      decline(held),
    ]);
    await mail.release();
    const confirmed = await confirming;
    await endOf(chat, asked);
    // The card says what happened, whatever was pressed.
    await toldNow(told, ["done"]);

    expect({
      pressed: pressed.decided.map(({ outcome }) => outcome),
      confirmed,
      held: decidedHeld(chat.provider),
      calls: await sentCalls(mail),
    }).toStrictEqual({
      pressed: ["decided"],
      confirmed: "ok",
      held: [{ id: held.id, action: "mail.send", output: answered }],
      calls: 1,
    });
  });

  it("refuses a decision on a call no step waits on, and declines it", async () => {
    const { person, chat } = await setUp(
      sendStep(mails.slice(0, 1)),
      says("Sent.")
    );
    const asked = await chat.ask("Send Ben the mail.");
    const {
      step,
      held: [held],
    } = await waitingStep(person, chat.chat.id, 1);
    await person.api.chats.decide(chat.chat.id, step.step, [
      decline(held ?? (await Promise.reject(new Error("none")))),
    ]);
    await endOf(chat, asked);

    // Another chat of theirs knows no step of this one's.
    const other = await chat.stub.createChat("Questions", person.userId);
    await askIn(chat.stub, other.id, { text: "Hi.", model }).catch(() => null);
    const refused = await person.api.chats.decide(other.id, step.step, [
      { id: crypto.randomUUID(), decision: "decline" },
    ]);
    expect(refused.decided.map(({ outcome }) => outcome)).toStrictEqual([
      "refused",
    ]);
  });

  it("waits again, with why, on a call whose permission went between the decision and its run, and never runs it", async () => {
    const { person, admin, mail, chat, grant } = await setUp(
      sendStep(mails.slice(0, 1)),
      says("It wasn't sent.")
    );
    const asked = await chat.ask("Send Ben the mail.");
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
        const read = await heldStepOf(person.api.chats, chat.chat.id);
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
      held: decidedHeld(chat.provider),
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
    const asked = await chat.ask("Send Ben the mail.");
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
    // again, and the model told its outcome isn't known, once.
    const did = await mail.did();
    expect({
      answer,
      held: decidedHeld(chat.provider),
      calls: did.calls,
      notes: await decidedNotesKept(chat),
      waiting: await inboxHeld(person),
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
      notes: 1,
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
      await person.api.chats.decide(chat.chat.id, after.step, [approve(held)]);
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

  it("carries an approved call out once when its person writes while it is being sent, and answers them with how it went", async () => {
    const { person, mail, chat } = await setUpWith(
      ["slow"],
      sendStep(mails.slice(0, 1)),
      says("It went out, as you asked.")
    );
    const asked = await chat.ask("Send Ben the mail.");
    const {
      step,
      held: [held],
    } = await waitingStep(person, chat.chat.id, 1);
    if (held === undefined) {
      throw new Error("Expected a held call");
    }
    await person.api.chats.decide(chat.chat.id, step.step, [approve(held)]);
    await vi.waitFor(
      async () => {
        await expect(mail.holding()).resolves.toBeTruthy();
      },
      { timeout: 20_000, interval: 50 }
    );
    // The person writes while the outside system has the send: their turn
    // waits for it, rather than carry it out again.
    const writing = chat.ask("Did Ben get it?");
    await vi.waitFor(
      async () => {
        await expect(writeIn(chat)).resolves.toMatchObject({ tell: "note" });
      },
      { timeout: 20_000, interval: 50 }
    );
    await mail.release();
    const next = await writing;
    const { calls } = await mail.did();

    expect({
      outcome: asked.outcome,
      next: next.answer,
      held: decidedHeld(chat.provider),
      calls,
      notes: await decidedNotesKept(chat),
      write: await writeIn(chat),
    }).toStrictEqual({
      outcome: "waiting",
      next: "It went out, as you asked.",
      held: [{ id: held.id, action: "mail.send", output: answered }],
      calls: 1,
      notes: 1,
      // Told in the turn the person's message started: none follows. Their
      // message came after the send went out: it stands as sent.
      write: { state: "closed", tell: "note", by: "words" },
    });
  });

  it("tells the agent nothing and starts no turn when a permission is revoked while its approved call is being sent", async () => {
    const { person, admin, mail, chat, grant } = await setUpWith(
      ["slow"],
      sendStep(mails.slice(0, 1)),
      says("Asked after the revocation.")
    );
    await chat.ask("Send Ben the mail.");
    const {
      step,
      held: [held],
    } = await waitingStep(person, chat.chat.id, 1);
    if (held === undefined) {
      throw new Error("Expected a held call");
    }
    await person.api.chats.decide(chat.chat.id, step.step, [approve(held)]);
    await vi.waitFor(
      async () => {
        await expect(mail.holding()).resolves.toBeTruthy();
      },
      { timeout: 20_000, interval: 50 }
    );
    await admin.api.permissions.revoke(grant);
    await mail.release();
    await vi.waitFor(
      async () => {
        await expect(writeIn(chat)).resolves.toStrictEqual({
          state: "closed",
          tell: "nothing",
          by: "revocation",
        });
      },
      { timeout: 20_000, interval: 50 }
    );
    const next = await chat.ask("Did it go?");

    expect({
      next: next.answer,
      heard: decidedNotes(chat.provider),
      notes: await decidedNotesKept(chat),
      step: await heldStepOf(person.api.chats, chat.chat.id),
      waiting: await inboxHeld(person),
    }).toStrictEqual({
      next: "Asked after the revocation.",
      heard: [],
      notes: 0,
      step: null,
      waiting: [],
    });
  });

  it("carries out a call decided in the Inbox while its turn ran once that turn is over, though its object restarted before", async () => {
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
    // Decided in the Inbox while the turn still runs: kept, as connect
    // settled it, and carried out (read from connect) only once the turn
    // is over.
    await person.api.pendingActions.confirm(held.id, held.inputHash);
    await vi.waitFor(
      async () => {
        await expect(writeIn(chat)).resolves.toMatchObject({
          state: "declined",
          by: "settled",
        });
      },
      { timeout: 20_000, interval: 50 }
    );
    await runInDurableObject(sessionOf(chat), (_instance, state) => {
      state.abort("Restarted by the test");
    }).catch(() => {
      // Aborting fails the call that aborted: that is the restart.
    });
    await mail.release();
    await reply;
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
});
