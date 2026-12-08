// The person's acts in one start of a page's frame, as the frame's
// document reports them (core's page-frame.ts, its bootstrap): each
// click, tap or key the browser itself delivered there. The page can't
// see input inside a frame, and a page can focus itself while the
// activation of a click elsewhere lasts; this is what tells a person
// acting in this frame from that.
//
// They come on the bridge's own port, as the one message there that
// isn't text (`true`): the bootstrap passes on only text from the page's
// code, and posts an act itself, never for an event the page's code
// dispatched (`isTrusted`). One port delivers in the order its messages
// were posted, so an act reaches the page before any ask the frame made
// after it. An act stops there: the bridge reads text only.
//
// Acts are counted by order, never by time: the latest act stays
// unspent until it is spent, or until input reaches Grasp's own page
// after it, which drops it. It is spent once for a new entry of the
// page's history (`entry`; a move without one takes the place of the
// entry the page is at) and once for a save or a link (`gesture`), each
// on its own.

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
 * does, and on the page's window (`page`) for the page's own input,
 * which drops them.
 */
export const frameActs = (port: MessagePort, page: EventTarget): FrameActs => {
  let entry = false;
  let gesture = false;
  const acted = (event: MessageEvent<unknown>): void => {
    if (event.data !== true) {
      return;
    }
    event.stopImmediatePropagation();
    entry = true;
    gesture = true;
  };
  const dropped = (): void => {
    entry = false;
    gesture = false;
  };
  port.addEventListener("message", acted);
  port.start();
  for (const type of pageInputEvents) {
    page.addEventListener(type, dropped, { capture: true });
  }
  return {
    entry: () => {
      const unspent = entry;
      entry = false;
      return unspent;
    },
    gesture: () => {
      const unspent = gesture;
      gesture = false;
      return unspent;
    },
    close: () => {
      port.removeEventListener("message", acted);
      for (const type of pageInputEvents) {
        page.removeEventListener(type, dropped, { capture: true });
      }
    },
  };
};
