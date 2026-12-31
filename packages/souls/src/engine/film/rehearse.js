// The first time anything runs in a browser it is slow: the browser only reads what stands there, and makes something quick of it once it
// has gone through it often enough. So that this does not happen while he comes in, a double whom nobody sees goes through his
// introduction before, a little in every frame in which he waits anyway.
import { camera } from "./math.js";
import { createSoul } from "./soul.js";

const STEP = 1 / 30;
const from = camera([0, 2.2, 12.8], [0, 1.32, 0], 0.285, 1);

/**
 * take: the introduction of whoever is called `name`. What it gives back is called as often as there is time, each time with how
 * many milliseconds there are, and says whether there is still something left of it. A few hundredths of a second do most of the good.
 * watch: is told after each of its steps where he is now, (soul, t): so whoever wants to know what is coming knows it before him.
 */
export function rehearse(name, take, watch = null) {
  let double = null;
  let t = 0;
  return (ms) => {
    const end = performance.now() + ms;
    if (!double) {
      double = createSoul(name, { seed: 3 });
      double.play(take);
    }
    while (t < take.long && performance.now() < end) {
      double.step(STEP, from, [300, 300]);
      t += STEP;
      watch?.(double, t);
    }
    return t < take.long;
  };
}

/**
 * For what takes longer than a frame has room for, such as finding out where everybody lies at Home. making: a generator that stops
 * (`yield`) every now and then, and gives back how it begins. What comes out of here is called like it and gives { go, begin }: go(ms)
 * goes on with it for about so long and says whether something is left; begin() does what is left, and begins.
 */
export const inSteps = (making) => (...what) => {
  const work = making(...what);
  let begin = null;
  const go = (ms = Infinity) => {
    const end = performance.now() + ms;
    while (!begin && performance.now() < end) begin = work.next().value ?? null;
    return !begin;
  };
  return { go, begin: () => (go(), begin()) };
};
