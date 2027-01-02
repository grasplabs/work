import type { ChatMessage } from "@grasp-os/shared/chat";
import { describe, expect, it } from "vite-plus/test";

import type { PendingQuestion } from "../composer/pending-question.ts";
import {
  queuedRowsOf,
  rowsOf,
  waitsOnDecision,
  withLast,
  withLive,
  withoutReacted,
  withUnsent,
} from "./thread-rows.ts";
import type { Row } from "./thread-rows.ts";

// Which row stands where in the thread, and under which ID (thread-rows.ts).

const at = "2026-11-26T09:00:00.000Z";

const asked = (id: number, text: string, key?: string): ChatMessage => ({
  id,
  role: "user",
  text,
  at,
  ...(key === undefined ? {} : { key }),
});

const answered = (
  id: number,
  end: "done" | "cancelled" | "failed" = "done"
): ChatMessage => ({
  id,
  role: "assistant",
  text: `Answer ${id}`,
  code: [],
  tools: [],
  end,
  at,
});

/** An answer that is only an emoji on its question, as far as its reply and result say so. */
const reacted = (
  id: number,
  end: "done" | "cancelled" = "done"
): ChatMessage[] => [
  {
    id,
    role: "assistant",
    text: "",
    code: [],
    tools: [],
    end,
    at,
  },
  {
    id: id + 1,
    role: "result",
    callId: "call",
    text: "It is on their message.",
    failed: false,
    reacted: "👍",
    at,
  },
];

const withdrawn = (id: number): ChatMessage => ({
  id,
  role: "unanswered",
  text: `Withdrawn ${id}`,
  at,
});

const sent = (key: string, more?: Partial<PendingQuestion>) => ({
  chatId: "chat",
  userId: "ada",
  told: { model: "openai/gpt-5" as const },
  text: `Sent ${key}`,
  mentions: [],
  files: [],
  at,
  queues: false,
  key,
  asked: "",
  owner: "box" as const,
  state: "sent" as const,
  ...more,
});

const idle = { running: false, partial: null };
const working = { running: true, partial: null };

/** `rows` with what follows them, nothing after the messages unless given. */
const drawnWith = (
  rows: readonly Row[],
  pending: PendingQuestion | undefined,
  live: Parameters<typeof withLast>[2],
  queued: Row[] = [],
  after?: Row
) => withLast(rows, pending, live, queued, after);

const idsOf = (rows: readonly Row[]) => rows.map(({ id }) => id);

describe(rowsOf, () => {
  it("joins a question's replies in one answer", () => {
    const { rows } = rowsOf([asked(1, "Why?"), answered(2), answered(3)]);
    expect(idsOf(rows)).toStrictEqual(["q1", "q1a1"]);
    expect(rows[1]).toMatchObject({ replies: [{ id: 2 }, { id: 3 }] });
  });

  it("draws a question asked again after a stop once, its new answer under the one that stopped", () => {
    const { rows, again } = rowsOf([
      asked(1, "Why?"),
      answered(2, "cancelled"),
      asked(3, "Why?"),
      answered(4),
    ]);
    expect(idsOf(rows)).toStrictEqual(["q1", "q1a1", "q1a2"]);
    expect(rows[2]).toMatchObject({ again: true });
    expect(again).toBeFalsy();
  });

  it("draws the same words after an answer that ended as a new question", () => {
    const { rows } = rowsOf([
      asked(1, "Why?"),
      answered(2),
      asked(3, "Why?"),
      answered(4),
    ]);
    expect(idsOf(rows)).toStrictEqual(["q1", "q1a1", "q3", "q3a1"]);
  });

  it("gives a question its key's row, and never two questions the same one", () => {
    const { rows } = rowsOf([asked(1, "Why?", "k"), asked(2, "How?", "k")]);
    expect(idsOf(rows)).toStrictEqual(["q:k", "q2"]);
  });

  it("keeps the questions a stop withdrew in one block under its answer, whichever came first", () => {
    const { rows } = rowsOf([
      asked(1, "Why?"),
      withdrawn(2),
      withdrawn(3),
      answered(4, "cancelled"),
    ]);
    expect(idsOf(rows)).toStrictEqual(["q1", "q1a1", "u2"]);
    expect(rows[2]).toMatchObject({ messages: [{ id: 2 }, { id: 3 }] });
  });
});

describe(withLive, () => {
  it("goes on with the last answer in its own row, or starts the one its first reply takes", () => {
    const messages = [asked(1, "Why?")];
    const before = withLive(rowsOf(messages), null);
    const after = withLive(rowsOf([...messages, answered(2)]), null);
    expect(idsOf(before)).toStrictEqual(["q1", "q1a1"]);
    expect(idsOf(after)).toStrictEqual(idsOf(before));
    expect(after[1]).toMatchObject({ live: true, replies: [{ id: 2 }] });
  });
});

