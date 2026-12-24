import { interviewLocaleSchema } from "@grasp-os/shared/onboarding";
import { i18n } from "@lingui/core";

import { wait } from "../core.ts";

// What saying a line in Stephen's voice takes, wherever it is said: in the
// onboarding (voice.ts) and in an interview (`../interview/speech.ts`).
// Each asks core for its lines in its own way, and says them in its own
// way; both fetch them ahead, a few at a time and each once, and play them
// through the page's own audio.

/** How long a line waits for the browser to allow sound, in ms, before it is read silently. */
const allowWaitMs = 400;

/**
 * How many lines are fetched ahead at once: the voice refuses many more.
 * The line about to be said never waits behind them.
 */
const fetchesAtOnce = 2;

/** The page's language, as the voice takes it. */
export const languageNow = () => {
  const parsed = interviewLocaleSchema.safeParse(i18n.locale);
  return parsed.success ? parsed.data : "en";
};

/** What a line is kept by: its language, its tone, if any, and its words. */
export const clipKeyOf = (text: string, tone: string | null = null): string =>
  [languageNow(), tone ?? "", text].join("|");

/** Sound as core sends it, in bytes. */
export const bytesOf = (base64: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(base64), (char) => char.codePointAt(0) ?? 0);

/** Resumes the audio, but no longer than the browser takes when it allows it. */
export const allowSoon = async (made: AudioContext): Promise<void> => {
  try {
    await Promise.race([made.resume(), wait(allowWaitMs)]);
  } catch {
    // Held back: read silently.
  }
};

/** How loud what goes through `meter` is now, from 0; `samples` is what it is read into. */
export const loudnessOf = (
  meter: AnalyserNode,
  samples: Uint8Array<ArrayBuffer>
): number => {
  meter.getByteTimeDomainData(samples);
  let sum = 0;
  for (const sample of samples) {
    sum += ((sample - 128) / 128) ** 2;
  }
  return Math.sqrt(sum / Math.max(1, samples.length));
};

/** Lines fetched once each, by key, a few at a time. */
export interface Clips<Clip> {
  /**
   * The line kept by `key`, fetched with `fetchClip` when it isn't there
   * yet. With `now`, it is about to be said, and goes at once.
   */
  get: (
    key: string,
    fetchClip: () => Promise<Clip>,
    now: boolean
  ) => Promise<Clip>;
  /** A line waiting its turn to be fetched goes now: it is about to be said. */
  hurry: (key: string) => void;
}

/** Keeps the lines that came `whole`; any other is fetched again the next time it is asked for. */
export const clipsKept = <Clip>(
  whole: (clip: Clip) => boolean
): Clips<Clip> => {
  const kept = new Map<string, Promise<Clip>>();
  /** Lines waiting their turn. */
  const queued: { key: string; start: () => void }[] = [];
  let fetching = 0;

  const inTurn = async (
    key: string,
    fetchClip: () => Promise<Clip>,
    now: boolean
  ): Promise<Clip> => {
    // Counted as its turn comes, so none takes its place meanwhile.
    if (now || fetching < fetchesAtOnce) {
      fetching += 1;
    } else {
      const turn = Promise.withResolvers<null>();
      queued.push({
        key,
        start: () => {
          fetching += 1;
          turn.resolve(null);
        },
      });
      await turn.promise;
    }
    try {
      return await fetchClip();
    } finally {
      fetching -= 1;
      if (fetching < fetchesAtOnce) {
        queued.shift()?.start();
      }
    }
  };

  const hurry = (key: string): void => {
    const at = queued.findIndex((each) => each.key === key);
    const [turn] = at === -1 ? [] : queued.splice(at, 1);
    turn?.start();
  };

  return {
    hurry,
    get: async (key, fetchClip, now) => {
      const found = kept.get(key);
      if (found !== undefined) {
        if (now) {
          hurry(key);
        }
        return await found;
      }
      const asked = inTurn(key, fetchClip, now);
      kept.set(key, asked);
      const got = await asked;
      if (!whole(got)) {
        kept.delete(key);
      }
      return got;
    },
  };
};
