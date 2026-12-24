import { afresh, frame as paced, pace, spend } from "./drawing/pace.ts";
import { onCard } from "./drawing/sheet.ts";

// One loop for every Soul that moves on the page: only what is on screen is
// stepped, nothing runs in a hidden tab (the browser holds the frames back)
// and the loop ends with the last of them, or while there is no graphics card.

/** Steps one Soul; `pointer` is where the mouse is, far off the page where there is none. */
type Step = (seconds: number, pointer: { x: number; y: number }) => void;

interface Actor {
  step: Step;
  /** The time it has not been stepped for yet. */
  owed: number;
}

const away = { x: -9999, y: -9999 };
let pointer = away;
const seen = new Set<Actor>();
let round = 0;
let frame = 0;
let last = 0;

const moved = ({ clientX, clientY }: PointerEvent) => {
  pointer = { x: clientX, y: clientY };
};
const gone = () => {
  pointer = away;
};

const tick = (now: number) => {
  const seconds = last === 0 ? 1 / 60 : Math.min(0.05, (now - last) / 1000);
  last = now;
  const from = performance.now();
  // Under load a page full of Souls takes turns, half of them each frame. Not a stage with one or two.
  round = 1 - round;
  const half = pace.half && seen.size > 3;
  let at = 0;
  for (const actor of seen) {
    at += 1;
    actor.owed += seconds;
    if (!half || at % 2 !== round) {
      actor.step(actor.owed, pointer);
      actor.owed = 0;
    }
  }
  spend(performance.now() - from);
  paced(now);
  frame = requestAnimationFrame(tick);
};

let card = true;
const run = () => {
  if (card && seen.size > 0 && frame === 0) {
    window.addEventListener("pointermove", moved, { passive: true });
    document.addEventListener("pointerleave", gone);
    frame = requestAnimationFrame(tick);
  }
};
const end = () => {
  if (frame !== 0) {
    cancelAnimationFrame(frame);
    frame = 0;
    last = 0;
    afresh();
    window.removeEventListener("pointermove", moved);
    document.removeEventListener("pointerleave", gone);
  }
};
onCard((here) => {
  card = here;
  if (here) {
    run();
  } else {
    end();
  }
});

const enter = (actor: Actor) => {
  seen.add(actor);
  run();
};
const leave = (actor: Actor) => {
  seen.delete(actor);
  if (seen.size === 0) {
    end();
  }
};

/** A few small steps, for a Soul to be drawn in its first pose. */
const pose = (step: Step): (() => void) => {
  let left = 12;
  const settle = () => {
    if (left > 0) {
      left -= 1;
      step(0.001, away);
      requestAnimationFrame(settle);
    }
  };
  settle();
  return () => {
    left = 0;
  };
};

/**
 * Runs `step` while `element` is on screen, until the returned function
 * runs. Under reduced motion it only takes its first pose.
 */
export const onStage = (element: Element, step: Step): (() => void) => {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    return pose(step);
  }
  const actor: Actor = { step, owed: 0 };
  const watch = new IntersectionObserver(([entry]) => {
    if (entry?.isIntersecting === true) {
      enter(actor);
    } else {
      leave(actor);
    }
  });
  watch.observe(element);
  return () => {
    watch.disconnect();
    leave(actor);
  };
};
