import type { Camera } from "../frame.d.ts";

/** A camera at `eye` that looks at `at`; `fov`: how much it sees from top to bottom, in radians. */
export function camera(
  eye: readonly number[],
  at: readonly number[],
  fov: number,
  aspect: number
): Camera;
