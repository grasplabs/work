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

import { appendTurns, speechOf } from "./speech.ts";
import type { Speech } from "./speech.ts";

/** One clip and where it starts in the recording, in ms. */
export interface PlacedClip {
  clip: LabRecordingClip;
  start: number;
  /** Continuous recording containing this clip, excluding pauses and missing audio. */
  span: { start: number; end: number };
}

export interface Session {
  clips: PlacedClip[];
  /** The recording's length, in ms. */
  total: number;
}

/** The clips in the order they were recorded, end to end. */
export const sessionOf = (clips: readonly LabRecordingClip[]): Session => {
  let start = 0;
  let previousEnd = 0;
  let span = { start, end: start };
  const placed = clips
    .toSorted((a, b) => a.at - b.at || a.id.localeCompare(b.id))
    .map((clip) => {
      // Rounding PCM frame counts to milliseconds can shift a boundary by 1 ms.
      if (Math.abs(clip.at - previousEnd) > 1) {
        span = { start, end: start };
      }
      const entry = { clip, start, span };
      start += clip.durationMs;
      span.end = start;
      previousEnd = clip.at + clip.durationMs;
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

interface TranscriptLine {
  from: Speech["from"];
  text?: string;
  typed?: boolean;
  removed?: boolean;
}

export interface LineMark {
  line: number;
  from: Speech["from"];
  at: number;
  saved: number;
  clipStart: number;
  earliest: number;
  latest: number;
  end?: number;
}

// Only for unresolved estimates. Allow about 150 words per minute,
// bounded by the previous distinct save and the recording gap.
const contextMs = (text = "") =>
  Math.min(
    10_000,
    Math.max(1000, text.trim().split(/\s+/u).length * 400 + 400)
  );

const spaceBatchEstimates = (marks: LineMark[]): LineMark[] => {
  // Several lines can arrive in one save, particularly after a retry.
  // Reserve room for later lines before placing earlier ones.
  let next: LineMark | undefined;
  for (const mark of marks.toReversed()) {
    if (next?.saved === mark.saved) {
      mark.at = Math.max(mark.earliest, next.at - (mark.saved - mark.at));
    }
    next = mark;
  }
  return marks;
};

// The original records have save times, not speech times. Map each one
// into the concatenated audio first. Allow a final save just after a
// disconnect, but never seek to the end (which would restart the player).
export const marksOf = (
  session: Session,
  lineTimes: readonly (number | null)[],
  lines: readonly TranscriptLine[]
): LineMark[] => {
  const marks: LineMark[] = [];
  let previousSave = 0;
  for (const [line, time] of lineTimes.entries()) {
    const turn = lines[line];
    if (
      time === null ||
      !turn ||
      turn.removed === true ||
      turn.typed === true
    ) {
      continue;
    }
    const entry = session.clips.findLast(({ clip }) => clip.at <= time);
    if (!entry || time > entry.clip.at + entry.clip.durationMs + 2000) {
      continue;
    }
    const { start, clip, span } = entry;
    const saved = start + Math.min(time - clip.at, clip.durationMs - 1);
    // Saves can contain several turns. Give all of them the same
    // lower bound, even the first line of a batch.
    const previous = marks.at(-1);
    if (previous && previous.saved !== saved) {
      previousSave = previous.saved;
    }
    const batched = previous?.saved === saved || lineTimes[line + 1] === time;
    const person = turn.from === "person";
    const earliest = Math.max(
      span.start,
      previousSave,
      person || batched ? 0 : saved - 4000
    );
    const lead =
      person || batched || clip.channels === 1 || saved >= span.end - 1000
        ? contextMs(turn.text)
        : 0;
    marks.push({
      line,
      from: turn.from,
      saved,
      clipStart: start,
      at: Math.max(earliest, saved - lead),
      earliest,
      latest: Math.min(span.end, saved + (person ? 1000 : 5000)),
    });
  }
  return spaceBatchEstimates(marks);
};

const loadedTurns = (
  session: Session,
  speech: ReadonlyMap<number, Speech[]>
) => {
  // Don't steal an isolated burst of sound from an earlier clip when
  // the clip containing the save (or an intervening one) hasn't loaded.
  const loadedFrom = new Map<number, number>();
  const turns: Speech[] = [];
  let first = 0;
  let previousLoaded = false;
  for (const { start, span } of session.clips) {
    const current = speech.get(start);
    if (!current) {
      previousLoaded = false;
      continue;
    }
    if (!previousLoaded || span.start === start) {
      first = start;
    }
    previousLoaded = true;
    loadedFrom.set(start, first);
    appendTurns(turns, current, first);
  }
  return { loadedFrom, turns };
};

// Match in transcript order, using the start of Stephen's audio and
// the end of the participant's answer as the respective save anchors.
// Never associate one turn with two lines or join audio across a pause.
export const alignMarks = (
  session: Session,
  marks: readonly LineMark[],
  speech: ReadonlyMap<number, Speech[]>
): LineMark[] => {
  const { loadedFrom, turns } = loadedTurns(session, speech);
  // Work backwards: a later speaker in a batch bounds the turn before
  // it. Otherwise a nearby reply can steal the opening question.
  let limit = turns.length;
  const aligned = [...marks];
  for (let index = marks.length - 1; index >= 0; index -= 1) {
    const mark = marks[index];
    const loadedStart = mark && loadedFrom.get(mark.clipStart);
    if (!mark || loadedStart === undefined) {
      continue;
    }
    const latest =
      marks[index + 1]?.saved === mark.saved ? mark.saved : mark.latest;
    const previous = marks[index - 1];
    const precedingSpeaker =
      previous?.saved === mark.saved && previous.from !== mark.from
        ? previous.from
        : undefined;
    let distance = Number.POSITIVE_INFINITY;
    for (let i = limit - 1; i >= 0; i -= 1) {
      const turn = turns[i];
      if (!turn || turn.start < Math.max(loadedStart, mark.earliest)) {
        break;
      }
      // A repeated speaker in a batch must not take the first question
      // when the answer is present but the next question hasn't loaded.
      if (turn.from === precedingSpeaker && turn.start < mark.saved) {
        break;
      }
      if (turn.from !== mark.from || turn.start >= latest) {
        continue;
      }
      const anchor = mark.from === "person" ? turn.end : turn.start;
      const gap = Math.abs(anchor - mark.saved);
      if (gap < distance) {
        aligned[index] = { ...mark, at: turn.start, end: turn.end };
        limit = i;
        distance = gap;
      }
    }
  }
  return aligned;
};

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
export const wavOf = (
  base64: string,
  start: number
): { wav: Blob; speech: Speech[] } | null => {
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
    ? {
        wav: new Blob([bytes], { type: "audio/wav" }),
        speech: speechOf(view, start),
      }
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
  lines: readonly TranscriptLine[]
): { near: number; timed: number } | null => {
  const timed = lineTimes.filter(
    (time, line) =>
      time !== null &&
      lines[line] !== undefined &&
      lines[line].removed !== true &&
      lines[line].typed !== true
  ).length;
  return timed === 0
    ? null
    : { near: marksOf(session, lineTimes, lines).length, timed };
};

/** How the clips' channels were recorded, in words. */
export const channelWords = (clips: readonly PlacedClip[]): string => {
  const stereo = clips.filter(({ clip }) => clip.channels === 2).length;
  if (stereo === clips.length) {
    return "Stereo (participant left, Stephen right)";
  }
  if (stereo === 0) {
    return "Mono (single channel)";
  }
  return `Stereo in ${stereo} of ${clips.length} clips, mono in the rest`;
};
