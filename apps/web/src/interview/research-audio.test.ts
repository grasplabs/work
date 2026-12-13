// @vitest-environment happy-dom
import { WebRTCConnection } from "@elevenlabs/client";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import {
  afterEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vite-plus/test";

import { hangUp, reachMic } from "./mic.ts";
import {
  configureRecording,
  recordVoice,
  useRecordingStatus,
} from "./research-audio.ts";
import { stereoClips } from "./research-wav.ts";

const Indicator = () => useRecordingStatus();

const setup = async () => {
  const microphone = Object.assign(new EventTarget(), {
    active: true,
    getAudioTracks: () => [],
    getTracks: () => [],
  });
  vi.stubGlobal("navigator", {
    mediaDevices: {
      getUserMedia: async () => await Promise.resolve(microphone),
    },
  });
  const inputs = new Map<number, object>();
  const port = Object.assign(new EventTarget(), {
    start: vi.fn<() => void>(),
    close: vi.fn<() => void>(),
    postMessage: vi.fn<() => void>(),
  });
  const connected = Promise.withResolvers<undefined>();
  const Context = function Context() {
    return {
      sampleRate: 48_000,
      audioWorklet: {
        addModule: async () => {
          await Promise.resolve();
        },
      },
      resume: async () => {
        await Promise.resolve();
      },
      close: async () => {
        await Promise.resolve();
      },
      createAnalyser: () => ({}),
      createMediaStreamSource(stream: object) {
        return {
          connect(_node: unknown, _output: number, input: number) {
            if (input !== undefined) {
              inputs.set(input, stream);
            }
          },
          disconnect() {
            inputs.delete(0);
          },
        };
      },
    };
  };
  class Tap extends EventTarget {
    port = port;
    connect = connected.resolve;
    disconnect = vi.fn<() => void>();
  }
  vi.stubGlobal("AudioContext", Context);
  vi.stubGlobal("MediaStream", EventTarget);
  await expect(reachMic()).resolves.toBeTruthy();
  vi.stubGlobal("AudioWorkletNode", Tap);
  const remote = Object.assign(new EventTarget(), { readyState: "live" });
  const agent = {
    identity: "agent",
    audioTrackPublications: new Map([
      ["audio", { track: { mediaStreamTrack: remote } }],
    ]),
  };
  const connection = {
    getRoom: () => ({ remoteParticipants: new Map([["agent", agent]]) }),
  };
  Object.setPrototypeOf(connection, WebRTCConnection.prototype);
  const batch = () => {
    const left = new Float32Array(960).fill(
      inputs.get(0) === microphone ? 1 : 0
    );
    const right = new Float32Array(960).fill(inputs.has(1) ? -1 : 0);
    port.dispatchEvent(new MessageEvent("message", { data: [left, right] }));
  };
  return {
    conversation: { connection },
    batch,
    connected: connected.promise,
  };
};

describe("Research voice recording", () => {
  afterEach(() => {
    configureRecording(null);
    hangUp();
    vi.unstubAllGlobals();
  });

  it.each([44_100, 48_000])(
    "preserves overlap and timing across a ten-second WAV boundary at %i Hz",
    async (rate) => {
      const saved: Blob[] = [];
      const times: number[] = [];
      const clips = stereoClips(rate, 123, (at, wav) => {
        saved.push(wav);
        times.push(at);
      });
      const samples = 10 * rate + rate / 50;
      clips.append(
        new Float32Array(samples).fill(1),
        new Float32Array(samples).fill(-1)
      );
      clips.flush();
      clips.flush();
      expect(times).toStrictEqual([123, 10_123]);
      // A fractional resampling step can leave one source frame for the next batch.
      expect(
        saved.map((blob) => Math.ceil((blob.size - 44) / 64))
      ).toStrictEqual([10_000, 20]);
      await Promise.all(
        saved.map(async (blob) => {
          const view = new DataView(await blob.arrayBuffer());
          expect([
            blob.type,
            view.getUint32(4, true),
            view.getUint16(22, true),
            view.getUint32(24, true),
            view.getUint32(40, true),
            view.getInt16(44, true),
            view.getInt16(blob.size - 2, true),
          ]).toStrictEqual([
            "audio/wav",
            blob.size - 8,
            2,
            16_000,
            blob.size - 44,
            32_767,
            -32_767,
          ]);
        })
      );
    }
  );

  it("disconnects the microphone on mute and flushes once at pause", async () => {
    const { conversation, batch, connected } = await setup();
    expect(recordVoice(conversation, "pass", false)).toBeNull();
    const upload = vi
      .fn<NonNullable<Parameters<typeof configureRecording>[0]>>()
      .mockResolvedValue();
    configureRecording(upload);
    const recording = recordVoice(conversation, "pass", true);
    await connected;
    batch();
    recording?.mute(false);
    batch();
    recording?.mute(true);
    batch();
    recording?.stop();
    batch();
    recording?.stop();
    expect(upload).toHaveBeenCalledOnce();
    const [pass, id, , wav] = upload.mock.calls[0] ?? [];
    if (!wav) {
      throw new Error("Missing clip");
    }
    expect([pass, id?.length, wav.size]).toStrictEqual([
      "pass",
      36,
      44 + 3 * 1280,
    ]);
    const view = new DataView(await wav.arrayBuffer());
    expect(
      [44, 1324, 2604].map((offset) => [
        view.getInt16(offset, true),
        view.getInt16(offset + 2, true),
      ])
    ).toStrictEqual([
      [0, -32_767],
      [32_767, -32_767],
      [0, -32_767],
    ]);
  });

  it("discards unsent audio when consent is revoked before or during capture", async () => {
    const { conversation, batch, connected } = await setup();
    const upload = vi.fn<() => Promise<void>>();
    configureRecording(upload);
    const stale = recordVoice(conversation, "first", false);
    configureRecording(null);
    configureRecording(upload);
    const current = recordVoice(conversation, "second", false);
    await connected;
    batch();
    stale?.stop();
    configureRecording(null);
    batch();
    current?.stop();
    expect(upload).not.toHaveBeenCalled();
  });

  it("reports a rejected save and stops further capture under that consent", async () => {
    const { conversation, batch, connected } = await setup();
    const host = document.createElement("div");
    const root = createRoot(host);
    onTestFinished(() => {
      root.unmount();
    });

    const read = () => {
      flushSync(() => {
        root.render(createElement(Indicator));
      });
      return host.textContent;
    };
    const upload = Promise.withResolvers<undefined>();
    configureRecording(async () => {
      await upload.promise;
    });
    const recording = recordVoice(conversation, "pass", false);
    await connected;
    batch();
    expect(read()).toBe("recording");
    recording?.stop();
    expect(read()).toBe("saving");
    upload.reject(new Error("Upload refused"));
    await Promise.resolve();
    await Promise.resolve();
    expect(read()).toBe("failed");
    expect(recordVoice(conversation, "pass", false)).toBeNull();
  });
});
