import { durations } from "@grasp-os/ui/lib/tokens.values";
import { nothing, useReducedMotion } from "@grasp-os/ui/lib/utils";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

// The New agent stage goes from step to step in three beats, like a small
// scene change: the step's words sink away (`leaving`), the Orb has the
// canvas to itself while its surroundings change to the next step's
// (`alone`), then the next step's words rise in (`here`). Each beat is
// within Grasp's 300 ms, on Damsko's own times. Under reduced motion there
// are no beats: the next step is simply there.

/** How long the first two beats last, in ms; the last is CSS alone. */
export interface Beats {
  leave: number;
  alone: number;
}

export const stageBeats: Beats = {
  leave: durations.leave,
  alone: durations.ui,
};

/** Where the stage is between two steps. */
export type BeatPhase = "here" | "leaving" | "alone";

interface Scene<Step> {
  step: Step;
  next: Step;
  phase: BeatPhase;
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
      { duration: durations.ui, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }
    );
  }
};

/**
 * The step on stage and its beat, the scene (`sceneRef`: the Orb and what
 * stands round it) gliding to its place in each. Until `ready` the Orb is alone. `goTo` plays the change to
 * another step; asked while one is playing, it does nothing, so a double
 * press never skips a step.
 */
export const useStageBeats = <Step extends string>(
  first: Step,
  { leave, alone }: Beats,
  ready: boolean
) => {
  const still = useReducedMotion();
  const sceneRef = useRef<HTMLDivElement>(null);
  const stoodRef = useRef<number | undefined>(undefined);
  const layoutRef = useRef<string | undefined>(undefined);
  const [scene, setScene] = useState<Scene<Step>>({
    step: first,
    next: first,
    phase: "here",
  });
  const { phase, step } = scene;
  const shown: BeatPhase = ready ? phase : "alone";

  useEffect(() => {
    if (phase === "here") {
      return nothing;
    }
    const timer = setTimeout(
      () => {
        if (sceneRef.current !== null) {
          stoodRef.current = middleOf(sceneRef.current);
        }
        setScene((now) =>
          now.phase === "leaving"
            ? { step: now.next, next: now.next, phase: "alone" }
            : { ...now, phase: "here" }
        );
      },
      phase === "leaving" ? leave : alone
    );
    return () => {
      clearTimeout(timer);
    };
  }, [phase, leave, alone]);

  useLayoutEffect(() => {
    const layout = `${step} ${shown}`;
    const element = sceneRef.current;
    if (element === null || still || layout === layoutRef.current) {
      return;
    }
    const opening = layoutRef.current === undefined;
    layoutRef.current = layout;
    if (opening) {
      stoodRef.current = middleOf(element);
    } else if (shown !== "leaving" && stoodRef.current !== undefined) {
      // As the words leave, nothing has moved yet.
      glide(element, stoodRef.current);
    }
  });

  const goTo = (next: Step) => {
    setScene((now) => {
      if (now.phase !== "here" || now.step === next) {
        return now;
      }
      return leave + alone === 0
        ? { step: next, next, phase: "here" }
        : { ...now, next, phase: "leaving" };
    });
  };
  return { step, phase: shown, goTo, sceneRef };
};
