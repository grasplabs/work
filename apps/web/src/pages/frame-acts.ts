// The person's acts in one start of a page's frame, as the frame's
// document reports them (core's page-frame.ts, its bootstrap): each
// click the browser itself delivered there, by a mouse, a tap, a key on
// a control or assistive technology. The page can't see input inside a
// frame, and a page can focus itself while the activation of a click
// elsewhere lasts; this is what tells a person acting in this frame from
// that.
//
// They come on the bridge's own port, as the messages there that aren't
// text: `true` for an act, `false` for any press in the frame (a button,
// a key) and once the frame's own activation has ended, each dropping an
// act not yet spent. The bootstrap passes on only text from the page's code, and
// posts these itself, never for an event the page's code dispatched
// (`isTrusted`). One port delivers in the order its messages were
// posted, so an act reaches the page before any ask the frame made after
// it, and an ask made once the act's activation ended comes after the
// word that drops it. Neither goes further: the bridge reads text only.
//
// The act is the proof, in order, that the person acted in this frame:
// the page reads no focus or activation of its own for it, which reach it
// by another way and may come later. Acts are counted by order, never by
// time: the latest act stays unspent until it is spent, or dropped by
// input that reaches Grasp's own page after it, by the page going out of
// sight (another tab, the window minimised), or by the frame's `false`;
// one that arrives while the page is out of sight is never kept.
// It is spent once for a new entry of the page's history (`entry`; a move
// without one takes the place of the entry the page is at) and once for a
// save or a link (`gesture`), each on its own.

/**
 * The events by which input reaches Grasp's own page (a click or a key
 * outside every frame): one inside a frame reaches the frame's own
 * document, never the page's. `click` and `auxclick` too: assistive
 * technology clicks with no pointer event before it.
 */
const pageInputEvents = [
  "keydown",
  "mousedown",
  "pointerdown",
  "pointerup",
  "touchend",
  "click",
  "auxclick",
] as const;

/** Grasp's own page's window: its input, and whether it is out of sight. */
export interface PageWindow extends EventTarget {
  readonly document: { readonly hidden: boolean };
}

/** The acts of one start of a frame, read from its bridge's `port`. */
export interface FrameActs {
  /** Spends the person's latest act for a new entry of the page's history. */
  readonly entry: () => boolean;
  /** Spends the person's latest act for a save or a link. */
  readonly gesture: () => boolean;
  /** Stops listening; the port is the bridge's to close. */
  readonly close: () => void;
}

/**
 * Listens on the bridge's `port` for the frame's acts, before the bridge
 * does, and on the page's window (`page`) for the page's own input and
 * its going out of sight, which drop them.
 */
export const frameActs = (port: MessagePort, page: PageWindow): FrameActs => {
  let entry = false;
  let gesture = false;
  const acted = (event: MessageEvent<unknown>): void => {
    if (typeof event.data !== "boolean") {
      return;
    }
    event.stopImmediatePropagation();
    // An act that arrives while the page is out of sight isn't kept.
    const kept = event.data && !page.document.hidden;
    entry = kept;
    gesture = kept;
  };
  const dropped = (): void => {
    entry = false;
    gesture = false;
  };
  const hidden = (): void => {
    if (page.document.hidden) {
      dropped();
    }
  };
  port.addEventListener("message", acted);
  port.start();
  for (const type of pageInputEvents) {
    page.addEventListener(type, dropped, { capture: true });
  }
  page.addEventListener("visibilitychange", hidden, { capture: true });
  return {
    // None is spent while the page is out of sight.
    entry: () => {
      const unspent = entry && !page.document.hidden;
      entry = false;
      return unspent;
    },
    gesture: () => {
      const unspent = gesture && !page.document.hidden;
      gesture = false;
      return unspent;
    },
    close: () => {
      port.removeEventListener("message", acted);
      for (const type of pageInputEvents) {
        page.removeEventListener(type, dropped, { capture: true });
      }
      page.removeEventListener("visibilitychange", hidden, { capture: true });
    },
  };
};
