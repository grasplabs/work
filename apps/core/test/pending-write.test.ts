import { chatIdSchema } from "@grasp-os/shared/ids";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { chatSession } from "../src/durable-objects.ts";
import { declinedBy, declinedFor } from "../src/held-steps.ts";
import type { Change } from "../src/pending-write.ts";
import { chatOf, conversationIn, testRunOpening } from "./agent-chat.ts";

// The one write of a chat that waits for its person's OK, as its record
// keeps it (src/pending-write.ts), and the run that held it (src/chat-
// code-runs.ts). These tests start from the races a check before a write
// would lose: two writes held at once, two decisions at once, a message
// that lands while an approval is sent and its confirmation refused, an
// ending after connect confirmed, and a run whose lease outlives it.

/** A chat of its own, its object's tables made, and its person. */
const chatFor = async () => {
  const personId = `pending-write-${crypto.randomUUID()}`;
  const made = await chatOf(personId);
  const object = chatSession(env, {
    workspaceId: made.id,
    chatId: chatIdSchema.parse(made.chat.id),
  });
  // Made as the object first serves its chat.
  await object.holdsChat();
  return { object, personId };
};

/** A write held by run `runId` of turn `turnId`, as its record takes it. */
const heldBy = (runId: string, turnId = "turn") => ({
  id: crypto.randomUUID(),
  step: "call_step",
  runId,
  turnId,
});

/** What a test reads of a write, as a change of it found or left it. */
const shown = ({ took, row }: Change) => ({
  took,
  state: row?.state,
  decision: row?.decision,
  tell: row?.tell,
});

/** A write's answer, as connect gave it once carried out. */
const answer = (id: string) => ({
  held: { id, action: "mail.send", output: null },
  readFrom: [],
});

describe("a chat's pending write", () => {
  it("is one at a time: another write is refused while it stands, of any run or turn, and takes its place once it is closed", async () => {
    const { object } = await chatFor();

    const seen = await runInDurableObject(object, (instance) => {
      const { write } = conversationIn(instance);
      const first = heldBy("run-1");
      const held = [
        write.hold(first),
        write.hold(heldBy("run-2")),
        write.hold(heldBy("run-3", "another turn")),
      ].map(({ took }) => took);
      write.decide(first.id, first.step, declinedFor("person"));
      const carrying = write.take().row?.state;
      const whileCarried = write.hold(heldBy("run-2")).took;
      write.done(first.id, answer(first.id));
      const whileDone = write.hold(heldBy("run-2")).took;
      write.close(first.id);
      // Its own run holds none again; another run takes its place.
      const again = write.hold(heldBy("run-1")).took;
      const next = heldBy("run-2");
      const after = write.hold(next);
      return {
        held,
        carrying,
        whileCarried,
        whileDone,
        again,
        after: { took: after.took, id: after.row?.id, state: after.row?.state },
        next: next.id,
      };
    });

    expect(seen).toStrictEqual({
      held: [true, false, false],
      carrying: "carrying",
      whileCarried: false,
      whileDone: false,
      again: false,
      after: { took: true, id: seen.next, state: "waiting" },
      next: seen.next,
    });
  });

  it("takes one decision: of two, the first is taken and the second finds it decided, whichever they are", async () => {
    const { object } = await chatFor();

    const seen = await runInDurableObject(object, (instance) => {
      const { write } = conversationIn(instance);
      const held = heldBy("run-1");
      write.hold(held);
      return [
        write.decide(held.id, held.step, {
          decision: "approve",
          inputHash: "hash",
        }),
        write.decide(held.id, held.step, declinedFor("person")),
        write.decide(held.id, undefined, declinedFor("settled")),
      ].map(shown);
    });

    const approved = {
      state: "approved",
      decision: { decision: "approve", inputHash: "hash" },
      tell: "turn",
    };
    expect(seen).toStrictEqual([
      { took: true, ...approved },
      { took: false, ...approved },
      { took: false, ...approved },
    ]);
  });

  it("declines an approval its person's message lands on before connect confirmed it, and never turns it back into one", async () => {
    const { object } = await chatFor();

    const seen = await runInDurableObject(object, (instance) => {
      const { write } = conversationIn(instance);
      const approved = heldBy("run-1");
      write.hold(approved);
      write.decide(approved.id, approved.step, {
        decision: "approve",
        inputHash: "hash",
      });
      write.take();
      // The message lands while connect sends it.
      const ended = write.end({
        decision: declinedBy("Actually, wait."),
        tell: "note",
      });
      // Connect refused the confirmation: it never waits again, nor is it
      // approved again by a decision that comes late.
      const again = write.waitAgain(approved.id, "run-2", "permission.denied");
      const late = write.decide(approved.id, approved.step, {
        decision: "approve",
        inputHash: "hash",
      });
      return { ended: shown(ended), again: shown(again), late: late.took };
    });

    const declined = {
      state: "carrying",
      decision: {
        decision: "decline",
        by: "words",
        words: "Actually, wait.",
      },
      tell: "note",
    };
    expect(seen).toStrictEqual({
      ended: { took: true, ...declined },
      again: { took: false, ...declined },
      late: false,
    });
  });

  it("ends a write that waits as declined, with what ended it and what that tells the agent, but none connect confirmed already", async () => {
    const { object } = await chatFor();

    const seen = await runInDurableObject(object, (instance) => {
      const { write } = conversationIn(instance);
      const held = heldBy("run-1", "turn-1");
      write.hold(held);
      const otherTurn = write.end(
        { decision: declinedFor("stop"), tell: "nothing" },
        { turnId: "turn-2" }
      ).took;
      const stopped = write.end(
        { decision: declinedFor("stop"), tell: "nothing" },
        { turnId: "turn-1" }
      );
      write.take();
      write.done(held.id, answer(held.id));
      const afterDone = write.end({
        decision: declinedBy("Not now."),
        tell: "note",
      });
      return {
        otherTurn,
        stopped: shown(stopped),
        afterDone: shown(afterDone),
      };
    });

    const stopped = {
      decision: { decision: "decline", by: "stop" },
      tell: "nothing",
    };
    expect(seen).toStrictEqual({
      otherTurn: false,
      stopped: { took: true, state: "declined", ...stopped },
      afterDone: { took: false, state: "done", ...stopped },
    });
  });
});

describe("the run that held a write", () => {
  it("refuses every call after the hold, and closes for good as it ends: no lease is left that a later revocation could find", async () => {
    const { object, personId } = await chatFor();
    const runId = await object.openCodeRun(
      personId,
      crypto.randomUUID(),
      testRunOpening
    );

    const kept = await object.keepHeld(personId, runId, crypto.randomUUID());
    const { call } = await object.callFromCodeRun(personId, runId);
    const admitted = await object.admitFromCodeRun(personId, runId);
    const after = {
      call,
      write: admitted.call,
      another: await object.keepHeld(personId, runId, crypto.randomUUID()),
    };
    await object.endTurnRun(personId, runId, "completed");
    const ended = await object.admitFromCodeRun(personId, runId);

    expect({
      kept,
      after,
      ended: ended.call,
      revoked: await object.revokeCodeRun(personId, runId),
    }).toStrictEqual({
      kept: "open",
      after: { call: "waits", write: "waits", another: "waits" },
      ended: "ended",
      revoked: false,
    });
  });
});
