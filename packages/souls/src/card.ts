// The graphics card can go, and come back, at any time. While it is gone
// nothing is drawn, shown or asked for; what asked stays, and is drawn once
// it is back (engine/theatre.js). Whoever shows a Soul is told here, so that
// something else can stand in for it.

let back: PromiseWithResolvers<null> | null = null;
const heard = new Set<(here: boolean) => void>();
/** Tells `hear` each time the graphics card went, and when it is back. */
export const onCard = (hear: (here: boolean) => void): void => {
  heard.add(hear);
};
/** Once there is a graphics card to draw with: at once, unless it went. */
export const there = async (): Promise<void> => {
  await back?.promise;
};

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
  back?.resolve(null);
  back = null;
  for (const hear of heard) {
    hear(true);
  }
};

/** The one canvas everything is painted on, as soon as something was. */
let painted: EventTarget | undefined;
/** Hears the card go and come back from the first picture on. */
export const hearCard = ({ canvas }: WebGL2RenderingContext): void => {
  if (painted !== canvas) {
    painted = canvas;
    canvas.addEventListener("webglcontextlost", goes);
    canvas.addEventListener("webglcontextrestored", comes);
  }
};
