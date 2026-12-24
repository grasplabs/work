/** From 0 at `a` to 1 at `b`, starting and ending at rest. */
export const rise = (a: number, b: number, t: number): number => {
  const v = Math.min(1, Math.max(0, (t - a) / (b - a)));
  return v * v * v * (v * (v * 6 - 15) + 10);
};

/** The same by a shorter way, as the shaders ease. */
export const smooth = (a: number, b: number, t: number): number => {
  const v = Math.min(1, Math.max(0, (t - a) / (b - a)));
  return v * v * (3 - 2 * v);
};

/** Up from `a` to `b`, there until `c`, and back by `d`. */
export const hold = (
  t: number,
  a: number,
  b: number,
  c: number,
  d: number
): number => rise(a, b, t) * (1 - rise(c, d, t));

/** A short push at 0, `w` seconds wide. */
export const bell = (t: number, w: number): number =>
  Math.exp(-(t * t) / (w * w));
