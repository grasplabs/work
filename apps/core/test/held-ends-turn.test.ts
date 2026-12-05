import { agentErrors } from "@grasp-os/shared/agent";
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it, vi } from "vite-plus/test";

import { idp, restyled, setUp as setUpBuilds } from "./agent-builds-harness.ts";
import {
  chatObjectOf,
  chatOf,
  codeResults,
  codeStep,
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
import { requestGranted } from "./apps.ts";
import { submitsUnder, withHostedHarness } from "./chat-harness-host.ts";
import type { HostGates, HostedHarness } from "./chat-harness-host.ts";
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

  it("is declined as written instead by a question queued into its turn before it was held, which the turn then answers with every tool", async () => {
    const { person, mail, chat } = await setUp(
      [],
      // Waits at the mail server, then sends.
      codeStep(
        `await ${heldSearch}; return (await ${send("One")}).pending?.id ?? null;`
      ),
      // The question's own step runs: nothing is refused after the decline.
      codeStep("return 'drafted';"),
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
    const [, drafted] = await codeResults(chat.stub, chat.chat.id);
    // The next turn hears how it went.
    const next = await chat.ask("Was it sent?");

    expect({
      outcome: answered.outcome,
      answer: answered.answer,
      drafted: {
        isError: drafted?.isError,
        returned: readResult(drafted?.text).returned,
      },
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
      answer: "Here is the draft instead.",
      drafted: { isError: false, returned: "drafted" },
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
  const { outcome, step } = await withHostedHarness(
    chatObjectOf(chat.stub, chat.chat.id),
    chat.personId,
    {},
    async (hosted) => {
      const end = await hosted
        .harness()
        .run(await hosted.request("Send Ben the mail."));
      return { outcome: end.outcome, step: hosted.harness().heldStep() };
    }
  );
  const [held] = await inboxHeld(person);
  if (held === undefined || step === null) {
    throw new Error("Expected a held change");
  }
  return {
    outcome,
    step: step.step,
    approve: [
      {
        id: held.id,
        decision: "approve" as const,
        inputHash: held.inputHash,
      },
    ],
  };
};

/** What a test reads of the chat's pending write (pending-write.ts). */
const writeOf = (hosted: HostedHarness) => {
  const write = hosted.conversation.write.get();
  return write === undefined
    ? undefined
    : {
        state: write.state,
        notes: write.notes,
        follows: write.follows,
        answered: write.answer !== null,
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
      const seen = await withHostedHarness(
        chatObjectOf(chat.stub, chat.chat.id),
        chat.personId,
        gates,
        async (hosted) => {
          const asked = await hosted.request("Send Ben the mail.");
          let stopping: Promise<string[]> | undefined;
          gates.endRun = async (runId) => {
            // The script that held the change ended: its person stops the
            // turn now, before the turn does.
            if (
              stopping === undefined &&
              hosted.conversation.write.ofRun(runId) !== undefined
            ) {
              stopping = hosted.harness().abort(asked.turnId);
              // Until the stop is kept, as nothing of it is awaited here.
              await vi.waitFor(() => {
                if (hosted.conversation.write.get()?.follows !== false) {
                  throw new Error("The stop isn't kept yet");
                }
              });
            }
          };
          const end = await hosted.harness().run(asked);
          await stopping;
          await hosted.settled();
          return {
            outcome: end.outcome,
            write: writeOf(hosted),
            step: hosted.harness().heldStep(),
            notes: hosted.decidedNotes(),
            followUps: hosted.followUps,
          };
        }
      );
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
        write: { state: "noted", notes: false, follows: false, answered: true },
        step: null,
        notes: 0,
        followUps: [],
        next: "Not sent.",
        heard: [],
        waiting: [],
        sent: { calls: 0, sent: [] },
      });
    });

    it("is sent once, and the agent told nothing and no turn started, when its person stops while the approved change is being sent", async () => {
      const { person, mail, chat } = await setUp(
        ["slow"],
        sendStep,
        says("Asked after the stop.")
      );
      const held = await heldOnHost(person, chat);
      const seen = await withHostedHarness(
        chatObjectOf(chat.stub, chat.chat.id),
        chat.personId,
        {},
        async (hosted) => {
          const decided = await hosted
            .harness()
            .decide(chat.personId, held.step, held.approve);
          // The mail server has the approved send: the person stops now.
          await vi.waitFor(
            async () => {
              await expect(mail.holding()).resolves.toBeTruthy();
            },
            { timeout: 20_000, interval: 20 }
          );
          const stopped = await hosted.harness().abort();
          await mail.release();
          await hosted.settled();
          return {
            outcome: held.outcome,
            decided: decided.map(({ outcome }) => outcome),
            stopped,
            write: writeOf(hosted),
            step: hosted.harness().heldStep(),
            notes: hosted.decidedNotes(),
            followUps: hosted.followUps,
          };
        }
      );
      const next = await chat.ask("Did it go?");
      const { calls: sent } = await mail.did();

      expect({
        ...seen,
        next: next.answer,
        heard: decidedNotes(chat.provider),
        sent,
      }).toStrictEqual({
        outcome: "waiting",
        decided: ["decided"],
        stopped: [],
        // Carried out, as connect had it, and its record says so.
        write: { state: "noted", notes: false, follows: false, answered: true },
        step: null,
        notes: 0,
        followUps: [],
        next: "Asked after the stop.",
        heard: [],
        sent: 1,
      });
    });

    it("tells the agent nothing and starts no turn when its person stops once the approved change was sent, before the agent is told", async () => {
      const { person, mail, chat } = await setUp(
        [],
        sendStep,
        says("Asked after the stop.")
      );
      const held = await heldOnHost(person, chat);
      const gates: HostGates = {};
      const seen = await withHostedHarness(
        chatObjectOf(chat.stub, chat.chat.id),
        chat.personId,
        gates,
        async (hosted) => {
          let stopped: string[] | undefined;
          gates.endRun = async (runId) => {
            // The run that sent it ends: the person stops now, before the
            // agent is told how it went.
            const write = hosted.conversation.write.get();
            if (
              stopped === undefined &&
              write?.state === "carrying" &&
              write.runId !== runId
            ) {
              stopped = await hosted.harness().abort();
            }
          };
          await hosted.harness().decide(chat.personId, held.step, held.approve);
          await hosted.settled();
          return {
            stopped,
            write: writeOf(hosted),
            notes: hosted.decidedNotes(),
            followUps: hosted.followUps,
          };
        }
      );
      const next = await chat.ask("Did it go?");
      const { calls: sent } = await mail.did();

      expect({
        ...seen,
        next: next.answer,
        heard: decidedNotes(chat.provider),
        sent,
      }).toStrictEqual({
        stopped: [],
        write: { state: "noted", notes: false, follows: false, answered: true },
        notes: 0,
        followUps: [],
        next: "Asked after the stop.",
        heard: [],
        sent: 1,
      });
    });

    it("tells the agent once how an approved change went though the object restarts just after the note was stored", async () => {
      const { person, mail, chat } = await setUp([], sendStep);
      const held = await heldOnHost(person, chat);
      const gates: HostGates = {};
      const seen = await withHostedHarness(
        chatObjectOf(chat.stub, chat.chat.id),
        chat.personId,
        gates,
        async (hosted) => {
          // The note is stored, and the object restarts before anything
          // after it is.
          let restarted = false;
          gates.stored = (batches) => {
            if (!restarted && submitsUnder(batches, "note:decided:")) {
              restarted = true;
              throw new Error("The object restarted");
            }
          };
          await hosted.harness().decide(chat.personId, held.step, held.approve);
          await hosted.settled();
          const cut = writeOf(hosted);
          await hosted.reopen();
          await hosted.settled();
          return {
            restarted,
            cut: cut?.state,
            write: writeOf(hosted),
            notes: hosted.decidedNotes(),
            followUps: hosted.followUps.length,
          };
        }
      );

      const { calls: sent } = await mail.did();
      expect({ ...seen, sent }).toStrictEqual({
        restarted: true,
        cut: "done",
        write: { state: "noted", notes: true, follows: true, answered: true },
        notes: 1,
        followUps: 1,
        sent: 1,
      });
    });
  }
);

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
