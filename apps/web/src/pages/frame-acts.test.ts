import { portTransport } from "@grasp-os/shared/page-port";
import { describe, expect, it } from "vite-plus/test";

import { frameActs } from "./frame-acts.ts";

// What counts as the person acting in a page's frame: only what its
// bootstrap reports on the bridge's port as no text, spent once for a
// history entry and once for a save or a link, and dropped by input that
// reaches Grasp's own page after it. Order decides, never time.

/**
 * A frame's bridge port as the page reads it (acts first, then the
 * bridge's text), the page's window, and the bootstrap's side.
 */
const framed = () => {
  const { port1, port2 } = new MessageChannel();
  const page = Object.assign(new EventTarget(), {
    document: { hidden: false },
  });
  const acts = frameActs(port1, page);
  const bridge = portTransport(port1);
  /**
   * The bootstrap posts `messages` (`true` for an act, text from the
   * page's code), then an ask; resolves with what the bridge read first.
   */
  const posted = async (...messages: unknown[]): Promise<string> => {
    for (const message of [...messages, "ask"]) {
      port2.postMessage(message);
    }
    return await bridge.receive();
  };
  /** The person acts in the frame, as the bootstrap reports it. */
  const act = async (): Promise<void> => {
    await posted(true);
  };
  const close = (): void => {
    acts.close();
    port1.close();
  };
  return { acts, page, act, posted, close };
};

describe("a person's acts in a page's frame", () => {
  it("buy one history entry and one save each, each spent on its own", async () => {
    const { acts, act, close } = framed();
    const before = [acts.entry(), acts.gesture()];
    await act();
    const spent = [acts.entry(), acts.gesture()];
    const again = [acts.entry(), acts.gesture()];
    close();
    expect({ before, spent, again }).toStrictEqual({
      before: [false, false],
      spent: [true, true],
      again: [false, false],
    });
  });

  it("count the latest act only, never one per message sent in a burst", async () => {
    const { acts, posted, close } = framed();
    await posted(true, true, true);
    const first = acts.gesture();
    const second = acts.gesture();
    close();
    expect({ first, second }).toStrictEqual({ first: true, second: false });
  });

  it("pay in their own frame alone, never in another frame's on the same page", async () => {
    const clicked = framed();
    const beside = framed();
    await clicked.act();
    await beside.posted();
    const besides = [beside.acts.entry(), beside.acts.gesture()];
    const own = clicked.acts.gesture();
    clicked.close();
    beside.close();
    expect({ besides, own }).toStrictEqual({
      besides: [false, false],
      own: true,
    });
  });

  it("buy one save for each act, however soon the next one comes", async () => {
    const { acts, act, close } = framed();
    await act();
    const first = acts.gesture();
    await act();
    const second = acts.gesture();
    close();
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
      const { acts, page, act, close } = framed();
      await act();
      page.dispatchEvent(new Event(type));
      const dropped = [acts.entry(), acts.gesture()];
      await act();
      const after = [acts.entry(), acts.gesture()];
      close();
      expect({ dropped, after }).toStrictEqual({
        dropped: [false, false],
        after: [true, true],
      });
    }
  );

  it("count no act once Grasp's page goes out of sight, none that arrives while it is, even once it is back, and none spent while it is", async () => {
    const { acts, page, act, close } = framed();
    const seen = (hidden: boolean): void => {
      page.document.hidden = hidden;
      page.dispatchEvent(new Event("visibilitychange"));
    };
    await act();
    seen(true);
    const away = [acts.entry(), acts.gesture()];
    // The frame's click reaches the page after it went out of sight.
    await act();
    seen(false);
    const arrivedAway = [acts.entry(), acts.gesture()];
    await act();
    // Out of sight, before the page hears so.
    page.document.hidden = true;
    const spentAway = [acts.entry(), acts.gesture()];
    seen(false);
    await act();
    const back = [acts.entry(), acts.gesture()];
    close();
    expect({ away, arrivedAway, spentAway, back }).toStrictEqual({
      away: [false, false],
      arrivedAway: [false, false],
      spentAway: [false, false],
      back: [true, true],
    });
  });

  it("reach the page before the ask the frame made after them, which is all the bridge reads", async () => {
    const { acts, posted, close } = framed();
    const asked = await posted(true);
    const paid = acts.gesture();
    close();
    expect({ asked, paid }).toStrictEqual({ asked: "ask", paid: true });
  });

  it("count no act the frame says came before its activation ended, and one after that", async () => {
    const { acts, act, posted, close } = framed();
    await act();
    // Asked long after the click: the frame's word comes first.
    await posted(false);
    const lapsed = [acts.entry(), acts.gesture()];
    await act();
    const after = acts.gesture();
    close();
    expect({ lapsed, after }).toStrictEqual({
      lapsed: [false, false],
      after: true,
    });
  });

  it("count no text the page's code sends as an act, whatever it says", async () => {
    const { acts, posted, close } = framed();
    const read = await posted("true");
    const taken = acts.gesture();
    close();
    expect({ read, taken }).toStrictEqual({ read: "true", taken: false });
  });
});
