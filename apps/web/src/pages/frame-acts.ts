// The person's acts in one start of a page's frame, as the frame's
// document reports them (core's page-frame.ts, its bootstrap): each
// click, tap or key the browser itself delivered there, over a port only
// that bootstrap holds. The page can't see input inside a frame, and a
// page can focus itself while the activation of a click elsewhere
// lasts; this is what tells a person acting in this frame from that.
//
// Only a message on this port is an act: the page's code can post on
// its other ports and on the page's window, and none of that counts. What
// a message carries is never read, and the bootstrap posts one only for
// an event the browser marks trusted (`isTrusted`), never for one the
// page's code dispatched. Acts are counted by order, never by time: the
// latest act stays unspent until it is spent, or until input reaches
// Grasp's own page after it, which drops it. It is spent once for a new
// entry of the page's history (`entry`; a move without one takes the
// place of the entry the page is at) and once for a save or a link
// (`gesture`), each on its own.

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

/** The acts of one start of a frame, read from `port`. */
export interface FrameActs {
  /** Spends the person's latest act for a new entry of the page's history. */
  readonly entry: () => boolean;
  /** Spends the person's latest act for a save or a link. */
  readonly gesture: () => boolean;
  /** Stops listening and closes the port. */
  readonly close: () => void;
}

/**
 * Listens on `port` for the frame's acts, and on the page's window
 * (`page`) for the page's own input, which drops them.
 */
export const frameActs = (port: MessagePort, page: EventTarget): FrameActs => {
  let entry = false;
  let gesture = false;
  const acted = (): void => {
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
      port.close();
      for (const type of pageInputEvents) {
        page.removeEventListener(type, dropped, { capture: true });
      }
    },
  };
};
