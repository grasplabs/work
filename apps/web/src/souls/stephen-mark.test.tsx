// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { loadDrawing } from "./drawing.ts";
import { keepStill } from "./kept-stills.ts";
import { StephenMark } from "./stephen-mark.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** The mark in a row of the sidebar, which says in words what the chat does. */
const show = (state: "unread" | "waiting" | "working") => {
  const row = document.createElement("a");
  document.body.replaceChildren(row);
  act(() => {
    root?.unmount();
    root = createRoot(row);
    root.render(<StephenMark state={state} />);
  });
  const head = row.querySelector('[data-soul="stephen"]');
  return {
    row,
    /** Whether his head moves. */
    moves: () => row.querySelector("canvas") !== null,
    still: () => row.querySelector("img") !== null,
    /** The look of the dot at his head's corner. */
    dot: head?.nextElementSibling?.className,
    said: [
      row.textContent,
      ...row.querySelectorAll(
        "[role], [aria-label], [title], img:not([alt=''])"
      ),
    ],
  };
};

describe(StephenMark, () => {
  beforeEach(() => {
    // Nothing is laid out here, and a head is drawn for the size it has.
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(20);
    keepStill("stephen-open-20", "data:image/png;base64,iVBORw0KGgo=", false);
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  it("stands still while its row is pointed at, as the row's actions take its place", () => {
    const { row, still, moves } = show("unread");
    act(() => {
      row.dispatchEvent(new Event("pointerenter"));
    });
    expect([still(), moves()]).toStrictEqual([true, false]);
  });

  it("has a dot of its own for a chat that waits and for an answer to read, and leaves the words to the row", () => {
    const waiting = show("waiting");
    expect([waiting.moves(), waiting.dot, waiting.said]).toStrictEqual([
      false,
      expect.any(String),
      [""],
    ]);
    const unread = show("unread");
    expect([unread.moves(), unread.dot, unread.said]).toStrictEqual([
      false,
      expect.any(String),
      [""],
    ]);
    expect(waiting.dot).not.toBe(unread.dot);
  });

  // The last: it loads what draws him, which finds no WebGL2 here and has plain heads stand in from then on.
  it("moves while a chat works, without a dot or a word", async () => {
    const { moves, dot, said } = show("working");
    expect([moves(), dot, said]).toStrictEqual([true, undefined, [""]]);
    await act(loadDrawing);
  });
});
