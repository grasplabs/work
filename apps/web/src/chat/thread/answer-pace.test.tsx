// @vitest-environment happy-dom
import {
  Message,
  MessageAfter,
  MessageContent,
  MessageResponse,
} from "@grasp-os/ui/components/message";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";

// How the words of an answer come out while it is written, on a page whose
// clock and frames the test runs itself: a frame draws what changed, and
// takes as long as the device needs for that.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const FRAME = 16;
/** What the model writes: a word each 40 ms, as many come at once each time. */
const WORDS = 200;
const A_WORD = 40;
const AT_ONCE = 5;

const textOf = (words: number): string =>
  Array.from({ length: words }, (_, at) => `word${at + 1} `).join("");

/** How many words have come `ms` after the start. */
const steadily = (ms: number): number =>
  Math.min(Math.floor(ms / A_WORD / AT_ONCE) * AT_ONCE, WORDS);

/** The same, a word at a time. */
const wordByWord = (ms: number): number =>
  Math.min(Math.floor(ms / A_WORD), WORDS);

/** The page's clock, frames and timers, run by the test. */
const pageClock = () => {
  let now = 1000;
  let last = 0;
  const frames = new Map<number, (time: number) => void>();
  const timers = new Map<number, { at: number; run: () => void }>();
  const idOf = <T,>(held: Map<number, T>, one: T): number => {
    last += 1;
    held.set(last, one);
    return last;
  };
  vi.stubGlobal("performance", { now: () => now });
  vi.stubGlobal("requestAnimationFrame", (run: (time: number) => void) =>
    idOf(frames, run)
  );
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  vi.stubGlobal("setTimeout", (run: () => void, ms = 0) =>
    idOf(timers, { at: now + ms, run })
  );
  vi.stubGlobal("clearTimeout", (id: number) => timers.delete(id));
  return {
    now: () => now,
    /** How many frames are asked for and not run. */
    waiting: () => frames.size,
    /** One frame, which takes `ms`: its callbacks, then the timers due once it is drawn. */
    frame: async (ms: number) => {
      const callbacks = [...frames.values()];
      frames.clear();
      await act(async () => {
        for (const run of callbacks) {
          run(now);
        }
        await Promise.resolve();
      });
      now += ms;
      await act(async () => {
        for (const [id, { at, run }] of timers) {
          if (at <= now) {
            timers.delete(id);
            run();
          }
        }
        await Promise.resolve();
      });
    },
  };
};

/** What is drawn of an answer of which `words` have come. */
const answer = (words: number) => (
  <Message status={words === WORDS ? "done" : "streaming"}>
    <MessageContent>
      <MessageResponse>{textOf(words)}</MessageResponse>
    </MessageContent>
  </Message>
);

/** An answer that is waited for, or all of it at once, a card with it or not. */
const awaited = (words?: string, card = false) => (
  <Message status={words === undefined ? "thinking" : "done"}>
    <MessageContent>
      {words === undefined ? null : (
        <>
          <MessageResponse>{words}</MessageResponse>
          {card && <MessageAfter>a card</MessageAfter>}
        </>
      )}
    </MessageContent>
  </Message>
);

/** An answer still being written, with what it says so far. */
const underWay = (words: string, isAwaited: boolean) => (
  <Message awaited={isAwaited} status="streaming">
    <MessageContent>
      {words === "" ? null : <MessageResponse>{words}</MessageResponse>}
    </MessageContent>
  </Message>
);

/** A page with nothing drawn yet, and what takes it away again. */
const page = () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  return {
    host,
    root,
    gone: () => {
      act(() => {
        root.unmount();
      });
      host.remove();
    },
  };
};

/**
 * Writes an answer on a device that needs `draw(n)` ms for its `n`th frame
 * with new words: how many words each of those frames brought; how many had
 * come and did not show, at most; and what shows in the end.
 */
