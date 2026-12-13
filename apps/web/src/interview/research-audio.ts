import { useSyncExternalStore } from "react";

import { micStream } from "./mic.ts";
import workletUrl from "./research-audio.worklet.ts?worker&url";
import { stereoClips } from "./research-wav.ts";

type Upload = (
  pass: string,
  id: string,
  at: number,
  wav: Blob
) => Promise<void>;
type Status = "off" | "ready" | "recording" | "saving" | "failed";
const listeners = new Set<() => void>();
let status: Status = "off";
const publish = (next: Status) => {
  status = next;
  for (const listener of listeners) {
    listener();
  }
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
export const useRecordingStatus = (): Status =>
  useSyncExternalStore(
    subscribe,
    () => status,
    () => "off" as const
  );

// Revocation invalidates even a setup still waiting for the worklet, and
// completions from a previous consent can never change the next one's state.
interface Consent {
  upload: Upload;
  pending: number;
  cancel?: () => void;
  /**
   * The audio every capture under this consent runs in: one, as iOS Safari
   * starts an AudioContext only in a press (`primeRecording`), and a
   * capture opens later, after the voice connection, as do its retries.
   */
  context?: AudioContext;
  /** Its processor, loaded once into it. */
  worklet?: Promise<void>;
}

/** Ends capture under `owner` and lets go of its audio. */
const release = (owner: Consent) => {
  owner.cancel?.();
  const { context } = owner;
  owner.context = undefined;
  owner.worklet = undefined;
  if (context && context.state !== "closed") {
    void (async () => {
      try {
        await context.close();
      } catch {
        // Already closed.
      }
    })();
  }
};

let consent: Consent | null = null;
export const configureRecording = (upload: Upload | null): void => {
  if (consent?.upload === upload) {
    return;
  }
  if (consent) {
    release(consent);
  }
  consent = upload && { upload, pending: 0 };
  publish(upload ? "ready" : "off");
};

/** The consent's audio, made and asked to run now; in a press, that is what lets it run. */
const audioOf = (owner: Consent): AudioContext => {
  if (!owner.context || owner.context.state === "closed") {
    owner.context = new AudioContext();
    owner.worklet = undefined;
  }
  const { context } = owner;
  if (context.state !== "running") {
    void (async () => {
      try {
        await context.resume();
      } catch {
        // Held back: a capture's own wait for it fails it.
      }
    })();
  }
  return context;
};

/**
 * On the press that starts or continues the conversation: readies the
 * audio a recording will run in, without any source in it. Nothing is
 * captured until the conversation records (`recordVoice`); nothing is
 * readied without a yes to recording.
 */
export const primeRecording = (): void => {
  if (consent && status !== "failed") {
    try {
      audioOf(consent);
    } catch {
      // No audio here: the capture fails on its own, and the press still starts the conversation.
    }
  }
};

const fail = (owner: Consent) => {
  if (owner === consent) {
    release(owner);
    publish("failed");
  }
};

const saveClip = async (
  owner: Consent,
  pass: string,
  at: number,
  wav: Blob,
  onFailure: () => void
) => {
  if (owner.pending >= 3) {
    onFailure();
    return;
  }
  owner.pending += 1;
  const timeout = window.setTimeout(onFailure, 30_000);
  try {
    await owner.upload(pass, crypto.randomUUID(), at, wav);
  } catch {
    onFailure();
  } finally {
    window.clearTimeout(timeout);
    owner.pending -= 1;
    if (owner === consent && !owner.pending && status === "saving") {
      publish("ready");
    }
  }
};

// ElevenLabs 1.37's WebRTC onAudio emits only above-threshold 48 kHz
// packets, without timestamps. Use the same connection access as its
// experimental track helper, guarded so an SDK change fails recording alone.
const agentTrack = async (conversation: object) => {
  const { WebRTCConnection } = await import("@elevenlabs/client");
  if (
    !("connection" in conversation) ||
    !(conversation.connection instanceof WebRTCConnection)
  ) {
    throw new Error("Missing voice connection");
  }
  const room = conversation.connection.getRoom();
  return function findTrack() {
    for (const participant of room.remoteParticipants.values()) {
      if (participant.identity.includes("agent")) {
        for (const publication of participant.audioTrackPublications.values()) {
          const track = publication.track?.mediaStreamTrack;
          if (track?.readyState === "live") {
            return track;
          }
        }
      }
    }
    return null;
  };
};

export const recordVoice = (
  conversation: object,
  pass: string,
  initiallyMuted: boolean
) => {
  const owner = consent;
  if (!owner || status === "failed" || owner.cancel) {
    return null;
  }
  let context: AudioContext | undefined;
  let tap: AudioWorkletNode | undefined;
  let remote: MediaStreamAudioSourceNode | undefined;
  let microphone: MediaStreamAudioSourceNode | undefined;
  // An intentional discard invalidates this call's outstanding uploads.
  // A normal stop still needs to report an unsaved final clip.
  let discarded = false;
  const uploadFailed = () => {
    if (!discarded) {
      fail(owner);
    }
  };
  let muted = initiallyMuted;
  let clips: ReturnType<typeof stereoClips> | undefined;
  const lifetime = new AbortController();
  let waiting: number | undefined;
  let watchdog: number | undefined;
  const cancel = () => {
    lifetime.abort();
    window.clearInterval(waiting);
    window.clearTimeout(watchdog);
    tap?.port.close();
    tap?.disconnect();
    remote?.disconnect();
    microphone?.disconnect();
    owner.cancel = undefined;
    clips = undefined;
    // The consent's audio stays for the next capture (a retry, Continue): released with it.
  };
  owner.cancel = cancel;
  const active = () => owner.cancel === cancel;
  const failed = () => {
    if (active()) {
      const last = clips;
      fail(owner);
      last?.flush();
    }
  };
  const heartbeat = () => {
    window.clearTimeout(watchdog);
    watchdog = window.setTimeout(failed, 10_000);
  };
  const mute = (held: boolean) => {
    muted = held;
    if (!active() || !tap || !context) {
      return;
    }
    microphone?.disconnect();
    microphone = undefined;
    if (!held) {
      const stream = micStream();
      if (stream?.active !== true) {
        failed();
        return;
      }
      try {
        stream.addEventListener("inactive", failed, {
          signal: lifetime.signal,
        });
        microphone = context.createMediaStreamSource(stream);
        microphone.connect(tap, 0, 0);
      } catch {
        failed();
      }
    }
  };
  void (async () => {
    try {
      heartbeat();
      const audio = audioOf(owner);
      context = audio;
      const [findAgent] = await Promise.all([
        agentTrack(conversation),
        (owner.worklet ??= audio.audioWorklet.addModule(workletUrl)),
        audio.resume(),
      ]);
      if (!active()) {
        return;
      }
      // The remote subscription can arrive after the SDK resolves startSession.
      const connect = () => {
        if (!active()) {
          return;
        }
        try {
          const track = findAgent();
          if (!track) {
            return;
          }
          window.clearInterval(waiting);
          if (audio.sampleRate < 16_000) {
            failed();
            return;
          }
          const agent = audio.createMediaStreamSource(new MediaStream([track]));
          remote = agent;
          const node = new AudioWorkletNode(audio, "research-audio", {
            numberOfInputs: 2,
            channelCount: 1,
            channelCountMode: "explicit",
          });
          tap = node;
          node.addEventListener("processorerror", failed);
          track.addEventListener("ended", failed, { signal: lifetime.signal });
          clips = stereoClips(audio.sampleRate, Date.now(), (at, wav) => {
            void saveClip(owner, pass, at, wav, uploadFailed);
          });
          node.port.addEventListener(
            "message",
            ({ data }: MessageEvent<[Float32Array, Float32Array]>) => {
              if (active()) {
                heartbeat();
                clips?.append(data[0], data[1]);
                // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a MessagePort takes no origin
                node.port.postMessage(null);
              }
            }
          );
          node.port.start();
          agent.connect(node, 0, 1);
          node.connect(audio.destination);
          mute(muted);
          if (active()) {
            publish("recording");
          }
        } catch {
          failed();
        }
      };
      waiting = window.setInterval(connect, 50);
      connect();
    } catch {
      failed();
    }
  })();
  return {
    mute,
    discard() {
      discarded = true;
      if (active()) {
        cancel();
        publish(owner.pending ? "saving" : "ready");
      }
    },
    stop() {
      if (active()) {
        const last = clips;
        cancel();
        last?.flush();
        if (status !== "failed") {
          publish(owner.pending ? "saving" : "ready");
        }
      }
    },
  };
};
