import { WebRTCConnection } from "@elevenlabs/client";
import type { InterviewApi } from "@grasp-os/shared/interview-links";
import { leaveInterview, reachLab } from "@grasp-os/web/interview/api";
import {
  joinAgent,
  joinLive,
  voiceConnecting,
} from "@grasp-os/web/interview/live";
import type { StartAgent } from "@grasp-os/web/interview/live";
import { hangUp, muteMic, reachMic } from "@grasp-os/web/interview/mic";
import { agentSdkLoaded } from "@grasp-os/web/interview/test-agent-sdk";
import { fakeInterview } from "@grasp-os/web/interview/test-interview";
import { faked, handlers, lineOf } from "@grasp-os/web/interview/test-live";
import type { Options } from "@grasp-os/web/interview/test-live";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vite-plus/test";

import { ClipRefusedError } from "./clip-refused.ts";
import { metrics } from "./metrics.ts";
import { configureRecording, recorder, stopCapture } from "./recorder.ts";

// A live conversation that has to be recorded (the web app's live.ts with
// this site's recorder.ts): joined, heard and told of only while its
// recording runs.

// ElevenLabs's SDK and its audio worklets: fetched while this file loads,
// outside any test's or hook's time (test-agent-sdk.ts).
await agentSdkLoaded();

/** The browser's audio, running from the start. */
const AudioRunning = function AudioRunning() {
  return {
    state: "running",
    get currentTime() {
      return performance.now() / 1000;
    },
    sampleRate: 48_000,
    destination: {},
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
    createMediaStreamSource: () => ({
      connect: vi.fn<() => void>(),
      disconnect: vi.fn<() => void>(),
    }),
  };
};

/**
 * A browser a recording runs in (recorder.ts): the microphone
 * reached, and a conversation whose connection holds the agent's voice.
 * `batch` is the recorder's next 20 ms of audio; `voice` the agent's track.
 */
const recordable = async (openVoice?: InterviewApi["openVoice"]) => {
  const microphone = Object.assign(new EventTarget(), {
    active: true,
    getAudioTracks: () => [],
    getTracks: () => [],
  });
  vi.stubGlobal("navigator", {
    onLine: true,
    mediaDevices: {
      getUserMedia: async () => await Promise.resolve(microphone),
    },
  });
  const port = Object.assign(new EventTarget(), {
    start: vi.fn<() => void>(),
    close: vi.fn<() => void>(),
    postMessage: vi.fn<() => void>(),
  });
  class Node extends EventTarget {
    port = port;
    connect = vi.fn<() => void>();
    disconnect = vi.fn<() => void>();
  }
  reachLab({
    lab: fakeInterview(openVoice ? { openVoice } : {}).api,
    inviteId: "92bd154f-635d-49b0-845f-9543f09d3496",
    notice: 1,
    recorder,
    metrics,
  });
  vi.stubGlobal("AudioContext", AudioRunning);
  vi.stubGlobal("AudioWorkletNode", Node);
  vi.stubGlobal("MediaStream", EventTarget);
  onTestFinished(() => {
    configureRecording(null);
    hangUp();
  });
  await expect(reachMic()).resolves.toBeTruthy();
  const voice = Object.assign(new EventTarget(), { readyState: "live" });
  const connection = {
    getRoom: () => ({
      remoteParticipants: new Map([
        [
          "agent",
          {
            identity: "agent",
            audioTrackPublications: new Map([
              ["audio", { track: { mediaStreamTrack: voice } }],
            ]),
          },
        ],
      ]),
    }),
  };
  Object.setPrototypeOf(connection, WebRTCConnection.prototype);
  const batch = (agent: number | Float32Array = 0, person = 0) => {
    port.dispatchEvent(
      new MessageEvent("message", {
        data: [
          new Float32Array(960).fill(person),
          typeof agent === "number" ? new Float32Array(960).fill(agent) : agent,
        ],
      })
    );
  };
  return { connection, voice, batch };
};

/**
 * Starts a spoken conversation with `connection` in it, and counts its hang-ups. `starting` runs
 * as the SDK connects, before it hands the conversation over.
 */
