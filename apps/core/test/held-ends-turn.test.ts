import { agentErrors } from "@grasp-os/shared/agent";
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it, vi } from "vite-plus/test";

import { idp, restyled, setUp as setUpBuilds } from "./agent-builds-harness.ts";
import {
  chatObjectOf,
  chatOf,
  codeResults,
  codeStep,
  conversationIn,
  decidedHeld,
  decidedNotes,
  decidedTurnEnded,
  heldStepIn,
  model,
  readResult,
  says,
  toolStep,
  transcript,
  turnChecks,
  waitingStep,
} from "./agent-chat.ts";
import { runRecords } from "./agent-code-runs.ts";
import { requestGranted } from "./apps.ts";
import { inboxHeld } from "./held-in-connect.ts";
import { mockIdpWith } from "./idp.ts";
import { mailConnection, mailWithSearch } from "./mail-connection.ts";
import type { MailAnswer } from "./mail-server.ts";
import type { ProviderReply } from "./model-provider.ts";
import { signedInApi } from "./sign-in.ts";

// A change a chat's code holds for its person ends the turn it was held
// in (src/held-steps.ts `heldEndsTurn`, src/chat-harness.ts
// `#keepWaiting`), and waits on that person alone. These tests start from
// the ways it can fail: the turn goes on after it, whatever else the
// round called, a check of its drafts, or a question queued into it; the
// run that held it holds another once a restart takes it up again; and a
// stop that comes as the turn ends, or as the decision is carried out,
// leaves the change waiting or tells the agent of it anyway.

mockIdpWith(idp);

/** Signing people in and granting permissions can be slow on CI. */
const setUpTime = { timeout: 60_000 };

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

