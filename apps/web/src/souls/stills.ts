import { designOf } from "@grasp-os/souls/design";
import type { Look } from "@grasp-os/souls/design";
import type { Head } from "@grasp-os/souls/draw";
import { useEffect, useSyncExternalStore } from "react";

import { loadDrawing } from "./drawing.ts";

// The still a small head is at rest: one frame of the very head that moves
// when it is pointed at, facing front. Each look is drawn once for each size
// it is shown at, pixel for pixel, and kept in this browser, so it is there
// from the first paint.

/** How open the eyes are: awake, asleep, or stirring. */
export type Lids = "half" | "open" | "shut";
const lidsOf = { open: 1, shut: 0, half: 0.32 };

/** So wide a head's canvas is, in heads: its crown and its hops have room. */
const ROOM = 2.5;
/** How long a head finds its place before it is drawn, in steps of a sixtieth of a second. */
const SETTLING = 45;
/** So many looks are drawn beside each other. */
const ABREAST = 3;

/** Every still's key begins with it; another number once heads are drawn otherwise. */
const prefix = "grasp-soul-head-1:";
const known = new Map<string, string>();
const heard = new Set<() => void>();

/** The screen's own pixels to one of the page's, as heads are drawn. */
const sharpness = (): number => Math.min(3, window.devicePixelRatio);

const keyOf = ({ shape, hue }: Look, lids: Lids, side: number): string =>
  `${prefix}${shape}-${hue}-${lids}-${Math.round(side * sharpness())}`;

const kept = (key: string): string | undefined => {
  const here = known.get(key);
  if (here !== undefined) {
    return here;
  }
  try {
    const stored = localStorage.getItem(key);
    if (stored !== null) {
      known.set(key, stored);
      return stored;
    }
  } catch {
    // No storage: drawn again each visit.
  }
  return undefined;
};

const keep = (key: string, picture: string) => {
  known.set(key, picture);
  try {
    localStorage.setItem(key, picture);
  } catch {
    // Full, or none: what is kept of heads gives way.
    for (const each of Object.keys(localStorage)) {
      if (each.startsWith(prefix)) {
        localStorage.removeItem(each);
      }
    }
  }
};

/** Where a head's canvas goes in a box of `side` px, on whole pixels of the screen. */
export const placeIn = (look: Look, side: number) => {
  const { head } = designOf(look);
  const sharp = sharpness();
  const size = side * head.size;
  const wide = Math.round(size * ROOM * sharp);
  const at = (off: number) =>
    Math.round((side * sharp - wide) / 2 - off * side * sharp) / sharp;
  return { size, wide: wide / sharp, left: at(head.x), top: at(head.y) };
};

/** Lets a head just made find its place. Whether it did: its player waits its turn on a full page. */
export const settled = (head: Head): boolean => {
  // No act of its own until it has: a still is of the head at rest.
  head.quiet((2 * SETTLING) / 60);
  for (let step = 0; step < SETTLING; step += 1) {
    head.step(1 / 60);
  }
  return head.ready;
};

const nextFrame = async () => {
  const frame = Promise.withResolvers<number>();
  requestAnimationFrame(frame.resolve);
  await frame.promise;
};

interface Wanted {
  look: Look;
  lids: Lids;
  /** The boxes' sides, in the page's pixels. */
  sides: Set<number>;
}
const waiting = new Map<string, Wanted>();
let drawing = 0;

const drawOne = async ({ look, lids, sides }: Wanted) => {
  const draw = await loadDrawing();
  if (draw === null) {
    return;
  }
  const head = draw.mountHead(designOf(look), { lids: lidsOf[lids] });
  // Frames, one after the other: heads are drawn on the page's one sheet, once its shaders are there.
  /* oxlint-disable no-await-in-loop -- a try a frame, a size at a time */
  while (!settled(head)) {
    await nextFrame();
  }
  for (const side of sides) {
    const { size, left, top } = placeIn(look, side);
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
    picture.width = Math.round(side * sharp);
    picture.height = picture.width;
    picture.getContext("2d")?.drawImage(canvas, left * sharp, top * sharp);
    keep(keyOf(look, lids, side), picture.toDataURL());
  }
  /* oxlint-enable no-await-in-loop */
  head.stop();
  for (const tell of heard) {
    tell();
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
  await drawOne(wanted);
  drawing -= 1;
  void drawNext();
};

const ask = (look: Look, lids: Lids, side: number) => {
  const key = `${look.shape}-${look.hue}-${lids}`;
  const wanted = waiting.get(key) ?? { look, lids, sides: new Set() };
  wanted.sides.add(side);
  waiting.set(key, wanted);
  // Once all of this commit have asked: the sizes of one look are drawn together.
  queueMicrotask(() => {
    void drawNext();
  });
};

const hear = (tell: () => void) => {
  heard.add(tell);
  // Another sharpness, on another screen or zoomed, comes as a resize.
  window.addEventListener("resize", tell);
  return () => {
    heard.delete(tell);
    window.removeEventListener("resize", tell);
  };
};

/** A look's still for a box of `side` px, drawn if it isn't there yet; none before the side is known. */
export const useStill = (
  { shape, hue }: Look,
  lids: Lids,
  side: number
): string | undefined => {
  const picture = useSyncExternalStore(hear, () =>
    side === 0 ? undefined : kept(keyOf({ shape, hue }, lids, side))
  );
  useEffect(() => {
    if (side > 0 && picture === undefined) {
      ask({ shape, hue }, lids, side);
    }
  }, [shape, hue, lids, side, picture]);
  return picture;
};
