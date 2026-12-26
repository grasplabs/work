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

// Stephen's head in a row, from modules of its own in each test: once what
// draws him has found no WebGL2, as here, plain heads stand in from then on.

let root: Root | undefined;

/** The mark in a row of the sidebar, which says in words what the chat does. */
const show = async (state: "unread" | "waiting" | "working") => {
  const { StephenMark } = await import("./stephen-mark.tsx");
  const { keepStill } = await import("./kept-stills.ts");
  keepStill("stephen-open-20", "data:image/png;base64,iVBORw0KGgo=", false);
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

describe("Stephen's mark", () => {
  beforeEach(() => {
    vi.resetModules();
    // Nothing is laid out here, and a head is drawn for the size it has.
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(20);
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  it("stands still while its row is pointed at, as the row's actions take its place", async () => {
    const { row, still, moves } = await show("unread");
    act(() => {
      row.dispatchEvent(new Event("pointerenter"));
    });
    expect([still(), moves()]).toStrictEqual([true, false]);
  });

  it("has a dot of its own for a chat that waits and for an answer to read, and leaves the words to the row", async () => {
    const waiting = await show("waiting");
    expect([waiting.moves(), waiting.dot, waiting.said]).toStrictEqual([
      false,
      expect.any(String),
      [""],
    ]);
    const unread = await show("unread");
    expect([unread.moves(), unread.dot, unread.said]).toStrictEqual([
      false,
      expect.any(String),
      [""],
    ]);
    expect(waiting.dot).not.toBe(unread.dot);
  });

  it("moves while a chat works, without a dot or a word", async () => {
    const { moves, dot, said } = await show("working");
    expect([moves(), dot, said]).toStrictEqual([true, undefined, [""]]);
    // What draws him comes in before the test ends.
    const { loadDrawing } = await import("./drawing.ts");
    await act(loadDrawing);
  });
});
