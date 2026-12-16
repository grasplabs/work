import { labRecording } from "@grasp-os/shared/interview-lab";

export interface Speech {
  from: "person" | "stephen";
  start: number;
  end: number;
}

// Stereo PCM from the lab recorder. The microphone is on the left and
// Stephen is on the right. Keep only the times, in the player's clock.
export const speechOf = (wav: DataView, start: number): Speech[] => {
  const { headerBytes, sampleRate } = labRecording;
  if (wav.getUint16(22, true) !== 2) {
    return [];
  }
  const spans: Speech[] = [];
  const blockMs = 20;
  const frames = (sampleRate * blockMs) / 1000;
  const bytes = frames * 4;
  // Ignore quiet background noise (about -46 dBFS), isolated clicks
  // and sections where both channels are similarly loud.
  const floor = frames * 160 ** 2;
  for (
    let offset = headerBytes;
    offset + bytes <= wav.byteLength;
    offset += bytes
  ) {
    let left = 0;
    let right = 0;
    for (let i = offset; i < offset + bytes; i += 4) {
      left += wav.getInt16(i, true) ** 2;
      right += wav.getInt16(i + 2, true) ** 2;
    }
    const loud = Math.max(left, right);
    if (loud < floor || loud < 2 * Math.min(left, right)) {
      continue;
    }
    const from = left > right ? "person" : "stephen";
    const at = start + ((offset - headerBytes) / bytes) * blockMs;
    const last = spans.at(-1);
    if (last?.from === from && at - last.end <= 160) {
      last.end = at + blockMs;
    } else {
      spans.push({ from, start: at, end: at + blockMs });
    }
  }
  return spans.filter((span) => span.end - span.start >= 100);
};

// Group breaths within a turn, including across adjacent WAV files.
// A silence longer than this or the other person's voice starts a new turn.
export const appendTurns = (
  turns: Speech[],
  spans: readonly Speech[],
  since: number
): void => {
  for (const span of spans) {
    const last = turns.at(-1);
    if (
      last?.from === span.from &&
      last.start >= since &&
      span.start - last.end <= 1500
    ) {
      last.end = span.end;
    } else {
      turns.push({ ...span });
    }
  }
};
