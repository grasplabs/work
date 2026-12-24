// When Stephen hugs the person's Souls (use-hug.ts): now and then, by himself.
// After one the next moment is picked at random, hours away, and kept in this
// browser. Once it has come he waits until the page has been quiet for a while.

/** The time and the chance it goes by, passed in so that a test need not wait. */
export interface Chance {
  /** Now, in ms. */
  now: () => number;
  /** From 0 up to 1. */
  random: () => number;
}

const MINUTE = 60_000;
/** How long after one the next may come, at least and at most. */
const APART = [120 * MINUTE, 360 * MINUTE] as const;
/** The same for the first one ever, from when the person first sees the line. */
const FIRST = [MINUTE, 4 * MINUTE] as const;
/** How long the page has been quiet before he begins. */
const QUIET = [5000, 20_000] as const;
/** How often he looks whether his moment has come, and from then on whether the page is quiet. */
const REST = MINUTE / 2;
const LOOK = 500;

const within = (
  { random }: Chance,
  [least, most]: readonly [number, number]
): number => least + (most - least) * random();

/** The moment of the next one, after one now. */
export const nextHug = (chance: Chance): number =>
  chance.now() + within(chance, APART);

/** Watches for his moment. Ends it. */
export const watchForHug = (
  chance: Chance,
  {
    kept,
    keep,
    quiet,
    play,
  }: {
    /** The next moment as it is kept; none before the first. */
    kept: () => number | undefined;
    keep: (moment: number) => void;
    /** Whether nothing is in his way now. */
    quiet: () => boolean;
    play: () => void;
  }
): (() => void) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** When he begins, if it stays quiet. */
  let begins: number | undefined;
  const look = () => {
    const now = chance.now();
    let due = kept();
    // None yet, or one from before the clock was put back.
    if (due === undefined || due > now + APART[1]) {
      due = now + within(chance, FIRST);
      keep(due);
    }
    // Before he begins, which may end this.
    timer = setTimeout(look, now < due ? Math.min(due - now, REST) : LOOK);
    if (now < due || !quiet()) {
      begins = undefined;
    } else {
      begins ??= now + within(chance, QUIET);
      if (now >= begins) {
        begins = undefined;
        play();
      }
    }
  };
  timer = setTimeout(look, LOOK);
  return () => {
    clearTimeout(timer);
  };
};
