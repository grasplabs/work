import { describe, expect, it } from "vite-plus/test";

import { answerStatusOf, promptStatusOf, stepStatusOf } from "./chat-states.ts";
import type { AnswerProgress } from "./chat-states.ts";

// What the chat's stream reports, in the words Damsko's chat parts take
// (chat-states.ts).

const answer = (progress: Partial<AnswerProgress>): AnswerProgress => ({
  live: false,
  shows: false,
  end: undefined,
  providerMissing: false,
  ...progress,
});

describe("an answer's status", () => {
  it("thinks until something shows, then streams", () => {
    expect(answerStatusOf(answer({ live: true }))).toBe("thinking");
    expect(answerStatusOf(answer({ live: true, shows: true }))).toBe(
      "streaming"
    );
  });

  it("is done once answered, and when cut off at the model's limit", () => {
    expect(answerStatusOf(answer({ end: "done" }))).toBe("done");
    expect(answerStatusOf(answer({ end: "cut_off" }))).toBe("done");
  });

  it("is stopped when the person stopped it, and failed when the model did", () => {
    expect(answerStatusOf(answer({ end: "cancelled" }))).toBe("stopped");
    expect(answerStatusOf(answer({ end: "failed" }))).toBe("error");
  });

  it("is no error when no AI provider is connected yet", () => {
    expect(
      answerStatusOf(answer({ end: "failed", providerMissing: true }))
    ).toBe("done");
  });
});

describe("a step's status", () => {
  const result = { failed: false };
  const failed = { failed: true };

  it("is written, then runs, until its result comes", () => {
    expect(
      stepStatusOf({
        result: undefined,
        writing: true,
        running: true,
        recovered: false,
        held: undefined,
      })
    ).toBe("writing");
    expect(
      stepStatusOf({
        result: undefined,
        writing: false,
        running: true,
        recovered: false,
        held: undefined,
      })
    ).toBe("running");
  });

  it("is done, failed, or retried when a later step recovered", () => {
    expect(
      stepStatusOf({
        result,
        writing: false,
        running: true,
        recovered: false,
        held: undefined,
      })
    ).toBe("done");
    expect(
      stepStatusOf({
        result: failed,
        writing: false,
        running: false,
        recovered: false,
        held: undefined,
      })
    ).toBe("failed");
    expect(
      stepStatusOf({
        result: failed,
        writing: false,
        running: false,
        recovered: true,
        held: undefined,
      })
    ).toBe("retried");
  });

  it("is stopped when the agent stopped before its result came", () => {
    expect(
      stepStatusOf({
        result: undefined,
        writing: false,
        running: false,
        recovered: false,
        held: undefined,
      })
    ).toBe("stopped");
  });
});

describe("the box's status", () => {
  it("streams while Grasp answers, even with a stop on its way", () => {
    expect([
      promptStatusOf({
        running: true,
        typed: false,
        busy: false,
        failed: false,
      }),
      promptStatusOf({
        running: true,
        typed: false,
        busy: true,
        failed: false,
      }),
    ]).toStrictEqual(["streaming", "streaming"]);
  });

  it("is submitted while a question is on its way, failed once it didn't go, else ready", () => {
    expect([
      promptStatusOf({
        running: false,
        typed: false,
        busy: true,
        failed: false,
      }),
      promptStatusOf({
        running: false,
        typed: false,
        busy: false,
        failed: true,
      }),
      promptStatusOf({
        running: false,
        typed: false,
        busy: false,
        failed: false,
      }),
    ]).toStrictEqual(["submitted", "error", "ready"]);
  });

  it("sends while Grasp answers once something is typed, for core to queue", () => {
    expect([
      promptStatusOf({
        running: true,
        typed: true,
        busy: false,
        failed: false,
      }),
      promptStatusOf({ running: true, typed: true, busy: true, failed: false }),
    ]).toStrictEqual(["ready", "submitted"]);
  });
});
