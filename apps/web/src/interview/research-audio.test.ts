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
  primeRecording,
  readyToRecord,
  recordable,
  recordingRequired,
  recordingSaved,
  recordVoice,
  retryRecording,
  useRecordingStatus,
} from "./research-audio.ts";
import { ClipRefusedError } from "./research-clip.ts";
import { stereoClips } from "./research-wav.ts";

const Indicator = () => useRecordingStatus();

/** The recorder's status as a page shows it now. */
const statusShown = () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  onTestFinished(() => {
    root.unmount();
  });
  return () => {
    flushSync(() => {
      root.render(createElement(Indicator));
    });
    return host.textContent;
  };
};

/** Each clip sent, by its conversation's pass, answered when the test says. */
const heldUploads = () => {
  const sent: { pass: string; saved: PromiseWithResolvers<null> }[] = [];
  const upload = async (pass: string) => {
    const saved = Promise.withResolvers<null>();
    sent.push({ pass, saved });
    await saved.promise;
  };
  /** Answers the clips of `pass`: saved, or refused. */
  const answer = (pass: string, saved: boolean) => {
    for (const clip of sent.filter((each) => each.pass === pass)) {
      if (saved) {
        clip.saved.resolve(null);
      } else {
        clip.saved.reject(new ClipRefusedError(403));
      }
    }
  };
  return { sent, upload, answer };
};

/** Whether `promise` settled within a turn of the event loop, and with what. */
const settledYet = async <T>(promise: Promise<T>) => {
  const pending = Symbol("pending");
  const turn = Promise.withResolvers<typeof pending>();
  window.setTimeout(() => {
    turn.resolve(pending);
  }, 0);
  const result = await Promise.race([promise, turn.promise]);
  return result === pending ? "pending" : result;
};

/**
 * The browser's audio. Like iOS Safari's when `pressOnly`: a context runs only
 * if asked to in a press, and one asked later waits for ever.
 */