const written = async (
  draw: (frame: number) => number,
  came: (ms: number) => number = steadily
) => {
  const clock = pageClock();
  const { host, root, gone } = page();
  const start = clock.now();
  const brought: number[] = [];
  let drawn = 0;
  let behind = 0;
  while (clock.now() - start < WORDS * A_WORD + 4000) {
    const words = came(clock.now() - start);
    act(() => {
      root.render(answer(words));
    });
    // A frame draws what changed before it: React puts in what its
    // callbacks change only after it.
    const shown = host.textContent.match(/word\d+/gu)?.length ?? 0;
    behind = Math.max(behind, words - shown);
    // oxlint-disable-next-line no-await-in-loop -- one frame after another
    await clock.frame(shown > drawn ? draw(brought.length) : FRAME);
    if (shown > drawn) {
      brought.push(shown - drawn);
    }
    drawn = shown;
  }
  const end = host.textContent.trim();
  gone();
  return { brought, together: Math.max(...brought), behind, end };
};

describe(MessageResponse, () => {
  // Markdown loads with the first answer drawn: here, before the test runs
  // the clock, so each answer is drawn by it from its first word.
  beforeAll(async () => {
    const { host, root, gone } = page();
    await act(async () => {
      root.render(answer(WORDS));
      await import("@grasp-os/ui/components/markdown");
    });
    await vi.waitFor(() => {
      if (host.querySelector("[data-slot=markdown]") === null) {
        throw new Error("Markdown is not drawn yet");
      }
    });
    gone();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("lets an answer's words out one by one, also around a frame that took long", async () => {
    const whole = textOf(WORDS).trim();

    await expect(written(() => FRAME)).resolves.toMatchObject({
      together: 1,
      behind: AT_ONCE,
      end: whole,
    });
    await expect(
      written((frame) => (frame % 50 === 20 ? 200 : FRAME))
    ).resolves.toMatchObject({ together: 1, end: whole });
    // Nor does one that froze the page for longer than words may wait.
    await expect(
      written((frame) => (frame === 40 ? 700 : FRAME))
    ).resolves.toMatchObject({ together: 1, end: whole });
  });

  it("keeps up with what comes on a device too slow to draw each word, and lets words out one by one again once it draws in time", async () => {
    const slow = await written(() => 200);

    // About 18: those of a drawing, a rest as long, and the next. A word
    // at a time falls 160 behind.
    expect(slow.behind).toBeLessThan(30);
    expect(slow.end).toBe(textOf(WORDS).trim());

    // Slow for its first 10 drawings, then quick.
    const { brought } = await written((frame) => (frame < 10 ? 200 : FRAME));

    expect(Math.max(...brought.slice(0, 10))).toBeGreaterThan(1);
    expect(Math.max(...brought.slice(-50))).toBe(1);
  });

  it("keeps up on a device that draws a word in two beats", async () => {
    const { behind, end } = await written(() => 80);

    // About 10. A word at a time falls 25 behind.
    expect(behind).toBeLessThan(15);
    expect(end).toBe(textOf(WORDS).trim());
  });

  it("keeps up word by word on a device that draws a little slower than the beat, also after two slow drawings", async () => {
    // More text comes while words wait.
    const { brought, behind } = await written(
      (frame) => (frame === 20 || frame === 21 ? 70 : 50),
      wordByWord
    );

    // About 5. Were the wait lost at each new word, 40.
    expect(behind).toBeLessThan(10);
    // Two at times, to keep up; three or four if it stayed slow.
    expect(Math.max(...brought.slice(-50))).toBe(2);
  });

  // The most words together where a device counts as slow only from 120 ms,
  // the page frozen once: 9 to 10, and 17 to 18.
  it.each([
    { draw: 65, freeze: 200, most: 9 },
    { draw: 65, freeze: 700, most: 10 },
    { draw: 90, freeze: 200, most: 17 },
    { draw: 90, freeze: 700, most: 18 },
  ])(
    "lets out no lump after a freeze of $freeze ms on a device that draws in $draw ms",
    async ({ draw, freeze, most }) => {
      for (const at of [10, 13, 18, 22, 25, 31]) {
        // oxlint-disable-next-line no-await-in-loop -- each has the page's clock to itself
        const { together, end } = await written(
          (frame) => (frame === at ? freeze : draw),
          wordByWord
        );

        expect(together).toBeLessThanOrEqual(most);
        expect(end).toBe(textOf(WORDS).trim());
      }
    }
  );

  // 900 ms resumes just after the last drawing's rest (within LATE); 2000 ms well past it.
  it.each([900, 2000])(
    "starts with one word after a pause of %d ms, not with a lump, on a device that was slow before it",
    async (pause) => {
      const pauseAt = 2000;
      const before = steadily(pauseAt);
      const { brought } = await written(
        () => 200,
        (ms) =>
          ms < pauseAt + pause
            ? Math.min(steadily(ms), before)
            : steadily(ms - pause)
      );
      const all = brought.map((_, at) =>
        brought.slice(0, at).reduce((sum, words) => sum + words, 0)
      );

      expect(brought[all.indexOf(before)]).toBe(1);
    }
  );

  it("lets an answer that was waited for out from its first word, also where it comes whole and done, and one from before at once", async () => {
    const clock = pageClock();
    const { host, root, gone } = page();
    const message = (status: "done" | "thinking") => (
      <Message status={status}>
        <MessageContent>
          {status === "thinking" ? null : (
            <MessageResponse>{textOf(WORDS)}</MessageResponse>
          )}
        </MessageContent>
      </Message>
    );
    act(() => {
      root.render(message("thinking"));
    });
    act(() => {
      root.render(message("done"));
    });
    const first = host.textContent.match(/word\d+/gu)?.length ?? 0;
    const start = clock.now();
    while (clock.now() - start < 6000) {
      // oxlint-disable-next-line no-await-in-loop -- one frame after another
      await clock.frame(FRAME);
    }
    const end = host.textContent.trim();
    gone();

    expect(first).toBe(0);
    expect(end).toBe(textOf(WORDS).trim());

    const before = page();
    act(() => {
      before.root.render(message("done"));
    });
    const atOnce = before.host.textContent.trim();
    before.gone();

    expect(atOnce).toBe(textOf(WORDS).trim());
  });

  it("keeps what comes with an awaited answer back until its last word, and shows it at once under one from before", async () => {
    const clock = pageClock();
    const { host, root, gone } = page();
    const card = () => host.querySelector("[data-slot=message-after]") !== null;
    act(() => {
      root.render(awaited());
    });
    act(() => {
      root.render(awaited(textOf(AT_ONCE), true));
    });
    const early: boolean[] = [];
    while (!host.textContent.includes(`word${AT_ONCE}`)) {
      early.push(card());
      // oxlint-disable-next-line no-await-in-loop -- one frame after another
      await clock.frame(FRAME);
    }
    // Its last word drawn, and a moment more.
    for (let frames = 0; frames < 100; frames += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one frame after another
      await clock.frame(FRAME);
    }
    const came = card();
    gone();

    expect({ early: early.includes(true), came }).toStrictEqual({
      early: false,
      came: true,
    });

    const before = page();
    act(() => {
      before.root.render(awaited(textOf(AT_ONCE), true));
    });
    const stood = before.host.textContent;
    before.gone();

    expect(stood).toContain("a card");
  });

  it("lets an awaited answer out from its first word, however long it stood empty", async () => {
    const clock = pageClock();
    const { host, root, gone } = page();
    act(() => {
      root.render(awaited());
    });
    act(() => {
      root.render(awaited(""));
    });
    for (let frames = 0; frames < 100; frames += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one frame after another
      await clock.frame(FRAME);
    }
    act(() => {
      root.render(awaited(textOf(WORDS)));
    });
    const first = host.textContent.match(/word\d+/gu)?.length ?? 0;
    gone();

    expect(first).toBe(0);
  });

  it("lets all words out where the answer was first seen at a step, before it had any, and shows one already under way at once", () => {
    const { host, root, gone } = page();
    pageClock();
    act(() => {
      root.render(underWay("", true));
    });
    act(() => {
      root.render(underWay(textOf(WORDS), false));
    });
    const first = host.textContent.length;
    gone();
    const under = page();
    act(() => {
      under.root.render(underWay(textOf(WORDS), false));
    });
    const whole = under.host.textContent.trim();
    under.gone();

    expect(first).toBeLessThan(textOf(AT_ONCE).length);
    expect(whole).toBe(textOf(WORDS).trim());
  });

  it("asks for no more frames once it is gone while words come", async () => {
    const clock = pageClock();
    const { root, gone } = page();
    act(() => {
      root.render(answer(AT_ONCE));
    });
    // A word is let out, and its drawing is still to come.
    await clock.frame(FRAME);
    gone();

    expect(clock.waiting()).toBe(0);
  });
});
