import type { Camera } from "../frame.d.ts";
import type { Picture } from "../theatre.d.ts";
import type { Soul } from "./soul.d.ts";

/** One who takes part: where the middle of its picture is in the picture of all, in pixels, and how that is seen and how high it is. */
export interface Hugger {
  soul: Soul;
  /** It opens its arms. */
  big: boolean;
  at: readonly [number, number];
  cam: Camera;
  high: number;
}
/** One of them in the scene: what it measures, in units of the stage, and how it is seen now. */
export interface Hugged {
  readonly m: { broad: number; tall: number };
  readonly lens: Camera;
}

export interface Scene {
  readonly all: readonly Hugged[];
  /** How far it is, and how long it takes, in seconds. */
  readonly time: number;
  readonly long: number;
  /** Where somebody stands at that time: to the right, and to the front. */
  stands: (who: Hugged, time: number) => readonly [number, number];
  step: (seconds: number) => void;
  /** Everybody goes on by itself from here. */
  end: () => void;
  picture: (
    card: (soul: Soul) => unknown,
    how: { night: number; reach: number }
  ) => [Picture[], object];
}
export interface HugOptions {
  width: number;
  height: number;
  seed: number;
  /** How much of what they lay on the floor is there as it begins and ends. */
  floor: number;
  /** It is over in about six seconds. */
  brief: boolean;
}

/** Works out where everybody stands, for about `ms` at a time: says whether something is left of that. Begun, it does what is left. */
export function prepareHug(
  people: readonly Hugger[],
  options: HugOptions
): { go: (ms: number) => boolean; begin: () => Scene };