/** Declines the step the chat waits on, and waits for the turn after. */
const declined = async (
  person: Awaited<ReturnType<typeof setUp>>["person"],
  chat: Awaited<ReturnType<typeof setUp>>["chat"]
): Promise<void> => {
  const { step, held } = await waitingStep(person, chat.chat.id, 1);
  await person.api.chats.decide(
    chat.chat.id,
    step.step,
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

  it("is declined as written instead by a question queued into its turn that ran after it", async () => {
    const { person, mail, chat } = await setUp(
      [],
      // Waits at the mail server, then sends.
      codeStep(
        `await ${heldSearch}; return (await ${send("One")}).pending?.id ?? null;`
      ),
      says("Here is the draft instead."),
      says("Nothing was sent.")
    );

    const asked = chat.ask("Send Ben the mail.");
    await vi.waitFor(
      async () => {
        await expect(mail.holding()).resolves.toBeTruthy();
      },
      { timeout: 20_000, interval: 20 }
    );
    // Sent while the turn runs: queued into it, before the change is held.
    await person.api.chats.send(chat.chat.id, {
      text: "No, show me the draft first.",
      model,
    });
    await mail.release();
    const answered = await asked;
    // The next turn hears how it went.
    const next = await chat.ask("Was it sent?");

    expect({
      outcome: answered.outcome,
      next: next.answer,
      held: decidedHeld(chat.provider),
      sent: await mail.did(),
      waiting: await inboxHeld(person),
      step: await heldStepIn(
        chatObjectOf(chat.stub, chat.chat.id),
        chat.personId
      ),
    }).toStrictEqual({
      outcome: "answered",
      next: "Nothing was sent.",
      held: [
        expect.objectContaining({
          action: "mail.send",
          notRun: "the person wrote instead: No, show me the draft first.",
        }),
      ],
      sent: { calls: 0, sent: [] },
      waiting: [],
      step: null,
    });
  });

  it("is declined when its person stops the turn after its script ended, before the turn keeps it waiting", async () => {
    const { person, mail, chat } = await setUp([], sendStep, says("Not sent."));
    const object = chatObjectOf(chat.stub, chat.chat.id);
    // The stop comes at the turn's first look at what its code held once
    // its run ended: after the script, before the step is kept.
    await runInDurableObject(object, (instance) => {
      const conversation = conversationIn(instance);
      const { runs } = conversation;
      const real = runs.heldOfTurn.bind(runs);
      let stopped = false;
      Reflect.set(runs, "heldOfTurn", async (turnId: string) => {
        const held = real(turnId);
        if (held !== undefined && !stopped) {
          const ended = await conversation.work(
            (harness) => !harness.wake().active
          );
          if (ended) {
            stopped = true;
            await conversation.abort(turnId);
          }
        }
        return held;
      });
    });
    let asked: { outcome: string };
    try {
      asked = await chat.ask("Send Ben the mail.");
    } finally {
      await runInDurableObject(object, (instance) => {
        Reflect.deleteProperty(conversationIn(instance).runs, "heldOfTurn");
      });
    }

    expect({
      outcome: asked.outcome,
      waiting: await inboxHeld(person),
      step: await heldStepIn(object, chat.personId),
      sent: await mail.did(),
    }).toStrictEqual({
      outcome: "answered",
      waiting: [],
      step: null,
      sent: { calls: 0, sent: [] },
    });
  });

  it("tells the agent nothing and starts no turn when its person stops while the approved change is being sent", async () => {
    const { person, mail, chat } = await setUp(
      ["slow"],
      sendStep,
      says("Asked after the stop.")
    );
    const asked = await chat.ask("Send Ben the mail.");
    const {
      step,
      held: [held],
    } = await waitingStep(person, chat.chat.id, 1);
    if (held === undefined) {
      throw new Error("Expected a held call");
    }
    await person.api.chats.decide(chat.chat.id, step.step, [
      { id: held.id, decision: "approve", inputHash: held.inputHash },
    ]);
    // The mail server has the approved send: the person stops now.
    await vi.waitFor(
      async () => {
        await expect(mail.holding()).resolves.toBeTruthy();
      },
      { timeout: 20_000, interval: 20 }
    );
    const stopped = await person.api.chats.cancel(chat.chat.id);
    await mail.release();
    // The run that sent it ends.
    await vi.waitFor(
      async () => {
        const runs = await runRecords(chat.stub, chat.chat.id);
        expect(runs.map(({ status }) => status)).toStrictEqual([
          "completed",
          "completed",
        ]);
      },
      { timeout: 20_000, interval: 50 }
    );
    // The next question is the chat's next turn, and the first to ask.
    const next = await chat.ask("Did it go?");
    const { calls } = await mail.did();

    expect({
      outcome: asked.outcome,
      stopped,
      next: next.answer,
      notes: decidedNotes(chat.provider),
      sent: calls,
      step: await heldStepIn(
        chatObjectOf(chat.stub, chat.chat.id),
        chat.personId
      ),
    }).toStrictEqual({
      outcome: "waiting",
      stopped: { dropped: [] },
      next: "Asked after the stop.",
      notes: [],
      sent: 1,
      step: null,
    });
  });
});

describe(
  "a run that held a change, taken up again after a restart",
  setUpTime,
  () => {
    it("still waits on it: a later call of its script is refused, a read or a change, and only the first change waits", async () => {
      const { person, mail, chat } = await setUp(
        [],
        codeStep(
          `const [, one] = await Promise.all([${heldSearch}.catch(() => null), ${send("One")}]); const after = async (call) => { try { await call(); return "ran"; } catch (error) { return String(error.message); } }; return { one: one.pending?.id ?? null, read: await after(() => tools.connectionsCall({ connection: "MAIL", action: "mail.search", input: { query: "later" } })), two: await after(() => ${send("Two")}) };`
        ),
        says("Not sent.")
      );

      const reply = chat.ask("Send Ben both mails.").then(
        () => "settled",
        () => "settled"
      );
      // The first send waits for the person, the search still at the mail
      // server: the script is under way after its change was held.
      await vi.waitFor(
        async () => {
          await expect(mail.holding()).resolves.toBeTruthy();
          await expect(inboxHeld(person)).resolves.toHaveLength(1);
        },
        { timeout: 20_000, interval: 50 }
      );
      await runInDurableObject(
        chatObjectOf(chat.stub, chat.chat.id),
        (_instance, state) => {
          state.abort("restart");
        }
      ).catch(() => "aborted");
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
  }
);
