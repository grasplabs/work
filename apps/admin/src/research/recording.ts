/**
 * An interview's audio as staff hear it: the participant's 10-second
 * clips joined end to end into one recording, and what its consent says.
 * Gaps between clips (muted, with the guide, reconnecting) are left out,
 * so a place in the recording is audio time, not time of day. Clip times
 * come from the participant's device clock and transcript lines are timed
 * when they were saved, so a line's place in the recording is only near.
 */
import {
  labRecording,
  labRecordingMaxBytes,
} from "@grasp-os/shared/interview-lab";
import type {
  LabDetail,
  LabRecordingClip,
} from "@grasp-os/shared/interview-lab";

/** One clip and where it starts in the recording, in ms. */
export interface PlacedClip {
  clip: LabRecordingClip;
  start: number;
}

export interface Session {
  clips: PlacedClip[];
  /** The recording's length, in ms. */
  total: number;
}

/** The clips in the order they were recorded, end to end. */
export const sessionOf = (clips: readonly LabRecordingClip[]): Session => {
  let start = 0;
  const placed = clips
    .toSorted((a, b) => a.at - b.at || a.id.localeCompare(b.id))
    .map((clip) => {
      const entry = { clip, start };
      start += clip.durationMs;
      return entry;
    });
  return { clips: placed, total: start };
};

/** The clip that plays at `ms` in the recording, and how far into it. */
export const locate = (
  session: Session,
  ms: number
): { index: number; offset: number } => {
  const at = Math.min(Math.max(0, ms), session.total);
  const index = session.clips.findLastIndex(
    (entry, position) =>
      entry.start <= at &&
      (at < entry.start + entry.clip.durationMs ||
        position === session.clips.length - 1)
  );
  const entry = session.clips[Math.max(0, index)];
  return entry === undefined
    ? { index: 0, offset: 0 }
    : {
        index: Math.max(0, index),
        offset: Math.min(at - entry.start, entry.clip.durationMs),
      };
};

/**
 * How far before a line's save time playback starts: a line is saved
 * after it was said, and one clip is as long as a spoken turn usually is.
 */
export const leadMs = 10_000;

/** A transcript line and the place in the recording to hear it from. */
export interface LineMark {
  line: number;
  at: number;
}

/**
 * Where to hear each transcript line from: `leadMs` before the place it
 * was saved at. Only lines saved during a clip, or within `leadMs` after
 * one ended, have a place; lines saved while nothing was recorded don't.
 */
export const marksOf = (
  session: Session,
  lineTimes: readonly (number | null)[],
  lines: readonly { removed?: boolean }[]
): LineMark[] =>
  lineTimes.flatMap((time, line) => {
    if (time === null || lines[line]?.removed === true) {
      return [];
    }
    const entry = session.clips.findLast(({ clip }) => clip.at <= time);
    if (
      entry === undefined ||
      time > entry.clip.at + entry.clip.durationMs + leadMs
    ) {
      return [];
    }
    const saved =
      entry.start + Math.min(time - entry.clip.at, entry.clip.durationMs);
    return [{ line, at: Math.max(0, saved - leadMs) }];
  });

/** "1:05", or "1:02:05" past an hour, as the player writes a place. */
export const clock = (ms: number): string => {
  const whole = Number.isFinite(ms) ? Math.max(0, Math.floor(ms / 1000)) : 0;
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const seconds = String(whole % 60).padStart(2, "0");
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}`
    : `${minutes}:${seconds}`;
};

const tag = (view: DataView, at: number) =>
  String.fromCodePoint(
    view.getUint8(at),
    view.getUint8(at + 1),
    view.getUint8(at + 2),
    view.getUint8(at + 3)
  );

/**
 * The clip Research sent, as a sound file the browser can play, or null
 * when it isn't a clip as recorded: then it is not played at all.
 */
export const wavOf = (base64: string): Blob | null => {
  let binary: string;
  try {
    binary = atob(base64);
  } catch {
    return null;
  }
  // The recorder's format (labRecording); clips recorded before stereo was
  // required may have one channel.
  if (
    binary.length <= labRecording.headerBytes ||
    binary.length > labRecordingMaxBytes
  ) {
    return null;
  }
  const bytes = Uint8Array.from(binary, (char) => char.codePointAt(0) ?? 0);
  const view = new DataView(bytes.buffer);
  const channels = view.getUint16(22, true);
  return tag(view, 0) === "RIFF" &&
    tag(view, 8) === "WAVE" &&
    tag(view, 12) === "fmt " &&
    tag(view, 36) === "data" &&
    view.getUint16(20, true) === 1 &&
    (channels === 1 || channels === 2) &&
    view.getUint32(24, true) === labRecording.sampleRate &&
    view.getUint16(34, true) === labRecording.bitsPerSample
    ? new Blob([bytes], { type: "audio/wav" })
    : null;
};

/**
 * What an interview's audio consent says, and what is kept of it. A new
 * interview requires recording to take part; one whose participant
 * accepted the earlier optional notice keeps that opt-in and its terms.
 */
export type RecordingState =
  /** Held before audio could be recorded: its record says nothing. */
  | { kind: "unknown" }
  /** Optional recording the participant didn't opt in to. */
  | { kind: "declined" }
  /** Required, but the participant hasn't agreed to the current notice yet. */
  | { kind: "awaiting" }
  /**
   * The participant removed the recording. A required one ended the
   * interview: its transcript stays until it is deleted.
   */
  | { kind: "removed"; required: boolean }
  | {
      kind: "kept";
      required: boolean;
      consentedAt: number;
      session: Session;
    };

export const recordingOf = (interview: LabDetail): RecordingState => {
  const required = interview.recordingRequired === true;
  if (interview.recording !== undefined) {
    return {
      kind: "kept",
      required,
      consentedAt: interview.recording.consentedAt,
      session: sessionOf(interview.recording.clips),
    };
  }
  if (interview.configuration === undefined) {
    return { kind: "unknown" };
  }
  // The configuration keeps the first opt-in; removing the recording
  // takes away only the consent and the audio.
  if (interview.configuration.recordingEnabled) {
    return { kind: "removed", required };
  }
  return required ? { kind: "awaiting" } : { kind: "declined" };
};

/**
 * How many timed transcript lines were saved near recorded audio, of how
 * many could be: a rough sign of what the audio misses, never proof that
 * it covers a line. Null when no line is timed.
 */
export const linesNearAudio = (
  session: Session,
  lineTimes: readonly (number | null)[],
  lines: readonly { removed?: boolean }[]
): { near: number; timed: number } | null => {
  const timed = lineTimes.filter(
    (time, line) => time !== null && lines[line]?.removed !== true
  ).length;
  return timed === 0
    ? null
    : { near: marksOf(session, lineTimes, lines).length, timed };
};

/** How the clips' channels were recorded, in words. */
export const channelWords = (clips: readonly PlacedClip[]): string => {
  const stereo = clips.filter(({ clip }) => clip.channels === 2).length;
  if (stereo === clips.length) {
    return "Stereo: participant left, Stephen right";
  }
  if (stereo === 0) {
    return "Mono: one channel";
  }
  return `Stereo (participant left, Stephen right) in ${stereo} of ${clips.length} clips, mono in the rest`;
};
