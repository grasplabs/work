import { describe, expect, it } from "vite-plus/test";

import { frameActs } from "./frame-acts.ts";

// What counts as the person acting in a page's frame: only what its
// bootstrap reports on the port it alone holds, spent once for a history
// entry and once for a save or a link, and dropped by input that reaches
// Grasp's own page after it. Order decides, never time.

/**
 * Resolves once `port` has delivered `count` more messages, each to every
 * listener added before this one.
 */
const heard = async (port: MessagePort, count = 1): Promise<void> => {
  const { promise, resolve } = Promise.withResolvers<null>();
  let left = count;
  const one = (): void => {
    left -= 1;
    if (left === 0) {
      port.removeEventListener("message", one);
      resolve(null);
    }
  };
  port.addEventListener("message", one);
  await promise;
};

/** A frame's acts port, the page's window, and the bootstrap's side. */
const framed = () => {
  const { port1, port2 } = new MessageChannel();
  const page = new EventTarget();
  const acts = frameActs(port1, page);
  /** The person acts in the frame, as the bootstrap reports it. */
  const act = async (): Promise<void> => {
    const delivered = heard(port1);
    port2.postMessage(null, []);
    await delivered;
  };
  return { acts, page, act, port1, port2 };
};

describe("a person's acts in a page's frame", () => {
  it("buy one history entry and one save each, each spent on its own", async () => {
    const { acts, act } = framed();
    const before = [acts.entry(), acts.gesture()];
    await act();
    const spent = [acts.entry(), acts.gesture()];
    const again = [acts.entry(), acts.gesture()];
    acts.close();
    expect({ before, spent, again }).toStrictEqual({
      before: [false, false],
      spent: [true, true],
      again: [false, false],
    });
  });

  it("count the latest act only, never one per message sent in a burst", async () => {
    const { acts, port1, port2 } = framed();
    const delivered = heard(port1, 3);
    for (const _ of [1, 2, 3]) {
      port2.postMessage(null, []);
    }
    await delivered;
    const first = acts.gesture();
    const second = acts.gesture();
    acts.close();
    expect({ first, second }).toStrictEqual({ first: true, second: false });
  });

  it("buy one save for each act, however soon the next one comes", async () => {
    const { acts, act } = framed();
    await act();
    const first = acts.gesture();
    await act();
    const second = acts.gesture();
    acts.close();
    expect({ first, second }).toStrictEqual({ first: true, second: true });
  });

  it.each([
    "keydown",
    "mousedown",
    "pointerdown",
    "pointerup",
    "touchend",
    // As assistive technology clicks: no pointer event before it.
    "click",
    "auxclick",
  ])(
    "count no act once a %s reaches Grasp's own page after it, and one that comes after that",
    async (type) => {
      const { acts, page, act } = framed();
      await act();
      page.dispatchEvent(new Event(type));
      const dropped = [acts.entry(), acts.gesture()];
      await act();
      const after = [acts.entry(), acts.gesture()];
      acts.close();
      expect({ dropped, after }).toStrictEqual({
        dropped: [false, false],
        after: [true, true],
      });
    }
  );

  it("count nothing the page's code posts on the ports it holds, act-shaped or not", async () => {
    const { acts } = framed();
    // The page's bridge port, as its code reaches it.
    const bridge = new MessageChannel();
    bridge.port1.start();
    const delivered = heard(bridge.port1);
    bridge.port2.postMessage(null, []);
    await delivered;
    const taken = acts.gesture();
    acts.close();
    bridge.port1.close();
    expect(taken).toBeFalsy();
  });
});
