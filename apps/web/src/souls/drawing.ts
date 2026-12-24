import { useSyncExternalStore } from "react";

// The code that draws Souls, loaded with the first one on screen. Where this
// browser can't run it (it takes WebGL2 and a graphics card), it didn't load,
// or the card went and stays away, a plain head stands in for each
// (plain-head.tsx).

/** How long the graphics card may be gone before the plain heads stand in. */
const AWAY_MS = 3000;

let plain = false;
const heard = new Set<() => void>();
const stand = (inPlain: boolean) => {
  if (plain !== inPlain) {
    plain = inPlain;
    for (const tell of heard) {
      tell();
    }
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
      return { ...draw, ...loop };
    }
  } catch {
    // It didn't load: the plain head says no less.
  }
  stand(true);
  return null;
};
export type Drawing = NonNullable<Awaited<ReturnType<typeof load>>>;
let loading: ReturnType<typeof load> | undefined;

/** What draws them; nothing where it can't. */
export const loadDrawing = async () => {
  loading ??= load();
  return await loading;
};