const spokenWith = (
  connection: object,
  starting?: (options: Options) => void
) => {
  const { start, started } = faked();
  const hungUp = { times: 0 };
  const withConnection: StartAgent = async (options) => {
    starting?.(options);
    return Object.assign(await start(options), {
      connection,
      endSession: async () => {
        hungUp.times += 1;
        await Promise.resolve();
      },
    });
  };
  const { on, ends, segments, poses } = handlers();
  const joining = joinAgent(
    {
      conversationToken: "token",
      location: "eu-residency",
      context: "",
      pass: "pass",
    },
    on,
    false,
    withConnection
  );
  return { joining, hungUp, ends, started, segments, poses };
};

describe("a conversation that has to be recorded", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    leaveInterview();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("joins a conversation whose recording is required only once it records, and ends it quietly the moment the recording fails", async () => {
    const { connection, voice, batch } = await recordable();
    configureRecording(async () => {
      await Promise.resolve();
    }, true);
    const { joining, hungUp, ends } = spokenWith(connection);
    let live: Awaited<typeof joining> | undefined;
    void (async () => {
      live = await joining;
    })();
    await vi.advanceTimersByTimeAsync(200);
    // The agent's voice is in the recorder, but no audio came through yet.
    expect(live).toBeUndefined();
    batch();
    await vi.advanceTimersByTimeAsync(0);
    expect(live?.pass).toBe("pass");
    voice.dispatchEvent(new Event("ended"));
    await vi.advanceTimersByTimeAsync(0);
    // The page pauses on the recorder's own failure: the conversation tells it nothing.
    expect({ hungUp: hungUp.times, ends }).toStrictEqual({
      hungUp: 1,
      ends: [],
    });
  });

  it("shows a cancelled voice connection as pending until the SDK has released it", async () => {
    await recordable();
    configureRecording(async () => {
      await Promise.resolve();
    }, true);
    const { start, started } = faked();
    const { on, segments } = handlers();
    const release = Promise.withResolvers<null>();
    const opened = Promise.withResolvers<null>();
    const close = vi.fn<() => Promise<void>>(async () => {
      await release.promise;
    });
    let current = true;
    const joining = joinAgent(
      {
        conversationToken: "token",
        location: "eu-residency",
        context: "",
        pass: "pass",
      },
      on,
      false,
      async (options) => {
        await opened.promise;
        return { ...(await start(options)), endSession: close };
      },
      { line: null, note: null, stillCurrent: () => current }
    );
    expect(voiceConnecting()).toBeTruthy();
    current = false;
    opened.resolve(null);
    await vi.advanceTimersByTimeAsync(0);
    expect(close).toHaveBeenCalledOnce();
    expect(voiceConnecting()).toBeTruthy();
    release.resolve(null);
    await expect(joining).resolves.toBeNull();
    expect({
      pending: voiceConnecting(),
      sound: started.sound,
      segments,
    }).toStrictEqual({ pending: false, sound: [], segments: [] });
  });

  it("pauses before the first captured frame and resumes on a fresh connection", async () => {
    const { connection, batch } = await recordable();
    const upload = vi.fn<() => Promise<void>>(async () => {
      await Promise.resolve();
    });
    configureRecording(upload, true);
    const first = spokenWith(connection);
    await vi.advanceTimersByTimeAsync(200);
    stopCapture();
    await expect(first.joining).resolves.toBeNull();
    expect(first.hungUp.times).toBe(1);
    expect(upload).not.toHaveBeenCalled();
    const next = spokenWith(connection);
    await vi.advanceTimersByTimeAsync(200);
    batch();
    const live = await next.joining;
    expect(live).not.toBeNull();
    await live?.close();
  });

  it("plays, hears and tells nothing of a conversation until its required recording runs, then tells what it held", async () => {
    const { connection, batch } = await recordable();
    configureRecording(async () => {
      await Promise.resolve();
    }, true);
    const { joining, started, segments, poses } = spokenWith(connection);
    await vi.advanceTimersByTimeAsync(200);
    started.options?.onModeChange?.({ mode: "speaking" });
    started.options?.onMessage?.(lineOf("agent", "Hi Tim, how is your week?"));
    const held = {
      sound: [...started.sound],
      segments: segments.length,
      poses: [...poses],
    };
    batch();
    await expect(joining).resolves.not.toBeNull();
    expect({
      held,
      sound: started.sound,
      told: segments.map(({ text }) => text),
      poses,
    }).toStrictEqual({
      held: { sound: ["muted", "volume 0"], segments: 0, poses: [] },
      sound: ["muted", "volume 0", "unmuted", "volume 1"],
      told: ["Hi Tim, how is your week?"],
      poses: ["speaking"],
    });
  });

  it("does not accept a transcript when recording consent is withdrawn", async () => {
    const { connection, batch } = await recordable();
    configureRecording(async () => {
      await Promise.resolve();
    }, true);
    const { joining, started, ends, hungUp } = spokenWith(connection);
    await vi.advanceTimersByTimeAsync(200);
    batch();
    const live = await joining;
    started.options?.onMessage?.(lineOf("agent", "Hallo?"));
    configureRecording(null);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(ends).toStrictEqual(["failed"]);
    expect(hungUp.times).toBe(1);
    await live?.close();
  });

  it("keeps playback muted if consent changes before the first batch", async () => {
    const { connection } = await recordable();
    configureRecording(async () => {
      await Promise.resolve();
    }, true);
    const { joining, started, hungUp } = spokenWith(connection);
    await vi.advanceTimersByTimeAsync(200);
    started.options?.onMessage?.(lineOf("agent", "Hallo."));
    configureRecording(null);
    await expect(joining).resolves.toBeNull();
    expect(started.sound).toStrictEqual(["muted", "volume 0"]);
    expect(hungUp.times).toBe(1);
  });

  it("keeps a resumed call muted when the previous clip fills the recording before the first batch", async () => {
    const { connection, batch } = await recordable();
    const previous = Promise.withResolvers<never>();
    configureRecording(async () => {
      await previous.promise;
    }, true);
    const first = spokenWith(connection);
    await vi.advanceTimersByTimeAsync(200);
    batch();
    const initial = await first.joining;
    await initial?.close();

    const { joining, started, ends, hungUp } = spokenWith(connection);
    await vi.advanceTimersByTimeAsync(200);
    started.options?.onMessage?.(lineOf("agent", "Welkom terug."));
    previous.reject(new ClipRefusedError(422));
    await vi.advanceTimersByTimeAsync(0);
    await expect(joining).resolves.toBeNull();
    expect(started.sound).toStrictEqual(["muted", "volume 0"]);
    expect(ends).toStrictEqual([]);
    expect(hungUp.times).toBe(1);
  });

  it.each(["before", "after"])(
    "closes a call that reaches the recording limit with the first line %s the upload",
    async (timing) => {
      const { connection, batch } = await recordable();
      configureRecording(async () => {
        await Promise.reject(new ClipRefusedError(429));
      }, true);
      const { joining, started, hungUp } = spokenWith(connection);
      await vi.advanceTimersByTimeAsync(200);
      if (timing === "before") {
        started.options?.onMessage?.(lineOf("agent", "Goedemorgen."));
      }
      batch();
      const live = await joining;
      expect(live).not.toBeNull();
      const visibility = vi
        .spyOn(document, "visibilityState", "get")
        .mockReturnValue("hidden");
      document.dispatchEvent(new Event("visibilitychange"));
      visibility.mockRestore();
      await vi.advanceTimersByTimeAsync(0);
      if (timing === "after") {
        started.options?.onMessage?.(lineOf("agent", "Hallo?"));
      }
      expect(hungUp.times).toBe(1);
      await live?.close();
    }
  );

  it.each(["speech", "silence", "click"])(
    "requires agent audio after unmute even when the opening arrived during setup (audio afterwards: %s)",
    async (signal) => {
      const { connection, batch } = await recordable();
      configureRecording(async () => {
        await Promise.resolve();
      }, true);
      const { joining, started, ends, hungUp } = spokenWith(connection);
      await vi.advanceTimersByTimeAsync(200);
      started.options?.onMessage?.(lineOf("agent", "Goedemorgen."));
      started.options?.onModeChange?.({ mode: "speaking" });
      batch(0.2);
      const live = await joining;
      expect(live).not.toBeNull();
      // The remaining nine batches from the first 200 ms arrive after unmute.
      for (let queued = 0; queued < 9; queued += 1) {
        batch(0.2);
      }
      started.options?.onMessage?.(lineOf("agent", "Hallo?"));
      const speaks = signal === "speech";
      const samples = new Float32Array(960).fill(speaks ? -0.1 : 0);
      if (signal === "click") {
        samples[480] = 1;
      }
      batch(samples, 0.3);
      await vi.advanceTimersByTimeAsync(5000);
      // Keep the recorder running even when the agent track is silent.
      batch();
      expect(ends).toStrictEqual([]);
      await vi.advanceTimersByTimeAsync(5000);
      expect(ends).toStrictEqual(speaks ? [] : ["failed"]);
      expect(hungUp.times).toBe(speaks ? 0 : 1);
      await live?.close();
      expect(hungUp.times).toBe(1);
    }
  );

  it("keeps their microphone muted once the recording runs when they joined muted", async () => {
    const { connection, batch } = await recordable();
    configureRecording(async () => {
      await Promise.resolve();
    }, true);
    muteMic(true);
    onTestFinished(() => {
      muteMic(false);
    });
    const { joining, started } = spokenWith(connection);
    await vi.advanceTimersByTimeAsync(200);
    batch();
    await expect(joining).resolves.not.toBeNull();
    expect(started.sound).toStrictEqual([
      "muted",
      "volume 0",
      "muted",
      "volume 1",
    ]);
  });

  it("tells nothing of a conversation whose required recording fails as it starts", async () => {
    const { connection, voice } = await recordable();
    configureRecording(async () => {
      await Promise.resolve();
    }, true);
    const { joining, hungUp, ends, started, segments, poses } =
      spokenWith(connection);
    await vi.advanceTimersByTimeAsync(200);
    started.options?.onModeChange?.({ mode: "speaking" });
    started.options?.onMessage?.(lineOf("agent", "Hi Tim, how is your week?"));
    voice.dispatchEvent(new Event("ended"));
    await expect(joining).resolves.toBeNull();
    await vi.advanceTimersByTimeAsync(1000);
    expect({
      hungUp: hungUp.times,
      ends,
      segments,
      poses,
    }).toStrictEqual({ hungUp: 1, ends: [], segments: [], poses: [] });
  });

  it("records nothing of a conversation that dropped as it started", async () => {
    const { connection } = await recordable();
    configureRecording(async () => {
      await Promise.resolve();
    }, true);
    const { joining, ends } = spokenWith(connection, (options) => {
      options.onDisconnect?.({ reason: "agent" });
    });
    await vi.advanceTimersByTimeAsync(0);
    await expect(joining).resolves.toBeNull();
    expect(ends).toStrictEqual([]);
  });

  it("opens no conversation for a required recording that can't start here", async () => {
    const openVoice = vi.fn<InterviewApi["openVoice"]>();
    await recordable(openVoice);
    configureRecording(async () => {
      await Promise.resolve();
    }, true);
    vi.stubGlobal("RTCPeerConnection", vi.fn<() => void>());
    // A browser without the processor a capture runs in.
    vi.stubGlobal("AudioWorkletNode", null);
    const live = await joinLive(
      {
        event: "start",
        locale: "en",
        facts: [],
        phase: "open",
        minutes: 0,
        adding: false,
        before: [],
      },
      handlers().on,
      false
    );
    expect(live).toBeNull();
    expect(openVoice).not.toHaveBeenCalled();
  });

  it("never joins a conversation whose required recording can't start", async () => {
    await recordable();
    configureRecording(async () => {
      await Promise.resolve();
    }, true);
    // No connection that holds the agent's voice: nothing to record him from.
    const { joining, hungUp, ends } = spokenWith({});
    await vi.advanceTimersByTimeAsync(0);
    await expect(joining).resolves.toBeNull();
    expect({ hungUp: hungUp.times, ends }).toStrictEqual({
      hungUp: 1,
      ends: [],
    });
  });
});
