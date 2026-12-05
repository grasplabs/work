import { agentErrors } from "@grasp-os/shared/agent";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import type { TurnEnd, TurnWaiting } from "../src/chat-harness.ts";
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

/** A gate that holds nothing. */
const nothing = async (): Promise<void> => {
  await Promise.resolve();
};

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

/**
 * A person's chat, answered by `replies`, with a mail connection its agent
 * was granted by an admin: the grant, to revoke.
 */
const setUpGranted = async (...replies: ProviderReply[]) => {
  const person = await signedInApi(idp, "user");
  const admin = await signedInApi(idp, "admin");
  const chat = await chatOf(person.userId, ...replies);
  const mail = await mailConnection([], mailWithSearch, {
    audience: "everyone",
  });
  const grant = await requestGranted(idp, admin, {
    subject: chat.agent,
    object: { type: "connection", connectionId: mail.id },
    actions: ["mail.send", "mail.search"],
    binding: "MAIL",
  });
  return { person, admin, chat, mail, grant };
};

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
        by:
          write.decision?.decision === "decline"
            ? write.decision.by
            : write.decision?.decision,
        tell: write.tell,
        answered: write.answer !== null,
      };
};

/** How each call of the step the chat shows stands (`ChatHarness.heldStep`). */
const shownOf = (hosted: HostedHarness) =>
  hosted
    .harness()
    .heldStep()
    ?.calls.map(({ state }) => state) ?? null;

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
              hosted.conversation.write.get()?.runId === runId
            ) {
              stopping = hosted.harness().abort(asked.turnId);
              // Until the stop is kept, as nothing of it is awaited here.
              await vi.waitFor(() => {
                if (hosted.conversation.write.get()?.tell !== "nothing") {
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
            step: shownOf(hosted),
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
        write: { state: "closed", by: "stop", tell: "nothing", answered: true },
        // The card says it was declined.
        step: ["declined"],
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
            step: shownOf(hosted),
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
        // Carried out, as connect had it, and its record and card say so.
        write: { state: "closed", by: "stop", tell: "nothing", answered: true },
        step: ["done"],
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
        write: { state: "closed", by: "stop", tell: "nothing", answered: true },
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
        write: { state: "closed", by: "approve", tell: "turn", answered: true },
        notes: 1,
        followUps: 1,
        sent: 1,
      });
    });
  }
);

