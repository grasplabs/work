import { useReducedMotion } from "@grasp-os/ui/lib/utils";
import { useSyncExternalStore } from "react";

// The code that draws Souls, loaded with the first one on screen. Where this
// browser can't run it (it takes WebGL2), it didn't load, or the graphics card
// went and stays away, a plain head stands in for each (plain-head.tsx). Where
// it can, but not nearly as fast as they move, they stand still.

/** How long the graphics card may be gone before the plain heads stand in. */
const AWAY_MS = 3000;

let plain = false;
let slow = false;
const heard = new Set<() => void>();
const say = () => {
  for (const tell of heard) {
    tell();
  }
};
const stand = (inPlain: boolean) => {
  if (plain !== inPlain) {
    plain = inPlain;
    say();
  }
};
const hear = (tell: () => void) => {
  heard.add(tell);
  return () => {
    heard.delete(tell);
  };
};

/** Whether the plain head stands in for each Soul. */
export const usePlain = (): boolean => useSyncExternalStore(hear, () => plain);

/** Whether Souls hold still here: less motion is asked for, or the computer can't keep up with them. */
export const useMotionless = (): boolean => {
  const reduced = useReducedMotion();
  const still = useSyncExternalStore(hear, () => slow || plain);
  return reduced || still;
};

const load = async () => {
  try {
    const [draw, loop] = await Promise.all([
      import("@grasp-os/souls/draw"),
      import("@grasp-os/souls/loop"),
    ]);
    if (draw.supported()) {
      let away: ReturnType<typeof setTimeout> | undefined;
      draw.onCard((here) => {
        clearTimeout(away);
        if (here) {
          stand(false);
        } else {
          away = setTimeout(stand, AWAY_MS, true);
        }
      });
      draw.onStill((still) => {
        slow = still;
        say();
      });
      return { ...draw, ...loop };
    }
  } catch {
    // It didn't load: the plain head says no less.
  }
  stand(true);
  return null;
};
let loading: ReturnType<typeof load> | undefined;

/** What draws them; nothing where it can't. */
export const loadDrawing = async () => {
  loading ??= load();
  return await loading;
};
