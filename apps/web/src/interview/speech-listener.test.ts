// @vitest-environment happy-dom
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { hangUp } from "./mic.ts";
import { openEar } from "./speech-listener.ts";
import type { Ear, EarEvent } from "./speech-listener.ts";

// Our own ear beside Stephen's conversation (speech-listener.ts), by the level
// of the microphone alone. The browser's audio is faked: a room as loud as a
// test says. The ways it can fail, tried here:
//
// - Their voice sent anywhere a second time: it goes to the agent alone.
// - A click or a cough taken for someone talking, or, while Stephen
//   speaks, his own voice from the speaker.
// - Someone still talking not told, so he takes a breath for their end.

/** How far each sample is from silence, of 128. */
let loudness = 0;

class FakeAudioContext {
  state = "suspended";

  createAnalyser() {
    return {
      fftSize: 1024,
      context: this,
      getByteTimeDomainData: (samples: Uint8Array) => {
        samples.fill(128 + loudness);
      },
    };
  }

  createMediaStreamSource() {
    return {
      context: this,
      connect: () => {
        // The analyser is read as it is.
      },
    };
  }

  async resume(): Promise<void> {
    this.state = "running";
    await Promise.resolve();
  }

  async close(): Promise<void> {
    this.state = "closed";
    await Promise.resolve();
  }
}

let ear: Ear | null = null;
let heard: EarEvent[] = [];
const sent = vi.fn<() => void>();

/** The ear, open in a quiet room; `wary` as Stephen speaks. */
const listening = async (wary = false): Promise<void> => {
  ear = await openEar({
    wary: () => wary,
    onHeard: (event) => {
      heard.push(event);
    },
  });
  await vi.advanceTimersByTimeAsync(400);
};

/** Someone talks for `ms`, then is quiet for a second and a half. */
const talked = async (ms: number): Promise<void> => {
  loudness = 60;
  await vi.advanceTimersByTimeAsync(ms);
  loudness = 0;
  await vi.advanceTimersByTimeAsync(1500);
};

describe(openEar, () => {
  beforeEach(() => {
    vi.useFakeTimers();
    loudness = 0;
    heard = [];
    sent.mockClear();
    vi.stubGlobal("AudioContext", FakeAudioContext);
    vi.stubGlobal("WebSocket", sent);
    vi.stubGlobal("MediaRecorder", sent);
    vi.stubGlobal("fetch", sent);
    const track = { enabled: true, stop: vi.fn<() => void>() };
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: async () =>
          await Promise.resolve({
            getTracks: () => [track],
            getAudioTracks: () => [track],
          }),
      },
    });
  });

  afterEach(() => {
    ear?.close();
    hangUp();
    Reflect.deleteProperty(navigator, "mediaDevices");
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("tells that they talk, that they still do, and that they fell quiet, and records and sends nothing", async () => {
    await listening();
    await talked(2000);

    expect({
      first: heard[0],
      between: [...new Set(heard.slice(1, -1))],
      last: heard.at(-1),
      sent: sent.mock.calls.length,
    }).toStrictEqual({
      first: "stretch-start",
      between: ["speaking"],
      last: "stretch-end",
      sent: 0,
    });
  });

  it("takes a click for nothing, nor a short voice while Stephen speaks", async () => {
    await listening();
    await talked(100);
    ear?.close();
    await listening(true);
    await talked(350);

    expect(heard).toStrictEqual([]);
  });

  it("hears nothing more once closed", async () => {
    await listening();
    ear?.close();
    await talked(2000);

    expect(heard).toStrictEqual([]);
  });
});
