import type { Shot, Soul } from "./film/soul.d.ts";

/** A camera, for the brush: what it sees, where it is, and how long its lens is. */
export interface Camera {
  vp: Float32Array;
  eye: readonly number[];
  f: number;
}
/** A maker of cameras for a picture this many times as wide as it is high. */
export type Lens = (
  aspect: number,
  how?: Shot & {
    /** It shows so many times as much round the same middle: across, and up. */
    more?: readonly [number, number];
  }
) => Camera;

/** Where an introduction's camera is aimed when nothing moves. */
export const USUAL: readonly [number, number, number];
/** The room it takes from the middle of its feet, to either side and up, and how large it is. */
export function roomOf(name: string): {
  side: number;
  top: number;
  size: number;
};
/** How it is looked at: how much of the stage from top to bottom, and the middle of that. */
export function viewOf(name: string): { high: number; mid: number };
/** Shows `high` of the stage, the floor at `ground` of the way down. */
export function lens(high: number, ground: number, mid?: number): Lens;
/** Finds out, from a double that goes first, how much further back the camera has to be for all of it to be in the picture. */
export function roomFor(
  name: string,
  long: number
): {
  watch: (soul: Soul, t: number) => void;
  back: (stage: {
    view: (t: number) => Shot;
    cameraFor: Lens;
    /** The picture's size, and what of it is its own: from the left, from the top, to the right. */
    box: readonly [number, number];
    edge: readonly [number, number, number];
  }) => ((t: number) => number) | null;
};