describe(
  "a change held for its person, as what ends it meets connect",
  setUpTime,
  () => {
    it("is declined in connect, never waits again and tells the agent nothing, when its person stops it as connect refuses its confirmation", async () => {
      const { person, admin, mail, chat, grant } = await setUpGranted(
        sendStep,
        says("Asked after the stop.")
      );
      const held = await heldOnHost(person, chat);
      // Its permission goes: connect refuses the confirmation.
      await admin.api.permissions.revoke(grant);
      let refusing = nothing;
      const seen = await withHostedHarness(
        chatObjectOf(chat.stub, chat.chat.id),
        chat.personId,
        {
          env: {
            CONNECT: connectBefore("refuseConfirmation", async () => {
              await refusing();
            }),
          },
        },
        async (hosted) => {
          let stopped: string[] | undefined;
          refusing = async () => {
            // Its person stops as connect refuses it, once.
            refusing = nothing;
            stopped = await hosted.harness().abort();
          };
          await hosted.harness().decide(chat.personId, held.step, held.approve);
          const from = hosted.shown().length;
          await hosted.settled();
          return {
            stopped,
            write: writeOf(hosted),
            step: shownOf(hosted),
            waitedAgain: hosted
              .shown()
              .slice(from)
              .some(
                (step) =>
                  step?.calls.some(({ state }) => state === "waiting") === true
              ),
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
        stopped: [],
        write: { state: "closed", by: "stop", tell: "nothing", answered: true },
        // The card says it was declined.
        step: ["declined"],
        waitedAgain: false,
        notes: 0,
        followUps: [],
        waiting: [],
        sent: 0,
      });
    });

    it("is declined in connect when its person writes as connect refuses its confirmation, and their turn starts only once it is, hearing it", async () => {
      const { person, admin, mail, chat, grant } = await setUpGranted(
        sendStep,
        says("Left it.")
      );
      const held = await heldOnHost(person, chat);
      await admin.api.permissions.revoke(grant);
      let refusing = nothing;
      const words = "Never mind, leave it.";
      const seen = await withHostedHarness(
        chatObjectOf(chat.stub, chat.chat.id),
        chat.personId,
        {
          env: {
            CONNECT: connectBefore("refuseConfirmation", async () => {
              await refusing();
            }),
          },
        },
        async (hosted) => {
          let asking: Promise<TurnEnd | TurnWaiting> | undefined;
          let inPi: number | null | undefined;
          refusing = async () => {
            refusing = nothing;
            // The person writes as connect refuses it.
            asking = hosted.harness().run(await hosted.request(words));
            await vi.waitFor(() => {
              if (hosted.conversation.write.get()?.tell !== "note") {
                throw new Error("Not written over yet");
              }
            });
            inPi = firstEntry(hosted, words, false);
          };
          await hosted.harness().decide(chat.personId, held.step, held.approve);
          await hosted.settled();
          const end = await asking;
          const note = firstEntry(hosted, "<decided>", true);
          const question = firstEntry(hosted, words, false);
          return {
            inPi,
            outcome: end?.outcome,
            answer: end?.answer,
            heardFirst: note !== null && question !== null && note < question,
            write: writeOf(hosted),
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
        // Their question wasn't in pi while the write stood.
        inPi: null,
        outcome: "answered",
        answer: "Left it.",
        heardFirst: true,
        write: { state: "closed", by: "words", tell: "note", answered: true },
        notes: 1,
        followUps: [],
        heard: [
          {
            id: held.approve[0]?.id,
            action: "mail.send",
            notRun: `the person wrote instead: ${words}`,
          },
        ],
        waiting: [],
        sent: 0,
      });
    });

    it("refuses its person's question plainly while connect can't decline the write it writes over, and declines it once connect answers", async () => {
      const { person, mail, chat } = await setUp([], sendStep);
      await heldOnHost(person, chat);
      const connect = connectFailing("declineAction", 1);
      const seen = await withHostedHarness(
        chatObjectOf(chat.stub, chat.chat.id),
        chat.personId,
        { env: { CONNECT: connect.CONNECT } },
        async (hosted) => {
          const refused = await hosted
            .harness()
            .run(await hosted.request("Leave it."))
            .then(
              () => "asked",
              (error: unknown) =>
                error instanceof Error ? error.message : String(error)
            );
          // Declined again, the alarm's way (`nextWake`), not the turn's.
          await hosted.settled();
          return {
            refused,
            failed: connect.left.times === 0,
            write: writeOf(hosted),
            notes: hosted.decidedNotes(),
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
        failed: true,
        write: { state: "closed", by: "words", tell: "note", answered: true },
        // Kept for the agent's next turn.
        notes: 1,
        waiting: [],
        sent: 0,
      });
    });

    it("is declined in connect, though connect fails the first decline, when its turn's guard stops the turn while it waits", async () => {
      const { person, mail, chat } = await setUp(
        [],
        codeStep(
          `const [sent] = await Promise.all([${send("One")}, ${heldSearch}.catch(() => null)]); return sent.pending?.id ?? null;`
        )
      );
      const connect = connectFailing("declineAction", 1);
      const seen = await withHostedHarness(
        chatObjectOf(chat.stub, chat.chat.id),
        chat.personId,
        { env: { CONNECT: connect.CONNECT } },
        async (hosted) => {
          const asking = hosted
            .harness()
            .run(await hosted.request("Send Ben the mail."))
            .catch(() => {});
          // The change waits, and the script still runs at the mail server.
          await vi.waitFor(
            async () => {
              await expect(mail.holding()).resolves.toBeTruthy();
              expect(hosted.conversation.write.get()?.state).toBe("waiting");
            },
            { timeout: 20_000, interval: 20 }
          );
          // Its guard stops the turn (here: given up on as lost).
          await hosted.harness().setUpStored(true);
          const cut = writeOf(hosted);
          await mail.release();
          await asking;
          // Woken again, as its alarm does (`nextWake`): it goes on.
          await hosted.reopen();
          await hosted.settled();
          return {
            failed: connect.left.times === 0,
            cut,
            write: writeOf(hosted),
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
        failed: true,
        cut: {
          state: "carrying",
          by: "guard",
          tell: "nothing",
          answered: false,
        },
        write: {
          state: "closed",
          by: "guard",
          tell: "nothing",
          answered: true,
        },
        notes: 0,
        followUps: [],
        waiting: [],
        sent: 0,
      });
    });

    it("keeps its object waking while a write decided after its turn is owed, so one a restart cut off before it was carried out goes on", async () => {
      const { person, mail, chat } = await setUp([], sendStep);
      const held = await heldOnHost(person, chat);
      const [approved] = held.approve;
      if (approved === undefined) {
        throw new Error("Expected a held change");
      }
      // Decided, and the object restarts before anything else of it ran.
      await runInDurableObject(
        chatObjectOf(chat.stub, chat.chat.id),
        (instance) => {
          conversationIn(instance).write.decide(approved.id, held.step, {
            decision: "approve",
            inputHash: approved.inputHash,
          });
        }
      );
      const seen = await withHostedHarness(
        chatObjectOf(chat.stub, chat.chat.id),
        chat.personId,
        {},
        async (hosted) => {
          // Opened again: pi has nothing due, the chat's write is, and the
          // object is armed for it: nothing here wakes it by hand.
          const armed = hosted.armed();
          // Its alarm goes off.
          await hosted.reopen();
          await hosted.settled();
          return {
            armed: typeof armed?.at === "number",
            write: writeOf(hosted),
            notes: hosted.decidedNotes(),
            followUps: hosted.followUps.length,
          };
        }
      );

      expect({ ...seen, sent: await sentCalls(mail) }).toStrictEqual({
        armed: true,
        write: {
          state: "closed",
          by: "approve",
          tell: "turn",
          answered: true,
        },
        notes: 1,
        followUps: 1,
        sent: 1,
      });
    });

    it("starts the turn that follows a write once, and writes its note once, though the object restarts between the two", async () => {
      const { person, mail, chat } = await setUp([], sendStep);
      const held = await heldOnHost(person, chat);
      const gates: HostGates = {};
      const seen = await withHostedHarness(
        chatObjectOf(chat.stub, chat.chat.id),
        chat.personId,
        gates,
        async (hosted) => {
          let restarted = false;
          gates.followUp = async () => {
            // The note is kept: the object restarts as the turn starts.
            if (!restarted) {
              restarted = true;
              await hosted.harness().close();
              throw new Error("The object restarted");
            }
          };
          await hosted.harness().decide(chat.personId, held.step, held.approve);
          await hosted.settled();
          const cut = { write: writeOf(hosted), notes: hosted.decidedNotes() };
          await hosted.reopen();
          await hosted.settled();
          return {
            restarted,
            cut,
            write: writeOf(hosted),
            notes: hosted.decidedNotes(),
            followUps: hosted.followUps.map(({ turnId }) => turnId),
          };
        }
      );

      expect({ ...seen, sent: await sentCalls(mail) }).toStrictEqual({
        restarted: true,
        cut: {
          write: {
            state: "done",
            by: "approve",
            tell: "turn",
            answered: true,
          },
          notes: 1,
        },
        write: {
          state: "closed",
          by: "approve",
          tell: "turn",
          answered: true,
        },
        notes: 1,
        // Keyed by the write: asked again, the same turn.
        followUps: [`follows:${held.approve[0]?.id ?? ""}`],
        sent: 1,
      });
    });
  }
);

describe(
  "a change held for its person, as the chat shows it",
  setUpTime,
  () => {
    it("shows a change it sent once, by its connection, though its carrying out ran again after a restart", async () => {
      const { person, mail, chat } = await setUp([], sendStep);
      const held = await heldOnHost(person, chat);
      const gates: HostGates = {};
      const seen = await withHostedHarness(
        chatObjectOf(chat.stub, chat.chat.id),
        chat.personId,
        gates,
        async (hosted) => {
          let restarted = false;
          gates.endRun = async (runId) => {
            // The run that sent it, its answer kept, ends: the object
            // restarts before the write is done.
            if (
              !restarted &&
              hosted.conversation.write.get()?.runId !== runId
            ) {
              restarted = true;
              await hosted.harness().close();
              throw new Error("The object restarted");
            }
          };
          await hosted.harness().decide(chat.personId, held.step, held.approve);
          await hosted.settled();
          await hosted.reopen();
          await hosted.settled();
          return {
            restarted,
            write: writeOf(hosted),
            shown: hosted.sql
              .exec<{ method: string; connectionId: string; outcome: string }>(
                "SELECT json_extract(event, '$.method') AS method, json_extract(event, '$.summary.connectionId') AS connectionId, json_extract(event, '$.outcome') AS outcome FROM tool_events WHERE call_id = ? ORDER BY id",
                held.step
              )
              .toArray()
              .map((row) => ({ ...row })),
          };
        }
      );

      expect({ ...seen, sent: await sentCalls(mail) }).toStrictEqual({
        restarted: true,
        write: { state: "closed", by: "approve", tell: "turn", answered: true },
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
