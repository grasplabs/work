import type { ChatWaits } from "@grasp-os/shared/chat";
import type { ChatHeldStep } from "@grasp-os/shared/chat-held";
import { describe, expect, it } from "vite-plus/test";

import { cardAfter, readInto } from "./approval-state.ts";
import type { Card, Changing, Choice } from "./approval-state.ts";

// In which order a press, core's answer to it and a read may come, and what
// each leaves on the card. How the cards look and act is
// approvals.test.tsx's.

/** Step `step`, holding `ids`, each waiting. */
const stepOf = (step: string, ids: readonly string[]): ChatHeldStep => ({
  step,
  calls: ids.map((id) => ({
    id,
    state: "waiting",
    named: {
      action: "LINEAR_CREATE_LINEAR_ISSUE",
      connectionId: "connection-1",
      connectionName: "Linear",
    },
  })),
});

/** What core sends while `step` waits, or nothing does. */
const waitsFor = (step?: ChatHeldStep): ChatWaits => ({
  at: 1,
  waiting: step === undefined ? [] : [{ kind: "step", item: step }],
  more: {},
  refused: [],
});

const noCard: Card = { group: undefined, apps: [], starts: [] };

/** What a read begun after change 3 leaves of a press of `choice`, core's answer to it shown from `answered` on. */
const pressLeft = (choice: Choice, answered?: number): string | undefined => {
  const presses: Changing = {
    choices: new Map([
      ["call", { choice, ...(answered === undefined ? {} : { answered }) }],
    ]),
    failures: new Map(),
    dismissed: new Set(),
    turn: 0,
  };
  readInto(
    presses,
    { step: stepOf("step", ["call"]), at: 3 },
    new Set(["call"])
  );
  return presses.choices.get("call")?.choice;
};

describe("a press and the reads round it", () => {
  it("keeps the press until a read shows core's answer to it", () => {
    expect({
      unanswered: pressLeft("approve"),
      olderRead: pressLeft("approve", 4),
      shown: pressLeft("approve", 3),
    }).toStrictEqual({
      unanswered: "approve",
      olderRead: "approve",
      shown: undefined,
    });
  });

  it("never lets a call wait again that was sent with no word of how it went", () => {
    expect(pressLeft("unknown", 3)).toBe("unknown");
  });
});

describe("the card after a read", () => {
  it("ends the step once none waits, its calls keeping their places", () => {
    const first = cardAfter(
      noCard,
      waitsFor(stepOf("one", ["a", "b"])),
      new Set()
    );
    const { group } = cardAfter(first, waitsFor(), new Set());
    expect({
      ended: group?.ended,
      calls: group?.calls.map(({ id }) => id),
    }).toStrictEqual({ ended: true, calls: ["a", "b"] });
  });

  it("starts a new step afresh, but for the calls before it whose decision didn't go through", () => {
    const first = cardAfter(
      noCard,
      waitsFor(stepOf("one", ["a", "b"])),
      new Set()
    );
    const { group } = cardAfter(
      first,
      waitsFor(stepOf("two", ["c"])),
      new Set(["b"])
    );
    expect(group?.calls.map(({ id, step }) => [step, id])).toStrictEqual([
      ["one", "b"],
      ["two", "c"],
    ]);
  });
});
