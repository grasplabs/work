import { useSyncExternalStore } from "react";

// The code that draws Souls, loaded with the first one on screen. Where this
// browser can't run it (it takes WebGL2), or it didn't load, a plain head
// stands in for each (plain-head.tsx).

let plain = false;
const heard = new Set<() => void>();

const hear = (tell: () => void) => {
  heard.add(tell);
  return () => {
    heard.delete(tell);
  };
};

/** Whether the plain head stands in for each Soul. */
export const usePlain = (): boolean => useSyncExternalStore(hear, () => plain);

const load = async () => {
  const [draw, loop] = await Promise.all([
    import("@grasp-os/souls/draw"),
    import("@grasp-os/souls/loop"),
  ]);
  return { ...draw, ...loop };
};

/** What draws them; nothing where it can't. */
export const loadDrawing = async () => {
  try {
    const drawing = await load();
    if (drawing.supported()) {
      return drawing;
    }
  } catch {
    // It didn't load: the plain head says no less.
  }
  plain = true;
  for (const tell of heard) {
    tell();
  }
  return null;
};
