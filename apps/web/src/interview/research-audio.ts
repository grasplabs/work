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
// A retry after a failure (`retryRecording`) is a consent of its own too.
interface Consent {
  upload: Upload;
  /**
   * The interview can't go on without its audio: a capture that can't
   * start or stops working fails it (status `failed`), and the page pauses.
   */
  required: boolean;
  /** A clip of this interview is kept: one of an earlier visit, or one sent since. */
  saved: boolean;
  pending: number;
  cancel?: () => void;
  /** Ends the running capture as `stop` does: its last clip is sent. */
  finish?: () => void;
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

/** Told whenever a consent's uploads settle: what `recordingSaved` waits on. */
const settled = new Set<() => void>();
const tellSettled = () => {
  for (const waiter of settled) {
    waiter();
  }
};

let consent: Consent | null = null;
/**
 * Records with `upload` from now on, or nothing (null). `required`: the
 * interview can't go on unrecorded (see `Consent.required`). `saved`: an
 * earlier visit's audio is kept already.
 */
export const configureRecording = (
  upload: Upload | null,
  required = false,
  saved = false
): void => {
  if (consent && consent.upload === upload) {
    consent.required = required;
    consent.saved ||= saved;
    return;
  }
  if (consent) {
    release(consent);
  }
  consent = upload && { upload, required, saved, pending: 0 };
  publish(upload ? "ready" : "off");
  tellSettled();
};

const fail = (owner: Consent) => {
  if (owner === consent) {
    release(owner);
    publish("failed");
    tellSettled();
  }
};

/** Whether the yes to recording holds that the interview isn't held without it. */
export const recordingRequired = (): boolean => consent?.required === true;

/**
 * On their press to try again after the recording failed: a fresh start
 * under the same yes. What the failed one still had in flight can no
 * longer change it. The page then readies the audio (`primeRecording`).
 */
export const retryRecording = (): void => {
  if (consent && status === "failed") {
    const { upload, required, saved } = consent;
    release(consent);
    consent = { upload, required, saved, pending: 0 };
    publish("ready");
    tellSettled();
  }
};

/**
 * Before the interview counts as complete, once its capture stopped (a
 * running one is stopped here): whether every clip was saved. Waits for
 * the uploads still in flight; false once any failed, and false, failing
 * the recording, when none was ever kept. True whenever the recording
 * isn't required, without waiting.
 */
export const recordingSaved = async (): Promise<boolean> => {
  const owner = consent;
  if (owner?.required !== true) {
    return true;
  }
  owner.finish?.();
  const done = () =>
    owner !== consent || status === "failed" || owner.pending === 0;
  if (!done()) {
    const { promise, resolve } = Promise.withResolvers<null>();
    const waiter = () => {
      if (done()) {
        resolve(null);
      }
    };
    settled.add(waiter);
    try {
      await promise;
    } finally {
      settled.delete(waiter);
    }
  }
  if (owner !== consent || status === "failed") {
    return false;
  }
  // Nothing of it was ever kept: the interview can't be complete, and the page pauses on it.
  if (!owner.saved) {
    fail(owner);
    return false;
  }
  return true;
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

/** Whether this browser can record at all: audio, with the processor a capture runs in. */
const canCapture = (): boolean =>
  typeof AudioContext === "function" && typeof AudioWorkletNode === "function";

/** Whether a spoken conversation may be asked of core ahead: not where the recording it needs can't run. */
export const recordable = (): boolean => !recordingRequired() || canCapture();

/**
 * Before a spoken conversation is opened: whether the recording it needs
 * can start here, the microphone held and the browser able to capture. One
 * that can't fails now, before a conversation is spent on it. True
 * whenever none is needed.
 */
export const readyToRecord = (): boolean => {
  const owner = consent;
  if (owner?.required !== true) {
    return true;
  }
  if (status !== "failed" && micStream()?.active === true && canCapture()) {
    return true;
  }
  fail(owner);
  return false;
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
    owner.saved = true;
  } catch {
    onFailure();
  } finally {
    window.clearTimeout(timeout);
    owner.pending -= 1;
    if (owner === consent && !owner.pending && status === "saving") {
      publish("ready");
    }
    tellSettled();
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

/**
 * Records the conversation in stereo, them left and the agent right, under
 * the consent there is; null without one, after a failure, or while
 * another capture runs (which, when required, fails the recording).
 * `failedNow` is told when this capture or its uploads fail.
 */
export const recordVoice = (
  conversation: object,
  pass: string,
  initiallyMuted: boolean,
  failedNow?: () => void
) => {
  const owner = consent;
  if (!owner || status === "failed") {
    return null;
  }
  if (owner.cancel) {
    // Two conversations never share one recording: a required one can't tell whose audio it is.
    if (owner.required) {
      fail(owner);
    }
    return null;
  }
  let context: AudioContext | undefined;
  let tap: AudioWorkletNode | undefined;
  let remote: MediaStreamAudioSourceNode | undefined;
  let microphone: MediaStreamAudioSourceNode | undefined;
  // An intentional discard invalidates this call's outstanding uploads.
  // A normal stop still needs to report an unsaved final clip.
  let discarded = false;
  /** Fails the recording under this consent, if it still is the one there is. */
  const lost = () => {
    if (owner === consent) {
      fail(owner);
      failedNow?.();
    }
  };
  const uploadFailed = () => {
    if (!discarded) {
      lost();
    }
  };
  /** Both channels run through the recorder: true at its first frames, false if it ends first. */
  const started = Promise.withResolvers<boolean>();
  let muted = initiallyMuted;
  let clips: ReturnType<typeof stereoClips> | undefined;
  let flowing = false;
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
    owner.finish = undefined;
    clips = undefined;
    started.resolve(false);
    // The consent's audio stays for the next capture (a retry, Continue): released with it.
  };
  owner.cancel = cancel;
  const active = () => owner.cancel === cancel;
  const failed = () => {
    if (active()) {
      const last = clips;
      lost();
      last?.flush();
    }
  };
  const stop = () => {
    if (active()) {
      const last = clips;
      cancel();
      last?.flush();
      if (status !== "failed") {
        publish(owner.pending ? "saving" : "ready");
      }
    }
  };
  owner.finish = stop;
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
                if (!flowing) {
                  // Said only once audio comes through, never while it is still being set up.
                  flowing = true;
                  publish("recording");
                  started.resolve(true);
                }
              }
            }
          );
          node.port.start();
          agent.connect(node, 0, 1);
          node.connect(audio.destination);
          mute(muted);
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
    started: started.promise,
    discard() {
      discarded = true;
      if (active()) {
        cancel();
        publish(owner.pending ? "saving" : "ready");
      }
    },
    stop,
  };
};
