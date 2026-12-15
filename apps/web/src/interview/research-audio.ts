import { useSyncExternalStore } from "react";

import { micStream } from "./mic.ts";
import workletUrl from "./research-audio.worklet.ts?worker&url";
import { ClipRefusedError } from "./research-clip.ts";
import { stereoClips } from "./research-wav.ts";

/**
 * Sends one clip; `signal` ends an attempt that takes too long. Throws
 * `ClipRefusedError` for an answer no retry changes, anything else for one
 * that may pass (offline, a timeout, the server busy).
 */
type Upload = (
  pass: string,
  id: string,
  at: number,
  wav: Blob,
  signal: AbortSignal
) => Promise<void>;

/**
 * `full`: the server keeps no more audio of this interview (its hour is
 * recorded), so the conversation goes on unrecorded rather than pause on
 * a recording that can never be made.
 */
type Status = "off" | "ready" | "recording" | "saving" | "failed" | "full";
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
  /** Clips waiting to be sent, the one being sent first: sent one at a time, in order. */
  queue: Clip[];
  sending: boolean;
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

interface Clip {
  pass: string;
  /** Made once: every retry of the clip carries it, so the server keeps it once. */
  id: string;
  at: number;
  wav: Blob;
  /** Told when the clip can't be saved. */
  failed: (error: unknown) => void;
}

/** About two minutes of audio: more waiting than that is a connection that isn't coming back. */
const clipBacklog = 12;
/** How long one attempt at a clip may take. */
const clipTimeoutMs = 30_000;
/** The waits before each retry of a clip that failed for a moment. */
const retryDelaysMs = [1000, 2000, 4000];

const fresh = (upload: Upload, required: boolean, saved: boolean): Consent => ({
  upload,
  required,
  saved,
  queue: [],
  sending: false,
});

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
  consent = upload && fresh(upload, required, saved);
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

/**
 * Whether the yes to recording holds that the interview isn't held
 * without it: no longer once the interview's audio is full.
 */
export const recordingRequired = (): boolean =>
  consent?.required === true && status !== "full";

/**
 * On their press to try again after the recording failed: a fresh start
 * under the same yes. What the failed one still had in flight can no
 * longer change it. The page then readies the audio (`primeRecording`).
 */
export const retryRecording = (): void => {
  if (consent && status === "failed") {
    const { upload, required, saved } = consent;
    release(consent);
    consent = fresh(upload, required, saved);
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
    owner !== consent || status === "failed" || owner.queue.length === 0;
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
 * The processor, loaded once into the consent's audio: from the press
 * that readies it, so a capture starts without waiting on it as the
 * conversation opens. A failed load fails the capture that waits on it.
 */
const loadWorklet = async (owner: Consent, audio: AudioContext) => {
  owner.worklet ??= audio.audioWorklet.addModule(workletUrl);
  await owner.worklet;
};

/**
 * On the press that starts or continues the conversation: readies the
 * audio a recording will run in, without any source in it. Nothing is
 * captured until the conversation records (`recordVoice`); nothing is
 * readied without a yes to recording.
 */
export const primeRecording = (): void => {
  const owner = consent;
  if (owner && status !== "failed" && status !== "full") {
    // Made in the press, before anything is awaited.
    void (async () => {
      try {
        await loadWorklet(owner, audioOf(owner));
      } catch {
        // No audio here: the capture fails on its own, and the press still starts the conversation.
      }
    })();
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
  if (status === "full") {
    return true;
  }
  if (status !== "failed" && micStream()?.active === true && canCapture()) {
    return true;
  }
  fail(owner);
  return false;
};

const wait = async (ms: number) => {
  const { promise, resolve } = Promise.withResolvers<null>();
  window.setTimeout(() => {
    resolve(null);
  }, ms);
  await promise;
};

/** One attempt at a clip, given up after `clipTimeoutMs` whether or not the upload heeds its signal. */
const attempt = async (owner: Consent, clip: Clip) => {
  const controller = new AbortController();
  const late = Promise.withResolvers<never>();
  const timer = window.setTimeout(() => {
    const error = new Error("Recording upload timed out");
    controller.abort(error);
    late.reject(error);
  }, clipTimeoutMs);
  try {
    await Promise.race([
      owner.upload(clip.pass, clip.id, clip.at, clip.wav, controller.signal),
      late.promise,
    ]);
  } finally {
    window.clearTimeout(timer);
  }
};

/** Sends a clip, again after a moment while it fails for a moment: null once saved, else why not. */
const deliver = async (owner: Consent, clip: Clip): Promise<unknown> => {
  for (let tries = 0; ; tries += 1) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- each try waits on the one before
      await attempt(owner, clip);
      return null;
    } catch (error) {
      const delay = retryDelaysMs[tries];
      if (error instanceof ClipRefusedError || delay === undefined) {
        return error;
      }
      // oxlint-disable-next-line no-await-in-loop -- each try waits on the one before
      await wait(delay);
    }
  }
};

/** Sends the consent's clips one at a time, in the order they were taken. */
const drain = async (owner: Consent) => {
  if (owner.sending) {
    return;
  }
  owner.sending = true;
  let [clip] = owner.queue;
  while (clip) {
    // oxlint-disable-next-line no-await-in-loop -- one clip at a time, in order
    const error = await deliver(owner, clip);
    owner.queue.shift();
    if (error === null) {
      owner.saved = true;
    } else {
      clip.failed(error);
    }
    if (owner === consent && owner.queue.length === 0 && status === "saving") {
      publish("ready");
    }
    tellSettled();
    [clip] = owner.queue;
  }
  owner.sending = false;
};

/** Queues a clip to be sent; a backlog past `clipBacklog` fails it at once. */
const saveClip = (owner: Consent, clip: Clip) => {
  if (owner.queue.length >= clipBacklog) {
    clip.failed(new Error("Recording backlog"));
    return;
  }
  owner.queue.push(clip);
  void drain(owner);
};

/** The interview's audio is full: what is kept stays, and nothing more is recorded. */
const full = (owner: Consent) => {
  if (owner === consent && status !== "full") {
    // Full of audio the server kept.
    owner.saved = true;
    release(owner);
    publish("full");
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
  if (!owner || status === "failed" || status === "full") {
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
  const uploadFailed = (error: unknown) => {
    if (discarded) {
      return;
    }
    if (error instanceof ClipRefusedError && error.status === 429) {
      full(owner);
    } else {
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
      if (status !== "failed" && status !== "full") {
        publish(owner.queue.length > 0 ? "saving" : "ready");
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
        // A track's end is what every browser fires; Firefox never fires the stream's own.
        for (const track of stream.getAudioTracks()) {
          track.addEventListener("ended", failed, { signal: lifetime.signal });
        }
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
        loadWorklet(owner, audio),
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
            saveClip(owner, {
              pass,
              id: crypto.randomUUID(),
              at,
              wav,
              failed: uploadFailed,
            });
          });
          // A phone may never come back to a page sent to the background: what is buffered goes now.
          document.addEventListener(
            "visibilitychange",
            () => {
              if (document.visibilityState === "hidden" && active()) {
                clips?.flush();
              }
            },
            { signal: lifetime.signal }
          );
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
        if (status !== "failed" && status !== "full") {
          publish(owner.queue.length > 0 ? "saving" : "ready");
        }
      }
    },
    stop,
  };
};
