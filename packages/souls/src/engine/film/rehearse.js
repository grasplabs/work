// The first time anything runs in a browser it is slow: the browser only reads what stands there, and makes something quick of it once it
// has gone through it often enough. So that this does not happen while he comes in, a double whom nobody sees goes through his
// introduction before, a little in every frame in which he waits anyway. And before many of them play a scene, doubles of all do.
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
 * For what takes longer than a frame has room for, such as finding out where everybody stands in a hug. making: a generator that stops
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

/**
 * The same as `rehearse` for a whole scene, such as a hug. prepare: what `inSteps` has made of it. people, options: what it is called
 * with; each of the people has a `soul`. The scene has step(dt), its `time`, and how `long` it is.
 */
export function rehearseScene(prepare, people, options) {
  const doubles = [];
  let ready = null;
  let scene = null;
  return (ms) => {
    const end = performance.now() + ms;
    while (doubles.length < people.length) {
      const one = people[doubles.length];
      doubles.push({ ...one, soul: createSoul(one.soul.name, { seed: 3 + doubles.length }) });
      if (performance.now() >= end) return true;
    }
    ready ??= prepare(doubles, options);
    if (ready.go(end - performance.now())) return true;
    scene ??= ready.begin();
    while (scene.time < scene.long && performance.now() < end) scene.step(STEP);
    return scene.time < scene.long;
  };
}

const known = new Set(); // the scenes that doubles have gone through on this page, or that somebody has seen: once is enough

/**
 * Scenes that the same people can play, made ready before anybody asks for one of them. scenes: { name: what `inSteps` has made of it }.
 * now(): the people and the options as they are at this moment, [people, options], or null while there is nothing to be made ready.
 */
export function readiness(scenes, now) {
  const all = Object.entries(scenes);
  const ready = new Map(); // by name: { like: what it was made of, scene }
  let rehearsal = null;
  return {
    /** Goes on with it for so many milliseconds: first all of them are worked out, then doubles go through them. Says whether something is left. */
    go(ms) {
      for (const [name, prepare] of all) {
        if (!ready.has(name)) {
          const like = now();
          if (!like) return false;
          ready.set(name, { like, scene: prepare(...like) });
        }
        if (ready.get(name).scene.go(ms)) return true;
      }
      for (const [name, prepare] of all) {
        if (known.has(prepare)) continue;
        rehearsal ??= rehearseScene(prepare, ...ready.get(name).like);
        if (!rehearsal(ms)) {
          rehearsal = null;
          known.add(prepare);
        }
        return true;
      }
      return false;
    },
    /** Begins one of them with who is there now, `like`. same(a, b): whether what is ready was made of the same. */
    begin(name, like, same = () => true) {
      const mine = ready.get(name);
      ready.delete(name);
      known.add(scenes[name]);
      rehearsal = null;
      return (mine && same(mine.like, like) ? mine.scene : scenes[name](...like)).begin();
    },
    /** They stand somewhere else now, or somebody else does. */
    forget() { ready.clear(); },
  };
}