const setup = async ({ pressOnly = false } = {}) => {
  const microphoneTrack = new EventTarget();
  const microphone = Object.assign(new EventTarget(), {
    active: true,
    getAudioTracks: () => [microphoneTrack],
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
  const connected = Promise.withResolvers<boolean>();
  const taps = { connected: 0 };
  const tapConnected = () => {
    taps.connected += 1;
    connected.resolve(true);
  };
  const contexts: { state: string }[] = [];
  const pressing = { now: false };
  const Context = function Context() {
    const context = {
      state: "suspended",
      sampleRate: 48_000,
      audioWorklet: {
        addModule: async () => {
          await Promise.resolve();
        },
      },
      resume: async () => {
        if (pressOnly && !pressing.now && context.state !== "running") {
          // Held back: never runs.
          await Promise.withResolvers<never>().promise;
        }
        context.state = "running";
        await Promise.resolve();
      },
      close: async () => {
        context.state = "closed";
        await Promise.resolve();
      },
      createAnalyser: () => ({}),
      createMediaStreamSource(stream: object) {
        let into: number | undefined;
        return {
          connect(_node: unknown, _output: number, input: number) {
            if (input !== undefined) {
              into = input;
              inputs.set(input, stream);
            }
          },
          disconnect() {
            if (into !== undefined) {
              inputs.delete(into);
            }
          },
        };
      },
    };
    contexts.push(context);
    return context;
  };
  class Tap extends EventTarget {
    port = port;
    connect = tapConnected;
    disconnect = vi.fn<() => void>();
  }
  vi.stubGlobal("AudioContext", Context);
  vi.stubGlobal("MediaStream", EventTarget);
  // The microphone's own level meter is not what is tried here: it runs.
  pressing.now = true;
  await expect(reachMic()).resolves.toBeTruthy();
  pressing.now = false;
  contexts.length = 0;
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
  /** `act` done inside a press, as the browser counts one. */
  const press = (act: () => void) => {
    pressing.now = true;
    act();
    pressing.now = false;
  };
  return {
    conversation: { connection },
    microphoneTrack,
    remote,
    batch,
    connected: connected.promise,
    taps,
    contexts,
    inputs,
    press,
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
      clips.append(new Float32Array(rate / 2), new Float32Array(rate / 2));
      clips.flush();
      // Each clip starts where the one before ended, however short that was.
      expect(times).toStrictEqual([123, 10_123, 10_143]);
      // A fractional resampling step can leave one source frame for the next batch.
      expect(
        saved.slice(0, 2).map((blob) => Math.ceil((blob.size - 44) / 64))
      ).toStrictEqual([10_000, 20]);
      await Promise.all(
        saved.slice(0, 2).map(async (blob) => {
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

  it("records in the audio the press started, again after a retry, and lets it go with the consent", async () => {
    const { conversation, batch, taps, contexts, inputs, press } = await setup({
      pressOnly: true,
    });
    // No yes to recording: a press readies nothing.
    press(primeRecording);
    expect(contexts).toHaveLength(0);
    const upload = vi
      .fn<NonNullable<Parameters<typeof configureRecording>[0]>>()
      .mockResolvedValue();
    configureRecording(upload);
    press(primeRecording);
    // Readied on the press, with nothing in it: no capture before the conversation.
    expect({
      states: contexts.map(({ state }) => state),
      inputs: inputs.size,
    }).toStrictEqual({ states: ["running"], inputs: 0 });
    // The conversation opens later, after the voice connection: no press then.
    const first = recordVoice(conversation, "first", false);
    await vi.waitFor(() => {
      expect(taps.connected).toBe(1);
    });
    batch();
    first?.stop();
    // A retry records in the same audio, as no press comes with it either.
    const retry = recordVoice(conversation, "second", true);
    await vi.waitFor(() => {
      expect(taps.connected).toBe(2);
    });
    retry?.mute(false);
    batch();
    retry?.stop();
    const during = contexts.map(({ state }) => state);
    configureRecording(null);
    expect({
      uploaded: upload.mock.calls.map(([pass]) => pass),
      during,
      after: contexts.map(({ state }) => state),
    }).toStrictEqual({
      uploaded: ["first", "second"],
      during: ["running"],
      after: ["closed"],
    });
  });

  it.each(["discard", "stop"] as const)(
    "handles an in-flight save rejection after %s",
    async (end) => {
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
      if (end === "discard") {
        // Ten seconds of 20 ms frames gives an outstanding clip before discard.
        for (let frame = 0; frame < 500; frame += 1) {
          batch();
        }
      }
      recording?.[end]();
      expect(read()).toBe(end === "discard" ? "ready" : "saving");
      upload.reject(new ClipRefusedError(403));
      await vi.waitFor(() => {
        expect(read()).toBe(end === "discard" ? "ready" : "failed");
      });
      const next = recordVoice(conversation, "next", false);
      expect(next === null).toBe(end === "stop");
      next?.stop();
    }
  );

  it("retries a clip that fails for a moment under the same id, one clip at a time, and fails only once its retries run out", async () => {
    const { conversation, batch, connected, taps } = await setup();
    const read = statusShown();
    const attempts: string[] = [];
    let failing = 2;
    const upload = async (_pass: string, id: string) => {
      attempts.push(id);
      await Promise.resolve();
      if (failing > 0) {
        failing -= 1;
        throw new TypeError("offline");
      }
    };
    configureRecording(upload, true);
    const first = recordVoice(conversation, "first", false);
    await connected;
    batch();
    await first?.started;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    first?.stop();
    let answered = false;
    const saved = recordingSaved().finally(() => {
      answered = true;
    });
    // Waits a second, then two, before the third try lands.
    await vi.advanceTimersByTimeAsync(2999);
    const before = answered ? "answered" : "pending";
    await vi.advanceTimersByTimeAsync(1);
    const kept = { before, saved: await saved, attempts: [...attempts] };
    attempts.length = 0;
    failing = Number.POSITIVE_INFINITY;
    const second = recordVoice(conversation, "second", false);
    await vi.waitFor(() => {
      expect(taps.connected).toBe(2);
    });
    batch();
    second?.stop();
    await vi.advanceTimersByTimeAsync(6999);
    const retrying = read();
    await vi.advanceTimersByTimeAsync(1);
    expect({
      kept: {
        ...kept,
        attempts: kept.attempts.map((id) => id === kept.attempts[0]),
      },
      retrying,
      failed: read(),
      attempts: attempts.length,
      sameId: new Set(attempts).size,
    }).toStrictEqual({
      kept: { before: "pending", saved: true, attempts: [true, true, true] },
      retrying: "saving",
      failed: "failed",
      attempts: 4,
      sameId: 1,
    });
  });

  it("blocks the next call when the final clip reaches the recording limit", async () => {
    const { conversation, batch, connected } = await setup();
    const read = statusShown();
    configureRecording(async () => {
      await Promise.reject(new ClipRefusedError(429));
    }, true);
    const recording = recordVoice(conversation, "pass", false);
    await connected;
    batch();
    await recording?.started;
    recording?.stop();
    await vi.waitFor(() => {
      expect(read()).toBe("full");
    });
    expect({
      required: recordingRequired(),
      ready: readyToRecord(),
      next: recordVoice(conversation, "next", false),
      saved: await recordingSaved(),
    }).toStrictEqual({
      required: true,
      ready: false,
      next: null,
      saved: false,
    });
  });

  it("sends what is buffered as the page goes to the background, timed from where it starts", async () => {
    const { conversation, batch, connected } = await setup();
    const upload = vi
      .fn<NonNullable<Parameters<typeof configureRecording>[0]>>()
      .mockResolvedValue();
    configureRecording(upload, true);
    const recording = recordVoice(conversation, "pass", false);
    await connected;
    batch();
    const visibility = vi
      .spyOn(document, "visibilityState", "get")
      .mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    visibility.mockRestore();
    batch();
    recording?.stop();
    // Sent in turn: the second once the first is saved.
    await vi.waitFor(() => {
      expect(upload).toHaveBeenCalledTimes(2);
    });
    const [first, second] = upload.mock.calls.map((call) => call[2]);
    expect([
      upload.mock.calls.length,
      (second ?? 0) - (first ?? 0),
    ]).toStrictEqual([2, 20]);
  });

  it("fails a required recording whose microphone track ends, as Firefox tells it", async () => {
    const { conversation, batch, connected, microphoneTrack } = await setup();
    const read = statusShown();
    const { upload } = heldUploads();
    configureRecording(upload, true);
    const failures: string[] = [];
    const recording = recordVoice(conversation, "pass", false, () => {
      failures.push("pass");
    });
    await connected;
    batch();
    await recording?.started;
    microphoneTrack.dispatchEvent(new Event("ended"));
    expect({ status: read(), failures }).toStrictEqual({
      status: "failed",
      failures: ["pass"],
    });
  });

  it("says a required recording runs only once audio comes through, and holds completion until its clips are saved", async () => {
    const { conversation, batch, connected } = await setup();
    const read = statusShown();
    const { upload, answer } = heldUploads();
    configureRecording(upload, true);
    const recording = recordVoice(conversation, "pass", false);
    await connected;
    // Set up, but nothing came through yet: no claim of a recording.
    const before = read();
    batch();
    const started = await recording?.started;
    const during = read();
    recording?.stop();
    const saved = recordingSaved();
    const unanswered = await settledYet(saved);
    answer("pass", true);
    expect({
      before,
      started,
      during,
      unanswered,
      saved: await saved,
      after: read(),
    }).toStrictEqual({
      before: "ready",
      started: true,
      during: "recording",
      unanswered: "pending",
      saved: true,
      after: "ready",
    });
  });

  it("stops a running required capture to save its last clip when asked whether all was saved", async () => {
    const { conversation, batch, connected } = await setup();
    const { sent, upload, answer } = heldUploads();
    configureRecording(upload, true);
    const recording = recordVoice(conversation, "pass", false);
    await connected;
    batch();
    await recording?.started;
    const saved = recordingSaved();
    const asked = sent.map(({ pass }) => pass);
    answer("pass", false);
    expect({ asked, saved: await saved }).toStrictEqual({
      asked: ["pass"],
      saved: false,
    });
  });

  it("fails a required recording whose agent voice ends, tells its conversation, and starts clean on a retry", async () => {
    const { conversation, remote, batch, taps } = await setup();
    const read = statusShown();
    const { sent, upload, answer } = heldUploads();
    configureRecording(upload, true);
    const failures: string[] = [];
    const first = recordVoice(conversation, "first", false, () => {
      failures.push("first");
    });
    await vi.waitFor(() => {
      expect(taps.connected).toBe(1);
    });
    // Ten seconds of 20 ms frames starts an upload before the track ends.
    for (let frame = 0; frame < 500; frame += 1) {
      batch();
    }
    await first?.started;
    remote.dispatchEvent(new Event("ended"));
    const failed = { status: read(), failures: [...failures] };
    const savedThen = await recordingSaved();
    // Nothing records on until they press to try again.
    const unasked = recordVoice(conversation, "again", false);
    retryRecording();
    primeRecording();
    const retried = read();
    const second = recordVoice(conversation, "second", false, () => {
      failures.push("second");
    });
    await vi.waitFor(() => {
      expect(taps.connected).toBe(2);
    });
    batch();
    const started = await second?.started;
    // The failed capture's in-flight clip was aborted and can no longer fail the retry.
    const inFlight = sent.map(({ pass }) => pass);
    answer("first", false);
    await settledYet(Promise.resolve());
    const during = { status: read(), failures: [...failures] };
    second?.stop();
    const saved = recordingSaved();
    answer("second", true);
    expect({
      failed,
      savedThen,
      unasked,
      retried,
      started,
      inFlight,
      during,
      saved: await saved,
    }).toStrictEqual({
      failed: { status: "failed", failures: ["first"] },
      savedThen: false,
      unasked: null,
      retried: "ready",
      started: true,
      inFlight: ["first"],
      during: { status: "recording", failures: ["first"] },
      saved: true,
    });
  });

  it("fails a required capture that never gets the agent's voice, so no conversation goes on unrecorded", async () => {
    await setup();
    const read = statusShown();
    const { upload } = heldUploads();
    configureRecording(upload, true);
    const failures: string[] = [];
    const recording = recordVoice({}, "pass", false, () => {
      failures.push("pass");
    });
    expect({
      started: await recording?.started,
      status: read(),
      failures,
    }).toStrictEqual({ started: false, status: "failed", failures: ["pass"] });
  });

  it("never completes a required recording of which no clip was ever kept, before or after a retry, and pauses on it", async () => {
    const { conversation, batch, connected } = await setup();
    const read = statusShown();
    const { upload, answer } = heldUploads();
    configureRecording(upload, true);
    const recording = recordVoice(conversation, "pass", false);
    await connected;
    batch();
    await recording?.started;
    recording?.stop();
    answer("pass", false);
    const uploadFailed = await recordingSaved();
    retryRecording();
    const afterRetry = await recordingSaved();
    const status = read();
    configureRecording(null);
    // Another visit kept audio of it already.
    configureRecording(upload, true, true);
    expect({
      uploadFailed,
      afterRetry,
      status,
      keptBefore: await recordingSaved(),
    }).toStrictEqual({
      uploadFailed: false,
      afterRetry: false,
      status: "failed",
      keptBefore: true,
    });
  });

  it("fails a required recording before a conversation opens where it can't start, and never one that isn't needed", async () => {
    await setup();
    const read = statusShown();
    const { upload } = heldUploads();
    configureRecording(upload);
    // A browser without the processor a capture runs in.
    vi.stubGlobal("AudioWorkletNode", null);
    const optional = {
      ready: readyToRecord(),
      askedAhead: recordable(),
      status: read(),
    };
    configureRecording(upload, true);
    const noProcessor = { askedAhead: recordable(), ready: readyToRecord() };
    expect({ optional, noProcessor, status: read() }).toStrictEqual({
      optional: { ready: true, askedAhead: true, status: "ready" },
      noProcessor: { askedAhead: false, ready: false },
      status: "failed",
    });
  });

  it("starts a required recording only with the microphone held", async () => {
    await setup();
    const { upload } = heldUploads();
    configureRecording(upload, true);
    const held = readyToRecord();
    hangUp();
    expect({ held, released: readyToRecord() }).toStrictEqual({
      held: true,
      released: false,
    });
  });

  it("never holds completion for an optional recording, failed or not", async () => {
    await setup();
    const { upload } = heldUploads();
    configureRecording(upload);
    const recording = recordVoice({}, "pass", false);
    expect({
      started: await recording?.started,
      saved: await recordingSaved(),
    }).toStrictEqual({ started: false, saved: true });
  });

  it("stops the call and drops queued clips when there is no more recording space", async () => {
    const { conversation, batch, connected } = await setup();
    const read = statusShown();
    const sent: string[] = [];
    const signals: AbortSignal[] = [];
    const upload = async (
      _pass: string,
      id: string,
      _at: number,
      _wav: Blob,
      signal: AbortSignal
    ) => {
      sent.push(id);
      signals.push(signal);
      await Promise.resolve();
      throw new ClipRefusedError(429);
    };
    configureRecording(upload, true);
    const failures: string[] = [];
    const recording = recordVoice(conversation, "pass", false, () => {
      failures.push("failed");
    });
    await connected;
    // Two full ten-second clips queue behind the first upload.
    for (let frame = 0; frame < 1000; frame += 1) {
      batch();
    }
    await recording?.started;
    await vi.waitFor(() => {
      expect(read()).toBe("full");
    });
    expect({
      sentCount: sent.length,
      failures,
      required: recordingRequired(),
      saved: await recordingSaved(),
      status: read(),
    }).toStrictEqual({
      sentCount: 1,
      failures: ["failed"],
      required: true,
      saved: false,
      status: "full",
    });
  });

  it("aborts in-flight uploads and drops queued clips when consent is revoked", async () => {
    const { conversation, batch, connected } = await setup();
    const signals: AbortSignal[] = [];
    const started: string[] = [];
    const upload = async (
      _pass: string,
      id: string,
      _at: number,
      _wav: Blob,
      signal: AbortSignal
    ) => {
      started.push(id);
      signals.push(signal);
      const pending = Promise.withResolvers<undefined>();
      signal.addEventListener("abort", () => {
        pending.reject(new Error("aborted"));
      });
      await pending.promise;
    };
    configureRecording(upload, true);
    const recording = recordVoice(conversation, "pass", false);
    await connected;
    for (let frame = 0; frame < 1000; frame += 1) {
      batch();
    }
    await recording?.started;
    expect(started).toHaveLength(1);
    configureRecording(null);
    await settledYet(Promise.resolve());
    expect({
      aborted: signals[0]?.aborted,
      startedCount: started.length,
    }).toStrictEqual({ aborted: true, startedCount: 1 });
  });

  it("detaches microphone track ended listeners while muted", async () => {
    const { conversation, microphoneTrack, batch, connected } = await setup();
    const read = statusShown();
    configureRecording(async () => {
      await Promise.resolve();
    }, true);
    const recording = recordVoice(conversation, "pass", false);
    await connected;
    batch();
    await recording?.started;
    recording?.mute(true);
    microphoneTrack.dispatchEvent(new Event("ended"));
    expect(read()).toBe("recording");
    recording?.stop();
  });

  it("keeps full worklet batch length after transferring buffers to the main thread", async () => {
    const channel = new MessageChannel();
    onTestFinished(() => {
      channel.port1.close();
      channel.port2.close();
    });
    const received: number[] = [];
    channel.port2.addEventListener(
      "message",
      (event: MessageEvent<[Float32Array, Float32Array]>) => {
        received.push(event.data[0].length);
        channel.port2.postMessage(null);
      }
    );
    channel.port2.start();
    type ProcessorCtor = new () => {
      process: (inputs: Float32Array[][], outputs: Float32Array[][]) => boolean;
    };
    const registered: ProcessorCtor[] = [];
    const BaseProcessor = function BaseProcessor(this: { port: MessagePort }) {
      this.port = channel.port1;
    };
    vi.stubGlobal("AudioWorkletProcessor", BaseProcessor);
    vi.stubGlobal("sampleRate", 16_000);
    vi.stubGlobal(
      "registerProcessor",
      (_name: string, processor: ProcessorCtor) => {
        registered.push(processor);
      }
    );
    vi.resetModules();
    await import("./research-audio.worklet.ts");
    const [Registered] = registered;
    if (!Registered) {
      throw new Error("Expected worklet processor to register");
    }
    const instance = new Registered();
    const block = new Float32Array(128).fill(0.25);
    const out = [[new Float32Array(128)]];
    // 16 kHz / 50 = 320 samples per batch; 6 blocks = 768 samples -> two full batches.
    for (let i = 0; i < 6; i += 1) {
      instance.process([[block], [block]], out);
    }
    await vi.waitFor(() => {
      expect(received).toStrictEqual([320, 320]);
    });
  });
});
