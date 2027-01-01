import { onBusy } from "./busy.ts";

// The life of a Soul that is one of many on a page. It is at rest nearly all the
// time, when it costs nothing: of twenty only a few move at once. Every few
// seconds, each at its own moment, it blinks or looks beside it. A pointer that
// comes near it follows, and when somebody types it looks at that for a while.

/** It stirs after so long at least, and so much later at most, in ms. */
const LEAST = 2200;
const MORE = 4600;
/** So near a pointer has to come, in px. */
const BESIDE = 280;
/** It goes on looking for so long after the pointer moved last, in ms. */
const LINGERS = 900;

/** What it looks at, from when until when. */
interface Look {
  x: number;
  y: number;
  /** How far off that may be, in px, for it to look: any distance, where it is typed at. */
  near: number;
  from: number;
  until: number;
}

export interface Life {
  /** What it looks at now. */
  readonly look: Look | undefined;
  leave: () => void;
}

/** From `least` on, up to `more` later. */
const about = (least: number, more: number): number =>
  least + Math.random() * more;

/** Has the one in `box` live so: `stir` is a moment of its own, `wake` once it is to look. */
export const liveIn = (
  box: Element,
  { stir, wake }: { stir: () => void; wake: () => void }
): Life => {
  let look: Look | undefined;
  /** It looks up again at who types from then on, not at each letter. */
  let again = 0;
  let turns: ReturnType<typeof setTimeout> | undefined;
  let stirs: ReturnType<typeof setTimeout>;
  const stirIn = (ms: number) => {
    stirs = setTimeout(() => {
      stir();
      stirIn(about(LEAST, MORE));
    }, ms);
  };
  // The first of them soon: a page is seen to be alive.
  stirIn(about(300, MORE));
  const looks = (next: Look, now: number) => {
    look = next;
    clearTimeout(turns);
    turns = setTimeout(wake, next.from - now);
  };
  const leave = onBusy(({ x, y, typed }) => {
    const now = performance.now();
    if (typed) {
      if (now >= again) {
        const from = now + about(0, 900);
        const until = from + about(1400, 1600);
        again = until + about(LEAST, MORE);
        looks({ x, y, near: Infinity, from, until }, now);
      }
      return;
    }
    const { left, top, width, height } = box.getBoundingClientRect();
    if (Math.hypot(x - left - width / 2, y - top - height * 0.3) < BESIDE) {
      const from =
        look !== undefined && now < look.until
          ? look.from
          : now + about(0, 220);
      looks({ x, y, near: BESIDE, from, until: now + LINGERS }, now);
    }
  });
  return {
    get look() {
      const now = performance.now();
      return look !== undefined && now >= look.from && now < look.until
        ? look
        : undefined;
    },
    leave: () => {
      clearTimeout(stirs);
      clearTimeout(turns);
      leave();
    },
  };
};
