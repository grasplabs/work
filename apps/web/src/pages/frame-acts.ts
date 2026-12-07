import { pageFrameRenewal } from "@grasp-os/shared/pages";

// The person's acts in one start of a page's frame, as the frame's
// document reports them (core's page-frame.ts, its bootstrap): each
// click, tap or key the browser itself delivered there, over a port only
// that bootstrap holds. The page can't see input inside a frame, and a
// page can focus itself while the activation of a click elsewhere
// lasts; this is what tells a person acting in this frame from that.
//
// Only a message on this port is an act: the page's code can post on
// its other ports and on the page's window, and none of that counts. An
// act carries nothing (`null`), and the bootstrap posts one only for an
// event the browser marks trusted (`isTrusted`), never for one the page's
// code dispatched. The bootstrap also asks on this port for a key that
// renews the frame's cookie (`pageFrameRenewal`), which the page answers
// on it: the key goes to the bootstrap alone, never to the page's code. One act is one new entry of the page's history
// (`take`), and it counts only while the browser could still hold its
// activation (`actLifetimeMs`). Nothing else is checked: a move without
// an act takes the place of the entry the page is at.

/**
 * How long one input's activation lasts at most: 5 s in Chromium and
 * Firefox (HTML leaves it to the browser). An act older than this counts
 * for nothing, whatever activation the page has.
 */
export const actLifetimeMs = 5000;

/** The acts of one start of a frame, read from `port`. */
export interface FrameActs {
  /** Spends the person's latest act in the frame, if one is unspent. */
  readonly take: () => boolean;
  /** Stops listening and closes the port. */
  readonly close: () => void;
}

/**
 * Listens on `port` for the frame's acts, timed by `now` (monotonic, ms),
 * and answers its asks for a key that renews its cookie with `renewal`'s
 * (`""` when there is none).
 */
export const frameActs = (
  port: MessagePort,
  now: () => number,
  renewal: () => Promise<string>
): FrameActs => {
  let actedAt: number | undefined;
  const acted = ({ data }: MessageEvent): void => {
    if (data === null) {
      actedAt = now();
      return;
    }
    if (data === pageFrameRenewal) {
      void (async () => {
        let key = "";
        try {
          key = await renewal();
        } catch {
          // No key: the frame's call fails, and is asked again.
        }
        port.postMessage(key);
      })();
    }
  };
  port.addEventListener("message", acted);
  port.start();
  return {
    take: () => {
      const at = actedAt;
      actedAt = undefined;
      return at !== undefined && now() - at < actLifetimeMs;
    },
    close: () => {
      port.removeEventListener("message", acted);
      port.close();
    },
  };
};
