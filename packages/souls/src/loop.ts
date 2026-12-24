import {
  afresh,
  frame as paced,
  onStill,
  pace,
  spend,
} from "./drawing/pace.ts";
import { onCard } from "./drawing/sheet.ts";

// One loop for every Soul that moves on the page: only what is on screen is
// stepped, one at rest isn't, nothing runs in a hidden tab (the browser holds
// the frames back) and the loop ends with the last of them, or while there is
// no graphics card, or the computer can't keep up with them (pace.ts).

/** Steps one Soul; `pointer` is where the mouse is, far off the page where there is none. */
type Step = (seconds: number, pointer: { x: number; y: number }) => void;

interface Actor {
  step: Step;
  /** Whether it may be left as it is drawn now, where it doesn't move all the time. */
  rests: (() => boolean) | undefined;
  /** The time it has not been stepped for yet. */
  owed: number;
}

const away = { x: -9999, y: -9999 };
let pointer = away;
/** On screen, and not at rest. */
const live = new Set<Actor>();
let round = 0;
let frame = 0;
let last = 0;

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
    last = 0;
    afresh();
    window.removeEventListener("pointermove", moved);
    document.removeEventListener("pointerleave", gone);
  }
};

const tick = (now: number) => {
  const seconds = last === 0 ? 1 / 60 : Math.min(0.05, (now - last) / 1000);
  last = now;
  const from = performance.now();
  // Under load a page full of Souls takes turns, half of them each frame. Not a stage with one or two.
  round = 1 - round;
  const half = pace.half && live.size > 3;
  let at = 0;
  for (const actor of live) {
    at += 1;
    actor.owed += seconds;
    if (!half || at % 2 !== round) {
      actor.step(actor.owed, pointer);
      actor.owed = 0;
      if (actor.rests?.() === true) {
        live.delete(actor);
      }
    }
  }
  spend(performance.now() - from);
  frame = requestAnimationFrame(tick);
  paced(now);
  if (live.size === 0) {
    end();
  }
};

let card = true;
const run = () => {
  if (card && !pace.still && live.size > 0 && frame === 0) {
    window.addEventListener("pointermove", moved, { passive: true });
    document.addEventListener("pointerleave", gone);
    frame = requestAnimationFrame(tick);
  }
};
const go = (on: boolean) => {
  if (on) {
    run();
  } else {
    end();
  }
};
onCard((here) => {
  card = here;
  go(here);
});
onStill((still) => {
  go(!still);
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

/** A few small steps, for a Soul to be drawn in its first pose: until it `rests`. */
const pose = (step: Step, rests: Actor["rests"]): (() => void) => {
  let left = 12;
  const settle = () => {
    // What a step asks for is drawn right after it.
    if (left > 0 && rests?.() !== true) {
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
 * `rests`, until then. `still`, it only takes its first pose, and `rests`
 * says when it has.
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
      leave: pose(step, rests),
      wake: () => {
        // It stays in its pose.
      },
    };
  }
  const actor: Actor = { step, rests, owed: 0 };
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
