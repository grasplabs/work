import { posToDOMRect } from "@tiptap/react";
import type { Editor } from "@tiptap/react";
import { position } from "@ui-sdk/core";

// What the document editor's floating parts stand on (the AI prompt, its
// diff, a check's suggestion): the top layer, placed against a range of
// the document read again on every check, so each follows its words as
// the page scrolls, and grown from them.

/** A ref's cleanup when it placed nothing. */
const holdNothing = () => {
  // Nothing was placed.
};

/** Shows `element` in the top layer, if it isn't there yet. */
const show = (element: HTMLElement) => {
  if (!element.matches(":popover-open")) {
    element.showPopover();
  }
};

/**
 * A ref callback that opens its element in the top layer against the
 * document's words from `from` to `to`, on `side`; stops placing it when it
 * goes. `range` is read on each placing, so the element follows the words.
 */
export const floatAt =
  (
    editor: Editor,
    range: () => { from: number; to: number },
    side: "top" | "bottom" = "bottom"
  ) =>
  (element: HTMLElement | null) => {
    if (element === null) {
      return holdNothing;
    }
    show(element);
    const anchor = {
      getBoundingClientRect: () => {
        const { from, to } = range();
        const { size } = editor.state.doc.content;
        return posToDOMRect(
          editor.view,
          Math.min(from, size),
          Math.min(Math.max(from, to), size)
        );
      },
    };
    return position(anchor, element, {
      side,
      align: "start",
      sideOffset: 8,
      collisionPadding: 12,
    });
  };
