import type { TokenInputController } from "@ui-sdk/react/token-input";
import type {
  EditorChange,
  TextEditorAdapter,
  TextRange,
} from "@ui-sdk/react/trigger-menu";

// The box's text as the panel over it reads and writes it
// (mention-panel.tsx). UI SDK ends a menu's match the moment its editor
// loses the focus; the panel has tabs, buttons and dialogs of its own that
// take it. So while the focus is in one of those, this says the caret is
// still where it was, and puts it back there when the focus returns: the
// query, the row the person was on and the scroll all stay.

/**
 * The open panel of the box `panelId` names, as its `data-mention-panel`:
 * a page can hold several boxes (a chat beside an app's), each with a
 * panel of its own. None once it is closing.
 */
export const openPanel = (panelId: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(
    `[data-mention-panel="${panelId}"]:not([data-ending-style])`
  );

/** The page's own range of the caret, while it is in `element`. */
const rangeIn = (element: HTMLElement | undefined): Range | null => {
  const selection = document.getSelection();
  if (selection === null || selection.rangeCount === 0) {
    return null;
  }
  const range = selection.getRangeAt(0);
  return element?.contains(range.startContainer) === true
    ? range.cloneRange()
    : null;
};

export interface HeldEditor extends TextEditorAdapter {
  /** A dialog opens over the panel, or has closed: the caret is held meanwhile, wherever the focus is. */
  cover: (covered: boolean) => void;
  /** The focus left the panel: lets the caret go unless it is still needed. */
  settle: () => void;
  /** The focus goes back to the words, the caret where it was. */
  refocus: () => void;
  /** The same, where the focus is in the panel, as it closes; else it stays where it is. */
  refocusFromPanel: () => void;
  /** Runs `act` once the focus is back in the words, as a dialog that closes gives it back. */
  onReturn: (act: () => void) => void;
}

export const createHeldEditor = (
  controller: TokenInputController,
  panelId: string
): HeldEditor => {
  const listeners = new Set<(change: EditorChange) => void>();
  let stop: (() => void) | undefined;
  let covered = false;
  /** Where the caret is, as the editor said last. */
  let last: TextRange | null = null;
  /** The page's range of it then: a browser may move the selection before it says the focus went. */
  let lastRange: Range | null = null;
  /** Where it is held while the focus is elsewhere, and the page's own range of it. */
  let held: TextRange | null = null;
  let place: Range | null = null;
  /** Whether the focus is elsewhere, and what waits for it to return. */
  let away = false;
  let waiting: (() => void) | undefined;
  // Nothing while the box isn't in the page.
  const inner = () => ("editor" in controller ? controller.editor : undefined);

  const inPanel = () =>
    openPanel(panelId)?.contains(document.activeElement) === true;
  const refocus = () => {
    inner()?.element?.focus({ preventScroll: true });
  };
  const tell = (change: EditorChange) => {
    for (const listener of listeners) {
      listener(change);
    }
  };
  const letGo = () => {
    held = null;
    place = null;
    away = false;
    waiting = undefined;
  };
  const settle = () => {
    if (
      held !== null &&
      !covered &&
      !inPanel() &&
      document.activeElement !== inner()?.element
    ) {
      letGo();
      tell({ type: "selection" });
    }
  };
  /** Holds the caret as the focus goes; whether it stays is known once it has arrived. */
  const hold = () => {
    held = last;
    away = true;
    place = lastRange;
    setTimeout(settle, 0);
  };
  /** The focus is back: the browser may have put the caret elsewhere. */
  const putBack = () => {
    const back = place;
    const act = waiting;
    place = null;
    away = false;
    waiting = undefined;
    if (back?.startContainer.isConnected === true) {
      const selection = document.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(back);
    }
    // Once whoever gave the focus back has placed the caret too.
    if (act !== undefined) {
      setTimeout(act, 0);
    }
  };
  const onChange = (change: EditorChange) => {
    const now = inner()?.selection() ?? null;
    // Back, even where the page's selection is still elsewhere, so there is no caret to tell yet.
    const back = now !== null || document.activeElement === inner()?.element;
    if (change.type === "selection" && away && back) {
      putBack();
      return;
    }
    if (change.type === "selection" && now === null) {
      if (!away && last !== null) {
        hold();
      }
      return;
    }
    letGo();
    last = now;
    lastRange = rangeIn(inner()?.element) ?? lastRange;
    tell(change);
  };

  return {
    tokens: true,
    get element() {
      return inner()?.element;
    },
    selection: () => held ?? inner()?.selection() ?? null,
    textBefore: (length) => inner()?.textBefore(length) ?? null,
    rectAt: (offset) => inner()?.rectAt(offset) ?? null,
    replace: (range, content, options) => {
      inner()?.replace(range, content, options);
    },
    composing: () => inner()?.composing() ?? false,
    submit: (event) => {
      inner()?.submit?.(event);
    },
    subscribe: (listener) => {
      if (listeners.size === 0) {
        stop = inner()?.subscribe(onChange);
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          stop?.();
        }
      };
    },
    cover: (next) => {
      covered = next;
    },
    settle: () => {
      setTimeout(settle, 0);
    },
    refocus,
    refocusFromPanel: () => {
      if (inPanel()) {
        refocus();
      }
    },
    onReturn: (act) => {
      waiting = act;
    },
  };
};
