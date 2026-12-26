// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { say } from "./voice.ts";

const node = () => ({ connect: (next: unknown) => next });
const gain = () => ({ ...node(), gain: { value: 1 } });
const decode = async () => await Promise.resolve({});

/** A browser that allows sound: how often a line was heard. */
const speaker = () => {
  const heard = { lines: 0 };
  const playing = () =>
    Object.assign(new EventTarget(), node(), {
      start(this: EventTarget) {
        heard.lines += 1;
        this.dispatchEvent(new Event("ended"));
      },
    });
  vi.stubGlobal(
    "AudioContext",
    class {
      readonly state = "running";
      readonly currentTime = 0;
      readonly destination = {};
      readonly createAnalyser = node;
      readonly createGain = gain;
      readonly decodeAudioData = decode;
      readonly createBufferSource = playing;
    }
  );
  return heard;
};

describe(say, () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("reads a line whose sound is late silently, and says it with that sound the next time", async () => {
    vi.useFakeTimers();
    const heard = speaker();
    const asked = vi.fn<() => Promise<Response>>(async () => {
      const { promise, resolve } = Promise.withResolvers<null>();
      setTimeout(resolve, 20_000, null);
      await promise;
      return Response.json({
        audio: btoa("sound"),
        words: [{ text: "Got it.", startMs: 0, endMs: 500 }],
      });
    });
    vi.stubGlobal("fetch", asked);

    const over = { first: false };
    const first = async () => {
      await say("Got it.");
      over.first = true;
    };
    const telling = first();
    await vi.advanceTimersByTimeAsync(15_000);
    const beforeItsSound = { over: over.first, heard: heard.lines };
    // The sound comes, for a line that is over.
    await vi.advanceTimersByTimeAsync(10_000);
    await telling;
    const late = heard.lines;
    await say("Got it.");

    expect({
      beforeItsSound,
      late,
      next: heard.lines,
      asked: asked.mock.calls.length,
    }).toStrictEqual({
      beforeItsSound: { over: true, heard: 0 },
      late: 0,
      next: 1,
      asked: 1,
    });
  });
});
