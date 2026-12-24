import type { Entrance, SoulDesign } from "@grasp-os/souls/draw";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";

import { usePlain } from "../souls/drawing.ts";
import type { SoulArrival } from "./soul-arrival.tsx";

// How a Soul comes in on its page: the first time it is opened in this window
// it arrives in its own way (soul-arrival.tsx, loaded once it is drawn). After
// that, or where that isn't there in time, it rises as it always does.

/** Those that have arrived in this window. */
const met = new Set<string>();
/** How long a page may stand without its Soul, waiting for how that arrives. */
const WAIT_MS = 1500;

/**
 * `waits`: not to be seen yet. `comes`: it arrives. `stands`: it has. `rises`:
 * it comes up at once.
 */
type Phase = "comes" | "rises" | "stands" | "waits";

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
  id,
  design: { soul, colours },
  asleep,
}: {
  id: string;
  design: SoulDesign;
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
  const [phase, setPhase] = useState<Phase>(() =>
    asleep ||
    met.has(id) ||
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
      ? "rises"
      : "waits"
  );
  const [round, setRound] = useState<{ Arrival: typeof SoulArrival }>();
  const [entrance, setEntrance] = useState<Entrance>();
  const arriving =
    !plain && !asleep && (phase === "waits" || phase === "comes");
  useEffect(() => {
    let late: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      setPhase((now) => (now === "waits" ? "rises" : "stands"));
    };
    if (arriving) {
      // Nobody sees the rest of it.
      document.addEventListener("visibilitychange", stop);
      if (phase === "waits") {
        late = setTimeout(stop, WAIT_MS);
      }
    }
    return () => {
      clearTimeout(late);
      document.removeEventListener("visibilitychange", stop);
    };
  }, [arriving, phase]);
  if (!arriving) {
    return {
      phase: phase === "stands" ? phase : "rises",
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
      round === undefined || soul === "cairn" || soul === "sol" ? null : (
        <round.Arrival
          colours={colours}
          onEnd={() => {
            setPhase("stands");
          }}
          onReady={setEntrance}
          onStart={() => {
            met.add(id);
            setPhase("comes");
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
