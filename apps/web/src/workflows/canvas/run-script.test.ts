import { describe, expect, test } from "vite-plus/test";

import { TRIGGER, addCard, freshBoard, join, setFails } from "./build-graph.ts";
import type { Board } from "./build-graph.ts";
import { cardAt, lineAt, scriptOf } from "./run-script.ts";

// A run is simulated from the board alone: the same board runs the same way
// every time, an If takes its Yes and skips its No, and a step set to try
// again fails once and then runs.

/** Trigger → AI (tries again) → If; Yes → mail, No → wait; both lead into an end. */
const demo = (): { board: Board; ids: Record<string, string> } => {
  let board = freshBoard();
  const ids: Record<string, string> = {};
  for (const offer of ["ai", "if", "send-mail", "wait", "classify"]) {
    const [next, card] = addCard(board, offer, 0, 0);
    board = next;
    ids[offer] = card.id;
  }
  const id = (offer: string) => ids[offer] ?? "";
  board = setFails(board, id("ai"), "retry");
  board = join(board, TRIGGER, "next", "bottom", id("ai"), "top");
  board = join(board, id("ai"), "next", "bottom", id("if"), "top");
  board = join(board, id("if"), "yes", "bottom", id("send-mail"), "top");
  board = join(board, id("if"), "no", "bottom", id("wait"), "top");
  board = join(board, id("send-mail"), "next", "bottom", id("classify"), "top");
  board = join(board, id("wait"), "next", "bottom", id("classify"), "top");
  return { board, ids };
};

describe("a simulated run", () => {
  test("an If takes its Yes and skips its No, and the card both lead into runs once, as taken", () => {
    const { board, ids } = demo();
    const script = scriptOf(board);
    expect(script.order).toStrictEqual([
      TRIGGER,
      ids.ai,
      ids.if,
      ids["send-mail"],
      ids.classify,
    ]);
    expect(cardAt(script, ids.wait ?? "", script.end).kind).toBe("skipped");
    expect(cardAt(script, ids.classify ?? "", script.end).kind).toBe("done");
  });

  test("a step set to try again fails once, then runs again and is done", () => {
    const { board, ids } = demo();
    const script = scriptOf(board);
    const failed = script.cards.get(ids.ai ?? "")?.failed;
    expect(failed).toBeDefined();
    const { at = 0, again = 0 } = failed ?? {};
    expect(cardAt(script, ids.ai ?? "", at).kind).toBe("failed");
    expect(cardAt(script, ids.ai ?? "", again)).toMatchObject({
      kind: "running",
      again: true,
    });
  });

  test("a line carries the run from its card's end to the next card's start", () => {
    const { board, ids } = demo();
    const script = scriptOf(board);
    const line = board.links.find((link) => link.to === ids.if);
    const run = script.lines.get(line?.id ?? "");
    expect(run?.end).toBe(script.cards.get(ids.if ?? "")?.start);
    expect(lineAt(script, line?.id ?? "", (run?.start ?? 0) - 1)).toBeNull();
    expect(lineAt(script, line?.id ?? "", run?.end ?? 0)?.share).toBe(1);
  });
});
