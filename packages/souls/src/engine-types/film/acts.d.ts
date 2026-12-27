import type { Run } from "./soul.d.ts";

/** What it can be asked to do, by name. */
export const acts: Record<
  string,
  { long: number; feeling?: string; run: Run } | undefined
>;
/** From 0 to 1 and back: up between `a` and `b`, down between `c` and `d`. */
export function span(
  t: number,
  a: number,
  b: number,
  c: number,
  d: number
): number;
