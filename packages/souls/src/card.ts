import { supported, takePlace } from "#engine/theatre.js";

// The graphics card can go, and come back, at any time. While it is gone
// nothing is drawn, shown or asked for; what asked stays, and is drawn once
// it is back (engine/theatre.js). Whoever shows a Soul is told here, so that
// something else can stand in for it.

let back: PromiseWithResolvers<null> | null = null;
const heard = new Set<(here: boolean) => void>();
/** Tells `hear` each time the graphics card went, and when it is back; at once, where it is gone now. */
export const onCard = (hear: (here: boolean) => void): void => {
  heard.add(hear);
  if (back !== null) {
    hear(false);
  }
};
/** Once there is a graphics card to draw with: at once, unless it went. */
export const there = async (): Promise<void> => {
  await back?.promise;
};
/** Whether the graphics card is gone just now. */
export const cardGone = (): boolean => back !== null;

/** It went, or what it is to draw with doesn't run on it, which is as good as gone. */
export const goes = (): void => {
  if (back === null) {
    back = Promise.withResolvers<null>();
    for (const hear of heard) {
      hear(false);
    }
  }
};
const comes = () => {
  // The browser goes on without it (engine/theatre.js).
  if (!supported()) {
    return;
  }
  back?.resolve(null);
  back = null;
  for (const hear of heard) {
    hear(true);
  }
};

let watched = false;
/** Hears the card go and come back, as soon as anything is to be drawn: everything on a page is painted on one canvas. */
export const watchCard = (): void => {
  if (watched || !supported()) {
    return;
  }
  watched = true;
  // Its only turn to paint is where it is handed that canvas.
  const seat = takePlace({
    names: () => [],
    paint: ({ painter: { gl } }) => {
      gl.canvas.addEventListener("webglcontextlost", goes);
      gl.canvas.addEventListener("webglcontextrestored", comes);
      seat.leave();
    },
    failed: () => {
      goes();
      seat.leave();
    },
  });
  seat.ask();
};
