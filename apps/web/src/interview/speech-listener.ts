import { onMicChange, reachMic, watchLevel } from "./mic.ts";

// Our own ear beside Stephen's conversation: when someone speaks, by the
// level of the microphone alone. A stretch starts once someone speaks, more
// than a click or a cough, and ends once they have been quiet for a moment.
// It writes nothing down and sends nothing: their words are the agent's
// (live.ts).

/** What an ear is opened with. */
export interface EarOptions {
  /**
   * Whether Stephen speaks right now, asked every moment: then only a
   * voice that stays is a stretch (`steadyLeastMs`), as it stops him.
   */
  wary: () => boolean;
  /** Told what it hears, as it hears it. */
  onHeard: (event: EarEvent) => void;
}

/** What an ear hears: a stretch starts, someone still speaks in it, it ends. */
export type EarEvent = "stretch-start" | "speaking" | "stretch-end";

/** Listening, until closed. */
export interface Ear {
  /** Stops listening. */
  close: () => void;
}

/** A silence this long ends a stretch, in ms. */
const pauseMs = 800;
/** The longest stretch, however long someone talks without a breath, in ms. */
const longestMs = 30_000;
/** How long a quiet room is listened to before what little was heard in it counts for nothing, in ms. */
const silenceMs = 12_000;
/** How long there must be a voice before it is a stretch, in ms: less is a click or a cough. */
const voicedLeastMs = 200;
/**
 * How long a voice must stay, more than it falls silent, before it is a
 * stretch while Stephen speaks, in ms: a click, a cough or what is left of
 * his own voice in the microphone doesn't stop him, someone who talks
 * over him does, within half a second.
 */
const steadyLeastMs = 450;
/** The shortest a stretch is from its first voice to its end, in ms. */
const stretchLeastMs = 400;

/** A stretch while it lasts. */
interface Stretch {
  began: number;
  /** When a voice was first heard in it, steadily; 0 before. */
  spokeAt: number;
  lastLoud: number;
  voiced: number;
  loud: number;
  talking: boolean;
  /** When the microphone was last looked at. */
  before: number;
}

const fresh = (): Stretch => ({
  began: performance.now(),
  spokeAt: 0,
  lastLoud: 0,
  voiced: 0,
  loud: 0,
  talking: false,
  before: performance.now(),
});

/**
 * One more look at the microphone, noted in the stretch: whether there
 * has been a voice in it for long enough by now to be someone speaking.
 * While Stephen speaks (`wary`), a voice has to stay: its silences count
 * against it, and it takes longer (`steadyLeastMs`).
 */
const looked = (
  at: Stretch,
  { speaks, wary, now }: { speaks: boolean; wary: boolean; now: number }
): boolean => {
  if (speaks) {
    at.voiced += Math.min(now - at.before, 100);
    at.lastLoud = now;
  } else if (wary) {
    at.voiced = Math.max(0, at.voiced - (now - at.before));
  }
  at.before = now;
  return at.spokeAt !== 0 && at.voiced > (wary ? steadyLeastMs : voicedLeastMs);
};

/**
 * Listens until closed: the microphone is asked for first. Nothing when it isn't given; `micProblem` then says why.
 */
export const openEar = async ({
  wary,
  onHeard,
}: EarOptions): Promise<Ear | null> => {
  if (!(await reachMic())) {
    return null;
  }
  let stretch = fresh();
  const unwatch = watchLevel(({ speaks }) => {
    const now = performance.now();
    const at = stretch;
    // A voice dips between syllables: three loud moments close together are enough.
    at.loud = speaks ? at.loud + 1 : Math.max(0, at.loud - 0.5);
    if (at.loud >= 3 && at.spokeAt === 0) {
      at.spokeAt = now;
    }
    const steady = looked(at, { speaks, wary: !at.talking && wary(), now });
    if (steady && !at.talking) {
      at.talking = true;
      onHeard("stretch-start");
    } else if (at.talking && speaks) {
      onHeard("speaking");
    }
    const fellQuiet =
      now - at.lastLoud > pauseMs && now - at.spokeAt > stretchLeastMs;
    if (at.talking && (fellQuiet || now - at.began > longestMs)) {
      stretch = fresh();
      onHeard("stretch-end");
    } else if (!at.talking && now - at.began > silenceMs) {
      stretch = fresh();
    }
  });
  // A stretch through the microphone let go of counts for nothing.
  const unchange = onMicChange(() => {
    stretch = fresh();
  });
  return {
    close: () => {
      unwatch();
      unchange();
    },
  };
};
