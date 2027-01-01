import type { Camera } from "../frame.d.ts";

/** Linearly from `a` to `b`. */
export function mix(a: number, b: number, t: number): number;
/** Smoothly from 0 at `a` to 1 at `b`. */
export function smooth(a: number, b: number, x: number): number;
/** A camera at `eye` that looks at `at`; `fov`: how much it sees from top to bottom, in radians. */
export function camera(
  eye: readonly number[],
  at: readonly number[],
  fov: number,
  aspect: number
): Camera;
