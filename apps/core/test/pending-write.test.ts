import { chatIdSchema } from "@grasp-os/shared/ids";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { chatSession } from "../src/durable-objects.ts";
import { declinedBy } from "../src/held-steps.ts";
import { chatOf, conversationIn, testRunOpening } from "./agent-chat.ts";

// The one write of a chat that waits for its person's OK, as its record
// keeps it (src/pending-write.ts), and the run that held it (src/chat-
// code-runs.ts). These tests start from the races a check before a write
// would lose: two writes held at once, two decisions at once, a message
// that lands just after an approval, and a run whose lease outlives it.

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

describe("a chat's pending write", () => {
  it("is one at a time: another write is refused while it stands, of any run or turn, and takes its place once it ended", async () => {
    const { object } = await chatFor();

    const seen = await runInDurableObject(object, (instance) => {
      const { write } = conversationIn(instance);
      const first = heldBy("run-1");
      const held = [
        write.hold(first),
        write.hold(heldBy("run-2")),
        write.hold(heldBy("run-3", "another turn")),
      ];
      write.decide(first.id, first.step, { decision: "decline" });
      const carrying = write.take()?.state;
      const whileCarried = write.hold(heldBy("run-2"));
      write.done(first.id, { held: [], readFrom: [] });
      write.noted(first.id);
      // Its own run holds none again; another run takes its place.
      const again = write.hold(heldBy("run-1"));
      const next = heldBy("run-2");
      const after = write.hold(next);
      return {
        held,
        carrying,
        whileCarried,
        again,
        after,
        now: write.get()?.id === next.id && write.get()?.state,
      };
    });

    expect(seen).toStrictEqual({
      held: [true, false, false],
      carrying: "carrying",
      whileCarried: false,
      again: false,
      after: true,
      now: "waiting",
    });
  });

  it("takes one decision: of two, the first is taken and the second finds it decided, whichever they are", async () => {
    const { object } = await chatFor();

    const seen = await runInDurableObject(object, (instance) => {
      const { write } = conversationIn(instance);
      const held = heldBy("run-1");
      write.hold(held);
      const first = write.decide(held.id, held.step, {
        decision: "approve",
        inputHash: "hash",
      });
      const second = write.decide(held.id, held.step, { decision: "decline" });
      const elsewhere = write.decide(held.id, undefined, {
        decision: "settled",
      });
      return {
        first: first?.state,
        second,
        elsewhere,
        decision: write.get()?.decision,
      };
    });

    expect(seen).toStrictEqual({
      first: "approved",
      second: undefined,
      elsewhere: undefined,
      decision: { decision: "approve", inputHash: "hash" },
    });
  });

  it("keeps an approval that came just before the person's message: the message only takes back the turn that would follow", async () => {
    const { object } = await chatFor();

    const seen = await runInDurableObject(object, (instance) => {
      const { write } = conversationIn(instance);
      const approved = heldBy("run-1");
      write.hold(approved);
      write.decide(approved.id, approved.step, {
        decision: "approve",
        inputHash: "hash",
      });
      const kept = write.writtenInstead(declinedBy("Actually, wait."));
      return {
        state: kept?.state,
        decision: kept?.decision,
        follows: kept?.follows,
      };
    });

    expect(seen).toStrictEqual({
      state: "approved",
      decision: { decision: "approve", inputHash: "hash" },
      follows: false,
    });
  });

  it("declines a write that still waits once its person writes instead, with their words", async () => {
    const { object } = await chatFor();

    const seen = await runInDurableObject(object, (instance) => {
      const { write } = conversationIn(instance);
      write.hold(heldBy("run-1"));
      const declined = write.writtenInstead(declinedBy("Not now."));
      return {
        state: declined?.state,
        decision: declined?.decision,
        notes: declined?.notes,
        follows: declined?.follows,
      };
    });

    expect(seen).toStrictEqual({
      state: "declined",
      decision: { decision: "decline", reason: "Not now." },
      notes: true,
      follows: false,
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
