import type { HeadDesign } from "@grasp-os/souls/design";
import type { Head } from "@grasp-os/souls/draw";
import { useEffect, useEffectEvent, useSyncExternalStore } from "react";

import { loadDrawing } from "./drawing.ts";
import { keepStill, keptStill } from "./kept-stills.ts";

// The still a small head is at rest: one frame of the very head that moves
// when it is pointed at, facing front. Each look is drawn once for each size
// it is shown at, pixel for pixel, and kept in this browser, so it is there
// from the first paint.

/** How open the eyes are: awake, asleep, or stirring. */
export type Lids = "half" | "open" | "shut";
const lidsOf = { open: 1, shut: 0, half: 0.32 };

/** So wide a head's canvas is, in heads: its crown and its hops have room. */
const ROOM = 2.5;
/** How far a head's light goes on past its box, as a share of that. */
const LIGHT = 0.3;
/** How long a head finds its place before it is drawn, in steps of a sixtieth of a second. */
const SETTLING = 45;
/** So many looks are drawn beside each other. */
const ABREAST = 3;

const heard = new Set<() => void>();

/** The screen's own pixels to one of the page's, as heads are drawn. */
const sharpness = (): number => Math.min(3, window.devicePixelRatio);

/** A head with its eyes so, by name: asleep all of a shape are the same, whatever their hue. */
const nameOf = ({ name, soul }: HeadDesign, lids: Lids): string =>
  `${lids === "open" ? name : soul}-${lids}`;
const stillName = (name: string, side: number): string =>
  `${name}-${Math.round(side * sharpness())}`;

/** Where a head's canvas goes in a box of `side` px, on whole pixels of the screen. */
export const placeIn = ({ head }: HeadDesign, side: number) => {
  const sharp = sharpness();
  const size = side * head.size;
  const wide = Math.round(size * ROOM * sharp);
  const at = (off: number) =>
    Math.round((side * sharp - wide) / 2 - off * side * sharp) / sharp;
  return { size, wide: wide / sharp, left: at(head.x), top: at(head.y) };
};

/** Where its still goes over that box, its light with it: as wide as high. */
export const stillIn = (side: number) => {
  const sharp = sharpness();
  const light = Math.round(side * LIGHT * sharp);
  return {
    wide: (Math.round(side * sharp) + 2 * light) / sharp,
    at: -light / sharp,
  };
};

/** Lets a head just made find its place. Whether it did: its player waits its turn on a full page. */
export const settled = (head: Head): boolean => {
  for (let step = 0; step < SETTLING; step += 1) {
    head.step(1 / 60);
  }
  return head.ready;
};

interface Wanted {
  design: HeadDesign;
  lids: Lids;
  /** The boxes' sides, in the page's pixels, and whether each one's still stays in the browser. */
  sides: Map<number, boolean>;
}
const waiting = new Map<string, Wanted>();
let drawing = 0;

const drawOne = async ({ design, lids, sides }: Wanted) => {
  const draw = await loadDrawing();
  if (draw === null) {
    return;
  }
  const nextFrame = async () => {
    // None comes while the graphics card is gone.
    await draw.there();
    const frame = Promise.withResolvers<number>();
    requestAnimationFrame(frame.resolve);
    await frame.promise;
  };
  const head = draw.mountHead(design, { lids: lidsOf[lids] });
  try {
    // Frames, one after the other: heads are drawn on the page's one sheet, once its shaders are there.
    /* oxlint-disable no-await-in-loop -- a try a frame, a size at a time */
    while (!settled(head)) {
      await nextFrame();
    }
    for (const [side, stays] of sides) {
      const { size, left, top } = placeIn(design, side);
      const { wide, at } = stillIn(side);
      const canvas = document.createElement("canvas");
      // Read back, so it is kept where that is quick.
      canvas.getContext("2d", { willReadFrequently: true });
      const paper = { canvas, size, drawn: false };
      while (!paper.drawn) {
        head.draw(paper);
        await nextFrame();
      }
      const sharp = sharpness();
      const picture = document.createElement("canvas");
      picture.width = Math.round(wide * sharp);
      picture.height = picture.width;
      picture
        .getContext("2d")
        ?.drawImage(
          canvas,
          Math.round((left - at) * sharp),
          Math.round((top - at) * sharp)
        );
      keepStill(
        stillName(nameOf(design, lids), side),
        picture.toDataURL(),
        stays
      );
    }
    /* oxlint-enable no-await-in-loop */
  } finally {
    head.stop();
  }
};

const drawNext = async (): Promise<void> => {
  const [first] = waiting;
  if (first === undefined || drawing >= ABREAST) {
    return;
  }
  const [key, wanted] = first;
  waiting.delete(key);
  drawing += 1;
  // The others that may go beside it.
  void drawNext();
  try {
    await drawOne(wanted);
  } finally {
    // However it went, the next has its turn.
    drawing -= 1;
    for (const tell of heard) {
      tell();
    }
    void drawNext();
  }
};

const ask = (
  name: string,
  design: HeadDesign,
  lids: Lids,
  side: number,
  stays: boolean
) => {
  const wanted = waiting.get(name) ?? { design, lids, sides: new Map() };
  wanted.sides.set(side, stays || wanted.sides.get(side) === true);
  waiting.set(name, wanted);
  // Once all of this commit have asked: the sizes of one look are drawn together.
  queueMicrotask(() => {
    void drawNext();
  });
};

// Another sharpness, on another screen or zoomed, comes as a resize.
const resized = () => {
  for (const tell of heard) {
    tell();
  }
};
const hear = (tell: () => void) => {
  if (heard.size === 0) {
    window.addEventListener("resize", resized);
  }
  heard.add(tell);
  return () => {
    heard.delete(tell);
    if (heard.size === 0) {
      window.removeEventListener("resize", resized);
    }
  };
};

/**
 * A head's still for a box of `side` px, drawn if it isn't there yet; none
 * before the side is known. `stays`: it is kept in the browser for next time.
 */
export const useStill = (
  design: HeadDesign,
  lids: Lids,
  side: number,
  stays: boolean
): string | undefined => {
  const name = nameOf(design, lids);
  const picture = useSyncExternalStore(hear, () =>
    side === 0 ? undefined : keptStill(stillName(name, side))
  );
  const want = useEffectEvent((missing: string) => {
    ask(missing, design, lids, side, stays);
  });
  useEffect(() => {
    if (side > 0 && picture === undefined) {
      want(name);
    }
  }, [name, side, picture]);
  return picture;
};