describe(withLast, () => {
  const { rows } = rowsOf([asked(1, "Why?"), answered(2)]);

  it("draws the question on its way, and its answer, in the rows core's copy takes", () => {
    const drawn = drawnWith(rows, sent("k"), working);
    const kept = rowsOf([
      asked(1, "Why?"),
      answered(2),
      asked(3, "Sent k", "k"),
      answered(4),
    ]);
    expect(idsOf(drawn)).toStrictEqual(["q1", "q1a1", "q:k", "q:ka1"]);
    expect(idsOf(kept.rows)).toStrictEqual(idsOf(drawn));
  });

  it("shows no second bubble for a question asked again on its way", () => {
    const stopped = rowsOf([asked(1, "Why?"), answered(2, "failed")]);
    const drawn = drawnWith(stopped.rows, sent("k", { text: "Why?" }), idle);
    expect(idsOf(drawn)).toStrictEqual(["q1", "q1a1", "q1a2"]);
  });

  it("puts one sent while Grasp answers behind those queued, in the row the queue's copy takes", () => {
    const waiting = { running: true, waits: false, onSendNow: undefined };
    const first = { id: "one", key: "a", text: "First" };
    const drawn = drawnWith(
      rows,
      sent("b", { queues: true }),
      working,
      queuedRowsOf([first], waiting)
    );
    const taken = queuedRowsOf(
      [first, { id: "two", key: "b", text: "Sent b" }],
      waiting
    );
    expect(idsOf(drawn)).toStrictEqual(["q1", "q1a1", "queued:a", "queued:b"]);
    expect(idsOf(taken)).toStrictEqual(["queued:a", "queued:b"]);
  });

  it("puts the questions a stop withdrew under the line that says why it stopped", () => {
    const stopped = rowsOf([
      asked(1, "Why?"),
      answered(2, "cancelled"),
      withdrawn(3),
    ]);
    const line: Row = { kind: "after", id: "after", children: "Stopped." };
    expect(
      idsOf(drawnWith(stopped.rows, undefined, idle, [], line))
    ).toStrictEqual(["q1", "q1a1", "after", "u3"]);
  });
});

describe(withUnsent, () => {
  it("keeps the questions core didn't take in the order they were sent, one sent again among them", () => {
    const again = sent("b");
    const rows = drawnWith([], again, idle);
    const state = { why: "Refused.", mayPass: true };
    const drawn = withUnsent(
      rows,
      {
        questions: [sent("a"), sent("c")].map((question) => ({
          ...question,
          state,
        })),
        before: 1,
        busy: undefined,
        onRetry: undefined,
        onEdit: () => {
          // Not taken back here.
        },
      },
      again
    );
    expect(idsOf(drawn)).toStrictEqual(["q:a", "q:b", "q:ba1", "q:c"]);
  });
});

describe(waitsOnDecision, () => {
  it("marks only the questions after the last answer, once nothing runs", () => {
    const { rows } = rowsOf([asked(1, "Why?"), answered(2), asked(3, "How?")]);
    const waiting = waitsOnDecision(rows, true, false);
    expect(waiting[0]).not.toHaveProperty("waits");
    expect(waiting[2]).toMatchObject({ waits: true });
    expect(waitsOnDecision(rows, true, true)).toBe(rows);
  });
});

describe(withoutReacted, () => {
  it("leaves no row of an answer that is only an emoji, once it is over", () => {
    const said = rowsOf([asked(1, "Thanks!"), ...reacted(2)]);
    expect(withoutReacted(said.rows)).toMatchObject([
      { id: "q1", reaction: "👍" },
    ]);
    expect(idsOf(withoutReacted(withLive(said, null)))).toStrictEqual([
      "q1",
      "q1a1",
    ]);
  });

  it("keeps that of an answer with something else of it to show", () => {
    const steps: ChatMessage = {
      id: 4,
      role: "result",
      callId: "steps",
      text: "Shown.",
      failed: false,
      steps: [{ text: "Count them", done: true }],
      at,
    };
    const { rows } = rowsOf([asked(1, "Thanks!"), ...reacted(2), steps]);
    expect(idsOf(withoutReacted(rows))).toStrictEqual(["q1", "q1a1"]);
  });

  it("keeps that of an answer that was stopped", () => {
    const { rows } = rowsOf([asked(1, "Thanks!"), ...reacted(2, "cancelled")]);
    expect(idsOf(withoutReacted(rows))).toStrictEqual(["q1", "q1a1"]);
  });

  it("draws the same words sent once more as a question of their own", () => {
    const { rows } = rowsOf([asked(1, "Thanks!"), ...reacted(2)]);
    const again = sent("k", { text: "Thanks!" });
    expect(
      idsOf(withoutReacted(drawnWith(rows, again, working)))
    ).toStrictEqual(["q1", "q:k", "q:ka1"]);
  });
});
