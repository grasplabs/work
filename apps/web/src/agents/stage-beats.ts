import { durations } from "@grasp-os/ui/lib/tokens.values";
import { nothing, useReducedMotion } from "@grasp-os/ui/lib/utils";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

// The New agent stage goes from step to step as one small scene change: the
// step's words sink away, then, all at once, the Orb glides to its next
// place, its surroundings change and the next step's words rise in. From
// the press to the end it is one answer of the interface, so both beats
// together last `durations.ui`, on Damsko's own times. Under reduced motion
// there are none: the next step is simply there.

/** How long the stage's two beats last, in ms: the second starts as the first ends. */
export const stageBeats = {
  leave: durations.stagger,
  arrive: durations.press,
} as const;

/** Where the stage is: the Orb alone until its page is read, then at a step or between two. */
export type BeatPhase = "alone" | "here" | "leaving";

interface Scene<Step> {
  step: Step;
  /** The step it goes to, while it leaves this one. */
  next?: Step;
}

/** How far down the window the middle of `element` stands. */
const middleOf = (element: HTMLElement): number => {
  const { top, height } = element.getBoundingClientRect();
  return top + height / 2;
};

/** The scene goes from `from` to where it now rests: the layout itself changed at once. */
const glide = (scene: HTMLElement, from: number) => {
  // Measured where it rests, not where an unfinished glide has it.
  for (const gliding of scene.getAnimations()) {
    gliding.cancel();
  }
  const way = from - middleOf(scene);
  if (Math.abs(way) > 1) {
    scene.animate(
      [
        { transform: `translateY(${String(way)}px)` },
        { transform: "translateY(0)" },
      ],
      { duration: stageBeats.arrive, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }
    );
  }
};

/**
 * The step on stage and its beat, the scene (`sceneRef`: the Orb and what
 * stands round it) gliding to its place in each. Until `ready` the Orb is
 * alone. `goTo` plays the change to another step; asked while one is
 * playing, it does nothing, so a double press never skips a step.
 */
export const useStageBeats = <Step extends string>(
  first: Step,
  ready: boolean
) => {
  const still = useReducedMotion();
  const sceneRef = useRef<HTMLDivElement>(null);
  const stoodRef = useRef<number | undefined>(undefined);
  const layoutRef = useRef<string | undefined>(undefined);
  const [scene, setScene] = useState<Scene<Step>>({ step: first });
  const { step, next } = scene;

  useEffect(() => {
    if (next === undefined) {
      return nothing;
    }
    const timer = setTimeout(() => {
      if (sceneRef.current !== null) {
        stoodRef.current = middleOf(sceneRef.current);
      }
      setScene({ step: next });
    }, stageBeats.leave);
    return () => {
      clearTimeout(timer);
    };
  }, [next]);

  useLayoutEffect(() => {
    const layout = `${step} ${String(ready)}`;
    const element = sceneRef.current;
    if (element === null || still || layout === layoutRef.current) {
      return;
    }
    const opening = layoutRef.current === undefined;
    layoutRef.current = layout;
    if (opening) {
      stoodRef.current = middleOf(element);
    } else if (stoodRef.current !== undefined) {
      glide(element, stoodRef.current);
    }
  });

  const goTo = (to: Step) => {
    setScene((now) => {
      if (now.next !== undefined || now.step === to) {
        return now;
      }
      return still ? { step: to } : { ...now, next: to };
    });
  };
  let phase: BeatPhase = next === undefined ? "here" : "leaving";
  if (!ready) {
    phase = "alone";
  }
  return { step, phase, goTo, sceneRef };
};
