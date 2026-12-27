import {
  labRecording,
  labRecordingClipFrames,
  labRecordingFrameBytes,
} from "@grasp-os/shared/interview-lab";
import { resampler } from "@grasp-os/web/interview/pcm";

// The lab's one format (labRecording), which its upload accepts alone.
const { sampleRate, channels, bitsPerSample, headerBytes } = labRecording;
const frameBytes = labRecordingFrameBytes;

const wav = (data: Uint8Array<ArrayBuffer>): Blob => {
  const header = new DataView(new ArrayBuffer(headerBytes));
  // RIFF
  header.setUint32(0, 0x52_49_46_46);
  header.setUint32(4, data.length + 36, true);
  // WAVE
  header.setUint32(8, 0x57_41_56_45);
  // fmt
  header.setUint32(12, 0x66_6d_74_20);
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, channels, true);
  header.setUint32(24, sampleRate, true);
  header.setUint32(28, sampleRate * frameBytes, true);
  header.setUint16(32, frameBytes, true);
  header.setUint16(34, bitsPerSample, true);
  // data
  header.setUint32(36, 0x64_61_74_61);
  header.setUint32(40, data.length, true);
  return new Blob([header, data], { type: "audio/wav" });
};

export const stereoClips = (
  rate: number,
  at: number,
  save: (time: number, audio: Blob) => void
) => {
  const left = resampler(rate, sampleRate);
  const right = resampler(rate, sampleRate);
  const data = new Uint8Array(labRecordingClipFrames * frameBytes);
  const view = new DataView(data.buffer);
  let offset = 0;
  let time = at;
  const flush = () => {
    if (offset > 0) {
      // Whole milliseconds, as the server takes them; the sum stays exact.
      const atMs = Math.round(time);
      const audio = wav(data.subarray(0, offset));
      // As long as the clip is: one flushed early is shorter than ten seconds.
      time += (offset / frameBytes / sampleRate) * 1000;
      offset = 0;
      save(atMs, audio);
    }
  };
  return {
    append(person: Float32Array, agent: Float32Array) {
      const theirs = left(person);
      const his = right(agent);
      for (const [index, sample] of theirs.entries()) {
        view.setInt16(offset, sample, true);
        view.setInt16(offset + 2, his[index] ?? 0, true);
        offset += frameBytes;
        if (offset === data.length) {
          flush();
        }
      }
    },
    flush,
  };
};
