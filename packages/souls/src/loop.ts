import { createClock } from "#engine/film/pace.js";

import { onCard } from "./card.ts";

// One loop for every Soul that moves on the page: only what is on screen is
// stepped, one at rest isn't, nothing runs in a hidden tab (the browser holds
// the frames back) and the loop ends with the last of them, or while there is
// no graphics card. Where the computer can't keep up, the engine draws less
// (engine/film/pace.js).

/** Steps one Soul; `pointer` is where the mouse is, far off the page where there is none. */
type Step = (seconds: number, pointer: { x: number; y: number }) => void;

interface Actor {
  step: Step;
  /** Whether it may be left as it is drawn now, where it doesn't move all the time. */
  rests: (() => boolean) | undefined;
}

const away = { x: -9999, y: -9999 };
let pointer = away;
/** On screen, and not at rest. */
const live = new Set<Actor>();
let frame = 0;
/** Turns the browser's frames into even steps. */
let clock = createClock();

const moved = ({ clientX, clientY }: PointerEvent) => {
  pointer = { x: clientX, y: clientY };
};
const gone = () => {
  pointer = away;
};

const end = () => {
  if (frame !== 0) {
    cancelAnimationFrame(frame);
    frame = 0;
    window.removeEventListener("pointermove", moved);
    document.removeEventListener("pointerleave", gone);
  }
};

const tick = (now: number) => {
  const seconds = Math.min(0.05, clock(now));
  // Asked for first: whatever goes wrong with one of them, the others go on.
  frame = requestAnimationFrame(tick);
  for (const actor of live) {
    actor.step(seconds, pointer);
    if (actor.rests?.() === true) {
      live.delete(actor);
    }
  }
  if (live.size === 0) {
    end();
  }
};

let card = true;
const run = () => {
  if (card && live.size > 0 && frame === 0) {
    window.addEventListener("pointermove", moved, { passive: true });
    document.addEventListener("pointerleave", gone);
    clock = createClock();
    frame = requestAnimationFrame(tick);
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
  live.add(actor);
  run();
};
const leave = (actor: Actor) => {
  live.delete(actor);
  if (live.size === 0) {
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

/** A Soul's place in the loop. */
export interface Place {
  leave: () => void;
  /** Steps one at rest again, until it `rests` once more. */
  wake: () => void;
}

/**
 * Runs `step` while `element` is on screen and, where it says when it
 * `rests`, until then. `still`, it only takes its first pose.
 */
export const onStage = (
  element: Element,
  step: Step,
  {
    rests,
    still = false,
  }: { rests?: (() => boolean) | undefined; still?: boolean } = {}
): Place => {
  if (still) {
    return {
      leave: pose(step),
      wake: () => {
        // It stays in its pose.
      },
    };
  }
  const actor: Actor = { step, rests };
  let here = false;
  const watch = new IntersectionObserver((seen) => {
    // Several at once on a busy page: the last is how it stands now.
    here = seen.at(-1)?.isIntersecting === true;
    if (here) {
      enter(actor);
    } else {
      leave(actor);
    }
  });
  watch.observe(element);
  return {
    leave: () => {
      watch.disconnect();
      leave(actor);
    },
    wake: () => {
      if (here) {
        enter(actor);
      }
    },
  };
};
