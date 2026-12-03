import { describe, expect, test } from "vite-plus/test";

import {
  TRIGGER,
  addCard,
  freshBoard,
  join,
  swapWay,
  tidy,
  treeOf,
} from "./build-graph.ts";
import type { Board } from "./build-graph.ts";
import { documentOf } from "./build-model.ts";

// The board is read as the format reads it: only what a line from the
// trigger reaches is in the workflow, an If's Yes and No are its lanes,
// and a card two lines lead into or a line back to a card the run has met
// is named, never guessed at.

/** A board with cards of `offers`, in order, none joined. */
const boardOf = (...offers: string[]): [Board, string[]] => {
  let board = freshBoard();
  const ids: string[] = [];
  for (const [index, offer] of offers.entries()) {
    const [next, card] = addCard(board, offer, 0, index * 100);
    board = next;
    ids.push(card.id);
  }
  return [board, ids];
};

/** An If's lanes, first in the workflow, by their steps' IDs. */
const lanesOf = (of: Board) =>
  treeOf(of).drawing.steps[0]?.lanes?.map((lane) =>
    lane.map((step) => step.id)
  );

describe("the board read as a workflow", () => {
  test("only what a line from the trigger reaches is in the workflow", () => {
    const [board, [mail = "", ai = ""]] = boardOf("send-mail", "ai");
    const joined = join(board, TRIGGER, "next", "bottom", mail, "top");
    const { drawing, flaws } = treeOf(joined);
    expect(drawing.steps.map((step) => step.id)).toStrictEqual([mail]);
    expect(flaws.get(ai)).toBe("loose");
    expect(documentOf(drawing).document.steps).toHaveLength(1);
  });

  test("lines join any side to any side and read the same", () => {
    const [board, [first = "", second = ""]] = boardOf("send-mail", "ai");
    const down = join(
      join(board, TRIGGER, "next", "bottom", first, "top"),
      first,
      "next",
      "bottom",
      second,
      "top"
    );
    const across = join(
      join(board, TRIGGER, "next", "right", first, "left"),
      first,
      "next",
      "left",
      second,
      "right"
    );
    expect(documentOf(treeOf(across).drawing)).toStrictEqual(
      documentOf(treeOf(down).drawing)
    );
  });

  test("an If's Yes and No are its lanes, and a press turns them round", () => {
    const [board, [branch = "", yes = "", no = ""]] = boardOf(
      "if",
      "send-mail",
      "ai"
    );
    let joined = join(board, TRIGGER, "next", "bottom", branch, "top");
    joined = join(joined, branch, "yes", "left", yes, "top");
    joined = join(joined, branch, "no", "right", no, "top");
    expect(lanesOf(joined)).toStrictEqual([[yes], [no]]);
    const yesLine = joined.links.find((link) => link.out === "yes")?.id ?? "";
    expect(lanesOf(swapWay(joined, yesLine))).toStrictEqual([[no], [yes]]);
  });

  test("a card two lines lead into is named", () => {
    const [board, [branch = "", a = "", b = "", c = ""]] = boardOf(
      "if",
      "send-mail",
      "ai",
      "wait"
    );
    let joined = join(board, TRIGGER, "next", "bottom", branch, "top");
    joined = join(joined, branch, "yes", "bottom", a, "top");
    joined = join(joined, branch, "no", "bottom", b, "top");
    joined = join(joined, a, "next", "bottom", c, "top");
    joined = join(joined, b, "next", "bottom", c, "left");
    expect(treeOf(joined).flaws.get(c)).toBe("merge");
  });

  test("a line back to a card the run has met is named, and a card never joins itself", () => {
    const [board, [a = "", b = ""]] = boardOf("send-mail", "ai");
    let joined = join(board, TRIGGER, "next", "bottom", a, "top");
    joined = join(joined, a, "next", "bottom", b, "top");
    joined = join(joined, b, "next", "bottom", a, "left");
    expect(treeOf(joined).flaws.get(a)).toBe("loop");
    expect(join(joined, b, "next", "bottom", b, "top")).toBe(joined);
  });

  test("one line per way out: a new one replaces the old", () => {
    const [board, [a = "", b = ""]] = boardOf("send-mail", "ai");
    const once = join(board, TRIGGER, "next", "bottom", a, "top");
    const twice = join(once, TRIGGER, "next", "bottom", b, "top");
    expect(twice.links.map((link) => link.to)).toStrictEqual([b]);
  });

  test("tidying up keeps the workflow and every card", () => {
    const [board, [a = "", b = ""]] = boardOf("send-mail", "ai");
    const joined = join(
      join(board, TRIGGER, "next", "left", a, "right"),
      a,
      "next",
      "top",
      b,
      "bottom"
    );
    const tidied = tidy(joined);
    expect(documentOf(treeOf(tidied).drawing)).toStrictEqual(
      documentOf(treeOf(joined).drawing)
    );
    expect(tidied.cards).toHaveLength(joined.cards.length);
    const [trigger, first, second] = [TRIGGER, a, b].map(
      (id) => tidied.cards.find((card) => card.id === id)?.y ?? 0
    );
    expect(first).toBeGreaterThan(trigger ?? 0);
    expect(second).toBeGreaterThan(first ?? 0);
  });
});
