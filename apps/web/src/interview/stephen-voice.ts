import { liveLevels } from "./loop.ts";
import { voiceLevel } from "./speech.ts";

/**
 * How loud he is now, 0 to 1, for his mouth while he speaks: as the session
 * plays him, or, for a line said outside one (the guide), a voice's rise
 * and fall at the pace of speech.
 */
export const hisLevelNow = (): number => {
  const heard = Math.max(liveLevels().his, voiceLevel());
  if (heard > 0.01) {
    return Math.min(1, heard * 2.2);
  }
  const at = performance.now();
  // Syllables, about five a second, in phrases that rise and fall, with a breath now and then.
  const syllable = Math.abs(Math.sin(at / 100)) ** 0.6;
  const phrase = 0.5 + 0.5 * Math.sin(at / 900);
  const breath = Math.sin(at / 2300) > 0.85 ? 0.3 : 1;
  return (0.25 + 0.75 * syllable * phrase) * breath;
};
