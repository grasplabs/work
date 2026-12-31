import type { Entrance, LookName, SoulDesign } from "@grasp-os/souls/draw";
import { useReducedMotion } from "@grasp-os/ui/lib/utils";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";

import { usePlain } from "../souls/drawing.ts";
import type { SoulArrival } from "./soul-arrival.tsx";

// How a Soul comes in on its page: each time that is opened it arrives in its
// own way (soul-arrival.tsx, loaded once it is drawn). Where that isn't there
// in time, it just rises.

/** How long a page may stand without its Soul, waiting for how that arrives. */
const WAIT_MS = 4000;

/**
 * `waits`: not to be seen yet. `comes`: it arrives. `stands`: it has. `rises`:
 * it comes up at once.
 */
type Phase = "comes" | "rises" | "stands" | "waits";

/** On to `next`, where it still is at `now`. */
const from =
  (now: Phase, next: Phase) =>
  (phase: Phase): Phase =>
    phase === now ? next : phase;

const load = async () => {
  try {
    const { SoulArrival: Arrival } = await import("./soul-arrival.tsx");
    return { Arrival };
  } catch {
    // It rises as it does without.
    return null;
  }
};

export const useArrival = ({
  design: { soul, colours },
  asleep,
}: {
  design: SoulDesign & { soul: LookName };
  asleep: boolean;
}): {
  phase: Phase;
  /** What is round it as it arrives. */
  round: ReactNode;
  /** How it arrives, for its figure. */
  entrance: Entrance | undefined;
  /** Its figure is drawn. */
  onDrawn: () => Promise<void> | void;
} => {
  const plain = usePlain();
  const reduced = useReducedMotion();
  const [phase, setPhase] = useState<Phase>("waits");
  const [round, setRound] = useState<{ Arrival: typeof SoulArrival }>();
  const [entrance, setEntrance] = useState<Entrance>();
  /** The shape it comes in: each does so in a way of its own. */
  const [shape, setShape] = useState(soul);
  const arriving = phase === "waits" || phase === "comes";
  // Then it is over for good: it doesn't start anew once that has passed.
  if (reduced && phase !== "stands") {
    // Nor does it rise, should they want motion again.
    setPhase("stands");
  } else if (arriving && (asleep || plain)) {
    setPhase(phase === "waits" ? "rises" : "stands");
  }
  if (shape !== soul) {
    setShape(soul);
    // Seen half-way in one shape, it just stands there in the other.
    if (phase === "comes") {
      setPhase("stands");
    }
  }
  const waits = phase === "waits";
  useEffect(() => {
    let late: ReturnType<typeof setTimeout> | undefined;
    // In a tab nobody has turned to yet nothing is drawn: it waits from the first frame there.
    const first = requestAnimationFrame(() => {
      if (waits) {
        late = setTimeout(setPhase, WAIT_MS, from("waits", "rises"));
      }
    });
    return () => {
      cancelAnimationFrame(first);
      clearTimeout(late);
    };
  }, [waits]);
  if (!arriving) {
    return {
      phase,
      round: null,
      entrance: undefined,
      onDrawn: () => {
        // It comes up by itself.
      },
    };
  }
  return {
    phase,
    round:
      round === undefined ? null : (
        <round.Arrival
          colours={colours}
          onEnd={() => {
            setPhase("stands");
          }}
          onReady={setEntrance}
          onStart={() => {
            // Not once it rose, having taken too long.
            setPhase(from("waits", "comes"));
          }}
          seen={phase === "comes"}
          soul={soul}
        />
      ),
    entrance,
    onDrawn: async () => {
      const loaded = await load();
      if (loaded === null) {
        setPhase("rises");
      } else {
        setRound(loaded);
      }
    },
  };
};
